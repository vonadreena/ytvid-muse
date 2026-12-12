import assert from "node:assert/strict";
import test from "node:test";
import { decryptSecret } from "../../packages/shared/src/crypto.ts";
import { createTestDatabase } from "../../packages/shared/src/db/testing.ts";
import { pgliteAdapter } from "../../packages/shared/src/db/client.ts";
import { createSelectedAccountResolver } from "../../apps/worker/src/providers/db-credentials.ts";
import { seedGoogleSchedule } from "../helpers/google-bindings.ts";
import { createWorker } from "../../apps/worker/src/index.ts";
import type { Occurrence } from "../../packages/shared/src/db/contracts.ts";

const driveUrl = "https://www.googleapis.com/drive/v3/files/synthetic";
const youtubeUrl = "https://www.googleapis.com/youtube/v3/channels?mine=true";

async function setup(t: { after(fn: () => Promise<void>): void }) {
    const previous = process.env.TOKENS_MASTER_KEY;
    process.env.TOKENS_MASTER_KEY = "ab".repeat(32);
    const { database } = await createTestDatabase();
    t.after(async () => { await database.close(); if (previous === undefined) delete process.env.TOKENS_MASTER_KEY; else process.env.TOKENS_MASTER_KEY = previous; });
    return pgliteAdapter(database);
}

test("resolver created before consent sees two independently owned selected bindings without restart", async (t) => {
    const db = await setup(t);
    const sent: string[] = [];
    const resolve = createSelectedAccountResolver({ db, fetchImpl: (async (_url, init) => {
        sent.push(new Headers(init?.headers).get("authorization")!);
        return new Response("{}", { headers: { "content-type": "application/json" } });
    }) as typeof fetch });
    await assert.rejects(resolve({ ownerId: "a", scheduleId: "00000000-0000-4000-8000-000000000001" }), /GOOGLE_NOT_CONNECTED/);
    const a = await seedGoogleSchedule(db, "a", "first"), b = await seedGoogleSchedule(db, "b", "second");
    for (const [graph, label] of [[a, "first"], [b, "second"]] as const) {
        const transports = await resolve(graph);
        await transports.driveTransport.request({ method: "GET", url: driveUrl });
        await transports.youtubeTransport.request({ method: "GET", url: youtubeUrl });
        assert.deepEqual(sent.slice(-2), [`Bearer ${label}-google_drive-access`, `Bearer ${label}-google_youtube-access`]);
    }
    assert.equal(sent.length, 4);
    await assert.rejects(resolve({ ownerId: a.ownerId, scheduleId: b.scheduleId }), /GOOGLE_NOT_CONNECTED/);
    assert.equal(sent.length, 4);
});

test("foreign channel, Drive, configuration and token owners fail before provider access", async (t) => {
    const db = await setup(t);
    const a = await seedGoogleSchedule(db, "a", "first"), b = await seedGoogleSchedule(db, "b", "second");
    let requests = 0;
    const resolve = createSelectedAccountResolver({ db, fetchImpl: (async () => { requests++; return new Response("{}"); }) as typeof fetch });
    for (const [column, foreign, own] of [["channel_id", b.youtube.bindingId, a.youtube.bindingId], ["drive_account_id", b.drive.bindingId, a.drive.bindingId]]) {
        await db.query(`UPDATE schedules SET ${column}=$1 WHERE id=$2`, [foreign, a.scheduleId]);
        await assert.rejects(resolve(a), /GOOGLE_NOT_CONNECTED/);
        await db.query(`UPDATE schedules SET ${column}=$1 WHERE id=$2`, [own, a.scheduleId]);
    }
    for (const [table, field, id] of [["credential_configs", "id", a.drive.credentialId], ["google_oauth_tokens", "connection_ref", a.drive.connectionRef], ["google_connections", "id", a.drive.connectionId]]) {
        await db.query(`UPDATE ${table} SET owner_id='b' WHERE ${field}=$1`, [id]);
        await assert.rejects(resolve(a), /GOOGLE_NOT_CONNECTED/);
        await db.query(`UPDATE ${table} SET owner_id='a' WHERE ${field}=$1`, [id]);
    }
    assert.equal(requests, 0);
});

