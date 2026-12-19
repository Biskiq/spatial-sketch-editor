# G4 Stage 6b · WS6-measure: Production-Scale Spatial Accuracy

**Status: Complete (Class K + Class S evidence), revised after review.** Pinned to post-WS0 baseline
commit `0d4d4131233710d855c3378c96b05e7e2f9232ab` (PR #625). No file under `apps/editor/src/` was
modified. No WS6-correct mechanism (adaptive refinement, a new bandwidth selector, caster-guided
emission) was implemented here, and no final WS5-dependent capacity parameter was selected.

**Review revision.** The first evidence bundle evaluated every Neumann field with the radius-less
`finiteVolumeGraphFromReceiverMesh(mesh)` default, `r = sqrt(area)` (smoothing $\sigma = 0.5h$). That
is not the production operator at any root count. Production passes the
`createDefaultBandwidthPlan` schedule: $r = h\,(1 + N/1000)^{-1/6}$ floored at $0.5h$, so
$\sigma_{\text{smooth}} = r/2 = 0.278h$ at one `32,768`-root update and $0.25h$ from `63,000` roots
on (settled). Every Neumann evaluation in this bundle now goes through `productionNeumannGraph(mesh,
roots)` at the root count of the field it reconstructs. Zero-noise analyses use the settled operator.
Finite-sample analyses use the operator at their own total roots. The lens finite-hit curve uses the
launched aperture rays. Where the review numbers below differ from the first bundle, the first bundle
was wrong. §10 lists each correction.

## Provenance and Reproduction

- **Pinned baseline:** `0d4d4131233710d855c3378c96b05e7e2f9232ab` (`origin/main` after PR #625).
  The runner stamps `git rev-parse HEAD` at run time into `baselineCommit`. The bundle was generated
  from the review-fix working tree on top of `a30f644e8`. Production source is identical to the
  baseline.
- **Evidence bundle:** [`ws6-measure-evidence.json`](./ws6-measure-evidence.json). Full run, 1,425.0 s
  on an Apple M2 with Node v26.7.0. `parityWithProduceCausticMaxAbsDiff = 0`. The matched-operator
  parity (max |replicate-mean Neumann − production Neumann|) is ≤ `4.3e−11` on every finite-sample
  rung.
- **Executable instruments:**
  - `apps/editor/tests/lib/render/g4/ws6-measure/stats.ts`: exact Student-$t$ CDF and quantiles,
    Welch–Satterthwaite df, the B4/B18 gate and inconclusive evaluator, the Anderson–Darling test
    against $t_\nu$, the $R_{\text{L1}}$ diagnostic, Tier 3 Richardson GCI with a theoretical-order
    (Roache) asymptotic check, delete-one jackknife, and a sequential-milestone risk simulator.
  - `apps/editor/tests/lib/render/g4/ws6-measure/references.ts`: H8-independent three-tier
    references. They use their own Xoshiro128** PRNG, their own FP64 Snell/Fresnel forward and
    reverse ball-lens physics, and exact analytic Cabinet, Hall and Gaussian truths.
  - `apps/editor/tests/lib/render/g4/ws6-measure/metrics.ts`: the production bandwidth schedule
    (`productionNeumannGraph`), B5 continuous consumed-field metrics, exact-integral display-kernel
    metrics, the B6 resolution envelope and the B1 five-term decomposition.
  - `apps/editor/tests/lib/render/g4/ws6-measure/experiments.ts`: the full measurement suite.
  - `apps/editor/tests/lib/render/g4/stage-6b-ws6-measure.test.ts`: 13 contract, instrument and
    regression tests. They cover bandwidth parity, a uniform display field with zero error, a
    non-tautological GCI, the pooled lens peak, sequential risk and the jackknife.
  - `apps/editor/tests/e2e/g4-stage-6b-ws6-measure/run.ts`: the reproducible CLI runner.
  - `apps/editor/tests/e2e/g4-stage-6b-ws6-measure/v1-heap-probe.ts`: an isolated V1 receiver memory
    probe (§9).

```sh
# Contract, regression and fast-mode parity verification (~40 s)
npx vitest run --mode fast apps/editor/tests/lib/render/g4/stage-6b-ws6-measure.test.ts

# Full WS6-measure evidence regeneration (M = 200 updates + ladders + sweeps + references, ~24 min)
NODE_OPTIONS="--max-old-space-size=6144" npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b-ws6-measure/run.ts

# Isolated V1 receiver memory probe (fresh process per size)
NODE_OPTIONS="--expose-gc --max-old-space-size=6144" npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b-ws6-measure/v1-heap-probe.ts 0.03125
```

---

## 1. Executive Findings

1. **Production receivers cannot resolve lens-scale caustics.** At production leaf size
   ($h = 125$ mm Cabinet, $250$ mm Hall), 2–4 cm $\sigma$ features have $h/\sigma \in [3.1, 12.5]$.
   Even with zero Monte Carlo noise and the settled operator, worst-phase peak attenuation is
   **$-84.9\%$ to $-99.0\%$** and continuous L1 is **$111.9\%$–$192.2\%$**. All such features report
   `INCONCLUSIVE — UNDER-RESOLVED` under B6/B18.
2. **Stage 2b's U2 configuration ($h = 6.25$ mm, $\sigma = 2$ cm) passes peak and FWHM at every
   sub-cell phase but fails continuous L1.** The worst (corner) phase gives a settled Neumann peak of
   `−3.74%` and FWHM of `+1.94%` (both pass), but continuous L1 is **`9.57%`** (fails ≤ 8%). Identity
   fails too (`9.55%`), so the L1 failure is the piecewise-constant projection, not the smoother.
   Stage 2b's `1.71%` was a cell-average L1. On this fixture, an isotropic Gaussian swept at 13 ratios
   across 10 phases, all gates pass up to **$h/\sigma = 0.25$**. The result is the same for the
   settled operator, the single-update operator and Identity. Peak and FWHM alone pass up to
   $h/\sigma = 0.35$. This is a fixture-specific bound for isotropic Gaussians, not a law for
   anisotropic, ridged or discontinuous caustics.
3. **On the production schedule, Neumann kernel bias is small and does not stall settling.** On the
   aligned Cabinet mirror, zero-noise kernel L1 is `5.96%` settled and `7.30%` single-update at
   $h = 250$ mm, and `2.99%` settled and `3.67%` single-update at $h = 125$ mm. Across progressive
   accumulation at $h = 125$ mm, Neumann continuous L1 falls from `22.64%` (1×) to `6.62%` (64×) and
   passes the 8% gate at 32× (`7.64%`). Identity passes at 16× (`7.04%`). The first bundle's "frozen
   10.68% kernel floor" and "13.28% stall" were artefacts of the wrong operator.
4. **The production disagreement guard does not track spatial accuracy.** On the Cabinet mirror
   step-edge sweep at $h = 125$ mm, `patchRelativeL1` falls from `0.030` to `0.004` while true
   Neumann continuous L1 rises from `2.99%` to `25.65%`. The guard never fires at either scale (`0/8`
   shifts; max `pL1` `0.030` at 125 mm and `0.060` at 250 mm). At $h = 31.25$ mm on a
   $\sigma = 4$ cm Gaussian (worst-phase peak `−19.94%`, L1 `24.04%`), `pL1 = 0.0061` still selects
   Neumann.
5. **Footprint flux SE is well calibrated over $M = 200$ updates. Cell, patch and peak intervals fail
   under bias, low-hit skewness and order-statistic bias.**
   - Footprint flux (store SE and replicate-functional SE): `SD/SE = 0.997`, **95% coverage `96.0%`**
     (192/200, Wilson `[92.3%, 98.0%]`), Anderson–Darling $A^2 = 0.686$ ($p = 0.57$).
   - The single-update 10% footprint-flux gate passes only **`94/200` (`47.0%`)**, with a median
     bound of `10.33%`.
   - **B16 on the matched operator:** naive cell-quadrature SE understates the true footprint SE by
     only **`1.12×`** (`0.1867` vs `0.2084`), and its coverage holds (`95.5%`, $A^2 = 0.906$,
     $p = 0.41$). On a lit D1 patch the understatement is `1.09×`. The first bundle's `1.46×` and
     `87.5%` came from the over-smoothed operator.
   - **Repeated looks are not 95% evidence.** Reading the nominal 95% gate at all 7 progressive
     milestones of one run gives a **familywise non-coverage of `23.8%`**. At a true bias equal to the
     10% tolerance, it gives a **`12.1%` false-pass probability**, against `2.4%` for one
     pre-registered look. Bonferroni over the 7 looks restores `4.4%` and `2.2%` (§6). These figures
     come from 200,000 simulated runs at this study's replicate SD. The `~21%` false-pass figure in
     the review handoff is not reproduced here.
   - Solver error is negligible (≤ $5 \times 10^{-12}$ relative L1) on every rung.
6. **B11 is directionally supported, but the 5% lens peak gate is not yet passed at 500k launched
   rays.** A 10 cm glass sphere in a 4×4 m room receives `0.111%` of scene-aperture roots, which is
   `36.4` launched aperture rays per `32,768`-root update. `90.9%` of launched rays (`33.1`) reach the
   floor ROI. At $h = 1.95$ mm the zero-noise production peak is `−1.65%`. With finite rays, the
   pooled-field peak error is `+7.99% ± 15.19%` at `32,768` launched rays, `+4.82% ± 6.76%` at
   `150,000`, and `+1.02% ± 4.67%` at `500,000` launched rays (`454,392` floor hits). All three are
   `INCONCLUSIVE` (half-width too wide; bound `5.71%` at 500k). The first bundle's
   "`−0.81% ± 2.01%` PASS at 500k" averaged per-replicate maxima. That estimator is biased upward
   (`+5.38%` at 500k) and its interval ignored the bias. Caster-guided emission (B12) and progressive
   settling (R11) remain necessary. The number of hits that passes is still open.
7. **B10: only the geometric leaf compression is verified.** An exact 2:1 balanced quadtree around a
   $\sigma = 2$ cm focus down to $h_{\min} = 3.91$ mm adds `768`–`1,056` leaves (`1,792`–`2,080`
   total on a 4×4 m floor against `1,048,576` uniform: **504×–585×**). Runtime, memory and pilot
   discovery of the focus are **not** verified (§5).
8. **Uniform `31.25 mm` V1 is feasible in isolation, but it overruns the CPU ceiling and its own
   estimate.** An isolated `buildV1ReceiverGeometry` builds `33,792` leaves in 3.2–3.5 s and keeps
   **174.5 MiB** of live heap (5.3 KiB/leaf). That is **10.6×** its `estimatedBytes` (16.45 MiB) and
   1.36× the 128 MiB optics CPU ceiling. Immediately after the build, before GC, the heap has grown
   by **≥ 452 MiB** (**27.5×** the estimate, 3.5× the ceiling). This is a WS5/WS6-correct defect,
   logged in §9. It was not fixed here.

---

## 2. Three-Tier Reference Validation (B2, H8)

All references use an independent Xoshiro128** PRNG and independent FP64 ray, Snell and Fresnel
code. They share no production transport or RNG modules.

### Tier 2: Independent Ball-Lens Forward vs Reverse Cross-Check

Physical witness: an $R = 0.10$ m crown-glass sphere ($n = 1.50$) centred at $y = 0.165$ m above
$y = 0$, under a vertical sun with a $2.5^\circ$ half-angle ($E = 10$ W/m²). The forward fine grid is
$128 \times 128$ ($h_{\text{ref}} = 1.953$ mm), with 12 replicates × 250,000 launched rays. **`90.94%`**
of launched rays reach the floor grid; the rest are lost to reflection, absorption-free escape or the
grid edge. The reverse cross-check uses 8 replicates × 100,000 hemisphere-cone rays per target cell.

- Forward total flux: `0.25078 ± 0.00010 W`.
- **Forward peak (unbiased):** the mean of the four fine cells touching the optical axis,
  `322.01 W/m²`, SE `1.46`. Its relative 95% half-width is **`1.00%`**, within $5\%/3$.
- **Agreement with reverse $r = 0$:** reverse `320.91 ± 1.21 W/m²`, relative difference `+0.34%`,
  $z = 0.58$, within the combined $2\,\text{SE}$.
- Cross-check: the pooled-grid maximum is `322.87 W/m²` (jackknife SE `2.03`).
- Diagnostic only: the replicate-max mean is `330.83 W/m²`. This is the first bundle's "peak", which
  is order-statistic biased (`+2.7%`).
- Forward FWHM (jackknife of the pooled radial profile): `16.54 ± 0.21 mm` (implied Gaussian
  $\sigma = 7.03$ mm).

| Radius (mm) | Forward cell mean (W/m²) | Reverse cell mean (W/m²) | Rel. diff | Welch $z$ |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 322.9 | 320.9 | +0.61% | +0.52 |
| 10 | 105.7 | 105.0 | +0.70% | +0.57 |
| 20 | 32.93 | 32.66 | +0.82% | +0.25 |
| 30 | 15.40 | 15.24 | +1.08% | +0.23 |

### Tier 3: Richardson Triplet and GCI

The asymptotic check is Roache's ratio with the scheme's theoretical order $p_{\text{th}}$:
$|e_{23}| / (r^{p_{\text{th}}} |e_{12}|) = r^{p_{\text{obs}} - p_{\text{th}}}$, accepted in $[0.85, 1.15]$.
The first bundle's ratio used $p_{\text{obs}}$ and was identically $\approx |f_1/f_2|$, so it accepted
any monotone triplet whose fine values were close. A regression test now shows that a triplet with
$p_{\text{obs}} = 3$ and $|f_1/f_2| = 0.9999$ is rejected (ratio `2.0`).

| Triplet ($r = 2$) | $p_{\text{th}}$ | Observed $p$ | Extrapolate | $\text{GCI}_{\text{fine}}$ | Roache ratio | Status |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| $\sigma = 2$ cm peak (`1.95, 3.91, 7.81 mm`) | 2 | 1.951 | 1.0001 | 0.18% | 0.967 | **Valid** |
| $\sigma = 2$ cm fidelity $1 - L_1$ (`1.95, 3.91, 7.81 mm`) | 1 | 1.004 | 0.9999 | 3.83% | 1.003 | **Valid** |
| $\sigma = 2$ cm peak (`31.25, 62.5, 125 mm`) | 2 | −0.046 | — | — | — | **Rejected** (non-asymptotic) |
| Cabinet mirror fidelity $1 - L_1$ (`31.25, 62.5, 125 mm`) | 1 | 0.995 | 1.0000 | 0.95% | 0.997 | **Valid** |

---

## 3. U2 Sub-Cell Alignment Phase Sweep (B7)

Ten 2D sub-cell phases $(\phi_x, \phi_y) \in [0, 0.5]^2$ are evaluated against exact continuous
fields (B5). The worst phase is always the **corner** $(0, 0)$. The Neumann operator is the settled
production operator ($\sigma_{\text{smooth}} = 0.25h$). At the U2 scale, the single-update operator
($0.278h$) gives a corner peak of `−3.87%` and L1 of `9.58%` for $\sigma = 2$ cm, and `−0.99%` and
`4.75%` for $\sigma = 4$ cm.

| Scale $h$ (mm) | $\sigma$ (cm) | $h/\sigma$ | Under-res. | Center N peak | Worst N peak | Worst N FWHM | Worst N cont. L1 | Worst Identity peak / L1 | All 10 phases pass? |
| ---: | ---: | ---: | :---: | ---: | ---: | ---: | ---: | ---: | :---: |
| **6.25 (U2)** | **2** | **0.313** | No | −1.39% | **−3.74%** | +1.94% | **9.57%** | −3.18% / 9.55% | **No** (L1) |
| 6.25 (U2) | 4 | 0.156 | No | −0.35% | −0.96% | +0.42% | 4.75% | −0.81% / 4.75% | **Yes** |
| 125.00 | 2 | 6.250 | **Yes** | −85.80% | −96.22% | +439.1% | 163.7% | −95.98% / 162.4% | No (`INCONCLUSIVE`) |
| 31.25 | 2 | 1.563 | **Yes** | −23.81% | −52.55% | +45.13% | 49.84% | −49.97% / 48.48% | No (`INCONCLUSIVE`) |
| 7.81 | 2 | 0.391 | No | −2.15% | −5.73% | +2.92% | 11.98% | −4.91% / 11.93% | **No** |
| **3.91** | **2** | **0.195** | No | −0.55% | **−1.49%** | +0.75% | **5.98%** | −1.26% / 5.97% | **Yes** |
| 1.95 | 2 | 0.098 | No | −0.14% | −0.38% | +0.19% | 2.99% | −0.32% / 2.99% | **Yes** |
| 125.00 | 4 | 3.125 | **Yes** | −55.30% | −84.92% | +169.8% | 111.9% | −83.97% / 109.4% | No (`INCONCLUSIVE`) |
| 31.25 | 4 | 0.781 | **Yes** | −7.80% | −19.94% | +11.45% | 24.04% | −17.74% / 23.83% | No (`INCONCLUSIVE`) |
| 7.81 | 4 | 0.195 | No | −0.55% | −1.49% | +0.75% | 5.98% | −1.26% / 5.97% | **Yes** |
| 3.91 | 4 | 0.098 | No | −0.14% | −0.38% | +0.19% | 2.99% | −0.32% / 2.99% | **Yes** |
| 1.95 | 4 | 0.049 | No | −0.03% | −0.09% | +0.05% | 1.33% | −0.08% / 1.33% | **Yes** |

### $h/\sigma$ Envelope ($\sigma = 2$ cm, 13 ratios × 10 phases, settled operator)

| $h/\sigma$ | 0.15 | 0.20 | 0.225 | **0.25** | 0.275 | 0.30 | 0.3125 | 0.325 | **0.35** | 0.375 | 0.40 | 0.45 | 0.50 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Worst peak | −0.88% | −1.56% | −1.97% | −2.42% | −2.92% | −3.45% | −3.74% | −4.03% | −4.65% | −5.30% | −6.00% | −7.48% | −9.10% |
| Worst cont. L1 | 4.59% | 6.13% | 6.89% | **7.66%** | 8.43% | 9.20% | 9.58% | 9.97% | 10.74% | 11.51% | 12.28% | 13.83% | 15.38% |
| All gates | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Peak + FWHM | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |

The all-gates bound is the same, $h/\sigma \le 0.25$, for the single-update operator and for Identity.
The binding gate is continuous L1, and its $O(h)$ projection term is independent of the smoother. The
first bundle's $0.20$ came from the wrong operator.

### Cabinet Mirror Step-Edge Phase Sweep (8 Sub-Cell Shifts)

- **$h = 125$ mm (settled):** Neumann continuous L1 spans `2.99%` (aligned) to **`25.65%`**
  (half-cell shift). Identity spans `0%` to `24.22%`. The guard selects Neumann on `8/8` shifts
  (`pL1` in `[0.004, 0.030]`). Single-update operator: `3.67%`–`25.98%`.
- **$h = 250$ mm (settled):** Neumann continuous L1 spans `5.96%` to **`49.54%`**. Identity spans
  `0%` to `46.87%`. The guard selects Neumann on `8/8` shifts (`pL1` in `[0.007, 0.060]`).
  Single-update operator: `7.30%`–`50.16%`.

---

## 4. Scene Measurement Ladder & Five-Term Decomposition (B1, B3, B5)

### Cabinet Ladder (`{250, 125, 62.5, 31.25} mm`)

Each rung's Neumann field and its five-term decomposition use the production operator at that rung's
roots. The exact telescoping residual is ≤ $2.2 \times 10^{-17}$ on every rung. **The five term L1
norms are not additive:** $\sum_i \lVert t_i \rVert_1$ is a triangle-inequality upper bound on the
total L1 and hides signed cancellation between terms. Coverage error is `0.00%` on the exact planar
floor. Projection error is `0.00%` when the 1×1 m mirror footprint aligns with dyadic cell edges, and
reaches `24.2%`/`46.9%` at the worst step-edge phase (§3). The display kernel is evaluated as an exact
erf integral over every leaf within $5\sigma$. A uniform field at $h = 250$ mm gives `0%` display L1
(regression test).

| $h$ (mm) | Regime (roots; $\sigma_s/h$) | Leaves | Guard sel. (`pL1`) | Cont. L1 N / I | Disp. L1 ($\sigma=2.5$ cm) | Solver L1 | Sampling L1 | Kernel L1 | Σ term L1 | Dominant | Flux gate (B4) |
| ---: | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 250.00 | single (`32,768`; 0.278) | 528 | Neumann (`0.066`) | 15.43% / 11.10% | 13.79% | `4.1e−12` | 9.47% | 7.30% | 16.77% | sampling | pass (`|err| 1.35% ± 6.47%`) |
| 250.00 | settled 16× (`524,288`; 0.250) | 528 | Neumann (`0.057`) | 9.29% / 4.60% | 8.52% | `8.6e−13` | 4.11% | **5.96%** | 10.07% | kernel | pass (`|err| 0.09% ± 1.79%`) |
| 125.00 | single (`32,768`; 0.278) | 2,112 | Neumann (`0.033`) | 21.29% / 21.77% | 17.39% | `3.2e−12` | **19.06%** | 3.67% | 22.73% | sampling | pass (`|err| 4.38% ± 3.35%`) |
| 125.00 | settled 16× (`524,288`; 0.250) | 2,112 | Neumann (`0.028`) | 8.48% / 6.70% | 7.23% | `4.9e−13` | **6.08%** | 2.99% | 9.08% | sampling | pass (`|err| 1.05% ± 1.54%`) |
| 62.50 | single (`32,768`; 0.278) | 8,448 | Neumann (`0.018`) | 42.27% / 47.53% | 26.00% | `3.4e−12` | **41.50%** | 1.84% | 43.34% | sampling | inconclusive (HW `9.60%`) |
| 31.25* | single (`32,768`; 0.278) | 33,792* | Neumann (`0.009`) | 79.44% / 92.03% | 30.82% | `4.7e−12` | **79.40%** | 0.92% | 80.32% | sampling | inconclusive (HW `6.81%`) |

The settled-16× rungs now keep Neumann, so no guard flip occurs. Both continuous L1 and display L1
improve monotonically from single update to settled 16×. The single-update kernel L1 at 62.5 mm
(`1.84%`) and 31.25 mm (`0.92%`) follows the schedule's linear $\sigma_s \propto h$ scaling. Settled
values at those scales were not measured.

*\*31.25 mm rung: inside this suite, after the earlier rungs, `buildV1ReceiverGeometry` at 31.25 mm
exhausted the heap. The rung ran on the `O(N)` uniform grid (`128 × 128` top-floor leaves) with the
same mirror optics and the production operator at `32,768` roots. In isolation, V1 at 31.25 mm
succeeds (§9).*

### Multi-Room Hall Per-Room Ladder (3 Rooms, `32,768` Roots)

"Selected" is the field the guard chose, and it is Neumann on both rungs. "Identity" is the luminance
of $\sum_s g_s \cdot \text{densityBase}_s$, computed independently. The first bundle reported the
selected field in both columns.

| $h$ (mm) | Total leaves | Production cap (`8,192`) | Guard (`pL1`) | Room 0 flux / L1 sel. / L1 id. / centroid | Room 1 | Room 2 |
| ---: | ---: | --- | --- | --- | --- | --- |
| 250 | 4,224 | Fits | Neumann (`0.069`) | `6.50` (+2.1%) / `25.1%` / `25.3%` / `5.7 mm` | `6.96` (+9.3%) / `33.6%` / `34.1%` / `24.2 mm` | `6.35` (−0.3%) / `27.9%` / `27.7%` / `20.3 mm` |
| 125 | 16,224 | **Coarsened** | Neumann (`0.035`) | `7.47` (+17.4%) / `51.1%` / `55.8%` / `29.3 mm` | `6.60` (+3.7%) / `57.8%` / `65.1%` / `9.5 mm` | `5.68` (−10.8%) / `48.0%` / `52.6%` / `43.4 mm` |

Dividing a fixed `32,768`-root budget across three rooms and finer cells roughly doubles per-room
continuous L1 (`25–34% → 48–58%` selected, `25–34% → 53–65%` Identity). Finer cells without
accumulation or targeted emission make spatial accuracy worse.

---

## 5. Lens ROI Ladder, B10 Leaf Counts & B11 Settling Hypothesis

Physical ball-lens witness: reference peak `321.73 ± 1.16 W/m²` (on-axis cell mean), FWHM
`16.59 mm`, implied $\sigma = 7.05$ mm. The witness receives `0.111%` of scene-aperture roots, so a
`32,768`-root scene update launches **`36.4` aperture rays**, of which **`33.1`** (`90.9%`) reach the
floor ROI. Per-root power includes the lens solid-angle factor $\Omega$.

The finite-ray peak is the **pooled field** over 8 replicates, which is the estimator production would
publish. Its SE is a delete-one jackknife. A split-sample estimate (locate the peak on half the
replicates, read its value on the other half) is reported alongside. The replicate-max mean is a
biased diagnostic only. Each finite-ray field uses the production operator at its launched-ray count.

| $h$ (mm) | Under-res. | Zero-noise N peak / L1 | Launched rays | Floor hits | Equiv. unguided scene roots | Pooled N peak (±95% HW) | Split-sample | Replicate-max (diag.) | Pooled cont. L1 | 5-term L1 (samp / kern / proj) | Peak gate (B4/B18) |
| ---: | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 125.00 | **Yes** | −98.76% / 129.7% | — | — | — | — | — | — | — | — | `INCONCLUSIVE — UNDER-RESOLVED` |
| 31.25 | **Yes** | −87.12% / 65.0% | 32,768 | 29,778 | 29.5M | −87.31% ± 0.16% | −87.56% | −86.99% | 65.1% | `1.8% / 8.6% / 66.0%` | `INCONCLUSIVE — UNDER-RESOLVED` |
| 7.81 | **Yes** | −32.09% / 18.3% | 32,768 | 29,687 | 29.5M | −32.34% ± 2.87% | −33.27% | −29.31% | 21.2% | `7.2% / 2.0% / 18.2%` | `INCONCLUSIVE — UNDER-RESOLVED` |
| 3.91 | **Yes** | −8.65% / 9.3% | 150,000 | 136,590 | 135M | −6.11% ± 4.34% | −7.11% | −4.22% | 13.7% | `7.8% / 0.6% / 9.3%` | `INCONCLUSIVE — UNDER-RESOLVED` |
| 3.91 | **Yes** | −8.65% / 9.3% | 500,000 | 454,455 | 450M | −6.23% ± 1.54% | −7.95% | −4.09% | 11.1% | `4.6% / 0.6% / 9.3%` | `INCONCLUSIVE — UNDER-RESOLVED` |
| 1.95 | No | −1.65% / 4.8% | 32,768 | 29,875 | 29.5M | +7.99% ± 15.19% | +7.99% | +26.79% | 32.3% | `31.4% / 0.4% / 4.8%` | `INCONCLUSIVE` (HW) |
| 1.95 | No | −1.65% / 4.8% | 150,000 | 136,477 | 135M | +4.82% ± 6.76% | −2.14% | +13.79% | 17.0% | `15.4% / 0.3% / 4.8%` | `INCONCLUSIVE` (HW) |
| **1.95** | **No** | −1.65% / 4.8% | **500,000** | **454,392** | **450M** | **+1.02% ± 4.67%** | −0.86% | +5.38% | **11.0%** | `8.9% / 0.3% / 4.8%` | `INCONCLUSIVE` (bound `5.71%`) |

The full per-budget curve (`{504, 4,000, 32,768, 150,000, 500,000}` launched rays at every rung) is in
the JSON. At `504` and `4,000` launched rays on the $h = 1.95$ mm rung the peak gate **fails**
(`+80.5%`, `+49.7%`). The jackknife of a maximum is not a smooth statistic. At those low budgets its
bias and SE are unstable (bias `+155.6%` at 504 rays), so the half-widths in the table are guidance,
not calibrated intervals. A replicate bootstrap or a fresh-block validation is the next step before
any lens verdict is used.

### B10 Exact 2:1 Balanced Quadtree Leaf Counts (4×4 m Floor)

| Base $h$ (mm) | Target $h_{\min}$ (mm) | Focus $\sigma$ (cm) | Refine radius | Added leaves | Total leaves (with 2:1 closure) | Uniform leaves at $h_{\min}$ | Compression |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 125 | 3.91 | 2.0 | $2.5\sigma$ | **768** | 1,792 | 1,048,576 | 585× |
| 125 | 3.91 | 2.0 | $3.0\sigma$ | **1,056** | 2,080 | 1,048,576 | 504× |
| 125 | 1.95 | 2.0 | $2.5\sigma$ | **2,556** | 3,580 | 4,194,304 | 1,172× |
| 250 | 3.91 | 2.0 | $3.0\sigma$ | **1,092** | 1,348 | 1,048,576 | 778× |

**Verified:** the leaf counts and geometric compression above, computed exactly with 2:1 closure.
**Not verified:**

- **Runtime and memory.** No adaptive mesh was built or reconstructed. At the measured V1 retention of
  5.3 KiB/leaf (§9), 1,792–3,580 leaves would hold about 9–19 MiB. That is an extrapolation from
  uniform meshes, not a measurement.
- **Pilot discovery.** The refinement assumes the focus location is known. An unguided pilot update
  launches about 36 aperture rays toward the lens (about 33 floor hits), spread over the whole
  caustic. Whether a pilot locates a $\sigma \approx 7$ mm focus reliably was not measured.

---

## 6. Calibration Over $M = 200$ Independent Updates & Progressive Settling (B15–B17)

Current production configuration: Cabinet at $h = 0.125$ m (`2,112` leaves), $R = 8 \times 4{,}096 =
32{,}768$ IID roots per update, 200 independent epochs and seeds. Bit-identical parity with
`produceCaustic()`: `maxAbsDiff = 0`. Every per-update field (combined, replicate, successive-update
L1, cell-SE accumulation) uses the production operator at `32,768` roots ($\sigma_s = 0.278h$).
Matched-operator parity is `4.3e−11`. Neumann was selected in `200/200` updates (`guardPatchL1` median
`0.0342`, max `0.0384`).

### Stratified Calibration Against Exact Analytic Truth

| Stratum | Truth | Pooled mean | Rel. bias ($z_{\text{pool}}$) | Cross-update SD | RMS reported SE | SD/SE | 95% coverage (Wilson CI) | AD $A^2$ ($p$) | Diagnosis |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| Footprint flux (store SE) | 6.365 | 6.379 | +0.20% (+0.86) | 0.215 | 0.216 | **0.997** | **96.0%** `[92.3, 98.0]` | 0.686 (`0.57`) | **Calibrated** |
| Footprint flux (replicate func.) | 6.365 | 6.379 | +0.20% (+0.86) | 0.215 | 0.216 | **0.997** | **96.0%** `[92.3, 98.0]` | 0.686 (`0.57`) | **Calibrated** |
| Footprint flux (naive cell quad.) | 6.365 | 6.379 | +0.20% (+0.86) | 0.215 | 0.187 | 1.152 | 95.5% `[91.7, 97.6]` | 0.906 (`0.41`) | Mildly anti-conservative SE; coverage holds |
| Lit interior D1 patch | 1.591 | 1.544 | −2.95% (−6.79) | 0.098 | 0.104 | 0.945 | 95.0% `[91.0, 97.3]` | 22.5 (`<1e−6`) | **Fails (bias + non-$t$ shape)** |
| Adjacent dark D1 patch | 0.000 | 0.021 | +2.13% (+39.4) | 0.0076 | 0.0071 | 1.07 | **3.0%** `[1.4, 6.4]` | 837 (`<1e−6`) | **Fails (Neumann leakage)** |
| Lit interior cell (Neumann) | 6.365 | 6.134 | −3.64% (−2.11) | 1.55 | 1.51 | 1.03 | **92.0%** `[87.4, 95.0]` | 6.84 (`0.0004`) | **Fails (low-hit skewness)** |
| Lit interior cell (Identity) | 6.365 | 6.094 | −4.26% (−2.15) | 1.78 | 1.74 | 1.02 | **91.5%** `[86.8, 94.6]` | 6.96 (`0.0003`) | **Fails (low-hit skewness)** |
| Peak cell ($\max_c E_c$, Neumann) | 6.365 | 18.20 | +185.9% (+147) | 1.14 | 1.09 | 1.05 | **0.0%** `[0.0, 1.9]` | 2,115 (`<1e−6`) | **Fails (order-statistic bias)** |

### B16 Spatial Correlation, $R_{\text{L1}}$ Diagnostic & B17 Replicate Split

- **B16 spatial correlation factor (matched operator):** true replicate SE / naive cell-quadrature SE
  is **`1.116`** on footprint flux (`0.2084` vs `0.1867`) and **`1.086`** on a lit D1 patch (`0.1003`
  vs `0.0923`).
- **$R_{\text{L1}}$ diagnostic:** the observed mean successive-update cell L1 is **`0.2881`**, which
  reproduces Stage 6a's `0.29`. The flux-weighted cell relative SE is **`23.7%`** and the
  Gaussian-difference prediction is `0.2677`, giving **$R_{\text{L1}} = 1.076$**. Both quantities
  come from the same operator.
- **B17 (`R = 16 × 2,048` vs `R = 8 × 4,096` at matched 32,768 roots, $M = 32$):** the median 95%
  footprint-flux half-width drops **`7.9%`** (`7.81% → 7.20%`, ratio `0.921`, near the theoretical
  $t_{15}/t_7 = 0.901$). `SD/SE = 0.655`, which is conservative over $M = 32$, and `AD A² = 2.10`
  does not reject $t_{15}$. Halving roots per replicate halves per-replicate cell hits, so `R = 16`
  suits only well-populated targets.

### Progressive Settling Curve (`1× .. 64×` Updates at $h = 125$ mm)

Each milestone's Neumann field and five-term decomposition use the production operator at the
milestone's cumulative roots.

| Updates | Cumulative roots | $\sigma_s/h$ | Neumann cont. L1 | Identity cont. L1 | Sampling L1 | Kernel L1 | Flux err ± 95% HW | Nominal bound | Bonferroni-7 bound | L1 ≤ 8% (N / I)? |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 1× | 32,768 | 0.278 | 22.64% | 23.92% | 20.93% | 3.67% | −1.70% ± 7.69% | 9.39% | 13.91% ✗ | No / No |
| 2× | 65,536 | 0.250 | 16.80% | 16.74% | 14.97% | 2.99% | +1.15% ± 6.66% | 7.80% | 11.71% ✗ | No / No |
| 4× | 131,072 | 0.250 | 12.31% | 11.38% | 10.32% | 2.99% | +0.19% ± 4.83% | 5.02% | 7.85% | No / No |
| 8× | 262,144 | 0.250 | 10.83% | 9.44% | 8.47% | 2.99% | −1.89% ± 2.16% | 4.05% | 5.32% | No / No |
| 16× | 524,288 | 0.250 | 8.61% | **7.04%** | 6.27% | 2.99% | −0.04% ± 2.49% | 2.53% | 3.99% | No / **Yes** |
| **32×** | 1,048,576 | 0.250 | **7.64%** | 5.43% | 4.88% | 2.99% | +0.07% ± 2.19% | 2.26% | 3.54% | **Yes / Yes** |
| 64× | 2,097,152 | 0.250 | 6.62% | 4.20% | 3.77% | 2.99% | +0.33% ± 1.72% | 2.05% | 3.06% | **Yes / Yes** |

**Sequential risk.** These 7 rows are 7 looks at one accumulating run. A simulation of 200,000 runs at
this study's per-update replicate SD (`9.6%` of the flux) and the 10% tolerance gives the following
(`calibration.sequentialMilestoneRisk`):

| Procedure | Non-coverage (unbiased) | False pass at bias = tolerance |
| --- | ---: | ---: |
| One pre-registered look (1×) | 4.9% | 2.4% |
| Nominal 95% gate read at all 7 looks | **23.8%** | **12.1%** |
| Bonferroni ($t_{1-0.025/7,\,7} = 3.753$) at all 7 looks | 4.4% | 2.2% |

The progressive flux gate needs a pre-registered look, alpha-spending (Bonferroni, Pocock or
O'Brien–Fleming), an anytime-valid confidence sequence, or a fresh independent block. With Bonferroni
over these 7 looks, the flux gate first passes at **4×**, not 2×.

---

## 7. Claim Adjudication

| Existing claim or hypothesis | Status | Evidence |
| --- | --- | --- |
| Cabinet total flux is unbiased (`z +0.30` in 6a) | **Supported** | $M = 200$ pooled mean `6.379` vs `6.365` (`+0.20%`, $z = +0.86$). |
| Reported SE is calibrated (`SD/SE 0.84` in 6a) | **Refined / Split** | **Supported** for footprint flux (`SD/SE = 0.997`, coverage `96.0%`, $A^2 = 0.686$). **Fails** for patches, lit cells and peak cells because of Neumann bias and leakage, low-hit skewness and order-statistic bias. |
| Single-update 10% footprint flux gate holds at production budget | **Refuted** | Passes only `94/200` (`47.0%`, median bound `10.33%`). With a sequential correction it passes from 4× accumulation. |
| Stage 2b U2 (`h = 6.25 mm`, $\sigma = 2$ cm) passes spatial gates | **Refuted for continuous L1 only** | Worst-phase peak `−3.74%` and FWHM `+1.94%` pass. Continuous L1 `9.57%` fails (Identity `9.55%`). All gates pass for $h/\sigma \le 0.25$ on this fixture. |
| Neumann fixed bandwidth freezes settled kernel bias above the L1 gate | **Withdrawn** (first-bundle artefact) | Production schedule kernel L1 is `2.99%` settled at 125 mm. Neumann L1 passes 8% at 32×. |
| Disagreement guard (`patchL1 <= 0.08`) protects spatial accuracy | **Refuted** | `pL1` falls (`0.030 → 0.004`) while true L1 rises (`2.99% → 25.65%`). The guard never fires on the step-edge sweep and selects Neumann at a `−19.94%` peak error. |
| Advisor B10 (`h_min ≈ 3.9 mm`, `530–1,160` adaptive leaves per $\sigma = 2$ cm focus) | **Supported (geometry only)** | Exact 2:1 quadtree gives `768–1,056` added leaves at `3.91 mm`. Runtime, memory and pilot discovery are not verified. |
| Advisor B11 (one 32k-root update cannot pass the 5% lens peak gate; needs $\sim 1.5\text{–}5 \times 10^5$ focus hits) | **Partly supported** | One update cannot pass (36 launched rays; even 32,768 launched rays give `+7.99% ± 15.19%`). 500k launched rays (454k floor hits) are still `INCONCLUSIVE` (`+1.02% ± 4.67%`). The passing budget is unestablished. |
| Naive cell-quadrature SE is valid under Neumann smoothing | **Mostly supported at the production operator** | It understates footprint SE by `1.12×`, but coverage holds (`95.5%`). The first bundle's `1.46×` was a wrong-operator artefact. |
| Uniform 31.25 mm V1 is infeasible | **Refined** | It succeeds in isolation (`33,792` leaves, 174.5 MiB retained), but exceeds the 128 MiB CPU ceiling and its own `estimatedBytes` by 10.6× (≥ 27.5× transient). |

---

## 8. Engineering Implications for WS6-correct & WS5 Dependencies

### Concrete Implications for WS6-correct

1. **Adaptive 2:1 refinement is the leading route.** Uniform refinement costs ≥ 5.3 KiB/leaf of
   retained V1 heap (§9). In concentrated regions, target $h/\sigma \le 0.25$ on this isotropic
   Gaussian fixture: `h_min ≤ 5 mm` for $\sigma = 2$ cm, and `1.95 mm` gives about $0.28$ for the
   $\sim 7$ mm ball-lens focus. Anisotropic, ridged and discontinuous caustics need their own
   qualification.
2. **Retire or replace the disagreement guard.** It does not track true L1. A bandwidth selector is
   needed only where settled kernel bias matters. At production $h$, settled kernel L1 is `3.0%–6.0%`
   on the aligned Cabinet. **Replicate-SURE is an unverified candidate, not a selected method.**
   Before adoption, it needs:
   - a demonstrated N-decay law for the selected $\lambda$;
   - a heteroscedastic risk estimate that uses the full replicate covariance, i.e.
     $\operatorname{tr}(S_\tau \hat\Sigma)$ with off-diagonal terms, not a diagonal or homoscedastic
     surrogate;
   - qualification on discontinuities (the step-edge sweep) and the $h/\sigma \le 0.25$ envelope;
   - a comparison against the fixed production schedule, which already gives `2.99%` settled kernel
     L1 at 125 mm.
3. **Caster-guided emission (B12) remains necessary for lens caustics.** Unguided, a 10 cm lens
   receives `0.111%` of aperture roots, so 500k launched lens rays cost `450M` scene roots.
4. **Progressive accumulation (R11) with replicate-level functionals (B16), under a valid sequential
   procedure.** Single `32,768`-root updates fail the 10% flux gate half the time (`47%` pass) and the
   8% L1 gate. Progressive gates must use a pre-registered look, alpha-spending or an anytime-valid
   sequence (§6). Never report replicate-max peak averages: they are biased by `+186%` on the Cabinet
   peak cell and `+5.4%` on the 500k lens peak.
5. **Solver tolerance needs no change.** Production PCG (`1e−12`) contributes $\le 5 \times 10^{-12}$
   L1.

### Decisions Remaining Dependent on WS5 Capacity and Value Curves

Do **not** freeze these in WS6-measure. Select them jointly with WS5's M2 physical envelope and
value-per-MiB curves (§5.4):

- the **maximum adaptive leaf cap** (`8,192` or a larger allocation, especially when several foci
  coexist);
- the **final $h_{\min}$ floor**, traded against M2 memory and slice-time budgets;
- the **replicate split $R \times n$** (`16 × 2,048` vs `8 × 4,096` vs progressive doubling), given
  store moment bytes (`leaves × R × sources × 2 × dim × 8 B`);
- the **target settle time and root-doubling schedule** under WS5's 2:1 G3/G4 alternation and 8 ms
  cooperative slicing.

---

## 9. V1 Receiver Memory: Defect Logged for WS5 / WS6-correct

`v1-heap-probe.ts` builds the Cabinet V1 receiver mesh alone in a fresh process. It forces GC before
and after the build.

| $h$ (mm) | Leaves | Build (s) | Retained heap | `estimatedBytes` | Retained / estimate | Post-build heap before GC | Post-build / estimate | Retained KiB/leaf |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 125.00 | 2,112 | 0.24 | 11.8 MiB | 1.02 MiB | 11.6× | — | — | 5.74 |
| 62.50 | 8,448 | 0.82–0.90 | 44.3 MiB | 4.10 MiB | 10.8× | 110–113 MiB | 26.9–27.6× | 5.38 |
| 31.25 | 33,792 | 3.19–3.47 | 174.5 MiB | 16.45 MiB | **10.6×** | 452–466 MiB | **27.5–28.4×** | 5.29 |

- **Defect (WS5, truthful admission):** `ReceiverMesh.estimatedBytes`
  (`cells × CELL_BYTES_ESTIMATE + faceLinks × 96`) understates the retained JS-object mesh by about
  10.6–11.6× and the build's transient heap by ≥ 27×. `receiver-progressive.ts` admits on this
  estimate. WS5 must either measure or bound real residency, or move the mesh to a compact
  structure-of-arrays layout whose byte count is exact. This PR leaves production unchanged, as the
  measurement-only scope requires.
- **Defect (WS6-correct, refinement):** at 31.25 mm a uniform single room keeps 174.5 MiB
  (1.36× the 128 MiB optics CPU ceiling) and needs ≥ 452 MiB transiently (3.5×). Uniform fine
  receivers are not admissible within the current budget. Adaptive sparse refinement (§5, B10) is
  the route, subject to the unverified runtime and pilot items.
- The first bundle's 31.25 mm "OOM" happened inside the full suite after earlier rungs. It is not
  intrinsic to one V1 build. Build times differ from the review's 10.2 s because of machine load.
  The heap figures are reproducible to within ±3%.

---

## 10. Corrections from Review and Remaining Limitations

### Corrections (first bundle → this bundle)

| Item | First bundle | This bundle | Cause |
| --- | --- | --- | --- |
| Neumann operator | $\sigma_s = 0.5h$ everywhere | Production schedule ($0.278h$ single, $0.25h$ settled) | Radius-less graph default |
| Cabinet aligned kernel L1, 250 / 125 / 62.5 mm | 21.01% / 10.68% / 5.38% | 5.96% settled (7.30% single) / 2.99% settled (3.67% single) / 1.84% single | Operator |
| Settled-16× guard selection | Identity (flip) | Neumann (no flip) | Operator |
| Cabinet display L1, 250 mm single / settled | 69.47% / 72.03% | 13.79% / 8.52% | Display cutoff holes + operator |
| Progressive Neumann L1 at 64× | 13.28% (stall) | 6.62% (passes at 32×) | Operator |
| U2 corner peak / L1 ($h = 6.25$ mm, $\sigma = 2$ cm) | −5.36% / 9.77% | −3.74% / 9.57% | Operator |
| $h/\sigma$ all-gates bound | 0.20 | 0.25 (peak + FWHM: 0.35) | Operator; finer sweep |
| Guard trigger on step-edge sweep, 125 / 250 mm | 2/8 / 5/8 | 0/8 / 0/8 | Operator |
| B16 footprint SE ratio / naive coverage | 1.46× / 87.5% | 1.12× / 95.5% | Operator |
| $R_{\text{L1}}$ | 1.366 (mixed operators) | 1.076 (one operator) | Operator mismatch |
| Tier 2 forward peak | 330.8 (replicate-max mean) | 322.0 ± 1.46 (on-axis mean; reverse 320.9, $z = 0.58$) | Order-statistic bias |
| Lens 500k peak, $h = 1.95$ mm | −0.81% ± 2.01% PASS | +1.02% ± 4.67% INCONCLUSIVE | Replicate-max estimator; $\Omega$ factor; launched vs hits |
| Richardson asymptotic ratio | $\approx \lvert f_1/f_2 \rvert$ (tautological) | Roache ratio with $p_{\text{th}}$ | Formula |
| Hall Identity column | = selected field | Identity from $\sum g\,\text{densityBase}$ | Wrong field |
| Five-term "sum" | Presented as additive | Triangle-inequality upper bound | Wording |
| FWHM estimator | Clamped at 0, unflagged | Unclamped; `fwhmUnderResolved` when FWHM < 2h | Silent clamp |
| 31.25 mm V1 | OOM, infeasible | 174.5 MiB retained in isolation; 10.6× / ≥27× estimate defect | Suite-context OOM |

### Remaining Limitations

- **FWHM** is measured along the axis through the peak cell, without clamping. It is axis-aligned,
  so it is biased for anisotropic or rotated caustics, and below two cells it is flagged
  `fwhmUnderResolved` rather than trusted.
- **Lens peak intervals** use a jackknife of a non-smooth maximum and are unstable at low budgets. A
  bootstrap or a fresh-block check is needed before a lens verdict.
- **Sequential gates** in §6 are reported both nominally and with Bonferroni. No alpha-spending or
  anytime-valid procedure is implemented here.
- **Dielectric admission boundary:** production `caustic-producer.ts` withholds dielectric casters
  until WS1. The lens ROI ladder therefore uses the independent Snell/Fresnel physics with the
  production reconstruction operator, not `produceCaustic()`. WS6-correct re-verifies it end to end
  once WS1 lifts the withholding.
- **Curved or tessellated coverage error** is zero on planar floors and remains unmeasured on curved
  and alpha-cutout receivers.
- **Spectral-first and broad-transmission calibration:** WS6-correct and WS8 must re-run the
  $M = 200$ calibration for adaptive receivers, dielectric lenses, frosted transmission and
  spectral-first composition (§5.5).
