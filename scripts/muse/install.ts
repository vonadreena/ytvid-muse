/**
 * Installation entrypoint used by the skill: fetch a pinned revision from the
 * public repository, then hand off to lifecycle/check without duplicating
 * resources or replacing private state on rerun.
 */
import { join } from "node:path";
import { defaultRunCommand, exists, formatReport, safeRoot, type Check, type RunCommand } from "./lib.ts";
import { install, verify } from "./lifecycle.ts";

export interface InstallInput {
    root: string;
    units: string;
    revision: string;
    repository: string;
    run: RunCommand;
    applyUnits: boolean;
    fetch?: boolean;
}

const REVISION_PATTERN = /^[0-9a-f]{7,40}$/;
const REPOSITORY_PATTERN = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/ytvid-muse(?:\.git)?$/;

/** Fetch a pinned public revision into the workspace checkout (fast-forward only). */
export async function fetchRevision(input: InstallInput): Promise<{ checks: Check[] }> {
    const checks: Check[] = [];
    if (!REVISION_PATTERN.test(input.revision)) {
        checks.push({ name: "pinned revision", status: "failed", detail: "revision must be a commit SHA (7-40 hex characters), never a moving branch" });
        return { checks };
    }
    if (!REPOSITORY_PATTERN.test(input.repository)) {
        checks.push({ name: "public repository", status: "failed", detail: "repository must be the public https://github.com/<owner>/ytvid-muse URL" });
        return { checks };
    }
    const checkout = join(input.root, "app");
    if (input.fetch === false) {
        checks.push({ name: "source checkout", status: "passed", detail: `using existing ${checkout}` });
        return { checks };
    }
    if (!(await exists(join(checkout, ".git")))) {
        const clone = await input.run("git", ["clone", "--no-checkout", input.repository, checkout]);
        checks.push({ name: "anonymous clone", status: clone.code === 0 ? "passed" : "failed", detail: clone.code === 0 ? `cloned ${input.repository}` : clone.stderr.split("\n")[0] });
        if (clone.code !== 0) return { checks };
    }
    const checkoutResult = await input.run("git", ["-C", checkout, "checkout", "--detach", input.revision]);
    checks.push({ name: "pinned checkout", status: checkoutResult.code === 0 ? "passed" : "failed", detail: checkoutResult.code === 0 ? `checked out ${input.revision}` : checkoutResult.stderr.split("\n")[0] });
    if (checkoutResult.code !== 0) return { checks };
    const installResult = await input.run("pnpm", ["install", "--frozen-lockfile", "--dir", checkout]);
    checks.push({ name: "frozen dependency install", status: installResult.code === 0 ? "passed" : "failed", detail: installResult.code === 0 ? "pnpm install --frozen-lockfile succeeded" : installResult.stderr.split("\n")[0] });
    return { checks };
}

export async function main(argv: string[]): Promise<number> {
    const root = safeRoot(process.env.YTVID_MUSE_HOME || process.cwd());
    const units = process.env.YTVID_MUSE_UNITS || join(root, "bootstrap", "units");
    const revision = process.env.YTVID_MUSE_REVISION || "";
    const repository = process.env.YTVID_MUSE_REPOSITORY || "https://github.com/owner/ytvid-muse";
    const run = defaultRunCommand;
    const fetch = !argv.includes("--no-fetch");
    const fetched = await fetchRevision({ root, units, revision, repository, run, applyUnits: false, fetch });
    const installed = await install({ root, units, run, applyUnits: argv.includes("--apply") });
    const checks = [...fetched.checks, ...installed.checks];
    console.log(formatReport(checks));
    return checks.some((check) => check.status === "failed") ? 1 : 0;
}


export { verify };
