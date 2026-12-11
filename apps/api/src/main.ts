/**
 * Runtime entrypoint used by the workspace-owned service unit. Environment
 * values are validated before any listener or worker loop starts; secrets are
 * read from the private env file and never logged.
 */
import { chmod, rm } from "node:fs/promises";
import postgres from "postgres";
import Fastify from "fastify";
import { postgresAdapter } from "@ytvid-muse/shared/db/client";
import { createServer } from "./server.ts";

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
});

const port = Number(process.env.YTVID_MUSE_API_PORT || 4321);
const host = process.env.YTVID_MUSE_API_HOST || "127.0.0.1";
const socketPath = process.env.YTVID_MUSE_API_SOCKET;

if (socketPath) {
    // The Space executor runs as an unprivileged user and reaches the API over
    // this private socket; it is never exposed on a public interface.
    await rm(socketPath, { force: true });
    await app.listen({ path: socketPath });
    await chmod(socketPath, 0o600);
    process.stdout.write(`ytvid-muse api listening on unix:${socketPath}\n`);
} else {
    await app.listen({ port, host });
    process.stdout.write(`ytvid-muse api listening on ${host}:${port}\n`);
}

async function shutdown(): Promise<void> {
    await app.close();
    await sql.end({ timeout: 5 });
}
process.on("SIGTERM", () => void shutdown().finally(() => process.exit(0)));
process.on("SIGINT", () => void shutdown().finally(() => process.exit(0)));
