/**
 * Worker entrypoint for the workspace-owned service unit. Scans due schedules on
 * an interval, uploads selected finished videos, dispatches Telegram
 * notifications, and consumes pull link completions. The scan loop is the only
 * scheduler; desktop presence is irrelevant.
 */
import postgres from "postgres";
import { postgresAdapter } from "@ytvid-muse/shared/db/client";
import { createWorker } from "./index.ts";
import { consumeTelegramCompletions } from "./telegram/pull-consumer.ts";
import { createDevGoogleTransport } from "./providers/dev-google.ts";
import { createSelectedAccountResolver } from "./providers/db-credentials.ts";
import { dispatchDue } from "./notifications/outbox.ts";

const required = (name: string): string => {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is not configured in the private environment`);
    return value;
};

const sql = postgres(required("YTVID_MUSE_DATABASE_URL"), { max: 5, onnotice: () => {} });
const db = postgresAdapter(sql);

// Synthetic transport is an explicit development-only path. Production never
// selects a global latest connection or uses global GOOGLE_CLIENT_* values.
const devGoogle = process.env.YTVID_MUSE_DEV_GOOGLE === "1";
const syntheticTransport = devGoogle ? createDevGoogleTransport({ directory: process.env.YTVID_MUSE_DEV_GOOGLE_DIR ?? `${process.cwd()}/dev-google` }) : null;
const providerDependencies = syntheticTransport
    ? { driveTransport: syntheticTransport, youtubeTransport: syntheticTransport }
    : { resolveTransports: createSelectedAccountResolver({ db }) };

const worker = createWorker({
    db,
    ...providerDependencies,
    downloadRoot: process.env.YTVID_MUSE_DOWNLOAD_ROOT || `${process.cwd()}/downloads`,
    workerId: process.env.YTVID_MUSE_WORKER_ID || "worker-local",
    leaseMs: Number(process.env.YTVID_MUSE_LEASE_MS || 15 * 60_000),
    now: () => new Date(),
});

const stopScan = worker.start(Number(process.env.YTVID_MUSE_SCAN_INTERVAL_MS || 60_000));

const gatewayUrl = process.env.TELEGRAM_GATEWAY_URL || "";
const instanceKey = process.env.TELEGRAM_INSTANCE_KEY || "";
const instanceSecret = process.env.TELEGRAM_INSTANCE_SECRET || "";
const notificationTimer: NodeJS.Timeout | null = gatewayUrl && instanceKey && instanceSecret
    ? setInterval(() => {
        void consumeTelegramCompletions(db, { gatewayUrl, instanceKey, instanceSecret })
            .then(async () => {
                await dispatchDue(db, {
                    now: new Date(),
                    send: async ({ chatId, text }) => {
                        const response = await fetch(`${gatewayUrl.replace(/\/$/, "")}/send`, {
                            method: "POST",
                            headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
                            body: JSON.stringify({ instanceKey, chatId, text }),
                            signal: AbortSignal.timeout(10_000),
                        });
                        if (!response.ok) throw new Error(`Telegram send failed with HTTP ${response.status}`);
                    },
                });
            })
            .catch((error: unknown) => {
                process.stderr.write(`notification/pull pass failed: ${error instanceof Error ? error.message : String(error)}\n`);
            });
    }, 60_000)
    : null;
notificationTimer?.unref?.();

async function heartbeat(): Promise<void> {
    await db.query(
        `INSERT INTO runtime_heartbeats (id, worker_id, updated_at) VALUES ('worker', $1, now())
         ON CONFLICT (id) DO UPDATE SET worker_id = EXCLUDED.worker_id, updated_at = now()`,
        [process.env.YTVID_MUSE_WORKER_ID || "worker-local"],
    );
}

const once = process.argv.includes("--once");
if (once) {
    await heartbeat();
    const result = await worker.scan();
    process.stdout.write(`${JSON.stringify({ mode: "once", result })}\n`);
    await sql.end({ timeout: 5 });
    process.exit(0);
}

await heartbeat();
const heartbeatTimer = setInterval(() => {
    void heartbeat().catch(() => undefined);
}, 30_000);
heartbeatTimer.unref?.();
process.stdout.write("ytvid-muse worker started\n");
process.on("SIGTERM", () => {
    stopScan();
    if (notificationTimer) clearInterval(notificationTimer);
    void sql.end({ timeout: 5 }).finally(() => process.exit(0));
});
