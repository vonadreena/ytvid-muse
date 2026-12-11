---
name: install-ytvid-muse
description: Install, configure, and verify the focused ytvid scheduler inside a Muse cloud computer. Use when the user asks to install, update, repair, or check ytvid in Muse.
license: MIT
compatibility: Muse cloud computer with Node.js 22+, pnpm 10, git, ffprobe, and local PostgreSQL/Redis.
---

# Install ytvid in Muse

Install a pinned public revision of `ytvid-muse` into the user's Muse cloud
computer, configure it through secure setup, create or update one Space, and
report real health. No conversation history, embedded credentials, or access to
any private repository is required.

## Discover the current environment first

Paths in Muse are attested by the running environment, not by memory. Discover
them before acting:

1. Read the guest runtime docs available on the machine (for example files under
   the user's home `docs/` directory and installed skill directories) and locate
   the current custom-skill directory and Space creation surface.
2. Confirm the workspace root with the user; default to a private directory
   inside the guest home (never `/` or the home directory itself).
3. Do not assume a fixed mount, port, or skill path that contradicts what the
   environment reports. If discovery fails, stop and report the blocked step.

## Install from the local checkout (fastest on this machine)

When the application checkout already exists on the machine running Muse, use it
directly — no clone, no network fetch:

```bash
cd <local ytvid-muse checkout>
pnpm install --frozen-lockfile
pnpm muse:install     # private PostgreSQL/Redis + migrations + login service
pnpm muse:demo        # synthetic end-to-end upload proof
pnpm muse:status      # real API/PostgreSQL/Redis health
```

`muse:install` writes a user LaunchAgent (`com.ytvid.muse`) that starts the
runtime at login, with private state under `~/.ytvid-muse` (override with
`YTVID_MUSE_HOME`). Reruns preserve secrets, schedules, and checkpoints.
`pnpm muse:uninstall` removes only the LaunchAgent.

## Install from the public repository (other machines)

```bash
export YTVID_MUSE_HOME=<private workspace>
export YTVID_MUSE_REVISION=<40-character commit SHA>
export YTVID_MUSE_REPOSITORY=https://github.com/<owner>/ytvid-muse
node scripts/muse/install.mjs --apply
```

- The revision must be a commit SHA. Branches and tags are rejected.
- `install.ts` clones anonymously, checks out the pinned revision, runs
  `pnpm install --frozen-lockfile`, creates private directories and secrets, and
  (with `--apply`) writes only workspace-owned service units.
- Apply the schema with `packages/shared/src/db/migrations/0001_init.sql` against
  a fresh local database; never use schema push.

## Configure securely

- Google: use Muse's supported credential capture and consent. If a full browser
  is required, hand off with a user-initiated link and return through the
  supported result. Never paste tokens, redirect URLs, or authorization codes
  into chat, files, or logs.
- Telegram: `docs/telegram-setup.md`. Requires an operator-issued per-instance
  key/secret; never ask for the bot token or a chat ID.

## Create or update the Space

Build one private Space with Settings, Channels, and Schedule using the current
Muse interface and the action contract in `apps/muse-space/bridge-contract.md`.
Rerun updates the existing Space; it must not create a second Space, scheduler,
service set, or Telegram registration.

## Verify and report

```bash
node scripts/muse/check.mjs --json
node scripts/muse/preflight.mjs --json
node scripts/muse/preflight.mjs --check telegram --json
pnpm verify:muse -- --scenario install
```

Report the installed revision, each check as `passed`, `failed`, or `untested`,
and any blocked step with its exact error. Never report a capability that was
not observed, and keep the release status `unverified` until the clean
installation, private scheduled upload, Telegram link, and recovery checks have
direct evidence. Do not claim a desktop-close test proves the local computer was
powered off.

## Repair and rollback

- Rerun `install.ts` to repair; private state is preserved.
- `node scripts/muse/lifecycle.mjs recover` re-verifies directories, secrets, and
  services.
- Rollback stops only resources in `bootstrap/manifest.json`, retains private
  data, and revokes only this installation's Telegram instance when authorized.
