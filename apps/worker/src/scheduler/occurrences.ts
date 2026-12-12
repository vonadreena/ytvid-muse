import type { Db } from "@ytvid-muse/shared/db/client";
import type { Occurrence, ScheduleRow } from "@ytvid-muse/shared/db/schema";
import { nextRecurrenceDue } from "@ytvid-muse/shared";
import { computeNextPublishAt, type RecurringConfig } from "@ytvid-muse/shared";

const SCHEDULE_COLUMNS = `id, owner_id AS "ownerId", channel_id AS "channelId", drive_account_id AS "driveAccountId",
    name, folder_url AS "folderUrl", source_mode AS "sourceMode", title, description, tags,
    visibility, timezone, due_at AS "dueAt", recurrence, status, next_run_at AS "nextRunAt",
    recurring_config AS "recurringConfig", publish_mode AS "publishMode", completed_run_count AS "completedRunCount",
    created_at AS "createdAt", updated_at AS "updatedAt"`;

const OCCURRENCE_COLUMNS = `id, schedule_id AS "scheduleId", owner_id AS "ownerId", due_at AS "dueAt", status,
    attempt, claimed_by AS "claimedBy", claimed_at AS "claimedAt", lease_until AS "leaseUntil",
    video_id AS "videoId", error_code AS "errorCode", error_message AS "errorMessage",
    created_at AS "createdAt", updated_at AS "updatedAt"`;

export interface MaterializedOccurrence {
    occurrenceId: string;
    scheduleId: string;
}

function asDate(value: unknown): Date {
    return value instanceof Date ? value : new Date(String(value));
}

async function dueSchedules(db: Db, now: Date): Promise<ParityScheduleRow[]> {
    return await db.query<ParityScheduleRow>(
        `SELECT ${SCHEDULE_COLUMNS} FROM schedules
         WHERE status = 'active'
           AND next_run_at IS NOT NULL
           AND next_run_at <= $1
         ORDER BY next_run_at ASC`,
        [now],
    );
}

function normalizeRecurrence(value: unknown): ScheduleRow["recurrence"] {
    if (value && typeof value === "object" && "kind" in value) return value as ScheduleRow["recurrence"];
    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value) as unknown;
            if (parsed && typeof parsed === "object" && "kind" in parsed) return parsed as ScheduleRow["recurrence"];
        } catch {
            // fall through to the safe default
        }
    }
    return { kind: "none" };
}

type ParityScheduleRow = ScheduleRow & {
    recurringConfig?: RecurringConfig | string | null;
    publishMode?: string | null;
    completedRunCount?: number | null;
};

function normalizeSchedule(row: ParityScheduleRow): ParityScheduleRow {
    return {
        ...row,
        recurrence: normalizeRecurrence(row.recurrence),
        recurringConfig: typeof row.recurringConfig === "string"
            ? (() => { try { return JSON.parse(row.recurringConfig as string) as RecurringConfig; } catch { return null; } })()
            : row.recurringConfig ?? null,
        completedRunCount: row.completedRunCount ?? 0,
        dueAt: asDate(row.dueAt),
        nextRunAt: row.nextRunAt ? asDate(row.nextRunAt) : null,
        createdAt: asDate(row.createdAt),
        updatedAt: asDate(row.updatedAt),
        tags: Array.isArray(row.tags) ? row.tags : [],
    };
}

async function advanceSchedule(db: Db, schedule: ParityScheduleRow, now: Date): Promise<void> {
    const completedRunCount = schedule.completedRunCount ?? 0;
    const next = schedule.recurringConfig
        ? computeNextPublishAt(now, schedule.recurringConfig as RecurringConfig, schedule.timezone, completedRunCount, schedule.dueAt)
        : nextRecurrenceDue({
            dueAt: schedule.dueAt,
            timezone: schedule.timezone,
            recurrence: schedule.recurrence,
            after: now,
        });
    if (next) {
        await db.query(
            `UPDATE schedules SET next_run_at = $2, completed_run_count = completed_run_count + 1, updated_at = now() WHERE id = $1`,
            [schedule.id, next],
        );
        return;
    }
    await db.query(
        `UPDATE schedules SET status = 'completed', next_run_at = NULL, completed_run_count = completed_run_count + 1, updated_at = now() WHERE id = $1`,
        [schedule.id],
    );
}

