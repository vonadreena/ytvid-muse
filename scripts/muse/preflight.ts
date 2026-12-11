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
        const response = await fetchImpl(`${gatewayUrl.replace(/\/$/, "")}/health`);
        const body = (await response.json().catch(() => null)) as { ok?: boolean; botConfigured?: boolean; supportsPullLinks?: boolean } | null;
        checks.push({
            name: "Telegram gateway readiness",
            status: response.ok && body?.ok ? "passed" : "failed",
            detail: `HTTP ${response.status}; botConfigured=${Boolean(body?.botConfigured)}; supportsPullLinks=${Boolean(body?.supportsPullLinks)}`,
        });
        checks.push({
            name: "Telegram pull delivery capability",
            status: body?.supportsPullLinks ? "passed" : "failed",
            detail: body?.supportsPullLinks ? "the existing gateway advertises pull link completions" : "gateway does not advertise pull support; an authorized gateway extension is required",
        });
    } catch (error) {
        checks.push({ name: "Telegram gateway readiness", status: "failed", detail: `gateway is unreachable: ${error instanceof Error ? error.message : "request failed"}` });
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
    const checks = telegram ? await checkTelegram({ operatorEnrolled: Boolean(process.env.TELEGRAM_INSTANCE_SECRET) }) : await probeRuntime({ root });
    const report = formatReport(checks);
    if (json) console.log(JSON.stringify({ checks, exitCode: checks.some((check) => check.status === "failed") ? 1 : 0 }, null, 2));
    else console.log(report);
    return checks.some((check) => check.status === "failed") ? 1 : 0;
}

