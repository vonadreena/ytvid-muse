# Telegram connect

Status: blocked.

The deployed gateway at https://ytvid-telegram-gateway.nganuin.workers.dev
reports `botConfigured: true` and **no** `supportsPullLinks`; pull delivery is not
deployed. Enrolling a test instance also requires an operator-issued per-instance
secret.

Complete with: explicit authorization to deploy `integrations/telegram-gateway`
with `0003_telegram_gateway_pull.sql`, operator enrollment of an isolated
instance, then Connect → existing bot → Start in Muse and
`pnpm verify:muse --scenario telegram-connect` with redacted delivery evidence.
