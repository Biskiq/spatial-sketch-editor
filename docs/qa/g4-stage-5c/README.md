# G4 Stage 5c · combined adaptive replay qualification (U2 / H5)

**Status: implementation complete; all 9/9 Stage 5c obligations pass; Stage 5c review-ready (Stage 6a/6b out of scope).**
This package completes the combined adaptive replay qualification over the accepted Stage 5a sampling contracts, Stage 2b conservative reconstruction operators, Stage 5b adaptive physical exchange, accepted Stage 4c U1/U3/U4 decisions (without reopening), and the proven Stage 3c live D1/G3/G4 seam.

## Files

| File | Contents |
| --- | --- |
| `matrix-contact-sheet.png` | Sampling × reconstruction matrix on the real rough GGX glass sphere (`roughness = 0.22`, `16×16` floor receiver, `h = 0.05 m`, `R = 8` independent randomizations, `N = 1024` vs `32,768`-root RQMC reference): mean floor irradiance (shared linear scale), `|mean − reference|` error maps, full 5×3 MSE bar chart, and `N = 256` vs `N = 1024` adaptive-bandwidth crossover chart. |
| `u2-h5-contact-sheet.png` | U2 canonical `gaussian-2cm` (`20×20`, `h = 6.25 mm`) field maps, peak/L1 bars against canonical 5%/8% gates, H5 auto-scaled 95% paired bootstrap CI forest plot (8 interleaved AB/BA pairs), and measured rough splitting / covariance / live seam summary table. |
| `stage-5c-evidence.json` | Compact structured qualification report (all obligations, U2 cases & refinement check, 5×3 rough matrix & regime crossover, rough GGX splitting guard, RGB replicate covariance, Stage 5b/4c intact summaries, H5 paired AB/BA comparisons & complete cost ledgers, live D1/G3/G4 seam results). No embedded images. |

## Reproduction (repo root)

```sh
node apps/editor/tests/e2e/g4-stage-5c/visual.mjs docs/qa/g4-stage-5c
npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-5c/run.ts
npx vitest run --mode fast apps/editor/tests/lib/render/g4/stage-5c-qualification.test.ts
npx vitest run --mode arch apps/editor/tests/arch
```

## Production / pure module added

- **`apps/editor/src/lib/render/g4/combined-adaptive-replay.ts`** (pure, runtime-safe, opt-in; no production auto-activation, no edits to `PRODUCTION_DIFFUSE_OPTIONS`, schemas, UI, or `forward-transport.ts` producer guards):
  - `prepareCombinedReconstruction` / `applyCombinedReconstruction`: builds and verifies Stage 2b reconstruction operators (`neumann`, `sinkhorn-1hop`, `sinkhorn-2hop`, `identity`) once per `(graph, arm)` and reuses them cleanly across replicates.
  - `evaluateCombinedFieldMetrics` / `estimateRadialFwhmM`: canonical U2 peak, FWHM, area-weighted L1, mass, positivity, operator-law and cross-component gate checks.
  - `measurePairedComparison`: AB/BA interleaved paired H5 comparisons with Student-t and paired bootstrap 95% CIs and strict net-savings criteria (`upper95 < 0`).
  - `sampleGgxMicrofacetNormal` / `traceRoughSphereCausticRay` / `evaluateRoughInterfaceSplittingGuard`: real GGX microfacet dielectric transmission on a curved glass sphere measuring actual shared-randomness vs decorrelated child correlations (resolving the Stage 5a/5b handoff without synthetic equicorrelated literals).
  - `summarizeReplicateCovariance`: full 3-channel replicate covariance with exact `G Σ Gᵀ` parity via Stage 4c's `transformCovarianceWithParity`.
  - `drawStratified2d`: Owen-scrambled Sobol RQMC with per-stratum local indexing (`floor(rootIndex / g²)`).

## Quantitative results (`stage-5c-evidence.json`, all 9/9 obligations `true`)

### 1. U2 re-verification (4 canonical cases + refinement check)

- **Analytic (`12×12` cell quadrature) and `adaptive-5a` Owen-scrambled RQMC (`R = 8 × 4096` roots):**
  - `neumann`: **PASS** on all 4 canonical cases for both analytic and `adaptive-5a` RQMC (mass error `≤ 2.3e−12`, operator laws `≤ 4.4e−10`, strictly nonnegative, zero cross-component transfer).
  - `sinkhorn-1hop`: **PASS** on all 4 canonical cases for both analytic and `adaptive-5a` RQMC (mass error `≤ 1.9e−15`, laws `≤ 8.6e−13`).
  - `sinkhorn-2hop` (variance-aligned): **PASS** on all 4 canonical cases.
