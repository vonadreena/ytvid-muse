import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const script = new URL("../../scripts/muse/detect-health.sh", import.meta.url).pathname;
const good = { service: "ytvid-muse-api", ok: true, database: "reachable", redis: true, worker: true };

async function invoke(root: string, port: string, socket: string) {
    return new Promise<{ code: number | null; body: { status: string } }>((resolve, reject) => {
        const child = spawn("bash", [script, root, port, socket], { timeout: 10_000 });
        let output = "";
        child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
        child.once("error", reject);
        child.once("exit", code => {
            try { resolve({ code, body: JSON.parse(output) }); } catch (error) { reject(error); }
        });
    });
}

async function close(server: Server) {
    if (!server.listening) return;
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

test("detector requires both transports and every component, rather than HTTP success alone", async t => {
    const root = await mkdtemp(join(tmpdir(), "ytvid-detector-"));
    const socket = join(root, "a.sock");
    let tcpValue: unknown = good;
    let unixValue: unknown = good;
    const tcp = createServer((_req, res) => { res.end(JSON.stringify(tcpValue)); });
    const unix = createServer((_req, res) => { res.end(JSON.stringify(unixValue)); });
    t.after(async () => { await close(tcp); await close(unix); await rm(root, { recursive: true, force: true }); });
    await new Promise<void>(resolve => tcp.listen(0, "127.0.0.1", resolve));
    await new Promise<void>(resolve => unix.listen(socket, resolve));
    const address = tcp.address();
    assert.ok(address && typeof address !== "string");
    const port = String(address.port);
    assert.deepEqual(await invoke(root, port, socket), { code: 0, body: { status: "healthy" } });
    tcpValue = { ...good, worker: false };
    assert.equal((await invoke(root, port, socket)).body.status, "unhealthy");
    tcpValue = good;
    unixValue = { ...good, redis: false };
    assert.equal((await invoke(root, port, socket)).code, 1);
    unixValue = { ...good, service: "another-api" };
    assert.equal((await invoke(root, port, socket)).code, 1);
    unixValue = "malformed health shape";
    assert.equal((await invoke(root, port, socket)).code, 1);
    await close(unix);
    assert.equal((await invoke(root, port, socket)).code, 1);
});

test("intentional stop suppresses recovery without connecting or reading credentials", async t => {
    const root = await mkdtemp(join(tmpdir(), "ytvid-detector-stop-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, "bootstrap"));
    await writeFile(join(root, "bootstrap", "STOPPED"), "");
    assert.deepEqual(await invoke(root, "1", join(root, "absent.sock")), { code: 0, body: { status: "stopped" } });
});

test("detector rejects invalid arguments without arbitrary destinations", async () => {
    assert.equal((await invoke("/tmp/test", "65536", "/tmp/test/a.sock")).code, 1);
    assert.equal((await invoke("relative", "4321", "/tmp/a.sock")).code, 1);
    assert.equal((await invoke("/tmp/test", "4321", "relative.sock")).code, 1);
});
