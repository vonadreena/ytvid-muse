// @ts-nocheck
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import worker from "./index.ts";

const migrationsDir = new URL("../migrations/", import.meta.url);

function applyMigrations(database) {
    for (const file of ["0001_telegram_gateway.sql", "0002_telegram_gateway_instances.sql", "0003_telegram_gateway_pull.sql"]) {
        database.exec(readFileSync(new URL(file, migrationsDir), "utf8"));
    }
}

class FakeD1 {
    constructor() {
        this.database = new DatabaseSync(":memory:");
        applyMigrations(this.database);
    }

    prepare(query) {
        return new FakeStatement(this.database, query);
    }

    rows(sql, ...params) {
        return this.database.prepare(sql).all(...params).map((row) => ({ ...row }));
    }
}

class FakeStatement {
    values = [];

    constructor(database, query) {
        this.database = database;
        this.query = query;
    }

    bind(...values) {
        this.values = values;
        return this;
    }

    async first() {
        return this.database.prepare(this.query).get(...this.values) || null;
    }

    async all() {
        return { results: this.database.prepare(this.query).all(...this.values) };
    }

    async run() {
        const result = this.database.prepare(this.query).run(...this.values);
        return { meta: { changes: Number(result.changes) } };
    }
}

const CALLBACK_A = "https://api-a.example.test/settings/telegram/callback";
const CALLBACK_B = "https://api-b.example.test/settings/telegram/callback";
const SECRET_A = "instance-a-secret-1234567890";
const SECRET_B = "instance-b-secret-1234567890";
const WEBHOOK_SECRET = "webhook-secret-1234567890";

function environment(db) {
    return {
        DB: db,
        TELEGRAM_BOT_TOKEN: "000000000:unit-test-token",
        TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
        TELEGRAM_GATEWAY_PROVISIONING_SECRET: "provisioning-secret-1234567890",
        TELEGRAM_GATEWAY_INSTANCE_ENCRYPTION_KEY: "instance-encryption-secret-1234567890",
        TELEGRAM_INSTANCE_CONFIG_JSON: JSON.stringify({
            "app-a": { callbackUrl: CALLBACK_A, secret: SECRET_A },
            "app-b": { callbackUrl: CALLBACK_B, secret: SECRET_B },
        }),
    };
}

function request(path, init = {}) {
    return new Request(`https://gateway.example.test${path}`, init);
}

async function jsonResponse(response) {
    return await response.json();
}

function token(seed) {
    return `${seed}-abcdefghijklmnopqrstuvwxyz0123456789`;
}

function provisioningHeaders(env) {
    return {
        "content-type": "application/json",
        "x-telegram-gateway-provisioning-secret": env.TELEGRAM_GATEWAY_PROVISIONING_SECRET,
    };
}

async function provisionPullInstance(db, env, instanceKey, secret) {
    return await worker.fetch(request("/instances/provision", {
        method: "POST",
        headers: provisioningHeaders(env),
        body: JSON.stringify({ instanceKey, secret, deliveryMode: "pull" }),
    }), env);
}

function telegramStub(calls = []) {
    return async (input, init = {}) => {
        const url = String(input);
        if (url.startsWith("https://api.telegram.org/")) {
            if (init.body) calls.push(JSON.parse(init.body));
            return Response.json({ ok: true, result: true });
        }
        throw new Error(`unexpected fetch: ${url}`);
    };
}

test("Cloudflare gateway isolates instances and authenticates all service routes", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const health = await worker.fetch(request("/health"), env);
    assert.deepEqual(await jsonResponse(health), {
        ok: true,
        service: "telegram-gateway-cloudflare",
        botConfigured: true,
        supportsPullLinks: true,
    });

    const unauthorized = await worker.fetch(request("/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instanceKey: "app-a", chatId: "123", text: "hello" }),
    }), env);
    assert.equal(unauthorized.status, 401);

    const wrongTenant = await worker.fetch(request("/links", {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-gateway-secret": SECRET_A },
        body: JSON.stringify({ instanceKey: "app-b", token: token("wrong-tenant"), callbackUrl: CALLBACK_B, expiresAt: new Date(Date.now() + 300_000).toISOString() }),
    }), env);
    assert.equal(wrongTenant.status, 401);

    const callbackMismatch = await worker.fetch(request("/links", {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-gateway-secret": SECRET_A },
        body: JSON.stringify({ instanceKey: "app-a", token: token("callback-mismatch"), callbackUrl: CALLBACK_B, expiresAt: new Date(Date.now() + 300_000).toISOString() }),
    }), env);
    assert.equal(callbackMismatch.status, 400);

    const pullWithoutSecret = await worker.fetch(request("/link-completions/pull", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instanceKey: "app-a" }),
    }), env);
    assert.equal(pullWithoutSecret.status, 401);
});

