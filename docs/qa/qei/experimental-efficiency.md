# G4 Experimental Efficiency & Qualification Infrastructure

Evidence-grounded cost audit, implemented efficiency infrastructure, reuse boundaries,
mathematical research findings, concurrent-agent hardware protocol, and checkpoint playbook
for the G4 recovery programme (CP05–CP17).

This document complements — and never replaces or weakens — the governing contracts in
[g4-synthesis.md](../../plans/t2-light-and-form/g4-synthesis.md),
[g4-roadmap.md](../../plans/t2-light-and-form/g4-roadmap.md),
[ws6-statistics.md](../../plans/t2-light-and-form/ws6-statistics.md), and
[QEI](./README.md).

## 1. Reconciled historical cost audit (Workstream 1)

All historical figures below come from retained repository artifacts on the floor 16 GB Apple M2
(8 cores). Categories within each primary partition are **mutually exclusive and exhaustive**;
overlapping diagnostic factors are reported separately and explicitly marked non-additive.

### 1.1 Mounted qualification (`g4-stage-6b-mounted`, 112 QEI manifests = 1,083.17 min)

| Disjoint category (mutually exclusive priority order) | Runs | Elapsed min | Share | Classification |
| --- | ---: | ---: | ---: | --- |
| 1. Unterminated (no `finish()` recorded) | 18 | 54.76 | 5.1% | Preventable-expenditure opportunity |
| 2. Mid-run source edit invalidated | 6 | 76.98 | 7.1% | Preventable-expenditure opportunity |
| 3. Aborted by phase exception (not mid-run edit) | 12 | 47.32 | 4.4% | Preventable-expenditure opportunity |
| 4. Acceptance-requested downgraded (dirty HEAD or host contention) | 13 | 118.20 | 10.9% | Preventable-expenditure opportunity |
| **Subtotal: historical preventable-expenditure opportunity estimate (1 + 2 + 3 + 4)** | **49** | **297.26** | **27.4%** | **Upper-bound opportunity estimate** (some aborts/cancellations reflect real defects or manual stops) |
| 5. Explicitly requested diagnostic (`tierRequest === 'diagnostic'`) | 18 | 123.03 | 11.4% | Intentional dev / diagnostic runs |
| 6. Acceptance-tier completed | 45 | 662.88 | 61.2% | Completed acceptance evidence |
| **Total (disjoint partition)** | **112** | **1,083.17** | **100.0%** | **Exact sum** |

*Non-additive overlapping diagnostic factor counts across the same 112 runs (for root-cause sizing
only — do not sum across rows):* host contended 36 runs (271.46 min), dirty HEAD 23 runs
(149.48 min), `tierRequest === 'diagnostic'` 33 runs (219.07 min), phase-aborted 14 runs
(92.39 min), mid-run source changed 6 runs (76.98 min). The top 5 phases (`post-g4-settle`,
`matte-receiver`, `matte-court`, `caustic-terminal-preview`, `caustic-terminal-stage`) account for
805.5 min (74.4%) of cumulative phase time.

### 1.2 GPU view parity (`g4-stage-6b-gpu-parity`, 51 result logs with clocks = 155.09 min)

| Disjoint cohort | Runs | Total min | `problem` rebuilds | `reference` builds | GPU + open + display |
| --- | ---: | ---: | ---: | ---: | ---: |
| `ref-reused` (cached CPU reference) | 21 | 27.85 | **12.86 min (46.2%)** | 0.01 min (0.0%) | 14.98 min (53.8%) |
| `ref-fresh` (fresh CPU reference) | 30 | 127.25 | **17.89 min (14.1%)** | 96.52 min (75.9%) | 12.84 min (10.1%) |
| **Total (disjoint partition)** | **51** | **155.09** | **30.75 min (19.8%)** | **96.53 min (62.2%)** | **27.82 min (17.9%)** |

### 1.3 Other historical campaigns

