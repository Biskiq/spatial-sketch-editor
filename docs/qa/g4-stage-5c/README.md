# G4 Stage 5c · combined adaptive replay qualification (U2 / H5)

**Status: implementation complete; all 9/9 Stage 5c obligations pass; Stage 5c review-ready (Stage 6a/6b out of scope).**
This package completes the combined adaptive replay qualification over the accepted Stage 5a sampling contracts, Stage 2b conservative reconstruction operators, Stage 5b adaptive physical exchange, accepted Stage 4c U1/U3/U4 decisions (without reopening), and the proven Stage 3c live D1/G3/G4 seam.

## Files

| File | Contents |
| --- | --- |
| `matrix-contact-sheet.png` | Sampling × reconstruction matrix on the real rough GGX glass sphere (`roughness = 0.22`, `16×16` floor receiver, `h = 0.05 m`, `R = 8` independent randomizations, unified `N = 1024` vs `32,768`-root RQMC reference): mean floor irradiance (global max across displayed panels, no peak clipping), `|mean − reference|` error maps, full 5×3 MSE bar chart, and `N = 256` vs `N = 1024` adaptive-bandwidth crossover chart. |
| `u2-h5-contact-sheet.png` | U2 canonical `gaussian-2cm` (`20×20`, `h = 6.25 mm`) mean-field maps scaled to global max across displayed panels with colourbar, peak/L1 bars against canonical 5%/8% gates, H5 auto-scaled forest plot driven by `c.disposition` showing both 95% paired bootstrap (solid) and Student-t (thin bracket) CIs centered at `0 ms`, and measured rough splitting / covariance / live seam summary table. |
| `stage-5c-evidence.json` | Compact structured qualification report (all obligations, U2 cases & explicit FWHM applicability, 5×3 rough matrix with corrected `varianceRatioVsIidIdentity`, unified `N = 1024` regime crossover, rough-reference convergence check separate from smooth specular centroid control, unbiased ANOVA rough GGX splitting decomposition, RGB replicate covariance, Stage 5b/4c intact summaries, H5 paired AB/BA comparisons with explicit dispositions, separated cost/memory/serialization ledgers, live D1/G3/G4 seam results). No embedded images. |

## Reproduction (repo root)

```sh
node apps/editor/tests/e2e/g4-stage-5c/visual.mjs docs/qa/g4-stage-5c
npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-5c/run.ts
npx vitest run --mode fast apps/editor/tests/lib/render/g4/stage-5c-qualification.test.ts
npx vitest run --mode arch apps/editor/tests/arch
```

## Pure module added

- **`apps/editor/src/lib/render/g4/combined-adaptive-replay.ts`** (pure, runtime-safe, opt-in; no production auto-activation, no edits to `PRODUCTION_DIFFUSE_OPTIONS`, schemas, UI, or `forward-transport.ts` producer guards):
  - `prepareCombinedReconstruction` / `applyCombinedReconstruction`: builds and verifies Stage 2b reconstruction operators (`neumann`, `sinkhorn-1hop`, `sinkhorn-2hop`, `identity`) once per `(graph, arm)`, separating `sparseOperatorBytes`, `fieldTypedArrayBytes`, `denseLawMatrixBytes` (qualification peak), and `fieldSerializationBytes` (UTF-8 JSON).
  - `evaluateCombinedFieldMetrics` / `estimateRadialFwhmM`: canonical U2 gates with explicit `fwhmApplicability` (`'applicable' | 'not-applicable'`) and `fwhmStatus` (`'pass' | 'fail' | 'not-applicable' | 'unavailable'`); fails closed when applicable FWHM is unavailable.
  - `measurePairedComparison`: AB/BA interleaved paired H5 comparisons with Student-t and paired bootstrap 95% CIs and explicit `disposition` (`'confirmed-savings' | 'confirmed-regression' | 'inconclusive'`).
  - `sampleGgxMicrofacetNormal` / `traceRoughSphereCausticRay` / `evaluateRoughInterfaceSplittingGuard`: real GGX microfacet dielectric transmission on a curved glass sphere using unbiased ANOVA decomposition (`condVar_dec = (K / (K - 1)) * (V1_dec - VK_dec)`, `prefixVar = max(0, V1_dec - condVar_dec)`) and conditional inter-child correlation.
  - `summarizeReplicateCovariance`: full 3-channel replicate covariance with exact `G Σ Gᵀ` parity via Stage 4c's `transformCovarianceWithParity`.
  - `drawStratified2d`: single-draw Owen-scrambled Sobol RQMC with per-stratum local indexing (`floor(rootIndex / g²)`) and zero discarded draws.