test("legacy callback instance registers a link and delivers the callback unchanged", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const linkToken = token("connect-a");
    const callbackBodies = [];
    const telegramCalls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (url.startsWith("https://api.telegram.org/")) {
            telegramCalls.push(JSON.parse(init.body));
            return Response.json({ ok: true, result: true });
        }
        if (url === CALLBACK_A) {
            callbackBodies.push({ body: JSON.parse(init.body), secret: init.headers["x-telegram-gateway-secret"] });
            return Response.json({ ok: true });
        }
        throw new Error(`unexpected fetch: ${url}`);
    };
    try {
        const registered = await worker.fetch(request("/links", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": SECRET_A },
            body: JSON.stringify({ instanceKey: "app-a", token: linkToken, callbackUrl: CALLBACK_A, expiresAt: new Date(Date.now() + 300_000).toISOString() }),
        }), env);
        assert.equal(registered.status, 200);

        const update = {
            update_id: 1001,
            message: { chat: { id: 12345, type: "private" }, text: `/start ${linkToken}`, from: { username: "tester", first_name: "Test" } },
        };
        const first = await worker.fetch(request("/webhook", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
            body: JSON.stringify(update),
        }), env);
        assert.deepEqual(await jsonResponse(first), { ok: true });
        assert.equal(callbackBodies.length, 1);
        assert.equal(callbackBodies[0].secret, SECRET_A);
        assert.equal(callbackBodies[0].body.instanceKey, "app-a");
        assert.equal(callbackBodies[0].body.chatId, "12345");
        assert.equal(db.rows("SELECT * FROM telegram_link_registrations")[0].used_at !== null, true);
        assert.equal(telegramCalls.at(-1).parse_mode, undefined);

        const duplicate = await worker.fetch(request("/webhook", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
            body: JSON.stringify(update),
        }), env);
        assert.deepEqual(await jsonResponse(duplicate), { ok: true, duplicate: true });
        assert.equal(callbackBodies.length, 1);
        assert.equal(db.rows("SELECT * FROM telegram_link_completions").length, 0);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("webhook returns 5xx for callback failure and retries without consuming the link", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const linkToken = token("retry-a");
    let callbackAttempts = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
        const url = String(input);
        if (url.startsWith("https://api.telegram.org/")) return Response.json({ ok: true, result: true });
        if (url === CALLBACK_A) {
            callbackAttempts += 1;
            return callbackAttempts === 1 ? Response.json({ error: "temporary" }, { status: 503 }) : Response.json({ ok: true });
        }
        throw new Error(`unexpected fetch: ${url}`);
    };
    try {
        const registered = await worker.fetch(request("/links", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": SECRET_A },
            body: JSON.stringify({ instanceKey: "app-a", token: linkToken, callbackUrl: CALLBACK_A, expiresAt: new Date(Date.now() + 300_000).toISOString() }),
        }), env);
        assert.equal(registered.status, 200);

        const makeUpdate = (updateId) => request("/webhook", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
            body: JSON.stringify({ update_id: updateId, message: { chat: { id: 98765, type: "private" }, text: `/start ${linkToken}` } }),
        });
        const first = await worker.fetch(makeUpdate(2001), env);
        assert.equal(first.status, 500);
        assert.equal(db.rows("SELECT * FROM telegram_link_registrations")[0].used_at, null);

        const second = await worker.fetch(makeUpdate(2002), env);
        assert.equal(second.status, 200);
        assert.equal(callbackAttempts, 2);
        assert.equal(db.rows("SELECT * FROM telegram_link_registrations")[0].used_at !== null, true);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("webhook explains chat ownership conflicts and preserves the link", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const linkToken = token("conflict-a");
    const telegramCalls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (url.startsWith("https://api.telegram.org/")) {
            telegramCalls.push(JSON.parse(init.body));
            return Response.json({ ok: true, result: true });
        }
        if (url === CALLBACK_A) {
            return Response.json({ code: "TELEGRAM_CHAT_ALREADY_LINKED", error: "Telegram chat is already linked to another user" }, { status: 409 });
        }
        throw new Error(`unexpected fetch: ${url}`);
    };
    try {
        const registered = await worker.fetch(request("/links", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": SECRET_A },
            body: JSON.stringify({ instanceKey: "app-a", token: linkToken, callbackUrl: CALLBACK_A, expiresAt: new Date(Date.now() + 300_000).toISOString() }),
        }), env);
        assert.equal(registered.status, 200);

        const response = await worker.fetch(request("/webhook", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
            body: JSON.stringify({ update_id: 2501, message: { chat: { id: 55555, type: "private" }, text: `/start ${linkToken}` } }),
        }), env);
        assert.equal(response.status, 200);
        assert.equal(db.rows("SELECT * FROM telegram_link_registrations")[0].used_at, null);
        assert.match(telegramCalls.at(-1).text, /sudah terhubung ke akun YTVid lain/);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("one global bot routes three users in the same instance to separate chats", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const linkTokens = [token("duo-user"), token("farlina-user"), token("freski-user")];
    const chatIds = ["11111", "22222", "33333"];
    const callbackBodies = [];
    const telegramCalls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (url.startsWith("https://api.telegram.org/")) {
            telegramCalls.push(JSON.parse(init.body));
            return Response.json({ ok: true, result: true });
        }
        if (url === CALLBACK_A) {
            callbackBodies.push(JSON.parse(init.body));
            return Response.json({ ok: true });
        }
        throw new Error(`unexpected fetch: ${url}`);
    };

    const post = (path, body, headers) => worker.fetch(request(path, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
    }), env);
    const gatewayHeaders = { "x-telegram-gateway-secret": SECRET_A };
    const webhookHeaders = { "x-telegram-bot-api-secret-token": WEBHOOK_SECRET };

    try {
        for (const linkToken of linkTokens) {
            const registered = await post("/links", {
                instanceKey: "app-a",
                token: linkToken,
                callbackUrl: CALLBACK_A,
                expiresAt: new Date(Date.now() + 300_000).toISOString(),
            }, gatewayHeaders);
            assert.equal(registered.status, 200);
        }

        for (let index = 0; index < linkTokens.length; index += 1) {
            const webhook = await post("/webhook", {
                update_id: 3001 + index,
                message: { chat: { id: Number(chatIds[index]), type: "private" }, text: `/start ${linkTokens[index]}` },
            }, webhookHeaders);
            assert.equal(webhook.status, 200);
        }

        assert.deepEqual(callbackBodies.map((body) => ({ instanceKey: body.instanceKey, chatId: body.chatId })), [
            { instanceKey: "app-a", chatId: "11111" },
            { instanceKey: "app-a", chatId: "22222" },
            { instanceKey: "app-a", chatId: "33333" },
        ]);

        for (let index = 0; index < chatIds.length; index += 1) {
            const notification = await post("/send", {
                instanceKey: "app-a",
                chatId: chatIds[index],
                text: `${["Duo", "Farlina", "Freski"][index]} notification`,
            }, gatewayHeaders);
            assert.equal(notification.status, 200);
        }

        assert.deepEqual(telegramCalls.slice(-3).map((call) => ({ chat_id: call.chat_id, text: call.text })), [
            { chat_id: "11111", text: "Duo notification" },
            { chat_id: "22222", text: "Farlina notification" },
            { chat_id: "33333", text: "Freski notification" },
        ]);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("provisions, authenticates, and revokes a dynamic instance without exposing its secret", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const callbackUrl = "https://dynamic.example.test/settings/telegram/callback";
    const instanceKey = "dynamic-instance";
    const instanceSecret = "dynamic-instance-secret-1234567890";
    const linkToken = token("dynamic-link");
    const callbackBodies = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
        const url = String(input);
        if (url.startsWith("https://api.telegram.org/")) return Response.json({ ok: true, result: true });
        if (url === callbackUrl) {
            callbackBodies.push({ body: JSON.parse(init.body), secret: init.headers["x-telegram-gateway-secret"] });
            return Response.json({ ok: true });
        }
        throw new Error(`unexpected fetch: ${url}`);
    };
    try {
        const provisionHeaders = provisioningHeaders(env);
        const unauthorized = await worker.fetch(request("/instances/provision", {
            method: "POST",
            headers: { ...provisionHeaders, "x-telegram-gateway-provisioning-secret": "wrong-secret" },
            body: JSON.stringify({ instanceKey, callbackUrl, secret: instanceSecret }),
        }), env);
        assert.equal(unauthorized.status, 401);

        const registered = await worker.fetch(request("/instances/provision", {
            method: "POST",
            headers: provisionHeaders,
            body: JSON.stringify({ instanceKey, callbackUrl, secret: instanceSecret }),
        }), env);
        assert.equal(registered.status, 200);
        const registeredBody = await jsonResponse(registered);
        assert.equal(registeredBody.deliveryMode, "callback");
        const [row] = db.rows("SELECT * FROM telegram_gateway_instances");
        assert.equal(row.delivery_mode, "callback");
        assert.equal(row.secret_hash.includes(instanceSecret), false);
        assert.equal(row.secret_ciphertext.includes(instanceSecret), false);

        const duplicate = await worker.fetch(request("/instances/provision", {
            method: "POST",
            headers: provisionHeaders,
            body: JSON.stringify({ instanceKey, callbackUrl, secret: instanceSecret }),
        }), env);
        assert.equal(duplicate.status, 200);
        assert.equal(db.rows("SELECT * FROM telegram_gateway_instances").length, 1);

        const link = await worker.fetch(request("/links", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
            body: JSON.stringify({ instanceKey, token: linkToken, callbackUrl, expiresAt: new Date(Date.now() + 300_000).toISOString() }),
        }), env);
        assert.equal(link.status, 200);

        const webhook = await worker.fetch(request("/webhook", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
            body: JSON.stringify({ update_id: 4001, message: { chat: { id: 44444, type: "private" }, text: `/start ${linkToken}` } }),
        }), env);
        assert.equal(webhook.status, 200);
        assert.equal(callbackBodies[0].body.instanceKey, instanceKey);
        assert.equal(callbackBodies[0].body.chatId, "44444");
        assert.equal(callbackBodies[0].secret, instanceSecret);

        const revoked = await worker.fetch(request("/instances/revoke", {
            method: "POST",
            headers: provisionHeaders,
            body: JSON.stringify({ instanceKey }),
        }), env);
        assert.equal(revoked.status, 200);

        const afterRevoke = await worker.fetch(request("/send", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
            body: JSON.stringify({ instanceKey, chatId: "44444", text: "should fail" }),
        }), env);
        assert.equal(afterRevoke.status, 401);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("a revoked dynamic instance cannot fall back to a legacy static tenant with the same key", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const instanceKey = "app-a";
    const provisionHeaders = provisioningHeaders(env);

    const provisioned = await worker.fetch(request("/instances/provision", {
        method: "POST",
        headers: provisionHeaders,
        body: JSON.stringify({ instanceKey, callbackUrl: CALLBACK_B, secret: `${SECRET_B}-dynamic-secret` }),
    }), env);
    assert.equal(provisioned.status, 200);

    const revoked = await worker.fetch(request("/instances/revoke", {
        method: "POST",
        headers: provisionHeaders,
        body: JSON.stringify({ instanceKey }),
    }), env);
    assert.equal(revoked.status, 200);

    const afterRevoke = await worker.fetch(request("/send", {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-gateway-secret": SECRET_A },
        body: JSON.stringify({ instanceKey, chatId: "12345", text: "must remain disabled" }),
    }), env);
    assert.equal(afterRevoke.status, 401);
});

