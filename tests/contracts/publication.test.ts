import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const candidate = join(import.meta.dirname, "..", "..");

/** Copy the candidate into a throwaway git repository without any history. */
async function isolatedRepository(t: { after(fn: () => Promise<void>): void }): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), "ytvid-muse-publication-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await run("rsync", [
        "-a",
        "--exclude", "node_modules",
        "--exclude", ".test-home",
        "--exclude", ".runtime-home",
        "--exclude", ".pnpm-store",
        "--exclude", ".git",
        "--exclude", ".wrangler",
        `${candidate}/`,
        `${directory}/`,
    ]);
    await run("git", ["init", "--quiet"], { cwd: directory });
    await run("git", ["add", "--all"], { cwd: directory });
    await run("git", ["-c", "user.name=Publication Check", "-c", "user.email=publication@example.invalid", "commit", "--quiet", "-m", "candidate"], { cwd: directory });
    return directory;
}

test("the candidate commit contains only allowlisted files and no history", async (t) => {
    const directory = await isolatedRepository(t);
    const { stdout: tracked } = await run("git", ["ls-tree", "-r", "--name-only", "HEAD"], { cwd: directory });
    const files = tracked.trim().split("\n");
    const allowlist = JSON.parse(await readFile(join(directory, "docs/public-file-allowlist.json"), "utf8")) as { files: string[] };
    const allowed = (path: string) => allowlist.files.includes(path) || allowlist.files.some((entry) => entry.endsWith("/**") && path.startsWith(entry.slice(0, -2)));
    const unreviewed = files.filter((path) => !allowed(path));
    assert.deepEqual(unreviewed, []);
    const { stdout: history } = await run("git", ["rev-list", "--count", "HEAD"], { cwd: directory });
    assert.equal(history.trim(), "1");
    for (const path of files) {
        assert.doesNotMatch(path, /(^|\/)(\.env(\..*)?|secrets\.env|node_modules|\.git)(\/|$)/);
    }
});

test("the candidate has no remote, tag, or stale credential-like values", async (t) => {
    const directory = await isolatedRepository(t);
    const { stdout: remotes } = await run("git", ["remote"], { cwd: directory });
    assert.equal(remotes.trim(), "");
    const { stdout: tags } = await run("git", ["tag"], { cwd: directory });
    assert.equal(tags.trim(), "");
    const skill = await readFile(join(directory, "skills/install-ytvid-muse/SKILL.md"), "utf8");
    assert.match(skill, /install-ytvid-muse/);
});

test("the release status file records required scenarios without claiming unobserved passes", async (t) => {
    const directory = await isolatedRepository(t);
    const status = await readFile(join(directory, "docs/verification/README.md"), "utf8");
    for (const scenario of ["clean-install", "scheduled-upload", "recovery", "power-off", "telegram-connect"]) {
        assert.match(status, new RegExp(scenario));
    }
    assert.match(status, /unverified/);
    assert.doesNotMatch(status, /powered-off check:\s*passed/i);
});

test("published files do not reference the private source checkout", async (t) => {
    const directory = await isolatedRepository(t);
    // Built at runtime so this test file does not itself match the pattern.
    const needle = ["workspace", "ytvid"].join("/");
    const { stdout } = await run("git", ["grep", "-lI", needle, "HEAD"], { cwd: directory }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }));
    assert.equal(stdout.trim(), "");
});
