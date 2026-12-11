import assert from "node:assert/strict";
import test from "node:test";
import { createTestDatabase } from "../../packages/shared/src/db/testing.ts";
import { pgliteAdapter } from "../../packages/shared/src/db/client.ts";
import type { Db } from "../../packages/shared/src/db/client.ts";
import { dispatchDue, enqueueNotification } from "../../apps/worker/src/notifications/outbox.ts";
import { formatNotification } from "../../apps/worker/src/notifications/formatter.ts";

interface Fixture {
    db: Db;
    close: () => Promise<void>;
    ownerId: string;
    otherOwnerId: string;
    occurrenceId: string;
}

async function fixture(): Promise<Fixture> {
    const { database } = await createTestDatabase();
    const db = pgliteAdapter(database);
    await db.query(`INSERT INTO muse_owners (id) VALUES ('owner-1'), ('owner-2')`);
    await db.query(
        `INSERT INTO credential_configs (id, owner_id, provider, label, status)
         VALUES ('11111111-1111-1111-1111-111111111111', 'owner-1', 'google_drive', 'main', 'connected'),
                ('11111111-1111-1111-1111-111111111112', 'owner-2', 'google_drive', 'main', 'connected')`,
    );
    await db.query(
        `INSERT INTO google_connections (id, owner_id, credential_id, provider, provider_account_id)
         VALUES ('22222222-2222-2222-2222-222222222222', 'owner-1', '11111111-1111-1111-1111-111111111111', 'google_drive', 'acct-1'),
                ('22222222-2222-2222-2222-222222222223', 'owner-2', '11111111-1111-1111-1111-111111111112', 'google_drive', 'acct-2')`,
    );
    await db.query(
        `INSERT INTO drive_accounts (id, owner_id, connection_id, label)
         VALUES ('33333333-3333-3333-3333-333333333333', 'owner-1', '22222222-2222-2222-2222-222222222222', 'd1'),
                ('33333333-3333-3333-3333-333333333334', 'owner-2', '22222222-2222-2222-2222-222222222223', 'd2')`,
    );
    await db.query(
        `INSERT INTO channels (id, owner_id, connection_id, youtube_channel_id, title)
         VALUES ('44444444-4444-4444-4444-444444444444', 'owner-1', '22222222-2222-2222-2222-222222222222', 'yt-1', 'C1'),
                ('44444444-4444-4444-4444-444444444445', 'owner-2', '22222222-2222-2222-2222-222222222223', 'yt-2', 'C2')`,
    );
    await db.query(
        `INSERT INTO schedules (id, owner_id, channel_id, drive_account_id, name, folder_url, source_mode, title, description, visibility, timezone, due_at, recurrence, status, next_run_at)
         VALUES ('99999999-9999-9999-9999-999999999999', 'owner-1', '44444444-4444-4444-4444-444444444444', '33333333-3333-3333-3333-333333333333', 'Morning show', 'x', 'single_video', 'T', 'D', 'private', 'Asia/Jakarta', '2030-01-01T01:30:00.000Z', '{"kind":"none"}', 'active', '2030-01-01T01:30:00.000Z')`,
    );
    const occurrences = await db.query<{ id: string }>(
        `INSERT INTO occurrences (schedule_id, owner_id, due_at, status)
         VALUES ('99999999-9999-9999-9999-999999999999', 'owner-1', '2030-01-01T01:30:00.000Z', 'completed')
         RETURNING id`,
    );
    await db.query(
        `INSERT INTO telegram_bindings (owner_id, instance_key, chat_id)
         VALUES ('owner-1', 'inst-1', 'chat-owner-1')`,
    );
    return { db, close: () => database.close(), ownerId: "owner-1", otherOwnerId: "owner-2", occurrenceId: occurrences[0].id };
}

async function outboxRows(f: Fixture) {
    return await f.db.query<{
        status: string;
        attempts: number;
        ownerId: string;
        lastError: string | null;
        nextAttemptAt: Date;
    }>(
        `SELECT status, attempts, owner_id AS "ownerId", last_error AS "lastError", next_attempt_at AS "nextAttemptAt" FROM notification_outbox ORDER BY created_at`,
    );
}

