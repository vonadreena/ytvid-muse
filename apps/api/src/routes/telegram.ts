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
    const { db, now, botUsername, telegramInstanceKey, telegramGatewayUrl, telegramInstanceSecret } = context;

    async function gatewayFetch(path: string, body: Record<string, unknown>): Promise<void> {
        if (!telegramGatewayUrl || !telegramInstanceSecret) {
            throw Object.assign(new Error("TELEGRAM_NOT_CONFIGURED"), { code: "TELEGRAM_NOT_CONFIGURED" });
        }
        const response = await fetch(`${telegramGatewayUrl.replace(/\/$/, "")}${path}`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "x-telegram-gateway-secret": telegramInstanceSecret,
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
            redirect: "error",
        });
        if (!response.ok) throw Object.assign(new Error(`TELEGRAM_GATEWAY_${response.status}`), { code: "TELEGRAM_GATEWAY_FAILED" });
    }

    app.post("/telegram/link", async (request, reply) => {
        if (!botUsername) {
            return sendError(reply, 503, "TELEGRAM_NOT_CONFIGURED", "TELEGRAM_BOT_USERNAME is not configured for this Muse instance.");
        }
        const gatewayReady = Boolean(telegramInstanceKey && telegramGatewayUrl && telegramInstanceSecret);
        if (gatewayReady) {
            const token = randomBytes(32).toString("base64url");
            const expiresAt = new Date(now() + TELEGRAM_LINK_TTL_MS);
            try {
                await gatewayFetch("/links", {
                    token,
                    instanceKey: telegramInstanceKey,
                    callbackUrl: "",
                    expiresAt: expiresAt.toISOString(),
                });
            } catch {
                return sendError(reply, 502, "TELEGRAM_GATEWAY_FAILED", "The existing Telegram gateway did not accept the link. Verify the enrolled instance and that pull mode is deployed.");
            }
            await db.query(
                `INSERT INTO telegram_link_requests (owner_id, instance_key, token_hash, expires_at)
                 VALUES ($1, $2, $3, $4)`,
                [request.museOwnerId, telegramInstanceKey, hashTelegramLinkToken(token), expiresAt.toISOString()],
            );
            return reply.send({
                deepLink: telegramDeepLink(botUsername, token),
                botUsername,
                expiresAt: expiresAt.toISOString(),
                registered: true,
            });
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
            registered: false,
            warning: "Gateway instance enrollment is missing; this link cannot complete until the operator enrolls pull delivery.",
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
        const bindings = await db.query<{ chatId: string }>(
            `SELECT chat_id AS "chatId" FROM telegram_bindings WHERE owner_id = $1`,
            [request.museOwnerId],
        );
        if (bindings.length === 0) return sendError(reply, 404, "TELEGRAM_NOT_LINKED", "Telegram is not linked for this owner.");
        if (telegramGatewayUrl && telegramInstanceSecret) {
            try {
                await gatewayFetch("/send", {
                    instanceKey: telegramInstanceKey,
                    chatId: bindings[0].chatId,
                    text: "ytvid muse test notification",
                });
            } catch {
                return sendError(reply, 502, "TELEGRAM_DELIVERY_FAILED", "The Telegram gateway did not confirm delivery.");
            }
            await db.query(
                `INSERT INTO notification_outbox (owner_id, kind, payload, status, delivered_at)
                 VALUES ($1, 'test', $2::jsonb, 'delivered', now())`,
                [request.museOwnerId, JSON.stringify({ deliveredBy: "muse-api" })],
            );
            return reply.send({ delivered: true });
        }
        const rows = await db.query<{ id: string }>(
            `INSERT INTO notification_outbox (owner_id, kind, payload)
             VALUES ($1, 'test', $2::jsonb)
             RETURNING id`,
            [request.museOwnerId, JSON.stringify({ queuedBy: "muse-api" })],
        );
        return reply.send({ queued: true, id: rows[0].id, warning: "Telegram gateway instance is not enrolled." });
    });
}
