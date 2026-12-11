/**
 * Local operator CLI for direct testing:
 *   start   bootstrap private PostgreSQL/Redis, migrate, launch API + worker
 *   stop    stop only this installation's processes and services
 *   status  real health of the workspace processes
 *   seed    create synthetic Drive fixtures and one due single-video schedule
 *   demo    seed, run one worker pass with the synthetic Google double, report
 */
import { execFile } from "node:child_process";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { signContextToken } from "../../apps/muse-space/bridge.ts";
import { defaultRunCommand, ensureSecrets, ensureWorkspace, formatReport, safeRoot } from "./lib.ts";
import {
    bootstrapServices,
    readRuntimeEnv,
    readSecrets,
    runtimeChecks,
    startProcesses,
    stopProcesses,
    type RuntimeOptions,
    type RuntimeState,
} from "./runtime.ts";

const runFile = promisify(execFile);
const DEV_VIDEO_BYTES = 256 * 1024;

function appDirectory(): string {
    return join(import.meta.dirname, "..", "..");
}

function context(root: string, env: NodeJS.ProcessEnv = process.env): RuntimeOptions {
    return { root, appDir: appDirectory(), env };
}

async function prepare(options: RuntimeOptions): Promise<RuntimeState> {
    await ensureWorkspace(options.root);
    await ensureSecrets(options.root);
    return bootstrapServices(options);
}

