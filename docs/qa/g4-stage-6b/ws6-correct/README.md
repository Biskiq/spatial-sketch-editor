# WS6-correct · Evidence and implementation acceptance

The [design](../../../plans/t2-light-and-form/ws6-correct.md) starts at b081f59ea.
These are isolated numerical selection experiments, not production measurements.
No browser, M2 qualification slot, external renderer, new dependency or gate change.
Use [WS6-measure](../ws6-measure/README.md) for the original ladders, controls, references
and the correction to the radius-less operator. Preserve its evidence rather than rerun it.

## Implementation status on `codex/ws6-correct-pipeline`

This branch implements the approved six-slice architecture and wires Slice 2/3/4/5
to the production producer, mesh/domain creation and worker continuation path.
`ws6-caustic-continuation.ts` is the one production kernel for direct,
allocation-preflight and continuation sessions; `caustic-producer.ts`
`produceCaustic` is a thin wrapper over it. The
design experiments below are reproduced byte-identically on Node 26.7.0 (all
five `*.mjs | cmp - *.json` checks pass). Production integration is wired but
unqualified; this section is not an acceptance claim.

| Slice | Production code | Isolated / integration evidence | Wiring status |
| --- | --- | --- | --- |
| 1 · Bounded accumulation | `ordered-prefix.ts`; opt-in ordered-prefix mode via `RawMeasureStoreConfig.orderedPrefix`; `measure-store.ts`, `measure-stage.ts`, `measure-types.ts`, `measure-read.ts`, `forward-executor.ts` | `ws6-correct/ordered-prefix.test.ts` (9 tests, K1 parity: 8×512 → 8×4096, two sources, mixed signs, misses, split histories, cancellation, duplicate/changed duplicate, shuffled micro-batches, exhaustion, replay) | Store supports ordered-prefix mode; it remains opt-in and is not enabled by the production producer/continuation store configuration. Cooperative raw-reader slicing and removal of legacy retained growth in the default producer path are not complete. |
| 2 · Adaptive spatial support | `receiver-support-forest.ts`, `support-index.ts` (dyadic 2:1 forest, clipping, adjacency, CSR D1 restriction, registered support index, blind discovery selector); mesh/domain registration via `receiver-coverage.ts`, `receiver-v1-geometry.ts`, `domain.ts`, `support-index.ts` partition binding | `ws6-correct/spatial-support.test.ts` (26 tests); `ws6-correct/production-support.test.ts` (6 tests: mesh registration/refinement, legacy diagnostics, domain attach/stale refusal, real support point, V1 sync/cooperative geometry area, authoritative domain point resolution) | Mesh creation (sync and cooperative) builds and registers WS6 support forests/indexes per chart in a WeakMap, unchanged mesh fields/accounting; `createAcceptedDomain` accepts matching `supportIndexes`, refuses stale ones as diagnostics, and exposes `resolveDomainSupportPoint`. Alpha/bounded-quadrature charts are skipped with `quadrature-support-unavailable`; support leaves reference mesh cell IDs. `AcceptedDomain.resolvePoint` consumes a matching attached support index as the authoritative resolver (forward walk, measure and incident consumers), using a chart/context map built when indexes attach and mapping the resolved leaf to the domain leaf; the legacy rectangle scan runs only when no matching index is attached. The transport mesh remains the V1 grid; adaptive discovery does not yet select the mesh. |
| 3 · Guided emission | `launch-guide.ts` (8×8 tables, defensive mixtures, provenance, discovery cursors); production seam in `forward-emission.ts`, `forward-surface-address.ts`, `forward-transport.ts` (`sampleForwardEmissionWithGuide`, recipe keys include guide term); producer guide from actual caster occurrence bounds (`createProducerLaunchGuide`) | `launch-guide.test.ts` (27 tests), `guided-forward-integration.test.ts` (5 tests), `producer-ws6.test.ts` guide case | Producer builds an analytic-fixed geometry guide (`supportKey = mesh.partitionGeneration`) and passes it into recipes and `ForwardTransportContext` for point/distant/sky sources, with aperture validation; `forward-transport.ts` passes the registered guide handle instead of a forged copy. Labels `ws6-launch-guide`/`ws6-launch-guide-unavailable`; report `guideKey`. Discovery scheduling and learned tables are not wired into production. |
| 4 · Adaptive field | `ws6-reconstruction.ts` (`ws6-neumann-1`, 4-step Neumann, component Jacobi PCG, checks), `ws6-allocation.ts` (objectives, targets, plans, progress), additive `receiver-bandwidth.ts` helpers; shared production kernel in `ws6-caustic-continuation.ts` (`runProductionSession` direct/allocate/continuation) via `buildWs6ReconstructedField`, validation pilot and `allocateWs6Targets` | `reconstruction-allocation.test.ts` (21 tests), `producer-ws6.test.ts` (4 tests: operator checks, pilot allocation and cap, guide, two-source lanes) | Producer runs `resolveWs6MinimumCumulativeRoots` + `createWs6NeumannOperatorFromMesh` and per-source/channel `reconstructLane`, refusing on physical-law/solver failures (no identity fallback); report selects/recipes `ws6-neumann-1` with operator/bandwidth keys, root floor, lanes, iterations, residual and mass drift. A 1×32-per-source independent validation pilot over a separate store feeds domain-integral flux objectives and `allocateWs6Targets`; configured budget is a hard cap (`ws6-allocation`, `ws6-allocation-capped`, `ws6-allocation-refused`). The same kernel runs this pilot in allocation-preflight mode and returns the canonical plan to the canonical controller path. Allocation cost uses equal unit validation work per source. The pilot is small and not qualification evidence. |
| 5 · Progressive delivery | `ws6-delivery.ts` (one-continuation milestone transaction and allocation reply contract); `ws6-caustic-continuation.ts` (single production kernel `runProductionSession` with direct/allocate/continuation modes: persistent snapshot/receivers/domain/store/ownership/capacity session, validation pilot, WS4b relight lookup/retention in direct mode only, declared contiguous prefixes, reconstruction/coupling per milestone, seal/release); `caustic-producer.ts` (`produceCaustic` wrapper over the direct kernel); `caustic-controller.ts` allocation-preflight and WS6 transaction path plus 8×512 independent-design-epoch first light and progress labels; `scene-host.ts` `causticAllocate` and `causticMilestone` recipes, bounded live continuation map, protocol checks, shared atomic install and release-continuation; `client.ts` worker methods; `scene-recipes.ts` recipe/input/output | `delivery.test.ts` (12 tests), `producer-continuation.test.ts` (5 tests: direct parity, no-retrace milestones, protocol/release, cancel, idle release), `continuation-delivery.test.ts` (8 tests: allocation preflight and first/refining/settled labels, withheld incumbent, dispose cancel/late release, missing-allocation legacy fallback, malformed-reply fail-closed, allocation-cancel no-fallback, real scene-host allocation and continuation recipes), `stage-2c-bridge-progressive.test.ts` WS6 cases | Controller uses the validation-pilot allocator on the canonical path: it requires the client to expose both `causticAllocate` and `causticMilestone` and the budget to be canonical (8 replicates, cap `32768..2^24`, 256-aligned), otherwise it keeps the legacy two-stage path. After 8×512 first-light publication (independent design epoch, separate from the production denominator), it runs the `causticAllocate` preflight of the shared kernel, validates the returned canonical plan and allocation report, passes the allocation to the transaction job, then runs `createWs6DeliveryTransaction`. A pilot refusal or invalid allocation reply fails the update; there is no uniform-plan fallback. Continuation steps validate exact plan milestones/prefixes and that plan targets do not exceed the job budget cap, never retrace committed roots, and release all resources on seal/cancel/withheld. Busy continuations are stopped and released only after the in-flight step settles; withheld replies report zero sealed ranges and roots. Controller allocation replies are validated fail-closed for contract, shape, canonical `32768 * 2^e` targets, budget cap, pilot metadata and per-source target agreement; malformed replies or thrown validation/start fail the update without leaving `running` stuck. Continuation uses the supplied allocation (`ws6-allocation`, optional `ws6-allocation-capped`) only when its planKey, pilot metadata and per-source targets validate against the frozen plan; otherwise it labels `ws6-allocation-untrusted` (when supplied) and reports `ws6-allocation-frozen` (`pilotReplicates: 0`, reason `frozen-production-plan`). Continuation and allocation-preflight modes do not retain relight entries (`retention-unavailable` in continuation); direct mode keeps WS4b relight lookup and retention. |
| 6 · Qualification and capacity | Design evidence reproduced; focused G4 regression run | `ws6-correct/` has 10 test files; new producer/support/continuation files add 23 tests (total 251 tests across 22 files: `ws6-correct/` plus stage-6a producer/integration, stage-2c bridge-progressive, ws3 resident generation, ws4a lifecycle/dependencies, ws4b production/relightable, ws2 production, ws3 production, optics ws5-scheduler-policy, i1 scene-host). Combined focused run: 249 passed; 2 producer-continuation cases timed out at 120 s under parallel load and passed in isolation (5/5, 207 s). Filtered `tsc` (including `--noUnusedLocals` for touched files) clean; full `tsc` has pre-existing unrelated SvelteKit implicit-any errors. Design evidence byte-identical. Earlier full `tests/lib/render/g4/` fast run: 581/582 before audit fixes (one parallel-load timeout in `launch-guide.test.ts`, since given 20 s). | K1–K3 isolated checks, production plumbing tests and K5 lifecycle subsets exist. Full K4/K5 production matrix, S1–S6, P, D-sim, physical M2 calibration and WS7 integrated exit are pending. No production latency, cancellation, throughput, memory-trend or 16 ms watchdog measurement exists. |

