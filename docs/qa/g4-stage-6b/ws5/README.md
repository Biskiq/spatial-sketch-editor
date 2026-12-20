# G4 Stage 6b · WS5 — Shared Capacity, Scheduling & Provisional Floor Resource Policy

**Status: Implemented and verified on the physical base Apple M2 MacBook (`Mac14,2`, 16 GiB unified memory) at clean commit `588a10569` (`trackedSourceDirty: false` across all evidence bundles).**

> **Policy Status (Path B — Scoped Provisional Operating Point):** `OPTICAL_FLOOR_POLICY.status` remains **`provisional-pre-measurement`** (`320 MiB CPU / 96 MiB GPU / 384 MiB unified`, verified above `B_min = 306.8 MiB`). Full §5.4 64 MiB step-sweep lock to `evidence-selected` awaits WS1 dielectric caster admission and WS6-correct adaptive focus leaf subdivision (both outside WS5 scope).
>
> **Backend Scope (Owner Directive — WebGPU-Exclusive G4):** WebGPU is the sole supported backend for G4 development, optimization and qualification. WebGL2 G4 obligations are **superseded**; historical WebGL2 measurements already captured in [`m2-responsiveness-abba.json`](./m2-responsiveness-abba.json) and [`m2-envelope.json`](./m2-envelope.json) are preserved for reference without rerunning experiments.

## 1. Provisional Floor Policy (`OPTICAL_FLOOR_POLICY`)

Configured in [`apps/editor/src/lib/render/optics/resource-policy.ts`](../../../../apps/editor/src/lib/render/optics/resource-policy.ts) and enforced by the single per-Canvas `OpticalCapacity` authority (propagated to the scene worker via `CausticCapacitySync` and mirrored on main):

| Parameter | Historical Trial | Provisional Operating Point (`OPTICAL_FLOOR_POLICY`) | Basis |
| --- | ---: | ---: | --- |
| Status | — | **`provisional-pre-measurement`** | Path B; full §5.4 sweep awaits WS1 + WS6-correct |
| CPU limit | 128 MiB | **320 MiB** | `B_min = 306.8 MiB` (exact 32 MiB step) |
| GPU limit | 64 MiB | **96 MiB** | Exact 32 MiB step |
| Unified UMA cap (`gpu + cpu <= unified`) | unguarded (192 MiB) | **384 MiB** | `>= B_min = 306.8 MiB`, `<< B_max` |
| Sub-floor guard (`navigator.deviceMemory < 8`) | none | **128 CPU / 64 GPU / 160 unified MiB** | Downward-only; Chrome caps `deviceMemory` at `8` on 16+ GB Macs |
| Higher tiers (2/3) | — | `unqualified` | Out of Stage 6b floor scope |
| D1 preflight multiplier | 1.0× (understates 1.67–3.31×) | **2.0×** (applied consistently in preflight & `transportMeter.record`) | WS5-inventory D1 ledger calibration |
| G4 adaptive preflight multiplier | 1.0× | **1.35×** | Reserve-before-dispatch envelope |
| Cooperative slice soft / watchdog | unyielding `setTimeout(0)` | **3–8 ms soft / 16 ms watchdog** (`MessageChannel`) | In-worker `MessageChannel` p50 = `0.0 ms` vs `setTimeout(0)` `4.9 ms` |
| Rank 5b WRR ratio (`G3 : G4`) | FIFO | **2 : 1** | C22 fairness |
| Floored ageing | none | **500 ms interval** (floor `4.5` for 5, `5.75` for 6–8) | C23 anti-starvation |
| Navigation cooldown | none | **150 ms** (single-shot timer) | C24 zero camera-motion world sampling |
| Upload batch cap | 8 MiB (`MAX_OPTICAL_UPLOAD_BYTES` kept) | **4 MiB** (`POLICY_OPTICAL_UPLOAD_BYTES`) | C25 |
| Progressive delivery | 100% | **2-stage (`12.5%` first-valid → `100%` settled refinement)** | Rank 5a → 5b WRR + dual-slot `installAtomic()` |
| Eviction half-life (GreedyDual-Size) | none | **30,000 ms** | C17 |
| Cancellation mechanism | `AbortSignal` | **`message-channel-abort`** (no SAB) | Real WebGPU request-to-scratch-release p95 = **5.4 ms** (≤ 50 ms) |

Why the historical `128 MiB CPU / 64 MiB GPU` (192 MiB total) baseline is **infeasible** for Grand Hall:
- Mandatory Grand Hall physical peak = D1 physical (`133.54 MiB`, WS5-inventory) + Grand Hall receiver `0.5 m` (`65.52 MiB`, WS5-inventory) + adaptive lens-focus reserve (`2 × 1,056 × 1,850 B = 3.73 MiB`, WS6-measure) + GPU (`64.00 MiB`) = `266.79 MiB`.
- With generalization factor `1.15`, **`B_min = 306.8 MiB`**. Historical `192 MiB` falls `114.8 MiB` below `B_min`.