## Quantitative results (`stage-5c-evidence.json`, all 9/9 obligations `true`)

### 1. U2 re-verification (4 canonical cases + refinement check)

- **Analytic (`12×12` cell quadrature) and `adaptive-5a` Owen-scrambled RQMC (`R = 8 × 4096` roots):**
  - `neumann`: **PASS** on all 4 canonical cases for both analytic and `adaptive-5a` RQMC (mass error `≤ 2.3e−12`, operator laws `≤ 4.4e−10`, strictly nonnegative, zero cross-component transfer).
  - `sinkhorn-1hop`: **PASS** on all 4 canonical cases for both analytic and `adaptive-5a` RQMC (mass error `≤ 1.9e−15`, laws `≤ 8.6e−13`).
  - `sinkhorn-2hop` (variance-aligned): **PASS** on all 4 canonical cases.
  - Explicit FWHM applicability: `gaussian-2cm`, `gaussian-4cm`, `spot-gradient-3cm` run with `fwhmApplicability: 'applicable'`; `clipped-gaussian-2cm` is explicitly `'not-applicable'`.
- **Mean-field vs per-replicate U2 note:** Per-replicate `iid` fails the 5% peak gate on `gaussian-2cm` (`+14.19% ± 9.74%`) and is scaled unclipped against the `439.9` global max in `u2-h5-contact-sheet.png`. Refinement `20×20 → 24×24`: analytic Neumann peak `2.25% → 1.60%`, L1 `1.74% → 1.22%`; `adaptive-5a` RQMC mean-field peak `0.95% → 0.10%` (while unsmoothed `identity` fails peak at `6.39%` on `24×24`).
- **U2 disposition:** **Confirmed.** Conservative Neumann diffusion remains selected; symmetric Sinkhorn `maxHops = 1` remains the retained matched comparator; `maxHops = 2` passes variance-aligned gates.

### 2. Real rough-interface matrix, unified `N = 1024` crossover & reference convergence (`roughness = 0.22`, `16×16`, `h = 0.05 m`)

- **Rough-interface reference convergence** (`32,768` RQMC full vs `16,384` half vs `16,384` independent IID):
  - Half vs full RQMC: relative MSE **`7.72e−5`**, flux relative diff **`0.015%`**.
  - Independent IID vs full RQMC: relative MSE **`8.90e−4`**, flux relative diff **`0.415%`**.
- **Smooth specular centroid control** (`roughness = 0`, separate from rough reference): `120×120 → 240×240` Snell/Fresnel centroid drift **`0.00041 m`**.
- **Corrected 5×3 matrix variance ratios vs `iid × identity` (`MSE = 1.181e−2`, `ratio = 1.0000`):**
  - `iid × sinkhorn-1hop`: `3.356e−2` (**`2.8414×`**); `iid × neumann`: `3.928e−2` (**`3.3259×`**).
  - `adaptive-5a × identity`: `4.009e−3` (**`0.3395×`**, L1 `12.07%`); `learned-guide-defensive × identity`: `3.808e−3` (**`0.3224×`**, L1 `11.81%`).
  - `adaptive-5a × sinkhorn-1hop` (full `h`): `2.974e−2` (`2.5182×`); `adaptive-5a × neumann` (full `h`): `3.545e−2` (`3.0015×`).
