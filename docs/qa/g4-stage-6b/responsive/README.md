# G4 CP06 and CP08: responsiveness and the resident route

Diagnostic evidence for independent review. Nothing here is a formal qualification. Base Apple M2, 16 GB, headless Chromium, observed WebGPU.

## Assignment 3C

Closure of the CP08 cancellation evidence, scratch ownership, readback host-release, false-success reporting and skyless regression-coverage items. Frozen implementation: `ed3a5f09e`. Reviewer-authored evidence and summary corrections were preserved and committed separately (`2b72c5d38`, `3f090b924`). Raw mounted cancellation trials are in [`cancel-3c.json`](./cancel-3c.json).

### Ownership model and lifetime fixes

- **Explicit token-scoped `job-scratch` ownership (`capacity.ts`, `scene-host.ts`, `scene-recipes.ts`).** `OpticalCapacity` supports `scoped(tag)`, `scratchFor(tag)`, `scratchByTag()` and `retag()` over the single shared ledger without altering UMA caps or subtracting any display baseline. Caustic allocations (`gpuPhotons`, `gpuD1`, `producing.capacity`) are tagged with `caustic:<tokenId>` (with `fallbackCausticTag()` covering background `traceAhead` work between steps). Active CPU scratch transfers explicitly on early-look `adopt` and across successive milestones via `entry.ownerTag` retagging, and `causticAllocateProduct` releases any unclaimed prior early look via `await endLook()` before starting a new allocation. `gpuView` (`gpu-resident-tile`, 65,552 CPU bytes) and `diffuse` remain unscoped. `CausticWorkerStatus` reports both worker-wide `jobScratch` and per-token `active.scratch`, `tokenScratchAtExit`, and `pendingRetirement[tokenId]`.
- **Host readback charge release on `letGo` (`resident-light.ts`, `resident-reconstruct-gpu.ts`, `scored-buffers.ts`, `kept-gather.ts`, `resident-field-gpu.ts`, `resident-d1-gpu.ts`).** Readback staging buffers are already unmapped and destroyed synchronously in `letGo`; passing `hostGone: true` releases their CPU charge at buffer destruction while retaining GPU accounting until confirmed `onSubmittedWorkDone()` retirement (or `device.lost`).
- **Mid-solve stop checkpoints and background `traceAhead` drain (`resident-light.ts`, `ws6-caustic-continuation.ts`, `scene-host.ts`).** Added `if (stopped()) return null;` checkpoints across `resident-light.ts` `solve()` phases (cutting late `gpu-resident-light` cancellation latency from 63.7–75.5 ms to under 35 ms) and drained in-flight `aheadDone` (`continuation.drain()`) before recording aborted exits so `gpu-resident-photons` and `gpu-scored-roots` finish their `finally` release before exit telemetry is sampled.

### WS5 cancellation confirmation (`ed3a5f09e`, verified WebGPU)

Prepared swaps in `Ws5MountedExhibition.svelte` apply physical mirror-rotation edits alongside flux changes so real production solves execute with reuse enabled (no production switch). `cancellation-latency.ts` strictly requires token-specific ownership evidence (`active.scratch` and `tokenScratchAtExit`, never falling back to worker-wide `jobScratch`), and preserves full request/exit/stop timestamps and post-exit clearance tracking on unconfirmed trials. `m2-responsiveness-abba.mjs` and `cancellation-summary.mjs` reject missing, negative, or contradictory observations as `inconclusive` (never `0 ms` or `message-channel-abort`).

Single targeted mounted WebGPU run (`G4_6B_CANCEL_SPAN_MS=2400`, `--cancel-only --cancel-trials=40 --no-trace`, reuse enabled, clean worktree at `ed3a5f09e`, [`cancel-3c.json`](./cancel-3c.json)):

