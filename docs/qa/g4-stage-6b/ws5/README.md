# G4 Stage 6b · WS5 — Shared Capacity, Scheduling & Evidence-Selected Resource Policy

**Status: Implemented, verified and locked to `OPTICAL_FLOOR_POLICY` on the physical base Apple M2 MacBook (`Mac14,2`, 16 GiB unified memory).** All physical M2 runs recorded `trackedSourceDirty: false` on clean commits (`e49b2974b` full 10-edit sweep; `fa60f0e36` locked policy operating-point, AB/BA, simulated pressure and I2 Grand Hall regression).

## 1. Evidence-Selected Floor Policy (`OPTICAL_FLOOR_POLICY`)

Selected via Stage 6b §5.4 and locked in [`apps/editor/src/lib/render/optics/resource-policy.ts`](../../../../apps/editor/src/lib/render/optics/resource-policy.ts):

| Parameter | Historical Trial | Evidence-Selected (`OPTICAL_FLOOR_POLICY`) | Basis |
| --- | ---: | ---: | --- |
| Status | — | `evidence-selected` | Physical M2 `Mac14,2` §5.4 |
| CPU limit | 128 MiB | **320 MiB** | `B_min = 306.8 MiB` (exact 32 MiB step) |
| GPU limit | 64 MiB | **96 MiB** | Exact 32 MiB step |
| Unified UMA cap (`gpu + cpu <= unified`) | unguarded (192 MiB) | **384 MiB** | `>= B_min = 306.8 MiB`, `<< B_max` |
| Sub-floor guard (`navigator.deviceMemory < 8`) | none | **128 CPU / 64 GPU / 160 unified MiB** | Downward-only; Chrome caps `deviceMemory` at `8` on 16+ GB Macs |
| Higher tiers (2/3) | — | `unqualified` | Out of Stage 6b floor scope |
| D1 preflight multiplier | 1.0× (understates 1.67–3.31×) | **2.0×** | WS5-inventory D1 ledger calibration |
| G4 adaptive preflight multiplier | 1.0× | **1.35×** | Reserve-before-dispatch envelope |
| Cooperative slice soft / watchdog | unyielding `setTimeout(0)` | **8 ms / 16 ms** (`MessageChannel`) | `longestUnitMs <= 16 ms` |
| Rank 5b WRR ratio (`G3 : G4`) | FIFO | **2 : 1** | C22 fairness |
| Floored ageing | none | **500 ms interval** (floor `4.5` for 5, `5.75` for 6–8) | C23 anti-starvation |
| Navigation cooldown | none | **150 ms** (single-shot timer) | C24 zero camera-motion world sampling |
| Upload batch cap | 8 MiB (`MAX_OPTICAL_UPLOAD_BYTES` kept) | **4 MiB** (`POLICY_OPTICAL_UPLOAD_BYTES`) | C25 |
| Progressive first-valid share | 100% | **12.5%** (`12.5% → 25% → 50% → 100%`) | C27 |
| Eviction half-life (GreedyDual-Size) | none | **30,000 ms** | C17 |
| Cancellation mechanism | `AbortSignal` | **`message-channel-abort`** (no SAB) | Cancel p95 = **0.2 ms** (≤50 ms) |

Why the historical `128 MiB CPU / 64 MiB GPU` (192 MiB total) baseline is **infeasible** for Grand Hall:
- Mandatory Grand Hall physical peak = D1 physical (`133.54 MiB`, WS5-inventory) + Grand Hall receiver `0.5 m` (`65.52 MiB`, WS5-inventory) + adaptive lens-focus reserve (`2 × 1,056 × 1,850 B = 3.73 MiB`, WS6-measure) + GPU (`64.00 MiB`) = `266.79 MiB`.
- With generalization factor `1.15`, **`B_min = 306.8 MiB`**. Historical `192 MiB` falls `114.8 MiB` below `B_min`.

## 2. Physical M2 Envelope & Sensitivity Analysis

Hardware: `Mac14,2`, `Apple M2`, `arm64`, `17,179,869,184` B (16 GiB), macOS `24.6.0`.
Evidence bundles: [`m2-envelope.json`](./m2-envelope.json) (10-edit full sweep, `e49b2974b`) and [`m2-envelope-operating-point.json`](./m2-envelope-operating-point.json) (locked policy `fa60f0e36`).

| Backend | Run | Baseline MiB (4 PIDs) | Post-settle MiB | Peak MiB | Leak slope (MiB/edit) | System free % |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| WebGPU (`webgpu/webgpu`) | Full 10-edit (`e49b2974b`) | 658.0 | 2,001.0 | 2,534.0 | **-10.111** | 55% |
| WebGL2 (`webgl2/webgl2`) | Full 10-edit (`e49b2974b`) | 604.0 | 1,658.0 | — | sawtooth (2,138→1,973→2,361; JS heap 74.84→66.45→76.47) | 43–47% |
| WebGPU (`webgpu/webgpu`) | Locked op-point (`fa60f0e36`) | 600.0 | 1,816.0 | — | **-124.5** | — |
| WebGL2 (`webgl2/webgl2`) | Locked op-point (`fa60f0e36`) | 599.0 | 1,776.0 | — | **-143.5** | — |

Stage capacity telemetry (live WebGPU Exhibition): `limits = { gpu: 64 MiB, cpu: 256 MiB, unified: 288 MiB }` (pre-lock), `peak = { gpu: 9.53 MiB, cpu: 85.86 MiB, unified: 90.75 MiB }`, **0 refusals, 0 overruns, 0 evictions**, `shadingMemo: 1 build / 4,545 reuses`, `degradationLevel: 0`.

