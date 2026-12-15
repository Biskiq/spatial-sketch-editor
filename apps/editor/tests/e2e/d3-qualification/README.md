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
  normalization, exact canonical proposal keys (no rounded digest), source
  omission when the sky share is zero, and directional bins.
- `portal.test.ts` (fast) — density normalization over the sphere, overlapping
  proposal densities, a skewed-histogram estimator against an exact occluded
  solid angle, agreement with fresh cosine integration and variance reduction,
  a real gable opening plus its sampled wall hits against fresh integration,
  receiver-order independence, reordered worker-job replay with identical
  per-key ray tuples, fresh adaptive stream domains, a measured table that
  lights a previously zero-weight bin, a normalized table from a screened
  batch, and a cancelled guided batch that resumes with the committed proposal.
- `paired.test.ts` (fast) — retirement of the production paired estimator,
  research-only snapshots that never alter receiver values, immutable staged
  snapshots with a byte cap that also bounds temporary preparation allocation,
  removed-receiver cleanup, the one-preceding-snapshot contract, and atomic
  commit with cancellation after baseline preparation and resume equality.
- `aperture.test.ts` (fast) — Layout opening → `OpticalAperture` conversion
  (centre, tangent, normal, centred arch profile), degenerate refusal and an
  occurrence transform.
- `../../lib/render/diffuse/d3-qualification.heavy.test.ts` — the matched
  four-regime experiment below; writes `evidence/d3.json`.
- `../../lib/render/diffuse/d3-production.heavy.test.ts` — four-arm production
  hall and edit recovery; writes `evidence/d3-production.json` and
  `evidence/d3-production-edit.json`.
- `../../lib/render/diffuse/d3-paired.heavy.test.ts` — retirement evidence for
  the research-only snapshot path; writes `evidence/d3-paired.json`. The old
  negative paired result is preserved as `evidence/d3-paired-retired.json`.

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

Rows retain `weight`, `pdf` and the proposal key. The key is exact canonical
JSON over the aperture profile, clipped cells, measured histogram content,
effective mixture shares and the sky proposal identity when the sky term is
active. There is no rounded 32-bit digest: a 1e-9 profile shift, a 1e-10 sample
weight change or a 1e-12 share change produces a different key, while an
identical input produces the identical key. An inactive sky term omits the sky
source identity, so a source-only edit with an unchanged active proposal keeps
its retained rows. A retained row is recast completely when the exact key
changes: the leaf subset selected by an edit is direction-dependent, and mixing
its old-proposal weights with fresh proposal rays was measured to bias the sky
component upward. A cancelled batch commits nothing; the resumed batch equals
an uninterrupted engine. Receiver order, paused chunking and reordered worker
jobs (swapped scene-occurrence order plus swapped receiver jobs) reproduce
identical per-key ray tuples.

`auto` uses the aperture-shape proposal (area cells, no measured table). The
measured histogram is `portals: 'histogram'`. The production `solveLevel` job
pins `portals: 'auto'`, `portalShare: 0.5` and `skyShare: 0`, so its exchange
rows run the same mixture as the Hall exchange-only arm. Production has no
gather rows (`gatherRays: 0`), so its gather proposal is unused; sky is still
sampled by the cosine baseline. A scene without evaluated openings is the
conventional cosine producer.

When adaptive histogram training changes the exact proposal table, training
and measurement use separate random stream domains. Each changed committed
histogram table advances `portalEpoch`, and rows sampled under that pinned
table use the stream domain `h<epoch>` through their stable receiver/area key.
A changed exact proposal key recasts every retained row into the new domain; it
is never evaluated on the primary streams that trained its table. When the
exact table key is unchanged, the committed epoch, reported stream domain and
retained rows/domain are all kept, so source-only retention still applies and
the diagnostic domain describes the retained rows. This epoch contract
provides fresh streams per changed committed proposal rather than proving
finite-sample independence between adaptive batches; the histogram therefore
stays an explicit experiment, receives no automatic activation, and its mean
and variance remain subject to the adaptive-proposal limitation stated below.

## Matched regimes

