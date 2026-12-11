# Recovery

Status: unproven.

Upload recovery is covered locally by `tests/integration/upload-recovery.test.ts`
(308, lost response, changed input, already-complete), but the guest lifecycle
path has not been exercised.

Complete with: interrupt only the test installation upload worker at a partial
upload/finalization boundary, restore it with `node scripts/muse/lifecycle.mjs
recover`, then run `pnpm verify:muse --scenario recovery` and record the
confirmed offset, finalization outcome, and an exactly-one-provider-result check.
No whole-VM reset and no production account.
