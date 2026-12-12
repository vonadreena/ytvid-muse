import assert from "node:assert/strict";
import test from "node:test";
import { summarizeTitleLines, YOUTUBE_TITLE_MAX_LENGTH } from "../../packages/shared/src/content/title.ts";

test("summarizes non-empty title lines and keeps original line numbers", () => {
    const summary = summarizeTitleLines("Short\n\n  Longer title  \n");
    assert.deepEqual(summary, {
        lineCount: 2,
        maxLineLength: 12,
        overLimitCount: 0,
        overLimitLines: [],
    });
});

test("accepts exactly 100 characters and rejects 101", () => {
    assert.equal(YOUTUBE_TITLE_MAX_LENGTH, 100);
    const exact = summarizeTitleLines("x".repeat(100));
    assert.equal(exact.overLimitCount, 0);
    const over = summarizeTitleLines(`first\n${"x".repeat(101)}`);
    assert.equal(over.overLimitCount, 1);
    assert.equal(over.overLimitLines[0]?.lineNumber, 2);
    assert.equal(over.overLimitLines[0]?.length, 101);
    assert.equal(over.overLimitLines[0]?.preview.length, 80);
});

test("bounds over-limit details while preserving the total count", () => {
    const summary = summarizeTitleLines(["a".repeat(101), "b".repeat(102), "c".repeat(103)].join("\n"), 100, 2);
    assert.equal(summary.overLimitCount, 3);
    assert.equal(summary.overLimitLines.length, 2);
    assert.deepEqual(summary.overLimitLines.map((line) => line.lineNumber), [1, 2]);
});
