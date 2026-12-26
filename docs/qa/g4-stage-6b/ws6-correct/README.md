# WS6-correct · Evidence and implementation acceptance

The [design](../../../plans/t2-light-and-form/ws6-correct.md) starts at b081f59ea.
The design experiments are isolated numerical studies. Production measurements are listed separately.
Use [WS6-measure](../ws6-measure/README.md) for the original ladders, controls, references
and the correction to the radius-less operator. Preserve its evidence rather than rerun it.

## Implementation status on `codex/ws6-correct-pipeline`

Everything runs in production through one kernel, `ws6-caustic-continuation.ts`, which serves
direct, allocation and continuation sessions. `produceCaustic` is a thin wrapper over it.
**Not fully qualified:** three witnesses transfer to WS8
([Stage 6b §6.2](../../../plans/t2-light-and-form/g4-stage-6b.md)).

| Slice | Production owner | What it does |
| --- | --- | --- |
| 1 · Accumulation | `ordered-prefix.ts`, `measure-store.ts`, `forward-executor.ts` | Bounded moments in 256-root blocks, sealed contiguous ranges, exact block replay. Storage does not grow with prior roots. |
| 2 · Spatial support | `receiver-support-forest.ts`, `support-index.ts`, `ws6-partition-choice.ts`, `ws6-adaptive-mesh.ts` | Balanced dyadic forest per chart with exact clipping. One pilot per source picks the partition with the least expected squared error. |
| 3 · Guiding | `launch-guide.ts` | Geometry guide over admitted casters for local, distant and sky launches. A quarter of the original proposal is always kept. |
| 4 · Field and allocation | `ws6-reconstruction.ts`, `ws6-allocation.ts` | `ws6-neumann-1`, refusing rather than falling back. Root counts are the larger of the field and regional needs, under the budget cap. |
| 5 · Delivery | `ws6-delivery.ts`, `caustic-controller.ts`, `scene-host.ts` | First light at 8×512, one design pilot, then one continuation through frozen milestones. |
| 6 · Terminal state | `ws6-caustic-continuation.ts` | Compares terminal standard errors with the frozen targets. A miss labels the result `limited`; it never changes the sampling. |

### Decisions made during implementation

- **One pilot, not four.** The separate discovery, A, B and validation runs and the fitted receiver
  guide were removed. They cost more than production tracing and did not lower the error.
- **Pilots never enter the estimate.** Each has its own seed identity and is discarded.
- **Capacity refusal keeps first light.** A compatible earlier result stays on screen, labelled.
- **A gain edit that breaks the frozen targets** relights at once, then runs one redesign.
- **Paused and direct callers share one algorithm**, written once as generators.
- **Lanes are supplied, not assumed.** `CausticLanes` carries basis, units and dual map. WS8 supplies
  the spectral value; WS6 defines none.

### Known limitations

- **Root cap.** Three sources in the matte court need more than the 131,072 roots per source that the
  budget allows, so they end `limited` with `predicted-target-shortfall`.
- **Eight replicates give a noisy standard error** (7 degrees of freedom), which leans toward
  `limited`.
