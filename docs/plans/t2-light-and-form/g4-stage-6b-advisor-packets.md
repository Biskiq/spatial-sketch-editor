# G4 · Stage 6b advisor packets

**Planning input for the [Stage 6b brief](./g4-stage-6b.md).** Each packet is self-contained, so
it can be pasted into a fresh session with no repository access. Answers are technical input only:

- They are adjudicated against the [decision record](./g4-architecture.md) and the
  [programme gates](./g4-programme.md#gates-and-decision-protocol).
- They do not change an established decision.

The earlier [G4 packets](./g4-advisor-packets.md) are historical, and these do not replace them.

## Consultation index

| Packet | Status | Priority | Expected value | Decisions it informs |
| --- | --- | --- | --- | --- |
| [A · Refractive ownership between a retained diffuse solve and caustic transport](#packet-a--refractive-ownership-between-a-retained-diffuse-solve-and-caustic-transport) | Answered; [adjudicated](./g4-stage-6b-adjudication.md#packet-a--refractive-ownership) | 1 | High: product policy P1 makes dielectric casters mandatory; cross-system correctness | WS1 design; R7; `L Q S⁺ Q` disposition; raster shadow consistency |
| [B · Qualifying a reconstructed caustic field at production scale](#packet-b--qualifying-a-reconstructed-caustic-field-at-production-scale) | Answered; [adjudicated](./g4-stage-6b-adjudication.md#packet-b--production-scale-reconstruction) | 1 | High: the spatial gate is unverified at production scale; the guard measures disagreement, not accuracy | WS6 measurement and selection; adaptive-receiver wiring; guard replacement |
| [C · Selecting a shared optical memory budget, efficient retention and cooperative scheduling](#packet-c--selecting-a-shared-optical-memory-budget-efficient-retention-and-cooperative-scheduling) | Answered; [adjudicated](./g4-stage-6b-adjudication.md#packet-c--shared-capacity-retention-and-scheduling) | 1 | High: product policy P2 makes the budget evidence-selected, and P6 sets responsiveness targets the current phases miss | WS5 design; the [§5.4 selection protocol](./g4-stage-6b.md#54-capacity-selection-protocol); R3, R6, R9; U9, U11 evidence; Grand Hall admission |

Product policy ([brief §1](./g4-stage-6b.md#1-product-policy-for-stage-6b)) governs the
adjudication of all three. The packet texts are kept as dispatched, so their framing (owner
questions, measurements "under way") predates the policy and the adjudication.

**Not consulted.** These have no packet, because the contracts or ordinary engineering settle them:

- **Navigation world term.** The decision record specifies the composition.
- **Gain-only rescale.** It is linear in gain, so the only open question is a retention trade-off,
  and that belongs to C.
- **Publication efficiency.** This is memoization plus a resident handle.
- **D1-transition reuse.** It is specified by `DependencyProof`.

A packet can be added later if implementation evidence contradicts one of these.

---

## Packet A — Refractive ownership between a retained diffuse solve and caustic transport

### A.1 Problem and why it matters

An interactive renderer for editable architectural interiors combines several light-transport
owners. Every physical path must be owned by exactly one of them: no double counting and no
silent gaps. The renderer must show caustics from a **curved glass lens** that the user moves,
removes, roughens and resizes. It must also light a room through a **frosted pane**.

Today, any glass solid in the scene disables caustics for the whole scene. The cause is the
diffuse solver: when one of its straight visibility queries would cross glass, the query cannot
answer, and the solver's estimators handle that answer inconsistently. The decision needed is an
ownership rule that makes the system correct with glass present. The rule must not change results
in scenes without glass.

### A.2 Owners and notation

Path vertices:

- `L` — a light source: distant sun or moon, sky, area rectangle, point.
- `S` — a specular event at a **solid** interface: rough or smooth reflection, refraction through
  a closed dielectric volume, total internal reflection. Metals and glass solids both produce `S`.
- `T` — straight transmission through an admitted **thin sheet**, a zero-thickness pane. It
  attenuates without bending.
- `Q` — a diffuse receiver whose irradiance is retained in a world-space field.
- `U` — a diffuse receiver evaluated directionally at view time.
- `E` — the eye.

| Owner | What it computes | How it queries geometry |
| --- | --- | --- |
| **Raster direct** (GPU) | Direct sun, moon and point light with shadow maps; draws glass with an approximate refracted-view shader | Shadow map: a glass solid is an **opaque caster** |
| **D1** (CPU worker) | Retained diffuse multibounce on surface patches. Solves `(I − diag(ρ) F) B = diag(ρ) H₀`, where `B` is exitance, `F` are form factors from sampled exchange rays and `H₀` is direct incident irradiance from shadow rays | **Straight** segment and ray queries; thin sheets give a transmittance `T`; no refraction |
| **G1** | Analytic area-light integral (linearly transformed cosines) plus a ray-traced visibility correction | Straight segments from receiver to emitter samples |
| **G3** (CPU worker, settled view tiles) | Eye paths through specular chains, including refraction through solids; at a diffuse hit it closes on D1 radiance `B/π` | Refracted paths. Next-event estimation *through* a dielectric returns nothing and is counted as "caustic omitted" |
| **G4** (CPU worker) | Forward paths from sources through specular chains onto diffuse receivers. Deposits irradiance `Q` per receiver cell. `Q` is added to D1's right-hand side as a separate caustic term and read by G3 at diffuse hits | Refracted forward walk, with analytic Fresnel, Snell and TIR qualified on slabs and prisms |

**Partition rule from the architecture.** G4 owns the caustic language
`L S⁺ (Q | U) (S | Q | U)* E`. Everything else is ordinary: `L Q …`, `L T Q …`, and
diffuse-first histories such as `L Q S Q E`. The rule holds when no retained solution exists, in
which case diffuse terms take an explicit route.

**Query semantics.** A straight query that would cross a dielectric solid interface returns
`uncertain` with reason `refracted-path-required`. Only a refracted walk may cross.

### A.3 What D1 does with `uncertain` today

```ts
// G1 area-light visibility correction, per sample
if (result.status === 'uncertain') { row.uncertain[k] = 1; T = [1, 1, 1]; return; } // "open"

// Direct shadow rows (sun, point, area) for H₀
const open = result.status === 'segment' && result.termination === 'endpoint';
value[k] = open ? weight * result.transmission : 0;   // uncertain → 0, kept in the mean

// Exchange and gather rays for F and the display gather
if (result.status === 'uncertain') return { target: UNCERTAIN /* contributes 0 */ };
```

Retention never keeps an uncertain sample: it is recast every update. So a glass solid is
treated three ways:

- **open** to area lights, which double-counts with G4 once G4 transports area light through
  glass
- **opaque** for direct sun and point light, which matches the raster shadow map
- **a black absorber** for diffuse exchange and sky, which loses energy

G4 does not transport sky in production; that is labelled `untransported-sky`.

### A.4 Constraints

- One owner per path. Evidence must show disjoint and complete coverage per path class against a
  tagged full-path reference, or report an explicit, bounded, labelled gap.
- Scenes without glass must be bit-identical, or numerically unchanged within FP tolerance.
- D1's diffuse gates hold: area-weighted normalized RMS ≤5% and p95 ≤10% against independent
  references, and sealed-room leakage ≤1%.
- The rule is interactive: it is evaluated per edit on CPU, D1 uses straight queries only, and G4
  runs as a background job of seconds.
- Thin sheets (`T`) remain D1-owned. For parallel faces, straight attenuation is exact up to
  lateral displacement.
- Rough solid transmission (frosted glass) is `S` under the language. A thin frosted sheet is not
  currently a separate class.

### A.5 Competing approaches (not ranked)

1. **Ownership zero everywhere.** Every D1 estimator treats a refracted crossing as a definite
   G4-owned zero: no light passes straight through glass. G4 supplies `L S⁺ Q`. `L Q S⁺ Q`
   (diffuse light passing through glass) becomes an explicit, labelled gap.
2. **Straight-equivalent admission.** A solid whose straight-line error is bounded counts as a
   `T`-like attenuator for D1: for example, a near-parallel slab whose lateral displacement is
   small relative to patch size, with zero net angular deviation. Every other solid follows
   approach 1.
3. **Fresnel-weighted straight transmission for diffuse-first paths only.** D1 approximates
   `Q S⁺ Q` with straight transmittance. G4 keeps `L S⁺ Q`. This is biased but closes energy.
4. **G4 carries diffuse-emitted light through glass.** Patches with retained `B` become secondary
   G4 sources for `Q S⁺ Q`. This is complete, but its cost and coupling are unknown.
5. **Per-source split.** Distant and point sources follow approach 1, while area lights keep the
   G1 analytic term with a G4-owned correction.

### A.6 Questions

1. For each D1 estimator (G1 area correction, direct shadow rows, exchange and gather, display
   gather), what is the correct treatment of a refracted crossing under the partition? Is
   "G4-owned zero" disjoint and complete for `L S⁺ Q`?
2. How large is the `L Q S⁺ Q` term in typical interiors, where a glass object sits in a lit room?
   Is a labelled gap acceptable, or which of approaches 2–4 gives the best accuracy per cost?
   Give an error estimate or a test that bounds it.
3. Is a straight-equivalent admission criterion sound? State the geometric and optical conditions,
   and the error bound relative to the patch size and the receiver bandwidth.
4. Where does a rough or frosted **solid** belong when it is diffuse-like? Where does a rough thin
   sheet belong? Give a principled boundary in terms of roughness, thickness and receiver scale,
   one that a commission claim can rely on ("a frosted pane lights a room").
5. Is the opaque raster shadow consistent with G4 owning refracted sun? What happens during
   navigation if the G4 term is withheld or stale? What should the fallback show: dark, or a
   labelled approximate transmission?
6. Which tagged-reference witnesses and counterexamples prove the rule?
7. How should mixed scenes (metal mirror plus glass lens) and nested glass be handled?
8. Does the rule change D1's convergence or conditioning when glass removes exchange?

### A.7 Expected output

- A table of estimator × source family × interface class giving the owner and its treatment.
- A disjointness and completeness argument, or an explicit gap with a bound.
- A recommendation for `L Q S⁺ Q` with an error estimate.
- A boundary rule for rough and thin dielectrics.
- A minimal set of witness scenes and falsifiers.
- The expected effect on existing D1 gates.

### A.8 Downstream decision

The Stage 6b dielectric workstream: D1 semantics, lifting the scene-wide withholding to per-caster
admission, and raster fallback. It also frames the owner's decision on whether dielectric casters
are required for closure.

---

## Packet B — Qualifying a reconstructed caustic field at production scale

### B.1 Problem and why it matters

A forward photon-style estimator deposits caustic flux on a mesh of surface cells. A smoothing
operator then reconstructs an irradiance field. Both the solver and the display read that field,
and the user sees it as the caustic.

The reconstruction was qualified on 6.25 mm cells against 2–4 cm Gaussian features. Production
runs on uniform cells 20–40× larger. The production guard that chooses between smoothing and
no smoothing compares two estimators with each other, not with the truth. The total-flux results
look correct, but total flux does not establish spatial accuracy. A sound method is needed to
separate sampling variance, reconstruction bias and discretization error at the scale that
actually ships, and to decide the production configuration.

### B.2 Definitions

- **Receivers.** Surfaces are covered by charts that may be planar, curved, clipped by contact or
  disjoint. Each chart is divided into leaves (cells) `C` of area `A_C`. Production uses uniform
  leaves of edge `h = 0.125 m`. Edge length doubles, up to at most the diffuse solver's patch
  size, whenever the leaf count would exceed 8,192. A three-room hall coarsens to `h = 0.25 m`
  (4,224 leaves).
- **Raw estimate (identity reconstruction).** `E_C = F_C / (N A_C)` per channel, where `F_C` is
  the summed scored flux in the cell and `N` is the number of emitted roots. It is piecewise
  constant and unbiased for the cell average.
- **Neumann diffusion (selected).** Four backward-Euler steps on the cell graph:

  ```text
  (diag(A) + ¼ L) x_{k+1} = diag(A) x_k,   x_0 = E_raw,   k = 0..3
  L = weighted graph Laplacian, conductance on shared edge e(a,b):
      c_ab = τ_ab · len(e) / (d_a + d_b),  τ_ab = (r_a² + r_b²) / 16
  r_a = bandwidth radius of cell a, default √A_a
  ```

  This conserves mass, keeps values nonnegative under the discrete minimum principle and has
  weighted condition about 2.3. The total smoothing variance is about `(r_a² + r_b²)/8` per axis,
  so for uniform cells `σ_smooth ≈ h/2`: 6.25 cm at `h = 0.125 m`.
- **Comparator.** Symmetric Sinkhorn-normalized one-hop affinity with matched variance.
- **Guard.** `l1 = patchRelativeL1(neumann, identity)` over the diffuse patches. If `l1 > 0.08`,
  production selects identity.
- **Budget.** 8 independent replicates × 4,096 roots. Per-update uncertainty comes from the
  replicate spread, using a Student-t interval with 7 degrees of freedom.

### B.3 Gates (fixed; not open for negotiation)

- **Integrated footprint flux.** Within 10%, with the centroid within one converged footprint.
- **Gaussian controls.** Peak error ≤5%; FWHM and area-weighted normalized L1 ≤8%; stable under
  refinement.
- **Broad transmission.** Relative SE ≤3% at lit display footprints and ≤1% at lit patches.
- **Error accounting.**
  - Separate sampling uncertainty from kernel, coverage, solver and projection error.
  - Systematic error is not charged twice.
  - An under-resolved or too-wide result is *inconclusive*, never a pass.
  - Scalar acceptance requires `|mean diff| + 95% half-width + systematic ≤ tolerance`.
- **Replication.** At least 8 end-to-end randomizations. Reference runs continue until the 95%
  half-width is ≤ tolerance / 3.

### B.4 Evidence

| Setting | Result |
| --- | --- |
| 20×20 grid, 6.25 mm cells, σ = 2 cm Gaussian | Neumann peak −3.04%, FWHM +1.66%, L1 1.71% |
| Same, σ = 4 cm | Neumann peak −0.79%, L1 0.56% |
| Refinement 20×20 → 24×24 | Neumann peak 2.25% → 1.60%; identity peak fails at 6.39% |
| Production cabinet, `h = 0.125 m`, mirror caster | Flux 6.457 ± 0.308 against analytic 6.365 (z +0.30); Neumann selected |
| Same at `h = 0.25 m` | Identity selected (guard l1 0.104); z +0.15 |
| Hall, `h = 0.25 m` | Per-room flux 5.99 / 6.09 / 6.50 |
| 24 independent production updates | SD of estimates / RMS reported SE = 0.84; \|z\| > 2 once (2.05 expected under t₇); successive-update cell L1 = 0.29 |

No production-scale spatial comparison against ground truth exists. A lens focus has σ of roughly
1–3 cm: smaller than one production cell, and smaller than the smoothing width.

### B.5 Competing approaches (not ranked)

1. **Uniform cells with a redefined target.** Qualify against the cell-average projection of the
   truth, report point-truth discretization separately, and claim only resolvable features.
2. **Adaptive refinement under a fixed leaf budget.** Refine where pilot or split-half contrasts
   exceed noise, with 2:1 closure, hysteresis and a discovery quota. This has already been built
   and qualified on small grids.
3. **Data-driven smoothing selection.** Choose per-region bandwidth by split-half
   cross-validation, SURE or GCV for the linear smoother, or Lepski-type local selection. This
   replaces the disagreement guard.
4. **Reallocate the budget.** Trade replicates against roots per replicate, or leaves against
   roots, under a fixed time.

### B.6 Questions

1. Give an experimental design that separates sampling variance, reconstruction bias and
   discretization error at production scale, on curved, clipped and multi-room receivers. What is
   the ground truth? Options include an independent fine-cell forward integrator, analytic lens
   profiles and Richardson-style ladders. What is the minimal multi-scale ladder?
2. Which target functional should a coarse field be judged against: point irradiance, cell
   average, or display-filtered irradiance? How should sub-cell features be reported without
   weakening the gate?
3. With 8 replicates, what is a sound per-update data-driven criterion that could replace the
   estimator-disagreement guard? It must remain stable from update to update, because users edit
   interactively and flicker is visible.
4. With a fixed leaf and root budget, what refinement and allocation rule minimizes integrated
   error for concentrated caustics plus broad transmission? Estimate the leaves needed for a 2 cm
   σ focus to meet the peak, FWHM and L1 gates.
5. Is the calibration evidence (SD/SE 0.84, t₇) adequate? How many updates are needed to test
   interval coverage at 95%, and is spatial correlation between cells a concern for cell-level
   intervals?
6. Is a successive-update cell L1 of 0.29 consistent with the reported variance, and what does it
   imply for visible temporal stability?

### B.7 Expected output

- A measurement protocol with estimators, formulas, the reference construction and sample sizes.
- A decision rule for the production configuration: uniform or adaptive, and the bandwidth
  selection.
- A replacement guard.
- A feasibility estimate for lens-scale features.
- The conditions under which the outcome is *inconclusive*.

### B.8 Downstream decision

The Stage 6b spatial workstream: measure first, then correct. It also decides whether adaptive
receivers enter production, and frames the owner's question of whether a coarser resolution claim
is acceptable if the gate cannot be met.

---

## Packet C — Selecting a shared optical memory budget, efficient retention and cooperative scheduling

### C.1 Problem and why it matters

A browser-based editor lets people build and light realistic spatial exhibitions: rooms, glazing,
reflective and refractive objects. All of its optical computation runs in **one Web Worker per
canvas**, which hosts four families:

- **V1:** scene geometry and BVH queries.
- **D1:** a retained diffuse multibounce solve.
- **G3:** path-traced view tiles shown when the camera rests.
- **G4:** a caustic producer. It traces light forward through mirrors and glass onto diffuse
  receivers, reconstructs an irradiance field, and couples that field into D1.

A main-thread coordinator dispatches jobs to the worker. The main thread renders frames on
WebGPU, or WebGL2 as a compatibility backend.

Historically, incremental optical data was capped at **128 MiB CPU and 64 MiB GPU**. The owner
has made these caps **revisable engineering policy**:

- A larger shared budget is acceptable when it buys visual quality, spatial accuracy,
  computational reuse, capability or scale.
- Interaction must stay responsive, and system memory pressure must stay acceptable on the
  **minimum supported tier, an Apple M2 MacBook**.
- More capable hardware may run larger budgets and higher quality.
- Extra memory must never hide duplication or wasteful representations.
- Shared accounting, bounded residency, predictable admission, cancellation, resource release and
  graceful degradation remain mandatory.
- The largest qualification scene (a multi-level "Grand Hall") is meant to show caustics.
  Withholding them is a safety fallback, not an acceptable plan.

The final budget must come out of measurement, not be chosen in advance.

The task is to design all of the following **together**:

- how to select the budget
- how every family is admitted against it
- what reusable state is worth keeping
- how work is scheduled so interaction stays fluid
- how quality adapts under pressure
- how the policy extends to stronger hardware

These are coupled. Retained state costs bytes but saves seconds per edit. Finer receivers cost
bytes but are needed for accuracy. Long synchronous phases hurt responsiveness whatever the budget.

### C.2 System mechanics

- **Coordinator.**
  - One slot by default; non-preemptive.
  - Selection is by rank, then FIFO. Ranks (lower runs first):
    - input 0, presentation 0, preview 1, install 2, visibility 3
    - D1 coarse 4
    - D1 refined 5, *settled* 5 (shared by G3 view tiles and G4 updates), anticipation 6
    - temporal 7, background 8
  - Ranks 5 and above are throttled.
- **Cooperation.** A job yields to the event loop between slices and checks its cancellation token
  at every yield. A helper runs batches of 32–256 operations with an elapsed-time budget. A
  crashed worker restarts once from the accepted manifest.
- **Ledger.** One accounting structure per canvas, with an admission check:
  - Each job declares a **phase timeline**: ordered phases, each listing every live allocation with
    domain, category, generation and byte count.
  - Admission computes the maximum over phases of all simultaneously live entries, summed across
    overlapping plans. Identical physical allocations are deduplicated, and nothing else is.
  - A refusal names the phase, domain and entry.
- **Departures from the ledger today.**
  - G4 creates its own private ledger and capacity, each sized at the full historical CPU cap.
  - D1 is charged *after* dispatch instead of reserving first.
  - The BVH, atlas, visibility targets and G3 state are not yet metered.
- **Main-thread exchange.** The worker posts products to the main thread, which renders them. Some
  products are copied rather than transferred.

### C.3 Measured evidence

All measurements are on an Apple M2, headless Chromium, WebGPU on Metal and WebGL2. The M2 is the
only machine available.

**D1 in the Grand Hall** (494 charts, two levels, glazed):

| Quantity | Value |
| --- | --- |
| Settled optical CPU | 122.3 MiB |
| Journey peak | 173.8 MiB |
| Before an earlier lossless compaction | 150 MB retained, 304 MB peak |
| Cold open to settled | 111 s (WebGPU); 412 s (WebGL2, under machine load) |

**G4 phases**, in ms (Cabinet / three-room Hall, 4,224 receiver cells):

| Phase | Cabinet | Hall | Yields? |
| --- | --- | --- | --- |
| Receiver build | 264 | 561 | No |
| Forward tracing | 3,357 | 5,021 | Every 256 roots |
| Reconstruction (conjugate gradient) | 377 | 864 | Once |
| RHS assembly | 309 | 1,301 | No (polls liveness) |
| Coupled D1 solve | 13 | 44 | Yes |
| **Total** | 4,349 | 7,859 | |

**G4 memory:**

- Ledger peak: 22.6 MB (Cabinet) / 26.5 MB (Hall).
- Retained forward moments: 0.8–1.6 MB.
- Receiver graph: about 48 B per face.
- Solver temporaries: 88 B per cell.
- Main-thread transfer: modeled at 6.3 / 13.6 MB from a JSON-size estimate, not measured.

**Duplication and rework observed:**

- The publication is rebuilt, serialized and hashed every frame.
- Every view-tile job carries the full caustic field and mesh worker → main → worker, and the
  worker rebuilds it per job.
- Receiver geometry is rebuilt on every update, although it depends only on scene geometry.
- A camera rest replans D1 display pages, which discards and recomputes the caustic (4–8 s).
- A brightness-only edit retraces everything (4–8 s), although the result is linear in source gain.

**Reusable state and its approximate cost:**

| State to keep | Bytes | Saves |
| --- | --- | --- |
| Per-source caustic right-hand-side vectors | patches × 3 × 8 B per source | Retrace and reconstruction on gain edits |
| Forward moments | 0.8–1.6 MB | Also allows re-reconstruction |
| Receiver geometry and graph | Tens to hundreds of KB per 1,000 cells | 0.3–0.6 s per update |

**Accuracy pressure.** Caustic accuracy gates (peak ≤5%, FWHM and L1 ≤8% on 2–4 cm features) are
qualified at 6.25 mm cells. Production uses 0.125–0.25 m cells. Meeting the gates at production
scale may need adaptive refinement, with many more cells where light concentrates. How many is
not yet known; another consultation and a measurement are under way.

### C.4 Targets and constraints

**Responsiveness targets** (adopted), each measured on the floor tier, on both backends, paired
against the same journey with caustics off:

| Target | Threshold |
| --- | --- |
| Stage frame-time p95 | Within 10% of the caustics-off control |
| Cancellation p95 | ≤50 ms |
| Longest non-yielding worker unit | ≤16 ms |
| Caustic disappearance during navigation | Zero |
| Camera-motion-triggered world sampling | Zero |
| Stale or wrong-epoch presentation | Zero |

Also reported, with no fixed threshold:

- edit-to-first-valid-light
- settled refinement time
- view-tile interference
- memory trend over repeated edits

Background refinement may take longer if every target above holds.

**Other constraints:**

- **Statistics.** Any reported uncertainty needs at least 8 independent replicates.
- **Separate quantities.** Ledger-accounted, modeled and device-observed memory are reported
  separately.
- **Separate evidence.** Simulated pressure (lowered budgets, injected eviction on the M2) is
  labelled apart from physical-device evidence.
- **Weaker hardware** is not a qualification requirement, but it must degrade safely: no wrong
  light, no stale products, no crashes.
- **Baseline.** The historical 128/64 MiB caps are kept as a comparison baseline.
- **No duplicate engines.** The ledger is a policy and admission contract, not a second allocator.
- **No mandatory CI lane** may be added for device runs.

### C.5 Competing approaches (not ranked)

- **Budget selection.**
  - one fixed number
  - a per-tier table
  - marginal-value allocation (value per MiB, filled greedily or as a knapsack)
  - runtime pressure feedback
  - a combination of these
- **Admission.**
  - reserve the whole job's phase peak up front
  - admit phase by phase, with rollback
  - per-family quotas, or one pool with priorities
  - eviction of reproducible detail to make room
  - declared envelopes for incumbents whose peak is data-dependent
- **Retention.**
  - keep nothing and replay
  - per-source RHS vectors
  - forward moments
  - receiver geometry per geometry epoch
  - quantized or compressed retained forms
  - cost-aware eviction
- **Scheduling.**
  - separate ranks with ageing
  - time-sliced alternation
  - deadline-based ordering
  - slicing every long phase, including sparse solves and assembly
  - a second worker, which duplicates the scene and BVH
- **Adaptive quality.**
  - progressive generations, coarse first then refined
  - fewer roots or cells under pressure
  - refinement only when the user is idle
- **Hardware tiers.**
  - browser signals (`navigator.deviceMemory`, `hardwareConcurrency`, GPU adapter limits)
  - calibration probes at startup
  - a user-visible quality setting

### C.6 Questions

1. **Budget selection.** Given value curves (accuracy, latency saved, capability per MiB) and a
   pressure envelope measured on the floor tier, what procedure should select the shared budget?
   What margin should it keep? How should it combine several scenes without overfitting to one
   machine?
2. **Joint admission.** How should admission cover every family, including incumbents whose peak
   depends on the data, so that it stays predictable? Whole-job or per-phase reservation, and what
   cancellation and rollback guarantees go with each?
3. **Degradation order.** In what order should quality degrade under pressure, and when should
   caustics be withheld rather than degraded? Respect the 8-replicate minimum and the fixed
   accuracy gates.
4. **Retention.** Which reusable state pays for itself, for which edit classes? Give a break-even
   model of bytes against recompute time and edit frequency, and an eviction rule.
5. **Efficiency before expansion.** Which transfer and representation patterns remove the observed
   duplication in a worker-plus-main-thread renderer? Consider transferables, worker-resident
   handles, and shared memory, which needs cross-origin isolation. How should savings be verified?
6. **Scheduling.** Which ordering, ageing and slicing rules meet the responsiveness targets in one
   non-preemptive slot? How should conjugate-gradient iterations and sparse assembly be sliced?
   What bounds the longest unsplittable unit?
7. **Adaptive quality.** How should progressive caustic generations be presented during
   interaction without flicker or visible quality jumps?
8. **Hardware tiers.** What tier policy is safe? Which signals are trustworthy, and what evidence
   is enough to enable a larger budget on hardware that has not been tested?
9. **Measurement.** What counts as credible evidence of actual device memory and system pressure
   for a worker plus WebGPU on macOS? Note that `measureUserAgentSpecificMemory` needs
   cross-origin isolation, WebGPU exposes no usage query, and GC pauses matter. When is simulated
   pressure valid evidence for admission and recovery?
10. **Second worker.** When would a second worker pay for itself, given the duplicated scene and
    BVH?

### C.7 Expected output

- A budget-selection procedure with formulas and the margin rule.
- An admission model covering all families.
- A degradation ladder and withholding criterion.
- A retention policy with break-even estimates and an eviction rule.
- Efficiency recommendations ranked by expected saving.
- Scheduling rules with slice and ageing parameters.
- An adaptive-presentation rule.
- A hardware-tier policy.
- A measurement plan that labels every evidence class.
- Which of the answers can only be settled by measurement.

### C.8 Downstream decision

The answer will be adjudicated against the renderer's contracts. It informs:

- the shared-capacity and scheduling design
- the evidence protocol that selects the floor-tier budget and the rule for stronger hardware
- the retained form used for gain-only relighting
- the change from after-dispatch to reserve-before-dispatch accounting for the diffuse solve
- whether the Grand Hall's caustics are admitted at the selected budget
