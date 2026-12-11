import assert from "node:assert/strict";
import test from "node:test";
import {
    BRIDGE_MAX_TOKEN_AGE_MS,
    createBridgeHandler,
    signContextToken,
    type BridgeDispatchInput,
} from "../../apps/muse-space/bridge.ts";

const SECRET = "workspace-secret-for-tests";
const NOW = Date.parse("2026-12-11T08:00:00.000Z");

function handlerWith(dispatch: (input: BridgeDispatchInput) => Promise<unknown>) {
    return createBridgeHandler({ secret: SECRET, now: () => NOW, dispatch });
}

test("a signed read verifies the owner and returns runtime data", async () => {
    const handled: BridgeDispatchInput[] = [];
    const handle = handlerWith(async (input) => {
        handled.push(input);
        return { credentials: [{ id: "cred-1", provider: "google_youtube", label: "Main", status: "connected" }] };
    });
    const token = signContextToken({ secret: SECRET, ownerId: "owner-a", issuedAt: NOW });
    const response = await handle({ contextToken: token, body: { action: "settings.list", input: {} } });
    assert.deepEqual(response, {
        ok: true,
        data: { credentials: [{ id: "cred-1", provider: "google_youtube", label: "Main", status: "connected" }] },
    });
    assert.equal(handled.length, 1);
    assert.equal(handled[0].ownerId, "owner-a");
});

test("a signed mutation runs the dispatcher exactly once", async () => {
    const applied: string[] = [];
    const handle = handlerWith(async ({ ownerId, action, input }) => {
        assert.equal(ownerId, "owner-a");
        assert.equal(action, "channels.add");
        const payload = input as { youtubeChannelId: string };
        applied.push(`${ownerId}:${payload.youtubeChannelId}`);
        return { id: "channel-1", youtubeChannelId: "UC-1", title: "One", status: "CONNECTED" };
    });
    const token = signContextToken({ secret: SECRET, ownerId: "owner-a", issuedAt: NOW });
    const response = await handle({
        contextToken: token,
        body: { action: "channels.add", input: { youtubeChannelId: "UC-1", title: "One", credentialId: "cred-1" } },
    });
    assert.equal(response.ok, true);
    assert.deepEqual(applied, ["owner-a:UC-1"]);
});

test("an absent context token is rejected without dispatching", async () => {
    let dispatches = 0;
    const handle = handlerWith(async () => {
        dispatches += 1;
        return { credentials: [] };
    });
    const response = await handle({ body: { action: "settings.list", input: {} } });
    assert.equal(response.ok, false);
    if (response.ok) return;
    assert.equal(response.status, 401);
    assert.equal(response.error.code, "BRIDGE_UNAUTHORIZED");
    assert.equal(dispatches, 0);
});

test("a forged signature is rejected without dispatching", async () => {
    let dispatches = 0;
    const handle = handlerWith(async () => {
        dispatches += 1;
        return { ok: true };
    });
    const forged = signContextToken({ secret: "different-secret", ownerId: "owner-a", issuedAt: NOW });
    const response = await handle({ contextToken: forged, body: { action: "settings.list", input: {} } });
    assert.equal(response.ok, false);
    if (response.ok) return;
    assert.equal(response.status, 401);
    assert.equal(response.error.code, "BRIDGE_UNAUTHORIZED");
    assert.equal(dispatches, 0);
});

test("an expired token is rejected", async () => {
    const handle = handlerWith(async () => ({ ok: true }));
    const token = signContextToken({
        secret: SECRET,
        ownerId: "owner-a",
        issuedAt: NOW - BRIDGE_MAX_TOKEN_AGE_MS - 1_000,
    });
    const response = await handle({ contextToken: token, body: { action: "settings.list", input: {} } });
    assert.equal(response.ok, false);
    if (response.ok) return;
    assert.equal(response.status, 401);
    assert.equal(response.error.code, "BRIDGE_UNAUTHORIZED");
});

test("a replayed nonce is rejected after the first accepted use", async () => {
    let dispatches = 0;
    const handle = handlerWith(async () => {
        dispatches += 1;
        return { credentials: [] };
    });
    const token = signContextToken({ secret: SECRET, ownerId: "owner-a", issuedAt: NOW, nonce: "nonce-once" });
    const first = await handle({ contextToken: token, body: { action: "settings.list", input: {} } });
    const second = await handle({ contextToken: token, body: { action: "settings.list", input: {} } });
    assert.equal(first.ok, true);
    assert.equal(second.ok, false);
    if (second.ok) return;
    assert.equal(second.status, 401);
    assert.equal(second.error.code, "BRIDGE_UNAUTHORIZED");
    assert.equal(dispatches, 1);
});

test("a body declaring another owner is rejected while the verified owner still succeeds", async () => {
    const seen: string[] = [];
    const handle = handlerWith(async ({ ownerId }) => {
        seen.push(ownerId);
        return { ownerId };
    });
    const forgedOwner = await handle({
        contextToken: signContextToken({ secret: SECRET, ownerId: "owner-a", issuedAt: NOW }),
        body: { ownerId: "owner-b", action: "settings.list", input: {} },
    });
    assert.equal(forgedOwner.ok, false);
    if (forgedOwner.ok) return;
    assert.equal(forgedOwner.status, 403);
    assert.equal(forgedOwner.error.code, "OWNER_MISMATCH");
    assert.deepEqual(seen, []);

    const verifiedOwner = await handle({
        contextToken: signContextToken({ secret: SECRET, ownerId: "owner-a", issuedAt: NOW }),
        body: { ownerId: "owner-a", action: "settings.list", input: {} },
    });
    assert.deepEqual(verifiedOwner, { ok: true, data: { ownerId: "owner-a" } });
    assert.deepEqual(seen, ["owner-a"]);
});
