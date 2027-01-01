# G4 CP06 and CP08: responsiveness and the resident route

Diagnostic evidence for independent review. Nothing here is a formal qualification. Base Apple M2, 16 GB, headless Chromium, observed WebGPU.

## Assignment 3A

The corrected candidate, for independent review. Everything from [First submission](#first-submission) on describes the head that review rejected, and is kept as corrected by that review.

- **Comparator:** `c1c6ec307`. **Frozen candidate:** `bb1da443b`. Evidence and documents alone follow it.
- **Rows:** [`runs-3a.json`](./runs-3a.json). Rows name their own commit where it is earlier than the frozen one.

### Fixed design

Reuse and repair off, every step complete with a final draw and terminal evidence in both arms. Every stored list is compared by count and digest.

| Step | Lists | Lists that differ | Met / missed / unsupported, comparator → candidate |
| --- | ---: | --- | --- |
| Gallery, cold | 35 | `planKey`, `forward/slots` of five sources | 1824 / 6285 / 130255, same |
| Gallery, move | 35 | `planKey`, `forward/slots` of three lamps | 1821 / 6391 / 130164, same |
| Hall, cold | 37 | `planKey`, `forward/slots` of five sources | 12185 → **12188** / 12596 / 250535 → **250532** |

`forward/slots` counts the distinct roots that lit each goal in each replicate. The comparator counted too few when a goal arrived after its roots had been scored (`d9e167dd5`). Independent review compared all eight Hall forward slot files from the two cold runs. Values, slot numbers and objective IDs agree. Counts increased in 2,262 source slots and decreased in none. The unsupported count fell only in `flux:display-footprint`. Only the three channels of the west cross-wall footprint (0.25, −63, −3) lost their last partial-replicate flag in that family. For `hall-west-fixture` the counts changed from [3,4,5,1,2,2,0,5] to [3,4,5,1,2,2,1,5]. This accounts for the net change at the family level. A counterfactual replay of the complete decision by ID remains outstanding.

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

The table selects the dedicated thread with the most long tasks in each trace. The earlier trace (`hq-cand`) is not the comparator. Across all dedicated threads the frozen trace (`hq8-cand`) contains 69 tasks over 32 ms, including two other threads with 13 each and maxima of 201 and 211 ms. Attribute these tasks to workers and phases before applying the optical watchdog. A matched comparator trace is missing. The zero-breach target is **not met**. Four of the 33 are mostly garbage collection. The display update mutates light after it begins and has no safe place to pause yet. The rest are many small causes.

### Recovery and ownership

- **Repeated relay failure:** light is withheld as `relay-failed`, a real edit starts a fourth solve, and caustics and terminal evidence return without a crash. One Gallery run.
- **Coarse parents:** five steps over Gallery Stage and Preview, cold and edited, and Hall Stage cold. The 16–19 GPU buffers of each light are unchanged from installation to release, and release follows the replacement's installation. No draw of a wrong epoch. An overwritten word is caught.
- **Limit:** an edit releases the old World's light in the worker 14–19 s before the new one is ready, in both arms.

### Inherited residuals

1. Hall orbit and edit p95 gaps exceed 33.3 ms. Only orbit was slower than 110% of the recorded G4-off control. The single G4-off edit p95 was 356.6 ms after merging. Neither comparison establishes formal qualification.
2. Worker tasks over 32 ms remain open. Their status relative to the comparator is unverified.
3. The old light goes before the new one is ready after an edit.
4. An edit holds the page for about 110 ms in Hall, most of it in the Layout compiler.
5. Mapped bytes and peak GPU memory in Hall are about the same: 170.5 and 177.5 MB mapped in the two arms, and a peak of 1,565 MB in both.

### Possible candidate regressions

1. Hall edits: present gap p95 was worse in two runs of three (176 and 181 against 149–155 ms). Each rests on about 55 gaps, and three or four of them decide it. The median is better in all three.
2. Gallery cold: input p95 was worse in both runs (237–243 against 117–129 ms). Both arms have the same stalls of about 0.4 and 1.2 s. More inputs fell in waits over 100 ms in the candidate (88 and 59, against 53 and 29). Cause not established.

### Proposed transfers

- **Returned light to CP17.** Approved in principle on condition of fixed-physics parity. The [closure criteria](../../../plans/t2-light-and-form/g4-ledger.md#returned-light-transfer) are still proposed.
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
