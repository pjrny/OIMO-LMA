# Media Locker, Fan Access & Upload Protection

How creator uploads, the Odoo media locker, fan paywall access, and the
AssetID Protocol fit together. All endpoints live on the canonical worker
`https://ok-mas-lma-oimo-x.oscar-6c5.workers.dev`.

## The rule: no unprotected uploads

Any file a creator uploads — video, image, audio — is registered with the
AssetID Protocol registry **before** it lands in the Odoo locker. The
registry holds creator, license, ownership chain, sha256 and the public
verify page; the file is just the carrier. C2PA credentials are embedded at
generation time for generated outputs (grok-imagine); uploaded files get
sha256 + AssetID passport + per-asset watermark id.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/assetid/register` | Multipart upload of ANY file (`file`, `title`, `creator`, `email`, `licenseCode`). sha256 → registry → verify URL → R2 mirror under `uploads/<email>/`. |
| POST | `/api/locker/sync-media-and-course` | `{identityName, fileName, fileBase64, googleDriveCourseTitle?, googleDriveUrl?}` — AssetID-register, then xoxo `ir.attachment` (description carries assetId/verify/sha256) + R2 mirror; optionally creates a `slide.channel` course + video slide. |
| POST | `/api/odoo/onboard-identity` | `{name, email, role}` — ERP partner (find-or-create), optional employee/journal (skipped with warning if module missing), dedicated `vip-<slug>` Discuss channel (find-or-create). Idempotent. |
| POST | `/api/odoo/grant-fan-access` | `{creatorName, courseTitle?, fanName, fanEmail}` — the paywall's Odoo side: subscriber partner on ERP + Discuss channel membership; partner on locker + `slide.channel.partner` course enrollment. Idempotent. Called by the payment webhook after Stripe/Authorize.net/crypto confirmation. |
| POST | `/api/odoo/record-transaction` | Royalty split math (30% affiliate / 3% T1 / 1% T2 / 6.5% gateway). Journal-entry persistence pending. |

## Phase mapping (asked 2026-12-06)

- **Creator uploads → Odoo media locker: NOW (built 2026-12-06).** SFW lane
  fully working. NSFW lane is *code-ready but gated*: per the plan, NSFW
  outputs stay owner-only until Priority #5 (Persona/Veriff/Yoti/Ondato age
  verification) and Priority #9 (security gate) are done.
- **Fan pays → locker/course access: Phase P6.** The Odoo side of the
  paywall is built (`grant-fan-access`); what's missing is the payment
  trigger (Stripe test mode / Authorize.net sandbox keys — pending from
  owner; crypto lane can use the pretend-flow demo). After payment
  confirms, one call grants Discuss + course access.
- **Fan ↔ creator/avatar chat in Discuss: Phase P6/P7.** The per-creator
  `vip-*` channel exists and membership is automated. Avatar (chat-twin)
  replies need the persona LLM layer (grok text is wired in-worker; a
  moderated twin is post-security-gate).
- **AssetID on every upload: NOW.** Registry accepts video/mp4,
  video/quicktime, video/webm, audio, pdf (deployed 2026-12-06,
  pjrny/AssetIDProtocol@45a44ef, upload cap 95 MB).

## Verification evidence (2026-12-06)

- Video upload: `POST /api/assetid/register` with an mp4 →
  `ast_df952a8770604c72b47e2ef776217c2f`, verify page 200,
  R2 mirror `uploads/demo.creator@oimo.local/…-test-upload.mp4`.
- Locker sync: `yoga-lesson-01.mp4` → AssetID (reused via sha256 dedupe),
  xoxo attachment **718**, R2 `locker/demo-creator/…`, course channel **7** +
  slide **6** ("Demo Creator — Yoga Basics").
- Onboarding: partner 10, journal 17, Discuss channel **4**
  (`vip-demo-creator`); hr.employee skipped (module not installed) with
  warning.
- Fan grant: `fan@test.com` → partner 11, channel member (reused on retry),
  locker partner 9, enrollment 8 in course 7. `fan2@test.com` → partner 12,
  member of channel 4, enrollment 9. Idempotent replays return 200.

## Gotchas

- xxxooo is Odoo 20, xoxo is Odoo 19 — field sets differ (`customer_rank`
  exists on one, not the other); partner creation in locker.ts uses the
  common subset.
- Registry dedupes by sha256: re-uploading the same bytes returns 409 with
  the existing `assetId`; the worker treats it as a reuse, not an error.
- Visual recognition is image-only; video identification uses sha256 or
  watermarkId via `/api/identify`.
