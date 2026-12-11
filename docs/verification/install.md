# Install scenario

Status: verified for the workspace-local installation.

## Executed

```bash
cd <candidate checkout>
pnpm install --frozen-lockfile
pnpm lint
pnpm test
pnpm verify:public
YTVID_MUSE_HOME=<new private directory> node scripts/muse/install.mjs --no-fetch
node scripts/muse/check.mjs --json
```

Observed on the development host:

- 95 tests passed (40 contract, 55 integration).
- Public allowlist check passed (15 allowlist entries, no private files, no
  credential-like values).
- Installer created `bootstrap/`, `data/`, `downloads/`, `logs/` with mode 0700
  and `bootstrap/secrets.env` with mode 0600; `manifest.json` recorded six owned
  resources.
- Rerun preserved the secrets file and did not duplicate directories, services,
  database, or queue identity (`tests/integration/installer.test.ts`).
- `check.mjs` reported the private state and live Redis/isolated PostgreSQL
  connections; the local API `/health` still requires a separate API process.

## End-to-end local run (verified)

`pnpm muse:demo` on a fresh `.runtime-home` executed:

1. `initdb` + private PostgreSQL cluster on `127.0.0.1:55432`, Redis on `56379`.
2. Migrations `0001_init.sql` and `0002_runtime.sql`.
3. API on `127.0.0.1:4321` and worker processes; `GET /health` returned
   `{"ok":true,"database":"reachable"}`.
4. Synthetic Drive fixtures plus one due `single_video` schedule created through
   the authenticated API.
5. One worker scan: `{"materialized":1,"claimed":1,"completed":1,"failed":0}`,
   occurrence `completed`, an `upload_success` notification row, and the uploaded
   `dev-*.mp4` written by the synthetic provider.

## Fresh public clone (verified)

A `git clone` of https://github.com/vonadreena/ytvid-muse into an empty
directory, followed by `pnpm install --frozen-lockfile` and `pnpm muse:demo`,
produced the same result: one materialized occurrence, one completed private
upload (`dev-*.mp4`), and one `upload_success` outbox row.

## Restart persistence (verified)

After `pnpm muse:stop` (processes + `pg_ctl stop -m fast`) and a fresh
`pnpm muse:start`, `pnpm muse:status` reported API/PostgreSQL/Redis healthy and
the database still held the same schedule, completed occurrence, and
`upload_success` outbox row. No duplicate occurrence was created.

## Not covered here

Guest service activation (`systemctl` inside Muse), the guest PostgreSQL/Redis
instances, and the real API/worker processes. Those belong to the Muse
capability check, not to this scenario.