async function api(base: string, secret: string, ownerId: string, method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    // Mint a fresh nonce per request; the API rejects replayed context tokens.
    const token = signContextToken({ secret, ownerId });
    const response = await fetch(`${base}${path}`, {
        method,
        headers: { "content-type": "application/json", "x-muse-context": token },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) throw new Error(`${method} ${path} failed: HTTP ${response.status} ${JSON.stringify(payload)}`);
    return payload;
}

async function writeFixtures(root: string): Promise<Record<string, string>> {
    const directory = join(root, "dev-google");
    await mkdir(join(directory, "objects"), { recursive: true, mode: 0o700 });
    await mkdir(join(directory, "uploads"), { recursive: true, mode: 0o700 });
    const folder = "application/vnd.google-apps.folder";
    const video = new Uint8Array(DEV_VIDEO_BYTES);
    for (let index = 0; index < video.byteLength; index += 1) video[index] = index % 251;
    await writeFile(join(directory, "objects", "dev-video"), video);
    await writeFile(join(directory, "objects", "dev-txt"), "Deskripsi video sintetis untuk pengujian Muse.\n\nYOUTUBE STUDIO TAGS: sintetis, muse\n");
    await writeFile(join(directory, "tree.json"), `${JSON.stringify({
        files: [
            { id: "dev-root", name: "Synthetic Channel", mimeType: folder, parents: [] },
            { id: "dev-single", name: "single_video", mimeType: folder, parents: ["dev-root"] },
            { id: "dev-video", name: "synthetic.mp4", mimeType: "video/mp4", size: DEV_VIDEO_BYTES, parents: ["dev-single"] },
            { id: "dev-txt-folder", name: "txt", mimeType: folder, parents: ["dev-root"] },
            { id: "dev-txt", name: "001 - Video Sintetis.txt", mimeType: "text/plain", size: 96, parents: ["dev-txt-folder"] },
        ],
    }, null, 2)}\n`);
    return { fixtureDir: directory, folderUrl: "https://drive.google.com/drive/folders/dev-root" };
}

export async function seed(root: string): Promise<{ scheduleId: string; title: string }> {
    const runtime = await readRuntimeEnv(root);
    const secrets = await readSecrets(root);
    if (!runtime.YTVID_MUSE_DATABASE_URL || !secrets.MUSE_BRIDGE_SECRET) throw new Error("Run `start` first so the runtime environment exists.");
    const { fixtureDir, folderUrl } = await writeFixtures(root);
    const base = `http://127.0.0.1:${runtime.YTVID_MUSE_API_PORT}`;
    const owner = "muse-dev-owner";
    const call = (method: string, path: string, body?: unknown) => api(base, secrets.MUSE_BRIDGE_SECRET, owner, method, path, body);

    const youtube = await call("POST", "/settings/credentials", { provider: "google_youtube", label: "Synthetic YouTube" });
    const drive = await call("POST", "/settings/credentials", { provider: "google_drive", label: "Synthetic Drive" });
    const channel = await call("POST", "/channels", {
        youtubeChannelId: "UC-dev-synthetic",
        title: "Synthetic Channel",
        credentialId: youtube.id,
    });
    const account = await call("POST", "/drive-accounts", {
        credentialId: drive.id,
        label: "Synthetic Drive",
        providerAccountId: "dev-drive-account",
    });
    const dueAt = new Date(Date.now() - 60_000).toISOString();
    const schedule = await call("POST", "/schedules", {
        name: "Synthetic scheduled upload",
        channelId: channel.id,
        driveAccountId: account.id,
        folderUrl,
        sourceMode: "single_video",
        title: "Video Sintetis",
        description: "Deskripsi video sintetis untuk pengujian Muse.",
        tags: ["sintetis", "muse"],
        visibility: "private",
        timezone: "Asia/Jakarta",
        dueAt,
        recurrence: { kind: "none" },
    });
    process.stdout.write(`seeded dev-google fixtures at ${fixtureDir}\n`);
    return { scheduleId: String(schedule.id), title: String(schedule.title) };
}

async function runWorkerOnce(root: string): Promise<string> {
    const runtime = await readRuntimeEnv(root);
    const env = {
        ...process.env,
        ...runtime,
        YTVID_MUSE_HOME: root,
        YTVID_MUSE_DEV_GOOGLE: "1",
        YTVID_MUSE_DEV_GOOGLE_DIR: join(root, "dev-google"),
    };
    const { stdout, stderr } = await runFile(process.execPath, [join(appDirectory(), "apps", "worker", "src", "main.ts"), "--once"], {
        cwd: join(appDirectory(), "apps", "worker"),
        env,
        timeout: 120_000,
    }).catch((error: { stdout?: string; stderr?: string }) => ({ stdout: error.stdout ?? "", stderr: error.stderr ?? "" }));
    return `${stdout}${stderr}`;
}

async function report(root: string): Promise<string> {
    const runtime = await readRuntimeEnv(root);
    const pgBin = process.env.MUSE_PG_BIN || "/opt/homebrew/opt/postgresql@16/bin";
    const psql = (query: string) => runFile(join(pgBin, "psql"), [
        "-h", join(root, "data", "run"), "-p", runtime.YTVID_MUSE_PG_PORT || "55432",
        "-U", "postgres", "-d", "ytvid_muse", "-tAc", query,
    ]).then((result) => result.stdout.trim()).catch(() => "unavailable");
    const occurrences = await psql("select status || ' ' || coalesce(video_id,'-') from occurrences order by created_at");
    const outbox = await psql("select kind || ' ' || status from notification_outbox order by created_at");
    const uploads = await readdir(join(root, "dev-google", "uploads")).catch(() => [] as string[]);
    return JSON.stringify({ occurrences: occurrences.split("\n").filter(Boolean), outbox: outbox.split("\n").filter(Boolean), uploads }, null, 2);
}

const LAUNCHD_LABEL = "com.ytvid.muse";
const HOMEDIR = homedir();

async function installLocalAgent(appDir: string): Promise<{ root: string; plist: string }> {
    const root = join(HOMEDIR, ".ytvid-muse");
    await prepare({ root, appDir });
    const launchAgents = join(HOMEDIR, "Library", "LaunchAgents");
    await mkdir(launchAgents, { recursive: true });
    const plist = join(launchAgents, `${LAUNCHD_LABEL}.plist`);
    await writeFile(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key><array>
    <string>${process.execPath}</string>
    <string>${join(appDir, "scripts", "muse", "serve.mjs")}</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>YTVID_MUSE_HOME</key><string>${root}</string>
    <key>YTVID_MUSE_APP_DIR</key><string>${appDir}</string>
    <key>PATH</key><string>/opt/homebrew/bin:/opt/homebrew/opt/postgresql@16/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${join(root, "logs", "supervisor.log")}</string>
  <key>StandardErrorPath</key><string>${join(root, "logs", "supervisor.log")}</string>
</dict></plist>
`);
    const run = defaultRunCommand;
    await run("launchctl", ["unload", plist]);
    const loaded = await run("launchctl", ["load", "-w", plist]);
    if (loaded.code !== 0) throw new Error(`launchctl load failed: ${loaded.stderr.split("\n")[0]}`);
    return { root, plist };
}

async function uninstallLocalAgent(): Promise<boolean> {
    const plist = join(HOMEDIR, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
    const run = defaultRunCommand;
    const unloaded = await run("launchctl", ["unload", "-w", plist]);
    await rm(plist, { force: true });
    return unloaded.code === 0;
}

export async function main(argv: string[]): Promise<number> {
    const command = argv[0] || "status";
    const root = safeRoot(process.env.YTVID_MUSE_HOME || join(appDirectory(), ".runtime-home"));
    const run = defaultRunCommand;
    try {
        if (command === "start") {
            const state = await prepare(context(root));
            const pids = await startProcesses(context(root));
            process.stdout.write(`${JSON.stringify({ ...state, pids }, null, 2)}\n`);
            return 0;
        }
        if (command === "stop") {
            const stopped = await stopProcesses(root);
            await run("pg_ctl", ["-D", join(root, "data", "postgres"), "stop", "-m", "fast"]);
            await run("redis-cli", ["-p", (await readRuntimeEnv(root)).YTVID_MUSE_REDIS_PORT || "56379", "shutdown", "nosave"]);
            process.stdout.write(`stopped ${stopped} runtime process(es)\n`);
            return 0;
        }
        if (command === "status") {
            const checks = await runtimeChecks(root, run);
            console.log(formatReport(checks));
            return checks.some((check) => check.status === "failed") ? 1 : 0;
        }
        if (command === "install-local") {
            const installed = await installLocalAgent(appDirectory());
            process.stdout.write(`${JSON.stringify(installed, null, 2)}\n`);
            return 0;
        }
        if (command === "uninstall-local") {
            const removed = await uninstallLocalAgent();
            process.stdout.write(`launch agent removed: ${removed}\n`);
            return 0;
        }
        if (command === "seed") {
            const seeded = await seed(root);
            process.stdout.write(`${JSON.stringify(seeded, null, 2)}\n`);
            return 0;
        }
        if (command === "demo") {
            await prepare(context(root));
            await startProcesses(context(root));
            const seeded = await seed(root);
            const worker = await runWorkerOnce(root);
            process.stdout.write(worker);
            process.stdout.write(`${await report(root)}\n`);
            process.stdout.write(`schedule ${seeded.scheduleId} (${seeded.title}) demo complete\n`);
            return 0;
        }
        process.stdout.write("usage: dev.mjs <start|stop|status|seed|demo|install-local|uninstall-local>\n");
        return 2;
    } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
    }
}
