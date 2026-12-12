import assert from "node:assert/strict";
import test from "node:test";
import { checkTelegram, main } from "../../scripts/muse/preflight.ts";

test("existing-bot readiness needs healthy bot, real pull capability and separately verified enrollment", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    const fetchImpl = async (input: string | URL | Request, options?: RequestInit) => {
        assert.equal(options?.redirect, "error");
        assert.ok(options?.signal instanceof AbortSignal);
        calls.push({ url: String(input), method: options?.method });
        return new Response(JSON.stringify({ ok: true, botConfigured: true, supportsPullLinks: true }));
    };
    for (let attempt = 0; attempt < 2; attempt++) {
        const checks = await checkTelegram({ gatewayUrl: "https://gateway.example", fetchImpl: fetchImpl as typeof fetch });
        assert.equal(checks.filter((check) => check.status === "passed").length, 2);
        assert.equal(checks.find((check) => check.name.includes("enrollment"))?.status, "untested");
    }
    assert.deepEqual(calls, [
        { url: "https://gateway.example/health", method: "GET" },
        { url: "https://gateway.example/health", method: "GET" },
    ]);
});

test("legacy, malformed or failed health cannot advertise ready integration", async () => {
    for (const [body, status] of [
        [{ ok: true, botConfigured: true }, 200],
        [{ ok: true, botConfigured: false, supportsPullLinks: true }, 200],
        [{ ok: "true", botConfigured: true, supportsPullLinks: "true" }, 200],
        [{ ok: true, botConfigured: true, supportsPullLinks: true }, 503],
    ] as const) {
        const checks = await checkTelegram({ gatewayUrl: "https://gateway.example", fetchImpl: (async () => new Response(JSON.stringify(body), { status })) as typeof fetch });
        assert.ok(checks.some((check) => check.status === "failed"));
        assert.notEqual(checks.find((check) => check.name.includes("enrollment"))?.status, "passed");
    }
});

test("failed gateway checks redact private errors and unsafe configured URLs never receive a request", async () => {
    let calls = 0;
    const marker = "SYNTHETIC-PRIVATE-CONFIG-DO-NOT-RETURN";
    const fetchImpl = async () => { calls++; throw new Error(marker); };
    const failed = await checkTelegram({ gatewayUrl: "https://gateway.example", fetchImpl: fetchImpl as typeof fetch });
    assert.equal(JSON.stringify(failed).includes(marker), false);
    assert.equal(calls, 1);
    for (const url of ["http://gateway.example", `https://user:${marker}@gateway.example`, `https://gateway.example?key=${marker}`]) {
        const checks = await checkTelegram({ gatewayUrl: url, fetchImpl: fetchImpl as typeof fetch });
        assert.ok(checks.some((check) => check.status === "failed"));
        assert.equal(JSON.stringify(checks).includes(marker), false);
    }
    assert.equal(calls, 1);
});

test("missing configured gateway has no network or enrollment mutation", async () => {
    const previous = process.env.TELEGRAM_GATEWAY_URL;
    delete process.env.TELEGRAM_GATEWAY_URL;
    try {
        const checks = await checkTelegram({ gatewayUrl: "", fetchImpl: (async () => { throw new Error("unexpected request"); }) as typeof fetch });
        assert.equal(checks[0].status, "untested");
        const output: string[] = [];
        const log = console.log;
        console.log = (value: unknown) => { output.push(String(value)); };
        try {
            assert.equal(await main(["--check", "telegram", "--json"]), 2);
            assert.equal(JSON.parse(output[0]).exitCode, 2);
        } finally { console.log = log; }
    } finally {
        if (previous === undefined) delete process.env.TELEGRAM_GATEWAY_URL;
        else process.env.TELEGRAM_GATEWAY_URL = previous;
    }
});
