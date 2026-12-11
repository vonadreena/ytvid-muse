# Space UI

Status: unproven.

The action contract and semantic HTML render for Settings, Channels, and
Schedule are covered by `tests/contracts/space-actions.test.ts`. Keyboard
navigation and narrow/desktop widths have not been inspected in Muse.

Complete with: `pnpm verify:muse --scenario ui` inside Muse using only synthetic
data, with keyboard and responsive checks recorded. Do not run the Next.js
development server for this verification.
