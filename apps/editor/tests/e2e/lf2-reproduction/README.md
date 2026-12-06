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
  reallocation after exposure edits. The largest row (2160×1350) is about 178 MB of attachments; this
  cost is real and is paid only while Spatial is chosen.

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
The counters are read after one warm-up Scene edit: the first accepted Scene edit of a session
recompiles the layout once whatever it is (a Sky edit does the same), so it is not attributable to
reproduction. Results in `evidence/study/` (`study-<backend>.log`, both backends pass):

| Backend | View | Pixels clipped (Calibrated) | Still clipped (Spatial) | Distinct values in the formerly clipped pixels |
| --- | --- | --- | --- | --- |
| WebGPU | 1 Doorway | 1671 | 0 | 4 (240–246) |
| WebGPU | 2 Brass and parquet | 292 | 0 | 14 (240–253) |
| WebGPU | 3 Artwork and lamp | 246 | 7 | 15 (240–254) |
| WebGL2 | 1 / 2 / 3 | 1729 / 294 / 252 | 0 / 0 / 7 | 4 / 13 / 15 |

The effect is deliberately modest at EV 0 (the shoulder starts at 0.75 linear); the Study's hot regions
read as separable tones instead of one flat 255.
