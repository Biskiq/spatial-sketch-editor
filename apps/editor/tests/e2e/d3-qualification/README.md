# D3 · Portal sampling and correlated differences

The accepted D1 operator, receiver gather and retention contract are unchanged
when D3 is off. This directory qualifies the two D3 capabilities on real optical
scenes and records where they lose.

## Files

- `fixtures.ts` — interiors whose only sky paths are genuine gaps between wall
  panels. Aperture records are attached to the carrier panel's geometry as plain
  data, exactly as `layout-wall-representation.ts` attaches them; capture carries
  them to `OpticalScene`. Nothing is emissive or test-only in the optical path.
  `gableRoom` adds triangular wall covers over a rectangular gap so rays sampled
  outside an arched profile meet real wall geometry, and a screen so wall hits
  carry a real contribution. `hallRoom` is the four-opening production scene.
- `profile.test.ts` (fast) — exact clipped cell support and area for an arched
  profile, support-only sampling, corner exclusion, the cosine floor after
  normalization, proposal-key changes and directional bins.
- `portal.test.ts` (fast) — density normalization over the sphere, overlapping
  proposal densities, a skewed-histogram estimator against an exact occluded
  solid angle, agreement with fresh cosine integration and variance reduction,
  a real gable opening plus its sampled wall hits against fresh integration,
  receiver-order independence, a measured table that lights a previously
  zero-weight bin, a normalized table from a screened batch, and a cancelled
  guided batch that resumes with the committed proposal.
- `paired.test.ts` (fast) — auto decline, forced estimate, disjoint baseline /
  pilot / production groups, an independent audit, fog-aware reconstruction and
  bounded eviction including a single oversized baseline.
- `aperture.test.ts` (fast) — Layout opening → `OpticalAperture` conversion
  (centre, tangent, normal, centred arch profile), degenerate refusal and an
  occurrence transform.
- `../../lib/render/diffuse/d3-qualification.heavy.test.ts` — the matched
  four-regime experiment below; writes `evidence/d3.json`.
- `../../lib/render/diffuse/d3-production.heavy.test.ts` — four-arm production
  hall and edit recovery; writes `evidence/d3-production.json` and
  `evidence/d3-production-edit.json`.
- `../../lib/render/diffuse/d3-paired.heavy.test.ts` — source edit, moving edge
  and forced-paired evidence; writes `evidence/d3-paired.json`.

Run:

```
cd apps/editor
npx vitest run --config vitest.fast.config.ts tests/e2e/d3-qualification
npx vitest run --config vitest.heavy.config.ts tests/lib/render/diffuse/d3-qualification.heavy.test.ts
npx vitest run --config vitest.heavy.config.ts tests/lib/render/diffuse/d3-production.heavy.test.ts
npx vitest run --config vitest.heavy.config.ts tests/lib/render/diffuse/d3-paired.heavy.test.ts
```

## Sampling contract

For an origin with normal `n`, the direction density is

```
p(ω) = c·max(n·ω,0)/π + s·p_sky(ω) + h·Σₐ pₐ·p_cell/A_cell·t²/|nₐ·ω|
```

with `c ≥ 1/4`. Cell support is the **exact intersection** of the profile with
the cell rectangle, not the rectangle itself. The gable test builds a 0.9 m²
triangular profile: every sampled direction is inside the profile, corner
directions are excluded, and a ray sampled outside it hits the real triangular
wall cover. `A_cell` is the exact clipped area; the Jacobian is applied once at
the sampled point. Cell weights have a 2 % uniform floor, so a zero measured bin
still has positive density and is measured again after it lights up. A ray is
then traced through the full V1 scene; occluders, sheets, misses and untagged
paths contribute zero without changing the density. V1 visibility remains the
only authority: an aperture never emits, blocks or substitutes a hit.

Rows retain `weight`, `pdf` and the proposal key. The key includes the aperture
profile, the measured histogram content digest, the effective mixture shares and
the sky proposal identity when the sky term is active. A retained row is recast
completely when the key changes: the leaf subset selected by an edit is
direction-dependent, and mixing its old-proposal weights with fresh proposal
rays was measured to bias the sky component upward. A cancelled batch commits
nothing; the resumed batch equals an uninterrupted engine. Receiver order and
paused chunking are regressed; worker job sorting is not exercised by this
fixture.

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
difference. Equal-error cost is `(var_arm/var_off) × (time_arm/time_off)`; below
one is cheaper for the same receiver error.

| Regime | off | area | histogram | area var / off | histogram var / off | area cost | histogram cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| wide 1 × 1.2 | 0.1278 ± 7.5e-4 | 0.1281 ± 2.9e-4 | 0.1281 ± 2.6e-4 | 0.123 | 0.118 | 0.09 | 0.25 |
| narrow 0.2 × 0.4 | 0.00882 ± 3.7e-4 | 0.00905 ± 2.3e-4 | 0.00905 ± 2.3e-4 | 0.392 | 0.397 | 0.38 | 1.10 |
| screened (half opening) | 0.06462 ± 4.2e-4 | 0.06495 ± 1.0e-4 | 0.06480 ± 8.2e-5 | 0.061 | 0.039 | 0.06 | 0.09 |
| successive (two openings) | 0.01182 ± 3.4e-4 | 0.01178 ± 7.0e-5 | 0.01176 ± 1.8e-5 | 0.044 | 0.0029 | 0.05 | 0.012 |

