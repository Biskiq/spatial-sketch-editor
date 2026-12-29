# G4 synthesis experiments

[Decision and execution order](../../../../docs/plans/t2-light-and-form/g4-synthesis.md) · [A](../light-field/README.md) · [B](../flux/README.md) · [cold follow-up](../flux/cold/README.md) · [production](../briefs/c-findings-from-production.md)

Development observations at `7b7fb7682`, Apple M2, 16 GB, Node 26.7, Chromium 153.0.8010.12, Apple Metal WebGPU. These diagnostics choose work for the next implementation. No qualification streams were opened. All variants use temporary Vite transforms or isolated programs. Neither production nor its qualification harness imports them.

## Where accuracy is lost

[Replay](./peaks.cjs) groups the mounted gallery's prepared root contributions to the frozen peak supports by source, replicate, first caster and the second and third forward intersection queries. The last two use spare diagnostic words. They tag **a cohort**, including correlated descendants. They do not identify a complete optical sequence or certify which face was crossed. The gather records direct and remaining scores separately. [Scoring](./score.py) reproduces each live trace and gather variance before substitution. It retains their original independent streams, count denominators, terminal scales, floor and maximum over leaves. Run `python3 score.py` here to reproduce the first 19 lines of [observations](./observations.txt) from the [peak subset](./peaks.json.gz) without a GPU.

Only 449 of 105,763 prepared root × leaf rows from 917,504 launches entered these supports. 33 of 39 channel objectives missed. The worst SE was 3,437.66 against 218.39. Replace fluctuations by their own means, recombine within each replicate, then recompute the worst ratio.

| Idealized component | Misses left | Worst SE / target |
| --- | ---: | ---: |
| Three point lamps and moon | 33 | 15.74 |
| All forward | 18 | 13.42 |
| All gather | 27 | 10.96 |
| Sun first pane-east, second exhibit-glass-block | 19 | 13.45 |
| Same plus direct solar gather | 7 | 9.22 |
| Same forward cohort plus all direct gather | 1 | 1.76 |
| Require third query also block in that forward cohort, plus all direct gather | 8 | 4.90 |
| East cohort across sources plus all direct gather | 0 | 0.48 |

The last combination still misses 9, 1 and 0 if its noise amplitude merely falls by 8×, 16× and 32× respectively. This is a sensitivity test on **one** realized design. It neither discovers missing strata nor predicts the variance of a new estimator. It rules out relying on the forward change alone. Keep side exits, reflection, sky, broad return and uncertainty from every shared draw in the comparison.

## Can an integral share the field with points?

- [Plane control](./pane.ts) uses the production dielectric law, a uniform solid-angle sun of radius 0.00465 rad, a 0.38 m square aperture, TT through the 0.04 sheet and optionally TT through a parallel 0.22 m block with a 0.32 m square section, 550 nm, Beer coefficient 0.32/m. Receiver at 1.5 m, 8 × 8 cells at 6.25 cm. Compare points, conditional area with stochastic branches, then area with each transmission conditioned and weighted by its probability. Clipped area closes to 1e−12 m². The [32-run results](./pane.txt) give variant, arm, draws, lower median ms, integrated overlaps/draw, total mean and relative SD, centre mean and relative SD, then ‖cell SD‖₂/‖cell mean‖₂. For the block, 131,072 points gave 2.01% field scatter. Area alone at 2,048 draws **increased** total relative SD from 0.237% to 0.903%. Conditioning both reduced field scatter to 0.098% at 128 draws, or 0.188% after changing block roughness from 0.03 to 0.05. This costs 36 cell overlaps per draw. One word, no discovery, no independent bias test, no rotated gallery geometry.
- [Finite strip](./strip.mjs) has exact enumerated truth. In cell units a width-four interval starts at 1 + u/256 for u in 0…511, with 1,024 discrete launch points. A branch of mass 1/16 shifts the destination one cell. Compare point roulette, the integral of the unshifted interval plus a signed point difference, and its 15/16 integral plus a shifted point of mass 1/16. Use the same generator, stratified u, eight independent replicate streams per profile and 5,504 profiles with eight cells each. Two u32 limbs carry signed sums with 2²⁸ units per draw. Every replicate conserved exactly. [Output](./strip.json) includes 24 alternating warm submit-to-completion timings per arm, excluding the initial readback and scoring.

| Method | Draws per replicate | Field relative RMSE | Cell 4 relative RMSE | Median ms |
| --- | ---: | ---: | ---: | ---: |
| Points | 128 | 6.21% | 5.47% | 0.85 |
| Signed correction | 16 | 1.73% | 1.58% | 0.60 |
| Disjoint | 16 | 1.11% | 0.97% | 0.60 |
| Disjoint | 32 | 0.77% | 0.67% | 1.00 |

