# Brief D: Working backward from 100× on persistent World-space light transport

You need no other document; you have no repository access. Derive, falsify and measure; a passive literature survey is not useful. State of every claim whether it is proven mathematically, measured by you in code, or a hypothesis.

**Intellectual freedom.** You have full freedom to reconsider established light-transport, sampling, or numerical-integration techniques (including methods we may have rejected prematurely or never tested), combine established methods in new ways, invent new constructions, or fundamentally reformulate the problem. **Novelty is not a requirement; transformative computational efficiency and provable physical accuracy are.** Treat the low-rank GGX and portal-culling measurements reported below as valuable empirical evidence and falsification anchors — **not** as prescribed solutions.

---

## 1. The problem and Biskiq's distinctive architecture

Biskiq is a browser-based architectural editor computing physically accurate light across every wall, floor, ceiling and object in furnished rooms on a laptop GPU (**WebGPU, 32-bit floats, no hardware ray tracing**, ≤ 100 MB transport memory budget, compute passes ≤ 50 ms), while **keeping transport state alive across continuous user edits** (moving furniture, dimming/brightening lamps, Undo, camera moves).

### What must be delivered (persistent coarse-everywhere + demand-driven refinement)

The solver maintains **one persistent physical World solution** with **complete coarse illumination coverage across all surfaces**, while refining accuracy selectively according to **semantic demand, optical dependencies, physical edits, and hardware capacity** — it does **not** require simultaneous uniform convergence across every surface in a large (e.g., 4–100 gallery) World before delivering accurate foreground light.

At settled World evaluation (or on demanded regions and their optically coupled dependencies), the solver computes linear irradiance and directional moments on an adaptive surface mesh and must produce a **trustworthy standard error** for each linear goal in three linear colour channels (100,000–300,000 goals in a single room/hall; millions across a 100-gallery World):

- **Base tiles** (12.5 cm × 12.5 cm cells, refined via 2:1 quadtree down to ~1 mm at sharp caustics/edges): target SE ≤ 3 % of the goal's flux.
- **Display footprints** (25 cm × 25 cm): target SE ≤ 2 %.
- **Diffuse (`D1`) patches** (50 cm × 50 cm): target SE ≤ 0.75 %.
- **Whole chart components** (continuous wall/floor/object faces): target SE ≤ 3 % (no floor).
- **Voted-interior peaks** (refined caustic/edge peaks): target SE ≤ 1 % of peak irradiance.
- **Chart floor** (all non-chart goals): `target = max(fraction × goal_flux, 0.01 × owning_chart_flux)`.
- **Whole-field relative RMS noise** (area-weighted over the admitted World): **≤ 5 %**.

### Why Biskiq's World is NOT a one-shot triangle-soup renderer

Most rendering literature optimizes either a one-shot camera-view image over arbitrary unstructured triangles or uniform full-scene radiosity. Biskiq's problem is structurally different in seven ways that open order-of-magnitude mathematical leverage:

1. **Object-space equilibrium with demand-driven progressive refinement:** We maintain one view-independent physical World solution (camera moves never trigger World transport rays or invalidate World keys), with **complete coarse global light everywhere** so remote diffuse return is never dropped, while **advancing fine accuracy first on demanded readings** (visible footprints, surfaces seen through mirrors/glass, edited regions, protected peaks) **and their exact optically coupled ancestor paths**. Reordering demand must **never** bias the settled World estimator; at rest the frozen plan drains to the exact same settled World solution.
2. **Full physical coupling — distance alone never culls a path:** A distant surface can simultaneously be a low-priority receiver, a required blocker, a diffuse-return contributor, and a specular shortcut. Two governing counterexamples constrain any demand-driven formulation:
   - *Multi-room specular shortcut (4-gallery witness):* A finite emitter in Gallery 4 reflects off a planar mirror through three aligned 0.4 m Openings (`x = 12, 8, 4`) onto a matte target in Gallery 1 while the mirror is out of view. Gallery 1's demanded reading must refine the source → mirror → opening chain without refining unrelated Gallery 4 receivers.
   - *Diffuse-chain tail:* On 100 equal-area patches with `K(i, i±1) = q/2` and forcing on patches 12–100, the tail bound `q¹¹/(1−q)` is `< 1e-3` at `q = 0.5` but `89.5` at `q = 0.99`, and a single unit specular arrival at patch 1 jumps its solution from `7.5e-7` to `1.07`. Local detail may advance independently only when projected RHS `P(ρE_c)` matches the balanced coarse base or componentwise defect bounds `d ≥ |b + Kx − x|`, `u ≥ d + K u`, `|cᵀ(B − x)| ≤ |c|ᵀu` (or exact adjoint sensitivity `(I − K)ᵀ z = c`) certify that remote errors are immaterial to the reading `c`.
