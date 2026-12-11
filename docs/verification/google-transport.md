# Google transport

Status: unproven.

The `ProviderTransport` adapter, per-request surrogate, host allowlist, and
bounded reads are covered by `tests/contracts/provider-transport.test.ts`. Muse
credential capture, Google consent, refresh, and a real streaming upload have not
been executed.

Complete with: dedicated test identities configured through secure capture, a
selected Drive download, and a private synthetic upload, then
`pnpm verify:muse --scenario google-transport`. Record only redacted results.