- **Refinement stability (`gaussian-2cm`, `20×20` → `24×24`):**
  - Analytic Neumann: peak `2.25% → 1.60%`, L1 `1.74% → 1.22%`.
  - `adaptive-5a` RQMC mean-field Neumann: peak `0.95% → 0.10%` (while unsmoothed `identity` fails peak at `6.39%` on `24×24`).
- **U2 disposition:** **Confirmed.** Conservative Neumann diffusion remains selected (positivity, exact right/left laws, lowest conditioning, strictly faster than Sinkhorn); symmetric Sinkhorn `maxHops = 1` remains the retained matched comparator; `maxHops = 2` passes variance-aligned gates.

### 2. Real rough-interface sampling × reconstruction interaction & crossover (`roughness = 0.22`, `16×16`, `h = 0.05 m`)

Key Stage 5c finding — **variance vs bias² crossover** between `N = 256` and `N = 1024`:

| `N` | Sampling | Reconstruction | Mean MSE | Mean L1 | Note |
| ---: | --- | --- | ---: | ---: | --- |
| 256 | `iid` | `identity` | `8.186e−2` | 36.34% | High variance |
| 256 | `iid` | `neumann-1-tight` | **`6.570e−2`** | **31.91%** | Smoothing beats `identity` by **20%** |
| 256 | `iid` | `sinkhorn-1-tight` | `8.160e−2` | 36.27% | — |
| 256 | `adaptive-5a` | `identity` | `1.914e−2` | 22.77% | `adaptive-5a` cuts MSE **4.3×** vs `iid` |
| 256 | `adaptive-5a` | **`sinkhorn-1-tight`** | **`1.906e−2`** | **22.72%** | Tight Sinkhorn wins |
| 256 | `adaptive-5a` | `neumann-1-tight` | `3.765e−2` | 27.02% | Fixed diffusion bias² overtakes variance |
| 1024 | `iid` | `identity` | `1.789e−2` | 19.36% | — |
| 1024 | `adaptive-5a` | `identity` | `5.403e−3` | 12.28% | **2.95×** matched-MSE root reduction (`3017` IID roots) |
| 1024 | `adaptive-5a` | **`sinkhorn-1-tight`** | **`5.361e−3`** | **12.23%** | Best overall — beats `identity` and fixed `neumann-2-full` (`3.341e−2`) |

- Full 5×3 matrix at `N = 1024`: `RQMC / IID` on `identity` is **`0.339`**; fixed full-cell `neumann` gives interaction index **`2.66`** (sub-multiplicative because fixed `h` smoothing adds peak bias²).
- Roughness edit (`0.22 → 0.35`) invalidates the frozen learned guide provenance on `8/8` replicates (`guideInvalidatedOnRoughnessEdit: true`).
- Independent specular Snell/Fresnel reference convergence (`120×120` → `240×240`): centroid drift **`0.00041 m`**.

### 3. Real rough GGX splitting guard & replicate covariance (H2 / H6)

- **Rough splitting (`roughness = 0.28`, `128` roots, `8` children):**
  - Shared-randomness measured correlation **`ρ = 0.9586`** → Stage 5a guard selects **`K = 1`**, preventing **`2.33×`** matched-cost MSE inflation.
  - Decorrelated microfacet children measured correlation **`ρ = 0.3599`** → guard selects **`K = 2`** (note: `decRatio = 1.37×` due to real between-aperture variance, conservatively kept in report).
- **Replicate RGB covariance (`R = 8` independent replicates, real rough caustic):**
  - Channel correlations: `RG = 0.9996`, `RB = 0.9985`, `GB = 0.9996`.
  - Linear contrast `[1, −1, 0]`: full variance / naive diagonal variance = **`0.00681`** (147× over-estimate if off-diagonal covariance is ignored!).
  - Exact `G Σ Gᵀ` gain-transform parity error: **`0`** (`≤ 1e−12`).
  - `essDiagnostic = 8`, `sampleCountClaimedIndependent = false`.

### 4. H5 matched performance & paired total-cost comparisons (8 interleaved AB/BA pairs)

| Comparison | Base mean (ms) | Cand mean (ms) | Diff (ms) | 95% bootstrap CI | 95% Student-t CI | Savings | Confirmed |
| --- | ---: | ---: | ---: | --- | --- | ---: | --- |
| `iid vs adaptive-5a` (`N = 1024`, incl. pilot/RQMC) | 0.485 | 4.191 | +3.706 | `[+3.544, +3.932]` | `[+3.433, +3.979]` | −763.5% | **false** |
| `matched-MSE iid (3017) vs adaptive-5a (1024)` | 1.375 | 4.424 | +3.050 | `[+2.923, +3.165]` | `[+2.894, +3.205]` | −221.8% | **false** |
| `sinkhorn-1hop vs neumann` (build+apply, batched 5×) | 2.855 | 1.259 | **−1.596** | **`[−3.051, −0.397]`** | `[−3.302, +0.109]` | **+55.9%** | **false** *(inconclusive: t-CI crosses 0 under concurrent load; earlier isolated run gave `savingsConfirmed: true`, `[-2.236, -0.750]`)* |