| Measure | Result |
| --- | --- |
| Attempted / Armed / Aborted / Confirmed | `40 / 40 / 40 / 40` (**40 of 40 armed confirmed**, **0 `scratch-not-released`**, **0 `exit-not-aborted`**) |
| Armed by kind | `21 allocate`, `19 milestone` |
| Armed by scratch owner | `g4-caustic-producer` (40), `g4-scored-table` (17), `g4-scored-roots` (17), `gpu-resident-photons` (14), `g4-operator-topology` (14), `gpu-pilot-sums` (11), `gpu-scored-roots` (1), `gpu-resident-field-ops` (1), `gpu-resident-light` (1) |
| Unexplained worker CPU scratch beyond active token + display tile | **0 bytes** at arming across all 40 trials; **0 bytes** at exit across all 40 trials |
| Worker-reported request → exit (nearest-rank) | **p50 7.6 ms**, **p95 35.8 ms**, **max 40.8 ms** (limit ≤ 50 ms) |
| Poll-observed request → confirmation p95 | 35.1 ms on the page clock. Five poll durations were 0.6–1.8 ms shorter than the corresponding cross-clock worker durations. The cause is unresolved, so this series cannot serve as a strict upper bound on the reported worker times. The gate uses the worker series. |
| Token GPU scratch after exit | 17 confirmed aborts had zero GPU scratch at exit. The other 23 were observed clear on subsequent polls. Including zeros, p50 7.9 ms, p95 20.5 ms, max 23.4 ms. |
| Unrelated display tile (`gpu-resident-tile`) | 65,552 CPU bytes at all 40 confirmed exits, cleanly separated from token scratch |
| Disposition (`sabDisposition`) | `message-channel-abort` (`allPassed: true`, `maxCancelP95Ms: 35.8`, `coopCoepRequired: false`) |

### Skyless (`studio-no-d1`) regression coverage

Added `studio-no-d1-resident-light.test.ts` exercising `openCausticContinuation` + `runStep` with `route: 'studio-no-d1'` and GPU-resident `ResidentLight`: successful retrieval before CPU readback, failed retrieval withholding (`studio-light-lost`) with release, cancellation during retrieval with release, and no redundant retrieval once `LateSolve` is filled. Negative control confirmed removing the `ws6-caustic-continuation.ts` fix fails 3/3 production-route tests with `Error: light-on-gpu:cell:0`; removing `hostGone: true` in `resident-light.ts` fails both delayed-retirement tests with the exact 732-byte CPU residual (`expected 732 to be +0`).

### Checks at `ed3a5f09e`

- `svelte-check`: 0 errors. `npm run test:arch`: 298/298.
- Focused deterministic suites (`stage-6b-ws5-cancellation` 20/20, `resident-light-faults` 8/8, `studio-no-d1-resident-light` 4/4, `look-release` 1/1, `i1-scene-host` 7/7): 5/5 files, 40/40 tests.
- Fixed-design parity, GPU parity, and paired Hall/Gallery responsiveness runs from Assignment 3B (`df4ac4147`) remain applicable: 3C changes no sampling, physical model, reconstruction arithmetic, frame pacer, or layout code (only capacity scope tagging/retagging, `hostGone: true` readback release on destroyed staging buffers, `stopped()` early exits, and abort drain).

## Assignment 3B

