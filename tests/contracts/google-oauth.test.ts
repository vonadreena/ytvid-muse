import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import test from "node:test";
import { pgliteAdapter } from "@ytvid-muse/shared/db/client";
import { createTestDatabase } from "@ytvid-muse/shared/db/testing";
import { encryptSecret } from "@ytvid-muse/shared";
import type { ApiContext } from "../../apps/api/src/context.ts";
import { exchangeCode, refreshAccessToken, verifyState } from "../../apps/api/src/providers/google-oauth.ts";
import { createDbCredentialFacade } from "../../apps/worker/src/providers/db-credentials.ts";

const context = { db: {} as never, now: () => Date.now(), botUsername: "", telegramInstanceKey: "test" } satisfies ApiContext;

function withSecret(t: { after(fn: () => Promise<void>): void }): string {
    const previous = process.env.MUSE_BRIDGE_SECRET;
    const secret = "test-bridge-secret-value-32-bytes!!";
    process.env.MUSE_BRIDGE_SECRET = secret;
    t.after(() => {
        process.env.MUSE_BRIDGE_SECRET = previous;
        return Promise.resolve();
    });
    return secret;
}

test("OAuth state rejects tampering and expiry", (t) => {
    withSecret(t);
    const signStateForTest = (state: { ownerId: string; credentialId: string; exp: number; nonce: string }) => {
        const payload = Buffer.from(JSON.stringify(state), "utf8").toString("base64url");
        const signature = createHmac("sha256", process.env.MUSE_BRIDGE_SECRET ?? "").update(payload).digest("base64url");
        return `${payload}.${signature}`;
    };
    const valid = signStateForTest({ ownerId: "owner-a", credentialId: "cred-1", exp: Date.now() + 60_000, nonce: "n" });
    assert.equal(verifyState(context, valid)?.ownerId, "owner-a");
    assert.equal(verifyState(context, `${valid}x`), null);
    const expired = signStateForTest({ ownerId: "owner-a", credentialId: "cred-1", exp: Date.now() - 1, nonce: "n" });
    assert.equal(verifyState(context, expired), null);
});

test("token exchange and refresh surface provider failures", async (t) => {
    withSecret(t);
    const ok = async () => new Response(JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 3600 }), { status: 200 });
    const tokens = await exchangeCode({ code: "c", clientId: "id", clientSecret: "s", redirectUri: "http://localhost/cb", fetchImpl: ok as typeof fetch });
    assert.equal(tokens.access_token, "a");
    const refreshed = await refreshAccessToken({ refreshToken: "r", clientId: "id", clientSecret: "s", fetchImpl: ok as typeof fetch });
    assert.equal(refreshed.access_token, "a");
    const fail = async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    await assert.rejects(() => exchangeCode({ code: "c", clientId: "id", clientSecret: "s", redirectUri: "http://localhost/cb", fetchImpl: fail as typeof fetch }), /HTTP 400/);
});

test("the credential facade decrypts, refreshes expired tokens once, and fails closed without a connection", async (t) => {
    withSecret(t);
    const previousKey = process.env.TOKENS_MASTER_KEY;
    process.env.TOKENS_MASTER_KEY = randomBytes(32).toString("hex");
    t.after(() => {
        process.env.TOKENS_MASTER_KEY = previousKey;
        return Promise.resolve();
    });
    const { database } = await createTestDatabase();
    t.after(() => database.close());
    const db = pgliteAdapter(database);
    await db.query(`INSERT INTO muse_owners (id) VALUES ('owner-a')`);
    await db.query(
        `INSERT INTO google_oauth_tokens (connection_ref, owner_id, access_token_ciphertext, refresh_token_ciphertext, expires_at)
         VALUES ('conn-1', 'owner-a', $1, $2, now() + interval '1 hour')`,
        [encryptSecret("live-token"), encryptSecret("refresh-token")],
    );
    const facade = createDbCredentialFacade({ db, clientId: "id", clientSecret: "secret" });
    assert.deepEqual(await facade.authorize({ connectionRef: "conn-1", url: "https://www.googleapis.com" }), {
        header: "authorization",
        value: "Bearer live-token",
    });
    await assert.rejects(() => facade.authorize({ connectionRef: "missing", url: "https://www.googleapis.com" }), /GOOGLE_NOT_CONNECTED/);

    await db.query(`UPDATE google_oauth_tokens SET expires_at = now() - interval '1 hour' WHERE connection_ref = 'conn-1'`);
    let refreshes = 0;
    const refreshed = createDbCredentialFacade({
        db,
        clientId: "id",
        clientSecret: "secret",
        fetchImpl: (async () => {
            refreshes += 1;
            return new Response(JSON.stringify({ access_token: "fresh-token", expires_in: 3600 }), { status: 200 });
        }) as typeof fetch,
    });
    assert.equal((await refreshed.authorize({ connectionRef: "conn-1", url: "https://www.googleapis.com" })).value, "Bearer fresh-token");
    assert.equal(refreshes, 1);
    assert.equal((await refreshed.authorize({ connectionRef: "conn-1", url: "https://www.googleapis.com" })).value, "Bearer fresh-token");
    assert.equal(refreshes, 1);
});
