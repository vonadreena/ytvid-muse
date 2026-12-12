/** Existing-only additive upgrade. Never imports an initializer or service bootstrap. */
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Db } from "../../packages/shared/src/db/client.ts";
import { postgresAdapter, pgliteAdapter } from "../../packages/shared/src/db/client.ts";
import { safeRoot } from "./lib.ts";

const MIGRATIONS = ["0003_local_parity.sql", "0004_connection_token_binding.sql"] as const;
const directory = new URL("../../packages/shared/src/db/migrations/", import.meta.url);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

// Baseline comes from the immutable initial two migrations. Every preexisting
// column is required; an empty/partial database must never be repaired by init.
async function baseline(): Promise<Map<string, Set<string>>> {
    const tables = new Map<string, Set<string>>();
    for (const file of ["0001_init.sql", "0002_runtime.sql"]) {
        const sql = await readFile(new URL(file, directory), "utf8");
        for (const match of sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)\s*\(([\s\S]*?)\n\);/g)) {
            tables.set(match[1], new Set([...match[2].matchAll(/^    (\w+)\s+(?:text|uuid|integer|bigint|boolean|jsonb|timestamptz)\b/gm)].map((column) => column[1])));
        }
    }
    return tables;
}

export interface MigrationPlan {
    root: string;
    database: string;
    pending: Array<{ version: string; sha256: string }>;
    inspection: string;
}

export async function inspectExisting(db: Db, root: string): Promise<MigrationPlan> {
    const columns = await db.query<{ table_name: string; column_name: string; data_type: string; is_nullable: string; column_default: string | null }>(
        `SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
         WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`,
    );
    const found = new Map<string, Set<string>>();
    for (const column of columns) {
        const set = found.get(column.table_name) ?? new Set();
        set.add(column.column_name);
        found.set(column.table_name, set);
    }
    for (const [table, names] of await baseline()) {
        if ([...names].some((name) => !found.get(table)?.has(name))) throw new Error("EXISTING_SCHEMA_REQUIRED");
    }
    const ledger = found.has("muse_schema_migrations")
        ? await db.query<{ version: string; sha256: string }>("SELECT version, sha256 FROM muse_schema_migrations ORDER BY version") : [];
    const known = await Promise.all(MIGRATIONS.map(async (version) => ({ version, sha256: hash(await readFile(new URL(version, directory), "utf8")) })));
    for (const applied of ledger) {
        if (!known.some((migration) => migration.version === applied.version && migration.sha256 === applied.sha256)) throw new Error("MIGRATION_HISTORY_MISMATCH");
    }
    const pending = known.filter((migration) => !ledger.some((entry) => entry.version === migration.version));
    const [{ name: database }] = await db.query<{ name: string }>("SELECT current_database() AS name");
    const inspection = hash(JSON.stringify({ root, database, columns, ledger, pending }));
    return { root, database, pending, inspection };
}

export async function applyExisting(db: Db, options: { root: string; existingOnly: boolean; inspection: string }): Promise<MigrationPlan> {
    if (!options.existingOnly || !/^[a-f0-9]{64}$/.test(options.inspection)) throw new Error("INSPECTION_AND_EXISTING_ONLY_REQUIRED");
    await db.query("BEGIN");
    try {
        // Lock an existing table: serializes upgrades without creating anything
        // in an unverified database. Callers must use a dedicated connection.
        await db.query("LOCK TABLE muse_owners IN ACCESS EXCLUSIVE MODE");
        const plan = await inspectExisting(db, options.root);
        if (plan.inspection !== options.inspection) throw new Error("INSPECTION_STALE");
        for (const migration of plan.pending) {
            const sql = await readFile(new URL(migration.version, directory), "utf8");
            if (hash(sql) !== migration.sha256) throw new Error("MIGRATION_CHANGED");
            // Each checked-in statement has been inspected as additive DDL.
            for (const statement of sql.replace(/^--.*$/gm, "").split(";").map((value) => value.trim()).filter(Boolean)) await db.query(statement);
            await db.query("INSERT INTO muse_schema_migrations (version, sha256) VALUES ($1, $2)", [migration.version, migration.sha256]);
        }
        await db.query("COMMIT");
        return await inspectExisting(db, options.root);
    } catch (error) {
        await db.query("ROLLBACK");
        throw error;
    }
}

async function privateFile(path: string): Promise<string> {
    const stat = await lstat(path);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error("PRIVATE_INSTALLATION_REQUIRED");
    return await readFile(path, "utf8");
}

