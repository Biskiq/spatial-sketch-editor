# G4 · Architectural decision record

**Physical and computational invariants.** The [programme](./g4-programme.md) owns the research
register and qualification gates. For work after the reviewed checkpoints on #647, the
[synthesis](./g4-synthesis.md) and [replacement roadmap](./g4-roadmap.md) propose the new design
and execution sequence for owner review.
The [adjudications](./g4-adjudications.md) document the code audit, calculations and limitations.
The [commission](./directional-optics.md#g4--caustic-flux-on-actual-receivers) sets the outcome.
Where older planning text conflicts, use this record. No production change is authorized here.

## Decision and scope

Use one derived, surface-addressed incident-light measure. Stream complete light histories into
bounded per-source statistics. Reconstruct on the current partition, evaluate the receiver once,
then give each contribution one path owner and one presentation owner. Keep a separate, attributable
caustic solution. A coarse world product remains useful in motion. A settled pixel can replace the
whole estimate for its footprint. Seamless relighting, adaptive exchange and view queries consume
the same field generation.

**Demand and refinement.** [Semantic demand](#semantic-demand-and-independent-refinement)
orders work on this same measure. A remote mirror can require precise geometry and path evaluation
while most receivers around it keep coarse light. The [synthesis](./g4-synthesis.md#cp3c25-semantic-demand)
owns scope and acceptance. The proposal changes no current assignment or qualification rule.

A single fixed RGB texture cannot answer directional or spectral response queries. An unbounded
photon list cannot meet the Hall budget. Instead specify what a query integrates and bind a
qualified set of moments, bounded samples or deterministic replay to that query. Use the same
interfaces for the baseline and advanced experiments. This keeps options open without paying for
every possible future response at every cell.

Preserve [semantic authority](../../reference/architecture.md), [rendering](../../reference/rendering.md),
[optical validity](./rendering.md) and [V1/D1](./transport.md). Only accepted semantic inputs and
pins persist. S1 addresses geometry, V1 answers as-built covered queries, G1 owns emitters, G2
sheets, C2 and G3 physical lobes, D1 the diffuse equation, Camera projection, MaterialStore variants
and the Canvas presenter output. Keep one optical scene and worker per World, runtime-safe for
Stage and detached Live Preview. No new authored controls, exposure input, Scene cache, worker
renderer, independent solver authority, mandatory GPU compute or delivery format.

**Backend scope (owner decision, effective immediately).** G4 is WebGPU-exclusive for development,
optimization, capacity calibration, mounted testing and acceptance. All active G4 dual-backend
obligations are superseded; historical WebGL2 evidence stays measured. On any observed backend
other than WebGPU, G4 withholds with reason `webgpu-required` and advertises no qualified result.
Non-G4 compatibility keeps the existing renderer fallback as separate retirement work. See the
[rendering policy](../../reference/rendering.md#one-renderer-one-generation).

## 1. Interfaces frozen before producer work

Predeclare the full mathematical obligations. Before producer work bind the **accepted domain**,
**sampling plan**, **incident history and quantity**, **range and raw measurement**, and
**current ownership/reservation rules**. A downstream authority becomes executable only with its
first qualified consumer. Preserve independent recipe, identity and packing versions. Validate at
creation and on every read, rebinding untrusted inputs to local owned facts and issuing
process-local immutable results.

| Authority (bound before Stage 2) | Sole decision and executable pre-Stage 2 scope |
| --- | --- |
| Accepted domain | Current surface identity, measured support and area. Pins project/source/asset/acceptance epochs, accepted revision, session, pins and content digests (equal bytes never confer install currency after ABA/Undo), invertible transforms with matching parity, original occurrence/range/group (implicit `-1` distinct from `0`)/triangle, side, component, S1 chart or triangle-local barycentrics, coverage/contact revision, and domain-scoped half-open leaf resolution. Unsupported, excluded, uncertain or nonpositive support cannot form a density. No caller-supplied patch lists. |
| Sampling plan | One recoverable draw, probability law and replay identity per ordinal. Binds snapshot, measurement epoch, source scale/units and positive base gain, physical/sampling recipes, `proposalEpoch` and evaluable `proposalKeys`, dimension/branch map versions, purpose (excluding discovery/training/split pilots from estimation), design epoch, independent replicate randomizations and checked half-open intervals disjoint across sequences. Launch identity is `(measurementEpoch, sourceId, replicateId, ordinal)`; changing a proposal label on an existing ordinal never buys a second launch. Global collision-free typed tuple codec throughout. |
| Incident history and quantity | Legal first arrivals, weighted payloads and closed launches. Shared light-side prefix classification removes identity `C` and straight sheet `T` only for classification; first-arrival eligibility (`hasSpecular && !hasDiffuse`) applies unconditionally to every incident observation BEFORE inspecting scalar magnitude or spectral lanes. Pure reverse-cut specification preserves per-link `T` qualification and `C` identity. Single sink quantity (`rgb-control` without inferred watts, `spectral-contribution` with one explicit `normalizationLaw` and no loose boolean flags, or typed `no-deposit`), explicit unweighted-to-extensive normalization edge, executable child/ancestry closure (`expectedChildCount`, contiguous `0..k-1`, medium stacks, unique event IDs, hemisphere side), and separate sensor versus exclusive energy ledgers. |
| Range and raw measurement | Atomic commitment of exact reserved ranges over ONE private committed draw set. All denominators (`N_ir`, `N_i`), sequence provenance subtotals, replay intervals and scoped raw reads are derived reductions of that single set. Extensive sums `F_ir(c, h)`, raw density `q_i(c, h) = Σ_r F_ir / (A_c Σ_r N_ir)`, gain-recombined `E(c, h) = Σ_i (g_i/base_i) q_i`, and second-moment upper-triangle-by-rows linear algebra witness (`i*d - i(i-1)/2 + j - i`, `v^T M v >= 0`, IID mean covariance only for `N >= 2`). Output-specific zeros: a zero belongs to one functional on one domain; sampled-zero primary never answers a propagated query. Scoped states (`pending`, `unavailable`, `provisional`, `measured`); a measured read never mints a `CertifiedClaim`. |
| Ownership and reservation | Current right to commit and checked simultaneous CPU/GPU memory admission across live intervals (including idle retained entries regardless of `phase.active`, transfers with live sources, generation-safe shared dedupe and conservative overlap or refusal for incomparable timelines). Binds one-use commit rights to current install generation and snapshot currency; stale work releases only its own reservation; cancelling a pending replacement leaves compatible committed state untouched. |

### Downstream authorities (predeclared obligations; executable only with first qualified consumer)

| Obligation | First qualified consumer |
| --- | --- |
| Physical page codecs, packed triangle storage, progressive worker delivery and attempt/retry protocol | Stage 2b/2c (requires tested encoder/decoder round-trip against dense reference and existing optics worker) |
| Clipped overlap restriction, conservative reconstruction and fine D1 operator/RHS lease | Stage 2b (reconstruction/restriction) and Stage 3a (fine D1 solve and certificate) |
| Standalone directional U receiver evaluation, support polygons and explicit eye suffixes | Stage 3b (exact first-arrival U) and Stage 4a–4c (proven response spans, joint sheen, compression) |
| Physical publication binding, composition policy and pixel ownership | Stage 3c (Stage and detached Preview on verified WebGPU) |
| Bounded 2c/3c interactive feasibility experiments | Stage 2c and 3c execution (hypotheses and bounds live in programme/foundations docs, not production source) |

Data flows from immutable accepted domain and frozen sampling plan → reserved range and commit
right → closed root histories → atomic range commit into one private committed draw set →
attributable raw incident measurement (and later reconstruction, Q and U consumers).
Typed-array payloads follow explicit ownership semantics: `OwnedBytePayload` keeps a private copy
in its WeakMap ledger, exposes only immutable metadata, and `copyBytes` returns a fresh
caller-owned copy. `freezeContract` deep-clones owned plain data and rejects raw buffers, typed
arrays, Maps, Sets, non-plain instances and getter/setter accessors.

## 2. Emission, units and progressive normalization

A root is one draw from source `i` at its stored gain. Let `Φ` denote a conditional importance score
before root averaging. In a calibrated spectral run the source density is per nm, the wavelength
PDF is per nm, and the resulting power score is W. A relative World retains its declared source
unit throughout. Record the conversion between the primary spectrum scale and calibrated power,
including any source normalization. Do not infer watts from working RGB, a lumen label or a sum of
coefficients. Below, W illustrates a calibrated scalar channel.

| Family | Conditional emission score before transport, with wavelength factor applied once per §6 |
| --- | --- |
| Rect or finite planar disc | `L_e(x,d) max(0,n·d)/(p_A(x) p_ω(d given x))`. Uniform area and cosine emission give `π A L_e`. Reuse G1 `emitterPoint`, normal, area and winding. Its receiver-side `sampleEmitter` solid-angle PDF is for NEE. |
| Point, Spot, pinned Type C | Fixed position mass, `I(d)/p_ω(d)`. Integrate the actual cone × intensity × profile over solid angle, including symmetry, frame, interpolation and the peak convention in `profileFactor`. Build an evaluable full-support proposal, including table cell selection and conditional densities. Test analytic isotropic `4πI` and cone limits. |
| Sun/Moon, disc-free sky | Sample source direction `ω` and perpendicular aperture point upstream, travel along `−ω`. Score `L(ω,x)/(p_ω p_⊥)`. Uniform aperture gives area `πR²`. Use G1 `coneDirection`/`coneSolidAngle`, G3 sky values and paired sky sampler PDF. Zero angular extent uses the declared directional mass with normal irradiance. |
| Visible fixture and decor | One physical source ID. Count G1 Area once, never its Glow/proxy again. Mesh emission has no admitted forward measure today. Withhold that source class, retain ordinary hits and qualified scattering on the same surface. Test an exclusive normalized extension separately. |

Use an enclosing sphere from the **union** of optical bounds (including remote casters), e.g.
half the AABB diagonal about its centre plus error padding. Test every corner projected for each
direction. G3's max-coordinate selection radius can miss corners. Misses stay in the denominator.
Avoid spurious extinction over an arbitrary launch distance. Evaluate clouds at the corresponding
physical ray, march admitted fog once on actual air segments and keep in-scatter with E2.
Match G3's `L=E/Ω` for its finite cone. Axial irradiance is then
`L π sin²α = E(1+cos α)/2`. Test against this known convention and also compare exact-normal
calibration. Changing shared calibration needs a coordinated decision. For punctual lights, density
already includes geometric falloff. Match the accepted nonphysical taper/floor by a **single**
residual `d² × distanceFalloff(d)` to the first physical interaction, with cone/profile evaluated
once. Label Reach, non-square decay and shadow overrides, test connector distance and withhold
unmatched paths from physical claims.

Use V1 covered nearest hits, geometric offsets and side tests, finite endpoint ordering including
emitter panels, occurrence-keyed media, Beer on metric distances and qualified sheet R/T.
Initialize media at launch. Factor G3 scattering and traversal helpers so forward paths use
`sampleDielectric(...,'importance')`, power roulette with survival compensation, no radiance
η² or `etaScale`. Keep the transmission Jacobian in the PDF, TIR mass, matched-index delta,
stack and work limits. Treat uncertain, truncated, non-finite, wrong-side and missing hits
separately from escape. Do not import camera NEE, emission, fog source or closure scores into
the photon walk.

Immediately after at least one S, score incident power at each eligible opportunity **before**
outgoing selection. No additional arrival cosine, BRDF, albedo or selection probability. Keep
black incident sensors. Share that measurement across the receiver's disjoint terms. End the
scored diffuse history. Independently continue S even on mixed surfaces before the first S.
For matched shading and geometry normals, use `f_S |n·d_out| / q_S` under an S-only direction
proposal, or `f_S |n·d_out| / q` evaluating S every draw under a full mixture. If the physical
S label is sampled after the direction with probability `p_S(d)` and other labels stop, divide
by `q p_S`. Resampling until accepted changes the density. Delta branches use probability masses.
For varying normals match the adjoint of the **same** camera kernel. For a camera cosine on the
shading normal and flux per geometric area, the effective response includes
`|ns·d_in|/|ng·d_in|` and forward redistribution uses geometric outgoing cosine. Test reciprocity,
grazing support and furnace energy before admitting a normal model. A leak guard alone proves
neither. Preserve existing labels and reject unsupported mismatches.

For each positive covered leaf C with fixed keys, accumulate each retained linear moment h
(1 for power) as follows.

```text
N_i      = Σ_r N_ir                                          complete source roots
X_irn(C) = Σ_{lanes, descendants, scores in C} Φ · h         per root, zero on a miss
F_i(C)   = Σ_{r,n} X_irn(C)                                 unaveraged score sum
q_i(C)   = F_i(C) / (N_i A_C)                               raw mean density
K_i      = Recon_{i,N_i}(q_i)                               reconstructed at baseGain_i
E_c      = Σ_i (g_i / baseGain_i) K_i                       linear incident field
Σ_C A_C K_i(C) = Σ_C F_i(C) / N_i                           componentwise
```

Root completeness is executable rather than declared: every non-launch descendant names a
parent with bounce+1 and split ancestry extended by one child index; the single launch has the
`launch` event, bounce 0 and empty ancestry; no other history carries the `launch` event; every
descendant carries a required medium stack and an explicit `expectedChildCount`; terminal and
cancelled leaves expect no children, and every history has exactly its declared direct children
with sibling split indices covering contiguous unique values `0..expectedChildCount-1`.
`expectedChildCount` is the additional closure evidence needed to detect a dropped split branch:
per-history exact counts plus contiguous indices and the single launch close every branch, so a
separate root-level total is unnecessary. Malformed descendant/sink entries are refused without
throwing. Terminal and cancelled leaves have one matching sink; continuing histories carry at
most one incident observation; sink event IDs are unique. Multiple incident observations along
a specular lineage use distinct histories and event IDs, while duplicate scoring of one event is
rejected. Only a complete root with closed terminal leaves enters `N_i`; incomplete, cancelled
and duplicate root identities are excluded from the denominator.

`F_i` contains W-valued scores summed over roots, **not** deposited physical power of a pass.
`F_i/N_i` is W, `q_i` and `K_i` are W/m² for h=1. Moments carry the additional units of h.
No `1/P_i`, final budget, hit count, batch mean, child count, per-score division by bandwidth
or historical area ratio enters this convention. Empty work changes nothing. Positive work with
no hits advances N and can change the estimate. At `N_i=0` a required source is pending, never
divide or relabel it dark. Atomic publication requires all nonzero strata. A global mixture is a
control with its original per-draw `1/P_i` and **global** cumulative N throughout. Never combine
these conventions. Preserve separate gains through all linear steps. Recombine before nonlinear
steps, then reproject, restrict and solve again. Exact gain edits refer to fixed histories and
fixed reconstruction settings, not equality to a new random draw.

### Two audits

1. Compare measured incident scores with the area integral above before material response,
   distinguishing spatial, spectral and packing errors. Consecutive sensors can sum to more
   than launch.
2. Track exclusive power per incident event using **unsmoothed** scores and integrated physical
   directional-hemispherical fractions of each lobe at that wavelength. Account for absorption,
   diffuse termination (including ordinary direct), escape, emitter interception and unresolved
   or truncated remainder. Specular transfers are internal flows until a leaf terminates. Neither
   count them again at exit nor re-add diffuse bounces. Record sampling and roulette discrepancies
   as signed estimator residuals, never fabricated absorption. Check in expectation with an
   independent branch integral. Report missing mass bounds separately. A non-passive or unbounded
   model cannot be certified by a balanced bookkeeping identity.

## 3. Reusable receiver measure and response

### Geometry and retention

Derive finite-area cells from oriented V1/S1 footprints and D1 clipped triangles/contact cuts.
Retain world area, parent, same-component neighbours, common edge fragments, frame transforms and
intersections. Do not assume that a chart texel, an LF site or a D1 patch is one leaf. A movable
site can read a surface field. It supplies no emitting area by itself. For uncharted imports use
connected triangle-local subdivision. Clip in chart coordinates with the world-area Jacobian and
reinstate actual surface normals. Test barycentric boundary ties, mirrored instances, folds, holes,
curves, alpha slivers, thin walls and offset contacts. Cross a parameter seam only with proved
continuous support and frame transport. Never diffuse between opposed sides, disconnected regions,
different media, hard normal breaks or unresolved coverage. Use stable half-open tie rules for scores.

Use exact clipped areas for analytic domains. For decoded mip-0 cutouts, integrate the actual
V1 predicate or independently refine coverage quadrature and bound its error. D1 uses sampled
`coveredArea`. Reconcile common subareas against the frozen patch measures before claiming a
shared solve. A mismatch is a reported area error. Refine or rebuild the measure/operator as a
new generation, or route the affected term to explicit transport. Never divide by zero, discard
a positive hit on a supposedly empty cell or silently renormalize away coverage disagreement.
A black, dark, unsupported, pending or occluded surface can have different incident semantics.

Record the **incident** measure `dμ_x(ω_i,λ)` per geometric area. It already contains the incident
projected flux. Direction points toward the preceding light-side vertex. For a desired output k,

```text
response_k(x,ω_o) = ∫ f_D(x,ω_i,ω_o,λ) w_k(λ) dμ_x(ω_i,λ)
if f_D = Σ_a t_a(x,ω_i,λ) u_a(x,ω_o),
M_ak(x) = ∫ t_a(x,ω_i,λ) w_k(λ) dμ_x,     response_k = Σ_a u_a M_ak
```

Use a matching scalar integral for power and a separate set of moments when a later transport
step needs a different functional. This equation defines the **span** the stored moments must
cover, including incidence, wavelength and their correlation. A candidate compression must
reproduce those functionals over the declared material, geometry, view and edit domain. Bound
error by the integral of the kernel approximation error against positive flux (absolute dual
weights for signed channels) and test held-out extremes. Do not infer sufficient rank from average
image error.

| Requested query | Evaluate on arrival and retain per source/replicate | What can change without tracing |
| --- | --- | --- |
| RGB Lambert or projected incident light | Linear RGB totals or signed dual triple and independent scalar power. Store both incident and responded values if required. | Gains, fixed-support bandwidth replay and compatible RGB final albedo. The triple and power cannot recover an arbitrary spectral product. |
| Spectral Lambert response, known material | Accumulate `ρ(λ) w_k(λ)` and `ρ(λ)` moments alongside incident moments. Evaluate π only when converting exitance to radiance. | Fixed material only. For arbitrary new coefficients in the same three-function basis, store `b_j w_k` (nine) and `b_j` (three). Summing over j recovers incident moments. Reconstruct all with the same operator. |
| Coupled dielectric diffuse | Use `(1−E_i)(1−E_o)/(π(1−E_avg))` with the same denominator guard and capped base albedo as `evaluateSurfaceSplit`. At fixed parameters sum the incident factor times the spectral material and dual/power, then apply the exit factor. Fold separable coat transmission into the two factors. | View changes are cheap. Changes to roughness, η, wet mix, frame or coupling generally invalidate the moment. Test anisotropic azimuth, substrate cap and coat separately. |
| Charlie sheen and layered base | Evaluate Charlie half-vector and the base attenuation `1−s max(E_s(i),E_s(o))` jointly. Start with exact directional/spectral events on bounded fixtures, compare positive angular bins, projected response bases and low-rank factorizations of the **joint** kernel. Preserve azimuth. | Only qualified directions, frames, material and spectral spans. Independent angular and spectral marginals fail even with exact individual integrals. Recompute from richer events or replay if outside the span. |
| Dispersive eye suffix | Retain wavelength-conditioned incoming and directional response on a common spectral domain or replay a matched quadrature (§6). | An already projected RGB result supports an explicitly measured RGB approximation only. |

A deposit stores raw linear moments or the data to evaluate them later. Multiplying by a hit
material before smoothing is equivalent to evaluation at the destination only when the response
commutes with spatial transport. Use homogeneous subdomains, a common incident basis with receiver
coefficients at the destination, or re-evaluate events for the destination. Rotate angular data
through a qualified frame map and test hemisphere clipping. Never average a foreign material into
a spot. Quantize only after FP64 reference, FP32 accumulation with declared exponent and
cancellation/underflow tests. Keep compensated sums or deterministic wider reductions where needed.
Choose leaf and event sizes per recipe. A full photon log is optional. Replay keys include exact source and
proposal generations. Unsupported queries fail closed and report the missing functional.
For the Stage 3b explicit U receiver, surface identity alone never establishes compatibility:
the query point must lie inside the store's simple, nondegenerate covered support polygon in the
matching chart, the leaf, snapshot, field generation, response generation, material generation
and frame generation must match, and coverage states must be distinguishable. Support polygons
reject duplicate vertices, zero or negligible area, self-intersection and backtracking.
Barycentric polygons must stay inside the original triangle domain and bind its active
range/group/triangle identity, so coincident barycentric coordinates on another triangle fail
as `support-mismatch`; S1 chart polygons preserve legitimate same-chart continuity across
triangles. Store coverage must agree with incident evidence: `sampled-zero` forbids positive
events, `supported` requires positive events, and unavailable coverage forbids positive
evidence. Family and source evidence checks precede any store-wide sampled-zero result: a query
whose declared family or requested source has no exact incident events returns
`evidence-unavailable`, even when store coverage is `sampled-zero`; an empty source filter is
invalid. Selected zero-score evidence returns `sampled-zero`, while missing evidence, an empty
event list or an unsampled source never becomes an empty radiance result or a measured zero.
`sampled-zero` is a resolved supported outcome, not an unsupported fallback; uncovered, missing,
uncertain or withheld support and support/leaf mismatch fail closed. Each source has its own
kernel call and contribution record (output plus tag), so gain recombination stays attributable
and no inseparable multi-source aggregate is emitted.

## 4. Adaptive conservative reconstruction

**Different partitions have different jobs.** Share surface addresses, overlap and conservative
restriction, diagnostics and leases.

| Partition | Numerical job and legal change |
| --- | --- |
| Reconstruction leaves | Resolve first-arrival variation. Bounded sparse tiles, 2:1 neighbour balance, actual clipped support and conservative graph. Refine independently of display. |
| D1 physical exchange | Represent where re-emitted power leaves. New clipped patches require new V1 observations, reciprocal links, global residual and operator generation. |
| D2 solver levels | Aggregate the current frozen fine matrix to propose error corrections only. Rebuild links/factors as needed. An aggregate cannot resolve a missing emitter location. |
| I2 pages | Decide residency and transfer. An eviction reveals a compatible parent and cannot change physical visibility, the solve domain or photon ownership. |

### Pilot, bandwidth and rebinning protocol

1. Allocate a separate broad discovery pilot with full-support emission and a remote quota.
   Record child/quadrant mass, first and second spatial moments, occupancy, squared root sums,
   concentration and rough versus focused incidence. Probe below the current leaf size. A narrow
   off-centre spot can hide in a smooth parent mean. Retain a safe coarse field for all domains.
2. Freeze candidate cells and proposal generation. Use **fresh**, independent A/B pilots at a
   finer scale. For child-minus-parent density contrasts `d_j` rank by
   `Σ_j A_j max(0, d_j² − Var(d_j))` or the clipped cross estimate
   `max(0,Σ_j A_j d_j^A d_j^B)`. Include child/parent covariance. For curvature fit metric
   quadratics on each half at a common support, use `Δ_A Δ_B` for squared Laplacian or
   `tr(H_AᵀH_B)` for Hessians. Noise subtraction or independent products remove the leading
   noise floor **before** clipping. Clipping and selection bias the priority, never the score.
   Regularize low counts, slivers, singular fits and boundary stencils using a parent estimate.
3. On smooth interiors compare estimated local MSE `a_C h⁴ + v_C/(N_i h²)` (squared curvature
   bias and per-root noise) with an independent held-out sweep. Initialize
   `h₀,C=(v_C/(2 a_C N_ref))^(1/6)` with floors and ceilings from cell resolution, pilot feature
   scale and domain diameter. Compare a feature-width seed, including the historical half-feature
   heuristic. For support area `Z=πh²` use
   `Z_C(N_i)=max(Z_min,C, Z₀,C (1+N_i/N_ref)^(−1/3))`. Calibrate by achieved second moment.
   Limit neighbour h ratios initially to 2 by a deterministic log-space projection on connected
   cells. Split if incompatible or flag resolution loss. Test different ratio limits and sharp
   jumps. The `N^(−1/6)` interior trend assumes smoothness and a nonbinding floor. Boundary bias
   can be first order. Report the floor, width, measured bias and actual support.
4. Rank estimated integrated error saved per incremental byte and work, including 2:1 closure,
   near-field exchange risk, spectral/angular variation and deterministic tie breaks. Bound depth,
   live tiles, probe cost and work per epoch. Keep exploration, hysteresis and a global stop check.
   Compare fixed, pilot-only and repeated independent refinement at predeclared root milestones.
   Neither chunk sizes nor view movement change that schedule.
5. Freeze topology, proposals and bandwidth rules for a measurement epoch. Later decisions use
   fresh pilots independent of **all** estimates carried into the new result. If decisions use
   old measurements, start a fresh independent estimate on the selected domain. No selection on
   the reported samples or opportunistic stopping on a bright hit. Keep pilot previews separate
   and provisional. Report their cost and rejected work.
6. Rebin complete raw histories by readdressing events, exact finer sufficient sums, or deterministic
   replay with original randomizations, PDFs and geometry. Merge by adding extensive scores,
   preserving root correlations. Never sum child variances as independent. For identical area
   supports a fallback remap `F'_d=Σ_c A_{dc} F_c/A_c` conserves flux but assumes a constant parent.
   Track collapsed mass and its fraction per cell/source, first moments and a worst-case allocation
   interval (a child can contain anywhere from zero to all nonnegative parent mass). Signed moments
   require absolute-mass bounds. With old count n in N, inherited density bias is weighted by
   `n/N`. Qualify only with a measured or certified bound, otherwise replay, retain coarse coverage
   or reset with a new denominator. New children cannot inherit a fictitious fine history.

### Reconstruction at publication

Let `M=diag(A_C)`, `a=M1` and `R` act on densities. Require `R≥0` entrywise, `R1=1` and
`aᵀR=aᵀ` per component. The map on integrated flux is `MRM⁻¹`. Its **columns** sum to one.
Ordinary doubly stochastic smoothing fails unequal areas. Apply the same linear R to every
compatible signed and positive moment, before gain and nonlinear response. Report residuals on
both signs and against absolute mass. A nonnegative R preserves signed data without rectifying it.

- Primary candidate is m implicit Neumann steps `(M+L/m)x_{k+1}=M x_k`. Use a symmetric graph
  Laplacian with nonnegative face conductance from common edge length divided by the sum of
  centre-to-face distances over local diffusivities. Sum hanging subfaces. Zero flux at barriers.
  Use intrinsic distances and qualify skew/curved cells. For a disk radius h in a uniform 2D
  interior start with diffusion time × diffusivity `h²/8` (per-axis variance `h²/4`).
  Test m=1,2,4 and the high-step limit. Constant right action and weighted left conservation
  follow by multiplying by 1 and 1ᵀ. The inverse is positive by the discrete minimum principle
  on each connected component. Inexact solves still need positivity, residual and mass checks.
- Comparator is a compact, symmetric, nonnegative affinity W with self support on the same graph.
  Find diagonal D so `P=DWD` has row **and** column margins a. Use damped simultaneous updates
  `d ← d · (a/(d · Wd))^(1/2)` elementwise. Then `R=M⁻¹P`. Test disconnected support, extreme
  areas, insufficient iterations, changing bandwidth and warm reuse. Stop by measured marginal
  residual with a work cap. On failure use a verified alternative or identity labelled unsmoothed.
- Controls include raw identity, clipped pointwise gather, a uniform disk and progressive
  history-weighted KDE. For the latter count all emissions, rescale the **whole** updated sum
  by the actual clipped-area ratio for a support change on the same samples, or directly add
  `ΔΦ/Z_batch` and divide by cumulative emissions. Record the evaluation instant, empty and
  capped sub-batches. Never combine both normalizers. Compare AMSE, peak, boundaries, noise,
  conditioning and time at matched quality. Reconstruct only for complete publications.

Integrate this field for display footprints and the RHS. For overlap areas `A_jC` use
`P_j(v)=Σ_C A_jC v_C/A_j` with both area margins checked. Restrict **products** before averaging.
For within-cell interpolation require a positive partition of unity with the same cell integrals
or quantify the difference. Use continuous, conservative slope-limited reconstruction or
footprint integration and matched gutters at visible seams. Avoid a nearest-patch bounce step.
Test seam phase sweeps. A failing interpolant falls back to measured finite-volume footprints.

## 5. Hybrid transport and one-owner publication

### Path partition

Read a word from the physical source L to the eye E. Remove C (identity/rejected duplicate)
and T (straight-through sheet) **for classification**. Keep attenuation and provenance. The
connector C (`C` in the eye-walk alphabet) preserves the complete reverse eye-walk state
(`allowQ`, `gap`, eligibility) rather than being rejected or resetting state. Use the actual
nonzero scattering terms in the resolved BSDF.

| Letter | Meaning |
| --- | --- |
| S | GGX/conductor/clearcoat specular, rough or smooth solid reflection/transmission, TIR, sheet reflection, even a matched-index admitted solid crossing (V1 cannot certify a straight segment through it). |
| Q | Qualified scalar Lambert term represented on the active retained exchange partition. |
| U | Explicit diffuse term, including coupled dielectric diffuse, Charlie sheen and a Lambert term deliberately assigned to explicit transport outside Q support. |

Decompose each mixed vertex additively with nonnegative terms whose sum and PDF support match the
evaluator. Assign the entire angularly attenuated base to U if it is not separable as a positive
Lambert term plus a positive remainder. No surrogate scalar copy under sheen. Membership is fixed
per generation, term and side. With no retained solution, all supported diffuse terms can take
the explicit route. Missing responses require an omission label. An absent sampled exchange edge
alone never reassigns a physical path.

At the first vertical slice verify that an actual drawable resolves to an uncoupled Lambert
term in both the worker and the binding. A generated default F0 can defeat that assumption.
If necessary carry the already resolved Lambert family through the shared material adapter and
prove its evaluation against the authored response. Do not manufacture Q by changing a material
or discarding physical coupling. Keep standard coupled finishes in U and test the explicit
fallback with the Q set empty. Report which share of the editable scene uses each route.

The caustic language is `L S⁺ (Q or U) (S or Q or U)* E`. Direct, pure specular and all
diffuse-first histories including `L Q S Q E` stay ordinary, subject to the incumbent's own
approximations. For a first U, photons plus the local directional gather own exactly `L S⁺ U`.
For a first Q, photons plus the solve own the **maximal contiguous initial run of Q linked by
admitted exchange segments**. Everything closer to the eye is sampled explicitly by the
caustic-only camera estimator. This unique cut partitions paths, irrespective of the direction
proposal. No cross-class MIS. Within ordinary G3 retain its MIS and ordinary closure.
At a mixed receiver after at least one S event, arrival scores incident power once for the
scored diffuse branch and records that event ID. A selected non-S lobe terminates that scored
branch; a selected S lobe is independently admitted and continues the specular branch with
bounce+1 and `hasSpecular: true`. The scored diffuse branch ending never terminates the
independently admitted specular continuation. Multiple incident observations along one
specular lineage are allowed only with distinct histories and event IDs; re-scoring the same
event ID is rejected. Proposal weights retain the S-only, full-mixture or
label-after-direction denominators defined above. Production proposes S only: the reflection of
a coat always goes on, at its own small share of the power, and roulette spares a path until it
holds less than 4% of its launch. Picking the reflection by its label gives the same mean, but
one photon in some 25 then lands with all of the power, which a settled picture shows as a
bright square.

Throughout this document `T` means an exchange-breaking straight-sheet transmission: it is
transparent to the class flags, yet D1 `exchange.classify` rejects such inter-patch connections.
Carry an independent segment marker for that break. `S Q T Q` therefore cuts at the light-side Q
and traverses the sheet explicitly. A unit sheet transmission admitted by the current qualified
exchange link stays traversable and does not set the gap. If a qualified new operator includes
that transmission, clear the break for that recipe and cut at the eye-side Q. The exchange and
traversal predicates must switch together. Distinguish unit transmission and coincident duplicate
crossings. Test multiple connectors around every event.

### Retained scalar solution

In the [original D1 terminology](./transport.md#d1--a-retained-diffuse-solve-on-actual-receivers),
focused light is a separate named incident input. It never enters ordinary H₀ or its closure.
Use the D1 exchange F on fixed geometry where its measure and edge family match. Restrict to the
Q subspace (zero other rows' Q response and source, with non-Q hits absorbing this subproblem).
If a patch mixes incompatible terms or geometry, split the representation or route the entire
ambiguous term explicitly. Test that F retains the same observed escape/loss rather than
renormalizing to the remaining Q hits. A changed Q mask or reflectance can change the matrix
and factor key even on fixed geometry.

```text
E_c⁺       = Proj(Σ_i g_i/baseGain_i · K_i)          separate RGB baseline
L_Q(x)     = ρ_Q(x) E_c⁺(x)                        reflected exitance
b_c        = P(L_Q)                                already reflected
A_Q B_c    = b_c,     A_Q = I − diag(ρ_Q) F
H_Q(x,j)   = (L_Q(x) + B_c[j] − b_c[j]) / π        radiance, patch-constant ρ_Q
H_U(x,o)   = directional first-arrival response     radiance, §3 and §6
```

For spectral-first replace `L_Q` consistently in both terms. The mean of `H_Q` is `B_c/π`.
For nonuniform response multiply the returning incident term by local reflectance and use a
consistent area-averaged operator or split where illumination correlates with reflectance.
At finite residual prefer the nonnegative return `ρ_Q F B_c` and report its difference from
`B_c−b_c`. A fine final gather can **replace** this return with the measured gather of `B_c`.
When evaluating a spatially varying emitter inside a patch replay actual hits or use integrated
basis rows. Never add both returns or the full `B_c` to the local term.

Extract a reflected-RHS entry in D1. Its existing `solve` multiplies incident `h0` by `rho`,
so passing `b_c` directly there would reflect twice. Keep the ordinary wrapper, independent
warm vectors, lossless-component checks per RHS, original residual certificate and withholding.
For `q<1` use `‖r‖∞/(1−q)` or D1's weighted certificate, check nonnegative totals, and reject
unsupported closed lossless components. No artificial damping. Reuse factors only for exact
operators and matching active systems. Keep ordinary closure `B₀/π` and its existing G3 exit
scale on the ordinary path alone. A fixed ordinary run must retain its bytes across a caustic
RHS update. Fix geometry, seeds, rows/order, sources, materials, settings, withheld mask,
representation and operator generation for this comparison. Gain edits that also change ordinary
sources require the ordinary update. A new partition requires physical-field comparison.

For adaptive exchange, refine actual patch geometry using subpatch flux centroid/spread,
material variation, nearby receiver separation, visibility gradients and independent secondary
error probes. Recast affected rows and reciprocal partners against all geometry, test cold
rebuild parity and make a new operator generation. Preserve `A_j F_jk=A_k F_kj`, substochastic
row bounds, escape and projection-mass accounting. Rebuild D2's connected aggregates and
Galerkin correction on that frozen matrix only. Check every accepted correction against the
true fine residual. Reuse D4 exact block elimination only with matching interior, coupling
and basis, distinct incident RHS per occurrence and full exterior feedback. Bypass reduced
cages for focused transport. Compare the same fine system with accelerators off. A coarse
projection conserves flux but loses spatial origin. Compare to converged uniform refinement,
never add a second coarse bounce.

### Reverse estimator

Keep the ordinary G3 estimator and random stream intact. Start a logically separate caustic
walk at the same actual camera sample, including the primary hit. It can share intersection
work while histories agree. It has its own sampler, throughput, termination and eligibility.
The reference algorithm, in eye order, is

```text
β = 1, allowQ = true, gap = false
for each valid hit after segment transmittance:
    if identity: continue
    if exchange-breaking straight sheet chosen: multiply T / branchMass, set exchange gap, continue
    if Q present and (allowQ or gap): add β H_Q
    if U present:                    add β H_U(outgoing)   // independent of allowQ
    choose one physical continuation term and direction, including diffuse when needed
    β *= f_term · |cos| / jointPDF   // masses for delta, radiance mode, RR compensated
    allowQ = (chosen term is S or U)
    gap = false
```

Reflection versus transmission on a sheet uses a single draw. S reflection reopens Q.
Respect medium transitions, fog extinction and suffix throughput. No ordinary closure,
emitter hit, environment, fog source, diffuse or specular NEE in this walk. Score **before**
continuation weight. A scored Q does not close the ordinary path or dictate the sampled lobe.
When walking across a retained Q run, only its eye-most vertex can supply that prefix.
A later U can still supply a different light-side prefix (`S U Q`), even while Q is disabled.
An intervening S or U, or an exchange break, makes a new Q prefix eligible. At mixed vertices
score each eligible term once and apply selection probabilities only to continuing paths.
Identity connector C preserves the incoming `allowQ`/`gap` state without scoring; an
exchange-breaking straight-sheet T sets `gap` and preserves `allowQ` (a unit transmission
admitted by the current exchange link does not create a gap); S and U reopen `allowQ`; Q scores
when `allowQ || gap` and then closes it; `gap` clears after a non-T vertex decision.
Bound extra traversal with unbiased roulette, separately labelled tail/work caps and measured
error. A terminal approximation is a labelled fallback. The full state-gated walk is the target.

Ordinary `seenDiffuse`, `causticPrefix`, `continuation`, `diffuseClosed`, NEE provenance,
delta flags, conditional PDFs, emitter exclusions, closure misses and stopping decisions
remain independent. Sampling a physical diffuse lobe resets the ordinary source-side prefix,
S sets it from `seenDiffuse` and T preserves it. Keep ordinary counters, including
`causticOmitted`, as diagnostics of the original exclusions. Report G4 coverage separately.
Where G3's closure approximation omits an ordinary suffix, keep it an identified ordinary
limitation. Never claim the caustic estimator repairs it.

### From histories to pixels

| Presentation owner | Required caustic contribution |
| --- | --- |
| Raster world surface | Evaluate local Q and its return once, via a dedicated term in the existing material/bank binding. Use the direct response only for raw irradiance with an exactly matching BRDF. Already reflected radiance bypasses a second material multiply. Keep G1's signed LTC correction and ordinary sky/bounce independent. Evaluate U from qualified directional data at the view or use a matched explicit query. |
| Settled raster suffix | A world lookup alone lacks some suffixes. At rest schedule bounded G4 receiver/view queries for the **remaining** paths even on diffuse pixels G3 never owns. If local Q/U is installed, suppress just that primary score in the query, still traverse the primary lobe. Alternatively replace that pixel's entire G4 component with the complete query, masking the world term there. Use world-space addresses or depth/side/coverage-matched samples. Never add a camera image over a differently covered foreground. |
| G3-owned pixel | Every jittered sample includes complete ordinary radiance and the caustic walk **including primary Q/U**. A sharp mixed metal, a ray behind a straight pane with `continuation=false`, or a diffuse jitter sample at a mixed silhouette can require the primary term. No raster bank survives full replacement. |
| Deferred, uncertain, moving or unsupported | Keep the current raster route and only valid world coverage. Advertise missing view suffixes. If the caustic input is absent, preserve the established G3-only fallback and its omissions. Never substitute a partly accumulated tile or infer completeness from a nonzero alpha. |

The target composite in scene-linear light is `premul(tileOrd+tileC,a) + (1−a)·rasterTotal`.
Premultiply exactly once before filtering, blend once, grade once. Test the actual renderer,
including fractional coverage after filtering, with the presenter enabled and disabled. If its
draw path would blend graded samples, use the existing linear World target before the shoulder
or restrict replacement to exact ownership until a linear resolve qualifies. The extra query is
a path component in the existing presenter, never a standalone post effect. Keep it out of
G2 secondary draws, captures, shadows, measurements, editor marks and calibrated inspection.
Define per-purpose pass masks for world terms too. A reflected world term seen via G2/LF3 or
transmission playback must be isolated or disabled when the explicit estimator owns those
suffixes. If isolation is impossible use complete matched replacement or label the approximation.
Avoid feeding the new term back into ordinary captures or the ordinary RHS.

## 6. Spectral and statistical contract

### Wavelength measure and publication

Pin G3's `380–780 nm` smooth partition b, CIE fit, primary transform and signed dual w.
Use `y=∫ȳ b/∫ȳ`, so `y·w=ȳ/∫ȳ` for the pinned quadrature, and preserve G3's Rec.709 row for
display and importance. Their respective values are
`(0.279445447,0.664464840,0.056089712)` and `(0.2126,0.7152,0.0722)`.
Use unrounded integrals for tests. Measure radiant power by integrating the **original nonnegative
spectrum** separately. An integrated power score times w (nm⁻¹) estimates working basis
coefficients, with the source's spectral scale. Store scale and physical unit per field.
For an RGB source `a` use a representative `b·a`. If total watts are specified normalize this
shape to the specified integral once. Track that scale when comparing the flat-white identity.
For a photometric source require an explicit observer/efficacy conversion or stay relative.
Colour coefficients alone do not establish an absolute power or illuminant.

A single random wavelength contributes `f(λ)/p(λ)` for the **whole** conditional spectral
integrand f. Compare uniform, equal-width and equal-importance strata with
`p ∝ source(λ) ‖w(λ)‖`, observer-weighted and pilot RMS/response-aware proposals, mixed with
a positive floor. For one coupled root covering all strata s with `m_s` conditional samples,

```text
X = Σ_s (1/m_s) Σ_l f(λ_sl)/p_s(λ_sl)      p_s integrates to one on stratum s
```

For a uniform interval this multiplies by its width. For K full-domain marginal draws use
their average. For one selected stratum divide by its selection probability. Unequal counts
across a global stratified run require a sum of stratum means with their own denominators,
never an unweighted pool. Prefer complete bundles so §2 applies directly. Include spatial,
directional and branch PDFs conditional on wavelength. Couple uniforms and geometry while
valid. Split when sampled directions, medium states, visibility, lobe selection or acceptance
diverge. Evaluate lane-specific source, Beer, Fresnel, IOR, TIR and survival even on shared
segments. Coupling samples neither creates independent roots nor authorizes a second white source.

For a coupled spectral product evaluate the common spectral model from emission, even on
lanes that never meet a dispersive solid. Keep one versioned mode per product. RGB-only
transport is the nondispersive control. A model change invalidates incompatible history.
For a dispersive suffix, multiplying two independently integrated RGB spectra is an approximation.
Compare against a common-wavelength oracle. For example, use shared quadrature nodes with per-node
conditional incident and eye estimates from independent random streams, multiply at the **same**
node, apply integration weight and dual once. If the eye selects node j with probability p, include
`Δλ_j/p` once. If sampling a node in both directions, condition one estimator on the other or
account for both probabilities. Measure quadrature convergence and cost. Never feed an already
integrated score through `Band.add` as another monochromatic sample. Preserve the ordinary RGB
solver. Test a bounded per-node multi-bounce solve on small coloured-feedback scenes, with
joint-direction references and spectral convergence. Promotion to an incumbent replacement
would require separate authorization.

A positive physical spectrum can produce negative dual coordinates. Keep linear source sums,
replicate data, signed corrections and references unclamped. For a positive unit-sum row r,
`Y=r·v` and `m=min(v)`, leave in-gamut values unchanged. For `m<0, Y>0` use
`Proj_r(v)=Y(v−m1)/(Y−m)`. This preserves r and bounds each component by `Y/r_k`.
Exact black maps to zero. For zero Y with nonzero chroma the only nonnegative Y-preserving
answer is black, flag the loss. Reject non-finite inputs and diagnose negative Y against
precision, noise and the direct photometric integral. A negative target has no feasible
nonnegative equivalent. Withhold or use a separately qualified metric with an explicit label.
Never silently clamp a signed difference. Protect physical measurements even when the display
uses another metric. Recompute from unprojected sums on **each complete publication**. The
nonlinear result has finite-sample bias. Do not sum projected passes, sources or replicates.

Compare these axes factorially on the same scores and coverage.

- Separate RGB baseline `ρ · Proj₇₀₉(E_c)` versus physical-Y projection. For U compare
  direction-resolved RGB response with projection of the integrated outgoing response.
- Spectral first response `Proj_r(∫ρ(λ)w(λ)dμ)` or its directional analogue in §3. Measure
  resampling, spectral representation, angular compression, material multiplication,
  projection and subsequent RGB propagation error separately.
- Joint incident `Proj_r(H₀+E_c)` versus `Proj_r(H₀)+Proj_r(E_c)`, and the corresponding
  joint **reflected** comparison for spectral-first. Match units, support and response stage.
  For a common operator solve the total and matched ordinary baseline. Use
  `δL=L_total−L_ord`, `δb=PδL`, `δB=B_total−B_ord` and
  `δH=(δL+δB−δb)/π`. A different operator, ordinary RHS or local lookup invalidates this
  subtraction. A signed difference is a diagnostic or an atomic replacement of a matched
  ordinary-plus-caustic contribution. It cannot be scored as an autonomous photon class
  on extra camera suffixes. A joint candidate must prove that the matching ordinary term
  is present and removed once for every use, and demonstrate nonnegative **local and final**
  totals. Otherwise retain separate scoring, including for U.

Require nonnegative published physical powers, solve inputs and totals, and display radiance.
Check finite range after exponent decode, interpolation, response and composition. Signed
internal fields, tagged differences and ordinary G1 corrections remain available to the Lab.
An unsupported material, negative total or unmatched owner blocks the affected publication.
No change to incumbent G3's projection, spectral switch or ordinary colour contract.

### Randomization, guiding and inference

- Name independent seeds by recipe, role (discovery, split A/B, training, validation,
  estimation, external qualification), design epoch, replicate and source. Use independent
  Owen scrambles or independent PRNG streams by design. Disjoint indices, dimensions,
  consecutive chunks and children of **one** scramble do not prove independence.
  Preserve ordinals
  across restarts, queue sorting and chunks. Freeze a dimension map for source position,
  direction, wavelength, proposal choice and per-event bounce, lobe, Fresnel, roulette,
  split branch and fallback dimensions. For example reserve dimensions 0–7 for launch and
  `8+8b…15+8b` for bounce b (proposal, direction pair, label, Fresnel, roulette,
  split and spare). Tag variable rejection loops and child streams separately, without
  wrapping exhausted dimensions. Skip unused coordinates without shifting later ones.
  Compare nested power-of-two prefixes to IID and deliberately misaligned controls.
- Pilot and training data cannot enter a reported independent measurement. Freeze all fitted
  tables, adaptive choices, allocation and stopping targets before the measured block.
  Cross-fitting requires explicit covariance analysis. A common frozen pilot yields
  conditional intervals only. Independently rerun the whole adaptive pipeline for qualification.
  Paired comparisons can share uniforms within each pair, never across replicate pairs.
- Compare geometry-guided emission toward projected solid/reflector bounds and clipped portal
  areas with learned directional proposals at launch and rough events. Normalize on the
  actual measure, include target choice and **all** overlapping preimages, use
  `p_ω=p_A d²/|n_t·(−d)|` for target areas. Project onto the aperture plane for distant beams.
  Handle backfaces, zero support and singular masses separately. Trace real V1 visibility.
  Use `q=ε p_base+(1−ε)Σ_j α_j q_j` with `ε≥1/4` initially. This bounds `p_base/q≤4`,
  not total path weight. Retain rare-path exploration and test occluded or newly open bins.
  Fit normalized spatial/directional histograms or trees from independent weighted pilots,
  smooth and floor them, then freeze and measure rebuild, storage and tail risk.
- For disjoint strata minimize `Σ_i v_i/N_i` at cost `Σ_i c_i N_i` with
  `N_i ∝ √(v_i/c_i)` using pilot variance of the weighted target including gains and
  regional objectives. Reserve minima, account for rounding, sparse sources, split costs
  and both broad and sharp regimes. Overlapping targets are mixture components, not additive
  sources. Compare fixed, flux and variance-balanced budgets. Compare bounded K-way splitting
  on broad rough interfaces with one continuation. Average K conditional samples once, cap
  total active descendants and ancestry, preserve prefix correlation. Measure conditional
  variance reduction against upstream variance, roughness and extra cost. Smooth/delta controls
  stay unsplit. Do not drop overflowing children. For conditionally independent children
  with prefix variance V₀, expected within-prefix variance V₁ and costs c₀ and c₁, compare
  `(V₀+V₁/K)(c₀+K c₁)` near `K=√(V₁ c₀/(V₀ c₁))` and at both legal limits. Use unsplit
  when no conditional saving is supported. Measure actual bundle covariance when sharing
  randomness invalidates the independent-child model.
- IID raw root sums `S₁=Σ X, S₂=Σ XXᵀ` include zero roots. For `N>1` the covariance of the
  **mean** is `(N S₂−S₁S₁ᵀ)/(N²(N−1))`. Sum all events, split children and wavelengths
  per root before forming products. Unknown variance at N<2 or no rare-path evidence is
  not certainty. Report occupancy, tails and `(Σw)²/Σw²` on nonnegative root weights as
  a diagnostic, never as independent sample count.
- For randomized QMC or correlated adaptation retain independent replicate fields through
  smoothing, restriction, gain, solve and camera sampling. Use equal counts per replicate
  within a source, Welford covariance on replicate estimates and divide by replicate count
  for the mean. Preserve inter-cell, angular, wavelength, channel and shared-source covariance
  via joint replicate projections, replay or sufficient cross-products. For gain matrix G
  covariance becomes `GΣGᵀ`. Report `rᵀΣr`, component z-scores with standard errors and
  separate dark/zero cases. For nonlinear publication compare independent full-budget
  **published totals** across runs. Do not use the variance of projected small sub-batches
  as the uncertainty of the pooled answer.

## 7. Integration, invalidation and bounded residency

### Worker and presentation lifecycle

Use the existing bounded scene worker (`optics/scene-host.ts`, client and `scene.worker.ts`)
with a `photons` product recipe and cancellation by token ID. Extend the single installation barrier.
Coordinate with [I1/I2](./instrument.md) through install, request, cancel and release semantics.
No worker-visible scene graph. A token binds snapshot, dependency signature, purpose, producer
and encoding version, seed range, pass/quality, ownership mask, operation generation and leases.
Include field/solution generation on every closure consumer. Neither an equal epoch nor a
non-null replacement closure alone protects a mid-tile update.

1. An accepted edit detaches incompatible world terms and hides dependent tiles **before the
   next draw**. Revoke old tokens, interrupt jobs before install, then await the current V1
   acknowledgement. Keep only current raster direct and independently valid fallbacks.
2. Reserve bytes before dispatch. Prioritize input, install, visibility and a complete ordinary
   coarse result. Alternate bounded photon work with D1 and resting G3, ageing waiting jobs
   with a remote quota. Start with 32–256 ray operations per slice and an elapsed-time check,
   measure the longest unsplittable unit and throttle on presentation delay. Yield even during
   refinement, solve, page packing and upload. Compare compact slots with sorted queues.
   One active tracing worker initially, at most one optical GPU group in flight per Canvas.
3. Commit full deterministic root ranges only. Carry active stacks across yields or discard
   incomplete ranges and replay from their start. Check after every yield, before mutation,
   before posting, on receipt and immediately before install. Track cancelled work. Publish
   a complete all-coarse generation first, then compatible pages with matched neighbours.
   An estimator checkpoint need not run a global solve. A visible pass always binds the
   matching RHS, local response, return, labels and coverage atomically.
4. Pin one immutable field generation while G3 accumulates a tile. Coalesce improvements.
   At a generation switch retire the old tile or swap a matching pair, reset affected camera
   sums and refresh the Stage scheduling key including `endedFor`. Avoid endless tile
   restarts by reserving a finite tile interval between field promotions. Never mix samples
   from different fields. Renderers receive fresh transfer buffers, never live engine arrays.
5. Hidden state suspends work. Cancel, failure, replacement and loss release scratch and
   leases once, reject late callbacks including ABA and revoked tokens, and drain submissions.
   Preserve only revalidated immutable CPU data on renderer replacement. Restart a crashed
   worker once from the accepted manifest, consuming the retry atomically, rotating attempt
   identity and rejecting obsolete completions; then fall back until a changed key or explicit
   retry. No idle polling. Bind Stage and detached Preview independently on verified WebGPU.
   Report capable, provisional, withheld, capped and unsupported coverage per term.

### Resident generation and publication (WS3)

The scene host owns the caustic generation store; main owns only descriptors and references.

- Installing a published caustic outcome creates one worker-resident generation under the
  accepted epoch and returns a structured-cloneable descriptor (generation ID, epoch key, patch
  digest, resident byte estimate, readback summary, reflectance, provider availability). The
  field, receiver mesh and bindings stay in the worker.
- A publication's `trace` is a plain generation-ID reference (`g4-caustic-trace-reference/v1`).
  Each tile trace job carries that reference; the trace host resolves it in the worker before
  composition. No field or mesh bytes cross main per tile. Inline trace input remains supported
  for witnesses and comparison.
- Generation lifetime is explicit: release on the next caustic job start, on a committed worker
  snapshot, on controller supersession/cancellation/disposal, on a refused/cancelled completed
  delivery, and on worker disposal. Generation IDs include a per-store attempt token so a stale
  reference cannot match a restarted worker's fresh generation on the same epoch (ABA). Release
  drops the entry, invalidates cached providers and runtimes, and the client/binding releases the
  shared capacity charge. Epoch and identity are checked at install and resolve; an obsolete
  reference fails closed to the no-G4 baseline with explicit labels and cannot publish light.
  Resolved resident liveness is re-checked across cooperative yields and pass boundaries: a
  release mid-tile aborts the trace instead of mixing post-release fallback samples into a later
  pass. Worker realm/snapshot loss invalidates the controller's current generation on the next
  read, releases the binding capacity lease and starts on-demand regeneration; repeated reads
  while a bounded worker stays passive/unavailable do not start a job per frame. `binding.current()`
  re-checks installed liveness before the next reconciliation. Controller telemetry separates
  logical invalidation from worker acknowledgement and retries unacknowledged release IDs on
  controller reads once the transport is ready.
- Publication builds are memoized by request, generation, view and presentation identity
  (including `identity.spectralFirst`), and memo reuse re-checks generation liveness first. The
  memo key is a non-stringifying digest over the presentation identity and resident
  descriptor/readback/reflectance fields read by the builder (inline witness candidates are keyed
  by object identity plus summary fields), so in-place mutations invalidate exactly without
  per-frame `JSON.stringify` allocations; `publish(null)` clears the memo. The resident publication
  is charged to the shared capacity ledger at the descriptor residency size. Transport shading is
  memoized by roots revision, all shading-input material revisions, D1 serial and reflectance,
  shared by the controller and G3 stage; material and D1 edits invalidate by key change, with
  reusable lookup maps and a per-material digest on hits.
- Transfer telemetry records per-producer binary page bytes in production and additionally
  DEV-only JSON-schema byte counts so descriptor/reference transfers are visible. The transfer
  rule remains: renderers receive fresh transfer buffers, never live engine arrays; resident
  generations are referenced, not copied per tile.

### Semantic demand and independent refinement

**Separate physical participation, achieved accuracy and residency.** Keep the accepted World
queryable at full optical fidelity. Retain complete coarse illumination and let individual
supports mature at different rates. Reserve device space for detail by its measured value.
A distant surface can be a required blocker, a precise specular interface, a contributor to
diffuse return and a low-priority receiver at the same time. Distance alone answers none of
those questions. These are derived indices and decisions on the existing optical scene,
outside F2. Keep the four [partitions](#4-adaptive-conservative-reconstruction) distinct.

#### From a reading to the work it depends on

1. **Address the reading.** Use stable covered chart fragments, D1 patches and fixed WS6
   objectives. Prioritize visible footprints including disocclusions and surfaces read through
   reflections or transmission, accepted edits at both positions, and protected lit, dark,
   seam and peak controls. Also serve off-camera and full-World objectives. Stage and Preview
   provide device-local requests using Camera-core projections. A route can hint at later demand
   through already evaluated views. No new navigation graph or camera-dependent World keys.
2. **Index possible connections before the first hit.** Extend the C1 directory with sparse
   forward and reverse ranges. Map construction pieces, occurrence, side, material lobes,
   emitter and medium to covered support and spatial bounds. Link support to reconstruction
   neighbours, patch overlaps, reciprocal rows, source strata, C2 path prefixes and consumers.
   Use stable handles across reordering. Keep spatial work areas independent of Rooms.
   Group sources and casters by bounds so a query can visit promising groups first.
   Keep the rest in the search or general sampler. Avoid a dense source × caster × page
   table and a scan of every retained edge on each request.
3. **Meet forward and reverse searches.** From emitters and redirecting surfaces propagate
   possible positions and directions. From receivers search back through apertures, exchange
   rows and optical interfaces. Intersect constraints on the **same ray** over each straight
   span, then apply the actual scattering law at the next event. Reuse C2's clipping and
   competing densities. Record the source, ordered faces, side, medium, wavelength regime,
   support, proof or uncertainty, and affected input ranges. A hit list alone misses paths
   born on an edit. Retain failed tests, empty spans and conservative bundle envelopes too.
4. **Cover paths the index misses.** Evaluated Layout [Openings](../../../apps/editor/src/lib/render/layout-apertures.ts),
   Space boundaries, repeated Forms and [D3](./transport.md#d3--portal-sampling-and-correlated-differences)
   histograms seed candidates. An Opening may be occupied by glass or blocked. Virtual edges,
   open stairs, exterior routes, missing or tilted aperture metadata, imported meshes and gaps
   can bypass those candidates. Query V1 against all accepted geometry. Cull only the precise
   family whose emptiness is proved, including tolerances. A blocked direct segment says
   nothing about a redirected path. Unknowns retain full support and explicit uncertainty.

**Dispatch by consequence.** Within I1 reserve first-valid work, existing fairness and a positive
remote share with ageing. Then rank whole eligible tasks by estimated reduction in the largest
demanded error relative to its own target per incremental service time, subject to I2 admission.
Handle zero targets as explicit obligations without division. Use spare measured headroom to
admit additional ready batches and detail, backing off on frame, queue or memory pressure.
Use current geometry, independent pilots, measured costs and conservative bounds. Include
discovery, dependent closure, uploads and presentation. Protect dark endpoints, small bright
sources and unexplored strata even when expected benefit is tiny. Break ties by stable ID,
coalesce repeated demands and use hysteresis under pressure. Batch ready tasks by locality
within those constraints. An importance score can change order. It cannot establish zero,
change an estimator or certify a result.

#### Hierarchical diffuse exchange

Keep the [D1 equations](#retained-scalar-solution) for ordinary and Q return on their respective
operators. U stays explicit. Start with the current physical patch scale. Represent broad light
by covered area averages and exact accumulated extensive inputs, preserving each sharp local
term. For a region keep its internal rows, incoming and outgoing cross-region links, loss and
per-source right sides. A boundary consists of **every exchange link crossing the partition**,
including exterior links. Aggregate patch areas and directed blocks from actual links.
Preserve reciprocal exchange areas before albedo, escape, attenuation and internal feedback.
An Opening has no emitted power. Averaging portal colours and injecting them again would lose
angular correlation and duplicate paths.

Reuse proved independent components verbatim. Inside a connected component, first try sparse
updates from the previous solution and propagate changes in both directions as required by
pairing, balance and return. Reuse unchanged row certificates only if all their inputs, including
incoming values or enclosing intervals, still match. Renew affected bounds through reverse
links and reduce them over the **whole** operator. A change to balance can reach the whole
component. Keep the conventional solve available. [D2](./transport.md#d2--architectural-multigrid-as-a-guarded-acceleration)
can propose a correction via area-weighted restriction and constant prolongation on verified
links. Test it on the original rows. A new physical patch split still needs new observations,
balance and operator generation. No coarse correction can restore a missing ray.

**When can local detail advance alone?** Compare the actual projected right sides after
reconstruction, including every affected overlap and halo. With the same K, masks, basis and
identical `P(ρE_c)` for every required source, lane and replicate, the certified Q solution
still applies. Replace the sharper local term and refresh affected suffixes. For example, on
one uniform patch with ρ = ½, changing equal-area half densities from (1,1) to (2,0) preserves
the reflected mean ½. Across two patches it changes their right sides from (½,½) to (1,0).
Even within one footprint, reflectances (¼,¾) change the reflected mean from ½ to ¼.
Preserving total incident power alone fails both controls. Propagate a changed right side
before promotion. Check ordinary and directional consumers independently.

**When is remote detail immaterial?** For one frozen nonnegative K with the existing contraction
proof and candidate x, enclose the absolute defect of the intended system componentwise.

```text
d ≥ |b + Kx − x|                         include numerical and input allowances
u ≥ 0,   u ≥ d + K u                     checked with outward rounding
|B − x| ≤ u,   |cᵀ(B − x)| ≤ |c|ᵀu       for a fixed linear reading cᵀB
```

The inverse of `I − K` is the nonnegative sum of powers of K. Apply it to the defect bounds.
With approximate inputs include `|Δb| + |ΔK| |x|` in d and enclose the action of the true K
on u as well. Use the existing weighted bound to start. A candidate regional test uses
positive weights w and blocks I,J. Bound `D_I ≥ max(i∈I) d_i/w_i` and
`H_IJ ≥ max(i∈I) Σ(j∈J) K_ij w_j/w_i`. Then `v ≥ D + H v`, `v ≥ 0` gives
`u_i = w_i v_I` by substitution. This covers the worst member of each block.
The separate maxima can be too loose even for a contracting K. Split, tighten per patch or
run the full solve. Charge construction and refresh of the bounds. A missing block needs a
valid enclosure or actual evaluation.

For a few readings, `(I − K)ᵀ z = c` gives exact defect sensitivity `zᵀ(b + Kx − x)`.
Include area in c for integrated quantities. For density inner products use the
[weighted adjoint](./g4-synthesis.md#connection-to-a-house-of-impressions). Approximate reverse
weights rank work only. Prefer the existing forward responses for many readings and few sources.
Neither approach relaxes global or local D1 tolerances. A solve certificate covers its discrete
inputs. Keep separate allowances for geometry, transport support, discretization, sampling,
projection and nonlinear outputs under [WS6](./ws6-statistics.md). A coarse residual cannot
certify finer physics, an unseen focus or a clipped pixel.

**Counterexample to a fixed radius.** Take 100 equal-area patches in a chain, zero outside,
`K(i,i±1) = q/2`, all other entries zero. Set x to zero and b to one on patches 12–100,
zero elsewhere. The first 11 powers starting at identity contribute nothing at patch 1.
The tail is at most `q¹¹/(1−q)`, below 0.000977 at q = 0.5 and below 89.54 at q = 0.99.
Solving `B_i = b_i + q(B_{i−1}+B_{i+1})/2` by rational tridiagonal elimination gives
0.0000007484 and 2.7760 respectively at patch 1. Add a unit redirected arrival to b₁ in
the first case and it becomes 1.0718. This is a discrete algebra check. The length of
a diffuse chain gives no bound on a specular shortcut or on browser work.

#### Focused transport and publication

**Refine the path and its destination separately.** For a mirror throwing light across several
galleries, admit the source, mirror law, intervening geometry and receiving footprint at the
accuracy demanded by that path. Retain the coarse light of unrelated receivers beside the
mirror. Unfold a delta reflector where justified. For polished GGX the ideal image guides
discovery only. Resolve rough tails, mixed events, dispersion, sides, folds and alternative
orders through the [C2 partition](./g4-synthesis.md#one-estimator). Keep eye reflections,
focused first arrivals, ordinary light and returned light under their existing owners.
An aimed task may score outside the requested page. Route every such score normally.

**Use one committed draw set.** Freeze the World design, physical objectives, independent pilot
choices, proposal laws, R8 counts and balanced milestones independently of the view and
estimation draws. Reorder eligible tasks within that design. Never let the fastest-finishing
roots, a bright estimate or the current viewport select the published sample population.
Advance the committed root population only at frozen balanced milestones. Within a milestone
refine different supports at fixed counts. When counts advance, update *all* affected supports,
even zero-hit pages whose normalization changed. Preserve overlapping guide
densities and the general floor. Replay changed densities or use the predeclared compatible
mixture blocks. A change to the enclosing sky aperture, D3 proposal or source-wide count can
invalidate distant work even if no new ray hit it.

**Track readiness per support and term in the same directory.** Bind physical input and operator
versions, committed ranges, parent or replacement coverage, achieved scale, error evidence,
unresolved reasons and dependencies. Track residency and reader leases separately. Keep the
first complete balanced coarse generation over all required sources and supports. Before it
exists use the current valid fallback. After it, promote disjoint refinements independently
only with their complete dependency closure. Rebin or replay history, replace the parent once,
close seam and reconstruction neighbours, update restrictions, certify global returns and
atomically bind matching ordinary, Q/U, suffix masks and coverage. Coalesce promotions so view
tiles finish. Promote coupled changes together or retain the last compatible generation.
A new directory may reference immutable unchanged pages. Never splice stale results, expose
partial iterates or infer physical zero from absence.

Motion and rest may reorder already authorized work and page in existing results. They create
no World draws, exchange, new design or physical invalidation. An evicted result without a
compatible finer read reveals its valid parent. Regeneration requiring transport belongs to
the World job, never a camera miss. Under pressure reduce optional residency and concurrency
first. A cheaper calibrated design requires an explicit labelled boundary. If even the complete
base cannot fit, report the shortfall and withhold safely. At rest drain the full frozen plan.
Distinguish refining coverage, terminal `limited` and withheld terms. Local readiness never
advances the World completion marker or confers qualification.

### Change classes

Each change class yields one explicit decision per artifact: **reuse-unconditional**,
**reuse-conditional** (only with a verified `DependencyProof` matching change, artifact,
dependency, edit identity and the current artifact key), **invalidate**, or **delegate** to the
incumbent
ordinary render, shadow or transport owner. G4 isolation never prevents an ordinary owner from
performing its own required invalidation. Material changes (roughness, IOR, absorption and
lobe composition) make accumulated incident fields and remote receivers or earlier misses
conditional or invalidated; unchanged receiver coverage never proves field validity. Missing,
stale, unverified or unknown dependency proofs default to withholding, never reuse.

| Change | Reuse boundary |
| --- | --- |
| Camera motion, projection, viewport | Drop affected tiles/history and invalidate cached directional U radiance while preserving incident evidence. Consume valid world light without launching new world sampling, exchange or view accumulation during motion. Exposure and grading never enter physical keys. |
| Gain only | Reuse raw source channels and frozen PDFs with `g'/baseGain` (unit basis 1). Positive→zero hides data. Zero→positive re-enables a retained channel, otherwise emit a fresh stratum. A zero-light edit that removes an emitter surface, changes sky or sampling support is not gain only. Recompute statistics, projections, RHS, ordinary dependencies and tiles. |
| Final response only | Re-evaluate only with sufficient moments and a proof that coverage, frame, earlier S transport, other paths through that material and source proposals remain valid. Otherwise replay/retrace. Any change of exchange response requires global closure. |
| Source shape, spectrum, position, direction, profile | Retrace the affected source(s), also other channels if emitter geometry, shadowing, global band recipe or medium changed. Invalidate any guide/table based on obsolete data. |
| Geometry, roughness, IOR, Beer, coverage, pins, material lobe, weather, fog | Broad invalidation including earlier misses and hidden channels unless complete dependency proofs permit selective reuse. Retest remote effects, basis, V1 install and ordinary operator. Unknown dependencies rebuild. |
| Refinement or storage pressure | Refine only with §4 history rules. A different exchange partition invalidates the corresponding operator, factors, gather and solution. Conditional preservation needs a verified edit-scoped proof; pending publications whose inputs are invalidated are invalidated, not promoted. Eviction only removes unleased reproducible detail. Lost channels lose exact gain reuse and trigger replay. |
| Gesture, Escape, Save, Undo/Redo, asset arrival, new project | Keep preview tokens separate. Restore compatible accepted leases on cancel. Revalidate dependencies with fresh acceptance and operation tokens even when bytes recur. No persisted derived data. A Save with unchanged inputs needs no physical rebuild. |

### Lifecycle dependency proofs and reuse (WS4a)

A retained optical product is reusable only with a verified proof bound to its dependency key.
The proof contract is `g4-lifecycle-dependencies/v1` (`lifecycle-dependencies.ts`): each
`DependencyProof` carries the artifact, prior key, current key, matched/changed fields, outcome
and reason. Missing, malformed, unverified or mismatched proofs invalidate; presentation-only
changes never invalidate a physical product.

- **Physical caustic product:** accepted epoch, optical capture dependency, explicit execution
  route (`d1-coupled` or `studio-no-d1`), settled source key (sky/time, fog/weather, punctual
  lights and gains) and shading table key. Camera, view, surface, grading, D1 scheduling serial
  and D1 settle state are presentation/scheduling only. A D1 transition withholds presentation
  and stops obsolete in-flight work but retains the verified product; the same key returns by
  proof with no worker request, while a changed physical key invalidates before recomputation.
    Capture loss clears the retained product (no ABA resurrection). Settled refusals
  (`absent`/`withheld`/`failed`) store their physical dependency snapshot and bound proof; a
  verified reuse rewrites the proof as reusable with no changes, and a failed check clears the
  refusal. The stage calls the controller on a D1 transition while publishing `null`, so the
  controller cancels obsolete work and observes the transition while presentation stays
  fail-closed.
- **Receiver geometry:** accepted epoch, deterministic 64-bit occurrence digest (paths, mesh
  revisions, world matrices, parity, material IDs, unqualified markers; not cryptographic) and
  receiver build budget. One bounded entry per optical scene is replaced and released when the
  geometry key changes; a mismatched entry is released at lookup before a rebuild is attempted,
  including on refusal. It is not a solver, scheduler or capacity authority.
- **Explicit studio/no-D1 route:** `sky === null` or the `studio` preset with punctual lights
  uses shared non-geographic sources in G3 and G4 whose key includes `fog=...`; a fog-only edit
  therefore invalidates the retained caustic product. The readback carries an `explicit-no-d1`
  certificate, `studio-no-d1`/`explicit-diffuse-route` labels, zero ordinary terms, first-response
  caustic Q only and zero bounce. Composition keeps `no-d1`, `closure-miss` and
  `qualified: false`; generic missing D1 falls back to ordinary radiance. A studio-route
  supersession, rejection or worker crash waits for a key change or capture re-acceptance
  (no hot retry); scheduling policy remains WS5.
- **Presentation and scheduling:** camera rest, view changes and the G3 `endedFor` scheduling
  record never create a physical dependency. `endedFor` clears on view change and invalid-shown
  hide so a returned pose schedules and settles a new final pass.

### Capacity admission

The [Hall trials](./instrument.md#i2--bounded-residency-prepared-reading-and-grand-hall-acceptance)
meter **all incremental optical** worker/CPU data against 128 MiB and optical GPU data against
64 MiB. Treat these as ceilings for this plan, reduce to available headroom, and report existing
draw resources in total peak. Never reserve either full allowance for G4. Charge coexisting V1
geometry, BVH build and coverage, D1/D2/D3 rows, old state and factors, G2 targets as applicable,
G3 sums, lights, staged textures and pending transfers. Distinguish CPU, GPU, transferred
ownership and duplicate copies, allocator overhead, driver padding and device headroom. Compute
the maximum of simultaneous live allocations over actual phases. A missing term is unmeasured.
Simultaneous admission combines overlapping plans rather than trusting per-plan headroom:
plans share headroom owner, reservation and ordered phase timelines; every phase lists all
live entries explicitly. Shared allocations dedupe once per frame only when physical identity
matches: domain + sharedKey + generationKey with consistent bytes, category, generation state
and live flag; a duplicate physical identity inside one plan is refused, and distinct resident
generations are charged independently even when they share a logical key. Independent
allocations sum per plan occurrence; transfer entries require their source live in the same
phase and both overlapping generations count; retained-but-live generations count and are
reported as a subset breakdown. Every listed live entry is charged regardless of `phase.active`,
and ordered phase lists are compared structurally including length, so idle retained bytes cannot
hide from the peak. Refusal reports the phase/domain/category/offending entry/plan. For 6b and later apply [P2 and the measured budget](./g4-stage-6b.md#54-capacity-selection-protocol). The earlier admission
contract enforces the 128 MiB CPU and 64 MiB GPU policy ceilings and is not a competing
production allocation authority. Bounded 2c/3c feasibility manifests distribute explicit
measurements for first useful illumination, accepted-edit recovery, settling and concurrent
D1/G3 contention across the experiments; every experiment declares at least one measurement
and their union covers all four kinds, each with start/end markers and a cap key; their
`correctnessGate` is false and they are not scheduled CI or performance gates.

```text
N = Σ_i Σ_r N_ir
scores = Σ_{i,r,n,lane,branch} number of scored hits on that history
logBytes = Σ retainedEventBytes + offsets + root/group/proposal metadata
rawBytes = Σ_{occupied i,r,C} strides(moment vector + compensation + index)
statsBytes = Σ retained observation groups (means + cross-products + counts)
queueBytes = max live paths × stride(stack, lanes, dimensions, ancestry, pending scores)
graphBytes = vertices + clipped geometry + face links + overlap CSR + hierarchy + factors
peak(t) = incumbent(t) + live field(s) + logs + stats + queues + graph + pilots/guides
        + solve/reconstruction scratch + rollback + publication + transfer/upload + slack
```

Count shared prefixes once and descendants at their actual multiplicity. For a worst-case
reservation, cap complete path-tree nodes per root, lanes, scores per history, indices and
simultaneously staged roots. Check products before allocation. Include topology swaps,
preconditioners, atlas gutters/mips, old and new pages, JS metadata, detached Preview and
cancellation before reclamation. A d-vector Welford group needs d means, d(d+1)/2 covariance
entries and a count. Retaining replicate vectors can be cheaper than full covariance. For
qualifying long jobs, stream independent runs into a bounded joint reduction. Preserve the
replicates required for later outputs or mark those statistics as requiring replay.

Use the [capacity examples](./g4-adjudications.md#capacity-counterexample) as admission tests,
then replace assumptions with measured allocations. Under pressure batch sources and replay
their original recipes, stream moment blocks, cap split fan-out **before sampling**, reduce
optional fine pages, or restart an explicitly cheaper complete recipe. Preserve required
support, independent streams and source identity. Never silently merge relightable channels,
truncate a selected child or evict an old score at fixed N. Stop and report unmet accuracy
when a cap binds. If a complete generation cannot fit, roll back and show a valid compatible
parent or ordinary fallback.

Use logical surface-page keys, parent coverage and slot generations with same-chart gutters.
Pin visible and in-flight pages, reserve remote work and evict recomputable detail by age.
Keep at most one prior snapshot. A prepared-reader experiment passes only immutable relative
pages with source, model, unit/exponent, build, basis, coverage, count, error, bounds, byte
order and integrity checks before allocation. Refuse stale or oversized derivatives. Exercise
I2 eviction, reload and identical pinned live/prepared readings without adding a release reader.

### Shared capacity, cooperative scheduling and floor policy (Stage 6b WS5)

The single per-Canvas `OpticalCapacity` pool enforces four residency classes (`pinned-structural`,
`committed-optical`, `reproducible-cache`, `job-scratch`) under CPU, GPU and unified UMA caps
(`used.gpu + used.cpu <= unified`), synchronized into the scene worker via `CausticCapacitySync`
and mirrored on main. Phase-timeline admission (`admitTimeline`) reserves before dispatch, dry-runs
cost-aware GreedyDual-Size cache eviction before mutating state and emits structured
`CapacityRefusal` records on shortfall. `OPTICAL_FLOOR_POLICY` (`status: 'provisional-pre-measurement'`,
Path B) is verified on the base Apple M2 MacBook (`Mac14,2`, 16 GiB, WebGPU-exclusive per owner
directive; full §5.4 64 MiB knee sweep awaits WS1 dielectric qualification closeout and
WS6-correct adaptive focus leaves — see [`docs/qa/g4-stage-6b/ws5/README.md`](../../qa/g4-stage-6b/ws5/README.md)):

- Verified provisional floor operating point: **320 MiB CPU / 96 MiB GPU / 384 MiB unified**
  (`B_min = 306.8 MiB`, `B_max = 1,200 MiB` at whole-tree `α = 7.04`, `m = 0.25`; historical
  128/64 MiB falls below `B_min`).
- Sub-floor downward-only guard (`navigator.deviceMemory < 8`): 128 MiB CPU / 64 MiB GPU / 160 MiB
  unified. Higher tiers remain `unqualified`.
- Cooperative slicing: reusable unref'd `MessageChannel` yield (`yieldCooperative`, in-worker
  p50 = `0.0 ms` vs `setTimeout(0)` `5.0 ms`) with `SliceClock` (`8 ms` default / `3 ms` producer
  preferred slice, `16 ms` soft watchdog) across receiver geometry, mesh construction, finite-volume graph
  construction, adaptive bandwidth planning, raw receiver reads, preallocated `Float64Array`
  Neumann PCG, RHS product integration, O(touched) delta staging with cached `compactRootDigest`,
  and D1 sweeps.
- Cancellation mechanism: `message-channel-abort` (worker-reported WebGPU request-to-exit cancel
  p95 = `15.4 ms ≤ 50 ms` over 30 trials, main-thread poll upper bound `72.5 ms`; the earlier
  `5.4 ms` main-thread figure is withdrawn; no `SharedArrayBuffer` or COOP/COEP headers required).
- Worker slice policy ([Stage 6b §5.3](./g4-stage-6b.md#53-responsiveness-and-continuity-targets)):
  8 ms preferred, 16 ms soft watchdog (diagnostic only), 32 ms hard watchdog (zero breaches in
  qualification). It covers dedicated workers and does not permit equivalent main-thread blocking.
  The M2 floor accepts 30 FPS and aims for 60 FPS.
- Watchdog status: **met by WS6-correct on the acceptance scene (2026-12-22)**, pending WS7 on the
  integrated tree ([record](../../qa/g4-stage-6b/ws6-correct/README.md#browser-qualification-2026-12-22)).
  Before that, WS5 did not meet its original 16 ms gate on settled 32,768-root
  refinement, mostly from coarse `raw-field` units, and its longest units (33.5–101.6 ms) also
  exceed 32 ms. WS5 is accepted under a scoped exception; WS6-correct owns the correction and WS7
  the integrated verification.
- World light during a caustic update (WS6-correct, 2026-12-22): ordinary G3 does
  not trace. The full `[1, 4, 16, 64]` schedule runs once when the update ends. A trace job does
  not yield the worker inside a pass, so any trace delayed the next milestone and was then
  replaced by it. Navigation light shows first light and every milestone meanwhile.
- Coordinator scheduling: rank 5 split into 5a (`refined`, `first-valid`) and 5b (`settled`,
  `refinement`); same-epoch `trace-g3` `settled` deferral behind `caustic-g4` `first-valid`; 2:1
  weighted round-robin (`G3 : G4`) including equal-rank resume fairness; resumable rank-5 quanta
  (max 1 `suspendedHeavy`, O(1) cancel with slot-count underflow guard and wakeup timers);
  floored ageing (`4.5` / `5.75`); 150 ms single-shot navigation cooldown; sustained presentation
  latency watchdog wired to controller withholding; worker-crash degradation step-down (L0–L6);
  4 MiB upload batch pacing (`POLICY_OPTICAL_UPLOAD_BYTES`).
- Progressive & atomic delivery: 2-stage progressive delivery (`12.5%` first-valid → `100%` settled
  refinement, `refining` label) and dual-slot `installAtomic()` declaring old + new live on
  same-epoch swaps while detaching the old generation immediately before install on optical-epoch
  changes, keeping committed residency charged in `committed-optical` after scratch releases.
