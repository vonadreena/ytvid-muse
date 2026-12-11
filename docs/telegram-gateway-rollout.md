# Telegram gateway rollout

Target: the existing deployed `telegram-gateway-cloudflare` Worker and its D1
database. This document prepares a reviewed, additive rollout. Applying it to
production requires separate explicit authorization; nothing here deploys.

## Exact source diff

Derived from `SOURCE/cloudflare/telegram-gateway` at
`fbfb8aa9fc960d15ae2a933f2c9039bc21913eb1` and adapted in
`integrations/telegram-gateway/`:

| Area | Change |
| --- | --- |
| `migrations/0003_telegram_gateway_pull.sql` | Adds `delivery_mode TEXT NOT NULL DEFAULT 'callback'` to `telegram_gateway_instances`; adds `telegram_link_completions(completion_id, instance_key, token_hash UNIQUE, chat_id, username, display_name, completed_at, expires_at, acknowledged_at)` plus two indexes |
| `src/index.ts` instance registry | Reads `delivery_mode`; pull instances may have an empty callback URL; revoked rows still fail closed; legacy static config untouched |
| `src/index.ts` provisioning | Accepts `deliveryMode: "callback" \| "pull"`; callback mode still requires a valid callback URL; idempotent `ON CONFLICT` upsert |
| `src/index.ts` webhook | Pull instances persist a hashed-token completion instead of calling back; Telegram update claims prevent duplicate completions |
| `src/index.ts` new routes | `POST /link-completions/pull`, `POST /link-completions/ack` (instance-authenticated, bounded, own-instance only) |
| `src/index.ts` revocation | Deletes pending one-time links and unconsumed completions for the instance; secret no longer authenticates |
| `src/index.ts` readiness | `/instances/verify` and `/health` additionally report `supportsPullLinks` (non-secret) |

No webhook URL, bot token, or bot identity changes.

## Compatibility

`pnpm test` (18 tests) covers: legacy callback registration and delivery
unchanged; pull registration without a callback URL; one completion per link
even with a replayed Start update; pull scope and bounding; idempotent
acknowledgement; cross-instance pull/ack rejection; unknown completion `404`;
revocation; idempotent provisioning; capability flags; and an additive-migration
assertion that legacy instance rows and URLs survive.

## Local verification

```bash
cd integrations/telegram-gateway
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm deploy:dry-run
```

Migration check against a local D1 copy containing legacy records:

```bash
pnpm db:migrate:local          # applies 0001, 0002, 0003 to the local D1
```

Expected after `0003`: `SELECT instance_key, callback_url, delivery_mode FROM
telegram_gateway_instances` shows every pre-existing row with
`delivery_mode = 'callback'` and its original URL.

## Deployment (requires explicit authorization)

1. Obtain approval to deploy this Worker and apply the migration to its D1.
2. Apply `0003` (additive) before deploying the new Worker code.
3. Deploy the reviewed revision; confirm `GET /health` reports the same
   `botConfigured` value and `supportsPullLinks: true`.
4. Have the operator provision one isolated test instance (`deliveryMode:
   "pull"`) with its own secret; keep the provisioning secret out of Muse.
5. Run `pnpm verify:muse -- --scenario telegram-connect` and record redacted
   delivery evidence.

## Rollback

- Re-deploy the previous Worker revision. Callback instances are unaffected
  because `delivery_mode` defaults to `callback`.
- Disable pull for the test instance by revoking its instance record; legacy
  instances keep working.
- Do not drop `telegram_link_completions` or the column destructively. Leave the
  additive schema in place.

## Status

- Reviewed source, tests, dry-run: complete in `integrations/telegram-gateway/`.
- Production deployment and test-instance enrollment: **not performed**. Task
  3.3 remains incomplete until that authorization exists.
