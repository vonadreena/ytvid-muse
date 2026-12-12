import assert from "node:assert/strict";
import test from "node:test";
import {
    countDescriptionItems,
    countDescriptionTags,
    countTxtBundleTagRows,
    parseDescriptionMetadata,
    parseTxtBundleMetadata,
    parseTxtBundleTags,
    parseTxtBundleTitle,
} from "../../packages/shared/src/content/description.ts";

test("counts only non-empty numbered Description items", () => {
    assert.equal(countDescriptionItems("[1]\nFirst\n\n[2]\nSecond"), 2);
    assert.equal(countDescriptionItems("[1]\n\n[2]\nSecond"), 1);
    assert.equal(countDescriptionItems("[1]\n\n[2]\n  "), 0);
    assert.equal(countDescriptionItems("[1]\nYOUTUBE STUDIO TAGS:\none, two"), 0);
});

test("counts zero tags when descriptions have no YouTube Studio tags marker", () => {
    assert.equal(countDescriptionTags("[1]\nFirst description\n\n[2]\nSecond description"), 0);
});

test("counts a comma-containing tag row as one tag", () => {
    assert.equal(
        countDescriptionTags("[1]\nDescription\nYOUTUBE STUDIO TAGS:\n\nasdas,213123,1asdad"),
        1,
    );
});

test("counts one tag row per non-empty line", () => {
    assert.equal(
        countDescriptionTags(
            "[1]\nFirst\nYOUTUBE STUDIO TAGS: one, two\n\n[2]\nSecond\nYOUTUBE STUDIO TAGS:\nTwo\nthree",
        ),
        3,
    );
});

test("ignores empty tag lines and counts every non-empty tag row", () => {
    assert.equal(
        countDescriptionTags(
            "[1]\nFirst\nYOUTUBE STUDIO TAGS:\nA, B\n\na, b\nC",
        ),
        3,
    );
});

test("counts inline and spaced description markers consistently", () => {
    assert.equal(
        countDescriptionTags(" [ 1 ] First\nYOUTUBE STUDIO TAGS: one, two\n\n[2] Second\nYOUTUBE STUDIO TAGS: two, three"),
        2,
    );
});

test("derives txt bundle titles from numbered and unnumbered filenames", () => {
    assert.equal(parseTxtBundleTitle("18 - Sophisticated Bedroom Interior.txt"), "Sophisticated Bedroom Interior");
    assert.equal(parseTxtBundleTitle("18 – En dash title.txt"), "En dash title");
    assert.equal(parseTxtBundleTitle("18.Em dash title.txt"), "Em dash title");
    assert.equal(parseTxtBundleTitle("18_Title.txt"), "Title");
    assert.equal(parseTxtBundleTitle("18 Title.txt"), "18 Title");
    assert.equal(parseTxtBundleTitle("Cozy Living Room.txt"), "Cozy Living Room");
    assert.equal(parseTxtBundleTitle(".txt"), "");
    assert.equal(parseTxtBundleTitle("2026 Trends.txt"), "2026 Trends");
});

test("tokenizes txt bundle tags from commas, newlines, and hashtags", () => {
    assert.deepEqual(parseTxtBundleTags("#cottagebedroom #calmretreat"), ["cottagebedroom", "calmretreat"]);
    assert.deepEqual(parseTxtBundleTags("one, two"), ["one", "two"]);
    assert.deepEqual(parseTxtBundleTags("#one, #two"), ["one", "two"]);
    assert.deepEqual(parseTxtBundleTags("#one\n#two"), ["one", "two"]);
    assert.deepEqual(parseTxtBundleTags("#one #two, three four"), ["one", "two", "three four"]);
    assert.deepEqual(parseTxtBundleTags(""), []);
    assert.deepEqual(parseTxtBundleTags("#One, one, #one"), ["One"]);
});

test("parses txt bundle metadata without changing legacy tag parsing", () => {
    assert.deepEqual(
        parseTxtBundleMetadata("Description text\n\nYOUTUBE STUDIO TAGS: #one #two"),
        { content: "Description text", tags: ["one", "two"] },
    );
    assert.deepEqual(
        parseTxtBundleMetadata("Description only"),
        { content: "Description only", tags: [] },
    );
    assert.deepEqual(parseDescriptionMetadata("Description text\n\nYOUTUBE STUDIO TAGS: #one #two").tags, ["#one #two"]);
});

test("counts txt bundle tag rows per line instead of comma-separated tokens", () => {
    assert.equal(countTxtBundleTagRows("Description\n\nYOUTUBE STUDIO TAGS: #one #two"), 1);
    assert.equal(countTxtBundleTagRows("Description\n\nYOUTUBE STUDIO TAGS:\none, two\nthree"), 2);
    assert.equal(countTxtBundleTagRows("Description\n\nYOUTUBE STUDIO TAGS:\n\nalpha, beta\n\n"), 1);
    assert.equal(countTxtBundleTagRows("Description only"), 0);
    assert.equal(countTxtBundleTagRows("Description\n\nYOUTUBE STUDIO TAGS:"), 0);
});
