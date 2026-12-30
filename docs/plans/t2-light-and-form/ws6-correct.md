# G4 Stage 6b · WS6-correct implementation plan

Design for independent review on `codex/ws6-correct-pipeline`, from `origin/main`
`b081f59ea` (#635). Continue implementation on this branch after design review. No product
code, gate result, device selection or implementation authorization here. Retire this blueprint
and its four annexes with the programme after recording landed choices and evidence in the ADR
and register. Inherit [P1–P6, R1–R14 and the exit rules](./g4-stage-6b.md),
[adjudication](./g4-stage-6b-adjudication.md), [G4 ADR](./g4-architecture.md) and the
[qualification contract](./g4-programme.md#qualification-contract). The later WebGPU-only
decision governs every live run. Keep `webgpu-required` and reject other runner arguments
with status 2. K and S exercises are headless numerical evidence.

**Read together.** This file sets order, spatial decisions and online computation.
[Launch proposals](./ws6-guiding.md), [reconstruction](./ws6-reconstruction.md),
[execution and retention](./ws6-execution.md) and [statistical inference](./ws6-statistics.md)
are normative parts of the same design. [Evidence and acceptance matrix](../../qa/g4-stage-6b/ws6-correct/README.md)
gives the tests and dispositions for each slice. [WS6-measure](../../qa/g4-stage-6b/ws6-measure/README.md)
remains the historical baseline.

## Delivery order

Paths below are relative to `apps/editor/src/lib/render/g4/` unless qualified. Each row is
an independently verifiable change in the implementation PR. Keep the current producer active
until the common cutover in 5. Do not ship a second numerical mode or host.

| Slice | Change and observable exit | Dependencies and hard stops |
| --- | --- | --- |
| 1 · Bounded accumulation | Add the contiguous store path, manifests and cooperative reader in [execution](./ws6-execution.md). Compare to the synchronous store, random partitions and rejection faults. Instrument every segment. | First. No changed raw value, duplicate acceptance, missing lease or per-root retained growth. Keep existing general store for arbitrary-order clients. |
| 2 · Spatial support | Implement the forest, compact graph, clipping, address and D1 product restriction below. First run on injected extensive inputs and actual V1 without transport. Then add the pilot selector. | Geometry and pilot kernels can start alongside 1. Require K1–K3 and S1 below before production dispatch. A collapsed parent cannot supply child measurements. |
| 3 · Guided emission | Generalize WS1 launch sampling and validated bindings, add the geometry guide per [proposal contract](./ws6-guiding.md). Demonstrate normalized PDFs on real roots. | Develop the pure PDF evaluator in parallel with 2. Integrate after WS1 caster/sky merge, then K2/S2. Missing eligibility, PDF or support blocks dispatch. |
| 4 · Adaptive field | Combine 1–3 with the allocator below, four-step Neumann and WS4b retention. Verify count, gain, replay, sparse solve and pressure results through the existing worker producer entry in tests. | Requires WS8's agreed basis/response descriptor for non-RGB runs. S3–S5, K3–K4. No promotion with failed scaling, covariance, law or memory checks. |
| 5 · Progressive delivery | Replace the two independent controller passes with the transaction below. Connect WS5 admission, rank and cancellation, WS3 generation, WS2 navigation, D1 and G3 together. Remove the dual solve and guard. | Serialize worker and controller edits after 4. K4–K5 and P. Any partial install, camera trace, stale draw or refusal loop blocks rollout. |
| 6 · Selection and lock | Freeze development choice, qualify once on independent streams, produce marginal curves and run the reserved device campaign. Update G4 register, modes, runbook and ADR with actual results. | Needs merged WS1 and WS8 defaults. S1–S6, P, D-sim, D. Stop at any mandatory failure or inconclusive row. WS7 owns final integrated review and H8. |

Serialize changes to `caustic-producer.ts`, `forward-emission.ts`, `forward-surface-address.ts`
and recipe validation with WS1. WS1 decides which histories exist, including unresolved glazing,
shadow overrides, sky, fog and mixed casters. WS6 changes their PDF only. With WS8 serialize
basis, `spectral-*`, producer, `caustic-rhs.ts`, readback, `resident-generation.ts`,
`publication-binding.ts` and Stage integration. WS8 supplies ordered linear lanes, units,
signedness, absolute bounds, response/frame validity, projection and suffix identity. Require
these inputs or refuse the affected physical claim. No WS6 colour conversion or second
dielectric walk. Run legacy RGB only as a labelled control. Reconcile each merge against the
named seam before editing it. Independent reference preparation and K fixtures can proceed
throughout. No competing device work.

## A single physical update

Keep WS4a physical validity distinct from a numerical realization. The following are private
worker contracts. Use the current canonical tuple encoding, registered immutable inputs and
verified equality behind any digest. Include arithmetic and recipe revisions. Do not serialize
these to a project or send arrays through the controller.

```ts
type Realization = {
  physicalKey: string, geometryKey: string, supportRevision: string,
  d1Operator: string | null, patchSet: string | null, route: CausticRoute,
  casterKey: string, basisKey: string, policyKey: string,
  designEpoch: string, pilotKeys: readonly string[], partitionGeneration: string,
  plans: readonly {sourceId: string, proposalKey: string, measurementEpoch: string,
    randomizations: readonly string[], targetPerRep: number}[],
  // progress is a new immutable descriptor, never a changed published descriptor
  committedPerRep: readonly number[], operatorKey: string, gainsKey: string
}
type Progress = {
  state: 'first' | 'refining' | 'settled' | 'limited',
  reason: readonly string[], step: number, continuationId?: string,
  realizationKey: string, completeRoots: readonly number[], pilotRoots: readonly number[],
  droppedCandidates: number, unresolvedStrata: number, coverageKey: string
}
```

Use existing absent, cancelled, withheld and failed outcomes for non-publications.
`settled` means the frozen work target completed with all operational checks. No online
stage establishes spatial equivalence. A coherent `limited` result remains explicitly
unqualified. Propagate the distinction independently of existing transport truncation status,
including through the resident summary, public report and telemetry. Never overwrite a
withheld, unsupported or explicit-route disposition with a progress label.

```text
on accepted physical request, after WS4a proof and admission:
    try matching frozen WS4b field before scheduling any roots
    otherwise build/reuse support and publish first via WS3 at 8 × 512 per active source
        (base tiles, geometry guide, independent first epoch, full solver tolerance)
    at idle run one design pilot → partition → 2:1 mesh → root targets
    freeze production plan for all sources, reserve ranges and declare milestones
    for each milestone:
        append only missing complete ranges, including misses
        at complete barrier reconstruct full prefix, recombine, project, restrict, solve
        verify and promote together, or preserve compatible incumbent
    seal retained result and release continuation
```

First light is deliberately separate from the later estimator. Its broad mesh and law
usually change. Never include its roots, scores or confidence in the new denominator.
It costs 1/8 of the **old** 32,768-root update. A complete miss is sampled-zero with
discovery pending, never evidence of absence. Do not count it as time to first positive
light. Record both times. Preserve absent/no-caster handling and the explicit studio route.

## 2 · Geometry, addressing and transfer

**Representation.** Use a forest of square dyadic *tiles* in each metric V1 chart and
one FV unknown per connected covered fragment in a terminal tile. A patch is an
integration target. This distinction permits several patches in a tile and several
fragments per tile. A tile's side sets its level, irrespective of fragment area.
Keep `V1_SEAM_POLICY='identity-only'`. No invented connections between chart islands.

1. Extract reusable projected patch pieces in `receiver-v1-geometry.ts` before the present
   per-piece ceil subdivisions. Keep original clipped triangles, contact cuts, metric frame,
   material, mesh revision, parity, exact occurrence/range/side/component, barrier group and
   `V1PatchChartBinding`. Preserve the existing WS4a cache, separating this structural
   payload from field-specific leaf topology. Start at 0.125 m and double across the whole
   build to 0.25 and 0.5 m on admission pressure. Remain within the D1 patch edge for
   standard scenes. For other positive patch edges start at the largest dyadic subdivision
   of that edge ≤0.125 m and double to the patch edge. Count actual occupied fragments
   first. Request the mandatory base explicitly even above 8,192 (Grand Hall). No empty
   charts silently disappear. If the base cannot fit use WS5's ladder and report the deficit.
2. Use chart origin (0,0), signed integer tile indices by floor, children
   `(2i+u,2j+v)`, digit `u+2v` in q0..q3 order. Compute shared grid lines once from
   integer coordinates, preserving the V1 2⁻³⁰ m grid for dyadic patch edges. For general
   patch edges use the same rounded absolute line for both neighbours. Check safe integer
   ranges and distinct edges. Depth limit 12 below base, stop earlier at the selected
   floor. Key a tile by geometry/support key, domain, occurrence, mesh, side, component,
   chart, barrier, base pitch, root indices and child path. Fragment suffix is the sorted
   ordinal by lowest original triangle/piece and canonical clipped vertex sequence.
   Parent link is to the containing fragment. `partitionGeneration` binds the whole
   ordered leaf/support and split sequence. Dense indices never identify a cross-epoch leaf.
3. Intersect the original support with tiles using `chart-geometry.ts`. Use a single
   metric orthonormal frame per plane. Compute area and first moments from clipped
   polygons times the world Jacobian. For a foreshortened source triangle the area factor
   is actual triangle area / projected triangle area. Reconcile against actual patch
   triangles. If projection is degenerate, folded, or non-injective, use a separate
   intrinsic triangle frame, map back with barycentrics and bind active range/group/triangle
   exactly. Extend resolver and binding to multiple pieces per patch with unique piece IDs,
   aggregating back to the one physical patch key. No chart interpolation through folds.
   Weld only positive shared edges with continuous original support, compatible material
   response, frame and medium. Keep holes, disconnected islands, unresolved cuts, side,
   contact, nonmanifold and hard-normal boundaries impermeable. Separate components inside
   a square before addressing. Never use a bounding rectangle as evidence of coverage.
4. For alpha, retain V1's actual mip-0 classifier and interval quadrature. Subdivide
   uncertain rectangles in Morton order to depth 16 or total ambiguous area ≤
   `min(1e-9 m²,1e-6 × positive lower area)` per fragment. Use certified inside area
   plus half the unresolved area, radius half that area. Do not connect through uncertain
   pieces. Refine ambiguous connectivity or positive hits outside certified support,
   then rebuild the affected measure and restart. If still unresolved refuse that support.
   No flooring positive areas away, including the present tiny-polygon cutoffs. Carry
   uncertain area, flux and response bounds separately. No supported child with zero
   area. On a split check parent/child area differences against their combined radii
   plus 64 machine epsilons times summed absolute area terms (compensated sums).
   Same rule for first moments in local coordinates. If not reconciled, retain parent,
   mark unresolved. Do not scale child flux to manufacture area agreement.
5. Extend `domain.ts` and `domain-validation.ts` with an immutable support index
   registered with `createAcceptedDomain`. One domain leaf per **terminal fragment**,
   `measureLeafId=cellId`. Stage 2b `splitCell` inherits the parent's measure ID and
   cannot be passed directly to this producer. Existing rectangle-only validation remains
   for old inputs. Adaptive branch certifies disjoint positive-area polygons, exact tile
   partition and original triangle ownership when bounds overlap. Use half-open lower
   inclusive edges, following `resolveHalfOpenScoreTie` at the outer boundary, then
   canonical piece ID for coincident shared-edge ties. Resolve from actual V1 hit and
   triangle, descend once, verify polygon and coverage, return one leaf or explicit
   refusal. Use the same index for `planarResolverRules`, forward deposits, Q/U queries
   and display footprints. No all-leaf scan per hit. Test against exhaustive double-
   precision support, including mirrored edges and seam corners.

**Adjacency.** In `receiver-coverage.ts` build shared faces by integer line and sorted
endpoint sweep, intersect covered segments on opposite sides and split at every endpoint.
Connect each positive common subsegment exactly once. 2:1 applies on every connected
edge, including hanging edges, no corner joins. With multiple fragments use all matching
pairs, no assumed four-neighbour bound. Store lengths and both perpendicular metric
centroid distances. For nonconvex fragments where a centroid lies on or behind a
supporting face, use area-average absolute distance integrated on triangulated pieces,
flag skew and qualify it separately. Zero or invalid distance refuses that edge's
component. Use the [symmetric conductance](./ws6-reconstruction.md#frozen-operator)
per subface before summing. The two-point stencil guarantees conservation and positivity,
not second-order consistency on skew meshes. Report bias under refinement.

**Restriction.** Build sparse CSR overlaps from the same clipping stream. Preserve both
margins `Σ_j A_jc=A_c` on covered Q support and `Σ_c A_jc=A_j` for each matching
D1 covered patch. Check the existing RHS area tolerance plus the stricter reconstruction
mass gate, accounting for quadrature uncertainty. Separate zero/excluded or explicit U
terms before checking. Do not renormalize sampled D1 disagreement. Request a new D1
measure through its owner or fail closed. In `caustic-rhs.ts`, replace the single-
binding response assumption with product integration over each intersection. For scalar
Lambert use `b_j=Σ_c ∫_(j∩c) ρ(x) E_c dA/A_j` (exitance), retain the incident channel
separately. Evaluate response at destination with WS8's frame/span, once. Forbid smoothing
across incompatible preweighted responses. Integrate footprints with the same positive
area weights, including gutters. Keep the coupled D1 matrix, reciprocal links, global
residual and solver tolerance. A fine receiver does not refine secondary emission.
W6 near-field failure requires a D1 operator-generation correction before qualifying it.

For child-to-parent restriction add extensive scores per root **before** forming outer
products, or sum corresponding replicate totals when only replicate statistics are
needed. Parent-to-child constant prolongation `q_child=q_parent` conserves mass and
serves only as a solver initial guess or a labelled coarse display. Never add it to
fine observations. [Replay rules](./ws6-execution.md) apply in both directions.

## 2–4 · Pilot, partition and cost

Revised 2026-12-22 under the owner's expanded WS6 authority. This section and the next replace
the A/B box vote, halo, hysteresis, fitted receiver guide and fresh validation block. The
[evidence record](../../qa/g4-stage-6b/ws6-correct/README.md) holds the measured reasons.

1. **One pilot per source.** R = 8, 8,192 launched roots, misses included, traced under the
   [geometry guide](./ws6-guiding.md). A required caster with fewer than 64 scored roots or
   ESS below 64 buys one extension of 8,192 roots, appended without retracing. (Revised
   2026-12-26 from 16,384: a photon now carries the reflection of a coat on at its own weight
   instead of picking it rarely, so a root scores several times as often. The thresholds stand.) A caster that
   is still short adds `ws6-discovery-low-evidence`. Replicate parity divides the pilot into
   two independent halves, A and B. Every pilot has its own registered seed identity.
2. **Pilot roots never enter the estimate.** One block may therefore choose the cells, set the
   root counts and supply terminal targets without biasing the published linear field. The
   pilot is read again on the chosen mesh, not traced again.
3. **Partition by expected squared error.** For parent area A, child areas aⱼA, half means
   mₐ, m_b per launched root and per-root variance s², splitting one cell changes the
   integrated squared error by

```text
removed = Σ_j m_aj m_bj/(a_j A) − m_a m_b/A          (unbiased: halves are independent)
added   = [Σ_j s²_j/(a_j A) − s²/A] / N_production
doubt   = sqrt(Σ_j [s²_j/(N_half a_j A)]²)            (one standard error of removed)
split subtree iff Σ(removed − doubt − added − 3·price) > 0     (pruned bottom-up)
```

   `removed` is unbiased for one split, but the search keeps the best of many. Without `doubt`
   an evenly lit cell with a noisy pilot split into about 34 cells on average; with it, fewer
   than 6. The strength is one standard error, chosen from 0, 0.5, 1, 1.5 and 2.

   The price is zero unless the optimum exceeds the cell budget. It then rises until the plan
   fits, so capacity buys the largest reductions first and `partition-cell-limit` is reported.
   A split needs four deposits in each half of some source. The floor is 0.9765625 mm and the
   depth limit 12. 2:1 closure is applied to the chosen cells, and the ordered split rounds are
   the replay descriptor. There is no threshold on contrast, no halo and no split history.
4. **Base cells.** The base starts at 0.125 m and doubles to 0.25 and 0.5 m until it uses at
   most half of `maxLeaves` (16,384). The other half stays free for refinement. A large scene
   therefore keeps local detail where light focuses instead of spending every cell evenly.
5. **Local receiver data.** Contact between solids is cut exactly from the receiver polygon.
   A cell smaller than a square millimetre binds to its patch with a tolerance of half its own
   area. A textured reflectance uses its mean over the patch when only the diffuse solve reads
   it (`mean-reflectance`). Procedural wood, timber and cloth have no such mean and still
   withhold G4 light for the scene.
6. **Bounded bookkeeping.** Per-root identity checks use two-generation bounded memos. One
   weak table fed per root regrows in a single step of up to 350 ms and is not admissible.

| Alternative | Why it is not the design |
| --- | --- |
| Uniform cells | No discovery cost, and enough where every light edge happens to lie on the grid. Off-grid edges and focused light need cells everywhere; see the evidence for each scene. |
| Finer uniform base (6 or 3 cm) before refining | Same error, about twice the time and 2.5 to 10 times the cells. |
| Box vote, halo and validation (previous design) | Separate discovery, A, B and validation blocks (at least 106,496 launched roots per source by its own plan) and tuned thresholds before any production root. |
| Fitted receiver guide | Charging its discovery roots erased its small variance advantage over geometry on the lens control. |
| Smaller uniform base with no reserve | A large room consumed the budget before any refinement. |

## 4–5 · Production allocation and stopping

**Shipped behaviour below. Its replacement is [selected](./g4-ledger.md#cp2-estimator-selection) and not built.** The
pilot that allocates here measures another estimator than production, and the default budget gives every source the same.

Each source takes the larger of a field count and a regional count, up to the budget ceiling.
The field count keeps the predicted noise of the reconstructed field, integrated over the
receivers, at or below 0.05 of the field (`WS6_FIELD_NOISE_TARGET`). WS8 restated this from 0.15 of
the raw densities, which assumed that reconstruction removes two thirds of the noise. At the
production root counts and radius it removes about a tenth, so `ws6RetainedNoise` now predicts the
share kept, ρ, for each source. It assumes equal cells away from edges. Every source starts at 32,768 roots. The source that removes the most
squared error per unit of traced work doubles until the target or the ceiling is met.

```text
noise = Σ_i ρ_i · rootNoise_i / N_i ≤ 0.05² · signal
ρ_i = mean over grid waves of (1 + r²/(32 h²) · λ)⁻⁸,  r/h = (1 + min N/1000)^(−1/6), times 4 for the sky
N_i ∈ 32768 · 2^e, N_i ≤ budget ceiling (262,144 in the default budget)
```

**The default budget is fixed: no source gets more than the others.** `dominantRootsScale`
(`ws6-field-targets.ts`) is an experimental control, off by default. Set to 4 it lets the one source
that makes more than half of the predicted noise have four times the ceiling, where that prediction
misses the target. The prediction leaves out light that receivers gather and still counts the photons
that a planar word integrates, so it overstates the noise of the field, about tenfold in both mounted
Worlds, and no rule of selection is accepted on it. A gain edit is judged against the same pilots
(`ws6GainAllocation`), under the ceiling that the budget then gives each source.

If the ceiling stops this, the plan asks for the count it needed, up to 2²⁴, and reports
`predicted-target-shortfall`. It never calls the capped count enough. A required caster with
sparse support keeps the 2²¹ floor and its unresolved flag. These counts are engineering starts;
an independent audit decides accuracy.

**Regional count and terminal targets.** The pilot also freezes flux and peak scales for charts, refined base cells,
D1 patches and fixed 0.25 m display footprints: 2% flux at footprints, 0.75% at patches, 3% for
other regions, 1% at peaks, with a floor of 1% of the chart. For objective o with absolute target T, variance
v and work c per root, `n_i = sqrt(v_i/c_i)·Σ_j sqrt(v_j c_j)/T²`, and the largest over the
objectives is the regional count. These targets are strict: the matte exhibition court reaches
the ceiling for all three sources. Milestones publish the 32,768-root field first, so the
extra roots refine an image that is already shown. Terminal linear standard errors are
compared with these scales. A miss changes the label to `limited`; it never adds or selects
samples. 
Use one immutable plan per source. At milestone k append through
`min(target_i, 32768 × 4^k)/8` per replicate, in canonical order, k from zero until all targets
are met. A milestone never ends a run early: it publishes the light so far, and each one
reconstructs the whole field, so the steps grow fourfold. Each prefix is a complete estimator with its own frozen operator. Reconstruct from
**all** raw scores of that prefix. If `X` sums all contributions of a closed root to a cell,
`q_i=Σ X/(N_i A)`, `K_i=R q_i` at base radiometry, then sum `gainFactor_i K_i` before nonlinear
operations. Never multiply by reciprocal source selection, divide by hits or average milestones.
Uncertainty follows the [statistical protocol](./ws6-statistics.md).

A broken physical law, an invalid solver, an unresolved root or an inadmissible generation is
withheld and is never rescued by widening a target. All eligible terminal realizations,
`limited` ones included, count in an audit.

**Scheduling while light arrives.** The ordinary world light is not traced during a caustic update. It
runs once, on its full schedule of 1, 4, 16 and 64 passes, when the update ends. A trace holds the
shared worker for whole passes, and each milestone replaces the light its tile composes. A short
preview of 1 then 4 passes was tried first: it held back the first milestone of the metal
exhibition by about 41 s. First light and each milestone stay visible through the navigation
light.

**Published total.** The combined light is the sum of the published ordinary, retained and
explicit-U parts, computed after averaging. It is not accumulated on its own, because large
mirrored values lose about 1e-8 to rounding. The eye walk stops at 256 events, which real scenes
do not reach.

## Review boundaries

Preserve measure ownership, 2:1, complete prefix law, pilot independence, uncertainty
semantics, shared admission and atomic publication. Layout of typed arrays, internal
names, sort implementation and cursor batch sizes are engineering choices subject
to parity, byte and latency checks. Reject uniform global refinement as
the only mode, selection on reported cells (bias), mass-only inheritance (unknown child
distribution) and per-source smoothers chosen by current gain (invalidates frozen reuse).
Revisit the partition rule if a focus stays unresolved below the cell budget, the guide if
time-adjusted variance regresses, and retention if measured benefit does not justify
residency. Do not weaken a threshold. Escalate
only the [§8.5 conflicts](./g4-stage-6b.md#85-owner-escalation) or a necessary change
to ratified policy after isolating the failure. There is no such established conflict
in the design experiments.
