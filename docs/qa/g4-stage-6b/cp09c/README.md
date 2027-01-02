# CP09C · base first, then extend the same solve (checkpoint)

**Status: checkpoint. Not complete, implementation SHA not frozen, one open regression.**
CP09D has not started. The accepted control is `ba41a2142`.

## What is built

- The base solve runs inside the allocate product, under one token and capacity owner. The worker
  adopts the early look as a provisional continuation and runs step 0 while the fine plan is made.
- The controller installs the base from a progress page, then extends the same continuation on the
  full plan (`ws6-base`, then `ws6-base-extended`). The complete receiver gather is kept.
- Fallbacks:

| Case | Result | Label or reason |
| --- | --- | --- |
| Base refused or failed in the worker | Sealed route; the early look is lost | `ws6-base-refused:<reason>` |
| Extension refused or failed, plan complete | Sealed route from the full plan | `ws6-base-fallback` |
| No plan | Base stays, marked provisional, retried later | `ws6-base-only` |

Owners: `g4/ws6-base-first.ts`, `g4/ws6-delivery.ts`, `g4/ws6-caustic-continuation.ts`
(`extend`), `g4/caustic-controller.ts`, `optics/scene-host.ts`.

## Cold run timings

MacBook Air M2, 16 GB. Median seconds, range in brackets. "No trace-ahead" is the control with
background tracing switched off.

| World, arm | Runs | First light drawn | Final light drawn | Settled |
| --- | --- | --- | --- | --- |
| Gallery, CP09C | 2 | 22.0 (21.9–22.0) | 25.8 (25.7–25.9) | 28.4 (28.3–28.4) |
| Gallery, control | 3 | 22.6 (22.3–23.3) | 25.0 (24.4–25.9) | 27.5 (26.8–28.4) |
| Gallery, no trace-ahead | 2 | 22.2 | 25.1 | 27.7 |
| Hall, CP09C | 5 | 38.5 (38.1–39.6) | 46.8 (46.7–48.2) | 50.3 (50.3–51.8) |
| Hall, control | 4 | 40.2 (40.1–40.4) | 45.1 (45.0–45.2) | 48.7 (48.6–48.9) |
| Hall, no trace-ahead | 3 | 39.7 (39.4–39.8) | 45.3 (45.1–45.5) | 48.9 (48.7–49.1) |

- First light: about 1.7 s earlier on Hall, 0.6 s on Gallery. Settled: about 1.6 s later on Hall,
  0.9 s on Gallery (Gallery's ranges overlap).
- Switching trace-ahead off in the control gets part of the first-light gain (0.5 s on Hall, 0.4 s
  on Gallery) without a clearly later finish.
- The plan is ready before the gather ends (Hall about 24–25 s against 32–33 s), so planning is not
  the critical path. Gathering is; after it, Hall takes about 4.5 s to install the base and about
  2 s more to draw it.

These were taken before this checkpoint was frozen and must be retaken on the frozen SHA. The raw
records and probe readings are not committed.

## Equivalence and limits

Gallery and Hall end with terminal reports equal to the control's, status `limited`, with the same
reasons (`missing-sampled-strata`, `field-noise-missed`). Plan keys differ between runs, including
between two runs of the same build; the terminal-target hash matches.

Hall completes base and extension at native capacity with no refusal or fallback in the cold runs.
The peak has not been attributed, and CP09B's 9,453,580 B deficit is not yet explained.

## Faults (Gallery, mounted)

| Fault | Outcome | Terminal |
| --- | --- | --- |
| Plan reply delayed 20 s | Base drawn at 21.6 s, plan at 40.8 s | Equal |
| Base refused | Sealed route, settled 29.2 s | Equal |
| Extension refused | Fallback, settled 34.6 s | Equal |
| No room for the extension | Fallback, settled 34.9 s | Equal |
| GPU fails on the first extension source | Extends, source replayed, settled 34.9 s | Equal to the control with the same fault, except the last digits of one noise value |

## Cancellation

Hall, 40 trials per run: all confirmed and CPU scratch released. Cancel-to-exit p95 was 28.5 ms and
44.2 ms in two CP09C runs and 25.2 ms in the control (limit 50 ms); maxima were 342.6, 77.3 and
84.2 ms. The trials landed in the allocate phase, **not** in the window where the base is visible.

## Open defect: an edit after device loss can stall for minutes

Sequence: `cold, supersedelook, preview, stage, losemid, move` in `live-timeline.mjs` (`AFTER=8`,
Gallery). The last edit passes the 60–200 s limit with nothing published in 7 of 22 CP09C runs.

**This is a regression of CP09C.** The control passed the same sequence 10 times in 10, with no GPU
session refused. At the candidate's rate, 10 passes by chance are about a 2% event. Not yet fixed.

It is slow, not deadlocked:

1. GPU accounting is nearly full when the gather starts (0.6 MB free of 1,023 MB).
2. The kept-gather repair cannot read back (`gather-repair-unread`), which refuses the whole
   direct GPU gather.
3. The plain retry is refused `optical-budget` while the first attempt's memory is still charged.
4. Helper workers opened by another task fill the crew, so the solve often holds none. The solve
   worker then gathers 1,052 blocks alone, or with two helpers in some runs.

Largest GPU owners at the refusal, MB: `gpu-gather-direct` 246, `gpu-gather-kept` 210,
`gpu-resident-photons` 191, `gpu-resident-light` 113, `canvas-external` 109, `gpu-display-rays` 85.

## Preliminary review findings

| Finding | Disposition |
| --- | --- |
| A base stayed shown when the planner found a physical-law failure | Fixed: the refusal keeps its classification and the base is withdrawn. A physical failure of the extension is not traced again. |
| A refused extension plus a refused sealed route promoted the base to limited | Fixed: a base is never limited, settled, reused or handed over. |
| A base refused at delivery admission kept its generation | Fixed: the delivery transaction owns the received reply and releases it once. |
| Cancellation during `extend()` | It read the stop signal of the job that traced the base. Fixed. |

Each has a regression test that fails without the fix. The cold-run timings above predate these
fixes.

Still open from that review: the statistical boundary of tracing ahead of the base commitment, the
343 ms cancellation outlier, and the `late-plan` fault, which delays the reply rather than the
planner.

## Also in this branch

- `49051c892`: the reviewer's two CP09B changes, verified (18/18; with the source restored, exactly
  the new test fails). `scoredOfBlock` has no production caller.
