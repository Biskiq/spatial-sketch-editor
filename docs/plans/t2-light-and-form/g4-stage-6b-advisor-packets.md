# G4 · Stage 6b advisor packets

**Planning input for the [Stage 6b brief](./g4-stage-6b.md).** Each packet is self-contained, so
it can be pasted into a fresh session with no repository access. Answers are technical input only:

- They are adjudicated against the [decision record](./g4-architecture.md) and the
  [programme gates](./g4-programme.md#gates-and-decision-protocol).
- They do not change an established decision.

The earlier [G4 packets](./g4-advisor-packets.md) are historical, and these do not replace them.

## Consultation index

| Packet | Priority | Expected value | Decisions it informs |
| --- | --- | --- | --- |
| [A · Refractive ownership between a retained diffuse solve and caustic transport](#packet-a--refractive-ownership-between-a-retained-diffuse-solve-and-caustic-transport) | 1 | High: blocks the commission's lens witness; cross-system correctness | WS1 design; R7; owner O1 framing; the `L Q S Q` disposition; raster shadow consistency |
| [B · Qualifying a reconstructed caustic field at production scale](#packet-b--qualifying-a-reconstructed-caustic-field-at-production-scale) | 1 | High: the spatial gate is currently unverified at production scale; the guard measures disagreement, not accuracy | WS6 measurement design; adaptive-receiver wiring; guard replacement; owner O3 |
| [C · Shared memory admission and cooperative scheduling in one optics worker](#packet-c--shared-memory-admission-and-cooperative-scheduling-in-one-optics-worker) | 2 | Medium: the policy is partly derivable, but the measurement methodology and the degradation order are not | WS5 policy; R3, R4 targets; U9, U11 evidence; owner O2 |

**Not consulted.** These have no packet, because the contracts or ordinary engineering settle them:

- **Navigation world term.** The decision record specifies the composition.
- **Gain-only rescale.** It is linear in gain, so the only open question is a residency trade-off,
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

## Packet C — Shared memory admission and cooperative scheduling in one optics worker

### C.1 Problem and why it matters

A browser editor runs all optical computation in **one Web Worker** per canvas. That worker hosts:

- a BVH and scene
- the diffuse solver D1: retained rows, operator and display pages
- view-tile path tracing G3
- the caustic producer G4

A main-thread coordinator dispatches jobs to it. Policy ceilings are **128 MiB CPU** and
**64 MiB GPU** for *all incremental optical data*, and no single family may hold either full
allowance. In the largest qualification scene, settled D1 alone reaches 122.3 MiB, and its
journey peaks reach 173.8 MiB (these overruns are accepted evidence for D1). G4 currently
allocates a private 128 MiB ledger, which violates the shared rule.

G4 updates take 4–8 s, with long synchronous phases. Users edit and orbit continuously, so G4
must neither starve other optical work nor degrade interaction.

### C.2 Mechanics

- **Coordinator.** Non-preemptive. One slot by default. Selection is by rank, then FIFO. Ranks
  (lower is first):
  - input 0, presentation 0, preview 1, install 2, visibility 3
  - D1 coarse 4
  - D1 refined 5, settled 5 (shared by G3 view tiles and G4), anticipation 6
  - temporal 7, background 8

  Ranks 5 and above are throttled.
- **Cooperation.** Jobs yield via a macrotask between slices, and cancellation tokens are checked
  at each yield. A helper runs batches of 32–256 operations with an elapsed-time budget.
- **Ledger.**
  - Allocations are charged by phase timeline, and admission takes the maximum over phases of all
    simultaneously live entries.
  - Shared allocations deduplicate only on identical physical identity.
  - A refusal reports the phase, domain and entry.
  - D1 is charged after dispatch rather than reserved before it.
- **G4 phases** (ms; Cabinet / three-room Hall):

  | Phase | Cabinet | Hall | Yields? |
  | --- | --- | --- | --- |
  | Receiver build | 264 | 561 | No |
  | Forward | 3,357 | 5,021 | Every 256 roots |
  | Reconstruction (CG) | 377 | 864 | Once |
  | RHS assembly | 309 | 1,301 | No (polls liveness only) |
  | Coupled D1 solve | 13 | 44 | Yes |
  | **Total** | 4,349 | 7,859 | |

- **G4 memory.** Ledger peak 22.6 MB (Cabinet) / 26.5 MB (Hall). Store moments 0.8–1.6 MB.
  Receiver graph about 48 B per face. CG temporaries 88 B per cell. Modeled transfer 6.3 / 13.6
  MB, from a JSON-size estimate.
- **Retention.** Retaining per-source RHS vectors or store moments would let a gain-only edit
  rescale instead of retrace, which saves about 4–8 s per edit, but it costs bytes.

### C.3 Constraints

- Input and presentation come first. A camera move must never start world sampling.
- Inference needs at least 8 independent replicates, so degradation may not drop below that and
  still claim statistics.
- The admission contract is a policy ceiling. It is not a second allocator.
- Evidence must distinguish ledger-accounted bytes, derived and modeled bytes, and actual device
  memory.
- Only one device class (Apple M2) is available today. WebGPU is the primary backend and WebGL2 a
  compatibility backend.

### C.4 Competing approaches (not ranked)

- **Admission.** Static G4 quota; dynamic headroom with a degradation ladder; evicting D1 fine
  pages to admit G4; labelled withholding of G4 when headroom is short.
- **Ordering.** Distinct ranks for G3 rest tiles and G4; ageing; time-sliced alternation; a
  second worker for G4, which duplicates the scene and BVH.
- **Measurement.** Ledger accounting only; ledger plus process or heap sampling; an artificially
  lowered ceiling as a proxy for reduced devices.

### C.5 Questions

1. Given an incumbent near the ceiling, which admission policy and **degradation order**
   preserves interaction and statistical validity? Candidates: retained A8 channels, roots per
   replicate, leaf resolution, receiver coverage, a G4 quota. When should G4 withhold rather than
   degrade?
2. Should admission reserve the whole job's phase-timeline peak up front, or admit phase by phase
   and accept rollback? What are the failure modes of each with cooperative cancellation?
3. In one non-preemptive slot, what ordering and ageing rules keep G3 rest tiles and D1 re-solves
   responsive while G4 still completes? What slice duration is appropriate, and how should the
   longest unsplittable unit be bounded?
4. Which metrics best capture responsiveness for worker-side work? Consider main-thread frame-time
   p95, queue latency of other optical jobs, cancellation latency and time to first valid result.
   How should they be paired against a control?
5. What is credible evidence of **actual device memory** in a browser for a worker plus WebGPU
   (`measureUserAgentSpecificMemory` needs cross-origin isolation; WebGPU exposes no usage query)?
   Is a lowered-ceiling run acceptable evidence for reduced-device rollback?
6. When does a second worker pay for itself, given the duplicated scene and BVH?

### C.6 Expected output

- An admission and degradation policy with its ordering.
- Scheduling rules with slice and ageing parameters.
- A metric set with paired designs.
- A memory-measurement methodology that classifies each kind of evidence.
- A recommendation on a second worker.

### C.7 Downstream decision

The Stage 6b capacity and scheduling workstream, the U9 and U11 evidence design, the
responsiveness targets, and the owner's Grand Hall capacity decision.
