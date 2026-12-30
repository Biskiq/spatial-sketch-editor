# Brief E: Direct, portal, visibility and frosted-sheet transport on persistent architectural Worlds

You need no other document; you have no repository access. Derive, falsify and measure; a passive literature survey is not useful. State of every claim whether it is proven mathematically, measured by you in code, or a hypothesis.

**Intellectual freedom.** This is a focused mathematical commission on Biskiq's single largest measured runtime and error bottleneck: **direct, portal, visibility, and frosted-sheet transport (77–82 % of GPU time, 32–50 % of missed goals, and the #1 missed-goal photon class `pane1`)**. You have complete freedom to use or combine established computational-geometry, numerical-integration, or Monte Carlo techniques (discontinuity meshing, aspect graphs, shadow volumes, conservative shaft culling, analytic polygonal / LTC / spherical-harmonic quadrature, world-space RIS/ReSTIR, path guiding, control variates, secondary-emitter portal transport) or invent new constructions. **Novelty is not a requirement; transformative efficiency and provable physical accuracy are.** Treat the shaft-culling measurements below as empirical evidence, **not** as a prescribed mechanism.

---

## 1. The problem and why it dominates the solve

Biskiq is a browser-based architectural editor computing physically accurate lighting across furnished rooms on a laptop GPU (**WebGPU, 32-bit floats, no hardware ray tracing**, ≤ 100 MB working residency budget, compute passes ≤ 50 ms), keeping transport state alive across interactive edits (moving furniture, dimming lamps, Undo, camera moves). Critically, Biskiq's architecture maintains **one persistent physical World solution with complete coarse illumination everywhere, while refining accuracy selectively by semantic demand and optical dependencies** — it does **not** require simultaneous uniform fine gathering on every cell of every room (especially across multi-room or 100-gallery Worlds) before delivering accurate foreground light.

At settled evaluation (or on demanded regions and their optically coupled portals), the solver must produce trustworthy standard errors (from **8 strictly independent replicates**) for linear goals (12.5 cm base cells refined down to 1 mm at sharp features, 25 cm footprints, 50 cm `D1` patches, whole surfaces, and refined peaks), with target SEs of 0.75–3 % (1 % at peaks, 1 % surface floor) and a 5 % whole-field RMS noise limit.

All exterior daylight — a collimated 0.5° **sun** (and **moon**), a nonuniform tabulated **sky** hemisphere (`L_sky(ω)` with circumsolar/horizon gradient), and a **ground** hemisphere — enters furnished rooms through authored, planar, rectangular **Openings** fitted with flat thin glass **Sheets** (smooth `r = 0` with multi-bounce Fresnel transmission `(1−F)/(1+F)·(1−F^{128})`, near-smooth `r ≤ 0.045`, or frosted/rough GGX transmission `r = 0.05–0.30`). In multi-room Worlds, light also travels through **chains of interior Openings** (e.g., three aligned 0.4 m Openings connecting four galleries).

Currently, direct light through openings is computed eagerly across the entire World by **receiver-side point gathering**: every one of 45,000–66,000 receiver cells independently shoots 8 batches × 16–32 Owen-scrambled Sobol rays toward front-facing sheets, tracing full BVH visibility rays through the entire room. Light passing through a **frosted sheet** (`r ≥ 0.05`) and bouncing once off a rough wall (`pane1`) is traced by forward photons.

### Measured bottleneck on real architectural Worlds (base Apple M2, 16 GB, WebGPU)

| Measured quantity | Gallery (44,799 cells, 138,432 goals) | Hall (65,913 cells, 275,421 goals) |
| --- | ---: | ---: |
| Share of total GPU compute time in **direct + reflected gather** | **77 %** | **82 %** |
| Share of total GPU compute time in forward photons | 7 % | 5 % |
| Goals missed with **ZERO photons** (gather + planar baseline alone) | **2,009 of 6,277 (32 %)** | **6,276 of 12,606 (50 %)** |
| Whole-field RMS noise floor from gather alone (limit 5 %) | 0.46 % | **2.55 %** |
| Total misses when adding **ONLY `pane1` (1 frosted sheet + 1 bounce)** | **4,012** (+2,003!) | **9,213** (+2,937!) |
| Cells owned by current exact reverse-beam integral (`reverse-planar-gather`) | 345 sun / **0 sky** | 68 sun / **0 sky** |

Even if multi-bounce room photons became infinitely fast and noise-free, **~80 % of GPU time and 32–50 % of all missed goals** would still remain inside direct gather — plus another **~2,000–3,000 misses** from `pane1` frosted-sheet transmission!

---

## 2. What we already tested, measured, and observed

