import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createDevGoogleTransport } from "../../apps/worker/src/providers/dev-google.ts";

async function fixture(t: { after(fn: () => Promise<void>): void }): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), "ytvid-muse-dev-google-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    process.env.YTVID_MUSE_DEV_GOOGLE = "1";
    t.after(() => {
        delete process.env.YTVID_MUSE_DEV_GOOGLE;
        return Promise.resolve();
    });
    await writeFile(join(directory, "tree.json"), JSON.stringify({
        files: [
            { id: "root", name: "Root", mimeType: "application/vnd.google-apps.folder", parents: [] },
            { id: "child", name: "single_video", mimeType: "application/vnd.google-apps.folder", parents: ["root"] },
            { id: "video", name: "video.mp4", mimeType: "video/mp4", size: 8, parents: ["child"] },
        ],
    }));
    await mkdir(join(directory, "objects"), { recursive: true });
    await writeFile(join(directory, "objects", "video"), new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]));
    return directory;
}

test("synthetic Google double lists folders and serves byte ranges", async (t) => {
    const directory = await fixture(t);
    const transport = createDevGoogleTransport({ directory });
    const listing = await transport.request({
        method: "GET",
        url: "https://www.googleapis.com/drive/v3/files?q=%27root%27+in+parents",
    });
    assert.deepEqual((listing.body as { files: Array<{ id: string }> }).files.map((file) => file.id), ["child"]);
    const media = await transport.openByteStream({ fileId: "video", offset: 2, length: 3 });
    assert.ok(media instanceof Uint8Array);
    assert.deepEqual([...media], [2, 3, 4]);
});

test("resumable chunks complete the synthetic upload and write the result", async (t) => {
    const directory = await fixture(t);
    const transport = createDevGoogleTransport({ directory });
    const init = await transport.request({
        method: "POST",
        url: "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet&part=status",
        headers: { "X-Upload-Content-Length": "6" },
        body: JSON.stringify({ snippet: { title: "Synthetic" } }),
    });
    const location = init.headers.location;
    assert.ok(location);
    const first = await transport.request({
        method: "PUT",
        url: location,
        headers: { "Content-Range": "bytes 0-2/6" },
        body: new Uint8Array([1, 2, 3]),
    });
    assert.equal(first.status, 308);
    const second = await transport.request({
        method: "PUT",
        url: location,
        headers: { "Content-Range": "bytes 3-5/6" },
        body: new Uint8Array([4, 5, 6]),
    });
    assert.equal(second.status, 200);
    const id = (second.body as { id: string }).id;
    assert.ok(id.startsWith("dev-"));
    assert.deepEqual([...new Uint8Array(await readFile(join(directory, "uploads", `${id}.mp4`)))], [1, 2, 3, 4, 5, 6]);
});

test("synthetic transport refuses to construct without the explicit dev flag", async (t) => {
    const directory = await fixture(t);
    delete process.env.YTVID_MUSE_DEV_GOOGLE;
    assert.throws(() => createDevGoogleTransport({ directory }), /YTVID_MUSE_DEV_GOOGLE=1/);
});
