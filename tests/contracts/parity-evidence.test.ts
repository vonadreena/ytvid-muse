import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { PARITY_FILES, validateParityEvidence, readEvidenceFile } from "../../scripts/muse/parity-evidence.ts";
import { main, scenarioEvidence } from "../../scripts/muse/verify.ts";

const now = Date.parse("2026-12-12T01:00:00Z"), timestamp = new Date(now).toISOString();
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

async function fixture(t: { after(fn: () => Promise<void>): void }) {
    const root = await realpath(await mkdtemp(join(tmpdir(), "ytvid-parity-evidence-")));
    t.after(() => rm(root, { recursive: true, force: true }));
    const sourceFiles = [];
    for (const path of PARITY_FILES) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), `synthetic fixture ${path}\n`);
        sourceFiles.push({ path, sha256: hash(`synthetic fixture ${path}\n`) });
    }
    const receipt = (origin: string) => ({ origin, runId: "fixture-run", space: "existing-space", synthetic: false, result: "verified", artifactSha256: hash(`fixture receipt ${origin}`), observedAt: timestamp });
    const files = [...sourceFiles, ...["client/src/App.tsx", "client/src/theme.css", "server/src/actions.ts", "server/src/privileged.ts"].map((path) => ({ path, sha256: hash(`native fixture ${path}`) }))];
    const installed = { space: "existing-space", observedAt: timestamp, receipt: receipt("signed-space"), files,
        inventorySha256: hash(JSON.stringify([...files].sort((a, b) => a.path.localeCompare(b.path)))) };
    const evidence = {
        version: 1, runId: "fixture-run", space: "existing-space", synthetic: false, observedAt: timestamp,
        prerequisites: { secureCapture: true, brokerReturn: true, telegramEnrollment: true, dedicatedIdentities: true, existingSpace: true },
        source: { referenceRevision: "a".repeat(40), observedAt: timestamp, files: sourceFiles },
        installed: { inventorySha256: installed.inventorySha256, files },
        google: { receipt: receipt("provider-response"), bindings: [
            { label: "youtube-binding", configuration: "youtube-config", verifiedBy: "provider", grantState: "connected", provider: "youtube" },
            { label: "drive-binding", configuration: "drive-config", verifiedBy: "provider", grantState: "connected", provider: "drive" },
        ], browserReturn: { receipt: receipt("signed-space"), supported: true, sameConnection: true, expiringSingleUse: true, loopbackAssumption: false, manualCodeCopy: false } },
        telegram: { receipt: receipt("gateway-delivery"), sameBot: true, ownerBound: true, linkCompleted: true, testResult: "delivered", uploadNotification: "delivered" },
        schedule: { receipt: receipt("provider-response"), occurrence: "occurrence-label", session: "session-label", providerResult: "provider-label", visibility: "private", syntheticSource: true, outcome: "confirmed", uploadCount: 1, desktopClosedBeforeDue: true, nonDefaultOptionsRoundTrip: true, recoverySameOccurrence: true, recoverySameSession: true },
        ui: { receipt: receipt("desktop-observation"), desktop: { width: 972, headerNavigation: true }, narrow: { width: 480, headerNavigation: true, noOverflow: true }, keyboard: true, normalFlowFooter: true, offlineNavigation: true, draftPreserved: true, recoveredWithoutReload: true },
    };
    return { root, evidence, installed };
}

test("complete fixture validates the structured contract without claiming any real provider acceptance", async (t) => {
    const { root, evidence, installed } = await fixture(t);
    const checks = await validateParityEvidence(evidence, { sourceRoot: root, installedInventory: installed, now });
    assert.equal(checks.length, 9);
    assert.ok(checks.every((check) => check.status === "passed"));
    const synthetic = structuredClone(evidence); synthetic.synthetic = true;
    assert.ok((await validateParityEvidence(synthetic, { sourceRoot: root, installedInventory: installed, now })).every((check) => check.status === "failed"));
});

test("each missing capability/evidence section and stale Markdown status stays non-passing", async (t) => {
    const { root, evidence, installed } = await fixture(t);
    for (const section of ["source", "installed", "google", "telegram", "schedule", "ui"]) {
        const missing = { ...evidence } as Record<string, unknown>; delete missing[section];
        assert.ok((await validateParityEvidence(missing, { sourceRoot: root, installedInventory: installed, now })).some((check) => check.status === "failed"), section);
    }
    for (const key of Object.keys(evidence.prerequisites)) {
        const missing = structuredClone(evidence); delete (missing.prerequisites as Record<string, unknown>)[key];
        assert.equal((await validateParityEvidence(missing, { sourceRoot: root, installedInventory: installed, now })).find((check) => check.name.endsWith("prerequisites"))?.status, "failed");
    }
    const stale = structuredClone(evidence); stale.observedAt = "2026-12-10T01:00:00Z";
    assert.ok((await validateParityEvidence(stale, { sourceRoot: root, installedInventory: installed, now })).every((check) => check.status === "failed"));
    await mkdir(join(root, "docs/verification"), { recursive: true });
    await writeFile(join(root, "docs/verification/local-parity.md"), "Status: verified\nHealthy; connected; queued.\n");
    const plain = await validateParityEvidence({ status: "verified", health: { ok: true } }, { sourceRoot: root, installedInventory: installed, now });
    assert.ok(plain.every((check) => check.status === "failed"));
});

