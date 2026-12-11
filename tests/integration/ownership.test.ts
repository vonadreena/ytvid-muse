import assert from "node:assert/strict";
import test from "node:test";
import type { FastifyInstance } from "fastify";
import { createTestDatabase } from "../../packages/shared/src/db/testing.ts";
import { pgliteAdapter, type Db } from "../../packages/shared/src/db/client.ts";
import { createServer } from "../../apps/api/src/server.ts";
import { bindTelegramCompletion, TELEGRAM_LINK_TTL_MS } from "../../apps/api/src/routes/telegram.ts";
import { signContextToken } from "../../apps/muse-space/bridge.ts";

const SECRET = "integration-workspace-secret";
const NOW = Date.parse("2026-12-11T08:00:00.000Z");
const BOT_USERNAME = "muse_test_bot";
const INSTANCE_KEY = "local-test";

type Method = "GET" | "POST" | "PATCH";

interface Harness {
    db: Db;
    app: FastifyInstance;
}

interface OwnerGraph {
    youtubeCredentialId: string;
    driveCredentialId: string;
    channelId: string;
    driveAccountId: string;
}

function tokenFor(ownerId: string, issuedAtMs = NOW): string {
    return signContextToken({ secret: SECRET, ownerId, issuedAt: issuedAtMs });
}

async function call(
    app: FastifyInstance,
    method: Method,
    url: string,
    ownerId: string | null,
    payload?: unknown,
) {
    return app.inject({
        method,
        url,
        headers: ownerId ? { "x-muse-context": tokenFor(ownerId) } : {},
        ...(payload === undefined ? {} : { payload: payload as object }),
    });
}

async function setup(t: { after(fn: () => Promise<void>): void }): Promise<Harness> {
    const { database } = await createTestDatabase();
    const db = pgliteAdapter(database);
    await db.query(`INSERT INTO muse_owners (id, display_name) VALUES ('owner-a', 'Owner A'), ('owner-b', 'Owner B')`);
    const app = createServer({
        db,
        secret: SECRET,
        now: () => NOW,
        botUsername: BOT_USERNAME,
        telegramInstanceKey: INSTANCE_KEY,
    });
    t.after(async () => {
        await app.close();
        await database.close();
    });
    return { db, app };
}