1. **Exact reverse planar gather (`reverse-planar-gather`):** Integrates collimated beams through separating-plane-certified clear sheets. On the 27 lit cells it owned in an east-window test cohort, `Var × time` fell **65×** [56, 76]. **Limitation:** owns `< 1 %` of mounted cells (345 Gallery, 68 Hall), owns **zero** sky cells, and cannot handle frosted sheets.
2. **Owen-scrambled Sobol on `(cell, sheet/disc)` with exact conditional triangle CDF inversion (CP2):** Cut direct-gather field variance by **2.3–2.8×** (sun), **1.7×** (sky), **1.4–1.5×** (ground) at near-zero cost. Does not exploit visibility coherence across cells or analytic portal integration.
3. **Independent-pilot per-cell adaptive gathering (`IND_BYPLACE`, CP2):** Uses an independent pilot to drop smooth cells to `1/8` samples while keeping penumbra/peak cells at full samples. Cuts gather wait ~30–35 %, **but** still traces millions of redundant BVH visibility rays across unobstructed walls, suffers SIMD/warp divergence on mixed blocks, and remains `O(1/√N)` on penumbra and frosted sheets.
4. **Empirical visibility structure on a closed architectural room, plus a measured multi-opening pitfall:**
   - On a `6 × 3 × 5 m` room with one interior box `[2.2, 0, 1.6]..[3.4, 1.1, 2.6]` and one rectangular window on `x = 0` (`y ∈ [0.9, 2.4]`, `z ∈ [1.2, 3.4]`, `8,064` receiver cells of `12.5 cm`), a simple conservative separating-plane frustum test between each `(cell, window)` pair and the box found: **11.9 % (960 cells)** back-facing (`V ≡ 0`), **78.4 % of front-facing cells (5,571 of 7,104)** **certified 100 % unobstructed (`V ≡ 1`, zero visibility rays needed!)**, and **only 21.6 % (1,533 cells)** intersecting the blocker shaft (~1,162 partial penumbra, ~88 full umbra).
   - **Multi-opening correlation pitfall:** On an earlier two-opening transfer test, naive factored approximation (multiplying average visibilities across sequential openings) produced **19.9–26.4 % normalized L1 error** because ray alignment across openings is strongly correlated; exact line-space / frustum intersection reproduced the enumerated transfer. Any portal-chain method must preserve angular correlation across openings (never average portal colour/visibility independently!).

---

## 3. Hard constraints (must all hold)

- **Complete coarse coverage + demand-driven refinement (order-invariant):** Support a fast, complete coarse direct/portal illumination pass across all rooms (e.g., coarse `usual / 8` nested Sobol or coarse patch-level portal integration) followed by **demand-ordered fine certification, quadrature, penumbra, and frosted-sheet refinement** on demanded charts and their optically coupled openings/portals. Reordering demand must never bias the settled estimate or create camera-dependent World keys.
- **Unbiased, or with a provable, computable error bound** included in every goal's reported error. Never approximate an uncertified penumbra as `V ≡ 1` without an exact residual or conservative bound, and never factor multi-opening visibility as independent averages.
- **Strict R8 independence.** Any stochastic term (e.g., penumbra visibility, frosted-sheet residual, RIS candidate pools) must yield 8 strictly independent replicate estimates per cell/goal with valid `t_7` coverage. Deterministic certified integrals contribute zero stochastic variance and add their deterministic quadrature/truncation bound explicitly.
- **Exact physical laws:** Preserve thin-sheet multi-bounce Fresnel transmission `(1−F)/(1+F)·(1−F^{128})`, nonuniform tabulated sky `L_sky(ω)` (with circumsolar peak), ground hemisphere, collimated 0.5° sun, and frosted GGX sheet transmission (`r = 0.04–0.30`).
- **Exact local edit invalidation:** Moving one interior object must invalidate **only** the visibility/portal regions affected by the union of old and new blocker bounds. Untouched regions survive bit-identically and repaired light must match a fresh solve within joint MC error.
- **Free gain-only linear relighting:** Scaling sky, sun, or ground gain must require zero new visibility rays.
- **WebGPU FP32 & ≤ 100 MB working residency** even when logical World size scales to 100 galleries (~2M cells) and ~50–500 openings/sheets, compute passes ≤ 50 ms, low warp divergence.

---

## 4. Core mathematical questions to derive and falsify

Work backward from **≥ 10× (challenge: 50×–100×) less `variance × work`** than uniform and adaptive Sobol gathering — both on single-room whole-World accuracy AND on **time-to-demanded-accuracy** in multi-room Worlds with complete coarse global coverage — while degrading gracefully in densely occluded scenes:

1. **Lazy / demand-driven visibility structure & multi-opening certification on persistent piecewise-planar Worlds.**
   Compare candidate ways to turn persistent semantic geometry into minimal visibility work without scanning unrelated rooms:
   - demand-ordered hierarchical conservative shaft/frustum certification (`demanded receiver quadtree × coupled openings`) producing `V ≡ 1`, `V ≡ 0`, and compact per-shaft blocker lists (typically 1–3 objects), plus **multi-opening frustum/line-space chaining** across interior doorways (preserving exact angular correlation, never factoring average visibilities!);
   - exact projected blocker clipping / 2D portal visibility / discontinuity meshing / shadow volumes;
   - or world-space visibility caching / unbiased control variates.
   Prove exact FP32-safe conservative certification (handling arbitrary tilted openings, thin walls, near-coplanar edges) and exact local edit invalidation when one blocker moves.
