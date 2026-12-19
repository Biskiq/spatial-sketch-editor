# G4 Stage 6b · WS6-measure: Production-Scale Spatial Accuracy

**Status: Complete (Class K + Class S evidence).** Pinned to post-WS0 baseline commit
`0d4d4131233710d855c3378c96b05e7e2f9232ab` (PR #625). Zero production publication, residency,
scheduling or reconstruction files were modified. No WS6-correct mechanism (adaptive refinement,
Replicate-SURE bandwidth, caster-guided emission) was implemented here, and no final WS5-dependent
capacity parameter was prematurely selected.

## Provenance and Reproduction

- **Pinned baseline:** `0d4d4131233710d855c3378c96b05e7e2f9232ab` (`origin/main` after PR #625).
- **Evidence bundle:** [`ws6-measure-evidence.json`](./ws6-measure-evidence.json) (full run, 1,163.8 s on Apple M2, Node v26.7.0, `parityMaxAbsDiff = 0` against `produceCaustic()`).
- **Executable instruments:**
  - `apps/editor/tests/lib/render/g4/ws6-measure/stats.ts` — exact Student-$t$ CDF/quantiles, Welch–Satterthwaite df, B4/B18 mechanical gate and inconclusive evaluator, Anderson–Darling test against $t_\nu$, $R_{\text{L1}}$ variance diagnostic, Tier 3 Richardson GCI.
  - `apps/editor/tests/lib/render/g4/ws6-measure/references.ts` — H8-independent three-tier references (own Xoshiro128** PRNG, own FP64 Snell/Fresnel forward and reverse ball-lens physics, exact analytic Cabinet/Hall/Gaussian truths).
  - `apps/editor/tests/lib/render/g4/ws6-measure/metrics.ts` — B5 continuous consumed-field and fixed display-kernel evaluation, B6 resolution envelope $\sigma_{\text{res}}(h)$, B1 exact five-term error decomposition.
  - `apps/editor/tests/lib/render/g4/ws6-measure/experiments.ts` — full measurement suite.
  - `apps/editor/tests/lib/render/g4/stage-6b-ws6-measure.test.ts` — 8 contract and instrument-validation tests.
  - `apps/editor/tests/e2e/g4-stage-6b-ws6-measure/run.ts` — reproducible CLI runner.

```sh
# Contract and fast-mode parity verification (~25 s)
npx vitest run --mode fast apps/editor/tests/lib/render/g4/stage-6b-ws6-measure.test.ts

# Full WS6-measure evidence regeneration (M = 200 updates + ladders + phase sweeps + references, ~19 min)
NODE_OPTIONS="--max-old-space-size=6144" npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b-ws6-measure/run.ts
```

---

## 1. Executive Findings

1. **Production receivers are fundamentally under-resolved for lens-scale caustics.** At production leaf size ($h = 125\text{ mm}$ Cabinet, $250\text{ mm}$ Hall), 2–4 cm $\sigma$ features have $h/\sigma \in [3.1, 12.5]$, producing **$-66.8\%$ to $-99.2\%$ peak attenuation** and **$120.8\%$–$194.4\%$ continuous L1 error** even with zero Monte Carlo noise. All such features report `INCONCLUSIVE — UNDER-RESOLVED` under B6/B18.
2. **Stage 2b's U2 qualification (`h = 6.25 mm`, $\sigma = 2\text{ cm}$) fails at worst-case corner alignment and under continuous consumed-field gating.** Center-phase peak error reproduces Stage 2b (`−3.09%` vs `−3.04%`), but corner alignment $(0,0)$ reaches **`−5.36%` peak error** (fails $\le 5\%$) and **`9.77%` continuous L1** (fails $\le 8\%$; Stage 2b's `1.71%` was cell-average L1, which hid the $O(h)$ piecewise-constant projection error). Meeting all spatial gates across all 10 sub-cell phases requires **$h/\sigma \le 0.20$** (`h_min = 3.91 mm` for $\sigma = 2\text{ cm}$: worst-phase peak `−2.17%`, FWHM `+1.09%`, continuous L1 `6.03%`).
3. **Neumann's fixed bandwidth ($\sigma_{\text{smooth}} = h/2$) stalls progressive settling above the 8% L1 gate.** Across progressive accumulation from $1\times$ (`32,768` roots) to $64\times$ (`2,097,152` roots) on the Cabinet at $h = 125\text{ mm}$, sampling L1 decays cleanly as $N^{-1/2}$ (`16.30% → 2.85%`), but Neumann kernel bias remains frozen at **`10.68%`**, stalling total continuous L1 at **`13.28%`**. Unsmoothed Identity clears the 8% L1 gate by $16\times$ (`7.04%`) and reaches `4.20%` at $64\times$.
4. **The production disagreement guard (`patchRelativeL1 <= 0.08`) is anti-correlated with spatial accuracy.** On the Cabinet mirror step-edge phase sweep ($h = 125\text{ mm}$), `patchRelativeL1` drops to `0.018` precisely when true continuous L1 worsens to `29.6%`, while triggering on `2/8` shifts where the edge aligns with a 0.5 m D1 patch boundary. At $h = 31.25\text{ mm}$ on a $\sigma = 4\text{ cm}$ Gaussian (`−25.8%` peak error, `26.1%` L1), `patchRelativeL1 = 0.0225` still selects Neumann.
5. **Footprint flux SE is well calibrated over $M = 200$ updates, but cell/patch/peak intervals fail under bias, low-hit skewness and Neumann spatial correlation.**
   - Footprint flux (store SE and replicate-functional SE): `SD/SE = 0.997`, **95% coverage = `96.0%`** (192/200, Wilson `[92.3%, 98.0%]`), Anderson–Darling $A^2 = 0.686$ ($p = 0.57$). Stage 6a's `0.84` over $M = 24$ was small-sample variance.
   - Single-update 10% footprint flux gate passes only **`94/200` (`47.0%`)**, median bound `10.33%` — confirming the single-update gate is unreliable at `32,768` roots, whereas progressive accumulation clears it by $2\times$ (`65,536` roots).
   - **B16 spatial correlation:** Naive cell-quadrature SE underestimates true footprint SE by **`1.46×`** (variance understated by `2.14×`), collapsing coverage to `87.5%` ($A^2 = 6.12, p = 0.00085$). On a lit D1 patch, naive quadrature understates SE by **`1.33×`**.
   - **Solver error is negligible** ($\sim 10^{-12}$ relative L1) across every rung tested.
6. **B11 and B12 are confirmed empirically:** A 10 cm glass sphere in a 4×4 m room intercepts only **`0.111%`** of scene-aperture roots (`~36` hits per `32,768`-root update). Even with caster-guided emission, meeting the 5% peak gate on a sharp ball-lens focus ($\text{FWHM} = 16.15\text{ mm}$, $\sigma \approx 6.86\text{ mm}$) at $h = 1.95\text{ mm}$ requires **`~500,000` focus hits** (`−0.81% ± 2.01%`), which would cost **`450,000,000` unguided scene-aperture roots**. Caster-guided emission (B12) and progressive settling (R11) are both strictly necessary.
7. **B10 adaptive 2:1 leaf counts are confirmed:** Exact 2:1 balanced quadtree refinement around a $\sigma = 2\text{ cm}$ focus down to $h_{\min} = 3.91\text{ mm}$ adds **`768`–`1,056` leaves** (`1,792`–`2,080` total on a 4×4 m floor vs `1,048,576` uniform — **504×–585× compression**). Uniform $h = 31.25\text{ mm}$ in `buildV1ReceiverGeometry` (`33,792` leaves) exceeded a 4 GiB V8 heap (OOM), demonstrating that uniform fine receivers are infeasible even for a single room.

---

## 2. Three-Tier Reference Validation (B2, H8)

All references use an independent Xoshiro128** PRNG and independent FP64 ray/Snell/Fresnel code (zero shared production transport or RNG modules).

### Tier 2: Independent Ball-Lens Forward vs Reverse Cross-Check

Physical witness: $R = 0.10\text{ m}$ crown-glass sphere ($n = 1.50$) centered at $y = 0.165\text{ m}$ above $y = 0$ under a $2.5^\circ$ half-angle vertical sun ($E = 10\text{ W/m}^2$). Forward fine grid: $128 \times 128$ ($h_{\text{ref}} = 1.953\text{ mm}$), 12 replicates × 250,000 rays (`3,000,000` rays total). Reverse cross-check: 8 replicates × 100,000 hemisphere-cone rays per target cell.

- Forward total flux: `0.2508 ± 0.000101 W`
- Forward peak irradiance: `330.8 W/m²`, relative 95% half-width **`1.38%`** ($\le 5\% / 3 = 1.67\%$, meets reference precision gate)
- Forward FWHM: `16.32 mm` (implied Gaussian $\sigma = 6.93\text{ mm}$)

| Radius (mm) | Forward cell mean (W/m²) | Reverse cell mean (W/m²) | Rel. diff | Welch $z$ |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 322.9 | 320.9 | +0.61% | +0.52 |
| 10 | 105.7 | 105.0 | +0.70% | +0.57 |
| 20 | 32.93 | 32.66 | +0.82% | +0.25 |
| 30 | 15.40 | 15.24 | +1.08% | +0.23 |

All four radii agree within $|z| \le 0.57$, establishing zero code-path bias between forward and reverse physics.

### Tier 3: Richardson Triplet and GCI (Asymptotic vs Non-Asymptotic Rungs)

| Triplet ($r = 2$) | Monotone | Observed order $p$ | Extrapolate | $\text{GCI}_{\text{fine}}$ | Asymp. ratio | Status |
| --- | :---: | ---: | ---: | ---: | ---: | --- |
| $\sigma = 2\text{ cm}$ peak (`1.95, 3.91, 7.81 mm`) | Yes | 1.892 | 1.000 | 0.43% | 1.009 | **Valid** ($O(h^2)$) |
| $\sigma = 2\text{ cm}$ fidelity $1 - L_1$ (`1.95, 3.91, 7.81 mm`) | Yes | 1.056 | 0.998 | 3.62% | 1.032 | **Valid** ($O(h)$) |
| $\sigma = 2\text{ cm}$ peak (`31.25, 62.5, 125 mm`) | Yes | −0.340 | — | — | — | **Rejected** (non-asymptotic) |
| Cabinet mirror fidelity $1 - L_1$ (`31.25, 62.5, 125 mm`) | Yes | 0.982 | 1.000 | 3.53% | 1.028 | **Valid** ($O(h)$ step perimeter) |

---

## 3. U2 Sub-Cell Alignment Phase Sweep (B7)

Ten 2D sub-cell phases $(\phi_x, \phi_y) \in [0, 0.5]^2$ (center, edge-x, edge-y, corner, quarter-diag, quarter-edge, eighth-corner, third-diag, asym-10-40, asym-15-35) evaluated against exact continuous fields (B5). Worst phase is always **corner** $(0, 0)$.

| Scale $h$ (mm) | $\sigma$ (cm) | $h/\sigma$ | Under-res. | Center Neumann peak | Worst (corner) Neumann peak | Worst Neumann FWHM | Worst Neumann cont. L1 | Worst Identity peak / L1 | All 10 phases pass? |
| ---: | ---: | ---: | :---: | ---: | ---: | ---: | ---: | ---: | :---: |
| **6.25 (U2)** | **2** | **0.313** | No | **−3.09%** | **−5.36%** | +2.80% | **9.77%** | −3.18% / 9.55% | **No** |
| 6.25 (U2) | 4 | 0.156 | No | −0.80% | −1.40% | +0.65% | 4.78% | −0.81% / 4.75% | **Yes** |
| 125.00 | 2 | 6.250 | **Yes** | −89.67% | −96.79% | +463.6% | 167.5% | −95.98% / 162.4% | No (`INCONCLUSIVE`) |
| 31.25 | 2 | 1.563 | **Yes** | −37.86% | −58.92% | +52.0% | 55.67% | −49.97% / 48.48% | No (`INCONCLUSIVE`) |
| 7.81 | 2 | 0.391 | No | −4.69% | −8.10% | +4.16% | 12.34% | −4.91% / 11.93% | **No** |
| **3.91** | **2** | **0.195** | No | **−1.25%** | **−2.17%** | **+1.09%** | **6.03%** | −1.26% / 5.97% | **Yes** |
| 1.95 | 2 | 0.098 | No | −0.32% | −0.55% | +0.28% | 2.99% | −0.32% / 2.99% | **Yes** |
| 125.00 | 4 | 3.125 | **Yes** | −66.81% | −87.21% | +182.1% | 120.8% | −83.97% / 109.4% | No (`INCONCLUSIVE`) |
| 31.25 | 4 | 0.781 | **Yes** | −15.43% | −25.82% | +15.87% | 26.10% | −17.74% / 23.83% | No (`INCONCLUSIVE`) |
| **7.81** | **4** | **0.195** | No | **−1.25%** | **−2.17%** | **+1.09%** | **6.03%** | −1.26% / 5.97% | **Yes** |
| 3.91 | 4 | 0.098 | No | −0.32% | −0.55% | +0.28% | 2.99% | −0.32% / 2.99% | **Yes** |

### Cabinet Mirror Step-Edge Phase Sweep (8 Sub-Cell Shifts)

- **$h = 125\text{ mm}$:** Neumann continuous L1 spans `10.68%` (aligned) to **`29.62%`** (half-cell shifted); Identity spans `0%` to `24.22%`. The production disagreement guard triggers on only `2/8` shifts (`patchL1` range `[0.018, 0.107]`).
- **$h = 250\text{ mm}$:** Neumann continuous L1 spans `21.01%` to **`56.84%`**; Identity spans `0%` to `46.87%`. Guard triggers on `5/8` shifts (`patchL1` range `[0.032, 0.210]`).

---

## 4. Scene Measurement Ladder & Five-Term Decomposition (B1, B3, B5)

### Cabinet Ladder (`{250, 125, 62.5, 31.25} mm`)

Exact telescoping identity residual across all rungs: $\le 1.0 \times 10^{-17}$ (zero double-counting). Coverage error is `0.00%` on the exact planar Cabinet floor; projection error is `0.00%` when the 1×1 m mirror footprint aligns with dyadic cell edges (and rises to `24.2%`/`46.9%` at worst-case step-edge phase).

| $h$ (mm) | Regime (roots) | Leaves | Guard sel. (`pL1`) | Cont. L1 (N) | Disp. L1 ($\sigma=2.5\text{ cm}$) | Solver L1 | Sampling L1 | Kernel L1 | Dominant | Flux gate (B4) |
| ---: | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 250.00 | single (`32k`) | 528 | Neumann (`0.067`) | 15.43% | 69.47% | `1.4e-12` | 6.95% | **21.01%** | kernel | pass (`−1.35% ± 6.47%`) |
| 250.00 | settled 16× (`524k`) | 528 | Identity (`0.202`) | 23.31% | 72.03% | `1.2e-12` | 3.07% | **21.01%** | kernel | pass (`+0.09% ± 1.79%`) |
| 125.00 | single (`32k`) | 2,112 | Neumann (`0.033`) | 21.29% | 22.83% | `1.2e-12` | **15.16%** | 10.68% | sampling | pass (`−4.38% ± 3.35%`) |
| 125.00 | settled 16× (`524k`) | 2,112 | Identity (`0.101`) | 14.74% | 13.72% | `7.5e-13` | 4.79% | **10.68%** | kernel | pass (`−1.05% ± 1.54%`) |
| 62.50 | single (`32k`) | 8,448 | Neumann (`0.018`) | 42.27% | 29.93% | `1.2e-12` | **32.21%** | 5.38% | sampling | inconclusive (HW `9.60%`) |
| 31.25* | single (`32k`) | 33,792* | Neumann (`0.026`) | 60.76% | 30.21% | `1.5e-12` | **60.25%** | 2.70% | sampling | inconclusive (HW `6.81%`) |

*\*Note: Uniform `31.25 mm` through V1 `buildV1ReceiverGeometry` creates 33,792 leaves and exhausted V8's 4 GiB heap; this rung was executed on the `O(N)` uniform grid (`128 × 128` top-floor leaves) with identical mirror optics and production Neumann CG.*

### Multi-Room Hall Per-Room Ladder (3 Rooms, `32,768` Roots)

| $h$ (mm) | Total leaves | Production cap (`8,192`) | Guard (`pL1`) | Room 0 flux / L1 / centroid | Room 1 flux / L1 / centroid | Room 2 flux / L1 / centroid |
| ---: | ---: | --- | --- | --- | --- | --- |
| 250 | 4,224 | Fits | Neumann (`0.069`) | `6.50` (+2.1%) / `25.1%` / `5.7 mm` | `6.96` (+9.3%) / `33.6%` / `24.2 mm` | `6.35` (−0.3%) / `27.9%` / `20.3 mm` |
| 125 | 16,224 | **Coarsened** | Neumann (`0.035`) | `7.47` (+17.4%) / `51.1%` / `29.3 mm` | `6.60` (+3.7%) / `57.8%` / `9.5 mm` | `5.68` (−10.8%) / `48.0%` / `43.4 mm` |

Dividing a fixed `32,768`-root budget across three rooms and finer uniform cells nearly doubles per-room continuous L1 (`25–34% → 48–58%`), demonstrating that finer cells without progressive accumulation and targeted emission degrade spatial accuracy.

---

## 5. Lens ROI Ladder, B10 Leaf Counts & B11 Settling Hypothesis

Physical ball-lens witness ($\text{FWHM} = 16.15\text{ mm}$, implied $\sigma = 6.86\text{ mm}$, scene-aperture hit fraction = `0.111%` → **`36.4` hits per 32,768-root scene update**):

| $h$ (mm) | Under-res. | Zero-noise N peak / L1 | Focus hits | Equiv. unguided scene roots | Finite-hit N peak (±95% HW) | Cont. L1 | 5-term L1 (samp / kern / proj) | Peak gate (B4/B18) |
| ---: | :---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 125.00 | **Yes** | −98.81% / 129.7% | — | — | — | — | — | `INCONCLUSIVE — UNDER-RESOLVED` |
| 31.25 | **Yes** | −89.24% / 65.3% | 32,768 | 29.5M | −89.07% ± 0.10% | 65.7% | `1.4% / 24.3% / 65.9%` | `INCONCLUSIVE — UNDER-RESOLVED` |
| 7.81 | **Yes** | −40.78% / 19.0% | 32,768 | 29.5M | −38.55% ± 2.28% | 29.1% | `5.5% / 5.8% / 18.2%` | `INCONCLUSIVE — UNDER-RESOLVED` |
| 3.91 | **Yes** | −15.73% / 9.6% | 150,000 | 135M | −12.59% ± 3.44% | 20.8% | `5.8% / 2.2% / 9.3%` | `INCONCLUSIVE — UNDER-RESOLVED` |
| 1.95 | No | −6.18% / 5.0% | 32,768 | 29.5M | +13.16% ± 6.35% | 56.3% | `23.8% / 1.1% / 4.8%` | **FAIL** |
| 1.95 | No | −6.18% / 5.0% | 150,000 | 135M | +4.01% ± 5.59% | 31.5% | `11.5% / 1.1% / 4.8%` | `INCONCLUSIVE` (HW too wide) |
| **1.95** | **No** | −6.18% / 5.0% | **500,000** | **450M** | **−0.81% ± 2.01%** | **19.2%** | `6.7% / 1.1% / 4.8%` | **PASS** (peak); L1 still needs settling/SURE |

### B10 Exact 2:1 Balanced Quadtree Leaf Counts (4×4 m Floor)

| Base $h$ (mm) | Target $h_{\min}$ (mm) | Focus $\sigma$ (cm) | Refine radius | Added leaves | Total leaves (with 2:1 closure) | Uniform leaves at $h_{\min}$ | Compression |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 125 | 3.91 | 2.0 | $2.5\sigma$ | **768** | 1,792 | 1,048,576 | 585× |
| 125 | 3.91 | 2.0 | $3.0\sigma$ | **1,056** | 2,080 | 1,048,576 | 504× |
| 125 | 1.95 | 2.0 | $2.5\sigma$ | **2,556** | 3,580 | 4,194,304 | 1,170× |
| 250 | 3.91 | 2.0 | $3.0\sigma$ | **1,092** | 1,348 | 1,048,576 | 778× |

---

## 6. Calibration Over $M = 200$ Independent Updates & Progressive Settling (B15–B17)

Current production configuration: Cabinet at $h = 0.125\text{ m}$ (`2,112` leaves), $R = 8 \times 4,096 = 32,768$ IID roots per update, 200 independent epochs/seeds. Bit-identical parity with `produceCaustic()`: `maxAbsDiff = 0`. Neumann selected in `200/200` updates (`guardPatchL1` median `0.0342`, max `0.0384`).

### Stratified Calibration Against Exact Analytic Truth

| Stratum | Truth | Pooled mean | Rel. bias ($z_{\text{pool}}$) | Cross-update SD | RMS reported SE | SD/SE | 95% coverage (Wilson CI) | AD $A^2$ ($p$) | Diagnosis |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| Footprint flux (store SE) | 6.365 | 6.379 | +0.20% (+0.86) | 0.215 | 0.216 | **0.997** | **96.0%** `[92.3, 98.0]` | 0.686 (`0.57`) | **Calibrated** |
| Footprint flux (replicate func.) | 6.365 | 6.379 | +0.20% (+0.86) | 0.215 | 0.216 | **0.997** | **96.0%** `[92.3, 98.0]` | 0.686 (`0.57`) | **Calibrated** |
| Footprint flux (naive cell quad.) | 6.365 | 6.379 | +0.20% (+0.86) | 0.215 | 0.143 | **1.508** | **87.5%** `[82.2, 91.4]` | 6.12 (`0.0009`) | **Fails (B16 correlation)** |
| Lit interior D1 patch | 1.591 | 1.491 | −6.30% (−15.6) | 0.091 | 0.097 | 0.938 | **86.5%** `[81.1, 90.6]` | 101 (`<1e-6`) | **Fails (Neumann edge leakage)** |
| Adjacent dark D1 patch | 0.000 | 0.048 | +4.75% (+77.5) | 0.0087 | 0.0079 | 1.09 | **0.0%** `[0.0, 1.9]` | 1,400 (`<1e-6`) | **Fails (Neumann leakage)** |
| Lit interior cell (Neumann) | 6.365 | 6.196 | −2.66% (−1.99) | 1.21 | 1.16 | 1.04 | **90.5%** `[85.6, 93.8]` | 6.46 (`0.0006`) | **Fails (low-hit skewness)** |
| Lit interior cell (Identity) | 6.365 | 6.094 | −4.26% (−2.15) | 1.78 | 1.74 | 1.02 | **91.5%** `[86.8, 94.6]` | 6.96 (`0.0003`) | **Fails (low-hit skewness)** |
| Peak cell ($\max_c E_c$, Neumann) | 6.365 | 15.09 | +137.1% (+143) | 0.861 | 0.820 | 1.05 | **0.0%** `[0.0, 1.9]` | 2,090 (`<1e-6`) | **Fails (order-statistic bias)** |

### B16 Spatial Correlation, $R_{\text{L1}}$ Diagnostic & B17 Replicate Split

- **B16 spatial correlation factor:** True replicate SE / naive cell-quadrature SE = **`1.462`** on footprint flux (`0.2084` vs `0.1426`) and **`1.332`** on a lit D1 patch (`0.0937` vs `0.0703`).
- **$R_{\text{L1}}$ diagnostic:** Observed mean successive-update cell L1 = **`0.2881`** (reproducing Stage 6a's `0.29`); flux-weighted cell relative SE = **`18.7%`**; Gaussian-difference prediction = `0.2110`; **$R_{\text{L1}} = 1.366$** (the 37% excess reflects low-hit discrete skewness + Neumann spatial correlation across neighboring cells).
- **B17 (`R = 16 × 2,048` vs `R = 8 × 4,096` at matched 32,768 roots, $M = 32$):** Median 95% footprint-flux half-width drops **`7.9%`** (`7.81% → 7.20%`, ratio `0.921`, near theoretical $t_{15}/t_7 = 0.901$); `SD/SE = 0.655` (conservative over $M = 32$), `AD A² = 2.10` (does not reject $t_{15}$). Because halving roots/replicate halves per-replicate cell hit counts, `R = 16` should only be used when target cells are well populated (settled generations or caster-guided emission).

### Progressive Settling Curve (`1× .. 64×` Updates at $h = 125\text{ mm}$)

| Updates | Cumulative roots | Neumann cont. L1 | Identity cont. L1 | Sampling L1 | Kernel L1 | Flux err ± 95% HW | Flux $\le 10\%$? | L1 $\le 8\%$ (N / I)? |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| 1× | 32,768 | 22.01% | 23.92% | 16.30% | 10.68% | −1.70% ± 7.69% | Yes* (47% rate) | No / No |
| 2× | 65,536 | 18.98% | 16.74% | 11.30% | 10.68% | +1.15% ± 6.66% | **Yes** | No / No |
| 4× | 131,072 | 16.87% | 11.38% | 8.11% | 10.68% | +0.19% ± 4.83% | **Yes** | No / No |
| 8× | 262,144 | 16.28% | 9.44% | 6.55% | 10.68% | −1.89% ± 2.16% | **Yes** | No / No |
| **16×** | **524,288** | **14.43%** | **7.04%** | 4.84% | **10.68%** | −0.04% ± 2.49% | **Yes** | **No / Yes** |
| 32× | 1,048,576 | 13.92% | 5.43% | 3.68% | 10.68% | +0.07% ± 2.19% | **Yes** | **No / Yes** |
| 64× | 2,097,152 | 13.28% | 4.20% | 2.85% | 10.68% | +0.33% ± 1.72% | **Yes** | **No / Yes** |

---

## 7. Claim Adjudication

| Existing claim or hypothesis | Status | Evidence |
| --- | --- | --- |
| Cabinet total flux is unbiased (`z +0.30` in 6a) | **Supported** | $M = 200$ pooled mean `6.379` vs `6.365` (`+0.20%`, $z = +0.86$). |
| Reported SE is calibrated (`SD/SE 0.84` in 6a) | **Refined / Split** | **Supported** for footprint flux (`SD/SE = 0.997`, coverage `96.0%`, $A^2 = 0.686$); **Fails** for patches, lit cells and peak cells due to Neumann bias, low-hit skewness and order-statistic bias. |
| Single-update 10% footprint flux gate holds at production budget | **Refuted** | Passes only `94/200` (`47.0%`, median bound `10.33%`). Holds on settled field ($\ge 2\times$). |
| Stage 2b U2 (`h = 6.25 mm`, $\sigma = 2\text{ cm}$) passes spatial gates | **Refuted at worst phase / B5** | Corner peak `−5.36%` (>5%), continuous L1 `9.77%` (>8%). Passes at $h = 3.91\text{ mm}$ (`−2.17%` peak, `6.03%` L1). |
| Disagreement guard (`patchL1 <= 0.08`) protects spatial accuracy | **Refuted** | Anti-correlated with true L1 on step-edge shifts (`pL1 = 0.018` at `29.6%` L1); selects Neumann at `25.8%` peak error. |
| Advisor B10 (`h_min ≈ 3.9 mm`, `530–1,160` adaptive leaves per $\sigma = 2\text{ cm}$ focus) | **Supported** | Exact 2:1 quadtree gives `768–1,056` added leaves at `3.91 mm` (504×–585× compression vs uniform). |
| Advisor B11 (one 32k-root update cannot pass 5% lens peak gate; needs $\sim 1.5\text{–}5 \times 10^5$ focus hits) | **Supported** | At $h = 1.95\text{ mm}$, `32k` hits fail (`+13.2% ± 6.4%`), `150k` hits are inconclusive, `500k` hits pass peak (`−0.81% ± 2.01%`). |
| Naive cell-quadrature SE is valid under Neumann smoothing | **Refuted** | Understates footprint SE by `1.46×` (coverage `87.5%`) and patch SE by `1.33×`. |

---

## 8. Engineering Implications for WS6-correct & WS5 Dependencies

### Concrete Implications for WS6-correct

1. **Adaptive 2:1 refinement is mandatory.** Uniform refinement is impossible (uniform `31.25 mm` OOMs a 4 GiB V8 heap on a single room). Target $h/\sigma \le 0.20$ in concentrated regions (`h_min = 3.91 mm` for $\sigma = 2\text{ cm}$, `1.95 mm` for sharper $\sim 7\text{ mm}$ ball-lens foci).
2. **Retire the disagreement guard; implement pilot-only per-region Replicate-SURE continuous bandwidth $\lambda$.** Fixed $\sigma_{\text{smooth}} = h/2$ permanently caps settled accuracy (`10.68%` irreducible kernel L1 on the Cabinet). As cumulative $N$ grows, Replicate-SURE must shrink $\lambda \to 0$ on sharp edges and well-populated interiors so settled fields converge to the continuous truth.
3. **Caster-guided emission (B12) is non-negotiable for lens caustics.** Without it, a 10 cm lens intercepts `0.111%` of aperture roots, making `500,000` focus hits cost `450M` scene roots. Defensive mixture guiding (ADR §6, `baseShare = 0.25`) brings the required roots into interactive progressive settling range.
4. **Progressive accumulation to a settled field (R11) with replicate-level functionals (B16).** Single `32,768`-root updates cannot pass either the 10% footprint flux gate reliably (`47%`) or the 8% L1 gate (`22%`). Report intervals strictly from replicate-level functionals, never cell-SE quadrature, and never report single-replicate peak averages (`+137%` order-statistic bias).
5. **Solver tolerance requires no change.** Production PCG (`1e-12`) contributes $\sim 10^{-12}$ L1 error; WS5/WS6-correct should not relax it (C27), nor spend work tightening it.

### Decisions Remaining Dependent on WS5 Capacity and Value Curves

Do **not** freeze these in WS6-measure; select them jointly with WS5's M2 physical envelope and value-per-MiB curves (§5.4):

- **Maximum adaptive leaf cap** (whether `8,192` or a larger allocation enters $B_{\min}$ / optional increments, especially when multiple foci coexist in the Grand Hall or exhibition World).
- **Final $h_{\min}$ floor** (`3.91 mm` vs `1.95 mm` on curved lenses) traded against M2 memory and slice-time budgets.
- **Replicate split $R \times n$** (`16 × 2,048` vs `8 × 4,096` vs progressive doubling) given store moment bytes (`leaves × R × sources × 2 × dim × 8 B`).
- **Target settle time and root-doubling schedule** under WS5's 2:1 G3/G4 alternation and 8 ms cooperative slicing.

---

## 9. Methodological Deviations, Limitations and Unresolved Uncertainties

- **Uniform `31.25 mm` scene-ladder rung:** Executing `buildV1ReceiverGeometry` at uniform `31.25 mm` (`33,792` leaves) exceeded V8's 4 GiB heap; this single rung was measured on our `O(N)` uniform grid (`128 × 128` top-floor leaves) using identical Cabinet mirror optics and production Neumann CG, while `{250, 125, 62.5} mm` ran through the full V1 production pipeline.
- **Dielectric admission boundary:** Because production `caustic-producer.ts` currently withholds all dielectric casters until WS1 (`ordinary-partition-unqualified`), the physical ball-lens ROI ladder was evaluated on the independent Snell/Fresnel ball-lens physics + production Neumann CG reconstruction pipeline rather than through `produceCaustic()`. Once WS1 lifts dielectric withholding, WS6-correct will re-verify the lens ROI ladder end-to-end through `produceCaustic()`.
- **Curved/tessellated coverage error:** On planar Cabinet/Hall floors, V1 geometric coverage error is identically zero (`0.00%`). Curved receiver charts and alpha-cutout coverage errors remain to be quantified in WS6-correct once curved/dielectric exhibition receivers are active in production.
- **Spectral-first & broad-transmission calibration:** Calibration here covers the current production RGB mirror configuration; WS6-correct and WS8 must re-run $M = 200$ calibration for adaptive receivers, dielectric lenses, broad frosted-pane transmission and spectral-first composition per §5.5.
