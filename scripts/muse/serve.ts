/**
 * Long-running supervisor used by the local login agent. It ensures the private
 * PostgreSQL/Redis instances and migrations exist, starts the API and worker,
 * and stays in the foreground so the OS can restart the whole runtime if it
 * exits. It never starts a second copy of an already-running service.
 */
import { bootstrapServices, startProcesses, stopProcesses } from "./runtime.ts";
import { safeRoot } from "./lib.ts";

const root = safeRoot(process.env.YTVID_MUSE_HOME || `${process.env.HOME}/.ytvid-muse`);
const appDir = process.env.YTVID_MUSE_APP_DIR || new URL("../..", import.meta.url).pathname;
const runtime = await bootstrapServices({ root, appDir });
const pids = await startProcesses({ root, appDir });
process.stdout.write(`${JSON.stringify({ root, apiPort: runtime.apiPort, pids })}\n`);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
    if (stopping) return;
    stopping = true;
    process.stdout.write(`stopping runtime (${signal})\n`);
    await stopProcesses(root);
    process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
// Keep the supervisor alive; the interval is only a liveness anchor.
setInterval(() => undefined, 60_000);
