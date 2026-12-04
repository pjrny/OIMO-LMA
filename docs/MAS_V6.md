# MAS V6 — Poster Studio (live on `ok-mas-lma-oimo-x`)

MVP slice of the OIMO "One Identity, Many Outputs" product layer. Ports the
reference MAS app content (pjrny/mas-lma-oimo-ok) into the worker as an API
workflow.

## Pipeline

```
compose            generate (xAI Imagine, likeness refs)  → C2PA sniff
                   → "Connect With Me" frame + unique QR seal → R2 draft
                   → D1 row: pending_approval (+ 60s per-identity cooldown)
approve            PASSCODE-gated → approved | rejected
release            PASSCODE-gated, requires approved + C2PA present (no
                   bypasses; admin override allowNoC2pa:true is logged)
                   → AssetID registry registration (COMMERCIAL license,
                     watermark id computed upstream)
                   → Media Locker archival (R2 locker/<identity>/<uid>/)
                   → protected_outputs link (when identity is in the ladder)
verify             registry verify page: /verify/<assetId>
```

## Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/api/mas/v6/library` | 5 scenes, 25 poses, 12 catalog outputs, 6 platforms, cooldown, pipeline |
| POST | `/api/mas/v6/compose` | `{identity, name?, kind?, sceneId?, poseId?, outputId?, images[1..4 dataURL], platforms?, promptExtra?}` |
| POST | `/api/mas/v6/approve` | `{posterUid, approve, note?, passcode}` |
| POST | `/api/mas/v6/release` | `{posterUid, passcode, allowNoC2pa?}` |
| GET | `/api/mas/v6/posters?identity=` | list (latest 100) |
| GET | `/api/mas/v6/poster/:uid` | metadata JSON |
| GET | `/api/mas/v6/poster/:uid/raw` | raw JPEG (C2PA-signed at generation) |
| GET | `/api/mas/v6/poster/:uid/poster.svg` | framed 1080x1440 poster with QR seal |
| GET | `/api/mas/v6/poster/:uid/qr.svg` | standalone QR seal |

## Studio dashboard

`GET /mas/v6` (aliases `/mas/v6/`, `/studio`) serves a single-page studio UI:
compose form (kind/scene/pose/output selectors, client-side photo resize,
platform checkboxes), status-filtered output gallery with thumbnails, and
passcode-gated Approve / Reject / Release buttons per card. The passcode is
entered once in the header (stored in `localStorage`, never committed).
Visually verified in Chrome 2026-12-04.

## Scenes

connect (CONNECT WITH ME) · entrance (MAKE AN ENTRANCE) · exit (MAKE AN EXIT) ·
loud (MAKE IT LOUD) · personal (MAKE IT PERSONAL) — all SFW, identity-preserving.

## Output catalogs (Priority #8, added 2026-12-04)

`kind` selects the compose lane: `poster` (scene+pose, full poster frame),
`mockup` (6 product mockups, slim caption frame, default platforms
locker+shopify), `howto` (6 yoga/instructional stills, slim caption frame,
default platforms locker+youtube).

Mockups: mockup-tee · mockup-hoodie · mockup-mug · mockup-tote · mockup-cap ·
mockup-print. How-tos: howto-mountain · howto-downdog · howto-warrior2 ·
howto-tree · howto-seated-fold · howto-breathwork.

Catalog rows carry `kind` + `output_id` (D1 migration `0005_mas_outputs.sql`);
`poseId` is optional for catalog outputs. Serials encode the output
(`OIMO-TEE-…`, `OIMO-WARRIO-…`). Release/register/locker flow is unchanged —
kind-agnostic.

## Verification evidence (2026-12-04)

- E2E smoke: compose → approve → release green for posters
  `7631653bef7a7ea1` (connect/stare, asset `ast_507a237958c14515b061751d677aad35`)
  and `74d88a745d22b371` (entrance/wave, asset `ast_436fcb4619e945aaa1a8c7f76d93823d`).
- Verify pages 200 on the registry; locker copies present in R2.
- xAI `grok-imagine-image-2.0` embeds a C2PA Content Credentials manifest in
  every output (JUMBF `c2pa` box present in generated JPEGs) — the C2PA gate
  passes on all current outputs.
- Cooldown enforced per identity (`429` with `retryAfterMs` when active).
- Priority #8 smoke (2026-12-04): catalog lanes green end to end —
  `76d6cb5ee014546a` (mockup-tee, serial `OIMO-TEE-C9AAC9`, C2PA true,
  asset `ast_cc39b393ead043db8ead03c8e8a6edb3`, verify page 200, locker copy
  at `locker/mockup@test.com/…`) released through the passcode gate, and
  `6c4b4ac528951ee2` (howto-warrior2, serial `OIMO-WARRIO-74DA44`, C2PA
  true) composed to `pending_approval`. Library lists all 12 outputs.

## Notes

- Poster frame is SVG (Workers have no raster canvas): the raw JPEG is embedded
  as a data URL with vector title/serial text and QR paths on top. Raw JPEG is
  stored separately for pipeline steps.
- PASSCODE secret was rotated back to the value recorded in `passcode.txt`
  (local copy had drifted from the deployed secret).
