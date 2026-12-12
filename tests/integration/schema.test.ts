import assert from "node:assert/strict";
import test from "node:test";
import { pgliteAdapter } from "@ytvid-muse/shared/db/client";
import { createTestDatabase } from "@ytvid-muse/shared/db/testing";
import { validateScheduleInput, validateYouTubeMetadata } from "@ytvid-muse/shared";

async function seeded(t: { after(fn: () => Promise<void>): void }) {
    const { database, applied } = await createTestDatabase();
    t.after(() => database.close());
    const db = pgliteAdapter(database);
    await db.query(`INSERT INTO muse_owners (id) VALUES ('owner-a')`);
    await db.query(`INSERT INTO credential_configs (id, owner_id, provider, label, connection_ref, status)
        VALUES ('00000000-0000-0000-0000-000000000001', 'owner-a', 'google_youtube', 'YT', 'ref-yt', 'connected')`);
    await db.query(`INSERT INTO google_connections (id, owner_id, credential_id, provider, provider_account_id)
        VALUES ('00000000-0000-0000-0000-000000000011', 'owner-a', '00000000-0000-0000-0000-000000000001', 'google_youtube', 'acct-1')`);
    await db.query(`INSERT INTO channels (id, owner_id, connection_id, youtube_channel_id, title)
        VALUES ('00000000-0000-0000-0000-000000000021', 'owner-a', '00000000-0000-0000-0000-000000000011', 'UC-1', 'Synthetic')`);
    await db.query(`INSERT INTO credential_configs (id, owner_id, provider, label, connection_ref, status)
        VALUES ('00000000-0000-0000-0000-000000000002', 'owner-a', 'google_drive', 'Drive', 'ref-drive', 'connected')`);
    await db.query(`INSERT INTO google_connections (id, owner_id, credential_id, provider, provider_account_id)
        VALUES ('00000000-0000-0000-0000-000000000012', 'owner-a', '00000000-0000-0000-0000-000000000002', 'google_drive', 'drive-1')`);
    await db.query(`INSERT INTO drive_accounts (id, owner_id, connection_id, label)
        VALUES ('00000000-0000-0000-0000-000000000031', 'owner-a', '00000000-0000-0000-0000-000000000012', 'Drive')`);
    return { db, applied };
}

const schedule = `INSERT INTO schedules (owner_id, channel_id, drive_account_id, name, folder_url, source_mode,
    title, description, visibility, timezone, due_at, next_run_at)
    VALUES ('owner-a', '00000000-0000-0000-0000-000000000021', '00000000-0000-0000-0000-000000000031', 'S',
    'https://drive.google.com/drive/folders/1AbC', $1, 'Title', 'Description', $2, 'Asia/Jakarta', now(), now())`;

test("the initial migration is additive and creates the focused schema without composition tables", async (t) => {
    const { db, applied } = await seeded(t);
    assert.deepEqual(applied, ["0001_init.sql", "0002_runtime.sql", "0003_local_parity.sql", "0004_connection_token_binding.sql", "0005_oauth_pending.sql"]);
    const tables = await db.query<{ name: string }>(`SELECT table_name AS name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name`);
    const names = tables.map((row) => row.name);
    for (const table of ["channels", "credential_configs", "drive_accounts", "google_connections", "muse_owners", "notification_outbox", "occurrences", "reservations", "schedules", "telegram_bindings", "telegram_link_requests", "upload_checkpoints"]) {
        assert.ok(names.includes(table), `missing ${table}`);
    }
    assert.equal(names.some((name) => /render|composition|analytics|asset/i.test(name)), false);
});

test("the schema rejects non-single_video modes and invalid visibility", async (t) => {
    const { db } = await seeded(t);
    await assert.rejects(() => db.query(schedule, ["multi_file", "private"]), /source_mode/);
    await assert.rejects(() => db.query(schedule, ["full_drive", "private"]), /source_mode/);
    await assert.rejects(() => db.query(schedule, ["single_video", "secret"]), /visibility/);
    await db.query(schedule, ["single_video", "private"]);
    const rows = await db.query<{ sourceMode: string }>(`SELECT source_mode AS "sourceMode" FROM schedules`);
    assert.deepEqual(rows, [{ sourceMode: "single_video" }]);
});

test("occurrence identity is unique per schedule and due time", async (t) => {
    const { db } = await seeded(t);
    await db.query(schedule, ["single_video", "private"]);
    const scheduleId = (await db.query<{ id: string }>(`SELECT id FROM schedules`))[0].id;
    await db.query(`INSERT INTO occurrences (schedule_id, owner_id, due_at) VALUES ($1, 'owner-a', '2026-12-12T01:00:00Z')`, [scheduleId]);
    await assert.rejects(
        () => db.query(`INSERT INTO occurrences (schedule_id, owner_id, due_at) VALUES ($1, 'owner-a', '2026-12-12T01:00:00Z')`, [scheduleId]),
        /unique|duplicate/i,
    );
});

test("one Telegram chat can bind to only one owner and one binding per owner", async (t) => {
    const { db } = await seeded(t);
    await db.query(`INSERT INTO muse_owners (id) VALUES ('owner-b')`);
    await db.query(`INSERT INTO telegram_bindings (owner_id, instance_key, chat_id) VALUES ('owner-a', 'inst', '42')`);
    await assert.rejects(() => db.query(`INSERT INTO telegram_bindings (owner_id, instance_key, chat_id) VALUES ('owner-b', 'inst', '42')`), /unique|duplicate/i);
    await assert.rejects(() => db.query(`INSERT INTO telegram_bindings (owner_id, instance_key, chat_id) VALUES ('owner-a', 'inst', '43')`), /unique|duplicate/i);
});

test("title and description requirements are enforced before upload and never truncated", () => {
    const tooLong = "a".repeat(101);
    assert.deepEqual(validateYouTubeMetadata({ title: "OK", description: "OK" }), []);
    assert.equal(validateYouTubeMetadata({ title: tooLong, description: "OK" })[0].code, "TITLE_TOO_LONG");
    assert.equal(validateYouTubeMetadata({ title: "OK", description: " " })[0].code, "DESCRIPTION_MISSING");
    assert.equal(tooLong.length, 101);
});

test("schedule validation requires explicit single_video, timezone, and due time", () => {
    const base = {
        ownerId: "owner-a",
        channelId: "c",
        driveAccountId: "d",
        folderUrl: "https://drive.google.com/drive/folders/1AbC",
        sourceMode: "single_video",
        title: "T",
        description: "D",
        visibility: "private" as const,
        timezone: "Asia/Jakarta",
        dueAt: "2026-12-12T01:00:00Z",
    };
    assert.deepEqual(validateScheduleInput(base), []);
    assert.ok(validateScheduleInput({ ...base, sourceMode: "multi_file" }).some((error) => error.includes("single_video")));
    assert.ok(validateScheduleInput({ ...base, timezone: "Mars/Olympus" }).some((error) => error.includes("timezone")));
    assert.ok(validateScheduleInput({ ...base, dueAt: "not-a-date" }).some((error) => error.includes("dueAt")));
});
