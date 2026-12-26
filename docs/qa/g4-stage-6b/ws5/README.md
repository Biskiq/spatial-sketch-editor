# G4 Stage 6b · WS5 — Shared Capacity, Scheduling & Provisional Floor Resource Policy

**Status: Implemented and verified on the physical base Apple M2 MacBook (`Mac14,2`, 16 GiB unified memory). AB/BA responsiveness and worker cancellation were re-captured on WebGPU at clean commit `8732298b1` (§3); the envelope, value-curve and pressure bundles remain from clean commit `588a10569` (`trackedSourceDirty: false` across all evidence bundles).**

> **Policy Status (Path B — Scoped Provisional Operating Point):** `OPTICAL_FLOOR_POLICY.status` remains **`provisional-pre-measurement`** (`320 MiB CPU / 96 MiB GPU / 384 MiB unified`, verified above `B_min = 306.8 MiB`). Full §5.4 64 MiB step-sweep lock to `evidence-selected` awaits WS1 dielectric qualification closeout and WS6-correct adaptive focus leaf subdivision (both outside WS5 scope).
>
> **Backend Scope (Owner Directive — WebGPU-Exclusive G4):** WebGPU is the sole supported backend for G4 development, optimization and qualification. WebGL2 G4 obligations are **superseded**; historical WebGL2 measurements already captured in [`m2-responsiveness-abba.json`](./m2-responsiveness-abba.json) and [`m2-envelope.json`](./m2-envelope.json) are preserved for reference without rerunning experiments.

## 1. Provisional Floor Policy (`OPTICAL_FLOOR_POLICY`)

Configured in [`apps/editor/src/lib/render/optics/resource-policy.ts`](../../../../apps/editor/src/lib/render/optics/resource-policy.ts) and enforced by the single per-Canvas `OpticalCapacity` authority (propagated to the scene worker via `CausticCapacitySync` and mirrored on main):

| Parameter | Historical Trial | Provisional Operating Point (`OPTICAL_FLOOR_POLICY`) | Basis |
| --- | ---: | ---: | --- |
| Status | — | **`provisional-pre-measurement`** | Path B; full §5.4 sweep awaits WS1 closeout + WS6-correct |
| CPU limit | 128 MiB | **320 MiB** | `B_min = 306.8 MiB` (exact 32 MiB step) |
| GPU limit | 64 MiB | **96 MiB** | Exact 32 MiB step |
| Unified UMA cap (`gpu + cpu <= unified`) | unguarded (192 MiB) | **384 MiB** | `>= B_min = 306.8 MiB`, `<< B_max` |
| Sub-floor guard (`navigator.deviceMemory < 8`) | none | **128 CPU / 64 GPU / 160 unified MiB** | Downward-only; Chrome caps `deviceMemory` at `8` on 16+ GB Macs |
| Higher tiers (2/3) | — | `unqualified` | Out of Stage 6b floor scope |
| D1 preflight multiplier | 1.0× (understates 1.67–3.31×) | **2.0×** (applied consistently in preflight & `transportMeter.record`) | WS5-inventory D1 ledger calibration |
| G4 adaptive preflight multiplier | 1.0× | **1.35×** | Reserve-before-dispatch envelope |
| Cooperative slice soft / watchdog | unyielding `setTimeout(0)` | **3–8 ms soft / 16 ms watchdog** (`MessageChannel`) | In-worker `MessageChannel` p50 = `0.0 ms` vs `setTimeout(0)` `5.0 ms` |
| Rank 5b WRR ratio (`G3 : G4`) | FIFO | **2 : 1** | C22 fairness |
| Floored ageing | none | **500 ms interval** (floor `4.5` for 5, `5.75` for 6–8) | C23 anti-starvation |
| Navigation cooldown | none | **150 ms** (single-shot timer) | C24 zero camera-motion world sampling |
| Upload batch cap | 8 MiB (`MAX_OPTICAL_UPLOAD_BYTES` kept) | **4 MiB** (`POLICY_OPTICAL_UPLOAD_BYTES`) | C25 |
| Progressive delivery | 100% | **2-stage (`12.5%` first-valid → `100%` settled refinement)** | Rank 5a → 5b WRR + dual-slot `installAtomic()` |
| Eviction half-life (GreedyDual-Size) | none | **30,000 ms** | C17 |
| Cancellation mechanism | `AbortSignal` | **`message-channel-abort`** (no SAB) | Worker-reported WebGPU request-to-scratch-release p95 = **15.4 ms** (≤ 50 ms; main-thread poll upper bound 72.5 ms, §3) |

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

## 3. Settled-Presentation Orbit Responsiveness & Worker Cancellation (`n = 8` AB/BA pairs, `8732298b1`)

Authoritative bundle: [`m2-responsiveness-abba.json`](./m2-responsiveness-abba.json) (WebGPU only, `--cancel-trials=30 --no-trace`, `worktreeDirty: false`, `trackedSourceDirty: false`). Scene: production `metalCaustic` (`studio-no-d1` route, `published = 1`, `withheld = 0`, 2-stage progressive `512 → 4096` roots × 8 replicates), warmed up on both G4-ON and G4-OFF paths before Pair 1.

