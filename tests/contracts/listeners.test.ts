import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, lstat, mkdtemp, readdir, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { createServer, request, type RequestOptions } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import Fastify from "fastify";
import { createMuseAuth } from "../../apps/api/src/auth.ts";
import { listenApi } from "../../apps/api/src/listeners.ts";
import { signContextToken } from "../../apps/muse-space/bridge.ts";

const secret = "synthetic-listener-secret-32-characters";
async function fixture(t: TestContext) {
    const directory = await mkdtemp(join(tmpdir(), "yl-"));
    const app = Fastify();
    app.get("/health", async () => ({ database: "reachable", redis: true, worker: true }));
    app.addHook("preHandler", async (req, reply) => {
        if (req.routeOptions.url !== "/health") return auth(req, reply);
    });
    const auth = createMuseAuth({ secret });
    app.post("/echo", async req => ({ ownerId: req.museOwnerId, body: req.body }));
    t.after(async () => {
        await app.close();
        await rm(directory, { recursive: true, force: true });
    });
    return { app, directory, socketPath: join(directory, "api.sock") };
}
function send(options: RequestOptions, body?: unknown): Promise<{ status: number; body: any }> {
    return new Promise((resolve, reject) => {
        const req = request({ ...options, agent: false, headers: { "content-type": "application/json", ...options.headers } }, res => {
            let data = "";
            res.setEncoding("utf8");
            res.on("data", chunk => { data += chunk; });
            res.on("end", () => {
                try { resolve({ status: res.statusCode!, body: JSON.parse(data) }); }
                catch (error) { reject(error); }
            });
            res.on("error", reject);
        });
        req.setTimeout(2000, () => req.destroy(new Error("Synthetic request timed out")));
        req.on("error", reject);
        req.end(body === undefined ? undefined : JSON.stringify(body));
    });
}
function tcp(app: ReturnType<typeof Fastify>): { host: string; port: number } {
    const address = app.server.address();
    assert.ok(address && typeof address !== "string");
    return { host: "127.0.0.1", port: address.port };
}

// The child is killed without close(), leaving a real service-owned stale socket.
async function staleSocket(path: string): Promise<void> {
    const child = spawn(process.execPath, ["--input-type=module", "-e",
        'import {createServer} from "node:net"; createServer().listen(process.argv[1],()=>process.stdout.write("ready\\n"));', path],
    { stdio: ["ignore", "pipe", "pipe"] });
    try {
        await once(child.stdout, "data");
    } finally {
        child.kill("SIGKILL");
        await once(child, "exit");
    }
}

test("TCP and Unix serve health/auth/body through one Fastify lifecycle and shared nonce cache", async t => {
    const { app, directory, socketPath } = await fixture(t);
    let closes = 0;
    app.addHook("onClose", async () => { closes++; });
    const listeners = await listenApi(app, { port: 0, socketPath, socketGid: process.getgid!() });
    const address = tcp(app);
    for (const transport of [address, { socketPath }]) {
        assert.deepEqual((await send({ ...transport, path: "/health" })).body, { database: "reachable", redis: true, worker: true });
        assert.equal((await send({ ...transport, path: "/echo", method: "POST" }, {})).status, 401);
    }
    for (const [first, second] of [[address, { socketPath }], [{ socketPath }, address]]) {
        const headers = { "x-muse-context": signContextToken({ secret, ownerId: "synthetic-owner" }) };
        const accepted = await send({ ...first, path: "/echo", method: "POST", headers }, { message: "synthetic" });
        assert.equal(accepted.status, 200);
        assert.deepEqual(accepted.body, { ownerId: "synthetic-owner", body: { message: "synthetic" } });
        assert.equal((await send({ ...second, path: "/echo", method: "POST", headers }, {})).status, 401);
    }
    const mismatch = await send({ socketPath, path: "/echo", method: "POST", headers: {
        "x-muse-context": signContextToken({ secret, ownerId: "synthetic-owner" }),
    } }, { ownerId: "another-owner" });
    assert.equal(mismatch.status, 403);
    const stat = await lstat(socketPath);
    assert.equal(stat.mode & 0o777, 0o660);
    assert.equal(stat.uid, process.getuid!());
    assert.equal(stat.gid, process.getgid!());
    await Promise.all([listeners.close(), listeners.close()]);
    assert.equal(closes, 1);
    await assert.rejects(lstat(socketPath), { code: "ENOENT" });
    assert.deepEqual(await readdir(directory), []);
    await assert.rejects(send({ ...address, path: "/health" }));
    await assert.rejects(send({ socketPath, path: "/health" }));
    const restarted = Fastify();
    t.after(() => restarted.close());
    restarted.get("/health", async () => ({ ok: true }));
    await listenApi(restarted, { port: address.port, socketPath });
    assert.equal((await send({ socketPath, path: "/health" })).status, 200);
    await restarted.close();
    assert.deepEqual(await readdir(directory), []);
});

test("an owned stale socket is reclaimed", async t => {
    const { app, socketPath } = await fixture(t);
    await staleSocket(socketPath);
    assert.equal((await lstat(socketPath)).isSocket(), true);
    await listenApi(app, { port: 0, socketPath });
    assert.equal((await send({ socketPath, path: "/health" })).status, 200);
});

test("a live socket is rejected and remains reachable", async t => {
    const { app, socketPath } = await fixture(t);
    const existing = createServer((_req, res) => res.end('{"existing":true}'));
    await new Promise<void>(resolve => existing.listen(socketPath, resolve));
    t.after(() => new Promise<void>(resolve => existing.close(() => resolve())));
    const identity = await lstat(socketPath);
    await assert.rejects(listenApi(app, { port: 0, socketPath }), /already live/);
    assert.equal((await lstat(socketPath)).ino, identity.ino);
    assert.equal((await send({ socketPath, path: "/health" })).body.existing, true);
    assert.equal(app.server.listening, false);
});

