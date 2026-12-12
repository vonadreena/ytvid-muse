import type { Db } from "@ytvid-muse/shared/db/client";
import type { Occurrence } from "@ytvid-muse/shared/db/schema";
import { scanOnce } from "./scheduler/scanner.ts";
import { downloadSelectedVideo } from "./google-drive/downloader.ts";
import { createDriveClient, type DriveClient } from "./google-drive/drive-client.ts";
import { resolveDriveFolderManifest, resolveSourceMetadata, selectSingleVideoSource } from "./google-drive/manifest.ts";
import { loadCheckpoint, saveCheckpoint, updateOccurrenceStatus } from "./youtube/upload-checkpoint.ts";
import { uploadVideo } from "./youtube/uploader.ts";
import { enqueueNotification } from "./notifications/outbox.ts";
import { assertSingleVideoMode, type ProviderTransport } from "@ytvid-muse/shared";

function rowOccurrenceDueAt(schedule: { dueAt: Date | string; occurrenceDueAt?: Date | string }): string {
    const value = schedule.occurrenceDueAt ?? schedule.dueAt;
    return value instanceof Date ? value.toISOString() : String(value);
}

export interface WorkerDependencies {
    db: Db;
    /** Explicit synthetic transports are supported by the isolated test harness. */
    driveTransport?: ProviderTransport;
    youtubeTransport?: ProviderTransport;
    /** Production resolves the schedule's owned grant at operation time. */
    resolveTransports?: (input: { ownerId: string; scheduleId: string }) => Promise<{ driveTransport: ProviderTransport; youtubeTransport: ProviderTransport }>;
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
    if (!dependencies.resolveTransports && (!dependencies.driveTransport || !dependencies.youtubeTransport)) {
        throw new Error("SELECTED_ACCOUNT_RESOLVER_REQUIRED");
    }

    async function processOccurrence(occurrence: Occurrence): Promise<{ videoId: string }> {
        try {
            return await runOccurrence(occurrence);
        } catch (error) {
            const code = typeof (error as { code?: unknown })?.code === "string" ? String((error as { code: string }).code) : "OCCURRENCE_FAILED";
            const message = error instanceof Error ? error.message : String(error);
            const names = await dependencies.db.query<{ name: string }>(
                `SELECT s.name FROM schedules s JOIN occurrences o ON o.schedule_id=s.id AND o.owner_id=s.owner_id
                 WHERE s.id=$1 AND s.owner_id=$2 AND o.id=$3`,
                [occurrence.scheduleId, occurrence.ownerId, occurrence.id],
            );
            if (!names[0]) throw error;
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
            sourceMode: string;
            visibility: "public" | "unlisted" | "private";
            dueAt: Date | string;
            ytCategoryId: string | null;
            ytMadeForKids: boolean | null;
            ytAiGenerated: boolean | null;
            uploadStrategy: string | null;
            occurrenceDueAt: Date | string;
        }>(
            `SELECT s.id, s.name, s.folder_url AS "folderUrl", s.source_mode AS "sourceMode", s.visibility,
                    s.due_at AS "dueAt", s.yt_category_id AS "ytCategoryId",
                    s.yt_made_for_kids AS "ytMadeForKids", s.yt_ai_generated AS "ytAiGenerated",
                    s.upload_strategy AS "uploadStrategy", o.due_at AS "occurrenceDueAt"
             FROM schedules s JOIN occurrences o ON o.schedule_id=s.id AND o.owner_id=s.owner_id
             WHERE s.id=$1 AND s.owner_id=$2 AND o.id=$3`,
            [occurrence.scheduleId, occurrence.ownerId, occurrence.id],
        );
        const schedule = scheduleRows[0];
        if (!schedule) throw new Error(`Schedule ${occurrence.scheduleId} is missing for occurrence ${occurrence.id}`);

        assertSingleVideoMode(schedule.sourceMode);
        const transports = dependencies.resolveTransports
            ? await dependencies.resolveTransports({ ownerId: occurrence.ownerId, scheduleId: occurrence.scheduleId })
            : { driveTransport: dependencies.driveTransport!, youtubeTransport: dependencies.youtubeTransport! };
        const drive: DriveClient = createDriveClient(transports.driveTransport);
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
        const result = await uploadVideo(transports.youtubeTransport, {
            occurrenceId: occurrence.id,
            videoPath: downloaded.videoPath,
            metadata: {
                title: downloaded.title,
                description: downloaded.description,
                tags: downloaded.tags,
                privacyStatus: schedule.visibility,
                ...(schedule.ytCategoryId ? { categoryId: schedule.ytCategoryId } : {}),
                ...(schedule.ytMadeForKids !== null ? { madeForKids: schedule.ytMadeForKids } : {}),
                ...(schedule.ytAiGenerated !== null ? { containsSyntheticMedia: schedule.ytAiGenerated } : {}),
                ...(schedule.uploadStrategy === "before_publish"
                    ? { publishAt: new Date((rowOccurrenceDueAt(schedule))) }
                    : {}),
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
