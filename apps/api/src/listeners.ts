import { chmod, chown, link, lstat, mkdtemp, realpath, rmdir, unlink } from "node:fs/promises";
import type { Stats } from "node:fs";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import type { FastifyInstance } from "fastify";

export interface ListenerOptions {
    host?: string;
    port?: number;
    /** Exact, pre-provisioned absolute path; no parent permissions are changed. */
    socketPath?: string;
    socketGid?: number;
    /** Socket file mode. Default 0o660; the Muse Space executor's gid mapping
     *  can require 0o666 even with socketGid set (observed in the guest).
     *  Route access still requires the signed context token. */
    socketMode?: number;
    /** Called after a runtime listener failure has closed both transports. */
    onError?: () => void;
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const sameSocket = (a: Stats, b: Stats) => b.isSocket() && a.uid === b.uid && a.dev === b.dev && a.ino === b.ino;

async function removeOwnedSocket(path: string, identity: Stats, uid: number): Promise<void> {
    try {
        const current = await lstat(path);
        if (current.uid === uid && sameSocket(identity, current)) await unlink(path);
    } catch (error) {
        if (!missing(error)) throw error;
    }
}

/** Only ECONNREFUSED establishes a stale socket; permissions/timeouts fail closed. */
async function assertStale(path: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        const socket = connect(path);
        const finish = (error?: Error) => {
            socket.destroy();
            if (error) reject(error);
            else resolve();
        };
        socket.once("connect", () => finish(new Error("Configured API socket is already live")));
        socket.once("error", (error: NodeJS.ErrnoException) => {
            finish(error.code === "ECONNREFUSED" ? undefined : new Error("Cannot verify stale API socket"));
        });
        socket.setTimeout(750, () => finish(new Error("API socket probe timed out")));
    });
}

async function prepareSocket(path: string, uid: number): Promise<{ parent: string; path: string }> {
    if (!isAbsolute(path) || normalize(path) !== path || path.includes("\0")) {
        throw new Error("API socket requires a normalized absolute path");
    }
    if (Buffer.byteLength(path) > (process.platform === "darwin" ? 103 : 107)) {
        throw new Error("API socket path exceeds the Unix socket path limit");
    }
    // Resolve existing directory aliases, but never follow a socket symlink.
    const parent = await realpath(dirname(path));
    path = join(parent, basename(path));
    if (Buffer.byteLength(path) > (process.platform === "darwin" ? 103 : 107)) {
        throw new Error("Resolved API socket path exceeds the Unix socket path limit");
    }
    for (let directory = parent; ; directory = dirname(directory)) {
        const stat = await lstat(directory);
        const trustedOwner = stat.uid === uid || stat.uid === 0;
        const stickyRoot = stat.uid === 0 && (stat.mode & 0o1000) !== 0;
        if (!stat.isDirectory() || !trustedOwner || ((stat.mode & 0o022) !== 0 && !stickyRoot)) {
            throw new Error("API socket parent is unsafe or not service/root owned");
        }
        if (dirname(directory) === directory) break;
    }
    try {
        const existing = await lstat(path);
        if (!existing.isSocket() || existing.uid !== uid) {
            throw new Error("Existing API socket must be a socket owned by the service UID");
        }
        await assertStale(path);
        const current = await lstat(path);
        if (!sameSocket(existing, current)) throw new Error("API socket identity changed during stale probe");
        await removeOwnedSocket(path, existing, uid);
    } catch (error) {
        if (!missing(error)) throw error;
    }
    return { parent, path };
}

async function closeHttp(server: Server): Promise<void> {
    if (!server.listening) return;
    const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    // Bound shutdown even with idle/unfinished bridge requests.
    server.closeAllConnections();
    await closed;
}

/** One Fastify lifecycle and auth cache, served on loopback and optionally Unix. */
export async function listenApi(app: FastifyInstance, options: ListenerOptions = {}): Promise<{ close(): Promise<void> }> {
    let unix: Server | undefined;
    let privateDirectory: string | undefined;
    let identity: Stats | undefined;
    let socketPath: string | undefined;
    let uid: number | undefined;
    let closing: Promise<void> | undefined;
    const closeUnix = async () => {
        try {
            if (unix) await closeHttp(unix);
        } finally {
            try {
                if (socketPath && identity && uid !== undefined) {
                    await removeOwnedSocket(socketPath, identity, uid);
                }
            } finally {
                if (privateDirectory) await rmdir(privateDirectory);
            }
        }
    };
    // preClose also covers callers using app.close() directly.
    app.addHook("preClose", async () => {
        app.server.closeAllConnections();
        try { await closeUnix(); }
        catch (error) {
            // Filesystem cleanup failure must not leave TCP alive either.
            await closeHttp(app.server);
            throw error;
        }
    });
    const close = () => closing ??= app.close();
    const listenerFailed = () => {
        void close().then(() => options.onError?.(), () => {
            process.exitCode = 1;
            options.onError?.();
        });
    };
    try {
        const host = options.host ?? "127.0.0.1";
        const port = options.port ?? 4321;
        if (host !== "127.0.0.1" && host !== "::1") throw new Error("API host must be loopback (127.0.0.1 or ::1)");
        if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid API port");
        if (options.socketGid !== undefined && (!Number.isSafeInteger(options.socketGid) || options.socketGid < 0 || options.socketGid >= 0xffffffff)) {
            throw new Error("Invalid API socket GID");
        }
        if (options.socketMode !== undefined && options.socketMode !== 0o660 && options.socketMode !== 0o666) {
            throw new Error("Invalid API socket mode");
        }
        let parent: string | undefined;
        if (options.socketPath) {
            uid = process.getuid?.();
            if (uid === undefined) throw new Error("API Unix socket requires a service UID");
            const prepared = await prepareSocket(options.socketPath, uid);
            parent = prepared.parent;
            socketPath = prepared.path;
        }
        await app.listen({ host, port });
        if (socketPath && parent && uid !== undefined) {
            // Node unconditionally unlinks its bound path on close. Bind privately
            // and publish a hard link so replacement of the public path is safe.
            privateDirectory = await mkdtemp(join(parent, ".yt-"));
            await chmod(privateDirectory, 0o700);
            const boundPath = join(privateDirectory, "s");
            if (Buffer.byteLength(boundPath) > (process.platform === "darwin" ? 103 : 107)) {
                throw new Error("Private API socket path exceeds the Unix socket path limit");
            }
            unix = createServer((request, response) => { app.server.emit("request", request, response); });
            await new Promise<void>((resolve, reject) => {
                unix!.once("error", reject);
                unix!.listen(boundPath, () => {
                    unix!.removeListener("error", reject);
                    resolve();
                });
            });
            identity = await lstat(boundPath);
            if (!identity.isSocket() || identity.uid !== uid) throw new Error("API socket is not service owned");
            if (options.socketGid !== undefined) await chown(boundPath, uid, options.socketGid);
            await chmod(boundPath, options.socketMode ?? 0o660);
            await link(boundPath, socketPath);
            unix.on("error", listenerFailed);
        }
        app.server.on("error", listenerFailed);
        return { close };
    } catch (error) {
        await close();
        throw error;
    }
}
