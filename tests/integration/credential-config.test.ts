import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "../../apps/api/src/server.ts";
import { signContextToken } from "../../apps/muse-space/bridge.ts";
import { pgliteAdapter } from "../../packages/shared/src/db/client.ts";
import { createTestDatabase } from "../../packages/shared/src/db/testing.ts";

test("unsupported secure capture rejects ordinary action secrets without returning or persisting synthetic values", async (t) => {
    const { database } = await createTestDatabase();
    const db = pgliteAdapter(database);
    const secret = "synthetic-context-signing-secret";
    const now = Date.parse("2026-12-12T15:00:00Z");
    const app = createServer({ db, secret, now: () => now });
    t.after(async () => { await app.close(); await database.close(); });
    const synthetic = "SYNTHETIC-UNSUPPORTED-CAPTURE-ONLY";
    for (const fields of [
        { clientId: synthetic, clientSecret: synthetic },
        { clientSecret: synthetic },
        { secret: synthetic },
        { accessToken: synthetic },
        { refreshToken: synthetic },
        { secureCaptureHandle: synthetic },
    ]) {
        const response = await app.inject({ method: "POST", url: "/settings/credentials", headers: {
            "x-muse-context": signContextToken({ secret, ownerId: "synthetic-owner", issuedAt: now }),
        }, payload: { provider: "google_youtube", label: "Synthetic", ...fields } });
        assert.equal(response.statusCode, 400);
        assert.equal(response.json().code, "SECRET_NOT_ACCEPTED");
        assert.equal(response.body.includes(synthetic), false);
    }
    assert.deepEqual(await db.query("SELECT id FROM credential_configs"), []);
    assert.deepEqual(await db.query("SELECT connection_ref FROM google_oauth_tokens"), []);
    assert.deepEqual(await db.query("SELECT id FROM google_connections"), []);
});
