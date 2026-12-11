import type { Db } from "@ytvid-muse/shared/db/client";
import type { Occurrence } from "@ytvid-muse/shared/db/schema";
import { OCCURRENCE_STATUS } from "@ytvid-muse/shared";
import {
    claimOccurrence,
    materializeDueOccurrences,
    markTerminal,
    reconcileOverdue,
} from "./occurrences.ts";

export interface ScanOptions {
    db: Db;
    workerId: string;
    now: Date;
    leaseMs: number;
    handle: (occurrence: Occurrence) => Promise<{ videoId: string } | void>;
    /** Guard against an unbounded scan; defaults to 100 occurrences per pass. */
    maxOccurrences?: number;
}

export interface ScanResult {
    materialized: number;
    reconciled: number;
    claimed: number;
    completed: number;
    failed: number;
}

/**
 * One scheduler pass: materialize due schedules, requeue expired leases, then
 * claim and handle each due occurrence exactly once. Terminal outcomes are
 * recorded durably so a failure never loops forever.
 */
export async function scanOnce(options: ScanOptions): Promise<ScanResult> {
    const { db, workerId, now, leaseMs, handle } = options;
    const maxOccurrences = options.maxOccurrences ?? 100;
    const result: ScanResult = { materialized: 0, reconciled: 0, claimed: 0, completed: 0, failed: 0 };

    result.materialized = (await materializeDueOccurrences(db, now)).length;
    result.reconciled = (await reconcileOverdue(db, now)).length;

    const pending = await db.query<{ id: string }>(
        `SELECT id FROM occurrences WHERE status = 'pending' ORDER BY due_at ASC LIMIT $1`,
        [maxOccurrences],
    );

    for (const row of pending) {
        const claimed = await claimOccurrence(db, { occurrenceId: row.id, workerId, now, leaseMs });
        if (!claimed) continue;
        result.claimed += 1;
        try {
            const outcome = await handle(claimed);
            await markTerminal(db, claimed.id, OCCURRENCE_STATUS.COMPLETED, { videoId: outcome?.videoId });
            result.completed += 1;
        } catch (error) {
            const code = typeof (error as { code?: unknown })?.code === "string"
                ? String((error as { code: string }).code)
                : "OCCURRENCE_FAILED";
            const message = error instanceof Error ? error.message : String(error);
            await markTerminal(db, claimed.id, OCCURRENCE_STATUS.FAILED, { errorCode: code, errorMessage: message });
            result.failed += 1;
        }
    }

    return result;
}