- **Curved casters that stay triangles** still refuse pixels at their silhouettes (`shading-leak`,
  the accepted Stage 3c fail-closed rule). Spheres that meet the
  [exact-sphere conditions](../../../plans/t2-light-and-form/transport.md#analytic-surfaces) do not.
- **Procedural wood, timber and cloth** withhold G4 light for the scene.
- **Glossy receivers** need WS8's U store. Until then they fall back to ordinary light.
- **The full-scene cell-size gate** cannot pass with a coarse adaptive base. It is unchanged.
- **Gain-only relight keeps the frozen peak leaves,** although the peak could move.
- **The two-stage controller path** serves only the degradation ladder's non-canonical budgets, on
  the same kernel.
- **No finite pilot proves absence.** Unobserved supports are labelled, not reported as dark.

## Production measurements (2026-12-22)

Base M2, 16 GB, Node 26.7.0, production kernel at `93b66db47` against `origin/main` `5ff475e0e`.
Eight seeds per arm, alternating order. Times include discovery, planning, tracing, reconstruction
and the coupled solve; the first two arms of WS6 (32,768 and 131,072 roots per source) are
milestones of one run. Per-seed numbers: [`production-comparison.json`](./production-comparison.json).

Error is the squared difference from the reference over the squared reference, on world bins. The
mirror and hall references are analytic; glass uses two independent 262,144-root runs at 3.1 cm,
with their own noise removed. Bins take each cell by exact overlap.

| Scene | Arm | Cells | Error, 1.6 cm | Error, 25 cm |
| --- | --- | ---: | ---: | ---: |
| Mirror, edges off the grid | `main`, 32k | 2,112 | 0.1742 | 0.0185 |
| | uniform 12.5 cm, 128k | 2,112 | 0.1198 | 0.0003 |
| | uniform 6 cm, 128k | 8,448 | 0.0355 | 0.0002 |
| | **WS6, 32k** | 2,602 | 0.0333 | 0.0005 |
| | **WS6, 128k** | 2,602 | **0.0268** | **0.0001** |
| Glass focus | `main`, 32k | 2,048 | 0.1035 | 0.0252 |
| | uniform 12.5 cm, 128k | 2,048 | 0.0316 | 0.0009 |
| | uniform 6 cm, 128k | 8,192 | 0.0213 | 0.0003 |
| | **WS6, 32k** | 2,455 | 0.0199 | 0.0009 |
| | **WS6, 128k** | 2,455 | **0.0115** | **0.0003** |
| Hall, edges on the grid | `main`, 32k | 4,224 | 0.1172 | 0.1172 |
| | uniform 12.5 cm, 128k | 4,224 | **0.0038** | 0.0038 |
| | **WS6, 32k** | 4,408 | 0.0110 | 0.0064 |
| | **WS6, 128k** | 4,408 | 0.0051 | **0.0034** |

Paired error ratios with 95% intervals, at 1.6 cm, against WS6 at 131,072 roots:

| | Mirror | Glass | Hall |
| --- | --- | --- | --- |
| `main`, its 32k ceiling | 6.5 [6.3, 6.7] | 9.0 [7.5, 10.9] | 22.8 [19.7, 26.4] |
| Uniform 12.5 cm, same roots | 4.5 [4.4, 4.5] | 2.8 [2.5, 3.1] | 0.74 [0.68, 0.81] |
| Uniform 6 cm, same roots | 1.3 [1.3, 1.4] | 1.9 [1.7, 2.1] | not run |

- **Where it wins.** Focused light and edges that do not follow the grid, with about 30% of the
  cells of a 6 cm grid.
- **Where it does not.** Evenly lit areas whose edges lie exactly on the grid need no refinement.
  There the pilot and planning are overhead: at equal roots, the uniform grid takes half the time or less.
  Production cannot know this before the pilot, so it accepts the cost and shows first light first.
- **Time.** In every scene, reaching a given root count costs WS6 more than a uniform grid, because
  of the pilot, planning and one reconstruction per milestone. The runs shared the machine with
  another project's jobs, so only ratios of medians are quoted.
- **Options tried and rejected.** A 6 or 3 cm start before refining (about twice the time, no less
  error); charging 0, 0.5, 1.5 or 2 standard errors per split. Halving the smoothing radius lowered
  25 cm error in glass and the hall but changes the qualified operator, so it is left for later.
- **Correction.** Earlier scores that filled 6 cm bins from 8×8 samples per cell moved light by
  about 12% where cell sizes meet. They favoured uniform grids and are withdrawn.

### Cost analysis (2026-12-22)

Costs were derived from the code, then checked with a CPU profile of the production session in
Node (one run per scene, three scenes in parallel, so compare shares and ratios, not absolute
times). Published bins, flux, standard errors, cell counts, reconstruction reports and labels are
bit-identical before and after, in every stage.

Per path: `R` paths, `K` leaf cells in one lookup tile, `F` fragments per tile, `T` triangles per
fragment, `C` cells, `B` replicates.

| Stage | Before | After | Hall, ms | Glass, ms |
| --- | --- | --- | ---: | ---: |
| Cell under a deposit | `R·K` triangle tests, `K` = 30 (hall), 85 (glass) on average | `R·K` box tests, about one triangle test | 4,400 → 971 | 6,926 → 755 |
| Launch | two base draws, each deep-copied | one draw, no copy | 2,637 → 1,069 | 2,634 → 1,042 |
| Root record and admission | copy and re-check every field | freeze what the walk just built | 4,206 → 3,153 | 4,332 → 3,135 |
| Sampling plan per path | deep copy of the whole plan | the frozen plan itself | in tracing | 1,091 → 0 |
| Random-number prefix | hash the epoch and sequence names per path | once per sequence | in tracing | in tracing |
| Snapshot check per cell read | encode the whole scene, `C·B` times | once per current snapshot | 1,033 → 0 | small |
| Overlap check per tile | `F²·T²` polygon clips | clips only where boxes meet | 514 → small | 375 → small |
| **Tracing** | | | **19,317 → 11,120** | **21,731 → 9,771** |
| **Whole session** | | | **32,419 → 21,947** | **30,124 → 16,599** |

The exhibition probe stops after the pilots, because Node cannot finish that scene. It covers
setup and design only: 18,648 → 14,617 ms, with the overlap check 3,840 → 167 ms.

The cell lookup is exact, not approximate. A point outside a cell's padded box fails the
containment test for every admitted tolerance, and 233,200 adversarial points (edges, corners and
offsets from 1e-13 to 1e-8) resolve to the same cell, coverage and tie as before.

What remains is dominated by work that scales with the paths themselves: ray queries, record
validation and digests, and random-number hashing. Two larger savings would change numbers and are
not taken here: tabulating the directional albedo that partly metallic and craft surfaces integrate
with 32 or 64 samples per hit (about 8% of the hall), and a counter-based generator in place of
hashed text coordinates.

### Browser qualification (2026-12-22)

Real Stage and Preview on WebGPU, base M2 16 GB, mains power, quiet host.

**Matte court**, commit `0ae39ab38`, run `20261223T001103Z-3a8a6c`: **22 of 22 gates pass**,
acceptance tier. Before exact spheres it was 19 of 22, because 2,368 of the 138,177 matte pixels were
refused at sphere silhouettes.

| | Before exact spheres | Final |
| --- | ---: | ---: |
| Refused matte pixels | 2,368 | **0** |
| Caustic update, first start to last publication | 48.4 s | **23.4 s** |
| Longest worker step | 14.0 ms | **11.6 ms** |
| Relative standard error, sun · sky | 0.46% · 0.61% | 0.29% · 0.64% |

The time also includes the cost work above; the two effects were not separated. The update ends
`limited`: 99 of 2,625 base-tile and 49 of 120 peak objectives miss their targets at the root cap.

**Exhibition**, same commit, run `20261222T235413Z-414b09`: the update publishes in 77 s and every
gate that does not need glossy light is observed to pass. All 144,000 pixels of this view are refused
for want of WS8's U store, so `stage.g4.qualified`, `qualifies-owned` and `no-provisional-or-refused`
are observed to fail. The witness is **outstanding**, not passed. It blocks WS8.

**A step over the hard limit, found and fixed.** That exhibition run had one 35.3 ms worker step;
the hard limit is 32 ms. The first path of each source hashed the whole sampling-plan key, which
embeds scene recipes, in one piece. That first path took 5–13 ms in two instrumented repeats of
the page, and longer in the slow run. The
hash now runs in pausable steps before the first path. Mirror, glass and hall sessions are
bit-identical before and after.

Six diagnostic sessions of the same page then stayed under the limit in the Stage worker (longest
13.3–15.0 ms). One Preview worker reached 31.4 ms while building every source's launch recipe at
once, so recipes and display footprints now also pause. Two further sessions, with media playing on
the machine, peaked at 26.1 ms; the slow steps hit both workers together, which points to
interruptions rather than one long piece of work. The formal exhibition run was not repeated after
the fix. WS7 measures the integrated tree.

**Responsiveness**, commit `ccfff7905`, [record](./m2-responsiveness.json), all targets met. The
scene is the exhibition gallery with metal casters.

| Target | Limit | Measured |
| --- | ---: | ---: |
| Frame p95 with caustics on · off, 8 AB/BA pairs | ≤33.3 ms | 17.16 · 17.38 ms |
| Upper 95% bound of the increase, settled · during an update | ≤10% | 0.3% · 0.6% |
| Cancellation p95, 33 confirmed of 33 caught in flight (60 attempts) | ≤50 ms | 5.5 ms |
| Longest worker step, first settle | ≤32 ms | 11.0 ms |
| Stale draws, light lost while navigating, sampling caused by camera motion | 0 | 0 |

First light after an edit takes 2.6 s and the settled result 14.2 s. An earlier run on `0ae39ab38`
also met every target but confirmed only 22 cancellations; the plan asks for 30, so it was repeated
with more attempts.

### Transport review

The [transport advisory](../../../../broad-research/constructive-optics/g4-transport-advisory.md) was
tested against this kernel. Each recommendation has a recorded outcome and its evidence in the
[transport review](./transport-review.md).

### Dependency on WS8

Ordinary production materials have a dielectric `f0` of 0.04. Under the accepted Stage 4a
rule they are `coupled-dielectric-diffuse`, which the eye path serves only from stored U
events. In the no-glass exhibition none of the ten materials is `lambert-uncoupled`: four
are coupled dielectric, five are metallic with a diffuse part and have no accepted family,
and one has no diffuse part. Retained Q is therefore never read there, whatever its
accuracy. This matches the accepted WS1 run `20261222T003249Z-7880b8`, which refused
143,244 of 143,988 pixels with `u-response-unavailable` and `unsupported-response-family`.

WS6 cannot remove those refusals without the WS8 U store, and PR #638 at `80a630729`
classifies `f0 = 0.04` as Lambert in the producer, so it does not store U for them either.
The finding and the proposed merge order (WS6 first, WS8 ports) are
[recorded on PR #638](https://github.com/Biskiq/spatial-sketch-editor/pull/638#issuecomment-7937050103).

## Reproduce the design evidence

From repository root on Node 26.7.0, run in order. The scripts consume the checked-in
reference modules and JSON. No installation or network needed. Preserve full precision
and seed order. Byte comparison assumes the same JS math library and architecture.

```sh
set -eo pipefail
cd docs/qa/g4-stage-6b/ws6-correct
for study in spatial arenas guiding reconstruction statistics
do
  node "$study.mjs" | cmp - "$study.json"
done
```

| Instrument | Selection result and limit |
| --- | --- |
| [spatial.mjs](./spatial.mjs) · [96 trials](./spatial.json) | Blind box discovery, real independent sphere-ray landings, matched leaf controls, graph, restriction, linear gain and coupled checks below. Planar SI model. |
| [arenas.mjs](./arenas.mjs) · [six timelines](./arenas.json) | Actual allocated numeric payload sizes and logical live overlap only. No process-memory, throughput or JS object claim. |
| [guiding.mjs](./guiding.mjs) · [launch arms](./guiding.json) | [Five controls and estimator](../../../plans/t2-light-and-form/ws6-guiding.md#isolated-evidence). Mean useful lens roots 32.9 → 16,979 → 19,597 per 32,768. Missing overlapping density doubles mask power. A stale table is inconclusive. |
| [reconstruction.mjs](./reconstruction.mjs) · [48 comparisons](./reconstruction.json) | [Bias, variance, risk and bandwidth](../../../plans/t2-light-and-form/ws6-reconstruction.md#discriminator-and-decision). At 2²¹ Gaussian draws fitted risk estimate is negative despite 2.7× the actual risk of the selected rule. Early variance benefit does not resolve step edges. |
| [statistics.mjs](./statistics.mjs) · [coverage and counterexamples](./statistics.json) | [Inference](../../../plans/t2-light-and-form/ws6-statistics.md). Reusing seven looks for acceptance produced 11.931% boundary passes versus 2.527% with an independent frozen-budget draw. A 0.5% hidden branch defeats the small-run t gate. |

The launch derivation uses the one-sample mixture principle of
[Veach and Guibas](https://graphics.stanford.edu/papers/combine/) and the
[importance sampling and MIS derivation in PBRT §2.2](https://www.pbr-book.org/4ed/Monte_Carlo_Integration/Improving_Efficiency).
The proposal constants, box rule, resource layouts and experiments are specific to this design.

### Spatial discriminator

One 4 m square, base 32², 125 mm cells, five probe levels, two independent 32,768-root
streams per case. The selector sees only weighted points. One placement is centred on
a grid corner, eleven have independent uniform coordinates in [0.5,3.5) m. For zero-based
trial t in file order, WS6-measure Xoshiro seeds are 0x61c00 + 3t plus offsets 0,1,2
for placement, A and B. Retry uses base + 4000 + 2×phase and the next seed. Production
surrogate uses base + 3000 + phase. `p` thins proposals before scoring, independently
of location. Lens uses `traceIndependentBallLensRay` on the 100.1 mm aperture with
Fresnel weights and a random receiver translation. Its 0.55 launch probability models
concentrated sampling. The guide experiment separately measures real mixture yield.

| Target | Adaptive leaves, 8,192 cap | Side at true centre (scored afterwards) | Worst projection L1 |
| --- | ---: | ---: | ---: |
| Uniform | 1,024 in all 12 | 125 mm | Exact constant |
| σ 20 mm | 5,410–6,004 | 3.906 mm | 3.894% |
| σ 40 mm | 5,092–5,821 | 7.813 mm | 3.758% |
| σ 7 mm | 4,642–5,332 | 0.977–1.953 mm | 4.534% |
| Sphere, p=.55 | 5,566–6,388 | 0.977–1.953 mm | Discovery only |
| σ 20 mm, p=.55 | 4,735–5,236 | 3.906 mm | 4.161% |
| σ 20 mm, p=.00111 or zero | 1,024 | 125 mm | 166.12% |

The sparse and blind probes failed in every trial. Independent p=.55 retries after the
zero-hit wave found 3.906 mm support in 12/12, worst projection L1 below 4%.
Conditional defensive support and a fresh search matter more than reading a coarse gradient.
No finite probe guarantees finding an arbitrary event. Thresholds were selected on these
controls. The 12 placements are development data only. That experiment model used max-priority
ancestor propagation and equal cost per requested subtile, exact 2:1 closure and no
multi-source quota, hysteresis or real clipping costs; production adaptive selection
now adds cost-ranked 1/8 group reservation and weak-bit hysteresis.

**Matched resources.** At 4,096 leaves, 20 mm adaptive continuous projection L1 was
3.91–4.45% versus uniform 67.56–109.80%. This is a saturated ablation with 381–540
rejected requests, ineligible for a pass. At the common 8% target the uncapped demand
above and 1,048,576 uniform leaves (5.95%) both cross the projection threshold.
The next uniform rung, 4,194,304, gives 2.97%. Uniform evaluation integrates only
the relevant support and counts the entire grid. This compares leaf budgets, not
wall time or equal bytes. Gaussian quadrature uses ≥12² midpoints per cell and ≥16
samples per σ on large cells, skipping beyond 8σ. The mass residual is a diagnostic,
not a bound on L1 integration error.

**Coupling and gains.** With a fresh 2²¹ unit-power Gaussian draw on each selected
20 mm mesh, solve four implicit steps by 16 Jacobi iterations per step on the actual
subfaces (772–864 hanging). The scalar field's continuous L1 was 4.26–4.58% and
absolute peak error <1.98%. Constants were exact and relative mass drift <4e−15.
Combining flat + 100×focus after reconstruction matched solving the combined RHS
within 8e−16 of peak. Restrict via an offset vertical cut and two albedos. Relative
incident mass error <4e−15. Two reciprocal patches with off-diagonal coefficients
0.3/area matched the exact inverse within 9e−16 absolute after 30 sweeps. These
checks isolate finite-volume laws and arithmetic. Production PCG, actual patch
bindings, spectral gains and nonlinear responses still need their own tests.

**Scaling.** Packed graph arrays in that solve used 261,744–290,624 bytes plus
129,840–144,096 bytes of Jacobi workspace. The separate arena experiment allocates
and touches the proposed main FP64 and index blocks, using one domain, H=A=L, V=0,
64 statistics, eight boxes and a 32,768-bin pilot example. At 6,004 leaves and
four RGB sources logical peak was 20,245,928 bytes including prior result. R16
raised it to 34,181,288, six lanes to 50,610,536 and twice the leaves/edges to
40,289,864. At one RGB source the 9,734,004-byte pilot phase dominated. H=L and
other illustrative counts are not bounds. Add clipping, keys, rights, block
metadata, traversal, rejected work, D1, navigation, transfer, GC and all other
[execution charges](../../../plans/t2-light-and-form/ws6-execution.md) before admission.

## Acceptance matrix for implementation

These rows are **pending**. Apply the [programme gates](../../../plans/t2-light-and-form/g4-programme.md#qualification-contract),
[Stage 6b §5](../../../plans/t2-light-and-form/g4-stage-6b.md#5-qualification-methodology)
and [WS1 witnesses](../../../plans/t2-light-and-form/g4-stage-6b-adjudication.md#witnesses-for-ws1)
cumulatively. Preserve stricter owning thresholds. Each reported scientific endpoint
uses the [statistical annex](../../../plans/t2-light-and-form/ws6-statistics.md).
No inference from the design JSON alone. Store the scripts under the existing
`apps/editor/tests/lib/render/g4/` and `tests/e2e/g4-stage-6b*/` harnesses on
implementation. Add no required expensive CI lane.

| Row | Inputs, action and observable stop |
| --- | --- |
| K1 · store, H1/H2/H6 | 8×512 then 8×4096, two sources, mixed signs, misses, split histories, repeated observation, cancellation, duplicate and changed duplicate, shuffled micro-batches, stream exhaustion, replay. Compare full-precision counts, sums, packed outer products, scale and covariance to synchronous and explicit root reductions. Zero wrong rights or partial updates. |
| K2 · geometry and proposals, W1/W2/W5 | Use analytic area partitions, half-open ties, seams, curved and mirrored triangles, holes, cutouts, slivers, thin walls, barriers, zero/one hit. Exercise all local and distant launch laws, overlap, sky, off-axis and remote casters. Require exact owner and no forbidden crossing, normalized probability and PDF round trip per guiding annex. Mutation removing any overlap must fail. |
| K3 · reconstruction and transfer, U2 | Uniform, impulses, signed lanes, hanging edges, sharp radius changes, singular input, split/merge and replay. Verify FP64 model constant and relative flux <1e−9, production <1e−5, exact dark zero inputs, no nonfinite or negative physical totals, no leak. Include unequal-area product RHS, PCG failure, decoder, interpolation and contraction. Reject collapsed-mass history. |
| K4 · WS4a/b, W8 | Repeat merged WS4a/b tests, K=1 and 4, 6-source spill, independent and correlated examples, gain 0/1/100, residual tolerance neighbours, changed shape, readmission, new operator, aperture opening, remote blocker and all dependency rows. Frozen fast swap has zero traces or reconstructions and identical grouped arithmetic. New design gets new IDs. |
| K5 · WS3/5 | Cancel and supersede at every cursor and latch, inactive or malformed proofs, device epoch loss, ABA, oversized counts and admission denial before every allocation. Compare manifest vs independently walked live union. Zero uncharged allocated blocks, leaked leases, stale installs or wrong-epoch first frames. Verify first valid, successive prefixes and no double trace, plus explicit no-D1. |
| S1 · B1–B7/B9 | Cabinet, Hall per room, 20/40 mm Gaussian, 7 mm stress, offset slat, 30 mm spot on gradient, clipped focus, rotated 4:1 ridge, hard edge, thin wall, rough spread to 1 m. Use both ladders and phase rule below. Demonstrate discovery without reference inputs. Saturation, missing required feature or envelope violation is inconclusive. |
| S2 · W1/W5, P1 | Scene, geometry and receiver arms, matched launches and separately matched cost. Mirror, actual lens, slab, prism, nested and mixed, two arches, masked/remote and newly lit paths. Both ledgers, exhaustive tagged paths and analytic flux. Exclusive residual interval plus systematics within ±1% launch, analytic integrated transport within 1%. Zero wrong events. |
| S3 · H3/H4, P3 | Worst-phase settled continuous field and fixed footprint. Flux within 10%, centroid within one converged footprint, Gaussian and lens peak ≤5%, FWHM and normalized area L1 ≤8%. Report widths, clipping and settling times. Compare fixed uniform, one pilot and retry at matched resources. Require stability at next finer rung. |
| S4 · H1–H8 | R8 and R16 development comparator. Final R8 complete pipelines, M=200 and fresh 32/phase, including coarsened Hall, adaptive, dielectric, broad and spectral-first separately. Use full pooled outputs and independent reference precision <tol/3. B18 never passes. Record early milestones without repeated testing. |
| S5 · W3/W4/W6, P4 | Frosted solid sun/overcast, rough sheet 0.2, dispersive prism, neutral slab, wet/Charlie/coat, actual 4c families, W3 path switch-offs, W6 dogleg and near wall. Broad relative SE ≤3% at lit display footprints and ≤1% patches. Per-class linear NRMS ≤5%, p95 ≤10%, positive sentinels within 10%, neutral error <0.5%, correct prism order. Check physical and projected totals, dark maxima and 0.5 nm then 0.25 nm reference. |
| S6 · D1/D2 | WS1 W1–W7 including W5a 10:1 room (<1% flux error), W5b sealed prism, plus no-glass parity. Compare 0.5 m, adaptive, 0.125 and 0.0625 m independent exchange references. Area-weighted NRMS ≤5%, p95 ≤10%, remote within 10%, LF5 median and p95 ≤1% exposed. Preserve P7 and Artwork. |
| P · W7/W8, F12, I2/I4 | Boot actual WebGPU Stage and detached Preview. Cabinet, Hall, Studio, exhibition, mixed two-source edits. Native 2×2, capped 5/5, fractional filtering, off/on and per-term linear/graded, ownership masks and actual first draw. WS2 Q × response once, replaced by owned G3. Check D1 matched swap, G3 tile identity, motion, resize, hide, Escape, Save, Undo/Redo, scrub, weather, IOR/absorption, lens removal and cold replay. No stale or missing navigation light, partial publication or idle loop. |
| D-sim · U9 | Reduced CPU/GPU/joint caps around every phase peak ±1 byte, pinned cache, concurrent swap, loss and crash. Require predictable admission, named deficit, ordered rollback, recovery and zero leaks. No envelope claim. |
| D · U9/U11/D10/H5, P2/P5 | Exclusive base M2 16 GB, verified WebGPU, [runbook](../runbook.md) and [selection procedure](../../../plans/t2-light-and-form/ws6-execution.md#5--marginal-value-and-device-lock). ≥8 balanced AB/BA pairs per edit, ≥30 confirmed cancels. Frame p95 upper paired 95% increase ≤10% vs off, cancel request through scratch release p95 ≤50 ms, worker units ≤32 ms with zero breaches, GC included, and 32,768-root raw read covered; 16 ms breaches are listed as diagnostics (Stage 6b §5.3, 2026-12-22). G4-on frame p95 ≤33.3 ms. Zero motion sampling, navigation dropout or stale presentation. Measure first-light, full settle, G3 delay, queue, transfers and ≥10-edit memory trend. Unexplained growth blocks. |
| WS7 · integrated exit | Repeat affected production rows with final combined policy, live exhibition and Grand Hall mirror plus lens. H8 independent derivation and audit, I6 promotion, mode/register reconciliation, owner review of graded convergence and unresolved-pixel readback. Reject severe speckle or clipping. No substitution of CPU, simulated pressure or old orbit-only evidence. Hall withholding remains an unresolved limit. |

### Measurement fixtures and reuse

- Reuse the reviewed `ws6-measure/{metrics,references,stats,experiments}.ts` instruments
  and baseline JSON at their recorded calibration. Run scene pitches 250/125/62.5/31.25 mm
  and lens ROI 125/31.25/7.8125/3.90625/1.953125 mm plus selected finer rungs.
  Preserve `SUBCELL_PHASES` (ten shifts) at each nominal pitch and eight step offsets
  j/16 for j=0..7 plus half-cell. For adaptive runs shift at base and target scales
  separately, freezing positions before any pilot. Include the exact centre and corner,
  0° and 45° ridge orientations, seam, dark side and one remote second focus. Use
  the archived Cabinet and Hall geometry, 0.1 m ideal sphere at y=.165, n=1.5,
  2.5° sun E=10 and separately a matched V1 lens. No ideal-to-tessellated substitution.
- Fixed footprints use the existing fixture apertures, plus σ=25 mm normalized Gaussian
  display integration at the truth centre, ±1σ along both axes and a dark probe 6σ away.
  For synthetic controls without a declared centroid footprint use a fixed 25 mm
  displacement limit. Preserve any tighter owning footprint. For spatial comparisons
  integrate absolute difference on the true physical support divided by reference flux.
  Use exact cut overlap on steps. On smooth controls start at 32² midpoint samples
  per intersecting leaf, double through 256², split at discontinuities. Require a
  bounded remainder <tol/10 from analytic gradient bounds or accepted Tier 3 GCI.
  Otherwise inconclusive. Zero truth uses absolute error against the matched exposed
  control, never a relative division by zero.
- Preserve WS6-measure's centroid-interpolated half-height convention. At hanging
  faces intersect the line through the peak with each actual segment, use segment
  midpoints, interpolate the first bracketing crossings outward on each side. Use
  the mean of both axis widths for isotropic controls, both prescribed principal
  axes separately for ridges. Break equal maxima by canonical cell ID and report
  tied spread. Missing or ambiguous crossing and width below two local pitches
  cannot pass. For isotropic Gaussian require h/σ≤0.25 at peak, additionally
  gate actual integrated error. Determine other envelopes by zero-noise projection
  and the actual operator on every registered phase, accepting only the contiguous
  finer passing rungs. No transfer of the Gaussian ratio to lens or ridge.
- Apply B1 on paired inputs at the actual cumulative count. Telescope production
  minus exact discrete solve on samples, exact solve on samples minus exact solve
  on noiseless input, that solve minus raw averages, raw averages minus exact
  covered averages, exact averages minus continuous truth. Lift to common physical
  support. Keep signs and telescoping residual, report separate norms and reference
  uncertainty. Do not sum norms as measured error. Require both selected and next
  finer results inside tolerance with paired change bounded inside the same
  tolerance. Any remaining reference systematic is charged once.
- Development launches follow the plan, from 4,096 first through 32,768 × powers
  of two. Also compare 10⁵ and 10⁶ broad roots and the existing 32,768/150k/500k
  aperture ladder as diagnostics. Use ≥8 independent runs per development point,
  predeclare all arms, count setup, pilots and abandoned work. Adoption needs
  positive paired 95% savings at equal quality with no unhandled worst regression.
- Cache raw independent references by immutable scene, physical model, path tags,
  units/calibration, support/coverage, metric/sensor, phase, discretization,
  integrator revision, seed table and precision proof. Validate content and schema
  before use. Keep proposal, mesh, estimator and hardware in separate result keys.
  Reintegrate saved raw samples when new supports permit exact rebinning, otherwise
  regenerate only mismatched references. Archive per-stage manifests, counts, arrays,
  captures and hashes outside CI with a small checked-in index. Independent reviewer
  controls unseen seeds. After a localized change rerun the affected dependency
  closure and its paired controls. A pure reader parity fix reruns K and relevant
  latency, a guide change reopens S2–S5 and downstream affected P/D, display-only
  changes reopen P/D, and changed physics reopens corresponding references too.
  Reuse only with proven unchanged dependencies, never relabel an older capture as
  a new run. WS7 still verifies the final integrated head.
