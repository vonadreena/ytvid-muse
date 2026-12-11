import assert from "node:assert/strict";
import test from "node:test";
import { parseDescriptionMetadataBlocks, pickDescriptionBlock, pickTitleLine, parseTxtBundleTitle, parseTxtBundleMetadata, summarizeTitleLines } from "../../packages/shared/src/content.ts";
import { validateYouTubeMetadata } from "../../packages/shared/src/validation.ts";
import { extractDriveFolderId } from "../../packages/shared/src/validation.ts";

test("numbered TXT bundles derive filename title, description body, and tags", () => {
    assert.equal(parseTxtBundleTitle("07 - Keluarga di Rumah.txt"), "Keluarga di Rumah");
    const bundle = parseTxtBundleMetadata("Deskripsi utama\n\nYOUTUBE STUDIO TAGS:\n#keluarga #rumah");
    assert.equal(bundle.content, "Deskripsi utama");
    assert.deepEqual(bundle.tags, ["keluarga", "rumah"]);
});

test("legacy folders pick the first usable title line and description block", () => {
    assert.equal(pickTitleLine("\n  \n Judul Satu \nJudul Dua\n"), "Judul Satu");
    assert.equal(pickTitleLine("   \n"), null);
    const blocks = parseDescriptionMetadataBlocks("[1]\n\n\n[2]\nParagraf dua\n\nYOUTUBE STUDIO TAGS: a, b");
    assert.deepEqual(blocks.map((block) => block.content), ["", "Paragraf dua"]);
    assert.deepEqual(pickDescriptionBlock("[1]\n\n\n[2]\nParagraf dua"), { content: "Paragraf dua", tags: [] });
});

test("required metadata rejects empty values and titles over 100 characters without truncating", () => {
    assert.deepEqual(validateYouTubeMetadata({ title: "Valid", description: "Valid" }), []);
    assert.equal(validateYouTubeMetadata({ title: "  ", description: "x" })[0].code, "TITLE_MISSING");
    assert.equal(validateYouTubeMetadata({ title: "x", description: "" })[0].code, "DESCRIPTION_MISSING");
    const tooLong = "a".repeat(101);
    const problems = validateYouTubeMetadata({ title: tooLong, description: "x" });
    assert.equal(problems[0].code, "TITLE_TOO_LONG");
    assert.equal(problems[0].message.includes("101"), true);
    assert.equal(summarizeTitleLines(`${tooLong}\nShort`).overLimitCount, 1);
});

test("Drive folder URLs require a canonical https folder id", () => {
    assert.equal(extractDriveFolderId("https://drive.google.com/drive/folders/1AbC_d-Ef"), "1AbC_d-Ef");
    assert.equal(extractDriveFolderId("https://drive.google.com/drive/u/0/folders/1AbC_d-Ef"), "1AbC_d-Ef");
    assert.equal(extractDriveFolderId("https://drive.google.com/drive/folders/x?usp=sharing"), "x");
    assert.equal(extractDriveFolderId("https://drive.google.com/file/d/1AbC/view"), null);
    assert.equal(extractDriveFolderId("http://drive.google.com/drive/folders/1AbC"), null);
    assert.equal(extractDriveFolderId("https://example.com/drive/folders/1AbC"), null);
});