For the sum over cells [2,6), RMS estimated SE divided by observed RMSE was 0.999 with joint replicates versus 1.79 assuming independent cells (disjoint, 16). The latter reached 2.63 with signed correction. The direction of the error need not generalize. These are GPU arithmetic and accumulation controls. They omit traversal, arbitrary mesh clipping, contention between workgroups, repair and display.

## What is actually on the critical path?

[Timeline](../live-timeline/live-timeline.mjs), west gallery, fresh browser per run. [Runner](./run.mjs) uses exact source anchors and stops on drift. [Summary](./mounted.py) checks terminal status, counts and graded RMS against the first baseline. [Rows](./observations.txt) after the oracle give tag, seconds to first caustic publication, traced final light and 64 spp, roots, cells, missed flux and peak objectives, status reason and RMS on 0–255. The first clock does not test usefulness.

| Tags in execution order | Intervention | Final light, s |
| --- | --- | ---: |
| t1, s8 | Unmodified | 23.34, 24.53 |
| t2, t3 | Skip first job at controller, then also cut four weak sources | 36.84, 33.51 |
| s1 | Census | 23.19 |
| s2, s7 | Stop first job after design in scene host | 22.62, 23.55 |
| s3, s6 | Previous plus weak sources at 4,096 roots/replicate | 21.85, 21.89 |
| s4, s5 | Previous plus zero Neumann iterations, setup intact | 19.21, 20.42 |

Bypassing the first job also bypassed GPU planning. Keeping the design restored the ordinary timing range, but first publication then waited 21–23 s. Reducing total roots to 524,288 increased flux misses from 9,772 to 9,785 and graded RMS to 0.43. Identity raised RMS to 1.19. Every arm remained limited. The timings cannot price a qualified speedup.

The traffic rows give action, kernel, maps, bytes mapped, copy extent, bytes read from valid records and launch items. For view files only mapped extent is observed, repeated in the three byte columns. These cumulative API spans measure requested extents. Actual DRAM traffic and simultaneous residency require separate measurement. Cold → bench move → undo took 23.44 → 18.64 → 5.49 s. Photon valid bytes fell from 94.75 to 22.58 MB on move while mapped bytes rose 1,229 → 1,606 MB. Gather repeated all 1,878,494 items. Undo avoided both but still cast 118,866 rays and mapped 189 MB of view tiles.

[Timestamp instrumentation](./stamps.mjs) adds pass queries, resolves and asynchronous maps on the worker device. Rows give cumulative ms by callback cut, then all captured passes. A late callback can cross a cut. The 24.15 s baseline reported 2.715 s through lit and 4.727 s total. The reduced, unsmoothed arm took 22.66 s with 2.212 s and 4.146 s of captured passes. Neither measures idle time directly. Renderer work, allocation, copies, compilation, queuing, scheduling, host work and new kernels are outside the sums.

## Does compiled CPU code pay for its boundary?

[TypeScript](./cpu.ts) and [Rust](./cpu.rs) run [the same two bounded jobs](./cpu.mjs) with byte-equal outputs on every pair. First reduce the actual 105,763 gallery rows to 44,382 cells with three signed i64 lanes. Scale the largest input magnitude to 2³⁰ and round once for both arms. The sum fits even if all rows hit one cell. TS adds two limbs, Rust uses i64. This tests scatter only, omitting production normalization, source separation and outer products. Then clip 8,192 synthetic 5,243-unit squares against 8 × 8 cells of width 1,024 by integer min/max and return all 64 overlaps each.

12 alternating AB/BA pairs per job, separate Node process and fresh worker per arm. Cold starts with packed input, includes output allocation, worker boot, local module load or compile, instantiation, linear growth, both transfers and first result. Warm repeats transfer ownership of both buffers both ways, reusing allocations. WASM additionally copies into and out of its own linear memory. Medians of the last 30 of 40 repeats, then across processes. [Results](./cpu.txt) include executable bytes, RSS before worker launch, process high water including both isolates and runtime, and maximum across pairs. RSS is measured independently of backing bytes. The driver preparing inputs, offline builds, network and GPU are outside the worker experiment.

| Job | Arm | Init / cold ms | Core / extra copies / warm round trip ms | Input + output B | Extra linear B | Median peak KiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Scatter | TS | 0.23 / 20.74 | 0.745 / 0 / 0.772 | 2,757,376 | 0 | 73,480 |
| Scatter | WASM | 0.46 / 18.75 | 0.151 / 0.046 / 0.220 | 2,757,376 | 2,883,584 | 76,592 |
| Clip | TS | 0.22 / 20.81 | 0.798 / 0 / 0.831 | 2,228,224 | 0 | 74,256 |
| Clip | WASM | 0.48 / 19.80 | 0.419 / 0.035 / 0.484 | 2,228,224 | 2,293,760 | 75,616 |

Warm savings were 0.55 and 0.35 ms. Worker launch dominates cold and varies independently. WASM deserves a comparison on a remaining CPU bottleneck if one survives residency. Neither result warrants a toolchain in production.

## Reproduce

