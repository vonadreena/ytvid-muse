/** Validate redacted observation records; never treats mock/provider labels as live evidence. */
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Check } from "./lib.ts";

export const PARITY_FILES = [
    "packages/shared/src/validators/schedule.ts",
    "packages/shared/src/utils/recurring.ts",
    "apps/api/src/routes/settings.ts",
    "apps/api/src/providers/google-oauth.ts",
    "apps/api/src/routes/channels.ts",
    "apps/api/src/routes/drive-accounts.ts",
    "apps/api/src/routes/schedules.ts",
    "apps/api/src/routes/telegram.ts",
    "apps/worker/src/index.ts",
    "apps/worker/src/providers/db-credentials.ts",
    "apps/muse-space/ui/render.ts",
    "apps/muse-space/ui/connection.ts",
] as const;
const NATIVE_FILES = ["client/src/App.tsx", "client/src/theme.css", "server/src/actions.ts", "server/src/privileged.ts"];
const SHA = /^[a-f0-9]{64}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue => value && typeof value === "object" && !Array.isArray(value) ? value as ObjectValue : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const label = (value: unknown): value is string => typeof value === "string" && LABEL.test(value);
const sha = (value: unknown): value is string => typeof value === "string" && SHA.test(value);

function fresh(value: unknown, now: number): boolean {
    if (typeof value !== "string") return false;
    const time = Date.parse(value);
    return Number.isFinite(time) && time <= now + 60_000 && time >= now - MAX_AGE_MS;
}

function receipt(value: unknown, origin: string, runId: unknown, space: unknown, now: number): boolean {
    const entry = object(value);
    return entry.origin === origin && entry.runId === runId && entry.space === space
        && entry.synthetic === false && entry.result === "verified" && sha(entry.artifactSha256)
        && fresh(entry.observedAt, now);
}

async function actualHash(root: string, path: string): Promise<string | null> {
    const file = join(root, path);
    try {
        if (await realpath(file) !== resolve(file) || !(await lstat(file)).isFile()) return null;
        return createHash("sha256").update(await readFile(file)).digest("hex");
    } catch { return null; }
}

export interface ParityEvidenceOptions {
    sourceRoot: string;
    /** Independent current installed inventory observation, never inferred from source HEAD. */
    installedInventory: unknown;
    now?: number;
}

/**
 * Validate completeness, provenance, freshness and cross-record identity. Records
 * are redacted attestations captured by the direct acceptance workflow, not a
 * substitute for observing it. No provider network mutation occurs here.
 */