async function seedOwnerGraph(db: Db, ownerId: string): Promise<OwnerGraph> {
    const youtubeCredential = await db.query<{ id: string }>(
        `INSERT INTO credential_configs (owner_id, provider, label)
         VALUES ($1, 'google_youtube', 'YouTube') RETURNING id`,
        [ownerId],
    );
    const driveCredential = await db.query<{ id: string }>(
        `INSERT INTO credential_configs (owner_id, provider, label)
         VALUES ($1, 'google_drive', 'Drive') RETURNING id`,
        [ownerId],
    );
    const youtubeConnection = await db.query<{ id: string }>(
        `INSERT INTO google_connections (owner_id, credential_id, provider, provider_account_id)
         VALUES ($1, $2, 'google_youtube', $3) RETURNING id`,
        [ownerId, youtubeCredential[0].id, `UC-${ownerId}`],
    );
    const channel = await db.query<{ id: string }>(
        `INSERT INTO channels (owner_id, connection_id, youtube_channel_id, title)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [ownerId, youtubeConnection[0].id, `UC-${ownerId}`, `Channel ${ownerId}`],
    );
    const driveConnection = await db.query<{ id: string }>(
        `INSERT INTO google_connections (owner_id, credential_id, provider, provider_account_id)
         VALUES ($1, $2, 'google_drive', $3) RETURNING id`,
        [ownerId, driveCredential[0].id, `DRIVE-${ownerId}`],
    );
    const driveAccount = await db.query<{ id: string }>(
        `INSERT INTO drive_accounts (owner_id, connection_id, label)
         VALUES ($1, $2, 'Drive') RETURNING id`,
        [ownerId, driveConnection[0].id],
    );
    return {
        youtubeCredentialId: youtubeCredential[0].id,
        driveCredentialId: driveCredential[0].id,
        channelId: channel[0].id,
        driveAccountId: driveAccount[0].id,
    };
}

function schedulePayload(graph: OwnerGraph, overrides: Record<string, unknown> = {}) {
    return {
        channelId: graph.channelId,
        driveAccountId: graph.driveAccountId,
        name: "Morning upload",
        folderUrl: "https://drive.google.com/drive/folders/Folder_1",
        sourceMode: "single_video",
        title: "Valid title",
        description: "Valid description",
        tags: ["muse", "single"],
        visibility: "private",
        timezone: "Asia/Jakarta",
        dueAt: "2026-12-12T09:00:00.000Z",
        recurrence: { kind: "none" },
        ...overrides,
    };
}

function startToken(deepLink: string): string {
    const token = new URL(deepLink).searchParams.get("start");
    assert.ok(token, "deep link must carry a start token");
    return token;
}

test("unauthenticated and mismatched-owner requests are rejected before routing", async (t) => {
    const { db, app } = await setup(t);
    const missing = await call(app, "GET", "/settings/credentials", null);
    assert.equal(missing.statusCode, 401);
    assert.equal(missing.json().code, "BRIDGE_UNAUTHORIZED");

    const expired = await app.inject({
        method: "GET",
        url: "/settings/credentials",
        headers: { "x-muse-context": tokenFor("owner-a", NOW - 6 * 60_000) },
    });
    assert.equal(expired.statusCode, 401);
    assert.equal(expired.json().code, "BRIDGE_UNAUTHORIZED");

    const mismatch = await call(app, "POST", "/settings/credentials", "owner-a", {
        ownerId: "owner-b",
        provider: "google_youtube",
        label: "Sneaky",
    });
    assert.equal(mismatch.statusCode, 403);
    assert.equal(mismatch.json().code, "OWNER_MISMATCH");
    const rows = await db.query(`SELECT id FROM credential_configs`);
    assert.equal(rows.length, 0);
});

test("settings store only non-secret fields and list per owner", async (t) => {
    const { db, app } = await setup(t);
    const created = await call(app, "POST", "/settings/credentials", "owner-a", {
        provider: "google_youtube",
        label: "Primary YouTube",
    });
    assert.equal(created.statusCode, 200);
    assert.deepEqual(Object.keys(created.json()).sort(), ["id", "label", "provider", "status"]);
    assert.equal(created.json().provider, "google_youtube");
    assert.equal(created.json().status, "incomplete");

    const duplicate = await call(app, "POST", "/settings/credentials", "owner-a", {
        provider: "google_youtube",
        label: "Primary YouTube",
    });
    assert.equal(duplicate.statusCode, 200);
    assert.equal(duplicate.json().id, created.json().id);

    const listed = await call(app, "GET", "/settings/credentials", "owner-a");
    assert.equal(listed.statusCode, 200);
    assert.equal(listed.json().credentials.length, 1);
    assert.deepEqual(Object.keys(listed.json().credentials[0]).sort(), ["id", "label", "provider", "status"]);

    const otherOwner = await call(app, "GET", "/settings/credentials", "owner-b");
    assert.deepEqual(otherOwner.json().credentials, []);

    const secret = await call(app, "POST", "/settings/credentials", "owner-a", {
        provider: "google_youtube",
        label: "With secret",
        secret: "synthetic-secret-value",
    });
    assert.equal(secret.statusCode, 400);
    assert.equal(secret.json().code, "SECRET_NOT_ACCEPTED");

    const renamed = await call(app, "PATCH", `/settings/credentials/${created.json().id}`, "owner-a", {
        label: "Renamed",
    });
    assert.equal(renamed.statusCode, 200);
    assert.equal(renamed.json().label, "Renamed");
    assert.equal(renamed.json().status, "incomplete");

    const foreignRename = await call(app, "PATCH", `/settings/credentials/${created.json().id}`, "owner-b", {
        label: "Not mine",
    });
    assert.equal(foreignRename.statusCode, 404);
    const rows = await db.query<{ label: string }>(`SELECT label FROM credential_configs WHERE id = $1`, [created.json().id]);
    assert.equal(rows[0].label, "Renamed");
});

test("adding the same YouTube channel twice keeps one row and one id", async (t) => {
    const { db, app } = await setup(t);
    const graph = await seedOwnerGraph(db, "owner-a");
    const first = await call(app, "POST", "/channels", "owner-a", {
        youtubeChannelId: "UC-shared",
        title: "Shared channel",
        credentialId: graph.youtubeCredentialId,
    });
    assert.equal(first.statusCode, 200);
    const second = await call(app, "POST", "/channels", "owner-a", {
        youtubeChannelId: "UC-shared",
        title: "Shared channel reconnected",
        credentialId: graph.youtubeCredentialId,
    });
    assert.equal(second.statusCode, 200);
    assert.equal(second.json().id, first.json().id);
    assert.equal(second.json().status, "CONNECTED");
    const rows = await db.query(
        `SELECT id FROM channels WHERE owner_id = 'owner-a' AND youtube_channel_id = 'UC-shared'`,
    );
    assert.equal(rows.length, 1);

    const listed = await call(app, "GET", "/channels", "owner-a");
    const ids = listed.json().channels.map((channel: { id: string }) => channel.id);
    assert.equal(ids.filter((id: string) => id === first.json().id).length, 1);
    assert.equal(listed.json().channels.length, 2);

    const disconnected = await call(app, "POST", `/channels/${first.json().id}/disconnect`, "owner-a");
    assert.equal(disconnected.statusCode, 200);
    assert.equal(disconnected.json().status, "DISCONNECTED");
});

test("foreign channel, drive, credential, and schedule ids return 404 and never data", async (t) => {
    const { db, app } = await setup(t);
    const graphA = await seedOwnerGraph(db, "owner-a");
    const graphB = await seedOwnerGraph(db, "owner-b");

    const foreignChannel = await call(app, "POST", "/schedules", "owner-a", schedulePayload(graphA, {
        channelId: graphB.channelId,
    }));
    assert.equal(foreignChannel.statusCode, 404);
    assert.equal(foreignChannel.json().code, "CHANNEL_NOT_FOUND");

    const foreignDrive = await call(app, "POST", "/schedules", "owner-a", schedulePayload(graphA, {
        driveAccountId: graphB.driveAccountId,
    }));
    assert.equal(foreignDrive.statusCode, 404);
    assert.equal(foreignDrive.json().code, "DRIVE_ACCOUNT_NOT_FOUND");

    const foreignCredential = await call(app, "POST", "/channels", "owner-a", {
        youtubeChannelId: "UC-new",
        title: "New",
        credentialId: graphB.youtubeCredentialId,
    });
    assert.equal(foreignCredential.statusCode, 404);
    assert.equal(foreignCredential.json().code, "CREDENTIAL_NOT_FOUND");

    const foreignDisconnect = await call(app, "POST", `/channels/${graphB.channelId}/disconnect`, "owner-a");
    assert.equal(foreignDisconnect.statusCode, 404);

    const created = await call(app, "POST", "/schedules", "owner-a", schedulePayload(graphA));
    assert.equal(created.statusCode, 200);
    const scheduleId = created.json().id;

    const foreignUpdate = await call(app, "PATCH", `/schedules/${scheduleId}`, "owner-b", { title: "Hijacked" });
    assert.equal(foreignUpdate.statusCode, 404);
    const foreignPause = await call(app, "POST", `/schedules/${scheduleId}/pause`, "owner-b");
    assert.equal(foreignPause.statusCode, 404);
    const foreignCancel = await call(app, "POST", `/schedules/${scheduleId}/cancel`, "owner-b");
    assert.equal(foreignCancel.statusCode, 404);

    const scheduleRows = await db.query(`SELECT id FROM schedules WHERE owner_id = 'owner-a'`);
    assert.equal(scheduleRows.length, 1);
    const otherRows = await db.query(`SELECT id FROM schedules WHERE owner_id = 'owner-b'`);
    assert.equal(otherRows.length, 0);
});

test("multi-file and full-drive modes are rejected before any schedule write", async (t) => {
    const { db, app } = await setup(t);
    const graph = await seedOwnerGraph(db, "owner-a");

    for (const payload of [
        schedulePayload(graph, { sourceMode: undefined }),
        schedulePayload(graph, { sourceMode: "multi_file" }),
        schedulePayload(graph, { sourceMode: "full_drive" }),
    ]) {
        const rejected = await call(app, "POST", "/schedules", "owner-a", payload);
        assert.equal(rejected.statusCode, 422);
        assert.equal(rejected.json().code, "UNSUPPORTED_SOURCE_MODE");
    }
    const rows = await db.query(`SELECT id FROM schedules`);
    assert.equal(rows.length, 0);
});

test("an over-limit title is rejected with the field problem", async (t) => {
    const { db, app } = await setup(t);
    const graph = await seedOwnerGraph(db, "owner-a");
    const rejected = await call(app, "POST", "/schedules", "owner-a", schedulePayload(graph, {
        title: "a".repeat(101),
    }));
    assert.equal(rejected.statusCode, 422);
    assert.equal(rejected.json().code, "INVALID_METADATA");
    assert.equal(rejected.json().details.problems[0].code, "TITLE_TOO_LONG");
    assert.match(rejected.json().message, /101/);

    const noVisibility = await call(app, "POST", "/schedules", "owner-a", schedulePayload(graph, {
        visibility: undefined,
    }));
    assert.equal(noVisibility.statusCode, 422);
    assert.match(noVisibility.json().message, /visibility is required/);

    const badFolder = await call(app, "POST", "/schedules", "owner-a", schedulePayload(graph, {
        folderUrl: "https://example.com/drive/folders/nope",
    }));
    assert.equal(badFolder.statusCode, 422);
    assert.equal(badFolder.json().code, "INVALID_FOLDER_URL");
    const rows = await db.query(`SELECT id FROM schedules`);
    assert.equal(rows.length, 0);
});

test("a valid single-video schedule persists its timezone and first run", async (t) => {
    const { db, app } = await setup(t);
    const graph = await seedOwnerGraph(db, "owner-a");
    const created = await call(app, "POST", "/schedules", "owner-a", schedulePayload(graph, {
        orientation: "vertical",
    }));
    assert.equal(created.statusCode, 200);
    const schedule = created.json();
    assert.equal(schedule.sourceMode, "single_video");
    assert.equal(schedule.timezone, "Asia/Jakarta");
    assert.equal(new Date(schedule.dueAt).toISOString(), "2026-12-12T09:00:00.000Z");
    assert.equal(new Date(schedule.nextRunAt).toISOString(), "2026-12-12T09:00:00.000Z");
    assert.deepEqual(schedule.tags, ["muse", "single"]);

    const rows = await db.query<{ timezone: string; next_run_at: Date; owner_id: string }>(
        `SELECT owner_id, timezone, next_run_at FROM schedules WHERE id = $1`,
        [schedule.id],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].owner_id, "owner-a");
    assert.equal(rows[0].timezone, "Asia/Jakarta");
    assert.equal(rows[0].next_run_at.toISOString(), "2026-12-12T09:00:00.000Z");

    const listed = await call(app, "GET", "/schedules", "owner-a");
    assert.equal(listed.json().schedules.length, 1);
    const other = await call(app, "GET", "/schedules", "owner-b");
    assert.deepEqual(other.json().schedules, []);
});

test("a schedule can be updated, paused, restarted, and cancelled", async (t) => {
    const { db, app } = await setup(t);
    const graph = await seedOwnerGraph(db, "owner-a");
    const created = await call(app, "POST", "/schedules", "owner-a", schedulePayload(graph));
    const id = created.json().id;

    const updated = await call(app, "PATCH", `/schedules/${id}`, "owner-a", {
        title: "Updated title",
        visibility: "unlisted",
    });
    assert.equal(updated.statusCode, 200);
    assert.equal(updated.json().title, "Updated title");
    assert.equal(updated.json().visibility, "unlisted");

    const paused = await call(app, "POST", `/schedules/${id}/pause`, "owner-a");
    assert.equal(paused.statusCode, 200);
    assert.equal(paused.json().status, "paused");
    assert.equal(paused.json().nextRunAt, null);

    const started = await call(app, "POST", `/schedules/${id}/start`, "owner-a");
    assert.equal(started.statusCode, 200);
    assert.equal(started.json().status, "active");
    assert.notEqual(started.json().nextRunAt, null);

    const occurrence = await db.query<{ id: string }>(
        `INSERT INTO occurrences (schedule_id, owner_id, due_at) VALUES ($1, 'owner-a', $2) RETURNING id`,
        [id, "2026-12-12T09:00:00.000Z"],
    );
    const cancelled = await call(app, "POST", `/schedules/${id}/cancel`, "owner-a");
    assert.equal(cancelled.statusCode, 200);
    assert.equal(cancelled.json().status, "completed");
    assert.equal(cancelled.json().nextRunAt, null);
    const rows = await db.query<{ status: string }>(`SELECT status FROM occurrences WHERE id = $1`, [occurrence[0].id]);
    assert.equal(rows[0].status, "cancelled");
});

test("Telegram link, status, settings, test enqueue, and disconnect work end to end", async (t) => {
    const { db, app } = await setup(t);

    const before = await call(app, "GET", "/telegram/status", "owner-a");
    assert.deepEqual(before.json(), { linked: false, notificationsEnabled: false });

    const linked = await call(app, "POST", "/telegram/link", "owner-a");
    assert.equal(linked.statusCode, 200);
    assert.equal(linked.json().botUsername, BOT_USERNAME);
    assert.ok(linked.json().deepLink.startsWith(`https://t.me/${BOT_USERNAME}?start=`));
    const token = startToken(linked.json().deepLink);
    assert.equal(linked.json().deepLink.includes("bot-token"), false);
    assert.equal(new Date(linked.json().expiresAt).getTime(), NOW + TELEGRAM_LINK_TTL_MS);
    const storedLinks = await db.query<{ token_hash: string }>(
        `SELECT token_hash FROM telegram_link_requests WHERE owner_id = 'owner-a'`,
    );
    assert.equal(storedLinks[0].token_hash.includes(token), false);
    assert.match(storedLinks[0].token_hash, /^[0-9a-f]{64}$/);

    const bound = await bindTelegramCompletion(db, {
        token,
        instanceKey: INSTANCE_KEY,
        chatId: "12345",
        username: "muse_user",
        now: new Date(NOW),
    });
    assert.equal(bound.ok, true);

    const status = await call(app, "GET", "/telegram/status", "owner-a");
    assert.equal(status.json().linked, true);
    assert.equal(status.json().notificationsEnabled, true);
    assert.equal(status.json().username, "muse_user");

    const settings = await call(app, "PATCH", "/telegram/settings", "owner-a", { notificationsEnabled: false });
    assert.equal(settings.statusCode, 200);
    const afterSettings = await call(app, "GET", "/telegram/status", "owner-a");
    assert.equal(afterSettings.json().notificationsEnabled, false);

    const testNotification = await call(app, "POST", "/telegram/test", "owner-a");
    assert.equal(testNotification.statusCode, 200);
    assert.equal(testNotification.json().queued, true);
    const outbox = await db.query<{ kind: string; status: string }>(
        `SELECT kind, status FROM notification_outbox WHERE owner_id = 'owner-a'`,
    );
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].kind, "test");
    assert.equal(outbox[0].status, "pending");

    const disconnected = await call(app, "POST", "/telegram/disconnect", "owner-a");
    assert.equal(disconnected.statusCode, 200);
    const afterDisconnect = await call(app, "GET", "/telegram/status", "owner-a");
    assert.deepEqual(afterDisconnect.json(), { linked: false, notificationsEnabled: false });
    const unlinkSettings = await call(app, "PATCH", "/telegram/settings", "owner-a", { notificationsEnabled: true });
    assert.equal(unlinkSettings.statusCode, 404);
});

