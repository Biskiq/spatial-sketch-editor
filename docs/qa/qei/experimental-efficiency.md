# G4 Experimental Efficiency & Qualification Infrastructure

Evidence-grounded cost audit, implemented efficiency infrastructure, reuse boundaries,
mathematical research findings, concurrent-agent hardware protocol, and checkpoint playbook
for the G4 recovery programme (CP05–CP17).

This document complements — and never replaces or weakens — the governing contracts in
[g4-synthesis.md](../../plans/t2-light-and-form/g4-synthesis.md),
[g4-roadmap.md](../../plans/t2-light-and-form/g4-roadmap.md),
[ws6-statistics.md](../../plans/t2-light-and-form/ws6-statistics.md), and
[QEI](./README.md).

## 1. Measured cost audit (Workstream 1)

All costs below are measured from retained repository artifacts on the floor 16 GB Apple M2
(8 cores), except where explicitly marked **projected**.

### Historical cumulative compute

| Workload | Basis | Measured volume | Principal avoidable waste |
| --- | --- | ---: | --- |
| Mounted qualification (`g4-stage-6b-mounted`) | Measured (112 QEI manifests) | **1,083.2 min** (18.05 h) | **271.5 min** contended host downgrades (30 runs); **149.5 min** dirty-HEAD diagnostic runs (23); **92.4 min** aborted runs (14); **77.0 min** mid-run source edits invalidating runs (6); **54.8 min** killed/incomplete runs (18). Top 5 phases (`post-g4-settle`, `matte-receiver`, `matte-court`, `caustic-terminal-preview`, `caustic-terminal-stage`) consume 805.5 min (74.4%). |
| GPU view parity (`g4-stage-6b-gpu-parity`) | Measured (51 QEI result logs, 33 refs) | **155.1 min** (2.59 h) | **107.3 min** (69.2%) regenerating 33 CPU references (median 178.1 s each); **30.7 min** (19.8% total, **38% of cached-ref runs**) rebuilding unchanged `problem.ts` + `still-life.ts` on every run (median 35.3 s/run). |
| Recovery CP3 mounted study (`cp3-runs.json`) | Measured (124 runs) | **~109 min** (96.4 min lit + ~12.4 min boot) | 8-salt paired campaigns continued past pair 3 despite a +5.07 / +5.19 s regression already exceeding 15σ at pair 2; peak-SE regressions discovered after full pooled captures. |
| CP05 independent physical references (PR #648) | Measured (`score.sh`, PR #648 record) | **~90–140 min** formal campaign + multiple **~45 min** dev runs | Inert negative control (`no-next-side-exit` impossible at IOR 1.5); underpowered Holm control (`direct-twice` at `sill`, 12% direct share, $m=168$); RGB-tint bug and missing flat-mirror throw found after room-scale runs; uniform budgets left 244/328 canonical pairs `open`; linear $O(N)$ ray loops in `forward.cpp`/`reverse.cpp`. |

### Dominant waste mechanisms

1. **Late defect discovery on expensive room/mounted runs:** Defects catchable in <1 s by analytical
   or single-block witnesses (inert side-exit control, RGB tint multiplication, missing flat-mirror
   throw, heavy-tail arrival heuristic, underpowered Holm control) consumed 45-minute full-strength runs.
2. **Unchecked preflight & host contention:** Launching mounted WebGPU runs while `load1 > 4`,
   sources are uncommitted, `.svelte-kit` is missing, or another agent edits files mid-run wasted
   over 450+ minutes across 112 mounted runs.
3. **Uncached immutable preparation:** `gpu-parity/parity.mjs` and `gpu-photons/photons.mjs`
   re-executed `vite-node problem.ts` / `still-life.ts` on every invocation (35.3 s median per parity run)
   even when inputs were unchanged.
4. **Uniform sampling & full-horizon execution on failing candidates:** Uniform budgets over-sample
   easy sensors while leaving noisy sensors `open`; full 8-pair mounted studies ran to completion on
   candidates that were demonstrably slower after 3 pairs.
5. **Coarse invalidation of numerical evidence:** Changing a statistical reader, reporting script, or
   single unrelated operator forced wholesale re-simulation when sufficient statistics were unchanged.

## 2. Verification and experimental economics

| Optimization | Previous cost | Mechanism | Measured saving (representative) | Setup / storage / maintenance | Evidence preserved vs invalidated | Correctness comparison & negative control | Applicability & limits |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **QEI dry-run planner & preflight** (`preflight.mjs`, `mounted.mjs --plan/--preflight`) | 2–30 min wasted before hitting dirty/contended/stale/missing-kit failures | Pre-launch fingerprint diff, historical phase cost projection, blocker check, lazy Vite/Playwright import | **479 ms** dry-run over 112 historical runs (prevents 100% of preflight-catchable wasted launches; projected 20–35% mounted savings) | Zero storage; ~320 LOC pure Node | Preserves all `QEI_SEMANTICS=1` runs; never skips `retained-fail` | Tested on synthetic repo (`efficiency.test.mjs`); negative control: `retained-fail` cannot be skipped by `--missing`, dirty source fails preflight | Mounted & numerical QEI runners; cost projection requires ≥1 historical run |
| **Mechanism & part selection** (`--mechanism`, `parity --only`, `photons ONLY=a,b`) | 27.6 min median `integrated` mounted run; 97.5 s full cached parity | Maps optical mechanisms to exact witness closures while preserving `canonical` context | `ws1` lane **2.8 min** vs `integrated` **27.6 min** (**−90%**); `relight,preview` **10.9 min** (**−60%**) | Zero storage; declarative map | Preserves full canonical history for canonical witnesses | Negative control: unknown mechanism throws fail-closed; partial parity tagged `partial: true` | Development & focused regression only; formal adoption still runs `integrated` |
| **Content-addressed problem artifact cache** (`cachedArtifact` in `qei.mjs`, wired in `parity.mjs` & `photons.mjs`) | **35.3 s** median `problem.ts` + `still-life.ts` rebuild on every parity run | Multi-file JSON+binary SHA-256 verified cache keyed by `generatorOf()` + sampling + platform | **9.7 ms** cache verification for 10 MiB bundle vs **35.3 s** rebuild (**~3,600×** on problem phase; **−36% to −39%** on cached parity run) | ~10–30 MiB/key under `<git-common-dir>/qei/` | Invalidates on any transitive generator file, lockfile, sampling, or provenance change | Negative controls (`efficiency.test.mjs`): byte corruption regenerates cleanly; `normalization` / `support` drift misses cache | All frozen problem/fixture builders (`parity`, `photons`, CP06–17) |
| **Numerical sufficient-statistic store & replay** (`evidence-store.mjs`) | 90–140 min re-simulation after reader/judge or isolated operator edits | Content-addressed per-replicate sufficient stats (`sum`, `positiveRoots`, `maxAbsRoot`, `absMass`) + 8-class compatibility matrix | **7.0 ms** full SHA-256 verification + replay of 328 strata × 8 replicates (**>99.99%** saved on reader/judge changes) | ~100–500 KB/campaign | Reader/stats replay reuses 100%; isolated operator invalidates only dependent strata; sampling/RNG/support/ownership/platform fail closed | Negative controls (`efficiency.test.mjs`): 8 subtle provenance mutations all refused; inconsistent `|sum| > absMass` refused | CP05–17 numerical campaigns; never weakens mounted coarse invalidation |
| **10 independent FP64 witnesses** (`tools/qualification/witnesses/`) | 45 min room-scale campaign per defect cycle | Closed-form, exact quadrature, 2D/3D dielectric ray-splitter, exact Gaussian elimination exchange, repair & statistical witnesses | **455 ms** total for all 10 witnesses (**~5,900×** faster first falsifier) | ~480 LOC pure Node, zero deps | Complementary pre-screen; does not replace room-scale references or mounted QA | Every witness (`W01–W10`) embeds explicit defective negative controls verified in `witnesses.test.mjs` | CP05–17 unit & pre-campaign falsification; does not cover full-room geometry interactions |
| **Preflight power & control-discriminability check** (`stats.mjs`, `validateExperimentManifest`) | 45 min campaigns discovering inert or underpowered Holm controls | Exact Student-$t$, $\chi^2$, Holm critical values, systematic-floor infeasibility, seed-collision checks | **<1 ms** pre-run check (catches CP05 `no-next-side-exit` inertness & `sill` $m=168$ underpowering before launch) | ~310 LOC pure Node | Refuses hard-infeasible manifests; advisory-only on noisy pilots | Negative controls (`efficiency.test.mjs`): catches `effectSize=0`, `systematicFloor >= tolerance`, seed collision, underpowered Holm | All numerical & statistical experiments CP05–17 |
| **Concurrent-agent resource coordinator** (`coord.mjs`) | 271.5 min contended mounted runs + silent multi-agent CPU/GPU collisions | Mutual exclusion between `gpu-timing` (synced with QEI lock) and core-budgeted `cpu-heavy` pool | Prevents 100% of coordinated cross-agent timing contamination; **<20 ms** preflight check | Small JSON lock files in `<git-common-dir>/qei/locks/` | No evidence mutation; auto-reaps dead PIDs | Negative controls (`efficiency.test.mjs`): `gpu-timing` refuses active `cpu-heavy` & vice versa; core oversubscription refused | Cooperative across all agents running via QEI runners or `coord.mjs run` |

**Cumulative programme impact (projected for CP06–17):** Combining immediate preflight/cache/selection
improvements (measured 36–90% savings on iterative runs) with independent witness pre-screening
(eliminating repeated 45-min defect cycles) and sufficient-statistic replay credibly targets the
programme's 30–50% cumulative compute reduction objective without omitting a single mandatory gate.

## 3. Evidence reuse and 8-class invalidation matrix (Workstream 4)

Implemented in [evidence-store.mjs](../../../tools/qualification/evidence-store.mjs) (`CHANGE_CLASS_POLICY`):

| Change class | Numerical sufficient-statistic reuse | Mounted QEI reuse | Fail-closed rule |
| --- | --- | --- | --- |
| 1. Reader / reporting | **Reuse 100%** (replay in ms) | **Reuse 100%** (`witnesses.mjs` excluded from fingerprint) | Reader version logged separately; content SHA-256 verified on read. |
| 2. Statistical analysis / judge | **Reuse 100%** (replay in ms) | **Reuse 100%** (checkpoint re-evaluated) | Insufficient/malformed statistics rejected (`absMass`, replicate count). |
| 3. Simulator core | **Invalidate** all outputs of changed simulator | **Invalidate** all mounted witnesses | Independent references from *other* simulators remain reusable. |
| 4. Isolated physical operator | **Component-level**: invalidate only dependent strata | **Invalidate** all mounted witnesses (coarse by policy) | Undeclared or missing component digest fails closed to full invalidation. |
| 5. Fixture / geometry / material | **Component-level** for declared fixture/stratum deps | **Invalidate** all mounted witnesses | Any sensor/material/contact change invalidates dependent strata. |
| 6. Sampling / allocation / RNG | **Invalidate** (never reuse) | **Invalidate** | Any drift in `support`, `normalization`, `ownership`, `rngNamespace`, `proposalVersion`, or `budget` is strictly refused. |
| 7. Production implementation | **Invalidate** candidate; **preserve** independent references | **Invalidate** all mounted witnesses | Reference generator must share zero production code (`generatorOf` check). |
| 8. Hardware / compiler | **Invalidate** timing; numerical fails closed on `platform` mismatch | **Invalidate** (`hostIdentity` fingerprint) | Cross-platform numeric reuse requires explicit equivalence verification. |

## 4. Reusable mathematical and physical witnesses (Workstream 5)

Run all 10 witnesses in <0.5 s via `node tools/qualification/witnesses/run.mjs` (or `--only=W04,W05`):

| Witness | Mechanism verified (independent FP64 oracle) | Embedded negative controls | Target checkpoints |
| --- | --- | --- | --- |
| `W01.direct-integration` | Exact Lambert contour integral for tilted area rectangle + point inverse-square cosine | CP05 `direct-twice` (2×), omitted receiver cosine | CP05, CP12, CP13 |
| `W02.aperture-visibility` | Exact matched-line 2-opening throughput & behind-blocker sliver | Factored marginal visibility (>15% correlation error), CP05 `hide-sliver` | CP05, CP12, CP13 |
| `W03.fresnel-panes` | Exact unpolarized Fresnel (Brewster, TIR) + infinite slab internal-order geometric series | Grazing 1-order truncation (>30% error), omitted Beer absorption | CP05, CP14, CP17 |
| `W04.spectral-weighting` | Spectral-first integration vs post-projection RGB multiplication + negative dual lobe | CP05 RGB-tint multiplication bug (92.7% error on complementary spectrum), clamped negative lobe | CP05, CP14, CP17 |
| `W05.glass-block-exits` | Deterministic 2D/3D dielectric rectangular block internal-reflection flux ledger | Confirms IOR 1.5 normal/TIR inertness (`no-next-side-exit`) vs oblique side-exit flux conservation failure | CP05, CP14 |
| `W06.grazing-and-contact` | Glued dielectric-to-plinth interface ($n_1 \to n_2$) vs air film ($n_1 \to 1 \to n_2$) + grazing stability | Reproduces CP05 air-film TIR contact common-mode error ($R=0 \to R=1$) | CP05, CP14, CP17 |
| `W07.rare-histories` | WS6 32-root & 1% max-root sparse screen, per-root grouping, empirical-Bernstein radius | v1 arrival-count heuristic blind to 88.7% single-path spike; ungrouped branching zero-variance trap | CP05, CP07, CP16 |
| `W08.analytical-exchange` | Exact FP64 Gaussian elimination of $(I-K)B=b$, reciprocity, weighted residual bound, adjoint $z=(I-K)^{-T}c$ | CP05 pane-termination return loss (>25% returned flux drop) | CP05, CP08, CP11, CP17 |
| `W09.repair-closure` | Exact dirty-set dependency closure including empty/miss spans | Omitting miss spans leaves stale light after occluder insertion | CP10, CP11, CP17 |
| `W10.statistical-populations` | Fixed vs unadjusted 5-look peeking Type-I error; signed cancellation mass ratio | Unadjusted peeking inflates Type-I >11%; signed cancellation ratio >500× | CP05, CP07, CP15, CP16 |

## 5. Statistical experimentation investigation (Workstream 6)

Reproducible single-threaded study: `node tools/qualification/stats-research/study.mjs` (518 ms,
tested by `study.test.mjs`).

### Measured simulation results

| Experiment | Method | Key metric | Verdict |
| --- | --- | --- | --- |
| **Sequential 5 doubling looks** ($N \in \{8,16,32,64,128\}$) | `fixed-128` | $H_0$ Type-I `5.20%`, small-effect ($\mu=0.25$) power `80.44%`, large-defect ($\mu=1$) saving `0%` | Baseline |
| | `naive-peek` | $H_0$ Type-I **`16.68%`** (3.2× inflation!) | **REJECTED** (invalid) |
| | `bonferroni-5` ($\alpha/5$) | $H_0$ Type-I `3.60%`, small-effect power `63.56%`, large-defect saving **`87.6%`** | Valid; matches WS6 reference doubling |
| | `obf-spending` | $H_0$ Type-I `5.68%`, small-effect power **`79.76%`** (99.2% of fixed), large-defect saving **`82.8%`** | **Proposed for review** (best sequential trade-off) |
| | `always-valid-cs` (normal mixture) | $H_0$ Type-I `2.68%`, small-effect power **`39.12%`**, large-defect saving `88.0%` | **REJECTED for narrow equivalence** (severe width penalty); useful only for open-ended defect monitoring |
| **Paired non-binding futility** (8 pairs, check at pair 3) | Stop only if upper 95% bound on saving $< 0$ | $H_0$ Type-I `5.27%` (vs `5.27%` fixed), true-win power `99.97%` (zero loss), CP3-B (−5 s) saving **`62.5%`**, moderate regression (−1.5 s) saving **`32.9%`** | **Safe now** for dev screening; **proposed for review** for formal C3/CP06–17 adoption |
| **Disjoint-pilot Neyman allocation** (32 heterogeneous sensors, 10% pilot + 90% alloc) | Floor-protected Neyman vs uniform | Resolved sensors ($H_{95}<1\%$): **`96.0%`** vs `87.4%` (**−68.5%** unresolved); worst half-width **`1.58×` smaller** (2.50× uniform budget equivalent) | **Safe now** for independent reference allocation (strictly disjoint pilot RNG!) |
| **Common Random Numbers (CRN)** | Paired same-seed A/B arms | Empirical variance reduction: `2.0×` ($\rho=0.5$), `5.1×` ($\rho=0.8$), **`19.8×`** ($\rho=0.95$), **`110×`** ($\rho=0.99$) | **Safe now** for A/B & repair-vs-fresh; **FORBIDDEN** between candidate and independent reference |
| **Adversarial: 0.3% rare spike** ($B=100, N=100$, tol $0.10$) | Naive $t$-interval vs WS6 empirical-Bernstein | Naive $t$ false-pass **`76.67%`** (zero hits); empirical-Bernstein false-pass **`0.00%`** | Proves no sequential rule may certify `agrees` without support/bounded-mass proof |
| **Adversarial: Shared-batch correlation** ($m=40$ sensors, $\rho=0.7$) | 90% empirical holdout coverage gate | Unbiased false-fail rate: `5.00%` (independent) → **`12.27%`** ($\rho=0.7$, **2.45× higher**) | **Flagged for review** on CP05-style empirical holdout coverage rules |

### Explicit adoption & review boundaries

- **Immediate safe use (no contract change):** preflight sample-budget sizing, control-discriminability
  checks, systematic-floor infeasibility screening, disjoint-pilot Neyman allocation for offline
  independent references, CRN between paired development/ablation arms, and non-binding futility stopping
  during *exploratory* development runs.
- **Requires independent mathematical review and owner approval before formal adoption:**
  1. Adding a predeclared non-binding futility interim check (e.g. at pair 3 of 8) to formal paired
     mounted adoption campaigns (saves 33–62% on failing candidates with zero Type-I inflation).
  2. Adopting O'Brien–Fleming alpha spending in place of equal Bonferroni-over-looks for progressive
     reference doubling (preserves ~99% fixed-horizon power while keeping 83% early-rejection savings).
  3. Re-evaluating empirical holdout coverage thresholds (`>= 90%` of lit pairs) under shared-batch
     inter-sensor correlation (or using block-bootstrap / per-batch coverage diagnostics).

## 6. Concurrent-agent hardware coordination protocol (Workstream 7)

All agents sharing a qualification workstation (especially the 16 GB Apple M2 floor tier) follow
this lightweight file-based lease protocol in `<git-common-dir>/qei/locks/`:

1. **Two mutually exclusive workload classes:**
   - `gpu-timing`: exclusive WebGPU timing, mounted Stage/Preview (`mounted.mjs`), `gpu-parity`,
     `gpu-photons`, `live-timeline`, `probe.mjs`. Synchronized with QEI's `heavy-qualification.lock`.
     **Refuses to start** if another `gpu-timing` lease or any `cpu-heavy` lease is active.
   - `cpu-heavy`: core-budgeted numerical compute (CP05 C++ references, Vitest heavy, CPU reference
     generation). Shares up to `max(1, cores - 1)` cores across concurrent agents, but **refuses to
     start** while an exclusive `gpu-timing` lease is active.
2. **Commands:**
   ```sh
   node tools/qualification/coord.mjs status
   node tools/qualification/coord.mjs preflight --class=gpu-timing
   node tools/qualification/coord.mjs run --class=cpu-heavy --cores=4 --owner=cp05 --label="gallery" -- <command>
   ```
3. **Multi-machine numerical offload:** Independent FP64 numerical references (CP05/CP12–17) may run
   on separate CPU machines provided the full provenance (`platform`, `simulatorDigest`, seeds,
   manifests) is recorded and identical-seed cross-checks verify reproducibility. Floor-tier
   mounted/responsiveness qualification (`acceptance` tier) remains strictly on the physical 16 GB M2.

## 7. Reference and harness performance profile (Workstream 8)

### Implemented low-risk harness improvements

- **Frozen problem caching (`cachedArtifact`):** Eliminated 35.3 s median `problem.ts`/`still-life.ts`
  rebuilds per cached `gpu-parity` run (and equivalent `problem.ts` rebuilds per iterative
  `gpu-photons` run) with strict SHA-256 verification.
- **Lazy Playwright/Vite loading in `mounted.mjs`:** Dry-run `--plan`, `--preflight`, and `--list`
  now complete in **<0.5 s** without importing Playwright or Vite, even in fresh worktrees.
- **Multi-part `ONLY=a,b` in `gpu-photons/photons.mjs` and `--only=a,b` in `gpu-parity/parity.mjs`:**
  Consolidates multiple targeted checks into one browser startup/teardown cycle instead of booting
  Chromium repeatedly.

### Read-only structural profile of CP05 (`forward.cpp` / `reverse.cpp`, non-blocking)

Inspected read-only from PR #648 without touching the active CP05 checkout or running competing CPU
benchmarks while CP05 qualifies:

- **Observation 1 (Ray traversal):** Both `forward.cpp::trace()` and `reverse.cpp::meet()` scan all
  boxes/faces linearly into a scratch array and then perform a second loop to find the minimum `t`,
  without a spatial hierarchy (BVH/grid) or early bounding-box rejection.
  - *Recommendation (post-CP05 / CP06+ references, deferred until independently verified):* Single-pass
    running-min + lightweight static BVH over boxes/faces, verified bit-for-bit against `audit.py` on
    50,000+ rays before adoption. Never alters reference physics or RNG consumption order.
- **Observation 2 (Control budget decomposition in `controls.py`):** For `direct-twice` at `sill`,
  forward defect runs are judged against untouched reverse (`var_F + var_R`), so increasing forward
  photons alone cannot reduce combined SE below `sqrt(var_R)`. Checking `var_F` vs `var_R` from the
  pilot before re-running prevents wasted full-room forward runs.
- **Observation 3 (Genuine correctness note for CP05 review):** In `judge.py`, the 90% empirical
  holdout coverage check (`10 * covered < 9 * lit`) treats correlated room sensors sharing the same
  8 forward/reverse batches as independent; our `studyAdversarial` check shows this raises unbiased
  false-failure probability ~2.45× (5.0% → 12.3% at $\rho=0.7$). Keep the current CP05 rule frozen
  for active CP05 qualification, and evaluate block-level coverage diagnostics for CP06–17.

## 8. Checkpoint-specific adoption playbook (CP05–CP17)

| Checkpoints | Primary cost drivers | Recommended efficiency workflow |
| --- | --- | --- |
| **CP05** (active, non-blocking) | 90–140 min C++ campaigns; open pairs; control sensitivity | Do not disturb active qualification. For post-CP05 extensions: run `W01–W08` (<0.5 s) before C++ edits; use `assessControlDiscriminability()` before control runs; store sufficient stats in `evidence-store.mjs` for ms judge replays; apply disjoint-pilot Neyman allocation to resolve targeted `open` pairs. |
| **CP06, CP08, CP09** (A3: interactive resident delivery) | Mounted Stage/Preview & `gpu-photons` resident/D1/display cycles | Run `W08` (exchange) + `ONLY=certify,balance,retain,resident,display` in one `photons.mjs` browser session (problem cache enabled); use `mounted.mjs --mechanism=preview,epoch,interaction --plan` before mounting; wrap heavy CPU tests with `coord.mjs`. |
| **CP10–CP11** (A4: repair & semantic demand) | Multi-step edit/Undo mounted timelines; 4/100-gallery scaling runs | Run `W09` (repair closure) + `ONLY=repair,resident-repair,gather-repair` (`photons.mjs`); use CRN paired fresh-vs-repaired arms; apply 3-pair exploratory futility screens before 8-pair mounted confirmation. |
| **CP12–CP14** (A5: constructive optical transport) | Certified domains, aperture integrals, pane & glass-solid sweeps | Run `W01–W06` (<10 ms!) before every operator change; use `evidence-store.mjs` component-level invalidation so pane edits don't invalidate unaffected solid/direct strata; verify `gpu-parity --only=window-life,still-life` with cached problems. |
| **CP15–CP16** (A6: residuals & allocation) | Variance decomposition, pilot/allocation bias, randomized QMC | Run `W07`, `W10`, and `audit_seams.py` (<5 s CPU) to falsify bias/coverage before mounting; use `validateExperimentManifest()` to enforce strict pilot/production seed disjointness. |
| **CP17 & C3 / WS7** (A7: complete coverage & closeout) | Full integrated mounted lane + 200-update calibration + M2 sweeps | Run `mounted.mjs --lane=integrated --preflight` first to eliminate dirty/contended/stale waste; acquire exclusive `gpu-timing` lease via `coord.mjs`; preserve every failed gate cleanly and use `--missing` only for unrun witnesses. |
