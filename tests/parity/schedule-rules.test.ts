import assert from "node:assert/strict";
import test from "node:test";
import { createScheduleSchema, updateScheduleSchema, resolveUploadTags } from "../../packages/shared/src/validators/schedule.ts";
import { computeNextPublishAt } from "../../packages/shared/src/utils/recurring.ts";

const payload = {
    channelId: "11111111-1111-4111-8111-111111111111",
    name: "Schedule",
    sourceConfig: {
        videoSourceMode: "single_video",
        fullDrive: {
            folderUrl: "https://drive.google.com/drive/folders/root-folder_123?usp=sharing",
            driveAccountId: "22222222-2222-4222-8222-222222222222",
        },
    },
    publishAt: "2026-09-18T10:00:00.000Z",
};

test("reference creation defaults require the initial date and preserve manual existing values", () => {
    const result = createScheduleSchema.parse(payload);
    assert.equal(result.ytVisibility, "public");
    assert.equal(result.publishMode, "recurring");
    assert.deepEqual(result.recurringConfig, { frequency: "daily", timeSlot: "08:00", endMode: "never" });
    assert.equal(result.ytCategoryId, "22");
    assert.equal(result.ytMadeForKids, false);
    assert.equal(result.ytAiGenerated, false);
    assert.equal(result.uploadStrategy, "immediate");
    assert.equal(createScheduleSchema.safeParse({ ...payload, publishAt: undefined }).success, false);
    assert.equal(createScheduleSchema.parse({ ...payload, ytVisibility: "private", publishMode: "one_time" }).ytVisibility, "private");
    assert.deepEqual(updateScheduleSchema.parse({ name: "Renamed" }), { name: "Renamed" });
});

test("strict single-video wrapper rejects omitted/unsupported modes, composition and manual metadata", () => {
    for (const videoSourceMode of [undefined, "multi_file", "full_drive", "single_file"]) {
        assert.equal(createScheduleSchema.safeParse({ ...payload, sourceConfig: { ...payload.sourceConfig, videoSourceMode } }).success, false);
    }
    for (const extra of [{ audio: {} }, { intro: { enabled: true } }, { outro: {} }]) {
        assert.equal(createScheduleSchema.safeParse({ ...payload, sourceConfig: { ...payload.sourceConfig, ...extra } }).success, false);
    }
    assert.equal(createScheduleSchema.safeParse({ ...payload, title: "Ignored override" }).success, false);
    assert.equal(createScheduleSchema.safeParse({ ...payload, durationMode: "loop_count" }).success, false);
});

test("selected remote subfolder, ordering and opt-in cleanup retain source category defaults", () => {
    const result = createScheduleSchema.parse({ ...payload, sourceConfig: {
        ...payload.sourceConfig,
        video: { order: "sequential", driveSubfolderId: "remote-subfolder_1" },
        title: { deleteAfterUse: true }, description: {},
    } });
    assert.deepEqual(result.sourceConfig.video, { assetIds: [], order: "sequential", deleteAfterUse: false, driveSubfolderId: "remote-subfolder_1" });
    assert.equal(result.sourceConfig.title?.deleteAfterUse, true);
    assert.equal(result.sourceConfig.description?.deleteAfterUse, false);
    assert.equal(result.sourceConfig.thumbnail, undefined);
    for (const fullDrive of [undefined, { folderUrl: "https://drive.google.com/file/d/file-id/view", driveAccountId: payload.sourceConfig.fullDrive.driveAccountId }]) {
        assert.equal(createScheduleSchema.safeParse({ ...payload, sourceConfig: { ...payload.sourceConfig, fullDrive } }).success, false);
    }
    assert.equal(createScheduleSchema.safeParse({ ...payload, sourceConfig: { ...payload.sourceConfig, video: { driveSubfolderId: "../escape" } } }).success, false);
});

test("source upload tag precedence distinguishes absent tags from an explicit empty source", () => {
    assert.deepEqual(resolveUploadTags(undefined, ["schedule"]), ["schedule"]);
    assert.deepEqual(resolveUploadTags([], ["schedule"]), []);
    assert.deepEqual(resolveUploadTags(["source"], ["schedule"]), ["source"]);
});

test("reference daily/weekly preserve original time over timeSlot and retain end conditions", () => {
    const original = new Date("2026-12-12T01:00:00Z");
    const daily = { frequency: "daily" as const, timeSlot: "15:30", endMode: "never" as const };
    assert.equal(computeNextPublishAt(original, daily, "Asia/Jakarta", 1, original)?.toISOString(), "2026-12-13T01:00:00.000Z");
    const weekly = { ...daily, frequency: "weekly" as const, weekdays: [3, 1] };
    assert.equal(computeNextPublishAt(original, weekly, "Asia/Jakarta", 1, original)?.toISOString(), "2026-12-14T01:00:00.000Z");
    assert.equal(computeNextPublishAt(original, { ...daily, endMode: "after_count", endValue: 1 }, "Asia/Jakarta", 1, original), null);
    assert.equal(computeNextPublishAt(original, { ...daily, endMode: "until_date", endValue: "2026-12-12T23:00:00Z" }, "Asia/Jakarta", 0, original), null);
    assert.deepEqual(weekly.weekdays, [3, 1]);
});

test("approved custom correction advances elapsed 1/6/12/24/36 hours and retains end limits", () => {
    const original = new Date("2026-12-12T01:00:00Z");
    for (const intervalHours of [1, 6, 12, 24, 36]) {
        const config = { frequency: "custom" as const, intervalHours, timeSlot: "08:00", endMode: "never" as const };
        assert.equal(computeNextPublishAt(original, config, "Asia/Jakarta", 1, original)?.getTime(), original.getTime() + intervalHours * 3_600_000);
        assert.equal(computeNextPublishAt(original, { ...config, endMode: "after_count", endValue: 1 }, "Asia/Jakarta", 1, original), null);
        assert.equal(computeNextPublishAt(original, { ...config, endMode: "until_date", endValue: original.toISOString() }, "Asia/Jakarta", 0, original), null);
        assert.notEqual(computeNextPublishAt(original, { ...config, endMode: "until_date", endValue: new Date(original.getTime() + intervalHours * 3_600_000).toISOString() }, "Asia/Jakarta", 0, original), null);
    }
    for (const intervalHours of [0, -1, 1.5]) {
        assert.equal(createScheduleSchema.safeParse({ ...payload, recurringConfig: { frequency: "custom", intervalHours, timeSlot: "08:00", endMode: "never" } }).success, false);
    }
});

test("custom interval uses elapsed duration across midnight and both DST transitions", () => {
    for (const [base, expected] of [
        ["2026-12-12T16:00:00Z", "2026-12-12T22:00:00.000Z"],
        ["2026-03-08T05:00:00Z", "2026-03-08T11:00:00.000Z"],
        ["2026-11-01T04:00:00Z", "2026-11-01T10:00:00.000Z"],
    ]) {
        const original = new Date(base);
        assert.equal(computeNextPublishAt(original, { frequency: "custom", intervalHours: 6, timeSlot: "00:00", endMode: "never" }, "America/New_York", 0, original)?.toISOString(), expected);
    }
});
