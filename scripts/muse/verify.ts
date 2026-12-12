/**
 * `pnpm verify:muse` driver: runs the requested acceptance scenario against the
 * live installation and refuses synthetic or production shortcuts it cannot
 * observe. Scenarios that need an operator action report `blocked`, never pass.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultRunCommand, formatReport, safeRoot, type Check, type RunCommand } from "./lib.ts";
import { health } from "./check.ts";
import { readEvidenceFile, validateParityEvidence } from "./parity-evidence.ts";

export const SCENARIOS = [
    "install",
    "local-parity",
    "space-bridge",
    "google-transport",
    "ui",
    "telegram-connect",
    "clean-install",
    "scheduled-upload",
    "recovery",
    "power-off",
] as const;
export type Scenario = (typeof SCENARIOS)[number];

export function scenarioNeedsOperatorAction(scenario: Scenario): string | null {
    switch (scenario) {
        case "power-off":
            return "the user must power off the local computer while a synthetic occurrence is armed; this cannot be simulated from automation";
        case "telegram-connect":
            return "an authorized operator must enroll an isolated instance and the user must press Start in Telegram";
        case "google-transport":
        case "scheduled-upload":
        case "recovery":
            return "dedicated Google/Drive/YouTube test identities and a synthetic Drive video must be configured through secure capture";
        case "space-bridge":
        case "ui":
            return "the Space must be created and opened inside Muse desktop";
        default:
            return null;
    }
}

/**
 * Evidence counts only when the file explicitly states `Status: verified`.
 * A file that exists but records a blocked or partial run stays untested, so a
 * placeholder can never be reported as a pass.
 */
export async function scenarioEvidence(scenario: Scenario, root: string): Promise<Check> {
    // Evidence ships with the candidate revision, so look in the installed
    // checkout first, then the reviewed source tree, then the workspace root.
    const candidates = [
        process.env.YTVID_MUSE_SOURCE ? join(process.env.YTVID_MUSE_SOURCE, "docs", "verification", `${scenario}.md`) : null,
        join(root, "app", "docs", "verification", `${scenario}.md`),
        join(fileURLToPath(new URL("../..", import.meta.url)), "docs", "verification", `${scenario}.md`),
        join(root, "docs", "verification", `${scenario}.md`),
    ].filter((candidate): candidate is string => candidate !== null);
    let text: string | null = null;
    for (const candidate of candidates) {
        try {
            text = await readFile(candidate, "utf8");
            break;
        } catch {
            // Try the next evidence location.
        }
    }
    if (text === null) {
        return { name: `${scenario} evidence`, status: "untested", detail: `no record at docs/verification/${scenario}.md` };
    }
    const status = /^-?\s*\**Status:\**\s*(\w+)/im.exec(text)?.[1]?.toLowerCase();
    if (status === "verified") return { name: `${scenario} evidence`, status: "passed", detail: `verified in docs/verification/${scenario}.md` };
    return { name: `${scenario} evidence`, status: "untested", detail: `docs/verification/${scenario}.md records status "${status ?? "unstated"}", not verified` };
}

export async function runScenario(scenario: Scenario, root: string, units: string, run: RunCommand, evidenceOptions: {
    evidencePath?: string;
    installedInventoryPath?: string;
    sourceRoot?: string;
    now?: number;
} = {}): Promise<Check[]> {
    const healthChecks = await health(root, units, run);
    if (scenario === "local-parity") {
        try {
            const record = await readEvidenceFile(evidenceOptions.evidencePath ?? join(root, "bootstrap/evidence/local-parity.json"));
            const installedInventory = await readEvidenceFile(evidenceOptions.installedInventoryPath ?? join(root, "bootstrap/evidence/installed-inventory.json"));
            return [...healthChecks, ...await validateParityEvidence(record, {
                sourceRoot: evidenceOptions.sourceRoot ?? fileURLToPath(new URL("../..", import.meta.url)),
                installedInventory, now: evidenceOptions.now,
            })];
        } catch {
            return [...healthChecks, { name: "local-parity structured evidence", status: "failed", detail: "blocked: current structured acceptance and independent installed inventory records are required; Markdown/health alone cannot pass" }];
        }
    }
    const blockedBy = scenarioNeedsOperatorAction(scenario);
    const checks = [...healthChecks, await scenarioEvidence(scenario, root)];
    if (blockedBy) checks.push({ name: `${scenario} prerequisites`, status: "untested", detail: `blocked: ${blockedBy}` });
    return checks;
}

export async function main(argv: string[]): Promise<number> {
    const index = argv.indexOf("--scenario");
    const scenario = (index >= 0 ? argv[index + 1] : "install") as Scenario;
    if (!SCENARIOS.includes(scenario)) {
        console.error(`Unknown scenario ${JSON.stringify(scenario)}. Known: ${SCENARIOS.join(", ")}`);
        return 2;
    }
    const root = safeRoot(process.env.YTVID_MUSE_HOME || process.cwd());
    const units = process.env.YTVID_MUSE_UNITS || join(root, "bootstrap", "units");
    const option = (key: string) => {
        const position = argv.indexOf(key);
        return position >= 0 ? argv[position + 1] : undefined;
    };
    const checks = await runScenario(scenario, root, units, defaultRunCommand, {
        evidencePath: option("--evidence"), installedInventoryPath: option("--installed-inventory"),
    });
    if (argv.includes("--json")) console.log(JSON.stringify({ scenario, checks, ...(scenario === "local-parity" ? { fullParity: checks.every((check) => check.status === "passed") } : {}) }, null, 2));
    else console.log(formatReport(checks));
    return checks.some((check) => check.status === "failed") ? 1 : checks.some((check) => check.status === "untested") ? 2 : 0;
}

