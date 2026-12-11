import assert from "node:assert/strict";
import test from "node:test";
import { createTestDatabase } from "../../packages/shared/src/db/testing.ts";
import { pgliteAdapter } from "../../packages/shared/src/db/client.ts";
import type { Db } from "../../packages/shared/src/db/client.ts";
import type { Occurrence } from "../../packages/shared/src/db/contracts.ts";
import {
    OCCURRENCE_COLUMNS,
    claimOccurrence,
    materializeDueOccurrences,
    reconcileOverdue,
} from "../../apps/worker/src/scheduler/occurrences.ts";
import { scanOnce } from "../../apps/worker/src/scheduler/scanner.ts";

interface Fixture {
    db: Db;
    close: () => Promise<void>;
    ownerId: string;
    scheduleId: string;
}

async function fixture(): Promise<Fixture> {
    const { database } = await createTestDatabase();
    const db = pgliteAdapter(database);
    await db.query(`INSERT INTO muse_owners (id, display_name) VALUES ($1, $2)`, ["owner-1", "Owner"]);
    await db.query(
        `INSERT INTO credential_configs (id, owner_id, provider, label, status) VALUES ($1, $2, 'google_drive', 'main', 'connected')`,
        ["11111111-1111-1111-1111-111111111111", "owner-1"],
    );
    await db.query(
        `INSERT INTO google_connections (id, owner_id, credential_id, provider, provider_account_id)
         VALUES ($1, $2, $3, 'google_drive', 'acct')`,
        ["22222222-2222-2222-2222-222222222222", "owner-1", "11111111-1111-1111-1111-111111111111"],
    );
    await db.query(
        `INSERT INTO drive_accounts (id, owner_id, connection_id, label)
         VALUES ($1, $2, $3, 'drive')`,
        ["33333333-3333-3333-3333-333333333333", "owner-1", "22222222-2222-2222-2222-222222222222"],
    );
    await db.query(
        `INSERT INTO channels (id, owner_id, connection_id, youtube_channel_id, title)
         VALUES ($1, $2, $3, 'yt-1', 'Channel')`,
        ["44444444-4444-4444-4444-444444444444", "owner-1", "22222222-2222-2222-2222-222222222222"],
    );
    return { db, close: () => database.close(), ownerId: "owner-1", scheduleId: "" };
}

async function insertSchedule(
    f: Fixture,
    input: {
        id?: string;
        status?: string;
        dueAt: string;
        nextRunAt: string | null;
        recurrence?: unknown;
        timezone?: string;
    },
): Promise<string> {
    const id = input.id ?? crypto.randomUUID();
    await f.db.query(
        `INSERT INTO schedules
            (id, owner_id, channel_id, drive_account_id, name, folder_url, source_mode, title, description, visibility, timezone, due_at, recurrence, status, next_run_at)
         VALUES ($1, $2, $3, $4, $5, 'https://drive.google.com/drive/folders/root', 'single_video', 'Title', 'Description', 'private', $6, $7, $8::jsonb, $9, $10)`,
        [
            id,
            f.ownerId,
            "44444444-4444-4444-4444-444444444444",
            "33333333-3333-3333-3333-333333333333",
            `Schedule ${id.slice(0, 4)}`,
            input.timezone ?? "Asia/Jakarta",
            input.dueAt,
            JSON.stringify(input.recurrence ?? { kind: "none" }),
            input.status ?? "active",
            input.nextRunAt,
        ],
    );
    return id;
}

async function occurrenceRows(f: Fixture): Promise<Occurrence[]> {
    return await f.db.query<Occurrence>(`SELECT ${OCCURRENCE_COLUMNS} FROM occurrences ORDER BY due_at ASC`);
}

