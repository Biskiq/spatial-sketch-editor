# G4 CP06 and CP08: responsiveness and the resident route

Diagnostic evidence for independent review. Nothing here is a formal qualification. Base Apple M2, 16 GB, headless Chromium, observed WebGPU.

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