Run from the repository root at the indicated snapshot with installed editor dependencies, Playwright Chromium on Metal, Python with NumPy and Pillow. Use a local temporary directory. The last block uses an isolated Rust 1.91.1 compiler with the wasm32-unknown-unknown target. No binary or toolchain is a project dependency.

```sh
D=broad-research/constructive-optics/g4-transport-experiments/synthesis
export OUT="$(mktemp -d)" LIMIT=80
node_modules/.bin/vite-node "$D/pane.ts"
node "$D/strip.mjs"
run_gallery() { TAG="$1" MODE="$2" STEPS="${3:-cold}" node "$D/run.mjs"; }
run_gallery t1 base
run_gallery t2 skip
run_gallery t3 skip-sparse
run_gallery s1 census
run_gallery s2 single
run_gallery s3 single-sparse
run_gallery s4 single-sparse-identity
run_gallery s5 single-sparse-identity
run_gallery s6 single-sparse
run_gallery s7 single
run_gallery s8 base
run_gallery io traffic cold,move,undo
run_gallery stamps stamps
run_gallery stamps-single-sparse-identity stamps-single-sparse-identity
python3 "$D/score.py" "$OUT/s1"
python3 "$D/mounted.py" "$OUT"/t{1,2,3} "$OUT"/s{1,2,3,4,5,6,7,8} "$OUT"/io "$OUT"/stamps*
# The final census hook also exports the packed input used below.
run_gallery replay census
B="$OUT/replay"
rustc --target wasm32-unknown-unknown --crate-type cdylib -C opt-level=3 -C panic=abort \
  -C strip=symbols -C link-arg=-zstack-size=65536 -o "$B/packed.wasm" "$D/cpu.rs"
node_modules/.bin/tsc "$D/cpu.ts" --skipLibCheck --target es2022 --module esnext --outDir "$B"
mv "$B/cpu.js" "$B/packed.mjs"
node "$D/cpu.mjs" "$B"
```

The original s1 census recorded only the peak subset. The later full export reproduced all scores and took 24.47 s to lit. Keep raw captures local since the timeline includes machine paths and frames.

## Two openings and the reverse calculation

Against [#626 at 6b5e46438](https://github.com/Biskiq/spatial-sketch-editor/blob/6b5e464383b78946b8dd5e66eccb349f05496ed3/docs/plans/master-showcase/radiance.md), run `python3 "$D/slots.py"`. [Exact rational control](./slots.py) · [output](./slots.txt). The draft's own scalar controls also ran successfully from that snapshot with Node.

For 256 lateral launch sites, 33 discrete slopes, screens at depths 1 and 3, eight unequal bins and three offsets, clipping both restrictions on the same line reproduced every enumerated source-to-receiver entry. The area-weighted reverse dot test was exact. The plain transpose of means failed all three. Multiplying marginal visibilities per receiver gave 19.9–26.4% normalized integrated absolute error. A four-plane linear interpolation sweep retaining directions gave 0.32–0.55%. This short discrete example isolates support and measure error. It gives no general sweep bound or full cascade comparison. Use matched overlaps for eligible paths and hold the actual direction through visibility.

## CP3C.2 evidence

What it says and what stays open: [ledger](../../../../docs/plans/t2-light-and-form/g4-ledger.md#c2-implementation-pass-working-tree-over-99f371596), with the commands. Every script imports production code of the working tree and writes its result beside itself.

| Script | Asks | Result |
| --- | --- | --- |
| [`c2-oracle.ts`](./c2-oracle.ts) with [`c2-independent.ts`](./c2-independent.ts) | Do the samplers of production agree with a tracer that shares no transport code with them? East cohort, sun and sky, eight seeds. | [sun](./c2-oracle-sun.json), [sky](./c2-oracle-sky.json) |
| [`c2-ownership.ts`](./c2-ownership.ts) | Does the photon guard name the word that the integral owns, also once wavelengths part? | [result](./c2-ownership-result.json) |
| [`c2-controls.ts`](./c2-controls.ts) | Is the integral ten times cheaper at the same peak error, with all light of the scene drawn? References come from [`export_reference.py`](../flux/export_reference.py). | [sphere](./c2-controls-sphere.json), [block](./c2-controls-block.json), [mirror](./c2-controls-mirror.json) |
| [`c2-reverse.ts`](./c2-reverse.ts) | Is the reverse integral right and worth its proof? On the CPU. | [result](./c2-reverse-result.json) |
| [`c2-accounting.ts`](./c2-accounting.ts) | Who scored, what was missed, and does a replay name why? | [result](./c2-accounting.json) |
| [`c2-curved.ts`](./c2-curved.ts) | Bounds of a sphere's pupil. A report, not a sampler of production. | [result](./c2-curved-result.json) |
| [`c2-mounted.py`](./c2-mounted.py) | Mounted runs of the [live timeline](../live-timeline/README.md) in brief, gallery and Hall apart. | [result](./c2-mounted.json) |
