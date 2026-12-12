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

## macOS development demo (local computer only)

For the macOS development demo only:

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

One Fastify application serves both loopback TCP (`127.0.0.1:4321`) and the
private Unix socket. The socket uses mode `0660` and an explicitly verified
executor group via `YTVID_MUSE_SOCKET_GID`. The default is `0660`; the observed
Muse executor required the explicit `YTVID_MUSE_SOCKET_MODE=666` override because
its effective group mapping did not match the guest group. Signed owner context
is still mandatory for authenticated routes. No directory permissions are broadened.
Parent directory traversal and actual
signed Space access must be tested separately; a root curl is insufficient.
Live sockets, foreign owners and unsafe stale paths are refused. The Space
adapter signs short-lived owner context tokens as `x-muse-context`.

`GET /health` is unauthenticated liveness and reports `database`, `redis`, and
`worker` (worker heartbeat within the last two minutes). It never includes
connection details or secrets.

## Existing Linux Muse installation recovery

Use `scripts/muse/linux-recover.ts` for the existing Linux guest installation.
Do not run the macOS demo, `muse:start`, old `install`, or `bootstrapServices`
for unattended recovery: they can initialize state, apply SQL or rewrite env.

```bash
node scripts/muse/linux-recover.ts inspect <canonical-checkout> <existing-state-root> <space-private-directory> <executor-group-id>
node scripts/muse/linux-recover.ts recover <canonical-checkout> <existing-state-root> <space-private-directory> <executor-group-id>
```

Run as guest root after reading the current runtime documentation. The helper
validates existing cluster identity, directories, keys, local ports and socket
configuration. Missing prerequisite binaries are blocked: restore them only
through supported guest package management, with one package transaction at a
time. No pnpm is required when the existing dependency tree is intact.

Four foreground systemd services run as the verified PostgreSQL owner, use
installation-only `BindPaths` aliases under `/run/ytvid-muse`, and preserve the
original env files byte-for-byte. Canonical unit files persist under
`bootstrap/linux-units`; symlinks register them in the guest `default.target`.
`recover` serializes through kernel flock and has a 150-second total limit.
Unexpected registrations/port owners cause a blocked result, never adoption or
PID-based termination. Always verify signed Space `getOverview` afterwards.

See [runtime-recovery.md](runtime-recovery.md) for detector registration,
intentional stop and evidence limits. Rollback stops only this installation's
four owned units and retains all data and private files. It requires separate
authorization if requested outside an approved test.

## Not part of this installer

Rendering, composition, analytics, billing, public hosting, a new bot, an OAuth
broker, or a new server. The existing global Telegram gateway is the single
accepted external application service.

## Existing-only compatibility migration

For an existing installation, review `packages/shared/src/db/migrations/0003_local_parity.sql`
first. It adds configuration/grant fields, nullable source/YouTube/timing fields,
notification preferences and a checksum ledger. It does not execute the initial
schema or rewrite any original record, visibility, due time or upload checkpoint.
No native enum addition is used.

Inspection is the default and runs a read-only database transaction:

```bash
node scripts/muse/migrate-existing.ts --root <canonical-private-state-root> --inspect
```

The report contains pending version/checksum pairs and an `inspection` digest,
with no configuration or row contents. Inspect the named SQL and retain that
digest. Missing schema, private keys, or canonical owner-only configuration
blocks the command; never rerun initialization as repair.

For an authorized existing-guest upgrade, quiesce only the installation's owned
API/worker after checking unrelated work, using the existing STOPPED lifecycle
marker to suppress recovery. Preserve its prior state. Then apply the reviewed
plan with the digest from inspection:

```bash
node scripts/muse/migrate-existing.ts --root <canonical-private-state-root> --apply --existing-only --inspection <inspection-digest>
```

Application requires STOPPED to exist. The operator must verify the owned
services are quiesced; a marker alone does not prove this. The helper never
starts/stops services or changes that marker. A dedicated database connection
serializes upgrades in a transaction and rechecks schema/history/checksums.
Changed schema or SQL invalidates the digest. Reinspect before a rerun; an
already applied version with a matching checksum is a no-op. Restore the prior
lifecycle state and verify TCP/socket and signed Space access after upgrading.

`--test-pglite` is only an isolated regression adapter: it requires an explicit
synthetic fixture marker and an already initialized PGlite cluster. It refuses
missing test state and must never be used for an installed PostgreSQL cluster.

## Provider prerequisite gates

Current Google setup is blocked until a supported secure capture-to-runtime
channel is proved; see google-setup.md. Do not add ordinary action secret inputs
or use PC-loopback as a cloud consent return. Current Telegram setup is blocked
by missing pull capability and per-instance enrollment; see telegram-setup.md
and the reviewed existing-gateway rollout. Neither gate can be resolved by
rerunning initialization, creating labels, replacing the Space or asserting
health. Telegram preflight exit 2 indicates unverified setup. No shared-service
production deployment is included in an implementation apply request.

Migration `0004_connection_token_binding.sql` adds a nullable token reference to
each Google connection. Apply it through the same inspected existing-only path
after 0003. It leaves legacy connections unverified/unbound; a later legitimate
consent must establish that account's grant. Do not fill it from a global latest
credential or a PC token. Worker execution now requires a verified selected grant
and its encrypted per-credential configuration, even for an old connected badge.
