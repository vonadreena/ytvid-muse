# Muse UI: menus, actions, and view state

The Muse Space surface is framework-free. `apps/muse-space/ui/actions.ts` builds
versioned bridge actions and reduces the runtime's responses into typed menu
state; `apps/muse-space/ui/render.ts` renders that state as semantic HTML. A host
page owns the bridge transport and the context token; neither is stored in the
view state.

## Three menus

### Settings

- **List** credentials as `{id, provider, label, status}`. Secrets are never
  rendered, requested, or returned.
- **Create** a credential with a provider (`google_youtube`, `google_drive`,
  `telegram`) and a non-secret label.
- **Update** a credential label.

### Channels

- **List** the owner's YouTube channels with connection status.
- **Add or reconnect** by `{youtubeChannelId, title, credentialId}`. The runtime
  is idempotent on `(owner_id, youtube_channel_id)`; reconnecting updates the row
  instead of creating a duplicate.
- **Disconnect** a channel; the row remains but becomes `DISCONNECTED`.

### Schedule

- **Create** a single-video schedule. Fields: channel, drive account, folder URL,
  title (≤100), description (≤5000), tags, explicit visibility, IANA timezone,
  first run, and optional recurrence.
- **Edit** an existing schedule's metadata and folder.
- **Pause** and **start** a schedule.
- **Preview** the draft source and surface problems per field.
- Source deletion is not represented: the UI has no delete action or control.

There is deliberately no analytics, metrics, or rendering menu.

## Versioned action contract

Every action has the shape:

```json
{
  "version": "muse.actions.v1",
  "action": "settings.list",
  "input": { }
}
```

The action client wraps it as `{contextToken, body: {action, input}}` and never
adds an `ownerId`. The runtime supplies the verified owner.

| Action | Input | Success data |
| --- | --- | --- |
| `settings.list` | `{}` | `{credentials: [{id, provider, label, status}]}` |
| `settings.create` | `{provider, label}` | `{id, provider, label, status}` |
| `channels.list` | `{}` | `{channels: [{id, youtubeChannelId, title, status}]}` |
| `channels.add` | `{youtubeChannelId, title, credentialId}` | `{id, youtubeChannelId, title, status}` |
| `channels.disconnect` | `{channelId}` | `{id, youtubeChannelId, title, status}` |
| `schedule.create` | schedule draft | `{id, channelId, title, status, timezone, dueAt, nextRunAt, …}` |
| `schedule.update` | `{id, …fields}` | updated schedule |
| `schedule.pause` | `{id}` | updated schedule with `status: "paused"` |
| `schedule.start` | `{id}` | updated schedule with `status: "active"` |
| `schedule.preview` | schedule draft | `{problems: [{field, code, message}]}` |

The version is additive: new optional fields may appear in `muse.actions.v1`
without breaking consumers. Removing a field, renaming an action, or changing an
input shape requires `muse.actions.v2`. Unknown actions fail with
`BRIDGE_UNKNOWN_ACTION`; the UI never invents a result.

## Draft shape

```json
{
  "channelId": "uuid",
  "driveAccountId": "uuid",
  "folderUrl": "https://drive.google.com/drive/folders/<id>",
  "sourceMode": "single_video",
  "title": "…",
  "description": "…",
  "tags": ["…"],
  "visibility": "private",
  "timezone": "Asia/Jakarta",
  "dueAt": "2026-12-12T09:00:00.000Z",
  "recurrence": { "kind": "daily", "time": "09:00" }
}
```

`sourceMode` is fixed to `single_video`; `multi_file` and `full_drive` are
rejected by the runtime with `UNSUPPORTED_SOURCE_MODE`. `visibility` must be
explicit; the UI preselects `private` but submits the chosen value.

## Preview problems

`schedule.preview` returns field-addressed problems. Each problem has a `field`
matching the draft/form name (`title`, `description`, `folderUrl`, `dueAt`,
`timezone`, `visibility`, `channelId`, `driveAccountId`). The renderer puts the
message next to that field and links it with `aria-describedby`; a problem is
never rendered as a generic banner only.

## Errors

