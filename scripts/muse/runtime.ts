/**
 * Workspace-local service bootstrap: a private PostgreSQL cluster, a private
 * Redis instance, applied migrations, and API/worker processes. Every resource
 * lives under the installation root and is recorded, so stop/start never touch
 * host services.
 */
import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import { access, chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { defaultRunCommand, exists, readManifest, writeManifest, type Check, type RunCommand } from "./lib.ts";

export interface RuntimeOptions {
    root: string;
    /** Checkout that contains apps/ and packages/. */
    appDir: string;
    run?: RunCommand;
    env?: NodeJS.ProcessEnv;
}

export interface RuntimeState {
    databaseUrl: string;
    redisUrl: string;
    apiPort: number;
    pgPort: number;
    redisPort: number;
    startedServices: string[];
}

function parseEnvFile(text: string): Record<string, string> {
    const values: Record<string, string> = {};
    for (const line of text.split("\n")) {
        const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
        if (match) values[match[1]] = match[2];
    }
    return values;
}

export async function readRuntimeEnv(root: string): Promise<Record<string, string>> {
    try {
        return parseEnvFile(await readFile(join(root, "bootstrap", "runtime.env"), "utf8"));
    } catch {
        return {};
    }
}

export async function readSecrets(root: string): Promise<Record<string, string>> {
    try {
        return parseEnvFile(await readFile(join(root, "bootstrap", "secrets.env"), "utf8"));
    } catch {
        return {};
    }
}

async function findPostgresBin(run: RunCommand, env: NodeJS.ProcessEnv): Promise<string | null> {
    if (env.MUSE_PG_BIN) return env.MUSE_PG_BIN;
    const config = await run("pg_config", ["--bindir"]);
    if (config.code === 0 && config.stdout.trim()) return config.stdout.trim();
    for (const candidate of [
        "/opt/homebrew/opt/postgresql@16/bin",
        "/usr/local/opt/postgresql@16/bin",
        "/usr/lib/postgresql/16/bin",
        "/usr/lib/postgresql/15/bin",
    ]) {
        try {
            await access(join(candidate, "initdb"), constants.X_OK);
            return candidate;
        } catch {
            // try the next installation
        }
    }
    return null;
}

async function waitFor(run: RunCommand, command: string, args: string[], attempts = 40): Promise<boolean> {
    for (let index = 0; index < attempts; index += 1) {
        const result = await run(command, args);
        if (result.code === 0) return true;
        const pause = Promise.withResolvers<void>();
        setTimeout(pause.resolve, 250);
        await pause.promise;
    }
    return false;
}

function spawnDetached(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; log: string }): number {
    const logFd = openSync(options.log, "a");
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ["ignore", logFd, logFd] });
    child.unref();
    return child.pid ?? 0;
}

/**
 * Ensure the private PostgreSQL/Redis instances are running and the schema is
 * applied. Returns connection URLs plus the services actually started.
 */
