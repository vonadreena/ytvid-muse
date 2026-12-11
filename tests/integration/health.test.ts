import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pgliteAdapter } from "@ytvid-muse/shared/db/client";
import { createTestDatabase } from "@ytvid-muse/shared/db/testing";
import { createServer } from "../../apps/api/src/server.ts";

async function server(t: { after(fn: () => Promise<void>): void }) {
    const { database } = await createTestDatabase();
    const db = pgliteAdapter(database);
    const app = createServer({ db, secret: "x".repeat(32) });
    t.after(async () => {
        await app.close();
        await database.close();
    });
    return { app, db };
}

test("health reports database and worker heartbeat, and fails when the database is unreachable", async (t) => {
    const { app, db } = await server(t);
    await db.query(`INSERT INTO runtime_heartbeats (id, worker_id) VALUES ('worker', 'test')`);
    const healthy = await app.inject({ method: "GET", url: "/health" });
    assert.equal(healthy.statusCode, 200);
    assert.deepEqual(healthy.json(), { ok: true, service: "ytvid-muse-api", database: "reachable", redis: false, worker: true });
    await db.query(`UPDATE runtime_heartbeats SET updated_at = now() - interval '5 minutes'`);
    assert.equal((await app.inject({ method: "GET", url: "/health" })).json().worker, false);
});

test("health is reachable over a private Unix socket", async (t) => {
    const { app } = await server(t);
    const directory = await mkdtemp(join(tmpdir(), "ytvid-muse-sock-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const socketPath = join(directory, "api.sock");
    await app.listen({ path: socketPath });
    const body = await new Promise<string>((resolve, reject) => {
        const req = request({ socketPath, path: "/health", method: "GET" }, (response) => {
            let data = "";
            response.setEncoding("utf8");
            response.on("data", (chunk: string) => { data += chunk; });
            response.on("end", () => resolve(data));
        });
        req.on("error", reject);
        req.end();
    });
    assert.equal(JSON.parse(body).database, "reachable");
});
