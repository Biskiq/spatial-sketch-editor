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

From `physical-reference/`, with an absolute path `W` to an empty folder:

```
gh release download g4-cp05-v1 -R Biskiq/spatial-sketch-editor-evidence -D $W/assets
(cd $W/assets && shasum -a 256 -c SHA256SUMS)
for f in $W/assets/*.tar.xz raw/batches.tar.xz; do tar -xJf $f -C $W; done
python3 archive.py check $W                                         # 1280 as recorded, 0 changed, 0 not in this folder
./surfaces.sh "$W" > "$W/paired.txt" && cmp "$W/paired.txt" results/returned-paired.txt
# Historical analysis, using the pinned v1 shell script, reader and original heading
mkdir -p "$W/v1-surfaces/results"
for f in surfaces.sh surfaces.py results/returned-surfaces.txt; do git show "e20ea174d:./$f" > "$W/v1-surfaces/$f"; done
(cd "$W/v1-surfaces" && sh surfaces.sh "$W" > old.txt && cmp old.txt results/returned-surfaces.txt)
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

## Re-review evidence and readers

Use a full Git clone containing `e20ea174d` and `ab2eb535c`, Python 3 with NumPy and SciPy, xz-capable
tar and shasum. `./replay.sh "$W"` needs a fresh folder. It requires all 946 Git files, checks the pinned
manifest, extracts the v1 readers from Git, compares all six reports, reproduces the failed full-family
control and checks the new diagnostic archive. A zero replay exit means the **failure was reproduced**.
To see the failure directly after replay, run

```
python3 controls.py "$W/scored/gallery-frozen" --audit-v1    # expected exit 1, 28/29
```

The old seven-field histories record arrivals. They can only be read explicitly for historical diagnostics.
Use the pinned v1 `modes.py` for its arrival tables. New eight-field histories record positive root counts and absolute root mass. Never splice the two formats.
The unmodified v1 reports and release remain pinned. A new pack writes its Git files under a fresh
`<store>/raw/`. Publish a new manifest and tag for a new scored run.

`review-probe.tar.xz` (digest in `review-probe.sha256`) contains the three cuts and matched batches and
histories. Run `./probe.sh <new folder>` with Apple clang and C++20 to regenerate. It uses `e20ea174d`
before the changes, `ab2eb535c` after the spectral and root fixes, and current code for the separate
finite-cone check. Only the day and forward sun streams are repeated for the latter. Reports compare by
batch ID because threads finish in different orders. These seeds and inspected cuts are diagnostic only.

## Evidence of `g4-cp05-v2`

[`v2/`](./v2/manifest.txt) holds the formal run whole: `batches.tar.xz` (244 files: log, batches, histories, bounds, inputs), `manifest.txt` with their sha256, and the console with the times.
It is apart from v1 and never mixed with it. How to replay it: [README](../README.md#result-of-g4-cp05-v2).

| File | sha256 |
| --- | --- |
| `v2/batches.tar.xz` | `ff186be85e09b53bf786e1dd5d6b3850e89a63689c63ff43f8328cc4d9b233ed` |
| `v2/manifest.txt` | `b5bc923ea431b67bf44548880a8b71b7120c369030ca40c2c179d560fe858d11` |
| `v2/console.txt` | `8c940cd03036fc77736ae0101ab89ca8b74f4d4a616a56a41f0b84f9c7aa6007` |
