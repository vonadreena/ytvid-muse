import assert from "node:assert/strict";
import test from "node:test";
import { ProviderTransportError, toProviderTransportError } from "../../packages/shared/src/transport.ts";

test("provider statuses map to actionable transport errors", () => {
    assert.equal(toProviderTransportError(401, "expired").code, "UNAUTHORIZED");
    assert.equal(toProviderTransportError(403, "denied").code, "FORBIDDEN");
    assert.equal(toProviderTransportError(404, "gone").code, "NOT_FOUND");
    assert.equal(toProviderTransportError(500, "boom").code, "PROVIDER_ERROR");
    const error = toProviderTransportError(401, "expired");
    assert.equal(error instanceof ProviderTransportError, true);
    assert.equal(error.status, 401);
});

test("Muse transport obtains a surrogate per request and only for allowed HTTPS Google hosts", async () => {
    const { createMuseTransport } = await import("../../apps/worker/src/providers/muse-transport.ts");
    const authorized: string[] = [];
    const requests: string[] = [];
    const transport = createMuseTransport({
        connectionRef: "conn-1",
        credentials: {
            async authorize(input: { connectionRef: string; url: string }) {
                authorized.push(`${input.connectionRef}:${new URL(input.url).hostname}`);
                return { header: "authorization", value: `Bearer surrogate-${authorized.length}` };
            },
        },
        fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
            requests.push(`${new URL(String(input)).hostname}${new URL(String(input)).pathname}`);
            const headers = new Headers(init?.headers);
            assert.equal(headers.get("authorization"), `Bearer surrogate-${authorized.length}`);
            assert.equal(init?.redirect, "error");
            return new Response(JSON.stringify({ id: "file-1" }), { status: 200, headers: { "content-type": "application/json" } });
        }) as typeof fetch,
    });
    const response = await transport.request({ method: "GET", url: "https://www.googleapis.com/drive/v3/files/file-1" });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { id: "file-1" });
    assert.equal(authorized[0], "conn-1:www.googleapis.com");
    await assert.rejects(() => transport.request({ method: "GET", url: "https://evil.example/drive" }), /not allowed/);
    await assert.rejects(() => transport.request({ method: "GET", url: "http://www.googleapis.com/drive" }), /not allowed/);
    assert.equal(requests.length, 1);
});

test("Muse transport maps provider failures and bounds media reads", async () => {
    const { createMuseTransport } = await import("../../apps/worker/src/providers/muse-transport.ts");
    const transport = createMuseTransport({
        connectionRef: "conn-1",
        credentials: { async authorize() { return { header: "authorization", value: "Bearer x" }; } },
        maxStreamBytes: 4,
        fetchImpl: (async () => new Response(JSON.stringify({ error: { code: 401 } }), { status: 401, headers: { "content-type": "application/json" } })) as typeof fetch,
    });
    await assert.rejects(() => transport.request({ method: "GET", url: "https://www.googleapis.com/drive/v3/files/x" }), (error: unknown) => {
        return error instanceof ProviderTransportError && error.code === "UNAUTHORIZED";
    });
    await assert.rejects(() => transport.openByteStream({ fileId: "x", offset: 0, length: 5 }), /exceeds/);
});
