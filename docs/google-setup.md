# Google configuration and consent

Status: implementation ready; live consent blocked until the private Google
OAuth client is configured. This document is the operator setup for the
single-user Muse installation.

## Configuration boundary

The OAuth application client is supplied once through the private runtime
environment, never through the Space, chat, action arguments, logs, or the public
repository:

```text
GOOGLE_CLIENT_ID=<desktop/web OAuth client id>
GOOGLE_CLIENT_SECRET=<OAuth client secret>
TOKENS_MASTER_KEY=<64 hex characters>
```

On the first `Connect Google` request for a credential, the runtime copies the
client id/secret into that credential row encrypted with `TOKENS_MASTER_KEY`.
Later requests use the encrypted per-credential values. A Space read never
returns them. There is deliberately no client-secret field in the Space.

## Consent transport

The installed installation uses the existing public OAuth broker when these
private values are present:

```text
GOOGLE_OAUTH_BROKER_URL=https://auth.nganuin.com
GOOGLE_OAUTH_BROKER_API_KEY=<installation broker key>
GOOGLE_OAUTH_INSTALLATION_ID=<unique 3-64 character id>
```

The Google Cloud OAuth client must authorize the broker redirect URIs:

```text
https://auth.nganuin.com/channels/auth/google/callback
https://auth.nganuin.com/drive/auth/google/callback
```

Flow:

1. Settings creates a non-secret credential label and calls
   `GET /oauth/google/start?credentialId=<id>`.
2. The runtime creates a one-time broker session and returns its `url`,
   `sessionId`, and `mode: "broker"`.
3. The user opens the URL and completes Google consent. The broker stores the
   one-time code and redirects to the guest callback if reachable.
4. The runtime polls the broker session, validates the signed local state and
   provider, consumes the code once, exchanges it, and verifies the account
   identity.
5. YouTube creates the owned channel row from `youtube/v3/channels?mine=true`;
   Drive creates the owned account from the verified account email. The
   connection stores `grant_verified_at`, granted scopes, authorizing email, and
   its own `connection_ref`; tokens are encrypted and keyed by that reference.
6. `GET /oauth/google/status?credentialId=<id>&sessionId=<id>` returns
   `pending` until the code is stored. A broken browser redirect does not lose
   the consent because the broker retains the code and the runtime polls it.

Without broker configuration the runtime falls back to a direct loopback
callback. That mode only works when the browser can reach the guest's
`GOOGLE_REDIRECT_URI`; a separate local PC browser cannot.

## Required Google Cloud setup

1. Create an OAuth client in the user's project with the Drive read scope and
   YouTube upload/channel identity scopes.
2. Add the broker redirect URIs above.
3. Put the client id/secret and broker values into the private runtime
   `bootstrap/runtime.env` (mode 600) inside the guest. Do not paste them into
   the Muse conversation or commit them.
4. Restart only the owned API service and verify `/health` over TCP and the Unix
   socket.
5. In Settings create `google_youtube` and `google_drive` labels and press
   `Hubungkan Google` for each. The verified channel and Drive account appear
   automatically in Channels and the schedule selectors.

## Current blocker

The installed runtime reports:

```text
Google belum terhubung: GOOGLE_CLIENT_ID/SECRET belum diatur di env privat runtime.
```

No Google consent, channel identity, Drive account, or upload is verified until
the operator supplies that private client configuration. Do not ask for the
values in chat and do not substitute typed channel ids for a verified grant.

## Safety

- Tokens are AES-256-GCM encrypted at rest and never returned to the Space.
- The worker resolves the schedule's owner/channel/Drive/credential on every
  operation; there is no global latest-account fallback.
- Refresh rotation is persisted against the exact selected connection; a
  revoked or rebound connection fails closed.
- Test uploads must use a dedicated private channel and synthetic Drive folder.