for (const kind of ["file", "symlink"]) {
    test(`existing ${kind} is rejected without deletion`, async t => {
        const { app, directory, socketPath } = await fixture(t);
        const target = join(directory, "target");
        await writeFile(target, "synthetic");
        if (kind === "symlink") await symlink(target, socketPath);
        else await writeFile(socketPath, "synthetic");
        await assert.rejects(listenApi(app, { port: 0, socketPath }), /service UID/);
        assert.equal(await readFile(socketPath, "utf8"), "synthetic");
    });
}

test("unsafe parent, relative socket, public hosts and invalid GIDs are rejected", async t => {
    for (const options of [
        { host: "0.0.0.0" }, { host: "192.0.2.1" }, { host: "localhost" },
        { socketPath: "relative.sock" }, { socketGid: -1 }, { socketGid: NaN },
    ]) {
        const app = Fastify();
        await assert.rejects(listenApi(app, { port: 0, ...options }));
        assert.equal(app.server.listening, false);
    }
    const { app, directory, socketPath } = await fixture(t);
    await chmod(directory, 0o777);
    await assert.rejects(listenApi(app, { port: 0, socketPath }), /unsafe/);
});

test("Unix startup failure closes TCP and leaves no private socket directory", async t => {
    const { app, directory, socketPath } = await fixture(t);
    // Race a replacement in after validation/TCP listen, before publication.
    app.addHook("onListen", async () => { await writeFile(socketPath, "replacement"); });
    await assert.rejects(listenApi(app, { port: 0, socketPath }));
    assert.equal(app.server.listening, false);
    assert.deepEqual(await readdir(directory), ["api.sock"]);
    assert.equal(await readFile(socketPath, "utf8"), "replacement");
});

test("TCP collision leaves the existing service intact and starts no Unix listener", async t => {
    const { app, directory, socketPath } = await fixture(t);
    const other = Fastify();
    other.get("/health", async () => ({ existing: true }));
    await other.listen({ host: "127.0.0.1", port: 0 });
    t.after(() => other.close());
    const address = tcp(other);
    await assert.rejects(listenApi(app, { port: address.port as number, socketPath }), { code: "EADDRINUSE" });
    assert.equal((await send({ ...address, path: "/health" })).body.existing, true);
    assert.deepEqual(await readdir(directory), []);
});

test("shutdown preserves a replacement at the configured socket path", async t => {
    const { app, directory, socketPath } = await fixture(t);
    await listenApi(app, { port: 0, socketPath });
    await unlink(socketPath);
    await writeFile(socketPath, "replacement");
    await app.close();
    assert.equal(await readFile(socketPath, "utf8"), "replacement");
    assert.deepEqual(await readdir(directory), ["api.sock"]);
});

test("a listener runtime error closes both transports", async t => {
    const { app, socketPath } = await fixture(t);
    const closed = new Promise<void>(resolve => app.addHook("onClose", async () => { resolve(); }));
    let failures = 0;
    await listenApi(app, { port: 0, socketPath, onError: () => { failures++; } });
    app.server.emit("error", new Error("synthetic listener failure"));
    await closed;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(failures, 1);
    assert.equal(app.server.listening, false);
    await assert.rejects(lstat(socketPath), { code: "ENOENT" });
});

test("an existing directory alias reaches the same socket without changing parent permissions", async t => {
    const { app, directory, socketPath } = await fixture(t);
    const alias = `${directory}-alias`;
    await symlink(directory, alias);
    t.after(() => unlink(alias));
    const before = await lstat(directory);
    await listenApi(app, { port: 0, socketPath: join(alias, "api.sock") });
    assert.equal((await send({ socketPath, path: "/health" })).status, 200);
    assert.equal((await send({ socketPath: join(alias, "api.sock"), path: "/health" })).status, 200);
    const after = await lstat(directory);
    assert.equal(after.mode, before.mode);
    assert.equal(after.uid, before.uid);
    assert.equal(after.gid, before.gid);
});

test("shutdown closes unfinished HTTP requests on both listeners", async t => {
    const { app, socketPath } = await fixture(t);
    const received: Array<() => void> = [];
    app.get("/pending", async () => {
        received.shift()!();
        return new Promise(() => {});
    });
    const listeners = await listenApi(app, { port: 0, socketPath });
    const requests: Promise<unknown>[] = [];
    for (const transport of [tcp(app), { socketPath }]) {
        const seen = new Promise<void>(resolve => received.push(resolve));
        requests.push(send({ ...transport, path: "/pending", headers: {
            "x-muse-context": signContextToken({ secret, ownerId: "synthetic-owner" }),
        } }).catch(error => error));
        await seen;
    }
    await listeners.close();
    await Promise.all(requests);
    assert.equal(app.server.listening, false);
    await assert.rejects(lstat(socketPath), { code: "ENOENT" });
});

test('explicit Muse executor socket mode retains signed owner authorization', async t => {
    const {app,socketPath}=await fixture(t);
    await listenApi(app,{port:0,socketPath,socketMode:0o666});
    assert.equal((await lstat(socketPath)).mode & 0o777,0o666);
    assert.equal((await send({socketPath,path:'/echo',method:'POST'},{})).status,401);
    const mismatch=await send({socketPath,path:'/echo',method:'POST',headers:{
        'x-muse-context':signContextToken({secret,ownerId:'synthetic-owner'}),
    }},{ownerId:'foreign-owner'});
    assert.equal(mismatch.status,403);
    for(const socketMode of [0o600,0o777,NaN]){
        const other=Fastify();
        await assert.rejects(listenApi(other,{port:0,socketMode}),/Invalid API socket mode/);
    }
});