/**
 * Create occurrences for every active schedule whose `next_run_at` is due.
 * The `(schedule_id, due_at)` unique key makes materialization idempotent, and
 * the recurrence is advanced one step per materialized occurrence.
 */
export async function materializeDueOccurrences(db: Db, now: Date): Promise<MaterializedOccurrence[]> {
    const created: MaterializedOccurrence[] = [];
    for (const raw of await dueSchedules(db, now)) {
        const schedule = normalizeSchedule(raw);
        const nextRunAt = schedule.nextRunAt ?? schedule.dueAt;
        const inserted = await db.query<{ id: string }>(
            `INSERT INTO occurrences (schedule_id, owner_id, due_at, status)
             VALUES ($1, $2, $3, 'pending')
             ON CONFLICT (schedule_id, due_at) DO NOTHING
             RETURNING id`,
            [schedule.id, schedule.ownerId, nextRunAt],
        );
        if (inserted[0]) created.push({ occurrenceId: inserted[0].id, scheduleId: schedule.id });
        await advanceSchedule(db, schedule, now);
    }
    return created;
}

export interface ClaimInput {
    occurrenceId: string;
    workerId: string;
    now: Date;
    leaseMs: number;
}

/**
 * Atomically claim a pending occurrence (or an expired-lease non-terminal one).
 * A concurrent claim sees the row already owned and receives `null`, so
 * exactly one scanner runs the occurrence.
 */
export async function claimOccurrence(db: Db, input: ClaimInput): Promise<Occurrence | null> {
    const leaseUntil = new Date(input.now.getTime() + input.leaseMs);
    const rows = await db.query<Occurrence>(
        `UPDATE occurrences SET
            status = 'claimed',
            claimed_by = $2,
            claimed_at = $3,
            lease_until = $4,
            attempt = attempt + 1,
            updated_at = now()
         WHERE id = $1
           AND (status = 'pending'
                OR (status IN ('claimed', 'downloading', 'uploading', 'finalizing')
                    AND (lease_until IS NULL OR lease_until < $3)))
         RETURNING ${OCCURRENCE_COLUMNS}`,
        [input.occurrenceId, input.workerId, input.now, leaseUntil],
    );
    return rows[0] ?? null;
}

/**
 * Requeue non-terminal occurrences whose lease expired after a restart. The
 * row is reused, so no second occurrence is created and completed work is
 * never repeated.
 */
export async function reconcileOverdue(db: Db, now: Date): Promise<Occurrence[]> {
    return await db.query<Occurrence>(
        `UPDATE occurrences SET
            status = 'pending',
            claimed_by = NULL,
            claimed_at = NULL,
            lease_until = NULL,
            updated_at = now()
         WHERE status IN ('claimed', 'downloading', 'uploading', 'finalizing')
           AND lease_until IS NOT NULL
           AND lease_until < $1
         RETURNING ${OCCURRENCE_COLUMNS}`,
        [now],
    );
}

/** Mark an occurrence terminal with its final result details. */
export async function markTerminal(
    db: Db,
    occurrenceId: string,
    status: Occurrence["status"],
    details: { videoId?: string; errorCode?: string; errorMessage?: string } = {},
): Promise<Occurrence | null> {
    const terminal = status === "completed" || status === "failed" || status === "cancelled";
    if (!terminal) throw new Error(`markTerminal requires a terminal status (got ${status})`);
    const rows = await db.query<Occurrence>(
        `UPDATE occurrences SET
            status = $2,
            lease_until = NULL,
            video_id = COALESCE($3, video_id),
            error_code = $4,
            error_message = $5,
            updated_at = now()
         WHERE id = $1
         RETURNING ${OCCURRENCE_COLUMNS}`,
        [occurrenceId, status, details.videoId ?? null, details.errorCode ?? null, details.errorMessage ?? null],
    );
    return rows[0] ?? null;
}

/** Load an occurrence by id. */
export async function loadOccurrence(db: Db, occurrenceId: string): Promise<Occurrence | null> {
    const rows = await db.query<Occurrence>(
        `SELECT ${OCCURRENCE_COLUMNS} FROM occurrences WHERE id = $1`,
        [occurrenceId],
    );
    return rows[0] ?? null;
}

export { SCHEDULE_COLUMNS, OCCURRENCE_COLUMNS };