3. **Persistent and continuously editable:** A user moves one object, dims a lamp, or hits Undo. Building a persistent geometric, visibility, or operator representation on cold load is amortized across edits **if** it supports exact local invalidation (touching only what changed).
4. **Semantically understood, piecewise-planar geometry:** Rooms are authored from explicit planar **Walls, Floors, Ceilings**, rectangular **Openings**, flat thin **Glass Sheets** (smooth `r = 0`, near-smooth `r ≤ 0.045`, or frosted/rough GGX transmission `r = 0.05–0.30`), convex planar **Glass Solids**, **exact analytic Spheres**, **Mirrors**, and discrete **Objects**. Every receiver surface is parameterized in metric planar **V1 charts** with exact polygon clipping and contact cuts.
5. **Low-dimensional light sources:** Interior lighting enters from explicit sources (7–8 in single-room Worlds; up to ~100 in multi-gallery Worlds): collimated **sun** (0.5° disc) and **moon**, nonuniform tabulated **sky** and **ground** hemispheres entering through rectangular openings, and interior **lamps**.
6. **Separated matte vs glossy/specular surfaces:** Surfaces split into a Lambertian matte component (`D1`) and a GGX microfacet specular component (Smith height-correlated masking-shadowing, Schlick Fresnel `F0 ≈ 0.04`, roughness `r`, `α = r²`):
   $$f(\omega_i,\omega_o) = \frac{\alpha^2}{\pi\big((\mathbf{n}\cdot\mathbf{h})^2(\alpha^2-1)+1\big)^2} \cdot \frac{1}{2\big(\mu_o\sqrt{\mu_i^2(1-\alpha^2)+\alpha^2} + \mu_i\sqrt{\mu_o^2(1-\alpha^2)+\alpha^2}\big)} \cdot \big(F_0 + (1-F_0)(1-\omega_i\cdot\mathbf{h})^5\big)$$
   Most architectural area (plaster walls, floors, ceilings, stone, wood) has rough specular `r = 0.70–0.90`, alongside smaller smooth mirrors, glass blocks, lenses, and frosted panes.
7. **Hard statistical and physical invariants (non-negotiable):**
   - **Unbiased, or with a rigorous, computable bias bound** included in every goal's reported error. Biased radiance caches without residual closure are inadmissible.
   - **Strict R8 replicate independence:** Uncertainty is estimated from **8 strictly independent replicates** (`df = 7`). Planning pilots (mesh refinement, source budgets, guiding/control-variate training) must be strictly disjoint from production draws; anything shared across replicates must be deterministic (zero stochastic variance) or have its uncertainty accounted for explicitly.
   - **Free gain-only linear relighting:** Light is strictly linear in per-source gain; dimming or brightening a source must trace **zero new rays**.
   - **Exact local edit invalidation & order-invariance:** Moving one object must leave untouched state valid and match a fresh solve to within joint Monte Carlo error. Changing view/demand order must change only scheduling order, never the final settled estimator.
   - **Full physical fidelity:** Preserve spectral dispersion through glass solids, thin-sheet multi-bounce Fresnel transmission `(1−F)/(1+F)·(1−F^{128})`, sharp caustic peaks (`peak:voted-interior`), and explicit directional moments (`U`) for glossy viewing.

---

## 2. Our current production estimator and where the cost and noise actually live