Material deviations / remaining obligations:

- No hardware M2 evidence, watchdog measurement, marginal resource-value
  curve, production timing or integrated browser/WS7 acceptance was produced in
  this environment. Qualification rows below remain pending; no capacity
  calibration or integrated acceptance is claimed.
- Slice 1 ordered-prefix remains opt-in and unused by the production producer
  and continuation stores. Slice 2 support forests/indexes are registered on
  mesh/domain creation and the attached index is the authoritative
  `AcceptedDomain.resolvePoint` resolver for matching charts; support does not
  yet drive adaptive discovery or transport mesh selection, and
  bounded-quadrature/alpha charts are skipped with diagnostics.
- Slice 3 production guiding uses analytic geometry guides only; receiver-fitted
  tables and discovery scheduling are not wired into production.
- Slice 4 production allocation uses a small 1×32-per-source validation pilot
  in direct updates and in the shared-kernel allocation preflight on the
  canonical controller path. WS6 continuation consumes the validated supplied
  allocation (or reports a frozen plan for direct continuation tests and tiny
  non-canonical plans); it does not rerun the pilot inside a milestone. Direct
  and allocation modes use hardcoded equal validation work (`1`) per source.
  `patchRelativeL1` is deprecated and null; there is no identity fallback.
- Slice 5 continuation and allocation-preflight modes do not retain relight
  entries; direct mode in the same shared kernel keeps WS4b relight lookup and
  retention. Controller first light at 8×512 is the separate design epoch
  specified by the plan and does not count its roots in the production
  estimator. The controller applies the `first` display label to that
  first-light publication; the progress descriptor `first` state is not
  produced by the transaction, which starts at `refining`. Both first-light and
  first-positive-production timing need dedicated measurement. The legacy
  two-stage controller path remains for clients without both `causticAllocate`
  and `causticMilestone` and for non-canonical budgets; a canonical client
  that exposes `causticMilestone` without `causticAllocate` also takes the
  legacy path.
- The design-level claim that the corrected pipeline resolves the 16 ms
  watchdog is unverified in production.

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
controls. The 12 placements are development data only. The model uses max-priority
ancestor propagation and equal cost per requested subtile, exact 2:1 closure and no
multi-source quota, hysteresis or real clipping costs.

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
| D · U9/U11/D10/H5, P2/P5 | Exclusive base M2 16 GB, verified WebGPU, [runbook](../runbook.md) and [selection procedure](../../../plans/t2-light-and-form/ws6-execution.md#6--marginal-value-and-device-lock). ≥8 balanced AB/BA pairs per edit, ≥30 confirmed cancels. Frame p95 upper paired 95% increase ≤10% vs off, cancel request through scratch release p95 ≤50 ms, longest unit ≤16 ms, zero breaches including 32,768-root raw read. List each traced GC overlap. Zero motion sampling, navigation dropout or stale presentation. Measure first-light, full settle, G3 delay, queue, transfers and ≥10-edit memory trend. Unexplained growth blocks. |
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
