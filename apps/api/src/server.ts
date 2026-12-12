import { connect } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import type { Db } from "@ytvid-muse/shared/db/client";
import { createMuseAuth } from "./auth.ts";
import type { ApiContext } from "./context.ts";
import { registerChannelRoutes } from "./routes/channels.ts";
import { registerDriveAccountRoutes } from "./routes/drive-accounts.ts";
import { registerGoogleOAuthRoutes } from "./providers/google-oauth.ts";
import { registerScheduleRoutes } from "./routes/schedules.ts";
import { registerPreviewRoutes } from "./routes/preview.ts";
import { registerSettingsRoutes } from "./routes/settings.ts";
import { registerTelegramRoutes } from "./routes/telegram.ts";
import { createNonceReplayCache } from "../../muse-space/bridge.ts";

export interface CreateServerOptions {
    db: Db;
    /** Workspace secret that signs Muse context tokens. */
    secret: string | Buffer;
    now?: () => number;
    /** Public bot username only; a bot token is never accepted here. */
    botUsername?: string;
    telegramInstanceKey?: string;
    telegramGatewayUrl?: string;
    telegramInstanceSecret?: string;
    logger?: boolean;
}

/**
 * The local API always requires a verified Muse context. There is no
 * unauthenticated loopback mode and no separate public listener.
 */
function probeRedis(url: string | undefined, timeoutMs = 750): Promise<boolean> {
    if (!url) return Promise.resolve(false);
    let target: URL;
    try {
        target = new URL(url);
    } catch {
        return Promise.resolve(false);
    }
    const settled = Promise.withResolvers<boolean>();
    const socket = connect({ host: target.hostname, port: Number(target.port || 6379) });
    const finish = (value: boolean) => {
        socket.destroy();
        settled.resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    return settled.promise;
}

export function createServer(options: CreateServerOptions): FastifyInstance {
    const app = Fastify({ logger: options.logger ?? false });
    const now = options.now ?? (() => Date.now());
    const context: ApiContext = {
        db: options.db,
        now,
        botUsername: options.botUsername ?? process.env.TELEGRAM_BOT_USERNAME ?? "",
        telegramInstanceKey: options.telegramInstanceKey ?? process.env.MUSE_INSTANCE_KEY ?? "local",
        telegramGatewayUrl: options.telegramGatewayUrl ?? process.env.TELEGRAM_GATEWAY_URL ?? "",
        telegramInstanceSecret: options.telegramInstanceSecret ?? process.env.TELEGRAM_INSTANCE_SECRET ?? "",
    };

    const authenticate = createMuseAuth({
        secret: options.secret,
        now,
        replayCache: createNonceReplayCache(),
        async ensureOwner(ownerId) {
            await options.db.query(`INSERT INTO muse_owners (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`, [ownerId]);
        },
    });
    // Preserve the existing DB-based health status contract. Recovery readiness
    // must additionally require database === "reachable", redis === true and
    // worker === true; HTTP 200 / ok alone does not establish full readiness.
    app.get("/health", async (_request, reply) => {
        let database = false;
        let worker = false;
        try {
            await options.db.query("SELECT 1");
            database = true;
            const beats = await options.db.query<{ fresh: boolean }>(
                `SELECT updated_at > now() - interval '2 minutes' AS fresh FROM runtime_heartbeats WHERE id = 'worker'`,
            );
            worker = beats[0]?.fresh === true;
        } catch {
            // health must still answer with the checks that are observable
        }
        const redis = await probeRedis(process.env.YTVID_MUSE_REDIS_URL);
        const body = { ok: database, service: "ytvid-muse-api", database: database ? "reachable" : "unreachable", redis, worker };
        if (!database) return reply.code(503).send(body);
        return body;
    });
    app.addHook("preHandler", async (request, reply) => {
        // Liveness and the browser consent callback carry no owner credential;
        // the callback is authorized by the signed OAuth state instead.
        if (request.routeOptions.url === "/health"
            || request.routeOptions.url === "/oauth/google/callback"
            || request.routeOptions.url === "/channels/auth/google/callback"
            || request.routeOptions.url === "/drive/auth/google/callback") return;
        return authenticate(request, reply);
    });

    registerSettingsRoutes(app, context);
    registerChannelRoutes(app, context);
    registerDriveAccountRoutes(app, context);
    registerScheduleRoutes(app, context);
    registerPreviewRoutes(app, context);
    registerTelegramRoutes(app, context);
    registerGoogleOAuthRoutes(app, context);
    return app;
}
