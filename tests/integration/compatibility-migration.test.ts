import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgliteAdapter, type Db } from "../../packages/shared/src/db/client.ts";
import { applyExisting, inspectExisting, verifyExistingRoot } from "../../scripts/muse/migrate-existing.ts";

const exec = promisify(execFile);
const migrationDir = new URL("../../packages/shared/src/db/migrations/", import.meta.url);
const script = new URL("../../scripts/muse/migrate-existing.ts", import.meta.url).pathname;

async function fixture(t: { after(fn: () => Promise<void>): void }, persisted = false) {
    const root = await realpath(await mkdtemp(join(tmpdir(), "ytvid-migration-")));
    await chmod(root, 0o700);
    await mkdir(join(root, "bootstrap"), { mode: 0o700 });
    await mkdir(join(root, "data"), { mode: 0o700 });
    const secrets = `TOKENS_MASTER_KEY=${"ab".repeat(32)}\nMUSE_BRIDGE_SECRET=${"cd".repeat(32)}\nQUEUE_PREFIX=synthetic-queue\n`;
    await writeFile(join(root, "bootstrap/secrets.env"), secrets, { mode: 0o600 });
    await writeFile(join(root, "bootstrap/runtime.env"), secrets + "YTVID_MUSE_DATABASE_URL=postgres://synthetic@127.0.0.1:59999/ytvid_muse\n", { mode: 0o600 });
    await writeFile(join(root, "synthetic.fixture"), "isolated-migration-test", { mode: 0o600 });
    const database = persisted ? new PGlite(join(root, "data/pglite")) : new PGlite();
    let closed = false;
    const closeDatabase = async () => { if (!closed) { await database.close(); closed = true; } };
    t.after(async () => { await closeDatabase(); await rm(root, { recursive: true, force: true }); });
    for (const file of ["0001_init.sql", "0002_runtime.sql"]) await database.exec(await readFile(new URL(file, migrationDir), "utf8"));
    const db = pgliteAdapter(database);
    await database.exec(`
        INSERT INTO muse_owners (id) VALUES ('synthetic-owner');
        INSERT INTO credential_configs (id, owner_id, provider, label, status, connection_ref)
        VALUES ('00000000-0000-4000-8000-000000000001', 'synthetic-owner', 'google_youtube', 'Legacy YT', 'connected', 'synthetic-ref'),
               ('00000000-0000-4000-8000-000000000002', 'synthetic-owner', 'google_drive', 'Legacy Drive', 'incomplete', NULL);
        INSERT INTO google_connections (id, owner_id, credential_id, provider, provider_account_id)
        VALUES ('00000000-0000-4000-8000-000000000011', 'synthetic-owner', '00000000-0000-4000-8000-000000000001', 'google_youtube', 'synthetic-channel'),
               ('00000000-0000-4000-8000-000000000012', 'synthetic-owner', '00000000-0000-4000-8000-000000000002', 'google_drive', 'synthetic-account');
        INSERT INTO channels (id, owner_id, connection_id, youtube_channel_id, title)
        VALUES ('00000000-0000-4000-8000-000000000021', 'synthetic-owner', '00000000-0000-4000-8000-000000000011', 'synthetic-channel', 'Legacy');
        INSERT INTO drive_accounts (id, owner_id, connection_id, label)
        VALUES ('00000000-0000-4000-8000-000000000031', 'synthetic-owner', '00000000-0000-4000-8000-000000000012', 'Legacy Drive');
        INSERT INTO schedules (id, owner_id, channel_id, drive_account_id, name, folder_url, source_mode, title, description, visibility, timezone, due_at, next_run_at, recurrence)
        VALUES ('00000000-0000-4000-8000-000000000041', 'synthetic-owner', '00000000-0000-4000-8000-000000000021', '00000000-0000-4000-8000-000000000031', 'Legacy', 'https://drive.google.com/drive/folders/synthetic', 'single_video', 'Title', 'Description', 'unlisted', 'Asia/Jakarta', '2026-12-13T01:00:00Z', '2026-12-14T01:00:00Z', '{"kind":"daily","time":"08:00"}');
        INSERT INTO occurrences (id, schedule_id, owner_id, due_at, status)
        VALUES ('00000000-0000-4000-8000-000000000051', '00000000-0000-4000-8000-000000000041', 'synthetic-owner', '2026-12-13T01:00:00Z', 'uploading');
        INSERT INTO reservations (occurrence_id, file_id, file_name)
        VALUES ('00000000-0000-4000-8000-000000000051', 'synthetic-file', 'synthetic.mp4');
        INSERT INTO upload_checkpoints (occurrence_id, encrypted_session_url, file_size_bytes, confirmed_offset, file_fingerprint, metadata_fingerprint)
        VALUES ('00000000-0000-4000-8000-000000000051', 'synthetic-ciphertext', 100, 50, 'frozen-file', 'frozen-metadata');
        INSERT INTO telegram_bindings (owner_id, instance_key, chat_id, notifications_enabled)
        VALUES ('synthetic-owner', 'synthetic-instance', 'synthetic-chat', false);
        INSERT INTO google_oauth_tokens (connection_ref, owner_id, access_token_ciphertext, refresh_token_ciphertext)
        VALUES ('synthetic-ref', 'synthetic-owner', 'synthetic-access-ciphertext', 'synthetic-refresh-ciphertext');
    `);
    return { root, database, db, closeDatabase };
}