test("changed/duplicate inventory, typed identities, queued delivery and duplicate provider work fail", async (t) => {
    const { root, evidence, installed } = await fixture(t);
    const mutations = [
        (value: typeof evidence) => { value.source.files[0].sha256 = "0".repeat(64); },
        (value: typeof evidence) => { value.source.files[1] = value.source.files[0]; },
        (value: typeof evidence) => { value.installed.inventorySha256 = "0".repeat(64); },
        (value: typeof evidence) => { value.google.bindings[0].verifiedBy = "typed"; },
        (value: typeof evidence) => { value.google.receipt.origin = "mock-provider"; },
        (value: typeof evidence) => { value.google.browserReturn.sameConnection = false; },
        (value: typeof evidence) => { value.telegram.testResult = "queued"; },
        (value: typeof evidence) => { value.telegram.receipt.space = "different-space"; },
        (value: typeof evidence) => { value.schedule.uploadCount = 2; },
        (value: typeof evidence) => { value.schedule.outcome = "materialized"; },
        (value: typeof evidence) => { value.ui.receipt.observedAt = "2026-12-10T01:00:00Z"; },
        (value: typeof evidence) => { value.ui.draftPreserved = false; },
    ];
    for (const change of mutations) {
        const altered = structuredClone(evidence); change(altered);
        assert.ok((await validateParityEvidence(altered, { sourceRoot: root, installedInventory: installed, now })).some((check) => check.status === "failed"));
    }
    await writeFile(join(root, PARITY_FILES[0]), "changed source\n");
    assert.equal((await validateParityEvidence(evidence, { sourceRoot: root, installedInventory: installed, now })).find((check) => check.name.endsWith("source inventory"))?.status, "failed");
});

test("CLI local-parity cannot pass on Markdown/health without current structured evidence", async (t) => {
    const { root, evidence, installed } = await fixture(t);
    const evidencePath = join(root, "acceptance.json"), inventoryPath = join(root, "installed.json");
    await writeFile(evidencePath, JSON.stringify(evidence)); await writeFile(inventoryPath, JSON.stringify(installed));
    // The supplied fixture is structurally complete, but production CLI checks
    // actual source bytes and live health rather than this fixture's source root.
    const before = process.env.YTVID_MUSE_HOME; process.env.YTVID_MUSE_HOME = root;
    const output: string[] = [], log = console.log;
    console.log = (value: unknown) => { output.push(String(value)); };
    try {
        const code = await main(["--scenario", "local-parity", "--json", "--evidence", evidencePath, "--installed-inventory", inventoryPath]);
        assert.notEqual(code, 0); assert.equal(JSON.parse(output[0]).fullParity, false);
        for (const section of ["source", "installed", "google", "telegram", "schedule", "ui"]) {
            const missing = structuredClone(evidence) as Record<string, unknown>; delete missing[section];
            await writeFile(evidencePath, JSON.stringify(missing)); output.length = 0;
            assert.notEqual(await main(["--scenario", "local-parity", "--json", "--evidence", evidencePath, "--installed-inventory", inventoryPath]), 0);
            assert.equal(JSON.parse(output[0]).fullParity, false);
        }
        for (const key of Object.keys(evidence.prerequisites)) {
            const missing = structuredClone(evidence); delete (missing.prerequisites as Record<string, unknown>)[key];
            await writeFile(evidencePath, JSON.stringify(missing)); output.length = 0;
            assert.notEqual(await main(["--scenario", "local-parity", "--json", "--evidence", evidencePath, "--installed-inventory", inventoryPath]), 0);
            assert.equal(JSON.parse(output[0]).checks.find((check: { name: string }) => check.name.endsWith("prerequisites")).status, "failed");
        }
        await writeFile(evidencePath, JSON.stringify(evidence));
        output.length = 0;
        assert.notEqual(await main(["--scenario", "local-parity", "--json"]), 0);
        assert.equal(JSON.parse(output[0]).fullParity, false);
    } finally { console.log = log; if (before === undefined) delete process.env.YTVID_MUSE_HOME; else process.env.YTVID_MUSE_HOME = before; }
    assert.deepEqual(await readEvidenceFile(evidencePath), evidence);
    await writeFile(evidencePath, "x".repeat(512 * 1024 + 1));
    await assert.rejects(readEvidenceFile(evidencePath), /bounded regular file/);
    // The legacy helper is separate; its Markdown recognition is never called
    // by local-parity. Keep this import exercised without using it as evidence.
    assert.equal(typeof scenarioEvidence, "function");
    assert.ok((await readFile(inventoryPath, "utf8")).length > 0);
});
