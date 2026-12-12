# Local workflow parity acceptance

Status: incomplete. Change `align-muse-single-video-local-workflows`, schema
`spec-driven`. This document is evidence, not a provider connection or release
claim. Task 1.1 baseline frozen on 2026-12-12; shell acceptance is recorded below; provider rows remain pending.

## Source and adapter map

SOURCE HEAD `fbfb8aa9fc960d15ae2a933f2c9039bc21913eb1`; TARGET HEAD
`b373c2c996d2ffd71858f569ca37ba8ab79cc6bb`. The selected implementation/test
hashes and working-tree variants are in `../source-provenance.md`.

| Workflow | SOURCE implementation and existing tests | TARGET integration and correction |
| --- | --- | --- |
| Credential lifecycle | apps/api/src/routes/settings.ts; lib/google-credential-policy.ts, credential-deletion.ts and tests; web Settings form | routes/settings.ts and copied policy helpers; persist actual encrypted configuration, defaults, active state, capacity and deletion guards |
| YouTube consent/Add Channel | routes/channels.ts; lib/google-oauth.ts, oauth-state.ts, oauth-broker.ts and OAuth tests | routes/channels.ts, providers/google-oauth.ts and owner/transport adapters; verify provider identity instead of typed connected IDs |
| Drive accounts | routes/drive.ts; lib/drive-credential-selection.ts and tests; worker/google-drive/oauth-client.ts | routes/drive-accounts.ts and provider adapters; explicit/default credential and intended-account reconnect checks |
| Preview/source validation | routes/full-drive-preview.ts; lib/full-drive-manifest.ts, schedule-source-validation.ts and tests; web/lib/schedule-source-{summary,requirements}.ts and tests | API preview plus shared source contracts; selected account/subfolder, usable counts, ordering and metadata validation |
| Recurrence and payload | packages/shared/src/validators/schedule.ts, utils/recurring.ts; web/lib/schedule-creation.ts and tests | shared validators/schedules plus route mappings; reuse local timing/defaults, expose a strict single-video boundary |
| Execution/retry | worker/queues/process.ts single-video branch, queues/upload.ts, upload-checkpoint.ts; API/lib/upload-retry-safety.ts and tests | worker/index.ts, scheduler and YouTube modules; selected-account execution and real occurrence outcomes, guarded retry |
| YouTube options | worker/youtube/uploader.ts, playlist.ts, upload-failure-boundary.ts and timeout tests; queues/upload.ts | worker/youtube and shared configuration; category, audience, disclosure, source-tag precedence, thumbnail, playlist, quota and upload lead time |
| Cleanup | worker/google-drive/full-source-runtime.ts, full-source-resolver.ts, remote-delete.ts and cleanup tests; queues/upload.ts finalization calls | reviewed single-video finalization closure; preserve selected-source identity and idempotent post-upload cleanup |
| Telegram | API/routes/telegram.ts; worker/lib/telegram-notification-outbox.ts, source-depletion.ts and tests; canonical notification feature document | routes/telegram.ts, telegram/pull-consumer.ts, notifications; register link with gateway, independent preferences and direct test delivery |
| Directory/actions | API/routes/schedule-list.ts, schedule-bulk.ts, composer.ts; web schedules page, calendar components and tested list/control helpers | owner-bound API/actions and existing Space client; local list/calendar/bulk/detail semantics without analytics or render controls |

Paths use the design's SOURCE prefixes (API/worker/web src), not a dependency
on the private checkout at target-test runtime. Reused tests must ship synthetic
fixtures in TARGET. Each implementing task must append the actual reused symbols,
dependency closure and adapter differences; this baseline is not reuse evidence.

## Capability acceptance rows

| Capability/spec | Required observation | Baseline and pending proof |
| --- | --- | --- |
| muse-shell | Three header destinations; normal-flow runtime footer; active/focus/narrow usability; offline navigation and original draft recovery without Reload | Task 1.2 verified: installed v4 header/footer; desktop 972px and actual minimum 480px; keyboard activation; all three offline destinations and original draft recovery. Exact native shell patch reviewed; see ui.md and local-parity-shell-observations.jsonl. |
| muse-account-connections | Independent credential CRUD and selected verified YouTube/Drive identity, safe browser consent return, operation-time owner isolation | No installed grants/accounts/configurations. Typed identifiers and healthy runtime do not verify consent. Tasks 3.1–3.4 pending. |
| muse-single-video-scheduling | Source-driven preview, local defaults/recurrence/options/actions/list/calendar; one private synthetic due upload; resumable no-duplicate success and opt-in post-success cleanup | Simplified target semantics remain. 129 baseline synthetic tests are regression evidence only. Tasks 2/4/7 pending. |
| muse-integration-bootstrap | Existing bot enrollment prepared once; gateway-registered owner Connect→Start; actual direct test delivery, correct preferences/outbox | Not linked. Existing gateway capability/enrollment unproved. No new bot/server or production deployment. Tasks 5/7 pending. |