test("materializes only active due schedules and advances recurrence by one period", async (t) => {
    const f = await fixture();
    t.after(f.close);
    const now = new Date("2030-01-01T10:00:00.000Z");

    const active = await insertSchedule(f, {
        dueAt: "2030-01-01T01:30:00.000Z",
        nextRunAt: "2030-01-01T01:30:00.000Z",
        recurrence: { kind: "daily", time: "08:30" },
    });
    const paused = await insertSchedule(f, {
        dueAt: "2030-01-01T01:30:00.000Z",
        nextRunAt: "2030-01-01T01:30:00.000Z",
        recurrence: { kind: "daily", time: "08:30" },
        status: "paused",
    });
    const notDue = await insertSchedule(f, {
        dueAt: "2030-01-02T01:30:00.000Z",
        nextRunAt: "2030-01-02T01:30:00.000Z",
        recurrence: { kind: "daily", time: "08:30" },
    });

    const created = await materializeDueOccurrences(f.db, now);
    assert.deepEqual(created.map((row) => row.scheduleId), [active]);

    const scheduleRows = await f.db.query<{ nextRunAt: Date }>(`SELECT next_run_at AS "nextRunAt" FROM schedules WHERE id = $1`, [active]);
    assert.equal((scheduleRows[0].nextRunAt as unknown as Date).toISOString(), "2030-01-02T01:30:00.000Z");

    // Re-running the pass is idempotent: no second occurrence and no second advance.
    const again = await materializeDueOccurrences(f.db, now);
    assert.deepEqual(again, []);
    const after = await f.db.query<{ nextRunAt: Date }>(`SELECT next_run_at AS "nextRunAt" FROM schedules WHERE id = $1`, [active]);
    assert.equal((after[0].nextRunAt as unknown as Date).toISOString(), "2030-01-02T01:30:00.000Z");

    const rows = await occurrenceRows(f);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "pending");
    assert.equal(rows[0].scheduleId, active);

    const pausedRows = await occurrenceRows(f);
    assert.ok(pausedRows.every((row) => row.scheduleId !== paused && row.scheduleId !== notDue));

    // A completed one-shot schedule stops materializing.
    const done = await insertSchedule(f, { dueAt: "2030-01-01T00:00:00.000Z", nextRunAt: "2030-01-01T00:00:00.000Z", status: "completed" });
    await materializeDueOccurrences(f.db, now);
    assert.equal((await occurrenceRows(f)).filter((row) => row.scheduleId === done).length, 0);
});

test("two concurrent scanners handle each due occurrence exactly once", async (t) => {
    const f = await fixture();
    t.after(f.close);
    const now = new Date("2030-01-01T10:00:00.000Z");
    await insertSchedule(f, { dueAt: "2030-01-01T01:30:00.000Z", nextRunAt: "2030-01-01T01:30:00.000Z" });

    const handled: string[] = [];
    const handler = async (occurrence: Occurrence) => {
        handled.push(occurrence.id);
        return { videoId: `vid-${occurrence.id}` };
    };
    const [left, right] = await Promise.all([
        scanOnce({ db: f.db, workerId: "worker-A", now, leaseMs: 60_000, handle: handler }),
        scanOnce({ db: f.db, workerId: "worker-B", now, leaseMs: 60_000, handle: handler }),
    ]);
    assert.equal(handled.length, 1, "each due occurrence is handled exactly once");
    assert.equal(left.claimed + right.claimed, 1);
    const rows = await occurrenceRows(f);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "completed");
    assert.equal(rows[0].videoId, `vid-${rows[0].id}`);
});

test("a restarted scanner reruns the same interrupted occurrence without duplicating it", async (t) => {
    const f = await fixture();
    t.after(f.close);
    const now = new Date("2030-01-01T10:00:00.000Z");
    const scheduleId = await insertSchedule(f, { dueAt: "2030-01-01T01:30:00.000Z", nextRunAt: "2030-01-01T01:30:00.000Z" });
    await materializeDueOccurrences(f.db, now);
    const [occurrence] = await occurrenceRows(f);

    // The first worker claims and then dies (lease is later found expired).
    const claimed = await claimOccurrence(f.db, {
        occurrenceId: occurrence.id,
        workerId: "dead-worker",
        now: new Date(now.getTime() - 120_000),
        leaseMs: 60_000,
    });
    assert.ok(claimed);
    assert.equal(claimed!.status, "claimed");

    const before = await f.db.query<{ count: number }>(`SELECT count(*)::int AS count FROM occurrences`);
    assert.equal(before[0].count, 1);

    const handled: string[] = [];
    const result = await scanOnce({
        db: f.db,
        workerId: "restarted-worker",
        now,
        leaseMs: 60_000,
        handle: async (current) => {
            handled.push(current.id);
            return { videoId: "vid-restart" };
        },
    });
    assert.equal(result.reconciled, 1);
    assert.deepEqual(handled, [occurrence.id]);
    const after = await f.db.query<{ count: number }>(`SELECT count(*)::int AS count FROM occurrences`);
    assert.equal(after[0].count, 1, "no duplicate occurrence is created");
    const rows = await occurrenceRows(f);
    assert.equal(rows[0].scheduleId, scheduleId);
    assert.equal(rows[0].status, "completed");
    assert.equal(rows[0].videoId, "vid-restart");
});