test("success and terminal failure enqueue owner-bound rows with redacted text and a deep link", async (t) => {
    const f = await fixture();
    t.after(f.close);
    const success = await enqueueNotification(f.db, {
        ownerId: f.ownerId,
        occurrenceId: f.occurrenceId,
        kind: "upload_success",
        payload: {
            scheduleId: "99999999-9999-9999-9999-999999999999",
            scheduleName: "Morning show",
            title: "Episode 1",
            videoId: "vid-1",
            videoUrl: "https://www.youtube.com/watch?v=vid-1",
        },
    });
    assert.ok(success);
    assert.equal(success!.ownerId, f.ownerId);
    assert.equal(success!.status, "pending");

    // Duplicate enqueue for the same occurrence+kind is a no-op.
    const duplicate = await enqueueNotification(f.db, {
        ownerId: f.ownerId,
        occurrenceId: f.occurrenceId,
        kind: "upload_success",
        payload: { title: "duplicate" },
    });
    assert.equal(duplicate, null);

    const failureOccurrence = await f.db.query<{ id: string }>(
        `INSERT INTO occurrences (schedule_id, owner_id, due_at, status)
         VALUES ('99999999-9999-9999-9999-999999999999', 'owner-1', '2030-01-02T01:30:00.000Z', 'failed')
         RETURNING id`,
    );
    const failure = await enqueueNotification(f.db, {
        ownerId: f.ownerId,
        occurrenceId: failureOccurrence[0].id,
        kind: "schedule_failure",
        payload: {
            scheduleId: "99999999-9999-9999-9999-999999999999",
            scheduleName: "Morning show",
            errorCode: "NO_FINISHED_VIDEO",
            errorMessage: "The single_video folder has no finished video",
        },
    });
    assert.ok(failure);
    assert.deepEqual((await outboxRows(f)).map((row) => row.ownerId), [f.ownerId, f.ownerId]);
    assert.deepEqual((await outboxRows(f)).map((row) => row.status), ["pending", "pending"]);

    const sent: Array<{ ownerId: string; chatId: string; text: string }> = [];
    const result = await dispatchDue(f.db, {
        now: new Date("2030-01-01T10:00:00.000Z"),
        send: async (input) => {
            sent.push(input);
        },
    });
    assert.equal(result.delivered, 2);
    assert.deepEqual(sent.map((entry) => entry.chatId), ["chat-owner-1", "chat-owner-1"]);
    assert.ok(sent.every((entry) => entry.ownerId === f.ownerId));

    const successText = sent[0].text;
    assert.ok(successText.includes("Episode 1"));
    assert.ok(successText.includes("https://www.youtube.com/watch?v=vid-1"));
    assert.ok(successText.includes("/schedules/99999999-9999-9999-9999-999999999999"));
    const failureText = sent[1].text;
    assert.ok(failureText.includes("Morning show"));
    assert.ok(failureText.includes("NO_FINISHED_VIDEO"));
    assert.ok(failureText.includes("/schedules/"));

    for (const text of sent.map((entry) => entry.text)) {
        assert.equal(/chat-owner-1|chat-owner-2|chat_id/i.test(text), false, "no chat ids may leak");
        assert.equal(/googleapis\.com|access_token|bearer/i.test(text), false, "no secrets may leak");
    }

    const rows = await outboxRows(f);
    assert.deepEqual(rows.map((row) => row.status), ["delivered", "delivered"]);

    // Redelivery of delivered rows is a no-op.
    const again = await dispatchDue(f.db, {
        now: new Date("2030-01-01T10:01:00.000Z"),
        send: async (input) => {
            sent.push(input);
        },
    });
    assert.equal(again.delivered, 0);
    assert.equal(sent.length, 2);
});