### Current architecture (shipped baseline + CP2 engineering consolidation)

1. **Matte multi-bounce (`D1`):** Deterministic patch-level linear radiosity `(I − diag(ρ) F) B = b` on ~500–2,000 oriented `0.5 m` patches (16–32× fewer unknowns than cells), solved via 4-step Neumann / iterative linear solve. Persistent cosine-hemisphere exchange rays (~64 rays/patch) are retained on GPU and locally recasted only when a moved object intersects a ray segment. Zero photon noise.
2. **Direct & one-bounce reflected gather (GPU):** Receiver cells gather directly from sun, moon, sky, and sky-ground through openings/sheets (8 batches × 16 samples for sky/ground, 32 for sun/moon; plus reflected gather). With CP2 engineering improvements: Owen-scrambled Sobol on `(cell, portal/disc)` with exact conditional triangle CDF inversion + independent-pilot per-cell adaptive sample count (`usual/8` to `usual`, refined/peak cells pinned to `usual`).
3. **Exact forward planar beams:** Deterministic beam clipping for collimated sun through smooth sheets into convex planar glass solids (cone `< 0.05 sr`). Does not apply to sky (cone too wide), frosted sheets, curved glass, or mirrors.
4. **Exact reverse planar gather:** Analytic beam integration for distant sources through separating-plane-certified clear sheets. Currently owns only **345 / 44,799** cells (sun) and **0** sky cells in Gallery; **68 / 65,913** (sun) and **0** sky cells in Hall.
5. **Forward resident GPU photons:** All remaining paths (broad GGX reflections, frosted-sheet transmission `pane1`, glass caustics, smooth mirrors, multi-bounce specular) are traced as forward photons under a static geometry AABB launch guide (`8` independent replicates × `32,768` base roots per source; CP2 online independent-pilot allocation raises sun to 4× and sky/ground to 4–8×).
6. **Conservative smoothing & linear recombination:** Raw photon deposits are smoothed per source with a frozen diffusion operator (`ws6-reconstruction`) and linearly combined by source gain.

### Measured breakdown on two real architectural Worlds (base Apple M2, 16 GB, WebGPU)

| Metric | Gallery (7 sources, 44,799 cells, 138,432 goals) | Hall (8 sources, 65,913 cells, 275,421 goals) |
| --- | ---: | ---: |
| Cold solve time (lit) | 25.8 s | 49.7 s |
| **GPU compute time: direct + reflected gather** | **77 %** | **82 %** |
| **GPU compute time: forward photons** | **7 %** | **5 %** |
| Whole-field relative RMS noise (shipped / CP2 allocated; limit 5 %) | 0.88 % / 0.48 % | 6.13 % (fails) / 3.55 % |
| Missed goals (single-solve reported / exact pooled multi-run truth) | 6,277 / ~7,850 | 12,606 / ~16,360 |
| CP2 engineering gain (online allocation + adaptive Sobol gather) | ~34–40 % fewer pooled misses | ~9.5 % fewer pooled misses, meets 5 % field limit |

**Path-class decomposition (isolating each transport category on top of gather + planar baseline, fixed budget):**

| Active photon class (added on top of gather + planar) | Gallery misses | Gallery field RMS | Hall misses | Hall field RMS |
| --- | ---: | ---: | ---: | ---: |
| **Gather + planar ONLY (zero photons!)** | **2,009 (32 %)** | 0.46 % | **6,276 (50 %)** | **2.55 %** |
| `+ pane1` (1 frosted sheet + 1 broad GGX bounce) | **4,012** | 0.49 % | **9,213** | 2.55 % |
| `+ open1` (no sheet + 1 broad GGX bounce) | **3,082** | **0.84 %** | **8,592** | **5.99 %** |
| `+ broad` (all broad GGX reflections) | 5,252 | 0.87 % | 12,174 | 5.99 % |
| `+ glass` (glass solids only) | 2,998 | 0.51 % | 6,378 | 2.55 % |
| `+ mirror` (smooth mirrors only) | 2,266 | 0.45 % | 6,725 | 2.56 % |
| `+ broad2` (2+ broad GGX bounces) | 2,183 | 0.45 % | 7,212 | 2.55 % |
| **All paths (full solve)** | **6,277** | **0.88 %** | **12,606** | **6.13 %** |

