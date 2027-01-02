# CP09C · base first, then extend the same solve

**Status: focused closure of the independent review done, awaiting its review.** CP09D is paused.

| | |
| --- | --- |
| Accepted control | `ba41a2142` (CP09B evidence head) |
| Frozen implementation | `f0cb86360` (`apps/editor/src` tree `132666b1`) |
| Comparison run on | `455a2dddc` (tree `b8f77e10`) |
| Closure | Harness, tests and this report; `apps/editor/src` is unchanged at tree `132666b1` |
| Records | [`cp09c-runs.json`](./cp09c-runs.json): each raw file's SHA-256 and what ran it |
| Machine | MacBook Air M2, 16 GB, Metal WebGPU, on mains power |

### Records from before the freeze

- **Comparison** (36 runs, `455a2dddc`). The freeze differs from it in one thing: what a **stopped
  allocation job** releases before it exits. In none of the 18 steps of the 6 candidate records was an
  allocation job stopped (the worker's exit history is complete, at most 8 of its 16 places), so the path never ran.
  The two superseding edits that stopped a solve stopped an extension step, which the fix leaves alone.
- **Plan-pending release.** Its one record after the fix was taken with the fix not yet committed.
  Confirmed again on a clean tree: exit 5 ms after dispatch, no CPU memory left at exit.
- **Hall late plan, capacity peaks, detached Preview** ran on the compared tree. None stops an
  allocation job.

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
status, reason, terminal evidence and linear probe readings: `limited` with `missing-sampled-strata`
(Gallery) and `field-noise-missed` (Hall). CP09C differs only by its `ws6-base` labels.

Gallery gives **four** readings, not five: `gallery:centre-floor-south` lies outside the traced
picture in every run and is recorded as missing. Hall gives all five. Deferred scoring is charged to
the store and given back; lost, short and mistaken records are refused in `cp3-scored-support.test.ts`.

## Hall capacity

Cold peak GPU: 1,566,462,672 B against the control's 1,564,157,072 B (+2.3 MB); CPU 1,096,789,930
against 1,096,681,250 B. No refusal. The largest holders are the same in both arms (direct-gather
scratch 408 MB, display rays 211, resident photons 193, resident light, canvas, kept gather).

The limit had grown to 2.10 GB (control 2.52 GB) before that peak. CP09B's deficit of 9,453,580 B
was against a 1,073,741,824 B limit, which the control's own peak also exceeds. Why CP09B's driver
stayed at that limit, and whether either order fits a machine that cannot grow past it, is **not
established**.

### A shown base under refusal

`base-no-room.test.ts` refuses each reservation of a real base continuation in turn, once and from
then on: no base is made, a step is withheld by name, or the solve does without what was refused, and
nothing stays charged. `continuation-delivery.test.ts` covers what the controller does with each. The
refusal of the extension's scoring memory needs the GPU's records: it is the mounted "no room" fault.
A fixed 1 GiB budget is not an eligibility condition of CP09C and was not measured.

## Faults (mounted)

| Fault | Outcome | Final probes |
| --- | --- | --- |
| Fine plan held 20 s in the planner | Base drawn at 22.2 s, plan at 30.2 s (Hall: 39.2, 41.7) | Equal |
| One base source 20 s late (`sun`) | Six others traced by 12.8 s; **nothing drawn** until 36.2 s | Equal |
| Base refused | Sealed route, settled 30.9 s | Equal |
| Extension refused | Fallback, settled 36.8 s | Equal |
| No room for the extension | Fallback, settled 36.2 s | Equal |
| GPU fails on the first extension source | Extends, source replayed, settled 37.0 s | Equal to the control with the same fault |
| Worker relay broken as the base is drawn | Base withdrawn, sealed route; about 14 s without light; settled 42.6 s | Equal (one differs in the 7th digit) |
| Base and extension drawn anew | Every probe read differs; **design identical** (below) | Differ, as drawn |

## Independence of the design from what the base observes

**The first control was defective and is kept for its record** (`fault/gallery-base-perturbed-r1`). It
renamed the path streams of the trace contexts but not of the recipes their plans were made from.
Support replay then refused `sampling-recipe-mismatch`, roots could not be named, and the extension fell back (`ws6-base-fallback`, three installations). It never showed an
extension, so it showed nothing about the design.

**The corrected control** (`FAULT=base-redrawn`) changes only the numbers an aim's paths draw, in the
one function that both the CPU's replay and the GPU's trace call. No key, recipe, aim, weight or range
is renamed. Gallery, one run each, with the same material ids in both (`PIN=1`, see below):

| | Against the unfaulted run |
| --- | --- |
| Mechanism | 4,962 seeds redrawn; `ws6-base`, then `ws6-base-extended`; no fallback |
| Observed | 4 of 4 base readings and 4 of 4 final readings differ; terminal evidence differs |
| Source census, partition and leaf keys, sources (exponents, targets, caps, aims) | Identical |
| Each context's sampling plan and plan key (proposals), path weights, launch guide | Identical |
| All 112 milestone ranges, and the ranges traced | Identical |
| Terminal allocation | Identical |

Material ids are random and handed out in the order loads end in, and every plan key hashes them. Two
unfaulted loads therefore share no key. `PIN=1` names a material by its content in the harness; the
pinned unfaulted run reads the same probes, to the last bit, as an unpinned one.

## Cancellation

Six moments, which the earlier report ran together:

1. **Edit trigger**: the page is given the next World.
2. **Dispatch**: the page posts `cancel` to the worker, after preparing the edit.
3. **Observation**: the worker reads it.
4. **Producer exit**: the job leaves.
5. **CPU release**: no CPU scratch is charged to the job's token.
6. **GPU retirement**: no GPU scratch is charged to it.

The limit is request to scratch released, p95 ≤ 50 ms. It is unchanged.

### At random times

Hall, 40 trials on the frozen tree, all in the allocate phase. CPU was released at exit in 40 of 40.
Dispatch to exit: **p95 32.9 ms, within the limit; 38 of 40 individually within 50 ms**. The other two:
75.9 ms (71 ms between observation and exit) and 134.4 ms (134 ms before the worker read the message).
GPU retirement: at exit in 30, 148–743 ms after in 7, not seen within 1 s in 3, where the next job
already held GPU scratch.

| 40 trials | Dispatch → exit, p95 / max | Edit → exit, p95 | Edit → dispatch, p50 / p95 |
| --- | --- | --- | --- |
| CP09C frozen tree | 32.9 / 134 ms | 330.4 ms | 236 / 310 ms |
| CP09C earlier trees, two runs | 28.5 and 44.2 / 343 and 77 ms | 174 and 162 ms | 116 / 136 and 103 / 125 ms |
| Control | 25.2 / 84 ms | 185.7 ms | 119 / 151 ms |

**330.4 against 185.7 ms** is edit preparation, before any cancel is sent. The same stage took 106–149 ms
in the frozen tree's state trials and 103–116 ms (p50) in the earlier candidate runs. The slow run's
load average rose to 9, its later trials fell back to 150–170 ms, and its other stages were slower too.
Host load is the likely cause; it is an inference from these records, not a measurement of it.

The 343 ms case of an earlier tree was 335 ms in which the worker had not read the message. Whether
CP09C makes long unread stretches likelier is **not established**.

### With the base on screen

Hall. Entry is confirmed by a mark. In the four CP09C trials made at closure, the light drawn at the
edit was the base's (`ws6-base`, not yet extended); earlier trials did not record that. "Released" is
by the job's own token.

| State when cancelled | Dispatch → exit | CPU still charged at exit | All released | Control |
| --- | --- | --- | --- | --- |
| Plan pending (3 trials) | 5–20 ms | none | GPU 192 ms after exit | no such state |
| Extension admitted, no trace dispatched (1) | 18 ms | none | GPU 156 ms after exit | no such state |
| Extension trace on the GPU (5) | 1.0–1.4 s | 917,756 B | 1.0 s after exit (1 trial) | 0.6–1.5 s (3); same buffers and the gather's |
| Final reconstruction (3) | 0.16–0.26 s | 17,408 B read buffer in 2 | 159 ms after exit (1 trial) | 0.23 s (1); same buffer |

The trials first labelled "extension admission" had their trace already dispatched; they are counted in
the third row. One trial a state shows the mechanism and gives no p95.

- **Stale publication:** in the six candidate and control trials that watched for it, no generation of
  the left World was installed after the page had left it (126–166 ms after the edit).
- **Fixed in `f0cb86360`:** with the plan pending, the job exited while its base's continuation, about
  180 MB of CPU memory, was still charged to it.
- **Candidate-specific defects found beyond that: none.** The two states over the limit are over it in
  the control with the same holders, and both trace the same ranges (4,096 then 28,672 roots a source
  and replicate). What is new is only that the base is on screen while the later range is traced.

**Escalated, not fixed.** A worker does not leave while a GPU submission or read of its job is
outstanding, so the 50 ms limit cannot be met in those states by either route. Meeting it needs bounded
submissions, or an exit that hands in-flight buffers to deferred retirement: a GPU-scheduling change in
`resident-photons` and `resident-field`. Proposed owner: the WS7 cancellation verification, which
measures the limit; it should not close on random-time trials alone.

Deterministic cover: `base-release-anywhere.test.ts` lets a shown base go while the plan is awaited,
while each appended trace is on the GPU and at points from admission to final reconstruction;
`base-extension-stop.test.ts` stops the extending job.

## Device loss

An edit after device loss could stall: a device given up with its canvas was counted as a shortage of
GPU memory, which halved the budget. Fixed in `272378d2f`, with `device-room.test.ts`. From the raw
runs (this replaces the earlier count of "7 of 22, control 0 of 10"):

| Source | Tree | Runs that lose the device | Stalled |
| --- | --- | --- | --- |
| `263eb3f92`, `4dba7e12c` (before the fix) | uncommitted diagnostics and trials | 24 | 8 |
| `ba41a2142` (control) | one uncommitted file | 11 | 0 |
| `272378d2f` (fix) | one uncommitted file | 14 | 0 |
| `f0cb86360` (frozen) | clean | 3 | 0 |

Only the last row has a clean source. The runs before it support the fix's diagnosis and are not a
rate. The three frozen runs settle their last edit in 20.9–22.6 s.

The detached Preview shows the base first and extends it (one run; settled 26.6 s, control 25.8 s).

## Checks

At the freeze: G4, optics and GPU-view tests 191 files, 1,669 passed; Biome no errors. At closure, with
the source unchanged: `ws6-correct` 27 files, 257 passed; `test:arch` 298 passed; `svelte-check` 0
errors, 17 existing warnings.

## Unresolved obligations

| Obligation | State |
| --- | --- |
| Light landing under a moving hand, and continuous interaction generally | Unmeasured |
| Cancel ≤ 50 ms during a GPU trace or final read | Not met by control or CP09C; escalated to WS7 |
| Long unread cancel message (343 ms, 134 ms) | Unattributed |
| Edit preparation before dispatch in the slow 40-trial run | Attributed to host load by inference only |
| Hall's later cold settle | By the median only; three runs an arm do not settle by how much |
| State-specific cancellation distributions | Not claimed; 1–5 trials a state |

## Recommendation

The base-first route is retained, with the control without trace-ahead kept as a comparator: it does as
well on Hall's cold load and first edit, without Hall's later cold settle. Whether the remaining gain is
worth the added machinery is the reviewer's and owner's call. No further broad timing campaign is
justified by an open item.

## Reproduce

From the repository root, one GPU job at a time:

```bash
node tools/qualification/coord.mjs run --class=gpu-timing --owner=cp09c --label=hall -- env WORLD=hall OUT=/tmp/cp09c ARM=prod LIMIT=170 node docs/qa/g4-stage-6b/cp09c/measure.mjs
```

- `measure.mjs`: `WORLD=gallery|hall`, `STEPS=cold,move,supersede`, `ROOT=<checkout>` for the control,
  `FAULT=late-plan|late-base|refuse-base|refuse-extension|no-room|broken-relay|base-redrawn|cpu-extension|cpu-extension-control|no-ahead`,
  `PIN=1` for the independence pair (`base-perturbed` is the defective control).
- `responsive.mjs` (`tests/e2e/g4-stage-6b/responsive/`): `STEPS=cold,cancel TRIALS=40`, or
  `CANCEL=plan|admitted|admit|trace|final` (`admit` has its trace in flight; `plan` and `admitted` hold
  the cold solve too, so those runs exit 1 after their trials).
- `summarize.mjs <folder>` prints the comparison; `distill.py` cuts the raw records down to the
  committed file.
