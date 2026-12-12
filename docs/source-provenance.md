# Source provenance

At the pre-parity baseline, target files were authored for the Muse target. Behavior was ported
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
billing, S3/asset pipeline, the full Next.js web app, VPS
installer scripts, all production configuration, and the original Git history.


## Approved local-parity extraction baseline (2026-12-12)

Change: `align-muse-single-video-local-workflows`. The historical table above describes
the earlier independently adapted target; it is not proof of source-body reuse or
100% parity. The new change requires copied/extracted local bodies and portable
synthetic assertions, with storage/principal/transport adapters recorded per task.
Existing OAuth broker reuse and single-video quota semantics are now in scope,
conditional on supported secure capture and browser return. No shared deployment
is authorized. See `docs/verification/local-parity.md` for acceptance and installed
inventory. No implementation body has yet been extracted for this change.

SOURCE HEAD: `fbfb8aa9fc960d15ae2a933f2c9039bc21913eb1`. TARGET HEAD:
`b373c2c996d2ffd71858f569ca37ba8ab79cc6bb`. Hashes below are public source
bytes frozen at apply entry, including explicitly identified working variants.
They select the initial reference closure; follow imports when extracting each
module and record additional dependency hashes before reuse. They do not assert
that full modules or unrelated imports will be copied.

