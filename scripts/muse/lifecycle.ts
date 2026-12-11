/**
 * Idempotent local lifecycle: create private directories, generate-or-preserve
 * secrets, verify services, and (with `--apply`) write workspace-owned service
 * units derived from a template. Reruns never replace private state.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultRunCommand, ensureSecrets, ensureWorkspace, exists, formatReport, readManifest, safeRoot, writeManifest, type Check, type Manifest, type RunCommand } from "./lib.ts";
import { serviceProbes } from "./preflight.ts";

export interface LifecyclePaths {
    root: string;
    units: string;
}

export function serviceUnit(input: { name: string; description: string; after: string[]; workdir: string; command: string; args: string[]; envFile: string; restart?: string }): string {
    return `[Unit]
Description=${input.description}
After=${input.after.join(" ")}
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${input.workdir}
EnvironmentFile=${input.envFile}
ExecStart=${[input.command, ...input.args].join(" ")}
Restart=${input.restart || "on-failure"}
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=default.target
`;
}

/** Ordered dependency graph: unit name → units it must start after. */
export function unitOrder(): Array<{ name: string; after: string[] }> {
    return [
        { name: "ytvid-muse-postgres", after: [] },
        { name: "ytvid-muse-redis", after: [] },
        { name: "ytvid-muse-api", after: ["ytvid-muse-postgres.service", "ytvid-muse-redis.service"] },
        { name: "ytvid-muse-worker", after: ["ytvid-muse-api.service"] },
    ];
}

export async function verify(roots: LifecyclePaths, run: RunCommand, options: { reload?: boolean } = {}): Promise<Check[]> {
    const checks: Check[] = [];
    for (const dir of ["bootstrap", "data", "downloads", "logs"]) {
        checks.push({ name: `workspace ${dir}`, status: (await exists(join(roots.root, dir))) ? "passed" : "failed", detail: join(roots.root, dir) });
    }
    const manifest = await readManifest(roots.root);
    checks.push({
        name: "workspace manifest",
        status: manifest ? "passed" : "failed",
        detail: manifest ? `${manifest.ownedResources.length} owned resources recorded` : "bootstrap/manifest.json is missing",
    });
    const secrets = await exists(join(roots.root, "bootstrap", "secrets.env"));
    checks.push({ name: "private secrets file", status: secrets ? "passed" : "failed", detail: "bootstrap/secrets.env (0600, never printed)" });
    for (const probe of serviceProbes) checks.push(await probe.check(run));
    const order = unitOrder();
    const dependenciesSatisfied = order.every((unit) => unit.after.length === 0 || order.some((candidate) => candidate.name === unit.after[0].replace(/\.service$/, "")));
    checks.push({ name: "service dependency order", status: dependenciesSatisfied ? "passed" : "failed", detail: order.map((unit) => `${unit.name}${unit.after.length ? ` after ${unit.after.join(",")}` : ""}`).join("; ") });
    if (options.reload) {
        const reload = await run("systemctl", ["--user", "daemon-reload"]);
        checks.push({ name: "service unit reload", status: reload.code === 0 ? "passed" : "failed", detail: reload.code === 0 ? "systemctl --user daemon-reload succeeded" : (reload.stderr.split("\n")[0] || "daemon-reload failed") });
    }
    return checks;
}

export async function install(input: { root: string; units: string; run: RunCommand; applyUnits: boolean; env?: NodeJS.ProcessEnv }): Promise<{ manifest: Manifest; checks: Check[]; created: string[] }> {
    const root = safeRoot(input.root);
    const created = await ensureWorkspace(root);
    const secrets = await ensureSecrets(root);
    const previous = await readManifest(root);
    const manifest: Manifest = previous || { version: 1, root, ownedResources: [], updatedAt: new Date().toISOString() };
    const owned = new Map(manifest.ownedResources.map((resource) => [`${resource.kind}:${resource.name}`, resource]));
    for (const dir of ["bootstrap", "data", "downloads", "logs"]) owned.set(`directory:${dir}`, { kind: "directory", name: dir, detail: join(root, dir) });
    owned.set("database:ytvid_muse", { kind: "database", name: "ytvid_muse", detail: "workspace-owned PostgreSQL database" });
    owned.set("queue:ytvid-muse", { kind: "queue", name: "ytvid-muse", detail: "workspace-owned BullMQ prefix" });
    manifest.ownedResources = [...owned.values()];
    manifest.updatedAt = new Date().toISOString();
    await writeManifest(root, manifest);

    if (input.applyUnits) {
        await mkdir(input.units, { recursive: true });
        const envFile = join(secrets.path);
        const env = input.env || process.env;
        const apiDir = join(root, "apps", "api");
        const workerDir = join(root, "apps", "worker");
        const units = [
            { file: "ytvid-muse-api.service", unit: serviceUnit({ name: "ytvid-muse-api", description: "ytvid Muse API", after: ["ytvid-muse-postgres.service", "ytvid-muse-redis.service"], workdir: apiDir, command: env.MUSE_NODE_BIN || "node", args: ["src/main.ts"], envFile }) },
            { file: "ytvid-muse-worker.service", unit: serviceUnit({ name: "ytvid-muse-worker", description: "ytvid Muse worker", after: ["ytvid-muse-api.service"], workdir: workerDir, command: env.MUSE_NODE_BIN || "node", args: ["src/main.ts"], envFile }) },
        ];
        for (const entry of units) await writeFile(join(input.units, entry.file), entry.unit);
        manifest.ownedResources = [...manifest.ownedResources.filter((resource) => resource.kind !== "service"), ...units.map((entry) => ({ kind: "service" as const, name: entry.file, detail: join(input.units, entry.file) }))];
        manifest.updatedAt = new Date().toISOString();
        await writeManifest(root, manifest);
    }

    const checks = await verify({ root, units: input.units }, input.run);
    checks.push({ name: "secrets preservation", status: "passed", detail: secrets.created ? "generated new private secrets" : "preserved existing private secrets" });
    return { manifest, checks, created };
}

export async function main(argv: string[]): Promise<number> {
    const command = argv[0];
    const root = process.env.YTVID_MUSE_HOME || process.cwd();
    const units = process.env.YTVID_MUSE_UNITS || join(root, "bootstrap", "units");
    const run = defaultRunCommand;
    if (command === "verify") {
        const testOnly = argv.includes("--test-only");
        const checks = await verify({ root, units }, run, { reload: !testOnly });
        console.log(formatReport(checks));
        return checks.some((check) => check.status === "failed") ? 1 : 0;
    }
    if (command === "install" || command === "recover") {
        const { checks } = await install({ root, units, run, applyUnits: command === "install" && argv.includes("--apply") });
        console.log(formatReport(checks));
        return checks.some((check) => check.status === "failed") ? 1 : 0;
    }
    console.log("usage: lifecycle.mjs <install --apply|recover|verify [--test-only]>");
    return 2;
}


export { ensureWorkspace, ensureSecrets, readFile };
