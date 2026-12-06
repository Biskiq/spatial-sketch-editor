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

`evidence/` holds one run's `evidence.json` and PNGs. Limits: chart content is unlit, so lit behaviour
is held by the LF1 Study pairs; the WebGPU loss is `device.destroy()` plus the loss notification Three
would otherwise filter.

## Integrated before/after on the LF1 Study

`study.mjs` drives the real editor on the seeded Light & Form Study (`npm run dev:local`, then
`npx vite-node tests/e2e/lf1-study/seed.ts <seeds.json>`, then
`node tests/e2e/lf2-reproduction/study.mjs <seeds.json> <out-dir> [backend]`). It captures the three saved
Views in Preview as Calibrated, chooses **Spatial** in the Environment Card, captures them again and
Undoes the choice. Results in `evidence/study/` (observed backends WebGPU and forced WebGL2, no page errors,
Undo returns to Calibrated):

| Backend | View | Pixels clipped (Calibrated) | Still clipped (Spatial) | Distinct values in the formerly clipped pixels |
| --- | --- | --- | --- | --- |
| WebGPU | 1 Doorway | 1671 | 0 | 4 (240–246) |
| WebGPU | 2 Brass and parquet | 292 | 0 | 14 (240–253) |
| WebGPU | 3 Artwork and lamp | 246 | 7 | 15 (240–254) |
| WebGL2 | 1 / 2 / 3 | 1729 / 294 / 252 | 0 / 0 / 7 | 4 / 13 / 15 |

The effect is deliberately modest at EV 0 (the shoulder starts at 0.75 linear); the Study's hot regions
read as separable tones instead of one flat 255.
