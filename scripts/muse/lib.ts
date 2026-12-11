/**
 * Shared helpers for Muse-local operations. Everything is injectable so the
 * installer and lifecycle scripts can be tested without touching the host.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

export const WORKSPACE_DIRS = ["bootstrap", "data", "downloads", "logs"] as const;

export interface Check {
    name: string;
    status: "passed" | "failed" | "untested";
    detail: string;
}

export interface RunResult {
    code: number;
    stdout: string;
    stderr: string;
}

export type RunCommand = (command: string, args: string[]) => Promise<RunResult>;

export async function defaultRunCommand(command: string, args: string[]): Promise<RunResult> {
    try {
        const { spawn } = await import("node:child_process");
        return await new Promise<RunResult>((resolvePromise) => {
            const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
            const stdout: Buffer[] = [];
            const stderr: Buffer[] = [];
            child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
            child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
            child.on("error", () => resolvePromise({ code: 127, stdout: "", stderr: `${command} not available` }));
            child.on("close", (code) => resolvePromise({
                code: code ?? 1,
                stdout: Buffer.concat(stdout).toString("utf8"),
                stderr: Buffer.concat(stderr).toString("utf8"),
            }));
        });
    } catch {
        return { code: 127, stdout: "", stderr: `${command} not available` };
    }
}

export async function exists(path: string): Promise<boolean> {
    try {
        await stat(path);
        return true;
    } catch {
        return false;
    }
}

export async function ensureWorkspace(root: string): Promise<string[]> {
    const created: string[] = [];
    for (const dir of WORKSPACE_DIRS) {
        const path = join(root, dir);
        if (!(await exists(path))) {
            await mkdir(path, { recursive: true, mode: 0o700 });
            created.push(dir);
        }
        await chmod(path, 0o700);
    }
    return created;
}

/** Generate-or-preserve the private key file; existing secrets are never replaced. */
export async function ensureSecrets(root: string): Promise<{ path: string; created: boolean }> {
    const path = join(root, "bootstrap", "secrets.env");
    if (await exists(path)) {
        await chmod(path, 0o600);
        return { path, created: false };
    }
    const values = {
        TOKENS_MASTER_KEY: randomBytes(32).toString("hex"),
        MUSE_BRIDGE_SECRET: randomBytes(32).toString("hex"),
        QUEUE_PREFIX: `ytvid-muse-${createHash("sha256").update(root).digest("hex").slice(0, 12)}`,
    };
    await writeFile(path, `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n")}\n`, { mode: 0o600 });
    await chmod(path, 0o600);
    return { path, created: true };
}

export function safeRoot(value: string): string {
    const resolved = resolve(value);
    if (resolved === "/" || resolved === resolve(process.env.HOME || "")) throw new Error("Refusing to use an unsafely broad workspace root");
    return resolved;
}

export interface Manifest {
    version: 1;
    root: string;
    ownedResources: Array<{ kind: "directory" | "service" | "database" | "queue"; name: string; detail: string }>;
    updatedAt: string;
}

export async function readManifest(root: string): Promise<Manifest | null> {
    try {
        return JSON.parse(await readFile(join(root, "bootstrap", "manifest.json"), "utf8")) as Manifest;
    } catch {
        return null;
    }
}

export async function writeManifest(root: string, manifest: Manifest): Promise<void> {
    await mkdir(join(root, "bootstrap"), { recursive: true, mode: 0o700 });
    await writeFile(join(root, "bootstrap", "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

export function formatReport(checks: Array<{ name: string; status: "passed" | "failed" | "untested"; detail: string }>): string {
    const lines = checks.map((check) => `${check.status === "passed" ? "PASS" : check.status === "failed" ? "FAIL" : "UNTESTED"} ${check.name}: ${check.detail}`);
    const failed = checks.filter((check) => check.status === "failed").length;
    const untested = checks.filter((check) => check.status === "untested").length;
    lines.push(`Summary: ${checks.length - failed - untested} passed, ${failed} failed, ${untested} untested`);
    return lines.join("\n");
}