## Precedence over earlier change

`add-muse-single-video-installer` completed recovery evidence stays intact. This
change owns overlapping unfinished work: header replaces sidebar; existing broker
may be reused only after return proof; opt-in single-video cleanup replaces its
earlier disabled-cleanup scope; full applicable recurrence/actions replace reduced
contracts. Do not execute overlapping old tasks concurrently or check their boxes
from this plan. Earlier live Google/Telegram/upload and release obligations remain
outstanding. Rendering, multi_file/full_drive composition, analytics, billing,
transfer, new Space/server/bot and production shared-service changes are excluded.

## Preserved dirty worktrees

SOURCE tracked baseline: 5 files, 74 insertions/46 deletions. Existing channel
page/directory/tests contain filter/cache-note changes; do not import unrelated
analytics/presentation hunks. Existing full-source-runtime and remote-delete test
hunks plus untracked full-source-text-cleanup test concern the final empty TXT
write: nonempty newline avoids a metadata-only Google PATCH. They remain separate
working variants and need explicit cleanup dependency review before task 4.4.
Other active OpenSpec bundles remain untouched.

TARGET tracked baseline: 9 files, 333 insertions/68 deletions; API dual listeners,
connection recovery UI, runtime recovery/install documentation and skill. Existing
untracked connection/layout/listener/recovery/hook code and tests are retained.
No Git index/history mutation. The installed guest has additional runtime,
distribution and publication-test patches; never overwrite the whole checkout.

## Baseline checks (local TARGET)

- `git status --short --branch` and `git diff --stat`: reviewed in both worktrees;
  SOURCE `feature/new-ui-design`, TARGET `main`, original changes retained.
- `pnpm lint`: exit 0 (TypeScript plus script syntax checks).
- `pnpm test`: exit 0; 129 tests, 129 pass, 0 fail/skip, 5397 ms.

## Installed read-only inventory

Observed at `2026-12-12 13:05:36 UTC` in the existing private ytvid Space.
Existing guest application checkout (resolved by the installation manifest) HEAD
`471943077700f063785744e73f0deb0048ec74d7` with preserved guest patches.
Native sources are under `/home/hatch/workspace/ts-spaces/ytvid`. Live version
v3 with v2/v1 backups; no new Space or build.

| Public installed file | SHA256 |
| --- | --- |
| client/src/App.tsx | d2123493fff932ec1823fda38a0e30223b17a7c86f8f11fcccac4356805a6a9b |
| client/src/theme.css | b46d13f46883c6f6839914d3689d69208ccfb820bc0c6276c1878f2806799b01 |
| server/src/actions.ts | 77d9907d1451069935eed2b1800cdae3bcf619e03d0c992755916a7be4b0ba42 |
| server/src/privileged.ts | c8ec9b3b5748b26522dd6406aff557da92fa88859841b6f0557b7bf716bef98d |
| apps/muse-space/ui/render.ts | 713e67ab78db8968b310891424fe4ec94c5a57950860691c8d5b550441122fd3 |
| apps/muse-space/ui/layout.css | 7b60fb4c2144b4b8a9c118f1c03e61483fd0d414adbdb8a47d770c48e77025af |
| apps/muse-space/ui/connection.ts | 620ea64cbebb807327fd4076182b5fdf74cb2827a77435f474dcfcc2bd0c3034 |

17 published action names: addchannel, adddriveaccount, cancelschedule,
createcredential, createschedule, disconnectchannel, disconnectdriveaccount,
getoverview, pauseschedule, renamecredential, startgoogleoauth, startschedule,
telegramdisconnect, telegramlink, telegramsettings, telegramtest, updateschedule.
Source exports use their existing camelCase spelling. Preserve all 17.