export async function bootstrapServices(options: RuntimeOptions): Promise<RuntimeState> {
    const run = options.run ?? defaultRunCommand;
    const env = options.env ?? process.env;
    const root = options.root;
    const pgPort = Number(env.YTVID_MUSE_PG_PORT || 55432);
    const redisPort = Number(env.YTVID_MUSE_REDIS_PORT || 56379);
    const apiPort = Number(env.YTVID_MUSE_API_PORT || 4321);
    const started: string[] = [];

    const pgBin = await findPostgresBin(run, env);
    if (!pgBin) throw new Error("PostgreSQL binaries are missing. Install PostgreSQL in the guest or set MUSE_PG_BIN.");
    const pgData = join(root, "data", "postgres");
    const pgRun = join(root, "data", "run");
    await mkdir(pgData, { recursive: true, mode: 0o700 });
    await mkdir(pgRun, { recursive: true, mode: 0o700 });

    if (!(await exists(join(pgData, "PG_VERSION")))) {
        const init = await run(join(pgBin, "initdb"), ["-D", pgData, "-U", "postgres", "--auth=trust", "--encoding=UTF8"]);
        if (init.code !== 0) throw new Error(`initdb failed: ${init.stderr.split("\n")[0] || "unknown error"}`);
        started.push("postgres-initdb");
    }
    if (!(await waitFor(run, join(pgBin, "pg_isready"), ["-h", pgRun, "-p", String(pgPort)], 1))) {
        const start = await run(join(pgBin, "pg_ctl"), ["-D", pgData, "-o", `-p ${pgPort} -k ${pgRun} -h 127.0.0.1`, "-l", join(root, "logs", "postgres.log"), "start"]);
        if (start.code !== 0) throw new Error(`postgres start failed: ${start.stderr.split("\n")[0] || start.stdout.split("\n")[0]}`);
        const ready = await waitFor(run, join(pgBin, "pg_isready"), ["-h", pgRun, "-p", String(pgPort)]);
        if (!ready) throw new Error("PostgreSQL did not become ready");
        started.push("postgres");
    }

    const psql = (args: string[]) => run(join(pgBin, "psql"), ["-h", "127.0.0.1", "-p", String(pgPort), "-U", "postgres", ...args]);
    const databaseUrl = `postgres://postgres@127.0.0.1:${pgPort}/ytvid_muse`;
    const existsDb = await psql(["-tAc", "select 1 from pg_database where datname='ytvid_muse'"]);
    if (existsDb.stdout.trim() !== "1") await psql(["-c", "create database ytvid_muse"]);

    const migrationsDir = join(options.appDir, "packages", "shared", "src", "db", "migrations");
    const migrationFiles = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
    for (const file of migrationFiles) {
        const applied = await psql(["-d", "ytvid_muse", "-v", "ON_ERROR_STOP=1", "-q", "-f", join(migrationsDir, file)]);
        if (applied.code !== 0) throw new Error(`migration ${file} failed: ${applied.stderr.split("\n")[0]}`);
    }

    const redisBin = env.MUSE_REDIS_BIN || "redis-server";
    await mkdir(join(root, "data", "redis"), { recursive: true, mode: 0o700 });
    const redisReady = await waitFor(run, "redis-cli", ["-p", String(redisPort), "ping"], 1);
    if (!redisReady) {
        const start = await run(redisBin, [
            "--port", String(redisPort),
            "--dir", join(root, "data", "redis"),
            "--daemonize", "yes",
            "--pidfile", join(root, "bootstrap", "redis.pid"),
            "--logfile", join(root, "logs", "redis.log"),
            "--save", "",
            "--appendonly", "no",
        ]);
        if (start.code !== 0) throw new Error(`redis start failed: ${start.stderr.split("\n")[0] || start.stdout.split("\n")[0]}`);
        const ready = await waitFor(run, "redis-cli", ["-p", String(redisPort), "ping"]);
        if (!ready) throw new Error("Redis did not become ready");
        started.push("redis");
    }

    const secrets = await readSecrets(root);
    const runtimeEnv = [
        `YTVID_MUSE_DATABASE_URL=${databaseUrl}`,
        `YTVID_MUSE_REDIS_URL=redis://127.0.0.1:${redisPort}`,
        `YTVID_MUSE_API_PORT=${apiPort}`,
        `MUSE_BRIDGE_SECRET=${secrets.MUSE_BRIDGE_SECRET ?? ""}`,
        `TOKENS_MASTER_KEY=${secrets.TOKENS_MASTER_KEY ?? ""}`,
        `YTVID_MUSE_WORKER_ID=worker-local`,
        `YTVID_MUSE_DOWNLOAD_ROOT=${join(root, "downloads")}`,
        `TELEGRAM_GATEWAY_URL=${env.TELEGRAM_GATEWAY_URL ?? ""}`,
        `TELEGRAM_INSTANCE_KEY=${env.TELEGRAM_INSTANCE_KEY ?? ""}`,
        `TELEGRAM_INSTANCE_SECRET=${env.TELEGRAM_INSTANCE_SECRET ?? ""}`,
        `TELEGRAM_BOT_USERNAME=${env.TELEGRAM_BOT_USERNAME ?? ""}`,
        `YTVID_MUSE_DEV_GOOGLE=${env.YTVID_MUSE_DEV_GOOGLE ?? "0"}`,
        `YTVID_MUSE_DEV_GOOGLE_DIR=${env.YTVID_MUSE_DEV_GOOGLE_DIR ?? join(root, "dev-google")}`,
        `YTVID_MUSE_API_SOCKET=${env.YTVID_MUSE_API_SOCKET ?? ""}`,
        `GOOGLE_CLIENT_ID=${env.GOOGLE_CLIENT_ID ?? ""}`,
        `GOOGLE_CLIENT_SECRET=${env.GOOGLE_CLIENT_SECRET ?? ""}`,
        `GOOGLE_REDIRECT_URI=${env.GOOGLE_REDIRECT_URI ?? ""}`,
    ].join("\n");
    const envPath = join(root, "bootstrap", "runtime.env");
    await writeFile(envPath, `${runtimeEnv}\n`, { mode: 0o600 });
    await chmod(envPath, 0o600);

    const manifest = await readManifest(root);
    if (manifest) {
        const owned = new Map(manifest.ownedResources.map((resource) => [`${resource.kind}:${resource.name}`, resource]));
        owned.set("service:postgres", { kind: "service", name: "postgres", detail: `workspace cluster on port ${pgPort}` });
        owned.set("service:redis", { kind: "service", name: "redis", detail: `workspace instance on port ${redisPort}` });
        manifest.ownedResources = [...owned.values()];
        manifest.updatedAt = new Date().toISOString();
        await writeManifest(root, manifest);
    }

    return { databaseUrl, redisUrl: `redis://127.0.0.1:${redisPort}`, apiPort, pgPort, redisPort, startedServices: started };
}

