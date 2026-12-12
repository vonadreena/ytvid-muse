import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "../../apps/api/src/server.ts";
import { signContextToken } from "../../apps/muse-space/bridge.ts";
import { createTestDatabase } from "../../packages/shared/src/db/testing.ts";
import { pgliteAdapter } from "../../packages/shared/src/db/client.ts";
import { seedGoogleSchedule } from "../helpers/google-bindings.ts";

const SECRET = "schedule-options-test-secret";
const NOW = Date.parse("2026-12-12T12:00:00.000Z");

test("local single-video options round-trip and metadata edits keep the consumed due time", async (t) => {
    const previousKey = process.env.TOKENS_MASTER_KEY;
    process.env.TOKENS_MASTER_KEY = "ab".repeat(32);
    const { database } = await createTestDatabase();
    const db = pgliteAdapter(database);
    const graph = await seedGoogleSchedule(db, "owner-a", "options");
    const app = createServer({ db, secret: SECRET, now: () => NOW });
    t.after(async () => {
        await app.close(); await database.close();
        if (previousKey === undefined) delete process.env.TOKENS_MASTER_KEY; else process.env.TOKENS_MASTER_KEY = previousKey;
    });
    const headers = () => ({ "x-muse-context": signContextToken({ secret: SECRET, ownerId: "owner-a", issuedAt: NOW, nonce: Math.random().toString(36).slice(2) }) });

    const created = await app.inject({
        method: "POST",
        url: "/schedules",
        headers: headers(),
        payload: {
            channelId: graph.youtube.bindingId,
            sourceConfig: {
                videoSourceMode: "single_video",
                fullDrive: { folderUrl: "https://drive.google.com/drive/folders/Folder_1", driveAccountId: graph.drive.bindingId },
            },
            name: "Parity schedule",
            title: "Parity title",
            description: "Parity description",
            ytTags: ["parity", "single"],
            ytVisibility: "private",
            ytCategoryId: "27",
            ytMadeForKids: true,
            ytAiGenerated: true,
            ytPlaylistName: "Muse Test",
            publishAt: "2026-12-13T09:00:00.000Z",
            timezone: "Asia/Jakarta",
            publishMode: "recurring",
            recurringConfig: { frequency: "custom", intervalHours: 36, timeSlot: "09:00", endMode: "after_count", endValue: 3 },
            uploadStrategy: "before_publish",
        },
    });
    assert.equal(created.statusCode, 200, created.body);
    const schedule = created.json();
    assert.equal(schedule.sourceMode, "single_video");
    assert.equal(schedule.folderUrl, "https://drive.google.com/drive/folders/Folder_1");
    assert.equal(schedule.driveAccountId, graph.drive.bindingId);
    assert.deepEqual(schedule.tags, ["parity", "single"]);
    assert.equal(schedule.visibility, "private");
    assert.equal(schedule.ytCategoryId, "27");
    assert.equal(schedule.ytMadeForKids, true);
    assert.equal(schedule.ytAiGenerated, true);
    assert.equal(schedule.ytPlaylistName, "Muse Test");
    assert.equal(schedule.publishMode, "recurring");
    assert.equal(schedule.uploadStrategy, "before_publish");
    assert.equal(schedule.recurringConfig.intervalHours, 36);
    assert.equal(new Date(schedule.nextRunAt).toISOString(), "2026-12-13T09:00:00.000Z");

    await db.query(`INSERT INTO occurrences (schedule_id, owner_id, due_at) VALUES ($1, 'owner-a', $2)`, [schedule.id, "2026-12-13T09:00:00.000Z"]);
    const edited = await app.inject({
        method: "PATCH",
        url: `/schedules/${schedule.id}`,
        headers: headers(),
        payload: { title: "Edited title" },
    });
    assert.equal(edited.statusCode, 200, edited.body);
    assert.equal(edited.json().title, "Edited title");
    assert.equal(new Date(edited.json().nextRunAt).toISOString(), "2026-12-13T09:00:00.000Z");

    const explicit = await app.inject({
        method: "POST",
        url: "/schedules",
        headers: headers(),
        payload: {
            channelId: graph.youtube.bindingId,
            driveAccountId: graph.drive.bindingId,
            folderUrl: "https://drive.google.com/drive/folders/Folder_2",
            sourceMode: "single_video",
            title: "Explicit mode",
            description: "Description",
            visibility: "private",
            timezone: "UTC",
            dueAt: "2026-12-14T09:00:00.000Z",
        },
    });
    assert.equal(explicit.statusCode, 200);
    const rejected = await app.inject({
        method: "POST",
        url: "/schedules",
        headers: headers(),
        payload: {
            channelId: graph.youtube.bindingId,
            driveAccountId: graph.drive.bindingId,
            folderUrl: "https://drive.google.com/drive/folders/Folder_2",
            sourceMode: "multi_file",
            title: "Invalid",
            description: "Description",
            visibility: "private",
            timezone: "UTC",
            dueAt: "2026-12-14T09:00:00.000Z",
        },
    });
    assert.equal(rejected.statusCode, 422);
    assert.equal(rejected.json().code, "UNSUPPORTED_SOURCE_MODE");
});