4 × 3 × 5 interior, sky radiance 1, ρ = 0.5, patch 0.75 m, 128 exchange rays,
8,192 receiver rays, `portalShare 0.5`, `skyShare 0`, six seeds. Each arm runs
two batches: the first measures a table (when the mode does), a 1 cm move then
invalidates every segment, and the second batch samples the pinned table. Means
and standard errors are across seeds; agreement is `|mean − off| < 3·se` of the
difference. Extrapolated equal-error cost is
`(var_arm/var_off) × (time_arm/time_off)`; below one is cheaper for the same
receiver error by extrapolation, not by a directly measured matched-error
sweep.

| Regime | off | area | histogram | area var / off | histogram var / off | area extrapolated cost | histogram extrapolated cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| wide 1 × 1.2 | 0.12783 ± 7.5e-4 | 0.12810 ± 2.6e-4 | 0.12758 ± 4.5e-4 | 0.123 | 0.359 | 0.107 | 0.911 |
| narrow 0.2 × 0.4 | 0.00882 ± 3.7e-4 | 0.00905 ± 2.3e-4 | 0.00892 ± 2.6e-4 | 0.392 | 0.478 | 0.423 | 1.278 |
| screened (half opening) | 0.06462 ± 4.2e-4 | 0.06495 ± 1.0e-4 | 0.06510 ± 1.6e-4 | 0.061 | 0.142 | 0.067 | 0.377 |
| successive (two openings) | 0.01182 ± 3.3e-4 | 0.01178 ± 7.0e-5 | 0.01176 ± 3.0e-5 | 0.044 | 0.0083 | 0.053 | 0.035 |

All arms agree within 3σ. Aperture-shape guidance lowers receiver variance
2.5–23× and stays below an extrapolated cost of 0.5 in the measured run. The
directional histogram uses receiver-dependent scoring: it lowers variance by
about 5× relative to area on the successive two-opening fixture (variance ratio
0.0083) and is about 1.5× cheaper by extrapolation there, because directional
weighting separates the near and far opening. On the three single-opening
regimes it is not a practical win: its extrapolated cost is 3–8.5× area in this
run, and it updates 2–5× slower. The production default therefore remains
`auto`/area; `histogram` stays an explicit experiment. Wall-clock medians and
the costs derived from them are load-sensitive; repeated runs can differ by
roughly 2×. Variance ratios are seed-deterministic.

The first patch of this rewrite sampled a scalar cell table and did not use
receiver-dependent directional weights. That negative result was not evidence
against this design and is superseded by the numbers above.

Preparation and memory (second batch): histogram table construction 5–8 ms
depending on host load. Typed-array table bytes are 6.7–53.8 KB; the estimated
total is 7.8–62 KB after adding the 64 B/cell JavaScript estimate. Canonical geometry/key/content
strings total 1.5k–99.5k UTF-16 code units and are not included in either table
number. Guide construction is < 0.2 ms and retained engine state is 1.8–2.6 MB.
Warm-update medians vary with host load (roughly 0.1–0.7 s across arms); these
fixtures are small and the medians are not a controlled speed comparison, so no
speedup is claimed by wall time alone.

## Production hall

The hall is 6 × 3.2 × 9 with four real openings, one screen and two partitions.
Three receivers, four seeds, patch 0.6 m, 128 exchange rays (`maxRays 128`),
4,096 gather rays, `portalShare 0.5`, `skyShare 0`. Four matched arms: off,
exchange-guided, gather-guided, both. The production `solveLevel` job pins the
same `portals: 'auto'`, `portalShare: 0.5`, `skyShare: 0` mixture. Production has
no gather rows, so the exchange-only arm is the production configuration.
`evidence/d3-production.json`.

- Worst agreement: 0.987σ of the difference between off and both.
- `both` receiver variance / off: 0.201; extrapolated equal-error cost 0.276 in
  this run (0.239–0.390 across the closeout runs). Raw update medians are
  load-sensitive and are not a speed claim. This is variance-times-cost
  extrapolation, not a directly measured matched-error speedup.
