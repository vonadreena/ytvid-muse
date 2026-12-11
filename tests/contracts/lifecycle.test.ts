import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ensureSecrets, ensureWorkspace, readManifest, safeRoot } from "../../scripts/muse/lib.ts";
import { install, serviceUnit, unitOrder, verify } from "../../scripts/muse/lifecycle.ts";
import { health } from "../../scripts/muse/check.ts";
import { fetchRevision } from "../../scripts/muse/install.ts";
import { checkTelegram, parseVersion, probeRuntime } from "../../scripts/muse/preflight.ts";
import { scenarioEvidence, scenarioNeedsOperatorAction, runScenario } from "../../scripts/muse/verify.ts";
import type { RunCommand, RunResult } from "../../scripts/muse/lib.ts";

function fakeRun(overrides: Record<string, RunResult> = {}): { run: RunCommand; calls: Array<{ command: string; args: string[] }> } {
    const calls: Array<{ command: string; args: string[] }> = [];
    const run: RunCommand = async (command, args) => {
        calls.push({ command, args });
        const key = `${command} ${args[0] ?? ""}`.trim();
        if (overrides[key]) return overrides[key];
        if (command === "node") return { code: 0, stdout: "v24.20.0", stderr: "" };
        if (command === "pnpm") return { code: 0, stdout: "10.29.3", stderr: "" };
        if (command === "git") return { code: 0, stdout: "git version 2.54.0", stderr: "" };
        if (command === "pg_isready") return { code: 0, stdout: "", stderr: "" };
        if (command === "redis-cli") return { code: 0, stdout: "PONG", stderr: "" };
        if (command === "systemctl") return { code: 0, stdout: "active\nactive\n", stderr: "" };
        if (command === "curl") return { code: 0, stdout: "{\"ok\":true}", stderr: "" };
        return { code: 1, stdout: "", stderr: "unavailable" };
    };
    return { run, calls };
}

async function workspace(t: { after(fn: () => Promise<void>): void }): Promise<{ root: string; units: string }> {
    const base = await mkdtemp(join(tmpdir(), "ytvid-muse-lifecycle-"));
    t.after(() => rm(base, { recursive: true, force: true }));
    return { root: join(base, "install"), units: join(base, "units") };
}

test("workspace creation is private and preserves existing secrets on rerun", async (t) => {
    const { root } = await workspace(t);
    const created = await ensureWorkspace(root);
    assert.deepEqual(created, ["bootstrap", "data", "downloads", "logs"]);
    const first = await ensureSecrets(root);
    const firstBody = await readFile(first.path, "utf8");
    assert.match(firstBody, /TOKENS_MASTER_KEY=[a-f0-9]{64}/);
    assert.equal((await stat(first.path)).mode & 0o777, 0o600);
    await writeFile(first.path, `${firstBody}RETAINED=yes\n`, { mode: 0o600 });
    const second = await ensureSecrets(root);
    assert.equal(second.created, false);
    assert.match(await readFile(second.path, "utf8"), /RETAINED=yes/);
    assert.deepEqual(await ensureWorkspace(root), []);
});

test("install records owned resources once and rerun does not duplicate them", async (t) => {
    const { root, units } = await workspace(t);
    const { run } = fakeRun();
    const first = await install({ root, units, run, applyUnits: true });
    assert.equal(first.checks.some((check) => check.status === "failed"), false);
    const firstManifest = await readManifest(root);
    const unitFiles = firstManifest!.ownedResources.filter((resource) => resource.kind === "service").map((resource) => resource.name);
    assert.deepEqual(unitFiles.sort(), ["ytvid-muse-api.service", "ytvid-muse-worker.service"]);
    const second = await install({ root, units, run, applyUnits: true });
    const secondManifest = await readManifest(root);
    assert.equal(secondManifest!.ownedResources.filter((resource) => resource.kind === "service").length, 2);
    assert.equal(second.created.length, 0);
    assert.match(await readFile(join(units, "ytvid-muse-worker.service"), "utf8"), /After=ytvid-muse-api\.service/);
});

test("service units order database and queue before the API and worker", () => {
    const order = unitOrder();
    assert.deepEqual(order.map((unit) => unit.name), ["ytvid-muse-postgres", "ytvid-muse-redis", "ytvid-muse-api", "ytvid-muse-worker"]);
    const worker = serviceUnit({ name: "w", description: "d", after: ["ytvid-muse-api.service"], workdir: "/w", command: "node", args: ["src/index.ts"], envFile: "/w/secrets.env" });
    assert.match(worker, /WantedBy=default\.target/);
    assert.match(worker, /NoNewPrivileges=true/);
});