**Working backward from 100× (`bound.py`, upper bounds if chosen variance categories were reduced by `10×`, `100×`, or `∞`):**
- Reducing **broad GGX reflection (`open1 + broad2`) alone by ∞** still leaves **~75 % of Gallery misses** and **2.55 % Hall field noise**!
- Reducing **broad + sheets (`pane1`) by 100×** still leaves gather misses (32–50 % of all misses) and 77–82 % of GPU time untouched!
- Only when **all three dominant categories fall together** — (A) direct/reflected gather, (B) 1-bounce broad GGX (`open1`), and (C) frosted-sheet transport (`pane1`) — do misses collapse from 6,277 → ~1,173 (Gallery, glass+mirror floor) and field noise collapses by > 10×!

---

## 3. Complete ledger of techniques investigated, negative results, and potential blind spots

Before proposing anything, examine what we already tested — **and critically examine where our previous tests may have rejected an established technique prematurely or overlooked a major family.**

### A. Techniques tested and measured so far

| Technique / combination | Setting tested | Measured result | Why it stopped or failed (and whether the rejection was complete) |
| --- | --- | --- | --- |
| **Source-level photon allocation + independent-pilot adaptive Sobol gather** (CP2 selection) | Mounted Gallery & Hall (M2 WebGPU) | 1.5–1.8× effective gain (−34–40 % Gallery misses; Hall field 6.1 % → 3.5 %) | Incremental engineering floor; cannot alter Monte Carlo `O(1/√N)` scaling or eliminate 77–82 % gather work. |
| **Uniform 4× photons / dominant-source 4× rule** | Mounted Gallery & Hall | Slower than allocation; dominant-source fed sun while sky caused most misses | Wrong objective (field noise alone ignores regional misses). |
| **Exact forward planar beams (sun → smooth sheets → convex glass)** | Mounted + east cohort GPU controls | Works for collimated sun (`< 0.05 sr`); sphere lost GPU control (0.90×), block CPU control (0.021×), mirror CPU control (0.24×) | Fails on wide-cone sky, curved glass, frosted sheets, and mirrors. |
| **Exact reverse planar gather (distant sources through certified sheets)** | Mounted Gallery & Hall | 65× `Var × time` on the 27 lit east-cohort cells, but owns only **345** Gallery / **68** Hall cells and **0** sky cells | Too narrow: requires a sheet in reach with a strict single-plane clear beam and excludes sky/frosted sheets. |
| **Owen-scrambled Sobol on forward photons (`launch, bounce`)** | Mounted Gallery & Hall | Only **1.07–1.22×** variance reduction | **Potentially incomplete test:** tested raw unpadded 4D Sobol sets where random Russian-roulette / bounce choices scramble high dimensions; **never tested with path-space sorting, Hilbert/directional reordering, or deterministic splitting!** |
| **Fitted receiver launch guide** | Single-shot lens control | Discovery roots erased small variance gain vs static AABB guide | **Potentially premature rejection:** tested on one-shot solves only, **never amortized over a persistent multi-edit World** and never tested modern world-space path guiding (SD-trees / VMM / variance-aware guiding). |
| **Joining photon landings to receivers (`join_room.py`)** | Closed 6×3×5 m room (NumPy) | **1.5–5×** per ray (10–13× with free visibility); control without distance split was 5.6 % biased | **Potentially premature rejection:** tested raw `1/r²` point-to-cell NEE with a hand-tuned `s⁴/(s⁴+0.35⁴)` split — **never tested Vertex Connection & Merging (VCM) / Unified Path Sampling (UPS) with balance-heuristic MIS** against forward photons! |
| **Gathering broad reflections for more sources** | Mounted Gallery & Hall | Cost ≥ photons | Tested only under naive unguided per-cell sampling. |
| **Low-rank angular GGX (`f̃ = ∑ a_k b_k`) + signed residual** | `lobe_rank.py` + closed 6×3×5 m room (`r ∈ {0.40, 0.70, 0.85}`) | Unweighted SVD + `p ∝ f` gives **43×** at `r=0.85` on average, **but collapses to 3.6× WORSE at grazing sun (`μ_i=0.03`, `r=0.70`) and 146.6× WORSE at `r=0.40`**! Cell-by-cell hemisphere gathering gave only **0.9–1.0×** (O(N_cells) rays overwhelm budget). | **Two positive breakthroughs found:** (1) Nonnegative minorant `a_min(ω_i) = min_{ω_o} f` absorbs **58–64 %** of GGX energy into existing scalar `D1` with zero blowup at any `(r, μ_i)`; (2) **0.5 m patch-level** generalized `D1` (504 patches vs 8,064 cells) + signed residual jumped 12.5 cm cell `Var × rays` to **8.3× total / ~55× marginal** at `r=0.85` (with **93.8 %** of persistent rays surviving a 0.5 m box move), **but** 64-ray patch form-factor noise capped 1 m / whole-wall goals at `~1×` and sub-patch spatial gradients require residual closure. |
| **Conservative portal shaft culling** | Closed 6×3×5 m room (8,064 cells, 1 window, 1 box) | **11.9 %** back-facing (`V≡0`); **78.4 %** of front-facing cells certified **`V≡1` (zero visibility rays!)**; only **21.6 %** in blocker shaft | Promising evidence for direct gather (addressed in depth in companion Brief E), not yet integrated with sky/frosted-sheet quadrature or penumbra transport. |

