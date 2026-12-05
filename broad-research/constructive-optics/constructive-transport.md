# Constructive transport across edits — research companion

This companion extends, rather than replaces, [Architecture-aware light transport](../../docs/plans/t2-visual-depth/light-transport.md): read its diffuse model, H-ARCH comparison, surface charts, reciprocity, coarse/fine coupling and visibility counterexamples first. This document preserves the newer investigation's distinctive evidence and corrections, then relates it to competing transport and reuse mechanisms. It is research input, **not** an approved representation, performance promise, product contract, or engineering sequence.

**Sources and provenance.** The original [investigative record](../constructive-optics-sources/Constructive-optical-research.md.gz) contains all four scripts and their original output, plus explicitly marked post-hoc derivations and reference recovery. The companion [experimental archive](../constructive-optics-experiments/README.md) separates original artifacts and their reproduction from any supplementary checks. The [independent exploration](../constructive-optics-sources/Constructive-Optical-Creative-Instrument.md.gz) is the original proposal; claims in it must be read alongside the corrections below and in the investigative record. The original session's first literature-search transcripts were lost; recovered citations are post-hoc, not original search evidence.

**Evidence key:** *Model result* is numerical behavior of the specified synthetic matrix, not measured Biskiq or GPU behavior. *Derivation* is an identity or calculation subject to its assumptions. *Resource arithmetic* is a calculation using stated inputs. *Literature evidence* is a published result in its own setting. *Hypothesis* is an untested extension; any latency or throughput attached to it is a projection. The original investigation tested one fixed-damping case, but ran no GMRES, line-search or noisy-stabilization experiment, nor any Monte Carlo, 3D ray-tracing, atmosphere, interaction, or assembly-transfer experiment.

## 1. What survives an edit, and what does not

For an old solution `B` of `A B = E` and a new system `A′ B′ = E′`, select a transfer `Q` from the old unknowns into the new domain, including an initialization on newly introduced regions. Then the following identity holds, even if the transferred field is a poor approximation:

```text
B′ = Q B + ΔB                 A′ ΔB = E′ − A′ Q B.
```

`Q` can encode edit-aware correspondence, chart resampling and confidence, but it need not be a perfect physical mapping. A common-domain embedding with masking/zero extension, or even `Q = 0`, is a mathematically valid alternative; claiming persistent CAD correspondence is **required** for an edit residual would be too strong. Its possible value is a better initial state, resource reuse and meaningful attribution across revisions. Proving that value requires comparing total work and error with approaches that rebuild or use other correspondence. Existing Biskiq identity and geometry contracts must be inspected before assuming a CAD-like persistent-naming facility exists for every surface.

A rigid transform can be an exact intrinsic isometry, but its corresponding samples generally move in world space; its illumination may change. Only a genuinely stationary surviving part of a domain extension can keep both world positions and values untouched geometrically, and even then an opening, source or occluder elsewhere can change its correct radiance. Under deformation, a pullback needs directional/tangent-frame handling and area-measure changes for integrals: radiance itself is not simply multiplied by a surface-area Jacobian. Sampling density, filtering and normals can change. A cut or bevel deletes some points and births others; face splits, merges, anchor changes, flips and degeneracies can make identity ambiguous. Conservative invalidation and resampling are possible responses, not proof that every original sample is retained.