test("an unavailable gateway retries with backoff and keeps upload state untouched", async (t) => {
    const f = await fixture();
    t.after(f.close);
    await enqueueNotification(f.db, {
        ownerId: f.ownerId,
        occurrenceId: f.occurrenceId,
        kind: "upload_success",
        payload: { scheduleId: "99999999-9999-9999-9999-999999999999", title: "Episode", videoUrl: "https://youtu.be/vid" },
    });
    const occurrenceBefore = await f.db.query<{ status: string }>(`SELECT status FROM occurrences WHERE id = $1`, [f.occurrenceId]);
    assert.equal(occurrenceBefore[0].status, "completed");

    const now = new Date("2030-01-01T10:00:00.000Z");
    const result = await dispatchDue(f.db, {
        now,
        send: async () => {
            throw new Error("gateway unavailable");
        },
        backoffMs: (attempts) => attempts * 1000,
    });
    assert.equal(result.retried, 1);
    assert.equal(result.failed, 0);

    const [row] = await outboxRows(f);
    assert.equal(row.status, "pending");
    assert.equal(row.attempts, 1);
    assert.equal(row.lastError, "gateway unavailable");
    assert.equal(new Date(row.nextAttemptAt).getTime(), now.getTime() + 1000);

    const occurrenceAfter = await f.db.query<{ status: string }>(`SELECT status FROM occurrences WHERE id = $1`, [f.occurrenceId]);
    assert.equal(occurrenceAfter[0].status, "completed", "delivery failure must not touch upload state");

    // Before the backoff window elapses nothing is retried.
    const early = await dispatchDue(f.db, { now: new Date(now.getTime() + 500), send: async () => {} });
    assert.equal(early.delivered + early.retried + early.failed, 0);

    // After backoff the retry succeeds.
    const retried = await dispatchDue(f.db, {
        now: new Date(now.getTime() + 1000),
        send: async () => {},
        backoffMs: (attempts) => attempts * 1000,
    });
    assert.equal(retried.delivered, 1);
});

test("delivery failures exhaust into a failed terminal row", async (t) => {
    const f = await fixture();
    t.after(f.close);
    await enqueueNotification(f.db, {
        ownerId: f.ownerId,
        occurrenceId: f.occurrenceId,
        kind: "schedule_failure",
        payload: { scheduleId: "99999999-9999-9999-9999-999999999999", errorCode: "X", errorMessage: "y" },
    });
    const now = new Date("2030-01-01T10:00:00.000Z");
    const result = await dispatchDue(f.db, {
        now,
        send: async () => {
            throw new Error("down");
        },
        maxAttempts: 1,
    });
    assert.equal(result.failed, 1);
    const [row] = await outboxRows(f);
    assert.equal(row.status, "failed");
});

test("a binding owned by another owner never receives the message", async (t) => {
    const f = await fixture();
    t.after(f.close);
    // Remove owner-1's binding; only owner-2 has one.
    await f.db.query(`DELETE FROM telegram_bindings WHERE owner_id = 'owner-1'`);
    await f.db.query(
        `INSERT INTO telegram_bindings (owner_id, instance_key, chat_id) VALUES ('owner-2', 'inst-2', 'chat-owner-2')`,
    );
    await enqueueNotification(f.db, {
        ownerId: f.ownerId,
        occurrenceId: f.occurrenceId,
        kind: "upload_success",
        payload: { scheduleId: "99999999-9999-9999-9999-999999999999", title: "Episode" },
    });

    const sent: Array<{ ownerId: string; chatId: string }> = [];
    const result = await dispatchDue(f.db, {
        now: new Date("2030-01-01T10:00:00.000Z"),
        send: async (input) => {
            sent.push(input);
        },
        maxAttempts: 3,
    });
    assert.equal(sent.length, 0, "cross-owner routing must be impossible");
    assert.equal(result.delivered, 0);
    const [row] = await outboxRows(f);
    assert.equal(row.status, "pending");
    assert.equal(row.lastError, "NO_TELEGRAM_BINDING");
});

test("the formatter redacts secrets and keeps the deep link", () => {
    const text = formatNotification(
        "schedule_failure",
        {
            scheduleId: "abc",
            scheduleName: "Show",
            errorCode: "SOURCE",
            errorMessage: "Bearer abc123 token=secret https://www.googleapis.com/upload/youtube/v3/videos?upload_id=xyz",
        },
        { baseUrl: "https://muse.example" },
    );
    assert.ok(text.includes("https://muse.example/schedules/abc"));
    assert.equal(text.includes("abc123"), false);
    assert.equal(text.includes("secret"), false);
    assert.equal(text.includes("upload_id=xyz"), false);
    assert.ok(text.includes("[REDACTED_UPLOAD_SESSION]"));
});