- **Unified `N = 256` vs `N = 1024` bandwidth crossover** (`N = 1024` reuses the exact 5×3 matrix replicates):

| `N` | Sampling | Reconstruction | Mean MSE | Mean L1 | Note |
| ---: | --- | --- | ---: | ---: | --- |
| 256 | `iid` | `identity` | `8.186e−2` | 36.34% | High variance |
| 256 | `iid` | `neumann-1-tight` | **`6.570e−2`** | **31.91%** | Smoothing beats `identity` by **20%** |
| 256 | `adaptive-5a` | `identity` | `1.914e−2` | 22.77% | `adaptive-5a` cuts MSE **4.3×** vs `iid` |
| 256 | `adaptive-5a` | **`sinkhorn-1-tight`** | **`1.906e−2`** | **22.72%** | Tight Sinkhorn wins |
| 1024 | `iid` | `identity` | `1.181e−2` | 17.75% | Unified with matrix (`1.0000×`) |
| 1024 | `iid` | `sinkhorn-1-tight` | **`1.177e−2`** | **17.72%** | Beats `identity` & fixed `neumann-2-full` (`3.928e−2`) |
| 1024 | `adaptive-5a` | `identity` | `4.009e−3` | 12.07% | **`2.95×`** matched-MSE root reduction (`3017` IID roots) |
| 1024 | `adaptive-5a` | **`sinkhorn-1-tight`** | **`3.985e−3`** | **12.05%** | Best overall — beats `identity` & fixed `neumann-2-full` (`3.545e−2`) |

- Roughness edit (`0.22 → 0.35`) invalidates frozen learned guide provenance on `8/8` replicates (`guideInvalidatedOnRoughnessEdit: true`).

### 3. Unbiased ANOVA rough GGX splitting guard & replicate covariance (H2 / H6)

- **Rough splitting (`roughness = 0.28`, `128` roots, `8` children):**
  - ANOVA prefix variance `0.04117`; unconditional shared intraclass correlation `ρ = 0.9586`, **conditional shared correlation `ρ_cond = 0.9377`** → Stage 5a guard selects **`K = 1`** (`selectedSharedMseRatio = 1.000`, preventing **`2.313×`** naive `K = 8` MSE inflation).
  - **Conditional decorrelated correlation `ρ_cond = 0.0000`** → guard selects **`K = 3`**, lowering empirical matched-cost MSE to **`0.806×`** (**19.4% savings**).
- **Replicate RGB covariance (`R = 8` independent replicates, real rough caustic):**
  - Channel correlations: `RG = 0.9996`, `RB = 0.9985`, `GB = 0.9996`.
  - Linear contrast `[1, −1, 0]`: full variance / naive diagonal variance = **`0.00681`**.
  - Exact `G Σ Gᵀ` gain-transform parity error: **`0`** (`≤ 1e−12`). `essDiagnostic = 8`, `sampleCountClaimedIndependent = false`.

### 4. H5 matched performance, explicit dispositions & separated ledgers (8 balanced AB/BA pairs)

| Comparison | Base (ms) | Cand (ms) | Diff (ms) | 95% bootstrap CI | 95% Student-t CI | Worst reg | Disposition |
| --- | ---: | ---: | ---: | --- | --- | ---: | --- |
| `iid vs adaptive-5a` (`N = 1024`) | 0.309 | 2.210 | +1.901 | `[+1.824, +1.992]` | `[+1.793, +2.009]` | `noWorstCaseRegression: false` | **`confirmed-regression`** |
| `matched-MSE iid (3017) vs adaptive-5a (1024)` | 0.850 | 2.199 | +1.350 | `[+1.278, +1.462]` | `[+1.222, +1.477]` | `noWorstCaseRegression: false` | **`confirmed-regression`** |
| `sinkhorn-1hop vs neumann` (build+apply, batched 5×) | 1.335 | 0.545 | −0.790 | `[−1.202, −0.349]` | `[−1.341, −0.240]` | `noWorstCaseRegression: false` | **`inconclusive`** *(mean +59.2% faster; one pair hit worst-pair threshold)* |