Four enabled/active owned units: ytvid-muse-{postgres,redis,api,worker}; observed
MainPID respectively 14802/14824/15531/14868 (observations, never signal by these
stale numbers). Canonical units remain in bootstrap/linux-units. One enabled
`ytvid-muse-health` hook, 60-second poll. STOPPED absent. runtime.env/secrets.env
exist with mode 600; PG_VERSION is 16. No private contents or key hashes recorded.
TCP and Unix /health both report ok/database reachable/redis true/worker true;
signed getOverview 200 reports empty owned collections and Telegram unlinked.
Google oauth tokens/connections/configurations/channels/Drive counts are zero;
Telegram bindings/link requests zero. No consent, delivered message or upload is
verified. Read-only command families: date/git/sha256sum(public code), action
export inventory, systemctl is-enabled/show, STOPPED existence, curl TCP/Unix,
stat(env modes), PG_VERSION, psql aggregate counts and signed Space getOverview.
These guest observations accompany the actual desktop v3 inspection; direct
new-shell/provider acceptance remains required and will be independently observed.

## Remaining environmental limits

Secure credential entry and same-connection broker return require supported
Muse facilities and authorized test consent; neither is assumed from PC loopback.
Existing Telegram gateway enrollment/pull capability requires non-mutating proof.
No PC secrets/grants may be imported. Natural VM replacement, poller restoration
after replacement and powered-off-computer execution remain unverified.

## Task 2.1 source conflict and approved resolution

Read-only reproduction in SOURCE with Node's TypeScript support:

```sh
node --input-type=module - <<'JS'
import { computeNextPublishAt } from './packages/shared/src/utils/recurring.ts';
const original = new Date('2026-12-12T01:00:00Z');
for (const intervalHours of [1, 6, 12, 24, 36]) {
  const next = computeNextPublishAt(original, {frequency:'custom', intervalHours,
    timeSlot:'08:00', endMode:'never'}, 'Asia/Jakarta', 1, original);
  console.log(intervalHours, next?.toISOString());
}
JS
```

Observed next instants: 1/6/12 hours all return
`2026-12-12T01:00:00.000Z` (the consumed original instant); 24/36 hours both
return `2026-12-13T01:00:00.000Z`. SOURCE
`packages/shared/src/utils/recurring.ts:185` computes an interval date but
reapplies the original hour/minute, so a custom interval need not advance.
The source schema accepts positive integer intervals including these values.

The change requires reference recurrence reuse as well as custom intervals
and no rewind of consumed work. Copying the result preserves a non-advancing
recurrence; correcting elapsed-hour semantics changes reference behavior.
The approved resolution corrects only Muse custom recurrence to advance by actual
elapsed hours; proposal/spec/design/tasks now record that exception. SOURCE
application code remains unchanged.

Task 2.1 checks: `pnpm install --frozen-lockfile` exit 0; `pnpm lint` exit 0;
`pnpm test:parity` 25/25 pass, zero skips. Source parsers and naming tests are
shipped with import-path adaptation only. Daily/weekly behavior and source tag
fallback remain reference behavior. The elapsed-hour custom correction covers
1/6/12/24/36 hours, midnight, both DST transitions and count/date endings.
API and worker reject omitted or unsupported composition modes before provider
work. No installed migration, consent or provider request was performed.

## Task 2.2 compatibility upgrade evidence

Reviewed all SQL migrations: 0001/0002 remain unchanged and are only used to
seed isolated legacy tests. 0003 contains additive tables/columns/index only;
no enum, data UPDATE/DELETE, schema replacement or grant backfill. The existing
migration helper reads 0001/0002 solely to verify baseline column inventory and
executes only the explicit compatibility version list after inspected approval.

`pnpm lint`: exit 0. `pnpm test:integration`: 60/60 pass, zero failures/skips.
The compatibility tests preserve every original column in a nonempty legacy
owner/credential/channel/Drive/schedule/occurrence/reservation/checkpoint/binding
and token graph, plus the original private-key file bytes. The frozen upload
session, offsets and fingerprints survive. Missing grant verification stays null
and new schedule option fields stay null. Notification success defaults off,
failure defaults on, with only scoped depletion categories.

The CLI is executed as a child process with exactly
`node scripts/muse/migrate-existing.ts --root <isolated-root> --test-pglite --inspect`
against an already seeded on-disk engine. The implicit default produces the same
inspection digest; apply without digest fails; inspected existing-only apply and
a reinspected rerun pass. Missing test cluster is refused without creating it.
Unknown migration history/stale inspection fail; injected migration-write failure
rolls back all DDL. Canonical paths and private configuration are checked before
opening the engine. `pnpm verify:public` and `git diff --check`: exit 0.

