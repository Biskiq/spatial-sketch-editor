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
| 1 · Bounded accumulation | `ordered-prefix.ts`; `RawMeasureStoreConfig.orderedPrefix` default-on in the production kernel; `measure-store.ts`, `measure-stage.ts`, `measure-types.ts`, `measure-read.ts`, `forward-executor.ts` | `ws6-correct/ordered-prefix.test.ts` (9 tests, K1 parity: 8×512 → 8×4096, two sources, mixed signs, misses, split histories, cancellation, duplicate/changed duplicate, shuffled micro-batches, exhaustion, replay) | Production producer and continuation stores set `orderedPrefix: true`, use 256-root canonical commit blocks and deterministic `replayOrderedBlock`; `computeConservativeOrderedPrefixRangeBytes` no longer carries the linear prior-root term and duplicate replay verifies per-root canonical digests in order. Cooperative raw-reader slicing uses the ordered store. |
| 2 · Adaptive spatial support | `receiver-support-forest.ts`, `support-index.ts` (dyadic 2:1 forest, clipping, adjacency, CSR D1 restriction, registered support index, blind discovery selector); `ws6-adaptive-mesh.ts` (blind A/B receiver vote selection, bounded ordered refinement rounds, exact deterministic replay); mesh/domain registration via `receiver-coverage.ts`, `receiver-v1-geometry.ts`, `domain.ts`, `support-index.ts` partition binding; CSR D1 restriction wired in `caustic-rhs.ts`; `ws6-allocation.ts` and `relightable-store.ts` partition-refinement binding | `ws6-correct/spatial-support.test.ts` (28 tests); `ws6-correct/production-support.test.ts` (7 tests); `ws6-correct/adaptive-mesh.test.ts` (8 tests: canonical pilot seed-tuple allocation/replay/duplicate refusal, cost-ranked split ordering and 1/8 source/caster/component reservation, persistent weak-bit retention/coarsening/unknown-evidence hysteresis, uniform/empty no-vote, strong A/B vote refinement/replay/plan key/discoveryAttempt binding, independent validation block retry/clear/limited outcomes, low-evidence/ESS/new-caster/unproved-caster deficiencies, published reply flag derivation (terminal chart-flux SE, support and sparse-pilot flags), live-cell cap, production allocation→plan→continuation replay including attempt 1); `stage-3a-caustic-rhs.test.ts` (13), `stage-3a-isolation.test.ts` (2) | Mesh creation (sync and cooperative) builds and registers WS6 support forests/indexes per chart in a WeakMap; `createAcceptedDomain` accepts matching `supportIndexes` and exposes attached support indexes. Support-index lookup accepts mixed internal/leaf nodes, preserves multi-piece provenance and root/leaf area accounting, skips the legacy sliver drop, and resolves triangle-barycentric and s1-chart addresses without applying source-mesh triangle filters to V1 support faces. Bounded-quadrature support faces cover uncovered patch rows; D1 restriction CSR is used by synchronous and cooperative `buildCausticQOnlyRhs` with fallback to the legacy path when unavailable. Canonical allocation preflight runs attempt-scoped blind independent A/B streams per source (32,768 roots each attempt 0; 65,536 on retry), derives receiver observations from admitted closed-root deposits, selects vote-driven partition refinement and freezes `partitionRefinement` (including `discoveryAttempt` on retry) into the production plan key and retention context. A fresh split R8 validation block (two independent halves, 32,768 roots attempt 0 or 65,536 retry) evaluates the selected refinement; unresolved validation triggers at most one fresh-design retry. Continuation replays the exact ordered split rounds, refuses on partition-generation mismatch, repairs refined raw-measure leaf aliases, and retains/reuses the adaptive topology through WS4b relight; labels `ws6-discovery-ab`, `ws6-discovery-vote`, `ws6-adaptive-refined`, `ws6-adaptive-replay`, `ws6-adaptive-replayed`. Transport records the first actual caster occurrence hit (`firstCasterOccurrencePath`, independent of the guide target) and the production kernel passes caster attribution into discovery, A/B and validation streams. Discovery tracks per-admitted-caster scored-root/ESS evidence, continues waves while any admitted caster or overall evidence is below 64 scored roots/ESS, and passes observed casters as `knownCasters` to validation. Validation flags low distinct-root/ESS evidence (`ws6-adaptive-validation-low-evidence`), casters seen only on validation (`ws6-adaptive-validation-new-caster`) and known casters below 64 scored roots/ESS in either split pilot (`ws6-adaptive-validation-unproved-caster`) as retry deficiencies. |
| 3 · Guided emission | `launch-guide.ts` (8×8 tables, defensive mixtures, provenance, discovery cursors); production seam in `forward-emission.ts`, `forward-surface-address.ts`, `forward-transport.ts` (`sampleForwardEmissionWithGuide`, recipe keys include guide term); producer guide from actual caster occurrence bounds (`createProducerLaunchGuide`) and frozen receiver guide (`createDiscoveryEvidenceCollector`, `createReceiverLaunchGuide`) | `launch-guide.test.ts` (27 tests), `guided-forward-integration.test.ts` (5 tests), `producer-ws6.test.ts` guide case, `producer-continuation.test.ts` relight case | Producer builds the analytic caster-box guide and schedules scheduled blind discovery waves per source (8192 root base, cumulative doubling through the independent budget/cap up to 65536) through `createDiscoveryEvidenceCollector`, seals evidence with wave intervals and freezes a `createReceiverLaunchGuide` with `frozenPilotProvenance` and matching `planForSource` proposal origins. Discovery and A/B range traces validate one producer binding per block instead of per root. Labels `ws6-launch-guide`, `ws6-launch-guide-discovery`, and `ws6-launch-guide-receiver` only when every target face table is fitted; otherwise the conservative analytic geometry guide stays active. Blind A/B refinement is scheduled into canonical allocation preflight; continuation replays its split descriptor exactly. |
| 4 · Adaptive field | `ws6-reconstruction.ts` (`ws6-neumann-1`, 4-step Neumann, component Jacobi PCG, checks), `ws6-allocation.ts` (objectives, targets, plans, progress), additive `receiver-bandwidth.ts` helpers; shared production kernel in `ws6-caustic-continuation.ts` (`runProductionSession` direct/allocate/continuation) via `buildWs6ReconstructedField`, validation pilot and `allocateWs6Targets` | `reconstruction-allocation.test.ts` (21 tests), `producer-ws6.test.ts` (6 tests: operator checks, direct pilot fail-closed, 8×512 first-light pilot skip, pilot allocation and cap, guide, two-source lanes) | Producer runs `resolveWs6MinimumCumulativeRoots` + `createWs6NeumannOperatorFromMesh` and per-source/channel `reconstructLane`, refusing on physical-law/solver failures (no identity fallback). A 1×32-per-source independent validation pilot over a separate ordered-prefix store feeds the full objective suite (`createWs6FluxObjective`, `createWs6IntegratedShapeObjective`, `createWs6PeakObjective`) and `applyWs6SparseScreen` diagnostics into `allocateWs6Targets`; measured validation work is `1 + traversed interactions + evaluated guide boxes`. Configured budget is a hard cap (`ws6-allocation`, `ws6-allocation-capped`, `ws6-allocation-refused`); direct mode fails closed if the pilot fails and 8×512 first light skips the pilot. The same kernel runs this pilot in allocation-preflight mode and returns the canonical plan. |
| 5 · Progressive delivery | `ws6-delivery.ts` (one-continuation milestone transaction, cumulative `sealedRanges`); `ws6-caustic-continuation.ts` (single production kernel direct/allocate/continuation: persistent snapshot/receivers/domain/ordered-prefix store/ownership/capacity, validation pilot, WS4b relight lookup/retention, cumulative sealed prefixes, reconstruction/coupling per milestone, reentrancy-guarded release); `caustic-controller.ts` (post-first-light terminal refusal release, provisional cancelled/failed/superseded state, capacity accounting); `scene-host.ts` (residency ≤1, obsolete-epoch release, telemetry) | `delivery.test.ts` (15 source-declared cases), `producer-continuation.test.ts` (7 tests: direct parity, no-retrace milestones, protocol/release, cancel, idle release, deferred release, continuation final-seal relight retention and gain-only reuse), `continuation-delivery.test.ts` (14 source-declared cases including real controller → scene-host two-milestone 65,536-root integration), `stage-2c-bridge-progressive.test.ts` WS6 cases | Controller releases first-light incumbents on terminal absent/withheld and marks first light provisional on cancelled/failed/superseded; capacity accounting uses real byte estimates and shared-capacity admission. `ws6-delivery.ts` compares cumulative sealed ranges through the milestone step. Continuation guards reentrancy, defers destructive release until an in-flight step unwinds, sizes allocate-mode timeline phases to the pilot store, fails closed on direct pilot failure, skips the pilot on 8×512 first light, passes actual sealed roots to intermediate variability, removes the 16-root slice cap, uses `8(L+domains)(D+D(D+1)/2)` store bytes, checks/retains WS4b relight entries with `preserveHigherRetained` for first light, and makes ordered-prefix the default. |
| 6 · Qualification and capacity | Design evidence reproduced; focused G4 regression run | `ws6-correct/` has 11 test files (147 source-declared `it` cases). Preserve the earlier sequential `--maxWorkers=1` run evidence: 136 tests passed across 10 files before this adaptive validation/retry pass; it was not regenerated because the affected logic changed. Current targeted verification: `evaluates an independent validation block` passed 1 test in 7.75 s including region-variance assertions for chart components, base tiles, D1 patches, voted interiors and display footprints with unobserved-zero accounting; `-t 'retains weak bits across designs'` passed 1 test in 55 ms for lower-threshold retention, weak-bit preservation on unknown evidence, two-design coarsening of balanced siblings bottom-up, and label/weak-bit updates; `-t 'ranks cost-weighted splits'` passed 1 test in 5 ms for cost-weighted ordering and 1/8 group reservation (code-unit anchor order, quota release, byte quota refusal); earlier focused rerun after priority normalization passed `schedules blind A/B refinement` (30.76 s) and `evaluates an independent validation block` (8.69 s) with 2 passed in 39.45 s; the broader combined run also passed spatial halo and coarsening checks. Earlier full adaptive-mesh run passed all 6 tests in 59.35 s; the registry seed tuples/duplicate refusal/exact replay, validation per-root variance, canonical allocation with first-caster attribution (no new-caster, unproved-caster or discovery-low-evidence labels), attempt-0 and attempt-1 continuation replay, `ws6-adaptive-validation`, `ws6-pilot-independent` and `ws6-adaptive-replayed` assertions remain covered. `stage-2c-replay-statistics.test.ts` passed 6 tests in 22 ms for legacy epoch-registry behavior. `forward-transport-physics.test.ts -t 'A9 & C11'` passed 1 test (6 skipped) in 0.13 s, confirming first-caster occurrence attribution on a real mirror hit. `producer-continuation.test.ts -t 'retains a continuation final seal'` passed 1 test (6 skipped) in 1.6 s for final-seal retention and gain-only relight reuse. The `continuation-delivery` real two-milestone integration was rerun after region-objective wiring and passed 1 test (13 skipped) in 59.99 s; earlier runs after weak-bit history, cost-ranked priority/reservation, validation-variance, canonical pilot-registry, first-caster attribution and terminal flag wiring passed in 61.71 s, 97.10 s, 80.25 s, 69.07 s, 71.6 s and 57.1 s. Prior targeted evidence also passed `producer-ws6.test.ts` (6). Filtered `tsc` reports zero diagnostics for WS6 source and test files after type-only test fixes in `launch-guide.test.ts` and `spatial-support.test.ts`; full `tsc` has unrelated pre-existing SvelteKit implicit-any errors. Design evidence reproduction remains byte-identical. | K1–K3 isolated checks, production plumbing tests and K5 lifecycle subsets exist. Full K4/K5 qualification matrix, S1–S6, P, D-sim, physical M2 calibration and WS7 integrated exit remain pending. No production latency, cancellation, throughput, memory-trend or 16 ms watchdog measurement exists. |

