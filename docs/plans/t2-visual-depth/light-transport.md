# Architecture-aware light transport — research companion

This is a selectively readable technical companion to the [Visual Depth programme synthesis](README.md), not a second planning authority, an implementation specification, or an approved roadmap. It preserves the mechanisms and counterarguments needed to evaluate architectural light transport; selecting a representation, product behaviour, dependencies and sequence remains open. In particular, **H-ARCH is a substantive research opportunity, not a demonstrated product architecture or a required successor to a probe grid**.

**New constructive-optics evidence:** the [constructive transport companion](../../../broad-research/constructive-optics/constructive-transport.md) extends this reference with the recovered two-room and six-room experiments, coarse-space and stale-albedo counterexamples, corrected correlated-difference estimator conditions, and assembly-local/global factorization. [Cross-domain correspondence](../../../broad-research/constructive-optics/constructive-knowledge.md) distinguishes optical validity from geometry, material and artistic continuity; neither companion prescribes a shared implementation.

## Reading map and evidence

- [Problem and comparisons](#1-the-problem-and-competing-families): what each class buys and loses.
- [Diffuse transport mathematics](#2-diffuse-transport-residuals-and-material-edits): exact residual, error domain, source and albedo changes.
- [Multiresolution H-ARCH](#3-h-arch-a-multiresolution-research-hypothesis): charts, hierarchy, PCG, sampling, termination and probes.
- [Visibility, acceleration and residency](#4-visibility-acceleration-residency-and-validity): limits of semantics and practical resource handling.
- [Representations and repository seams](#5-directional-encoding-and-biskiq-integration): angular fidelity, Three.js, imports and prepared consumption.
- [Comparative evidence and falsification](#6-evidence-comparison-and-open-questions): reported numbers, uncertainty and discriminating comparisons.

**Provenance.** The owner supplied `Research/ARCH-GI.md` (A) and `Research/ARCH-GI-Review.md` (R) outside the repository. Verbatim copies are retained in the repository's quarantined [`broad-research/t2-visual-depth-sources/`](../../../broad-research/README.md#t2-visual-depth-source-reports); routine searches exclude that area. Their SHA-256 hashes are respectively `a5ccb517ba35271df15a7daadfb6bf8ab6a5975b7887185992c037b6c53e301b` and `f04534e95ea5f4f426c95fd1edc414f07c0b754aec60a3fb67c229449c107894`. Citations like **R §2.1, lines 40–75** refer to those exact inputs. The report line numbers are provenance, not web links. The synthesis records its repository inspection revision and broader evidence.

**Evidence distinctions:** *Established* denotes a mathematical identity or published technique under its stated assumptions. *Researcher result* denotes an analytic model, numerical experiment or claim reported by the independent authors, not independently reproduced in Biskiq. *Projection* denotes a budget or timing inferred from assumptions. *Source inspection* means code was read, not run. None of the GI proposals, performance numbers or backend parity in these reports is a measured Biskiq production result. Several independent-review claims of exactness and speed need qualification below.

## 1. The problem and competing families

Architectural scenes may offer stable, view-independent surfaces, room/opening metadata, infrequent accepted edits and idle intervals. These are opportunities to amortize visibility and bounce calculations—not proof that geometry is chartable, enclosed or locally affected. Native Forms, imported objects and their material and texture state must participate in the same optical scene. Different interactive and prepared computation regimes require distinct update and validity policies; see the [cross-cutting synthesis](README.md#31-computation-regimes). **A §§3–4, lines 152–217; R §§5, 7, lines 302–325, 371–415.**

| Family | Mechanism and potential benefit | Limits and discriminators |
| --- | --- | --- |
| Enclosure-aware direct/ambient plus local reflection | Cheap, no GI solver; spatially scope approximate fill and captures. | Not multi-bounce transport. Ambient and reflection selection can leak or create seams; receiver visibility, not camera location, governs correct selection. |
| Static or progressive surface lightmaps, plus probes for objects | Retain directional incident light on surface charts and refine during idle; cache reusable when the camera moves. | Charts, padding, filtering, edit correspondence, source composition and convergence cost matter. Prepared maps are useful even if editing needs a different approximation. |
| Uniform/adaptive probes or DDGI | Store directional lighting in space, avoiding UVs and covering movable/imported receivers. | Volumetric density, invalid placement, visibility-blind interpolation or imperfect visibility moments cause leaks; updating with hysteresis can lag. |
| Precomputed local reconstruction (PLR) | Factor global transport sampled by sparse radiance probes from a local, visibility-aware per-receiver reconstruction. Can move an expensive fit into settle/preparation and consume small local weights for relighting. | Requires receiver-local precomputation and invalidation; moving occluders, glossy response, memory and update latency are approximation questions, not automatically solved. [Silvennoinen and Lehtinen 2017](https://dl.acm.org/doi/10.1145/3130800.3130852); **A §2.2, lines 105–112, §5.3, lines 296–306.** |
| H-ARCH / hierarchy | Shares fine surface tiles with coarse transport nodes; uses residual solves, gathered transfer and a probe path for uncharted receivers. | More coupled systems and unproved handoffs; compare with the *same* fine cache without its coarse solver, not only with flat ambient. Details in §3. |
| Dynamic surfels or spatial hash | Geometry-agnostic surface sampling offers one path for shells and props; no canonical UV assumption. | Screen-spawned implementations may have cold regions, view dependence, temporal lag and hash/buffer cost. A separate export/bake path may be needed; these are candidate-specific, not inevitable properties of every hash. |
| Screen-space GI/AO | Cheap local contact and detail from visible depth, complementary to world-space data. | Cannot see off-screen or hidden geometry; camera changes can alter illumination. AO is not long-range indirect transport and must not accidentally darken direct emitters. |
| Voxel/SDF and radiance cascades | Voxel/SDF methods approximate wide-area spatial transport; cascades allocate angular versus spatial resolution by distance. | 3D storage and traversal, revoxelization and thin-wall/detail limits. Sparse split cascades mitigate dense cubic allocation but have their own ray cost; reported native-hardware timings do not predict browser software traversal. |
| Progressive path tracing | Reference or settled/still-image refinement of diffuse and specular paths. | Camera/edit resets, noise, indoor small-aperture variance and browser cost; reference is meaningful only when geometry, materials, light units, exposure and convergence match. |

The original report's strong claims that canonical charts give zero distortion everywhere, all orbited frames need zero GI rays, room partitioning eliminates leaks, or a browser visitor gets identical 60 fps output are hypotheses, not observed product properties. Separating expensive preparation from inexpensive runtime consumption is promising for all suitable representations; it does not imply free dynamic relighting, a particular delivery format or parity. **A §§2–5, lines 86–151, 206–217, 296–306; R §§1, 5, lines 22–35, 302–325.**

## 2. Diffuse transport, residuals and material edits

### 2.1 Discrete model and form factors

For diffuse patches indexed by `i`, let `A_i` be area, `B_i` outgoing radiosity, `ρ_i` diffuse reflectance, `P = diag(ρ_i)`, and `F_ij` the fraction of diffuse exchange from receiver patch `i` toward patch `j`. With `E_emit` emitted exitance and `E_dir` direct incident irradiance, the stated steady-state system is

```text
B_i = E_emit,i + ρ_i E_dir,i + ρ_i Σ_j F_ij B_j
(I − T) B = E₀,    T = P F,    E₀ = E_emit + P E_dir
F_ij = (1/A_i) ∫_(A_i) ∫_(A_j) V(x,y)
       max(0,n_x·d_xy) max(0,n_y·d_yx) / (π |x−y|²) dA_y dA_x
A_i F_ij = A_j F_ji,    Σ_j F_ij ≤ 1.
```

The missing fraction is escape/other explicitly represented transport; equality including a sky sink requires a complete enclosure and consistent accounting. `V` here is binary geometric visibility for opaque diffuse surfaces. Glass, spectral absorption, directional BRDFs, changing source visibility and non-diffuse paths require an extended transport model. Channelwise albedos must remain nonnegative and below one for the following simple norm guarantee. This is a discrete approximation, not the full rendering equation or a guarantee about a scene's appearance. **A §2.2, lines 105–112; R §2.1, lines 40–44.**

### 2.2 Exact edit residual and what its bound does—and does not—prove

For `P′ = P + ΔP`, `F′ = F + ΔF`, `T′ = P′F′`, `E₀′ = E₀ + ΔE₀`, and `B′ = B + ΔB`, subtracting the two systems gives the *exact identity in the stated discrete model*:

```text
(I − T′) ΔB = r₀
r₀ = ΔE₀ + ΔP (F B) + P′ (ΔF B).
```

For unchanged geometry and materials an emitter change appears in `ΔE₀`; for a pure local albedo change the initial support can be local. The resulting `ΔB = (I−T′)⁻¹ r₀` is **not** necessarily local: infinitely many bounce paths can carry it across rooms. A changed opaque occluder can alter form factors for every pair whose connecting shaft intersects its old or new volume; moved surfaces themselves, topology, direct-light shadows and changed materials require additional bookkeeping. This is a geometric influence condition, not a proof that a particular finite spatial neighbourhood captures every affected pair.

If `F′` is nonnegative and substochastic and `0 ≤ ρ′_i ≤ ρ_max < 1`, then `||T′||∞ ≤ ρ_max`. For an approximate `ΔB^(k)` with algebraic defect `r^(k) = r₀ − (I−T′)ΔB^(k)`, the Neumann series yields

```text
||ΔB − ΔB^(k)||∞ ≤ ||r^(k)||∞ / (1 − ρ_max).
```

This is an **absolute global error bound for the given discrete system**, not a guarantee about fine texels, radiometric relative error in a dark room, discretization, missed visibility links, Monte Carlo noise, angular truncation or perceived error. The review proposes prioritized *signed residual shooting* and a relative Weber threshold, e.g. `|ΔE_ind,I^coarse| / max(E_dir,I + E_ind,I, ε_eye) > 0.02`, to select fine tiles. It does **not** follow that this is an “if and only if” or globally conservative fine invalidation rule: cancellation within a coarse node can hide a sharp change and residual elsewhere can affect a receiver. It needs a conservative influence/fine-error bound or comparison with global recomputation. **R §2.1, lines 60–75.**

The review's 196-patch four-room Z-gallery has 8 × 6 × 3.5 m rooms with staggered doorways. Room 0 has 540 direct form-factor pairs with Room 1 and **zero** with Rooms 2 and 3. Darkening its floor from `ρ = 0.65` to `0.10` reportedly changes mean outgoing radiosity `0.0840 → 0.0144` in Room 2 and `0.0070 → 0.0012` in Room 3, both approximately **−82.9%**. These are the researcher's model results, not a Biskiq measurement; they show why direct PVS and room-hop limits do not bound multi-bounce invalidation. **R §2.1, lines 46–58.**

### 2.3 Albedo feedback, rank-one updates and independent emitters

For fixed opaque geometry with non-emissive diffuse surfaces, `E = E_dir + F P E`. Changing one uniform patch's albedo by `Δρ_S` is a rank-one perturbation. If the old inverse exists and the denominator is nonzero, Sherman–Morrison gives

```text
w = (I − F P)⁻¹ F e_S
E′ = E + [Δρ_S E_S / (1 − Δρ_S w_S)] w
(E′_S − E_S) / E_S = Δρ_S w_S / (1 − Δρ_S w_S).
```

`w_S` includes paths returning to the same surface, even when a flat patch has `F_SS = 0`. The review reports `w_S = 0.6061` for an 8 × 6 × 3.5 m box: increasing floor `ρ` from 0.15 to 0.75 raises its own indirect irradiance `2.118 → 9.043` (**+327%**) and total incident irradiance `12.118 → 19.043` (**+57.1%**); under uniform diffuse sky the reported indirect increase is +90.6%. Thus demodulated irradiance usefully separates current receiver albedo from cached incident light, but changing albedo **does not preserve the receiver's indirect incident light**. Under fixed geometry, geometric visibility, form factors, direct incident light and geometric AO can be reused; outgoing reflected light, indirect values, guiding flux and reflection captures generally cannot. **R §2.2, lines 79–103.**

A previously calculated impulse vector can make repeated single-patch slider updates a vector operation within this model. A material applied to many patches with varying illumination is a rank-`k` update (e.g. Woodbury) or another solve, not automatically the same rank-one case; texture-varying reflectance, changed visibility, glossy or transmissive behaviour add further limits. The review's “instant” per-drag and warm-start timings are projections. **R §3.2, lines 215–217.**

Source separation and stale lower-bound conditions apply only under the assumptions in the [cross-cutting synthesis](README.md#32-lighting-presentation-and-representation); emitter gain changes are not equivalent to changing the transport operator.

## 3. H-ARCH: a multiresolution research hypothesis

### 3.1 Proposed system and why it might matter

The original ARCH-GI proposes a coarse architectural transport graph, fine paged surface cache, room-partitioned visibility-aware probes, screen-space detail and reflections, plus prepared visitor data. Its review identifies duplicated patch and tile geometry, assumed sparse-but-often-dense intra-room links, ambiguous handoff and unbounded active memory. H-ARCH instead proposes the following related components, not merely a named radiosity solver (**A §5.1, lines 221–264; R §§3, 5, 7, lines 204–245, 302–325, 371–415**):

1. Producers describe lightable surfaces as charts in a shared tiled hierarchy; fine cache texels and parent coarse transport nodes correspond spatially.
2. A unified optical accelerator covers actual architectural, procedural and imported geometry. Surface gather samples can also estimate coarse links.
3. A diffuse coarse graph solves global bounce and edit residuals, potentially accelerated by room/surface Galerkin PCG. Semantics guide aggregation and sampling, not visibility truth.
4. Fine directional surface tiles refine important spatial detail. At a hit, use exactly one appropriately defined fine, parent or probe indirect termination estimate; emission and direct terms are separately counted.
5. A probe representation covers uncharted or moving receivers; a candidate sparse probe-to-parent transfer may share the coarse lighting solution.
6. Compact resident display data is separate from a bounded active FP32 accumulation and denoising working set. During scrubbing a provisional coarse residual may update the previously settled fine display; later refinement replaces it.

This combination offers a coherent way to investigate edit response and reuse across surfaces and objects. It is *not* proven to yield zero-noise, instantaneous or exact fine GI, solve visibility through semantic identifiers, or deliver an order-of-magnitude gain. Its components have substantial prior art: incremental radiosity, hierarchical transport, Galerkin methods, guided baking and seam filtering. The proposed synthesis itself needs evidence, rather than a novelty claim. **R §6.1, lines 333–341.**

### 3.2 Surface charts and correspondence

The review proposes `LightableSurfaceChart = (chartId, zoneId, surfaceId, worldBounds, uvToWorldMap, cutoutMask, areaTexelSize)` as a transport-facing abstraction. For a straight or curved vertical wall, signed metric coordinates `(s, y)` can measure distance or arc length from a stable anchor, with tile indices `(⌊s/L_tile⌋, ⌊y/L_tile⌋)`. Unlike normalized `[0,1]` coordinates, extending a wall need not move all previously assigned coordinates; a new opening might update a cutout mask rather than repacking the atlas. Planar surfaces, procedural assemblies, stairs and optional unwrapped static imports could expose the same interface; alternative parameterizations or geometry-agnostic caches remain legitimate. **R §3.4, lines 225–231; A §3.1, lines 154–157.**

Stable coordinates preserve **address correspondence only**, not cached illumination validity, sampling density, tangent frames, geometry or convergence. Wall miters, anchor changes, curved normals, reveals, openings, intersections, arbitrary roofs and imported UV islands require direct verification. Chart boundaries, opposite wall faces, gutters and denoising need explicit isolation/compatible seam filtering; separate charts alone do not guarantee zero leaks. Imports without useful stable charts need another representation, and a large prop or divider must still be an optical blocker and emitter even if it does not receive a chart.

For a huge hall, grouping tiles into a surface tree and accepting a pair of well-separated clusters when

```text
(diam(C_i) + diam(C_j)) / dist(C_i,C_j) ≤ η,   η ≈ 0.7–1.0  [research proposal]
```

can trade detail for hierarchical interaction. The review suggests this to avoid quadratic all-pairs storage. Its claims of **exact** matrix-vector multiplication and guaranteed `O(N log N)` do not follow from this geometric test: aggregate/far-field approximation, occlusion discontinuities, matrix rank and traversal/storage costs must be measured or bounded for the chosen representation. **R §3.3, lines 219–223.**

### 3.3 Room- and surface-Galerkin PCG

The original argument that spectral radius below one implies convergence in 2–4 Jacobi bounces is false. If the dominant eigenvalue is approximately `λ ≈ ρ̄(1−f_open)`, with `λ = 0.8` and initial iterate equal to the direct term, the dominant-mode tail after four updates is approximately `0.8⁵ = 32.8%`; this heuristic does not predict every mode or room. In a chain, a local stationary iteration cannot propagate a newly injected effect beyond its link reach in fewer iterations than the path requires. **R §2.4, lines 131–137.**

For positive diffuse albedos, reciprocal `F`, and `S = D_A F = Sᵀ`, set

```text
x = D_sqrt(A/ρ) B
M x = b,  M = I − K
K = D_sqrt(ρ/A) S D_sqrt(ρ/A),
b = D_sqrt(A/ρ) E_rhs.
```

`K` is symmetric and similar to `PF`. With nonnegative substochastic `F` and `ρ_max < 1`, eigenvalues of `M` are positive: this is an SPD system suitable for conjugate gradients. Handle zero-reflectance patches separately; emissive/fixed boundary contributions belong consistently in the right-hand side. This proof does not extend automatically to arbitrary transmissive or nonreciprocal transport, changing discretizations or a noisy nonsymmetric matrix. **R §2.4, lines 138–148.**

The proposed normalized, disjoint room- or surface-aggregate prolongation `P_c` has nonzero entries proportional to `sqrt(A_i ρ_i)` within each aggregate. Define

```text
M_c = P_cᵀ M P_c
Z = (I − P_c P_cᵀ) + P_c M_c⁻¹ P_cᵀ.
```

`Z` is an SPD approximate inverse preconditioner when `P_cᵀP_c = I` and `M_c` is SPD. Weakly coupled rooms might make good aggregates; overlapping spaces, atria, glass, connected openings and complex geometry can spoil that premise. “Physically optimal” is not established. PCG's dot products, aggregate solves, memory movement and synchronization are real costs even if one sparse matrix-vector product occurs per iteration.

**Researcher numerical result, not a Biskiq benchmark:** for its Z-gallery (`ρ(PF) = 0.7853`), the review reports relative errors at four iterations, global / Room 2 / Room 3: Jacobi `20.09% / 86.99% / 97.77%`; room-Galerkin PCG `0.21% / 4.77% / 18.13%`; surface-Galerkin PCG `0.13% / 1.58% / 7.71%`. At six iterations surface-Galerkin reports `0.01% / 0.19% / 0.47%`. Its reported condition number changes `6.39 → 2.53`. The review explicitly labels its Gauss–Seidel and unpreconditioned-CG columns as a **different, easier aligned-door scene**, so those columns are not matched comparisons. Assertions of 1–2 warm-start steps, 4–6 cold steps and sub-millisecond runtime are projections, not universal convergence or timing guarantees. **R §2.4, lines 150–165.**

### 3.4 Form-factor harvesting, reciprocity and portal guidance

Fine gathering can potentially reuse ray hits to estimate coarse transfer. With origins sampled uniformly over receiver area `A_I`, and a directional density `p(ω)` with full integrand support,

```text
F_IJ = (1/A_I) ∫_(A_I) ∫_(Ω⁺(x)) 1[R(x,ω) ∈ J] (cos θ/π) dω dA_x
F̂_IJ = (1/N) Σ_k [(cos θ_k/π) / p(ω_k)] 1[R(x_k,ω_k) ∈ J].
```

If area origins are nonuniform, their PDF must also be accounted for; adaptive or portal-mixture proposals need their actual mixture/MIS density. The indicator describes the defined first opaque hit; transmittance, refraction and multiple crossings require a different weighted estimator. Reusing rays is an opportunity, not proof of no overhead, sufficient rare-opening samples, or freedom from correlation and adaptation bias. **R §3.1, lines 208–213.**

Finite estimates may violate reciprocity and conservation. The review proposes symmetrizing `S̃ = ½(D_A F̂ + (D_A F̂)ᵀ)` and applying symmetric row/column capacity scaling before reconstructing `F`; it reports, over 20 synthetic trials, `2.87%` global radiosity error at 4 spp and `1.48%` at 16 spp. Its global max-row rescale example reportedly biases Room 3 by −43%. These are researcher model results. Projection can bias the estimate, cannot invent a missed rare link, and the review's abbreviated “Sinkhorn” description does not fully establish a convergent projection for every sparse scene. Verify its actual iteration, convergence, reciprocity, nonnegativity, row capacities, escape and impact on the final solve. **R §3.1, lines 208–213.**

A portal is a *sampling guide*, not a substitute for intersecting geometry. [Ureña et al.'s spherical rectangle sampling](https://onlinelibrary.wiley.com/doi/10.1111/cgf.12151) samples a rectangular light/opening in solid angle; combine it with cosine/BRDF and explicit Sun samples using correct densities. [Bitterli, Novák and Jarosz's portal-masked environment sampling](https://onlinelibrary.wiley.com/doi/10.1111/cgf.12674) accounts for high-frequency environment radiance through the opening, using a rectification and summed-area table for portal-visible energy. A coarse flux estimate could guide interior doorway selection, but stale estimates, small portals, overlap, curved/non-rectangular apertures, glass and open exteriors need support and a fallback sampler. Unbiasedness depends on the complete estimator and MIS, not the use of a portal alone. **A §3.1, lines 159–165; R §2.5, lines 167–176.**

### 3.5 Coarse/fine and probe coupling without counting energy twice

For an opaque Lambertian hit `y = R(x,ω)`, the conceptual decomposition is

```text
L_i(x,ω) = L_e(y,−ω) + [ρ(y)/π] E_dir(y) + [ρ(y)/π] E_ind(y).
```

Emission, direct irradiance and later indirect irradiance must be defined consistently with explicit next-event estimation and source/environment capture. Choose **one** termination representation for `E_ind`: a qualified fine-cache value, its coarse parent, or a probe for uncharted geometry. Do not add a fine value to the coarse value that already represents the same bounce, or include a coarse/probe-derived result again through a recursive capture. An iterative bounce can be defined deliberately using a previous consistent snapshot; uncontrolled capture of a target into itself is feedback, not an extra physical bounce.

Coarse values cannot be formed by multiplying independently averaged albedo and direct illumination. The report's half-light-stone `(ρ,E)=(0.8,20)` and half-shadowed-rug `(0.1,1)` give `ρ̄ Ē = 4.725`, but `average(ρE) = 8.05` (**−41.3%**). Restrict/integrate the *product* first. Reading total coarse outgoing radiosity after separately evaluating direct bounce can double-count and smear sharp Sun patches. **R §2.3, lines 107–121.**

The review suggests displaying a coarse residual over settled fine light during a scrub. Its proposed expression, for fine point `p` in parent tile `I`, is:

```text
E_ind^scrub(p) = lerp(max(0, E_ind^settled(p) + AO_geo(p) ΔE_ind,I^coarse),
                         AO_geo(p) E_ind,I^coarse,new, γ_I)
γ_I = smoothstep(0.3, 1.5,
                 |ΔE_ind,I^coarse| / max(E_ind,I^coarse,old, ε)).
```

The idea is to preserve settled high-frequency detail for small changes and blend towards the new coarse result for large changes; after scrubbing, new fine samples replace that preview. This is a candidate approximation, **not a proven unbiased control variate**: clipping, correlations, coarse error and feedback may produce bias or ghosts, especially when a sunbeam moves within one parent tile. Previous fine-cache feedback also does not by itself prove asymptotic absence of bias. **R §2.3, lines 123–127; §9, lines 479–484.**

The review's proposed sparse directional transfer for probes is `L_probe = W B_coarse + L_sky`, with top-`K` visible coarse parents per probe, suggested `K ≤ 32`. It could synchronize an approximate probe field with the coarse solution without a fresh full capture. It is not automatically complete: directional basis, top-`K` truncation, moving blockers, Sun/sky inclusion, geometry and revision changes, and probe-to-surface-to-probe cycles must be accounted for. It must be compared with independent probe capture and avoid adding `L_sky` or direct sources twice. Its `384 B/probe` and `<0.1 ms` statements are design arithmetic/projections for a particular packing, not measured implementations. **R §3.5, lines 233–236.**

A closed, uniformly diffuse room test can use the research's `Φ / [A(1−ρ)]` energy relation only after defining total incident irradiance, emitting flux/area, and the closed, uniform, passive assumptions consistently. It checks a model conservation case—not general glossy, open, spatially varying or fine-resolution correctness.

## 4. Visibility, acceleration, residency and validity

### 4.1 Semantic hints are not optical proof

A portal potential-visibility set may conservatively eliminate **direct** patch pairs only if separating boundaries are fully watertight and opaque and portal polygons encompass the true apertures. Hard room barriers can fail at glass, partial-height walls, soffits, unsealed openings, curved or vertically overlapping rooms, mezzanines and exterior/courtyard re-entry. Wide openings can need visibility-gated contributions from more than one region; hard room tags can create seams far beyond a fixed transition margin. A 2D floorplan lookup does not settle 3D optical containment. Even a valid direct PVS is not a multi-bounce invalidation bound. **R §2.5, lines 167–176; A §3.2, lines 181–192.**

DDGI-type probe visibility uses depth moments. For distance `d > μ`, the cited one-sided Chebyshev weight has form `σ² / [σ² + (d−μ)²]`. Mixed wall and doorway depths make `σ²` large and the weight approach one, admitting light through a partition. Normal offsets, semantic masks, cross-listing and increased depth resolution can mitigate some cases but none guarantees correctness across thin walls or freestanding imported dividers. Direct intersection and comparable reference scenes remain necessary. **A §2.2, lines 114–118; R §2.5, lines 167–176.**

### 4.2 Optical BVH and platform constraints

A two-level structure—BLAS per geometry and a transform-aware TLAS over instances—is a candidate for unified queries. Rigid instance transforms can update TLAS data without rebuilding an unchanged BLAS; changed topology, skinning/deformation, material optical state and alpha/transmission semantics require additional work. Compare indexed `three-mesh-bvh` with an indexed compressed wide BVH and any unindexed implementation on *the same scenes and rays*. CWBVH node compression does not proportionally compress vertex, index, texture or material data. The review models a 1.26M-triangle case at approximately 31% total indexed reduction, versus the original report's claimed 50% reduction of the entire BVH-plus-geometry payload; its unindexed example is 114.2 MB. **R §1 F7, lines 31–32; §4.1, lines 250–270.**

The review reports external RTX 3060 laptop results for Bistro Interior of `three-mesh-bvh` 82 versus `tinybvh` 60 MRays/s closest-hit; these are external researcher-reported benchmark figures, not Biskiq results, and do not settle other scenes, hardware or full shaded sample costs. Projected integrated-GPU convergence estimates use assumed throughput and contention; they are not qualifying measurements. Feature-detect optional subgroups, binding counts, formats and actual device limits. A `128 MB` storage-*binding* minimum is not a total memory budget, and an adapter supporting compute does not establish backend parity or time-to-convergence. Worker/WASM building can avoid main-thread work; shared-memory multithreading has cross-origin-isolation implications. **A §1.1–1.2, lines 33–56; R §4.2, lines 272–300, §6.2, lines 343–353.**

### 4.3 Memory, scheduling and asynchronous consistency

The original research's proposed 16-byte budget does not establish how its stated full RGB directional representation is encoded in FP16 and omits authoring state. Alternative quantized RGB ZH3 packing can fit in 16 bytes, with distinct precision and decoding trade-offs (§5.1). The review's *illustrative all-active* example uses `120 B/texel` including FP32 accumulation/variance, FP16 display, denoiser scratch and AO/metadata, and 54% tile/gutter overhead. It derives about **95.3 MiB at 10 cm** and **381 MiB at 5 cm** for 5,400 m² of surface; these are scenario arithmetic, not actual allocations. At fixed area, halving linear texel spacing quadruples texel count. **R §4.1, lines 250–270; A §5.2, lines 271–283.**

The proposed active ring caps *scratch*, not the whole system: `1,024 × 16² × 88 bytes = 23,068,672 bytes` (22 MiB), excluding resident displays, metadata, topology, probes, BVHs, textures, captures and renderer allocations. Priority may combine visible, dirty and high-variance tiles without starving off-screen work. Resolve before recycling slots; ensure gutters and denoiser neighborhoods are available and variance estimates meaningful. Bounded batches reduce responsiveness and watchdog risk but do not establish a safe or fast universal duration. **R §3.6, lines 238–242.**

Transport caches must include chart/packing, solver, encoding, sampled links and geometry dependencies in addition to the [shared validity and cancellation rules](README.md#34-resource-ownership-validity-and-feedback). A changed chart may retain correspondence without retaining correct indirect illumination; partial refinement needs consistent publication across parent, fine and probe data.

## 5. Directional encoding and Biskiq integration

### 5.1 Angular representations

| Resolved representation per RGB sample | Nominal coefficient count / common RGBA16F packing | Trade-off |
| --- | --- | --- |
| Scalar irradiance | 3 / 1 texel = 8 B | Compact but does not reconstruct normal-map angular response. |
| MonoSH | RGB constant plus one shared luminance L1 vector: 6 / 2 texels = 16 B | Linear filtering; shared direction loses independent warm/cool directional contrast. |
| Full RGB L1 SH, with hallucinated ZH3 | 12 / 3 texels = 24 B | Full colour L1; estimates, rather than stores, an axial quadratic term. Reconstruct after filtering linear SH coefficients. |
| Stored ZH3 | 15 / typically 4 texels = 32 B (30 B tightly packed) | One extra quadratic zonal coefficient per channel; axis/filtering choices still matter. |
| Full RGB L2 SH | 27 / 7 texels = 56 B if directly packed | Greater angular detail and bandwidth; Three's actual atlas layout is a separate implementation. |
| Hemispherical IrradZ/HHD | Research proposes 6–8 values / 16 B | Preserve irradiance at geometric normal with a hemispherical fit; compare coloured directionality, projection and interpolation against reference. |
| Ambient + highlight + direction (AHD) | Research proposes 8 / 16 B | Nonlinear parameter filtering can overshoot/brighten; linear coefficient filtering is not equivalent. |

ZH3 adds an axial quadratic basis to linear SH; the [primary paper](https://www.activision.com/cdn/research/ZH3-Publication.pdf) describes both explicitly storing and estimating that coefficient. The review sketches hallucinated ZH3 as follows (**R §2.6, lines 194–200**): for RGB linear coefficients `L₀,c, L₁,c`, derive a shared luminance axis `ẑ = L₁,lum / ||L₁,lum||`, a per-channel concentration `p_c = clamp((L₁,c·ẑ)/L₀,c, 0, 1)`, and a fitted quadratic coefficient `L₂,c⁰ = L₀,c(a p_c² + b p_c)`. Conceptually evaluate `E_c(n) = c₀L₀,c + c₁(L₁,c·n) + c₂L₂,c⁰(3(n·ẑ)²−1)/2`; the constants and fit depend on the SH normalization and on whether coefficients encode radiance or irradiance. The source also mentions an alternate magnitude ratio. Zero luminance direction or zero `L₀,c` needs a stable fallback; do not treat this schematic fit as drop-in code or an exact reconstruction. Filter the linear coefficients before applying the nonlinear reconstruction and qualify its seams and chromatic behavior.

The table's byte counts describe **FP16 coefficient textures**, not all possible packing. The primary paper's ratio-based quantized encoding stores RGB ZH3 in **16 bytes**; it is not equivalent to lossless 15-coefficient FP16 storage and has its own quantization, range, interpolation and decoding trade-offs. A hallucinated coefficient is not ground truth; the reconstructed signal can still ring, become negative or miss multiple opposing coloured lobes. The [hemispherical lighting report](https://www.activision.com/cdn/research/Hemispherical-Lighting-Insights-Tech-Report.pdf) describes preserving irradiance at the geometric normal and hemisphere/cone operations; normal-mapped shading must not inadvertently admit light from below the physical surface. Encoding, interpolation, precision and backend texture support require qualification. FP32 accumulation, sample counts, variance, gutters, mipmaps and denoising are *additional* to resolved FP16 storage. **R §2.6, lines 180–202.**

### 5.2 Repository and installed Three.js seams

The following are source-inspection findings at the synthesis's inspected revision / installed Three `0.187.0`, not runtime qualification:

- Compiled Layout's `generationId` hashes per-Level compiles and physical surface stage (`packages/layout-core/src/geometry/level-compile.ts`); it does not cover independently loaded Scene assets, materials, textures, transforms, light inputs or renderer generation. `apps/editor/src/lib/render/scene-render-description.ts`, `scene-model-representation.ts` and `scene-form-support.ts` expose distinct resolved Scene, model arrival and lazy Form paths. All actual participants need optical representation and revision tracking.
- `WorldEnvironment.svelte` realizes hemisphere/ambient lights independently of the light store. Current reflection selection uses receiver surface/object context in `world-reflection.ts` and `world-reflection-context.svelte.ts`; it is not proof that a room classification is geometric visibility. The `pbr-thin-pane/v1` family remains gated in `packages/project-model/src/materials/family.ts`. Do not assume every imported material already has the same optical participation as Layout or native Forms.
- `examples/jsm/lighting/LightProbeGrid.js` and `examples/jsm/tsl/lighting/LightProbeGridNode.js` implement a rectangular L2 SH grid with visibility-blind normal-offset trilinear interpolation and priority-based overlapping grids, not polygon clipping or a per-cell exclusion mask. Confining bounds to a room does not prove no wall leak. Ranged baking can publish cells at different times; the grid hides itself and uses a snapshot bounce grid, but other scene contributors must be controlled. Capture sub-cameras use layer 0, whereas the product's lifted overhead can be on a different Stage layer: an optical capture must deliberately include built architecture and omit editor-only ink. See `docs/reference/rendering.md` and the addon source.
- A `12 × 4 × 12` grid's atlas is `12 × 4 × 7(12 + 2)` RGBA16F = **37,632 bytes / 36.75 KiB**, before overhead. Its second bounce atlas and pooled `216 × 576` RGBA32F batch target add scratch/residency; the latter is **1,990,656 bytes**, approximately 1.90 MiB, before face/depth targets. These are source-based size calculations, not measured allocations or proof of the bottleneck. The legacy `LightProbeGridWebGL` targets `WebGLRenderer`; its existence does not qualify the built-in WebGL2 backend of `WebGPURenderer`.
- Three's `examples/jsm/lighting/LightMapper.js` progressively rasterizes an **input irradiance function** into `uv1`; it is a conversion/bake mechanism, not an independent GI transport solver. Its documented static geometry/lighting, padding and half-float sample limits, reset and exclusion of baked terms from live diffuse lighting matter. It may be useful for prepared output without choosing it as the authoring solver. Bake and consumption backend compatibility remain to be checked.
- `resources/reflection-store.ts` and `world-reflection-pmrem.ts` illustrate leased per-Canvas resource ownership, disposal and asynchronous request handling, not a proof of indirect-light validity. Reflection captures need explicit source/receiver and editor-layer masks to prevent self-recursion and unintended indirect feedback; whether to include previously solved lighting requires a defined bounce and snapshot policy. Prepared Editor, Preview and Visitor representations need matching source/build revisions and their own loading/compatibility contract; such a contract is not established merely by sharing render infrastructure.

### 5.3 References and licence status

The following are research references, not dependencies admitted to Biskiq. Exact version, distribution files, notices, transitive code, licence policy and backend behaviour need review before adoption.

- [`three-mesh-bvh`](https://github.com/gkjohnson/three-mesh-bvh) (MIT) and [`tinybvh`](https://github.com/jbikker/tinybvh) (MIT): inspectable BVH implementations, different layouts and integration costs. Their licence does not establish that a particular browser path is suitable.
- [`three-gpu-pathtracer`](https://github.com/gkjohnson/three-gpu-pathtracer) (MIT): possible comparison/reference renderer; its WebGPU implementation and BVH-version compatibility must be qualified, and a high sample count alone does not ensure a matched ground truth.
- [Precomputed local reconstruction](https://arisilvennoinen.github.io/Projects/RTGI/index.html), [ZH3](https://www.activision.com/cdn/research/ZH3-Publication.pdf), [hemispherical lighting](https://www.activision.com/cdn/research/Hemispherical-Lighting-Insights-Tech-Report.pdf), [Ureña spherical rectangles](https://onlinelibrary.wiley.com/doi/10.1111/cgf.12151), and [portal-masked environment sampling](https://onlinelibrary.wiley.com/doi/10.1111/cgf.12674): papers/techniques, not blanket permission to reuse any particular code or data.
- The review reports MIT for `webgiya`, `three-gtvbao`, `watlas` and `xatlas-three`; verify the actual selected revision and all distributed pieces. Native commercial/RT-specific references are useful for ideas only until their own licensing and browser applicability are established. The review corrects the original's nonexistent “HPG 2026” on-surface-cache citation to Tatzgern et al., HPG 2024; reported future-release and benchmark claims remain unverified here. **R §6, lines 329–369.**

## 6. Evidence comparison and open questions

These are **researcher-proposed discriminators**, not approved product acceptance criteria or a commissioned experimental programme. Compare candidates at matched visual error, resource limits, scene state and backend; compare coarse-solver H-ARCH against progressive fine tiles **without** a coarse solver, geometry-agnostic surfels/hash, visibility-aware probe variants, PLR and a conventional prepared lightmap/probe mix. A converged reference must match geometry, BRDF, source definitions, scene-linear scale, camera and display; measure uncertainty rather than treating a single render as perfect. **A §§5.3–6.3, lines 296–350; R §8, lines 418–475.**

| Question / scenario | Useful comparison and potential falsifier |
| --- | --- |
| Long-range invalidation | Z-gallery, switch or material edit, moved doorway divider, new opening and sun sweep: compare every room and fine receiver against full recomputation. Record error of untouched tiles, fraction retraced, temporal ghosts and recovery. The review proposes `>80%` tiles dirty on a localized divider as a locality failure and `FLIP > 0.03` in an uninvalidated room as an error trigger; neither is a product gate. |
| Coarse/fine benefit | Same cache with/without PCG and coarse residual; compare cold start, continuous scrub and settle, including a sharp moving sunbeam inside one parent tile. Report high-percentile per-room radiometric error as well as visual flicker; coarse residual alone does not prove fine validity. |
| Portal harvesting | Cosine versus spherical-rectangle MIS versus portal-masked HDRI sampling, at equal time and quality; compare against high-sample or analytic transfer. Track missing rare links, reciprocal/conservation projection bias and relative errors in dark downstream rooms. |
| Thin walls, openings and imported dividers | Sealed dark room next to a lit room, a wide aperture, glass, partial-height barrier and a freestanding imported partition. Compare grid, depth-moment probes and candidate hierarchical coupling; measure sealed-room leak ratio and doorway continuity. The research suggests `10⁻⁴` as a leak-ratio target, not an established requirement. |
| Chart viability | Test real wall extensions, curved junctions, openings and miter edits for stable correspondence, then separately test lighting validity. Measure visible lit chartable area and import/procedural coverage; the proposed `<40%` visible opaque share is a warning favouring geometry-agnostic comparison, not an automatic architectural veto. |
| Ray and memory budget | Indexed binary vs indexed/unindexed wide BVHs on representative scenes, actual devices and concurrent raster work; report closest/any-hit accuracy, effective shaded throughput, build/update times, total and peak single-buffer bytes. The review's `<1.25×` speedup and throughput thresholds are hypotheses, not proof that an alternative is universally superior. |
| Directional basis and filtering | Compare scalar, MonoSH, full RGB L1/hallucinated ZH3, stored ZH3, L2 and hemispherical candidates under coloured opposing lights and normal maps. Evaluate gutters, seam filtering, negative/ringing artifacts, FP16 precision and prepared texture consumption on both actual backends. |
| Prepared relighting | Compare static lightmaps plus probes, PLR and moving-light bases in payload, preparation, runtime cost and change coverage. Geometry/material/source revision mismatch, changing occluders and unsupported texture formats must lead to a defined failure or fallback, not silently stale lighting. |

Other unresolved questions include conservative detection of which harvested links a moved occluder changes without storing prohibitively many ray segments; probe transfer accuracy under truncated links and transparent surfaces; the right optical scene and chart interfaces for all product geometry; shared GPU memory pressure and availability; and whether scrub quality justifies the coupled solver at all. Researcher-projected time-to-convergence, sample counts, memory figures, scene share and proposed hardware thresholds should be re-estimated from observed target workloads before being used in a decision. No source inspection in this companion demonstrates runtime correctness, speedup or parity.
