# Source provenance

Every current target file is authored for the Muse target. Behavior was ported
by reading the source revision recorded below; no source repository Git object,
history, private configuration, or user data is copied.

| Field | Value |
| --- | --- |
| Source repository | `ytvid` (private working checkout) |
| Source revision | `fbfb8aa9fc960d15ae2a933f2c9039bc21913eb1` |
| Extraction method | Read, adapt, re-test against synthetic fixtures |
| Copied history | None |
| Copied private files | None |

## Ported behavior (source path → target path)

| Source | Target | Adaptation |
| --- | --- | --- |
| `packages/shared/src/content/{title,description}.ts` | `packages/shared/src/content.ts` | Ported parsing and limits; plain TS, no drizzle dependency |
| `packages/shared/src/db/{enums,schema}.ts` | `packages/shared/src/enums.ts`, `packages/shared/src/db/{contracts.ts,migrations/0001_init.sql}` | Reduced to the focused 12 tables; composition/analytics removed; explicit `single_video` check |
| `packages/shared/src/validators/schedule.ts` | `packages/shared/src/{validation,schedules}.ts` | `single_video` only; metadata and timezone validation retained |
| `apps/worker/src/google-drive/manifest.ts` | `apps/worker/src/google-drive/manifest.ts` | Kept folder/shortcut/extension rules; reduced categories to single video + metadata + thumbnail |
| `apps/worker/src/google-drive/downloader.ts` | `apps/worker/src/google-drive/downloader.ts` | Added occurrence-scoped containment, byte bound, abort |
| `apps/worker/src/youtube/uploader.ts`, `resumable-session.ts` | `apps/worker/src/youtube/{uploader,resumable-session}.ts` | Same 308/offset/fingerprint/fail-closed protocol over `ProviderTransport` instead of application-owned OAuth clients |
| `apps/worker/src/queues/upload-checkpoint.ts` | `apps/worker/src/youtube/upload-checkpoint.ts` | Persists the encrypted session URL and fingerprints only |
| `apps/worker/src/queues/process.ts` (single-video branch) | `apps/worker/src/index.ts`, `scheduler/*` | Extracted selection → download → upload → notify; no render/QC path |
| `apps/worker/src/lib/telegram-notification-outbox.ts` | `apps/worker/src/notifications/{outbox,formatter}.ts` | Preserved owner-bound delivery and retry isolation |
| `apps/api/src/routes/telegram.ts` | `packages/shared/src/telegram-binding.ts`, `apps/api/src/routes/telegram.ts` | Same owner-bound single-use links; added hashed pull completion binding |
| `cloudflare/telegram-gateway` | `integrations/telegram-gateway/` | Added `delivery_mode`, pull/ack endpoints, additive migration; callback behavior unchanged |
| `apps/web` (channels/schedules UI) | `apps/muse-space/` | Replaced presentation with a three-menu Space action contract; no Next.js server |

## Deliberately excluded

Rendering and FFmpeg composition, Multi File/Full Drive modes, analytics,
billing, OAuth broker, S3/asset pipeline, quotas, the Next.js web app, VPS
installer scripts, all production configuration, and the original Git history.
