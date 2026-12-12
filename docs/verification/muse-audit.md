# Muse implementation audit — 2026-12-12

Status: **feature parity incomplete; automatic recovery remediation in progress**.

Scope: the promised Settings, Channels and Schedules single-video workflows,
plus service recovery inside the existing private `ytvid` Space. Rendering,
analytics, billing and source deletion remain intentional exclusions. This is
not approval to connect production providers or deploy the shared gateway.

## Evidence boundaries

- Checked-in application source was inspected directly. The checkout's
  pre-existing UI/docs changes were preserved.
- The Muse desktop was inspected directly and displayed “Runtime belum
  terjangkau”, a manual Reload button, and no application navigation while
  offline. That is an observed failure of the desired return-to-app behavior.
- The logged-in Muse agent separately inspected the installed native v2 client,
  its 17 server actions and current guest. Native findings below are attributed
  to that inspection; the generated native frontend is not in this checkout.
- Baseline `pnpm lint` passed; `pnpm test` passed **103/103**, with no skipped
  tests. Those tests do not exercise all findings below and do not prove a real
  provider connection or successful upload.

## Prioritized findings

### P1 — Recovery has no automatic trigger or real supervision

Direct source: `scripts/muse/serve.ts` runs startup once and keeps an idle timer;
it does not monitor children. `scripts/muse/runtime.ts` starts detached children,
trusts numeric PID liveness, starts both again when only one is dead, and ignores
the result of its health wait. No startup lock prevents parallel attempts.

`scripts/muse/lifecycle.ts` writes two units but references missing database and
Redis units, uses a different app directory than the installer, loads the key
file instead of complete runtime configuration, and never enables the units.
Its `recover` branch prepares installation metadata rather than restoring the
running application. Existing tests verify these templates with mocked service
success; they do not prove Linux service registration.

Installed observation reported by Muse: another VM generation at 18:18 WIB,
about eight minutes uptime; the dedicated service user and pnpm were missing,
the checkout and database files survived, no ytvid ports/processes were active,
and there were no ytvid units, hooks or scheduled recovery registrations. TCP
and socket health failed; Space `getOverview` returned 503. Counts were not
readable while the database was down; old zero counts were not re-verified.

Impact: reopening or reloading the Space cannot restore missing prerequisites
or start services. A saved hook plus actual component supervision is required.

### P1 — Startup can erase persisted configuration or break socket access

`scripts/muse/runtime.ts` reconstructs `runtime.env` from the launcher's current
environment, defaulting absent Google/Telegram/socket settings to empty. It
does not retain custom database/Redis ports for subsequent status checks. Its
bootstrap also initializes missing data and reapplies migrations; that is not
an appropriate unattended recovery path for an existing installation.

The baseline `apps/api/src/main.ts` selects TCP *or* Unix, unlinks its configured
socket without a live-owner check and applies mode 0600, while status probes
TCP. The installed guest has independent listener/permission patches. Thus the
public source and installed runtime differ materially.

Impact: a recovery attempt must preserve the existing environment and keys,
avoid fresh initialization/migration, validate socket ownership, and verify the
same transport the Space executor uses. HTTP 200 alone is insufficient because
the health body may still report a failed Redis or worker.

### P1 — Schedule account/channel selection does not govern worker execution

`apps/worker/src/main.ts` selects one connection per provider at startup using
the latest connected credential, without an owner condition. The transports are
then reused for every occurrence. `apps/worker/src/index.ts` loads the schedule
folder and visibility but not its selected channel or Drive binding.

Impact: multiple owners/accounts/channels can execute with a different Google
grant from the one selected in the schedule. Connecting an account after worker
startup also does not rebuild its startup-selected transport. This must be fixed
and tested with distinct synthetic owners/connections before real uploads.

### P1 — Typed IDs can be represented as authorized connections

`apps/api/src/routes/channels.ts` accepts a channel ID and title and writes
`CONNECTED` after checking only credential ownership and provider type.
`apps/api/src/routes/drive-accounts.ts` similarly writes a connected Drive
binding from a typed provider account ID. Neither verifies Google consent,
credential readiness or provider identity at that boundary.

The local application obtains provider identity during consent. Muse's native
inspection confirmed these typed-ID forms and connected badges. Saving a label
or typed ID must not be represented as a proven Google connection.

### P1 — Source preview does not perform the promised preflight

The reusable UI declares `schedule.preview`, but its test supplies mock preview
results and there is no matching production preview route in this checkout.
Muse reported that native `App.tsx` `handlePreview` produces a text summary
without reading Drive. API create/update validates submitted metadata and owned
IDs but does not inspect the selected folder.

