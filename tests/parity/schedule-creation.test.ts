import assert from "node:assert/strict";
import test from "node:test";
import { nextScheduleName } from "../../packages/shared/src/schedule-creation.ts";

test("fills an empty new-schedule name from the selected channel", () => {
    assert.equal(nextScheduleName({
        currentName: "",
        previousChannelTitle: null,
        nextChannelTitle: "Channel One",
        isEditing: false,
    }), "Channel One");
});

test("updates a previously auto-filled name when the channel changes", () => {
    assert.equal(nextScheduleName({
        currentName: "Channel One",
        previousChannelTitle: "Channel One",
        nextChannelTitle: "Channel Two",
        isEditing: false,
    }), "Channel Two");
});

test("preserves a manually edited name", () => {
    assert.equal(nextScheduleName({
        currentName: "My custom schedule",
        previousChannelTitle: "Channel One",
        nextChannelTitle: "Channel Two",
        isEditing: false,
    }), "My custom schedule");
});

test("preserves the stored name while editing an existing schedule", () => {
    assert.equal(nextScheduleName({
        currentName: "Channel One",
        previousChannelTitle: "Channel One",
        nextChannelTitle: "Channel Two",
        isEditing: true,
    }), "Channel One");
});
