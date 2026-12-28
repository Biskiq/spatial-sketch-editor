# CP3C.1 lifetime, certification and recovery runs

Steering measurements, one run each, 16 GB M2 on battery, mounted gallery (`POSE=gallery CAMERA=west`). Not paired, not adoption evidence.

## Source each run was made on

`arm.json` names heads from before the commit messages were reworded. The trees are unchanged: `93cb8a730` is now `25c8faee6`, `901b99233` is now `cff69b55f`.

| Run | STEPS | Source |
| --- | --- | --- |
| `laps` | `cold,move` (`SPANS=1 GPULOG=1 DRAWS=1 TASKS=gpu`) | `25c8faee6` plus 1 modified file: temporary timing marks |
| `ways` | `cold,move,undo` | `25c8faee6` plus 2 modified files: the ray-way cache and a temporary check of every hit against recomputation |
| `prof2` | `cold,move,hour` | `cff69b55f`, clean |
| `cold-move-lose-undo` | as named | `cff69b55f`, clean |
| `cold-losemid` | `cold,losemid` | `cff69b55f`, clean |
| `handover` | `cold,move,preview,stage,preview,stage` | `cff69b55f`, clean |

`photons-parity.log.gz` is the result lines of the full GPU harness on `cff69b55f`.

## Run again

From the repository root:

```sh
ED="$PWD/apps/editor" OUT=<dir> STEPS=cold,move,lose,undo node broad-research/constructive-optics/g4-transport-experiments/live-timeline/live-timeline.mjs <tag>
node apps/editor/tests/e2e/g4-stage-6b/gpu-photons/photons.mjs
```

See the harness header for `ED` and the other variables. Records here are its JSON output, gzipped, with home paths replaced.
