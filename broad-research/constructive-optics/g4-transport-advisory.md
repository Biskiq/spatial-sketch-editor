# Biskiq technical advisory — Efficient and physically consistent light transport

> **Research snapshot · 22 December 2026.** The findings below refer to WS6 `dc5765f6a` and WS8 `80a630729`. Use the [downstream handoff](../../docs/plans/t2-light-and-form/g4-transport-handoff.md) for current assignments and evidence requirements. The numerical examples are exploratory. No Stage 6b acceptance follows from them.

**Scope:** G4 Stage 6b, WS6-correct, WS8 spectral integration and subsequent rendering development

**Evidence baseline:** 22 December 2026

**Disposition:** Research and implementation guidance. The investigation made no production changes.

[Executive recommendation](#1-executive-recommendation) ·
[Experiments A–H](#12-smallest-decisive-experimental-programme) ·
[Workstream priorities](#13-engineering-disposition-by-workstream) ·
[Original WS6 handoff](#14-standalone-implementation-handoff)

---

## 1. Executive recommendation

**Retain the world-space photon transport architecture. Improve the estimator, correct the geometric representation of curved optical boundaries, and make the cost of additional accuracy an explicit part of the allocation policy.**

Biskiq already has most of the difficult architectural foundations required for a high-quality progressive illumination system. The separation of incident transport from receiver response, independently selected production budgets, ordered accumulation, source-resolved fields, and dependency-aware reuse are particularly valuable.

The strongest immediate opportunities are more specific than a wholesale change of rendering algorithm.

1. **Correct the geometry used for curved optical transport.** The current forward implementation already contains Veach's adjoint correction. Adding another correction cannot resolve the silhouette problem. The court contains two explicitly authored spherical primitives. These are unusually favourable candidates for exact optical intersections.

2. **Qualify a computationally efficient scrambled Sobol implementation against the actual production kernel.** The repository already contains a credible implementation and historical evidence of variance reduction. It also contains a substantial avoidable sampling cost. Production adoption requires coordinated changes to sampling, allocation, uncertainty and ordered replay.

3. **Make uniform resolution a first-class outcome of the adaptive representation.** The adaptive forest should earn its extra work through demonstrated reductions in total error. A regular region should be inexpensive to construct, traverse and reconstruct, even while neighbouring regions remain highly adaptive.

4. **Preserve eight independent production replicates initially.** Improve the decisions made using noisy estimates through pilot-only regularization, better statistical objectives and independent calibration. Increasing replicate count everywhere has an appreciable memory cost and can undermine the benefit of randomized quasi-Monte Carlo.

5. **Replace repeated directional material integration with response-specific factorization and validated tables.** There is a stronger justification than speed alone. My numerical investigation found appreciable angular integration error in the existing 32-sample estimator, and inspection found a reciprocity issue in the partial-metal diffuse closure.

6. **Make WS8's directional receiver representation the next major architectural optimization.** Exact separable response moments can eliminate substantial event storage for ordinary coupled dielectric materials. This has greater long-term potential than optimizing individual per-hit material evaluations.

7. **Develop incremental transport before committing to a full GPU rewrite.** For interactive editing, avoiding work on unaffected transport is potentially more valuable than accelerating all transport uniformly.

### Ranked recommendations

The benefit column describes potential engineering impact. It does not represent measured Biskiq speedups.

| Priority | Recommendation | Expected benefit | Confidence | Complexity | Requalification cost | Long-term value |
|---|---|---|---|---|---|---|
| 1 | Exact intersections for authored optical spheres | Very high physical correctness and coverage | High | Medium | High | Very high |
| 2 | Finish existing per-root and spatial bookkeeping work | High runtime | High | Low–medium | Low with parity | High |
| 3 | Efficient scrambled Sobol production candidate | High, scene-dependent sampling savings | Medium-high | Medium | High | Very high |
| 4 | Regular regions within the adaptive forest | High on broad illumination | High | Medium | Medium | Very high |
| 5 | Correct receiver classification and exploit separability | Very high coverage and memory | High | Medium–high | High | Very high |
| 6 | Improve allocation and pilot uncertainty treatment | Medium–high | High | Medium | High | Very high |
| 7 | Incremental D1 assembly and operator reuse | High responsiveness, variable throughput | High | Medium | Medium | High |
| 8 | Factorized directional-albedo tables | Moderate runtime, high numerical value | High | Medium | High | High |
| 9 | Conditional sampling and photon differentials | Potentially very high on focused caustics | Medium | High | High | High |
| 10 | Correlated edit updates and hierarchical reuse | Potentially transformative editing latency | Medium | High | Very high | Very high |
| 11 | WASM/SIMD and bounded GPU compute | Potentially high after profiling | Medium | High | High | High |
| 12 | Full GPU wavefront transport, manifold sampling, learned fields | High but workload-dependent | Medium–low for Biskiq | Very high | Very high | Research |

### The central performance conclusion

The exhibition workload implies approximately

$$
\frac{140}{786432}=178\ \mu s
$$

of computation per launched path, or approximately **5,617 paths per second**.

That is a substantial optimization opportunity for a simple forward optical transport workload. However, the correct unit of performance is the cost of reaching a qualified field.

If tracing accounts for 65% of total work, doubling tracing throughput while leaving everything else unchanged gives

$$
S=\frac{1}{0.35+0.65/2}=1.48.
$$

Even eliminating that entire 65% would only give a 2.86× improvement under that workload decomposition.

A tenfold improvement in editing latency therefore requires improvements across several dimensions, especially fewer necessary paths, less setup, fewer repeated solves and reuse across edits. The current frame measurements suggest that the immediate problem is predominantly **time to useful illumination and time to convergence**, with viewport responsiveness already comparatively encouraging.

---

## 2. What the current implementation establishes

I inspected the active WS6 worktree, its branch, the GitHub PR, production code, qualification instruments, and the parked WS8 worktree.

The relevant baselines were:

| Component | Inspected state |
|---|---|
| WS6 | [`codex/ws6-correct-pipeline` at `dc5765f6a`](https://github.com/Biskiq/spatial-sketch-editor/tree/dc5765f6ae34cae76ea232035527bd5662e82b2c), [PR #637](https://github.com/Biskiq/spatial-sketch-editor/pull/637), open draft |
| WS8 | [`feat/g4-stage-6b-ws8-spectral` at `80a630729`](https://github.com/Biskiq/spatial-sketch-editor/tree/80a630729640753c4e79cfa2ebd26b456763c3f9), [PR #638](https://github.com/Biskiq/spatial-sketch-editor/pull/638), open |
| Qualification | [WS6 evidence and acceptance matrix](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/docs/qa/g4-stage-6b/ws6-correct/README.md) |
| Statistical contract | [WS6 statistics](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/docs/plans/t2-light-and-form/ws6-statistics.md) |
| Integration ownership | [Stage 6b §6.2](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/docs/plans/t2-light-and-form/g4-stage-6b.md#62-ws6-before-ws8-and-the-transferred-gates) |

The implementation agent was actively modifying the worktree during inspection. I left those changes untouched. Findings below use the pinned commits unless explicitly described as work in progress.

### Important corrections to the apparent starting point

Several items in the original PR description have been overtaken by subsequent implementation.

- Production uses one continuation kernel with bounded ordered accumulation.
- A single 16,384-root design pilot per source can receive one extension. Its replicates are divided into two groups for spatial decisions.
- The previously proposed four-pilot and fitted receiver-guide programme has already been removed after its cost proved unattractive.
- The partition selector already penalizes noisy refinement by approximately one estimated standard error.
- The estimator already separates operational terminal labels from formal qualification.
- The production RNG already avoids some repeated prefix hashing. Additional caching was being implemented during this investigation.
- Existing GGX and sheen directional-albedo tables are already built in cooperative steps.
- The D1 implementation already supports reciprocal sparse operators, residual certification, conjugate gradients and a multigrid accelerator.

Most importantly, **the sampling and physical corrections under consideration are already partly implemented**.

The repository contains:

- [`sampling-rqmc.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/g4/sampling-rqmc.ts), including nested binary scrambling and Sobol direction numbers.
- [`measure-uncertainty.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/g4/measure-uncertainty.ts), including independent-replicate uncertainty and rejection of invalid single-replicate RQMC inference.
- [`forward-scattering.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/g4/forward-scattering.ts), including Veach's forward adjoint cosine.
- [`response-compression.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/g4/response-compression.ts), including directional bins and joint low-rank receiver compression.
- [`craft-albedo.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/packages/project-model/src/materials/craft-albedo.ts), including anisotropic GGX tables with specialized parameter coordinates.
- [`craft-bsdf.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/packages/project-model/src/materials/craft-bsdf.ts), including Kulla–Conty compensation for conductors.

The correct programme is to extend and qualify these assets coherently.

### Current evidence boundaries

The checked-in [physical M2 responsiveness capture](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/docs/qa/g4-stage-6b/ws6-correct/m2-responsiveness.json) at `536b66971` records eight paired WebGPU runs, approximately 17.30 versus 17.29 ms mean frame p95, 4.3 ms cancellation p95, 3.665 seconds to first valid light and 28.282 seconds to settled refinement in that capture.

These are distinct from the newer measurements supplied in the commission. Both support the same general performance diagnosis. Neither establishes full exhibition qualification.

The current ownership decision also matters. The full-scene, matched G4-on, and exhibition Artwork witnesses have transferred to WS8 with their thresholds preserved. The matte court remains a meaningful WS6 obligation. WS7 retains final integrated acceptance.

---

## 3. Sampling efficiency and adaptive spatial estimation

### 3.1 Adopt randomized Sobol as the principal sampling candidate

#### Why it is promising

An IID photon estimator for one source and one receiver functional has the form

$$
\hat I_N=\frac1N\sum_{i=1}^N f(U_i),
\qquad U_i\sim U([0,1]^d).
$$

For independent draws,

$$
\operatorname{Var}(\hat I_N)=\frac{\sigma_f^2}{N}.
$$

The integrand includes emission sampling, proposal reweighting, scattering, visibility, wavelength, receiver membership and the receiver functional.

Randomized quasi-Monte Carlo replaces the independent vectors with collectively well-distributed vectors, randomized so that individual sample marginals remain uniform under the ideal construction.

For sufficiently regular square-integrable integrands, scrambling can produce variance substantially smaller than $O(N^{-1})$. Under stronger smoothness conditions, root-mean-square convergence can approach $O(N^{-3/2+\epsilon})$.

Those strongest rates should **never be assumed for caustic transport**. Biskiq's integrand contains many discontinuities:

- Triangle visibility and occlusion.
- Finite emitter and aperture boundaries.
- Receiver-cell membership.
- Fresnel branch selection.
- Total internal reflection.
- Proposal and caster selection.
- Roulette and path termination.
- Spectral dispersion near geometric discontinuities.

The applicable research is especially encouraging for density estimation. Ben Abdellah, L'Ecuyer, Owen and Puchhammer demonstrate that randomized QMC can substantially reduce integrated variance and mean integrated squared error of kernel density estimates while preserving the estimator's existing bias. They also show why generic theoretical bounds are poor practical predictors in higher dimensions.

Sources: [Density Estimation by Randomized Quasi-Monte Carlo](https://arxiv.org/abs/1807.06133), [Owen's 2026 RQMC survey](https://arxiv.org/abs/2608.17143), [PBRT §8.6, Sobol samplers](https://www.pbr-book.org/4ed/Sampling_and_Reconstruction/Sobol_Samplers).

#### Existing Biskiq evidence is particularly useful

The [Stage 5c experiments](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/docs/qa/g4-stage-5c/README.md) already measured:

- Approximately **2.95× fewer roots** for the adaptive RQMC arm at matched MSE with identity reconstruction.
- Approximately **1.11× fewer roots** with full-cell Neumann reconstruction.
- A wall-time regression for the pure-JavaScript scrambled implementation on inexpensive analytic sphere rays.

This is precisely the distinction the next investigation needs to preserve. A better sampler can be largely obscured by reconstruction bias, and a sufficiently expensive sampler can lose its statistical advantage.

The [Stage 6a evidence](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/docs/qa/g4-stage-6a/README.md) therefore correctly retained RQMC as experimental.

The present BVH, multi-material, multi-interaction exhibition workload deserves a new measurement.

### 3.2 Numerical experiment using the branch's actual Sobol implementation

I ran an isolated in-memory experiment using the Sobol direction-number generation and scrambling code from the WS6 branch. No source files were modified.

Each configuration used 4,096 evaluations per complete estimate and 256 independent experimental seed identities. The IID comparator was a simple independent-draw-style Xorshift32 control for the numerical experiment, separate from the production RNG.

The five integrands represented different aspects of photon sampling.

| Integrand | IID RMSE | RQMC R4 | RQMC R8 | RQMC R16 |
|---|---:|---:|---:|---:|
| Smooth $xy$ | 0.003415 | 0.0000166 | 0.0000270 | 0.0000559 |
| Circular aperture | 0.006846 | 0.001621 | 0.001706 | 0.002061 |
| Thin oblique periodic stripe | 0.001580 | 0.001388 | 0.001522 | 0.001520 |
| Tiny square aperture, area $10^{-4}$ | 0.000159 | 0.000136 | 0.000148 | 0.000144 |
| Two independent branch conditions | 0.006520 | 0.000349 | 0.000315 | 0.000347 |

The important findings are:

- Smooth, low-dimensional integrands can benefit enormously.
- The circular aperture improved by approximately **4× in RMSE** at R8.
- The narrow oblique stripe improved by only approximately **4% in RMSE**.
- The tiny aperture produced zero observations in **167 of 256 R8 runs**.
- R16 degraded the smooth and circular cases at the same total budget.

The experiment used dimensions 2, 3, 5 and 12 from the existing sampler. It is a numerical discriminator, not a physical photon simulation or a prediction of the exhibition speedup.

It does establish that a single assumed RQMC convergence multiplier would be inappropriate.

#### Consequence

**Use randomized Sobol to improve coverage of continuous sampling coordinates. Retain explicit mechanisms for rare path discovery and geometric targeting.**

They solve different problems.

---

### 3.3 Implementation strategy for progressive Sobol sampling

The current sampler has 512 dimensions, a Joe–Kuo direction-number table for the first 129 dimensions including dimension zero, and a deterministic extension.

I independently compared all 128 stored nontrivial rows with the corresponding Boost implementation of the Joe–Kuo table. The initial values and primitive polynomial encodings matched.

The existing table is suitable for the first implementation candidate.

References: [Joe and Kuo's direction-number data](https://web.maths.unsw.edu.au/~fkuo/sobol/), [Boost Sobol reference table](https://github.com/boostorg/random/blob/develop/include/boost/random/detail/sobol_table.hpp).

#### Preserve the current dimension map

The existing [`random-coordinates.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/g4/random-coordinates.ts) already makes a good first choice.

| Dimension | Purpose |
|---|---|
| 0–1 | Source position |
| 2–3 | Source direction |
| 4 | Wavelength |
| 5 | Proposal selection |
| 6 | Rejection coordinate |
| 7 | Launch guide fallback and target selection |
| $8+8b$ | Bounce proposal |
| $9+8b,10+8b$ | Scattering direction |
| $11+8b$ | Physical lobe label |
| $12+8b$ | Fresnel branch |
| $13+8b$ | Roulette |
| $14+8b$ | Split branch |
| $15+8b$ | Reserved internal coordinate |

Keep this mapping stable for the first comparison. Reordering dimensions to put the most important choices first can subsequently be measured under a new dimension-map version.

The critical properties are:

- Inactive coordinates are skipped without shifting later dimensions.
- A path ending early consumes no conceptual dimensions belonging to subsequent paths.
- Distinct rejection attempts have separate randomization identities.
- Internal reflections retain their physical event and lane identities.
- Split children receive independent or deliberately specified correlated streams.
- A sample is indexed by its absolute source-local replicate ordinal.
- Resuming a job cannot restart its Sobol prefix.

Use an immutable randomization identity of the form

$$
K=(\text{law version},\text{scene dependencies},\text{source},
\text{purpose},\text{run},\text{replicate},\text{proposal epoch}).
$$

Then

$$
u_{i,d}=\mathcal S_{K,d}(S_{i,d}).
$$

Here $S$ is the underlying Sobol coordinate and $\mathcal S$ is its randomized permutation.

The randomization must remain fixed across the entire prefix. Chunk number, worker identity, cancellation boundaries and publication count must be absent from it.

**Do not skip the first Sobol point.** Scrambling removes the special all-zero appearance while retaining the structure of the complete net. Owen demonstrates why casually dropping it can destroy important convergence properties. [On Dropping the First Sobol' Point](https://arxiv.org/abs/2008.08051).

#### Progressive scheduling

The existing WS6 schedule is unusually well suited to base-two digital nets.

- First light uses $8\times512$.
- Production begins at $8\times4096$.
- Successive production targets double.
- The current maximum of 131,072 paths per source gives 16,384 points per replicate.

Retain the 256-root ordered commit unit. Expose statistical conclusions only at balanced, sealed replicate milestones.

The first-light epoch remains a separate estimate. Its draws must not be added to the later estimate unless a future design explicitly proves that they belong to the same sampling law, support and estimation sequence.

#### Required changes in current code

Switching one sampling-law tag is insufficient.

| File | Required work |
|---|---|
| `caustic-producer.ts` | Make the estimation law explicit and versioned. Retain an independent IID pilot initially. |
| `forward-transport.ts` | Extend both producer-binding and cached-binding validation to the qualified RQMC law. |
| `ordered-prefix.ts` | Extend the IID-only admission checks at the ordered-plan and interval metadata boundaries. |
| `sampling-rqmc.ts` | Compile immutable sequence state and eliminate repeated textual hashing and tuple construction. |
| `measure-uncertainty.ts` | Retain matched-prefix and independent-randomization checks. |
| `ws6-validation-allocation.ts` | Distinguish IID root variance from replicated net variance. |
| `ws6-terminal-checks.ts` | Continue using replicate-level linear functionals. Include sampling-law provenance. |
| `relightable-store.ts` | Bind sampling law, sequence layout and randomization provenance to reuse and covariance. |

Old IID evidence should remain reproducible under its existing law.

---

### 3.4 The current Sobol implementation has a removable performance problem

The branch's `owenSeedFor(seedKey, dimension)` hashes the entire seed string when evaluating each coordinate.

Caching the sampler object does not eliminate this work.

I measured the current scalar sampling function against an in-memory equivalent that precomputed the per-dimension seed. This retained the same scrambling function and underlying direction numbers.

Median times from five small Node measurements were:

| Synthetic seed length | Existing sample | Precomputed dimension seed |
|---|---:|---:|
| 128 characters | 1.90 µs | 0.35 µs |
| 2,048 characters | 11.25 µs | 0.30 µs |
| 16,384 characters | 91.19 µs | 0.39 µs |

The generated aggregate values agreed in the tested sequences.

These are scalar microbenchmarks with synthetic identity lengths. They exclude coordinate validation, actual launch/scattering work, browser costs and production scene measurement.

Nevertheless, the implementation implication is clear.

**Compile the sampling plan once.**

A plan should provide compact numeric sequence state with:

- Precomputed root-stream hash.
- Per-dimension scramble seeds.
- Packed direction-number arrays.
- Prevalidated source and replicate indices.
- Bounded caches for child and rejection lanes.
- A separately retained full semantic identity for collision-safe verification.

The current 32-step nested scrambling remains a useful reference implementation. After prefix precomputation, compare it with Burley's faster hash-based approximate Owen scrambling and a linear matrix scramble plus digital shift.

| Construction | Advantages | Limitations |
|---|---|---|
| Existing nested prefix scramble | Strong reference and prefix structure | Relatively expensive scalar loop |
| Linear matrix scramble plus digital shift | Compact, predictable, SIMD-friendly | Different randomization properties |
| Burley-style scrambling | Designed for fast rendering implementations | Approximate nested scrambling requires independent qualification |
| Progressive multi-jittered sequences | Excellent low-dimensional progressive patterns | Less natural for long mixed-dimensional paths |
| Rank-1 randomized lattices | Attractive for particular smooth periodic integrations | Less compelling for the current variable-path and dyadic scheduling requirements |

The preferred first candidate remains **the current Sobol construction with its avoidable overhead removed**.

Sources: [Burley, Practical Hash-based Owen Scrambling](https://www.jcgt.org/published/0009/04/01/), [Christensen et al., Progressive Multi-Jittered Sample Sequences](https://doi.org/10.1111/cgf.13472).

#### Additional numerical safeguard

The hash-based scramble uses finite seeds. It approximates the independent nested permutations of the theoretical construction. Its quality, especially across replicate identities, must be validated empirically.

Test for:

- Duplicate effective scramble seeds.
- Correlations between sources and replicates.
- Poor projections in the dimensions actually used together.
- Boundary values such as exactly zero in inverse-CDF sampling.
- Exhaustion of the dimension and ordinal ranges.

Where variables require an open unit interval, use a documented conversion of digital coordinates consistent across replay implementations.

---

### 3.5 Improve guiding through conditional sampling

The existing geometry-guided launch mixture is intellectually sound.

For the base proposal $p_0$ and guided proposal $p_g$,

$$
q(x)=\frac14p_0(x)+\frac34p_g(x).
$$

For an original base-distribution contribution $f(x)$, the contribution becomes

$$
X(x)=f(x)\frac{p_0(x)}{q(x)}.
$$

The launch reweighting is bounded by four wherever the base proposal is positive.

This is valuable. It does **not** bound the complete path contribution after subsequent scattering, adjoint factors, roulette, splitting and spectral response.

The current implementation also handles overlapping proposals. Continue evaluating the full mixture density for every sampled candidate.

The foundational source remains [Veach and Guibas, Optimally Combining Sampling Techniques for Monte Carlo Rendering](https://graphics.stanford.edu/papers/combine/).

#### Recommended improvement — stratify the mixture

The existing guide uses a fallback coordinate to select base emission or a caster target, and then uses the residual coordinate for target-face selection.

A randomized Sobol coordinate already gives exact quarter allocation on appropriate dyadic prefixes for a fixed quarter threshold. This is an inexpensive first gain.

The more interesting next experiment is to assign separate local Sobol sequences to selected mixture components.

For frozen mixture weights $a_k$, proposals $p_k$, and

$$
q(x)=\sum_k a_kp_k(x),
$$

use

$$
\hat I=
\sum_k\frac{a_k}{n_k}
\sum_{i=1}^{n_k}
\frac{F(X_{ki})}{q(X_{ki})},
\qquad X_{ki}\sim p_k.
$$

The component counts $n_k$ may differ from proportional allocation without bias, provided the weights in this equation remain correct and every required component has support.

This gives the planner a way to oversample a small, consequential caster without altering its physical emission weight.

Recent research by Ho, Owen and Pan is particularly applicable. Their study of RQMC with a categorical mixture variable finds that small mixture components can deserve disproportionate sampling and that dyadic component sizes can improve convergence. [Quasi-Monte Carlo with One Categorical Variable, revised 2026](https://arxiv.org/abs/2506.16582).

##### Recommended order

1. Preserve the existing mixture and use scrambled Sobol coordinates.
2. Measure whether rare caster coverage remains the controlling limitation.
3. If necessary, test fixed conditional strata for the few dominant or rare caster groups.
4. Preserve the unrestricted complement.
5. Use deterministic dyadic allocations and immutable within-component sequence indices.
6. Include all new storage, proposal evaluation and calibration costs.

Do not create one sampler state for every triangle or guide face. That would fragment the sample budget and weaken low-discrepancy coverage.

#### More ambitious guiding

Huang et al.'s [Online Photon Guiding with 3D Gaussians for Caustics Rendering](https://arxiv.org/abs/2403.03641) is directly relevant to larger scenes. It models useful photon emission regions through spatial Gaussian mixtures and adaptive light selection.

For Biskiq, its most useful lesson is that **world-space targets can be represented compactly and transformed into emission proposals**.

A learned guide should be adopted only if:

- It amortizes across enough production work or compatible edits.
- Its complete PDF is available.
- It preserves defensive support.
- Its training data are independent of the reported estimate.
- It improves matched-time worst-case error.

The current evidence against the fitted receiver guide is sufficient reason to postpone this work.

---

## 4. Adaptive spatial estimation

### 4.1 Uniform illumination should often produce a uniform representation

The reported uniform-grid result is plausible. Adaptive discretization has costs that a regular layout avoids:

- Tree construction and maintenance.
- Irregular adjacency and support clipping.
- Discovery and refinement decisions.
- More expensive leaf addressing.
- Nonuniform reconstruction neighbourhoods.
- Additional memory traffic and metadata.
- Statistical selection error.

A sharper issue is that the current implementation reserves half the available leaves for refinement through `BASE_LEAF_SHARE = 0.5`.

This can cause the initial resolution to be coarser than the requested 0.125 m grid before the pilot has established whether focused refinement is valuable.

When illumination is smooth, that reservation can reduce accuracy and increase work simultaneously.

#### Recommended representation

Preserve the 2:1 balanced clipped receiver forest. Add a regular tile representation as a storage and execution specialization of that forest.

A chart region can consist of:

- A regular tile with implicit equal-sized leaf addresses.
- Regular tile blocks with refined children in selected locations.
- Fully explicit clipped leaves at boundaries, seams and irregular refinement.

Every logical leaf retains the same semantic contract:

$$
(\text{chart},\text{side},\text{support},\text{area},
\text{barriers},\text{level},\text{cell identity}).
$$

Regularity changes the representation of these properties and their evaluation cost.

For regular regions:

- Compute leaf addresses arithmetically.
- Use fixed-stride arrays.
- Use implicit interior neighbours.
- Apply repeated stencil coefficients directly.
- Store exceptions for cut cells and barriers.
- Reuse the same flux, covariance and publication semantics.

The index improvements already underway should be retained. The architectural addition is allowing the regular tile to avoid constructing unnecessary adaptive metadata in the first place.

#### Replace the fixed base reservation with a costed choice

Evaluate a small set of candidate base layouts using the existing pilot:

- Regular 0.125 m where admitted.
- Regular 0.25 m plus selected refinement.
- Coarser base plus focused refinement where necessary.

The planner should evaluate actual retained bytes and predicted error, including the 2:1 closure.

There is an important qualification constraint. The current [full-scene witness](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/tests/e2e/g4-stage-6b/witnesses.mjs#L552) explicitly requires `cellSizeM === 0.125`. The matte witness has a separate refinement provision.

Preserve those definitions. A coarse base cannot be reported as a 0.125 m base simply because selected leaves reach that pitch.

If the full-scene layout cannot be admitted at its required resolution, report the actual capacity deficit. A change to the acceptance contract belongs to the owner.

---

### 4.2 Refine according to expected integrated error reduction

For a cell $C$ of area $A$, with children $C_j$, define the expected extensive deposited flux by $\mu_C$.

The reduction in integrated squared projection error obtained by splitting is

$$
G_C=\sum_j\frac{\mu_j^2}{A_j}
-\frac{\mu_C^2}{A}.
$$

Equivalently,

$$
G_C=\sum_j A_j(\rho_j-\rho_C)^2,
\qquad \rho_j=\frac{\mu_j}{A_j}.
$$

This quantity is exactly zero for constant illumination. It is a natural measure of the spatial detail lost by the parent representation.

The existing [`ws6-partition-choice.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/g4/ws6-partition-choice.ts) already implements a close approximation using independent pilot halves.

For fixed independent pilot halves $a$ and $b$,

$$
\hat G_C=
\sum_j\frac{\hat\mu_j^{(a)}\hat\mu_j^{(b)}}{A_j}
-\frac{\hat\mu_C^{(a)}\hat\mu_C^{(b)}}{A}
$$

avoids the upward noise bias associated with squaring a single noisy estimate.

This is a good foundation.

#### Improve its uncertainty penalty

The current implementation estimates a penalty using individual child variances. It does not fully capture the covariance structure of the contrast.

For a child flux vector $x$, define

$$
H=\operatorname{diag}(1/A_j)-\frac{\mathbf1\mathbf1^\top}{A}.
$$

Then

$$
G=\mu^\top H\mu.
$$

For independent equal-covariance pilot halves with covariance $V$,

$$
\operatorname{Var}(x_a^\top Hx_b)
=
2\mu^\top HVH\mu+
\operatorname{tr}(HVHV).
$$

This formula includes the effects of:

- A root depositing in several children.
- Negative correlation from mutually exclusive landings.
- The common parent mass.
- Dependence between neighbouring child contrasts.

A small four-child covariance matrix is enough for this local decision.

The pilot can calculate it by aggregating the complete contribution of each root before forming the outer product. Compute these statistics during partition selection and release them afterwards.

A stronger operational split score is

$$
S_C=
\hat G_C
-\kappa\hat\sigma_{G_C}
-\Delta V_C
-\lambda_M\Delta M_C
-\lambda_T\Delta T_C.
$$

Here:

- $\Delta V_C$ is the predicted increase in production sampling noise.
- $\Delta M_C$ is the incremental admitted memory.
- $\Delta T_C$ is the setup, deposition and reconstruction cost.
- $\kappa$ is calibrated on development fixtures.

A value of $\kappa=1$ is an appropriate initial control because it preserves the current policy's general intention.

This remains a planning score. It is not a formal lower confidence bound unless independently calibrated as such.

#### Two important implementation details

**Account for actual coverage.** The current recursive planning code uses proportional child areas below the initial split and a minimum area fraction. Exact clipped support is subsequently established during construction. Where slivers and clipped supports determine the decision, the planner should use a better area estimate or defer the split until the exact coverage is known.

**Charge closure costs.** A split nominally adds three leaves. Balance enforcement may split neighbours too. Evaluate the actual marginal closure cost for promising candidates instead of relying solely on a constant price per split.

The strongest practical implementation is a two-pass decision. Generate inexpensive potential gains, then evaluate the actual closure and resource impact only for the highest-ranked candidates.

---

### 4.3 Jointly allocate spatial resolution and production roots

At a fixed mesh, the IID integrated noise objective is approximately

$$
V=\sum_s\frac{g_s^2V_s}{N_s},
$$

where $V_s$ includes area-normalized per-root second moments, and $g_s$ is the source gain relative to its stored gain.

With per-root cost $c_s$, minimizing variance subject to a cost budget yields

$$
N_s\propto |g_s|\sqrt{\frac{V_s}{c_s}}.
$$

The current field allocator already approximates this through dyadic marginal decisions.

However, it uses a work proxy based on the number of interactions and guide boxes. That proxy cannot fully distinguish a simple mirror hit from a craft-material hit, a complex receiver lookup, or expensive spectral processing.

#### Recommended improvement

Fit deterministic cost coefficients from profiling data for:

- Launch and guide evaluation.
- BVH traversal.
- Surface evaluation by material class.
- Receiver deposition.
- Root closure.
- Moment reduction.
- Reconstruction and publication.

Use a versioned, frozen model for a particular device tier. Record actual times for future calibration. Avoid directly letting noisy wall-clock measurements alter replay decisions.

For RQMC, fit the empirical risk law

$$
V_s(N_s)\approx a_sN_s^{-\beta_s}.
$$

The exponent must reflect the actual estimator and functional.

For a fixed replicate count, the corresponding allocation is

$$
N_s\propto
\left(\frac{\beta_s g_s^2a_s}{c_s}\right)^{1/(\beta_s+1)}
$$

when the exponents are common apart from the explicit source coefficients. With differing exponents, solve the one-dimensional Lagrange multiplier equation or use dyadic marginal gains.

The incremental decision becomes

$$
\Delta_s=
\frac{V_s(N_s)-V_s(2N_s)}
{C_s(2N_s)-C_s(N_s)}.
$$

This formulation works for IID and RQMC.

A conservative implementation can use premeasured convergence classes for broad diffuse transmission, sharp focusing, rough transmission, restricted aperture and spectral dispersion. It should revert to conservative predictions where the class or evidence is ambiguous.

#### Improve the objective itself

The current field target of 15% raw relative RMS noise presumes that reconstruction removes approximately two-thirds of it.

That relationship can change considerably between IID and RQMC, or between broad illumination and high-frequency caustic peaks.

The planner should eventually estimate noise after the frozen reconstruction operator.

For linear reconstruction $K$, covariance $\Sigma$, and a functional $l$,

$$
\operatorname{Var}(l^\top Kx)=l^\top K\Sigma K^\top l.
$$

The full covariance matrix is unnecessary. Apply the same reconstruction to a small set of pilot replicate fields or evaluate selected functionals with the adjoint operator.

This measures the uncertainty actually relevant to the user-visible result.

---

### 4.4 Preserve the reconstruction operator initially

The existing four-step Neumann reconstruction is a defensible choice.

Each implicit step solves

$$
(M+L/4)x_{k+1}=Mx_k,
$$

where $M$ represents covered areas and $L$ is the weighted connectivity Laplacian.

For symmetric nonnegative conductances and properly disconnected barriers,

- Constants are preserved.
- Integrated flux is preserved.
- Physical nonnegative inputs remain nonnegative under an exact solve.
- Disconnected supports remain isolated.

These are valuable properties for caustic transport.

The familiar sixth-root bandwidth law follows from the approximate two-dimensional density-estimation risk

$$
\operatorname{AMSE}(h)
\approx ah^4+\frac{b}{Nh^2},
$$

giving

$$
h_\star=\left(\frac{b}{2aN}\right)^{1/6}.
$$

Under RQMC, that variance law can change. A more general empirical model is

$$
\operatorname{AMSE}(h,N)
\approx ah^4+bN^{-\beta}h^{-\gamma},
$$

with

$$
h_\star\propto N^{-\beta/(4+\gamma)}.
$$

The practical recommendation is to retain the existing bandwidth schedule during the first sampling comparison. Then refit it using independent experiments under the selected sampling law.

Do not assume a smoother-looking field has lower physical error. Measure the five-term decomposition already specified in WS6.

On genuine discontinuities and sharply focused caustics, local Taylor-based smoothness assumptions can fail. Maintain separate error and resolution evidence for those classes.

---

## 5. Physically consistent curved-surface transport

### 5.1 The forward Veach treatment is already present

This is the most important physical finding.

The implementation in [`forward-scattering.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/g4/forward-scattering.ts#L219) already calculates

$$
C_{\mathrm{adj}}=
\frac{|n_s\cdot\omega_o|}
{|n_g\cdot\omega_o|}
|n_g\cdot\omega_i|.
$$

The convention here follows the current code. The direction $\omega_o$ points back toward the previous vertex, while $\omega_i$ is the sampled outgoing direction of the forward walk.

The forward multiplier is

$$
W=\frac{f_s(\omega_o,\omega_i)C_{\mathrm{adj}}}{p(\omega_i)}.
$$

The corresponding camera estimator uses the shading-frame cosine appropriate to the radiance convention.

This follows the nonsymmetric scattering treatment in [Veach's thesis, Chapter 5, especially §5.3](https://graphics.stanford.edu/papers/veach_thesis/thesis-bw.pdf#page=176).

The branch also correctly uses importance-mode dielectric sampling for the forward walk and radiance-mode sampling for the camera walk.

**Applying Veach's factor again would be incorrect.**

#### What the adjoint correction accomplishes

It makes the forward and adjoint transport operators correspond under the chosen shading-normal model.

It does not establish:

- That the interpolated normal describes a physically realizable interface at that position.
- That the geometric and shading hemispheres agree.
- That a refracted ray enters the medium indicated by its sampled event.
- That the resulting material response is passive under every normal configuration.
- That the estimator has manageable variance.

These are independent requirements.

### 5.2 Why the silhouette problem persists

Consider

$$
\epsilon=|n_g\cdot\omega_o|.
$$

Near a geometric silhouette, $\epsilon\to0$.

If the shading normal is tilted by a finite amount, $|n_s\cdot\omega_o|$ may remain appreciable. Consequently,

$$
C_{\mathrm{adj}}\sim O(1/\epsilon)
$$

where the outgoing geometric cosine remains finite.

A geometrically valid cosine-weighted input distribution can then give a local second-moment contribution proportional to

$$
\int_0^\delta
\epsilon\left(\frac1\epsilon\right)^2d\epsilon
=
\int_0^\delta\frac{d\epsilon}{\epsilon}.
$$

This illustrates the potential for extremely heavy tails. Whether the full integral diverges depends on the actual BSDF, sampling PDF and geometric support.

The current epsilon check prevents numerical division by an almost-zero denominator. It does not regularize the underlying scattering model.

This is consequential for sampling, rare-path bounds and stopping. A better sampler cannot reliably compensate for an ill-conditioned physical model.

#### The observed refusal rate

The supplied count gives

$$
2368/138177=1.7137\%.
$$

The current [`eye-transport.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/g4/eye-transport.ts#L900) uses `shading-leak` for several distinct cases:

- Incoming direction below the shading normal at a dielectric.
- Dielectric reflection or transmission inconsistent with geometric crossing.
- Incoming direction below the shading normal at an opaque surface.
- Opaque scattering below its geometric side.

The [court fixture](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/tests/e2e/g4-stage-6b/exhibition.ts#L755) contains:

- A polished metal sphere of radius 0.38 m.
- A polished mirror panel.
- A glass sphere of radius 0.34 m.
- The matte Artwork.

The aggregate refusal count cannot establish that the glass sphere alone is responsible.

**The first diagnostic should partition refusals by occurrence, material, event, path depth, and geometric/shading sign disagreement.**

Also record the angular normal mismatch and quantiles of the adjoint multiplier.

---

### 5.3 Numerical experiment on the geometric cause

I constructed an isolated two-dimensional optical analogue.

Parallel rays intersect regular polygons inscribed in a unit circle. At each hit, the shading normal is the normalized position, corresponding to interpolation of the circular vertex normals. The actual geometric normal is the polygon edge normal.

I measured reflection hemisphere disagreement, angular deviation from the true circle, and the forward adjoint multiplier for accepted reflections.

Each polygon used 800,000 incident rays across 16 angular phases.

| Polygon segments | Refused geometric hits | Maximum observed accepted multiplier | Faceted reflection RMS angular error |
|---:|---:|---:|---:|
| 12 | 2.300% | 31.3 | 17.30° |
| 24 | 0.573% | 31.6 | 8.66° |
| 48 | 0.146% | 28.5 | 4.33° |
| 96 | 0.0345% | 21.3 | 2.17° |
| 192 | 0.0075% | 11.7 | 1.08° |

This experiment is deliberately simple. It does not reproduce the court optics or its camera.

Three conclusions are nevertheless useful.

1. Geometry refinement reduces geometric disagreement rapidly.
2. Even when disagreement becomes infrequent, individual accepted contributions can remain strongly amplified.
3. Replacing the interpolated normal with the facet normal removes the normal disagreement but can introduce appreciable optical angular error relative to the intended curved surface.

The strongest solution for known curves is to represent the correct interface itself.

---

### 5.4 Preferred solution for the court — shared exact sphere intersections

The two court spheres are authored primitives. Their semantic geometry is known.

A sphere centred at $c$, with radius $R$, intersects a ray $o+td$ through

$$
a=d\cdot d,\quad
b=2d\cdot(o-c),\quad
c_0=(o-c)\cdot(o-c)-R^2.
$$

Solve

$$
at^2+bt+c_0=0.
$$

Use a numerically stable quadratic solution, with a separately handled repeated-root case,

$$
q=-\frac12\left(b+\operatorname{copysign}(\sqrt{b^2-4ac_0},b)\right),
$$

$$
t_0=q/a,\qquad t_1=c_0/q.
$$

Compute the outward geometric normal from the exact surface point,

$$
n_g=\frac{p-c}{R}.
$$

For a smooth, unperturbed sphere,

$$
n_s=n_g.
$$

The adjoint correction then reduces to the ordinary outgoing geometric cosine. The normal disagreement responsible for this class of refusal disappears by construction.

#### Implementation constraints

Introduce the analytic primitive as an authoritative optical representation within the existing geometry and query infrastructure.

The shared intersection must serve:

- Forward caustic transport.
- G3 eye transport.
- Dielectric admission and boundary classification.
- Visibility and shadow queries.
- Relevant D1 exchange and chord queries.
- Medium initialization and exit classification.
- Replay and dependency identities.

An enclosing BVH bound remains useful. It must conservatively contain the analytic primitive.

Do not use a triangle hit as a prerequisite for testing the sphere. An inscribed mesh can miss real sphere intersections near its silhouette.

For transformed spheres, trace in object space without renormalizing the transformed direction unless the ray parameter is corrected. Transform the normal using the inverse transpose and preserve orientation under mirrored transforms.

The existing [`solid-exit-table.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/optics/solid-exit-table.ts) already contains an analytic sphere specialization for a different optical task. It provides a useful implementation precedent. Its approximate admission tolerances should not automatically become physical transport tolerances.

Use robust interval or error-bounded intersection arithmetic at tangent configurations. [PBRT §6.2, Spheres](https://www.pbr-book.org/4ed/Shapes/Spheres) and [§6.8, Managing Rounding Error](https://www.pbr-book.org/4ed/Shapes/Managing_Rounding_Error) provide suitable reference implementations.

#### Why this is preferable

The approach simultaneously improves:

- Surface position.
- Surface normal.
- Reflection direction.
- Refraction direction.
- Optical path length.
- Beer absorption distance.
- Internal reflection classification.
- Traversal cost for eligible primitives.

It introduces a geometry representation change, requiring independent qualification. It must not silently substitute an ideal sphere for a fixture or imported object whose actual authored shape is a tessellated mesh.

---

### 5.5 Other authored curved geometry

For native parametric Forms, derive optical refinement from surface curvature and acceptable optical deviation.

For a local radius $R$, chord length $l$, and small angle, the approximate sagitta is

$$
\delta_p\approx\frac{l^2}{8R},
$$

while the maximum normal deviation is approximately

$$
\delta_n\approx\frac{l}{2R}.
$$

A reflected direction changes by approximately twice the normal deviation. At receiver distance $D$,

$$
\delta_x\approx 2D\delta_n.
$$

For example, limiting reflection displacement to 5 mm at a receiver 2 m away requires a normal error of approximately

$$
\delta_n\lesssim0.00125\ \text{rad}
\approx0.072^\circ.
$$

This illustrates why meshes sufficient for visual rasterization can be inadequate for a sharply focused optical transport calculation.

For refraction, differentiate Snell's law,

$$
\eta_i\sin\theta_i=\eta_t\sin\theta_t,
$$

giving

$$
\frac{d\theta_t}{d\theta_i}
=
\frac{\eta_i\cos\theta_i}
{\eta_t\cos\theta_t}.
$$

Near the critical angle, the denominator becomes small. Refraction can be much more sensitive than the reflection approximation suggests.

#### Recommended geometry hierarchy

1. Exact quadrics for admitted spheres, cylinders, cones and other appropriate analytic surfaces.
2. Evaluated curved patches with bounded intersection error for native parametric surfaces.
3. Shared adaptive tessellation driven by optical error for remaining native geometry.
4. Certified mesh geometry for imported objects.

Refinement must respect the same seam, topology and medium contracts as the rest of V1.

Do not refine based only on the current camera silhouette. G4 is retained in world space. Geometry suitable for a particular eye position may be unsuitable for a distant source or another camera.

---

### 5.6 Arbitrary imported meshes

Imported meshes present a fundamental distinction. Smooth vertex normals alone do not uniquely define the physical shape between vertices.

There are three defensible interpretations.

#### A. The polygonal surface is the physical boundary

Use its geometric normal for the macroscopic dielectric interface.

This yields physically consistent transport for that polygonal object, subject to valid topology and a correct BSDF. Optical faceting is a real consequence of the represented shape.

Use this as a reference arm and, where the object is intentionally faceted, as the production representation.

#### B. The mesh represents a specified smooth surface

Where import semantics or explicit author intent provide a subdivision surface, spline or other smooth representation, evaluate that surface or a geometrically certified approximation.

Phong tessellation and PN-style patches are plausible reconstruction mechanisms, although arbitrary vertex normals can create folds, overlaps, discontinuities or altered thickness. They require edge continuity, injectivity and watertightness tests.

[Ogaki and Tokuyoshi, Direct Ray Tracing of Phong Tessellation](https://yusuketokuyoshi.com/papers/2011/Direct%20Ray%20Tracing%20of%20Phong%20Tessellation.pdf) is a useful starting point.

#### C. The normal variation describes unresolved microstructure

For opaque appearance perturbations, investigate microfacet-based normal mapping.

Schüßler et al. construct a geometrically compatible microsurface using a desired facet and an additional compensating facet whose combined projected area agrees with the macrogeometry.

This addresses important normal-mapping problems through a defined scattering model. It changes the material interpretation and requires consistent masking, visibility, forward and reverse PDFs.

[Microfacet-based Normal Mapping for Robust Monte Carlo Path Tracing, particularly the surface construction and sampling sections](https://cg.ivd.kit.edu/publications/2017/normalmaps/normalmap.pdf).

For closed refractive solids, do not assume that this automatically resolves medium transitions, internal interfaces and multiple transmission. A transmissive extension needs separate physical derivation and qualification.

#### Treatments I would reject as default fixes

- Clamping the adjoint multiplier.
- Repeatedly resampling until the hemisphere test passes.
- Selecting the geometric or shading normal according to which makes the sampled event pass.
- Allowing an inconsistent reflected ray to cross a dielectric boundary.
- Reclassifying a transmission as a reflection after sampling.
- Blending normals solely according to the arriving ray without deriving the corresponding reverse law.
- Counting rejected transport as physical absorption without separately accounting for its omitted contribution.

These can improve apparent coverage while introducing bias or physically inconsistent energy accounting.

---

### 5.7 Required physical evidence

For every supported geometry model, test:

1. **Reflection and transmission support.** Zero incorrect geometric hemisphere transitions.
2. **Medium-stack consistency.** Entry, exit, nested solids, internal total reflection, and mirrored transforms.
3. **Matched-index invariance.** An index-matched nonabsorbing boundary has no artificial optical response.
4. **Forward–adjoint agreement.** Compare flux transfers in reversed arrangements with the appropriate refractive measure conversion.
5. **Furnace and flux tests.** Include rough and smooth materials, grazing sweeps and both sides of an interface.
6. **Path-length accuracy.** Verify Beer attenuation against analytic sphere and slab lengths.
7. **Tail diagnostics.** Quantify extreme weights, mass fractions and sensitivity to the grazing cutoff.
8. **Court qualification.** All existing per-pixel gates must pass without weakening refusal.

A forward path whose sample weight exceeds one is not automatically nonphysical. Importance weights, proposal ratios, roulette and adjoint conversions can all produce individual values above unity. Passivity must be tested on the physical scattering integral and appropriately weighted transport.

The current forward dielectric implementation separately computes its BSDF weight and adjoint-adjusted weight. Preserve that distinction.

---

## 6. Statistical reliability and stopping

### 6.1 Retain eight replicates for the first production comparison

The current replicate estimator is correct for independently randomized, equal-sized replicate estimates.

Let $Y_r$ be the normalized result from replicate $r$.

$$
\bar Y=\frac1R\sum_rY_r,
$$

$$
\widehat{\operatorname{Var}}(\bar Y)
=
\frac1{R(R-1)}
\sum_r(Y_r-\bar Y)^2.
$$

For a vector-valued measurement,

$$
\widehat{\Sigma}_{\bar Y}
=
\frac1{R(R-1)}
\sum_r(Y_r-\bar Y)(Y_r-\bar Y)^\top.
$$

These formulas remain appropriate for RQMC at the independent-randomization level. The points within a single net are dependent.

#### How noisy is R8?

Even under the optimistic assumption of normally distributed replicate estimates,

$$
\frac{\operatorname{SD}(s^2)}{\sigma^2}
=
\sqrt{\frac2{R-1}}.
$$

| Replicates | Relative SD of estimated variance | Approximate relative SD of estimated SE |
|---:|---:|---:|
| 4 | 81.6% | 40.8% |
| 8 | 53.5% | 26.7% |
| 16 | 36.5% | 18.3% |
| 32 | 25.4% | 12.7% |

The last column uses a local approximation and can be considerably worse under skewness or rare events.

With R8, the normal-theory 95% interval for the underlying standard deviation is approximately $0.66s$ to $2.04s$.

Consequently, a raw estimated SE near a decision boundary is a weak basis for choosing between expensive designs.

#### Why increasing R globally is expensive

Suppose one randomized net of size $n$ has variance $an^{-\beta}$.

At fixed total sample count $N=Rn$,

$$
\operatorname{Var}(\bar Y)
=
aN^{-\beta}R^{\beta-1}.
$$

When $\beta=1$, increasing R has no idealized point-estimate penalty.

When $\beta>1$, increasing R decreases the number of points per net and increases the final estimator variance.

There is also a substantial storage penalty. The WS6 logical arena evidence records approximately 20.25 MB at R8 and 34.18 MB at R16 for its four-source example.

**Keep R8 as the working compromise.** Use R16 as a development comparator and consider substantially more independent replicates for narrowly scoped offline scalar qualification where memory is inexpensive.

---

### 6.2 Separate pilot planning, operational status and formal acceptance

Biskiq's current statistical architecture is already unusually cautious. Retain three separate purposes.

| Purpose | Permitted evidence | Output |
|---|---|---|
| Planning | Independent pilot draws, previous compatible calibration | Partition, guide, source count, bandwidth |
| Operational status | Frozen production milestones | First light, refining, settled, limited, withheld |
| Formal acceptance | Independent complete runs and references | Numerical acceptance, failure or inconclusive |

A production terminal check may report `limited`. It should not repeatedly inspect the same estimate and decide whether another round is needed until it happens to pass.

The current [statistics study](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/docs/qa/g4-stage-6b/ws6-correct/statistics.mjs) already demonstrates a boundary false-pass rate of approximately 11.93% under repeated looks, reduced to 2.53% with independent frozen-budget measurement.

That is strong evidence for retaining the current separation.

#### An additional issue in the adaptive pilot

The current design pilot divides eight replicates into two groups and takes a second wave if the first wave has insufficient caster evidence.

This preserves independence from production. However, the two halves of the final pooled pilot are no longer generally independent after conditioning on a shared stopping decision.

The cross-product spatial gain estimator's exact unbiasedness argument assumes fixed independent halves.

I evaluated a simplified example matching the current wave size and evidence threshold.

- First wave of 16,384 roots.
- Independent Bernoulli caster hits with probability $64/16384$.
- Equal weights, so ESS equals the hit count.
- Second wave triggered below 64 hits.
- Combine both waves when an extension occurs.

Exact binomial summation gives:

| Quantity | Result |
|---|---:|
| Probability of stopping after the first wave | 51.67% |
| Expected pooled pilot mean relative to truth | 1.02485 |
| Expected cross-product of pilot-half means relative to truth squared | 1.04913 |

This is a simplified planning example. The full spatial contrast can behave differently, and there is no demonstrated 4.9% bias in the production image.

It does establish that the pooled pilot's estimates should not be described as strictly unbiased without qualification.

#### Recommended treatment

For the first iteration:

- Retain the existing extension and production independence.
- Treat pilot risk and gain estimates as heuristic selection quantities.
- Evaluate their decision quality through complete repeated runs.

For the statistical improvement arm:

- Use the fixed first wave to compute the primary cross-product split scores.
- Use the extension for weak-support discovery and separately identified corroboration.
- Alternatively, reserve a fixed independent decision subset whose inclusion never depends on its own statistics.

Avoid restoring four separate pilots unless an experiment demonstrates that their additional computation is justified.

---

### 6.3 Stabilize variance estimates without falsifying uncertainty

Operational planning benefits from regularization.

Consider a local variance estimate $s_C^2$ with effective degrees of freedom $\nu_C$. Estimate a contextual variance $v_0$ from comparable supports, within the same source, material, path and illumination regime.

An inexpensive shrinkage estimator is

$$
\tilde v_C=
\frac{\nu_Cs_C^2+\nu_0v_0}
{\nu_C+\nu_0}.
$$

With R8, $\nu_C=7$ for replicate-level normal approximations. A small $\nu_0$ can stabilize the noisiest estimates.

Use it for:

- Prioritizing candidate splits.
- Selecting allocation classes.
- Identifying when a larger pilot is worth its cost.
- Reducing the instability of predictions across neighbouring smooth cells.

Never use it as a replacement for the raw reported uncertainty without independent calibration.

Important constraints:

- Avoid pooling across barriers and chart discontinuities.
- Avoid pooling rare focused caustics with broad smooth light.
- Keep raw variance, absolute contribution, maximum root and occupancy diagnostics.
- Do not force zero-observation regions to become low-variance regions.
- Use robust measures such as median absolute deviation or leave-one-replicate-out sensitivity as diagnostics of instability.

Sakai et al.'s 2025 [Statistical Error Reduction for Monte Carlo Rendering](https://www.cg.tuwien.ac.at/research/publications/2025/sakai-2025-stater/) provides recent evidence that denoising the variance estimate itself can improve adaptive sampling. Its results concern image-space rendering, so the Biskiq adaptation requires separate validation on world-space supports.

#### Heavy tails

Median-of-means and robust M-estimation can help with heavy-tailed scalar estimation where the necessary moment assumptions hold.

For eight replicates there are too few groups for them to serve as a universal reliable solution.

Moreover, replacing a linear source mean with a robust nonlinear estimator would alter predictable source recombination and covariance semantics. In this architecture, robust diagnostics and better proposals are preferable to silently clipping or replacing the physical mean.

---

### 6.4 Rare path detection requires separate evidence

The numerical Sobol experiment demonstrates the problem starkly.

For the rare square aperture, the R8 Student interval covered the actual integral in only 89 of 256 experiments, approximately 34.8%, even though the aggregate estimated SE across runs was of approximately the correct magnitude.

Many individual estimates and their sample variances were exactly zero.

For IID Bernoulli observations, zero successes in $N$ independent trials provide a one-sided confidence bound

$$
p_U=1-\alpha^{1/N}.
$$

At 95% confidence,

$$
p_U\approx \frac3N.
$$

For illustration:

| Independent samples with no event | Approximate 95% upper probability |
|---:|---:|
| 16,384 | $1.83\times10^{-4}$ |
| 32,768 | $9.14\times10^{-5}$ |
| 131,072 | $2.29\times10^{-5}$ |

If every occurrence has a physically proven contribution bound $B$, the missing expected contribution can be bounded by $Bp_U$.

This requires genuinely independent trials and a valid contribution bound. Applying the same formula to all the points in a scrambled Sobol net is invalid.

An independent-randomization bound at R8 would be much weaker. Eight zero-event replicate observations alone permit a 95% upper probability of roughly 31% that a fresh net would detect the event.

#### Recommended rare-path architecture

Keep the production sampler optimized for accuracy. Maintain a separate rare-path evidence channel consisting of:

1. Analytic support proofs where possible.
2. Deterministically enumerated important caster and path categories.
3. Independent IID probes where a root-count probability bound is required.
4. Targeted conditional sampling for low-probability categories.
5. Bounded contribution analysis for known sparse classes.
6. Explicitly unresolved status where neither physical exclusion nor statistical evidence establishes the missing mass.

The existing requirements for minimum positive roots, dominant-root fraction and caster ESS remain useful warning screens.

Under RQMC, ESS computed from weights remains a useful concentration diagnostic. It cannot be interpreted automatically as an independent effective sample count.

---

### 6.5 Confidence intervals and qualification under RQMC

The statistical literature supports replicate-level Student intervals as useful practical approximations for many RQMC applications. It also documents important failures under skewness.

L'Ecuyer, Nakayama, Owen and Tuffin found conventional replicate-level Student intervals more reliable than the bootstrap alternatives they evaluated. That is relevant to development diagnostics, with no general guarantee of correct R8 coverage. [Confidence Intervals for Randomized Quasi-Monte Carlo Estimators](https://www.informs-sim.org/wsc23papers/037.pdf).

Recent work on [Empirical Bernstein and Betting Confidence Intervals for RQMC](https://arxiv.org/abs/2504.18677) develops an important complementary result. Optimal replication for a rigorous bounded confidence interval can be very different from optimal replication for minimum point-estimate variance.

This supports separate budgets for rendering and qualification.

#### Preserve the existing formal programme

Retain:

- 200 independent complete calibration updates for each qualifying configuration.
- The predeclared prediction-score ranks.
- Fresh 32-run phase-specific acceptance.
- Independent reference uncertainty.
- The requirement that unresolved rare modes prevent qualification.
- The distinction between nonlinear full-publication metrics and linear replicate metrics.

For a changed sampling law, rerun the affected calibration.

For peak height, FWHM, centroid distance, p95 error, and nonlinear display projection, evaluate the complete pooled publication of each run. Neither the maximum of the grand average nor the mean of eight small-replicate maxima estimates the same quantity.

#### If sequential stopping is eventually required

A valid sequential confidence sequence is possible when its independence, boundedness or conditional moment assumptions hold.

[Howard et al., Time-uniform, Nonparametric, Nonasymptotic Confidence Sequences](https://arxiv.org/abs/1810.08240) provides the appropriate framework.

For Biskiq, the simplest admissible experimental design would use independent complete batches or independently scrambled nets as the sequential units.

Nested expansions of the same eight scrambled nets are not independent batches. A confidence sequence also does not automatically eliminate bias in the reported stopped point estimate.

I would preserve frozen production budgets for WS6 and WS8.

---

### 6.6 Spectral covariance and relighting

For a source $s$, let $X_{sr}$ be a complete replicate vector containing the relevant field, spectral or directional response moments.

If source randomizations are independent,

$$
\mu(g)=\sum_s g_s\mu_s,
$$

$$
\Sigma(g)=\sum_s g_s^2\Sigma_s.
$$

For a linear spectral or receiver transform $A$,

$$
\Sigma_{\mathrm{out}}=A\Sigma A^\top.
$$

If random numbers are shared across sources, the covariance includes all cross-source terms,

$$
\Sigma(g)=\sum_{s,t}g_sg_t\Sigma_{st}.
$$

The current independence design is preferable because it keeps source recombination economical.

A spectral measurement must preserve the common randomness between signed spectral channels, descendants and directional contributions. A wavelength drawn once for a path must remain coherent with dispersive refraction, absorption and the receiver response.

The existing WS6 pilot uses absolute channel weights for ranking. That is sensible for importance discovery. WS8 must additionally provide actual signed measurements for the variance and error of the physical projected quantity. Absolute-score uncertainty is a different estimand.

Finally, relighting can move a caustic peak between leaves. For exact fast gain changes, preserve the frozen linear field. For confidence about the new peak, inspect the recombined field and evaluate the necessary candidate-region evidence, or issue the existing redesign requirement.

---

## 7. Repeated material-response integration

### 7.1 The present estimator is expensive and has measurable numerical error

In [`forward-walk-handlers.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/g4/forward-walk-handlers.ts#L69), `computeOpaqueDirectionalAlbedo` currently uses:

- An analytic or tabulated response for simple and coupled dielectric materials.
- 32 visible-normal samples for the non-craft, coloured Schlick specular case.
- 64 sampled evaluations for the craft case.

These quantities participate in passivity decisions, expected specular allocation and energy ledgers.

They are not merely visual approximations.

#### Numerical experiment on the existing 32-sample rule

I used the branch's actual GGX alpha, visible-normal sampler, Smith masking and reflection primitives.

For an isotropic surface, the physical directional albedo must be invariant under azimuthal rotation at fixed incident cosine.

I evaluated the current deterministic 32-sample rule at 32 azimuths and compared it with much denser integration.

| Roughness | Incident cosine | $F_0$ | 32-sample minimum–maximum | Dense estimate |
|---:|---:|---:|---:|---:|
| 0.20 | 0.05 | 0.5 | 0.65455–0.74737 | 0.71212 |
| 0.50 | 0.20 | 0.5 | 0.41741–0.46445 | 0.47321 |
| 0.50 | 0.50 | 0.5 | 0.39521–0.41784 | 0.43981 |
| 0.80 | 0.50 | 0.5 | 0.27729–0.28961 | 0.31405 |
| 0.80 | 0.95 | 0.5 | 0.25023–0.25329 | 0.27900 |

For the central 0.50 roughness, 0.50 cosine case, I also performed independent direct hemispherical midpoint integration.

| Polar resolution | Result |
|---:|---:|
| 128 | 0.43981098 |
| 256 | 0.43980677 |
| 512 | 0.43980572 |
| 1,024 | 0.43980545 |

The dense visible-normal estimate was 0.43980632.

The agreement between the two dense integrations is strong for this example.

The current 32-point rule underestimates the same integral by roughly **5–10%**, depending on azimuth.

This is an isolated material experiment. It does not establish a corresponding error in overall exhibition illumination. It does justify treating the directional integration replacement as a numerical correctness project.

---

### 7.2 Factorize Schlick GGX exactly in $F_0$

For isotropic GGX reflection with Schlick Fresnel,

$$
F=F_0+(1-F_0)(1-\omega_o\cdot h)^5.
$$

Let

$$
w=(1-\omega_o\cdot h)^5,
$$

and let $K$ represent the remaining GGX BRDF factors.

Then

$$
f_s=K[(1-w)F_0+w].
$$

The directional hemispherical albedo is

$$
E_s(\mu,\alpha,F_0)
=A(\mu,\alpha)F_0+B(\mu,\alpha),
$$

where

$$
A=\int_\Omega K(1-w)\mu_i\,d\omega_i,
$$

$$
B=\int_\Omega Kw\mu_i\,d\omega_i.
$$

This is an exact algebraic decomposition of the existing Schlick single-scattering integral. Only the numerical integration and table interpolation introduce approximation.

The same principle is behind the BRDF integration in [Karis, Real Shading in Unreal Engine 4, Environment BRDF section](https://blog.selfshadow.com/publications/s2013-shading-course/karis/s2013_pbs_epic_notes_v2.pdf).

Biskiq should generate its own coefficients from its accepted GGX distribution, alpha parameterization, Smith model and support conventions.

Do not copy coefficients from another engine with potentially different masking or roughness definitions.

#### Recommended first table

Begin with a 64 × 64 or 128 × 64 table of two Float32 coefficients.

A 128 × 64 × 2 Float32 table occupies 64 KiB.

Use coordinates that resolve grazing behaviour and the existing perceptual roughness floor. Candidate coordinates include:

- $\sqrt{\mu}$ or a logarithmic grazing coordinate.
- A clustered roughness coordinate consistent with `craft-albedo.ts`.

Select the grid empirically through maximum interpolation error, including intermediate points.

Use bilinear interpolation with nonnegative weights. Verify at every node

$$
A\ge0,\quad B\ge0,\quad A+B\le1
$$

within a certified numerical allowance.

These inequalities preserve basic passive bounds for $F_0\in[0,1]$ under convex interpolation.

For the accepted linear RGB-to-spectrum upsampling function,

$$
E_s(\lambda)=A F_0(\lambda)+B.
$$

This avoids a new wavelength dimension for the Schlick case.

Exact dielectric Fresnel and complex conductor Fresnel require their own parameterizations.

---

### 7.3 A partial-metal reciprocity issue should be resolved before caching

Inspection of [`transport/surface.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/transport/surface.ts#L215) revealed a consequential distinction.

The non-craft partial-metal branch currently attenuates its diffuse response using an outgoing-direction-only factor.

With

$$
k(\omega)=\frac{1-E(\omega)}{1-\bar E},
$$

the implemented response takes the form

$$
f_d(\omega_i,\omega_o)=\frac{\rho}{\pi}k(\omega_o).
$$

In general,

$$
f_d(\omega_i,\omega_o)
\ne f_d(\omega_o,\omega_i).
$$

This is an intrinsic asymmetry of this particular closure. It exists even when shading and geometric normals agree.

Using the branch's existing dielectric albedo tables for roughness 0.5 and $\eta=1.5$, I obtained:

| Incident cosine | $k(\omega)$ |
|---:|---:|
| 0.1 | 0.879918 |
| 0.5 | 0.992089 |
| 1.0 | 1.023983 |

Swapping a normal and grazing direction therefore changes this diffuse response by a factor of approximately **1.164** in this example.

#### A mathematically attractive candidate

Because the cosine-weighted hemispherical average of $k$ is one by construction, the reciprocal closure

$$
f_d^\star(\omega_i,\omega_o)
=
\frac{\rho}{\pi}k(\omega_i)k(\omega_o)
$$

preserves the intended directional integrated diffuse albedo:

$$
\int_\Omega f_d^\star(\omega_i,\omega_o)
\mu_i\,d\omega_i
=\rho k(\omega_o).
$$

This is exact if the $E$ and $\bar E$ integrals are internally consistent.

It also has a separable directional response, which is highly valuable for WS8.

However, it changes angular redistribution and therefore changes the scattering model. It requires explicit physical review and comparison with the accepted craft-material mixture.

In particular, the complete directional energy must satisfy

$$
\rho k(\omega)+E_s(\omega)\le1
$$

for the admitted material parameters and physical spectral values.

If this fails, choose a physically consistent mixture of the dielectric and conductor responses or refuse the incompatible material.

Do not normalize the total silently.

#### Important D1 interaction

The Stage 6b contract explicitly states that D1 reflectance already contains the diffuse metallic weighting.

The WS8 response must apply $1-m$ exactly once. A factorization that first attenuates the stored diffuse reflectance and then applies another $1-m$ would systematically darken partially metallic surfaces.

Test $m=0,0.02,0.5,0.98,1$, including coloured conductors and representative craft surfaces.

---

### 7.4 Kulla–Conty and Turquin

The existing craft implementation already includes a Kulla–Conty-style multiple-scattering term for conductors.

Preserve it.

Let $E(\omega)$ be the directional albedo of the unit-Fresnel single-scattering lobe and $\bar E$ its cosine-weighted hemispherical mean.

The normalized missing-energy lobe is

$$
f_{\mathrm{ms}}(\omega_i,\omega_o)
=
\frac{(1-E_i)(1-E_o)}
{\pi(1-\bar E)}.
$$

Its directional integral is

$$
\int f_{\mathrm{ms}}\mu_i\,d\omega_i=1-E_o.
$$

The existing colour-dependent multiple-scattering factor is

$$
F_{\mathrm{ms}}=
\frac{\bar F^2\bar E}
{1-\bar F(1-\bar E)}.
$$

For the unlayered conductor, the complete directional response can consequently be evaluated through the Schlick coefficients and the missing-energy factor:

$$
E_{\mathrm{conductor}}=
AF_0+B+F_{\mathrm{ms}}(1-E).
$$

This is an opportunity to eliminate repeated integration while preserving the chosen compensation model.

The derivation needs to respect any component weight and the exact definition of the accepted lobe average.

Sources: [Kulla and Conty, Revisiting Physically Based Shading at Imageworks](https://blog.selfshadow.com/publications/s2017-shading-course/imageworks/s2017_pbs_imageworks_slides.pdf), [Turquin, Practical Multiple Scattering Compensation for Microfacet Models](https://blog.selfshadow.com/publications/turquin/ms_comp_final.pdf).

Turquin's simpler compensation is attractive for real-time rendering but sacrifices reciprocity in its usual formulation. Its algebra should not replace the existing reciprocal physical transport model without explicit approval.

It can remain a raster comparison where compatible with that renderer's contract.

---

### 7.5 Layering, anisotropy and cloth

For anisotropic GGX,

$$
E=E(\mu,\phi,\alpha_x,\alpha_y,\eta).
$$

The existing table implementation contains a particularly useful lesson. Uniform azimuth sampling can badly approximate extreme anisotropy. It already uses a logarithmic projected-width coordinate to address this.

Reuse that representation.

For layered surfaces with direction-dependent transmission $T$, the base contribution contains

$$
\int f_b(\omega_i,\omega_o)
T(\omega_i)T(\omega_o)\mu_i\,d\omega_i.
$$

In general this is not the product of separately integrated base and coat albedos.

Recommended hierarchy:

1. Analytic factorization of separable diffuse and compensation terms.
2. Low-dimensional tables for single GGX lobes.
3. Preintegrated directional tables per frequently used immutable material configuration.
4. Adaptive direct integration for unresolved unusual configurations.
5. Higher-dimensional compression only when demonstrated worthwhile.

Cloth sheen contains nonseparable half-vector dependence. The accepted Charlie model should retain that dependence. The current response code also includes direction-dependent maximum attenuation, which cannot generally be represented by one separable product.

#### Passivity decisions need an error enclosure

The current material guard uses a tolerance near $10^{-5}$. A table accurate to $10^{-3}$ cannot safely decide every case near that boundary.

Store an interpolation and integration error estimate $\epsilon_E$ for each table region.

For threshold $T$,

- If $\hat E+\epsilon_E\le T$, the passive verdict is supported.
- If $\hat E-\epsilon_E>T$, the failure is supported.
- Otherwise, use a more accurate evaluation or withhold.

Use analytic bounds where available and distinguish certified bounds from empirical interpolation validation.

#### Practical speed ceiling

At a measured 6% hall cost, eliminating this work completely yields

$$
S_{\max}=\frac1{0.94}=1.064.
$$

A 90% reduction yields approximately 1.057× total speedup.

This is worthwhile, particularly for numerical consistency and future material coverage. It should not displace the larger sampling, geometry and receiver objectives.

---

## 8. WS8 — The largest opportunity for economical material coverage

### 8.1 Correct receiver classification before optimizing it

The current WS6 evidence identifies a serious integration mismatch.

The WS8 checkpoint's `classifyProductionReceiverFamily` treats the default dielectric $F_0=0.04$ as effectively uncoupled Lambert when no additional authored override exists.

The accepted Stage 4a eye response treats that surface as coupled dielectric diffuse.

The resulting sequence is:

1. The producer stores Q.
2. The eye path requires U.
3. U was never collected.
4. The response is unavailable despite incident caustic light having been computed.

The recorded finding on [PR #638](https://github.com/Biskiq/spatial-sketch-editor/pull/638#issuecomment-7937050103) reports 143,244 refusals among 143,988 owned pixels in the relevant earlier exhibition witness.

This has greater practical significance than a few percentage points of tracing speed.

Use one receiver-family classification contract across collection, response, D1 coupling, publication and eye evaluation.

The [more recent WS6 integration checkpoint](https://github.com/Biskiq/spatial-sketch-editor/pull/638#issuecomment-7953012678) also identifies the single-pilot design, capacity requirements and struck-side semantics that WS8 must retain.

### 8.2 Use exact sufficient moments for separable U responses

The most promising long-term improvement is already suggested by the existing [`response-eval.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/g4/response-eval.ts#L448) implementation.

A substantial class of receivers has a response that factorizes as

$$
f(\omega_i,\omega_o,\lambda)
=
c(\lambda)a(\omega_i)b(\omega_o).
$$

For incident photon events $e$ on a fixed cell,

$$
L_o(\omega_o)
=
\frac1{NA}
\sum_e
\Phi_e\,c(\lambda_e)a(\omega_{i,e})b(\omega_o).
$$

Collect the moment

$$
M=\sum_e\Phi_e c(\lambda_e)a(\omega_{i,e}).
$$

Then

$$
L_o(\omega_o)=\frac{b(\omega_o)M}{NA}.
$$

For signed spectral output channels, retain

$$
M_k=\sum_e \Phi_e\,c(\lambda_e)
a(\omega_{i,e})w_k(\lambda_e).
$$

This is **exact for the specified separable response and fixed response dependencies**. It does not approximate the event distribution using a generic angular histogram.

The uncoupled Lambert response is the simplest example. The accepted coupled dielectric diffuse response also has separable incident and exit factors.

The existing [Stage 4 response evidence](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/docs/plans/t2-light-and-form/g4-foundations.md) already contains rank-one results for these classes.

#### Why this matters

An explicit event store has storage proportional to the number of retained events.

An exact moment store has storage proportional to

$$
O(\text{leaves}\times\text{sources}\times
\text{replicates}\times\text{response rank}).
$$

At 16,384 leaves, six sources, eight replicates, and three FP64 moments plus six packed second moments, the raw moment payload is approximately **54 MiB**, before support and lifecycle overheads.

That storage remains constant as more paths are accumulated.

#### Contract restrictions

The current WS8 programme explicitly requires explicit-U events for its joint qualification.

Accordingly:

- Complete explicit-U integration as required.
- Maintain it as the independent response reference.
- Run the exact separable moment representation as a paired comparison.
- Seek qualification of the compressed representation once the mathematical response span and replay requirements have been demonstrated.

An exact moment representation can support arbitrary exit view changes only while the incident factor and material dependencies remain fixed.

Important invalidators include roughness, IOR, wet state, anisotropy frame, position-dependent texture response, spectral model and normal geometry.

Dispersive eye-suffix replay may require information outside the fixed moment span. Those queries must retain the required events, use qualified replay or remain unsupported.

For changing spectral material coefficients, use the existing response-span analysis. Three projected RGB channels do not contain enough information to reconstruct arbitrary spectral products.

### 8.3 Procedural wood, timber and cloth

The current limitations should be treated as missing evaluable material contracts.

The economical approach is to define a deterministic host-side physical material evaluation at the actual surface address, including:

- Procedural coordinates and derivatives.
- Evaluated reflectance.
- Roughness and anisotropy.
- Fabrication tangent and struck side.
- Any compatible diffuse decomposition.
- Material revision and dependency identity.

For spatially varying Lambert components, accumulate the local material response before averaging,

$$
B_C=\frac1{NA_C}
\sum_{e\in C}\Phi_e\rho(x_e,\lambda_e).
$$

In general,

$$
\mathbb E[\Phi\rho]\ne\mathbb E[\Phi]\mathbb E[\rho].
$$

The existing D1 product-before-average rule is the right precedent.

Where procedural variations are supported through bounded bakes, measure the bake's added error separately and retain its source identity.

For cloth, retain explicit directional response or the qualified bounded angular approximation. Do not replace sheen with a diffuse colour to obtain material coverage.

---

## 9. Supporting computational bottlenecks

### 9.1 Spatial lookup, copying and validation

The active implementation agent is already addressing the largest directly measured bookkeeping costs. I would continue that work without introducing a competing architecture.

Three additional principles materially affect the design.

#### Keep rich identities outside the inner loop

The hot kernel should operate on compact numeric handles, packed typed arrays and bounded scratch storage.

Immutable full records should be constructed at ownership boundaries and for requested diagnostic witnesses.

This is compatible with the existing requirement that semantic identity and closed-root evidence remain complete.

#### Conservative spatial acceleration must preserve the narrow phase

Use a packed BVH, sorted interval sweep or hierarchical grid to generate candidate triangle overlaps. Retain the existing exact narrow-phase decisions.

The potential complexity reduction is from $O(T^2)$ toward $O(T\log T+K)$, where $K$ counts candidate overlaps.

Important requirements include conservative bounds under floating-point error, robust handling of coincident faces and slivers, and deterministic ordering of candidates.

The relevant acceptance criterion is zero missed interfering pairs against an independently enumerated smaller reference.

#### Measure allocation rate and GC separately

The WS6 evidence already demonstrates that apparently inexpensive identity bookkeeping can produce major GC pauses.

Track:

- Allocations per 1,000 roots.
- Peak live typed-array bytes.
- Heap resident growth after repeated edits.
- GC pause distribution.
- Time inside the longest uninterruptible operations.

Average throughput alone is insufficient.

---

### 9.2 Counter-based random generation

Philox and Threefry are strong candidates for the eventual production IID and auxiliary sampling backend.

The [Random123 reference implementation](https://github.com/DEShawResearch/random123) provides the established counter-based approach.

The essential property is

$$
U=G_K(\text{counter}),
$$

where a draw depends only on its immutable identity.

A compact design can encode:

- Root ordinal.
- Bounce and event dimension.
- Lane and attempt.
- Split ancestry or a bounded ancestry handle.
- Replicate, source and purpose through the key.

The mapping must be demonstrably collision-free within admitted counter ranges. Reject overflow rather than wrapping.

For JavaScript:

- Threefry's addition, XOR and rotation operations are attractive for 32-bit implementations.
- Philox requires careful unsigned high-word multiplication.
- WASM may offer a more convenient implementation for wide products and vector batches.

Use published known-answer tests and compare stream quality, throughput and statistical results.

The current prefix-caching changes should be completed first because they preserve the existing draws. A different generator constitutes a sampling-law change and reopens statistical qualification.

The same compact identity system can eventually serve Sobol scrambling, IID fallback dimensions and independent qualification probes.

---

### 9.3 D1 sparse assembly and solution

The existing D1 equation is

$$
(I-\operatorname{diag}(\rho)F)B
=
\operatorname{diag}(\rho)H_0+b_{\mathrm{caustic}}.
$$

The current implementation already symmetrizes exchange areas, balances row masses, constructs a sparse operator, and estimates a true-residual error certificate.

The main opportunity is to reduce repeated construction and eliminate long synchronous steps.

#### Preferred implementation sequence

##### 1. Separate operator topology, values and right-hand sides

A change in caustic illumination often changes $b_{\mathrm{caustic}}$ without changing $F$, patch geometry, material reflectance or the operator's connectivity.

In that case, reuse:

- CSR row offsets and column indices.
- Reciprocal exchange areas.
- Balanced operator coefficients.
- Connected-component information.
- Compatible residual weights.
- Compatible preconditioner or coarse hierarchy.
- Previous solution as an initial guess.

A changed source gain should not trigger general sparse assembly where dependencies prove the operator unchanged.

##### 2. Make assembly genuinely incremental

The inspected [`diffuse/operator.ts`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/diffuse/operator.ts) includes maps, neighbour construction, per-row sorting and projection.

Implement bounded stages for:

1. Directed edge emission.
2. Canonical unordered pair reduction.
3. Counting CSR row lengths.
4. Prefix sums.
5. Filling entries.
6. Symmetric balancing sweeps.
7. Residual-weight and connected-component construction.

Use bounded chunks inside large rows. A checkpoint after a single very large row may still arrive too late.

For geometry edits, update affected directed observations, then recompute the dependency closure of reciprocal balancing. A local change can propagate through a connected component.

##### 3. Treat CG and hierarchy construction as cooperative operations

The current [`solveCooperative`](https://github.com/Biskiq/spatial-sketch-editor/blob/dc5765f6a/apps/editor/src/lib/render/diffuse/solve.ts#L311) yields around several operations, but its CG branch calls `conjugate(...)` as a complete synchronous operation before the next checkpoint.

Audit that path and the synchronous helper calls used to construct weights and multigrid state.

Introduce resumable cursors inside expensive vector and sparse matrix operations.

##### 4. Prefer a reusable preconditioner before adding another solver

With reciprocal $S=AF$, the positive-reflectance system can be written

$$
\left[\operatorname{diag}(A/\rho)-S\right]B
=\operatorname{diag}(A/\rho)b.
$$

For admitted dissipative systems this symmetric formulation supports preconditioned conjugate gradients.

Eliminate or separately handle zero-reflectance degrees of freedom. Treat lossless components according to the existing refusal contract.

Compare:

- Current residual-ordered sweeps.
- Diagonal-preconditioned CG.
- Existing multigrid-preconditioned or accelerated approaches.
- Reuse of hierarchy and previous solutions.

The relevant metric is total time including setup, certification and memory.

The current residual certificate should remain authoritative. Approximate coarse solutions are proposals whose benefit is validated against the true fine operator.

[Hanrahan et al., A Rapid Hierarchical Radiosity Algorithm](https://graphics.stanford.edu/papers/rad/) remains relevant to hierarchical exchange, especially for smooth long-range transport.

---

### 9.4 WASM, SIMD and WebGPU compute

#### CPU optimization first

After completing the current TypeScript improvements, profile again.

The best WASM candidates are numerical loops that can remain in packed memory for a substantial period:

- BVH traversal and intersection.
- GGX sampling and scattering.
- Compact random generation.
- Per-root vector arithmetic.
- Sparse matrix-vector products.
- Neumann reconstruction iterations.

Avoid calling WASM separately for each hit. Boundary crossings and data conversion can erase the benefit.

A sensible unit is a bounded root batch or a complete sparse-operation chunk.

#### WebGPU

The current editor already targets Three.js r187 and WebGPU.

Modern Three.js provides compute-node execution, storage resources and asynchronous renderer initialization and compute APIs. These enable compute implementations but do not automatically move the TypeScript transport kernel onto the GPU. [Three.js WebGPURenderer guide](https://threejs.org/manual/pages/webgpurenderer), [Renderer compute APIs](https://threejs.org/docs/pages/Renderer.html).

The most attractive GPU experiments, in order, are:

1. Regular-tile reconstruction stencils.
2. Sparse iterative operations with resident fields.
3. Directional response evaluation and projection.
4. Parallel guiding PDF evaluation for large candidate sets.
5. Bounded wavefront photon transport.

The first three can expose whether data movement or GPU contention dominates before a transport rewrite is undertaken.

#### Determinism and precision

Portable WGSL requires careful treatment of floating-point accumulation and atomic operations. The portable core does not supply general FP64 arithmetic or floating-point atomic addition equivalent to a deterministic CPU FP64 reducer. [WGSL specification, numeric types, atomic types and floating-point evaluation](https://gpuweb.github.io/gpuweb/wgsl/).

Avoid unordered floating-point atomics for authoritative energy accumulation.

A viable design is:

- GPU produces bounded records with canonical root and leaf ordinals.
- Records are reduced using a deterministic ordering.
- Fixed reduction trees or CPU FP64 accumulation establish the authoritative moments.
- Complete blocks are committed through the same ordered-prefix contract.

Measure transfer and synchronization costs. A GPU that produces very large event buffers can lose to a CPU that immediately folds events into compact moments.

GPU dispatches must also be short enough that queued work does not monopolize the viewport. Logical cancellation cannot withdraw already submitted compute work.

The M2 shares memory bandwidth between CPU and GPU. Good compute throughput can coexist with worse interaction latency.

[PBRT's wavefront rendering architecture](https://pbr-book.org/4ed/Wavefront_Rendering_on_GPUs) is a useful reference for queues, divergence and stage organization.

The recommendation is a single transport specification with qualified execution backends. Keep the existing CPU implementation as a numerical reference during development.

---

## 10. More fundamental opportunities

### 10.1 Conditional estimation and photon differentials

The most promising way to reduce the required path count beyond better random sequences is to reduce the dimensionality and discontinuity of the estimator itself.

#### Conditional estimation

For random variables $X,Y$, replacing a sample contribution $f(X,Y)$ with

$$
g(X)=\mathbb E[f(X,Y)\mid X]
$$

cannot increase variance under the usual finite-variance assumptions.

The variance reduction is exactly

$$
\mathbb E[\operatorname{Var}(f(X,Y)\mid X)].
$$

Applications to Biskiq include:

- Exact integration of simple aperture dimensions.
- Analytic evaluation of planar sheet series.
- Deterministic evaluation of low-cost paired Fresnel branches.
- Conditional receiver-plane intersection probabilities for suitable source distributions.

For example, if a dielectric event has reflection probability $F$, a single sampled branch estimates its two continuations stochastically.

Tracing both continuations with weights $F$ and $1-F$ eliminates the variance from that branch choice.

It does not necessarily halve total error per unit of work because it creates additional tracing cost.

Use bounded splitting only where the expected downstream contribution and branch variance justify it, such as an initial high-impact interface. Preserve complete root grouping, branch ancestry, energy accounting and covariance.

This is preferable to indiscriminate recursive splitting.

#### Photon differentials

For a smooth optical path parameterized by launch coordinates $u$, let its receiver location be

$$
y=T(u).
$$

The Jacobian $J=\partial T/\partial u$ describes the local footprint of a launch region.

Transporting a finite footprint instead of a point can reduce noisy receiver-cell membership and provide anisotropic support for narrow ridges.

Relevant research includes [Schjøth et al., Photon Differentials](https://backend.orbit.dtu.dk/ws/files/5504929/PhotonDifferentials.pdf) and [Frisvad et al., Photon Differential Splatting](https://www.imm.dtu.dk/~jerf/papers/diffsplat_lowres.pdf).

This approach has unusually good potential for Biskiq's known lens and curved mirror configurations.

However:

- Visibility discontinuities invalidate smooth derivatives.
- Multiple path branches require separate footprints.
- Fold caustics approach singular Jacobians.
- A footprint crossing barriers or material boundaries must be clipped.
- A finite footprint introduces reconstruction bias unless its integration is exact or its error is controlled.

The decisive prototype should use the admitted analytic sphere and receiver plane. Compare exact finite-area landing integrals, point photons and differential footprints under identical flux, peak and width criteria.

Retain ordinary point transport as the fallback for physically discontinuous cases.

---

### 10.2 Hierarchical radiance representation

A useful longer-term architecture combines three representations of the same retained incident measure:

1. Low-frequency integrated flux on regular or coarse support.
2. Adaptive spatial detail coefficients near focused structures.
3. Material-specific directional moments where required.

The projection gain already used by WS6 can be interpreted as the energy of discarded detail coefficients in an area-weighted Haar-like hierarchy.

For a parent cell,

$$
\bar \rho=
\frac{\sum_j A_j\rho_j}{A},
\qquad
d_j=\rho_j-\bar\rho.
$$

By construction,

$$
\sum_j A_jd_j=0.
$$

This allows the parent to preserve integrated energy exactly while progressive refinements add zero-integral spatial detail.

Potential applications include:

- Immediate low-frequency previews.
- Progressive transmission of prepared lighting.
- Sparse storage of focused regions.
- Efficient per-source gain changes.
- Incremental recomputation on affected subtrees.

Each published level must preserve the existing physical support and material boundaries. Signed detail coefficients are permissible internally, while the reconstructed physical quantities retain their appropriate constraints.

A detail hierarchy also provides a natural basis for reconstruction preconditioning.

This is a promising evolution of the current forest. It does not require replacing the complete transport architecture.

---

### 10.3 Incremental illumination during editing

This is the most valuable subsequent research programme.

#### Exact reuse first

The existing gain-only relight mechanism is the ideal example. Reuse the retained transport whenever the edit changes only a proven linear coefficient.

Extend that principle through measured dependency classes:

| Edit | Preferred response |
|---|---|
| Light gain | Exact source-field recombination |
| Camera change | Reuse retained world-space transport, update G3 |
| Compatible diffuse material coefficient | Re-evaluate qualified response moments |
| Receiver appearance change | Reuse incident transport where geometry and coupling permit |
| Light direction or position | Reuse compatible proposals and independent reference state |
| Local geometry edit | Recompute affected dependency closure |
| IOR or dispersion | Recompute or replay paths whose optical measure has changed |
| Topology, new occluder or aperture | Reassess visibility and newly admitted paths |

A path list containing previously successful photons is insufficient to prove exact reuse. Moving an occluder can create new paths that were never previously recorded.

#### Correlated difference estimators

Where exact reuse is unavailable, use the previous field as a control.

For an old and new scene, under a common reference distribution,

$$
I_{\mathrm{new}}
=
I_{\mathrm{old}}
+
\mathbb E\left[
f_{\mathrm{new}}(U)-f_{\mathrm{old}}(U)
\right].
$$

The difference variance is

$$
V_\Delta=
V_{\mathrm{new}}+V_{\mathrm{old}}
-2\operatorname{Cov}(f_{\mathrm{new}},f_{\mathrm{old}}).
$$

Small edits often produce strong positive correlation. A paired difference can then require far fewer samples than estimating the whole new field independently.

Biskiq's deterministic coordinate system is a strong foundation for this.

One practical experiment:

1. Retain the old qualified source field.
2. Generate a fresh independent difference stream.
3. Evaluate paired old and new paths with matching primary random coordinates.
4. Deposit the positive and negative contributions on compatible physical support.
5. Add the difference estimate to the old field.
6. Carry forward the old estimation uncertainty and the difference uncertainty, including covariance where relevant.
7. Rebase from a fresh full solution when the accumulated uncertainty or dependency changes require it.

The proposal must cover both scenes. If their importance distributions differ, each estimator must use its own proper PDF or a common defensive mixture.

The previous estimate's error does not vanish. Repeated incremental updates require explicit drift and uncertainty accounting.

[Recursive Control Variates for Inverse Rendering](https://research.nvidia.com/labs/rtr/publication/nicolet2023recursive/) and the 2026 [Spatio-Temporal Control Variates with ReSTIR](https://hercier.github.io/restcv/) provide useful precedents for exploiting correlation across related transport calculations. Their production settings differ from Biskiq's retained world-space estimator.

I would prioritize this over generic temporal photon reuse.

---

### 10.4 ReSTIR, specular manifolds and recent research

Specular manifold sampling solves for paths satisfying optical constraints between specified endpoints, allowing difficult caustic contributors to be sampled directly.

[Zeltner et al., Specular Manifold Sampling for Rendering High-Frequency Caustics and Glints](https://rgl.epfl.ch/publications/Zeltner2020Specular) is particularly relevant where ordinary forward sampling cannot reliably reach a small but important receiver.

Recent work extends these ideas:

- [Hong et al., Sample Space Partitioning and Spatiotemporal Resampling for Specular Manifold Sampling, 2025](https://research.nvidia.com/labs/rtr/publication/hong2025partition/) improves the handling of difficult concentrated specular paths.
- [Hedstrom et al., ReSTIR BDPT, 2025](https://research.nvidia.com/labs/rtr/publication/hedstrom2025restir/) combines bidirectional path construction with reservoir reuse to improve caustic sampling. The authors report approximately 50 ms per frame on their own test scenes.
- [Zeng et al., ReSTIR Path Guiding, 2025](https://research.nvidia.com/labs/rtr/publication/zeng2025restirpg/) uses previously resampled paths to build improved guiding distributions.
- [Tao et al., Gaussian Photon Fields, revised 2026](https://arxiv.org/abs/2512.12459) investigate reusable continuous photon-based representations trained with multi-view supervision.

These developments are relevant, but they address different compromises.

For WS6, manifold methods introduce considerable difficulty around path enumeration, multiple solutions, proposal probabilities and qualification.

Reservoir methods introduce temporal dependencies, correlated histories and sample-reuse conditions that would require a new statistical treatment.

Learned representations have promising prepared-delivery applications but require independent bounds on physical error, spatial leakage, change invalidation and generalization.

The strongest near-term transfer is to **reuse previous transport information as a proposal or control variate**, retaining independently evaluated physical contributions.

---

## 11. Recommended integrated architecture

The following architecture incorporates the recommendations without creating separate competing production solvers.

```text
Authoritative scene and geometry evaluation
    |
    +-- Shared optical intersection and medium model
    |       analytic eligible primitives
    |       certified curved or polygonal surfaces
    |
    +-- Immutable physical material response
    |       directional response tables
    |       exact spectral and directional factors
    |
    +-- Dependency and capacity admission
            |
            +-- Independent first-light epoch
            |
            +-- Independent design pilot
            |       geometric launch support
            |       rare-caster evidence
            |       spatial and source allocation
            |
            +-- Frozen production plan
                    |
                    +-- Independent randomized replicates
                    |       stable semantic dimensions
                    |       guided emission
                    |       complete forward roots
                    |
                    +-- Bounded ordered-prefix reduction
                    |       source and replicate moments
                    |       spectral covariance
                    |       explicit U or qualified response moments
                    |
                    +-- Canonical adaptive receiver forest
                    |       implicit regular tiles
                    |       exact clipped supports
                    |       conservative reconstruction
                    |
                    +-- D1 coupled right-hand side
                    |       reusable operator and hierarchy
                    |       certified residual
                    |
                    +-- Atomic world-space publication
                            |
                            +-- navigation illumination
                            +-- G3 eye-path evaluation
                            +-- source relighting
                            +-- prepared lighting delivery
```

#### The fundamental estimator invariant

For source $s$, replicate $r$, root $i$, cell $C$, and response moment $h$,

$$
X_{sri}(C)=
\sum_{e\in\operatorname{root}(s,r,i)}
\Phi_e h(e)\mathbf1_{e\in C}.
$$

Sum all root descendants before evaluating statistical moments.

For $n_s$ roots per replicate,

$$
Q_{sr}(C)=
\frac1{n_sA_C}
\sum_i X_{sri}(C).
$$

The physical deposit contains the incident power already transported to the surface. Do not add a second arrival cosine or receiver BRDF when recording the incident measurement.

The reconstructed per-source field is

$$
F_s=K_s\left(\frac1R\sum_rQ_{sr}\right).
$$

For a gain change,

$$
F(g)=\sum_sg_sF_s.
$$

The response and reconstruction operators need to remain fixed for exact linear reuse.

When covariance is required for a transformed functional, use joint replicate-level evaluation or exact recomputation of that functional.

#### Scheduling invariants

- The sampler is indexed by semantic identity.
- The estimator owns complete roots.
- Ordered blocks remain the unit of deterministic commitment.
- Refinement choices are frozen before the associated production samples.
- Publication occurs only after all required coupled components are ready.
- A failed or cancelled candidate cannot corrupt an earlier compatible publication.
- Memory admission includes prior resident generations, scratch buffers, overlap and transfer.
- The operational state distinguishes convergence, limitation and unsupported transport.

These are compatible with the existing WS3, WS4a, WS4b and WS5 programme.

---

## 12. Smallest decisive experimental programme

The following sequence is intended to minimize unnecessary implementation expenditure.

### Experiment A — Establish the corrected cost baseline

**Owner:** WS6, immediately.

Finish the active bookkeeping changes and measure the same fixtures on the resulting committed head.

Separate:

- Scene and geometry preparation.
- Receiver construction and overlap validation.
- Guide construction and evaluation.
- Pilot and production roots.
- Random generation.
- BVH and intersection.
- Material response.
- Deposit lookup.
- Root history and ledgers.
- Ordered reduction.
- Reconstruction.
- D1 assembly, solve and certification.
- Publication.
- GC and scheduling overhead.

Record counts by actual physical interaction and useful receiver landing.

**Decision:** Identify the largest remaining costs after existing optimization. Do not prioritize using the earlier overlapping percentages alone.

---

### Experiment B — Resolve the court geometry question

**Owner:** WS6 physical correctness.

Use the exact court fixture and identical camera, source, sample identities and ownership conditions.

Compare:

| Arm | Geometry and normal treatment |
|---|---|
| B0 | Current triangles and interpolated normals |
| B1 | Current triangles with geometric normals |
| B2 | Shared finer curved tessellation |
| B3 | Exact authored glass sphere |
| B4 | Exact authored metal and glass spheres |

Measure:

- Refusals by occurrence and reason.
- Accepted and refused energy.
- Geometric mismatch angles.
- Forward multiplier tails.
- Reflection and refraction positions.
- Flux, peak, FWHM and centroid.
- Sphere slab and nested-stack physical controls.
- Cost per optical interaction.

**Decision:** Prefer B4 if it removes the geometric disagreement and passes the physical and existing court witnesses. If substantial refusals remain, inspect the non-spherical or opaque event categories before expanding geometry work.

A zero-refusal result obtained merely by changing the surface interpretation must still pass the optical reference tests.

---

### Experiment C — Determine whether RQMC earns production adoption

**Owner:** WS6 development comparator.

Use the same production transport kernel, geometry and reconstruction.

Compare:

1. Current optimized IID.
2. Existing scrambled Sobol with compiled seeds and numeric sequence state.
3. Faster scrambled Sobol construction.
4. Best Sobol arm plus conditional caster stratification, only if needed.

Run R8 as the primary comparison. Include R4 and R16 on selected cases.

Use:

- Broad smooth receiver.
- Matte court.
- Actual focused lens.
- Rough GGX glass.
- Two-arches or remote aperture.
- Mixed source hall.
- WS8 neutral and dispersive spectral cases when available.

Use cumulative per-source counts of 4,096, 32,768, 65,536 and 131,072 where applicable.

Measure both:

- Equal-root error.
- Equal-total-time error.

For development, use at least eight independent paired experimental runs per point. Preserve the larger formal qualification programme for the selected configuration.

**Decision:** Adopt the new law only when the matched-quality benefit remains positive after sampler overhead, pilots, reconstruction and publication, with no unhandled worst-case regression.

If the realized variance gain is confined to smooth analytical controls, retain IID production.

---

### Experiment D — Regular versus adaptive representation

**Owner:** WS6 spatial estimation.

Compare:

- Uniform 0.125 m.
- Current adaptive policy.
- Adaptive forest with implicit regular tiles.
- Regular tiles plus costed base-layout selection and covariance-aware split scores.

Use the existing phase suite, particularly:

- Constant illumination.
- Smooth gradients.
- 20 and 40 mm Gaussian.
- 7 mm stress case.
- Rotated narrow ridge.
- Clipped caustic.
- Sharp edge.
- Thin wall.
- Actual sphere lens.

Measure setup, traversal, solve, memory, projection error, noise, peak, width and leakage.

**Decision:** The improved representation should approach the regular control's cost on flat illumination and preserve the concentrated-light benefit. Record any cases where refinement is rejected or physically under-resolved.

Do not interpret a resource-saturated adaptive comparison as qualification.

---

### Experiment E — Validate statistical decisions

**Owner:** WS6 statistical development and WS7 acceptance.

Compare:

- Current pilot and allocation.
- Fixed-wave split statistics.
- Covariance-aware split statistics.
- Pilot-only variance shrinkage.
- RQMC-calibrated source allocation.

Measure:

- False refinement under constant illumination.
- Missed second focuses.
- Root-budget shortfall prediction.
- Correct and incorrect `limited` labels.
- Sensitivity to individual replicates.
- Rare-path misses and dominant contributions.
- Signed spectral covariance.
- Empirical conditional coverage and full-run physical error.

Then apply the existing 200-update calibration and fresh phase-specific acceptance procedure.

**Decision:** Select the least expensive policy that preserves the required outcomes. Keep raw uncertainty visible even where the planning estimate is regularized.

---

### Experiment F — Material-response integration

**Owner:** WS8.

Compare:

1. Current 32/64-point rules.
2. Dense independent quadrature.
3. Exact Schlick coefficient factorization and LUT.
4. Analytic unlayered craft decomposition.
5. Layered per-material tables where sufficient reuse exists.

Test roughness, cosine, anisotropy, azimuth, colour, metalness, IOR, spectral wavelength, clearcoat and sheen.

Use independent samples between table nodes and concentrate probes at grazing incidence and material transition boundaries.

Required evidence:

- Directional albedo accuracy.
- Rotational invariance of isotropic materials.
- Reciprocity of the physical BSDF.
- White and coloured furnace response.
- Full and separated lobe energy.
- Correct passive and unresolved verdicts.
- Cross-stage agreement.
- Construction cost and peak table memory.
- Cold and warmed performance.

The partial-metal reciprocal closure belongs in a separate physics comparison. Avoid combining that change with the numerical acceleration arm.

---

### Experiment G — Explicit U versus exact response moments

**Owner:** WS8.

Run both representations from identical complete roots.

Test:

- Ordinary $F_0=0.04$ dielectric.
- Pure Lambert.
- Partial metals with the accepted diffuse rule.
- Wet and dry supported surfaces.
- Multiple exit directions.
- Changed gains.
- Signed spectral channels.
- Rejected coefficient and frame changes.
- Charlie and other nonseparable controls.

For exact separable cases, require agreement at the existing numerical tolerance with direct event evaluation.

Measure bytes per active leaf, bytes per source, replay costs and event-capacity refusals.

**Decision:** Qualify exact moment representations for their supported query spans. Retain events for the remaining queries.

---

### Experiment H — D1 and hardware acceleration

**Owner:** WS6 responsiveness, WS7 integration, subsequent compute development.

First test incremental assembly, operator reuse and genuinely resumable solver operations.

Then compare:

- Optimized TypeScript.
- WASM/SIMD batch kernels.
- One GPU reconstruction or sparse-operation prototype.
- GPU forward transport only if the earlier experiments establish a meaningful cost case.

Measure end-to-end timing while the real Stage is active.

Retain the current physical M2 requirements:

- G4-on frame p95 at or below 33.3 ms.
- Upper paired frame regression at or below the existing 10% threshold.
- Cancellation through scratch release p95 at or below 50 ms.
- Zero worker-unit breaches above 32 ms, including GC.
- Report 16 ms soft watchdog breaches separately.
- Correct first light, convergence, atomic presentation and no stale illumination.
- Repeated-edit memory accounting.

Use the existing mounted WebGPU runbook and qualification fixtures. The current sub-6 ms cancellation observations should remain a practical regression reference even though the formal limit is wider.

---

## 13. Engineering disposition by workstream

### WS6 — Incorporate now

#### Essential

1. Complete the existing performance work and obtain a corrected cost breakdown.
2. Split `shading-leak` diagnostics into physical causes without changing refusal.
3. Develop the shared exact sphere intersection candidate for the court primitives.
4. Preserve the current independent production estimator and R8.
5. Eliminate remaining uninterruptible D1 construction and solver operations.
6. Preserve actual resource and cell-size reporting.

#### Strong development candidates

7. Benchmark the existing Sobol implementation with compiled scramble state.
8. Test an implicit regular storage layout inside the adaptive forest.
9. Review the fixed half-leaf reservation and actual closure costs.
10. Correctly describe the optional pilot extension's statistical selection effects.

I would not make landing WS6 depend on adopting a new sampling law if the existing law meets its owning gates and the RQMC qualification remains unfinished. The experiment should proceed as a bounded comparison with a clear adoption decision.

### WS8 — Coordinate with spectral and directional integration

1. Unify receiver classification.
2. Port spectral-first production through the WS6 kernel.
3. Preserve signed channels, joint covariance and full-domain wavelength sampling.
4. Complete explicit-U collection and the transferred witnesses.
5. Resolve the partial-metal diffuse reciprocity question.
6. Factorize and table the repeated directional integrals.
7. Compare exact separable response moments against explicit events.
8. Extend evaluated procedural material coverage.
9. Recalibrate sampling efficiency and allocation under spectral transport.

### WS7 — Integrated proof and capacity

1. Freeze the selected combined estimator and hardware policy.
2. Execute full independent numerical calibration.
3. Complete the real exhibition and Grand Hall witnesses.
4. Confirm the qualified budget envelope on the floor M2.
5. Verify interaction, G3 competition, memory trends, relight and cancellation.
6. Compare accepted appearance and convergence with independent physical references.

### Subsequent rendering programme

1. Incremental transport through correlated edit differences.
2. Hierarchical spatial detail and prepared delivery.
3. Conditional integration and photon differentials.
4. Improved proposal reuse across compatible edits.
5. WASM/SIMD and bounded GPU transport.
6. Specular manifold proposals for demonstrated hard path families.
7. Learned or reservoir-based acceleration as separately validated research.

---

## 14. Standalone implementation handoff

The following is the concise technical direction I would give the current implementation agent.

> **Preserve the current single WS6 continuation kernel, accepted transport partition, independent first-light epoch, independent design pilot, R8 production, bounded ordered accumulation and atomic delivery. Keep all qualification thresholds.**
>
> **Geometry**
>
> Attribute every court `shading-leak` to occurrence, surface type, incident-side failure or outgoing event mismatch, and path depth. Record $n_g$, $n_s$, direction cosines and adjoint-weight tails through an optional observer. The forward Veach factor is already present. Do not add another correction.
>
> Prototype exact sphere intersections for the authored metal and glass spheres through the shared optical query representation. Preserve V1 authority, conservative BVH bounds, signed side classification, normal transforms, measured optical distances, medium transitions and all replay identities. Compare against the existing mesh, geometric-normal mesh and finer curved geometry. Do not change the refusal mechanism.
>
> **Sampling**
>
> Retain IID as the control. Compile the existing scrambled Sobol sampler's immutable seed and dimension state once per sequence. Avoid canonical tuple construction and textual hashing in its scalar draw loop. Preserve dimension-map v1 for the first comparison. Use absolute local ordinals, stable independent replicate scrambles, fixed child and rejection identities, and balanced dyadic publication.
>
> Extend the producer and ordered-prefix law guards together for the experimental RQMC arm. Use independent-replicate uncertainty exclusively for the randomized net. Do not reuse per-root IID variance to qualify its output. Keep the existing geometry guide and quarter defensive component.
>
> **Spatial planning**
>
> Make the regular 0.125 m representation an admitted candidate within the same forest. Measure the effect of the fixed half-leaf reservation. Preserve exact clipped areas and charge balance closure. Use pilot-half cross-products to estimate removed integrated squared error. Investigate the full four-child contrast covariance and a measured cost model. Treat the optional second pilot wave as a planning selection rule.
>
> **Statistics**
>
> Keep raw replicate covariance and sparse-support evidence. Use smoothed or shrunk variance estimates only for planning. Treat missing rare paths as unresolved unless support exclusion or a valid independent bound establishes otherwise. Freeze production decisions before estimation and preserve the current independent qualification protocol.
>
> **Materials**
>
> Use the current GGX implementation to generate $A(\mu,\alpha)$ and $B(\mu,\alpha)$ for the exact Schlick directional decomposition $AF_0+B$. Independently validate interpolation and passivity boundaries. Preserve the existing craft Kulla–Conty model. Evaluate the non-craft partial-metal outgoing-only diffuse closure for reciprocity before adopting a replacement. Coordinate any changed physical model with WS8.
>
> **Integration**
>
> Keep receiver-family classification identical between producer and eye response. Preserve explicit U for its owning witnesses. Compare exact rank-one incoming-response moments for separable coupled dielectric diffuse materials. Preserve signed spectral products, covariance and dependency-aware replay.
>
> **Performance**
>
> Reprofile only after the current lookup, copying, hashing and overlap changes have settled. Separate setup, guide, physical trace, bookkeeping, solve and publication. Reuse immutable D1 operator state on RHS-only changes, and checkpoint inside large sparse operations. Evaluate all algorithmic alternatives at equal end-to-end accuracy, with the existing physical M2 responsiveness gates.

---

## 15. Final assessment

The strongest overall direction is to make Biskiq's transport progressively more **analytic where the geometry or response is known, statistical where integration is genuinely necessary, and incremental where previous work remains valid**.

The research most directly supports three conclusions.

**First, the court silhouette problem is a geometric representation problem with a statistical consequence.** The existing adjoint treatment should be preserved. Exact authored sphere transport is the most defensible immediate way to eliminate an important source of wrong-side events and ill-conditioned weights.

**Second, scrambled Sobol deserves a renewed production-scale evaluation.** Existing Biskiq experiments and the new numerical tests both support significant potential. They also show that improvements vary dramatically with integrand structure and reconstruction bias. The existing sampler's overhead must be corrected before making that decision.

**Third, the largest long-term improvement is likely to come from tracing and retaining less unnecessary information.** Exact response moments, regular regions inside adaptive support, shared sparse operators, conditional integration and correlated edit updates all reduce the amount of work required to produce a physically meaningful result.

The immediate objective should be a qualified, substantially cheaper CPU reference implementation. That will establish a credible basis for deciding which computations deserve SIMD or GPU execution, while preserving the physical and statistical standards required for Biskiq's long-term visual ceiling.
