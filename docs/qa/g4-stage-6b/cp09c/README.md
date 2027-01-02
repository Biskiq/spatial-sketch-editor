# CP09C · base first, then extend the same solve

**Status: complete, awaiting independent review.** CP09D has not started.

| | |
| --- | --- |
| Accepted control | `ba41a2142` (CP09B evidence head) |
| Frozen implementation | `f0cb86360` (`apps/editor/src` tree `132666b1`) |
| Comparison run on | `455a2dddc` (tree `b8f77e10`) |
| Records | [`cp09c-runs.json`](./cp09c-runs.json), each with the SHA-256 of its raw file |
| Machine | MacBook Air M2, 16 GB, Metal WebGPU, on mains power |

`f0cb86360` differs from the compared tree in one thing: what a **cancelled** allocation job releases
before it exits. No solve that runs to its end takes that path, so the comparison is kept.

## Architecture

- The base solve runs inside the allocate product, under one token and capacity owner. The worker
  adopts the early look as a provisional continuation and runs step 0 while the fine plan is made.
- The controller installs the base from a progress page, then extends the same continuation on the
  full plan (`ws6-base`, then `ws6-base-extended`). The complete receiver gather is kept.
- What a base commits to is fixed before its first root is drawn. The planner reads free capacity
  before the base begins, so the base cannot change the plan.
- A base is never limited, settled, reused or handed over.

| Case | Result | Label or reason |
| --- | --- | --- |
| Base refused or failed in the worker | Sealed route; the early look is lost | `ws6-base-refused:<reason>` |
| Extension refused or failed, plan complete | Sealed route from the full plan | `ws6-base-fallback` |
| No plan | Base stays, marked provisional, retried later | `ws6-base-only` |
| Physical-law failure, from the planner or the extension | Base withdrawn, not traced again | kept as failed |
| Refused at delivery admission | Generation released once | |

Owners: `g4/ws6-base-first.ts`, `g4/ws6-delivery.ts`, `g4/ws6-caustic-continuation.ts` (`extend`),
`g4/caustic-controller.ts`, `optics/scene-host.ts`.

The CP09B reviewer changes are verified in `49051c892` (18/18; with the source restored, exactly the
new test fails). `scoredOfBlock` has no production caller.

## Light after an edit

Three balanced rounds ([`compare.sh`](./compare.sh)), 36 runs, all accepted. Median seconds, range in
brackets. "No trace-ahead" is the control with background tracing switched off. First current light
is also how long an edit goes without useful light.

**First current light drawn**

| World, step | Control | No trace-ahead | CP09C |
| --- | --- | --- | --- |
| Gallery cold | 24.5 (24.2–26.5) | 24.0 (22.8–26.9) | 22.8 (22.2–23.9) |
| Gallery edit | 17.0 (16.0–17.3) | 17.2 (15.8–17.2) | 15.1 (15.0–16.3) |
| Gallery superseding edit | 17.4 (16.3–22.3) | 16.3 (15.7–17.8) | 15.4 (14.4–15.6) |
| Hall cold | 41.4 (41.0–42.9) | 40.5 (40.0–43.9) | 40.8 (39.0–41.9) |
| Hall edit | 28.3 (26.6–28.4) | 26.0 (24.9–28.4) | 26.3 (23.8–26.9) |
| Hall superseding edit | 29.1 (27.5–29.8) | 28.1 (25.9–30.0) | 25.1 (24.6–28.1) |

**Settled**

| World, step | Control | No trace-ahead | CP09C |
| --- | --- | --- | --- |
| Gallery cold | 29.4 (29.2–31.9) | 29.9 (28.4–32.9) | 29.3 (29.1–30.7) |
| Gallery edit | 22.1 (21.1–22.9) | 22.9 (21.5–23.3) | 21.8 (21.1–22.5) |
| Gallery superseding edit | 22.8 (21.8–28.6) | 22.1 (21.6–23.8) | 22.6 (20.9–22.6) |
| Hall cold | 50.0 (49.6–52.0) | 50.3 (49.1–54.1) | **53.8 (50.3–54.4)** |
| Hall edit | 37.7 (35.7–38.4) | 36.7 (34.3–38.6) | 39.3 (35.0–39.4) |
| Hall superseding edit | 39.4 (36.7–39.6) | 38.5 (35.8–40.6) | 37.6 (36.6–41.6) |

