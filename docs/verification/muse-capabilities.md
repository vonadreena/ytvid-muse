# Muse capability evidence

Status: partially observed. Every row states exactly what was executed and what
remains unproven. A missing package is an observation, not proof of
incompatibility. No whole-VM reboot/reset was performed.

| Capability | Evidence | Status |
| --- | --- | --- |
| Node.js, pnpm, git, ffprobe present | `node scripts/muse/preflight.mjs --json` on the development host: `node 24.20.0`, `pnpm 10.29.3`, `git 2.54.0`, `ffprobe 8.0.1` | Observed on the development host, not inside a Muse guest |
| Private workspace directories | `install()` creates `bootstrap/`, `data/`, `downloads/`, `logs/` with mode 0700 and a `bootstrap/secrets.env` at 0600, preserving existing content on rerun (`tests/contracts/lifecycle.test.ts`; verified via `ls -ld` on `.test-home`) | Verified locally |
| Local PostgreSQL/Redis connectivity | Preflight probes `pg_isready`/`psql` and `redis-cli ping`. On this host: Redis returned `PONG`; PostgreSQL was initially absent, then an isolated PostgreSQL 16 cluster on a Unix socket answered `pg_isready` and `select 1` | Probe verified; guest execution unproven |
| Service dependency order and restart | `scripts/muse/lifecycle.mjs` writes `PostgreSQL, Redis → API → worker` units with `Restart=on-failure`, `NoNewPrivileges`, `WantedBy=default.target`; ordering asserted in tests | Unit shape verified locally; guest `systemctl` behaviour unproven |
| Workspace-owned rehydration | `bootstrap/manifest.json` records owned resources; `install`/`recover` rerun without duplicating directories, services, database or queue identity and never replaces `secrets.env` | Verified locally |
| Space/backend bridge | Contract in `apps/muse-space/bridge-contract.md`; authenticated read/mutation and forged-owner rejection covered by `tests/contracts/space-bridge.test.ts` | Contract verified locally; Muse desktop execution unproven |
| Google credential transport | `ProviderTransport` seam; per-request surrogate, allow-listed HTTPS hosts, redirects disabled, bounded reads (`tests/contracts/provider-transport.test.ts`) | Adapter verified locally; secure capture/consent and real upload unproven |
| Telegram gateway readiness/pull | Deployed gateway `GET /health` returned `{"ok":true,"botConfigured":true}` with no `supportsPullLinks`, so `--check telegram` reports readiness `passed` and pull capability `failed` | Observed; pull extension not deployed |
| Effective resource limits | Not measured; no host memory figure is treated as a guest process limit | Untested |

## Exact commands

```bash
node scripts/muse/preflight.mjs --json
TELEGRAM_GATEWAY_URL=<gateway> node scripts/muse/preflight.mjs --check telegram --json
node scripts/muse/lifecycle.mjs verify --test-only
node scripts/muse/check.mjs --json
pnpm test:contracts
```

The deployed-gateway observation above is real but read-only. Run the remaining
commands inside the authorized Muse test namespace and replace each
`Unproven`/`Untested` row with the observed result. Do not mark a row verified
from documentation or from this file alone.