async function legacySnapshot(db: Db) {
    const tables = ["muse_owners", "credential_configs", "google_connections", "channels", "drive_accounts", "schedules", "occurrences", "reservations", "upload_checkpoints", "telegram_bindings", "google_oauth_tokens"];
    const result: Record<string, Record<string, unknown>[]> = {};
    for (const table of tables) result[table] = await db.query(`SELECT * FROM ${table} ORDER BY 1`);
    return result;
}

test("inspect is read-only; additive existing-only upgrade preserves every legacy column and frozen state on rerun", async (t) => {
    const { root, db } = await fixture(t);
    const keys = await readFile(join(root, "bootstrap/secrets.env"));
    const before = await legacySnapshot(db);
    const plan = await inspectExisting(db, root);
    assert.deepEqual(plan.pending.map((entry) => entry.version), ["0003_local_parity.sql", "0004_connection_token_binding.sql"]);
    assert.deepEqual(await legacySnapshot(db), before);
    assert.deepEqual(await db.query("SELECT tablename FROM pg_tables WHERE tablename = 'muse_schema_migrations'"), []);
    const done = await applyExisting(db, { root, existingOnly: true, inspection: plan.inspection });
    assert.equal(done.pending.length, 0);
    for (const [table, rows] of Object.entries(before)) {
        const after = await db.query<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY 1`);
        assert.deepEqual(after.map((row, index) => Object.fromEntries(Object.keys(rows[index]).map((key) => [key, row[key]]))), rows);
    }
    assert.deepEqual(await readFile(join(root, "bootstrap/secrets.env")), keys);
    assert.deepEqual(await db.query("SELECT grant_verified_at, granted_scopes FROM google_connections ORDER BY id"), [
        { grant_verified_at: null, granted_scopes: [] }, { grant_verified_at: null, granted_scopes: [] },
    ]);
    assert.deepEqual(await db.query("SELECT source_config, recurring_config, yt_category_id, publish_mode, upload_strategy FROM schedules"), [
        { source_config: null, recurring_config: null, yt_category_id: null, publish_mode: null, upload_strategy: null },
    ]);
    const again = await applyExisting(db, { root, existingOnly: true, inspection: done.inspection });
    assert.equal(again.pending.length, 0);
    assert.equal((await db.query("SELECT * FROM muse_schema_migrations")).length, 2);
    assert.deepEqual(await db.query("SELECT * FROM telegram_notification_preferences"), []);
    await db.query("INSERT INTO telegram_notification_preferences (owner_id) VALUES ('synthetic-owner')");
    assert.deepEqual(await db.query("SELECT upload_succeeded_enabled, schedule_failed_enabled, categories FROM telegram_notification_preferences"), [
        { upload_succeeded_enabled: false, schedule_failed_enabled: true, categories: ["video", "thumbnail", "title", "description"] },
    ]);
});

test("missing schema, stale inspection, unknown history and failed migration never initialize or partially upgrade", async (t) => {
    const empty = new PGlite();
    t.after(() => empty.close());
    const emptyDb = pgliteAdapter(empty);
    await assert.rejects(inspectExisting(emptyDb, "/synthetic"), /EXISTING_SCHEMA_REQUIRED/);
    assert.deepEqual(await emptyDb.query("SELECT tablename FROM pg_tables WHERE schemaname='public'"), []);
    const { db, root } = await fixture(t);
    const plan = await inspectExisting(db, root);
    await assert.rejects(applyExisting(db, { root, existingOnly: false, inspection: plan.inspection }), /EXISTING_ONLY/);
    await assert.rejects(applyExisting(db, { root, existingOnly: true, inspection: "0".repeat(64) }), /INSPECTION_STALE/);
    const broken: Db = { async query<T>(sql: string, params?: unknown[]) {
        if (sql.startsWith("INSERT INTO muse_schema_migrations")) throw new Error("synthetic-write-failure");
        return db.query<T>(sql, params);
    } };
    await assert.rejects(applyExisting(broken, { root, existingOnly: true, inspection: plan.inspection }), /synthetic-write-failure/);
    assert.equal((await inspectExisting(db, root)).inspection, plan.inspection);
    await applyExisting(db, { root, existingOnly: true, inspection: plan.inspection });
    await db.query("UPDATE muse_schema_migrations SET sha256 = 'tampered'");
    await assert.rejects(inspectExisting(db, root), /MIGRATION_HISTORY_MISMATCH/);
});

test("CLI defaults to inspection on an existing isolated database and refuses uninspected apply or initialization", async (t) => {
    const { root, closeDatabase } = await fixture(t, true);
    await closeDatabase();
    const args = [script, "--root", root, "--test-pglite"];
    const first = await exec(process.execPath, [...args, "--inspect"]);
    const plan = JSON.parse(first.stdout);
    assert.equal(plan.mode, "inspect");
    assert.equal(plan.pending.length, 2);
    const implicit = JSON.parse((await exec(process.execPath, args)).stdout);
    assert.equal(implicit.inspection, plan.inspection);
    await assert.rejects(exec(process.execPath, [...args, "--apply", "--existing-only"]), (error: unknown) => {
        assert.match((error as { stdout: string }).stdout, /INSPECTION_AND_EXISTING_ONLY_REQUIRED/);
        return true;
    });
    await writeFile(join(root, "bootstrap/STOPPED"), "synthetic-test", { mode: 0o600 });
    const done = JSON.parse((await exec(process.execPath, [...args, "--apply", "--existing-only", "--inspection", plan.inspection])).stdout);
    assert.equal(done.pending.length, 0);
    await exec(process.execPath, [...args, "--apply", "--existing-only", "--inspection", done.inspection]);
    assert.equal((await lstat(join(root, "bootstrap/secrets.env"))).mode & 0o777, 0o600);
    await rm(join(root, "data/pglite"), { recursive: true });
    await assert.rejects(exec(process.execPath, [...args, "--inspect"]));
    await assert.rejects(lstat(join(root, "data/pglite")), { code: "ENOENT" });
    await chmod(join(root, "bootstrap/secrets.env"), 0o644);
    await assert.rejects(verifyExistingRoot(root), /PRIVATE_INSTALLATION_REQUIRED/);
});