function runtimeEnvironment(root: string, extra: Record<string, string>): NodeJS.ProcessEnv {
    return { ...process.env, ...extra, YTVID_MUSE_HOME: root };
}

function isAlive(pid: number): boolean {
    if (!pid) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

export async function startProcesses(options: RuntimeOptions): Promise<{ api: number; worker: number }> {
    try {
        const current = JSON.parse(await readFile(join(options.root, "bootstrap", "processes.json"), "utf8")) as { api?: number; worker?: number };
        if (isAlive(current.api ?? 0) && isAlive(current.worker ?? 0)) {
            return { api: current.api as number, worker: current.worker as number };
        }
    } catch {
        // no recorded processes yet
    }
    const runtime = await readRuntimeEnv(options.root);
    const env = runtimeEnvironment(options.root, runtime);
    const logs = join(options.root, "logs");
    await mkdir(logs, { recursive: true, mode: 0o700 });
    const api = spawnDetached(process.execPath, ["src/main.ts"], {
        cwd: join(options.appDir, "apps", "api"),
        env,
        log: join(logs, "api.log"),
    });
    const worker = spawnDetached(process.execPath, ["src/main.ts"], {
        cwd: join(options.appDir, "apps", "worker"),
        env,
        log: join(logs, "worker.log"),
    });
    const pids = { api, worker };
    await writeFile(join(options.root, "bootstrap", "processes.json"), `${JSON.stringify(pids, null, 2)}\n`);
    const run = options.run ?? defaultRunCommand;
    await waitFor(run, "curl", ["-fsS", `http://127.0.0.1:${runtime.YTVID_MUSE_API_PORT || 4321}/health`]);
    return pids;
}

export async function stopProcesses(root: string): Promise<number> {
    let stopped = 0;
    try {
        const pids = JSON.parse(await readFile(join(root, "bootstrap", "processes.json"), "utf8")) as Record<string, number>;
        for (const pid of Object.values(pids)) {
            if (!pid) continue;
            try {
                process.kill(pid, "SIGTERM");
                stopped += 1;
            } catch {
                // already stopped
            }
        }
    } catch {
        // no runtime processes recorded
    }
    return stopped;
}

export async function runtimeChecks(root: string, run: RunCommand): Promise<Check[]> {
    const runtime = await readRuntimeEnv(root);
    const apiPort = runtime.YTVID_MUSE_API_PORT || "4321";
    const checks: Check[] = [];
    const api = await run("curl", ["-fsS", "--max-time", "3", `http://127.0.0.1:${apiPort}/health`]);
    checks.push({ name: "api process", status: api.code === 0 ? "passed" : "failed", detail: api.code === 0 ? api.stdout.trim() : "API /health did not respond" });
    const pg = await run("pg_isready", ["-h", "127.0.0.1", "-p", runtime.YTVID_MUSE_PG_PORT || "55432"]);
    checks.push({ name: "postgres process", status: pg.code === 0 ? "passed" : "failed", detail: pg.code === 0 ? "workspace cluster accepts connections" : "workspace cluster is not running" });
    const redis = await run("redis-cli", ["-p", runtime.YTVID_MUSE_REDIS_PORT || "56379", "ping"]);
    checks.push({ name: "redis process", status: redis.code === 0 ? "passed" : "failed", detail: redis.code === 0 ? "workspace Redis answered PING" : "workspace Redis is not running" });
    return checks;
}
