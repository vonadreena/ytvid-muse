import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const migrationsDir = join(import.meta.dirname, "migrations");

/** Apply every SQL migration in order to a fresh isolated PostgreSQL engine. */
export async function applyMigrations(database: PGlite): Promise<string[]> {
    const files = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
    for (const file of files) await database.exec(await readFile(join(migrationsDir, file), "utf8"));
    return files;
}

/** Start an in-process, disposable PostgreSQL-compatible database for tests. */
export async function createTestDatabase(): Promise<{ database: PGlite; applied: string[] }> {
    const database = new PGlite();
    const applied = await applyMigrations(database);
    return { database, applied };
}