Material deviations / remaining obligations:

- No hardware M2 evidence, watchdog measurement, marginal resource-value
  curve, production timing or integrated browser/WS7 acceptance was produced in
  this environment. Qualification rows below remain pending; no capacity
  calibration or integrated acceptance is claimed.
- Slice 1 ordered-prefix is the production default (`orderedPrefix: true`,
  256-root canonical blocks, deterministic `replayOrderedBlock`) for the
  producer and continuation stores. Slice 2 support forests/indexes are
  registered on mesh/domain creation and the attached index is the authoritative
  `AcceptedDomain.resolvePoint` resolver for matching charts; bounded-quadrature
  support faces and CSR D1 restriction are wired. Canonical allocation
  preflight now schedules blind independent A/B receiver discovery, applies
  cost-ranked bounded vote-driven partition refinement (cross-source priority
  normalized by the summed whole-chart score Z², per-split benefit divided by
  weighted byte/work cost, and 1/8 work/byte reservation for the first feasible
  vote per source/caster/remote-component group in code-unit order with unspent
  quota released; labels `ws6-adaptive-cost-ranked` and `ws6-adaptive-reserved`),
  carries weak-bit hysteresis across unchanged-support geometry-cache reuse
  (retain at e≥64, J≥0.0425, eJ≥10; coarsen balanced siblings bottom-up after
  two weak designs; unknown evidence does not count as weak), freezes
  `partitionRefinement` in
  the production plan, and continuation replays the exact ordered split
  rounds. WS4b retention carries the topology and gain-only reuse replays it.
