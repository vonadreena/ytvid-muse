import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFile(join(root, path), "utf8");

test("install skill declares required metadata and no secret material", async () => {
    const skill = await read("skills/install-ytvid-muse/SKILL.md");
    assert.match(skill, /^---\nname: install-ytvid-muse\n/m);
    assert.match(skill, /^description: .{20,}$/m);
    assert.match(skill, /pnpm verify:muse/);
    assert.match(skill, /commit SHA/);
    assert.doesNotMatch(skill, /(?:bot|refresh|access)[_-]?token\s*[:=]\s*[A-Za-z0-9_-]{20,}/i);
    assert.doesNotMatch(skill, /gho_[A-Za-z0-9]{20,}/);
});

test("install skill states honest verification status and distinguishes desktop close from power off", async () => {
    const skill = await read("skills/install-ytvid-muse/SKILL.md");
    assert.match(skill, /unverified/);
    assert.match(skill, /powered off/);
    assert.match(skill, /(?:passed|failed|untested)/);
});

test("setup docs avoid embedding credentials and reference the private secrets file", async () => {
    const install = await read("docs/install.md");
    const telegram = await read("docs/telegram-setup.md");
    for (const doc of [install, telegram]) {
        assert.doesNotMatch(doc, /\b[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}\b/);
        assert.doesNotMatch(doc, /gho_[A-Za-z0-9]{20,}/);
    }
    assert.match(telegram, /bootstrap\/secrets\.env/);
    assert.match(telegram, /never/i);
    assert.match(install, /0001_init\.sql/);
});