### B. Major established research families we have NOT YET tested or combined in Biskiq

We explicitly invite you to challenge whether the breakthrough lies in one or a combination of established families we overlooked, OR in a new mathematical formulation:

1. **Hierarchical / Wavelet / Glossy Radiosity & $\mathcal{H}$-Matrix / Fast Multipole (FMM) Transport Operators:**
   In 3D boundary integral equations, the geometric kernel $G(x,y) = \cos\theta_x\cos\theta_y/(\pi\|x-y\|^2)$ is asymptotically smooth away from $x = y$, making the **spatial-angular transport operator** block low-rank ($\mathcal{H}$-matrix / wavelet / hierarchical radiosity, $O(N \log N)$), not merely angularly low-rank in the BRDF $f$. Can a hierarchical spatial-angular operator with analytic or quasi-deterministic far-field form factors + unbiased Monte Carlo residual closure break the 64-ray form-factor noise floor AND the sub-patch bias barrier simultaneously?
2. **World-Space Path Guiding & Unbiased Resampled Importance Sampling (RIS / World-Space ReSTIR / GRIS):**
   Modern SD-tree / parallax-aware VMM / neural path guiding and World-Space ReSTIR achieve dramatic variance reduction on difficult glossy and indirect paths. Because Biskiq's World is persistent, guiding structures or target PDFs can be trained on an **independent pilot** and frozen (preserving strict R8 independence and zero bias!). How far can world-space guiding + unbiased RIS/ReSTIR push `open1`, `pane1`, and penumbra gather on an editable 100k-cell mesh?
3. **Vertex Connection & Merging (VCM) / Unified Path Sampling (UPS) / Bidirectional Transport in Object Space:**
   Was `join_room.py` simply missing proper balance-heuristic MIS between forward photon deposition, vertex merging, and receiver-side connection/gathering?
4. **Control-Variate Monte Carlo via Fast Approximate World Radiance Fields:**
   Any fast deterministic or pilot-trained World radiance approximation $\tilde{L}(x, \omega)$ — hierarchical radiosity, spherical harmonics/Gaussians, discrete ordinates ($S_N$), or a compact parametric/hash-grid/neural field trained on an independent pilot — can act as a **strictly unbiased control variate** if its receiver integral is evaluated analytically/deterministically and closed by signed residual transport. What family of $\tilde{L}$ yields the best variance reduction per byte and per flop under FP32 WebGPU and local edit invalidation?
