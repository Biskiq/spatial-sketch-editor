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
| 3 · Guided emission | Generalize WS1 launch sampling and validated bindings, add discovery and frozen tables per [proposal contract](./ws6-guiding.md). Demonstrate normalized PDFs and immutable pilot provenance on real roots. | Develop the pure PDF evaluator in parallel with 2. Integrate after WS1 caster/sky merge, then K2/S2. Missing eligibility, PDF or support blocks dispatch. |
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
    at idle run discovery → freeze guide → A/B → balanced mesh → allocation pilot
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

## 2–4 · Discovery, refinement and cost

Use per-source independent IID plans, R=8 throughout. Count all budgets below as total
**launched roots per source**, misses included. Use the pilot registry in
`receiver-epochs.ts`, extending allocation with a canonical run namespace (its default
epoch index plus source alone can repeat across runs). Include recipe, physical revision,
design attempt, role, wave, source and replicate, with reserved validation role. Use
`validatePilotIndependence`, proposal origin and duplicate-ID checks across **all**
roles. Record full seed tuples. Restart with identical tuples only for exact replay.
No view key, timing, queue order or measured value in a randomization ID.

1. Geometry-guided discovery starts at 8,192. Use the [face table procedure](./ws6-guiding.md)
   and `receiver-pilots.ts` summaries at base quadrants with 4×4 occupancy inside each tile,
   chart first/second moments, root squares, incidence class and caster attribution. For
   each source × admitted first caster with no analytic exclusion, double cumulative
   discovery to 16,384, 32,768 then 65,536 while fewer than 64 distinct roots score
   downstream through it or root ESS <64. Include distant charts and all source strata.
   Record the actual first caster independently of chosen target. Freeze tables even on
   sparse exit, using geometry for unfitted faces. No declarations of darkness from counts.
2. Before looking at A/B, declare **every** occupied tile and its virtual descendants
   through box width 8 times the target floor as candidate windows. Global floor starts at
   0.9765625 mm (0.125/128 m). For each chart choose the first depth with nominal side
   ≤ floor, subject to depth 12. At least probe base and its children. Include no histogram
   entry for exact zero sums. Sort touched addresses by prefix and process one depth,
   source and component at a time. This avoids allocating a finest grid. A and B each
   trace 32,768 fresh roots under the same frozen guide. Neither depends on where
   discovery hit. Use real fractional support in each quadrant, even below the base mesh.
3. Use the guide's nonnegative ranking scalar per observation. Also run contrasts
   separately on each nonnegative response family (split signed lanes into positive
   and negative parts for priority only). Group all scores for one root in one box
   before squaring. For area A, child fractions aⱼ, pilot root counts nₖ and raw child
   sums Xₖⱼ, k in {A,B}, define

```text
M_k = sum_j X_kj                      H_k = sum_root (sum_j X_root,j)^2
e = min_k M_k²/H_k
J = sum_j (X_Aj/M_A - a_j)(X_Bj/M_B - a_j)/a_j
G = J (M_A/n_A)(M_B/n_B)/A
vote iff e >= 64 and J >= 0.085 and e J >= 20
```

   Skip proved-empty children. Positive scores on empty support invalidate it. If any
   aⱼ is positive but <1/64, pool that quadrant into the nearest positive sibling of
   fraction ≥1/64 by centroid distance and q-order, summing area and both scores.
   If no contrast remains keep the parent score and flag any concentrated sliver for
   validation. Zero denominator means insufficient evidence. G before clipping is the
   area-weighted product of child-minus-parent density contrasts in squared score units
   per m². Independence cancels additive noise in expectation, including child-parent
   covariance. J, the occupancy threshold and clipping are **selection heuristics**.
   The two thresholds reject weak broad-field fluctuations. The halo below repairs a
   symmetric central box with zero contrast. See the [discriminator](../../qa/g4-stage-6b/ws6-correct/README.md).
4. For each strong box request splits on its 4×4 subtiles and a two-subtile halo on
   each side, i.e. indices −2..5 on each axis. This leaves an 8×8 interior and a
   half-box halo at side box/8. Clip to reachable component and depth. Propagate each
   request to ancestors by maximum, never sum overlapping windows. For cross-source
   priority use `max(G × relativeGain² / Z²)` over source and lane, where Z is the
   sum over sources of mean absolute whole-chart score in that lane at requested gains
   (mean of A and B). Omit zero lanes. This makes priorities comparable per chart.
   For equal costs divide by 64 as in the experiment. For varying costs rank indivisible
   single splits with their ancestor prerequisites and 2:1 closure by that benefit /64
   divided by `Δbytes/Bfree + Δwork/Wfree`, floors one byte and one operation. Use
   initial admitted free amounts. Work counts clipped pieces, addressed histogram
   entries, new faces, overlaps and new leaf × source × replicate × lane operations,
   one unit each. Set Wfree to twice the tally of one complete build at the admitted
   maxima for those counts. Stop on exhausted work, live cells, depth or bytes, or
   empty queue. Include construction overlap in Δbytes. Use the actual counted
   prefix plan, never a fixed 1,850 B/leaf.