No installed guest migration or service lifecycle operation has been performed.
Use the documented reviewed/quiesced upgrade sequence for that later task.

## Task 3.1 blocked: native secure-input implementation access

Direct current Settings inspection in the existing 972×1040 Space opened the
YouTube configuration panel without entering or submitting data. Its only
credential input is labeled `Label kredensial Google / YouTube`, followed by
`Tambah label kredensial`. This does not establish a secure OAuth client-secret
capture facility. The current reusable settings API likewise accepts labels
only and rejects additional secret fields. No raw credential was entered.

The native files are guest-only at
`/home/hatch/workspace/ts-spaces/ytvid/client/src/{App.tsx,theme.css}` and
`server/src/{actions.ts,privileged.ts}`; that source root is absent from the
local host workspace. Current tools provide desktop observation but no direct
guest terminal/editor. Plugin capability discovery found no matching Muse
execution connector. The previously used existing-installation chat remains
available as a possible instruction relay; messaging was subsequently authorized and the read-only discovery was performed.
The remaining blocker is platform capture, not messaging permission. Task 3.1
remains unchecked until a supported native secure-input boundary can be proved.
No secret form, alternate Space, service, broker or provider mutation was added.

Combined regression after tasks 2.1/2.2: `pnpm test` exit 0, 160/160 pass,
zero failures/skips; 5539.6 ms. SOURCE strict OpenSpec validation and both
working-tree `git diff --check` commands pass. Existing unrelated changes are
preserved. Task 3.1 and later tasks remain incomplete.

### Task 3.1 read-only guest discovery after messaging authorization

The existing installation chat was used only for authorized discovery. Guest
reported four active owned units and strict TCP/Unix plus signed overview at
2026-12-12T15:24:41Z, without any restart/migration/provider call. Native action
contract still has the original 17 names. No native source was edited.

Guest documentation/SDK inspection reports only Vault-to-browser login and
connector surrogates; no documented opaque-capture delivery to a local runtime
for OAuth client configuration. Client payload logging is not proved absent.
This is an unsupported capability, not a consent/permission prompt or an API
endpoint that may be invented. See google-setup.md for the minimum missing
capability and explicit rejection of ordinary secret-bearing action fields.

Source helper and policy tests are prepared locally. `pnpm lint` exit 0;
`pnpm test:parity` 31/31 pass.
`node --test tests/integration/credential-config.test.ts` 1/1 pass: unsupported
clientId/clientSecret/token/handle payloads return failure without echoing the
synthetic value, inserting credential rows, storing tokens or granting access.
This is negative boundary evidence only, not full configuration CRUD.

The requested full native source export did not produce a complete verifiable
archive. Its output was stopped and discarded as source evidence; reported
checksums alone are not treated as inspection. Only exact short excerpts from
public source are requested next. No unverifiable source was copied into code.

Short native source excerpt returned from `server/src/privileged.ts:162–189`
and `212–214` confirms JSON HTTP via node:http, socketPath first, loopback
fallback, 8000ms timeout and a freshly signed x-muse-context header per attempt.
The bridge document now distinguishes this wire format from the reusable
in-process envelope. Owner/picker excerpts were not visible through the desktop
text extraction, so they are not claimed as independently inspected source.
The direct Settings observation and existing API negative tests support only
the current label-only boundary, not the missing secure delivery capability.

### Independent Telegram prerequisite check (task 5.1 incomplete)

Existing guest read-only inspection found no configured gateway URL, bot name,
instance key or instance secret. Therefore no guest enrollment/link/send was
attempted. Separately, the documented existing gateway public `/health` was
fetched with GET, eight-second timeout and redirects disabled at
2026-12-12T15:31:02.530Z: HTTP 200, ok true, botConfigured true,
supportsPullLinks false. The operator must review/authorize the existing-gateway
pull rollout and enroll an isolated instance through its control plane.
No production deployment, provisioning credential access or bot change occurred.

