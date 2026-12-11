import type { Db as DbLike } from "@ytvid-muse/shared/db/client";
import type { Occurrence, UploadCheckpoint } from "@ytvid-muse/shared/db/schema";
import { OCCURRENCE_COLUMNS } from "../scheduler/occurrences.ts";
import type { UploadCheckpointState } from "./uploader.ts";

/** Load the durable resumable-session row for an occurrence, if any. */
export async function loadCheckpoint(db: DbLike, occurrenceId: string): Promise<UploadCheckpointState | null> {
    const rows = await db.query<UploadCheckpoint>(
        `SELECT occurrence_id AS "occurrenceId", encrypted_session_url AS "encryptedSessionUrl",
                file_size_bytes AS "fileSizeBytes", confirmed_offset AS "confirmedOffset",
                file_fingerprint AS "fileFingerprint", metadata_fingerprint AS "metadataFingerprint",
                updated_at AS "updatedAt"
         FROM upload_checkpoints WHERE occurrence_id = $1`,
        [occurrenceId],
    );
    const row = rows[0];
    if (!row) return null;
    return {
        encryptedSessionUrl: row.encryptedSessionUrl,
        fileSizeBytes: Number(row.fileSizeBytes),
        confirmedOffset: Number(row.confirmedOffset),
        fileFingerprint: row.fileFingerprint,
        metadataFingerprint: row.metadataFingerprint,
    };
}

/** Upsert the durable checkpoint after each confirmed provider response. */
export async function saveCheckpoint(
    db: DbLike,
    occurrenceId: string,
    checkpoint: UploadCheckpointState,
): Promise<void> {
    await db.query(
        `INSERT INTO upload_checkpoints
            (occurrence_id, encrypted_session_url, file_size_bytes, confirmed_offset, file_fingerprint, metadata_fingerprint, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (occurrence_id) DO UPDATE SET
            encrypted_session_url = EXCLUDED.encrypted_session_url,
            file_size_bytes = EXCLUDED.file_size_bytes,
            confirmed_offset = EXCLUDED.confirmed_offset,
            file_fingerprint = EXCLUDED.file_fingerprint,
            metadata_fingerprint = EXCLUDED.metadata_fingerprint,
            updated_at = now()`,
        [
            occurrenceId,
            checkpoint.encryptedSessionUrl,
            checkpoint.fileSizeBytes,
            checkpoint.confirmedOffset,
            checkpoint.fileFingerprint,
            checkpoint.metadataFingerprint,
        ],
    );
}

export interface OccurrenceStatusPatch {
    status: Occurrence["status"];
    claimedBy?: string | null;
    claimedAt?: Date | null;
    leaseUntil?: Date | null;
    videoId?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
}

/** Persist a lifecycle status transition for an occurrence. */
export async function updateOccurrenceStatus(
    db: DbLike,
    occurrenceId: string,
    patch: OccurrenceStatusPatch,
): Promise<Occurrence | null> {
    const rows = await db.query<Occurrence>(
        `UPDATE occurrences SET
            status = $2,
            claimed_by = COALESCE($3, claimed_by),
            claimed_at = COALESCE($4, claimed_at),
            lease_until = COALESCE($5, lease_until),
            video_id = COALESCE($6, video_id),
            error_code = COALESCE($7, error_code),
            error_message = COALESCE($8, error_message),
            updated_at = now()
         WHERE id = $1
         RETURNING ${OCCURRENCE_COLUMNS}`,
        [
            occurrenceId,
            patch.status,
            patch.claimedBy ?? null,
            patch.claimedAt ?? null,
            patch.leaseUntil === undefined ? null : patch.leaseUntil,
            patch.videoId ?? null,
            patch.errorCode ?? null,
            patch.errorMessage ?? null,
        ],
    );
    return rows[0] ?? null;
}
