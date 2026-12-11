import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import type { DriveClient } from "./drive-client.ts";
import type { ResolvedSourceMetadata, SingleVideoSelection } from "./manifest.ts";

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const OCCURRENCE_ID = /^[A-Za-z0-9_-]+$/;

export class DownloadError extends Error {
    readonly code: string;

    constructor(code: string, message: string) {
        super(message);
        this.name = "DownloadError";
        this.code = code;
    }
}

export interface DownloadedSource extends ResolvedSourceMetadata {
    videoPath: string;
    bytes: number;
}

export interface DownloadOptions {
    client: DriveClient;
    selection: SingleVideoSelection;
    metadata: ResolvedSourceMetadata;
    root: string;
    occurrenceId: string;
    maxBytes?: number;
    signal?: AbortSignal;
}

/** Strip any directory components and hostile characters from a Drive filename. */
export function sanitizeFileName(name: string): string {
    const base = basename(name.replace(/\\/g, "/"));
    const stem = extname(base) ? base.slice(0, -extname(base).length) : base;
    const extension = extname(base).toLowerCase();
    const safeStem = stem
        .replace(/%2f|%5c/gi, "_")
        .replace(/[^A-Za-z0-9._-]+/g, "_")
        .replace(/^\.+/, "")
        .slice(0, 120) || "video";
    const safeExtension = extension.replace(/[^a-z0-9.]/g, "") || ".mp4";
    return `${safeStem}${safeExtension}`;
}

function ensureContained(candidate: string, root: string): void {
    const rel = relative(root, resolve(candidate));
    if (!rel || rel.startsWith(`..${sep}`) || rel === "..") {
        throw new DownloadError("PATH_ESCAPE", "Download path escapes the occurrence workspace");
    }
}

async function readChunks(source: AsyncIterable<Uint8Array>, destination: string, maxBytes: number, signal?: AbortSignal): Promise<number> {
    const { promise, resolve: resolvePromise, reject } = Promise.withResolvers<number>();
    const stream = createWriteStream(destination, { flags: "wx" });
    let bytes = 0;
    let settled = false;
    const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        stream.destroy();
        reject(error);
    };
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const onAbort = () => fail(new DownloadError("DOWNLOAD_ABORTED", "Download was aborted"));
    if (signal?.aborted) {
        fail(new DownloadError("DOWNLOAD_ABORTED", "Download was aborted"));
        return promise;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    stream.on("error", fail);
    stream.on("finish", () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolvePromise(bytes);
    });
    void (async () => {
        try {
            for await (const chunk of source) {
                if (signal?.aborted) throw new DownloadError("DOWNLOAD_ABORTED", "Download was aborted");
                bytes += chunk.byteLength;
                if (bytes > maxBytes) {
                    throw new DownloadError("MAX_BYTES_EXCEEDED", `Downloaded video exceeds the ${maxBytes}-byte limit`);
                }
                if (!stream.write(chunk)) {
                    await new Promise<void>((resume) => stream.once("drain", resume));
                }
            }
            stream.end();
        } catch (error) {
            fail(error);
        }
    })();
    return promise;
}

/**
 * Download only the selected video into `{root}/{occurrenceId}/`. The bytes are
 * bounded by `maxBytes`, cancellation is honoured through `signal`, and every
 * resolved path must stay inside the per-occurrence directory.
 */
export async function downloadSelectedVideo(options: DownloadOptions): Promise<DownloadedSource> {
    if (!OCCURRENCE_ID.test(options.occurrenceId)) {
        throw new DownloadError("INVALID_OCCURRENCE_ID", "Occurrence id must match [A-Za-z0-9_-]+");
    }
    const root = resolve(options.root);
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
        throw new DownloadError("INVALID_MAX_BYTES", "maxBytes must be a positive integer");
    }
    if (options.selection.video.size > maxBytes) {
        throw new DownloadError("MAX_BYTES_EXCEEDED", `Declared video size ${options.selection.video.size} exceeds the ${maxBytes}-byte limit`);
    }

    const occurrenceDir = join(root, options.occurrenceId);
    ensureContained(occurrenceDir, root);
    await mkdir(occurrenceDir, { recursive: true });

    const fileName = `${options.selection.video.id.slice(0, 40).replace(/[^A-Za-z0-9_-]+/g, "_")}-${sanitizeFileName(options.selection.video.name)}`;
    const videoPath = resolve(occurrenceDir, fileName);
    ensureContained(videoPath, occurrenceDir);
    const partialPath = `${videoPath}.partial`;

    try {
        const stream = await options.client.openStream(options.selection.video.id, 0, maxBytes);
        const bytes = await readChunks(stream, partialPath, maxBytes, options.signal);
        if (bytes <= 0) throw new DownloadError("EMPTY_FILE", "Downloaded video is empty");
        await rename(partialPath, videoPath);
        const info = await stat(videoPath);
        return {
            videoPath,
            bytes: info.size,
            title: options.metadata.title,
            description: options.metadata.description,
            tags: options.metadata.tags,
            metadataSource: options.metadata.metadataSource,
        };
    } catch (error) {
        await rm(partialPath, { force: true }).catch(() => undefined);
        throw error;
    }
}