5. **Frosted Sheets (`pane1`) as First-Class Scattering Portals / Secondary Emitters:**
   `pane1` is the **#1 missed-goal category** in both Worlds (4,012 misses in Gallery; 9,213 in Hall), yet it is currently treated as accidental forward photons passing through a rough sheet! A frosted pane lit by sun/sky has a smooth exitant radiance field on a small 2D rectangle — turning it into a first-class secondary area/directional emitter (coupled directly to receivers and to the 1-bounce operator via MIS or control variates) could collapse `pane1` noise directly.
6. **Certified Visibility, Discontinuity Meshing, Analytic/LTC Portal Quadrature & Shadow-Volume Integration:**
   For direct and portal light (77–82 % of GPU time), separating exact visibility structure (`V ≡ 1`, `V ≡ 0`, penumbra) from smooth integration over known planar polygons eliminates millions of redundant BVH rays. (Focused companion commission: Brief E.)
7. **Goal-Oriented / Adjoint-Driven Transport & Two-Scale Coarse-Global + Demand-Refined Formulations:**
   Because Biskiq does **not** require simultaneous uniform convergence on every surface of a multi-room World, a complete cheap **coarse global equilibrium** (e.g., coarse `0.5 m` patch radiosity + nested `usual / 8` Sobol gather + coarse base photon rung) can preserve full physical coupling everywhere while **adjoint sensitivity `(I − K)ᵀ z = c`**, **importance-driven hierarchical/wavelet radiosity**, **goal-oriented bidirectional / VCM transport**, and **two-scale local residual refinement** concentrate fine computation strictly on **demanded readings and their certified optical dependency closure**. In particular, this directly addresses the sub-patch spatial residual barrier we saw in our `0.5 m` patch-`D1` test: coarse patches cover the World globally while fine sub-patch / signed-residual work runs only where demanded!

---

## 4. Working backward from 100×: the core research questions

Do not start by tweaking one existing subroutine, and **do not assume every surface in a large World must converge uniformly at once.** **Work backward from a 10–100× reduction in `variance × work` — both (a) on single-room whole-World accuracy (`12.5 cm` cells, `1 m` squares, whole walls, peaks) AND (b) on time-to-demanded-accuracy in multi-room / multi-gallery Worlds while maintaining complete coarse global light:**

1. **What mathematical properties would have to hold** for total transport work to scale with **demanded-reading + optically-coupled geometric complexity** (number of active openings, mirrors, frosted sheets, blockers, and caustic events feeding demanded readings) rather than $O(N_{\text{all\_World\_cells}} \cdot N_{\text{samples}})$?
2. **What computation that Biskiq currently performs is fundamentally unnecessary** given its persistent, semantically structured, piecewise-planar, coarse-everywhere + demand-refined World?
3. **Which architectural decomposition is right?** Should Biskiq:
   - pair a complete coarse persistent linear operator (`D1` / coarse hierarchical / $\mathcal{H}$-matrix / wavelet spatial-angular operator) with **demand-localized residual / sub-patch refinement** certified by exact defect/adjoint bounds (`u ≥ d + K u`, `(I − K)ᵀ z = c`)?
   - unify direct, frosted-sheet (`pane1`), and rough-bounce (`open1`) transport via goal-oriented VCM/UPS + world-space guiding + unbiased RIS/ReSTIR + nested Owen-scrambled Sobol prefixes?
   - use a pilot-fitted control-variate radiance field (analytic, hierarchical, SH/SG, or compact parametric) closed by demand-ordered residual transport?
   - or combine two or more of these into a fundamentally cleaner unified formulation?