- Slice 3 production guiding builds the analytic caster-box guide, runs
  scheduled blind discovery waves per source (8192 root base, cumulative
  doubling through independent budget/cap up to 65536; early stop needs both
  64 scored roots and weight ESS ≥ 64, otherwise `ws6-discovery-low-evidence`
  is recorded), and freezes a receiver
  guide candidate through `createDiscoveryEvidenceCollector` /
  `createReceiverLaunchGuide` with `frozenPilotProvenance` and matching
  sampling plan proposal origins (`ws6-launch-guide-discovery`). Discovery
  phases use distinct `${attempt}:${phase}:${wave}` epochs for
  `discovery-base` and `discovery-refined`, so attempt-0/attempt-1 and
  base/refined guides never reuse randomization identities. Transport records
  the first actual caster occurrence hit independently of the guide target;
  discovery tracks per-admitted-caster scored-root/ESS evidence (64 roots and
  weight ESS) and validation flags newly found or unproved active casters below
  that evidence in either split pilot. Pilot plans for
  `discovery`, `split-a`, `split-b`, `validation` and allocation-pilot roles
  are allocated through the canonical `createPilotEpochRegistry` run namespace
  (recipe, physical revision, design attempt, role, wave, source and replicate
  seed tuples; duplicate allocations refused, fresh registries replay identical
  seeds; compact fingerprints keep plan seed keys short while seed tuples keep
  full values). They are recorded and
  validated as independent of production estimation identities, with a
  `ws6-pilot-independent` label or `ws6-pilot-independence` refusal. Transport
  activates the receiver guide only when every target face table is fitted;
  otherwise the conservative analytic geometry guide stays active. Discovery
  and A/B range traces validate one producer binding per block instead of per
  root.
