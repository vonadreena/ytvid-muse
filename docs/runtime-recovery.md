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

## Existing Linux guest supervision

`node scripts/muse/linux-recover.ts inspect|recover APP ROOT SPACE_PRIVATE GID`
operates only on a verified existing installation. Paths must be canonical and
state must be under the checkout. It never calls installer/bootstrap, creates a
cluster/database, applies SQL, or rewrites `runtime.env` or `secrets.env`.
The dedicated UID/GID must match PostgreSQL ownership; a collision blocks repair.
Missing binaries block repair until restored using supported guest facilities.

Canonical units in `ROOT/bootstrap/linux-units` are linked into systemd and
enabled on `default.target`: PostgreSQL → Redis → API → worker. Each uses its own
`BindPaths` for the checkout and Space-private directory, without broadening home
permissions. `/run` aliases are recreated during recovery. Foreground processes
run as the dedicated owner, restart on failure, and have bounded startup checks.
Effective path overrides use `/usr/bin/env` in ExecStart because systemd
EnvironmentFile values take precedence over Environment directives.

The recovery CLI holds a kernel flock, has a 150-second total timeout, refuses
foreign registrations and port owners, and uses systemd component identity rather
than saved numeric PIDs. When `ss` hides PIDs, the listener's loopback address,
UID and inode are matched against MainPID's fd table read as the service user;
unreadable or mismatched ownership blocks repair. No ptrace controls change.
Repeated `start` leaves healthy components running. The worker starts after API
but requires only PostgreSQL/Redis, so an API failure leaves a healthy worker
running.
The final probe requires full database/Redis/worker health over both TCP and Unix.
A successful signed `getOverview` from the Space executor is still required.

The observed executor required an explicit authenticated-socket mode `0666`;
`0660` with the configured guest group could not reach the executor. This is a
socket-only compatibility setting; signed short-lived owner tokens, replay
protection and server ownership checks remain required. Default listener mode
outside this explicit installation setting stays `0660`.

## Failure-only Muse detector

`scripts/muse/detect-health.sh ROOT PORT SOCKET` reads no credential/config file.
It respects `ROOT/bootstrap/STOPPED`, probes both listeners with bounded curl,
and validates every health field. Register one supported Muse hook at about
60 seconds only after `hooks.dry_run`. The supplied `scripts/muse/health-hook.sh` thin Bash adapter sources
`$HATCH_HOOK_RUNTIME`, ends in exactly one `silent`/`wake` decision, and retains a
15-minute failure cooldown that clears on healthy or stopped. Dry run must never
consume state. Continued failure may wake again after cooldown. Never disable the
hook on a recoverable error or introduce an AI cron while healthy.

Intentional stop: create `bootstrap/STOPPED` before stopping the four owned units.
Supervised starts are conditional on its absence. Removing the marker to resume
requires an explicit resume request. Preserve private state during rollback.

Hook scripts/state live in persistent home, but automatic re-registration of the
poller after replacement is not guaranteed by the observed documentation. A later
natural VM replacement remains unproven until observed. Platform unavailability
has no promised recovery deadline. Controlled service failure cannot prove that
separate condition, nor real provider upload acceptance.

## Compatibility migrations are separate from recovery

Recovery must not import or call `scripts/muse/migrate-existing.ts` automatically.
Its default/`--inspect` path is read-only SQL against an existing schema. Apply
requires `--apply --existing-only --inspection <digest>` and the intentional-stop
marker; see install.md for the reviewed, quiesced operator sequence. The helper
never initializes a database, rewrites keys/configuration, or calls service
bootstrap. Migration failure rolls back all additive DDL and its version record.

Migration 0003 preserves legacy IDs, channel/Drive references, tags, recurrence,
visibility, due/next-run time, reservations and frozen session/fingerprint bytes.
New schedule fields are nullable for legacy records; later adapters must map
legacy fields without applying creation defaults to existing schedules. A null
`grant_verified_at` and empty granted scopes remain unverified even when an old
identifier-only row says connected. No PC grant is imported. Notification
preferences use separate per-owner failure/success switches, with success off
by default and only single-video depletion categories. Existing recipient
bindings and their notification master switch remain untouched.

Roll back to a compatible application version while retaining additive data and
the migration ledger. Do not drop columns or replay initialization. If the old
application cannot interpret a new payload, keep mutations stopped for forward
repair. The compatibility migration tests cover nonempty legacy state, explicit
inspection, rerun, stale/unknown history, failed-DDL rollback and refusal of
missing schema. They do not establish a live guest upgrade or provider grant.
