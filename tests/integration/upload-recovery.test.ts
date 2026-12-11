import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ProviderRequest, ProviderResponse, ProviderTransport } from "@ytvid-muse/shared";
import {
    UPLOAD_CHUNK_BYTES,
    UploadError,
    buildVideoRequestBody,
    fileFingerprint,
    readFileRange,
    uploadVideo,
    type UploadCheckpointState,
    type UploadMetadata,
} from "../../apps/worker/src/youtube/uploader.ts";
import {
    decryptResumableSessionUrl,
    encryptResumableSessionUrl,
} from "../../apps/worker/src/youtube/resumable-session.ts";
import { createTestDatabase } from "../../packages/shared/src/db/testing.ts";
import { pgliteAdapter } from "../../packages/shared/src/db/client.ts";
import {
    loadCheckpoint,
    saveCheckpoint,
    updateOccurrenceStatus,
} from "../../apps/worker/src/youtube/upload-checkpoint.ts";

process.env.TOKENS_MASTER_KEY = "ab".repeat(32);
const SESSION_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=session-1";
const INIT_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet&part=status";

function metadata(overrides: Partial<UploadMetadata> = {}): UploadMetadata {
    return {
        title: "Valid title",
        description: "Valid description",
        tags: ["alpha", "beta"],
        privacyStatus: "private",
        ...overrides,
    };
}

async function makeFile(t: { after(fn: () => Promise<void>): void }, bytes: Uint8Array): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "muse-upload-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const path = join(root, "video.mp4");
    await writeFile(path, bytes);
    return path;
}

function isQuery(request: ProviderRequest): boolean {
    return request.method === "PUT" && request.headers?.["Content-Range"]?.startsWith("bytes */") === true;
}

interface ScriptedTransportOptions {
    onChunk: (request: ProviderRequest, index: number) => ProviderResponse | Error;
    onQuery: (request: ProviderRequest, index: number) => ProviderResponse;
    onInit?: (request: ProviderRequest) => ProviderResponse;
}

function scriptedTransport(options: ScriptedTransportOptions) {
    const requests: ProviderRequest[] = [];
    let initCount = 0;
    let queryCount = 0;
    let chunkCount = 0;
    const transport: ProviderTransport = {
        connectionRef: "conn",
        async request(request) {
            requests.push(request);
            if (request.method === "POST" && request.url === INIT_URL) {
                initCount += 1;
                return options.onInit?.(request) ?? { status: 200, headers: { location: SESSION_URL }, body: {} };
            }
            if (isQuery(request)) {
                return options.onQuery(request, queryCount++);
            }
            if (request.method === "PUT" && request.url === SESSION_URL) {
                const outcome = options.onChunk(request, chunkCount++);
                if (outcome instanceof Error) throw outcome;
                return outcome;
            }
            if (request.method === "PUT") {
                const outcome = options.onChunk(request, chunkCount++);
                if (outcome instanceof Error) throw outcome;
                return outcome;
            }
            throw new Error(`unexpected request ${request.method} ${request.url}`);
        },
        async openByteStream() {
            throw new Error("not used");
        },
    };
    return {
        transport,
        requests,
        initCount: () => initCount,
        queryCount: () => queryCount,
        chunkCount: () => chunkCount,
    };
}

function complete(id: string): ProviderResponse {
    return { status: 200, headers: { "content-type": "application/json" }, body: { id } };
}

function incomplete(lastByte: number): ProviderResponse {
    return { status: 308, headers: { range: `bytes=0-${lastByte}` }, body: {} };
}