test("Telegram completion is owner-idempotent and rejects replay, expiry, and another instance", async (t) => {
    const { db, app } = await setup(t);

    const first = await call(app, "POST", "/telegram/link", "owner-a");
    const firstToken = startToken(first.json().deepLink);
    const bound = await bindTelegramCompletion(db, {
        token: firstToken,
        instanceKey: INSTANCE_KEY,
        chatId: "12345",
        now: new Date(NOW),
    });
    assert.equal(bound.ok, true);

    const second = await call(app, "POST", "/telegram/link", "owner-a");
    const secondToken = startToken(second.json().deepLink);
    const rebound = await bindTelegramCompletion(db, {
        token: secondToken,
        instanceKey: INSTANCE_KEY,
        chatId: "12345",
        now: new Date(NOW),
    });
    assert.equal(rebound.ok, true);
    const bindingRows = await db.query(`SELECT id FROM telegram_bindings WHERE owner_id = 'owner-a'`);
    assert.equal(bindingRows.length, 1);

    const replay = await bindTelegramCompletion(db, {
        token: firstToken,
        instanceKey: INSTANCE_KEY,
        chatId: "12345",
        now: new Date(NOW),
    });
    assert.equal(replay.ok, false);
    if (replay.ok) return;
    assert.equal(replay.code, "LINK_USED");

    const expiredLink = await call(app, "POST", "/telegram/link", "owner-a");
    const expired = await bindTelegramCompletion(db, {
        token: startToken(expiredLink.json().deepLink),
        instanceKey: INSTANCE_KEY,
        chatId: "12345",
        now: new Date(NOW + TELEGRAM_LINK_TTL_MS + 1_000),
    });
    assert.equal(expired.ok, false);
    if (expired.ok) return;
    assert.equal(expired.code, "LINK_EXPIRED");

    const otherInstanceLink = await call(app, "POST", "/telegram/link", "owner-a");
    const otherInstance = await bindTelegramCompletion(db, {
        token: startToken(otherInstanceLink.json().deepLink),
        instanceKey: "another-instance",
        chatId: "12345",
        now: new Date(NOW),
    });
    assert.equal(otherInstance.ok, false);
    if (otherInstance.ok) return;
    assert.equal(otherInstance.code, "LINK_INSTANCE_MISMATCH");

    const ownerBLink = await call(app, "POST", "/telegram/link", "owner-b");
    const conflict = await bindTelegramCompletion(db, {
        token: startToken(ownerBLink.json().deepLink),
        instanceKey: INSTANCE_KEY,
        chatId: "12345",
        now: new Date(NOW),
    });
    assert.equal(conflict.ok, false);
    if (conflict.ok) return;
    assert.equal(conflict.code, "CHAT_ALREADY_BOUND");
});
