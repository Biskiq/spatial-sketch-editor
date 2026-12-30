# House load measurements

[H1 rehearsal](../creation.md#the-early-whole-house-load) · [Construction register](../adoption.md#construction-register) · [Consolidation](../execution.md#what-the-load-trial-changes) · [Raw samples](samples/) · [Read the samples](read.mjs)

**The same shelf can be cheap to edit and slow to pick.** At 576 spines, six repeated cases cut a chair move from 49.6 to 1.3 ms in the command harness compared with loose Forms. The empty Plan pick in the mounted editor went from 1.2 to 33.9 ms. Keep both tests. A wall-only grid or the serialized file size would miss the tradeoff.

## What ran

- Tested [61e712a02](https://github.com/Biskiq/spatial-sketch-editor/tree/61e712a0273f864ada3a6844f25a1c8e6afb5fd2) on 30 December 2026 UTC. Editor source, perf helpers, packages and lockfile match the programme's [44e3ea2ce](https://github.com/Biskiq/spatial-sketch-editor/tree/44e3ea2ce7cc06ca8b3505f69b2cbb73425a8645). The samples record Git IDs, environment, times and where applicable input digests. Clean production builds for Chrome. Node invoked the same source modules via the existing Vite runner. Only the experiments live here.
- Apple M2, 8 CPU cores, 16 GiB unified, macOS 15.8.2 (24H232), arm64, Node 26.7.0. Headless branded Chrome 159.0.8154.113 reported Apple Metal-3 WebGPU. Default editor Plan, 1280 × 800 viewport, 1280 × 756 buffer, DPR 1, N0 loopback, no CPU throttle. No selected illumination experiment. No optical or visitor result. One machine with other activity, uncontrolled thermals and power. Treat small differences and outliers accordingly.
- The existing [spot check](../../../../apps/editor/perf/README.md) measures M/L Layout grids. Reuse its grid planners, session, ledger, wall pick, operation correlation and pan observer. Its labels, adaptive extensions and thresholds do not apply to these separate observations. Times below are medians in ms unless listed individually. All samples remain, including the first and worst. No percentile or throughput prediction.
- [Inputs](workload.ts) use two 3 × 3 grids of 6 m rooms at 0 and 5 m, 48 walls with openings and 18 rooms. The chair remains downstairs. Two banks upstairs each have three cases of six rows of 16 at 48 mm pitch. Shapes are boxes or rectangular extrusions, one mapless finish. The held address is case 3, row 3, slot 5 in the first bank. Its proxy keeps that identity but shares the ordinary 40 mm width. The [overfilled folio](../workshop/README.md) remains a separate fit test. A repeat case owns six rows in one independent definition. All comparisons keep the same address and dimensions except the deliberate height variants.
- The household count adds five more chairs, 24 settings and 24 sheets. Four translated copies of the [workshop bed](../workshop/README.md#cut-back-a-bed) add 392 outside blocks at the accepted centres. Thus 1,022 includes only these subjects and the books. Blocks represent counts, including unsupported stand-ins for contents. The two grids omit actual joins, hosts, grade, well, glazing, plants, imports and lighting load. The five stock map sets run separately. The joined H1 trial remains open.

## On the Stage

[Stage input and ledger](stage.ts) · [Observations](samples/house-stage.json.gz) · [Separate CPU sample counts](samples/house-profile.json.gz)

Two fresh browser contexts per row, in forward and reverse order within one browser. Open a local canonical file, verify admitted source, fit, pick the lower wall at its projected quarter and check the selected Index entry. Pan 64 CSS px, clear selection, try four blank clicks and commit three successive 50 mm length increases from 6 m. Every row resolved the wall, returned four misses per context and accepted three different resulting sources per context. The generator first admits and normalizes optional definition lists before computing envelope identities.

| Input | Open through opportunity, both | First edit, both | Later acceptance / render end / opportunity | Later opportunity range | Blank pick |
|---|---|---|---|---|---|
| Shell + chair | 291, 309 | 100, 117 | 27 / 58 / 66 | 65–77 | 0.25 |
| +576 boxes | 730, 764 | 167, 168 | 53 / 120 / 124 | 116–125 | 1.10 |
| +household and beds, all boxes | 1322, 1422 | 259, 267 | 77 / 193 / 204 | 204–219 | 1.95 |
| Shell + chair +576 loose Forms | 384, 399 | 211, 234 | 62 / 135 / 141 | 139–158 | 1.20 |
| Same Forms in six cases | 320, 322 | 210, 243 | 63 / 135 / 154 | 143–173 | 33.85 |

Later columns pool edits two and three from both contexts. Each duration starts at the Card command. Match operation ID to acceptance, accepted content to nonempty Stage render, then the next animation-frame opportunity. Open starts at the file request. This excludes navigation and measures neither physical scanout nor useful settled light. The four later 1,022-item observations all exceeded the proposed [200 ms heavy-edit target](../qualification.md#in-use) even though acceptance alone looked comfortable. This is a warning on proxies. The large box/Form opening difference needs a separate matched opening trace.

Wall picks took 4.6–6.2 ms across all ten contexts. Blank times cover pick resolution only. Each pan delivered eight observed pressed moves and a measured 64 px change at the wall handle. Handler to next rAF medians by row were 14.9–15.6 ms, maximum 16.1 ms, with 16.7 ms recent median tick intervals. Each motion window (first receipt to 50 ms after the last opportunity) contained nine nonempty Stage renders matching the opened source. The longest start-to-start gap was 18.2 ms. The renderer reported 8,725 triangles throughout those windows for both the shell and the upstairs book alternatives. The 1,022-box input reported 19,405. That distinction matters when the edit gets slower even with unchanged reported triangle counts. At 1,022, the first commits coincided with 220 and 221 ms browser long tasks, later ones with 162–178 ms.

These short moves establish input and displacement. They cannot show a fresh draw for each move, continuous Camera motion or 30 fps.

**Where the wall time grew.** Later inclusive compile spans in the observation window stayed at 7.8–8.3 ms by row. Both the time to acceptance and the time after it grew. [Profile](profile.ts) on a separate build with hidden source maps counted Chrome samples by nearest mapped project caller. Requested interval 500 µs, one context per input, from before field entry through 500 ms after acceptance. Counts include surrounding work and library callees. They cannot be subtracted from the wall timings.

| Caller family | Shell | 1,022 boxes | Loose Forms | Repeats |
|---|---|---|---|---|
| Floor support | 0, 0 | 95, 92 | 57, 68 | 1, 1 |
| Stage selection view | 1, 2 | 49, 47 | 14, 16 | 0, 1 |
| Scene pick source | 3, 2 | 10, 10 | 7, 7 | 118, 113 |
| Skylight participants | 8, 5 | 77, 75 | 47, 51 | 55, 55 |
| All samples including idle | 971, 940 | 1195, 1186 | 1066, 1074 | 1121, 1093 |

Pairs are the second and third edits. Look for work per root and per realized item separately. Render preparation remains visible in Plan. These observations give no estimate for final G4.

## One empty pick

[Isolated production picker](selection.ts) · [Samples](samples/house-selection.json.gz)

Hold all 577 footprints fixed in number and pose. Use an empty lower Plan point with the upper books excluded by reading. Count calls to the real body bounds reader. Alternate stock and one-query reuse order ten times per size, using the same mounted Three roots and no Layout hit layer or halo.

| Spines per root | Total roots including chair | Normal miss | Reuse a root answer only inside this query |
|---|---|---|---|
| 1 loose | 577 | 0.90 | 0.81 |
| 16 | 37 | 3.15 | 0.46 |
| 32 | 19 | 6.98 | 0.48 |
| 48 | 13 | 11.48 | 0.49 |
| 96 | 7 | 21.56 | 0.48 |

[Reading exclusion](../../../../apps/editor/src/lib/authoring/scene/plan-scene-hit.ts) asks for bounds per footprint. Even a [cached box](../../../../apps/editor/src/lib/authoring/scene/scene-pick-source.ts) updates matrices and traverses the root to compare its stamp. At 96, each case gets scanned 96 times. The isolated change reduced 577 calls to seven. Both arms also agreed on the upper top book, the lower miss beneath it, and a chair moved between readings. Across-query reuse would need to see that move. Mixed-height roots, overlapping cut bodies, visibility and actual pointer feedback still need coverage. No browser speedup was measured. A direct Scene-only 3D ray to the held folio took 0.33 ms loose and 0.46 ms repeated in the separate chair series.

## Editing the contents

[Coordinator](author.ts) · [Compile and edit samples](samples/house-probe.json.gz) · [Folio edits](member.ts) · [Group and history controls](boundaries.ts)

**Layout control.** Seven sessions per grid. Fresh session / identical input / one lower wall height change / fresh compile of that change through the same compiler took **7.30 / 0.13 / 0.93 / 5.84** at 24 walls, **11.88 / 0.17 / 1.07 / 9.84** at 48 and **31.90 / 0.44 / 2.28 / 32.27** at 120. Untouched upper generation reused, changed geometry and generation matched fresh and issues stayed empty. This tests compilation on a copied wall array, distinct from a typed length change with downstream consumers.

**Chair control.** [Seven alternating moves](probe.ts) of 10 mm through F4 on admitted F2 data. Independent observations on each result include runtime preparation, item description, representation update, picking, Save capture and validated canonical read. The table omits some stages. Do not sum columns into an interaction time. Reopen here excludes disk, API, asset reads and mounting. Each step checks identity, Undo and Redo bytes and stale replay refusal.

| Scene | Items | Accept | Describe / update | Capture / read | Canonical bytes |
|---|---:|---:|---:|---:|---:|
| Chair | 1 | 0.99 | 0.11 / 0.12 | 0.40 / 3.05 | 65,764 |
| +case of boxes | 97 | 2.87 | 1.97 / 0.15 | 0.58 / 4.41 | 124,030 |
| +run total | 289 | 5.96 | 3.70 / 0.19 | 0.90 / 6.38 | 241,252 |
| +two runs total | 577 | 11.79 | 7.26 / 0.39 | 1.97 / 9.42 | 416,740 |
| Household | 630 | 13.48 | 8.08 / 0.47 | 1.48 / 10.83 | 448,543 |
| With beds | 1,022 | 21.24 | 14.50 / 0.70 | 2.21 / 16.68 | 694,683 |
| Chair + loose Forms | 577 | 49.59 | 11.63 / 0.66 | 2.76 / 30.33 | 916,324 |
| Distinct heights | 577 | 44.59 | 19.19 / 0.52 | 2.72 / 30.16 | 917,411 |
| Chair + six repeated cases | 577 | 1.33 | 10.78 / 0.57 | 0.90 / 7.32 | 226,734 |

The loose Form move spent 20.0 ms in preparation and 27.1 in admission versus 0.42 and 0.80 for repeats. [Record scope](../../../../packages/project-model/src/scene-planning/record-scope.ts) compares untouched records and validates the candidate Scene. [Reading a Form](../../../../packages/project-model/src/scene-codec/parse-entities/forms.ts) exercises its extrusion. A separate counted command hits four unchanged unit revisions and reads the changed Scene payload in admission. Identical render geometry does little for those source checks.

**Folio.** Eight alternating suppress/reinstate commands per arrangement through the registered parametric planner. At 16 / 32 / 48 / 96 spines per root, median acceptance was 7.33 / 6.58 / 5.23 / 6.37 ms, with one 46.87 ms observation at 32. With six cases plus household and beds it was 11.45 ms. [Readback](samples/house-member.json.gz) preserved ordered IDs and transforms of all other subjects. The representation retained 576 or 1,021 items, building zero on suppression and one on return. The definition evaluator accepted 96 and 128 slots, then refused 129 with the extra member suppressed. These are spine-only definitions. Shelving and other components also spend the allowance.

**Flat sets.** In the 1,022-box input, six rigid 10 mm moves each of 24 settings or 64 / 65 / 96 / 288 books took 23.6 / 24.7 / 27.4 / 26.1 / 36.0 ms to accept. Every member and bystander was checked. One missing contact refused the whole operation without history movement. Undo and Redo restored exact bytes. Template extraction succeeded at 64 and refused at 65. The harness supplied membership and contacts. It establishes neither group discovery nor a replacement, support-fit or following operation.

**Description control.** Zero unchanged Scene entity records retained source identity in the chair series. [Runtime](../../../../packages/project-model/src/units/runtime.ts) recovered every bystander root and the representation retained every bystander item. [Descriptions](../../../../apps/editor/src/lib/render/scene-render-description.ts) cache by whole Scene identity. In [12 alternating comparisons](locality.ts), reusing by resolved record identity at each index took 0.27 versus 15.07 ms for 1,022 boxes and 0.19 versus 19.70 for distinct Forms. Checked ordered deep equality, including a second item changing material under its old ID. This measures description alone in a closed one-item-per-root scene. It assumes unchanged dependencies and omits the cost of establishing that fact for real Finishes, asynchronous arrivals, definitions and lighting.

## Variation and residency

[Resource controls](sharing.ts) · [File hashes, dimensions, allocation counters and scans](samples/house-sharing.json.gz)

- The chair series acquired one live unit geometry for all boxes, two geometries for chair plus identical loose or repeated Forms, 577 for chair plus 576 distinct heights and one material in every row. All store creations balanced disposals after teardown. These are Scene representation leases. They say nothing about draw calls or combined GPU residency.
- Isolate the [Form evaluation cache](../../../../apps/editor/src/lib/content/form-evaluation.ts) with 576 reads per pass. Vary extrusion height in 0.1 mm increments. Count new mesh **identities** after the first of six passes. At 256 cycling keys subsequent passes created zero in 0.54 ms. At 257 it recreated 514 in 8.90 ms. Adjacent equal requests at 257 created 257 in 4.18 ms. At 576 distinct keys all 576 returned new meshes in 9.03 ms. This is a working-set and access-order effect. The test holds previous meshes to count identities. It cannot measure eviction memory or justify reordering rendered subjects.
- Exercise the scoped [texture store](../../../../apps/editor/src/lib/render/resources/texture-store.ts) with oak veneer, linen, red brick, travertine and white tile. Colour, normal and packed ORM WebPs are read locally with Sharp into RGBA DataTextures. Roughness and occlusion requests share ORM. One set gave three sources. Both five sets once and 576 placements cycling those sets gave 15, **5,513,328 compressed bytes and 33 MiB decoded**. Requesting the same ORM URI under colour policy split the source to 16. Releasing the scope returned live sources and decoded bytes to zero. These are source counters with a substituted loader. Measure browser decode, map views, mips, staging, transfers and simultaneous release separately at H1.

## History and recovery

[Raw history and refusal samples](samples/house-boundaries.json.gz) · [Admission and capture](../../../../packages/project-model/src/units/acceptance.ts) · [Restore](../../../../apps/editor/src/lib/authoring/f4/acceptance-coordinator.ts)

One series per arm in a single Node process, stock first, then record sharing, then recapture. Compare large effects within this sequence. Cache warmth and GC can affect differences between arms. Alternate 120 chair moves. Depth reached 100 states at edit 99 and stayed there. Check every restored content identity on 99 Undo then 99 Redo and final canonical bytes. Heap is change in JS heap used from that arm's baseline after two forced collections per sample. It includes caches and harness, excludes Stage, GPU and peak transients. Logical JSON is the sum of canonical byte lengths for the retained states. It overlaps heap and cannot be added to it.

| Stock input | Heap growth MiB after 25 / 50 / 99 / 120 moves | After full return | Logical JSON MiB at 120 |
|---|---|---:|---:|
| Shell | 5.6 / 7.3 / 10.5 / 10.6 | 10.6 | 6.3 |
| 1,022 boxes | 58.1 / 120.1 / 250.0 / 250.1 | 250.1 | 66.3 |
| Loose Forms | 80.9 / 157.9 / 356.7 / 356.7 | 356.7 | 87.4 |
| Repeated cases | 10.3 / 15.9 / 27.0 / 27.1 | 27.1 | 21.6 |

**A misleading improvement.** After normal acceptance checks, the lab reused equal frozen entity records at the same index and verified full deep equality. It kept the entire canonical string. For loose Forms this took growth at edit 120 down to 90.8 MiB. But that newly assembled envelope missed the frozen-object admission cache. The first 99 Undo took **2,654 ms** against **3.8 ms** stock. After the round trip growth was **398.6 MiB**. The cache could retain newly read graphs alongside the history states.

**Discriminating control.** Give that exactly equal graph back to the stock whole-unit sharing hook as the baseline for the already admitted value. It transfers admission to its frozen capture. The first 99 Undo now took 13.3 ms. After Redo, growth stayed at 90.8 MiB. The 1,022 boxes showed the same direction, 286.3 MiB after naive sharing versus 70.2 after recapture. Median loose Form acceptance rose from 43.9 to 46.6 ms including comparison. This bounded experiment establishes headroom and a recovery trap. It leaves all stock validations and restore comparisons in place. Any broader claim needs mixed edits, faults, branch discard, end-to-end presentation and process memory on the reconciled build.

**Repeatability.** A [second Node run](samples/node-repeat.json.gz) reproduced the 96-member miss (20.82 versus 0.46 ms), the unrelated chair contrast (41.50 versus 1.26 ms) and post-return loose Form heap growth (356.7 stock, 398.6 records only, 90.8 MiB recaptured). Timings varied materially. In that run the large folio toggle took 19.5 ms median and 54.7 ms worst. Recaptured Form edits reached 83.5 ms median versus 40.8 stock, with both experimental arms run later. There is no reliable estimate of the extra comparison cost from these ordered runs. Keep the memory finding separate from any latency decision. The tables above retain the first series. The browser was profiled separately and was outside this repeat.

## Replay

From the repository root on a clean checkout containing this folder. Use the pinned toolchain and installed Chrome. For the exact original build, copy this folder **after** building the clean tested revision, leaving production files unchanged. Rebuild clean before each browser variant. A later checkout reports its own HEAD. Compare recorded trees and fixture hashes before carrying an observation. No API, project store or new dependency is needed.

```sh
d=docs/plans/master-showcase/load
node "$d/read.mjs"                       # stored gzip JSON, no build
node "$d/read.mjs" --repeat              # second Node series only
npm ci --no-audit --no-fund
node_modules/.bin/tsc -p "$d"
house_probe() {
  node --expose-gc node_modules/vite-node/vite-node.mjs \
    -c apps/editor/perf/sl-family/vite.config.ts "$d/$1.ts"
}
for study in probe sharing selection locality boundaries member
do
  house_probe "$study" || break
done
npm run build -w @portfolio/editor
(cd apps/editor && ../../node_modules/.bin/vite preview --host 127.0.0.1 --port 4626 --strictPort)
```

With that preview running, in another root shell define the same variable and function and run `house_probe stage`. Stop the preview. For CPU attribution only, rebuild with `npm run build -w @portfolio/editor -- --sourcemap hidden`, restart the same preview, run `PROFILE=1 ROWS=shell,beds,repeat,form house_probe stage` and stop the preview. Each script replaces its own `/tmp/house-*.json`. Run sequentially and check each exit status. The browser owner closes each context and browser. Run `node "$d/read.mjs" /tmp` for the eight fresh outputs. The reader checks completeness, version, matched fixture digests, retained items, pan displacement, picks and render order. Timings use milliseconds rounded to four decimals in the JSON. Inspect any individual run with e.g. `gzip -dc "$d/samples/house-stage.json.gz"`. Preserve a new run separately from this dated evidence.
