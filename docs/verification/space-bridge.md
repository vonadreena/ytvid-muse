# Space bridge

Status: unproven.

The bridge contract, signed context, owner rejection, and replay protection are
covered by `tests/contracts/space-bridge.test.ts`. The private Space has not been
created or exercised in Muse desktop.

Complete with: create the Space, perform an authenticated read and mutation
against an isolated guest record, attempt a forged owner identity, then run
`pnpm verify:muse --scenario space-bridge`. An iframe mock or standalone browser
page is not a pass.