`apps/worker/src/index.ts` reads title/description/tags from Drive at execution
and ignores the schedule's saved metadata fields. Users can edit values in the
form which then do not control the uploaded metadata.

Impact: an inaccessible/invalid source can be accepted until execution, and the
preview/edit experience does not match local behavior. Real folder validation
must use the selected owned account and shared metadata rules.

### P1 — Displayed schedule state can differ from upload state

`apps/worker/src/scheduler/occurrences.ts` marks a one-time schedule completed
when materializing an occurrence, before downloading or uploading. The list API
returns schedule fields without occurrence outcomes. Native inspection found no
occurrence/progress/failure display or polling in v2.

`apps/api/src/routes/schedules.ts` resets an active schedule's next run to its
original due time during edits and Start. Pause changes the schedule but leaves
materialized pending occurrences runnable by `scheduler/scanner.ts`.

Impact: “completed” can precede successful publication, timing can rewind, and
pausing does not reliably prevent already-materialized work. Tests must cover
these boundaries rather than only the schedule row's new status.

### P2 — Credential/Telegram workflows differ between UI implementations

The reusable `apps/muse-space/ui/actions.ts` and renderer expose credential
labels and typed channel IDs, but omit Google consent, Drive connection and
Telegram controls. The installed native Space adds real routes for those
operations; it is therefore ahead of this reusable layer in some areas.

Both still lack local-style per-credential client configuration. Native Google
Connect is a real OAuth start, but the required private OAuth client is not
configured and no consent was proven. Telegram routes exist, but the deployed
gateway capability/instance enrollment remains unresolved; a queued test row is
not proof that a message was delivered. A Telegram credential label is inert.

### P2 — Recurrence and editing are a reduced subset

Muse's contract supports none/daily/single-weekday weekly recurrence, whereas
the local application also supports broader weekday selection, interval and end
conditions. The reusable weekly form lacks a weekday field and its edit form
does not expose every stored schedule field. Native recurrence controls need
separate round-trip verification; a visually similar screen is not full parity.

## Recovery design chosen by the user

Keep menus and drafts available during failure, label stale data, disable
mutations, and retry read-only status automatically. Use component supervision
inside the guest plus a secret-free approximately 60-second Muse health hook
which wakes a bounded repair agent only on failure. Do not create recurring AI
turns while healthy. Respect `bootstrap/STOPPED`.

The current Muse guide inspected by its agent describes saved polling hooks and
service supervision in `~/docs/chat/scheduling-and-watching.md`. Hook scripts
and state persist in home, but the guide does not explicitly guarantee hook
poller re-registration after VM replacement. That behavior remains unproven
until actually observed. Neither a detector interval nor systemd Restart is a
recovery deadline while the platform is unavailable.

Current guest filesystem finding reported by Muse: non-root traversal of home
is denied despite Unix permissions. An installation-only bind alias outside
home permits access without moving persistent data or widening home permissions.
Exec invocations have separate mount views, so service namespaces must establish
their own supported aliases. Live systemd/executor feasibility must be proved;
permission broadening or an undocumented host boot hook is not a remedy.

## Verification still required

Record remediation results in `ui.md` and `runtime-recovery.md`. Test owned API
and worker failures, concurrent/idempotent recovery, key/config preservation,
intentional stop, detector dry-run and retry behavior, strict full health and
Space access, and recovery in the desktop without Reload. Do not reset the VM
to manufacture replacement evidence. Leave Google/Telegram and real upload
acceptance unverified until their dedicated tests succeed.

## Recovery remediation and live evidence — 2026-12-12

The recovery findings above describe the baseline. The following remediation is
implemented in the current working tree and installed as reviewed guest patches;
it does not fix the provider/schedule parity findings.

Source changes reviewed directly:

- `scripts/muse/linux-recover.ts`: existing-state-only checks, private file/key
  consistency, PG UID validation, owned registration/port verification, kernel
  flock and bounded CLI, persistent canonical systemd units with per-service
  BindPaths, dependency/readiness checks and strict final health. No initializer,
  SQL/migration, env rewrite or saved-PID signalling path is used.
- If `ss` hides listener PIDs, `/proc/net/tcp{,6}` loopback UID/inode entries must
  match sockets in unit MainPID's fd table. `runuser` reads those descriptors as
  their service owner; unreadable/mismatched identity blocks repair. No ptrace
  scope/capability or home permissions change. Synthetic tests reject foreign
  UID, mismatched inode and unreadable fd data.
