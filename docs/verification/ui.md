# Space UI

Status: **local-layout refinement observed in Muse desktop (2026-12-12)**.
The broader provider-connected UI acceptance remains unproven.

The action contract and semantic HTML render for Settings, Channels, and
Schedule are covered by `tests/contracts/space-actions.test.ts`.

## Existing Space update

The existing private Space `ytvid` was edited in place from v1 to v2. Muse
reported a recoverable v1 backup and changes only to its generated
`client/src/App.tsx` and `client/src/theme.css`. The generated client is separate
from this checkout's reusable semantic renderer and scoped `layout.css`.
This report does not claim that the public Git revision contains that generated
client or that a fresh installation reproduces v2 without the edit workflow.

Direct inspection in the logged-in Muse desktop confirmed:

- At a 1500px window (approximately 1420px Space content), the sticky sidebar
  shows YT Video / Uploader and Channels, Schedules, Settings in that order.
  Dark surfaces, purple gradients, rounded panels and active navigation follow
  the local application references in `docs/muse-ui.md`.
- Clicking each menu opens its own page and moves the active indicator.
  Channels shows Add channel, actual zero counts, search and an empty directory.
  Schedules shows New schedule, actual zero counts, a status/search area and an
  empty schedule list. Settings shows three integration cards with real
  disconnected states.
- Clicking New schedule opens the grouped single-video form; Source and
  Metadata sections, empty channel/Drive selectors and the existing prerequisite
  message were directly inspected without submitting a schedule.
- Opening YouTube API configuration expands a full-width panel below the cards;
  no credentials were entered and no mutation was submitted.
- At an 800px window (approximately 720px Space content), the sidebar becomes a
  labelled Menu drawer and integration cards stack without visible horizontal
  clipping. Opening Menu displays navigation; pressing Escape closes the drawer
  and visibly restores the focus ring to Menu.
- API, worker, PostgreSQL and Redis indicators were healthy in the actual Space.
  Google and Telegram remained visibly disconnected.

Muse's builder separately reported zero horizontal overflow and no console
errors at desktop 1440px and mobile 390px, drawer Escape handling, opening the
single-video grouped schedule form, and the Telegram inline panel returning
`TELEGRAM_NOT_CONFIGURED`. Those are builder-reported checks, distinguished from
the direct desktop observations above; exact 360px inspection is not claimed.

## Runtime continuity

During the edit the guest had undergone a VM replacement. A pre-existing
restoration process restored installation-owned services against the preserved
data directory; no new cluster or Space was created by this UI task. Muse then
reported HTTP 200 from both TCP `/health` and the existing Unix socket, and
Space `getOverview` returned 200 with database reachable, Redis true and worker
true. All 17 existing action names were retained. Counts remained credentials
0, channels 0, Drive accounts 0, schedules 0; Telegram unlinked and notifications
disabled. No schema migration, provider setup or production gateway deployment
was performed.

The Unix socket currently permits the Space executor to connect. Muse reported
that its access mode may reset on API restart. A fresh restart/VM recovery with
the new UI has not been proven by this visual refinement.

## Local checks

- `pnpm lint` — passed.
- `pnpm test:contracts` — 46 passed, 0 failed.
- `pnpm verify:public` — passed, 15 configured paths checked, no errors.
- Source repository: `openspec validate add-muse-single-video-installer --strict`
  — passed.

The local application checkout's pre-existing unrelated changes were preserved.
No source application code was edited for this refinement. The changes in this
checkout have not been committed or published.

Complete the broader acceptance with: `pnpm verify:muse --scenario ui` inside Muse using only synthetic
data, with keyboard and responsive checks recorded. Do not run the Next.js
development server for this verification.

## Recovery continuation — 2026-12-12, 19:16–19:21 WIB

This section supersedes the earlier unproven recovery/socket observations above.
The same private `ytvid` Space remained v3 with 17 server actions; v1/v2 backups
were retained. No new Space or builder was created.

Direct desktop evidence from the local reviewer:

- Initial outage: Channels showed “Sedang memulihkan koneksi”, no fabricated
  current counts, and reachable navigation. Schedules could be opened offline.
- Healthy desktop: a 1530px native window displayed the sidebar, all three menus,
  the empty channel directory and green API/worker/PostgreSQL/Redis indicators.
  With the host rail visible the Space content was approximately 1452px wide.
- A synthetic channel draft was entered without saving. During the controlled
  outage the banner labelled last verified data stale, retained both draft
  fields, and disabled inputs and Save. The Menu drawer remained available.
- Final continuous observation, without Reload/Check or remount: Accessibility
  sampled the same mounted Space every six seconds. At 19:15:29 WIB the draft
  `YTVID live recovery proof` / `UC_SYNTHETIC_UNSAVED` and Save were enabled.
  At 19:16:11–19:16:48 the same values remained and both inputs/Save were disabled
  with the recovering banner. At 19:16:54 they were enabled again with exactly
  the same values and no recovering banner. Further samples through 19:17:37
  retained the values. No form was submitted.
- Actual narrow inspection: Muse clamped the requested smaller native window to
  **480px**, so exact 390px desktop inspection is not claimed. Channels, Schedules
  and Settings fit this viewport; cards/forms stacked, navigation worked and no
  horizontal page clipping was visible. At this width opening Menu displayed
  the three destinations; pressing Escape closed the drawer and Accessibility
  reported focus returned to “Buka menu navigasi”. This complements, rather than
  relabels, the earlier builder-reported 390px/zero-overflow checks.