5. Reserve 1/8 of optional split work and bytes for the first feasible strong vote per
   distinct source, caster and remote component in round-robin code-unit order, then
   release unspent quota. Attribute by largest contributing actual caster in discovery
   for the base tile, using an unknown group for new hits. Remaining ties by descending
   priority, shallower depth, chart key, row then column. Retain evaluated candidates
   in a heap per round. Compute costs against the round-start tree, recheck actual
   closure and fit immediately before each change, rebuild priorities after each
   level round. No full candidate sort per split as in `allocateBoundedRefinement`.
   Use its closure law with quad splits only.

```text
for level round from base through last splittable level:
    pop requests for live leaves of this level (also ancestors of deeper requests)
    enqueue leaf in a temporary closure
    while queue nonempty:
        for each covered edge of next tile:
            enqueue each coarser neighbour once
    dry count all children, clipped fragments and incident edge deltas
    if entire closure fits: commit splits coarse first, then update index and costs
    else: keep the old subtree, record rejected request and dependent descendants
verify all positive faces have |level difference| <= 1 before freeze
```

   On a new independent design on unchanged physical support, retain prior split if
   `e≥64, J≥0.0425, eJ≥10`. Coarsen below that lower threshold after two consecutive
   independent weak votes, one per design. Persist one weak bit per internal node.
   Missing evidence is unknown, not a weak vote. Coarsen whole siblings bottom-up
   only if balanced and no required descendant. Discard history when support changes.
   Pressure may force earlier removal with explicit cap label, undoing lowest priority
   closures or rebuilding at the preceding admitted prefix. No topology mutation
   inside a measurement. No EMA of reported estimates.
6. Validate the proposed topology on a fresh 32,768-root block per source (R8). Probe
   virtual quadrants again using independent halves. A strong validation vote whose
   requested interior is unresolved, a newly found caster, or an unproved active caster
   still below 64 scored roots/ESS in either split pilot requests **one** fresh design.
   Double A/B to 65,536 each and validation to 65,536, repeat discovery from scratch.
   After that, mark unresolved regions `limited` and report deficient evidence. A
   material split refused by capacity or floor also marks limited. Never turn absence
   of a vote into a physical bound. Where the pilot has no information about an
   unknown path, the only general assurance is the defensive proposal's miss bound.
   Record rare strata and require independent path auditing. A hidden path may still
   be missed by every finite design.

## 4–5 · Production allocation and stopping

The validation block supplies per-root sample variances. Never use it in the estimate.
Use each chart/component, voted interior and each base tile as a region. Include every
nonempty D1 patch and the fixed display footprints from the current world support
independent of view. No camera-selected ROI. For each region and each physical positive
power or linear observer channel, compute extensive regional sums per root and sample
variance v on all pilot roots including zeros. For signed channels use the absolute
integral scale. Include current gains once in means and squared in v. Add two objectives
per voted interior, evaluated on raw leaves before smoothing.

- For integrated shape use `v_i=(Σ_c sqrt(v_ic))²` from each source's leaf **flux**
  variances. This is a conservative per-source L1 noise scale by the triangle inequality.
  For S independent sources use `S v_i` in the combined proxy by Cauchy–Schwarz.
  Normalize to the pilot absolute flux of the region and target 3% RMS. It bounds
  sampling noise with true variances, supplies no certified bound with pilot estimates.
- For peak use the highest pilot-density leaf and all ties, v in density units, target
  1% of the pilot peak. These locate work, never the qualification peak. For flux use
  2% at footprints and 0.75% at patches. For other regions use 3%. Include a scale
  floor of 1% of chart absolute flux (or chart peak for densities) on local objectives
  to avoid chasing isolated noise. For each chart retain the whole-chart objective
  without that floor. Zero chart scale on potentially lit support invokes sparse
  handling. Never apply this floor to acceptance or omit registered positive sentinels.

