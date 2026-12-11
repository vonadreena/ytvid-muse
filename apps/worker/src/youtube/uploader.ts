import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import {
    YOUTUBE_DESCRIPTION_MAX_LENGTH,
    YOUTUBE_TITLE_MAX_LENGTH,
    validateYouTubeMetadata,
} from "@ytvid-muse/shared";
import type { ProviderResponse, ProviderTransport } from "@ytvid-muse/shared";
import {
    decryptResumableSessionUrl,
    encryptResumableSessionUrl,
    redactResumableSessionUrl,
} from "./resumable-session.ts";

export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const FINGERPRINT_SAMPLE_BYTES = 1024 * 1024;
const INIT_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet&part=status";
const PUBLISH_AT_BUFFER_MS = 60_000;
const DEFAULT_MAX_RETRIES = 5;

export interface UploadMetadata {
    title: string;
    description: string;
    tags: string[];
    privacyStatus: "public" | "unlisted" | "private";
    publishAt?: Date;
    categoryId?: string;
    madeForKids?: boolean;
    containsSyntheticMedia?: boolean;
}

export interface UploadCheckpointState {
    encryptedSessionUrl: string;
    fileSizeBytes: number;
    confirmedOffset: number;
    fileFingerprint: string;
    metadataFingerprint: string;
}

export interface UploadVideoInput {
    occurrenceId: string;
    videoPath: string;
    metadata: UploadMetadata;
    checkpoint?: UploadCheckpointState | null;
    saveCheckpoint?: (checkpoint: UploadCheckpointState) => void | Promise<void>;
    onProgress?: (progress: number) => void;
    onUploadRequestStarted?: () => void | Promise<void>;
    onProviderRequestStarted?: () => void;
    signal?: AbortSignal;
    now?: () => Date;
    sleep?: (ms: number) => Promise<void>;
    maxChunkRetries?: number;
    /** Test seam: bounded disk read used for chunks and fingerprints. */
    readFileRange?: (path: string, offset: number, length: number) => Promise<Uint8Array>;
}

export class UploadError extends Error {
    readonly code: string;
    readonly status?: number;

    constructor(code: string, message: string, status?: number) {
        super(redactResumableSessionUrl(message));
        this.name = "UploadError";
        this.code = code;
        this.status = status;
    }
}