2. **Coarse-to-fine smooth integration where visibility is known (`V ≡ 1` or clipped visible portal polygon).**
   On an unobstructed `(cell, opening)` pair, the integral over flat rectangle `P` has no visibility discontinuities:
   $$E_{c,P} = \frac{1}{A_c} \int_{c} \int_{P} L_{\text{out}}(u, u \to x)\, \frac{\cos\theta_x \cos\theta_u}{\|x - u\|^2}\, dA_u\, dA_x$$
   Derive the fastest accurate evaluator for (a) uniform ground / smooth sky through a Fresnel thin sheet (analytic polygonal form factor, LTC, spherical-rectangle Gauss-Legendre, or tensor quadrature — proving error bounds as a function of `dist(c, P) / diam(c)` and handling cells touching the window sill where `dist → 0`), and (b) tabulated nonuniform sky `L_sky(ω)` with sharp horizon/circumsolar gradients (when does deterministic quadrature win vs a low-order control variate + tiny nested Sobol residual?). Show how a cheap coarse-everywhere evaluation cleanly refines into full accuracy on demanded surfaces without discarding coarse work.
3. **High-leverage, demand-ordered penumbra estimation (`0 < V < 1`).**
   For the ~10–25 % of cells in the penumbra (and especially demanded penumbra regions):
   - Compare shaft-culled local-blocker nested-Sobol raytracing (appending power-of-two prefixes `2 → 4 → 8 → 16` from the coarse base!), exact 2D projected blocker clipping onto `P`, **unoccluded analytic control variate `E_0` minus blocker-shadow integral** (sampling only the solid angle subtended by the shaft's local blocker(s)), and **unbiased World-Space RIS / ReSTIR** (using an independent frozen pilot target so R8 remains strictly independent!).
   - Analyze the small-blocker vs large-blocker variance regime (5 % vs 95 % occlusion of `P`) and derive the optimal unbiased switching or balance-heuristic MIS rule.
4. **Frosted / rough glass sheet transport (`r = 0.04–0.30`, solving `pane1`).**
   A frosted sheet illuminated by sun + sky acts as a **secondary directional area emitter** whose outgoing radiance `L_P(u, ω)` is convolved with a rough GGX transmission lobe. Derive how to compute coarse-everywhere + demand-refined direct receiver irradiance from a frosted pane AND 1-bounce `pane1` transport (e.g., portal quadrature / low-rank directional emitter + unbiased residual / MIS with forward photons) so `pane1` no longer dominates missed goals.
5. **Dense occlusion stress test & pre-dispatch detector.**
   In cluttered scenes (slatted blinds, dense columns, foliage) where most shafts are partial, determine the exact threshold where your method loses to adaptive Sobol gather and specify the cheap measurable pre-dispatch criterion that switches back cleanly.

---

## 5. What to return

1. **Derivations and proofs:** conservative visibility/certification safety (single-opening and multi-opening chains, with FP32 margin), quadrature error bounds (including near-sill `dist → 0`), unbiasedness and order-invariance of coarse-to-fine penumbra and frosted-sheet estimators, strict R8 independence (`t_7` validity), gain linearity, and exact local edit invalidation.
2. **A standalone Python benchmark (NumPy only, zero external dependencies)** on the `6 × 3 × 5 m` closed room (`LO = [2.2, 0, 1.6]`, `HI = [3.4, 1.1, 2.6]`, window on `x = 0` at `y ∈ [0.9, 2.4]`, `z ∈ [1.2, 3.4]`, `8,064` cells of `12.5 cm`, `1 m` squares, whole walls) across **four regimes**:
   - **Case 1:** nonuniform sky (with horizon/circumsolar gradient) + uniform ground through a smooth thin glass sheet (`r = 0`, multi-bounce Fresnel).
   - **Case 2:** collimated sun + sky through a frosted glass sheet (`r = 0.04` and `r = 0.20`), measuring direct light through the pane AND 1-bounce `pane1` on rough walls (`r = 0.85`).
   - **Case 3 (multi-opening demand-driven chain):** add an adjoining room separated by a wall with a `0.4 m` interior doorway (or 3 aligned doorways matching the 4-gallery witness); measure work-to-target-accuracy on a demanded region in the far room while maintaining coarse light everywhere, and verify correlation preservation across sequential openings.
   - **Case 4 (cluttered stress test):** 6 thin vertical slats/columns partially occluding the window.
   Compare (a) uniform gather, (b) independent-pilot adaptive per-cell gather (`IND_BYPLACE`), and (c) your estimator at equal ray/evaluation cost AND equal wall-clock time across 12.5 cm cells, 1 m squares, whole walls, and demanded subsets, with **8 independent replicates × ≥ 12 runs** against an independent reference. Include moving the box by `+0.5 m` in `x` (dirty fraction + fresh-vs-repaired parity) and an order-invariance test.
3. **Mandatory negative controls** that MUST fail quantitatively (e.g., treating uncertified penumbra as `V ≡ 1`; multiplying average visibilities across sequential openings; omitting near-sill handling or frosted-sheet residual; sharing pilot draws across production replicates).
4. **Failure regime & pre-dispatch detector:** exact occlusion density / slat count where your method loses to Sobol gather, and the cheap measurable threshold that detects it before production draws.
