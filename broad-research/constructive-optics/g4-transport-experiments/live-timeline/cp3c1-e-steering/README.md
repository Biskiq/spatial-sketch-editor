# CP3C.1 C1e steering runs

Raw records of five single mounted runs (16 GB M2, exhibition gallery, west camera), copied from a temporary folder before it could be cleared. They steer work. They are not adoption evidence: one run each, no pairing, no independent review. Home paths are replaced; pictures were not kept.

| Folder | Head | Changed source files | Reuse / repair | Steps | First light of move / Undo, s |
| --- | --- | ---: | --- | --- | --- |
| `now` | `0ba980e0a` | 0 | on / on | cold, move, undo, hour | 12.09 / 2.19 |
| `spectral` | `0ba980e0a` | **9** | on / on | cold, move, undo, hour | 10.21 / 2.33 |
| `spans` (`SPANS=1`) | `b3b73196a` | 0 | on / on | cold, move | 10.00 / — |
| `gpulog` (`GPULOG=1`) | `b3b73196a` | 0 | on / on | cold, move | 10.09 / — |
| `fresh` | `b3b73196a` | 0 | off / off | cold, move, undo, hour | 15.49 / 15.24 |

**Correction.** `spectral` (10.21 s move, 2.33 s Undo) was measured on `0ba980e0a` with nine uncommitted source files, not on `b3b73196a`, whose sources it approximates. The clean `b3b73196a` runs `spans` and `gpulog` support the move figure. No clean `b3b73196a` run measured Undo.

`*.json.gz` are the harness's `arm.json` (settings, heads, per-step counters), `timeline.json` (clock), `draws.json` and, for `gpulog`, `gpu.json`. `mounted-*.txt` are their step clocks.

## Reproduce

```sh
ED=<checkout>/apps/editor OUT=<folder> DRAWS=1 STEPS=cold,move,undo,hour LIMIT=200 node ../live-timeline.mjs <tag>
```

Add `REUSE=off REPAIR=off` for the fresh control, `GPULOG=1` for submissions.
