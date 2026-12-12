/**
 * Runtime entrypoint used by the workspace-owned service unit. Environment
 * values are validated before any listener or worker loop starts; secrets are
 * read from the private env file and never logged.
 */
import postgres from "postgres";
import { postgresAdapter } from "@ytvid-muse/shared/db/client";
import { createServer } from "./server.ts";
import { listenApi } from "./listeners.ts";

const required = (name: string): string => {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is not configured in the private environment`);
    return value;
};

const sql = postgres(required("YTVID_MUSE_DATABASE_URL"), { max: 5, onnotice: () => {} });
const db = postgresAdapter(sql);
const app = createServer({
    db,
    secret: required("MUSE_BRIDGE_SECRET"),
    botUsername: process.env.TELEGRAM_BOT_USERNAME,
    telegramInstanceKey: process.env.TELEGRAM_INSTANCE_KEY,
    telegramGatewayUrl: process.env.TELEGRAM_GATEWAY_URL,
    telegramInstanceSecret: process.env.TELEGRAM_INSTANCE_SECRET,
});

const port = Number(process.env.YTVID_MUSE_API_PORT || 4321);
const host = process.env.YTVID_MUSE_API_HOST || "127.0.0.1";
const socketPath = process.env.YTVID_MUSE_API_SOCKET;

let listeners: Awaited<ReturnType<typeof listenApi>>;
try {
    const gid = process.env.YTVID_MUSE_SOCKET_GID;
    listeners = await listenApi(app, {
        port, host, socketPath,
        socketGid: gid === undefined ? undefined : /^\d+$/.test(gid) ? Number(gid) : NaN,
        socketMode: process.env.YTVID_MUSE_SOCKET_MODE === undefined ? undefined
            : /^[0-7]{3,4}$/.test(process.env.YTVID_MUSE_SOCKET_MODE) ? parseInt(process.env.YTVID_MUSE_SOCKET_MODE, 8) : NaN,
        onError: () => {
            process.stderr.write("ytvid-muse api listener failed; private listeners closed\n");
            void shutdown().finally(() => process.exit(1));
        },
    });
    process.stdout.write("ytvid-muse api private listeners ready\n");
} catch {
    await sql.end({ timeout: 5 });
    process.stderr.write("ytvid-muse api startup failed; check private listener configuration and ownership\n");
    process.exit(1);
}

let stopping: Promise<void> | undefined;
function shutdown(): Promise<void> {
    return stopping ??= (async () => {
        try { await listeners.close(); }
        finally { await sql.end({ timeout: 5 }); }
    })();
}
const stop = () => void shutdown().then(() => process.exit(0), () => process.exit(1));
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
