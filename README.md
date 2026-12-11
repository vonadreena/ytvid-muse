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
