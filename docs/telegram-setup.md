# Telegram setup

The Muse installation uses the existing global Telegram gateway and bot. It
never installs a bot poller, changes the deployed webhook, or asks the user for a
bot token or chat ID.

## Operator steps (one per installation)

1. Inspect gateway readiness and capabilities read-only:

   ```bash
   TELEGRAM_GATEWAY_URL=https://<existing-gateway> node scripts/muse/preflight.mjs --check telegram --json
   ```

   `supportsPullLinks=true` means the gateway can persist one-time link
   completions for outbound retrieval. When it is `false`, setup remains
   incomplete and an authorized gateway extension is required; the installer
   must not create a replacement gateway.

2. Provision an isolated test/instance registration through the gateway's
   operator control plane and place only these values in the private
   `bootstrap/secrets.env` (0600):

   ```text
   TELEGRAM_GATEWAY_URL=https://<existing-gateway>
   TELEGRAM_INSTANCE_KEY=<operator-issued instance key>
   TELEGRAM_INSTANCE_SECRET=<operator-issued per-instance secret>
   TELEGRAM_BOT_USERNAME=<non-secret bot username>
   ```

   The shared provisioning secret and the global bot token stay in the gateway
   control plane. They must never appear in this workspace, the public
   repository, logs, or conversation.

## User flow

1. Settings → Connect Telegram calls `POST /telegram/link`; the API returns a
   one-time `t.me/<bot>?start=<token>` deep link (15 minutes).
2. The user opens the link and presses Start. The gateway stores a link
   completion for the instance.
3. The worker's pull consumer retrieves unacknowledged completions, binds the
   chat to the requesting owner idempotently, then acknowledges. A restart
   before acknowledgement repeats the binding safely; expired, replayed, or
   cross-instance completions are rejected.
4. The Space shows the binding and can send a test notification.

## Notifications

Success and terminal-failure notifications are queued in `notification_outbox`
and delivered through `POST /send` with the instance secret. Delivery retries
never re-run an upload, and only the binding for the occurrence's owner is used.
