# Google setup

YouTube and Drive connections use Muse's supported credential facility. No OAuth
broker, public callback origin, or pasted token is part of this installation.

## Design

- `credential_configs` stores only a non-secret `label`, the `provider`, an
  opaque `connection_ref`, and a status (`incomplete|connected|needs_reauth|revoked`).
- `google_connections` and `drive_accounts` bind an owner to a provider account
  id. Reconnecting the same account updates the existing row, so a channel or
  Drive account never duplicates.
- Secrets, grants, and refresh ownership stay in the credential facility. The
  runtime requests a short-lived surrogate per request through the
  `ProviderTransport` seam (`packages/shared/src/transport.ts`); request
  surrogates are never persisted as refresh tokens.

## Installation configuration

Add the user's own OAuth client to the private `bootstrap/runtime.env` (never to
this repository):

```text
GOOGLE_CLIENT_ID=<oauth client id>
GOOGLE_CLIENT_SECRET=<oauth client secret>
GOOGLE_REDIRECT_URI=http://127.0.0.1:4321/oauth/google/callback
```

Use a Google Cloud **Desktop app** client and add the loopback redirect URI above.
The client secret stays in the private workspace file.

## Steps in Muse

1. Open Settings and choose the YouTube or Drive provider.
2. Complete secure capture for that provider. Use a distinct configuration per
   account; do not reuse one across owners.
3. If Muse requires a full browser for Google consent, follow the user-initiated
   handoff link and return. Consent completion binds to the requesting owner and
   the selected configuration; an expired, replayed, or cross-owner result is
   rejected and requires a new attempt.
4. Channels → Add channel authorizes a YouTube channel through the Google
   configuration, then selects a Drive account for sources.
5. Verify status: Settings shows the non-secret label and connection state, and
   dependent actions are blocked while a configuration is incomplete.

## Required Google Cloud configuration

If the supported consent flow needs a Google Cloud client, create it in the
user's own project with the Drive read scope and YouTube upload scope, and use
the redirect URI that the proven Muse consent flow reports. This setup is a user
action; the installer cannot silently provision it.

## What the runtime does

`GET /oauth/google/start?credentialId=<id>` returns a Google consent URL. The
state is HMAC-signed with the workspace secret, expires in 10 minutes, and binds
the result to the requesting owner and credential. The loopback callback
(`/oauth/google/callback`) exchanges the code, encrypts the access/refresh tokens
with `TOKENS_MASTER_KEY` in `google_oauth_tokens`, and marks the credential
connected. The worker decrypts a token only when making an approved request and
refreshes it on expiry; no token is returned to the Space, logged, or committed.

## Evidence

Record redacted results only: account labels, statuses, selected file names, and
provider response codes. Never record tokens, authorization codes, raw session
URLs, or e-mail addresses.