Targeted corrections to the reviewed candidate `bb1da443b`, which stays the frozen comparison point. Comparator `c1c6ec307`. Rows are in [`runs-3b.json`](./runs-3b.json). Where this section and [Assignment 3A](#assignment-3a) differ, this one holds.

### The two responsiveness regressions

- **Hall edits: not confirmed.** The earlier measure left out gaps that began before an input window, which hid most of the comparator's. Counting every gap that overlaps one, pooled over the runs (386 and 547 gaps), comparator → candidate: p50 129 → 116, p95 163 → 168, p99 275 → 245, maximum 335 → 266 ms. Gaps with two edits occur at the start of a burst in both arms. Holding worker work that nobody waits for did not help and was not adopted.
- **Gallery cold: confirmed, one-off, cause found.** The first caustic light makes Three rebuild its materials twice. The comparator does so in two frames (133 and 233 ms). The candidate's frame pacer leaves out the tick between, so both fall in one block of about 367 ms, in 4 of 4 runs. Without the pacer the block splits again, in 2 of 2. Input p95 over the cold load was 97–228 ms in the comparator and 228–275 ms in the candidate, with equal medians. **Left as it is:** the same pacing takes Gallery orbit input from 160–198 to 72–78 ms. This is a trade-off for review.

### Hall live caustics, controls only

Two runs each at `bb1da443b`, in the order current, alternate, off, off, alternate, current. Orbit, ms.

| | Gap p50 | p95 | p99 | Input p50 | p95 | p99 | Caustic age p95 | Eye behind p95 | Exact after rest |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Current | 41 | 48 | 65–69 | 97 | 128–129 | 143–146 | 0.1 | 0 | 14–17 |
| Alternate frames | 32 | 44–45 | 52 | 83 | 111–114 | 125–141 | 34 | 0.28–0.30 m | 25–45 |
| Off | 20 | 26 | 35–40 | 47 | 68 | 78 | – | – | – |

Alternating keeps every photon and leaves edits exact: they are followed in every frame. Edit gaps show no gain in any mode (p95 156–166, 169–195 and 162–182). Frames that do cast still set the p95, which stays over 33.3 ms. **Not adopted.**

### Worker tasks over 32 ms, Hall cold, one run each

Every dedicated worker, named by its script. Count, total and longest in ms.

| Worker | Comparator | `bb1da443b` | After the splits |
| --- | ---: | ---: | ---: |
| Optical scene | 87, 7,980, 773 | 39, 1,781, 96 | 41, 1,879, 83 |
| Two tile helpers | 14, 2,876, 357 | 3, 123, 44 | 4, 163, 49 |
| Surface | 4, 14,509, 4,788 | 5, 11,050, 3,602 | 4, 15,064, 4,984 |
| Geographic sky | 6, 2,155, 1,899 | 4, 1,580, 1,404 | 6, 1,969, 1,683 |
| Aerial | 1, 1,972, 1,972 | 2, 1,298, 1,263 | 1, 1,674, 1,674 |
| Atlas | 3, 591, 290 | 3, 506, 255 | 3, 700, 355 |

The optical worker is no regression against the comparator. The long tasks of the last four are start-up work in all arms. Packing of patch references and the slots of the accuracy checks now pause. One run each shows **no clear gain** from that. The zero-breach target is **not met**. An earlier trace also counted tasks of 120–250 ms in the tile helpers every 2 s. Those came from its own profiler.

### Cancellation by prepared swap

- **The approved WS5 gate produced no valid result.** Reuse answers a swap in 0.15–0.3 s, while the scheduled delay can reach 28 s. The one arm in 40 trials saw 65,552 CPU bytes across the worker, exactly the display tile size. No trial confirmed. The backend reported null and the run failed. The summary incorrectly converted the missing p95 to 0 ms and claimed success for the cancellation mechanism.
- **Diagnostic with reuse disabled in a scratch copy.** All 40 prepared swaps aborted the observed token. Time to worker exit was 4.2 ms at p50, **28.0 ms at p95** and 50.2 ms maximum. The diagnostic armed on an active token without checking its scratch. Six arms saw just 65,552 CPU bytes across the worker. The display tile held 65,552 bytes at 39 exits and was absent at one. Three exits still showed CPU charges under `gpu-resident-light` (2,692, 4,380 and 4,380 bytes), including the exit without the tile. The owner breakdown cannot identify individual tokens. The matched comparator diagnostic timed out.
- An independent fake-device probe blocked queue retirement after unmap. After releasing the light and clearing the solver, the workshop still charged 732 CPU bytes and 3,276 GPU bytes. Both cleared on retirement. This demonstrates a possible cause of the residual charges. The mounted trials lack the per-token release times needed to verify it.
- The stages measured under 3A (preparation of the edit, dispatch, CPU release, GPU retirement) stand as separate measurements.

### Fixed on the way: no caustics without a sky

On the `studio-no-d1` route the host read the light before it was brought from the GPU. The saved WS5 initial-settle logs for the comparator and the pre-fix implementation both report `worker-caustic-error: light-on-gpu:cell:32764`. After the fix, the mounted WS5 scene published. No unit test covers the fix.

### Support by ID

The replay checked partial replicate coverage by ID across 275,421 objectives and all eight Hall sources. It did not independently recompute pilot expectations, frozen targets or the final error decision. No forward slot value changed. Counts changed in 2,175 objectives. Partly lit objectives fell from 260,763 to 260,760. Six left and three entered.

| | Objectives |
| --- | --- |
| Leave | The three channels of the west cross-wall `flux:display-footprint` (0.25, −63, −3), and the three `flux:base-tile` channels of its cell `v1-cell-dfce07c6hzgkhnx689fd17`, all of `hall-west-fixture` |
| Enter | The three `flux:base-tile` channels of `v1-cell-c3208d3ahxz3i90h24a1aa`, of `hall-lamp-west` |

In the production terminal summaries only `flux:display-footprint` changed, with unsupported objectives falling from 101,168 to 101,165. `flux:base-tile` kept 4,881 missed and 120,997 unsupported. Equal family totals cannot rule out offsetting changes to individual base tiles.

### Decisions

- **CP17** owns returned light. The transfer and its [closure criteria](../../../plans/t2-light-and-form/g4-ledger.md#returned-light-transfer) are approved.
- **C24** stays deferred and unchanged.

### Remaining, and who should own it

| Limit | Origin | Proposed owner |
| --- | --- | --- |
| Hall orbit and edit gap p95 over 33.3 ms, and orbit over 110% of G4 off | Inherited | Live caustics, a decision for review |
| Edits hold the page about 110 ms, mostly in Layout | Inherited | Layout |
| Start-up tasks of 1–5 s in the surface, sky and aerial workers | Inherited | Sky and surface preparation |
| Optical worker tasks over 32 ms | Inherited, reduced | CP09 |
| An edit drops the old light 14–19 s before the new is ready | Inherited | CP09 |
| One block of 367 ms in a Gallery cold load | Candidate | A decision for review |
| WS5 cancellation gate no longer measures | Inherited from reuse and the resident display | Owner of the gate. A change needs approval |
| Readback CPU charge at 3 of 40 exits | No matched comparator result | CP08 |

### Acceptance at `df4ac4147`

One matched run each, clean checkouts on AC power, comparator → candidate, ms. Inputs are timed to GPU done.

To reproduce the gap columns, use `RAW=1`. Sort finite frame completion times and keep the first, then each completion more than 2 ms after the last kept one. Count each consecutive gap once at its full length if it overlaps any input span. Use nearest rank. The harness's built-in `presentGap` instead requires both ends inside one span. For Hall edits that gives 131.2 → 143.0 ms at p95, while the overlap calculation gives 170.6 → 162.1 ms. Input percentiles come directly from the harness.

| Step | Input p50 | Input p95 | Gap p50 | Gap p95 | Longest gap |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hall orbit | 222 → 96 | 251 → 126 | 41 → 41 | 48 → 47 | 104 → 68 |
| Hall edit | 481 → 410 | 592 → 576 | 121 → 130 | 171 → 162 | 245 → 298 |
| Hall cold | 22 → 25 | 38 → 64 | 17 → 17 | 26 → 26 | 1084 → 1035 |
| Gallery orbit | 163 → 72 | 180 → 90 | 30 → 29 | 35 → 34 | 263 → 334 |
| Gallery edit | 267 → 111 | 299 → 137 | 31 → 30 | 69 → 57 | 132 → 88 |
| Gallery cold | 23 → 24 | 231 → 239 | 17 → 17 | 22 → 22 | 1180 → 1186 |

Caustic light is shown after 52.0 → 43.3 s in Hall and 28.7 → 26.5 s in Gallery. Single runs: the longest gaps and the Hall edit differences are within what runs differ by. The Gallery cold p95 came out level here, and was worse in most of the earlier runs.

- **Fixed design** (`ccb7cfba5`, which differs from the candidate in type annotations alone): Gallery cold and move, Hall cold. Against the comparator only `planKey` and `forward/slots` differ, as under 3A. All terminal evidence and final draws are present.
- **GPU parity**, partial (same commit): `certify,balance,retain,resident,display,light` over samples and Gallery pass.
- **Mounted** preview, epoch and interaction: 105 of 105, diagnostic, from a clean checkout. Witnesses 10 of 10.
- Types, lint, harness, build, architecture, and fast 10,088 pass.

Earlier acceptance runs of this batch are discarded: the comparator's checkout still held a scratch edit that switched reuse off, and part of them ran on battery.

## Assignment 3A

The candidate that review rated 7.5/10. [Assignment 3B](#assignment-3b) replaces what it says of edit gaps, the Gallery cold load, worker tasks, support by ID and CP17. Everything from [First submission](#first-submission) on describes the head that review rejected, and is kept as corrected by that review.

- **Comparator:** `c1c6ec307`. **Frozen candidate:** `bb1da443b`. Evidence and documents alone follow it.
- **Rows:** [`runs-3a.json`](./runs-3a.json). Rows name their own commit where it is earlier than the frozen one.

### Fixed design

Reuse and repair off, every step complete with a final draw and terminal evidence in both arms. Every stored list is compared by count and digest.

| Step | Lists | Lists that differ | Met / missed / unsupported, comparator → candidate |
| --- | ---: | --- | --- |
| Gallery, cold | 35 | `planKey`, `forward/slots` of five sources | 1824 / 6285 / 130255, same |
| Gallery, move | 35 | `planKey`, `forward/slots` of three lamps | 1821 / 6391 / 130164, same |
| Hall, cold | 37 | `planKey`, `forward/slots` of five sources | 12185 → **12188** / 12596 / 250535 → **250532** |

`forward/slots` counts the distinct roots that lit each goal in each replicate. The comparator counted too few when a goal arrived after its roots had been scored (`d9e167dd5`). Independent review compared all eight Hall forward slot files from the two cold runs. Values, slot numbers and objective IDs agree. Counts increased in 2,262 source slots and decreased in none. The unsupported count fell only in `flux:display-footprint`. Only the three channels of the west cross-wall footprint (0.25, −63, −3) lost their last partial-replicate flag in that family. For `hall-west-fixture` the counts changed from [3,4,5,1,2,2,0,5] to [3,4,5,1,2,2,1,5]. This accounts for the net change at the family level. The [replay by ID](#support-by-id) was done under 3B.

All 11 resident reports have zero early-versus-late count differences and zero single-root replay differences. The CPU comparison of root signatures uses a multiset per replicate and allows numerical differences. The final Gallery run has two unmatched signatures for sun and eight for the centre lamp. The 33 repair reports compare repaired with fresh counts. Removing overflow handling fails a negative control.

**Not covered:** a Hall move, which crashes the comparator's page in this diagnostic, and the CPU and stochastic modes in Hall.

### Interaction

Edits and orbit are separate steps. An input is matched with the first frame drawn from its pose or a later one. Three runs of each arm in Hall, two in Gallery. Ranges over the runs, ms unless stated.

| World, measure | Comparator | Candidate |
| --- | ---: | ---: |
| Hall orbit, input → GPU done p50 | 209–219 | **96–98** |
| Hall orbit, p95 | 245–252 | **125–128** |
| Hall orbit, present gap p95 | 48–51 | 46–47 |
| Hall edit, input → GPU done p50 | 527–530 | 427–491 |
| Hall edit, present gap p50 / p95, same-time frames merged | 133–134 / 149–155 | 108–128 / **125–181** |
| Hall cold, light shown / settled, s | 49–50 / 57–58 | 41–42 / 49–50 |
| Gallery orbit, input → GPU done p50 | 160–198 | **72–78** |
| Gallery orbit, present gap p95 | 36–46 | 34–35 |
| Gallery edit, input → GPU done p50 | 259–262 | **112–114** |
| Gallery cold, input → GPU done p95 | 117–129 | **237–243** |
| Gallery cold, light shown / settled, s | 29 / 33 | 26–27 / 31 |

Matched Hall orbit controls at `9266d934a`, one run each without live caustics and without G4: present gap p95 is 46–53 with everything, 29 without live caustics and 24 without G4. This isolates a substantial orbit cost. It does not predict the p95 of alternating updates.

### Cancellation, Hall

40 of 40 stopped solves were confirmed (`774191a6d`, with temporary timing marks in the worker). From posting the cancellation message to worker exit with CPU scratch released, nearest-rank p95 was **30.4 ms**, maximum 114 ms. The slowest spent 100 ms between posting and observed stop. From triggering the edit including page preparation, the probe reports p50 199 and p95 264 ms (nearest-rank p95 262.7 ms). The adopted WS5 gate times a prepared swap through worker exit. Neither diagnostic reproduces that trigger. Memory on the GPU follows later, 95–690 ms seen. An earlier run had one exit of 260 ms with no cause found. It did not recur in the next 80.

### Worker tasks over 32 ms, Hall cold, one run each (intermediate and frozen builds)

| | Count | Total, ms | Longest, ms |
| --- | ---: | ---: | ---: |
| Intermediate `c425cf695` | 62 | 4,701 | 449 |
| Candidate | 33 | 1,519 | 69 |

The table selects the dedicated thread with the most long tasks in each trace. The earlier trace (`hq-cand`) is not the comparator. Across all dedicated threads the frozen trace (`hq8-cand`) contains 69 tasks over 32 ms, including two other threads with 13 each and maxima of 201 and 211 ms. Attribute these tasks to workers and phases before applying the optical watchdog. The [matched comparator](#worker-tasks-over-32-ms-hall-cold-one-run-each) was traced under 3B. The zero-breach target is **not met**. Four of the 33 are mostly garbage collection. The display update mutates light after it begins and has no safe place to pause yet. The rest are many small causes.

### Recovery and ownership

- **Repeated relay failure:** light is withheld as `relay-failed`, a real edit starts a fourth solve, and caustics and terminal evidence return without a crash. One Gallery run.
- **Coarse parents:** five steps over Gallery Stage and Preview, cold and edited, and Hall Stage cold. The 16–19 GPU buffers of each light are unchanged from installation to release, and release follows the replacement's installation. No draw of a wrong epoch. An overwritten word is caught.
- **Limit:** an edit releases the old World's light in the worker 14–19 s before the new one is ready, in both arms.

### Inherited residuals

1. Hall orbit and edit p95 gaps exceed 33.3 ms. Only orbit was slower than 110% of the recorded G4-off control. The single G4-off edit p95 was 356.6 ms after merging. Neither comparison establishes formal qualification.
2. Worker tasks over 32 ms remain open. The comparator has more of them, as 3B measured.
3. The old light goes before the new one is ready after an edit.
4. An edit holds the page for about 110 ms in Hall, most of it in the Layout compiler.
5. Mapped bytes and peak GPU memory in Hall are about the same: 170.5 and 177.5 MB mapped in the two arms, and a peak of 1,565 MB in both.

### Possible candidate regressions, as submitted

Both were [examined under 3B](#the-two-responsiveness-regressions).

1. Hall edits: present gap p95 was worse in two runs of three (176 and 181 against 149–155 ms). Each rests on about 55 gaps, and three or four of them decide it. The median is better in all three.
2. Gallery cold: input p95 was worse in both runs (237–243 against 117–129 ms). Both arms have the same stalls of about 0.4 and 1.2 s. More inputs fell in waits over 100 ms in the candidate (88 and 59, against 53 and 29). Cause not established.

### Proposed transfers

- **Returned light to CP17.** Approved in principle on condition of fixed-physics parity. The [closure criteria](../../../plans/t2-light-and-form/g4-ledger.md#returned-light-transfer) were approved after this review.
- **C24** is unchanged and its experiment is deferred.

### Checks

At `bb1da443b`: types, lint, docs, harness, build, architecture 298, fast 10,088, witnesses 10 of 10, and GPU parity for `certify,balance,retain,resident,display,light` over samples and Gallery. Mounted preview, epoch and interaction: 105 of 105 (diagnostic), from a clean checkout of the same commit.

### Reproduce

`ED` is the editor of a clean checkout of the arm. Put `node tools/qualification/coord.mjs run --class=gpu-timing --owner=review --label=3a --` before each.

```bash
OUT=/tmp/g4 WORLD=hall SETTLE=cold STEPS=cold,edit,orbit node apps/editor/tests/e2e/g4-stage-6b/responsive/responsive.mjs candidate
```

```bash
OUT=/tmp/g4 WORLD=hall SETTLE=cold STEPS=cold,cancel TRIALS=40 node apps/editor/tests/e2e/g4-stage-6b/responsive/responsive.mjs cancel
```

```bash
SETTLE=1 REUSE=off REPAIR=off DIGEST=slots LIMIT=240 STEPS=cold,move OUT=/tmp/g4 ED=$PWD/apps/editor node broad-research/constructive-optics/g4-transport-experiments/live-timeline/live-timeline.mjs fixed
```

`LIVE=off` and `G4=off` give the controls of the first command. For Hall, the last one takes `'LOAD={"variant":"hall"}' POSE=hall CAMERA=hallLower STEPS=cold`.

## First submission

- **Comparator:** `c1c6ec307`.
- **Timed candidate:** `d719f50d7`, rebased without a change of patch to `5ac75c755`. The `who-*` rows were timed at `5ac75c755`, with the corrected labels of `d31b6f916`.
- **Rows:** [`runs.json`](./runs.json) has every run of the final paired set, with its load at the start. Three runs of each arm in Hall, two in Gallery.

## Result

Medians, comparator → candidate. The probe pairs the first pending pointer move with the next canvas submission and times its queue completion callback. It does not verify which pose or surface was drawn. “Present gap” below measures gaps between those callbacks within motion spans. The drag combines up to four seconds of concurrent edits with eight seconds of orbit after the edit.

Polling begins **after** input. “Generation observed” means a generation ID was present. “Stopped and shown” requires published status, an idle caustic controller and G3 shown. Neither proves a current final draw or terminal accuracy. The original final run snapshots for cold, drag and reverse report `missing-sampled-strata` in Gallery and `field-noise-missed` in Hall in both arms.

| World, step | Generation observed, s | Stopped and shown, s | Input → done p50, ms | p95, ms | Present gap p95, ms | Longest gap, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Hall, cold | 45.2 → 41.9 | 51.3 → 46.9 | 23 → 24 | 60 → 60 | 27 → 25 | 1321 → 953 |
| Hall, drag | 40.8 → 36.7 | 47.2 → 41.9 | **240 → 114** | 368 → 374 | **121 → 130** | **188 → 247** |
| Hall, reverse | 14.6 → 14.3 | 17.5 → 17.1 | 237 → 111 | 255 → 130 | 48 → 45 | 89 → 83 |
| Hall, Preview | 9.6 → 9.5 | 13.2 → 11.9 | 33 → 31 | 84 → 65 | 26 → 25 | 104 → 98 |
| Hall, Stage | 9.5 → 9.2 | 12.3 → 12.5 | 40 → 32 | 103 → 68 | 27 → 24 | 95 → 86 |
| Gallery, cold | 27.5 → 25.4 | 30.4 → 28.0 | 25 → 27 | 105 → 57 | 27 → 22 | 1420 → 358 |
| Gallery, drag | 26.0 → 26.3 | 28.8 → 28.9 | **186 → 91** | 263 → 120 | 60 → 56 | 102 → 72 |
| Gallery, reverse | 12.0 → 12.5 | 13.0 → 13.5 | 177 → 94 | 191 → 116 | 38 → 42 | 48 → 50 |
| Gallery, Preview | 9.7 → 9.9 | 10.2 → 11.5 | 32 → 29 | 39 → 38 | 23 → 24 | 92 → 106 |
| Gallery, Stage | 9.4 → 9.6 | 10.2 → 10.7 | 32 → 29 | 42 → 39 | 22 → 23 | 69 → 93 |

**Worse than the comparator:** the present gaps of a Hall drag, and the Gallery's settling after a change of view (0.5–1.3 s, two runs, one of them slow throughout). No draw of a wrong epoch in any run.

## Fixed design remained incomplete

With reuse and repair off, the Gallery cold and move records agree on flux, field pilots, cells and ray counts at a non-final milestone. Both processes exited 1. The [last event of each step](./fixed-design-last-events.json), extracted from the original `timeline.json` events and companion `arm.json` raw rows, shows `worker-caustic-error` with a retained non-final publication, zero finals and null accuracy. Field noise and terminal results were absent. The exception's underlying cause is unresolved.

`QUICK=1` skipped screenshots. The timeout was waiting for the worker's terminal replicate inventory at `/__capture`. Neither terminal parity nor pixel parity was established.

GPU parity, `certify,balance,retain,resident,display,light` over `samples,gallery`, passes. Other parts and Worlds were not run.

## Resources

| | Comparator | Candidate |
| --- | ---: | ---: |
| Hall cold: mapped / written / peak GPU buffers, MB | 174 / 507 / 1312 | 174 / 507 / **1347** |
| Hall cold + drag | 392 / 862 / 1620 | 411 / 864 / 1620 |
| Gallery cold | 94 / 317 / 789 | 95 / 317 / **818** |
| Gallery cold + drag | 242 / 573 / 944 | 242 / 574 / 944 |
| First ordinary return in a draw, Gallery cold, s | 22.7, 23.3 | 21.5, 22.1 |
| Kept planning on the CPU, Gallery, MB | 234 | 61 |

**Mapped bytes did not fall.** Most of them are root counts by goal and replicate, which support is judged by, the root notes that repair needs, and tallies that the GPU has already summed. None was shown to be redundant. Judging support on the device would remove the largest, and is a change of the evidence contract.

Worker heap on a Hall cold + drag peaks at 1,316 MB in use. The comparator was not measured the same way.

## Faults

| Fault | Result |
| --- | --- |
| Before installation, Stage and Preview | Light is shown, and again after a move |
| After installation, Stage and Preview | Withheld as `worker-delivery-error`. Both bindings then draw without a generation. Not lit again within the limit. Stage on the comparator does the same. Recovery by a later edit was **not** tested mounted |
| GPU process lost at rest, or once in mid-solve | Recovers, both arms |
| Lost again in mid-solve, after an earlier loss | Never lit within 150 s, **both arms**. Cause unknown |
| World released while its light waits for room | Hung 2 of 3 Hall drags at `17904322d`. Fixed in `fc21cc587`, with a test that fails without it. 25 of 25 completed drags settled since |

## Limits

- A drag misses the 33.3 ms present p95 on both Worlds, in both arms. The suggested 120 ms live-caustic cost lacks a per-edit attribution trace. No matched final G4-off arm is included. The 10% rule is **not** established for Hall.
- GPU pieces exceed 25 ms in both arms: p99 reaches 80 ms in the comparator and 144 ms in the candidate. The measure includes page draws, so it does not say whose pieces they are.
- Cancellation to release of scratch (50 ms) and the 32 ms worker slice were not measured here.
- One pass stalls for 0.3–1.6 s near the start in every arm, G4 off included. Cause unproven.
- One probe run of the candidate and one of the comparator died on an error in the probe's own process. The message was lost, and it did not recur.
- In `runs.json` only `who-*` rows say who used the GPU while a hand moved. These are callback intervals attributed by submitter, including page delays. Every Hall drag attribution row reports zero frame time despite hundreds of frame callbacks. The split cannot establish GPU execution cost.

## Reproduce

From the repository root. `ED` is the editor of a second checkout at the comparator.

```bash
OUT=/tmp/g4 WORLD=hall LIMIT=90 node tools/qualification/coord.mjs run --class=gpu-timing --owner=review --label=responsive -- node apps/editor/tests/e2e/g4-stage-6b/responsive/responsive.mjs candidate
```

```bash
ONLY=certify,balance,retain,resident,display,light WORLDS=samples,gallery node apps/editor/tests/e2e/g4-stage-6b/gpu-photons/photons.mjs
```

```bash
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs --mechanism=preview,epoch,interaction --diagnostic
```

Faults and the fixed-design records come from [`live-timeline.mjs`](../../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/live-timeline.mjs): `FAULT=before|after DRAWS=1 QUICK=1 STEPS=cold,move`, with `SURFACE=preview` for the Preview, and `REUSE=off REPAIR=off QUICK=1 CAPTURE=1 STEPS=cold,move`. For terminal diagnosis also set `SETTLE=1` and inspect the failure reason and final draw before comparing any values.