`checkTelegram` now uses strict readiness flags, redacted failures and bounded
requests; secret presence does not prove enrollment and untested Telegram CLI
checks exit 2. `node --test tests/integration/integration-bootstrap.test.ts
tests/contracts/lifecycle.test.ts`: 14/14 pass, zero failures/skips. This is
diagnostic evidence only: automatic authorized enrollment and native integration
remain incomplete. Tasks 5.1/5.2/5.3 are not checked off.

Final checks after these provider-prerequisite preparations: `pnpm test` exit 0,
171/171 pass, zero failures/skips, 5880.7 ms; `pnpm lint` exit 0;
`pnpm verify:public` exit 0; SOURCE strict OpenSpec validation and both
`git diff --check` commands pass. Progress remains 4/22; no further acceptance
checkbox was marked from negative-only tests or guest health. Google requires
supported secure capture; Telegram requires separately authorized existing-gateway
pull rollout and operator-issued enrollment. No commit, push or deployment.

## Task 6.3 structured evidence verifier

`pnpm verify:muse --scenario local-parity --json` reads the canonical existing
state root's `bootstrap/evidence/local-parity.json` and independent
`bootstrap/evidence/installed-inventory.json`. Explicit `--evidence` and
`--installed-inventory` paths support reviewed records and regression fixtures.
Both must be regular bounded JSON files; symlink paths are rejected.
The CLI adds `fullParity` and exits nonzero for failed or untested checks.
Markdown status, generic health and checkout HEAD alone cannot pass.

The version-1 record has runId, Space label, observedAt, synthetic=false and
these independently checked groups:

| Group | Required observation |
| --- | --- |
| prerequisites | secureCapture, brokerReturn, telegramEnrollment, dedicatedIdentities, existingSpace all observed |
| source | reference revision plus current SHA256 for every PARITY_FILES entry in scripts/muse/parity-evidence.ts |
| installed | independent signed-Space inventory receipt, matching runtime hashes and the four native source hashes; digest is SHA256 of sorted path/sha256 JSON |
| google | at least two provider-verified independent configuration bindings covering YouTube and Drive; expiring single-use same-connection browser return without loopback assumptions or manual copying |
| telegram | same bot, owner-bound completed linking, delivered direct test and delivered upload notification |
| schedule | one confirmed private synthetic upload, one occurrence/session, non-default options round-trip, desktop closed before due and recovery retaining identity |
| ui | actual desktop and narrow widths, keyboard/header/footer, offline navigation and retained draft recovery without Reload |

Each observation receipt names the same runId and Space, has observedAt within
24 hours (at most one minute clock skew), synthetic=false, result=verified and
a captured artifact SHA256. Origins are provider-response, signed-space,
gateway-delivery or desktop-observation as appropriate. Keep only safe labels
and hashes in the record, never grants, codes, tokens or private account IDs.
Direct acceptance must retain the underlying redacted artifacts for review.
This verifier validates their redacted attestations, consistency, inventory and
freshness; it does not independently contact providers or cryptographically
establish the origin of an artifact. Fabricated attestations are not acceptance.

Regression fixtures validate the complete contract, then remove every section
and prerequisite, substitute mock/typed identities and queued delivery, alter
inventories and receipt origin/Space/time, introduce duplicate upload results
and remove draft recovery. Production CLI checks actual source/live health, so
these fixtures cannot establish real provider parity.

Checks: pnpm lint exit 0; pnpm test:contracts 79/79 pass; pnpm test:parity
31/31 pass. Explicit current `pnpm verify:muse --scenario local-parity --json`
exits 1, fullParity=false: this host has no existing runtime or live structured
acceptance records. This expected blocked result does not change guest health
or provider status. The negative tests are evidence of the verifier's behavior.

## Task 3.4 selected-account regression evidence

Production worker main resolves each occurrence's owner/schedule provider
bindings when processing it. The worker checks the occurrence/schedule owner
relationship before resolving providers or enqueuing a failure notification.
Every provider request rechecks its binding, active configuration, verified grant,
provider-specific scopes and token owner; cached startup globals are removed.
Connecting an account after resolver construction works without restarting.

Source mapper and tests are reused exactly; the SQL/transport adapter resolves
owned persisted values. Migration 0004 adds a nullable per-connection token
reference rather than assigning one credential-level token to multiple accounts.
All initial schema files remain unchanged. Synthetic legacy upgrade tests still
verify every prior row/session/key byte and now apply versions 0003/0004.
No guest migration or live provider mutation occurred.