- Against the control, light after an edit comes about 2 s sooner in Gallery and 2–4 s in Hall.
- Against the control without trace-ahead the gain is 0.9–2.1 s in Gallery and 3 s on Hall's
  superseding edit. **On Hall's cold load and first edit there is none.**
- Hall's cold load settles 3.8 s later by the median. The ranges overlap.
- Worker silence on Hall's superseding edit: median 405 ms against 315 ms (ranges 243–608 and
  273–421).

### A hand on the view

| Hall, edit then rest | Control | No trace-ahead | CP09C |
| --- | --- | --- | --- |
| Edit to frame, p50 / p95, ms | 526 / 601 | 510 / 578 | 456 / 530 |

Orbit latency is the same in all arms (Gallery p95 about 91 ms, Hall about 127 ms). Gallery's cold
input p95 is noisy: 250, 108 and 253 ms.

Page stalls over 80 ms around each publication, with no input (from the comparison records):

| Publication | Worst, Gallery / Hall |
| --- | --- |
| CP09C base (first light), in 18 of 18 | 189 / 205 ms |
| Control first light | 182 / 211 ms |
| CP09C extended light (second), 18 runs | none over 80 ms |

**Not measured: light landing under a moving hand.** With the view turned without a pause, neither
arm settles an edit's light within 150 s (Gallery's first new generation comes after about 64 s, Hall
has none), so nothing lands to be measured. This is the same in the control. Hitches under 80 ms and
input latency at the instant of publication are unmeasured.

## Equivalence

In all six World and step combinations, the three rounds of all three arms end with one and the same
status, reason, terminal evidence and five linear probe readings: `limited` with
`missing-sampled-strata` (Gallery) and `field-noise-missed` (Hall). CP09C differs only by its
`ws6-base` labels. Deferred scoring is charged to the store and given back; lost, short and mistaken
records are refused in `cp3-scored-support.test.ts`.

## Hall capacity

Cold peak GPU: 1,566,462,672 B against the control's 1,564,157,072 B (+2.3 MB); CPU 1,096,789,930
against 1,096,681,250 B. No refusal. The largest holders are the same in both arms (direct-gather
scratch 408 MB, display rays 211, resident photons 193, resident light, canvas, kept gather).

The limit had grown to 2.10 GB (control 2.52 GB) before that peak. CP09B's deficit of 9,453,580 B
was against a 1,073,741,824 B limit, which the control's own peak also exceeds. Why CP09B's driver
stayed at that limit, and whether either order fits a machine that cannot grow past it, is **not
established**.

## Faults (mounted, frozen tree)

| Fault | Outcome | Final probes |
| --- | --- | --- |
| Fine plan held 20 s in the planner | Base drawn at 22.2 s, plan at 30.2 s (Hall: 39.2, 41.7) | Equal |
| One base source 20 s late (`sun`) | Six others traced by 12.8 s; **nothing drawn** until 36.2 s | Equal |
| Base refused | Sealed route, settled 30.9 s | Equal |
| Extension refused | Fallback, settled 36.8 s | Equal |
| No room for the extension | Fallback, settled 36.2 s | Equal |
| GPU fails on the first extension source | Extends, source replayed, settled 37.0 s | Equal to the control with the same fault |
| Worker relay broken as the base is drawn | Base withdrawn, sealed route; about 14 s without light; settled 42.6 s | Equal (one differs in the 7th digit) |
| Base's sampling stream perturbed | Base probes differ at 4 of 5; **plan identical** | Equal |

## Cancellation

**At random times**, Hall, 40 trials a run: all confirmed and CPU scratch released (limit p95 50 ms).

| Run | p95 | Max |
| --- | --- | --- |
| CP09C frozen tree | 32.9 ms | 134 ms |
| CP09C earlier trees, two runs | 28.5 and 44.2 ms | 343 and 77 ms |
| Control | 25.2 ms | 84 ms |

