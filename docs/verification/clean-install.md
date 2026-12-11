# Clean install

Status: unproven.

A fresh anonymous clone, frozen install, lint, tests, public check, and installer
run succeeded on the development machine (see `skill.md`), but installation into
a **separate clean Muse application namespace** has not been executed.

Complete with: `pnpm verify:muse --scenario clean-install` plus the installation
health output and a fresh-conversation skill invocation inside Muse. Do not reuse
the prototype Space, database, or services.