export async function validateParityEvidence(value: unknown, options: ParityEvidenceOptions): Promise<Check[]> {
    const data = object(value);
    const now = options.now ?? Date.now();
    const runId = data.runId, space = data.space;
    const validHeader = data.version === 1 && label(runId) && label(space) && data.synthetic === false && fresh(data.observedAt, now);
    const checks: Check[] = [];
    const add = (name: string, passed: boolean, detail: string) => checks.push({ name: `local-parity ${name}`, status: passed ? "passed" : "failed", detail: passed ? "current structured evidence verified" : detail });
    add("record", validHeader, "missing, stale or synthetic acceptance record; Markdown status is insufficient");
    const prerequisites = object(data.prerequisites);
    add("prerequisites", validHeader && ["secureCapture", "brokerReturn", "telegramEnrollment", "dedicatedIdentities", "existingSpace"].every((key) => prerequisites[key] === true), "secure capture, supported return, authorized enrollment, dedicated identities and same Space must all be observed");

    const source = object(data.source);
    const sourceFiles = list(source.files).map(object);
    let currentSource = /^[a-f0-9]{40}$/.test(String(source.referenceRevision)) && fresh(source.observedAt, now)
        && sourceFiles.length === PARITY_FILES.length && new Set(sourceFiles.map((file) => file.path)).size === sourceFiles.length;
    for (const path of PARITY_FILES) {
        const file = sourceFiles.find((candidate) => candidate.path === path);
        if (!file || !sha(file.sha256) || await actualHash(options.sourceRoot, path) !== file.sha256) currentSource = false;
    }
    add("source inventory", validHeader && currentSource, "source file inventory is missing, duplicated or changed since observation");

    const installed = object(options.installedInventory);
    const claimed = object(data.installed);
    const installedFiles = list(installed.files).map(object), claimedFiles = list(claimed.files).map(object);
    const expectedPaths = [...PARITY_FILES, ...NATIVE_FILES];
    let currentInstalled = receipt(installed.receipt, "signed-space", runId, space, now)
        && fresh(installed.observedAt, now) && installed.space === space
        && sha(installed.inventorySha256) && installed.inventorySha256 === claimed.inventorySha256
        && installedFiles.length === expectedPaths.length && claimedFiles.length === expectedPaths.length
        && new Set(installedFiles.map((file) => file.path)).size === expectedPaths.length
        && new Set(claimedFiles.map((file) => file.path)).size === expectedPaths.length;
    for (const path of expectedPaths) {
        const actual = installedFiles.find((file) => file.path === path), claim = claimedFiles.find((file) => file.path === path);
        if (!actual || !claim || !sha(actual.sha256) || actual.sha256 !== claim.sha256) currentInstalled = false;
        if (PARITY_FILES.some((file) => file === path) && actual?.sha256 !== sourceFiles.find((file) => file.path === path)?.sha256) currentInstalled = false;
    }
    const digest = createHash("sha256").update(JSON.stringify(installedFiles.map((file) => ({ path: file.path, sha256: file.sha256 })).sort((a, b) => String(a.path).localeCompare(String(b.path))))).digest("hex");
    add("installed inventory", validHeader && currentInstalled && digest === installed.inventorySha256, "independent current installed inventory does not match this Space/source; checkout revision alone is insufficient");

    const google = object(data.google);
    const bindings = list(google.bindings).map(object);
    const configs = new Set(bindings.map((binding) => binding.configuration));
    const identity = validHeader && receipt(google.receipt, "provider-response", runId, space, now)
        && bindings.length >= 2 && configs.size >= 2 && bindings.every((binding) => label(binding.label) && label(binding.configuration)
            && binding.verifiedBy === "provider" && binding.grantState === "connected"
            && (binding.provider === "youtube" || binding.provider === "drive"))
        && new Set(bindings.map((binding) => binding.provider)).size === 2;
    add("provider identity", identity, "verified independent YouTube/Drive bindings are missing; typed or mock connected IDs cannot pass");
    const returned = object(google.browserReturn);
    add("browser return", validHeader && receipt(returned.receipt, "signed-space", runId, space, now)
        && returned.supported === true && returned.sameConnection === true && returned.expiringSingleUse === true
        && returned.loopbackAssumption === false && returned.manualCodeCopy === false,
    "supported same-connection expiring browser return has not been observed");

    const telegram = object(data.telegram);
    add("message delivery", validHeader && receipt(telegram.receipt, "gateway-delivery", runId, space, now)
        && telegram.sameBot === true && telegram.ownerBound === true && telegram.linkCompleted === true
        && telegram.testResult === "delivered" && telegram.uploadNotification === "delivered",
    "same-bot owner binding and actual message delivery required; queued is not delivered");

    const schedule = object(data.schedule);
    add("schedule outcome", validHeader && receipt(schedule.receipt, "provider-response", runId, space, now)
        && label(schedule.occurrence) && label(schedule.session) && label(schedule.providerResult)
        && schedule.visibility === "private" && schedule.syntheticSource === true && schedule.outcome === "confirmed"
        && schedule.uploadCount === 1 && schedule.desktopClosedBeforeDue === true
        && schedule.nonDefaultOptionsRoundTrip === true && schedule.recoverySameOccurrence === true && schedule.recoverySameSession === true,
    "one private dedicated-test upload, non-default options and recovery without duplicate provider work are unverified");
    const ui = object(data.ui);
    const desktop = object(ui.desktop), narrow = object(ui.narrow);
    add("direct UI", validHeader && receipt(ui.receipt, "desktop-observation", runId, space, now)
        && typeof desktop.width === "number" && desktop.width >= 800
        && typeof narrow.width === "number" && narrow.width > 0 && narrow.width <= 600
        && desktop.headerNavigation === true && narrow.headerNavigation === true && narrow.noOverflow === true
        && ui.keyboard === true && ui.normalFlowFooter === true && ui.offlineNavigation === true
        && ui.draftPreserved === true && ui.recoveredWithoutReload === true,
    "fresh same-Space desktop/narrow/keyboard/footer and outage/draft-recovery observations are required");
    return checks;
}

export async function readEvidenceFile(path: string): Promise<unknown> {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 512 * 1024 || await realpath(path) !== resolve(path)) throw new Error("Evidence file must be a bounded regular file");
    return JSON.parse(await readFile(path, "utf8"));
}
