/**
 * Real health report: processes reachable + workspace state. Never reports a
 * passing install because a unit file exists or a doc describes a feature.
 */
import { join } from "node:path";
import { defaultRunCommand, formatReport, readManifest, safeRoot, type Check, type RunCommand } from "./lib.ts";
import { verify } from "./lifecycle.ts";

export async function health(root: string, units: string, run: RunCommand): Promise<Check[]> {
    const checks = await verify({ root, units }, run);
    const api = await run("curl", ["-fsS", "--max-time", "3", `${process.env.YTVID_MUSE_API_URL || "http://127.0.0.1:4321"}/health`]);
    checks.push({ name: "API health", status: api.code === 0 ? "passed" : "failed", detail: api.code === 0 ? "local API /health responded" : "local API /health did not respond" });
    const unitsActive = await run("systemctl", ["--user", "is-active", "ytvid-muse-api", "ytvid-muse-worker"]);
    checks.push({ name: "workspace service units", status: unitsActive.code === 0 ? "passed" : "untested", detail: unitsActive.code === 0 ? "service units are active" : "systemd user units are not active or not available in this environment" });
    const manifest = await readManifest(root);
    checks.push({ name: "ownership manifest", status: manifest ? "passed" : "failed", detail: manifest ? `${manifest.ownedResources.length} resources are owned by this installation` : "no manifest; resources are not provably installation-owned" });
    return checks;
}

export async function main(argv: string[]): Promise<number> {
    const root = safeRoot(process.env.YTVID_MUSE_HOME || process.cwd());
    const units = process.env.YTVID_MUSE_UNITS || join(root, "bootstrap", "units");
    const checks = await health(root, units, defaultRunCommand);
    if (argv.includes("--json")) console.log(JSON.stringify({ checks }, null, 2));
    else console.log(formatReport(checks));
    return checks.some((check) => check.status === "failed") ? 1 : 0;
}

