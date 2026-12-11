# Muse E2E status (2026-12-11)

Release status: **UNVERIFIED**.

This record separates what was observed directly through the Muse desktop
application from what the guest agent reported. No secret, token, or raw env
value is included.

## Directly observed (Muse desktop, Space `ytvid`)

| Check | Result |
| --- | --- |
| Space opens | Yes; header `ytvid` / `single_video`, private Space |
| Health indicators | API, PostgreSQL, Redis, worker all green after VM recovery |
| Google status | `Google belum terhubung`; Connect shows `GOOGLE_CLIENT_ID/SECRET belum diatur di env privat runtime` |
| Telegram status | `Telegram belum tertaut`; banner: `TELEGRAM_BOT_USERNAME belum diatur untuk instance ini` |
| Channels | Tab loads; `Belum ada kredensial google_youtube`; empty save shows field error `Judul channel wajib diisi.` |
| Schedule | Form renders (channel, Drive account, folder URL, title/description, tags, visibility, timezone, first run, recurrence); no channel/Drive options yet |
| Channel validation | Empty save shows `ID channel YouTube wajib diisi.` and `Judul channel wajib diisi.` |
| Active work | `Belum ada unggahan terjadwal yang aktif` |
| API/database/worker | Green after guest restored packages and reused the existing data directory |

## Guest agent report (not a substitute for direct proof)

- VM was replaced; PostgreSQL/Redis/pnpm binaries disappeared while the data
  directory survived. Packages were reinstalled (PostgreSQL 16.16, Redis 7.0.15,
  pnpm 10.29.3) into `/usr/lib/postgresql/16/bin` and `/usr/bin`; the existing
  cluster (`PG_VERSION` 16) was reused, no `initdb`, no new Space. `apt-get
  update` against `mirror.cogentco.com` timed out (~10 min) and was retried with
  a temporary `only-mirror-azure` source list; packages installed successfully.
- Final health was confirmed over both `127.0.0.1:4321` and the Unix socket:
  `{"ok":true,"database":"reachable","redis":true,"worker":true}`; credentials
  0, channels 0, schedules 0, occurrences 0, 14 tables, fresh heartbeat.
- `GET /health` over both the Unix socket and `127.0.0.1:4321` returned
  `{"ok":true,"database":"reachable","redis":true,"worker":true}`.
- `pnpm test` in the guest: 101/101 pass. `verify:muse --scenario install` reports
  3 failures caused by verifier assumptions that only hold on the macOS host
  (manifest/systemd paths), not by the runtime; the driver needs a Linux branch.
- Guest audit found Muse connectors (`/opt/hatch/connectors/google_drive/CONNECTOR.md`),
  a Secure Vault (`~/docs/privacy-and-credentials.md`, one-time
  `protected read [credential:<uuid>]`), and no Google/credential custom skill.
  The Google Drive connector is single-account and unused by ytvid, so it cannot
  replace a dedicated YouTube/Drive OAuth client.
- Overview: 14 tables, credentials 0, channels 0, schedules 0, occurrences 0,
  fresh worker heartbeat.
- Fixture credentials `Bukti instalasi Space` and `install probe (isolated)` were
  deleted earlier (DELETE 2) and remain absent.
- Guest-only changes vs base revision: 5 files, 86 insertions (Unix socket
  listener, extended health, runtime env passthrough, `.pnpm-store` exclusion in
  verification scripts).
- Private Space env files: mode 640, root:nogroup; directory mode 1777; Unix
  socket mode 666. The socket is therefore reachable by other local users, but
  every API call still requires a signed Muse context token. Tightening to
  0660/0770 requires a group shared by the API user and the Space executor.

## Blocked

| Scenario | Reason |
| --- | --- |
| Google Connect | No Google OAuth client configured in the guest. Requires the user's own Google Cloud Desktop OAuth client (ID/secret) in the private runtime env plus Google consent. The guest exposes no Muse Google credential facility. |
| Telegram Connect | Deployed gateway does not advertise `supportsPullLinks`; pull deployment and per-instance enrollment require explicit production approval. |
| Real YouTube upload | Depends on Google Connect, a dedicated test channel, and a dedicated Drive folder. |
| Desktop-close and recovery | Depend on a real scheduled upload. |
| Powered-off computer | Requires the user to power off the local computer while an occurrence is armed. |

## Conflict to resolve explicitly

The design prefers Muse's secure credential facility. The implemented bridge uses
a private OAuth client in the runtime environment (`GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`) with tokens encrypted in `google_oauth_tokens`. The guest
agent found no Muse Google connector to adopt. Adopting env-based OAuth is a
deviation from the preferred path; it needs the user's explicit acceptance before
being used for real accounts.