- Slice 4 production allocation uses a 1×32-per-source validation pilot in
  direct updates and shared-kernel allocation preflight on the canonical
  controller path. It feeds `createWs6FluxObjective`,
  `createWs6IntegratedShapeObjective`, `createWs6PeakObjective` and
  `applyWs6SparseScreen` diagnostics into `allocateWs6Targets`, with measured
  validation work (`1 + traversed interactions + evaluated guide boxes`).
  Continuation consumes the validated supplied allocation (or reports a frozen
  plan for direct continuation tests and tiny non-canonical plans); it does not
  rerun the pilot inside a milestone. Canonical adaptive allocation additionally
  runs a fresh independent split R8 validation block and one fresh-design retry
  when validation still requests splits, or reports low evidence or a new caster;
  unresolved retries are marked limited
  (`ws6-adaptive-limited` / `ws6-adaptive-retry-exhausted`), while clear
  validation adds `ws6-adaptive-validated`. The final fresh validation block now
  supplies per-root grouped luminance-score variance including unobserved zero
  roots (`summarizeWs6ValidationBlockVariance`), overriding the compact 1×32
  pilot variance for whole-chart flux/shape/peak allocation objectives when
    available (`ws6-validation-variance` label). Validation per-root region sums
  including unobserved zeros now also cover every chart component, base tile,
  nonempty D1 patch, voted interior and optional fixed display footprint
  (`summarizeWs6ValidationRegionVariance`); production allocation adds local
  flux objectives with the 1% chart scale floor for each available region plus
  voted-interior shape objectives using validation per-leaf flux variances and
  voted-interior peak objectives using pilot domain density fallback
  (`ws6-validation-region-variance` label). Fixed display-footprint inputs are
  not yet supplied by the continuation job, and validation-based peak region
  density variances remain pilot-fallback. Persistent weak-bit
  coarsening/hysteresis is wired:
  the geometry cache retains adaptive split rounds and one weak bit per internal
  node only while its geometry key is reused; new A/B evidence retains a node
  at e≥64, J≥0.0425, eJ≥10, preserves the bit when evidence is unknown, and
  coarsens balanced whole siblings bottom-up after two consecutive weak design
  votes (labels `ws6-adaptive-retained`, `ws6-adaptive-weak-bit`,
  `ws6-adaptive-coarsened`, `ws6-adaptive-history-discarded`).
  `patchRelativeL1` is deprecated and null; there is no identity fallback.
