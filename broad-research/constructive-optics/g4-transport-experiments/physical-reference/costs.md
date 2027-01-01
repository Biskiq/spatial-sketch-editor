# What CP05 development cost

From logs and file times of 31 December 2026 that existed anyway. Nothing was run to measure cost. Apple M2, 8 threads a run, one run at a time, 8 batches.
Commands: `./forward|./reverse <room> <light or mode> <count> 8 <seed> <prefix> sensors=<file> contact=glued colour=waves [defect=<name>]`.
"Shared" means other checks used the same cores, so the time is an upper limit. "Clear" means nothing else heavy that we started. The Mac was in normal use throughout.
"Old" and "new" forward differ in how a wavelength is drawn at dispersive glass, and in what `.bounds` holds.

| Run | Count a batch | Old, s | New, s | New was |
| --- | ---: | ---: | ---: | --- |
| Hall holdout-2, forward, all lights | 1.5e7 | 516 | 785 | shared |
| the same, second seed (`N`) | 1.5e7 | 517 | 875 | shared |
| Hall frozen, forward, all lights | 1.5e7 | 611 (file times) | 705 | clear for the most part |
| Gallery west lamp, forward | 1e8 | 221 | 297 | shared |
| the same, `direct-twice` | 1e8 | 230 | 229 | clear |
| Gallery sun, forward | 2.5e7 | 63 | 74 | clear |
| the same, three defects | 2.5e7 | 56, 57, 58 | 71, 73, 67 | clear |
| Gallery moon, sky, sky-ground | 2.5e7 | –, 60, 58 | 55, 78, 82 | clear |
| Gallery centre, east | 2.5e7 | 64, 82 | 65, 75 | clear |
| the same, `direct-twice` | 2.5e7 | 73, 64 | 53, 63 | clear |

| Reverse (not changed since) | Count a batch | s | Was |
| --- | ---: | ---: | --- |
| Hall holdout-2, day / lamps / glass | 2e5 / 2e5 / 5e4 | 407 / 564 / 162 | not known |
| Hall frozen, day / lamps / glass | 5e4 / 5e4 / 5e4 | 219 / 333 / 461 (file times) | shared, at least the last |
| Gallery frozen, glass / lamps | 5e4 / 4e5 | at most 408 / 1002 (file times) | not known |

Sizes: 8 batches with histories take 1 to 3.4 MB a room and side as text. A rehearsal of the whole plan at a hundredth of the light: 30 runs, 255 s of tracing,
458 s in all with the readers, 244 files, 3.1 MB packed. So the readers alone take some 200 s, whatever the count.

**What depends on what.** Reverse and forward need each other only in the judge. The controls need the forward and reverse runs of the frozen Gallery. The planted-error gate
needs a second forward run of each holdout. A holdout may only be traced after the stages before it have passed. Both programs trace the same paths whatever the sensors
are, or nearly so in forward, so the time of a forward run hardly depends on how many sensors it has.

**Why things were captured again**

| Again | Why |
| --- | --- |
| All forward probes, once | The first probe on Hall holdout-2 showed that the planned run would fail its planted-error gate: 0 of 88 agreed, 77 for the charge on rare light alone. The charge got a tighter bound and forward a flatter draw of wavelengths, which changed the light of each seed |
| Reverse probes | Not run again: reverse had not changed, and the readers take old reverse with new forward |
| Rehearsal | Once for each change of the frozen files |

**What could be saved.** One thing of size: `hall-frozen-F` and `hall-holdout-3-F` are the same trace with other sensors. One run with both lists would save about 10 minutes, and the
Hall holdout runs first, so no holdout would be seen early. It is not in the frozen plan. It would tie the errors of the two Hall tables together, and it changes the runner, the reader and
the sensor files, so it needs a new review and rehearsal. In the Gallery the same is not allowed: its frozen sensors must pass before the holdout is traced.
For later checkpoints: put every sensor that may be needed into one forward run; keep the light of each batch raw, so that a new bound can be read from old batches; and find
out at a tenth of the light whether the gates can pass at all.

## The formal run

17:04:39 to 19:23:27 on 31 December 2026: 139 minutes, against 145 to 155 forecast. 8,136 s of that is tracing, the rest checks and readers. The machine was kept for it.
Each line's time is in [`console.txt`](./raw/v2/console.txt) and, to a tenth of a second, in [`log.jsonl`](./results/v2/log.jsonl).
