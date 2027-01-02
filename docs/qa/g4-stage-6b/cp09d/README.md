# G4 CP09D · Integration, Consolidation, Acceptance and PR #651 Landing Assessment

**Status: accepted; owner authorized scoped active-path landing of CP06+CP08+CP09 in PR #651.** Establishes the implementation baseline for CP10. All unresolved ledger obligations, C3 adoption requirements, CP4 restrictions, and WS7 qualification gates remain in force; no general authorization for subsequent active-path changes is implied. CP10 has not begun.

| Identity | Value |
| --- | --- |
| Branch | `feat/g4-responsive-resident-progressive` |
| PR | [#651](https://github.com/Biskiq/spatial-sketch-editor/pull/651) (scope: CP06, CP08, CP09) |
| CP09D frozen implementation | `319c51e01` (`apps/editor/src` tree `e4eda447d`) |
| CP09C handoff head | `455e46211` (production `apps/editor/src` tree `132666b1`, frozen at `f0cb86360`) |
| Primary CP09C control | `ba41a2142` (accepted CP09B evidence head; implementation `e281cbb67`) |
| Accepted CP06/CP08 baseline | `ed3a5f09e` (evidence head `4aeddc5c2`) |
| Original Assignment 3 comparator | `c1c6ec307` |
| Branch merge-base with `main` | `dc228d383` (8 commits behind `origin/main` at `f00c22957`: PRs #652, #653, #654; read-only `git merge-tree` confirms conflict-free merge) |
| PR #649 / #650 availability | Already ancestors of this branch; PR #650 probe retention verified in [`cp09c-runs.json`](../cp09c/cp09c-runs.json) |
| PR #652 / #654 availability | Landed on `origin/main` (`58f1850bd`, `f00c22957`), not yet merged into this branch; analytical-first and mechanism-exercise discipline applied directly without importing unrelated churn |

---

## 1. Implementation disposition

### Changed in CP09D

1. **Incumbent generation preservation on pre-install milestone error (`apps/editor/src/lib/render/optics/scene-host.ts`):**
   - When `walkStep` was extracted in CP09C, `heldBefore = generations.stats().generationId` was omitted in `causticMilestoneProduct`, leaving `heldBefore` permanently `null`. Any exception thrown before `installPublishedOutcome` while a live generation (such as a published base) was held caused `heldNow !== heldBefore` to evaluate `true`, falsely releasing the valid incumbent generation as `delivery-failed` and misreporting `worker-delivery-error` instead of `worker-caustic-error`.
   - **Fix:** Initialize `const heldBefore = generations.stats().generationId;` before the `try` block in `causticMilestoneProduct`.
   - **Regression coverage:** Added pre-install error test in `apps/editor/tests/lib/render/g4/ws6-correct/continuation-delivery.test.ts` verifying that `worker-caustic-error` is returned and the live incumbent generation remains intact.
2. **Deterministic `traceAhead` drain on `extend()` refusal or release (`apps/editor/src/lib/render/optics/scene-host.ts`):**
   - `ws6-caustic-continuation.ts:extend()` intentionally overlaps GPU `traceAhead` of step 1 with CPU deferred scoring (`deferred.countSteps`). If `extend()` subsequently returned a non-cancellation refusal (`capacity-admission-refused` or `ws6-extension-evidence-lost`), `scene-host.ts` released the entry but only awaited `entryRef.continuation.drain()` when `token.stopped || context.signal.aborted`, allowing an abandoned `traceAhead` to outlive the refused milestone and overlap with the fallback transaction.
   - **Fix:** Await `entry.continuation.drain?.()` immediately after `releaseEntry` on `extend()` refusal and whenever `entryRef?.continuation.released` in `causticMilestoneProduct`'s `finally` block.
   - **Regression coverage:** Added `apps/editor/tests/lib/render/g4/ws6-correct/base-extension-refusal-drain.test.ts` verifying that on `capacity-admission-refused` during `extend()`, in-flight `traceAhead` drains and releases its `job-scratch` leases (`{ gpu: 0, cpu: 0 }`) before the refusal returns and before the fallback sealed solve begins. Negative control verified: removing the two `drain()` awaits in `scene-host.ts` fails the test immediately at `expect(traceState.drained).toBe(true)`.
3. **Comment hygiene (`apps/editor/src/lib/render/g4/ws6-plan-commitment.ts`):**
   - Updated the stale CP09B file header note (`"No production route uses this yet."`) to reflect active production use via `ws6-base-first.ts` and `ws6-caustic-continuation.ts`.

### Deliberately retained

- **Supported fully sealed route:** Preserved in `caustic-controller.ts`, `ws6-delivery.ts`, `ws6-caustic-continuation.ts`, and `scene-host.ts` whenever base commitment or extension cannot satisfy its statistical or capacity contract (`ws6-base-refused:*`, `ws6-base-fallback:*`).
- **Complete receiver gather in the base:** Intentional per CP09B (direct gather is 77–82% of gather work and cannot be safely staged; no unreviewed sample reduction or estimator change introduced).
- **Non-resident / incumbent `firstLightJob` fallback:** On the resident GPU production path (`tileHelpers && resolveG4ExecutionMode() !== 'incumbent'`), `scene-host.ts:859-873` immediately returns `design-ready` without running a disposable first solve. The `firstLightJob` path is retained solely for `incumbent` mode and CPU-only workers without `tileHelpers`.
- **Full-only / sealed route early-look check (CP09A observation):** Verified that on the sealed route (`base` absent), `beginLook(plan)` starts `beginCausticLook` and step 0 adopts it in `causticMilestoneProduct` (`scene-host.ts:1565-1575`) rather than discarding it; no disposable first solve occurs on resident GPU.
- **`scoredOfBlock` (`ws6-deferred-scoring.ts`):** Retained as a tested CPU-block deferred-scoring helper (`cp3-scored-support.test.ts`), not dead production orchestration.
- **No-trace-ahead comparator:** Retained as the simpler scheduling baseline when evaluating incremental timing value.

### Removed transitional / defective mechanisms

- Removed the broken `let heldBefore: string | null = null` uninitialized state in `causticMilestoneProduct`.
- Closed the undrained `extend()` refusal exit window in `causticMilestoneProduct`.
- Audited `ws6-base-first.ts`, `ws6-plan-commitment.ts`, `ws6-caustic-continuation.ts`, `ws6-delivery.ts`, `ws6-deferred-scoring.ts`, `caustic-controller.ts`, and `scene-host.ts`: confirmed one continuation authority, one `OpticalCapacity` ledger, no duplicate solver, and no redundant waits on the default resident GPU path.

### Remaining architectural risks

- **Hall cold settle tail (+1.82 s paired median vs control):** Diagnosed below from existing marks; acceptable for CP09's architectural foundation, to be monitored alongside CP10/CP11 scheduling.
- **GPU cancellation during active trace (1.0–1.4 s) and final readback (~0.2 s):** Exceeds the 50 ms limit in both control and CP09C; engineering ownership assigned to CP11, verification to WS7.
- **Continuous interaction (C24):** Unmeasured because continuous camera motion prevents solve completion in both arms; remains deferred.
- **Hardware capacity floor (1 GiB devices):** Deterministic refusal tests prove clean fallback/release; Hall native fit on a fixed 1 GiB device is not established.
- **Long unread cancel messages (134 ms, 343 ms):** Unattributed; remains open.

---

## 2. CP09 contract matrix

| Obligation (Roadmap 09 / ADR / WS6 Rule 6) | Owning implementation | Evidence & falsifiers | Disposition |
| --- | --- | --- | --- |
| Commit view-independent base before observing production results | `ws6-base-first.ts`, `ws6-plan-commitment.ts`, `ws6-caustic-continuation.ts` (`atLaunch = commitWs6BaseOfLook` before `traceAhead`) | `ws6-base-first.test.ts`, `base-commitment.test.ts` (70 tests), `base-redrawn` independence control (4,962 draws redrawn, identical census/partition/plans/proposals/aims/weights/112 ranges/terminal allocation) | **Established** |
| Publish base without waiting for fine planning | `scene-host.ts` (`traceBase` inside `causticAllocateProduct`), `client.ts` progress callback, `caustic-controller.ts`, `ws6-delivery.ts` | Mounted `late-plan` (+20 s planner delay): Gallery base drawn 22.2 s vs plan 30.2 s; Hall 39.2 s vs 41.7 s; final probes equal | **Established** |
| Delaying a required base source prevents premature publication | `ws6-caustic-continuation.ts`, `ws6-plan-commitment.ts` | Mounted `late-base` (`sun` +20 s): 6 other sources traced by 12.8 s, nothing drawn until 36.2 s; final probes equal | **Established** |
| Disjoint pilot and production streams; observed base cannot steer extension | `ws6-plan-commitment.ts` (`designIssues`), `ws6-base-first.ts` | `base-commitment.test.ts`, mounted `base-redrawn` (no fallback, `ws6-base` → `ws6-base-extended`, 4/4 base & final probes differ while design is bit-identical). Defective `base-perturbed` preserved as failed control. | **Established** |
| Exact appended populations (ordinals, ranges, counts, proposals, densities, weights) | `ws6-plan-commitment.ts` (`extendWs6Base`, `ws6CommitmentIssues`), `ws6-delivery.ts` | `base-commitment.test.ts`, `cp3-plan-commitment.test.ts`, mounted equivalence across all 36 comparison runs | **Established** |
| Deferred scoring equivalent to immediate scoring over complete committed population | `ws6-deferred-scoring.ts`, `ws6-caustic-continuation.ts` (`deferred.keep` / `countSteps`) | `cp3-scored-support.test.ts` (18 tests: missing/duplicated/reordered/truncated refused; all-dark accepted), Hall 275,421 objectives identical, 36 comparison runs identical terminal evidence | **Established** |
| Immutable parent ownership, world-space camera independence, all required physical terms | `resident-generation.ts`, `ws6-caustic-continuation.ts`, `caustic-rhs.ts` | CP08 coarse-parent immutability (16–19 GPU buffers), mounted parity & detached Preview (`pv-cand`), Stage/Preview equivalence | **Established** |
| Base-only never becomes falsely settled/limited; physical-law failure withdraws base | `ws6-allocation.ts` (`provisional`), `ws6-delivery.ts`, `caustic-controller.ts` (`partial`, `PHYSICAL_FAILURE`) | `continuation-delivery.test.ts` (35 tests), mounted `refuse-base`, `refuse-extension`, `no-room`, `broken-relay` | **Established** |
| Terminal qualification & existing limited outcomes preserved honestly | `ws6-delivery.ts`, `ws6-terminal-checks.ts` | All 36 comparison runs end `limited` with `missing-sampled-strata` (Gallery) and `field-noise-missed` (Hall); no false qualification claimed | **Limited** (existing unresolved qualification outcomes) |
| Linear probe retention by probe ID and draw pass (PR #650) | `docs/qa/g4-stage-6b/cp09c/measure.mjs`, `cp09c-runs.json` | Verified in `cp09c-runs.json`: `probes.base` and `probes.final` retained per probe ID across all 36 comparison runs (4/5 Gallery, 5/5 Hall) | **Established** |
| Retire disposable first solve & redundant waits on resident GPU route | `scene-host.ts:859-873` (`design-ready`), `caustic-controller.ts` | Verified by source audit and `continuation-delivery.test.ts` | **Established** |
| Cancellation ≤ 50 ms p95 across all states | `scene-host.ts`, `resident-photons.ts`, `resident-field-gpu.ts` | Allocate-phase 40 trials: p95 32.9 ms (38/40 ≤ 50 ms), CPU 0 B at exit. Active GPU trace 1.0–1.4 s, final readback ~0.2 s (fails in both control and CP09C). | **Failed / Transferred** (engineering → CP11; non-regression → CP10; verification → WS7) |
| Light landing under a moving hand (C24) | — | Neither arm settles within 150 s under continuous orbit | **Unmeasured / Deferred** (C24) |
| Returned-light physical deficit (−7.50% Gallery, −8.20% Hall) | D1 exchange | Fixed physics preserved; closure criteria recorded in `g4-ledger.md` | **Transferred** (CP17) |
| Hall 1 GiB fixed-device fit | `OpticalCapacity` | Deterministic refusal fallback proven (`base-no-room.test.ts`); mounted peak 1.566 GB under elastic 2.10 GB limit | **Unestablished / Inherited** |

---

## 3. Editor-experience assessment

### Recomputed within-round paired results (`cp09c-runs.json`, 3 balanced rounds, 36 runs)

Programmatically recomputed from [`cp09c-runs.json`](../cp09c/cp09c-runs.json). All values in seconds; paired deltas are `CP09C − comparator` (negative = faster). Three distinct milestones are separated: **First draw** (`own[0].drawn`, first current light drawn), **Final-gen draw** (`own[-1].drawn`, first draw of the final generation), and **Settled** (`clocks.settled`; `own[-1].finalDrawn` matches within ≤0.16 s in all runs). Both matched paired medians and independent arm medians are shown to preserve their distinction.

| World, step | Metric | Control med | No-ahead med | CP09C med | Paired `CP09C − Control` med [r1, r2, r3] | Paired `CP09C − No-ahead` med [r1, r2, r3] |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Gallery cold | First draw | 24.50 | 24.02 | 22.84 | **−2.03** [−2.03, −1.66, −2.57] | **−1.18** [−0.69, −1.18, −2.98] |
| Gallery cold | Final-gen draw | 26.84 | 27.12 | 26.73 | −0.11 [−0.05, −0.11, −1.25] | −0.39 [+0.70, −0.39, −2.25] |
| Gallery cold | Settled | 29.44 | 29.88 | 29.29 | −0.15 [−0.07, −0.15, −1.16] | −0.59 [+0.70, −0.59, −2.14] |
| Gallery edit | First draw | 16.96 | 17.16 | 15.08 | **−1.02** [−0.99, −1.87, −1.02] | **−0.88** [−0.80, −2.08, −0.88] |
| Gallery edit | Final-gen draw | 19.42 | 20.29 | 19.12 | −0.30 [+0.02, −0.30, −0.42] | −0.50 [−0.41, −1.61, −0.50] |
| Gallery edit | Settled | 22.07 | 22.93 | 21.80 | −0.28 [−0.02, −0.28, −0.40] | −0.44 [−0.44, −1.53, −0.44] |
| Gallery supersede | First draw | 17.36 | 16.33 | 15.39 | **−1.97** [−1.88, −1.97, −6.74] | **−1.25** [−1.25, −0.94, −2.27] |
| Gallery supersede | Final-gen draw | 20.24 | 19.57 | 19.84 | −0.76 [−0.76, −0.40, −5.50] | −0.61 [−0.61, +0.27, −1.17] |
| Gallery supersede | Settled | 22.79 | 22.14 | 22.55 | −0.85 [−0.85, −0.23, −5.94] | −0.61 [−0.61, +0.41, −1.16] |
| Hall cold | First draw | 41.43 | 40.51 | 40.83 | **−2.02** [−2.02, −2.12, +0.49] | **−0.98** [−0.98, −3.08, +1.42] |
| Hall cold | Final-gen draw | 46.24 | 46.62 | 49.96 | **+1.98** [+0.65, +1.98, +4.49] | +1.09 [+1.09, −0.13, +4.12] |
| Hall cold | Settled | 49.98 | 50.31 | 53.83 | **+1.82** [+0.71, +1.82, +4.41] | +1.18 [+1.18, −0.22, +4.07] |
| Hall edit | First draw | 28.35 | 26.00 | 26.32 | **−2.10** [−2.84, −1.46, −2.10] | **−1.06** [−1.06, −1.55, +0.32] |
| Hall edit | Final-gen draw | 34.01 | 32.88 | 35.05 | +0.77 [−0.69, +0.77, +1.04] | +0.87 [+0.87, +0.81, +2.17] |
| Hall edit | Settled | 37.71 | 36.70 | 39.27 | +1.00 [−0.67, +1.00, +1.57] | +0.76 [+0.69, +0.76, +2.57] |
| Hall supersede | First draw | 29.05 | 28.05 | 25.07 | **−2.91** [−2.91, −0.92, −4.74] | **−1.37** [−1.37, +0.09, −4.95] |
| Hall supersede | Final-gen draw | 35.39 | 34.73 | 33.94 | −0.06 [−0.06, +2.20, −1.91] | +1.32 [+1.32, +2.86, −2.70] |
| Hall supersede | Settled | 39.37 | 38.52 | 37.56 | −0.09 [−0.09, +2.20, −2.00] | +0.81 [+0.81, +3.04, −3.04] |

### Diagnosis of the Hall cold final-gen and settle regression (from existing `cp09c-runs.json` marks)

The Hall cold final-generation draw (**+1.98 s paired median** `[+0.65, +1.98, +4.49]`, independent medians `46.24 → 49.96 s`) and settled draw (**+1.82 s paired median** `[+0.71, +1.82, +4.41]`, independent medians `49.98 → 53.83 s`) show two supported contributors in the per-round marks:

1. **Displaced step-1 `traceAhead`:** In the control, the full plan is available before step 0 reconstructs, so step 1 traces ahead on the GPU during step 0 reconstruction (`step-arrived → gathered` for step 1 is `1.0–1.3 s`, `base_inst → ext_inst` is `5.65–6.32 s`). In `noahead` and CP09C, step 1 cannot trace ahead during base reconstruction (`base_inst → ext_inst` rises to `6.89–7.39 s` in `noahead`).
2. **Deferred scoring and post-base dispatch gap:** In CP09C, `extend()` runs CPU deferred scoring (`1.29–2.27 s`) alongside step-1 tracing (`base_inst → ext_inst` is `8.05–9.08 s`). In Rounds 2 and 3, `step-arrived` also trailed `plan-done` by `2.23–2.32 s` (vs `51 ms` in Round 1), coinciding with page-side base installation and initial draw (`base_inst → base_drawn` ~1.9 s).

**Uncertainty preserved:** Because GPU tracing, CPU deferred scoring, and main-thread presentation/draw work overlap asynchronously across only three rounds (with round-to-round spread `+0.65` to `+4.49 s`), these marks identify supported contributors rather than an exact additive decomposition.

### Responsiveness, resource cost, and architectural value

- **Time without current useful light:** Reduced in 12/12 edit/supersede comparisons vs control (`1.0–2.9 s` median) and 10/12 vs `noahead` (`0.9–1.4 s` median). Remaining latency (`15–41 s`) is dominated by direct gather, reverse-gather certification, ordinary diffuse/D1, and reconstruction — not fine planning — and is outside CP09's scope.
- **Interaction & frame tails:** Orbit p95 unchanged (`~91 ms` Gallery, `~127 ms` Hall); Hall edit-to-frame improved (`526/601 → 456/530 ms` p50/p95); base publication page stall matches control (`189/205 ms` vs `182/211 ms`), with zero stalls `>80 ms` on the extended second publication.
- **Peak capacity:** Hall cold GPU peak `+2.3 MB` (`1,566.5 vs 1,564.2 MB`); CPU peak `+0.1 MB` (`1,096.8 vs 1,096.7 MB`).
- **Architectural capability vs performance win:** The 3-round comparison demonstrates a **directional** first-light improvement, **not** a statistically qualified performance win. The decisive architectural value is **removing the fine-planning barrier** (proven by the 20 s `late-plan` control, which disabling `traceAhead` alone cannot remove) while preserving a single, extendable continuation required by CP10 and CP11.

---

## 4. Evidence disposition

- **Reused (valid without rerun):**
  - CP09C mounted records in [`docs/qa/g4-stage-6b/cp09c/cp09c-runs.json`](../cp09c/cp09c-runs.json) (36-run balanced comparison with PR #650 linear probes by probe ID and draw pass, `base-redrawn` independence control, 8 mounted fault scenarios, Hall capacity peaks, detached Preview, 3 clean frozen-tree device-loss runs, 40-trial and state-specific cancellation).
  - CP09B statistical/deferred-scoring records in [`docs/qa/g4-stage-6b/base-commitment/README.md`](../base-commitment/README.md).
  - CP06/CP08 responsiveness, parity, and WS5 cancellation records in [`docs/qa/g4-stage-6b/responsive/README.md`](../responsive/README.md).
  - **Equivalence justification:** CP09D modifies only two error/refusal-path guards in `scene-host.ts` (`heldBefore` initialization in `catch`, and `drain()` on `extend()` refusal/release) plus a comment in `ws6-plan-commitment.ts`. None alters normal-path sampling, physics, scheduling, memory peaks, or draw timing.
- **Newly collected in CP09D:**
  - Pre-install error regression test in `continuation-delivery.test.ts` (35/35 pass).
  - Extension-refusal drain regression test in `base-extension-refusal-drain.test.ts` (1/1 pass; negative control confirmed: removing the `drain()` awaits fails immediately on `expect(traceState.drained).toBe(true)`).
  - Focused CP09 deterministic suite: 9 files, 138/138 passed.
  - Complete affected render suites (`tests/lib/render/{g4,optics,gpu-photons,gpu-view}`): **210 files, 1,788 / 1,788 passed** (209/1,787 at `319c51e01` + `base-extension-refusal-drain.test.ts`).
  - Static, architecture, type, docs, and build gates: `test:arch` (**12 files, 298 / 298**), `svelte-check` (**0 errors**, 17 existing warnings), `biome lint` (**0 errors**), `check:docs` (**pass**), `npm run build` (**pass**).
- **Rejected observations (preserved as historical failed controls):**
  - CP09A early speedup projections and scratch runs (bypassed publication transaction and hid `missing-sampled-strata` / `field-noise-missed` limits).
  - CP09C `fault/gallery-base-perturbed-r1` (defective control that renamed stream identities and triggered `ws6-base-fallback`).

---

## 5. Lifetime and capacity assessment

- **Single capacity authority:** All base, deferred-scoring (`g4-deferred-scoring`, `job-scratch`), pilot, gather, and resident-generation reservations flow through the one shared `OpticalCapacity` ledger. No fixed hardware ceiling, baseline subtraction, duplicate pool, or optimistic GPU retirement exists.
- **6-stage cancellation accounting:** Edit trigger → dispatch → worker observation → producer exit → token-specific CPU release → confirmed GPU retirement (`onSubmittedWorkDone` / `device.lost`).
- **Cancellation ownership (binding reviewer assignment):**
  - **CP09D:** Preserves documented active-GPU-trace (`1.0–1.4 s`) and final-readback (`~0.2 s`) failure, regression controls, and attribution; fixes `heldBefore` and `extend()`-refusal `drain()`.
  - **CP10:** Must not worsen cancellation latency through retained repair state.
  - **CP11:** Owns bounded GPU submission, interruption, and retirement improvements as part of dependency-driven scheduling.
  - **WS7:** Owns final verification against the unchanged `≤ 50 ms` p95 requirement (and must not close on allocate-phase random-time trials alone).
- **Device loss & relay recovery:** `wasLeft(device)` prevents lost-canvas destruction from halving the GPU budget (`device-room.test.ts`; 3/3 clean frozen-tree runs recover). Relay failure withdraws the base and recovers via the sealed route (`fault/gallery-broken-relay-r1`).
- **Capacity refusal & fallback:** `base-no-room.test.ts` refuses every reservation in turn (single and persistent) with zero residual bytes; mounted `no-room` falls back cleanly; Hall native fit on fixed 1 GiB devices remains unestablished.

---

## 6. CP10 readiness assessment

| CP10 prerequisite | Status | Verification |
| --- | --- | --- |
| Stable, addressable committed prefixes | **Ready** | `Ws6BaseCommitment` + `Ws6MilestoneRange` address contiguous `(sourceId, replicateIndex, firstOrdinal, count)` prefixes from ordinal `0`. |
| Retained identity and ownership across compatible operations | **Ready** | `continuationId`, `physicalKey`, `realizationKey`, `epochKey`, `captureKey`, and single-owner `entry.ownerTag` retagging preserve identity across base → extension. |
| Exact source, replicate, and ordinal identity | **Ready** | `ws6CommitmentIssues` and `ws6-deferred-scoring.ts` enforce exact per-source, per-replicate ordinal ranges and reject gaps, duplicates, or reorderings. |
| Repair eligibility independent of unnecessary suffix invalidation | **Ready (CP10 scope)** | `resident-photons.ts` currently sets `NOTED_SLICES = 4 × SLICE_ROOTS = 16,384 = 65,536` and declines longer requests with `prefix-too-long`. Lifting full-prefix invalidation solely from suffix size is **CP10's own implementation work**, not a CP09 blocker. |
| Stable coarse-parent and generation references | **Ready** | Immutable `ResidentGeneration` handles with dual-slot atomic swap and confirmed post-replacement release. |
| Available dependency and support information | **Ready** | `Ws6BaseCommitment.support`, `ws6-scored-support.ts`, `ws6-deferred-scoring.ts`, and `kept-cuts`/`kept-overlaps` expose support and dependency facts. |
| Single authority for capacity, release, and fallback | **Ready** | One `OpticalCapacity`, one `releaseEntry` / `drain()` lifecycle, and sealed fallback. |

- **Actual blockers to CP10:** **None.**
- **Recommended first falsifying probes for CP10** (following PR #652 analytical-first methodology and PR #650 retention):
  1. Run `W09` (`kept-cuts` / `kept-overlaps` production adapter, `<10 ms`) and CPU closure/prefix-split unit tests (occluder in a recorded miss span, suffix `> 65,536`, ABA/eviction, exact-key Undo after view switch).
  2. Run focused `ONLY=repair,resident-repair,gather-repair` (`photons.mjs`, warm cache) logging per-source `repairDeclined`, `dirtyRoots / notedRoots`, unnoted suffix roots, scan/copy bytes, and each arm's sum of existing source timings (ms) over the same full source set including misses (PR #650).
  3. Only after break-even `(N_noted / N_total) · (1 − 2d)` and exact fresh parity pass, commission paired CRN / AB-BA mounted edit journeys.

---

## 7. PR #651 landing boundary, actual default-path behaviour and mergeability assessment

PR #651 completes the architectural scope of **CP06, CP08, and CP09**.

### Actual execution trace (editor Stage & visitor `/p/[publicationId]` vs `main` at `dc228d383`)

Tracing real runtime execution on both entry points establishes that **PR #651 is NOT dormant off-path code**:

- **Ordinary editor Stage** (`WorldReflectionScope` → `world-reflection-context.svelte.ts` → `world-skylight.svelte.ts` → `caustic-controller.ts`, plus `CanvasHost.svelte` → `renderer-generation.ts`):
  - On `main` (`dc228d383`), `resolveG4ExecutionMode()` (`execution-mode.ts:10`) **already defaults to `'resident-integrated'`**, and `world-reflection-context.svelte.ts:206` sets `causticQualificationEnabled = true` (with production `!import.meta.env.DEV` omitting `telemetry` so `causticGate` defaults to `true`).
  - PR #651 actively changes that live default path: `renderer-generation.ts:128,188` wraps `renderer.setAnimationLoop` with `createFramePacer` (`frame-pacing.ts`), `scene-host.ts` and `gpu-photons/*`/`gpu-view/*`/`diffuse/*` run the CP08 resident GPU path, and `caustic-controller.ts:1274` unconditionally passes `{ ids, deliver }` to `causticAllocate`, activating CP09 base-first tracing and extension on every WebGPU World solve.
- **Public visitor route** (`/p/[publicationId]/+page.svelte` → `VisitorPreviewSurface.svelte`):
  - Imports `CanvasHost.svelte` (which instantiates `createRendererGeneration` → `createFramePacer` on the shared animation loop) and `WorldReflectionScope.svelte` (which shares the same `world-reflection-context.svelte.ts` → `world-skylight.svelte.ts` → `caustic-controller.ts` runtime-safe pipeline as on `main`).

### Classification of PR #651 changes

| Category | Changes |
| --- | --- |
| **Independently justified production corrections** | Skyless (`studio-no-d1`) resident light retrieval (`ws6-caustic-continuation.ts`, `resident-light.ts`); token-scoped `job-scratch` ownership, `hostGone: true` readback CPU release, `stopped()` checkpoints & abort `drain()` (`capacity.ts`, `scene-host.ts`, `resident-light.ts`); `wasLeft(device)` device-loss budget-halving fix (`device.ts`, `pilot-sums.ts`, `record-runner.ts`, `resident-display.ts`, `resident-photons.ts`, `shared-tables.ts`, `tile-gpu.ts`); CP09B shared-charge identity & idempotent session-end (`shared-charge.ts`, `resident-photons.ts`); CP09C provisional continuation release on stopped allocate (`f0cb86360`); CP09D `heldBefore` + `extend()` refusal `drain()` (`319c51e01`). |
| **Active changes to existing default behaviour** | **CP06:** `createFramePacer` (`frame-pacing.ts`) installed in `renderer-generation.ts` on both editor Stage and visitor `CanvasHost` loops (WebGPU-only pacing, `AHEAD = 2`; trade-off: Gallery orbit input p50 `160–198 → 72–78 ms` vs one-off `367 ms` Gallery cold material-rebuild block). **CP08:** resident GPU computation, shared capacity, and relay recovery on the already-active `resident-integrated` default. **CP09:** `caustic-controller.ts:1274` unconditionally passes the `base` requester to `causticAllocate`, activating base-first publication and extension on WebGPU. |
| **Dormant progressive integration work** | Staged reflected gather (`gather-populations.ts` with `staged: true`; production passes `gather: null` in `ws6-base-first.ts` and runs full gather in the base). `scoredOfBlock` (`ws6-deferred-scoring.ts`; tested CPU-block helper with no production caller). |
| **Shared init, memory, or bundle cost when G4 is disabled** | `renderer-generation.ts` allocates one `FramePacer` closure (~100 B, zero GPU buffers; pass-through when `webgpuDevice(renderer)` is `null` on WebGL2). When `causticGate()` is `false` (DEV toggle) or on non-WebGPU backends (`webgpu-required`), `causticController.read()` returns `null` / withholds without scheduling a caustic solve (`causticController` construction itself is unchanged from `main`). Visitor bundle adds `frame-pacing.ts` (84 lines) via `CanvasHost` → `renderer-generation.ts`; visitor isolation passes `npm run test:arch` (298/298, including `visitor.arch.test.ts`). |

### Compliance with `g4-roadmap.md` landing and rollback rules

- **Exact conflict with off-path dormancy rule (`g4-roadmap.md` line 110):** The roadmap permits merging small off-path increments only when dormant isolation is proved, and otherwise requires holding the smallest coupled stack for integrated review and deciding activation explicitly with owner approval. Because `main` (`dc228d383`) already defaults to `resident-integrated` with `causticController` active on both editor Stage and `VisitorPreviewSurface`, PR #651 **cannot claim dormant off-path isolation**: merging it directly activates CP06 frame pacing, CP08 resident GPU changes, and CP09 base-first delivery on the default path.
- **Smallest viable landing alternatives (for explicit owner decision):**
  1. **(Recommended — coupled active landing):** Authorize landing PR #651 as the smallest coupled CP06+CP08+CP09 stack onto `main` after independent CP09D review and `merge gate`, accepting the active default-path changes (which are backed by CP06/CP08/CP09C mounted evidence on both Stage and Preview).
  2. **(If owner requires CP09 base-first to stay dormant until C3):** Omit the optional `{ ids, deliver }` base requester in `caustic-controller.ts:1274` unless enabled by an internal test selector (1-line change; CP09 falls back to the sealed route while keeping all CP09 code tested). Note that CP06 (`frame-pacing.ts`) and CP08 (`scene-host.ts` / `gpu-photons/*`) remain active on the coupled default path unless separately reverted.
- **Integration with current `main`:** `feat/g4-responsive-resident-progressive` is 8 commits behind `origin/main` (`f00c22957`: PRs #652, #653, #654). Read-only `git merge-tree HEAD origin/main` confirms a **clean, conflict-free merge**.
- **Rollback:** Reverting PR #651 cleanly restores `dc228d383` with zero schema, persisted-format, or external contract migration. CP09 base-first alone can be rolled back to the sealed route by omitting the `base` argument in `caustic-controller.ts:1274`.
- **Owner landing authorization (recorded):** The owner has authorized landing the reviewed CP06, CP08, and CP09 active-path changes in PR #651 as a scoped exception to the dormant-integration sequence (`g4-roadmap.md` line 110), establishing the implementation baseline for CP10. All unresolved ledger obligations, C3 adoption requirements, CP4 restrictions, and WS7 qualification gates remain in force; no general authorization for subsequent active-path changes is implied.
- **Merge blockers vs inherited/transferred obligations:**
  - **Remaining landing step:** Mark PR #651 ready for review and pass all ready-PR CI checks and `merge gate`.
  - **Inherited / transferred obligations (not PR #651 merge blockers):** GPU trace/readback cancellation `>50 ms` (CP11 / WS7), C24 continuous interaction (deferred), CP17 returned-light deficit, Hall orbit/edit frame gaps, worker watchdog breaches, Gallery 367 ms material rebuild, Layout ~110 ms edit prep, long unread cancel messages, and Hall 1 GiB fixed-device fit.

---

## 8. Final recommendation

**Accept CP09 and proceed to CP10** (following independent review of CP09D and merge of PR #651, with CP10 starting on a fresh branch from merged `main`).

The base-first architecture is physically sound, statistically compliant with WS6 Rule 6, isolated behind a single capacity and lifecycle authority, free of the two lifecycle defects fixed in CP09D, and provides the exact committed-prefix foundation CP10 requires.