## 2. Physical M2 Envelope & Sensitivity Analysis (`588a10569`)

Hardware: `Mac14,2`, `Apple M2`, `arm64`, `17,179,869,184` B (16 GiB), macOS `24.6.0`.
Evidence bundle: [`m2-envelope.json`](./m2-envelope.json) (`trackedSourceDirty: false`).

| Backend | Status | Baseline MiB (4 PIDs) | Post-settle MiB | 10-edit leak slope (MiB/edit) | `B_selected` (MiB) |
| --- | --- | ---: | ---: | ---: | ---: |
| **WebGPU** (`webgpu/webgpu`) | **Authoritative** | 618.0 | 1,070.0 | **-23.000** (flat/non-growing) | **384** |
| WebGL2 (`webgl2/webgl2`) | *Superseded (preserved)* | 558.0 | 1,639.0 | -32.444 (prior +24.78 leak resolved) | 384 |

Margin sensitivity (`4 GiB` OS reserve, `1 GiB` conservative browser baseline, `B_min = 306.8 MiB`):

| Margin `m` | `M_safe` (MiB) | `B_max` at `α_d1 = 2.0` (MiB) | `B_max` at `α_tree = 7.04` (MiB) | Provisional `B` (MiB) | Feasible |
| ---: | ---: | ---: | ---: | ---: | :---: |
| 0.20 | 9,011.2 | 4,505.6 | 1,280.0 | **384** | Yes |
| **0.25** | **8,448.0** | **4,224.0** | **1,200.0** | **384** | **Yes** |
| 0.30 | 7,884.8 | 3,942.4 | 1,120.0 | **384** | Yes |

## 3. Interleaved AB/BA Responsiveness (`n = 8` pairs, `588a10569`)

Bundle: [`m2-responsiveness-abba.json`](./m2-responsiveness-abba.json) (`trackedSourceDirty: false`), running the production `metalCaustic` scene (`studio-no-d1` route, active G4 publication `published = 1`, `withheld = 0`, full 2-stage progressive `512 → 4096` roots × 8 replicates = `32,768` roots, warmed up on both G4-ON and G4-OFF paths before Pair 1).

| Backend | Status | G4-ON p95 (ms) | G4-OFF p95 (ms) | Rel. delta 95% CI | Real cancel p95 (ms) | Worker `MessageChannel` / `setTimeout(0)` p50 (ms) | Slices (mean ms) | Watchdog breaches (> 16 ms) | Wrong-epoch / motion-samples / nav-drops |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| **WebGPU** | **Authoritative** | 17.637 | 17.550 | **[-0.90%, +1.79%]** (≤ 10% PASS) | **5.4** (≤ 50 ms PASS) | **0.0 / 4.9** | 10,173 (3.65 ms) | 12 / 10,173 (0.12%, max 46.4 ms)* | 0 / 0 / 0 |
| WebGL2 | *Superseded (preserved)* | 17.425 | 17.350 | [-0.64%, +1.60%] | 4.8 | 0.0 / 5.0 | 8,789 (3.73 ms) | 14 / 8,789 (0.16%, max 105.7 ms)* | 0 / 0 / 0 |

\* **Cooperative slicing & V8 GC pause finding:** Every algorithmic loop across receiver geometry (`buildV1ReceiverGeometryCooperative`), finite-volume graph construction (`createFiniteVolumeGraphCooperative`), bandwidth planning (`createDefaultBandwidthPlanCooperative`), raw field reading (`readRawReceiverFieldCooperative`), reconstruction (`buildDeferredReconstructionFieldCooperative`), and forward transport (`executeForwardRange` with O(touched) delta staging and cached `compactRootDigest`) now slices at **3.65 ms mean** (**99.88%** of all 10,173 WebGPU slices ≤ 16 ms; **0 breaches / 10.90 ms max** on stage-0 first-valid runs). The remaining 12/10,173 (0.12%) wall-clock spikes up to 46.4 ms over 37.2 s of sustained 32,768-root worker execution are V8 stop-the-world Major GC pauses / Chromium worker thread preemptions (confirmed by per-root tracing where a 2-raycast, 12-triangle, 0-deposit root paused for 62 ms wall-clock) rather than unyielding JS loops.

**Auxiliary §5.3 metrics (WebGPU):**
- Edit-to-first-valid-light: `14,298 ms` (`512` roots/rep × 8 replicates)
- Settled refinement completion: `53,441 ms` (`4,096` roots/rep × 8 replicates = `32,768` roots; receiver geometry reused in `49.6 ms`)
- **SAB disposition:** `message-channel-abort` (`sabNeeded: false`). Real production request-to-scratch-release cancellation p95 is **5.4 ms** on WebGPU (nearly 10× below the 50 ms target); `SharedArrayBuffer` and COOP/COEP headers are **not required**.

