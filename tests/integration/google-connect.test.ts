import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "../../apps/api/src/server.ts";
import { signContextToken } from "../../apps/muse-space/bridge.ts";
import { createTestDatabase } from "../../packages/shared/src/db/testing.ts";
import { pgliteAdapter } from "../../packages/shared/src/db/client.ts";
import { decryptSecret } from "../../packages/shared/src/crypto.ts";

const SECRET = "google-connect-test-secret";
const NOW = Date.parse("2026-12-12T12:00:00.000Z");

test("brokerless consent verifies identity and creates the selected channel binding without returning tokens", async (t) => {
    const previous = {
        key: process.env.TOKENS_MASTER_KEY,
        id: process.env.GOOGLE_CLIENT_ID,
        secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect: process.env.GOOGLE_REDIRECT_URI,
        bridge: process.env.MUSE_BRIDGE_SECRET,
        brokerKey: process.env.GOOGLE_OAUTH_BROKER_API_KEY,
        brokerId: process.env.GOOGLE_OAUTH_INSTALLATION_ID,
    };
    process.env.TOKENS_MASTER_KEY = "ab".repeat(32);
    process.env.GOOGLE_CLIENT_ID = "synthetic-client-id";
    process.env.GOOGLE_CLIENT_SECRET = "synthetic-client-secret";
    process.env.GOOGLE_REDIRECT_URI = "http://127.0.0.1:4321/oauth/google/callback";
    process.env.MUSE_BRIDGE_SECRET = SECRET;
    delete process.env.GOOGLE_OAUTH_BROKER_API_KEY;
    delete process.env.GOOGLE_OAUTH_INSTALLATION_ID;
    t.after(() => {
        for (const [name, value] of [
            ["TOKENS_MASTER_KEY", previous.key],
            ["GOOGLE_CLIENT_ID", previous.id],
            ["GOOGLE_CLIENT_SECRET", previous.secret],
            ["GOOGLE_REDIRECT_URI", previous.redirect],
            ["MUSE_BRIDGE_SECRET", previous.bridge],
            ["GOOGLE_OAUTH_BROKER_API_KEY", previous.brokerKey],
            ["GOOGLE_OAUTH_INSTALLATION_ID", previous.brokerId],
        ] as const) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    });

    const { database } = await createTestDatabase();
    const db = pgliteAdapter(database);
    const app = createServer({ db, secret: SECRET, now: () => NOW });
    t.after(async () => { await app.close(); await database.close(); });
    const headers = () => ({ "x-muse-context": signContextToken({ secret: SECRET, ownerId: "owner-a", issuedAt: NOW, nonce: Math.random().toString(36).slice(2) }) });

    const credential = await app.inject({
        method: "POST",
        url: "/settings/credentials",
        headers: headers(),
        payload: { provider: "google_youtube", label: "Primary YouTube" },
    });
    assert.equal(credential.statusCode, 200);

    const started = await app.inject({
        method: "GET",
        url: `/oauth/google/start?credentialId=${credential.json().id}`,
        headers: headers(),
    });
    assert.equal(started.statusCode, 200);
    assert.equal(started.json().mode, "direct");
    assert.equal(started.body.includes("synthetic-client-secret"), false);
    const state = new URL(started.json().url).searchParams.get("state");
    assert.ok(state);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "https://oauth2.googleapis.com/token") {
            return new Response(JSON.stringify({
                access_token: "synthetic-access-token",
                refresh_token: "synthetic-refresh-token",
                expires_in: 3600,
                scope: "openid email https://www.googleapis.com/auth/youtube https://www.googleapis.com/auth/drive.readonly",
            }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (url === "https://www.googleapis.com/oauth2/v2/userinfo") {
            return new Response(JSON.stringify({ id: "google-user-1", email: "synthetic@example.test", name: "Synthetic Owner" }), { status: 200 });
        }
        if (url.startsWith("https://www.googleapis.com/youtube/v3/channels")) {
            return new Response(JSON.stringify({ items: [{ id: "UC-synthetic", snippet: { title: "Synthetic Channel" } }] }), { status: 200 });
        }
        throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    const callback = await app.inject({
        method: "GET",
        url: `/oauth/google/callback?code=synthetic-code&state=${encodeURIComponent(state)}`,
    });
    assert.equal(callback.statusCode, 200);
    assert.equal(callback.body.includes("synthetic-access-token"), false);
    assert.equal(callback.body.includes("synthetic-refresh-token"), false);

    const credentialRow = await db.query<{ status: string; clientIdEncrypted: string }>(
        `SELECT status, client_id_encrypted AS "clientIdEncrypted" FROM credential_configs WHERE id = $1`,
        [credential.json().id],
    );
    assert.equal(credentialRow[0].status, "connected");
    assert.equal(decryptSecret(credentialRow[0].clientIdEncrypted), "synthetic-client-id");

    const channels = await db.query<{ youtubeChannelId: string; title: string }>(
        `SELECT youtube_channel_id AS "youtubeChannelId", title FROM channels WHERE owner_id = 'owner-a'`,
    );
    assert.deepEqual(channels, [{ youtubeChannelId: "UC-synthetic", title: "Synthetic Channel" }]);

    const connection = await db.query<{ grantVerifiedAt: Date | null; grantedScopes: string[] }>(
        `SELECT grant_verified_at AS "grantVerifiedAt", granted_scopes AS "grantedScopes"
         FROM google_connections WHERE owner_id = 'owner-a'`,
    );
    assert.ok(connection[0].grantVerifiedAt);
    assert.ok(connection[0].grantedScopes.includes("https://www.googleapis.com/auth/youtube"));

    const tokens = await db.query<{ access: string; refresh: string }>(
        `SELECT access_token_ciphertext AS access, refresh_token_ciphertext AS refresh FROM google_oauth_tokens`,
    );
    assert.equal(decryptSecret(tokens[0].access), "synthetic-access-token");
    assert.equal(decryptSecret(tokens[0].refresh), "synthetic-refresh-token");

    const replay = await app.inject({
        method: "GET",
        url: `/oauth/google/callback?code=synthetic-code-2&state=${encodeURIComponent(state)}`,
    });
    assert.equal(replay.statusCode, 400);
    assert.equal(replay.body.includes("synthetic-access-token"), false);
});
