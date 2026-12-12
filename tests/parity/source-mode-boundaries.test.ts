import assert from "node:assert/strict";
import test from "node:test";
import type { Db } from "../../packages/shared/src/db/client.ts";
import type { Occurrence } from "../../packages/shared/src/db/contracts.ts";
import { createWorker } from "../../apps/worker/src/index.ts";
import { createServer } from "../../apps/api/src/server.ts";
import { signContextToken } from "../../apps/muse-space/bridge.ts";

test("API and worker reject unsupported/omitted modes before provider work", async (t) => {
    const now = Date.parse("2026-12-12T01:00:00Z");
    const secret = "synthetic-mode-boundary-secret";
    const app = createServer({ db: { async query() { return []; } }, secret, now: () => now });
    t.after(() => app.close());
    for (const sourceMode of [undefined, "multi_file", "full_drive"]) {
        const response = await app.inject({ method: "POST", url: "/schedules", headers: {
            "x-muse-context": signContextToken({ secret, ownerId: "synthetic-owner", issuedAt: now }),
        }, payload: { sourceMode } });
        assert.equal(response.statusCode, 422);
        assert.equal(response.json().code, "UNSUPPORTED_SOURCE_MODE");
        let calls = 0;
        const db: Db = { async query<T>(sql: string): Promise<T[]> {
            if (sql.includes('source_mode AS "sourceMode"')) return [{ id: "s", name: "Synthetic", sourceMode }] as T[];
            return [];
        } };
        const transport = { connectionRef: "synthetic", async request(): Promise<never> { calls++; throw new Error("unexpected provider call"); }, async openByteStream(): Promise<never> { calls++; throw new Error("unexpected download"); } };
        const worker = createWorker({ db, driveTransport: transport, youtubeTransport: transport, downloadRoot: "/unused", workerId: "synthetic", leaseMs: 1000, now: () => new Date(now) });
        await assert.rejects(worker.processOccurrence({ id: "o", scheduleId: "s", ownerId: "synthetic-owner" } as Occurrence), { code: "UNSUPPORTED_SOURCE_MODE" });
        assert.equal(calls, 0);
    }
});
