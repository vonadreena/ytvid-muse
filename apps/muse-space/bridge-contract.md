# Muse space bridge contract

A Muse Space server action is the only UI entry point. It never opens the
database or calls Google/Telegram directly. It builds an action request, attaches
a short-lived Muse context token, and sends it to the local runtime over a local
transport. The runtime verifies the token, resolves the owner, and dispatches the
action.

The reusable in-process contract lives in `bridge.ts` (verification) and
`ui/actions.ts` (versioned action bodies). The installed native Space uses
`server/src/actions.ts` and `server/src/privileged.ts` to call authenticated HTTP
routes over the Unix socket. These are distinct transport adapters; the
in-process request envelope is not the native wire format.

## Transport

The UI depends on one seam:

```ts
interface BridgeTransport {
  send(request: BridgeRequest): Promise<BridgeResponse>;
}
```

The installed native transport is **HTTP over a Unix-domain socket**, not
newline-framed JSON. Public native `server/src/privileged.ts:162` serializes the
known route body as JSON and calls `node:http` with socketPath, method, path,
an 8000ms timeout, `x-muse-context`, and JSON content-type/content-length headers.
Unix socket transport is tried first; loopback TCP is the documented fallback
for unsandboxed execution. Each attempt signs a fresh single-use context token.
The native server reads its configured private key at call time; the client
never receives that key or supplies an owner, URL or socket path.

The Space's existing 17 named actions remain its client entry points:
getOverview, createCredential, renameCredential, startGoogleOAuth,
addDriveAccount, disconnectDriveAccount, addChannel, disconnectChannel,
createSchedule, updateSchedule, pauseSchedule, startSchedule, cancelSchedule,
telegramLink, telegramDisconnect, telegramSettings and telegramTest.
`getOverview` aggregates owned reads; each mutation maps to a fixed HTTP route.
Native response projection is `{ok, status, data?, code?, message?, details?}`.
A native action name is not a dotted action envelope sent as a socket frame.

`createInProcessTransport(handle)` and the BridgeTransport interface above remain
the injectable seam for reusable contract tests/prototypes. Their request and
response envelopes are described separately below; they do not prove that a
native transport has the same wire format.

## Context token

Native HTTP header: `x-muse-context`. In-process envelope field:
`contextToken`. The trusted Space host signs it immediately before each runtime
request using the existing private installation key:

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

## In-process request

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

## In-process response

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

## Secure capture is a separate prerequisite

The signed owner transport authenticates requests; it does not establish
private credential capture. The current native createCredential allowlist
accepts provider/label only. Agent-invoked action arguments appear in transcripts,
and client-action logging guarantees have not been established. No documented
Space SDK vault-to-local-runtime delivery operation was found in guest discovery.
Do not add secret fields or opaque handles to this transport until a supported
capture contract is proved. The current API rejects those fields; see
`docs/google-setup.md`. A password input and encrypted storage alone cannot prove
the input path avoids platform logs. Task 3.1 is incomplete at this boundary.
