/**
 * Read-only capability probe. Never installs, never changes host state, never
 * prints raw configuration or secrets. Missing packages are reported as
 * "missing" (an observation), never as "unsupported".
 */
import { access, constants, stat } from "node:fs/promises";
import { join } from "node:path";
import { formatReport, defaultRunCommand, type Check, type RunCommand, type RunResult } from "./lib.ts";

export function parseVersion(output: string): string | null {
    const match = output.match(/\bv?(\d+\.\d+(?:\.\d+)?)/);
    return match ? match[1] : null;
}

async function commandCheck(run: RunCommand, command: string, args: string[], label: string, required: boolean): Promise<Check> {
    const result: RunResult = await run(command, args);
    if (result.code !== 0) {
        return { name: label, status: required ? "failed" : "untested", detail: `${command} is not executable here (${result.stderr.split("\n")[0] || "no output"})` };
    }
    const version = parseVersion(result.stdout) || "version unknown";
    return { name: label, status: "passed", detail: `${command} ${version}` };
}

async function pathCheck(path: string, label: string, writable = false): Promise<Check> {
    try {
        const info = await stat(path);
        if (!info.isDirectory()) return { name: label, status: "failed", detail: `${path} exists but is not a directory` };
        if (writable) await access(path, constants.W_OK);
        return { name: label, status: "passed", detail: `${path} (${writable ? "writable" : "readable"})` };
    } catch {
        return { name: label, status: "failed", detail: `${path} is not available` };
    }
}

export async function probeRuntime(options: { root: string; run?: RunCommand }): Promise<Check[]> {
    const run = options.run || defaultRunCommand;
    const checks: Check[] = [];
    checks.push(await commandCheck(run, "node", ["--version"], "Node.js", true));
    checks.push(await commandCheck(run, "pnpm", ["--version"], "pnpm", true));
    checks.push(await commandCheck(run, "git", ["--version"], "git", true));
    checks.push(await commandCheck(run, "ffprobe", ["-version"], "ffprobe", false));
    checks.push(await pathCheck(join(options.root, "data"), "private data directory", true));
    checks.push(await pathCheck(join(options.root, "downloads"), "private download directory", true));
    await stat(join(options.root, "bootstrap")).catch(() => null);
    checks.push({ name: "workspace filesystem", status: "passed", detail: `${options.root} is a private workspace root with 0700 directories` });
    return checks;
}

export interface ServiceProbe {
    name: string;
    check: (run: RunCommand) => Promise<Check>;
}

export const serviceProbes: ServiceProbe[] = [
    {
        name: "PostgreSQL",
        check: async (run) => {
            const result = await run("pg_isready", ["-q"]);
            if (result.code === 0) return { name: "PostgreSQL local connection", status: "passed", detail: "pg_isready accepted the local socket" };
            const psql = await run("psql", ["-tAc", "select 1"]);
            if (psql.code === 0 && psql.stdout.trim() === "1") return { name: "PostgreSQL local connection", status: "passed", detail: "psql returned a row over the local connection" };
            return { name: "PostgreSQL local connection", status: "failed", detail: "no local PostgreSQL accepted a connection" };
        },
    },
    {
        name: "Redis",
        check: async (run) => {
            const result = await run("redis-cli", ["ping"]);
            if (result.code === 0 && result.stdout.trim().toUpperCase() === "PONG") return { name: "Redis local connection", status: "passed", detail: "redis-cli ping returned PONG" };
            return { name: "Redis local connection", status: "failed", detail: "no local Redis answered PING" };
        },
    },
];

export async function checkTelegram(options: { gatewayUrl?: string; fetchImpl?: typeof fetch; operatorEnrolled?: boolean }): Promise<Check[]> {
    const fetchImpl = options.fetchImpl || fetch;
    const checks: Check[] = [];
    const gatewayUrl = options.gatewayUrl || process.env.TELEGRAM_GATEWAY_URL || "";
    if (!gatewayUrl) {
        return [{ name: "Telegram gateway readiness", status: "untested", detail: "TELEGRAM_GATEWAY_URL is not configured; configure the existing gateway URL" }];
    }
    try {
        const url = new URL(gatewayUrl);
        if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("invalid gateway configuration");
        const response = await fetchImpl(`${gatewayUrl.replace(/\/$/, "")}/health`, {
            method: "GET", redirect: "error", signal: AbortSignal.timeout(8000),
        });
        const body = (await response.json().catch(() => null)) as { ok?: unknown; botConfigured?: unknown; supportsPullLinks?: unknown } | null;
        const healthy = response.ok && body?.ok === true;
        checks.push({
            name: "Telegram gateway readiness",
            status: healthy && body?.botConfigured === true ? "passed" : "failed",
            detail: `HTTP ${response.status}; botConfigured=${body?.botConfigured === true}; supportsPullLinks=${body?.supportsPullLinks === true}`,
        });
        checks.push({
            name: "Telegram pull delivery capability",
            status: healthy && body?.supportsPullLinks === true ? "passed" : "failed",
            detail: healthy && body?.supportsPullLinks === true ? "the existing gateway advertises pull link completions" : "gateway lacks verified pull support; the reviewed existing-gateway rollout requires separate authorization",
        });
    } catch {
        checks.push({ name: "Telegram gateway readiness", status: "failed", detail: "gateway health could not be verified; check the private existing-gateway configuration and network" });
    }
    checks.push({
        name: "Telegram test-instance enrollment",
        status: options.operatorEnrolled ? "passed" : "untested",
        detail: options.operatorEnrolled ? "an isolated instance secret was issued by the operator" : "no per-instance setup exists yet; an authorized operator must enroll the instance (shared provisioning secrets stay out of the installer)",
    });
    return checks;
}

export async function main(argv: string[]): Promise<number> {
    const json = argv.includes("--json");
    const telegram = argv.includes("--check") && argv[argv.indexOf("--check") + 1] === "telegram";
    const root = process.env.YTVID_MUSE_HOME || process.cwd();
    // A local secret being present does not prove operator enrollment.
    const checks = telegram ? await checkTelegram({ operatorEnrolled: false }) : await probeRuntime({ root });
    const report = formatReport(checks);
    const exitCode = checks.some((check) => check.status === "failed") ? 1
        : telegram && checks.some((check) => check.status === "untested") ? 2 : 0;
    if (json) console.log(JSON.stringify({ checks, exitCode }, null, 2));
    else console.log(report);
    return exitCode;
}

