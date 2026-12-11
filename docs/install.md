# Install ytvid in Muse

This document describes the supported local installation inside a Muse cloud
computer. It is executed by the `install-ytvid-muse` skill; every step is
idempotent.

## Prerequisites

- Muse guest with Node.js >= 22, pnpm 10, git, and `ffprobe` available.
- A private workspace root (defaults to the checkout; override with
  `YTVID_MUSE_HOME`). Never `/` or the home directory itself — the scripts
  refuse those roots.
- PostgreSQL and Redis reachable over local sockets.

## Fast path: local checkout on the same machine

If the checkout already exists where Muse runs, install from it directly:

```bash
cd <ytvid-muse checkout>
pnpm install --frozen-lockfile
pnpm muse:install     # private PostgreSQL/Redis, migrations, login agent
pnpm muse:demo        # synthetic end-to-end proof
pnpm muse:stop        # or pnpm muse:uninstall to remove the login agent
```

This writes `~/Library/LaunchAgents/com.ytvid.muse.plist` (macOS) and keeps
private state in `~/.ytvid-muse`. It does not clone GitHub or touch host
services.

## Steps (pinned public revision)

1. Fetch a pinned public revision (a commit SHA, never a branch):

   ```bash
   YTVID_MUSE_REVISION=<sha> YTVID_MUSE_REPOSITORY=https://github.com/<owner>/ytvid-muse \
     node scripts/muse/install.mjs --apply
   ```

   The installer clones anonymously into `$YTVID_MUSE_HOME/app`, checks out the
   pinned revision, runs `pnpm install --frozen-lockfile`, creates private
   directories (`bootstrap`, `data`, `downloads`, `logs`, mode 0700), and writes
   workspace-owned service units only with `--apply`.

2. Private state lives under the workspace root:

   | Path | Contents |
   | --- | --- |
   | `bootstrap/secrets.env` | `TOKENS_MASTER_KEY`, `MUSE_BRIDGE_SECRET`, `QUEUE_PREFIX` (0600, generated once, never printed) |
   | `bootstrap/manifest.json` | resources owned by this installation |
   | `bootstrap/units/` | workspace-owned service units |
   | `data/` | database and application state |
   | `downloads/` | per-occurrence source downloads |

3. Apply the database schema to a fresh database with the documented command;
   never use schema push:

   ```bash
   psql "$YTVID_MUSE_DATABASE_URL" -v ON_ERROR_STOP=1 \
     -f packages/shared/src/db/migrations/0001_init.sql
   ```

4. Run the whole stack locally for testing (workspace PostgreSQL/Redis,
   migrations, API, worker):

   ```bash
   export YTVID_MUSE_HOME="$PWD/.runtime-home"
   pnpm muse:start
   pnpm muse:status
   pnpm muse:demo     # synthetic Drive + due schedule + one worker pass
   pnpm muse:stop
   ```

5. Check real health and capability state:

   ```bash
   node scripts/muse/check.mjs --json
   node scripts/muse/preflight.mjs --json
   node scripts/muse/preflight.mjs --check telegram --json
   ```

   `PASS`, `FAIL`, and `UNTESTED` are distinct. A unit file existing is not
   health; a documented feature is not a capability.

## Private Space transport

The API listens on `127.0.0.1:4321` by default. When the Space executor runs as a
different unprivileged user, set `YTVID_MUSE_API_SOCKET` to a private path (for
example `<space>/server/private/api.sock`). The API then removes any stale socket,
binds there, and sets mode `0600`; no TCP port is exposed. The Space adapter must
sign a short-lived Muse context token and forward it as `x-muse-context`.

`GET /health` is unauthenticated liveness and reports `database`, `redis`, and
`worker` (worker heartbeat within the last two minutes). It never includes
connection details or secrets.

## Rerun, recovery, rollback

- Rerunning `install` preserves `secrets.env`, data, downloads, and the recorded
  ownership manifest, and never duplicates services, the database, or the queue
  prefix.
- `node scripts/muse/lifecycle.mjs recover` re-verifies required directories,
  secrets, and services after a supported runtime replacement.
- `node scripts/muse/lifecycle.mjs verify --test-only` performs read-only checks
  without reloading service units.
- Rollback targets only resources listed in `bootstrap/manifest.json`. Private
  data is retained unless deletion is separately requested.

## Not part of this installer

Rendering, composition, analytics, billing, public hosting, a new bot, an OAuth
broker, or a new server. The existing global Telegram gateway is the single
accepted external application service.
