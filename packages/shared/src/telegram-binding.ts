import { createHash } from "node:crypto";
import type { Db } from "./db/client.ts";

export const TELEGRAM_LINK_TTL_MS = 15 * 60_000;

export function hashTelegramLinkToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

export function telegramDeepLink(botUsername: string, token: string): string {
    return `https://t.me/${encodeURIComponent(botUsername)}?start=${encodeURIComponent(token)}`;
}

export interface TelegramBindingView {
    ownerId: string;
    instanceKey: string;
    chatId: string;
    username: string | null;
    displayName: string | null;
    notificationsEnabled: boolean;
    linkedAt: Date | string;
}

export type BindTelegramResult =
    | { ok: true; binding: TelegramBindingView }
    | { ok: false; code: string; message: string; ownerId?: string };

export interface BindTelegramInput {
    tokenHash: string;
    instanceKey: string;
    chatId: string;
    username?: string | null;
    displayName?: string | null;
    now?: Date;
}

interface LinkRequestRow {
    id: string;
    ownerId: string;
    instanceKey: string;
    expiresAt: Date | string;
    usedAt: Date | string | null;
}

const BINDING_COLUMNS = `owner_id AS "ownerId", instance_key AS "instanceKey", chat_id AS "chatId", username,
    display_name AS "displayName", notifications_enabled AS "notificationsEnabled", linked_at AS "linkedAt"`;

/** Existing binding for an owner, used to confirm a lost acknowledgement. */
export async function telegramBindingForOwner(db: Db, ownerId: string): Promise<TelegramBindingView | null> {
    const rows = await db.query<TelegramBindingView>(`SELECT ${BINDING_COLUMNS} FROM telegram_bindings WHERE owner_id = $1`, [ownerId]);
    return rows[0] ?? null;
}

/**
 * Complete a Telegram link from its hashed one-time identity. The link is
 * single-use: a consumed link is rejected with its owner id so a pull consumer
 * can confirm the existing binding instead of creating a second one.
 */
export async function bindTelegramCompletionHash(db: Db, input: BindTelegramInput): Promise<BindTelegramResult> {
    const now = input.now ?? new Date();
    const requests = await db.query<LinkRequestRow>(
        `SELECT id, owner_id AS "ownerId", instance_key AS "instanceKey", expires_at AS "expiresAt", used_at AS "usedAt"
         FROM telegram_link_requests WHERE token_hash = $1`,
        [input.tokenHash],
    );
    const link = requests[0];
    if (!link) return { ok: false, code: "LINK_UNKNOWN", message: "This Telegram link is not recognised." };
    if (link.instanceKey !== input.instanceKey) {
        return { ok: false, code: "LINK_INSTANCE_MISMATCH", message: "This Telegram link belongs to a different Muse instance." };
    }
    if (link.usedAt !== null) {
        return { ok: false, code: "LINK_USED", message: "This Telegram link was already used. Create a new link.", ownerId: link.ownerId };
    }
    if (new Date(link.expiresAt).getTime() <= now.getTime()) {
        return { ok: false, code: "LINK_EXPIRED", message: "This Telegram link expired. Create a new link." };
    }

    const conflicts = await db.query(
        `SELECT owner_id FROM telegram_bindings WHERE instance_key = $1 AND chat_id = $2 AND owner_id <> $3`,
        [input.instanceKey, input.chatId, link.ownerId],
    );
    if (conflicts.length > 0) {
        return { ok: false, code: "CHAT_ALREADY_BOUND", message: "That Telegram chat is already bound to another owner." };
    }

    const claimed = await db.query(
        `UPDATE telegram_link_requests SET used_at = $2 WHERE id = $1 AND used_at IS NULL RETURNING id`,
        [link.id, now.toISOString()],
    );
    if (claimed.length === 0) {
        return { ok: false, code: "LINK_USED", message: "This Telegram link was already used. Create a new link.", ownerId: link.ownerId };
    }

    const rows = await db.query<TelegramBindingView>(
        `INSERT INTO telegram_bindings (owner_id, instance_key, chat_id, username, display_name, linked_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $6)
         ON CONFLICT (owner_id) DO UPDATE SET
             instance_key = EXCLUDED.instance_key,
             chat_id = EXCLUDED.chat_id,
             username = EXCLUDED.username,
             display_name = EXCLUDED.display_name,
             updated_at = EXCLUDED.updated_at
         RETURNING ${BINDING_COLUMNS}`,
        [link.ownerId, input.instanceKey, input.chatId, input.username ?? null, input.displayName ?? null, now.toISOString()],
    );
    return { ok: true, binding: rows[0] };
}

/** Convenience wrapper used by the interactive Connect flow. */
export function bindTelegramCompletion(db: Db, input: {
    token: string;
    instanceKey: string;
    chatId: string;
    username?: string | null;
    displayName?: string | null;
    now?: Date;
}): Promise<BindTelegramResult> {
    return bindTelegramCompletionHash(db, { ...input, tokenHash: hashTelegramLinkToken(input.token) });
}