test("chunk progress of 308 then 200 completes without a second session init", async (t) => {
    const file = await makeFile(t, Buffer.alloc(64, 1));
    const saved: UploadCheckpointState[] = [];
    const script = scriptedTransport({
        onChunk: (_request, index) => (index === 0 ? incomplete(9) : complete("vid-1")),
        onQuery: () => incomplete(0),
    });
    const result = await uploadVideo(script.transport, {
        occurrenceId: "occ",
        videoPath: file,
        metadata: metadata(),
        saveCheckpoint: (state) => {
            saved.push(state);
        },
        sleep: async () => {},
    });
    assert.equal(result.videoId, "vid-1");
    assert.equal(script.initCount(), 1);
    assert.equal(script.chunkCount(), 2);
    assert.deepEqual(saved.map((state) => state.confirmedOffset), [0, 10]);
    assert.equal(decryptResumableSessionUrl(saved[0].encryptedSessionUrl), SESSION_URL);
    assert.equal(saved[0].fileSizeBytes, 64);
    const chunkRanges = script.requests
        .filter((request) => request.method === "PUT" && /^bytes \d+-\d+\//.test(request.headers?.["Content-Range"] ?? ""))
        .map((request) => request.headers?.["Content-Range"]);
    assert.deepEqual(chunkRanges, ["bytes 0-63/64", "bytes 10-63/64"]);
});

test("a lost chunk response fails closed and the persisted session resumes without re-init", async (t) => {
    const file = await makeFile(t, Buffer.alloc(64, 2));
    const saved: UploadCheckpointState[] = [];
    const lost = scriptedTransport({
        onChunk: () => new Error("socket hang up"),
        onQuery: () => incomplete(49),
    });
    await assert.rejects(
        uploadVideo(lost.transport, {
            occurrenceId: "occ",
            videoPath: file,
            metadata: metadata(),
            saveCheckpoint: (state) => {
            saved.push(state);
        },
            sleep: async () => {},
            maxChunkRetries: 0,
        }),
        (error: unknown) => error instanceof UploadError && error.code === "UPLOAD_OUTCOME_UNKNOWN",
    );
    assert.equal(saved.length, 1, "the init checkpoint must be durable before media starts");

    // Simulate a fresh worker: persisted checkpoint from the same DB row.
    const resumed = scriptedTransport({
        onChunk: () => complete("vid-resumed"),
        onQuery: () => incomplete(0),
    });
    const result = await uploadVideo(resumed.transport, {
        occurrenceId: "occ",
        videoPath: file,
        metadata: metadata(),
        checkpoint: saved[0],
        sleep: async () => {},
    });
    assert.equal(result.videoId, "vid-resumed");
    assert.equal(resumed.initCount(), 0, "resume must reuse the persisted session");
    assert.equal(lost.initCount() + resumed.initCount(), 1);
    assert.equal(decryptResumableSessionUrl(saved[0].encryptedSessionUrl), SESSION_URL);
});

test("a provider that already completed the session returns its id without a new session", async (t) => {
    const file = await makeFile(t, Buffer.alloc(32, 3));
    const checkpoint: UploadCheckpointState = {
        encryptedSessionUrl: encryptResumableSessionUrl(SESSION_URL),
        fileSizeBytes: 32,
        confirmedOffset: 0,
        fileFingerprint: await fileFingerprint(file, 32),
        metadataFingerprint: "placeholder",
    };
    // Build the exact immutable body fingerprint the uploader will compute.
    const body = buildVideoRequestBody(metadata(), new Date("2030-01-01T00:00:00.000Z"));
    checkpoint.metadataFingerprint = createHash("sha256").update(JSON.stringify(body)).digest("hex");

    const script = scriptedTransport({
        onChunk: () => complete("never"),
        onQuery: () => complete("vid-already"),
        onInit: () => complete("never"),
    });
    const result = await uploadVideo(script.transport, {
        occurrenceId: "occ",
        videoPath: file,
        metadata: metadata(),
        checkpoint,
        now: () => new Date("2030-01-01T00:00:00.000Z"),
    });
    assert.equal(result.videoId, "vid-already");
    assert.equal(script.initCount(), 0);
    assert.equal(script.chunkCount(), 0);
});

test("changed file bytes refuse to resume a durable session", async (t) => {
    const file = await makeFile(t, Buffer.alloc(64, 4));
    const saved: UploadCheckpointState[] = [];
    const first = scriptedTransport({
        onChunk: () => new Error("socket hang up"),
        onQuery: () => incomplete(0),
    });
    await assert.rejects(
        uploadVideo(first.transport, {
            occurrenceId: "occ",
            videoPath: file,
            metadata: metadata(),
            saveCheckpoint: (state) => {
            saved.push(state);
        },
            sleep: async () => {},
            maxChunkRetries: 0,
        }),
        (error: unknown) => error instanceof UploadError && error.code === "UPLOAD_OUTCOME_UNKNOWN",
    );

    await writeFile(file, Buffer.alloc(64, 9));
    const second = scriptedTransport({ onChunk: () => complete("x"), onQuery: () => incomplete(0) });
    await assert.rejects(
        uploadVideo(second.transport, {
            occurrenceId: "occ",
            videoPath: file,
            metadata: metadata(),
            checkpoint: saved[0],
        }),
        (error: unknown) => error instanceof UploadError && error.code === "UPLOAD_OUTCOME_UNKNOWN",
    );
    assert.equal(second.requests.length, 0, "no provider request may run on a fingerprint mismatch");
});

test("changed metadata refuses to resume a durable session", async (t) => {
    const file = await makeFile(t, Buffer.alloc(64, 5));
    const saved: UploadCheckpointState[] = [];
    const first = scriptedTransport({
        onChunk: () => new Error("socket hang up"),
        onQuery: () => incomplete(0),
    });
    await assert.rejects(
        uploadVideo(first.transport, {
            occurrenceId: "occ",
            videoPath: file,
            metadata: metadata(),
            saveCheckpoint: (state) => {
            saved.push(state);
        },
            sleep: async () => {},
            maxChunkRetries: 0,
        }),
        (error: unknown) => error instanceof UploadError && error.code === "UPLOAD_OUTCOME_UNKNOWN",
    );

    const second = scriptedTransport({ onChunk: () => complete("x"), onQuery: () => incomplete(0) });
    await assert.rejects(
        uploadVideo(second.transport, {
            occurrenceId: "occ",
            videoPath: file,
            metadata: metadata({ title: "Different title" }),
            checkpoint: saved[0],
        }),
        (error: unknown) => error instanceof UploadError && error.code === "UPLOAD_OUTCOME_UNKNOWN",
    );
    assert.equal(second.requests.length, 0);
});

test("a permanent 4xx surfaces the provider failure", async (t) => {
    const file = await makeFile(t, Buffer.alloc(16, 6));
    const script = scriptedTransport({
        onChunk: () => ({ status: 400, headers: {}, body: { error: { message: "bad request" } } }),
        onQuery: () => incomplete(0),
    });
    await assert.rejects(
        uploadVideo(script.transport, {
            occurrenceId: "occ",
            videoPath: file,
            metadata: metadata(),
            sleep: async () => {},
        }),
        (error: unknown) => error instanceof UploadError && error.code === "UPLOAD_REJECTED" && error.message.includes("400"),
    );
});

test("timeout mid-chunk re-queries the confirmed offset and resumes from it", async (t) => {
    const file = await makeFile(t, Buffer.alloc(100, 7));
    const script = scriptedTransport({
        onChunk: (_request, index) => {
            if (index === 0) return new Error("ETIMEDOUT");
            return complete("vid-timeout");
        },
        onQuery: () => incomplete(49),
    });
    const result = await uploadVideo(script.transport, {
        occurrenceId: "occ",
        videoPath: file,
        metadata: metadata(),
        sleep: async () => {},
    });
    assert.equal(result.videoId, "vid-timeout");
    assert.equal(script.queryCount(), 1);
    const ranges = script.requests
        .filter((request) => request.method === "PUT" && /^bytes \d+-\d+\//.test(request.headers?.["Content-Range"] ?? ""))
        .map((request) => request.headers?.["Content-Range"]);
    assert.deepEqual(ranges, ["bytes 0-99/100", "bytes 50-99/100"]);
});

test("the media is read in bounded chunks, never whole-file", async (t) => {
    const size = UPLOAD_CHUNK_BYTES + 1024;
    const file = await makeFile(t, Buffer.alloc(size, 8));
    const sizes: number[] = [];
    const script = scriptedTransport({
        onChunk: (_request, index) => (index === 0 ? incomplete(UPLOAD_CHUNK_BYTES - 1) : complete("vid-chunked")),
        onQuery: () => incomplete(0),
    });
    const result = await uploadVideo(script.transport, {
        occurrenceId: "occ",
        videoPath: file,
        metadata: metadata(),
        sleep: async () => {},
        readFileRange: async (path, offset, length) => {
            sizes.push(length);
            return await readFileRange(path, offset, length);
        },
    });
    assert.equal(result.videoId, "vid-chunked");
    assert.ok(sizes.length > 0);
    assert.ok(Math.max(...sizes) <= UPLOAD_CHUNK_BYTES, `max read ${Math.max(...sizes)} exceeded the chunk bound`);
    const sentLengths = script.requests
        .filter((request) => request.method === "PUT" && /^bytes \d+-\d+\//.test(request.headers?.["Content-Range"] ?? ""))
        .map((request) => Number(request.headers?.["Content-Length"]));
    assert.ok(Math.max(...sentLengths) <= UPLOAD_CHUNK_BYTES);
});

test("publishAt is only sent for private uploads more than 60s ahead, and metadata limits fail before init", async (t) => {
    const file = await makeFile(t, Buffer.alloc(8, 9));
    const now = new Date("2030-01-01T00:00:00.000Z");
    const bodies: string[] = [];
    const run = async (meta: UploadMetadata) => {
        const script = scriptedTransport({
            onChunk: () => complete("vid"),
            onQuery: () => incomplete(0),
            onInit: (request) => {
                bodies.push(String(request.body));
                return { status: 200, headers: { location: SESSION_URL }, body: {} };
            },
        });
        await uploadVideo(script.transport, { occurrenceId: "occ", videoPath: file, metadata: meta, now: () => now, sleep: async () => {} });
        return script;
    };

    await run(metadata({ publishAt: new Date(now.getTime() + 120_000) }));
    assert.equal(JSON.parse(bodies[0]).status.publishAt, "2030-01-01T00:02:00.000Z");

    const tooSoon = scriptedTransport({
        onChunk: () => complete("vid"),
        onQuery: () => incomplete(0),
        onInit: (request) => {
            bodies.push(String(request.body));
            return { status: 200, headers: { location: SESSION_URL }, body: {} };
        },
    });
    await uploadVideo(tooSoon.transport, {
        occurrenceId: "occ",
        videoPath: file,
        metadata: metadata({ publishAt: new Date(now.getTime() + 30_000) }),
        now: () => now,
        sleep: async () => {},
    });
    assert.equal("publishAt" in JSON.parse(bodies[1]).status, false);

    const publicUpload = scriptedTransport({
        onChunk: () => complete("vid"),
        onQuery: () => incomplete(0),
        onInit: (request) => {
            bodies.push(String(request.body));
            return { status: 200, headers: { location: SESSION_URL }, body: {} };
        },
    });
    await uploadVideo(publicUpload.transport, {
        occurrenceId: "occ",
        videoPath: file,
        metadata: metadata({ privacyStatus: "public", publishAt: new Date(now.getTime() + 120_000) }),
        now: () => now,
        sleep: async () => {},
    });
    assert.equal("publishAt" in JSON.parse(bodies[2]).status, false);

    const invalid = scriptedTransport({ onChunk: () => complete("vid"), onQuery: () => incomplete(0) });
    await assert.rejects(
        uploadVideo(invalid.transport, {
            occurrenceId: "occ",
            videoPath: file,
            metadata: metadata({ title: "a".repeat(101) }),
            sleep: async () => {},
        }),
        (error: unknown) => error instanceof UploadError && error.code === "TITLE_TOO_LONG",
    );
    assert.equal(invalid.requests.length, 0);
});

test("checkpoints persist encrypted sessions and offsets through the database", async (t) => {
    const { database } = await createTestDatabase();
    t.after(() => database.close());
    const db = pgliteAdapter(database);
    await db.query(`INSERT INTO muse_owners (id) VALUES ('owner-1')`);
    await db.query(
        `INSERT INTO credential_configs (id, owner_id, provider, label, status)
         VALUES ('11111111-1111-1111-1111-111111111111', 'owner-1', 'google_drive', 'main', 'connected')`,
    );
    await db.query(
        `INSERT INTO google_connections (id, owner_id, credential_id, provider, provider_account_id)
         VALUES ('22222222-2222-2222-2222-222222222222', 'owner-1', '11111111-1111-1111-1111-111111111111', 'google_drive', 'a')`,
    );
    await db.query(
        `INSERT INTO drive_accounts (id, owner_id, connection_id, label)
         VALUES ('33333333-3333-3333-3333-333333333333', 'owner-1', '22222222-2222-2222-2222-222222222222', 'd')`,
    );
    await db.query(
        `INSERT INTO channels (id, owner_id, connection_id, youtube_channel_id, title)
         VALUES ('44444444-4444-4444-4444-444444444444', 'owner-1', '22222222-2222-2222-2222-222222222222', 'yt', 'c')`,
    );
    await db.query(
        `INSERT INTO schedules (id, owner_id, channel_id, drive_account_id, name, folder_url, source_mode, title, description, visibility, timezone, due_at, recurrence, status, next_run_at)
         VALUES ('99999999-9999-9999-9999-999999999999', 'owner-1', '44444444-4444-4444-4444-444444444444', '33333333-3333-3333-3333-333333333333', 'S', 'x', 'single_video', 'T', 'D', 'private', 'Asia/Jakarta', '2030-01-01T01:30:00.000Z', '{"kind":"none"}', 'active', '2030-01-01T01:30:00.000Z')`,
    );
    const [occurrence] = await db.query<{ id: string }>(
        `INSERT INTO occurrences (schedule_id, owner_id, due_at, status)
         VALUES ('99999999-9999-9999-9999-999999999999', 'owner-1', '2030-01-01T01:30:00.000Z', 'pending')
         RETURNING id`,
    );

    assert.equal(await loadCheckpoint(db, occurrence.id), null);
    const encrypted = encryptResumableSessionUrl(SESSION_URL);
    await saveCheckpoint(db, occurrence.id, {
        encryptedSessionUrl: encrypted,
        fileSizeBytes: 2048,
        confirmedOffset: 1024,
        fileFingerprint: "file-hash",
        metadataFingerprint: "meta-hash",
    });
    const first = await loadCheckpoint(db, occurrence.id);
    assert.deepEqual(first, {
        encryptedSessionUrl: encrypted,
        fileSizeBytes: 2048,
        confirmedOffset: 1024,
        fileFingerprint: "file-hash",
        metadataFingerprint: "meta-hash",
    });
    assert.equal(decryptResumableSessionUrl(first!.encryptedSessionUrl), SESSION_URL);

    await saveCheckpoint(db, occurrence.id, { ...first!, confirmedOffset: 2048 });
    assert.equal((await loadCheckpoint(db, occurrence.id))!.confirmedOffset, 2048);

    const updated = await updateOccurrenceStatus(db, occurrence.id, { status: "uploading", videoId: null });
    assert.equal(updated!.status, "uploading");
});
