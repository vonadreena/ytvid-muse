# ytvid-muse

A focused single-video YouTube scheduler that runs inside a Muse cloud computer.
Select one finished Google Drive video with its title and description, schedule
it, and let Muse upload it while your local computer is off.

## What it does

- Settings: secure YouTube/Drive connection setup and the existing Telegram bot
  Connect flow.
- Channels: add or reconnect owned YouTube channels.
- Schedule: one-time or recurring `single_video` uploads with explicit
  visibility and timezone, pause/start, and progress.
- Durable worker: Drive selection, resumable upload with checkpoints, and
  owner-bound notifications.

Not included: rendering, Multi File/Full Drive composition, analytics, billing,
a new bot, or a new server.

## Install

The installation skill is at `skills/install-ytvid-muse/SKILL.md`. It installs a
**pinned commit** of this public repository into Muse, performs secure setup, and
creates one private Space.

```bash
export YTVID_MUSE_HOME=<private workspace>
export YTVID_MUSE_REVISION=<commit sha>
export YTVID_MUSE_REPOSITORY=https://github.com/<owner>/ytvid-muse
node scripts/muse/install.mjs --apply
```

Then verify:

```bash
node scripts/muse/check.mjs --json
node scripts/muse/preflight.mjs --json
pnpm verify:muse -- --scenario install
```

## Install on this machine

```bash
pnpm install --frozen-lockfile
pnpm muse:install     # login service + private PostgreSQL/Redis + migrations
pnpm muse:demo        # synthetic end-to-end upload
pnpm muse:status
pnpm muse:uninstall   # remove the login service only
```

## Try it directly on this machine

The installer can run entirely inside a private workspace, with its own
PostgreSQL cluster and Redis instance — no host services, no Docker:

```bash
export YTVID_MUSE_HOME="$PWD/.runtime-home"
pnpm muse:start      # initdb, migrate, start PostgreSQL/Redis/API/worker
pnpm muse:status     # real health of the workspace processes
pnpm muse:demo       # create synthetic Drive fixtures + a due schedule,
                    # run one worker pass, print occurrences/outbox/uploads
pnpm muse:stop       # stop only this installation
```

`muse:demo` uses a development-only Google double
(`apps/worker/src/providers/dev-google.ts`) and refuses to run unless
`YTVID_MUSE_DEV_GOOGLE=1`. Generated state stays under `$YTVID_MUSE_HOME`
(`bootstrap/`, `data/`, `downloads/`, `logs/`) and is gitignored.

Real Google connections use the supported secure setup documented in
`docs/google-setup.md`; the workspace `.env` must never contain tokens.

## Development

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm test              # contracts + integration, synthetic only
pnpm test:contracts
pnpm test:integration
pnpm verify:public     # publication allowlist review
```

Node.js 22+ runs the TypeScript sources directly (type stripping); there is no
build step. The database schema is `packages/shared/src/db/migrations/0001_init.sql`
— apply it with a migration command, never schema push.

## Status

Release status is recorded in `docs/verification/README.md`. Live acceptance
inside Muse, Google/Telegram test identities, the clean public install, the
private scheduled upload, recovery, and the powered-off check are only claimed
when their evidence files record direct observation.
