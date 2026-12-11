/**
 * Minimal database seam shared by the API, worker, and tests.
 * `postgres` connections adapt with `sql.unsafe(text, params)`; PGlite adapts
 * with `db.query(text, params)`. Rows are returned as objects.
 */
export interface Db {
    query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

/** Adapt the `postgres` package's tagged-template client. */
export function postgresAdapter(sql: {
    unsafe(text: string, params?: unknown[]): PromiseLike<unknown[]>;
}): Db {
    return {
        async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
            return (await sql.unsafe(text, params)) as T[];
        },
    };
}

/** Adapt an in-process PGlite instance (tests only). */
export function pgliteAdapter(db: { query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }> }): Db {
    return {
        async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
            return (await db.query<T>(text, params)).rows;
        },
    };
}
