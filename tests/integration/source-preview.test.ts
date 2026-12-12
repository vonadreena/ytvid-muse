import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "../../apps/api/src/server.ts";
import { signContextToken } from "../../apps/muse-space/bridge.ts";
import { createTestDatabase } from "../../packages/shared/src/db/testing.ts";
import { pgliteAdapter } from "../../packages/shared/src/db/client.ts";
import { seedGoogleSchedule } from "../helpers/google-bindings.ts";

const SECRET = "source-preview-test-secret";
const NOW = Date.parse("2026-12-12T12:00:00.000Z");

test("source preview reads the selected Drive folder and returns usable metadata", async (t) => {
    const previousKey = process.env.TOKENS_MASTER_KEY;
    process.env.TOKENS_MASTER_KEY = "ab".repeat(32);
    const { database } = await createTestDatabase();
    const db = pgliteAdapter(database);
    const graph = await seedGoogleSchedule(db, "owner-a", "preview");
    const app = createServer({ db, secret: SECRET, now: () => NOW });
    t.after(async () => {
        await app.close();
        await database.close();
        if (previousKey === undefined) delete process.env.TOKENS_MASTER_KEY;
        else process.env.TOKENS_MASTER_KEY = previousKey;
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        const json = (body: unknown) => new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
        });
        if (url.pathname === "/drive/v3/files/root-folder") {
            return json({ id: "root-folder", name: "Layout", mimeType: "application/vnd.google-apps.folder" });
        }
        if (url.pathname === "/drive/v3/files" && url.searchParams.has("q")) {
            const q = url.searchParams.get("q") || "";
            const parent = /'([^']+)' in parents/.exec(q)?.[1];
            const files: Record<string, unknown[]> = {
                "root-folder": [
                    { id: "video-folder", name: "single_video", mimeType: "application/vnd.google-apps.folder" },
                    { id: "title-folder", name: "title", mimeType: "application/vnd.google-apps.folder" },
                    { id: "description-folder", name: "description", mimeType: "application/vnd.google-apps.folder" },
                ],
                "video-folder": [
                    { id: "video-1", name: "Layout.mp4", mimeType: "video/mp4", size: "1048576" },
                ],
                "title-folder": [
                    { id: "title-1", name: "title.txt", mimeType: "text/plain", size: "20" },
                ],
                "description-folder": [
                    { id: "description-1", name: "description.txt", mimeType: "text/plain", size: "60" },
                ],
            };
            return json({ files: files[parent ?? ""] ?? [] });
        }
        if (url.pathname === "/drive/v3/files/title-1") {
            return new Response("Synthetic layout title\n", { status: 200 });
        }
        if (url.pathname === "/drive/v3/files/description-1") {
            return new Response("[1] A synthetic description.\n\nYOUTUBE STUDIO TAGS:\npreview", { status: 200 });
        }
        throw new Error(`unexpected Drive request ${url}`);
    }) as typeof fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    const response = await app.inject({
        method: "POST",
        url: "/schedules/preview",
        headers: { "x-muse-context": signContextToken({ secret: SECRET, ownerId: "owner-a", issuedAt: NOW }) },
        payload: {
            channelId: graph.youtube.bindingId,
            driveAccountId: graph.drive.bindingId,
            folderUrl: "https://drive.google.com/drive/folders/root-folder",
            sourceMode: "single_video",
        },
    });
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json();
    assert.equal(body.folder.name, "Layout");
    assert.equal(body.video.id, "video-1");
    assert.equal(body.metadata.title, "Synthetic layout title");
    assert.equal(body.metadata.metadataSource, "legacy");
    assert.ok(body.metadata.description.includes("synthetic description"));
    assert.deepEqual(body.problems, []);
});
