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

## macOS development demo only

The following LaunchAgent flow is for a local macOS development demo. For an
existing Linux Muse guest, use the recovery section below instead:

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

- Google: first prove supported credential capture and delivery to the existing
  runtime. Current Space documentation/SDK discovery has not established
  Vault-to-local-runtime delivery for OAuth client configuration; ordinary action
  payloads must not carry client secrets. If unavailable, stop this branch and
  report the capability blocker from docs/google-setup.md. Do not request raw
  values in chat, code, logs or environment files. A supported browser return via
  the existing broker is a separate required proof; PC-loopback is insufficient.
- Telegram: read docs/telegram-setup.md and the existing-gateway rollout plan.
  Require healthy bot, advertised pull capability and authorized per-instance
  enrollment; reuse existing registration and bindings. Missing setup is
  incomplete, not readiness. Do not add a Telegram credential-label/token/chat-ID
  form. Keep global bot and shared provisioning secrets in the operator control
  plane; the public installer must never use them or deploy the shared gateway.
  Preflight's Telegram exit 2 means unverified prerequisites, not successful setup.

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

- Existing Linux installation: read `docs/runtime-recovery.md`, rediscover the
  checkout/state/Space-private paths and executor group, then run
  `node scripts/muse/linux-recover.ts inspect <app> <root> <private> <gid>` and
  `node scripts/muse/linux-recover.ts recover <app> <root> <private> <gid>` as
  guest root. Preserve guest patches. Never run the initialization installer,
  migrations or demo bootstrap for unattended repair.
- The recovery helper validates existing state, serializes attempts and restores
  four owned systemd units. `bootstrap/STOPPED` suppresses recovery; do not remove
  it without an explicit resume request. Missing binaries may be restored only
  through supported guest package management. Verify full TCP/socket health and
  signed Space `getOverview` after repair.
- Register a single supported secret-free Muse detector only after dry-run:
  about 60 seconds, failure-only wake, 15-minute retry cooldown, clear on health,
  no recurring AI cron. Read current hook helper signatures before writing its
  thin platform adapter. Do not assume poller re-registration after replacement
  until observed.
- Rollback stops only resources in `bootstrap/manifest.json`, retains private
  data, and revokes only this installation's Telegram instance when authorized.
