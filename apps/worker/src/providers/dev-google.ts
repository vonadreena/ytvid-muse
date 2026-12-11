/**
 * Development-only Google double. It speaks the same request shapes the uploader
 * and Drive client use, so the full pipeline can be exercised without a real
 * Google account. It refuses to start unless explicitly enabled, and is never
 * used for release evidence.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ProviderRequest, ProviderResponse, ProviderTransport } from "@ytvid-muse/shared";

export interface DevGoogleFile {
    id: string;
    name: string;
    mimeType: string;
    size?: number;
    parents?: string[];
    md5Checksum?: string;
}

interface Session {
    id: string;
    metadata: unknown;
    total: number;
    received: number;
    bytes: Uint8Array;
}

function parseParents(query: string): string | null {
    return /'([^']+)' in parents/.exec(query)?.[1] ?? null;
}

function rangeOf(headers: Record<string, string>): { start: number; end: number; total: number } | null {
    const value = headers["Content-Range"] ?? headers["content-range"] ?? "";
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value);
    return match ? { start: Number(match[1]), end: Number(match[2]), total: Number(match[3]) } : null;
}

export function createDevGoogleTransport(options: { directory: string }): ProviderTransport {
    if (process.env.YTVID_MUSE_DEV_GOOGLE !== "1") {
        throw new Error("Refusing to construct the synthetic Google transport without YTVID_MUSE_DEV_GOOGLE=1");
    }
    const sessions = new Map<string, Session>();
    const objects = join(options.directory, "objects");
    const uploads = join(options.directory, "uploads");
    const treePath = join(options.directory, "tree.json");

    async function tree(): Promise<DevGoogleFile[]> {
        const parsed = JSON.parse(await readFile(treePath, "utf8")) as { files?: DevGoogleFile[] };
        return parsed.files ?? [];
    }

    async function objectBytes(fileId: string): Promise<Uint8Array> {
        return new Uint8Array(await readFile(join(objects, fileId)));
    }

    function json(status: number, body: unknown, headers: Record<string, string> = {}): ProviderResponse {
        return { status, headers: { "content-type": "application/json", ...headers }, body };
    }

    return {
        connectionRef: "dev-google",
        async request(request: ProviderRequest): Promise<ProviderResponse> {
            const url = new URL(request.url);
            const headers = Object.fromEntries(Object.entries(request.headers ?? {}));
            if (request.method === "GET" && url.pathname === "/drive/v3/files") {
                const parent = parseParents(url.searchParams.get("q") ?? "");
                const files = (await tree()).filter((file) => parent !== null && file.parents?.includes(parent));
                return json(200, { files: files.map((file) => ({ ...file, size: String(file.size ?? 0) })) });
            }
            if (request.method === "GET" && url.pathname.startsWith("/drive/v3/files/")) {
                const id = decodeURIComponent(url.pathname.split("/").pop() ?? "");
                const file = (await tree()).find((candidate) => candidate.id === id);
                if (!file) return json(404, { error: { message: `missing file ${id}` } });
                return json(200, { ...file, size: String(file.size ?? 0) });
            }
            if (request.method === "POST" && url.pathname === "/upload/youtube/v3/videos") {
                const session: Session = {
                    id: randomUUID(),
                    metadata: request.body,
                    total: Number(headers["X-Upload-Content-Length"] ?? headers["x-upload-content-length"] ?? 0),
                    received: 0,
                    bytes: new Uint8Array(),
                };
                sessions.set(session.id, session);
                return json(200, {}, {
                    location: `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=${session.id}`,
                });
            }
            if (request.method === "PUT" && url.pathname === "/upload/youtube/v3/videos") {
                const session = sessions.get(url.searchParams.get("upload_id") ?? "");
                if (!session) return json(404, { error: { message: "upload session not found" } });
                const range = rangeOf(headers);
                if (!range) {
                    return json(308, {}, { range: session.received > 0 ? `bytes=0-${session.received - 1}` : "bytes=0-0" });
                }
                const chunk = typeof request.body === "string"
                    ? new TextEncoder().encode(request.body)
                    : request.body ?? new Uint8Array();
                if (range.start !== session.received) {
                    return json(308, {}, { range: session.received > 0 ? `bytes=0-${session.received - 1}` : "bytes=0-0" });
                }
                const merged = new Uint8Array(session.received + chunk.byteLength);
                merged.set(session.bytes, 0);
                merged.set(chunk, session.received);
                session.bytes = merged;
                session.received += chunk.byteLength;
                if (session.received < session.total) {
                    return json(308, {}, { range: `bytes=0-${session.received - 1}` });
                }
                const videoId = `dev-${session.id.slice(0, 8)}`;
                await mkdir(uploads, { recursive: true });
                await writeFile(join(uploads, `${videoId}.mp4`), session.bytes);
                await writeFile(join(uploads, `${videoId}.json`), `${JSON.stringify({ videoId, metadata: session.metadata, bytes: session.received })}\n`);
                sessions.delete(session.id);
                return json(200, { id: videoId });
            }
            return json(404, { error: { message: `unhandled synthetic route ${request.method} ${url.pathname}` } });
        },
        async openByteStream(input) {
            const bytes = await objectBytes(input.fileId);
            return bytes.subarray(input.offset, input.offset + input.length);
        },
    };
}