export async function verifyExistingRoot(value: string): Promise<{ root: string; databaseUrl: string }> {
    const root = safeRoot(value);
    const stat = await lstat(root);
    if (await realpath(root) !== root || !stat.isDirectory() || (stat.mode & 0o077) !== 0) throw new Error("PRIVATE_INSTALLATION_REQUIRED");
    if (await realpath(join(root, "bootstrap")) !== join(root, "bootstrap")) throw new Error("PRIVATE_INSTALLATION_REQUIRED");
    const runtime = await privateFile(join(root, "bootstrap/runtime.env"));
    const secrets = await privateFile(join(root, "bootstrap/secrets.env"));
    const env = (text: string) => new Map([...text.matchAll(/^([A-Z][A-Z0-9_]*)=([^\r\n]*)$/gm)].map((match) => [match[1], match[2]]));
    const config = env(runtime), saved = env(secrets);
    for (const key of ["TOKENS_MASTER_KEY", "MUSE_BRIDGE_SECRET"]) {
        if (!saved.get(key) || saved.get(key)!.length < 32 || config.get(key) !== saved.get(key)) throw new Error("EXISTING_KEYS_REQUIRED");
    }
    if (!saved.get("QUEUE_PREFIX")) throw new Error("EXISTING_QUEUE_REQUIRED");
    const databaseUrl = config.get("YTVID_MUSE_DATABASE_URL") ?? "";
    let url: URL;
    try { url = new URL(databaseUrl); } catch { throw new Error("LOCAL_DATABASE_REQUIRED"); }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== "127.0.0.1" || url.pathname !== "/ytvid_muse" || url.search || url.hash || !url.port) throw new Error("LOCAL_DATABASE_REQUIRED");
    return { root, databaseUrl };
}

export async function main(argv: string[]): Promise<number> {
    const allowed = new Set(["--root", "--inspect", "--apply", "--existing-only", "--inspection", "--test-pglite"]);
    let close: (() => Promise<void>) | undefined;
    try {
        const values = new Map<string, string>();
        for (let index = 0; index < argv.length; index++) {
            const key = argv[index];
            if (!allowed.has(key) || values.has(key)) throw new Error("INVALID_ARGUMENTS");
            if (key === "--root" || key === "--inspection") {
                if (!argv[index + 1] || argv[index + 1].startsWith("--")) throw new Error("INVALID_ARGUMENTS");
                values.set(key, argv[++index]);
            } else values.set(key, "true");
        }
        if (!values.get("--root") || (values.has("--apply") && values.has("--inspect"))) throw new Error("INVALID_ARGUMENTS");
        if (values.has("--apply") && (!values.has("--existing-only") || !values.has("--inspection"))) throw new Error("INSPECTION_AND_EXISTING_ONLY_REQUIRED");
        const { root, databaseUrl } = await verifyExistingRoot(values.get("--root")!);
        let db: Db;
        if (values.has("--test-pglite")) {
            // Explicit isolated-test adapter. Require an existing seeded engine
            // and fixture marker before opening: PGlite must never initialize.
            if ((await privateFile(join(root, "synthetic.fixture"))).trim() !== "isolated-migration-test") throw new Error("SYNTHETIC_FIXTURE_REQUIRED");
            const path = join(root, "data/pglite");
            if (!(await lstat(join(path, "PG_VERSION"))).isFile() || await realpath(path) !== path) throw new Error("EXISTING_SCHEMA_REQUIRED");
            const { PGlite } = await import("@electric-sql/pglite");
            const database = new PGlite(path);
            close = () => database.close();
            db = pgliteAdapter(database);
        } else {
            const require = createRequire(new URL("../../apps/api/package.json", import.meta.url));
            const postgres = require("postgres");
            const sql = postgres(databaseUrl, { max: 1, connect_timeout: 5, onnotice: () => {} });
            close = () => sql.end({ timeout: 5 });
            db = postgresAdapter(sql);
        }
        if (values.has("--apply")) {
            // Intentional stop prevents the existing failure hook restarting
            // owned services during an explicitly quiesced upgrade.
            if (!(await lstat(join(root, "bootstrap/STOPPED"))).isFile()) throw new Error("QUIESCED_INSTALLATION_REQUIRED");
            const result = await applyExisting(db, { root, existingOnly: true, inspection: values.get("--inspection")! });
            console.log(JSON.stringify({ mode: "apply", ...result }));
        } else {
            await db.query("BEGIN READ ONLY");
            try {
                const plan = await inspectExisting(db, root);
                await db.query("COMMIT");
                console.log(JSON.stringify({ mode: "inspect", ...plan }));
            } catch (error) { await db.query("ROLLBACK"); throw error; }
        }
        return 0;
    } catch (error) {
        // No driver/provider error text, config, URLs, identifiers or row data.
        const code = error instanceof Error && /^[A-Z][A-Z_]+$/.test(error.message) ? error.message : "MIGRATION_BLOCKED";
        console.log(JSON.stringify({ status: "blocked", code }));
        return 1;
    } finally { await close?.(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) process.exitCode = await main(process.argv.slice(2));