- The actual production job uses exchange guidance only (`gatherRays: 0`). Its
  matched exchange-only arm has a separate numerical agreement assertion against
  off (worst 0.840σ using each arm's standard error); its variance ratio is
  0.117 and its extrapolated equal-error cost is 0.151, so the `auto` production
  choice is justified on the path it really runs.
- Aperture table: 4 openings, 64 cells. Typed arrays are 26,944 B; the estimated
  total is 31,040 B after the 64 B/cell JavaScript estimate. Canonical geometry/key/content
  strings total 7,425 UTF-16 code units and are not included. Retained engine
  state is 5.31 MB. Table construction is 0 ms for area cells; guide
  construction is < 0.3 ms.
- Edit recovery: a source-only edit changes the total by 2.000159× with zero
  exchange and gather recasts. A 0.4 m partition move recasts 9,467 exchange and
  2,206 gather rays, updates the aperture table, retains 5.31 MB and completes in
  roughly 0.16 s.

This establishes a practical benefit for automatic area activation on the
larger multi-opening scene, so `auto` stays on. It does not establish a benefit
for automatic histogram activation.

## Correlated differences (retired)

The production-capable paired estimator is retired. The reason is both
mathematical and empirical:

- Disjoint subsets of one Cranley–Patterson randomized Halton sequence are not
  independent randomizations. The previous baseline, pilot, production and audit
  groups shared one randomized sequence and one deterministic row; their
  independence claims were invalid.
- Ordinary IID sample variance divided by count is not generally a valid
  randomized-QMC integration variance estimate. The previous variance and
  admission formulas therefore did not certify the estimate.
- Admission could not be frozen independently of the measurement samples, and
  the old pilot/audit rejection and fallback selection could induce bias.
- No tested regime benefited from pairing. The retained full-sample row already
  is a matched estimator; pairing added baseline and pilot cost without reducing
  variance.

`paired` is now `'off' | 'research'`. Research mode only stages bounded baseline
snapshots and never changes receiver values or labels. The archived
`evidence/d3-paired-retired.json` preserves the negative result: on a moving edge
crossing the visible opening the variance ratio was 626, ray-work cost ratio 636,
measured-time cost ratio 320.288 for auto and 173.685 for the forced arm, auto
declined with `variance-not-reduced`, and the forced arm produced a negative
sky component refused with `invalid-component`.
No tested regime beat the full-sample row. The new `evidence/d3-paired.json`
records the retirement check and confirms research mode matches pairing off.

Baseline lifecycle: `stageBaselines` builds a new snapshot, sorted by receiver
key, without mutating the preceding snapshot. Oversized candidates are dropped
before typed allocation, space is evicted before allocation, and the byte cap
applies per staged snapshot to typed arrays, including the temporary typed
arrays prepared for that snapshot. A snapshot contains at most one baseline per
receiver, so removed receivers are cleaned up and no older-generation baseline
survives. `baselineBytes` reports the new snapshot's typed arrays only; canonical
key strings, maps and other JavaScript overhead are outside it. The old
published snapshot and the new staged snapshot coexist until the final commit,
and both are charged to `work.memory.peak` (which also includes other retained
state); `retainedBytes` is the committed state. The engine stages the snapshot
after display and publishes it only in the final atomic state commit after an
explicit cancellation checkpoint. A cancellation after preparation leaves the
preceding snapshot untouched and resumes equal to an uninterrupted engine; the
fast test suite qualifies that equality, removed-receiver cleanup and the
one-preceding-snapshot contract.

## Limitations

- The production hall has four seeds and a single ray budget. The agreement and
  extrapolated-cost numbers are evidence for that scene, not a universal
  crossover or a directly measured matched-error speedup.
- The adaptive histogram's fresh epoch domain separates committed training and
  measurement streams when the proposal changes, but it does not prove
  finite-sample independence between adaptive batches. Histogram variance and
  mean remain diagnostic; `auto`/area is the only qualified production proposal.
- Worker job-order replay is regressed through both the engine and the
  `createDiffuseHost`/`DiffuseJob` boundary for reordered receiver jobs,
  reordered scene occurrences and paused chunks on the fast fixtures; it is not
  a distributed worker-scheduling test. The Hall exchange-only agreement
  assertion compares matched arms using each arm's standard error rather than
  an independent-seed replication.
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
- Histogram content changes between batches are safe only because exact
  canonical table content is part of the proposal key and forces a full recast.
  A table whose content changes without a new exact key is not a supported
  state.