| Source file | SHA256 | Variant |
| --- | --- | --- |
| `apps/api/src/lib/credential-deletion.test.ts` | `1e63d322a9aaa071915ff84f6f9b3eca9e8462b74a531c90cf496679ab752c32` | committed |
| `apps/api/src/lib/credential-deletion.ts` | `1a2291382a773113fe5c7f31edc2d9c80aaf4fe6ce7bdc8020eaf59f8a486eba` | committed |
| `apps/api/src/lib/drive-credential-selection.ts` | `34bf4177ca20fa727cfc81d12ba5a91c524da06bf9e480735459d2e66316b9e5` | committed |
| `apps/api/src/lib/full-drive-manifest.test.ts` | `e04f8cb384b203d0902f11ffeb3e73fe83c45c68221a4b21d9ed4ba82b3658e1` | committed |
| `apps/api/src/lib/full-drive-manifest.ts` | `2072eceead92ec2842102e51d3bdcb90e3bf42b97a06cd050e93a606d385530b` | committed |
| `apps/api/src/lib/google-credential-policy.test.ts` | `ca90e29bd9560e977d3c6dd12160cb0e91222fdb1fcf7d2d50b00b66689ebfb0` | committed |
| `apps/api/src/lib/google-credential-policy.ts` | `63d237ba6acd6089386d446c5271e9383b3b2ab4ecc6c5270e4bc4840f2e8779` | committed |
| `apps/api/src/lib/google-oauth-redirect.test.ts` | `e1d60304c0bc24e2f24b2d9d1c0c8ff31191b74caf66c238673962828ee3ba01` | committed |
| `apps/api/src/lib/google-oauth.test.ts` | `d3e968e2b6496619eb3dff462e3e0edfc320fae195845d2b8ac8e783d3151e85` | committed |
| `apps/api/src/lib/google-oauth.ts` | `36b7a1c0ac2582cf6ffdc02651ad0212fe86fb83fa57ca92a47bf88fa23fd4c4` | committed |
| `apps/api/src/lib/oauth-broker.ts` | `414c4ecebd752aac197c020e0641e11c486caa72ee8ceb6d700a71fd73d48905` | committed |
| `apps/api/src/lib/oauth-security.test.ts` | `ee4fec2b7d1f6aba1a58313b80db61b3e372caf20e2ec8cc7d41e240cd1c4096` | committed |
| `apps/api/src/lib/oauth-state.ts` | `566c17632bfcb38ff2a11ff3fcdd4e1bbceeda9d001ffed6406353936567a8f6` | committed |
| `apps/api/src/lib/schedule-bulk-actions.test.ts` | `5fc990cae636f78a8723e0cc2bde7763e6805776f07a0f97afa1030a8c62659a` | committed |
| `apps/api/src/lib/schedule-bulk-actions.ts` | `6b58ad3b7b323ff36f1cca444949bdeaa3812ef4979f54fbe3e8f9080a7a9d90` | committed |
| `apps/api/src/lib/schedule-list-filters.test.ts` | `2e0ead2826b9672bf67a6d3321b4cfd1f00ebe63ae0abf6716f4b26271187c25` | committed |
| `apps/api/src/lib/schedule-list-filters.ts` | `100e0f8791907186a34732d160df5ab47ba2e8e6e8d25001474c40b02010c36b` | committed |
| `apps/api/src/lib/schedule-list-summary.test.ts` | `6a04a25eb3c7a1480f38944be5649d56de802dfcfd76df361c88a0b40936b4d0` | committed |
| `apps/api/src/lib/schedule-list-summary.ts` | `8eaf561fb7d9b3a72e0b2e8ffc04ee729d49fa9e87cff4f62ccde32c34427ddf` | committed |
| `apps/api/src/lib/schedule-source-validation.test.ts` | `d92b3e31295c3b20c94972ceef2f9732e1b2a03e066e874220680e073f96e599` | committed |
| `apps/api/src/lib/schedule-source-validation.ts` | `523aa3588d923c5e6b483ceb36a9b9d31b2face9ec33eaf4df94e98134cb2db4` | committed |
| `apps/api/src/lib/upload-retry-safety.test.ts` | `f0207c2f2b7a3a36f7d4e4ac2fac4cc115ea559de1de8e39c60657ff49eafa66` | committed |
| `apps/api/src/lib/upload-retry-safety.ts` | `7b3e48f8849c336298443f0ab94de40ed39a33cbed9db92b766d493a2793f6a9` | committed |
| `apps/api/src/routes/channels.ts` | `b07c942980dc3a7ae0363260f9fced53d1411287fb02e8739f22e43799753515` | committed |
| `apps/api/src/routes/composer.ts` | `2176ad99e63782cbec8cb759a8549b2242a426e845540aa280bf3bd3db10b24e` | committed |
| `apps/api/src/routes/drive.ts` | `b76f28e6ae17cdc904c2bdaa4ea29c2b09df70473c61d036216c492cb30855be` | committed |
| `apps/api/src/routes/full-drive-preview.ts` | `f985c1c12c00c24610b72530f8cfb25ee982a4772f34e4f8139cfea31f784780` | committed |
| `apps/api/src/routes/schedule-bulk.test.ts` | `56dada75c50819cf4e4482e688ecff11505538fc45b0ddc44d86134094075a69` | committed |
| `apps/api/src/routes/schedule-bulk.ts` | `07e10fc03a23c9094fce772695191611100dfa8f44e24322704df470a10b61d0` | committed |
| `apps/api/src/routes/schedule-list.test.ts` | `61cf1cb8ffc663fd8eae8e7d32a815a25052cdd45a308fbc84ab67f4e9ab245a` | committed |
| `apps/api/src/routes/schedule-list.ts` | `22627e34a53c98b31b61077194f584a004bd92892374bb1fa84c69b16fdf16a7` | committed |
| `apps/api/src/routes/settings.ts` | `9dfe57530e76167656b9469531de2c659360bab359558ee6975ecfd7644529ee` | committed |
| `apps/api/src/routes/telegram.ts` | `2ead0b4080d4f9755811e862beb1e734e2eda9ea9e7f4bda9d641be5f35a7cad` | committed |
| `apps/web/src/app/schedules/page.tsx` | `67162bfb2dc2d93640c38e8ebd18fd006bd7e06aaaf8533fdd14c4d5ba0f95aa` | committed |
| `apps/web/src/app/schedules/schedule-wizard.tsx` | `46817aaff97805afc834ff55e935a653fbc5c4f829eded63ffced543040a6e47` | committed |
| `apps/web/src/lib/channels-directory.test.ts` | `91550648d0e0eb89e1b490738731bd989cf11c8065af96459e6fa19e5f6b5862` | working-tree variant (review separately) |
| `apps/web/src/lib/channels-directory.ts` | `ea32710786cfff806d1b45a59a96a874308e996356e19101fdbc646e1c9c9aeb` | working-tree variant (review separately) |
| `apps/web/src/lib/schedule-controls.test.ts` | `c3c8c413480e3d801537d38c181a9a01994a6f1bfce5833a5f3e1d577403782b` | committed |
| `apps/web/src/lib/schedule-creation.test.ts` | `d3e9c2b422228722f32d060d203d22c55dbbeca7a0e2d4711fd38dc41d336c81` | committed |
| `apps/web/src/lib/schedule-creation.ts` | `ff2da4a6e6d216874751d6a1e470c8546b4cddca6e7f431d3db8ea87526c60f8` | committed |
| `apps/web/src/lib/schedule-source-requirements.test.ts` | `cdc3d41553e9ac803310299e4ca27e33b5238407280beadd36a0801184b43d7e` | committed |
| `apps/web/src/lib/schedule-source-requirements.ts` | `4aefcd2133eabdf06734a2fd17172d2e24e0d94dd8dafcf04729a48299548626` | committed |
| `apps/web/src/lib/schedule-source-summary.test.ts` | `8399064f6b5cc64d9cbf1531e6112bd78b2bc3e5884b67e104db7f94766f2dc5` | committed |
| `apps/web/src/lib/schedule-source-summary.ts` | `94e65811410a293289e38c2202731d5d1ddca0a8777741c6b8018d4bda78bbd7` | committed |
| `apps/web/src/lib/schedule-wizard-matrix.test.ts` | `30e9f2a5f6671d4e620c18f921f511d9ac19f31b254c72ef1b9af34a775efa11` | committed |
| `apps/web/src/lib/schedule-wizard-matrix.ts` | `da4a6e5f9204944a100509981121aee3f4e9f21b75f4f69955216df22f9f26d6` | committed |
| `apps/web/src/lib/schedules-matrix.test.ts` | `1ced9608adc74a4f04180e5ffabef2ef9f6a2941e1edecee1f8aeb0d5a370664` | committed |
| `apps/web/src/lib/schedules-matrix.ts` | `00233c2b946c2e7d65174df2899b8dcded8f2e1588e114bbdf9becc209bd43c6` | committed |
| `apps/worker/src/google-drive/full-source-downloader.test.ts` | `860e39399d758b7adc6ef22a540e5b2f86ca49f219a059d7908fe22f9daf1185` | committed |
| `apps/worker/src/google-drive/full-source-resolver.test.ts` | `d6a1f8eea0f9f889b144063a954cc31095776d02cfeef9c87cdc0ac79feabfa3` | committed |
| `apps/worker/src/google-drive/full-source-resolver.ts` | `0853f3aa83cd449968051e970902ab481dfe64b774444c3eea82399b8b775b35` | committed |
| `apps/worker/src/google-drive/full-source-runtime-timeout.test.ts` | `0455c50a88dc39eb64baa56e2fd8cd461edb2b926cfc81f8f975b74bac02813a` | committed |
| `apps/worker/src/google-drive/full-source-runtime.ts` | `b89bf41c35f15dea5eea21aa134df934573ec7943cfe79de0c1d68be3435d4ca` | working-tree variant (review separately) |
| `apps/worker/src/google-drive/full-source-text-cleanup.test.ts` | `91f58f112a1eab42ca696ae5b6dd9c4cbe2735acfce8cfb56e7ca983dd183570` | working-tree variant (review separately) |
| `apps/worker/src/google-drive/manifest.ts` | `712f3eb6808eafa835a8cd61cfdce0357d0a6db8364d3042f4ab864c67668ba5` | committed |
| `apps/worker/src/google-drive/oauth-client.ts` | `5ec43e3e4396d02bab7647e19d30ccccd2f6a623a2f7da29cea60ac7245d52a0` | committed |
| `apps/worker/src/google-drive/remote-delete.test.ts` | `d4dc7192ec70ac24c151a2d554bcbaee6dc29859e20e55636b8b65acddaec854` | working-tree variant (review separately) |
| `apps/worker/src/google-drive/remote-delete.ts` | `41765c2eb4d2e91e92599ac72f415b04ac97350c6bed4afeb9f63125f8c0b909` | committed |
| `apps/worker/src/lib/source-depletion.test.ts` | `59e6b682682314171e3620d540e23b9bef6cbccf72b5b8afad9c8b8a5a6d3085` | committed |
| `apps/worker/src/lib/source-depletion.ts` | `225899328fc32802f80747846f5b14f3e0296d25edba923a3857db8adbb1acf3` | committed |
| `apps/worker/src/lib/telegram-copy.ts` | `6c698542f2a704f4428494e06cecd48a12906f8f9199372bba2863320aad92cb` | committed |
| `apps/worker/src/lib/telegram-notification-outbox.test.ts` | `4e7cebf545de0b639b880b2321413dff5b977ea04174ece5d13cf8f0dcf30308` | committed |
| `apps/worker/src/lib/telegram-notification-outbox.ts` | `0219f362a7d2dc1c62fc8d8dbf85212c4f31a42de116cd2e248e93cf3858033a` | committed |
| `apps/worker/src/lib/telegram-notifier.ts` | `780a91e9c78995a2dcf74b196d7b8b19ea8cb92c3221d80938a4a9c47d26ea4b` | committed |
| `apps/worker/src/queues/process.ts` | `3ae43bb4bb812f3b2e7774675d6743111711e4b3fddca969ef86c8aebe4c70ee` | committed |
| `apps/worker/src/queues/upload-checkpoint.test.ts` | `e988e8c85cdaef0e1f49e972e295926587d0977c7c90faeacce3e9b12836f208` | committed |
| `apps/worker/src/queues/upload-checkpoint.ts` | `c11a71da9f605c35426970bf49ea20bf85aaecb33be6d9c557e9e6b0ddcd0889` | committed |
| `apps/worker/src/queues/upload.ts` | `511efada13b521daa401dbc1315b913f3cea19cc88a4356595aced01314201c4` | committed |
| `apps/worker/src/youtube/playlist-timeout.test.ts` | `0dc7b86498fb75baba37c84c0ce222b93b54d37828334283e1ac0e2055e875b7` | committed |
| `apps/worker/src/youtube/playlist.ts` | `7d6e3cf1901d01fd8cf78a1a50d7d6a0f661369e94a0f61b38b6474724a15ba4` | committed |
| `apps/worker/src/youtube/thumbnail-timeout.test.ts` | `680c426d77504b1b9b51c682c3acc7212d7173aedda1a9c70f2c3a889ba6f2fd` | committed |
| `apps/worker/src/youtube/upload-failure-boundary.test.ts` | `224350d05f36e8ec6d8932e5dc5b8f2350af2f09d10cae61a1f32f05b8aa0b12` | committed |
| `apps/worker/src/youtube/upload-failure-boundary.ts` | `97bba2761e08c3b3854ffe7b95bdbc4877abf75f948faad4a8177499e3caa368` | committed |
| `apps/worker/src/youtube/uploader-timeout.test.ts` | `2ed4e37043f64d684bdef6cd0927c1087c0cbe53387d875c547a9c91ec7784d0` | committed |
| `apps/worker/src/youtube/uploader.ts` | `81b0fdf095eba6efdc5badbbbdb752d804faa1078445bbfd72b871629f891ef5` | committed |
| `cloudflare/oauth-broker/src/index.ts` | `3c46b372df835eeb8acb277cd1a3b2d2ee3f754bbf2a4c2af0a46ca78f29f9bc` | committed |
| `packages/shared/src/content/description.test.ts` | `17fc537f67fbf9d73e3966d35aff23256467dbbbb469bf896c2201801f2c3a76` | committed |
| `packages/shared/src/content/description.ts` | `fa2cd081786e92ef422ca57efdfe2b66ff0b919efeaf39e8370d2dbcac29d0a5` | committed |
| `packages/shared/src/content/title.test.ts` | `045a297f38e22aa392fb41d6f3e021045f1582eef470a1358cb28ec9725058a4` | committed |
| `packages/shared/src/content/title.ts` | `efc0a22321f3dc1995c026e05be1438e919156ef4ad0198e9c75c8bdfcdddf46` | committed |
| `packages/shared/src/utils/recurring.ts` | `f5c701c171e32d9283c916c6d378c62dbec60529de780329bf9f7ba3c59b927d` | committed |
| `packages/shared/src/validators/schedule.ts` | `6214815a9d8fc2d45c4621254090fd8d443f9d94b947080492f5bee45ff69283` | committed |

