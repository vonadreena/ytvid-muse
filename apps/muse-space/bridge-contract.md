# Muse space bridge contract

A Muse Space server action is the only UI entry point. It never opens the
database or calls Google/Telegram directly. It builds an action request, attaches
a short-lived Muse context token, and sends it to the local runtime over a local
transport. The runtime verifies the token, resolves the owner, and dispatches the
action.

The UI half lives in `bridge.ts` (verification) and `ui/actions.ts` (versioned
action bodies). The runtime dispatcher is injected by the host process.

## Transport

The UI depends on one seam:

```ts
interface BridgeTransport {
  send(request: BridgeRequest): Promise<BridgeResponse>;
}
```

The production transport is a Unix-domain socket owned by the local runtime.
Messages are one JSON object per frame; the socket carries no HTTP headers and
no cookies. `createInProcessTransport(handle)` implements the same contract for
tests and the prototype. The transport is intentionally not part of the action
contract: either side can be replaced without changing the payloads below.

## Context token

Header/field name: `contextToken`. The local runtime mints it right before the
server action runs:

```
payloadPart = base64url(JSON.stringify({ ownerId, issuedAt, nonce }))
signature   = base64url(HMAC-SHA-256(secret, payloadPart))
token       = `${payloadPart}.${signature}`
```

- `ownerId` — the verified Muse owner id (never supplied by the page).
- `issuedAt` — epoch milliseconds.
- `nonce` — at least 16 random bytes, base64url encoded.
- `secret` — the workspace secret shared by the Space action host and the local
  runtime. It is never sent over the transport.

Verification rules (`verifyContextToken`):

1. Token is present and has exactly two dot-separated parts.
2. The HMAC matches using a constant-time comparison.
3. The payload decodes to `{ownerId, issuedAt, nonce}` with non-empty strings and
   a finite `issuedAt`.
4. `now - issuedAt <= 5 minutes` (configurable). Tokens dated more than 60 seconds
   in the future are rejected.
5. The nonce has not been seen before. Accepted nonces are remembered until the
   token's expiry window closes.

Any failure produces `401` with `code: "BRIDGE_UNAUTHORIZED"`. The response
never echoes the token, the secret, or the payload.

## Request

```json
{
  "contextToken": "<payload>.<signature>",
  "body": {
    "ownerId": "optional echo, never trusted",
    "action": "schedule.create",
    "input": { }
  }
}
```

- `body.action` must be a dotted lowercase name (`/^[a-z][a-z0-9]*(?:[._][a-z0-9]+)*$/i`).
- `body.input` is action-specific; see `docs/muse-ui.md` for the versioned action
  table.
- `body.ownerId` is optional. If present it must equal the verified owner. It is
  compared only; the dispatcher always receives the verified owner id.

The runtime dispatcher has the shape:

```ts
type BridgeDispatcher = (input: {
  ownerId: string;   // verified, from the token
  action: string;
  input: unknown;
}) => Promise<unknown>;
```

## Response

Success:

```json
{ "ok": true, "data": { } }
```

Failure:

```json
{
  "ok": false,
  "status": 403,
  "error": { "code": "OWNER_MISMATCH", "message": "…", "details": { } }
}
```

`status` is mirror of the intended HTTP status so the API layer and the Space
action layer can share one error vocabulary. `details` is optional and carries
structured validation problems (for example `{ problems: [{ field, code, message }] }`).

## Error codes

| Status | Code | Meaning |
| --- | --- | --- |
| 401 | `BRIDGE_UNAUTHORIZED` | Missing, malformed, forged, expired, prematurely dated, or replayed context token. |
| 403 | `OWNER_MISMATCH` | The body declares a different owner than the verified token. |
| 400 | `BRIDGE_INVALID_REQUEST` | Body is not an object or `action` is missing/not a dotted name. |
| 400 | `BRIDGE_UNKNOWN_ACTION` | Dispatcher does not implement the requested action. |
| 422 | action-specific | Validation failure; the action layer maps it to an actionable message. |
| 500 | `BRIDGE_ACTION_FAILED` | Dispatcher threw without a structured `BridgeDispatchError`. |

Dispatchers throw `BridgeDispatchError(code, message, { status, details })` for
expected failures. Anything else becomes `BRIDGE_ACTION_FAILED` and is never
reported as success.

## Auth rejection invariants

- The payload's `ownerId` is never read for authorization.
- A token can be used once per nonce; replay returns `401`.
- A token older than five minutes returns `401` even if the signature is valid.
- A body naming another owner returns `403` and the dispatcher is not called.
- Errors from the dispatcher are surfaced as failures; the UI must not render a
  success state for a failed response.

## Prototype

`apps/muse-space/prototype/index.html` renders the contract and runs a synthetic
stub in the browser. It performs one read (`settings.list`) and one write
(`settings.create`) against in-memory data and labels every result as
prototype-only. It does not connect to the runtime and claims no real upload or
persistence.