/** Read a provider HTTP status attached to a thrown error, without trusting its shape. */
function providerStatusOf(error: unknown): number | undefined {
    if (error instanceof UploadError) return error.status;
    return undefined;
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

/** Read exactly `[offset, offset+length)` with a bounded buffer; never the whole file. */
export async function readFileRange(path: string, offset: number, length: number): Promise<Uint8Array> {
    const handle = await open(path, "r");
    try {
        const buffer = Buffer.allocUnsafe(length);
        const { bytesRead } = await handle.read({ buffer, position: offset, length });
        return bytesRead === length ? buffer : buffer.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

function digest(...parts: Array<Uint8Array | string>): string {
    const hash = createHash("sha256");
    for (const part of parts) hash.update(typeof part === "string" ? Buffer.from(part, "utf8") : part);
    return hash.digest("hex");
}

/** sha256 over the size plus the first and last 1 MiB of the file. */
export async function fileFingerprint(
    path: string,
    fileSize: number,
    read: (path: string, offset: number, length: number) => Promise<Uint8Array> = readFileRange,
): Promise<string> {
    const sampleSize = Math.min(FINGERPRINT_SAMPLE_BYTES, fileSize);
    const first = await read(path, 0, sampleSize);
    const last = fileSize > sampleSize ? await read(path, fileSize - sampleSize, sampleSize) : first;
    return digest(String(fileSize), first, last);
}

function header(response: ProviderResponse, name: string): string | undefined {
    const lower = name.toLowerCase();
    for (const [key, value] of Object.entries(response.headers ?? {})) {
        if (key.toLowerCase() === lower) return value;
    }
    return undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

function responseJson(body: unknown): Record<string, unknown> {
    if (typeof body === "string") {
        try {
            return asRecord(JSON.parse(body));
        } catch {
            return {};
        }
    }
    return asRecord(body);
}

function offsetFromRange(range: string | undefined): number | null {
    const match = range ? /bytes=0-(\d+)/.exec(range) : null;
    return match ? Number.parseInt(match[1], 10) + 1 : null;
}

function isTransient(error: unknown, status?: number): boolean {
    if (status === 500 || status === 502 || status === 503 || status === 504) return true;
    const message = String((error as { message?: unknown })?.message ?? error ?? "");
    return /ECONNRESET|ETIMEDOUT|EPIPE|ENOTFOUND|socket hang up|network|timed out|timeout|AbortError/i.test(message);
}

/** Build the immutable YouTube videos.insert request body for this upload. */
export function buildVideoRequestBody(metadata: UploadMetadata, now: Date): Record<string, unknown> {
    const title = metadata.title.trim();
    const description = metadata.description.trim();
    const problems = validateYouTubeMetadata({ title, description });
    if (problems.length > 0) throw new UploadError(problems[0].code, problems[0].message);
    if (title.length > YOUTUBE_TITLE_MAX_LENGTH) throw new UploadError("TITLE_TOO_LONG", "Title is too long");
    if (description.length > YOUTUBE_DESCRIPTION_MAX_LENGTH) {
        throw new UploadError("DESCRIPTION_TOO_LONG", "Description is too long");
    }

    const status: Record<string, unknown> = {
        privacyStatus: metadata.privacyStatus,
        selfDeclaredMadeForKids: metadata.madeForKids === true,
        containsSyntheticMedia: metadata.containsSyntheticMedia === true,
    };
    if (metadata.privacyStatus === "private" && metadata.publishAt && metadata.publishAt.getTime() > now.getTime() + PUBLISH_AT_BUFFER_MS) {
        status.publishAt = metadata.publishAt.toISOString();
    }
    return {
        snippet: {
            title,
            description,
            ...(metadata.tags.length > 0 ? { tags: metadata.tags } : {}),
            categoryId: metadata.categoryId ?? "22",
        },
        status,
    };
}

async function queryConfirmedOffset(
    transport: ProviderTransport,
    uploadUrl: string,
    fileSize: number,
    signal?: AbortSignal,
): Promise<{ status: number; offset: number; videoId?: string }> {
    const response = await transport.request({
        method: "PUT",
        url: uploadUrl,
        headers: { "Content-Range": `bytes */${fileSize}`, "Content-Length": "0" },
        signal,
    });
    if (response.status === 200 || response.status === 201) {
        const id = responseJson(response.body).id;
        return { status: response.status, offset: fileSize, ...(typeof id === "string" ? { videoId: id } : {}) };
    }
    if (response.status === 308) {
        return { status: 308, offset: offsetFromRange(header(response, "range")) ?? 0 };
    }
    return { status: response.status, offset: 0 };
}

function checkCancelled(signal?: AbortSignal): void {
    if (signal?.aborted) throw new UploadError("JOB_CANCELLED", "Upload was cancelled");
}

/**
 * Upload one video with YouTube's resumable protocol over the provider
 * transport. The durable checkpoint is the only recovery handle once a media
 * request has started, so a lost response fails closed as
 * `UPLOAD_OUTCOME_UNKNOWN` instead of risking a duplicate video.
 */
export async function uploadVideo(transport: ProviderTransport, input: UploadVideoInput): Promise<{ videoId: string }> {
    const now = input.now ?? (() => new Date());
    const sleep = input.sleep ?? defaultSleep;
    const read = input.readFileRange ?? readFileRange;
    const maxRetries = input.maxChunkRetries ?? DEFAULT_MAX_RETRIES;
    const requestBody = buildVideoRequestBody(input.metadata, now());
    const bodyText = JSON.stringify(requestBody);
    const metadataFingerprint = digest(bodyText);
    const totalBytes = (await stat(input.videoPath)).size;
    const currentFileFingerprint = await fileFingerprint(input.videoPath, totalBytes, read);

    const persist = async (url: string, confirmedOffset: number): Promise<void> => {
        await input.saveCheckpoint?.({
            encryptedSessionUrl: encryptResumableSessionUrl(url),
            fileSizeBytes: totalBytes,
            confirmedOffset,
            fileFingerprint: currentFileFingerprint,
            metadataFingerprint,
        });
    };

    let uploadUrl: string;
    let offset = 0;

    if (input.checkpoint) {
        checkCancelled(input.signal);
        const checkpoint = input.checkpoint;
        if (
            checkpoint.fileSizeBytes !== totalBytes ||
            checkpoint.fileFingerprint !== currentFileFingerprint ||
            checkpoint.metadataFingerprint !== metadataFingerprint
        ) {
            throw new UploadError(
                "UPLOAD_OUTCOME_UNKNOWN",
                "durable resumable session does not match the immutable video or metadata payload",
            );
        }
        try {
            uploadUrl = decryptResumableSessionUrl(checkpoint.encryptedSessionUrl);
        } catch (error) {
            throw new UploadError(
                "UPLOAD_OUTCOME_UNKNOWN",
                `durable resumable session could not be decrypted: ${(error as Error)?.message ?? "invalid session"}`,
            );
        }
        if (!/^https:\/\/www\.googleapis\.com\/upload\/youtube\//.test(uploadUrl)) {
            throw new UploadError("UPLOAD_OUTCOME_UNKNOWN", "durable resumable session URL is invalid");
        }
        try {
            const confirmed = await queryConfirmedOffset(transport, uploadUrl, totalBytes, input.signal);
            if (confirmed.status === 200 || confirmed.status === 201) {
                if (!confirmed.videoId) throw new Error("status query reported complete but returned no video ID");
                input.onProgress?.(1);
                return { videoId: confirmed.videoId };
            }
            if (confirmed.status === 308) {
                offset = confirmed.offset;
                await persist(uploadUrl, offset);
            } else if (confirmed.status >= 400) {
                throw new UploadError("UPLOAD_SESSION_UNAVAILABLE", `resumable session status unavailable: HTTP ${confirmed.status}`);
            }
        } catch (error) {
            if (error instanceof UploadError) throw error;
            throw new UploadError(
                "UPLOAD_OUTCOME_UNKNOWN",
                `could not verify durable resumable session: ${(error as Error)?.message ?? "provider error"}`,
            );
        }
    } else {
        checkCancelled(input.signal);
        await input.onUploadRequestStarted?.();
        let initResponse: ProviderResponse;
        try {
            initResponse = await transport.request({
                method: "POST",
                url: INIT_URL,
                headers: {
                    "Content-Type": "application/json; charset=UTF-8",
                    "X-Upload-Content-Length": String(totalBytes),
                    "X-Upload-Content-Type": "video/*",
                },
                body: bodyText,
                signal: input.signal,
            });
        } catch (error) {
            throw new UploadError("UPLOAD_INIT_FAILED", `resumable init failed: ${(error as Error)?.message ?? "provider error"}`);
        }
        if (initResponse.status >= 400) {
            throw new UploadError("UPLOAD_INIT_FAILED", `resumable init rejected: HTTP ${initResponse.status}`);
        }
        const location = header(initResponse, "location");
        if (!location) throw new UploadError("UPLOAD_INIT_FAILED", "resumable init returned no upload URL (Location header)");
        uploadUrl = location;
        await persist(uploadUrl, 0);
    }

    input.onProviderRequestStarted?.();

    let attempt = 0;
    while (offset < totalBytes) {
        checkCancelled(input.signal);
        const end = Math.min(offset + UPLOAD_CHUNK_BYTES, totalBytes) - 1;
        const chunkLength = end - offset + 1;
        const chunk = await read(input.videoPath, offset, chunkLength);

        try {
            const response = await transport.request({
                method: "PUT",
                url: uploadUrl,
                headers: {
                    "Content-Length": String(chunkLength),
                    "Content-Range": `bytes ${offset}-${end}/${totalBytes}`,
                },
                body: chunk,
                signal: input.signal,
            });

            if (response.status === 200 || response.status === 201) {
                const id = responseJson(response.body).id;
                if (typeof id !== "string" || !id) throw new UploadError("UPLOAD_NO_VIDEO_ID", "resumable upload completed but returned no video ID");
                input.onProgress?.(1);
                return { videoId: id };
            }

            if (response.status === 308) {
                offset = offsetFromRange(header(response, "range")) ?? end + 1;
                attempt = 0;
                await persist(uploadUrl, offset);
                input.onProgress?.(offset / totalBytes);
                continue;
            }

            if (response.status >= 500) {
                throw new UploadError("UPLOAD_TRANSIENT", `resumable chunk transient server error: status ${response.status}`, response.status);
            }
            throw new UploadError("UPLOAD_REJECTED", `resumable chunk upload failed permanently: HTTP ${response.status}`, response.status);
        } catch (error) {
            if (error instanceof UploadError && error.code === "JOB_CANCELLED") throw error;
            const providerStatus = providerStatusOf(error);
            if (isTransient(error, providerStatus) && attempt < maxRetries) {
                attempt += 1;
                await sleep(Math.min(30_000, 1000 * 2 ** attempt));
                checkCancelled(input.signal);
                try {
                    const confirmed = await queryConfirmedOffset(transport, uploadUrl, totalBytes, input.signal);
                    if (confirmed.status === 200 || confirmed.status === 201) {
                        if (!confirmed.videoId) throw new Error("status query reported complete but returned no video ID");
                        input.onProgress?.(1);
                        return { videoId: confirmed.videoId };
                    }
                    if (confirmed.status === 308) {
                        offset = confirmed.offset;
                        await persist(uploadUrl, offset);
                    }
                } catch (queryError) {
                    if (queryError instanceof UploadError) throw queryError;
                    // Keep retrying the same session from the last known offset.
                }
                continue;
            }

            if (providerStatus === undefined) {
                throw new UploadError(
                    "UPLOAD_OUTCOME_UNKNOWN",
                    `resumable upload response was ambiguous: ${(error as Error)?.message ?? "provider response was not received"}`,
                );
            }
            if (error instanceof UploadError) throw error;
            throw new UploadError("UPLOAD_FAILED", (error as Error)?.message ?? "resumable upload failed");
        }
    }

    throw new UploadError("UPLOAD_OUTCOME_UNKNOWN", "resumable upload ended without a completion response");
}