## Task 2.1 reviewed reuse

SOURCE remains read-only. Hashes below identify the exact source input and
current extracted output; portable tests do not read SOURCE at runtime.

| SOURCE file (SHA256) | TARGET file (SHA256) | Adapter difference |
| --- | --- | --- |
| `packages/shared/src/content/description.ts` (`fa2cd081786e92ef422ca57efdfe2b66ff0b919efeaf39e8370d2dbcac29d0a5`) | `packages/shared/src/content/description.ts` (`fa2cd081786e92ef422ca57efdfe2b66ff0b919efeaf39e8370d2dbcac29d0a5`) | Exact source body; content.ts is a compatibility re-export. |
| `packages/shared/src/content/title.ts` (`efc0a22321f3dc1995c026e05be1438e919156ef4ad0198e9c75c8bdfcdddf46`) | `packages/shared/src/content/title.ts` (`0b47bf089cd25ce6f0e409e9b35d04de19722f9729c51b1a81ac24da6a0c844b`) | Body unchanged; title constant imports/re-exports the existing shared enum. |
| `packages/shared/src/utils/recurring.ts` (`f5c701c171e32d9283c916c6d378c62dbec60529de780329bf9f7ba3c59b927d`) | `packages/shared/src/utils/recurring.ts` (`0298e1adc74e6d3a06b657ca0afd6d0a18eed53d312151d3678b82dad43dc77e`) | Daily/weekly/end conditions unchanged; approved custom branch advances elapsed hours. |
| `packages/shared/src/validators/schedule.ts` (`6214815a9d8fc2d45c4621254090fd8d443f9d94b947080492f5bee45ff69283`) | `packages/shared/src/validators/schedule.ts` (`c51a9d200864dd3e01bef28d8cecf7a33f4e145a993f9c119dceba1c14cd7e71`) | Extracted Drive/category/recurrence/YouTube/default fields; required literal single_video; composition and manual override fields rejected; partial updates do not inject creation defaults. |
| `apps/web/src/lib/schedule-creation.ts` (`ff2da4a6e6d216874751d6a1e470c8546b4cddca6e7f431d3db8ea87526c60f8`) | `packages/shared/src/schedule-creation.ts` (`ff2da4a6e6d216874751d6a1e470c8546b4cddca6e7f431d3db8ea87526c60f8`) | Exact source nextScheduleName body. |
| `apps/worker/src/queues/upload.ts` (`511efada13b521daa401dbc1315b913f3cea19cc88a4356595aced01314201c4`) | `packages/shared/src/validators/schedule.ts` (`c51a9d200864dd3e01bef28d8cecf7a33f4e145a993f9c119dceba1c14cd7e71`) | resolveUploadTags extracts pickedTags === undefined fallback; empty source tags stay authoritative. |

