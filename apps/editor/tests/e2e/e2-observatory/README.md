# E2 Observatory qualification

E2 ([observatory.md](../../../../../docs/plans/t2-light-and-form/observatory.md#e2--cloud-shadows-overcast-local-media-and-wet-surfaces))
adds a geographic cloud layer, local fog banks and wettable craft surfaces.

| File | Lane | What it decides |
| --- | --- | --- |
| [`observatory.test.ts`](../../lib/render/weather/observatory.test.ts) | fast | Column closure, fixed-time relighting, source validity and reopen, ordered and coincident banks, V1 shelter, sealed interiors, eave wetting on D1 patches |
| [`cloud-energy.test.ts`](../../lib/render/weather/cloud-energy.test.ts) | fast | Each cloud-miss component (transmitted, sky, ground, Sun first and multiple order) integrated over the hemisphere against a seeded Monte-Carlo HG slab, per-component column closure and quadrature noise |
| [`wet-integration.test.ts`](../../lib/render/weather/wet-integration.test.ts) | fast | Transport dry and wet ρ integrated from their own parameter sets against a C2 wet-BSDF quadrature, porous and impermeable |
| [`receivers.test.ts`](../../lib/render/weather/receivers.test.ts) | fast | Receiver footprints, lazy residency, coalescing and eviction, and the phase-shift equivalence of a footprint's field |
| `witness.ts` + `accuracy.ts` + `run.mjs` | browser | Production resources on both backends: rain film, fog bank, lamp in a bank, rail halo, reopen, raster/CPU wet spheres, GPU fog against the CPU march (accuracy, refinement coverage, GPU timestamps) |
| `mounted.ts` + `mounted.mjs` | browser | Production World components in a 72 × 40 m Hall: metal receivers bind their own footprint's field, a camera move rebinds nothing, Save → reopened World pixels |

```sh
cd apps/editor
npx vitest run tests/lib/render/weather
node tests/e2e/e2-observatory/run.mjs
node tests/e2e/e2-observatory/mounted.mjs [evidence-dir]
```

**Declared limits.** The two-stream column under-resolves forward-peaked Sun
multiple scattering: up to 0.10 of incident flux against the Monte-Carlo slab
at τ = 10, μ₀ = 1, bounded at 0.12. The dry coated-ceramic ρ keeps C2's capture
spread (+8.2 %). The half-resolution broad fog pass costs more than full
refinement under WebGL2 at 32 banks.
