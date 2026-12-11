import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Db } from "@ytvid-muse/shared/db/client";
import type { ApiContext } from "../context.ts";
import { bodyOf, sendError } from "../http.ts";
import { hashTelegramLinkToken, TELEGRAM_LINK_TTL_MS, telegramDeepLink } from "@ytvid-muse/shared/telegram-binding";

export {
    TELEGRAM_LINK_TTL_MS,
    hashTelegramLinkToken,
    telegramDeepLink,
    bindTelegramCompletion,
    bindTelegramCompletionHash,
} from "@ytvid-muse/shared/telegram-binding";
export type {
    BindTelegramInput,
    BindTelegramResult,
    TelegramBindingView,
} from "@ytvid-muse/shared/telegram-binding";

export function registerTelegramRoutes(app: FastifyInstance, context: ApiContext): void {
    const { db, now, botUsername, telegramInstanceKey } = context;

    app.post("/telegram/link", async (request, reply) => {
        if (!botUsername) {
            return sendError(reply, 503, "TELEGRAM_NOT_CONFIGURED", "TELEGRAM_BOT_USERNAME is not configured for this Muse instance.");
        }
        const token = randomBytes(32).toString("base64url");
        const expiresAt = new Date(now() + TELEGRAM_LINK_TTL_MS);
        await db.query(
            `INSERT INTO telegram_link_requests (owner_id, instance_key, token_hash, expires_at)
             VALUES ($1, $2, $3, $4)`,
            [request.museOwnerId, telegramInstanceKey, hashTelegramLinkToken(token), expiresAt.toISOString()],
        );
        return reply.send({
            deepLink: telegramDeepLink(botUsername, token),
            botUsername,
            expiresAt: expiresAt.toISOString(),
        });
    });

    app.get("/telegram/status", async (request, reply) => {
        const rows = await db.query<{
            username: string | null;
            displayName: string | null;
            notificationsEnabled: boolean;
            linkedAt: Date | string;
        }>(
            `SELECT username, display_name AS "displayName", notifications_enabled AS "notificationsEnabled", linked_at AS "linkedAt"
             FROM telegram_bindings WHERE owner_id = $1`,
            [request.museOwnerId],
        );
        if (rows.length === 0) {
            return reply.send({ linked: false, notificationsEnabled: false });
        }
        const binding = rows[0];
        return reply.send({
            linked: true,
            username: binding.username,
            displayName: binding.displayName,
            notificationsEnabled: binding.notificationsEnabled,
            linkedAt: binding.linkedAt,
        });
    });

    app.post("/telegram/disconnect", async (request, reply) => {
        await db.query(`DELETE FROM telegram_bindings WHERE owner_id = $1`, [request.museOwnerId]);
        return reply.send({ ok: true });
    });

    app.patch("/telegram/settings", async (request, reply) => {
        const body = bodyOf(request.body);
        if (typeof body.notificationsEnabled !== "boolean") {
            return sendError(reply, 422, "VALIDATION_ERROR", "notificationsEnabled must be a boolean.");
        }
        const rows = await db.query(
            `UPDATE telegram_bindings SET notifications_enabled = $1, updated_at = now()
             WHERE owner_id = $2
             RETURNING notifications_enabled AS "notificationsEnabled"`,
            [body.notificationsEnabled, request.museOwnerId],
        );
        if (rows.length === 0) return sendError(reply, 404, "TELEGRAM_NOT_LINKED", "Telegram is not linked for this owner.");
        return reply.send({ notificationsEnabled: body.notificationsEnabled });
    });

    app.post("/telegram/test", async (request, reply) => {
        const rows = await db.query<{ id: string }>(
            `INSERT INTO notification_outbox (owner_id, kind, payload)
             VALUES ($1, 'test', $2::jsonb)
             RETURNING id`,
            [request.museOwnerId, JSON.stringify({ queuedBy: "muse-api" })],
        );
        return reply.send({ queued: true, id: rows[0].id });
    });
}
