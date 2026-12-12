# Google configuration and consent status

Status: blocked at secure capture. This document distinguishes the intended
local-parity workflow from the installed label-only implementation.

## Required workflow

The `align-muse-single-video-local-workflows` change requires independent owned
YouTube and Drive OAuth application configurations, encrypted private values,
active/default and YouTube capacity/deletion guards. Safe reads return masked
indicators only. Consent must derive account/channel identity and use the
existing broker only after a supported return to the same requesting Space is
proved. Typed identifiers, saved labels and healthy services are not grants.

## Verified capture blocker

Read-only guest inspection of the existing native Settings panel found only a
credential-label input. Native `createCredential` accepts provider and label;
privileged request bodies are rebuilt from known fields. There is no secret
capture field or capture operation in the existing 17-action contract.

Guest documentation `~/docs/privacy-and-credentials.md` describes Secure Vault
entry for website login and prohibits disclosing stored values to the agent.
`~/docs/connectors.md` describes hosted connector enrollment and provider request
surrogates. Inspection of the installed Space SDK and `~/docs/spaces.md` found
no documented server-side vault delivery API for OAuth application client
configuration. Connector/browser access does not prove this delivery exists.
Agent action arguments appear in the transcript; client action payload logging
has not been proved absent. A password input alone supplies neither guarantee.

Until supported capture is proved, the existing API rejects clientId,
clientSecret, token fields and unknown opaque-handle fields with
`SECRET_NOT_ACCEPTED`. The native form must remain label-only. Do not ask users
to paste credentials, authorize codes or tokens into chat, action arguments or
environment files; do not import PC configuration. No new broker, Space or
callback service is a substitute for this prerequisite.

The missing capability is documented owner-bound capture that a trusted local
runtime can consume through an opaque handle or equivalent provider proxy,
without exposing values to agents, transcripts or action logs. Its ownership,
expiry/replay and request/response logging guarantees must be inspectable before
wiring native Settings to credential writes. Do not invent an endpoint or assume
that a host-side password field provides this capability.

## Existing implementation is not a supported consent return

The current runtime still contains global environment-based Google configuration
and a PC-loopback callback. Those are legacy implementation facts, not setup
instructions for this cloud installation. They do not satisfy the new per-config
contract or prove that a user's browser can return to the Muse guest. The
existing broker's session/consume behavior and authorized access remain task
3.2's separate proof obligation after secure capture is available.

Source policy/deletion helpers and synthetic tests have been copied locally for
task 3.1, but complete CRUD and native secure-input integration remain incomplete.
No account consent, encrypted production credential or provider identity is
verified by the current tests.