`pnpm lint`: exit 0. `pnpm test:integration`: 72/72 pass;
`pnpm test:parity`: 33/33 pass, zero failures/skips. Selected-account tests cover
two owners/configurations, foreign schedule/channel/Drive/config/token
substitution, connect-after-start, grant/scopes/config revocation, account
rebinding, concurrent selected refresh, rotated refresh persistence, revoke
during refresh, invalid/missing refresh and forged occurrence ownership. The
worker's synthetic end-to-end pipeline now exercises the resolver seam and
asserts the exact owned schedule/owner passed before provider operations.

These tests complete the synthetic isolation contract in task 3.4; they do not
complete live consent, setup or private upload acceptance. Those gates remain
blocked under tasks 3.1/3.2/3.3/7.1.

## Installed upgrade and direct UI observation (2026-12-12)

The existing Space/runtime was upgraded in place to public revision
`9f94826359b4d0cf657973fcb982f388a8849a5e`. The guest preserved its private
state, keys, four owned units, Unix/TCP listeners, and the existing Space. Only
additive migrations were applied: `0005_oauth_pending.sql` after the already
reviewed `0003`/`0004`. The worker heartbeat remained fresh.

Directly observed through Muse desktop:

| Check | Result |
| --- | --- |
| Runtime health | TCP and Unix `/health` both report database reachable, Redis true, worker true |
| Signed `getOverview` | HTTP 200; owned collections empty, Telegram unlinked |
| Header destinations | Channels, Schedules, Settings all navigate after the updated Space build; runtime footer remains normal-flow |
| Settings credential create | Created non-secret label `YouTube Utama`; provider card shows one label, zero channels |
| Google connect without client | `GOOGLE_CLIENT_ID/SECRET belum diatur di env privat runtime`; no fabricated connection |
| Scheduled menu | Counts 0; search/status controls and New schedule form render; channel/Drive selects are empty until consent |
| Source preview endpoint | Unauthenticated/unsupported live request returned 404 in the prior build; authenticated local test now covers the selected folder path |
| Space build | Builder reported TypeScript/build success and desktop/mobile tab checks |

Local regression after the parity backend changes:

```sh
pnpm lint                       # exit 0
pnpm test                       # 187 pass, 0 fail
pnpm verify:public              # {"ok":true,"checkedFiles":15,"errors":[]}
```

The remaining provider rows stay blocked by user-supplied Google OAuth client
credentials and authorized Telegram gateway pull enrollment. No Google consent,
real upload, Telegram delivery, or powered-off acceptance is claimed.

## Private runtime audit (2026-12-12, installed revision 66e5ca2)

The runtime checkout was updated to `66e5ca28eb856ea3fe0b70b9282a36cc4c612778`
with the existing guest patch preserved as one sanitized diff. API/worker were
restarted; four owned units remain active.

```text
TCP 127.0.0.1:4321/health -> {"ok":true,"database":"reachable","redis":true,"worker":true}
Unix api.sock /health      -> same
signed getOverview          -> HTTP 200, health ok
owned state                 -> one credential label "YouTube Utama" (google_youtube,
                               incomplete), zero channels/drive accounts/schedules,
                               Telegram unlinked
```

Private env name presence (boolean only, values never read):

| Name | Present |
| --- | --- |
| `TOKENS_MASTER_KEY` | yes |
| `GOOGLE_CLIENT_ID` | no |
| `GOOGLE_CLIENT_SECRET` | no |
| `GOOGLE_OAUTH_BROKER_URL` | no |
| `GOOGLE_OAUTH_BROKER_API_KEY` | no |
| `GOOGLE_OAUTH_INSTALLATION_ID` | no |
| `GOOGLE_REDIRECT_URI` | no |
| `TELEGRAM_GATEWAY_URL` | no |
| `TELEGRAM_INSTANCE_KEY` | no |
| `TELEGRAM_INSTANCE_SECRET` | no |

Provider testing stopped at this boundary. The Space correctly renders
`GOOGLE_CLIENT_ID/SECRET belum diatur di env privat runtime` and does not mark a
channel connected. Supplying these private values is an operator action; they
must never be pasted into chat, committed, or returned in an action response.

The missing Google values block tasks 1.4, 3.1-3.3, 4.1 live preview, 4.3-4.5
live lifecycle, 5.1-5.3 live Telegram, 6.1-6.4, and 7.1-7.3. The implementation
and synthetic regression checks remain available, but the release status stays
**UNVERIFIED**.
