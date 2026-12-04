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
| GET | `/api/mas/v6/library` | 5 scenes, 25 poses, 6 platforms, cooldown, pipeline |
| POST | `/api/mas/v6/compose` | `{identity, name?, sceneId, poseId, images[1..4 dataURL], platforms[], promptExtra?}` |
| POST | `/api/mas/v6/approve` | `{posterUid, approve, note?, passcode}` |
| POST | `/api/mas/v6/release` | `{posterUid, passcode, allowNoC2pa?}` |
| GET | `/api/mas/v6/posters?identity=` | list (latest 100) |
| GET | `/api/mas/v6/poster/:uid` | metadata JSON |
| GET | `/api/mas/v6/poster/:uid/raw` | raw JPEG (C2PA-signed at generation) |
| GET | `/api/mas/v6/poster/:uid/poster.svg` | framed 1080x1440 poster with QR seal |
| GET | `/api/mas/v6/poster/:uid/qr.svg` | standalone QR seal |

## Scenes

connect (CONNECT WITH ME) · entrance (MAKE AN ENTRANCE) · exit (MAKE AN EXIT) ·
loud (MAKE IT LOUD) · personal (MAKE IT PERSONAL) — all SFW, identity-preserving.

## Verification evidence (2026-12-04)

- E2E smoke: compose → approve → release green for posters
  `7631653bef7a7ea1` (connect/stare, asset `ast_507a237958c14515b061751d677aad35`)
  and `74d88a745d22b371` (entrance/wave, asset `ast_436fcb4619e945aaa1a8c7f76d93823d`).
- Verify pages 200 on the registry; locker copies present in R2.
- xAI `grok-imagine-image-2.0` embeds a C2PA Content Credentials manifest in
  every output (JUMBF `c2pa` box present in generated JPEGs) — the C2PA gate
  passes on all current outputs.
- Cooldown enforced per identity (`429` with `retryAfterMs` when active).

## Notes

- Poster frame is SVG (Workers have no raster canvas): the raw JPEG is embedded
  as a data URL with vector title/serial text and QR paths on top. Raw JPEG is
  stored separately for pipeline steps.
- PASSCODE secret was rotated back to the value recorded in `passcode.txt`
  (local copy had drifted from the deployed secret).
