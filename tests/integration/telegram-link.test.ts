import assert from "node:assert/strict";
import test from "node:test";
import { pgliteAdapter } from "@ytvid-muse/shared/db/client";
import { createTestDatabase } from "@ytvid-muse/shared/db/testing";
import { hashTelegramLinkToken } from "@ytvid-muse/shared";
import { consumeTelegramCompletions } from "../../apps/worker/src/telegram/pull-consumer.ts";

interface GatewayState {
    completions: Array<Record<string, unknown>>;
    acks: string[];
    pulls: number;
    unauthorized: boolean;
    ackStatus: number;
}

function fakeGateway(state: GatewayState): { fetchImpl: typeof fetch; active: () => Record<string, unknown>[] } {
    const active = () => state.completions.filter((completion) => !state.acks.includes(String(completion.completionId)));
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        const headers = new Headers(init?.headers);
        assert.equal(headers.has("x-telegram-gateway-secret"), true);
        if (state.unauthorized) return Response.json({ error: "Unauthorized" }, { status: 401 });
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (url.pathname === "/link-completions/pull") {
            state.pulls += 1;
            return Response.json({ completions: active().slice(0, Number(body.limit ?? 50)) });
        }
        if (url.pathname === "/link-completions/ack") {
            if (state.ackStatus !== 200) return Response.json({ error: "failed" }, { status: state.ackStatus });
            state.acks.push(String(body.completionId));
            return Response.json({ ok: true });
        }
        return Response.json({ error: "not found" }, { status: 404 });
    }) as typeof fetch;
    return { fetchImpl, active };
}

async function seed(t: { after(fn: () => Promise<void>): void }) {
    const { database } = await createTestDatabase();
    t.after(() => database.close());
    const db = pgliteAdapter(database);
    await db.query(`INSERT INTO muse_owners (id) VALUES ('owner-a'), ('owner-b')`);
    const token = "link-token-".padEnd(32, "x");
    const now = new Date("2026-12-11T10:00:00Z");
    await db.query(
        `INSERT INTO telegram_link_requests (owner_id, instance_key, token_hash, expires_at)
         VALUES ('owner-a', 'muse-test', $1, $2)`,
        [hashTelegramLinkToken(token), new Date(now.getTime() + 10 * 60_000).toISOString()],
    );
    const completion = {
        completionId: "completion-1",
        linkHash: hashTelegramLinkToken(token),
        chatId: "12345",
        username: "synthetic",
        displayName: "Synthetic User",
        completedAt: Math.floor(now.getTime() / 1000),
        expiresAt: Math.floor((now.getTime() + 10 * 60_000) / 1000),
    };
    const state: GatewayState = { completions: [completion], acks: [], pulls: 0, unauthorized: false, ackStatus: 200 };
    return { db, state, completion, config: { gatewayUrl: "https://gateway.example", instanceKey: "muse-test", instanceSecret: "instance-secret", now: () => now, fetchImpl: fakeGateway(state).fetchImpl } };
}

test("pull binds the requesting owner, then acknowledges after the durable binding", async (t) => {
    const { db, config, state } = await seed(t);
    const outcome = await consumeTelegramCompletions(db, config);
    assert.deepEqual(outcome, { pulled: 1, bound: 1, acknowledged: 1, rejected: [], ackFailures: [] });
    assert.deepEqual(state.acks, ["completion-1"]);
    const bindings = await db.query<{ ownerId: string; chatId: string }>(`SELECT owner_id AS "ownerId", chat_id AS "chatId" FROM telegram_bindings`);
    assert.deepEqual(bindings, [{ ownerId: "owner-a", chatId: "12345" }]);
});

test("restart before acknowledgement re-binds idempotently and still acknowledges once", async (t) => {
    const { db, config, state } = await seed(t);
    state.ackStatus = 500;
    const first = await consumeTelegramCompletions(db, config);
    assert.equal(first.bound, 1);
    assert.deepEqual(first.ackFailures, ["completion-1"]);
    state.ackStatus = 200;
    const second = await consumeTelegramCompletions(db, config);
    assert.deepEqual(second, { pulled: 1, bound: 1, acknowledged: 1, rejected: [], ackFailures: [] });
    const bindings = await db.query(`SELECT id FROM telegram_bindings WHERE owner_id = 'owner-a'`);
    assert.equal(bindings.length, 1);
    assert.deepEqual(state.acks, ["completion-1"]);
});

test("an unknown, expired, or foreign-instance completion is never bound or acknowledged", async (t) => {
    const { db, config, state, completion } = await seed(t);
    const crossToken = "another-token-".padEnd(32, "y");
    await db.query(
        `INSERT INTO telegram_link_requests (owner_id, instance_key, token_hash, expires_at)
         VALUES ('owner-a', 'other-instance', $1, $2)`,
        [hashTelegramLinkToken(crossToken), new Date(Date.now() + 10 * 60_000).toISOString()],
    );
    state.completions = [
        { ...completion, completionId: "foreign", linkHash: "deadbeef" },
        { ...completion, completionId: "cross", linkHash: hashTelegramLinkToken(crossToken) },
    ];
    const outcome = await consumeTelegramCompletions(db, config);
    assert.equal(outcome.bound, 0);
    assert.deepEqual(outcome.rejected.map((item) => item.code).sort(), ["LINK_INSTANCE_MISMATCH", "LINK_UNKNOWN"]);
    assert.deepEqual(state.acks, []);
});

test("an invalid instance secret fails the pull without binding anything", async (t) => {
    const { db, config, state } = await seed(t);
    state.unauthorized = true;
    await assert.rejects(() => consumeTelegramCompletions(db, { ...config, instanceSecret: "wrong-secret" }), /HTTP 401/);
    const bindings = await db.query(`SELECT id FROM telegram_bindings`);
    assert.equal(bindings.length, 0);
    assert.deepEqual(state.acks, []);
});

test("a Telegram chat already bound to another owner cannot be stolen", async (t) => {
    const { db, config } = await seed(t);
    await db.query(
        `INSERT INTO telegram_bindings (owner_id, instance_key, chat_id) VALUES ('owner-b', 'muse-test', '12345')`,
    );
    const outcome = await consumeTelegramCompletions(db, config);
    assert.deepEqual(outcome.rejected, [{ completionId: "completion-1", code: "CHAT_ALREADY_BOUND" }]);
    const owners = await db.query<{ ownerId: string }>(`SELECT owner_id AS "ownerId" FROM telegram_bindings ORDER BY owner_id`);
    assert.deepEqual(owners.map((row) => row.ownerId), ["owner-b"]);
});