Source `content/{description,title}.test.ts` and web `schedule-creation.test.ts`
are copied to `tests/parity` with import-path-only changes.
`tests/parity/schedule-rules.test.ts` adapts the source validator default, Drive
URL/subfolder cases to the single-video boundary and covers the approved custom
interval correction, daily/weekly and end conditions. Source upload tag fallback
is exercised with undefined, empty and populated source tags.
`tests/parity/source-mode-boundaries.test.ts` checks actual API and worker
rejection before provider work. Only zod 3.25.76 was added to shared; the lockfile
already contained its resolved dependency.

These shared contracts become persistence/UI inputs in later tasks; their
existence alone is not evidence of installed workflow or provider parity.

## Task 3.1 preparation (incomplete)

The following policy bodies are exact source copies with their existing tests
ported to tests/parity by import-path changes only. They are preparation for
configuration CRUD, not proof of native secure capture or installed parity.

| SOURCE / TARGET body | SHA256 | Adapter difference |
| --- | --- | --- |
| `apps/api/src/lib/google-credential-policy.ts` | `63d237ba6acd6089386d446c5271e9383b3b2ab4ecc6c5270e4bc4840f2e8779` | None; policy functions unchanged. |
| `apps/api/src/lib/credential-deletion.ts` | `1a2291382a773113fe5c7f31edc2d9c80aaf4fe6ce7bdc8020eaf59f8a486eba` | None; policy functions unchanged. |