- `apps/api/src/listeners.ts` and `main.ts`: one Fastify lifecycle/auth nonce cache
  serves loopback and Unix; safe owned stale-socket handling, shutdown, default
  socket `0660` and explicit validated `0666` compatibility option. Guest tests
  found `0660` + guest group failed executor access; `0666` restored signed
  getOverview. This is an observed permission distinction, not a proven numeric
  executor group mapping. Route signature/replay/owner checks remain enforced,
  including synthetic 401/403 tests with explicit `0666`.
- `scripts/muse/detect-health.sh` checks full JSON health on both transports
  without reading configuration. `health-hook.sh` adapts documented official
  state/decision helpers: 60-second registration, failure-only wake, 900-second
  cooldown/retry, clear on healthy/STOPPED, dry-run preservation. Cooldown uses
  Bash so missing Node can still trigger a repair request.
- The reusable connection monitor and rendering are tested independently from
  native v3. Direct native desktop recovery observations are in
  [ui.md](ui.md#recovery-continuation--2026-12-12-19161921-wib).

Live commands/results reported by the existing Muse installation agent:

| Experiment | Result |
| --- | --- |
| Existing installation inspect / recover | exit 0; four foreground units active under PG owner UID/GID 1000; strict TCP/Unix and signed Space getOverview healthy |
| Dedicated user / dependencies | existing owner matched; binaries already present; no package installation required in this continuation |
| API-only failure after dependency correction | `systemctl kill -s SIGKILL ytvid-muse-api.service`; API 13589→14288, worker 13614 unchanged; database/Redis unchanged |
| Worker-only failure | worker 13614→14367, API 14288 unchanged; no duplicate component |
| Concurrent repair | two simultaneous recover commands: one exit 0, one blocked exit 1; healthy MainPIDs unchanged |
| Intentional stop | STOPPED caused probe/recover to report stopped without starting services; temporary test marker removed to resume |
| Hook dry-run/state | healthy silent; failure wake; immediate repeat cooldown silent; dry-run did not consume state; healthy/STOPPED cleared state |
| Live hook rehydration | at 19:12:58 only verified owned registration/enable symlinks removed after owned services stopped; canonical units/data retained, STOPPED absent; no manual helper call followed |
| Actual failure-triggered repair | registered hook poll 19:13:44 woke repair agent; inspect/recover exit 0, registrations and four services restored; full TCP/Unix/Space health; next poll silent and state cleared |
| Independent Muse re-check after hook repair | PG/Redis/API/worker 14802/14824/14836/14868 active; signed getOverview 200 |
| Continuous desktop UI recovery | directly observed by local reviewer, including draft preservation and disabled/re-enabled controls without Reload; see ui.md |
| Configuration/data preservation | runtime.env, secrets.env, Space-private copies and PG_VERSION byte-identical; 14 tables and synthetic empty record counts retained; no initializer/migration/provider operation |

The final worker unit is ordered after API but requires only PostgreSQL/Redis.
An API failure therefore leaves the healthy worker running. The first trial had
Requires=API and restarted the worker too; the corrected final trial above proves
component isolation. Worker health uses the existing two-minute heartbeat window,
so it can remain green briefly during a fast worker restart; service PID/restart
state provided the direct failure evidence.

Exactly one enabled hook `ytvid-muse-health`, poll 60 seconds and timeout 15,
remains installed. Four canonical units are under `bootstrap/linux-units`, linked
and enabled at `default.target`. All compute/state remain in the original Muse
installation. No commit, push, new server or Space was performed.

Verification commands in this checkout: `pnpm lint` passed; `pnpm test` **129/129**
passed with no skips; `pnpm verify:public` passed; `git diff --check` passed.
Source change validation: `openspec validate add-muse-single-video-installer
--strict` passed. Guest-focused listener/probe/helper/hook run passed 24/24 before
the two extra local inode/mode tests; final synchronization is recorded below.

Limits: actual later guest replacement, hook poller re-registration, restoration
of missing prerequisites in a later guest, real Google upload and Telegram linking
remain unproven. Same-guest rehydration is direct evidence for registration repair,
not VM replacement. The release remains unverified and parity defects remain open.

Final guest synchronization at approximately 19:23 WIB: source manifest 11/11
matched; `node --test` for connection/linux-recover/listeners/health-detector/
health-hook contracts **26 passed, 0 failed**. Inspect and idempotent recover
exited 0, MainPIDs unchanged (14802/14824/15531/14868); strict TCP/socket health
and signed Space overview passed. One enabled hook was silent with cleared
state, four units enabled on default.target, STOPPED absent, private bytes and
record counts preserved. Final target `pnpm test:contracts`: **72/72** passed.
The extra direct UI sample artifact is recorded in ui.md; it contains only the
synthetic unsaved draft and observed control states.