- Slice 5 continuation final-seal commits retain WS4b fields into `relightStore`
  (with first-light `preserveHigherRetained`), and direct updates keep lookup and
  retention; allocation preflight and intermediate milestones do not retain.
  Controller first light at 8×512 is the separate design epoch specified by
  the plan and does not count its roots in the production estimator. The
  controller applies the `first` display label to that first-light publication;
  the progress descriptor `first` state is not produced by the transaction,
  which starts at `refining`. The legacy two-stage controller path remains for
  clients without both `causticAllocate` and `causticMilestone` and for
  non-canonical budgets.
- The design-level claim that the corrected pipeline resolves the 16 ms
  watchdog is unverified in production.

## Integration-readiness record

Checkpoint `453bd98d8` on `codex/ws6-correct-pipeline` (draft PR #637; do not
merge or enqueue). Independent WS6 implementation is complete through the
contracts below; further work requires WS1 and/or WS8 reconciliation.

**Completed and verified contracts.**
- Slice 1 ordered-prefix accumulation is the production default with canonical
  256-root commit blocks, deterministic `replayOrderedBlock`, and conservative
  ordered-prefix byte sizing; `ordered-prefix.test.ts` (9 tests).
- Slice 2 spatial support, blind A/B discovery, canonical pilot seed registry,
  validation-block per-root variance, cost-ranked split priorities with 1/8
  source/caster/remote-component reservation and byte/work budgets, persistent
  weak-bit retention/coarsening across unchanged-support geometry-cache reuse,
  and region-level validation variance objectives (chart components, base
  tiles, D1 patches, voted interiors, optional display footprints; local 1%
  chart scale floor; voted-interior shape leaf variances and peak objective);
  `spatial-support.test.ts` (28 tests), `production-support.test.ts` (7),
  `adaptive-mesh.test.ts` (8 tests; validation case includes region assertions).
- Slice 3 production guiding/discovery: analytic caster guide, scheduled blind
  discovery waves, receiver guide freezing, first-caster occurrence attribution,
  per-caster ESS evidence and new/unproved-caster validation deficiencies;
  `launch-guide.test.ts` (27), `guided-forward-integration.test.ts` (5), plus
  focused transport/guide diagnostics.
- Slice 4/5 production kernel: validation pilot allocation across flux, shape,
  peak and region objectives, sparse screen, canonical plan freezing, independent
  validation block with one fresh-design retry, direct/allocate/continuation
  sessions, ordered-prefix store, cumulative sealed ranges, WS4b relight
  retention and gain-only reuse, and controller/scene-host lifecycle/capacity
  accounting; `reconstruction-allocation.test.ts` (21),
  `producer-ws6.test.ts` (6), `producer-continuation.test.ts` (7),
  `delivery.test.ts` (15), `continuation-delivery.test.ts` (14; real two-
  milestone 65,536-root integration passed in 59.99 s after region wiring).
- Focused verification also passed filtered TypeScript checks with zero
  diagnostics in touched WS6 files, `stage-2c-replay-statistics.test.ts` (6
  tests in 22 ms), `forward-transport-physics.test.ts -t 'A9 & C11'` (1 test in
  0.13 s), and `producer-continuation.test.ts -t 'retains a continuation final
  seal'` (1 test in 1.6 s). The earlier full sequential run (136 tests across 10
  files) predates later adaptive changes and is preserved as historical
  evidence, not regenerated.