Honest H5 reporting: pure-JS Owen-scrambled Sobol (`createSobolOwenSampler`) computes 32-bit hash scrambles per bit per dimension and is therefore **slower in wall-clock ms** than Mulberry32 PRNG on trivial analytic sphere rays (`N = 1024–3017`). Variance reduction (`2.95×` fewer roots at matched MSE) only pays off in wall time when per-ray transport cost dominates sampler overhead (e.g. full BVH/V1/multi-bounce tracing in Stage 6a/6b) or with pre-computed/cached scramble tables. **No unmeasured wall-time speedup is claimed for `adaptive-5a` at `N = 1024`.**

Deterministic cost ledgers (complete, finite, zero `null`s):
- `iid+identity+uniform-base`: `5,168` units · `210,985 B` · `121.9 ms`
- `iid+neumann+uniform-matched`: `15,841` units · `921,943 B` · `82.9 ms`
- `adaptive-5a+neumann+adaptive-combined`: `16,219` units · `818,762 B` · `169.1 ms`

### 5. Accepted Stage 4c U1/U4 & Stage 5b preservation + live D1/G3/G4 seam

- **Stage 4c intact (not reopened):** `37/37` fail-closed guards rejected; `e9.bitIdentical: true`; signed 520 nm sample keeps `['linear-spectral-first', 'display-projection-e2', 'signed-negative-lobe-preserved']`; partial-coverage wet film rejected with `'partial-wet-coverage-requires-bridge'`; U1 combined additive error **`0`** (`≤ 1e−12`).
- **Stage 5b intact:** all 11 obligations (`G1–G9`, `I5`, `U6`) `true`; U6 stays honestly conditional (`adaptive-combined` improves L2 `0.4116` vs `0.5455` and uses less memory `289 kB` vs `392 kB`, but spends `51` vs `45` sweeps and higher `q = 0.763` vs `0.681`).
- **Live D1/G3/G4 seam (`createDiffuseHost` + `ordinaryBaselineResult` + `buildCausticWorldReadback`):**
  - `neumannCausticStatus: 'qualified'`, `neumannReadbackOk: true`, `sinkhornReadbackOk: true`.
  - `neumannMeanFlux = 1.473250`, `sinkhornMeanFlux = 1.473250` (rel diff `3.43e−12`).
  - `ordinaryReusedOnCausticEdit: true` (caustic-only edit reuses cached ordinary solve!).
  - `closureStaysOrdinaryOnly: true` (closure radiance unchanged when caustic is active).
  - `ordinaryClearMaxDiff: 0` (exact bit-identity when caustic is cleared).
  - Residual note: the small open 2-card fixture carries D1's `missing-reflectance` provisional ordinary label (`neumannReadbackQualified: false`, matching `combined.quality === 'qualified'` rule in Stage 3c), while the live mounted Cabinet probe runs the full diffuse/occluder/mirror/pane subset with `combinedQuality: 'qualified'` and `combinedLabels: []`.

## Residual limitations & Stage 6a handoff

1. Stage 5c does **not** wire `rqmc-prefix`, adaptive sampling, adaptive exchange, or new defaults into the production worker, `PRODUCTION_DIFFUSE_OPTIONS`, authored schemas, or UI; `forward-transport.ts` continues refusing unqualified producer laws. Those belong strictly to **Stage 6a**.
2. Pure-JS Owen Sobol scrambling adds per-ray CPU overhead that outweighs `2.95×` root savings on cheap analytic sphere rays at `N = 1024`; Stage 6a/6b should measure real BVH/V1/Hall-scale ray cost before selecting default sampling policies.
3. Fixed full-cell Neumann smoothing (`bw = h`) over-smooths sharp caustic peaks once `adaptive-5a` cuts variance; adaptive shrinking bandwidth (or tight `sinkhorn-1hop`) avoids peak bias² in converged regimes.
4. `Stage 5b` U6 remains conditional (higher sweeps/contraction `q` on the shelf room); deeper physical reference refinement beyond `0.125 → 0.10 m` and Grand Hall scale workloads remain **Stage 6b**.
5. Stage 5c stops at the review boundary without merging or dispatching Stage 6a.
