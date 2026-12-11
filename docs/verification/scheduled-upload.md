# Scheduled upload

Status: unproven.

No dedicated Google/Drive/YouTube test identities, synthetic Drive video, or
delayed private occurrence has been configured yet.

Complete with: configure test identities through secure capture, create an
explicitly **private** occurrence, close Muse desktop before it is due, reopen
after completion, then run `pnpm verify:muse --scenario scheduled-upload` and
record cloud due/start/completion times with exactly one provider result. Do not
treat desktop closure as proof that the local computer was powered off.