test("each provider operation rechecks revocation, scopes, selected configuration and account binding", async (t) => {
    const db = await setup(t);
    const a = await seedGoogleSchedule(db, "a", "first"), b = await seedGoogleSchedule(db, "a", "second");
    let requests = 0;
    const resolve = createSelectedAccountResolver({ db, fetchImpl: (async () => { requests++; return new Response("{}"); }) as typeof fetch });
    const selected = await resolve(a);
    for (const [sql, restore, code] of [
        ["UPDATE google_connections SET status='revoked' WHERE id=$1", "UPDATE google_connections SET status='connected' WHERE id=$1", "GOOGLE_NOT_CONNECTED"],
        ["UPDATE google_connections SET grant_verified_at=NULL WHERE id=$1", "UPDATE google_connections SET grant_verified_at=now() WHERE id=$1", "GOOGLE_NOT_CONNECTED"],
        ["UPDATE google_connections SET granted_scopes='[]' WHERE id=$1", `UPDATE google_connections SET granted_scopes='["https://www.googleapis.com/auth/drive.readonly"]' WHERE id=$1`, "GOOGLE_SCOPE_MISSING"],
    ]) {
        await db.query(sql, [a.drive.connectionId]);
        await assert.rejects(selected.driveTransport.request({ method: "GET", url: driveUrl }), new RegExp(code));
        await db.query(restore, [a.drive.connectionId]);
    }
    await db.query("UPDATE credential_configs SET is_active=false WHERE id=$1", [a.drive.credentialId]);
    await assert.rejects(selected.driveTransport.request({ method: "GET", url: driveUrl }), /GOOGLE_NOT_CONNECTED/);
    await db.query("UPDATE credential_configs SET is_active=true WHERE id=$1", [a.drive.credentialId]);
    await db.query("UPDATE schedules SET drive_account_id=$1 WHERE id=$2", [b.drive.bindingId, a.scheduleId]);
    await assert.rejects(selected.driveTransport.request({ method: "GET", url: driveUrl }), /GOOGLE_BINDING_CHANGED/);
    await assert.rejects(selected.youtubeTransport.request({ method: "GET", url: driveUrl }), /GOOGLE_PROVIDER_MISMATCH/);
    assert.equal(requests, 0);
});

test("expired selected grant refreshes with its own encrypted config and persists rotated refresh credentials", async (t) => {
    const db = await setup(t);
    const a = await seedGoogleSchedule(db, "a", "first"), b = await seedGoogleSchedule(db, "b", "second");
    await db.query("UPDATE google_oauth_tokens SET expires_at='2000-01-01' WHERE connection_ref=$1", [a.drive.connectionRef]);
    const before = await db.query("SELECT * FROM google_oauth_tokens WHERE owner_id='b' ORDER BY connection_ref");
    let refreshes = 0, operations = 0;
    const resolve = createSelectedAccountResolver({ db, fetchImpl: (async (url, init) => {
        if (String(url) === "https://oauth2.googleapis.com/token") {
            refreshes++;
            const body = new URLSearchParams(String(init?.body));
            assert.equal(body.get("client_id"), "first-google_drive-client");
            assert.equal(body.get("client_secret"), "first-google_drive-secret");
            assert.equal(body.get("refresh_token"), "first-google_drive-refresh");
            return new Response(JSON.stringify({ access_token: "selected-fresh-access", refresh_token: "selected-rotated-refresh", expires_in: 3600 }), { status: 200 });
        }
        operations++;
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer selected-fresh-access");
        return new Response("{}", { headers: { "content-type": "application/json" } });
    }) as typeof fetch });
    const transports = await resolve(a);
    await Promise.all([transports.driveTransport.request({ method: "GET", url: driveUrl }), transports.driveTransport.request({ method: "GET", url: driveUrl })]);
    assert.equal(refreshes, 1); assert.equal(operations, 2);
    const [saved] = await db.query<{ refresh_token_ciphertext: string }>("SELECT refresh_token_ciphertext FROM google_oauth_tokens WHERE connection_ref=$1", [a.drive.connectionRef]);
    assert.equal(decryptSecret(saved.refresh_token_ciphertext), "selected-rotated-refresh");
    assert.deepEqual(await db.query("SELECT * FROM google_oauth_tokens WHERE owner_id='b' ORDER BY connection_ref"), before);
    await resolve(b); // A different owner's binding was not replaced by refresh.
});