## 4. Value Curves & Cache Reuse (`588a10569`)

Bundle: [`value-curves.json`](./value-curves.json) (`trackedSourceDirty: false`).

Measured receiver-geometry & cache reuse curves:

| Scene (`cellSizeM`) | Leaves | Accounted MiB | B/leaf | Cold build (ms) | Cache hit (ms) | Speedup |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cabinet (`0.125 m`) | 2,112 | 3.55 | 1,761 | 116.0 | **0.113** | **1,027×** |
| Hall (`0.25 m`) | 4,224 | 7.44 | 1,848 | 214.9 | **0.027** | **7,959×** |
| Exhibition `noDielectric` (`0.5 m`) | 6,619 | 17.88 | 2,833 | 996.8 | **0.024** | **41,533×** |

Analytical downstream model inputs (explicitly labeled `analyticalDownstreamModels` in `value-curves.json`, not measured qualification runs):
- **WS4b (relightable retention):** Float32 storage halves per-source linear field memory vs Float64; top-4 + residual breaks even above **5 sources**.
- **WS6-correct (adaptive focus leaves):** `768–1,056` extra leaves/focus (`~1.36–1.86 MiB`/focus at `1,850 B/leaf`). Progressive 2-stage delivery (`12.5% → 100%`) delivers first-valid caustic light with **12.5%** of root work.

## 5. Simulated Pressure (`Class D-sim`) & Grand Hall Regression (`588a10569`)

Bundle: [`simulated-pressure.json`](./simulated-pressure.json) (`allPassed: true`). Explicitly **Class D-sim** (never used to set physical ceilings):
- `tight-32mib`: refused cleanly, dry-run preserved caches, **0 leaked bytes**.
- `constrained-64mib`: admitted, dry-run preserved caches, **0 leaked bytes**.
- `historical-128-64-baseline`: admitted, dry-run preserved caches, **0 leaked bytes**.
- `floor-provisional-256-128-320`: admitted, dry-run preserved caches, **0 leaked bytes**.
- Sustained latency trigger: breached after 3 slow samples (`42/48/55 ms > 24 ms`) and cleared after 1 fast frame (`12 ms`).
- **I2 Grand Hall regression** (`apps/editor/tests/e2e/i2-qualification/hall.test.ts`): **9/9 PASS** on `588a10569`.

## 6. Downstream Readiness & Genuine Unresolved Limits

**Downstream readiness:**
- **WS1d:** Single per-Canvas UMA capacity authority (`CausticCapacitySync`), D1 `2.0×` calibrated preflight/commit accounting, and `OPTICAL_FLOOR_POLICY` (`320/96/384 MiB` provisional operating point) are stable and ready.
- **WS4b:** Analytical relightable storage curves (`Float32` vs `Float64`, top-K break-even = 6+ sources) and GreedyDual-Size cache pool (`registerCache`/`touchCache`/`unregisterCache`) are ready.
- **WS6-correct:** `admitAdaptiveRefinementIncrement` seam (C11), 2-stage progressive delivery (`first-valid` → `refinement`), and adaptive focus byte reserve (`1,850 B/leaf`) are ready.
- **WS7:** `SliceClock` telemetry, coordinator stats (`wrrG3Quanta`, `wrrG4Quanta`, `navigationDeferrals`, `suspendedHeavyCount`, `sustainedLatencyBreach`), and M2 WebGPU sweep/AB-BA harnesses are ready.

**Genuine unresolved limits:**
- **Policy lock deferred to post-WS1/WS6-correct (Path B):** `OPTICAL_FLOOR_POLICY.status` remains `provisional-pre-measurement`; full §5.4 64 MiB knee sweep requires WS1 dielectric caster admission and WS6-correct adaptive focus leaf subdivision.
- **V8 GC wall-clock tail on 32,768-root settled refinement:** While 99.88% of WebGPU slices (10,161 / 10,173) stay ≤ 16 ms (mean `3.65 ms`; `0` breaches on stage-0 first-valid runs), 12/10,173 slices (0.12%) hit 17–46.4 ms wall-clock due to V8 stop-the-world Major GC pauses over ~37 s of worker execution.
- **Dielectric casters & uniform Grand Hall cap:** Dielectric casters remain withheld pending WS1; Grand Hall uniform `0.5 m` still exceeds the uniform `8,192`-leaf cap (`receiver-leaf-budget-exceeded`) pending WS6-correct adaptive focus leaves.
- **Higher hardware tiers (Tier 2/3):** Remain **`unqualified`**; only the 16 GiB base Apple M2 floor tier (`Mac14,2`) is measured.
- **Superseded WebGL2 obligations:** Dual-backend WebGL2 G4 qualification is superseded by the owner's WebGPU-exclusive G4 directive; historical WebGL2 records are preserved in the JSON bundles.