A failed bridge response stays a failure. `createActionClient` maps the runtime
code to an actionable sentence (for example `UNSUPPORTED_SOURCE_MODE` → "Muse
supports single-video folders only…") and the reducer stores it on the menu that
owns the action. Unknown codes fall back to the runtime message plus the code.
There is no optimistic success and no fabricated data.

## Keyboard and narrow-width expectations

- Every control is a native `input`, `select`, `textarea`, or `button` inside a
  `form`; labels use `for`/`id`, and menu sections use `aria-labelledby`.
- Tab order follows the visual order: nav links, Settings form, Settings list,
  Channels form, Channels list, Schedule form, preview, schedule list.
- Errors use `role="alert"`; the preview region uses `aria-live="polite"`.
- The three menus stack in a single column at narrow widths. Forms are one column
  with no fixed widths, so a 320 px viewport scrolls vertically only. Touch
  targets are the native button/control size (at least 44 px high in the host
  stylesheet); the markup contains no inline styles or pixel dimensions.
- The host is responsible for focus treatment. The markup does not remove
  outlines, trap focus, or intercept keys.
- The inline "Edit" panels use native `<details>`/`<summary>`, so they are
  reachable and toggleable by keyboard without script.

## Security boundary

- No form field has a secret, token, or password type/name.
- Credential labels are non-secret display strings; provider secrets stay in the
  local runtime and never appear in bridge data or rendered HTML.
- The context token is owned by the host page and is not part of `MuseUiState`,
  so rendering can never leak it.

## Local application visual reference (2026-12-12)

The approved layout follows the local ytvid application for the three supported
menus. Navigation order is Channels, Schedules, Settings. The reusable semantic
renderer is `apps/muse-space/ui/render.ts`; its host must load
`apps/muse-space/ui/layout.css` once, or bundle that stylesheet with the Space
client. The stylesheet is scoped to `.ytvid-app` and has no external resources.
It uses the original dark HSL tokens, purple accent, 18px outer corners,
section cards and labelled controls. Channels, Schedules and Settings are always
in the header; no internal application sidebar or drawer is needed. Hash
navigation keeps existing section IDs and action payloads intact. Narrow
screens wrap all three visible destinations with keyboard focus treatment.
Runtime information follows main content in a normal-flow footer, so long
forms cannot be covered by it. `renderMuseUi(state, runtimeSnapshot)` accepts
component booleans projected from the host's existing signed overview read.
Omitting that snapshot renders unverified components; stale observations are
labelled stale during recovery. No additional polling is introduced.

The installed native Space has its own generated frontend and must be edited
through Muse's existing-Space workflow using these references. A source-only
renderer update is not proof that the installed Space changed. Its live
version, runtime checks, keyboard and viewport observations belong in
`docs/verification/ui.md`. No provider connection or upload acceptance is
implied by this visual refinement.


## Local-parity shell implementation (task 1.2)

The reusable shell is updated; native matching changes and direct acceptance
are pending. Keep the host's mounted controls and draft state during overview
updates. Do not replace the full rendered HTML on each read. Footer connection
status and freshness use the same monitor as mutation enablement. Contextual
field errors remain next to their controls; the runtime recovery notice lives
in the footer. Existing native 17 action names and signed transport are preserved.

## Local-parity provider and source controls (2026-12-12)

The installed Space was upgraded in place without creating another Space or
frontend. The same three menus now expose the local single-video workflow:

- **Settings → YouTube API / Google Drive:** create a non-secret label, then
  `Hubungkan Google`. The runtime starts the brokered consent, verifies the
  account/channel identity, and creates the owned channel or Drive account.
  A missing private OAuth client is rendered as the exact configuration error;
  no channel is marked connected.
- **Channels:** lists only consent-derived channels, with reconnect and
  disconnect. The old typed channel-id/title form is not the success path.
- **Schedules → New schedule:** channel and Drive selectors come from verified
  owned rows. The draft supports folder URL, source preview, title/description,
  tags, explicit visibility, timezone, first run, recurrence, category,
  made-for-kids, AI disclosure, playlist name, and immediate/before-publish
  upload strategy. Preview calls `POST /schedules/preview`; save calls the full
  single-video schedule contract. Missing channel/Drive bindings disable save.
- **Lifecycle:** pause, start, cancel, upload-now, retry, and delete are exposed
  through the owned schedule routes. Metadata edits do not reset a consumed due
  time; stop cancels only pending occurrences.
- **Runtime footer:** continues to use the single signed overview read; no
  additional provider polling is introduced.

The reusable contract in `apps/muse-space/ui/actions.ts` remains the source for
future native edits. The guest's installed 17 action names and signed bridge are
preserved; the native server maps the new payloads/actions to the fixed HTTP
routes.