For each objective o, let T be its absolute target and cᵢ the validation mean work
`1 + traversed interactions + evaluated guide boxes` per root. Freeze costs, independent
of machine time. For independent source streams solve the continuous cost relaxation
`min Σ c_i N_i` subject to `Σ v_i/N_i ≤ T²`. Lagrange multipliers give

```text
n_io = sqrt(v_io / c_i) * sum_j sqrt(v_jo c_j) / T_o²
desired_i = max(32768, max_o n_io)
target_i = 32768 * 2^clamp(ceil(log2(desired_i / 32768)), 0, 9)
```

Taking maxima over objectives is feasible for the plug-in constraints before clipping,
though not generally cost optimal. Evaluate deterministic zero contributions separately.
On sparse **caster** support, use at least 2²¹ roots for that source and keep the
unresolved flag. With wholly unobserved active support and no proven exclusion, stop
at that count limited. Do not spend indefinitely. If desired exceeds 2²⁴, cap and
report the predicted shortfall. These are engineering starts. In development compare
fixed and variance allocation at identical launched work, double the 2²⁴ ceiling at most
twice if sampling alone fails and the previous doubling reduces that error by ≥20%.
Freeze the smallest cap satisfying all development rows before independent audit.
No change to R8 without the specified recalibration.

Use one immutable production plan per source covering [0,targetᵢ/8) per replicate.
At milestone k append through `min(target_i,32768 × 2^k)/8` per replicate, k from zero
until all targets met. Finish source/replicate ranges in canonical order. Each prefix
is a complete estimator with its own frozen operator. Reconstruct from scratch on
**all** raw scores of that prefix. If `X` sums all contributions of a closed root to
a cell, `q_i=Σ X/(N_i A)`, Kᵢ=R qᵢ at base radiometry, then sum `gainFactor_i K_i`
before nonlinear operations. Calibrated power gives W/m², other channels retain
declared units. Never multiply by reciprocal source selection, divide by hits or
average milestones. Use joint replicate projections for uncertainty as in the
[statistical protocol](./ws6-statistics.md).

**Online decision.** Compute to those counts only. A milestone can neither stop early
for a small SE nor add samples for an observed peak. Report descriptive SE, occupancy,
max root fraction and ESS, pilot mesh/clamp diagnostics and achieved widths. At the
final barrier, unmet predicted targets, unresolved discovery, unsupported uncertainty,
unqualified coverage, missing sampled strata, unbounded tails, or a missed required
target from terminal linear SE diagnostics yield `limited` with reasons. Use the
same T above for terminal linear SE comparisons, frozen from the pilot. For a required
caster apply the statistical sparse screen to its integrated downstream root sums.
These checks change the label only, never select among draws. All eligible terminal
realizations including limited ones count in audit. Conditional t intervals apply
only where calibrated. No online total-error claim, no online L1 oracle, no extra
draws until a changed dependency or explicit retry. A broken physical law, invalid
solver or inadmissible generation is withheld under C15, never rescued by widening T.

**Calibration procedure.** Development compares no adaptation, one design, and
the stated one-retry policy on identical fixtures with separately charged pilots.
Sweep floors 3.90625, 1.953125, 0.9765625 and 0.48828125 mm, then 0.244140625 mm
only on an unresolved trend, with the same box rule. Sweep total live leaf limits
from the first multiple of 2,048 covering the mandatory base through successive
doublings until no request is refused or WS5 admission fails. Stop at depth 12.
Use coarsest floor then smallest live limit satisfying all development rows and
remaining stable at the next finer admitted level. If still failing, use the
five-term attribution to correct coverage, pilot misses, projection, kernel or
sampling individually. No claim based on a shrinking reference footprint. Freeze
one common floor policy, respecting the [physical procedure](./ws6-execution.md).
The controls set the initial parameters. Changing a classifier, floor or budget
changes policy identity and reopens its affected checks.

## Review boundaries

Preserve measure ownership, 2:1, complete prefix law, pilot independence, uncertainty
semantics, shared admission and atomic publication. Layout of typed arrays, internal
names, sort implementation and cursor batch sizes are engineering choices subject
to parity, byte and latency checks. Reject uniform global refinement (memory and
projection controls), contrast on reported cells (bias), mass-only inheritance
(unknown child distribution), and independent per-source smoothers chosen by current
gain (invalidates frozen reuse). Revisit the box rule if discovery or W2 shape fails
at measured support, the guide if time-adjusted variance regresses, and retention
if measured benefit does not justify residency. Do not weaken a threshold. Escalate
only the [§8.5 conflicts](./g4-stage-6b.md#85-owner-escalation) or a necessary change
to ratified policy after isolating the failure. There is no such established conflict
in the design experiments.
