# Skill verification

Status: partially verified (not Muse-verified).

## What was executed

From a fresh anonymous clone of https://github.com/vonadreena/ytvid-muse:

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm test
pnpm verify:public
YTVID_MUSE_HOME=<new empty directory> \
YTVID_MUSE_REVISION=<clone HEAD> \
YTVID_MUSE_REPOSITORY=https://github.com/vonadreena/ytvid-muse \
node scripts/muse/install.mjs --no-fetch
```

Observed: 95 tests passed; the public allowlist check passed; the installer
created `bootstrap/`, `data/`, `downloads/`, `logs/` (0700) and
`bootstrap/secrets.env` (0600); the health summary reported
`11 passed, 0 failed, 0 untested` on this host (Redis reachable, isolated local
PostgreSQL reachable). Rerunning the installer preserved the secrets file.

## What is not verified

- Discovery of the installed skill from a **fresh Muse conversation** was not
  observed; no Muse desktop/guest was reachable from this environment.
- `git clone` of the public repository *inside the guest* was not executed.
- The `--scenario install` and `--scenario clean-install` evidence in Muse is
  still missing.

## How to complete

Open Muse desktop in the authorized test namespace, start a fresh conversation,
ask to install ytvid from the public repository, and run the commands above
inside the guest. Record the exact revision, the discovered skill path, and each
check result here, then change the status line to `Status: verified`.