All these trials landed in the allocate phase. The control run is the earlier one: its sources and
the measured step are unchanged. The frozen-tree run had load averages up to 9.

The 343 ms outlier was 335 ms in which the worker had not read the cancel message; it left quickly
once it had. Today's 134 ms is the same stage. The control's worst there is 80 ms. Whether CP09C
makes long unread stretches likelier is **not established**.

**With the base on screen**, Hall, 2 trials a state, entry confirmed by a mark:

| State | Exit after the worker sees the cancel | Of its own still charged at exit |
| --- | --- | --- |
| Plan pending | 16–20 ms | nothing |
| Extension admission | 1.3–1.4 s | buffers of the trace in flight |
| Appended roots being traced | 1.4 s | buffers of the trace in flight |
| Final reconstruction | 0.2–0.3 s | nothing in one; a 17 KB read buffer in the other |

No light of the World that was left was shown afterwards, and held bytes did not grow between trials.

- **Fixed here (`f0cb86360`):** with the plan pending, the job exited while its base's continuation,
  about 180 MB of CPU memory, was still charged to it. The trial failed before and passes after.
- **Inherited, not fixed:** a GPU trace of a source that is under way ends before the worker leaves.
  The control, cancelled while tracing ahead, took 0.6 and 1.5 s and left the same buffers. The 50 ms
  limit has not covered this state in either. The read buffer is in `gather-tracer.ts`, which CP09C
  does not change.

Deterministic cover: `base-release-anywhere.test.ts` lets a shown base go while the plan is awaited,
while each appended trace is on the GPU and at points from admission to final reconstruction;
`base-extension-stop.test.ts` stops the extending job.

## Device loss

An edit after device loss stalled in 7 of 22 earlier CP09C runs (control 0 of 10): a device given up
with its canvas was counted as a shortage of GPU memory, which halved the budget. Fixed in
`272378d2f`, with `device-room.test.ts`. Since then 14 of 14 full sequences and 3 of 3 on the frozen
tree are clean; the last edit settles in 20.9–22.6 s.

The detached Preview shows the base first and extends it (one run; settled 26.6 s, control 25.8 s).

## Checks

G4, optics and GPU-view tests: 191 files, 1,669 passed. `test:arch`: 298 passed. `svelte-check`: 0
errors, 17 existing warnings. Biome: no errors.

## Open

- Light landing under a moving hand is unmeasured (above).
- Cancel during an in-flight trace takes up to 1.5 s, in CP09C and in the control.
- The long unread cancel message is unattributed.
- Hall on a fixed 1 GiB budget is unmeasured.
- Hall's cold settle is later by the median; three runs an arm do not settle by how much.

## Recommendation

Ready for independent CP09C review. A further 90-minute campaign is not justified: paired timings,
probes, terminal reports, faults, cancellation and device loss are covered above, and none of the
open items would be answered by repeating them.

For CP09D: correctness holds and light after edits comes sooner than in the control. The weaker
argument is against the one-line alternative: switching trace-ahead off does as well on Hall's cold
load and first edit, without Hall's later cold settle. Whether the remaining gain is worth the added
machinery is the reviewer's and owner's call.

## Reproduce

From the repository root, one GPU job at a time:

```bash
node tools/qualification/coord.mjs run --class=gpu-timing --owner=cp09c --label=hall -- env WORLD=hall OUT=/tmp/cp09c ARM=prod LIMIT=170 node docs/qa/g4-stage-6b/cp09c/measure.mjs
```

- `measure.mjs`: `WORLD=gallery|hall`, `STEPS=cold,move,supersede`, `ROOT=<checkout>` for the control,
  `FAULT=late-plan|late-base|refuse-base|refuse-extension|no-room|broken-relay|base-perturbed|cpu-extension|cpu-extension-control|no-ahead`.
- `responsive.mjs` (`tests/e2e/g4-stage-6b/responsive/`): `STEPS=cold,cancel TRIALS=40`, or
  `CANCEL=plan|admit|trace|final TRIALS=2` (the `plan` state holds the cold solve too, so that run
  exits 1 after its trials).
- `summarize.mjs <folder>` prints the comparison; `distill.py` cuts the raw records down to the
  committed file.