`apps/api/src/lib/google-credential-input.ts` extracts only
`sanitizeGoogleClientId` and `sanitizeGoogleClientSecret` from SOURCE
`apps/api/src/lib/google-oauth.ts`, without provider/database/cache imports.
These helpers are not yet wired to a configuration-write route: the supported
capture prerequisite is blocked. No independently designed alternative secret
transport has been introduced.

## Task 3.4 selected-account execution

SOURCE `apps/worker/src/google-drive/oauth-client.ts` and its existing tests are
copied to the same focused worker module and `tests/parity/worker-drive-oauth.test.ts`
with import-path-only test adaptation. The mapper preserves all provider-issued
access/refresh/expiry values, including rotated refresh tokens.

Source and copied body SHA256: `5ec43e3e4396d02bab7647e19d30ccccd2f6a623a2f7da29cea60ac7245d52a0`.

The persistence/owner adapter is `apps/worker/src/providers/db-credentials.ts`:
it joins the selected schedule, channel/Drive binding, connection, active owned
credential and token owner at request time. The existing token refresh transport
is retained while global client selection is replaced by decrypting only that
selected configuration. Refresh persistence uses compare-and-set and rechecks
revocation/rebinding after the remote response; omitted refresh tokens remain
preserved. Invalid grants mark only the selected connection needs_reauth.
No alternate account or process-wide latest-connection lookup remains in
production main.ts. Explicit synthetic transports remain isolated test/dev seams.

Additive migration 0004 introduces nullable google_connections.connection_ref
so distinct grants under one OAuth application are not conflated. It never
backfills a legacy identifier or alters existing sessions/keys/timing. The
existing-only migration version list and preservation tests include 0004.