test("revocation during refresh prevents token persistence and the subsequent provider operation", async (t) => {
    const db = await setup(t);
    const a = await seedGoogleSchedule(db, "a", "first");
    await db.query("UPDATE google_oauth_tokens SET expires_at='2000-01-01' WHERE connection_ref=$1", [a.drive.connectionRef]);
    const before = await db.query("SELECT * FROM google_oauth_tokens WHERE connection_ref=$1", [a.drive.connectionRef]);
    let operations = 0;
    const resolve = createSelectedAccountResolver({ db, fetchImpl: (async (url) => {
        if (String(url) !== "https://oauth2.googleapis.com/token") { operations++; return new Response("{}"); }
        await db.query("UPDATE google_connections SET status='revoked' WHERE id=$1", [a.drive.connectionId]);
        return new Response(JSON.stringify({ access_token: "must-not-persist", expires_in: 3600 }));
    }) as typeof fetch });
    const transports = await resolve(a);
    await assert.rejects(transports.driveTransport.request({ method: "GET", url: driveUrl }), /GOOGLE_NOT_CONNECTED/);
    assert.equal(operations, 0);
    assert.deepEqual(await db.query("SELECT * FROM google_oauth_tokens WHERE connection_ref=$1", [a.drive.connectionRef]), before);
});

test("invalid refresh grant marks only the selected connection for reconnect; missing refresh has no fallback", async (t) => {
    const db = await setup(t);
    const a = await seedGoogleSchedule(db, "a", "first"), b = await seedGoogleSchedule(db, "b", "second");
    await db.query("UPDATE google_oauth_tokens SET expires_at='2000-01-01' WHERE connection_ref=$1", [a.drive.connectionRef]);
    const resolve = createSelectedAccountResolver({ db, fetchImpl: (async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })) as typeof fetch });
    const selected = await resolve(a);
    await assert.rejects(selected.driveTransport.request({ method: "GET", url: driveUrl }), /GOOGLE_NEEDS_REAUTH/);
    const [row] = await db.query<{ status: string }>("SELECT status FROM google_connections WHERE id=$1", [a.drive.connectionId]);
    assert.equal(row.status, "needs_reauth");
    await resolve(b);
    await db.query("UPDATE google_oauth_tokens SET expires_at='2000-01-01', refresh_token_ciphertext=NULL WHERE connection_ref=$1", [b.drive.connectionRef]);
    const missing = await resolve(b);
    await assert.rejects(missing.driveTransport.request({ method: "GET", url: driveUrl }), /GOOGLE_NEEDS_REAUTH/);
});

test("worker rejects forged occurrence ownership before resolving providers or notifying another owner", async (t) => {
    const db = await setup(t);
    const a = await seedGoogleSchedule(db, "a", "first"), b = await seedGoogleSchedule(db, "b", "second");
    const [occurrence] = await db.query<Occurrence>(`INSERT INTO occurrences (schedule_id, owner_id, due_at)
        VALUES ($1,$2,'2030-01-01T00:00:00Z') RETURNING id`, [a.scheduleId, a.ownerId]);
    let resolutions = 0;
    const worker = createWorker({ db, workerId: "synthetic", leaseMs: 60000, now: () => new Date(), downloadRoot: "/unused",
        resolveTransports: async () => { resolutions++; throw new Error("unexpected provider resolution"); } });
    await assert.rejects(worker.processOccurrence({ ...occurrence, scheduleId: a.scheduleId, ownerId: b.ownerId }), /missing/);
    await assert.rejects(worker.processOccurrence({ ...occurrence, scheduleId: b.scheduleId, ownerId: b.ownerId }), /missing/);
    assert.equal(resolutions, 0);
    assert.deepEqual(await db.query("SELECT id FROM notification_outbox"), []);
});