**Scope of the frame delta:** the AB/BA delta measures **settled-presentation orbit responsiveness** — orbit bursts with G4 published and held, not an active edit burst. Active edit-burst frame delta and G3 tile delay are deferred to the post-WS1-closeout/WS6 combined gate.

| Backend | Status | G4-ON p95 (ms) | G4-OFF p95 (ms) | Rel. delta 95% CI | Cancel p95, worker-reported (gate) | Cancel p95, main-thread poll (upper bound) | Worker `MessageChannel` / `setTimeout(0)` p50 (ms) | Slices (mean ms) | Watchdog breaches (> 16 ms) | Wrong-epoch / motion-samples / nav-drops |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| **WebGPU** | **Authoritative** | 17.850 | 17.413 | **[+0.37%, +5.53%]** (≤ 10% PASS) | **15.4 ms** (≤ 50 ms PASS, 30/30 armed & confirmed) | 72.5 ms | **0.0 / 5.0** | 13,776 (4.22 ms) | 3 (max 33.5 ms) — `longestUnitLe16Ms: false`, `zeroWatchdogBreaches: false` | 0 / 0 / 0 |
| WebGL2 | *Superseded (preserved, not re-run)* | 17.425 | 17.350 | [-0.64%, +1.60%] | — | 4.8 (superseded main-thread measurement) | 0.0 / 5.0 | 8,789 (3.73 ms) | 14 (max 105.7 ms) | 0 / 0 / 0 |

The WebGPU delta CI excludes zero in this capture (G4-ON is ~2.5% slower at the p95 on average) while staying well inside the 10% bound; the traced diagnostic run below measured [-0.07%, +1.62%].