4. **How does your proposed formulation simultaneously handle all hard constraints?**
   - Complete coarse global coverage everywhere (zero dark unlit rooms, zero lost remote return or remote mirror shortcuts).
   - Strict unbiasedness (or provable, computable error bound) across **all** goal scales (`12.5 cm` cells, `1 m` squares, whole walls, sharp peaks) and **all** roughnesses `r ∈ [0.0, 1.0]` and **grazing collimated sun** (`μ_i ≈ 0.05–0.1`).
   - **Order-invariance & strict R8 replicate independence:** Demand order may schedule refinement and nest prefixes, but must never create camera-dependent World keys, bias the settled estimator, or break `t_7` coverage.
   - **Free gain-only linear relighting** (exact linearity in per-source gain; zero rays on gain edits).
   - **Local edit invalidation** when one interior object moves (exact rule, measured dirty fraction, fresh-vs-repaired parity).
   - **WebGPU FP32 & ≤ 100 MB working residency** even when logical World size reaches 100 galleries (~2M cells), with cheap pre-dispatch fallback when a scene violates the method's assumptions.

---

## 5. What to return (derivation + executable falsification)

1. **Mathematical diagnosis & architectural recommendation.**
   - Diagnose where our current `gather + D1 + forward photons + planar` split is mathematically mismatched to a persistent, semantically structured, coarse-everywhere + demand-refined World.
   - Identify which previously rejected or overlooked methods (if any) deserve rehabilitation and why.
   - Present your recommended formulation (established, combined, or novel), with complete derivations of unbiasedness (or computable bias bounds), non-blowup across all `(r, μ_i)`, coarse-to-fine coupling and defect/adjoint certification, order-invariance, variance scaling in measurable terms, R8 uncertainty validity, gain linearity, working-residency footprint, and local edit invalidation.
2. **A standalone Python benchmark (NumPy only, zero external dependencies)** implementing the closed `6 × 3 × 5 m` room (`LO = [2.2, 0.0, 1.6]`, `HI = [3.4, 1.1, 2.6]`, window on `x = 0` at `y ∈ [0.9, 2.4]`, `z ∈ [1.2, 3.4]`, `8,064` receiver cells of `12.5 cm`, `1 m` squares, whole walls, GGX `F0 = 0.04`) across **four realistic regimes**:
   - **Regime 1 (diffuse sky-like window + rough walls):** `r ∈ {0.40, 0.70, 0.85, 0.90}` (whole-room convergence).
   - **Regime 2 (collimated grazing sun entering the window, `μ_i ≈ 0.1` on floor/wall + rough walls):** `r ∈ {0.40, 0.70, 0.85}`.
   - **Regime 3 (frosted window pane `r_sheet = 0.15` lit by sun + sky, measuring direct-through-sheet + 1-bounce `pane1`):** `r_wall = 0.85`.
   - **Regime 4 (demand-driven multi-room witness):** extend the room with 3 additional connected galleries (matching the 4-gallery witness: a remote emitter + planar mirror in Gallery 4 aligned through 0.4 m Openings onto a demanded target patch in Gallery 1, while keeping coarse light everywhere). Measure work-to-target-accuracy on the demanded Gallery 1 reading vs whole-World uniform convergence, and prove that suppressing or missing the remote mirror shortcut is caught!
   Compare **plain Monte Carlo baseline** (uniform gather + forward photons) against **your proposed formulation** (and, if you combine methods, each major component ablated) at **equal total work** (charging all cold build + pilot + coarse base + residual rays/evals) AND **equal amortized/marginal work** (reusing persistent state across edits), with **8 independent replicates per run × ≥ 12 runs** against an independent high-sample reference. Report `Var × work` speedup, empirical `t_7` coverage, max/RMS `z`-score vs reference, order-invariance check (two different demand orders yielding the same settled light), and **moving the box by `+0.5 m` in `x`** (dirty fraction + fresh-vs-repaired parity).
3. **Mandatory negative controls** that MUST fail quantitatively (e.g., removing your residual/bias closure; breaking R8 independence by reusing pilot draws in production; culling the remote Gallery 4 mirror by distance; pushing into grazing `r = 0.40` or dense occlusion without your safeguard).
4. **Honest ceiling & pre-dispatch detector:** If 100× (or even 25×) cannot be reached simultaneously across all regimes and goal scales (12.5 cm, 1 m, wall, demanded reading), prove which exact mathematical term bounds the speedup, name the failure regime where your method loses to plain Monte Carlo, and give the cheap measurable pre-dispatch test that switches back cleanly.
