import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import type { ProviderRequest, ProviderResponse, ProviderTransport } from "@ytvid-muse/shared";
import { createDriveClient, type DriveFileMetadata } from "../../apps/worker/src/google-drive/drive-client.ts";
import {
    DriveManifestError,
    resolveDriveFolderManifest,
    resolveSourceMetadata,
    selectSingleVideoSource,
} from "../../apps/worker/src/google-drive/manifest.ts";
import { DownloadError, downloadSelectedVideo } from "../../apps/worker/src/google-drive/downloader.ts";
import { createTestDatabase } from "../../packages/shared/src/db/testing.ts";
import { pgliteAdapter } from "../../packages/shared/src/db/client.ts";
import { createWorker } from "../../apps/worker/src/index.ts";

process.env.TOKENS_MASTER_KEY = "cd".repeat(32);

const FOLDER = "application/vnd.google-apps.folder";

interface FakeNode {
    metadata: DriveFileMetadata;
    content?: Uint8Array;
}

function jsonBody(body: unknown): ProviderResponse {
    return { status: 200, headers: { "content-type": "application/json" }, body };
}

function createFakeTransport(nodes: Map<string, FakeNode>) {
    const requested: string[] = [];
    const streams: Array<{ fileId: string; offset: number; length: number }> = [];
    const transport: ProviderTransport = {
        connectionRef: "conn",
        async request(request: ProviderRequest) {
            requested.push(request.url);
            const url = new URL(request.url);
            const query = url.searchParams.get("q");
            if (query) {
                const match = /'([^']+)' in parents/.exec(query);
                const parentId = match?.[1] ?? "";
                const files = [...nodes.values()]
                    .map((node) => node.metadata)
                    .filter((file) => file.parents?.includes(parentId));
                return jsonBody({ files });
            }
            const id = decodeURIComponent(url.pathname.split("/").pop() ?? "");
            const node = nodes.get(id);
            if (!node) return { status: 404, headers: {}, body: { error: { message: "not found" } } };
            return jsonBody(node.metadata);
        },
        async openByteStream({ fileId, offset, length }) {
            streams.push({ fileId, offset, length });
            const node = nodes.get(fileId);
            if (!node || !node.content) throw new Error(`missing content for ${fileId}`);
            return (async function* () {
                yield node.content!.subarray(offset, offset + length);
            })();
        },
    };
    return { transport, requested, streams };
}

function buildTree(): Map<string, FakeNode> {
    const nodes = new Map<string, FakeNode>();
    const folder = (id: string, name: string, parent: string) => ({
        metadata: { id, name, mimeType: FOLDER, parents: [parent] },
    });
    const file = (id: string, name: string, mimeType: string, parent: string, content: string, size = content.length) => ({
        metadata: { id, name, mimeType, parents: [parent], size: String(size), md5Checksum: `${id}-md5` },
        content: Buffer.from(content, "utf8"),
    });

    nodes.set("root", { metadata: { id: "root", name: "Root", mimeType: FOLDER } });
    nodes.set("sv", folder("sv", "single_video", "root"));
    nodes.set("img", folder("img", "thumbnail", "root"));
    nodes.set("ttl", folder("ttl", "title", "root"));
    nodes.set("dsc", folder("dsc", "description", "root"));
    nodes.set("txt", folder("txt", "txt", "root"));

    nodes.set("v1", file("v1", "clip.mp4", "video/mp4", "sv", "video-bytes"));
    nodes.set("v2", file("v2", "clip2.mp4", "video/mp4", "sv", "video-two"));
    nodes.set("cover", file("cover", "cover.jpg", "image/jpeg", "img", "image-bytes"));
    nodes.set("title1", file("title1", "titles.txt", "text/plain", "ttl", "  \nLegacy Title\nSecond Title\n"));
    nodes.set("desc1", file("desc1", "descriptions.txt", "text/plain", "dsc", "[1]\n\n[2]\nLegacy description\n\nYOUTUBE STUDIO TAGS: one, two"));
    nodes.set(
        "bundle",
        file(
            "bundle",
            "07 - Bundle Title.txt",
            "text/plain",
            "txt",
            "Bundle description body\n\nYOUTUBE STUDIO TAGS:\n#bundle #tags",
        ),
    );
    return nodes;
}

test("legacy title/description folders resolve metadata", async () => {
    const nodes = buildTree();
    nodes.delete("bundle");
    const { transport } = createFakeTransport(nodes);
    const client = createDriveClient(transport);
    const manifest = await resolveDriveFolderManifest(client, "https://drive.google.com/drive/folders/root");
    const metadata = await resolveSourceMetadata(client, manifest);
    assert.deepEqual(metadata, {
        title: "Legacy Title",
        description: "Legacy description",
        tags: ["one", "two"],
        metadataSource: "legacy",
    });
});