The same correspondence *might* inform transport, authoring material coordinates, fabrication directions and surface-anchored artistic marks. These consumers need different semantics: material coordinates may follow the object; optical incident light depends on the rest of the scene; a stable brush mark needs placement, orientation and scale; generated geometry needs its own topological rules. Shared metadata is an opportunity to investigate, not a requirement to implement one universal cache or identity. Stable addresses are neither optical validity nor proof of leak-free filtering. Read [charts and correspondence](../../docs/plans/t2-visual-depth/light-transport.md#32-surface-charts-and-correspondence) and [visibility and validity](../../docs/plans/t2-visual-depth/light-transport.md#4-visibility-acceleration-residency-and-validity).

## 2. Why a coarse space can help, stall, or diverge

### 2.1 From the easy two-room model to the harder alcove model

The experiments solve the synthetic diffuse system `A B = E`, `A = I − T`, `T = ρF`. `F` is a constructed patch-coupling matrix, not measured form factors from a 3D scene. One bounce then a coarse residual correction has error iteration

```text
R = Pᵀ,   A_c = R A P,
M_exact = (I − P A_c⁻¹ R A) T.
```

`P` maps coarse constant aggregates to patches. The second experiment also substitutes an inexact `Ã_c = R Ã P`; `R A` in the correction remains the true fine operator. This maintains the true solution as a fixed point **if the iteration is well-defined**, but does not guarantee convergence to it. These matrices differ from the symmetric-variable SPD/PCG construction in [the existing companion](../../docs/plans/t2-visual-depth/light-transport.md#33-room--and-surface-galerkin-pcg); do not transfer PCG's assumptions to arbitrary stochastic or nonsymmetric versions.

| Original numerical model | Jacobi | Room coarse | Finer coarse | Interpretation |
| --- | ---: | ---: | ---: | --- |
| Two rooms, 32 patches/room, bright, narrow portal | 0.784 | 0.182 | 0.048 | Smooth periodic ring kernel and exact Galerkin; deceptively easy. |
| Six rooms, two alcoves/room, no shortcut | 0.804 | 0.530 | 0.058 | A slow mode survives a constant per room. |
| Same, physical shortcut 0.25 | 0.804 | 0.483 | 0.053 | Exact coarse operator knows the physical shortcut. |
| Shortcut 0.25 but coarse assumes opaque | 0.804 | 0.564 | — | Exact residual, inexact coarse operator; slower here, not necessarily in general. |

Entries are spectral radii of the corresponding iteration matrices, not wall-clock speedups; the original record also contains the other two-room scenarios. The simple ring lacks internal blockers, and its heavy-coupling “glass” is a scalar coupling, not optical glass. The six-room matrix has 144 patches, reflectance `0.82`, `0.08` inter-room coupling per neighbor, `0.02` escape, and a `0.15` opposite-alcove weight; these are schematic diffuse interactions, not geometric glass, portals or real rooms.

**Correction to the investigative record's model description:** it says the six-room `F` is not area-symmetric at the end/middle room boundaries. In the script, every adjacent room pair uses the same `0.08/24` in both directions and each intra-room block is symmetric; with equal patch areas this `F` is symmetric. Different end/middle *diagonal-block weights* do not break reciprocity. A separate standard-library numerical reconstruction found maximum `|F_ij − F_ji| = 0` and row sums `0.98` to roundoff. This does not establish physical realizability of the artificial matrix or validate unequal-area models.

### 2.2 The surviving alcove mode

For one room let `v = +1` on its first 12 patches and `−1` on its second 12, and zero elsewhere. Each patch sees 11 same-alcove terms at weight 1 and 12 opposite-alcove terms at weight 0.15. Thus

```text
λ(W_room) = (11 − 12 × 0.15) / (11 + 12 × 0.15) = 0.71875.
λ(T), end room, no shortcut = 0.82 × 0.90 × 0.71875 = 0.5304375.
λ(T), interior room with shortcut = 0.82 × 0.82 × 0.71875 = 0.4832875.
```

Uniform inter-room coupling annihilates this zero-sum dipole, so here `T v = λv` and `R A v = (1−λ) Rv = 0`. Consequently the coarse correction leaves it unchanged and `M_exact v = λv`. Orthogonality to the room basis **alone** would not suffice in a general coupled system: the relevant condition is `R A v = 0`. Splitting the coarse space at the alcove boundary includes the dipole; exact Galerkin correction removes it for this model, leaving the reported faster modes. A separate standard-library calculation confirmed `λ = 0.5304375` with eigenvector residual `5.6 × 10⁻¹⁶` for the scripted no-shortcut matrix. The lesson is about unresolved optically slow modes, not a theorem that every weakly coupled alcove must receive a dedicated node: adaptive subspaces, different smoothers and other solvers are competing choices.

### 2.3 Stale bright albedo and fixed damping

For the six-room constant mode, row sums are exactly `0.98` in exact arithmetic. After repainting to `ρ_true = 0.50`, the true eigenvalues are `λ_T = 0.49`, `λ_A = 0.51`; the stale coarse model at `ρ̃ = 0.95` has `λ_Ã = 0.069`. On this mode the correction with damping `ω` is

```text
λ_M(ω) = 0.49 [1 − ω (0.51 / 0.069)].
ω = 1:   −3.131739…   (divergence)
ω = 0.5: −1.320870…   (still divergence)
ω = 0.25: −0.415435…  (this mode contracts).
```

The original script measured spectral radii `3.131739…` and `1.320870…` for the first two cases; the third line is a **supplementary constant-mode calculation**. A separate full-matrix eigensolve in the [reproduction](../constructive-optics-experiments/README.md#separate-supplementary-checks-and-corrections) found spectral radius `0.415434…` at `ω = 0.25` for this same toy matrix. This particular mode contracts for `0 ≤ ω < 0.4114…`; `ω = 0.5` failing does **not** show that all fixed under-relaxation fails. Nor does the constant-mode bound guarantee full convergence for another matrix. The tested visibility-only mismatches happened to leave the constant row-sum mode unchanged and produced radii `0.564` and `0.562`; this does not establish that visibility mismatches are intrinsically safe.

The report proposes current-albedo scaling of coarse geometric transfer, online ray harvesting and GMRES/line search. **None was tested in those scripts.** Even an exact mean albedo times mean transfer generally differs from the aggregate of their product: reflectance varies and correlates with visibility/illumination. Updating a mean removes this example's *specific uniform stale-albedo mismatch*, not all coarse mismatch or divergence. See the half-lit stone/rug counterexample in [coarse/fine coupling](../../docs/plans/t2-visual-depth/light-transport.md#35-coarsefine-and-probe-coupling-without-counting-energy-twice).

The proposed `α = argmin_α ||r − α A d||₂` is a **Euclidean residual-norm** line search, not an `A`-norm line search. With a fixed exact `A`, an exactly evaluated residual and `d`, minimizing over all real `α` includes zero and cannot increase that measured residual norm; `Ad = 0` permits no improvement, and constraining `α` must retain zero to preserve this argument. Ordinary GMRES minimizes its stated residual norm in its Krylov space under its fixed-operator/exact-arithmetic assumptions; left preconditioning can instead minimize a *preconditioned* norm, and changing/noisy operators, approximate products, stale or stochastic residual estimates, restarts and finite precision require separate analysis. A monotonic noisy estimate is not a guarantee for the true residual or eventual physical correctness. These are alternatives to qualify, not mandated safeguards.

### 2.4 Iterations are not timings

`log(0.01)/log(ρ(M))` is the e-folding estimate for reducing a pure asymptotic eigenmode by 100×, not a measured integer iteration count or a guaranteed residual-error threshold for arbitrary initial states, nonnormal operators, finite precision or stochastic solves. Per-iteration costs include fine visibility, aggregation, coarse solve, synchronization and memory. In the idealized 0.85 mode, `log(0.01)/log(0.85) ≈ 28.34`; different leakage and modal amplitudes change the result. Compare methods at matched image/transport error and whole-system cost; no GPU or Biskiq speedup follows from these radii.

### 2.5 Portal boundary fields: a different reuse opportunity

The exploration proposes a **4D portal light field** `Φ_O(p, ω)` over position `p` on an opening and direction `ω`: unlike a geometric portal used solely as a sampling guide, the retained field could both stand in as a provisional emitter into a neighboring region and guide proposals for exact scene paths. The same field need not serve both roles: a provisional emitter approximates radiance and introduces error, whereas a proposal remains unbiased only if the actual path contribution, complete sampling density/MIS and sufficient support—including where the retained field is zero or stale—are accounted for. A fallback mixture with full support can prevent missed contributions. If a proxy and actual paths are both accumulated as light, their overlapping contribution must be partitioned or subtracted, not counted twice; transmitting, reflective or multiple-crossing boundaries require a consistent definition of crossing direction, radiance and path classes. Real openings can be occluded or contain glass, irregular shapes and high-frequency light; a semantic opening is not physical visibility. The [existing portal sampling discussion](../../docs/plans/t2-visual-depth/light-transport.md#34-form-factor-harvesting-reciprocity-and-portal-guidance) covers its sampling relatives, not this retained boundary-field proposal.

The example `8 × 8` spatial bins by `8 × 8` angular bins has `4,096` entries; at three fp16 channels that is `24,576 bytes = 24 KiB` per opening, before metadata, padding, update histories, direction/position filtering, storage alignment and possible two-sided or spectral fields. Memory and refresh work scale with the number and resolution of openings. The purported sub-millisecond update and instant correct downstream lighting were not measured; a coarse proxy can miss sharp occlusion or introduce temporal lag. This is a research hypothesis, not a required architecture or a verified performance benefit.

A related Light Laboratory research opportunity is to make relevant quantities inspectable—e.g. signed residual flow, portal directional flux or separated path contributions—while labeling their resolution, estimators, uncertainty and approximation. A visualization can reveal a solver's internal representation without proving physical error or prescribing the later creative interface.

## 3. Difference transport and control variates: exactness has conditions

The earlier companion's residual equation concerns a *discrete radiosity solve*; correlated path differences are another family. On a common path measure `μ`, let `f₁` be the new path contribution, `g` a surrogate and `p` a sampling density. For an integrable target, with `p > 0` wherever `f₁ − g` is nonzero and finite estimator expectation,

```text
Ĩ = C + (f₁(X) − g(X)) / p(X),   X ~ p
E[Ĩ] = ∫ f₁ dμ + C − ∫ g dμ.
```

With deterministic `C`, unbiasedness requires `C = ∫g`; for random/adaptive caches, a sufficient design is conditional matching and valid conditional sampling, or an independently unbiased baseline with the proper expectation. Independence is sufficient in common constructions but not intrinsically necessary: correlations must be accounted for, and adaptivity can bias estimates. A lossy cache value paired with the *exact old* path integral generally leaves bias `C − I_old`. A compatible analytic surrogate whose integral is exactly the cache value, or an unbiased old estimate plus a correctly mapped old integrand, are theoretical alternatives, **not implemented or tested here**. Old and new path spaces can differ; mappings require correct change-of-measure Jacobians and coverage, including paths where correspondence fails. Moving-occluder ghost paths and missing support cannot be ignored.

A purported variance guarantee needs the **weighted** sample variables `X₁ = f₁(X)/p(X)` and `Y = g(X)/p(X)` (and must include baseline uncertainty and sample cost). For a deterministic baseline, same `p`, and finite second moments,

```text
Var(X₁ − Y) < Var(X₁)  iff  Cov(X₁,Y) > ½ Var(Y).
```

The original record's unweighted `Var(f₁ − g)` statement omits the importance weights in the general nonuniform case; even this corrected criterion is not an equal-time efficiency guarantee. Common random numbers can help but hard moving visibility boundaries, shifts with large Jacobians, weakly correlated old and new paths, or expensive tracking can increase variance. A fitted scaling coefficient has to be estimated without invalidating the estimator.

Edit volume is a guide, not a universal spatial cutoff: a changed bounce can affect remote receivers, and material, emitter, environment and visibility changes must all be represented. A sampler restricted to paths provably comprising the complete nonzero residual domain can be unbiased; otherwise use a proposal/mixture with sufficient support and correct PDFs/MIS. A first camera segment missing an edit volume is not by itself enough to prove the entire direct-light path unchanged: the shadow segment, emitter, receiver and their materials also matter. Resetting only a projected edit mask is not proof that indirect light or temporal reservoirs elsewhere remain valid.

**Literature evidence, not Biskiq validation:** [Xu et al., *Residual Path Integrals for Re-rendering*](https://doi.org/10.1111/cgf.15152) (Computer Graphics Forum 43(4), 2024) formulate path-mapped residuals and dynamic/ghost sampling; their experiments are an offline C++/Embree CPU renderer assuming an accurately rendered old frame. Global scene/camera/light changes, mapping rejection and spatially concentrated noise limit applicability. The investigative record attributes DOI `10.1145/3618385` to this paper; that DOI is a reference *inside* its bibliography, not its own DOI. Its correct DOI is `10.1111/cgf.15152` per the [Eurographics publication record](https://diglib.eg.org/items/d907a262-2b38-4e97-bf7e-2c0b38e8e02f). [Rousselle et al.](https://doi.org/10.1145/2980179.2982443) supply image-space control-variate context; neither source establishes a zero-bias constructive cache or an interactive browser result.

## 4. Reusable assemblies: separate local response from global illumination

A repeated object may share a *response operator* while receiving different incoming light at every instance. In a fixed local geometry and material configuration, let `L_in` be the full position-and-direction field crossing a boundary into an assembly, `T_in` internal propagation, and `H` boundary-to-surface transfer. If the inverse exists and there are no internal emitters,

```text
L_surf = T_in L_surf + H L_in
       = (I − T_in)⁻¹ H L_in = M_proto L_in.
```

This is a linear-transport **derivation**, not a measured implementation. The global scene still determines each instance's incident boundary field and can receive light leaving the assembly; full scene coupling generally requires boundary-to-boundary outgoing response and a global closure, not just a single inbound-to-surface multiplication. Internal emitters make the mapping affine, `L_surf = M_proto L_in + (I−T_in)⁻¹ L_e`; they are not a mathematical impossibility, but per-instance emission needs accounting. A sufficiently complete exact boundary field could represent sharp direct illumination and glossy transport; the research's **coarse** cage cannot, so the assertion that the factorization itself is physically valid *only* for indirect diffuse light is too strong.

**Resource arithmetic, not a budget:** for 4,000 scalar diffuse surface samples, 32 boundary locations and four SH L1 coefficients per location, a dense fp16 matrix has `4,000 × 128 × 2 = 1,024,000 bytes = 0.977 MiB` per prototype per scalar response. Dividing by 48 instances gives `20.83 KiB` amortized shared matrix per instance, **not** total per-instance allocation: storage and update of each boundary field, transforms, geometry, material state, visibility, preprocessing, other output channels and cache overhead are extra. Three independent color responses cost roughly 3× matrix data in this particular layout. A general RGB-to-RGB linear map needs up to nine channel blocks; ordinary non-fluorescent spectral transport is wavelength-diagonal, so a full cross-channel RGB matrix is a representation choice, not a generic physical requirement. Spectral resolution, output angular basis and input boundary position/direction resolution multiply costs; compression/SVD trades memory for reconstruction error and build/update work.

External geometry intruding into the cage or a changed prototype material/shape changes its local operator; instance transforms must correctly transport directions/normals, and nonuniform scale can alter geometry and transport. Coarse incoming basis functions can miss small lights, high-frequency occlusion and caustics; truncation and compression can yield error even if local transfer is exact. Sharing across identical assemblies is distinct from [precomputed local reconstruction from sparse global probes](https://doi.org/10.1145/3130800.3130852), which informs the local/global decomposition but does not demonstrate this proposed cage operator. It is also distinct from reusing the same baked lighting on all instances: local response can be shared while each instance's illumination and global coupling differ. Whether the extra matrix, boundary sampling and invalidation beat independent evaluation at matched error remains open.

## 5. Spatially focused computation and its costs

The fourth original script calculates 2,500 m² at 10 cm plus 100 m² at 2 cm: 500,000 samples. At 32, 54 and 96 bytes per sample it reports `15.26`, `25.75` and `45.78 MiB` respectively, before doubling. These are coefficient arithmetic, not allocations. The 54-byte L2 figure is tightly packed RGB FP16; typical GPU texture packing may instead use 56 bytes. The [ZH3 primary paper](https://www.activision.com/cdn/research/ZH3-Publication.pdf) also describes a **quantized ratio** RGB encoding at 16 bytes, not an equivalent lossless 32-byte FP16 format. Precision, gamut, filtering, gutters, padding, mipmaps, accumulation, variance, denoising, geometry and actual device limits are additional constraints; see [directional encodings](../../docs/plans/t2-visual-depth/light-transport.md#51-angular-representations) and [memory](../../docs/plans/t2-visual-depth/light-transport.md#43-memory-scheduling-and-asynchronous-consistency).

At an **assumed**, unmeasured `100–300 million` software rays/s, a 4 ms slice contains 400,000–1,200,000 rays. If the *entire relevant* footprint happened to be 5% of these samples, assigning the slice to it gives 16–48 rays/sample instead of 0.8–2.4 globally; `20×` is a division by the assumption, not an observed sampling advantage or speedup. Swept geometry, multi-bounce influence, environment changes and specular paths can make the true footprint much larger. Counting raw rays ignores ray length, divergence, shading, scheduling and concurrent renderer work. A volume grid's 7.2 million cells and a six-sided shell's 4.32 million entries likewise are illustrative discretizations, not a measured apples-to-apples quality or memory comparison.

A low-dimensional handle or time parameter can suggest where to precompute and how to prioritize progressive refinement. The investigation's bracketed `θ ± δ` proposal, hover window and motion-time tolerances are untested. Indirect transport may be smoother than direct visibility in some configurations, but smoothness, Lipschitz bounds and extrapolation accuracy do not follow generally: tiny apertures opening, moving sharp shadows, glossy paths, topology changes, drag reversals or a global Sun change are counterexamples. [Parameter-Space ReSTIR](https://doi.org/10.1145/3588432.3591512) concerns differentiable/inverse rendering; using its ideas for forward interactive dragging is an extrapolation, not its demonstrated result. Stale prediction can be a transient approximation, but its publication, cancellation, correction and cost under false intent need explicit evaluation.

### Representation candidates and research detours

- **Moving Basis Decomposition (MBD).** [Silvennoinen and Sloan (2021)](https://arisilvennoinen.github.io/Publications/mbd.pdf) compress spatially coherent, potentially high-dimensional *precomputed light-transport* signals using locally varying bases and reconstruct them in their studied real-time production setting. Applying a similar representation to illumination across a continuously edited parameter trajectory is an **extrapolation**, not a demonstrated property of MBD; re-fitting, error, visibility discontinuities and incremental update cost would need evaluation.
- **Spherical Harmonic Exponentials (SHE).** [Silvennoinen et al. (2025)](https://onlinelibrary.wiley.com/doi/10.1111/cgf.70219) factorize and reconstruct glossy reflections from environment lighting in log space, with continuous roughness and view dependence. Their reported quality and memory results are publication evidence for their tested setting, not proof of general arbitrary-path glossy transport, editable local visibility, caustics or browser performance. Quantization, update and representation costs remain scene- and implementation-dependent.
- **Deprioritized rather than disproven.** The investigative record says [portal-based path perturbation for Metropolis Light Transport](https://hi2p-perim.github.io/hotsu) was set aside because the researcher anticipated Markov-chain correlation artifacts and poor responsiveness to interactive edits. It likewise says path-space manipulation was set aside in favor of simpler artistic transport modulation and direct manipulation. These are researcher judgments, not measured comparisons or proof the methods cannot help a different use case; their full provenance and references remain in the original record.

## 6. Questions for the engineering specialist

- Which edit-aware or geometry-agnostic correspondence, if any, carries enough information for optical reuse, material coordinates and artistic representations without imposing the same validity or representation on all three? How does it treat native versus imported geometry, topology changes, ambiguous names and changed normals?
- Under measured scene distributions, which solve family or combination wins at matched error and end-to-end cost: independent incremental caching, hierarchy/coarse residuals, direct path differences, probes or prepared transport? What residual/noise/convergence norms and fallbacks remain meaningful under dynamic materials, glass, small apertures and specular transport?
- Can a cache guide or act as a control variate with a genuinely matched integral, full path support and acceptable variance? How are moving visibility, old-scene uncertainty, path mappings and concurrent updates qualified without silently biasing the result?
- Do repeated assemblies justify local-response storage and boundary/global coupling after including per-instance incident fields, rare high-frequency illumination, material variants, compression and preparation? What other forms of geometry or acceleration sharing capture the benefit at lower cost?
- Which work is useful during motion, idle and preparation, and how are stale, cancelled or partially refined results distinguished from current physical truth? What evidence establishes the response and quality users actually receive rather than assumed rays/s or iteration counts?

These choices belong to technical planning. The evidence does not decide the ultimate creative direction, UX, LF programme, architecture, or delivery sequence.
