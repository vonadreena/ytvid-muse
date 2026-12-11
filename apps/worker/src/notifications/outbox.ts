import type { Db } from "@ytvid-muse/shared/db/client";
import type { NotificationOutboxRow } from "@ytvid-muse/shared/db/schema";
import { OUTBOX_STATUS } from "@ytvid-muse/shared";
import { formatNotification } from "./formatter.ts";

export interface EnqueueNotificationInput {
    ownerId: string;
    occurrenceId: string | null;
    kind: "upload_success" | "schedule_failure" | "test";
    payload: Record<string, unknown>;
    now?: Date;
}

/**
 * Queue one owner-scoped notification. Repeating the same occurrence+kind is a
 * no-op, so retried flows never duplicate messages.
 */
export async function enqueueNotification(db: Db, input: EnqueueNotificationInput): Promise<NotificationOutboxRow | null> {
    const now = input.now ?? new Date();
    const rows = await db.query<NotificationOutboxRow>(
        `INSERT INTO notification_outbox (owner_id, occurrence_id, kind, payload, status, next_attempt_at)
         SELECT $1, $2, $3, $4::jsonb, 'pending', $5
         WHERE NOT EXISTS (
            SELECT 1 FROM notification_outbox
            WHERE occurrence_id IS NOT DISTINCT FROM $2 AND kind = $3
         )
         RETURNING id, owner_id AS "ownerId", occurrence_id AS "occurrenceId", kind, payload,
                   status, attempts, next_attempt_at AS "nextAttemptAt", delivered_at AS "deliveredAt",
                   last_error AS "lastError", created_at AS "createdAt"`,
        [input.ownerId, input.occurrenceId, input.kind, JSON.stringify(input.payload), now],
    );
    return rows[0] ?? null;
}

export interface SendNotification {
    (input: { ownerId: string; chatId: string; instanceKey: string; text: string }): Promise<void>;
}

export interface DispatchOptions {
    now: Date;
    send: SendNotification;
    maxAttempts?: number;
    baseUrl?: string;
    backoffMs?: (attempts: number) => number;
}

export interface DispatchResult {
    delivered: number;
    retried: number;
    failed: number;
    skipped: number;
}

interface DueRow extends NotificationOutboxRow {
    chatId: string | null;
    instanceKey: string | null;
    bindingOwnerId: string | null;
    notificationsEnabled: boolean | null;
}

function defaultBackoff(attempts: number): number {
    return Math.min(60_000, 2 ** attempts * 1000);
}

/**
 * Deliver due outbox rows. The owner is enforced twice: the outbox row names
 * the owner and the join only matches a `telegram_bindings` row for that same
 * owner, so a cross-owner binding can never receive the message. Failures only
 * update the outbox row and leave media/upload state untouched.
 */
export async function dispatchDue(db: Db, options: DispatchOptions): Promise<DispatchResult> {
    const baseUrl = options.baseUrl ?? "http://localhost:3000";
    const maxAttempts = options.maxAttempts ?? 5;
    const backoff = options.backoffMs ?? defaultBackoff;
    const now = options.now;
    const result: DispatchResult = { delivered: 0, retried: 0, failed: 0, skipped: 0 };

    const due = await db.query<DueRow>(
        `SELECT o.id, o.owner_id AS "ownerId", o.occurrence_id AS "occurrenceId", o.kind, o.payload,
                o.status, o.attempts, o.next_attempt_at AS "nextAttemptAt", o.delivered_at AS "deliveredAt",
                o.last_error AS "lastError", o.created_at AS "createdAt",
                b.chat_id AS "chatId",
                b.instance_key AS "instanceKey",
                b.owner_id AS "bindingOwnerId",
                b.notifications_enabled AS "notificationsEnabled"
         FROM notification_outbox o
         LEFT JOIN telegram_bindings b
            ON b.owner_id = o.owner_id
         WHERE o.status = 'pending'
           AND o.next_attempt_at <= $1
         ORDER BY o.created_at ASC
         LIMIT 50`,
        [now],
    );

    for (const row of due) {
        // Claim by incrementing attempts conditionally; a concurrent dispatcher
        // with the same snapshot loses the compare-and-set.
        const claimed = await db.query<NotificationOutboxRow>(
            `UPDATE notification_outbox SET attempts = attempts + 1
             WHERE id = $1 AND status = 'pending' AND attempts = $2
             RETURNING *`,
            [row.id, row.attempts],
        );
        if (!claimed[0]) {
            result.skipped += 1;
            continue;
        }
        const attempts = row.attempts + 1;

        if (row.bindingOwnerId !== row.ownerId || row.chatId === null) {
            await settle(db, row.id, OUTBOX_STATUS.PENDING, attempts, now, "NO_TELEGRAM_BINDING", maxAttempts, backoff);
            result.retried += 1;
            continue;
        }
        if (row.notificationsEnabled === false) {
            await db.query(
                `UPDATE notification_outbox SET status = 'failed', last_error = 'NOTIFICATIONS_DISABLED' WHERE id = $1`,
                [row.id],
            );
            result.failed += 1;
            continue;
        }

        const text = formatNotification(row.kind, row.payload, { baseUrl });
        try {
            await options.send({ ownerId: row.ownerId, chatId: row.chatId, instanceKey: row.instanceKey ?? "", text });
            await db.query(
                `UPDATE notification_outbox SET status = 'delivered', delivered_at = now(), last_error = NULL WHERE id = $1`,
                [row.id],
            );
            result.delivered += 1;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const terminal = await settle(db, row.id, OUTBOX_STATUS.PENDING, attempts, now, message, maxAttempts, backoff);
            if (terminal) result.failed += 1;
            else result.retried += 1;
        }
    }
    return result;
}

async function settle(
    db: Db,
    id: string,
    status: string,
    attempts: number,
    now: Date,
    error: string,
    maxAttempts: number,
    backoff: (attempts: number) => number,
): Promise<boolean> {
    const exhausted = attempts >= maxAttempts;
    await db.query(
        `UPDATE notification_outbox SET
            status = $2,
            attempts = $3,
            next_attempt_at = $4,
            last_error = $5
         WHERE id = $1`,
        [
            id,
            exhausted ? OUTBOX_STATUS.FAILED : status,
            attempts,
            new Date(now.getTime() + backoff(attempts)),
            error.slice(0, 300),
        ],
    );
    return exhausted;
}