test("numbered TXT bundle wins over legacy folders and picks the lowest prefix", async () => {
    const nodes = buildTree();
    const earlierContent = Buffer.from("Older body\n\nYOUTUBE STUDIO TAGS:\n#older", "utf8");
    nodes.set("bundle2", {
        metadata: { id: "bundle2", name: "03 - Earlier.txt", mimeType: "text/plain", parents: ["txt"], size: String(earlierContent.length) },
        content: earlierContent,
    });
    const { transport } = createFakeTransport(nodes);
    const client = createDriveClient(transport);
    const manifest = await resolveDriveFolderManifest(client, "https://drive.google.com/drive/folders/root");
    const metadata = await resolveSourceMetadata(client, manifest);
    assert.deepEqual(metadata, {
        title: "Earlier",
        description: "Older body",
        tags: ["older"],
        metadataSource: "txt",
    });
});

test("a 101-character title fails before any video download", async () => {
    const nodes = buildTree();
    const longName = `${"a".repeat(101)}.txt`;
    nodes.set("bundle", {
        metadata: { id: "bundle", name: longName, mimeType: "text/plain", parents: ["txt"], size: "5" },
        content: Buffer.from("Desc\n", "utf8"),
    });
    const { transport, streams } = createFakeTransport(nodes);
    const client = createDriveClient(transport);
    const manifest = await resolveDriveFolderManifest(client, "https://drive.google.com/drive/folders/root");
    await assert.rejects(
        resolveSourceMetadata(client, manifest),
        (error: unknown) => error instanceof DriveManifestError && error.code === "TITLE_TOO_LONG",
    );
    assert.deepEqual(streams.filter((stream) => stream.fileId === "v1"), []);
});

test("a source with no finished video reports NO_FINISHED_VIDEO", async () => {
    const nodes = buildTree();
    nodes.delete("v1");
    nodes.delete("v2");
    const { transport } = createFakeTransport(nodes);
    const manifest = await resolveDriveFolderManifest(createDriveClient(transport), "https://drive.google.com/drive/folders/root");
    assert.throws(
        () => selectSingleVideoSource(manifest),
        (error: unknown) => error instanceof DriveManifestError && error.code === "NO_FINISHED_VIDEO",
    );
});

test("foreign and unparseable Drive references fail before upload", async () => {
    const { transport } = createFakeTransport(buildTree());
    const client = createDriveClient(transport);
    for (const url of ["https://evil.example/drive/folders/root", "https://drive.google.com/file/d/abc/view", "not a url"]) {
        await assert.rejects(
            resolveDriveFolderManifest(client, url),
            (error: unknown) => error instanceof DriveManifestError && error.code === "INVALID_FOLDER_URL",
        );
    }
});

test("hostile file names are contained inside the occurrence directory", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "muse-download-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const nodes = buildTree();
    const payload = "contained-video-bytes";
    for (const name of ["../escape.mp4", "/etc/passwd.mp4", "%2F..%2Fescape.mp4"]) {
        nodes.set("v1", {
            metadata: { id: "v1", name, mimeType: "video/mp4", parents: ["sv"], size: String(payload.length) },
            content: Buffer.from(payload, "utf8"),
        });
        const { transport } = createFakeTransport(nodes);
        const client = createDriveClient(transport);
        const manifest = await resolveDriveFolderManifest(client, "https://drive.google.com/drive/folders/root");
        const selection = selectSingleVideoSource(manifest);
        const metadata = await resolveSourceMetadata(client, manifest);
        const downloaded = await downloadSelectedVideo({
            client,
            selection,
            metadata,
            root,
            occurrenceId: "occ_1",
        });
        const rel = relative(join(root, "occ_1"), downloaded.videoPath);
        assert.equal(rel.startsWith(".."), false, `path escaped for name ${name}`);
        assert.equal(await readFile(downloaded.videoPath, "utf8"), payload);
    }
});