| Workload | Basis | Measured volume | Observed waste drivers |
| --- | --- | ---: | --- |
| Recovery CP3 mounted study (`cp3-runs.json`) | Measured (124 runs) | **~109 min** (96.4 min lit + ~12.4 min boot) | 8-salt paired campaigns continued past pair 3 even when a +5.07 / +5.19 s regression already exceeded 15σ at pair 2; peak-SE regressions discovered after full pooled captures. |
| CP05 independent physical references (PR #648) | Measured (`score.sh`, PR #648 record) | **~90–140 min** reduced formal campaign + multiple **~45 min** dev runs | Inert negative control (`no-next-side-exit` impossible at IOR 1.5); underpowered Holm control (`direct-twice` at `sill`, 12% direct share, $m=168$); RGB-tint bug and missing flat-mirror throw found after room-scale runs; uniform budgets left 244/328 canonical pairs `open`; linear $O(N)$ ray loops in `forward.cpp`/`reverse.cpp`. |

## 2. Measured M2 validation & experimental economics

Evidence below is strictly separated into four tiers: **(A) measured end-to-end M2 validation** on
the physical 16 GB Apple M2 (isolated temporary `QEI_STORE` directories, never touching the shared
store or CP05), **(B) isolated microbenchmarks**, **(C) synthetic statistical research**, and
**(D) projected downstream savings**.

### 2.1 Measured end-to-end M2 validation (floor 16 GB Apple M2)

| Validation experiment | Baseline (unoptimized / cold) | Optimized / focused | Measured saving | Equivalence & negative-control verification |
| --- | --- | --- | ---: | --- |
| **`gpu-photons` cold vs warm problem cache** (`ONLY=gather,certify WORLDS=gallery`) | Cold: **70.21 s** wall (`problemMs`: 38,328 ms) | Warm: **32.63 s** wall (`problemMs`: 67 ms) | **−37.58 s (−53.5%)** end-to-end; **572×** on problem prep | **Exact match** on all 26 checks (6 `gather` + 20 `certify`); fresh `KEEP` vs cached `gallery.bin` & `gallery.json` **SHA-256 bit-identical** (`09c4f4b9…`, `cb83e066…`). |
| **`gpu-photons` focused zero-world check** (`ONLY=certify`) | Cold `gather,certify`: **70.21 s** | `ONLY=certify`: **2.35 s** wall (`problemMs`: 0 ms) | **−96.7%** vs cold `gather,certify` | All 20 `certify` checks identical; explicitly tagged `evidenceTier: "diagnostic"`, `diagnosticReasons: ["partial ONLY=certify", ...]`. |
| **`gpu-parity` full 5-part warm vs `--no-cache` (cached CPU ref)** | `--no-cache` + warm ref: **103.36 s** wall (`problem`: 42,048 ms; cold parallel build was 54,902 ms / 386.94 s cold-ref total) | Warm problem + warm ref: **61.53 s** wall (`problem`: 78 ms, `reference`: 14 ms) | **−41.83 s (−40.5%)** end-to-end on cached-ref parity; **539×** on problem prep | **0 diffs across all 116/116 gates** (identical numerical values, shifts, SEs, verdicts, and gate digest `a523e8`) across cold, warm, and `--no-cache`. |
| **`gpu-parity` focused subset** (`--only=still-life,window-life`, warm) | Full cached-ref `--no-cache`: **103.36 s** (warm full: **61.53 s**) | Focused warm: **16.75 s** wall (`problem`: 5 ms) | **−83.8%** vs pre-PR cached-ref; **−72.8%** vs warm full | **0 diffs across all 34/34 subset gates** vs full 116-gate run; explicitly tagged `partial: true`, `evidenceTier: "diagnostic"`; `--no-lock` (`7.90 s`) records `lockBypassed: true` in `diagnosticReasons`. |
| **Focused mounted WebGPU** (`mounted.mjs --witness=ws0.identity`) | Full `integrated` median: **27.6 min** (`ws1` median: 2.8 min) | `--witness=ws0.identity`: **15.92 s** wall (phases: 14.2 s); `--witness=ws0.identity,ws1.preview-initial-publication`: **67.34–67.55 s** | Focused check in **15.9 s**; dry-run `--plan` in **0.318 s** | Passed 30/30 `ws0.identity` gates (and 10/10 `ws1.preview-initial-publication`); uncommitted tree caused `run.health` `clean-source` fail, and subsequent `--diagnostic --missing` **refused to skip** (`exit 1` in 0.374 s), preserving the unhealthy failure. `--plan` without `--diagnostic` refused diagnostic evidence for acceptance (`tier diagnostic < acceptance`). |
| **Historical CP05 stored-statistics replay** (`evidence-store.mjs` v2, read-only from `g4/05-independent-references`) | 90–140 min C++ campaign re-simulation | 89 `.batches` files (**1,071 strata × 8 replicates = 8,568 records**, 1.22 MiB): save **25.82 ms**, stored-statistics replay **302.65 ms** | **>99.99%** on stored-statistics reader replay; mutating 1/89 source fixtures preserved **1,050/1,071 (98.0%)** strata | Verified mean/SE reader replay over stored statistics, `EVIDENCE_CONFLICT` refusal on conflicting write, SHA-256 tamper rejection on 1-byte `stats.json` edit, and full refusal when reader required unavailable `covariance`. *Note: stored-statistics replay only; complete equivalence with CP05's full `judge.py` pipeline has not been demonstrated.* |
| **Atomic OS concurrency stress** (`coord.mjs`) | Prior non-atomic `QEI_STORE`-local leases could race across stores or drop surviving children | 8 simultaneous OS processes (`cpu-heavy --cores=2` on 8-core host); 5 rounds of 4 `gpu-timing` vs 4 `cpu-heavy`; cross-`QEI_STORE` race; coordinator `SIGKILL` with surviving child; corrupt `coord-state.json` | **0 oversubscriptions** (`3/8` won = 6/7 cores); **5/5 rounds** strict GPU/CPU mutual exclusion; cross-`QEI_STORE` exclusion held | Refused premature reclamation while detached child survived coordinator `SIGKILL`, reclaimed cleanly once child exited, and failed closed (`COORD_STATE_UNREADABLE`) without overwriting corrupted state. |

### 2.2 Isolated microbenchmarks & suite checks

| Tool / suite | Measured runtime | Verified negative controls (`npm run test:harness`: 66/66 passing) |
| --- | ---: | --- |
| `mounted.mjs --plan` (112 historical runs) | **318–479 ms** | Fails closed on dirty source, contended host, missing `.svelte-kit`, empty `--mechanism=` / `--witness=`. |
| 10 independent FP64 witnesses (`witnesses/run.mjs`) | **242–288 ms** | 6 real production-code adapters + 4 illustrative oracles; every witness verifies deliberate defect rejection. |
| `stats.mjs` preflight manifest & control power check (`preflight.mjs --manifest`) | **<1 ms** | Rejects `SE===0` without `provenDeterministic` + `deterministicProof`; marks sparse support `unresolved-rare-event`; flags `effectSize=0`, `systematicFloor >= tolerance`, seed collisions, and underpowered Holm controls. |
| `stats-research/study.mjs` (synthetic Monte Carlo research) | **301 ms** | Labelled `research-prototype`; verifies valid OBF union-bound spending, invalid plug-in CS vs bounded EB CS, equivalence vs difference tests, CRN, and adversarial rare-spike / correlation controls. |

### 2.3 Observed limitations & revised downstream economics (projected for CP06–CP17)

- **Calibration nuance on mounted `--plan`:** Historical median phase estimates predicted **7.2 s**
  (p90 10.6 s) for `ws0.identity`, whereas the measured cold-Chromium M2 run took **14.2 s** across
  phases (**15.92 s** wall). Phase projections reflect past medians and do not capture cold shader or
  browser cache warm-up; treat them as order-of-magnitude planning guides, not hard guarantees.
- **Cold vs warm OS cache on `gpu-parity`:** The first cold parallel problem build took **54.90 s**
  vs **42.05 s** on a warm-OS `--no-cache` rebuild. End-to-end savings are anchored conservatively to
  the apples-to-apples warm-OS `--no-cache` comparison (`103.36 s → 61.53 s`, **−40.5%**).
- **Clean-source enforcement:** `mounted.mjs` `run.health` checks `clean-source`, so uncommitted
  working trees always mark `run.health=fail` and cannot satisfy `--missing` clean skips — ensuring
  dirty worktrees never masquerade as passing acceptance evidence.
- **Revised projected CP06–CP17 cumulative impact (projection, not a guarantee):**
  - Historical preventable expenditure on mounted qualification is an **opportunity estimate**
    (**27.4%** upper bound across unterminated, mid-run-edited, phase-aborted, and downgraded runs;
    real product defects and intentional cancellations remain part of that bucket). With disciplined
    use of `--preflight` and `coord.mjs`, capturing roughly **15–25%** of mounted overhead is a
    reasonable engineering target, not a guaranteed saving.
  - Measured **−40.5%** savings on cached-ref full `gpu-parity`, **−53.5%** on warm `gpu-photons`,
    **−72.8% to −96.7%** on focused `--only` / `ONLY=` development loops, millisecond stored-statistics
    replays (**303 ms** on 1,071 archived CP05 strata), and sub-second FP64 witnesses (**242 ms**)
    materially accelerate iterative development and review across CP06–CP17.
  - Formal acceptance and integrated qualification campaigns remain full-strength and unshortened.

## 3. Evidence reuse and 8-class invalidation matrix (Workstream 4)

Implemented in [evidence-store.mjs](../../../tools/qualification/evidence-store.mjs)
(`biskiq-numerical-evidence/2`, `CHANGE_CLASS_POLICY`). Storage is **write-once immutable**
(conflicting writes under an existing key throw `EVIDENCE_CONFLICT`), verifies a manifest
self-digest + payload SHA-256 + `expectedStrata` completeness + explicit replicate index/seed
identity (accepting equal legitimate stochastic observations without value-based deduplication) +
complete top-level provenance matching (including unexpected top-level semantic fields) + signed
consistency and general second-moment bounds (`maxAbsRoot^2 <= sumSq <= greedyPackingMax` and
split positive/negative Cauchy–Schwarz), and enforces explicit `requiredStats` on
`replayNumericalEvidence` so a reader needing unstored moments or `covariance` cannot replay
insufficient data.

| Change class | Numerical sufficient-statistic reuse | Mounted QEI reuse | Fail-closed rule |
| --- | --- | --- | --- |
| 1. Reader / reporting | **Reuse** only when `requiredStats` are satisfied | **Reuse** (`witnesses.mjs` excluded from fingerprint) | Missing required statistics or corrupted SHA-256 fail closed. |
| 2. Statistical analysis / judge | **Reuse** only when `requiredStats` are satisfied | **Reuse** (checkpoint re-evaluated with current gates) | Reader requesting higher moments / covariance not present is rejected. |
| 3. Simulator core | **Invalidate** all outputs of changed simulator | **Invalidate** all mounted witnesses | Independent references from *other* simulators remain reusable. |
| 4. Isolated physical operator | **Component-level**: invalidate only dependent strata | **Invalidate** all mounted witnesses (coarse by policy) | Undeclared or missing component digest fails closed to full invalidation. |
| 5. Fixture / geometry / material | **Component-level** for declared fixture/stratum deps | **Invalidate** all mounted witnesses | Validated on CP05 archive: 1/89 changed fixture invalidated 21/1,071 strata. |
| 6. Sampling / allocation / RNG | **Invalidate** (never reuse) | **Invalidate** | Any drift in `support`, `normalization`, `ownership`, `rngAlgorithm`, `rngNamespace`, `seeds`, `proposalVersion`, `budget`, or `replicates` is refused. |
| 7. Production implementation | **Invalidate** candidate; **preserve** independent references | **Invalidate** all mounted witnesses | Reference generator must share zero production code (`generatorOf` check). |
| 8. Hardware / compiler | **Invalidate** timing; numerical fails closed on `platform` mismatch | **Invalidate** (`hostIdentity` fingerprint) | Cross-platform numeric reuse requires explicit equivalence verification. |

## 4. Reusable mathematical and physical witnesses (Workstream 5)

Run all 10 witnesses in **~0.25 s** via `node tools/qualification/witnesses/run.mjs` (or `--only=W04,W08`).
Six witnesses exercise **real production TypeScript modules** directly (`production-adapter`), while
four remain explicitly tagged **`illustrative-oracle`**. The table below separates checks and
defect-sensitivity controls that exercise real production code from illustrative oracle controls
(particularly on `W08` and `W09`):

| Witness | Mode | Production-adapter verification & defect sensitivity | Illustrative oracle / negative controls (not calling production) | Target checkpoints |
| --- | --- | --- | --- | --- |
| `W01.direct-integration` | **`production-adapter`** | `emitters/polygon.ts` (`quadHorizon`, `triangleSolidAngle`) verified against exact Lambert contour integral & horizon-clipping symmetry | CP05 `direct-twice` (2×) and omitted receiver cosine demonstrated on the analytical oracle | CP05, CP12, CP13 |
| `W02.aperture-visibility` | `illustrative-oracle` | *None yet* | Matched-line 2-opening throughput, factored marginal visibility (>15% error), CP05 `hide-sliver` | CP05, CP12, CP13 |
| `W03.fresnel-panes` | **`production-adapter`** | `optical/sheet-optics.ts` (`dielectricFresnel`, `sheetOptics`) verified against exact unpolarized Fresnel + infinite slab geometric series and production absorption sensitivity | Grazing 1-order truncation (>30% error) demonstrated on the analytical slab model | CP05, CP14, CP17 |
| `W04.spectral-weighting` | **`production-adapter`** | `transport/spectrum.ts` (`projectLinearRgb`, `heroWavelengths`): spectral-first integration vs production post-projection RGB multiplication defect (92.7% error) & negative dual-lobe clamping | None (all checks invoke `transport/spectrum.ts` directly) | CP05, CP14, CP17 |
| `W05.glass-block-exits` | `illustrative-oracle` | *None yet* | 2D/3D dielectric block flux ledger confirming IOR 1.5 TIR inertness (`no-next-side-exit`) vs oblique side-exit loss | CP05, CP14 |
| `W06.grazing-and-contact` | **`production-adapter`** | `optical/sheet-optics.ts` (`dielectricFresnel`): glued $n_1 \to n_2$ ($R=0$) vs air-film TIR ($R=1$) contact error and grazing monotonicity | None (all checks invoke `dielectricFresnel` directly) | CP05, CP14, CP17 |
| `W07.rare-histories` | `illustrative-oracle` | *None yet* | WS6 32-root & 1% max-root sparse screen, ungrouped branching zero-variance trap, empirical-Bernstein radius | CP05, CP07, CP16 |
| `W08.analytical-exchange` | **`production-adapter`** | `diffuse/balance.ts` (`balanceSteps`, `balanceComponents`, `exchanged`): symmetric scaling reciprocity (`<1e-13`), budget conservation (`<1e-10`), and **production infeasibility control** (star graph `[10,1,1]` detected as `outcome === 'infeasible'`) | Exact FP64 Gaussian elimination of $(I-K)B=b$, weighted residual bound, adjoint identity, and CP05 25% pane-termination return-loss negative control (independent solver, not production iterative solver) | CP05, CP08, CP11, CP17 |
| `W09.repair-closure` | **`production-adapter`** | `g4/kept-cuts.ts` & `g4/kept-overlaps.ts` (`keepPatches`, `patchesKept`, `piecesKept`, `samePolygons`): cache hit and **production cache-invalidation controls** on changed `patchSize`, `mesh`, `materials`, `world`, touching solid, and polygon mutation | Miss-span (`empty-span-A`) occluder-insertion dependency closure model (illustrative; full GPU/scene repair closure is not yet exposed as a standalone CPU helper) | CP10, CP11, CP17 |
| `W10.statistical-populations` | `illustrative-oracle` | *None yet* | Fixed vs unadjusted 5-look peeking Type-I inflation (>11%); signed cancellation mass ratio (>500×) | CP05, CP07, CP15, CP16 |

## 5. Statistical experimentation investigation (Workstream 6 — Synthetic Research)

**Research status:** `tools/qualification/stats-research/study.mjs` (301 ms, tested by
`study.test.mjs`) is an explicitly labelled **synthetic research prototype**. It does **not** alter
any established WS6, Stage 6b, or CP05 statistical acceptance contract.

### 5.1 Measured synthetic Monte Carlo results

| Experiment (synthetic model) | Method | Key metric | Research verdict |
| --- | --- | --- | --- |
| **Sequential difference test** ($H_0: \mu = 0$, 5 doubling looks $N \in \{8..128\}$) | `fixed-128` | $H_0$ Type-I `5.20%`, small-effect ($\mu=0.25$) power `80.44%`, large-defect ($\mu=1$) saving `0%` | Baseline |
| | `naive-peek` | $H_0$ Type-I **`16.68%`** (3.2× inflation) | **REJECTED** (invalid) |
| | `bonferroni-5` ($\alpha/5$) | $H_0$ Type-I `3.60%`, small-effect power `63.56%`, large-defect saving **`87.6%`** | Valid; matches WS6 doubling |
| | `obf-union-5` (union-bound OBF spending, $\sum \alpha_k = 0.0500$) | $H_0$ Type-I **`4.48%`**, small-effect power **`76.56%`**, large-defect saving **`81.3%`** | **Research candidate for review** (strictly controls $\sum \alpha_k = 0.05$) |
| | `known-sigma-cs` (known-$\sigma$ normal-mixture CS) | $H_0$ Type-I `0.68%`, small-effect power `36.16%`, large-defect saving `87.7%` | Valid only with known $\sigma$; severe width penalty |
| | `invalid-plugin-cs` (plug-in $\hat\sigma$ in known-$\sigma$ CS) | $H_0$ Type-I `2.68%` (uncalibrated for small $n$ / heavy tails) | **REJECTED** (plug-in variance invalidates CS guarantee) |
| | `boundedUnknownVarEbCs` (bounded $[0,1]$ empirical-Bernstein CS) | Null ($p=0.5$) Type-I `0.00%`; shifted ($p=0.85$) power `99.76%`, saving `18.8%` | Valid unknown-variance CS **only** when a strict a priori bound $B$ is known |
| **Equivalence vs difference** ($H_0: |\mu| \ge \tau$ vs $H_1: |\mu| < \tau$, $\tau=0.5$) | Boundary $\mu=\tau$ | Fixed false-equiv `5.28%`; naive-peek **`12.68%`** (inflated!); spent-$\alpha$ **`3.96%`** (valid; true-equiv $\mu=0$ mean samples `57.4` vs `128`) | Difference-test bounds do **not** transfer directly; equivalence stopping requires its own $\alpha$-spending |
| **Paired non-binding futility** (8 pairs, interim at pair 3) | Stop only if upper 95% bound on saving $< 0$ | $H_0$ Type-I `5.27%` (vs `5.27%` fixed), true-win power `99.97%`, CP3-B (−5 s) saving **`62.5%`**, moderate regression (−1.5 s) saving **`32.9%`** | **Safe now** for exploratory screening; **requires review** for formal C3/CP06–17 adoption |
| **Disjoint-pilot Neyman allocation** (32 heterogeneous Gaussian sensors, 10% pilot + 90% alloc) | Floor-protected Neyman vs uniform (**per-sensor reverse / receiver gather only — NOT shared forward photons**) | Resolved ($H_{95}<1\%$): **`96.0%`** vs `87.4%`; worst half-width **`1.58×` smaller** | **Scope-limited**: applies only to independently allocable per-sensor budgets with disjoint pilot RNG |
| **Common Random Numbers (CRN)** | Paired same-seed A/B arms | Empirical variance reduction: `2.01×` ($\rho=0.5$), `5.13×` ($\rho=0.8$), **`19.84×`** ($\rho=0.95$), **`110.5×`** ($\rho=0.99$) | **Safe now** for A/B & repair-vs-fresh; **FORBIDDEN** between candidate and independent reference |
| **Adversarial: 0.3% rare spike** ($B=100, N=100$, tol $0.10$) | Naive $t$-interval vs WS6 empirical-Bernstein | Naive $t$ false-pass **`76.67%`** (zero hits); empirical-Bernstein false-pass **`0.00%`** | No sequential rule may certify `agrees` without support/bounded-mass proof |
| **Synthetic sensitivity model: equicorrelated holdout** ($m=40$, $\rho=0.7$) | 90% empirical coverage gate (*synthetic equicorrelated model, not measured CP05 room correlation*) | Unbiased below-90% rate: `5.00%` (independent) → **`12.27%`** ($\rho=0.7$) | Illustrates sensitivity to inter-sensor correlation; motivates checking empirical batch correlation on CP06–17 |

### 5.2 Explicit adoption & review boundaries

- **Immediate safe use (no contract change):** preflight sample-budget sizing and schema/control checks
  (`tools/qualification/stats.mjs` + `node tools/qualification/preflight.mjs --manifest=<path>`),
  disjoint-pilot Neyman allocation for independently allocable per-sensor reverse/receiver references,
  CRN between paired development/ablation arms, and non-binding futility stopping during *exploratory*
  development runs.
- **Requires independent mathematical review and owner approval before any formal adoption:**
  1. Adding a predeclared non-binding futility interim check (e.g. at pair 3 of 8) to formal paired
     mounted adoption campaigns.
  2. Adopting union-bound O'Brien–Fleming $\alpha$-spending (`obf-union-5`) or spent-$\alpha$
     equivalence stopping in place of equal Bonferroni-over-looks for progressive reference doubling.
  3. Re-evaluating empirical holdout coverage thresholds under measured shared-batch inter-sensor
     correlation (using block-level or per-batch coverage diagnostics on CP06–17).

## 6. Concurrent-agent hardware coordination protocol (Workstream 7)

All agents sharing a qualification workstation (especially the 16 GB Apple M2 floor tier) follow
the atomic file-based lease protocol in [coord.mjs](../../../tools/qualification/coord.mjs).
Reservation state is strictly **machine-scoped** (`machineCoordDir()` in `os.tmpdir()`, separate
from `QEI_STORE` and git worktrees; `BISKIQ_COORD_DIR` is reserved for isolated tests), so
independently isolated evidence stores on the same machine always respect each other's reservations:

1. **Atomicity, surviving-child protection & fail-closed state handling:** Acquisitions and releases
   serialize through a POSIX-atomic directory mutex (`.coord.mutex`) around an atomically renamed
   `coord-state.json` synchronized with `heavy-qualification.lock`. Each lease records a 128-bit
   `leaseId`, coordinator `pid`/`pidStartTime`, and—for `coord.mjs run`—the detached workload's
   `childPid`/`childPidStartTime`/`childPgid`, preventing premature reclamation if the coordinator is
   killed while its child workload survives. Unreadable or schema-corrupted coordinator state fails
   closed (`COORD_STATE_UNREADABLE`) without overwriting the state file.
2. **Two mutually exclusive workload classes:**
   - `gpu-timing`: exclusive WebGPU timing, mounted Stage/Preview (`mounted.mjs`), `gpu-parity`,
     `gpu-photons`, `live-timeline`, `probe.mjs`. **Refuses to start** (`COORD_CONFLICT`) if another
     `gpu-timing` lease or any `cpu-heavy` lease is active.
   - `cpu-heavy`: core-budgeted numerical compute up to `max(1, cores - 1)` cores across concurrent
     agents (`COORD_TOTAL_CORES` supported for testing/overrides). **Refuses to start** while an
     exclusive `gpu-timing` lease is active or if requested cores exceed available budget.
3. **Commands:**
   ```sh
   node tools/qualification/coord.mjs status
   node tools/qualification/coord.mjs preflight --class=gpu-timing
   node tools/qualification/coord.mjs run --class=cpu-heavy --cores=4 --owner=cp05 --label="gallery" -- <command>
   ```
4. **Multi-machine numerical offload:** Independent FP64 numerical references (CP05/CP12–17) may run
   on separate CPU machines provided complete provenance (`platform`, `simulatorDigest`,
   `rngAlgorithm`, `seeds`, manifests) is recorded and identical-seed cross-checks verify
   reproducibility. Floor-tier mounted/responsiveness qualification (`acceptance` tier) remains
   strictly on the physical 16 GB M2.

## 7. Reference and harness performance profile (Workstream 8)

### Implemented low-risk harness improvements

- **Frozen problem artifact caching (`cachedArtifact`):** Measured **−40.5%** wall-time reduction
  (`103.36 s → 61.53 s`, `problem` 42,048 ms → 78 ms) on cached-ref full `gpu-parity` and **−53.5%**
  (`70.21 s → 32.63 s`, `problemMs` 38,328 ms → 67 ms) on `gpu-photons`, with SHA-256 bit-identical
  artifacts and 0/116 gate diffs.
- **Lazy Playwright/Vite loading in `mounted.mjs`:** Dry-run `--plan`, `--preflight`, and `--list`
  complete in **0.32–0.48 s** without importing Playwright or Vite.
- **Validated focused selectors & diagnostic tagging (`parity --only=a,b`, `photons ONLY=a,b`):**
  Consolidates targeted checks into one browser session while fail-closed rejecting empty selections
  or silently omitted parts, verifying full-evidence part completeness, and tagging partial `ONLY`,
  restricted `WORLDS`, `KINDS`, budget overrides (`GROUPS`, `RAYS`, `SITES`, `EDITS`, `CELLS`,
  `ROOTS`, `BLOCKS`), unverified `KEEP` directories, and `--no-lock` runs as `evidenceTier: "diagnostic"`
  with explicit `diagnosticReasons`.

### Read-only structural profile of CP05 (`forward.cpp` / `reverse.cpp`, non-blocking)

Inspected read-only from PR #648 without touching the active CP05 checkout or fresh holdouts:

- **Observation 1 (Ray traversal):** Both `forward.cpp::trace()` and `reverse.cpp::meet()` scan
  boxes/faces linearly into a scratch array and then perform a second loop for minimum `t`, without
  a spatial hierarchy (BVH/grid) or early bounding-box rejection. *Deferred post-CP05 recommendation:*
  single-pass running-min + static BVH, bit-for-bit verified against `audit.py` on 50,000+ rays
  before adoption without altering physics or RNG order.
- **Observation 2 (Control budget decomposition in `controls.py`):** Forward defect runs are judged
  against untouched reverse (`var_F + var_R`), so increasing forward photons alone cannot reduce
  combined SE below `sqrt(var_R)`. Checking `var_F` vs `var_R` upfront prevents wasted forward runs.
- **Observation 3 (Holdout correlation sensitivity note):** In `judge.py`, the 90% empirical holdout
  coverage check treats room sensors sharing the same 8 forward/reverse batches as independent; our
  synthetic sensitivity model (`study.mjs`) shows that strong positive correlation ($\rho=0.7$)
  raises unbiased false-failure rates from 5.0% to 12.3%. Keep the CP05 rule frozen for active CP05
  qualification, and measure actual batch correlation for CP06–17 holdout design.

## 8. Checkpoint-specific adoption playbook (CP05–CP17)

Every CP09–17 row follows the
[analytical-first optimization contract](../../plans/t2-light-and-form/g4-synthesis.md#analytical-first-optimization)
before repeated mounted execution: hand-calculate complexity, work populations, memory/coexistence
bytes and critical-path dependencies; declare predicted savings, upper bounds, displaced costs and
event-triggered mechanism counters; forecast cost (`--plan` / `PLAN=1`) and log actual spend plus
downstream reuse; stop exploratory repetitions once additional runs cannot flip the engineering
decision; and keep formal acceptance runs full-strength.

| Checkpoints | Primary cost drivers | Analytical pre-check & recommended efficiency workflow |
| --- | --- | --- |
| **CP05** (active, non-blocking) | 90–140 min C++ campaigns; open pairs; control sensitivity | Do not disturb active qualification. For post-CP05 extensions: run `W01–W08` (<0.3 s) before C++ edits; use `preflight.mjs --manifest` / `assessControlDiscriminability()` before control runs; store sufficient stats in `evidence-store.mjs` for ~300 ms stored-statistics replays (after demonstrating full `judge.py` parity if replacing judge reads); apply disjoint-pilot allocation only on independently allocable per-sensor reverse budgets. |
| **CP06, CP08, CP09** (A3: interactive resident delivery) | Mounted Stage/Preview & `gpu-photons` resident/D1/display cycles | Verify critical-path timestamps (`planReadyMs` vs `gatherDoneMs` vs `baseInstallMs`) and coexistence bytes against device caps before multi-round mounted timing; run `W08` (`balance.ts` adapter) + `ONLY=certify,balance,retain,resident,display` in one `photons.mjs` session (warm problem cache); emit event-triggered phase counts proving cancellation/fault trials hit `base-visible`; use `mounted.mjs --mechanism=preview,epoch,interaction --plan` before mounting and wrap heavy CPU tests with `coord.mjs`. |
| **CP10–CP11** (A4: repair & semantic demand) | Multi-step edit/Undo mounted timelines; 4/100-gallery scaling runs | Hand-bound `NOTED_ROOTS`, `REPAIR_SHARE` ($d < 0.25$), unnoted suffix fraction, note-scan/copy/coexistence bytes, downstream $O(\text{World})$ scans and D1 coupling before mounting; run `W09` (`kept-cuts`/`kept-overlaps` adapter) + `ONLY=repair,resident-repair,gather-repair` with per-source `repairDeclined`, `dirtyRoots / notedRoots` and all-source timing sums; use CRN paired fresh-vs-repaired arms and 2–3 pair exploratory futility screens before 8-pair mounted confirmation. |
| **CP12–CP14** (A5: constructive optical transport) | Certified domains, aperture integrals, pane & glass-solid sweeps | Compute eligible cell/history census, fan-out, guard cost and break-even reuse count before coding; run `W01,W03,W04,W06` (production adapters, <10 ms) before every operator change; emit grouped exclusion/complement counts proving domain hits; use `evidence-store.mjs` component-level invalidation so pane edits preserve unaffected strata; verify `gpu-parity --only=window-life,still-life` (~17 s warm). |
| **CP15–CP16** (A6: residuals & allocation) | Variance decomposition, pilot/allocation bias, randomized QMC | Recompute post-exclusion residual variance share and Amdahl upper bound before adding proposals; run `W07` and `W10` (<0.3 s CPU) plus focused variance/seam audits to falsify bias/coverage before mounting; use `validateExperimentManifest()` to enforce strict pilot/production seed disjointness and rare-event guards. |
| **CP17 & C3 / WS7** (A7: complete coverage & closeout) | Full integrated mounted lane + 200-update calibration + M2 sweeps | Run `mounted.mjs --lane=integrated --preflight` first; forecast wall cost and record actual expenditure plus QEI reuse rate; acquire exclusive `gpu-timing` lease via `coord.mjs`; preserve every failed/unhealthy/unstable gate cleanly and use `--missing` only for unrun witnesses. |

## 9. Ranked QEI infrastructure opportunities (post-PR #649 audit)

Direct inspection of `tools/qualification/` (`qei.mjs`, `preflight.mjs`, `stats.mjs`,
`evidence-store.mjs`, `coord.mjs`, `report.mjs`, `witnesses/physics-witnesses.mjs`) shows that core
caching, fail-closed retention, manifest preflight, 8-class numerical invalidation and atomic
hardware coordination are already in place. No broad new framework is needed. The remaining concrete,
low-scope gaps are ranked below by expected downstream benefit across CP09–17:

| Rank | Concrete gap in existing QEI tooling | Minimal targeted extension | Expected downstream benefit |
| ---: | --- | --- | --- |
| 1 | **Exploratory paired-stopping helper absent from production utilities:** `stats-research/study.mjs` studied pair-3 non-binding futility, but `stats.mjs` / `preflight.mjs` expose no callable paired-difference CI / exploratory-futility evaluator against a predeclared material margin. | Add one pure exploratory paired-stopping helper in `stats.mjs` (explicitly tagged non-acceptance; never alters formal ≥8-pair gates). | High · prevents wasted 6–10 round mounted campaigns across CP09–17 when an optimization misses its upper bound or regresses by pair 2–3. |
| 2 | **Mechanism-exercise assertion contract in manifest preflight (implemented):** `validateExperimentManifest()` and `evaluateMechanismChecks()` in `preflight.mjs` validate optional `mechanismChecks` declarations and evaluate observed counters (`--observations=<json|json.gz>`) into `exercised`, `unexercised`, `missing-evidence`, or `invalid-evidence`. | Implemented via optional `mechanismChecks` in `preflight.mjs` (`stopExploratory` stops deterministic unexercised runs early while allowing repeated exposure for `mode: "probabilistic"` events; relevance-only scope). | High · catches inert fault, cancellation, repair and domain-dispatch runs immediately (preventing CP09C-style 40/40 `allocate`-only runs) before commissioning repeated runs. |
| 3 | **No critical-path / stage-overlap summary in `report.mjs`:** `qei.mjs` records sequential phase durations, not concurrent internal stage intervals (`planReadyMs` vs `gatherDoneMs` vs `baseInstallMs`, active vs suspended worker time). | Add an optional stage-span/critical-path summary formatter in `report.mjs` reading existing telemetry timestamps when present. | Medium-High · makes critical-path verification a single-run readout across CP09–11 and WS7 without adding a new profiler. |
| 4 | **No forecast-vs-actual cost & reuse-rate readout:** `mounted.mjs --plan` forecasts medians and manifests record `elapsedMs`/`status`/`voided`, but `report.mjs` has no `--costs` aggregate view. | Add a ~50-line `--costs` summary in `report.mjs` reporting forecast vs actual wall time, wasted-run share and retained-evidence reuse rate. | Medium · automates expenditure tracking across CP09–17 using data already written to QEI manifests. |
| 5 | **Remaining `illustrative-oracle` FP64 witnesses (`W02`, `W05`, `W07`, `W10`) and `W09` repair scope:** `W09` checks `kept-cuts`/`kept-overlaps` only; miss-span closure and `W02`/`W05`/`W07`/`W10` do not yet call production modules directly. | Wire production adapters incrementally as CP10–15 expose pure CPU helpers (especially CP10 repair closure and CP12 aperture overlap). | Medium · expands sub-second (<0.3 s) CPU falsification directly onto CP10–15 production code. |
| 6 | **CP10–17 mechanism selectors & CP05 judge replay parity:** `DEFAULT_MOUNTED_MECHANISMS` covers Stage 6b WS0–WS8 only, and `evidence-store.mjs` stored-statistics replay is not yet parity-verified against CP05's full `judge.py`. | Add CP09–17 mechanism entries only as their witnesses land, and add a targeted `judge.py` parity check if CP05/CP12–14 references adopt `evidence-store.mjs` for judge reads. | Low-Medium · keeps focused `--mechanism=` execution and millisecond numerical replays aligned with later checkpoints. |

### Mechanism-exercise verification (`mechanismChecks`) for CP10–17

Experiment manifests may optionally declare `mechanismChecks` (omitted manifests behave unchanged).
An exercised check establishes **experimental relevance only** — never correctness, performance, or
formal qualification — and never alters formal acceptance gates or statistical stopping rules:

```json
{
  "mechanismChecks": [
    {
      "id": "incremental-repair-applied",
      "observation": "repair.sources-repaired",
      "minCount": 1,
      "mode": "deterministic",
      "totalObservation": "repair.sources-evaluated",
      "disjointObservations": ["repair.sources-declined"],
      "exhaustiveDisjoint": true
    }
  ]
}
```

Validate before running (`node tools/qualification/preflight.mjs --manifest=<manifest.json>`) and
evaluate after a diagnostic run (`--observations=<counters.json|checkpoint.json.gz> [--json]`).

**Observation container contract:**
- **Checkpoint envelope:** a plain object carrying the reserved `mechanismCounters` property (e.g.,
  QEI `createRun()` checkpoints `{ row, mechanismCounters }`). `extractMechanismCounters()` and the
  CLI always unwrap `mechanismCounters` unconditionally and ignore outer properties, so outer fields
  can never satisfy declared checks; non-plain `mechanismCounters` values (`0`, arrays, etc.) fail
  closed as `invalid-evidence` and `null`/`undefined` as `missing-evidence`.
- **Flat counter map:** a plain ordinary or `Object.create(null)` object without `mechanismCounters`
  and without nested object/container properties, mapping declared counter names to non-negative safe
  integers. Typed arrays, `Date`, `Map`, `Set`, and custom prototypes fail closed as
  `invalid-evidence`. Individual `mechanismChecks` entries reject unknown fields (catching typos such
  as `totalObservations` or `prerequisiteObservation`), while unrelated top-level manifest fields
  remain compatible.

**CLI exit status and probabilistic `continue-exposure` semantics:**

| `preflight.mjs` exit | `valid` | `mechanismExercise.status` | `exploratoryAction` | Runner action |
| ---: | --- | --- | --- | --- |
| `0` | `true` | `exercised` or `not-declared` | `proceed` / `no-checks-declared` | Proceed (relevance established; not qualification) |
| `1` | `true` | `unexercised` (`stopExploratory: false`) | `continue-exposure` | Continue probabilistic exposure and re-evaluate cumulative counters |
| `1` | `true` | `unexercised` (`stopExploratory: true`) | `stop-unexercised` / `stop-exposure-exhausted` | Stop; fix trigger/setup or investigate reachability before repeating |
| `1` | `true` | `missing-evidence` / `invalid-evidence` | `stop-missing-evidence` / `stop-invalid-evidence` | Stop immediately; never treat missing/invalid evidence as continuable or success |
| `1` | `false` | any | any | Stop immediately; fix manifest declaration errors before running |
| `2` | — | — | — | CLI usage error (missing/malformed flags) |

An unexercised probabilistic check still exits `1` so shell callers never mistake incomplete exposure
for an exercised run. Exploratory campaign runners pass `--json` and gate continuation explicitly on
both `valid === true` and `stopExploratory === false`:

```js
// Inside an exploratory loop after writing cumulative counters to `obsPath`:
const { exitCode, payload } = runPreflightJson(manifestPath, obsPath);
if (!payload.valid) throw new Error(`invalid manifest: ${payload.errors.join('; ')}`);
const mech = payload.mechanismExercise;
if (exitCode === 0 && (mech.status === 'exercised' || mech.status === 'not-declared')) {
	// Relevance established (not correctness/qualification); proceed to planned repetitions.
} else if (
	mech.status === 'unexercised' &&
	mech.stopExploratory === false &&
	mech.exploratoryAction === 'continue-exposure'
) {
	// Probabilistic event needs further exposure; run next diagnostic repetition.
} else {
	// Stop on deterministic unexercised, exhausted exposure, missing-evidence, or invalid-evidence.
	throw new Error(`exploratory stop (${mech.status}/${mech.exploratoryAction})`);
}
```
