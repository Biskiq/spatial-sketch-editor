# G4 · Stage 6b design and qualification brief

**Planning draft for review. Nothing here authorizes implementation.** This brief covers Stage
6b, the [programme](./g4-programme.md#implementation-sequence) checkpoint that closes G4:
"Independent Lab, Stage, Preview, backend and Hall-scale evidence, self-review and reconciled
register. Record every unresolved limit."

It starts from the Stage 6a landing (`d66f4e0a3`, PR #623) and its
[evidence](../../qa/g4-stage-6a/README.md). The authorities are unchanged:

- the [decision record](./g4-architecture.md)
- the [register and gates](./g4-programme.md#qualification-contract)
- the [commission](./directional-optics.md#g4--caustic-flux-on-actual-receivers)

The owner's product policy for 6b (§1) is adopted. The [advisor packets](./g4-stage-6b-advisor-packets.md)
are technical input, adjudicated against the repository and these contracts. All three have
answered. Their [adjudication](./g4-stage-6b-adjudication.md) is folded into
this brief, which is now the implementation-ready design, subject to planning review. Accepted
decisions move into the programme or the ADR as their workstreams land, and this file is deleted
with the programme.

Classification used throughout:

| Class | Meaning |
| --- | --- |
| **Mandatory** | An existing acceptance obligation, or one set by the §1 policy |
| **Correction** | Landed code contradicts a contract or policy |
| **Evidence-driven** | Selected by the measurement protocol in §5 |
| **Optional** | Outside 6b closure |

**Provisional** marks a technical choice that waits on a planned measurement or witness
(§8.3–8.4).

## 1. Product policy for Stage 6b

**Subsequent owner decision · [WebGPU only](../../reference/rendering.md#one-renderer-one-generation).**
WebGPU is the sole backend for G4 development, optimization, capacity calibration, mounted
testing and acceptance, effective immediately. Retire the WebGL2 arm of WS0, W7/I2/F12,
WS5/U9/U11 and WS7, including the C5 pressure sweep, responsiveness comparison, visual captures
and dual-backend exit. Mark it superseded in any in-flight plan or register. Preserve original
observations and advisor inputs. Require the actual initialized WebGPU backend in both hosts.
Missing device evidence remains open. No P1–P6, independent reference, H8 audit, pressure, loss,
explicit optical fallback or live acceptance test on WebGPU is waived. Host retirement is
separate engineering.

On any observed backend other than WebGPU, G4 withholds with reason `webgpu-required` and
advertises no qualified result. Active G4 qualification runners reject a non-`webgpu` argument
with exit status 2 instead of launching WebGL2. Non-G4 compatibility keeps the existing renderer
fallback.

Owner directions, 2026-12-18; P5's memory configuration settled the same day. These are settled. The plan resolves what follows from them.

| ID | Policy | Consequence for the plan |
| --- | --- | --- |
| P1 · Dielectrics | Dielectric casters are mandatory for closure: the glass-lens exit witness, and mixed reflective and refractive scenes. Path ownership stays physically defensible. | Scene-wide withholding is a defect to remove, not a fallback for closure. The method follows the Packet A adjudication. |
| P2 · Capacity | The 128 MiB CPU and 64 MiB GPU incremental-optics ceilings are revisable engineering policy. A larger shared budget is acceptable when it buys quality, spatial accuracy, reuse, capability or scale, provided interaction stays responsive and system memory pressure stays acceptable on the floor tier. Capacity growth and efficiency are examined together. Extra memory never hides duplication or wasteful representations. Shared accounting, bounded residency, predictable admission, cancellation, release and graceful degradation remain mandatory. | The budget is **selected by evidence** (§5.4), not set by decree. The historical ceilings become comparison baselines. Grand Hall caustics are the intended outcome; withholding is only a safety fallback. |
| P3 · Spatial accuracy | The spatial gates stand. Measure production-scale error against independent ground truth before choosing receiver resolution, reconstruction or refinement. Prefer adaptive refinement, better allocation and justified expansion to a narrower claim. | WS6 measures first; the adjudicated Packet B methods then select the engineering approach. A narrower resolution claim is a last resort, not a planned exit. |
| P4 · Colour, suffix and receivers | Adopted: spectral-first physical composition with a qualified display projection; full state-gated suffix coverage with qualified dispersive replay; the receiver and material families qualified through Stage 4c. Comparison controls and labelled fallbacks stay. No default to unqualified terminal truncation or unsupported material approximations. | These become the production defaults and are qualified live (WS8). |
| P5 · Hardware tier | The Apple M2 MacBook **with 16 GB** is the minimum supported performance tier, not a ceiling. The required journeys qualify on it. Better hardware may run larger budgets and higher quality. Weaker devices are not a closure requirement. | Physical-device evidence is M2. Reduced-budget runs test admission, degradation, eviction and recovery, and are labelled **simulated pressure**. |
| P6 · Responsiveness and visual target | The initial targets are adopted (§5.3). Measure edit-to-first-valid-light, settled refinement time, G3 interference and memory across repeated edits. Continuous creative interaction ranks above fast background completion. The visual target is a realistic, polished spatial exhibition with reflective and refractive objects, physically plausible caustics, coherent indirect light, and stable presentation while navigating and editing. | Background refinement may take longer if responsiveness, correctness and continuity hold. WS0 authors the exhibition World as the acceptance scene. |

## 2. Principal findings

1. **6a proved CPU and contract integration, not the product.** These are all open, and all
   mandatory: production canvases booted on verified WebGPU (I2), live-pixel acceptance (F12),
   measured capacity and scheduling (U9, U11), Hall-scale adoption (D10, H5), independent audit
   (H8), no isolated laboratory renderer (I4), and witness promotion (I6). 6a named each one, so
   none was lost.
2. **Glass disables caustics for the whole scene.** Any `surface.kind === 'dielectric'` withholds
   the scene (`ordinary-partition-unqualified`). The cause is in D1. A straight query that crosses
   glass returns `refracted-path-required`, and D1's estimators disagree on what that means:
   - G1 Area correction fills T = 1, treating the glass as **open**.
   - Shadow rows keep a zero in the mean, treating it as **occluding**.
   - Exchange drops the sample as `UNCERTAIN`, so the energy is **lost**.

   The ADR already assigns `L S⁺ D` through solids to G4. G4 already emits from area rectangles,
   so the direct estimators can take a definite G4-owned zero. Diffuse-first light crossing glass
   (`L Q S⁺ Q`) is D1's own class and needs D1's own approximation: a black absorber darkens
   what lies under a lens or glass table. P1 makes the fix mandatory.
3. **Caustics disappear during navigation.** Only settled G3 view tiles consume the retained
   field, and the D1 display banks have no raster world-surface caustic term. This contradicts the
   commission ("navigation consumes retained world light; preserve deposits across camera moves"),
   the ADR row "Raster world surface" and the P6 continuity target.
4. **Capacity is neither shared nor selected.**
   - `caustic-producer.ts` creates a private 128 MiB ledger and a private 128 MiB capacity for the
     coupled solve, against `optics/capacity.ts` and ADR §7.
   - D1 is charged after dispatch. In the Grand Hall it settles at 122.3 MiB and peaks at
     173.8 MiB ([I2](./i2-qualification.md)), even after the lossless compaction of 2026-12-15.
   - The modeled numbers are JSON-size estimates, not measurements.

   Under P2 the fix is shared, predictable admission across families, an efficiency audit, and a
   budget chosen by measured value. Holding the old number is not the fix.
5. **Receiver resolution was qualified at a different scale from the one production uses.**
   - **Qualified (U2 at 2b and 5c):** 6.25 mm cells against 2–4 cm σ features.
   - **Production:** uniform 0.125 m leaves, 0.25 m in the Hall. Smoothing width tracks cell size
     (σ ≈ h/2).
   - **Not wired:** the adaptive receivers B1, B2, B6, B7 and B8 were built at 2b, but production
     does not use them.
   - **The guard measures disagreement, not accuracy.** It compares Neumann with identity, two
     estimators against each other, never against ground truth.

   Total flux agrees with the analytic value (Cabinet z +0.30), but that is energy, not spatial
   accuracy. Even that is unreliable per update:
   - Across 24 production-budget updates, the 10% footprint-flux check (|difference| + t₇
     half-width) passes 11 times; the median is 10.7%.
   - The successive-update cell L1 of 0.29 implies about 26% cell relative SE.
   - U2 was measured at a single sub-cell phase.

   The advisor estimates that one 32,768-root update cannot reach the 5% lens peak gate at any
   resolution; WS6-measure tests that. Independently of it, ADR §2 makes the progressively
   accumulated field the product, so the spatial gates qualify the settled field, with its settle
   time reported.
6. **Sky never passes through glass.** The producer labels sky `untransported-sky`, although
   G4's `ForwardSkyField` contract exists. A frosted pane under an overcast sky lights nothing,
   which contradicts the programme's frosted-pane goal, P1 and the P6 target.
7. **The accepted 4c policies are not production defaults.** The producer emits `rgb-control`
   with `linear-rec709` units. `spectralFirst` is set only by the 4c harnesses. G3 marks dispersive
   G4 hits `dispersiveRgbBoundary`. P4 makes spectral-first composition and dispersive replay the
   production defaults.
8. **Hall phases run without yielding:** receiver build 561 ms, reconstruction with CG 864 ms,
   RHS 1,301 ms. G4 and G3 rest tiles share rank 5 in one non-preemptive slot, and the producer
   waits for D1 by polling `d1.busy()`. This misses the 16 ms longest-unit target by about 80×.
9. **Valid work is thrown away.**
   - A camera rest replans D1 fine pages and calls `bounce.forget()`, which clears and fully
     recomputes G4 (4–8 s). That is camera-triggered world sampling, which the ADR forbids.
   - A gain-only edit retraces everything (the A8 deviation).
   - The receiver mesh and graph, which depend only on the geometry epoch, are rebuilt on every
     update.
10. **Per-frame work scales with the field, not with what changed.** Every frame, `publish()`
   rebuilds the publication: a Q provider, a `JSON.stringify` and a hash. The controller and the
   Stage recompute `transportShading`. Every G3 tile job carries the whole field and mesh worker →
   main → worker. This is duplication that P2 says must not be absorbed by a larger budget.
11. **Register reconciliation.** The 6a record's `closure()` note was stale. Commit `1d86961fa`
    keeps closure live during a restorable coupled caustic job; it still returns null during an
    ordinary D1 re-solve. This PR corrects the record.

## 3. Reconciled scope

| Obligation | Source | State at `d66f4e0a3` | 6b class |
| --- | --- | --- | --- |
| Live Stage and detached Preview, verified WebGPU, live-pixel acceptance | I2, F12, W7 | Canvases not booted | Mandatory |
| Dielectric casters, D1 refractive partition, mixed metal and glass | P1, commission, W1, W4, W7 | Scene-wide withholding | Mandatory + correction |
| Sky through refractive casters (`L_sky S⁺`) | P1, P6; programme goal (frosted pane); ADR §5 owner | `untransported-sky` | Mandatory |
| Navigation world term | Commission, ADR, P6 | Absent | Correction |
| Shared capacity, efficient residency, evidence-selected budget | P2, U9, ADR §7 | Private allowance; modeled bytes | Mandatory + correction |
| Scheduling, cancellation, interference | U11, ADR §7.2, P6 | Synchronous phases; shared rank | Mandatory + correction |
| Spatial accuracy at production scale, on the settled field, worst sub-cell phase | P3, W2, H3, spatial gate | Mean field at 6.25 mm, one phase; per-update gates inconclusive | Mandatory |
| Spectral-first composition, state-gated suffix, dispersive replay, 4c receiver families as defaults | P4, U1, U3, U4 | Harness only; production RGB | Mandatory |
| Gain-only rescale | A8 deviation, ADR §7 | Full retrace | Mandatory |
| Reuse across D1 transitions and camera rest | ADR §7, P6 | Full recompute | Correction |
| Studio/no-D1 explicit route | ADR §5, W7 | Coverage gap | Mandatory |
| Remaining W8 journeys: IOR, absorption, weather, remote blocker, alpha arrival, Save, Escape, scrub, constrained budget, eviction, cold replay; genuine two-source illumination | W8 | Not exercised | Mandatory |
| Per-update confidence calibration | H1–H3 | SD/SE 0.84 over 24 updates | Mandatory (re-verify per configuration) |
| Adoption and presentation cost | D10, H5 | Modeled | Mandatory |
| Independence of design, selection, estimation and audit | H8 | — | Mandatory |
| No isolated laboratory renderer; witnesses promoted | I4, I6 | CPU runner only | Mandatory |
| Grand Hall caustic support | I2 handoff, P2 | Hall has no caster | Mandatory (withholding is only a safety fallback) |
| Exhibition visual acceptance | P6 | WS0: full-scene graded glass orb shows coarse speckle at 85.8%–86.0% G3 prime-pixel withholding (`uncertain-paths`, `shading-normal-leak`); radiance p95 now uses owned pixels | Mandatory |
| G3 primary-pixel withholding / graded visual convergence | P6, F7, H8 | WS0 historical: 85.8% (WebGPU) / 86.0% (WebGL2, superseded) unresolved on full scene; no WS0 denoiser. WS1: 143,988 owned / 0 unresolved under G4 composition, but G4 is unqualified and refuses 143,244 pixels; WS7 visual acceptance open | Mandatory (WS1/WS4 investigation, WS7 acceptance gate) |
| Per-frame publication and shading cost | Finding 10 | Present | Correction |
| Conditional modes: Sinkhorn 1-hop, splitting K=1, U6, D4 off | 6a registry | Conditional | Evidence-driven |
| Experimental modes: Owen RQMC, learned guides | 5c, 6a | Experimental | Optional |
| Weaker-than-M2 device qualification | P5 | — | Optional; safe degradation covered by simulated pressure |

Nothing is reclassified downward.

## 4. Architectural assessment

### 4.1 What holds

- **Partition.** One owner per path, the language cut, tagged references, and additive linear
  channels exact to 4.44e−16.
- **Lifecycle.** Stale-install rejection, ABA, crash restart and zero wrong-epoch frames, in CPU
  integration.
- **D1 coupling fails closed.** Since `1d86961fa` it does so without aborting G3 during a coupled
  job.
- **Mode registry** `g4-caustic-modes/1`, with explicit dispositions.

### 4.2 Corrections

| # | Contract or policy | Landed behaviour | Direction |
| --- | --- | --- | --- |
| C1 | P1; ADR §5 (S includes solid transmission; diffuse-first stays ordinary) | Whole-scene dielectric withholding; D1 open, occluding or lossy depending on estimator; no sky through glass | Definite G4-owned zero in G1, H₀ rows and raster; no refracted G4 history from shadow-off sources. Guarded straight-chord transmission in D1 exchange and display gather, counted only on diffuse-patch hits; W5a/W5b production/D1 witnesses pass, while mounted WS1 qualification remains open ([ws1-evidence.md](../../qa/g4-stage-6b/ws1-evidence.md)). G4 sky emission through casters. Per-caster admission, with labelled raster transmission while a caster has no current G4 result. Glazing uses the thin-sheet recipe. |
| C2 | Navigation consumes retained light; P6 | Caustic only in settled G3 tiles | Raster world-surface term: Q × local response, once, through the D1 display and material bank |
| C3 | P2; ADR §7 | Private allowances; D1 charged after dispatch; modeled bytes | Every family reserves through one shared ledger before dispatch, using a phase timeline. Measured accounting. Separate CPU, GPU and joint unified-memory caps. Four residency classes in one pool. Degradation ladder. Budget from §5.4. |
| C4 | ADR §7.2; P6 longest unit (§5.3) | Synchronous receiver build, CG and RHS; polling wait | Sliced CG and assembly; awaitable D1 settle; first-valid G4 ahead of G3 rest tiles, then 2 : 1 alternation with floored ageing (R3) |
| C5 | ADR §7 change classes | D1 page replan and camera rest recompute G4 | Key products on their true dependencies: epoch, D1 operator and patch set, sources, shading. Keep receiver geometry per geometry epoch. |
| C6 | A8, ADR §7 | Gain-only retrace | Retain relightable channels inside admitted capacity; replay when evicted |
| C7 | ADR §7.4 transfer rule; P2 no duplication | Per-frame rebuild, per-tile round trip | Worker-resident generation referenced by id; memoize by (roots revision, D1 serial) |
| C8 | P4 | Production RGB; dispersive RGB boundary | Spectral-first production path and dispersive replay as defaults; RGB kept as a labelled comparison control |

### 4.3 Interactions

- **C1 changes D1.** Scenes without glass must be numerically unchanged, and every D1 gate (D1/D2
  RMS, LF5 sealed, P7) is re-run with glass present.
- **C3 couples to C5, C6 and the WS6 refinement choice,** because each spends bytes to buy reuse
  or accuracy. They are selected together by value per MiB (§5.4), never one at a time.
- **C3 extends to D1.** Admission is predictable only if D1's peak is reserved, or declared as a
  phase envelope, before dispatch. 6b changes the I2 after-dispatch charging, which was accepted
  only as I2 evidence, and keeps D1's arithmetic and compaction unchanged.
- **C1 adds two dependencies.** Glass IOR and absorption edits reach D1 exchange. Sky,
  weather and time-of-day edits reach G4.
- **C2 makes reconstruction error visible during navigation,** so WS6's measurement comes before
  visual acceptance.
- **C4 shortens latency, not throughput.** P6 accepts longer refinement.

## 5. Qualification methodology

### 5.1 Proofs and evidence classes

The programme's three proofs stand: language cut, estimator against an independent reference, and
production pipeline. Every item of evidence states its class, and no class substitutes for
another.

| Class | Runs on | Establishes | Never establishes |
| --- | --- | --- | --- |
| K · CPU contract | Node/Vitest, fixed seeds | Laws, ownership, ordering, determinism, refusal | Memory, frame time, pixels, backend behaviour |
| S · CPU statistical | Node, independent streams, separate reference | Expectation, bias, variance, discretization, calibration | Device behaviour |
| P · Production pipeline | Booted Stage and detached Preview, production bindings (I4) | Ownership mask, wrong-epoch frames, composition, per-term linear and graded images | Statistical accuracy beyond S |
| D · Physical device | Apple M2 floor tier, verified WebGPU | Responsiveness, memory and pressure, adoption, visual acceptance | Correctness without K, S and P |
| D-sim · Simulated pressure | M2 with lowered budget or injected eviction | Admission, degradation, eviction and recovery behaviour | Performance of weaker hardware |

The separations that matter here:

- Total energy (flux z) is not spatial accuracy (peak, FWHM, L1, centroid, dark maxima).
- Sampling efficiency (variance per root, the D10 ledger) is not end-to-end performance.
- Throughput is not responsiveness.
- Ledger-accounted bytes, modeled bytes and device memory indicators are three different
  quantities.

### 5.2 Evidence matrix

| Gate or row | Class | Scenes | Design | 6b exit |
| --- | --- | --- | --- | --- |
| Conservation, validity | K, S | Cabinet, Hall, glass slab, no-D1 studio, exhibition | Exact ledgers, FP64 reference | Passes, including glass and no-D1 |
| Transport ±1% | S | Analytic mirror, lens, slab | ≥8 randomizations; reference half-width ≤ tol/3 | All caster kinds |
| Spatial resolution | S, then P | Lens focus at production scale; 2–4 cm σ controls on production receivers; per room | Five-term decomposition; three-tier reference; scene and lens-ROI ladders; ≥8 sub-cell phases ([adjudication B1–B7](./g4-stage-6b-adjudication.md#packet-b--production-scale-reconstruction)) | Gate met on the settled field at the worst phase |
| Broad transmission SE | S | Frosted pane lighting a room, under sun and overcast sky | Relative SE at lit footprints and patches | ≤3% / ≤1% |
| Dielectric ownership | S, P | Witnesses W1–W7 ([adjudication](./g4-stage-6b-adjudication.md#witnesses-for-ws1)) | Tagged full-path reference | All pass; advisor figures reproduced before reliance |
| Direction, spectral, path classes | S, P | Stage 4 fixtures on production bindings; dispersive lens | Per-class normalized RMS, sentinels, prism order | Spectral-first defaults qualified live |
| Diffuse field regression | S | D1 scenes with and without glass | D1/D2 RMS, LF5 sealed, P7 | Unchanged without glass; gates met with glass |
| Integration | K, P, D | Cabinet, Hall, Grand Hall, exhibition | Stale installs, leases, motion solves, wrong-epoch first-draw frame probe | Zero on WebGPU |
| Capacity (U9) | D, D-sim | Grand Hall with caustic witness; exhibition | §5.4 selection protocol; measured phase timelines | Budget selected and admitted predictably; rollbacks shown under D-sim |
| Responsiveness (U11) | D | Hall and exhibition during orbit, gesture and edit bursts | §5.3 targets, paired against a G4-off control | Targets met |
| Adoption (D10, H5) | D | Cabinet, Hall | ≥8 AB/BA pairs per consequential edit; paired 95% | Measured |
| Lifecycle (W8) | K, P | All W8 journeys | Scripted on the production Stage | All pass |
| Visual (P6) | P, D | Exhibition World | Owner review of live Stage and Preview on the M2 | Accepted |
| Independence (H8) | Process | All | Separate design, selection, estimation and audit authors | Audit report |

### 5.3 Responsiveness and continuity targets

These are adopted as the initial qualification targets. Each is measured on the M2, on
verified WebGPU, paired against the same journey with G4 off.

| Target | Threshold |
| --- | --- |
| Stage frame-time p95 | Within 10% of the G4-off control |
| Cancellation p95 (request to scratch released) | ≤50 ms |
| Stage frame-time p95 on the M2 floor | ≤33.3 ms (30 FPS) acceptable; ≤16.7 ms (60 FPS) aspirational and not blocking |
| Longest non-yielding worker unit (hard watchdog) | ≤32 ms, zero breaches, with no exemption for garbage collection |
| Navigation-induced caustic disappearance | Zero |
| Camera-motion-triggered world sampling | Zero |
| Stale-field or wrong-epoch presentation | Zero |

**Worker slice policy** (owner decision, 2026-12-22; it replaces the original ≤16 ms longest-unit
gate):

| Level | Limit | Role |
| --- | --- | --- |
| Preferred cooperative slice | 8 ms | Design target for yielding |
| Soft watchdog | 16 ms | Recorded and attributed by phase; never blocks acceptance by itself |
| Hard watchdog | 32 ms | Zero breaches required during qualification |

- The limits apply to dedicated workers only. They do not authorize main-thread blocking of the
  same length; the frame-time rows govern the main thread.
- Viewport responsiveness and throughput rank above finer slicing. Do not split a unit only to
  clear the soft watchdog.
- Cancellation, the ≤10% overhead bound, and every correctness, memory and lifecycle gate are
  unchanged.
- **WS5** is accepted under a scoped exception that covers only its outstanding watchdog
  obligation. **WS6-correct** implements the correction, **WS8** must not regress it on the
  spectral path, and **WS7** verifies the integrated tree. The recorded captures (longest unit
  33.5–101.6 ms) do not meet the hard limit, so the obligation is open.
- Evidence recorded before this decision keeps its original 16 ms threshold and verdict.

Also measured and reported, with no fixed threshold:

- soft-watchdog breaches, by phase and garbage-collection overlap
- edit-to-first-valid-light
- settled refinement time
- G3 tile delay with and without G4
- queue latency of other optical jobs
- memory high-water and trend across repeated edits; growth after the first settle is a leak
  until explained

A longer refinement passes if every target above holds.

### 5.4 Capacity selection protocol

The budget comes out of this procedure. It is not chosen in advance.

1. **Inventory.** Measure per-family, per-phase live bytes from the shared ledger for the Cabinet,
   Hall, Grand Hall and exhibition. Record the device indicators the browser exposes. List every
   duplicate copy, transient serialization and rebuildable structure.
2. **Remove waste first.** Fix the duplication in finding 10 and C7, and check that each retained
   representation is the most compact lossless form. Record the bytes saved. Nothing spent in
   later steps may stand in for this step.
3. **Value curves.** For each candidate use of memory, measure marginal value per MiB:
   - adaptive leaves: spatial error, from WS6
   - retained relightable channels: gain-edit latency
   - retained receiver geometry: update latency
   - replicates and roots: SE
   - D1 fine pages: display quality

   Value is measured on the qualification metrics, not on proxies.
4. **Floor-tier envelope.** On the M2, sweep the shared budget in 64 MiB steps on WebGPU.
   Measure the §5.3 targets plus system pressure: renderer and GPU process footprint, GC pause
   distribution and OS memory pressure. Then:
   - The **knee** is the first step at which any §5.3 target fails, OS pressure reaches WARN, swap
     is sustained, or a worker or context is lost.
   - Measure the amplification α (device-observed ÷ ledger bytes) per domain: CPU, GPU and the
     joint unified-memory pool.
   - B_max = ((1 − m)(knee − baseline) − GC headroom − one-sided 95% margin) / α, starting with
     m = 0.25. On unified memory the CPU and GPU budgets also meet one joint cap.
   - B_min = the largest mandatory peak over the qualification scenes × 1.15. B_min > B_max fails
     qualification and calls for compaction, never withholding.
   - The envelope is physical, measured on the 16 GB M2 (P5). Simulated pressure never sets it. A
     device with less memory is not a qualification target and degrades safely.
5. **Allocate.** Above B_min, add optional increments in descending value per MiB until B_max or a
   diminishing-returns cutoff, rounded down to 32 MiB. Every qualification scene must meet its gates,
   reported per scene. The degradation ladder is the reverse order, starting from adjudication
   C14. Withholding is the last rung, labelled, and triggered only by observable runtime
   conditions (C15).
6. **Higher tiers.** Admit larger budgets on more capable hardware only by rule: a declared tier
   signal and a re-run of step 4 on the larger configuration, or an explicit statement that the
   larger tier is unqualified. A browser cannot distinguish M2 memory configurations, so in 6b
   every device runs the floor policy and higher tiers are recorded as unqualified.
   `deviceMemory` is only a downward guard.
7. **Record.** Record the selected numbers, curves and margins as engineering policy in the ADR,
   replacing the historical ceilings. The 128/64 MiB ceilings stay in the evidence as the
   comparison baseline.

Measurement uses a local lab harness (adjudication C32): `footprint` and `vmmap` on the renderer
and GPU processes, `memory_pressure`, CDP tracing for GC and slices, separate leak journeys, and
interleaved AB/BA pairs with n ≥ 8. Simulated pressure is evidence for admission, eviction, ladder
transitions, withholding integrity and recovery, never for physical ceilings.

### 5.5 Statistical protocol

- The programme protocol is unchanged: ≥8 randomizations, Student-t or paired bootstrap, and an
  inconclusive result is never a pass.
- Calibration is re-measured for every production configuration (glass, adaptive receivers,
  coarsened Hall, spectral-first). It uses M = 200 independent updates against converged truth,
  stratified by footprint flux, lit patches and lit or peak cells.
- Aggregate intervals (patch, footprint, centroid, peak, FWHM, L1) come from replicate-level
  functionals, never from cell SEs combined in quadrature.
- Spatial ground truth comes from an independent reference, never from production's own
  estimator pair.
- The acceptance check is |mean − reference| + t·√(SE²prod + SE²ref) + unmeasured reference
  systematics ≤ tolerance.
- A result is inconclusive, never a pass, under any of the six conditions in
  [adjudication B18](./g4-stage-6b-adjudication.md#packet-b--production-scale-reconstruction).
  A feature below the local resolution envelope reports `INCONCLUSIVE — UNDER-RESOLVED`.
- Selection (refinement and bandwidth) uses fresh independent pilots, never the reported
  samples (ADR §4).

## 6. Workstreams

The [WS6-correct implementation plan](./ws6-correct.md) specifies the proposed numerical
pipeline, its ownership boundaries and [qualification matrix](../../qa/g4-stage-6b/ws6-correct/README.md).
Its isolated experiments support design selection only. Production qualification and the
joint §5.4 budget lock remain open.

| WS | Content | Class | Depends on | Effort | Agent tier |
| --- | --- | --- | --- | --- | --- |
| WS0 | **Qualification runner, telemetry and exhibition World.** Boot Stage and detached Preview on production bindings, on verified WebGPU. Wrong-epoch frame probe; per-term linear readback; ledger phase timelines and device indicators; scheduling event log; M2 runbook. Author the exhibition World in ordinary F2 source: reflective and refractive objects, glazing, multiple rooms. Register reconciliation. | Mandatory (enabling) | — | M–L | Strong implementer |
| WS1 | **Dielectric partition.** (a) A definite retained G4-owned zero in G1, H₀ rows and raster; no refracted G4 history from shadow-off sources. (b) A V1 straight-chord query through admitted solids (Fresnel, Beer–Lambert, exit TIR, opaque cores), used only by D1 exchange and display gather and counted only on diffuse-patch hits; a gather ray that escapes through a solid scores zero. (c) Per-caster admission; labelled raster transmission while a caster is pending or withheld. (d) G4 sky emission through casters, with the ADR §7 sky, time and weather change classes. (e) Rough-sheet measurement and disposition. (f) **G3 primary-pixel withholding and dielectric visual convergence:** root-cause the 85.8%–86.0% unresolved (`uncertain-paths`, `shading-normal-leak`, 64 spp full-pixel rejection) primary dielectric/specular pixels on the full exhibition control and remove or bound the resulting graded-frame speckle without a premature denoiser; add pixel-withholding and visual-convergence gates with WS4/WS7. Witnesses W1–W7, including nested identical occurrences. **Status (PR #632):** implementation integrated; W5a/W5b/W6a witnesses pass; clean mounted WebGPU qualification passes 222/249 strict gates and fails 27 (WS8 receiver families/U-store, 0.5 m coarsened cell vs 0.125 m, presentation/lifecycle and post-burst gates); not qualified and does not claim closure ([ws1-evidence.md](../../qa/g4-stage-6b/ws1-evidence.md)). | Mandatory + correction | WS0; (d) WS5 for cost | XL | Frontier design and review; strong implementer |
| WS2 | **Navigation world term.** Q × local response once in the D1 display bank. Owned G3 pixels replace it. Valid during motion; withdrawn on the first affected draw. | Correction | WS3 | L | Frontier design; strong implementer |
| WS3 | **Resident generation and publication.** Worker-resident caustic generation referenced by id; memoized publication and shading; no per-tile field round trip. | Correction | WS0 | M | Strong implementer |
| WS4 | **Lifecycle and reuse.** (a) Dependency-keyed reuse across D1 transitions and camera rest; receiver geometry per geometry epoch; studio/no-D1 explicit route; remaining non-glass W8 journeys. (b) Relightable retention at the §5.4 allocation: the per-source unprojected linear field under a frozen reconstruction operator, plus per-source data sufficient for the reported intervals; gain edits recombine, project, restrict and solve; a residual bucket whose gain edits replay ([C16](./g4-stage-6b-adjudication.md#packet-c--shared-capacity-retention-and-scheduling)). (c) **G3 pixel-withholding and graded-frame visual-convergence gate:** track owned/unresolved/`withheldRatio` readback across lifecycle changes, work with WS1 to root-cause residual `uncertain-paths`/`shading-normal-leak` withholding and reject settled frames with severe speckle. | Mandatory + correction | (a) WS0; (b) WS5 | L | Strong implementer; frontier review of proofs |
| WS5 | **Shared capacity, efficient residency and scheduling.** One pool with four residency classes and CPU, GPU and unified caps. Reserve-before-dispatch for every family: whole-job timelines, and preflight envelopes with labelled clamping for D1 and adaptive G4. Dry-run eviction by cost-aware GreedyDual-Size. The §5.4 protocol, ladder and withholding criterion. Cursor-sliced receivers, roots, CG row blocks, RHS and coupled solve at 8 ms, yielding through `MessageChannel`. Resumable rank-5 quanta; split 5a/5b with G3 : G4 = 2 : 1; floored ageing; navigation cooldown; upload pacing. Epoch-gated transferable publication and worker-resident G3 handles. (inventory — **complete for the measured headless CPU receiver/candidate path**, [evidence](../../qa/g4-stage-6b/ws5-inventory/README.md)): the WS6-measure defect (`ReceiverMesh.estimatedBytes` understated retained V1 mesh about 10.6× at 31.25 mm) is corrected with a calibrated V8 heap-shape model; the receiver graph is compacted (retained 2.76–3.21× lower, post-build heap about 1.5–3.8× lower, mesh amplification 1.01–1.26×) and the geometry wrapper is accounted, reported and charged separately (combined receiver estimate 1.00–1.21× observed retention); finding 10/adjudication C7 duplication is absent on the WS3 resident path. Single per-Canvas UMA capacity propagation (`CausticCapacitySync`), D1 ledger calibration (`2.0×`), reserve-before-dispatch phase-timeline admission, cooperative `MessageChannel` slicing, rank 5a/5b + 2:1 WRR + resumable quanta, 2-stage progressive `12.5% → 100%` delivery, dual-slot `installAtomic()`, physical M2 WebGPU verification (`B_min = 306.8 MiB`, `B_max = 1,200 MiB` at `alpha_tree = 7.04`, `m = 0.25`; settled-presentation orbit WebGPU AB/BA `[+0.37%, +5.53%]` at `8732298b1`, worker-reported cancel p95 `15.4 ms` (main-thread `5.4 ms` figure withdrawn), 10-edit leak slope `-23 MiB/edit`; original 16 ms watchdog targets **not met**, coarse `raw-field` unit; accepted under the scoped §5.3 exception, with the ≤32 ms hard watchdog owned by WS6-correct and verified by WS7), and provisional operating point `OPTICAL_FLOOR_POLICY` (`status: 'provisional-pre-measurement'`, `320 CPU / 96 GPU / 384 unified MiB`) are **complete** ([evidence](../../qa/g4-stage-6b/ws5/README.md)); full §5.4 64 MiB knee sweep awaits WS1 dielectric qualification closeout and WS6-correct adaptive focus leaves; WebGL2 G4 obligations are superseded by the owner's WebGPU-exclusive G4 directive. | Mandatory + correction | WS0; WS3 | L–XL | Frontier policy; strong implementer |
| WS6 | **Production-scale spatial accuracy.** (measure — **complete**, [evidence](../../qa/g4-stage-6b/ws6-measure/README.md)) The five-term decomposition, the three-tier reference, both ladders, a 10-phase sweep of U2, and M = 200 calibration of the current configuration on pinned post-WS0 baseline `0d4d41312`. Revised after review: every Neumann field is evaluated on the production bandwidth schedule; the guard does not track true L1; all gates pass for h/σ ≤ 0.25 on the isotropic-Gaussian fixture; the 5% lens peak gate is still inconclusive at 500k launched rays; repeated progressive looks need a sequential correction. (correct) Adaptive 2:1 leaves by the ADR §4 pilot protocol, with runtime, memory and pilot discovery still to be verified. Retire or replace the disagreement guard; Replicate-SURE is an unverified candidate that needs an N-decay law, a heteroscedastic tr(S_τ Σ̂) risk with off-diagonal terms, and qualification on discontinuities and the h/σ ≤ 0.25 envelope before selection. Progressive accumulation to a settled field. Caster-guided emission. Selection of h_min and R. Recalibration. Owns the worker watchdog correction transferred from WS5: zero units over 32 ms on settled refinement ([§5.3](#53-responsiveness-and-continuity-targets), [acceptance condition](../../qa/g4-stage-6b/ws5/README.md#watchdog-obligation-transferred-to-ws6-correct)). | Mandatory | Measure: WS0 (done). Correct: WS5 value curves and settle-time policy | L | Frontier statistics; strong implementer |
| WS8 | **Accepted 4c policies in production.** Spectral-first composition with display projection; dispersive replay for glass casters; full state-gated suffix with a labelled terminal fallback; 4c receiver families; RGB kept as a labelled control. Spectral and dispersive worker units stay inside the §5.3 slice limits. | Mandatory | WS3; WS1 for dispersive casters | M–L | Strong implementer; frontier review |
| WS9 | **Atmosphere and world illumination on the GPU.** Scope and exit in [§6.3](#63-ws9-and-ws10-before-ws7). | Owner decision, 2026-12-24 | WS8 merged | XL | Frontier design and review; strong implementer |
| WS10 | **Incremental repair, adaptive retention, elastic hardware use.** Scope and exit in [§6.3](#63-ws9-and-ws10-before-ws7). | Owner decision, 2026-12-24 | WS9 merged | XL | Frontier design and review; strong implementer |
| WS7 | **Final qualification.** Live Stage and Preview on WebGPU; Grand Hall with mirror and lens witness; exhibition visual review; **graded-frame visual-convergence acceptance and G3 pixel-withholding gates** (reject severe speckle or highlight clipping on settled graded frames); U9, U11, D10, H5; every §5.3 target on the integrated tree, including zero hard-watchdog (32 ms) breaches and frame p95 ≤33.3 ms; H8 audit; I6 promotion; reconciled register; unresolved-limit record. | Mandatory | All | L | Strong implementer; independent auditor |

### 6.1 Sequencing

```text
Wave 1  (no open decision)     WS0 ─┬─ WS3 ─┬─ WS2
                                    │       └─ WS8 (non-dispersive part)
                                    ├─ WS4a
                                    ├─ WS6-measure
                                    └─ WS5-inventory (§5.4 steps 1–2)
Wave 2  (adjudicated)          WS1 a–c, e; WS6-correct design
                               WS5 policy, slicing and selection ── WS4b, WS1d
                               WS1 (a, b first; then c, e; d after WS5) ── WS8 dispersive
                               WS6-correct (uses WS5 value curves) → WS8 production port and joint witnesses
Wave 3                         WS8 → WS9 → WS10 → WS7 on the integrated tree, which closes G4
```

- **After WS6.** WS6 has landed. WS8 ports onto its kernel and qualifies the joint witnesses. The
  [transport handoff](./g4-transport-handoff.md) holds the WS8 scope, the WS6 baseline, remaining
  limitations and the WS7 audit. Later research candidates add no Stage 6b gates.
- **Wave 1 produces the evidence the selections need.** It measures current spatial error,
  byte inventory, duplication and phase timings. It also removes waste that would otherwise
  distort the budget.
- **Serialized files.** WS5 → WS4b → WS6-correct all edit `caustic-producer.ts`. WS3 → WS2 →
  WS8 share the publication and Stage files. WS1 owns the `diffuse/` estimators and caster
  admission.

### 6.2 WS6 before WS8, and the transferred gates

Owner decision, 2026-12-21. WS6 and WS8 each needed the other to pass the full-scene gates. WS6
lands first, WS8 ports onto its production kernel, and WS8 then carries the joint evidence.

| Transferred witness | Gates | Receiving owner |
| --- | --- | --- |
| `ws6.full-scene-g4-qualification` | 14 | WS8, PR #638 |
| `ws6.matched-g4-on-qualification` | 15 | WS8, PR #638 |
| `ws6.exhibition-artwork-qualification` | 17 | WS8, PR #638 |

- **Unchanged.** The ids, every gate and every threshold are those WS6 owned. The gate ids are listed
  in [`inventory.json`](../../../apps/editor/tests/e2e/g4-stage-6b/inventory.json).
- **Prerequisites.** `ws6-correct` and `ws8-explicit-u` in `capabilities.json` must both be landed.
  Until then all three witnesses report `outstanding`, which is neither a pass nor a failure.
- **Evidence.** Acceptance-tier mounted WebGPU runs on the 16 GB floor M2, on the WS8 head, with the
  full exhibition. The matched witness keeps its canonical journey history.
- **Effect.** They block WS8 from being merge-ready. WS6 may merge before they run, and is **not
  fully qualified** until they pass. WS7 keeps the final integrated qualification.
- **Why the Artwork view moved.** The Artwork is matte, but light reaches it after bouncing off
  the exhibition's dielectric walls and floor. That light needs explicit U, so before WS8 every
  such pixel is refused, which is correct. WS6 added this witness on 2026-12-22 so that the view
  stays required, and blocking, on the WS8 head.
- **What WS6 proves alone.** `ws6.matte-receiver-qualification` applies the per-pixel gates to a
  matte court: the exhibition's casters and matte Artwork without dielectric receivers. It
  covers the adaptive retained-Q field and says nothing about light on glossy receivers. A matte
  pass never offsets a glossy failure.
- **One production path.** WS8 supplies spectral lanes, explicit-U transport, its covariance,
  capacity, publication and relight through the WS6 kernel. No second kernel, and no WS8 event store
  in WS6.
- **One receiver rule.** Transport and display classify receivers with the accepted Stage 4a contract
  (`responseFamilyCompatibilityIssues`). An ordinary dielectric reflectance selects explicit U; it
  never drops the receiver's events.
- **Partly metallic receivers** may use the diffuse family scaled by (1 − metalness). D1 reflectance
  already contains that factor, so WS8 must show that it is applied exactly once, preserve Fresnel
  and the energy balance, and cover matte, dielectric, intermediate and fully metallic cases.

### 6.3 WS9 and WS10 before WS7

**After WS9–10.** The [synthesis](./g4-synthesis.md) and [replacement roadmap](./g4-roadmap.md) propose the successor to draft #647 for owner review. The decisions below record earlier delivery arrangements. The frozen-tree WS7 campaign remains required and awaits authorization.

Owner decision, 2026-12-24. WS8 ends with the view on the GPU. The rest of the approved compute
architecture follows in two slices, and WS7 then qualifies the integrated tree and closes G4.

The architecture in one rule: **keep valuable results, regenerate paths**, and let measured hardware
decide how much is kept. Physics, D1, the ray tree, I1, I2 and QEI stay the only authorities; the CPU path
stays as reference and fallback. Areas are derived from the scene to organize computation. They are never
authored or saved, do not follow Rooms, and do not cut off light between them.

| Slice | In scope | Exit |
| --- | --- | --- |
| **WS8** | The view, pixel ownership, bounce filter and caustic closure on the GPU, with the CPU as fallback; its cost at 1, 4 and 16 areas; the transferred and spectral witnesses | Its witnesses pass on its head; independent acceptance; owner merge |
| **WS9** | Atmosphere tables by recipe: the default shipped, others cached, new ones solved on the GPU. First arrivals, gathering, reconstruction and the hand-off to D1 on the GPU, by area. Cell size for each area. Path budgets for each source and glass object | Same light as the CPU reference within the accepted gates, for cold, lamp, sky and hour updates, in open, connected and multilevel Worlds |
| **WS10** | Repair of affected paths after an edit, from a compact note per path. Sky light split at the horizon. Retention by recompute cost. Memory, batches, cells and samples from measured headroom | A repaired World equals a fresh solve, also for formerly empty space, changed trajectories and changed sampling. Each quality level has its own evidence, and a stronger machine has run it |
| **WS7** | [Integrated audit](./g4-transport-handoff.md#ws7-integrated-audit) of the merged tree | G4 closes |

**Delivery, owner decision of 2026-12-24.** WS8 merges as one PR. WS9 and WS10 keep separate objectives and
exits but are **one continuous programme** of small merged checkpoints. WS7 follows with the one full campaign.

| Stage | Merges as | Evidence |
| --- | --- | --- |
| WS8 | PR #638 | Its witnesses on its head, independent acceptance |
| WS9 and WS10, each checkpoint | A small PR whose new path is off | CI, and GPU against CPU on the same draws |
| WS9 switched on | A checkpoint of its own | The affected witnesses; open, connected and multilevel Worlds |
| WS10 switched on | A checkpoint of its own | Repaired equals fresh; edit, memory and responsiveness witnesses |
| WS7 | The final audit | The full campaign and the 200-update calibration, on the frozen tree |

- **Why.** Any change of production or harness code invalidates all mounted evidence, so a full campaign before
  the last change describes a tree that no longer exists. WS10 repairs what WS9's kernels write down, so the two
  are designed together.
- **Order.** Repair is checked against a fresh solve, so it is switched on only after WS9 is.
- **Calibration once.** WS9 and WS10 both change sampling. Earlier slices report their statistics but do not
  claim the final calibration.
- **QEI is unchanged.** CPU references may be kept with its `cachedReference()`, keyed by problem, algorithm,
  precision, sampling and generator. Evidence about the product itself is never carried over a code change.
- **Handoff.** Architecture, evidence, checkpoints and their exits: [G4 compute architecture](./g4-compute-architecture.md).

Initial targets on the 16 GB M2 with one gallery, in seconds until finished light is on screen. They are
neither gates nor ceilings; the gates stay those of §5.

| | Before the GPU view | WS8 | WS9 and WS10 |
| --- | ---: | ---: | ---: |
| Camera move | 5.9 | 0.5–1 | 0.5–1 |
| Lamp edit | 17 | 8–9 | 2–3 |
| Sky or hour edit | 60–72 | 50–62 | about 5 |
| Cold start | 76 | about 65 | 12–25 |

World streaming, several GPUs, a second renderer or ray tree, a stored-ray network and saved view records
are outside all four slices.

## 7. Infrastructure, risks and alternatives

### 7.1 Infrastructure worth building

| Investment | Serves | Justification |
| --- | --- | --- |
| Dependency-keyed product reuse (`DependencyProof` on product keys) | WS4, WS2, later D1 and G3 | Removes 4–8 s recomputes after camera rest and gain edits |
| Worker-resident generation handles | WS3, WS2, WS8 | One owner of field bytes; no per-tile copies |
| Cooperative sparse linear algebra on `runCooperativeBatches` | WS5, D1 | Meets the §5.3 worker slice limits for G4 and D1 alike |
| Measured phase-timeline telemetry from the shared ledger | WS5, WS7, I2 | The §5.4 inventory; replaces modeled bytes |
| Production Stage qualification runner | WS0, WS7, I4, F12, later L1 | One route from production bindings to evidence |

Not built in 6b:

- a general preemptive scheduler (ordering plus slicing first)
- a GPU port of forward transport (no measured need)
- a new mandatory external CI lane
- advancement of Owen RQMC or learned guides

### 7.2 Risks

| Risk | Consequence | Mitigation |
| --- | --- | --- |
| C1 regresses qualified D1 evidence | D1 gates reopen | Show no change without glass; re-run D1 gates |
| The chord approximation misses the D1 gates under strong imaging lenses | Local diffuse error beneath lenses | W5a in a 10:1 room; a per-patch glass view-factor bound flags outliers |
| Sky through casters makes sky, weather and time edits recompute G4 | Responsiveness during weather journeys | Sky treated as a separate source key; refinement scheduled under §5.3 |
| Lens-scale settling may need about 10⁵ focus hits (advisor estimate, tested in WS6) | Long settle time | Caster-guided emission; progressive refinement; settle time reported with every spatial claim; P6 accepts longer settling |
| Extra memory hides inefficiency | Budget grows without value | §5.4 step 2 comes first; value per MiB is mandatory evidence |
| An 8 GB M2 runs the 16 GB floor budget, because a browser cannot tell them apart | Memory pressure on 8 GB devices | Sub-floor runtime guards and the ladder degrade safely; simulated-pressure runs at reduced budgets cover the recovery paths |
| Per-source statistics make relightable retention much larger than its mean | Gain reuse loses its value per MiB | Measured in the value curve; a residual bucket replays |
| M2 system pressure limits the budget below what the Grand Hall needs | Grand Hall falls back | Efficiency work, adaptive allocation, ladder; withholding only as a labelled safety fallback, reported as an unresolved limit |
| Spatial gate needs more leaves than the floor budget allows | Accuracy limit | Adaptive refinement concentrates leaves; WS6 measures feasibility first |
| Spectral-first raises transport cost or memory | Responsiveness | Measured in WS8 under §5.3; RGB control stays labelled |
| Headless WebGPU unavailable in CI | P and D evidence is manual | M2 runbook with pinned commands; no new CI lane |
| Changing D1 admission disturbs the I2 Hall | I2 evidence moves | D1 arithmetic and compaction unchanged; re-run the I2 Hall journey |
| Producer file contention | Merge churn | Serialized waves |

### 7.3 Alternatives set aside

- **Closing without dielectrics.** Excluded by P1.
- **G3-only caustics, with no navigation term.** Excluded by the commission and P6.
- **Holding 128 MiB and degrading Grand Hall caustics to fit.** Excluded by P2 as the planned
  outcome. It survives only as the safety rung.
- **Narrowing the resolution claim up front.** Excluded by P3 until measurement and adjudication
  show adaptive refinement cannot reach the gate at the selected budget.

## 8. Decision register

### 8.1 Established

| Decision | Authority |
| --- | --- |
| One owner per path. S includes rough or smooth solid transmission and TIR. Diffuse-first histories stay ordinary. | ADR §5 |
| Navigation consumes retained world light through a raster world-surface term | Commission; ADR "From histories to pixels" |
| Shared accounting; no family holds a private allowance; gain-only and camera reuse classes | ADR §7; `optics/capacity.ts` |
| With no retained solution, the explicit route | ADR §5 |
| Neumann selected, Sinkhorn 1-hop comparator, IID law, Owen RQMC experimental | U2 (2b, 5c), 5c, 6a |
| WebGPU only for G4; any other observed backend withholds as `webgpu-required` and never qualifies | Owner decision, [rendering policy](../../reference/rendering.md#one-renderer-one-generation) |
| Inconclusive is never a pass; no gate weakening; no new mandatory external CI lane | Programme protocol |
| Product policy P1–P6 | Owner, 2026-12-18 (§1) |

### 8.2 Engineering defaults

These are the starting choices. Evidence or adjudication may revise them.

| ID | Default | Rationale |
| --- | --- | --- |
| R1 | Start Wave 1 now | Needs no open decision; produces the selection evidence |
| R2 | Key the caustic result on epoch, D1 operator and patch-set key, source key and shading key. Keep the last valid result through a display-page replan. Keep receiver geometry per geometry epoch. | ADR camera row; finding 9 |
| R3 | First-valid G4 and D1 refined (5a) run ahead of G3 tiles and G4 refinement (5b), which alternate 2 : 1. Ageing is floored below interactive ranks. Every phase yields at 8 ms. No world sampling during navigation. | §5.3 targets; adjudication C18–C24 |
| R4 | Withdrawn in an earlier revision; IDs are stable and not reused | — |
| R5 | The navigation term is a separate irradiance channel in the existing D1 display bank, multiplied once by local response | Commission; ADR "From histories to pixels" |
| R6 | Relightable retention is the per-source unprojected linear field under a frozen reconstruction operator, with per-source statistics, top-K plus a replaying residual. A gain edit recombines, then projects, restricts and solves. | ADR §2, §6, §7; adjudication C16 |
| R7 | Direct estimators take a definite retained G4-owned zero at refracted crossings; shadow-off sources carry no refracted G4 history. D1 exchange and display gather use guarded chord transmission on diffuse-patch hits only (W5a/W5b production/D1 witnesses pass; mounted WS1 qualification remains open). Never `uncertain`. | Adjudication A1–A4; [`ws1-evidence.md`](../../qa/g4-stage-6b/ws1-evidence.md) |
| R8 | Witness placement: a mirror and a lens in the Grand Hall's glazed clerestory hall; glass and metal exhibits in the exhibition World | I2 handoff; P6 |
| R9 | D1 and adaptive G4 reserve a preflight envelope before dispatch, clamp with a label, and true up per phase | Predictable admission (P2); adjudication C10–C11 |
| R10 | Spectral-first production uses the 4b spectral sampling and projection already qualified; RGB stays a labelled control | P4 |
| R11 | Spatial gates qualify the settled field at the worst sub-cell phase, and each claim carries its measured settle time; earlier generations are labelled `refining` | ADR §2; adjudication B7, B11 |
| R12 | Architectural glazing uses the thin-sheet recipe; solid glass stays S | ADR §5; adjudication A5 |
| R13 | Optical-epoch changes detach the old caustic on the commit frame. Generations switch atomically, caustic and coupled D1 together. Early generations use fewer roots at the production tolerance. | ADR §7; adjudication C26–C29 |
| R14 | In 6b every device runs the floor policy; no user-visible quality setting; higher tiers are unqualified | P5; adjudication C30–C31 |

### 8.3 Engineering adjudication after consultation

| Question | Packet | State |
| --- | --- | --- |
| D1 rule for refracted crossings per estimator; disposition of `L Q S⁺ Q`; rough and thin dielectric boundary; raster fallback | A | [Adjudicated](./g4-stage-6b-adjudication.md#packet-a--refractive-ownership); witnesses reproduce the advisor figures |
| Ground truth and error decomposition; uniform versus adaptive receivers; bandwidth selection; guard replacement; calibration | B | [Adjudicated](./g4-stage-6b-adjudication.md#packet-b--production-scale-reconstruction) |
| Admission semantics, degradation order, retention trade-offs, scheduling order and ageing, tier policy, device-memory methodology; the A/B interactions on settle time, memory and change classes | C | [Adjudicated](./g4-stage-6b-adjudication.md#packet-c--shared-capacity-retention-and-scheduling) |

### 8.4 Evidence-driven selection

- The floor-tier shared budget, the higher-tier rule and the allocation order (§5.4) — **WS5 provisional operating point (`provisional-pre-measurement`, Path B):** `320 MiB CPU / 96 MiB GPU / 384 MiB unified` (`OPTICAL_FLOOR_POLICY`, verified above `B_min = 306.8 MiB`, `B_max = 1,200 MiB` at `α_tree = 7.04`, `m = 0.25`); sub-floor `deviceMemory < 8` guard `128 / 64 / 160 MiB`; higher tiers `unqualified`; full 64 MiB step-sweep lock awaits WS1 dielectric qualification closeout and WS6-correct adaptive focus leaves ([evidence](../../qa/g4-stage-6b/ws5/README.md))
- The receiver configuration that meets the spatial gate (WS6)
- The relightable retention form (R6)
- h_min, the replicate split R × n, and caster-guided emission weights (WS6)
- The rough-sheet disposition (adjudication A8)
- Per-component invalidation (adjudication A12)
- The slice parameters that meet the §5.3 worker limits (8 ms preferred, 16 ms soft, 32 ms hard) — **WS6-correct decided (2026-12-22):** the producer yields at 3 ms, soft watchdog 16 ms, hard watchdog 32 ms; [measured result](../../qa/g4-stage-6b/ws6-correct/README.md#browser-qualification-2026-12-22). Earlier WS5 record against the original 16 ms gate, not met: `3–8 ms` soft / `16 ms` watchdog via `MessageChannel` (`yieldCooperative`, in-worker p50 `0.0 ms` vs `setTimeout(0)` `5.0 ms`), cursor-sliced receivers/mesh/FV-graph/bandwidth/raw-read/PCG/RHS/D1 (`4.22 ms` mean over 13,776 WebGPU slices at `8732298b1`; `longestUnitLe16Ms` and `zeroWatchdogBreaches` false: 3 breaches, max `33.5 ms`; traced diagnostic: 20 breaches, 14 coarse `raw-field` units of 16.8–35.5 ms, 6 `forward-transport`, 7 of 20 overlapping worker GC; the earlier V8 GC attribution is withdrawn). Corrective owner and acceptance condition: [WS5 README §6](../../qa/g4-stage-6b/ws5/README.md#watchdog-obligation-transferred-to-ws6-correct); integrated verification in WS7
- The margin m, the generalization factor, ageing intervals, cooldown and eviction half-life
  (WS5) — **WS5 provisional operating point:** `m = 0.25`, generalization `1.15`, ageing `500 ms` (floors `4.5`/`5.75`), navigation cooldown `150 ms`, upload cap `4 MiB`, eviction half-life `30,000 ms`
- float32 retained RHS against the gates; top-K and the residual bucket (WS4b)
- The D1 and adaptive-G4 preflight envelope multipliers (WS5) — **WS5 calibrated:** D1 `2.0×` (consistent in preflight and commit), adaptive G4 `1.35×`
- Whether message-based cancellation needs a `SharedArrayBuffer` path (WS5) — **WS5 decided:** No (`message-channel-abort`; physical M2 WebGPU worker-reported request-to-exit cancel p95 = `15.4 ms ≤ 50 ms` over 30 trials; the earlier main-thread `5.4 ms` figure is withdrawn; no COOP/COEP required)
- The advisor constants, which are starting values only
  ([list](./g4-stage-6b-adjudication.md#advisor-constants))
- The runtime latency window behind the withholding trigger (WS5) — **WS5 wired:** `2,000 ms` window, `5` samples above `24 ms`. This runtime trigger is stricter than the 30 FPS floor (33.3 ms); WS7 decides whether to retune it from integrated measurements

### 8.5 Owner escalation

None open. The floor-tier memory question was answered on 2026-12-18: the 16 GB M2 is the floor
(P5). Escalate only if measurement shows one of these:

- the spatial gate cannot be met on the M2 floor tier at any justified budget
- the Grand Hall cannot admit caustics on the M2 without breaching §5.3
- a WS1 witness shows the chord approximation cannot meet the D1 gates without changing the ADR
  path partition

Each would be a change to accepted scope or architecture.

## 9. Execution strategy

- **Dispatch units.** One PR per workstream, with WS4, WS5 and WS6 split as in §6.1. Each PR
  carries its falsifiers and evidence under `docs/qa/g4-stage-6b/` and updates the register rows it
  moves.
- **Difficulty.** WS1 is hardest: a cross-system correctness argument over qualified D1. WS5 and
  WS6 are next: policy and statistics under measurement. WS0, WS3, WS4a and WS8 are
  well-specified engineering.
- **Frontier reasoning** is needed for the WS1 partition, WS6 statistics, WS5 admission and
  selection, and WS2 composition designs. Strong implementation agents build once a design is
  fixed.
- **Independent review.** Each PR gets a reviewer who did not author it, with all verified findings
  ranked. WS1 and WS6 also get a separate derivation review against the ADR. The H8 auditor
  designed or selected no estimator under audit.
- **Closure.** Every §3 row is passed with evidence of its stated class, or recorded as an
  unresolved limit with its cause. Every gate is met or reported inconclusive with its cause. The
  §5.3 targets hold on the M2 on verified WebGPU. The selected budget and its evidence are recorded in
  the ADR. The Grand Hall shows caustics, or its withholding is recorded as an unresolved limit with
  measured cause. The owner accepts the live exhibition.