**Worker cancellation (gate decision, PR #631).** Each trial pre-admits a swap so a production caustic job starts, arms only once the **worker** reports that job active and holding `job-scratch` (688,128 B CPU in every trial), issues a superseding swap, and confirms only when the worker's own exit sample for the armed token reports `aborted` with `job-scratch` CPU = 0 (sampled in the producer's `finally`, before any replacement job can lease scratch; a bounded `recentExits` history prevents later exits from hiding it).
- **Gate:** worker-reported request-to-exit p95 = **15.4 ms** (`producerExitedAtMs − request epoch`). Owner-approved gate metric.
- **Conservative upper bound:** main-thread poll-observed p95 = **72.5 ms**. The excess is post-release observation delay (the status query waits behind the replacement job's cooperative slices plus the worker round trip): per-trial gap between worker exit and main-thread observation is 13.4–61.4 ms (p50 24.0 ms). An earlier 30-trial run at `0f428bd85` gave 20.3 ms worker-reported vs 57.2 ms poll-observed; in every trial whose poll exceeded 50 ms the worker had already exited at 3–20 ms.
- **Correction:** the previously published **5.4 ms** (and WebGL2 4.8 ms) came from a harness that checked **main-thread** `job-scratch` residency, which the worker's scratch never touches; it did not measure worker scratch release and is withdrawn.
- **SAB disposition:** `message-channel-abort` (`sabNeeded: false`); `SharedArrayBuffer` and COOP/COEP headers are not required.

**Watchdog breaches — honest attribution.** Traced diagnostic bundle: [`m2-responsiveness-abba-traced-diagnostic.json`](./m2-responsiveness-abba-traced-diagnostic.json) (`1ffd3f572`, code identical to `8732298b1`; initial settle traced with `v8`, `devtools.timeline`, `disabled-by-default-v8.gc`, `blink.user_timing`; AB/BA trials untraced; tracing may perturb the settle). Breaches are correlated with **top-level GC pauses on the DedicatedWorker JS thread only** (`MajorGC`, `MinorGC`, `V8.GCIncrementalMarking`, `V8.GCFinalizeMC`, `V8.GCScavenger`), via a `performance.mark` epoch anchor.
- **20 breaches** (max 35.5 ms) in that run: **7 overlap a worker GC pause** (mostly short scavenges), **13 do not**.
- **14 of 20 are `raw-field` slices of 16.8–35.5 ms** (most 17–25 ms): the raw-field read unit is too coarse to stay inside the 16 ms watchdog, independent of GC. The remaining 6 are in `forward-transport`.
- Worker heap deltas are **not observable**: `performance.memory` is not exposed in `DedicatedWorker` scope, so the `heap-drop` class cannot occur and attribution rests on traced GC pauses alone.
- Breach counts vary widely run to run (3, 19, 20, 33 and 121 across captures on this host, longest unit 33.5–101.6 ms); raw `longestUnitMs` / `watchdogBreaches` are reported unmodified and remain failing targets.
- The earlier claim that the residual breaches were "V8 stop-the-world Major GC pauses / worker preemption" is **refuted** by this trace and withdrawn.

**Auxiliary §5.3 metrics (WebGPU, `8732298b1`):**
- Edit-to-first-valid-light: `18,972 ms` (`512` roots/rep × 8 replicates)
- Settled refinement completion: `79,482 ms` (`4,096` roots/rep × 8 replicates = `32,768` roots)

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
- **WS7:** `SliceClock` telemetry (now with labelled per-breach records), coordinator stats (`wrrG3Quanta`, `wrrG4Quanta`, `navigationDeferrals`, `suspendedHeavyCount`, `sustainedLatencyBreach`), the worker caustic status recipe, and M2 WebGPU sweep/AB-BA harnesses are ready.
- **Tracked follow-up (WS1d/WS7): main ↔ worker capacity visibility.** `job-scratch` and `reproducible-cache` residency live on the worker's `OpticalCapacity`; the main-thread mirror does not see them (the cause of the withdrawn 5.4 ms cancellation figure). Worker residency is currently observable only through the `g4-caustic-status` recipe.

**Genuine unresolved limits:**
- **Policy lock deferred to post-WS1/WS6-correct (Path B):** `OPTICAL_FLOOR_POLICY.status` remains `provisional-pre-measurement`; full §5.4 64 MiB knee sweep requires WS1 dielectric qualification closeout and WS6-correct adaptive focus leaf subdivision.
- **Worker watchdog:** open and transferred to WS6-correct (below).
- **Dielectric casters & uniform Grand Hall cap:** Dielectric casters are admitted in WS1 production (PR #632) with strict mounted qualification still open (WS8 U-store/receiver families, 0.5 m receiver coarsening and WS1 lifecycle gates; see [`../ws1-evidence.md`](../ws1-evidence.md)); Grand Hall uniform `0.5 m` still exceeds the uniform `8,192`-leaf cap (`receiver-leaf-budget-exceeded`) pending WS6-correct adaptive focus leaves.
- **Higher hardware tiers (Tier 2/3):** Remain **`unqualified`**; only the 16 GiB base Apple M2 floor tier (`Mac14,2`) is measured.
- **Superseded WebGL2 obligations:** Dual-backend WebGL2 G4 qualification is superseded by the owner's WebGPU-exclusive G4 directive; historical WebGL2 records are preserved in the JSON bundles.

### Watchdog obligation transferred to WS6-correct

**Update (WS6-correct, 2026-12-22): met on the acceptance scene.** Result and limits:
[WS6-correct browser qualification](../ws6-correct/README.md#browser-qualification-2026-12-22).
WS7 repeats it on the merged tree. The WS5 record below is unchanged.

**Owner decision (2026-12-22).** WS5 is accepted under a scoped exception that covers only its
outstanding watchdog obligation. WS6-correct owns the implementation and WS7 the final integrated
verification. The gate is **not** declared passed.

The [responsiveness policy](../../../plans/t2-light-and-form/g4-stage-6b.md#53-responsiveness-and-continuity-targets)
now sets 8 ms as the preferred worker slice, 16 ms as a soft diagnostic watchdog and 32 ms as the
hard watchdog. The evidence above was captured against the original 16 ms gate and keeps that
threshold and verdict.

- **Original gate:** `longestUnitLe16Ms` and `zeroWatchdogBreaches` are **false** (3–121 breaches per
  capture, longest unit 33.5–101.6 ms). Most breaches are coarse `raw-field` slices (§3).
- **Against the new hard limit:** also **not met**. Every recorded capture has a unit over 32 ms; the
  authoritative one reached 33.5 ms.
- **Why it was not corrected in PR #631:** `resolveRawReceiverFieldFromReaderCooperative` has three unyielded segments: the leaf-ID set and sort before the read loop, any single `readRawMeasure` that exceeds the soft budget on its own (per-source replicate scans and covariance), and the synchronous `verifyRawReceiverFieldScaling` pass over every cell × source × channel. Chunking the first and last is mechanical. Which segment produces the 17–35 ms slices on M2 is not resolved by the current telemetry. Splitting a single measure read changes the estimator path that WS6-correct is replacing. Proving the gate also needs a new physical M2 capture. That is new work, not a WS5 correction.
- **Acceptance condition (WS6-correct):**
  - Label the `raw-field` segments separately in the slice telemetry, and keep a bit-identical parity
    test against the synchronous reader. Split only what the hard limit needs.
  - On the physical M2 WebGPU AB/BA harness at a clean commit, settled 32,768-root refinement reports
    `longestUnitLe32Ms: true`. A breach that overlaps garbage collection still counts.
  - Soft-watchdog breaches are reported by phase and do not block.
  - The producer still yields at 3 ms. WS6-correct may raise it toward the preferred 8 ms if that
    improves throughput and the cancellation gate holds.
  - Cancellation p95 ≤50 ms, frame-time overhead ≤10%, frame p95 ≤33.3 ms and every correctness,
    memory and lifecycle gate hold in the same capture.
- **WS8:** the spectral and dispersive paths meet the same limits.
- **WS7:** repeats the capture on the final merged tree. Both write to a new output path, so the WS5
  bundles stay as recorded.