test("verifies a ready global-bot instance control plane without writing and reports pull capability", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
        if (String(input).startsWith("https://api.telegram.org/")) {
            return Response.json({ ok: true, result: { username: "notifmeup_bot" } });
        }
        throw new Error(`unexpected fetch: ${input}`);
    };
    try {
        const response = await worker.fetch(request("/instances/verify", {
            method: "POST",
            headers: { "x-telegram-gateway-provisioning-secret": env.TELEGRAM_GATEWAY_PROVISIONING_SECRET },
        }), env);
        assert.equal(response.status, 200);
        const body = await jsonResponse(response);
        assert.equal(body.ok, true);
        assert.equal(body.service, "telegram-gateway-cloudflare");
        assert.equal(body.botUsername, "notifmeup_bot");
        assert.equal(body.supportsInstances, true);
        assert.equal(body.supportsPullLinks, true);
        assert.deepEqual(body.deliveryModes, ["callback", "pull"]);
        assert.equal(body.instanceRegistryReady, true);
        assert.equal(db.rows("SELECT * FROM telegram_gateway_instances").length, 0);
        assert.equal(db.rows("SELECT * FROM telegram_link_registrations").length, 0);

        const serialized = JSON.stringify(body);
        assert.equal(serialized.includes(env.TELEGRAM_BOT_TOKEN), false);
        assert.equal(serialized.includes(env.TELEGRAM_GATEWAY_PROVISIONING_SECRET), false);
        assert.equal(serialized.includes(env.TELEGRAM_GATEWAY_INSTANCE_ENCRYPTION_KEY), false);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("readiness verification rejects a wrong provisioning secret", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const response = await worker.fetch(request("/instances/verify", {
        method: "POST",
        headers: { "x-telegram-gateway-provisioning-secret": "wrong-provisioning-secret" },
    }), env);
    assert.equal(response.status, 401);
    const body = await jsonResponse(response);
    assert.equal(JSON.stringify(body).includes(env.TELEGRAM_GATEWAY_PROVISIONING_SECRET), false);
});

