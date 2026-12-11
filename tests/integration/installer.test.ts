import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { install } from "../../scripts/muse/lifecycle.ts";
import { health } from "../../scripts/muse/check.ts";
import type { RunCommand, RunResult } from "../../scripts/muse/lib.ts";

function runnable(overrides: Record<string, RunResult> = {}): RunCommand {
    return async (command, args) => {
        const key = `${command} ${args[0] ?? ""}`.trim();
        if (overrides[key]) return overrides[key];
        if (command === "pg_isready" || command === "redis-cli" || command === "systemctl" || command === "curl") {
            return { code: 0, stdout: command === "redis-cli" ? "PONG" : "active\n", stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
    };
}

async function root(t: { after(fn: () => Promise<void>): void }): Promise<{ root: string; units: string }> {
    const base = await mkdtemp(join(tmpdir(), "ytvid-muse-installer-"));
    t.after(() => rm(base, { recursive: true, force: true }));
    return { root: join(base, "install"), units: join(base, "units") };
}

test("installer binds the workspace, records queue/database identity, and reports real health", async (t) => {
    const paths = await root(t);
    const result = await install({ ...paths, run: runnable(), applyUnits: true });
    const manifest = JSON.parse(await readFile(join(paths.root, "bootstrap", "manifest.json"), "utf8")) as { ownedResources: Array<{ kind: string; name: string }> };
    assert.deepEqual(manifest.ownedResources.filter((resource) => resource.kind === "queue").map((resource) => resource.name), ["ytvid-muse"]);
    assert.deepEqual(manifest.ownedResources.filter((resource) => resource.kind === "database").map((resource) => resource.name), ["ytvid_muse"]);
    assert.equal(result.checks.some((check) => check.status === "failed"), false);
    const healthChecks = await health(paths.root, paths.units, runnable());
    assert.equal(healthChecks.find((check) => check.name === "API health")?.status, "passed");
    const mode = (await stat(join(paths.root, "data"))).mode & 0o777;
    assert.equal(mode, 0o700);
});

test("an interrupted install is repaired on rerun without duplicating resources", async (t) => {
    const paths = await root(t);
    const failing: RunCommand = async (command, args) => {
        if (command === "pg_isready") return { code: 1, stdout: "", stderr: "not ready" };
        return runnable()(command, args);
    };
    const partial = await install({ ...paths, run: failing, applyUnits: true });
    assert.ok(partial.checks.some((check) => check.name === "PostgreSQL local connection" && check.status === "failed"));
    const repaired = await install({ ...paths, run: runnable(), applyUnits: true });
    assert.equal(repaired.checks.some((check) => check.status === "failed"), false);
    assert.deepEqual(repaired.created, []);
    const manifest = JSON.parse(await readFile(join(paths.root, "bootstrap", "manifest.json"), "utf8")) as { ownedResources: Array<{ kind: string; name: string }> };
    assert.equal(manifest.ownedResources.filter((resource) => resource.kind === "service").length, 2);
    assert.equal(manifest.ownedResources.filter((resource) => resource.kind === "directory").length, 4);
    const secrets = await readFile(join(paths.root, "bootstrap", "secrets.env"), "utf8");
    assert.match(secrets, /TOKENS_MASTER_KEY=[a-f0-9]{64}/);
});

test("health refuses to claim success when required services are down", async (t) => {
    const paths = await root(t);
    await install({ ...paths, run: runnable(), applyUnits: false });
    const down: RunCommand = async (command, args) => {
        if (command === "redis-cli" || command === "pg_isready" || command === "curl") return { code: 1, stdout: "", stderr: "down" };
        return runnable()(command, args);
    };
    const checks = await health(paths.root, paths.units, down);
    assert.equal(checks.find((check) => check.name === "Redis local connection")?.status, "failed");
    assert.equal(checks.find((check) => check.name === "API health")?.status, "failed");
});