test("overdue occurrences execute once and terminal ones never re-run", async (t) => {
    const f = await fixture();
    t.after(f.close);
    const now = new Date("2030-01-01T10:00:00.000Z");
    await insertSchedule(f, { dueAt: "2030-01-01T01:30:00.000Z", nextRunAt: "2030-01-01T01:30:00.000Z" });

    const handled: string[] = [];
    const first = await scanOnce({
        db: f.db,
        workerId: "worker",
        now,
        leaseMs: 60_000,
        handle: async (occurrence) => {
            handled.push(occurrence.id);
            return { videoId: "vid-1" };
        },
    });
    assert.equal(first.completed, 1);
    assert.equal(handled.length, 1);

    const second = await scanOnce({
        db: f.db,
        workerId: "worker",
        now: new Date(now.getTime() + 60_000),
        leaseMs: 60_000,
        handle: async (occurrence) => {
            handled.push(occurrence.id);
        },
    });
    assert.equal(second.claimed, 0);
    assert.equal(handled.length, 1, "completed occurrences are never re-run");

    const rows = await occurrenceRows(f);
    assert.equal(rows[0].status, "completed");
});

test("failures record a terminal failed status and do not loop", async (t) => {
    const f = await fixture();
    t.after(f.close);
    const now = new Date("2030-01-01T10:00:00.000Z");
    await insertSchedule(f, { dueAt: "2030-01-01T01:30:00.000Z", nextRunAt: "2030-01-01T01:30:00.000Z" });

    const result = await scanOnce({
        db: f.db,
        workerId: "worker",
        now,
        leaseMs: 60_000,
        handle: async () => {
            throw Object.assign(new Error("boom"), { code: "SOURCE_UNUSABLE" });
        },
    });
    assert.equal(result.failed, 1);
    const [row] = await occurrenceRows(f);
    assert.equal(row.status, "failed");
    assert.equal(row.errorCode, "SOURCE_UNUSABLE");

    const retry = await scanOnce({
        db: f.db,
        workerId: "worker",
        now: new Date(now.getTime() + 60_000),
        leaseMs: 60_000,
        handle: async () => {
            throw new Error("should not run");
        },
    });
    assert.equal(retry.claimed, 0);
});

test("due instants are timezone-correct in Asia/Jakarta", async (t) => {
    const f = await fixture();
    t.after(f.close);
    // next_run_at is the UTC instant of 08:30 Asia/Jakarta (UTC+7) = 01:30Z.
    await insertSchedule(f, {
        dueAt: "2030-01-01T01:30:00.000Z",
        nextRunAt: "2030-01-01T01:30:00.000Z",
        recurrence: { kind: "daily", time: "08:30" },
        timezone: "Asia/Jakarta",
    });
    const before = await materializeDueOccurrences(f.db, new Date("2030-01-01T01:29:59.000Z"));
    assert.equal(before.length, 0);
    const due = await materializeDueOccurrences(f.db, new Date("2030-01-01T01:30:00.000Z"));
    assert.equal(due.length, 1);
    const schedule = await f.db.query<{ nextRunAt: Date }>(`SELECT next_run_at AS "nextRunAt" FROM schedules`);
    assert.equal((schedule[0].nextRunAt as unknown as Date).toISOString(), "2030-01-02T01:30:00.000Z");
});

test("reconcileOverdue only requeues expired non-terminal rows", async (t) => {
    const f = await fixture();
    t.after(f.close);
    const now = new Date("2030-01-01T10:00:00.000Z");
    await insertSchedule(f, { dueAt: "2030-01-01T01:30:00.000Z", nextRunAt: "2030-01-01T01:30:00.000Z" });
    await materializeDueOccurrences(f.db, now);
    const [occurrence] = await occurrenceRows(f);
    await claimOccurrence(f.db, { occurrenceId: occurrence.id, workerId: "w", now, leaseMs: 60_000 });

    const notExpired = await reconcileOverdue(f.db, now);
    assert.deepEqual(notExpired, []);

    const expired = await reconcileOverdue(f.db, new Date(now.getTime() + 120_000));
    assert.equal(expired.length, 1);
    assert.equal(expired[0].status, "pending");
    assert.equal(expired[0].claimedBy, null);
});