test("readiness verification fails closed when the instance registry is unavailable", async () => {
    const brokenDb = {
        prepare() {
            return {
                bind() { return this; },
                async first() { throw new Error("no such table: telegram_gateway_instances"); },
                async run() { throw new Error("no such table: telegram_gateway_instances"); },
            };
        },
    };
    const env = environment(brokenDb);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => Response.json({ ok: true, result: { username: "notifmeup_bot" } });
    try {
        const response = await worker.fetch(request("/instances/verify", {
            method: "POST",
            headers: { "x-telegram-gateway-provisioning-secret": env.TELEGRAM_GATEWAY_PROVISIONING_SECRET },
        }), env);
        assert.equal(response.status, 503);
        const body = await jsonResponse(response);
        assert.match(body.reason, /registry/i);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("readiness verification fails closed when instance encryption is unavailable", async () => {
    const db = new FakeD1();
    const env = { ...environment(db), TELEGRAM_GATEWAY_INSTANCE_ENCRYPTION_KEY: "" };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => Response.json({ ok: true, result: { username: "notifmeup_bot" } });
    try {
        const response = await worker.fetch(request("/instances/verify", {
            method: "POST",
            headers: { "x-telegram-gateway-provisioning-secret": env.TELEGRAM_GATEWAY_PROVISIONING_SECRET },
        }), env);
        assert.equal(response.status, 503);
        const body = await jsonResponse(response);
        assert.match(body.reason, /encryption/i);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("readiness verification fails closed when the bot token is invalid", async () => {
    const db = new FakeD1();
    const env = { ...environment(db), TELEGRAM_BOT_TOKEN: "invalid-bot-token" };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => Response.json({ ok: false, description: "Unauthorized" }, { status: 401 });
    try {
        const response = await worker.fetch(request("/instances/verify", {
            method: "POST",
            headers: { "x-telegram-gateway-provisioning-secret": env.TELEGRAM_GATEWAY_PROVISIONING_SECRET },
        }), env);
        assert.equal(response.status, 503);
        const body = await jsonResponse(response);
        assert.equal(JSON.stringify(body).includes(env.TELEGRAM_BOT_TOKEN), false);
        assert.equal(JSON.stringify(body).includes(env.TELEGRAM_GATEWAY_PROVISIONING_SECRET), false);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("provisioning requires a callback URL for callback mode and accepts pull without one", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const headers = provisioningHeaders(env);

    const missingCallback = await worker.fetch(request("/instances/provision", {
        method: "POST",
        headers,
        body: JSON.stringify({ instanceKey: "callback-no-url", secret: "callback-without-url-secret-123456" }),
    }), env);
    assert.equal(missingCallback.status, 400);

    const invalidMode = await worker.fetch(request("/instances/provision", {
        method: "POST",
        headers,
        body: JSON.stringify({ instanceKey: "bad-mode", secret: "bad-mode-secret-1234567890abcdef", deliveryMode: "poll" }),
    }), env);
    assert.equal(invalidMode.status, 400);

    const pull = await provisionPullInstance(db, env, "pull-instance", "pull-instance-secret-1234567890-abcdef");
    assert.equal(pull.status, 200);
    const pullBody = await jsonResponse(pull);
    assert.equal(pullBody.deliveryMode, "pull");
    assert.equal(pullBody.callbackUrl, null);
    assert.deepEqual(db.rows("SELECT callback_url, delivery_mode FROM telegram_gateway_instances WHERE instance_key = ?", "pull-instance"), [
        { callback_url: "", delivery_mode: "pull" },
    ]);

    const link = await worker.fetch(request("/links", {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-gateway-secret": "pull-instance-secret-1234567890-abcdef" },
        body: JSON.stringify({ instanceKey: "pull-instance", token: token("pull-no-callback"), expiresAt: new Date(Date.now() + 300_000).toISOString() }),
    }), env);
    assert.equal(link.status, 200);
    assert.equal(db.rows("SELECT callback_url FROM telegram_link_registrations")[0].callback_url, "");

    const pulled = await worker.fetch(request("/link-completions/pull", {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-gateway-secret": "pull-instance-secret-1234567890-abcdef" },
        body: JSON.stringify({ instanceKey: "pull-instance" }),
    }), env);
    assert.equal(pulled.status, 200);
    assert.deepEqual((await jsonResponse(pulled)).completions, []);
});

test("pull instance persists exactly one completion for a Start and pull/ack are idempotent", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const instanceKey = "pull-instance";
    const instanceSecret = "pull-instance-secret-1234567890-abcdef";
    const linkToken = token("pull-start");
    assert.equal((await provisionPullInstance(db, env, instanceKey, instanceSecret)).status, 200);
    assert.equal((await worker.fetch(request("/links", {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
        body: JSON.stringify({ instanceKey, token: linkToken, expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    }), env)).status, 200);

    const telegramCalls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = telegramStub(telegramCalls);
    const update = {
        update_id: 5001,
        message: {
            chat: { id: 77777, type: "private" },
            text: `/start ${linkToken}`,
            from: { username: "museuser", first_name: "Muse", last_name: "User" },
        },
    };
    const headers = { "content-type": "application/json", "x-telegram-bot-api-secret-token": WEBHOOK_SECRET };
    try {
        const first = await worker.fetch(request("/webhook", { method: "POST", headers, body: JSON.stringify(update) }), env);
        assert.equal(first.status, 200);
        assert.equal(telegramCalls.at(-1).text.includes("berhasil terhubung"), true);
        assert.equal(db.rows("SELECT * FROM telegram_link_completions").length, 1);

        const replay = await worker.fetch(request("/webhook", { method: "POST", headers, body: JSON.stringify(update) }), env);
        assert.deepEqual(await jsonResponse(replay), { ok: true, duplicate: true });
        assert.equal(db.rows("SELECT * FROM telegram_link_completions").length, 1);

        const pull = async () => await jsonResponse(await worker.fetch(request("/link-completions/pull", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
            body: JSON.stringify({ instanceKey }),
        }), env));

        const [completion] = (await pull()).completions;
        assert.equal(completion.linkHash, await cryptoSha256(linkToken));
        assert.equal(completion.chatId, "77777");
        assert.equal(completion.username, "museuser");
        assert.equal(completion.displayName, "Muse User");
        assert.equal(typeof completion.completionId, "string");
        assert.equal(Date.parse(completion.expiresAt) > Date.now(), true);
        assert.equal(db.rows("SELECT token_hash FROM telegram_link_registrations")[0].token_hash.includes(linkToken), false);

        const ackBody = { instanceKey, completionId: completion.completionId };
        const ack = await worker.fetch(request("/link-completions/ack", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
            body: JSON.stringify(ackBody),
        }), env);
        assert.deepEqual(await jsonResponse(ack), { ok: true });

        const repeat = await worker.fetch(request("/link-completions/ack", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
            body: JSON.stringify(ackBody),
        }), env);
        assert.equal(repeat.status, 200);
        assert.deepEqual(await jsonResponse(repeat), { ok: true });

        assert.deepEqual((await pull()).completions, []);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

async function cryptoSha256(value) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

test("pull returns only its own unexpired completions, bounded by limit", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const secretA = "pull-instance-a-secret-1234567890-abcdef";
    const secretB = "pull-instance-b-secret-1234567890-abcdef";
    assert.equal((await provisionPullInstance(db, env, "pull-a", secretA)).status, 200);
    assert.equal((await provisionPullInstance(db, env, "pull-b", secretB)).status, 200);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = telegramStub();
    try {
        const expiresAt = new Date(Date.now() + 600_000).toISOString();
        for (let index = 0; index < 3; index += 1) {
            await worker.fetch(request("/links", {
                method: "POST",
                headers: { "content-type": "application/json", "x-telegram-gateway-secret": secretA },
                body: JSON.stringify({ instanceKey: "pull-a", token: token(`pull-a-${index}`), expiresAt }),
            }), env);
            await worker.fetch(request("/webhook", {
                method: "POST",
                headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
                body: JSON.stringify({ update_id: 6000 + index, message: { chat: { id: 1000 + index, type: "private" }, text: `/start ${token(`pull-a-${index}`)}` } }),
            }), env);
        }
        await worker.fetch(request("/links", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": secretB },
            body: JSON.stringify({ instanceKey: "pull-b", token: token("pull-b-0"), expiresAt }),
        }), env);
        await worker.fetch(request("/webhook", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
            body: JSON.stringify({ update_id: 6100, message: { chat: { id: 2000, type: "private" }, text: `/start ${token("pull-b-0")}` } }),
        }), env);

        const pull = async (instanceKey, secret, limit) => await jsonResponse(await worker.fetch(request("/link-completions/pull", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": secret },
            body: JSON.stringify({ instanceKey, limit }),
        }), env));

        const own = await pull("pull-a", secretA, 10);
        assert.equal(own.completions.length, 3);
        assert.deepEqual(own.completions.map((completion) => completion.chatId).sort(), ["1000", "1001", "1002"]);

        const bounded = await pull("pull-a", secretA, 2);
        assert.equal(bounded.completions.length, 2);

        const oversized = await pull("pull-a", secretA, 500);
        assert.equal(oversized.completions.length, 3);

        const foreign = await pull("pull-b", secretB, 10);
        assert.deepEqual(foreign.completions.map((completion) => completion.chatId), ["2000"]);

        db.database.exec("UPDATE telegram_link_completions SET expires_at = 1 WHERE instance_key = 'pull-a'");
        assert.deepEqual((await pull("pull-a", secretA, 10)).completions, []);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("cross-instance pull and ack are rejected and unknown completions are not disclosed", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const secretA = "pull-instance-a-secret-1234567890-abcdef";
    const secretB = "pull-instance-b-secret-1234567890-abcdef";
    assert.equal((await provisionPullInstance(db, env, "pull-a", secretA)).status, 200);
    assert.equal((await provisionPullInstance(db, env, "pull-b", secretB)).status, 200);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = telegramStub();
    try {
        await worker.fetch(request("/links", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": secretA },
            body: JSON.stringify({ instanceKey: "pull-a", token: token("cross-a"), expiresAt: new Date(Date.now() + 600_000).toISOString() }),
        }), env);
        await worker.fetch(request("/webhook", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
            body: JSON.stringify({ update_id: 7001, message: { chat: { id: 31337, type: "private" }, text: `/start ${token("cross-a")}` } }),
        }), env);

        const [completion] = (await jsonResponse(await worker.fetch(request("/link-completions/pull", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": secretA },
            body: JSON.stringify({ instanceKey: "pull-a" }),
        }), env))).completions;

        const crossPull = await worker.fetch(request("/link-completions/pull", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": secretB },
            body: JSON.stringify({ instanceKey: "pull-a" }),
        }), env);
        assert.equal(crossPull.status, 401);

        const crossAck = await worker.fetch(request("/link-completions/ack", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": secretB },
            body: JSON.stringify({ instanceKey: "pull-b", completionId: completion.completionId }),
        }), env);
        assert.equal(crossAck.status, 404);
        assert.deepEqual(await jsonResponse(crossAck), { error: "Completion not found" });

        const unknownAck = await worker.fetch(request("/link-completions/ack", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": secretB },
            body: JSON.stringify({ instanceKey: "pull-b", completionId: "does-not-exist" }),
        }), env);
        assert.equal(unknownAck.status, 404);

        const stillPending = await jsonResponse(await worker.fetch(request("/link-completions/pull", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": secretA },
            body: JSON.stringify({ instanceKey: "pull-a" }),
        }), env));
        assert.equal(stillPending.completions.length, 1);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("revoking a pull instance rejects link, pull, ack, and send and clears pending state", async () => {
    const db = new FakeD1();
    const env = environment(db);
    const instanceKey = "pull-revoked";
    const instanceSecret = "pull-revoked-secret-1234567890-abcdef";
    assert.equal((await provisionPullInstance(db, env, instanceKey, instanceSecret)).status, 200);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = telegramStub();
    try {
        await worker.fetch(request("/links", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
            body: JSON.stringify({ instanceKey, token: token("revoke-pending"), expiresAt: new Date(Date.now() + 600_000).toISOString() }),
        }), env);
        await worker.fetch(request("/webhook", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
            body: JSON.stringify({ update_id: 8001, message: { chat: { id: 4141, type: "private" }, text: `/start ${token("revoke-pending")}` } }),
        }), env);

        await worker.fetch(request("/links", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
            body: JSON.stringify({ instanceKey, token: token("revoke-unused"), expiresAt: new Date(Date.now() + 600_000).toISOString() }),
        }), env);
        assert.equal(db.rows("SELECT * FROM telegram_link_registrations WHERE used_at IS NULL").length, 1);
        assert.equal(db.rows("SELECT * FROM telegram_link_completions").length, 1);

        const revoked = await worker.fetch(request("/instances/revoke", {
            method: "POST",
            headers: provisioningHeaders(env),
            body: JSON.stringify({ instanceKey }),
        }), env);
        assert.equal(revoked.status, 200);
        assert.equal(db.rows("SELECT * FROM telegram_link_registrations WHERE used_at IS NULL").length, 0);
        assert.equal(db.rows("SELECT * FROM telegram_link_completions").length, 0);

        const link = await worker.fetch(request("/links", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
            body: JSON.stringify({ instanceKey, token: token("revoke-after"), expiresAt: new Date(Date.now() + 600_000).toISOString() }),
        }), env);
        assert.equal(link.status, 401);

        const pull = await worker.fetch(request("/link-completions/pull", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
            body: JSON.stringify({ instanceKey }),
        }), env);
        assert.equal(pull.status, 401);

        const ack = await worker.fetch(request("/link-completions/ack", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
            body: JSON.stringify({ instanceKey, completionId: "any" }),
        }), env);
        assert.equal(ack.status, 401);

        const send = await worker.fetch(request("/send", {
            method: "POST",
            headers: { "content-type": "application/json", "x-telegram-gateway-secret": instanceSecret },
            body: JSON.stringify({ instanceKey, chatId: "4141", text: "hello" }),
        }), env);
        assert.equal(send.status, 401);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("pull migration is additive and preserves legacy callback instance rows and URLs", async () => {
    const database = new DatabaseSync(":memory:");
    for (const file of ["0001_telegram_gateway.sql", "0002_telegram_gateway_instances.sql"]) {
        database.exec(readFileSync(new URL(file, migrationsDir), "utf8"));
    }
    database.prepare(`INSERT INTO telegram_gateway_instances
        (instance_key, callback_url, secret_hash, secret_ciphertext, created_at, updated_at, revoked_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL)`)
        .run("legacy", CALLBACK_A, "legacy-hash", "legacy-ciphertext", 1, 1);

    database.exec(readFileSync(new URL("0003_telegram_gateway_pull.sql", migrationsDir), "utf8"));

    const [row] = database.prepare("SELECT instance_key, callback_url, delivery_mode FROM telegram_gateway_instances").all();
    assert.equal(row.instance_key, "legacy");
    assert.equal(row.callback_url, CALLBACK_A);
    assert.equal(row.delivery_mode, "callback");
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM telegram_link_completions").get().count, 0);
});