**Remaining WS1 dependencies (draft PR #632 not accepted/merged).**
- Do not bind `ws6-caustic-continuation.ts` or receiver guiding to changing WS1
  production transport. Defer final receiver-guiding integration,
  transport-dependent cost calibration, adaptive convergence measurements,
  transport-dependent reference evidence and mounted production qualification
  against superseded transport.
- After #632 merges, reconcile explicitly with corrected rough-glass energy
  deposits, shadow-off double-count ownership, view-ray scattering, flat-caster
  sky guiding and shared assembly attenuation. Invalidate affected pilot/guide/
  realization/calibration records and rerun affected verification through QEI.
- Diagnostic transport-dependent tests already run are not final qualification.

**Remaining WS8 dependencies (parked checkpoint `c23c99a86`, branch
`feat/g4-stage-6b-ws8-spectral`).**
- WS8 canonical spectral contract, `production-u-store.ts`,
  `receiver-families.ts` and explicit-U production transport are not present on
  this WS6 branch; the WS6 kernel remains RGB-control (`CAUSTIC_BASIS`) and its
  report/controller options do not yet thread spectral/U fields.
- Reconcile one shared producer/storage/realization/retention seam: canonical
  spectral basis/sampling/contract plans, D=3 signed store/covariance/field
  sizing, `spectralDualMap`/`channelSignedness`, `spectralFirst` RHS, U collector
  on all forward and ordered-prefix replay paths, U store identity/bytes/store
  labels, U-active gain relight refusal/rebuild, relight key spectral identity,
  and `spectral` controller option into `CausticJob`.
- `scene-host.ts` WS8 dropped its redundant top-level `spectralFirst` write, so
  the remaining merge conflicts are option declarations in
  `caustic-controller.ts`, test options in `stage-6a-worker-harness.ts`, and the
  real kernel port into `ws6-caustic-continuation.ts`. Do not duplicate a
  competing WS8 kernel; follow the agreed merge order (WS6 consumes WS8 seam
  helpers or WS8 ports onto the landed WS6 kernel). Dielectric dispersive
  production remains blocked on WS1 chord semantics; no speculative dielectric
  path is added here.

**Evidence requiring invalidation or regeneration after reconciliation.**
- All transport-dependent discovery/guide/A/B/validation pilot evidence,
  adaptive mesh calibration, realization/covariance records, capacity/timing
  measurements and qualification evidence must be invalidated and regenerated
  wherever WS1 sampling distributions or WS8 spectral/U kernels change the
  production sampling law. Preserve independent numerical/statistical contract
  tests and the isolated design experiments reproduced above; do not relabel
  older captures as current qualification.
- Region objective wiring currently leaves fixed display-footprint inputs
  unset because the continuation job has no view-independent world footprint
  input, and voted-interior peak variance uses pilot domain density fallback;
  supply those inputs/validation peak variances before claiming full region
  objective closure.

**Remaining qualification obligations.**
- Shared QEI infrastructure owns qualification; coordinate exclusive M2 access
  and do not create a competing runner. Final combined programme qualification
  remains WS7.
- Still pending: mounted WebGPU-exclusive spatial accuracy (S3-S5 controls),
  statistical confidence/conditional-se and terminal linear-SE checks, capacity,
  cancellation, responsiveness and 16 ms watchdog requirements, development
  resource-value curve, independent acceptance, and final integrated WS7 rows.
  No M2, hardware, browser, timing, capacity-calibration or integrated
  acceptance is claimed from CPU/focused checks.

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
| D · U9/U11/D10/H5, P2/P5 | Exclusive base M2 16 GB, verified WebGPU, [runbook](../runbook.md) and [selection procedure](../../../plans/t2-light-and-form/ws6-execution.md#5--marginal-value-and-device-lock). ≥8 balanced AB/BA pairs per edit, ≥30 confirmed cancels. Frame p95 upper paired 95% increase ≤10% vs off, cancel request through scratch release p95 ≤50 ms, longest unit ≤16 ms, zero breaches including 32,768-root raw read. List each traced GC overlap. Zero motion sampling, navigation dropout or stale presentation. Measure first-light, full settle, G3 delay, queue, transfers and ≥10-edit memory trend. Unexplained growth blocks. |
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
