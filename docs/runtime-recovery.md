# Runtime recovery

Interrupted occurrences and uploads are reconciled from persisted state; nothing
is recreated from scratch and no duplicate provider upload is initiated.

## State machine

```
pending → claimed → downloading → uploading → finalizing → completed
                                     └→ outcome_unknown (ambiguous provider result)
```

`failed` and `cancelled` are terminal. `outcome_unknown` requires explicit
reconciliation (provider offset query), never a blind retry.

## What persists

| Table | Purpose |
| --- | --- |
| `occurrences` | occurrence identity `(schedule_id, due_at)`, lease, attempt, terminal outcome |
| `reservations` | selected Drive file per occurrence |
| `upload_checkpoints` | encrypted resumable session URL, confirmed offset, file and metadata fingerprints |
| `notification_outbox` | owner-bound success/failure notifications with retry state |

## Recovery rules

1. **Materialize first.** Due active schedules get exactly one occurrence per
   `(schedule_id, due_at)`; `schedule_id, due_at` is unique, so a restart or a
   second scanner cannot create a duplicate.
2. **Claim atomically.** Two concurrent scanners race on one conditional
   `UPDATE`; only the winner runs the occurrence.
3. **Reconcile leases.** A non-terminal occurrence whose lease expired is
   re-claimed with the same occurrence id after reservations and provider
   progress are inspected. Completed occurrences are never re-run.
4. **Verify provider progress before resuming.** With a stored checkpoint, the
   uploader queries the provider (`Content-Range: bytes */size`). A `308` resumes
   from the confirmed offset; `200/201` returns the existing video id. A lost
   chunk response becomes `UPLOAD_OUTCOME_UNKNOWN`.
5. **Fingerprints are immutable.** File size, first/last 1 MiB hash, and the
   metadata body hash must still match or the resume is refused.
6. **Finalization failure is not re-upload.** If the provider accepted the video
   but local finalization failed, the recorded video id is reused.
7. **Notifications are separate.** Outbox delivery failures retry independently
   and never requeue the media upload.

## Verification

`tests/integration/upload-recovery.test.ts` covers 308, partial progress, changed
input, timeout, lost completion, and provider-already-complete cases without a
second session init. `tests/integration/scheduler.test.ts` covers concurrent and
restarted scanners with an injected clock and isolated database.