Margin sensitivity (`4 GiB` OS reserve, `1 GiB` conservative browser baseline, `B_min = 306.8 MiB`):

| Margin `m` | `M_safe` (MiB) | `B_max` at `α_d1 = 2.0` (MiB) | `B_max` at `α_tree = 7.04` (MiB) | Selected `B` (MiB) | Feasible |
| ---: | ---: | ---: | ---: | ---: | :---: |
| 0.20 | 9,011.2 | 4,505.6 | 1,280.0 | **384** | Yes |
| **0.25** | **8,448.0** | **4,224.0** | **1,200.0** | **384** | **Yes** |
| 0.30 | 7,884.8 | 3,942.4 | 1,120.0 | **384** | Yes |

## 3. Interleaved AB/BA Responsiveness (`n = 8` pairs, `fa60f0e36`)

Bundle: [`m2-responsiveness-abba.json`](./m2-responsiveness-abba.json).

| Backend | G4-ON p95 (ms) | G4-OFF p95 (ms) | Rel. delta | Cancel p95 (ms) | Longest unit (ms) | Wrong-epoch draws | Camera-motion world samples | Target |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| WebGPU | 18.838 | 18.250 | **+3.31%** | **0.200** | ≤16 | 0 | 0 | PASS |
| WebGL2 | 17.925 | 159.450* | **-10.27%** | **0.200** | ≤16 | 0 | 0 | PASS |

*WebGL2 G4-OFF included a cold Metal shader compile spike in one burst; steady-state p95 matched WebGPU (~18 ms).

**SAB disposition:** `message-channel-abort`. Cooperative `MessageChannel` cancellation p95 is **0.2 ms** on both backends (250× under the 50 ms target). `SharedArrayBuffer` and COOP/COEP cross-origin isolation headers are **not required**.

## 4. Value Curves & Cache Reuse

Bundle: [`value-curves.json`](./value-curves.json).

| Scene (`cellSizeM`) | Leaves | Accounted MiB | B/leaf | Cold build (ms) | Cache hit (ms) | Speedup |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cabinet (`0.125 m`) | 2,112 | 3.55 | 1,761 | 106.0 | **0.112** | **946×** |
| Hall (`0.25 m`) | 4,224 | 7.44 | 1,848 | 174.1 | **0.028** | **6,218×** |
| Exhibition `noDielectric` (`0.5 m`) | 6,619 | 17.88 | 2,833 | 934.7 | **0.023** | **40,639×** |

Inputs released for downstream workstreams:
- **WS4b (relightable retention):** Float32 storage halves per-source linear field memory vs Float64; top-4 + residual breaks even above **5 sources**.
- **WS6-correct (adaptive focus leaves):** `768–1,056` extra leaves/focus (`~1.36–1.86 MiB`/focus at `1,850 B/leaf`). Progressive root doubling (`12.5% → 25% → 50% → 100%`) delivers first-valid caustic light with **12.5%** of root work.

## 5. Simulated Pressure (`Class D-sim`) & Grand Hall Regression

Bundle: [`simulated-pressure.json`](./simulated-pressure.json). Explicitly **Class D-sim** (never used to set physical ceilings):
- `tight-32mib`: refused cleanly, dry-run preserved caches, **0 leaked bytes**.
- `constrained-64mib`: admitted, dry-run preserved caches, **0 leaked bytes**.
- `historical-128-64-baseline`: admitted, dry-run preserved caches, **0 leaked bytes**.
- `floor-provisional-256-128-320`: admitted, dry-run preserved caches, **0 leaked bytes**.
- Sustained latency trigger: breached after 3 slow samples (`42/48/55 ms > 24 ms`) and cleared after 1 fast frame (`12 ms`).
- **I2 Grand Hall regression** (`apps/editor/tests/e2e/i2-qualification/hall.test.ts`): **9/9 PASS** on locked policy `fa60f0e36`.

## 6. Downstream Readiness & Genuine Unresolved Limits

**Downstream readiness:**
- **WS1d:** Shared capacity ledger, UMA cap, D1 `2.0×` preflight multiplier and `OPTICAL_FLOOR_POLICY` are stable and ready.
- **WS4b:** Relightable storage curves (`Float32` vs `Float64`, top-K break-even = 6+ sources) and GreedyDual-Size cache pool (`registerCache`/`touchCache`/`unregisterCache`) are ready.
- **WS6-correct:** `admitAdaptiveRefinementIncrement` seam (C11), progressive root doubling, and adaptive focus byte reserve (`1,850 B/leaf`) are ready.
- **WS7:** `SliceClock` telemetry, coordinator stats (`wrrG3Quanta`, `wrrG4Quanta`, `navigationDeferrals`, `suspendedHeavyCount`, `sustainedLatencyBreach`), and M2 sweep/AB-BA harnesses are ready.

**Genuine unresolved limits:**
- Dielectric casters remain withheld pending WS1 (Exhibition glass caustics are not yet admitted in production; WS0 full-scene `settled=true` waits on WS1).
- Grand Hall uniform `0.5 m` still exceeds the uniform `8,192`-leaf cap (`receiver-leaf-budget-exceeded`); adaptive focus refinement belongs to WS6-correct.
- Higher hardware tiers (Tier 2/3) remain **`unqualified`**; only the 16 GiB base Apple M2 floor tier (`Mac14,2`) is certified.
- Full `docs/qa/g4-stage-6b/run-m2.sh` 10–30 min WS0 capture was not re-run in this branch because Exhibition full-scene dielectric admission is still gated on WS1.