- `ad97716e1`: formats `capacity.ts`; the PR's static check failed on it at `ba41a2142`.

## Checks

With the review fixes: G4 and optics tests 177 files, 1,577 passed; `test:arch` 298 passed;
`svelte-check` 0 errors, 17 existing warnings; Biome no errors.

## Not done

- Fix the stall.
- Hall peak attribution, including the deferred-record store's charge and release.
- Final paired evidence on a frozen SHA, with probe readings by ID and draw pass.
- Cancellation and supersession while the base is visible (one supersede run passed); detached
  Preview with base first; worker relay recovery.
- Independence: no test yet changes base values and shows the extension plan unchanged. Whether the
  planner's memory budget can differ because the base solve holds memory meanwhile is not checked.
- Corrupted retained-evidence cases beyond the existing deterministic tests.

## Editor comparison and evidence reuse

Frozen candidate: `455a2dddc`. Arms: the accepted control (`ba41a2142`), the control with tracing
ahead of the plan switched off, and the candidate. [`compare.sh`](./compare.sh) runs three rounds in
Gallery and Hall with the arm order turning each round. Light after edits (`measure.mjs`) and a hand
on the view (`responsive.mjs`) are separate runs, since input changes when light arrives.

A record is reused only where sources, harness, host, GPU and configuration are the same, the tree is
clean and no fault is set. No physical solution is cached: every run starts a new browser.

| Final-campaign item | Covered by the comparison | Left to run |
| --- | --- | --- |
| Paired cold and edit timings, probes by ID and pass, terminal reports | Yes | None |
| Input latency and presentation gaps | Yes | None |
| Detached Preview base-first; Hall GPU peak | No | None: run on the same sources before the freeze |
| Fault injection, including late plan, late base, broken relay and perturbed base | No | One run each |
| Cancellation, 40 trials, and cancel while the base is shown | No | Both arms |
| Device-loss sequence | No | Repeat on the frozen sources |

## Reproduce

Run from the repository root, one GPU job at a time:

```bash
node tools/qualification/coord.mjs run --class=gpu-timing --owner=cp09c --label=hall -- env WORLD=hall OUT=/tmp/cp09c ARM=prod LIMIT=170 node docs/qa/g4-stage-6b/cp09c/measure.mjs
```

`WORLD=gallery|hall`, `STEPS=cold,move`, `ROOT=<checkout>` for the control, and
`FAULT=late-plan|refuse-base|refuse-extension|no-room|cpu-extension|cpu-extension-control|no-ahead`.
