# LF2 display-response witness

A browser witness for opt-in Spatial reproduction. `Harness.svelte` mounts the real `CanvasHost`, frame
presenter and product renderer over unlit chart content (a neutral ramp, hot quads of known linear value,
opaque/translucent/occluded editor-ink marks). `run.mjs` compares canvas pixels with the independent
`reference.mjs` (sRGB transfer, shoulder, ΔE00) on the **observed** WebGPU backend and on forced WebGL2.

Reproduce (from `apps/editor`):

```bash
npx vite --config vite.lf2-reproduction.config.ts --port 5341
node tests/e2e/lf2-reproduction/run.mjs <out-dir> [webgpu|webgl2]
```

It checks: the backend observed equals the one requested; the neutral chart and Calibrated Artwork
output are unchanged; hot quads read the reference shoulder within ΔE00 2; no clipped patch; a monotone
ramp; the Stage's mixed frame equals plain output for World pixels and leaves ink (AA, translucency,
depth occlusion) ungraded; snapshot equals Stage within ΔE00 2; Preview equals Stage; an exposure edit
costs one frame, with zero idle frames and a bounded attachment budget; device loss recovers a new
generation that reads correctly again (on WebGL2 the designed Retry is asserted and used).

The unlit chart is the isolated display-transform witness. Three further sections of `run.mjs` qualify the
lit World (`LF2_LIT_ONLY=1`, `LF2_ACCOUNTING_ONLY=1` run one each):

- **Lit Lambert and P9 Artwork** (`lit.ts`, `lit-run.mjs`): the 18-patch Gate A chart under a white π
  directional light (Calibrated preserved; Spatial mid-tone mean and worst ΔE00 ≤ 2, no patch clipped
  over 1%, monotone ramp), twelve chromatic and near-white print pigments, alpha-cut and half-alpha
  edges, framed prints on bright and dark backing, all built through the real Artwork body. Every
  region is compared per pixel with the independent reference; Stage (mixed), plain Stage, Preview and
  the snapshot agree within ΔE00 2 (recorded worst 0.215).
- **Snapshot mechanism**: the selected output-target path (an 8-bit target with the spatial tone mapping
  and sRGB encode, everything restored in `finally`); no CPU half-float readback exists.
- **Mixed-frame accounting** (`accounting-run.mjs`): seven viewport/DPR rows (DPR clamped to 1.5):
  drawing buffer, attachment size, the closed-form 64 B per pixel at 4× MSAA, five internal draws, no
  reallocation after exposure edits. The mixed attachments are allocated at the first mixed frame and
  **retained after returning to Calibrated until the renderer generation is disposed** (asserted per row:
  bytes and texture count unchanged on Calibrated). The largest row (1440×900 at DPR 2, clamped to a
  2160×1350 buffer) holds 186,624,000 B = 186.6 MB decimal = 177.98 MiB; the 960×600@1 row holds
  36,864,000 B = 36.9 MB = 35.16 MiB.

`evidence/` holds one run's `evidence.json` and PNGs. Limit: the WebGPU loss is `device.destroy()` plus
the loss notification Three would otherwise filter.

## Integrated before/after on the LF1 Study

`study.mjs` drives the real editor on the seeded Light & Form Study (`npm run dev:local`, then
`npx vite-node tests/e2e/lf1-study/seed.ts <seeds.json>`, re-seeded before every run, then
`node tests/e2e/lf2-reproduction/study.mjs <seeds.json> <out-dir> [backend]`). It exits non-zero unless:
the observed backend equals the requested one; the harness counters are live and a real Sky edit moves
them (positive controls); choosing **Spatial** and editing exposure (nonzero, 1.5 EV) leave shadow
passes/maps/invalidations, `render:shadow-update`, materials, programs, geometries, textures and PMREM
builds/ready/failures at zero change and the renderer generation unchanged; the saved Views differ
between Calibrated and Spatial in the formerly clipped pixels; Save, a cold-context Load, Undo/Redo and
renderer-generation loss recovery all reproduce the accepted exposure and mode; no page errors.
The counters are read after one warm-up Scene edit. The first accepted Scene edit of a session costs
one shadow rebuild on the base head too: `first-edit-differential.mjs` (three Haze steps, forced WebGL2)
reads +1 pass/map/invalidation/`render:shadow-update` on edit 1 and 0 on edits 2 and 3, identically at the
merge-base `3a7b1f83f` and at this head (`evidence/first-edit-differential.json`). It is inherited, not
caused by reproduction.

Counter stability is observation; direct optical-key equality is held separately by
`tests/lib/render/presentation/optical-key-independence.test.ts` (shadow key, reflection request key and
sources are equal across environments differing only in `reproduction`/exposure).

Results: `evidence/study/study-results.json` holds every check with its detail (positive controls,
optical-counter deltas, persistence, recovery) for both backends, 99 checks, all passing:

The frames are taken after the two positive-control Sky edits (a Haze step and a different preset), so the clipped counts differ from the LF1 baseline Sky; each Calibrated/Spatial pair shares one Sky.

| Backend | View | Pixels clipped (Calibrated) | Still clipped (Spatial) | Distinct values in the formerly clipped pixels |
| --- | --- | --- | --- | --- |
| WebGPU | 1 Doorway | 5779 | 0 | 4 (241–244) |
| WebGPU | 2 Brass and parquet | 23 | 0 | 12 (240–253) |
| WebGPU | 3 Artwork and lamp | 243 | 7 | 15 (240–254) |
| WebGL2 | 1 Doorway | 5770 | 0 | 5 (240–244) |
| WebGL2 | 2 Brass and parquet | 23 | 0 | 10 (240–252) |
| WebGL2 | 3 Artwork and lamp | 253 | 7 | 15 (240–254) |

The effect is deliberately modest at EV 0 (the shoulder starts at 0.75 linear); the Study's hot regions
read as separable tones instead of one flat 255.