test("verification reports missing private state instead of asserting success", async (t) => {
    const { root, units } = await workspace(t);
    const { run } = fakeRun();
    const checks = await verify({ root, units }, run);
    assert.ok(checks.some((check) => check.name === "workspace data" && check.status === "failed"));
    await install({ root, units, run, applyUnits: false });
    const afterInstall = await verify({ root, units }, run);
    assert.equal(afterInstall.some((check) => check.status === "failed"), false);
    const healthChecks = await health(root, units, run);
    assert.equal(healthChecks.find((check) => check.name === "API health")?.status, "passed");
});

test("installer refuses moving revisions and foreign repositories before fetching", async () => {
    const fetchCalls: string[] = [];
    const run: RunCommand = async (command, args) => {
        fetchCalls.push(`${command} ${args.join(" ")}`);
        return { code: 0, stdout: "", stderr: "" };
    };
    const moving = await fetchRevision({ root: "/tmp/none", units: "/tmp/none", revision: "main", repository: "https://github.com/acme/ytvid-muse", run, applyUnits: false });
    assert.equal(moving.checks[0].status, "failed");
    const foreign = await fetchRevision({ root: "/tmp/none", units: "/tmp/none", revision: "abcdef1", repository: "https://github.com/acme/other", run, applyUnits: false });
    assert.equal(foreign.checks[0].status, "failed");
    assert.deepEqual(fetchCalls, []);
});

test("Telegram readiness is untested without a configured gateway and reports pull capability", async () => {
    const missing = await checkTelegram({ gatewayUrl: "" });
    assert.equal(missing[0].status, "untested");
    const fetchImpl = async () => new Response(JSON.stringify({ ok: true, botConfigured: true, supportsPullLinks: true }), { status: 200 });
    const checks = await checkTelegram({ gatewayUrl: "https://gateway.example", fetchImpl: fetchImpl as typeof fetch });
    assert.equal(checks.find((check) => check.name === "Telegram pull delivery capability")?.status, "passed");
    assert.equal(checks.find((check) => check.name === "Telegram test-instance enrollment")?.status, "untested");
    const legacyFetch = async () => new Response(JSON.stringify({ ok: true, supportsPullLinks: false }), { status: 200 });
    const legacy = await checkTelegram({ gatewayUrl: "https://gateway.example", fetchImpl: legacyFetch as typeof fetch });
    assert.equal(legacy.find((check) => check.name === "Telegram pull delivery capability")?.status, "failed");
});

test("safe roots reject the filesystem root and home directory", () => {
    assert.throws(() => safeRoot("/"));
    assert.throws(() => safeRoot(process.env.HOME || "/tmp"));
    assert.equal(safeRoot("/tmp/ytvid-muse-test"), "/tmp/ytvid-muse-test");
});

test("version parsing ignores leading prose and v-prefixes", () => {
    assert.equal(parseVersion("v24.20.0\n"), "24.20.0");
    assert.equal(parseVersion("git version 2.54.0"), "2.54.0");
    assert.equal(parseVersion("no digits"), null);
});

test("evidence counts only when the record states Status: verified", async (t) => {
    const { root } = await workspace(t);
    await install({ root, units: join(root, "units"), run: fakeRun().run, applyUnits: false });
    const evidenceDir = join(root, "docs", "verification");
    await mkdir(evidenceDir, { recursive: true });
    // Point the lookup at this workspace only so the shipped records do not interfere.
    process.env.YTVID_MUSE_SOURCE = root;
    t.after(() => { delete process.env.YTVID_MUSE_SOURCE; });
    await writeFile(join(evidenceDir, "power-off.md"), "# Power off\n\nStatus: blocked\n");
    assert.equal((await scenarioEvidence("power-off", root)).status, "untested");
    await writeFile(join(evidenceDir, "power-off.md"), "# Power off\n\n**Status: verified**\n");
    assert.equal((await scenarioEvidence("power-off", root)).status, "passed");
    assert.equal((await scenarioEvidence("ui", root)).status, "untested");
    assert.match(scenarioNeedsOperatorAction("power-off") ?? "", /power off/);
    const checks = await runScenario("power-off", root, join(root, "units"), fakeRun().run);
    assert.ok(checks.some((check) => check.name === "power-off prerequisites" && check.status === "untested"));
});

test("preflight probe marks missing directories as failed observations", async (t) => {
    const { root } = await workspace(t);
    await mkdir(root, { recursive: true });
    const { run } = fakeRun({ "ffprobe -version": { code: 127, stdout: "", stderr: "" } });
    const checks = await probeRuntime({ root, run });
    assert.equal(checks.find((check) => check.name === "Node.js")?.status, "passed");
    assert.equal(checks.find((check) => check.name === "ffprobe")?.status, "untested");
    assert.equal(checks.find((check) => check.name === "private data directory")?.status, "failed");
});