All arms agree within 3σ. Aperture-shape guidance lowers receiver variance
2.5–23× and stays below an equal-error cost of 0.4 in both measured runs. The
directional histogram is now implemented with receiver-dependent scoring: it
lowers variance by 15× on the successive two-opening fixture and is 2–6×
cheaper at equal error there, because directional weighting separates the near
and far opening. On the three single-opening regimes it is not a practical win:
its equal-error cost is 1.2–2.9× area in the two runs, and it updates 2–5×
slower. The production default therefore remains `auto`/area; `histogram` stays
an explicit experiment. Wall-clock medians and the costs derived from them are
load-sensitive; the two runs in this review differed by up to 2×. Variance
ratios are seed-deterministic.

The first patch of this rewrite sampled a scalar cell table and did not use
receiver-dependent directional weights. That negative result was not evidence
against this design and is superseded by the numbers above.

Preparation and memory (second batch): histogram table construction 3–14 ms
depending on host load, table bytes 31–62 KB, guide construction < 0.2 ms,
retained engine state 1.8–2.6 MB. Warm-update medians vary with host load
(roughly 0.1–0.8 s across arms); these fixtures are small and the medians are
not a controlled speed comparison, so no speedup is claimed.

## Production hall

The hall is 6 × 3.2 × 9 with four real openings, one screen and two partitions.
Three receivers, four seeds, patch 0.6 m, 128 exchange rays (`maxRays 128`),
4,096 gather rays, `portalShare 0.5`, `skyShare 0`. Four matched arms: off,
exchange-guided, gather-guided, both. `evidence/d3-production.json`.

- Worst agreement: 0.99σ of the difference between off and both.
- `both` receiver variance / off: 0.201; equal-error cost 0.16–0.28 across two
  runs. Raw update medians are load-sensitive and are not a speed claim.
- The actual production job uses exchange guidance only (`gatherRays: 0`). Its
  matched exchange-only arm has variance ratio 0.117 and equal-error cost about 0.16,
  so the `auto` production choice is justified on the path it really runs.
- Aperture table: 4 openings, 64 cells, 31,040 bytes; retained engine state
  5.31 MB. Table construction is 0 ms for area cells; guide construction is
  < 0.3 ms.
- Edit recovery: a source-only edit changes the total by 2.00016× with zero
  exchange and gather recasts. A 0.4 m partition move recasts 9,467 exchange and
  2,206 gather rays, updates the aperture table, retains 5.31 MB and completes in
  roughly 0.2 s.

This establishes a practical benefit for automatic area activation on the
larger multi-opening scene, so `auto` stays on. It does not establish a benefit
for automatic histogram activation.

## Correlated differences

The estimator uses four disjoint groups from the retained gather row:

- `B`, the baseline directions that never receive a new trace. Their old-scene
  mean is an unbiased `C₀` for the same receiver, medium and options generation.
- `P`, the pilot. It is traced on the current scene only to decide whether the
  paired estimator is admissible. Its variance and time are charged.
- `K`, production. It is traced only after the pilot admits the proposal.
- `A`, an independent audit sample. It can reject the production estimate at
  4σ.

For per-direction differences `Δ = f₁ − f₀`,

```
Ê = mean_B(f₀) + mean_K(Δ)
Var(Ê) = Var_B(f₀)/|B| + Var_K(Δ)/|K|
```

`B` and `K` are disjoint, so the baseline mean is independent of the difference
mean. Fog is applied once to each reconstructed contribution; sky uses the
source's depth attenuation. A D1 discretized solution is never used as a
path-integral baseline. The baseline store retains at most one snapshot under a
byte cap, and a single oversized baseline is evicted rather than bypassing the
cap. Pilot, production and audit times are reported separately. The pilot
decision uses matched ray work plus measured baseline and pilot milliseconds;
production and audit time is forecast from the measured pilot rate. The final
admission repeats the cost test with the actual production and audit times, so
a slow preparation declines even when its variance is lower.

- Source-only edit: zero exchange and gather recasts, sky component 2× for 2×
  radiance, roughly 10–20 ms update.
- Moving edge across the visible opening: 864 gather rays recast, variance ratio
  626, ray-work cost ratio 636, measured-time cost ratio 248, auto declines with
  `variance-not-reduced`; the forced arm produces a negative sky component and
  refuses to publish it with `invalid-component`.
- The retained full-sample row is already a matched estimator. No tested regime
  beats it: the pilot and baseline work add cost without reducing variance.
  Paired estimation is therefore a guarded evaluator, not a production default.

## Limitations

- The production hall has four seeds and a single ray budget. The agreement and
  equal-error numbers are evidence for that scene, not a universal crossover.
- The production Stage/display bank uses exchange rows only (no receiver
  gather), so paired estimation is dormant there; `portals: 'auto'` is active.
- Heavy rectangular regimes use screen clipping. The authored arch path is
  covered by the profile unit test and the real-gable integration test, not by a
  Layout-authored arch rebuilt through the wall builder.
- Aperture frames are vertical wall frames: profile y is world up. Pitched or
  rolled frames are rejected by `validAperture` rather than sampled with a
  rectangle's vertical support; carrying an up axis through capture is future
  work.
- Aperture records in fixtures are attached in world space and do not follow an
  independent host-wall move; real Layout walls rebuild the record on cache-key
  changes.
- Histogram content changes between batches are safe only because the content
  digest is part of the proposal key and forces a full recast. A table whose
  content changes without a new key is not a supported state.