Matched-MSE root multiplier attribution: `adaptive-5a` vs `iid` requires **`2.95×`** fewer roots (`3017` vs `1024`) on `identity` (pure variance comparison) vs `1.11×` under fixed full-cell `neumann` (bias-masked). Removing double-sampling in `drawStratified2d` cut `adaptive-5a` wall time roughly in half (`4.19 ms → 2.21 ms`), though pure-JS Owen Sobol remains a **`confirmed-regression`** against Mulberry32 on trivial analytic sphere rays at `N = 1024`.

Separated cost/memory/serialization ledgers (every total equals the exact sum of its components; actual `16×16` rough-grid reconstruction timings; `exchangeSetup` separated from `solve`; `pilot: 256` charged only to `learned-guide-defensive`):

| Arm | Modeled units (pilot) | Measured wall ms (recon / exSetup / solve) | Retained B | Peak qual B | JSON ser B |
| --- | ---: | ---: | ---: | ---: | ---: |
| `iid+identity+uniform-base` | 4,508 (0) | 48.41 ms | 211,936 | 0 | 1,097 |
| `iid+neumann+uniform-matched` | 15,166 (0) | 38.93 ms | 1,399,144 | 524,288 | 5,423 |
| `adaptive-5a+neumann+adaptive-combined` | 15,198 (0) | 77.19 ms | 1,296,024 | 524,288 | 5,362 |
| `learned-guide-defensive+neumann+adaptive-combined` | 15,486 (256) | 78.06 ms | 1,297,048 | 524,288 | 5,363 |

### 5. Accepted Stage 4c U1/U4 & Stage 5b preservation + live D1/G3/G4 seam

- **Stage 4c intact (not reopened):** `37/37` fail-closed guards rejected; `e9.bitIdentical: true`; signed 520 nm `signed-negative-lobe-preserved`; partial-coverage wet film rejected with `'partial-wet-coverage-requires-bridge'`; U1 combined additive error **`0`** (`≤ 1e−12`).
- **Stage 5b intact:** all 11 obligations (`G1–G9`, `I5`, `U6`) `true`; U6 stays honestly conditional.
- **Live D1/G3/G4 seam:** `neumannCausticStatus: 'qualified'`, `neumannReadbackOk: true`, `sinkhornReadbackOk: true`, `ordinaryReusedOnCausticEdit: true`, `closureStaysOrdinaryOnly: true`, `ordinaryClearMaxDiff: 0`, Neumann/Sinkhorn flux rel diff `3.43e−12`.

## Residual limitations & Stage 6a handoff

1. Stage 5c does **not** wire `rqmc-prefix`, adaptive sampling, adaptive exchange, or new defaults into the production worker, `PRODUCTION_DIFFUSE_OPTIONS`, authored schemas, or UI; `forward-transport.ts` keeps refusing unqualified producer laws. Those belong strictly to **Stage 6a**.
2. Pure-JS Owen Sobol scrambling is a `confirmed-regression` in wall time on cheap analytic sphere rays at `N = 1024`; Stage 6a/6b should evaluate real BVH/V1/Hall-scale ray cost before choosing default sampling policies.
3. Fixed full-cell Neumann smoothing (`bw = h`) over-smooths sharp caustic peaks once `adaptive-5a` cuts variance; tight `sinkhorn-1hop` (`0.5 h`) avoids peak bias² in converged regimes.
4. `Stage 5b` U6 remains conditional; deeper physical exchange reference refinement and Hall-scale workloads remain **Stage 6b**.
5. Stage 5c stops at the review boundary without merging or dispatching Stage 6a.
