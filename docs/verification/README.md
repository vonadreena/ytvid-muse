# Acceptance verification

Release status: **unverified**.

This matrix records direct evidence only. `Observed` means a command, test, or
provider result was executed and its output is recorded; `Unproven` means the
check cannot be completed from local automation; `Blocked` names the missing
authorization or resource.

Scenario ids match `pnpm verify:muse --scenario <id>`: `install`, `space-bridge`,
`google-transport`, `ui`, `telegram-connect`, `clean-install`,
`scheduled-upload`, `recovery`, `power-off`.

| Scenario | Status | Evidence |
| --- | --- | --- |
| `install` — scaffold, lockfile, pinned tools | Observed | `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm test` (95 pass), `pnpm verify:public`, and `tests/integration/installer.test.ts` |
| Schema and invalid mode/metadata rejection | Observed | `tests/integration/schema.test.ts` on an isolated PostgreSQL engine; `0001_init.sql` applied to a fresh local PostgreSQL 16 database (`psql -v ON_ERROR_STOP=1`; 12 tables) |
| Selected source resolution (legacy + TXT bundles) | Observed | `tests/integration/drive-source.test.ts` with a synthetic Drive transport |
| Resumable upload recovery, no duplicate upload | Observed | `tests/integration/upload-recovery.test.ts` (308, lost response, changed input, already-complete) |
| Occurrence scheduling, locks, restarted scanners | Observed | `tests/integration/scheduler.test.ts` with an injected clock |
| Owner-bound notification outbox | Observed | `tests/integration/notifications.test.ts` |
| Telegram pull binding and ack ordering | Observed (local) | `tests/integration/telegram-link.test.ts` against a gateway fixture; `integrations/telegram-gateway` unit tests |
| Gateway pull extension | Observed (local) | `pnpm test` (18), `pnpm typecheck`, `pnpm deploy:dry-run`; local D1 migrations applied (`0001`–`0003`), and a legacy row inserted before/after `0003` kept `callback_url` plus `delivery_mode='callback'` |
| Bridge contract and owner rejection | Observed (contract) | `tests/contracts/space-bridge.test.ts`; Muse desktop execution **unproven** |
| Installer/lifecycle idempotency and secret preservation | Observed | `tests/contracts/lifecycle.test.ts`, isolated `.test-home` install with 0700 directories and preserved `secrets.env` |
| Publication file set and new-repository history | Observed | `pnpm verify:public`, `tests/contracts/publication.test.ts`, `git ls-tree -r --name-only 783298e` (97 files), anonymous `git clone --depth 1` of the public repository, `git rev-list --count 783298e` = 1 |
| `google-transport` — credential transport and real upload | Blocked | Installed revision `9f94826` reaches OAuth start and returns `GOOGLE_CLIENT_ID/SECRET` missing; no consent or upload observed |
| `space-bridge` — bridge inside Muse desktop | Observed (read/write) | Existing private Space, signed `getOverview` 200, credential label mutation persisted; live forged-owner rejection still not exercised |
| `telegram-connect` — Connect through the deployed bot | Blocked | Requires deployment authorization plus operator instance enrollment |
| `clean-install` — install from the public repository | Partially observed | Public repository https://github.com/vonadreena/ytvid-muse. From a fresh anonymous `git clone --depth 1`: `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm test` (95 pass), `pnpm verify:public`, and `node scripts/muse/install.mjs --no-fetch` into a new empty workspace (11 passed, 0 failed, manifest and 0600 secrets created). Fresh-namespace execution inside Muse remains unproven |
| `scheduled-upload` — private delayed upload with desktop closed | Blocked | UI and scheduler are installed, but no Google channel/Drive consent or dedicated synthetic Drive video exists |
| `recovery` — interrupted upload in the guest | Blocked | Depends on clean install |
| `power-off` — powered-off local computer | Blocked | Requires the user to power off the local computer while an occurrence is armed; not simulated |

## Commands executed

```bash
cd ../ytvid-muse
pnpm install --frozen-lockfile
pnpm lint
pnpm test
pnpm test:contracts
pnpm test:integration
pnpm verify:public
cd integrations/telegram-gateway && pnpm typecheck && pnpm test && pnpm deploy:dry-run
```

Do not change the release status above until every `Blocked`/`Unproven` row has
direct evidence recorded in its own file under `docs/verification/`.