Muse runtime evidence collected through the existing installation conversation:

- API-only STOPPED test window 19:16:00–19:16:40; helper completed at 19:16:43,
  strict TCP/socket health and signed Space overview passed at 19:16:44.
  Worker/PostgreSQL/Redis PIDs remained unchanged. The direct UI samples above
  observed the resulting automatic reconnection independently.
- Private env/key files remained byte-for-byte identical and application table
  counts were unchanged. Native client and server actions were preserved.

Local verification after synchronizing the reviewed guest fixes:
`pnpm lint` passed; `pnpm test` **129 passed, 0 failed, 0 skipped**;
`pnpm verify:public` passed; `git diff --check` passed.
Real Google/Telegram setup and upload acceptance remain incomplete.

Raw direct Accessibility samples (UTC, synthetic draft values only) are retained
in [ui-recovery-observations.jsonl](ui-recovery-observations.jsonl). The final
three background samples lacked control elements and are not treated as proof
of readiness; the explicit controls through 19:17:37 provide the assertions.
Final guest synchronization: manifest 11/11 matched, focused Node contract tests
26 passed, inspect/recover exit 0 with MainPIDs unchanged, strict TCP/Unix and
signed getOverview healthy. Target `pnpm test:contracts`: 72 passed, no skips.


## Pending local-parity header/footer (2026-12-12)

Reusable renderer and stylesheet now use three visible header destinations and
a normal-flow runtime footer. Synthetic shell tests verify navigation survives
first-load/outage, stale observations and component failures remain explicit,
and the footer cannot overlay content. Native update/direct desktop, narrow,
keyboard and same-mount outage/draft observations are still pending; earlier v3
sidebar/drawer observations above do not complete this task.


### Direct v4 shell observations (task 1.2, ongoing)

Same private ytvid Space v4; v3 retained as backup. Native App.tsx SHA256
`58b99d727def4eab2c4e580003ffff7eb5d2a4236cf05b0c5fc4d472569daca0`;
theme.css `bd0766c896c3367b73cb2907fd05588a5d32071f55d94c4ea1da2af8b9b2688d`.
Server actions unchanged (17). Exact native patch reviewed: 20,808 bytes, SHA256
`64f8f4e47661c62dca83598be71665334982fd8a7240e242945a7cf86ac148e2`.
The patch changes only the header/footer shell and component-status presentation;
the overview poll, signed bridge and mounted page state are retained.

Direct desktop Accessibility measured Space 972×1040 CSS px in a 1530 px
Muse window. Header shows Channels/Schedules/Settings at y172; footer follows
main and exposes API, PostgreSQL, Redis, Worker, plus last-verified time.
At the actual 480 px minimum window width, Space is 480×1012: all three header
buttons fit at x196/352/501 with widths151/144/143 relative to desktop origin
x180. All three destination headings were observed. On long Settings content
the footer is below the visible viewport, consistent with document flow and no
covering fixed footer. Exact390 was not tested.

Keyboard: macOS Option-Tab focused Schedules (Accessibility focused=1), Return
opened Schedules and exposed New schedule. Ordinary Tab follows the current
macOS text-control navigation preference. No system preference was changed.

First controlled API outage: stop `2026-12-12T13:17:58Z`, test STOPPED removed
13:18:53Z, existing recover helper exit0 at13:18:56Z. PostgreSQL/Redis/Worker
kept their existing PIDs14802/14824/24064; API15531→27859. Guest strict TCP,
Unix and signed getOverview recovered. All user tables empty; no provider work.
Root Accessibility records show synthetic unsaved channel draft unchanged, with
inputs/save disabled13:18:29–13:18:49 and enabled again13:19:03. No Reload,
manual status refresh, save or Space remount. Channels and Schedules were directly
observed while recovering. One attempted Settings click hit a macOS menu rather
than the application button; its offline destination is not claimed from that
attempt. The host click helper is now restricted to AXButton inside the Space
AXWebArea; one additional bounded outage is scheduled to finish that observation.
Raw synthetic observations: `local-parity-shell-observations.jsonl`.

Local `pnpm lint` exit0; `pnpm test:contracts`75/75 pass. Guest ran equivalent
node/tsc commands because pnpm binary was absent: lint exit0, contracts75/75.
These checks do not prove Google consent, Telegram delivery or upload parity.

### Task 1.2 completed verification

The second controlled outage completed at 2026-12-12T13:23:28Z. Raw
Accessibility observations at 13:23:10, 13:23:12 and 13:23:13 show Settings,
Schedules and Channels respectively while the recovery banner is present.
The original synthetic channel draft remains visible with disabled inputs
at 13:23:13, then enabled with identical values at 13:23:56. No Reload or
submission was used. The guest reported strict TCP/Unix and signed overview
recovery, API PID 27859 to 28710, with the other three services unchanged.

On the subsequent local review, `pnpm lint` exited 0 and
`pnpm test:contracts` passed 75/75, zero failures/skips. The native patch was
decoded from its deterministic gzip transfer and its exact checksum verified
before source inspection. Header order, active state, normal-flow footer and
retained mounted pages agree with the reusable shell contract. Direct current
Space observation again found the 972×1040 header and all four component rows
with last verification time. The earlier 480px/keyboard observations remain
the direct narrow/keyboard evidence; no 390px observation is claimed.

This completes shell acceptance only. Subsequent guest replacement/recovery
reports include a `/run` umask issue and unexplained worker exits; their root
causes are not established by shell testing and do not establish provider parity.
