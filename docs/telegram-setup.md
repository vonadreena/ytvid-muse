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

## Current local-parity prerequisite evidence

At 2026-12-12T15:31:02.530Z, a non-mutating GET of the documented existing
public gateway's `/health` returned HTTP 200, ok true, botConfigured true and
supportsPullLinks false. This is current capability evidence, not enrollment.
Read-only guest discovery found all four Telegram configuration values absent
or empty and no instance registration installed. No link or test message was
sent and no shared-service mutation was made.

The operator prerequisite remains the reviewed existing-gateway pull rollout
in docs/telegram-gateway-rollout.md, preserving legacy callback instances and
the same bot, followed by isolated pull-mode enrollment. Its production rollout
and control-plane actions require separate authorization; implementation apply
and healthy local services do not authorize them. Do not place shared
provisioning credentials in the installer, use PC bindings or create another bot.

Preflight now bounds health reads to eight seconds, rejects redirects/unsafe
configured URLs, requires strict boolean capability flags and bot health, and
redacts failed-request details. A local instance secret's presence does not
verify enrollment. The Telegram CLI returns exit 2 for untested prerequisites,
exit 1 for failed checks and exit 0 only for verified checks. The current CLI
cannot verify an operator registration from secret presence alone.

Task 5.1 remains incomplete: complete automatic preparation through approved
per-instance setup, private integration adapters and installed native behavior
is not established. The synthetic bootstrap tests verify blocked/diagnostic
behavior only. Downstream real linking/delivery remains gated by enrollment.
