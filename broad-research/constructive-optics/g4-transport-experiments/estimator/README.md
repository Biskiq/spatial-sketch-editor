# Estimator research (CP2 — consolidated)

What the production solve spends, what it misses, which statistical and spatial seams broke in the first CP2 pass, and
what consolidated estimator is verified for CP3 production adoption. Measured on 2026-12-30 over `acf3d7e9a` on a base
Apple M2 with 16 GB, headless Chromium, WebGPU. Production source was not changed: every variant is a transform of the
served modules in [probe.mjs](./probe.mjs). The consolidated selection and production plan are in the
[ledger](../../../../docs/plans/t2-light-and-form/g4-ledger.md#cp2-estimator-selection).

**Selected (consolidated).** Three strictly pilot-independent improvements layered on top of committed variable plans,
zero-trace gain relighting, and GPU-resident per-replicate hit screening:

1. **Decoupled independent-pilot photon allocation** (`allocate_online.py`): fixes the independent pilot (excluding
   planar-owned photons and adding independent-pilot gather) and allocates forward photon roots using a deterministic
   photon-work budget (`meanWork` / root count, Phase 1 field-noise limit with 4% margin, Phase 2 soft unmet goals),
   with adaptive partition `productionRoots` decoupled from the per-source root cap and per-source frozen smoothing radii.
2. **Independent-pilot per-cell adaptive gather (`IND_BYPLACE`)**: tiny independent smooth-sky chart-flux pilot
   (8 cells/chart × 1 sample, `visit = 99`, disjoint stream) + independent 8-batch per-cell pilot (`usual / 8`, disjoint
   RNG stream, zero pilot draws in production) chooses **one common power-of-two** sample count in `[usual / 8, usual]`
   for all 8 production batches, pins refined/peak cells (`area < 0.005 m²`) to `usual`, keeps sun/moon on local
   relative targets, and runs early at `beginLook` (no `LOOK=late`, no `GOALS` file, zero Hall `light-budget` fallback).
3. **Owen-scrambled Sobol gather (`RQMC=sky,cell`) with exact conditional triangle CDF inversion**: one clean
   power-of-two Sobol net per replicate, cell, and source, fixing the non-equal-triangle spatial bias (`fract(spread.x * count)`).

## Un-cheated mounted results (zero `LOOK=late`, zero `GOALS` cheat)

All timed arms ran alternating A/B pairs without `TABLES=1` (`gt_ship_p1..3, ge_ship` vs `gt_cand_p1..3, ge_cand` on
Gallery; `ht_ship_p1..2, he_ship` vs `ht_cand_p1..2, he_cand` on Hall). All pooled accuracy arms ran `TABLES=1` on
common fixed meshes (`FIXEDMESH=1`) and are scored by exact 15-df pooled variance (within + between runs) on common
frozen targets (`compare.py`: `g_ship_k1,g_ship_k2` vs `gc_v2_k1,gc_v2_k2`; `h_ship_k1,h_ship_k2` vs `hc_v2_k1,hc_v2_k2`).

| Metric | Gallery shipped | Gallery consolidated | Hall shipped | Hall consolidated |
| --- | ---: | ---: | ---: | ---: |
| Cold lit time (paired means; 4 pairs Gallery, 3 Hall) | 27.35 s (26.47–29.07) | **25.93 s** (25.71–26.17, **4/4 faster**) | 52.36 s (50.60–54.40) | **46.78 s** (46.01–47.30, **3/3 faster**) |
| Cold solve total ms / gather-finish ms | 17,554 / 5,748 ms | **16,752 / 3,292 ms** (−42.7% gather) | 32,170 / 12,398 ms | **26,820 / 6,275 ms** (−49.4% gather) |
| Field noise (limit 5%; across all timed + table salts) | 0.83–0.94% | **0.58–0.61%** | 5.50–6.65% (fails) | **3.37–3.78%** (passes every salt) |
| Missed goals (exact 15-df pooled, common target) | 7,165 of 138,432 | **4,372 (−39.0%)** | 14,319 of 275,421 | **13,654 (−4.6%)** |
| Peak goals (`peak:voted-interior`, pooled) | 17 of 63 | 18 (0 gather regressions; +1 rare sky photon) | 63 of 144 | **61 (−3.2%)** |
| Hall `light-budget` CPU fallback | none | **none** | none | **none** |

**Spatial and global agreement (`compare.py`, per-stream base tiles):** Whole light `B/A` is `0.99996` (Gallery) and
`1.00090` (Hall). Gathered sun agrees with `B/A = 0.99992`, `z_mean = −0.000/−0.001`, `z_rms = 0.140/0.121` (`0` slots
`|z| > 5` in Hall, `2` in Gallery — eliminating the `−5.01 SE` plinth bias of the legacy `fract(spread.x * count)` mapping).
Gathered sky and sky-ground agree to `B/A = 0.99976–1.00009` with `z_rms ≈ 1.15`. Forward photon means shift slightly
upward on median (`z_med > 0`) while sums stay `1.000 ± 0.01`, matching rare-light revelation at 4–8× roots (`shift.py`).

**Online allocator determinism (`allocate_online.py`):** Decoupled from gather and using deterministic photon root
budgets (not the scene-dependent GPU-ms cost tables where `sun|gather / forward` varied 7× between Gallery and Hall on
the same M2), the 2-phase allocator chose **100% bit-identical exponents across independent salts `k1` and `k2`**:
Gallery `{'sun': 5, 'sky': 6, 'sky-ground': 6}` (`3.43×` roots, `6,291,456`), Hall `{'sun': 5, 'sky': 6, 'sky-ground': 5}`
(`2.625×` roots, `5,505,024`).

## Edits (`STEPS=cold,relight,move,undo`, `SALT=e1`, un-cheated)

Measured on both Gallery (`ge_ship` vs `ge_cand`) and Hall (`he_ship` vs `he_cand`, first Hall move/undo measurement in CP2),
with Step 2 gain-only relight capping at committed roots (`FIX_RELIGHT=1`):

| Step | Gallery shipped | Gallery consolidated | Hall shipped | Hall consolidated |
| --- | ---: | ---: | ---: | ---: |
| `cold` (lit / solve ms) | 26.86 s / 17,560 ms | **26.17 s** / 16,693 ms | 50.60 s / 30,705 ms | **47.04 s** / 26,848 ms |
| `relight` (dimmed lamp; roots traced) | 2.72 s (0 roots) | **2.56 s (0 roots)** | 8.01 s (0 roots) | **7.62 s (0 roots)** |
| `move` (lit / gather / photons ms) | 17.53 s (2,451 / 2,479) | 18.43 s (1,741 / 5,250; **+0.90 s**) | 35.70 s (7,137 / 4,270) | **32.70 s** (3,325 / 7,442; **−3.00 s**) |
| `undo` (lit / solve ms; `relight-reused`) | 4.06 s / 1,709 ms | 4.18 s / 1,791 ms | 13.32 s / 6,544 ms | 14.37 s / **6,339 ms** |

Fixing relight eliminates CP2's 11.6 s / 262,144-root regression in both Worlds. In Hall, adaptive gather saves 3.8 s on
`move`, more than paying for retracing photons above the 65,536-root repair ceiling (−3.0 s net). In Gallery, the net
`move` delta drops from CP2's +2.5 s to +0.90 s; CP3 retains the first-65,536-root repair milestone mitigation if Gallery
`move` exceeds shipped at acceptance.

## Seams audited and corrected from the first CP2 pass

1. **False-pass gate (`< 5%` on all pooled misses, no target/rule change) was mathematically impossible (`audit_seams.py`).**
   For $R = 8$ (`df = 7`), even an infinite-hit Gaussian at `1.05 T` false-passes `SE <= T` 50.0% of the time (`32.3%` at
   `1.20 T`, `12.5%` at `1.50 T`). Mounted 23-df pooled runs show 12.5% of Gallery pooled misses (977) and 9.6% of Hall
   pooled misses (1,563) lie in `1.0 < SE_pool/T <= 1.5` (irreducible $\chi^2_7$ boundary noise), while 9.9% Gallery
   (779) and 15.8% Hall (2,581) are true sparse/heavy-tail collapses (`SE_pool > 2 T` or zero photon variance). Moreover,
   `Ws6ScoredRoots` is currently populated only on the CPU fallback, never on GPU-resident photons. Step 3 now adds
   GPU-resident per-replicate hit screening (closing CP1 carry-forward #1 too) and targets severe/sparse false-passes
   (or an explicit $\chi^2_7$ UCB `1.797 * SE <= T` for boundary certification).
2. **Production-prefix allocation violated pilot independence and showed −6.7% to −10.1% selection bias (`audit_seams.py`).**
   `prefix_bias.py` tested `median(rel)` over IID goals; under correlated heavy-tailed GGX glints driving field noise,
   prefix reuse biases estimates low and degrades $t_7$ coverage, while an independent pilot is unbiased (`−0.4% ± 0.57%`)
   and costs only ~0.15–0.23 s on GPU (`pilot-sums.ts` already runs on GPU and repairs locally). Replaced with fixing the
   independent pilot.
3. **Half-split `BYPLACE` induced positive cross-half correlation, broke Sobol nets, regressed a peak, and needed `GOALS` cheating (`audit_seams.py`).**
   Proven: $\operatorname{Cov}(\bar{A}_{\text{fin}}, \bar{B}_{\text{fin}}) \ge 0$ (`corr = +0.24`, `RMS(SE)/TrueSD = 0.88`,
   $t_7$ coverage `88.3% → 72.4%`, and `55.9%` on sparser shadow edges). It also split `2 + 14` draws across separate
   scrambles, regressed Gallery peak `40:6:9:c2` `sky|gather` SE `1.63 → 8.23` (failing `T = 6.79`), and triggered Hall's
   +30 s `light-budget` fallback without a cheated `GOALS` file. Replaced with `IND_BYPLACE`.
4. **Non-equal-triangle `RQMC` spatial bias (`fract(spread.x * count)`).**
   Biased clipped/sliver cells on `plinth-glass-block` by `−5.01 SE` while keeping room-wide sum `0.9996` (showing why
   `compare.py` must check per-stream base tiles, not only sums). Fixed with exact conditional triangle CDF inversion.
5. **Silent mesh over-splitting when raising `BUDGET.rootsPerReplicate`.**
   Passing `262,144` per replicate multiplied `ws6AdaptivePartitionSteps`'s `productionRoots` by 8×, splitting 54 extra
   cells and adding 6 extra peak goals (`69` vs `63`). CP3 decouples partition `productionRoots` from the per-source cap.
6. **`compare.py` pooling defects.**
   Fixed to compute exact $(8K - 1)$-df pooled variance (within + between runs), compare on common frozen targets, and
   report per-stream spatial base-tile parity.

## Candidates and mathematical research direction

| Candidate | Result | Verdict |
| --- | --- | --- |
| Independent-pilot decoupled photon allocation (`allocate_online.py`) | Bit-identical plans across independent salts `k1`/`k2`; meets Hall 5% field noise (`3.4–3.8%`) and cuts Gallery pooled misses `−39.0%` with `IND_BYPLACE` + `RQMC`. | **Selected (Step 4).** |
| Independent-pilot per-cell adaptive gather (`IND_BYPLACE`) | Cuts gather wait `−42.7%` Gallery / `−49.4%` Hall with zero `LOOK=late`, zero `GOALS` cheat, zero cross-half correlation, zero peak gather regressions, zero Hall `light-budget`. | **Selected (Step 5).** |
| Owen-scrambled Sobol gather (`RQMC=sky,cell`) with exact triangle CDF | `2.3–2.8×` sun, `1.7×` sky, `1.4–1.5×` ground field-variance reduction; zero spatial bias (`sum B/A = 0.99992`, `z_rms = 0.12–0.14`). | **Selected (Step 6).** |
| Half-split `BYPLACE`, production-prefix allocation, `dominantRootsScale`, uniform 4× photons, raw Sobol photons, naive `join_room` NEE | Proven biased, correlated, slower, or inferior. | **Rejected** (note: VCM/MIS & sorted QMC remain open to advisors). |
| Closed-room low-rank GGX + 0.5 m patch `D1` (`brief_d_room.py`, `patch_d1_ggx.py`) | Unweighted SVD + `p ∝ f` collapses at grazing sun / `r ≤ 0.70` (146.6× worse at `r = 0.40`); cell-by-cell hemisphere fails (`0.9×`). Nonnegative minorant absorbs 58–64% into `D1` with zero blowup; 0.5 m patch `D1` reaches `8.3×` total / `~55×` marginal on 12.5 cm cells at `r = 0.85` (93.8% ray survival on 0.5 m move), capped at `~1×` on 1 m/wall by 64-ray form-factor noise. | **Evidence anchor** for reframed foundational [Brief D](../briefs/d-persistent-world-transport.md). |
| Conservative portal shaft culling (`brief_d_room.py`) | On closed room (8,064 cells, 1 window, 1 box): 11.9% back-facing, **78.4% of front-facing cells certified `V ≡ 1` (zero visibility rays)**, 21.6% in blocker shaft. | **Evidence anchor** for focused [Brief E](../briefs/e-certified-portal-and-visibility-transport.md). |

**Why two advisor commissions (both independent of CP3 engineering progression):**
`bound.py` proves no single transport class can reach 100× alone: gather takes 77–82% of GPU time and 32–50% of misses,
`open1` drives ~80% of photon field noise, and `pane1` frosted sheets drive 4,012 Gallery / 9,213 Hall misses.
- **[Brief D (broad foundational)](../briefs/d-persistent-world-transport.md)** works backward from 100× with complete
  intellectual freedom over established and novel methods (hierarchical/wavelet/$\mathcal{H}$-matrix radiosity, VCM/UPS
  with MIS, world-space path guiding & unbiased RIS/ReSTIR, control-variate radiance fields, frosted-sheet secondary
  emitters), treating low-rank GGX and shaft culling as empirical evidence rather than prescriptions.
- **[Brief E (focused mathematical)](../briefs/e-certified-portal-and-visibility-transport.md)** directly attacks the
  77–82% GPU time + 32–50% missed-goal floor + `pane1` frosted-sheet bottleneck via visibility structure, zero-ray
  portal quadrature, penumbra estimation, and frosted-sheet transport.

## Files

| Question | File |
| --- | --- |
| Mounted probe harness (`FIXEDMESH`, `IND_BYPLACE`, `FIX_RELIGHT`, fixed `RQMC`, legacy controls) | [probe.mjs](./probe.mjs), [runs.sh](./runs.sh) |
| Recorded runs (historical CP2 + 22 consolidated un-cheated runs & edit journeys) | [runs.json](./runs.json) |
| Exact $(8K-1)$-df pooled comparison + per-stream spatial parity; unseen misses; rare-light shift | [compare.py](./compare.py), [unseen.py](./unseen.py), [shift.py](./shift.py) |
| Reproducible statistical seam audits ($\chi^2_7$ false-pass, correlated prefix bias, half-split correlation) | [audit_seams.py](./audit_seams.py), [prefix_bias.py](./prefix_bias.py) |
| Decoupled hardware-independent online photon allocator; historical GPU-ms allocators | [allocate_online.py](./allocate_online.py), [allocate.py](./allocate.py), [allocate_cells.py](./allocate_cells.py) |
| Plan commitment contract check (800 sound plans pass, 10 damages refused) | [plan-contract.mjs](./plan-contract.mjs) |
| Closed-room falsification & discovery benchmarks (low-rank GGX, patch `D1`, minorant, portal shaft culling) | [brief_d_room.py](./brief_d_room.py), [patch_d1_ggx.py](./patch_d1_ggx.py), [lobe_rank.py](./lobe_rank.py), [join_room.py](./join_room.py) |
| Noise decomposition, timings, passes | [read.py](./read.py), [ways.py](./ways.py), [bound.py](./bound.py), [times.py](./times.py), [passes.py](./passes.py) |

## Reproduce

From the repository root, with dependencies installed. Never run two WebGPU jobs concurrently.

```sh
E=broad-research/constructive-optics/g4-transport-experiments/estimator
# Fast statistical, contract, and closed-room checks (< 30 s, CPU only):
node $E/plan-contract.mjs
python3 $E/audit_seams.py
python3 $E/brief_d_room.py
python3 $E/patch_d1_ggx.py

# Mounted un-cheated paired timings + pooled accuracy (WebGPU):
export OUT=/tmp/g4-estimator-cp2; mkdir -p $OUT
G_CAND='FIXEDMESH=1 IND_BYPLACE=1 FIX_RELIGHT=1 RQMC=sky,cell EXPONENTS='\''{"sun":5,"sky":6,"sky-ground":6,"*":3}'\'' BUDGET='\''{"rootsPerReplicate":262144}'\'''
H_CAND='FIXEDMESH=1 IND_BYPLACE=1 FIX_RELIGHT=1 RQMC=sky,cell EXPONENTS='\''{"sun":5,"sky":6,"sky-ground":5,"*":3}'\'' BUDGET='\''{"rootsPerReplicate":262144}'\'''
cat > $OUT/queue <<Q
g_ship_k1 gallery TABLES=1 SALT=k1
g_ship_k2 gallery TABLES=1 SALT=k2
gc_v2_k1 gallery TABLES=1 SALT=k1 $G_CAND
gc_v2_k2 gallery TABLES=1 SALT=k2 $G_CAND
gt_ship_p1 gallery SALT=p1
gt_cand_p1 gallery SALT=p1 $G_CAND
ht_ship_p1 hall SALT=p1
ht_cand_p1 hall SALT=p1 $H_CAND
ge_cand gallery SALT=e1 STEPS=cold,relight,move,undo $G_CAND
he_cand hall SALT=e1 STEPS=cold,relight,move,undo $H_CAND
Q
$E/runs.sh $OUT/queue
python3 $E/compare.py $OUT g_ship_k1,g_ship_k2 gc_v2_k1,gc_v2_k2
python3 $E/allocate_online.py $OUT g_ship_k1 g_ship_k2 1.0,2.0,3.43
```

**Explicit limitations.** All mounted timings are from one base Apple M2 (16 GB) and use 2 salts for `TABLES=1` pooled
comparisons and 3–4 alternating pairs for cold timings; formal CP3 acceptance requires 8 paired salts on both Worlds
plus independent physical references. Raw `slots.bin` tables (~120 MB/run) are not checked into git.