test("maxBytes and AbortSignal both stop the download", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "muse-download-limits-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const nodes = buildTree();
    nodes.set("v1", {
        metadata: { id: "v1", name: "big.mp4", mimeType: "video/mp4", parents: ["sv"], size: "100" },
        content: new Uint8Array(100).fill(7),
    });
    const { transport } = createFakeTransport(nodes);
    const client = createDriveClient(transport);
    const manifest = await resolveDriveFolderManifest(client, "https://drive.google.com/drive/folders/root");
    const selection = selectSingleVideoSource(manifest);
    const metadata = await resolveSourceMetadata(client, manifest);

    await assert.rejects(
        downloadSelectedVideo({ client, selection, metadata, root, occurrenceId: "occ_max", maxBytes: 50 }),
        (error: unknown) => error instanceof DownloadError && error.code === "MAX_BYTES_EXCEEDED",
    );

    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
        downloadSelectedVideo({ client, selection, metadata, root, occurrenceId: "occ_abort", signal: controller.signal }),
        (error: unknown) => error instanceof DownloadError && error.code === "DOWNLOAD_ABORTED",
    );

    await assert.rejects(
        downloadSelectedVideo({ client, selection, metadata, root, occurrenceId: "../escape" }),
        (error: unknown) => error instanceof DownloadError && error.code === "INVALID_OCCURRENCE_ID",
    );
});

test("only the selected video and metadata files are fetched", async () => {
    const { transport, requested, streams } = createFakeTransport(buildTree());
    const client = createDriveClient(transport);
    const manifest = await resolveDriveFolderManifest(client, "https://drive.google.com/drive/folders/root");
    const selection = selectSingleVideoSource(manifest);
    await resolveSourceMetadata(client, manifest);
    assert.equal(selection.video.id, "v1");
    assert.equal(selection.thumbnail?.id, "cover");
    assert.deepEqual(streams.map((stream) => stream.fileId), ["bundle"]);
    assert.ok(requested.every((url) => url.startsWith("https://www.googleapis.com/drive/v3/files")));
    assert.ok(requested.some((url) => url.includes("supportsAllDrives=true")));
});

test("createWorker composes download, upload, and success notification for one occurrence", async (t) => {
    const { database } = await createTestDatabase();
    const root = await mkdtemp(join(tmpdir(), "muse-worker-"));
    t.after(async () => {
        await database.close();
        await rm(root, { recursive: true, force: true });
    });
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
         VALUES ('99999999-9999-9999-9999-999999999999', 'owner-1', '44444444-4444-4444-4444-444444444444', '33333333-3333-3333-3333-333333333333', 'Show', 'https://drive.google.com/drive/folders/root', 'single_video', 'T', 'D', 'private', 'Asia/Jakarta', '2030-01-01T01:30:00.000Z', '{"kind":"none"}', 'active', '2030-01-01T01:30:00.000Z')`,
    );

    const drive = createFakeTransport(buildTree());
    const initBodies: string[] = [];
    let complete = false;
    const youtube = {
        connectionRef: "youtube",
        async request(request: ProviderRequest): Promise<ProviderResponse> {
            if (request.method === "POST") {
                initBodies.push(String(request.body));
                return { status: 200, headers: { location: "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=z" }, body: {} };
            }
            if (request.method === "PUT" && request.headers?.["Content-Range"]?.startsWith("bytes */") === true) {
                return complete ? { status: 200, headers: {}, body: { id: "vid-e2e" } } : { status: 308, headers: { range: "bytes=0-4" }, body: {} };
            }
            complete = true;
            return { status: 200, headers: {}, body: { id: "vid-e2e" } };
        },
        async openByteStream(): Promise<AsyncIterable<Uint8Array>> {
            throw new Error("not used");
        },
    };

    const selectedBindings: Array<{ ownerId: string; scheduleId: string }> = [];
    const worker = createWorker({
        db,
        resolveTransports: async (binding) => {
            selectedBindings.push(binding);
            return { driveTransport: drive.transport, youtubeTransport: youtube };
        },
        downloadRoot: root,
        workerId: "worker-1",
        leaseMs: 60_000,
        now: () => new Date("2030-01-01T10:00:00.000Z"),
    });
    const result = await worker.scan(new Date("2030-01-01T10:00:00.000Z"));
    assert.equal(result.completed, 1);
    assert.deepEqual(selectedBindings, [{ ownerId: "owner-1", scheduleId: "99999999-9999-9999-9999-999999999999" }]);
    assert.equal(initBodies.length, 1);
    assert.equal(JSON.parse(initBodies[0]).snippet.title, "Bundle Title");
    assert.deepEqual(JSON.parse(initBodies[0]).snippet.tags, ["bundle", "tags"]);

    const [occurrence] = await db.query<{ status: string; videoId: string | null }>(
        `SELECT status, video_id AS "videoId" FROM occurrences`,
    );
    assert.equal(occurrence.status, "completed");
    assert.equal(occurrence.videoId, "vid-e2e");
    const outbox = await db.query<{ kind: string; ownerId: string }>(
        `SELECT kind, owner_id AS "ownerId" FROM notification_outbox`,
    );
    assert.deepEqual(outbox, [{ kind: "upload_success", ownerId: "owner-1" }]);
});
