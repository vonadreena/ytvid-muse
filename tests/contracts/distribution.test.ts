import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { verifyDistribution } from "../../scripts/verify-distribution.ts";

async function fixture(t: { after(fn: () => Promise<void>): void }): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "ytvid-muse-distribution-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, "docs"));
    await writeFile(join(root, "docs/public-file-allowlist.json"), JSON.stringify({
        files: ["docs/public-file-allowlist.json", "README.md"],
        excludedPaths: [".git", ".env", "private-data"],
    }));
    await writeFile(join(root, "README.md"), "Synthetic public scaffold.\n");
    return root;
}

test("distribution verifier accepts only the explicitly allowlisted scaffold", async (t) => {
    const root = await fixture(t);
    assert.deepEqual(await verifyDistribution(root), { ok: true, checkedFiles: 2, errors: [] });
});

test("distribution verifier rejects private files, unreviewed files, and credential-like values", async (t) => {
    const root = await fixture(t);
    await writeFile(join(root, ".env"), "synthetic=not-a-secret\n");
    await writeFile(join(root, "unexpected.txt"), "unreviewed\n");
    // Allowlisted but leaking: the credential scan must catch it on its own.
    await writeFile(join(root, "README.md"), `token ${["ghp", "a".repeat(36)].join("_")}\n`);
    const result = await verifyDistribution(root);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error: string) => error.includes(".env")));
    assert.ok(result.errors.some((error: string) => error.includes("unexpected.txt")));
    assert.ok(result.errors.some((error: string) => error.includes("Credential-like value")));
});

test("distribution verifier ignores local-only repository and build state", async (t) => {
    const root = await fixture(t);
    await mkdir(join(root, ".git", "objects"), { recursive: true });
    await mkdir(join(root, "node_modules", "dep"), { recursive: true });
    await writeFile(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
    await writeFile(join(root, "node_modules", "dep", "index.js"), "module.exports = 1;\n");
    assert.deepEqual(await verifyDistribution(root), { ok: true, checkedFiles: 2, errors: [] });
});
