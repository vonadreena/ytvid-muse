# Powered-off local computer

Status: unproven.

This check requires the user to power off the local computer while a synthetic
private occurrence is armed. It cannot be simulated or inferred from closing the
desktop application.

Steps once a clean installation exists:

1. Arm a new synthetic private occurrence with a due time a few minutes ahead.
2. The user powers off the local computer and records the interval.
3. After return, compare persisted Muse timestamps (due/start/completion) and the
   provider result.
4. Run `pnpm verify:muse --scenario power-off` and replace this status with
   `Status: verified` only when the observation is direct.
