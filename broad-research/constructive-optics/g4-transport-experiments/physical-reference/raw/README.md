# Raw evidence of checkpoint 05

`batches.tar.xz` here holds every batch, history and surface sum (946 files). The mounted captures, cells and derived inputs
(334 files, 1.5 GB unpacked) are too large for Git. They are release assets of a private evidence repository:
[`g4-cp05-v1`](https://github.com/Biskiq/spatial-sketch-editor-evidence/releases/tag/g4-cp05-v1). Reading it needs access to that repository.
A published version is not changed; a correction gets a new tag. `manifest.txt` has the sha256 of all 1,280 files.

| Asset | Bytes | sha256 |
| --- | ---: | --- |
| `g4-cp05-captures.tar.xz` | 222,995,168 | `4cdea416c5e0be4acece54d4746a60320202a5a93b40d45fef123e91e0eb62a9` |
| `g4-cp05-first.tar.xz` (cells of the first runs, derived inputs) | 240,377,112 | `39c01cc2e5305ac374ec36c4d7c4b7c8e38cbff6e4e4acf9f91608a2a9720ef4` |
| `g4-cp05-manifest.txt`, the same as `manifest.txt` | 138,242 | `b7a3ef0f5e737140825e8b665085f21df90bb3d698781bf2233644dd37e60076` |

## Fetch and check

From `physical-reference/`, with an empty folder `W`:

```
gh release download g4-cp05-v1 -R Biskiq/spatial-sketch-editor-evidence -D $W/assets
(cd $W/assets && shasum -a 256 -c SHA256SUMS)
for f in $W/assets/*.tar.xz raw/batches.tar.xz; do tar -xJf $f -C $W; done
python3 archive.py check $W                                         # 1280 as recorded, 0 changed, 0 not in this folder
./surfaces.sh $W | cmp - results/returned-surfaces.txt              # the returned light, from the captures alone
```

The verdicts need only what is in Git: `./replay.sh <another empty folder>`.

## What generated it

| Captures (`capture.mjs`, commit from each `flux.json`, clean product source) | Commit |
| --- | --- |
| `gallery-a`, `hall-a`, `*-s1` to `s3` | `c1c6ec3071f686ce8cbc4405ce47fd8da39fa73c` |
| `*-n1` to `n8`, `*-x1` to `x4` | `fd4650f6bc28e2dd9a9289887694e0e881b930c9` |
| `gallery-d-p01`, `-rays`, `-seed2`, `-tol` | `a3b04dc1c7a7c8bfc7940d44c039e3ff0154b5aa` |
| `gallery-d-tolonly` | `55d748fc92a3b3ae988c6d0a7331dac792ee747c` |

`scored/` was run by the programs of `8d80c6e12fe4bc5080ba521c6244ec0e90713891` with `score.sh`. `mechanisms/` was run by `mechanisms.sh` just
before that commit, with a `forward.cpp` that differs from it only in how the `direct-twice` control books its histories.
`first/` holds the runs of the first scoring and first holdout, and probes made while the programs were being mended.
**Those probes have no commit of their own and carry no result.**
