# D3 · Portal sampling and correlated differences

The accepted D1 operator, receiver gather and retention contract are unchanged
when D3 is off. This directory qualifies the two D3 capabilities on real optical
scenes and records where they lose.

## Files

- `fixtures.ts` — an interior room whose only sky path is a genuine gap between
  wall panels. Aperture records are attached to the carrier panel's geometry as
  plain data, exactly as `layout-wall-representation.ts` attaches them; capture
  carries them to `OpticalScene`. Nothing is emissive or test-only in the
  optical path.
- `portal.test.ts` (fast) — density normalization over the sphere, overlapping
  proposal densities, a skewed-histogram estimator against an exact occluded
  solid angle, agreement with fresh cosine integration and variance reduction,
  deterministic replay including paused batches, receiver-order independence, a
  measured table that lights a previously zero-weight bin, and a normalized
  table from a screened batch.
- `paired.test.ts` (fast) — auto decline against the retained row, forced
  estimate, and bounded baseline eviction.
- `aperture.test.ts` (fast) — Layout opening → `OpticalAperture` conversion
  (centre, tangent, normal, centred arch profile), degenerate refusal and an
  occurrence transform.
- `../../lib/render/diffuse/d3-qualification.heavy.test.ts` — the matched
  four-regime experiment below; writes `evidence/d3.json`.
- `../../lib/render/diffuse/d3-paired.heavy.test.ts` — source edit, moving edge
  and forced-paired evidence; writes `evidence/d3-paired.json`.

Run:

```
cd apps/editor
npx vitest run --config vitest.fast.config.ts tests/e2e/d3-qualification
npx vitest run --config vitest.heavy.config.ts tests/lib/render/diffuse/d3-qualification.heavy.test.ts
npx vitest run --config vitest.heavy.config.ts tests/lib/render/diffuse/d3-paired.heavy.test.ts
```

## Sampling contract

For an origin with normal `n`, the direction density is

```
p(ω) = c·max(n·ω,0)/π + s·p_sky(ω) + h·Σₐ pₐ·p_cell/A_cell·t²/|nₐ·ω|
```

with `c ≥ 1/4`. The cosine term gives full support, the G3 sky term keeps its
exact density when a qualified sampler exists, and every opening whose plane the
direction crosses inside its clipped cells contributes. `t²/|nₐ·ω|` is the
area-to-solid-angle Jacobian; it is applied once, at the sampled point. Cell
weights have a 2 % uniform floor, so a zero measured bin still has positive
density and is measured again after it lights up. A ray is then traced through
the full V1 scene; occluders, sheets, misses and untagged paths contribute zero
without changing the density.

Rows retain `weight`, `pdf` and the proposal key. A retained row is recast
completely when the proposal key changes: the leaf subset selected by an edit is
direction-dependent, and mixing its old-proposal weights with fresh
histogram-proposal rays was measured to bias the sky component upward (33 % on
the screened fixture). Histogram tables are pinned for one batch and sampled by
the next.

`auto` uses the aperture-shape proposal (area cells, no measured table). The
measured histogram is `portals: 'histogram'`. The production `solveLevel` job
opts into `auto`; a scene without evaluated openings is the conventional cosine
producer.

## Matched regimes

4 × 3 × 5 interior, sky radiance 1, ρ = 0.5, patch 0.75 m, 128 exchange rays,
8,192 receiver rays, `portalShare 0.5`, `skyShare 0`, six seeds. Each arm runs
two batches: the first measures a table (when the mode does), a 1 cm move then
invalidates every segment, and the second batch samples the pinned table. Means
and standard errors are across seeds; agreement is `|mean − off| < 3·se` of the
difference.

| Regime | off | area | histogram | area var / off | histogram var / off |
| --- | ---: | ---: | ---: | ---: | ---: |
| wide 1 × 1.2 | 0.1278 ± 7.5e-4 | 0.1281 ± 2.9e-4 | 0.1281 ± 2.8e-4 | 0.151 | 0.142 |
| narrow 0.2 × 0.4 | 0.00882 ± 3.7e-4 | 0.00905 ± 2.3e-4 | 0.00906 ± 2.3e-4 | 0.400 | 0.392 |
| screened (half opening) | 0.06462 ± 4.2e-4 | 0.06486 ± 6.3e-5 | 0.06503 ± 1.2e-4 | 0.023 | 0.082 |
| successive (two openings) | 0.01182 ± 3.4e-4 | 0.01179 ± 2.6e-5 | 0.01174 ± 7.0e-5 | — | — |

All arms agree within 3σ. Aperture-shape guidance lowers receiver variance
2.5–43×. The measured histogram does **not** beat area guidance in these
regimes: it concentrates on cells the receiver already sees, and its floor sends
rare samples to occluded cells. On the screened fixture it is 3.6× worse than
area. This is a negative result for directional-histogram guidance on a single
uniform-sky opening, not for aperture-shape guidance.

Preparation and memory (second batch): table construction 0.9–5.2 ms, table
bytes 1.4–10.8 KB, retained engine state 1.8–2.5 MB. Warm-update medians range
81–177 ms across arms; these fixtures are small and the medians are not a
controlled speed comparison, so no speedup is claimed.

## Correlated differences

The baseline is the retained gather row: same receiver key, same medium, same
options generation, finite contributions on its retained directions. The pilot
traces `K` of those directions on the current scene and compares
`Var_old/N + Var_diff/K` with the retained row's `Var_new/N`, including pilot
time. A D1 discretized solution is never used as a path-integral baseline.

- Source-only edit: zero exchange and zero gather recasts, the sky component
  scales exactly with radiance (2× → 2×), update 10.2 ms.
- 1 cm move: auto declines; forced pairing applies and stays finite.
- Moving edge across the visible opening (screen moved 0.45 m): 864 gather rays
  recast, variance ratio 3.7e4, auto declines with `invalid-component`, and the
  forced arm refuses to publish the negative component. Correlation is harmful
  here, and the guard is exercised.

Across these fixtures the retained full-sample row is never beaten: it is
already a matched estimator, and the paired pilot adds cost without reducing its
variance. The paired path is therefore a guarded evaluator and not a production
default.

## Limitations

- No Hall-scale end-to-end timing. The four regimes are room scale (1.8–2.5 MB
  retained), and the warm-update medians are reported without a speed claim.
- The production Stage/display bank uses exchange rows only (no receiver
  gather), so paired estimation is dormant there; `portals: 'auto'` is active.
- Test aperture records are attached in world space and do not follow an
  independent host-wall move; real Layout walls rebuild the record on cache-key
  changes.
- The arch profile conversion is unit-tested; the heavy regimes are rectangular
  openings clipped by screens, not an authored arch through the wall builder.
- Histogram content can change between batches without changing the proposal
  key; the measured large bias came from the area → histogram mode change, which
  is now a full recast.
