import type { Db } from "@ytvid-muse/shared/db/client";
import type { Occurrence } from "@ytvid-muse/shared/db/schema";
import { scanOnce } from "./scheduler/scanner.ts";
import { downloadSelectedVideo } from "./google-drive/downloader.ts";
import { createDriveClient, type DriveClient } from "./google-drive/drive-client.ts";
import { resolveDriveFolderManifest, resolveSourceMetadata, selectSingleVideoSource } from "./google-drive/manifest.ts";
import { loadCheckpoint, saveCheckpoint, updateOccurrenceStatus } from "./youtube/upload-checkpoint.ts";
import { uploadVideo } from "./youtube/uploader.ts";
import { enqueueNotification } from "./notifications/outbox.ts";
import type { ProviderTransport } from "@ytvid-muse/shared";

export interface WorkerDependencies {
    db: Db;
    driveTransport: ProviderTransport;
    youtubeTransport: ProviderTransport;
    downloadRoot: string;
    workerId: string;
    leaseMs: number;
    now: () => Date;
    maxBytes?: number;
}

export interface Worker {
    /** Run one scheduled scan pass and handle every due occurrence. */
    scan(now?: Date): Promise<{ materialized: number; reconciled: number; claimed: number; completed: number; failed: number }>;
    /** Process a single claimed occurrence end to end. */
    processOccurrence(occurrence: Occurrence): Promise<{ videoId: string }>;
    /** Start a periodic scan loop; returns a stop function. */
    start(intervalMs?: number): () => void;
}

/**
 * Compose the single-video worker: a recurring scan loop over due schedules
 * plus the download → metadata → resumable upload pipeline for one occurrence.
 */
export function createWorker(dependencies: WorkerDependencies): Worker {
    const drive: DriveClient = createDriveClient(dependencies.driveTransport);

    async function processOccurrence(occurrence: Occurrence): Promise<{ videoId: string }> {
        try {
            return await runOccurrence(occurrence);
        } catch (error) {
            const code = typeof (error as { code?: unknown })?.code === "string" ? String((error as { code: string }).code) : "OCCURRENCE_FAILED";
            const message = error instanceof Error ? error.message : String(error);
            const names = await dependencies.db.query<{ name: string }>(
                `SELECT name FROM schedules WHERE id = $1`,
                [occurrence.scheduleId],
            );
            await enqueueNotification(dependencies.db, {
                ownerId: occurrence.ownerId,
                occurrenceId: occurrence.id,
                kind: "schedule_failure",
                payload: {
                    scheduleId: occurrence.scheduleId,
                    scheduleName: names[0]?.name ?? occurrence.scheduleId,
                    errorCode: code,
                    errorMessage: message,
                },
                now: dependencies.now(),
            });
            throw error;
        }
    }

    async function runOccurrence(occurrence: Occurrence): Promise<{ videoId: string }> {
        const scheduleRows = await dependencies.db.query<{
            id: string;
            name: string;
            folderUrl: string;
            visibility: "public" | "unlisted" | "private";
        }>(
            `SELECT id, name, folder_url AS "folderUrl", visibility FROM schedules WHERE id = $1`,
            [occurrence.scheduleId],
        );
        const schedule = scheduleRows[0];
        if (!schedule) throw new Error(`Schedule ${occurrence.scheduleId} is missing for occurrence ${occurrence.id}`);

        const manifest = await resolveDriveFolderManifest(drive, schedule.folderUrl);
        const selection = selectSingleVideoSource(manifest);
        const metadata = await resolveSourceMetadata(drive, manifest);

        await updateOccurrenceStatus(dependencies.db, occurrence.id, { status: "downloading" });
        const downloaded = await downloadSelectedVideo({
            client: drive,
            selection,
            metadata,
            root: dependencies.downloadRoot,
            occurrenceId: occurrence.id,
            ...(dependencies.maxBytes ? { maxBytes: dependencies.maxBytes } : {}),
        });

        await updateOccurrenceStatus(dependencies.db, occurrence.id, { status: "uploading" });
        const checkpoint = await loadCheckpoint(dependencies.db, occurrence.id);
        const result = await uploadVideo(dependencies.youtubeTransport, {
            occurrenceId: occurrence.id,
            videoPath: downloaded.videoPath,
            metadata: {
                title: downloaded.title,
                description: downloaded.description,
                tags: downloaded.tags,
                privacyStatus: schedule.visibility,
            },
            checkpoint,
            saveCheckpoint: (next) => saveCheckpoint(dependencies.db, occurrence.id, next),
            now: dependencies.now,
        });

        await updateOccurrenceStatus(dependencies.db, occurrence.id, { status: "finalizing", videoId: result.videoId });
        await enqueueNotification(dependencies.db, {
            ownerId: occurrence.ownerId,
            occurrenceId: occurrence.id,
            kind: "upload_success",
            payload: {
                scheduleId: schedule.id,
                scheduleName: schedule.name,
                title: downloaded.title,
                videoId: result.videoId,
                videoUrl: `https://www.youtube.com/watch?v=${result.videoId}`,
            },
            now: dependencies.now(),
        });
        return { videoId: result.videoId };
    }

    return {
        async scan(now) {
            return await scanOnce({
                db: dependencies.db,
                workerId: dependencies.workerId,
                now: now ?? dependencies.now(),
                leaseMs: dependencies.leaseMs,
                handle: async (occurrence) => await processOccurrence(occurrence),
            });
        },
        processOccurrence,
        start(intervalMs = 60_000) {
            let running = false;
            const timer = setInterval(() => {
                if (running) return;
                running = true;
                void scanOnce({
                    db: dependencies.db,
                    workerId: dependencies.workerId,
                    now: dependencies.now(),
                    leaseMs: dependencies.leaseMs,
                    handle: async (occurrence) => await processOccurrence(occurrence),
                }).finally(() => {
                    running = false;
                });
            }, intervalMs);
            timer.unref?.();
            return () => clearInterval(timer);
        },
    };
}
