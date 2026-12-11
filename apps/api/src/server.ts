import Fastify, { type FastifyInstance } from "fastify";
import type { Db } from "@ytvid-muse/shared/db/client";
import { createMuseAuth } from "./auth.ts";
import type { ApiContext } from "./context.ts";
import { registerChannelRoutes } from "./routes/channels.ts";
import { registerScheduleRoutes } from "./routes/schedules.ts";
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
    logger?: boolean;
}

/**
 * The local API always requires a verified Muse context. There is no
 * unauthenticated loopback mode and no separate public listener.
 */
export function createServer(options: CreateServerOptions): FastifyInstance {
    const app = Fastify({ logger: options.logger ?? false });
    const now = options.now ?? (() => Date.now());
    const context: ApiContext = {
        db: options.db,
        now,
        botUsername: options.botUsername ?? process.env.TELEGRAM_BOT_USERNAME ?? "",
        telegramInstanceKey: options.telegramInstanceKey ?? process.env.MUSE_INSTANCE_KEY ?? "local",
    };

    const authenticate = createMuseAuth({
        secret: options.secret,
        now,
        replayCache: createNonceReplayCache(),
    });
    // Liveness is non-secret and carries no owner data; every other route
    // requires a verified Muse context.
    app.get("/health", async () => ({ ok: true, service: "ytvid-muse-api" }));
    app.addHook("preHandler", async (request, reply) => {
        if (request.routeOptions.url === "/health") return;
        return authenticate(request, reply);
    });

    registerSettingsRoutes(app, context);
    registerChannelRoutes(app, context);
    registerScheduleRoutes(app, context);
    registerTelegramRoutes(app, context);
    return app;
}
