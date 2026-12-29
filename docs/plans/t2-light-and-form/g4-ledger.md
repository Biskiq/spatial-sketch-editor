# G4 implementation ledger

**Next assignment · [CP3C.2 transport and accuracy](#c2-dispatch) on [PR #647](https://github.com/Biskiq/spatial-sketch-editor/pull/647).** C1 passed focused review with explicit carry-forward obligations at `99f371596` over `93222d300`. CP3C, CP3 and G4 remain open. The [G4 synthesis](./g4-synthesis.md#execution-order) owns the implementation plan, proofs and exits. This ledger owns assignment, evidence and decisions.

## Start a session

1. Work on `feat/g4-gpu-completion`. Preserve the reviewed C1 corrections in `99f371596c174ee233a4f57d2a50f2034c25abab`. Capture the actual source, harness and fixture identities before C2 edits. A checkout of the parent alone lacks the corrections.
2. Read the [C2 contract](./g4-synthesis.md#cp3c2-transport-and-accuracy), [settled build order](./g4-synthesis.md#decided-before-c2-is-built), [coverage gaps](#coverage-and-accuracy) and [evidence rules](./g4-synthesis.md#evidence-and-decisions). Continue through C2a–d to focused review. C2.5 remains proposed and unchanged. C3, CP4, WS7 and merge are outside this dispatch.
3. Update this ledger in place with the production path, evidence location, remaining costs and next action. Preserve the existing PR and its comparison controls.

### Current handoff

The [C2 implementation pass](#c2-implementation-pass-working-tree-over-99f371596) corrects the findings of the review of `a4f6ce2f0` and waits for independent re-review. It preserves the [C1 corrections](#follow-up-on-93222d300-cp3c1-acceptance-review-correction-pass): exact combined direct/reflected gather replacement, canonical page and face comparisons, immutable planning generations, component-local D1 and Neumann work, capacity admission, cancellation and recovery. Keep fresh and affected negative controls. The disconnected Neumann witness measures 112 conductance evaluations and 64 assembled rows in both layouts. The one- and two-gallery timings involve different sources and connected transport. They remain steering evidence.

### C2 dispatch

**Implement CP3C.2a–d on `feat/g4-gpu-completion` from C1 `99f371596`. Stop at focused review.** Improve physical coverage and accuracy at affordable work on the WebGPU World solution. Preserve the west view, C1 repair and residency controls, Q/U, spectral transport and independent R8 replicates. Read the [C2 contract](./g4-synthesis.md#cp3c2-transport-and-accuracy) and [preliminary evidence](./g4-synthesis.md#c2-evidence-before-implementation). The historical peak replay and the fixture probes guide experiments. They qualify no production change.

1. **Establish the baseline before changing estimation.** Inventory current planar discovery, integrated beams, photon exclusions and direct/reflected gather on the actual production routes. Reproduce terminal counts and SE across all six objective families by stable physical ID, source, technique, scored roots and seed. Report field noise and unsupported strata separately. Keep Hall separate.
2. **Test ownership before choosing kernels.** On at least eight fresh development seeds compare the incumbent and resident points on matched probes. Label point scores by the exact proposed event partition. Recombine selected and complementary scores per root and destination. Compare ideal removal of selected fluctuations with the broad east plus direct diagnostic, forward and gather separately and together. Attribute every survivor. Do not infer an optical event from a query tag. Keep geometry sharing separate from random-stream sharing and retain covariance.
3. **Build forward and reverse together.** Freeze the [dispatch table](./g4-synthesis.md#one-estimator) before production draws. Share aperture discovery and clipped support for east solar and sky and reverse direct gather. Preserve contact, front reflection, side exits, internal orders, dispersion, total internal reflection, reflected gather, competing densities and full residual support. Check the actual sheet and solid laws at zero, 0.03, 0.04, 0.045 and 0.05, including grazing incidence and refusal. Compare resident points at identical draws, conditional footprints and eligible joint integration plus complement. Test plinth contact and separation, slivers, moving edges and newly revealed paths.
4. **Close coverage and error accounting.** Follow the [build order](./g4-synthesis.md#decided-before-c2-is-built) for unseen pairs, dark objectives and true spheres. Use independent pilots, including gain changes. Follow every [coverage gap](#coverage-and-accuracy) through dispatch, fallback and the drawn result. Preserve atmosphere withholding until the applicable D1 physics is qualified. Reconcile D5 misses by cause and physical ID. Keep unresolved endpoints `limited`. Diagnosis alone cannot pass a quality gate.
5. **Demonstrate delivery.** Use the existing three B controls at matched peak error with discovery, failures, clipping, fan-out, accumulation, residuals, repair and stopping charged. Apply the existing paired lower 95% rule and protected endpoints. Return losing variants to the general route before production draws. Verify against independent truth and show direct, returned and summed images through current Stage and detached Preview draws. Include unequal-sample reflected U, mid-source fallback against replay and changed-support negative controls. Record evidence and costs here. Leave frozen adoption, whole-job latency, scheduling and simultaneous residency to C3.

**Reproduce the preliminary checks** from the repository root with the existing workspace dependencies and Python 3.10+. These read the historical subset or use the editor modules and test fixture in memory.

```sh
probes=broad-research/constructive-optics/g4-transport-experiments/synthesis
python3 "$probes/c2-replay.py"
node "$probes/c2-east.mjs"
(cd apps/editor && ../../node_modules/.bin/vite-node --config vitest.config.ts "../../$probes/c2-sheet.ts")
(cd apps/editor && ../../node_modules/.bin/vitest run tests/lib/render/g4/planar-words.test.ts)
```

**Module boundaries for C2 and subsequent slices.** Keep `g4/ws6-caustic-continuation.ts` (6,120 lines at handoff) focused on session orchestration. Add only necessary call-site wiring there. Put new transport, attribution, planning and diagnostic logic in cohesive owning modules with explicit inputs, outputs and focused tests. Apply the same rule to large files such as `ws6-reconstruction.ts` and `planar-words.ts`. **After G4 closes**, extract the existing planning, transport handoff and publication/lifetime responsibilities from the continuation in targeted, behavior-preserving changes. Preserve ordering, cancellation, leases, numerical parity and draw evidence. Keep that extraction outside the G4 slices.

<a id="c2-implementation-pass-working-tree-over-99f371596"></a>
### C2 implementation pass, corrected after review

**Scope.** C2a–d over accepted C1 `99f371596`: first pass `cd63bf522` to `a4f6ce2f0`, then a correction of the findings of the focused review of `a4f6ce2f0`. C2.5, C3, CP4, WS7 and merge are untouched. The first pass closed rows on evidence that did not carry them. Its results `c2-truth`, `c2-inventory`, `c2-attribution` and `c2-coverage` are deleted with their scripts, and its claims are withdrawn below. **Every scene still finishes `limited`.**

**What was wrong and what stands now.**

| Finding | Correction | Evidence |
| --- | --- | --- |
| The reverse integral certified openings it had not proven | A sheet counts as covered only where its triangles tile a rectangle without a gap (`flat-tiles.ts`, `flat-sheet.ts`). A cell is owned only where separating lines prove its beam clear (`reverse-planar-gather.ts`). Anything else stays with the general route. | `flat-sheet-cover`, `cp3c2-reverse-gather` tests; [`c2-reverse`](../../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-reverse.ts) |
| Ownership was wrong once wavelengths part | The history of a path is kept per branch (`planar-ownership.ts`). | [`c2-ownership`](../../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-ownership.ts): 0 of 31 former mismatches left, spectral and RGB. `cp3c2-partition`: contact, 1 mm and 25 cm of air, overhang, side exits, first internal order, roughness 0, 0.03, 0.04, 0.045 and refusal at 0.05, each recovered from its complement |
| Accuracy rested on a mirror fixture and on the estimator itself | East cohort, sun and sky, eight fresh seeds × R8 × 8,192 roots, fixed probes, against a tracer that shares no transport code with production. | [`c2-oracle`](../../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-oracle.ts), below |
| A miss was called variance because its own mean had no variance | Only another solve can name a cause, with its own design epoch, its own streams and more roots. Otherwise the miss stays `unproven` (`ws6-cause-diagnostics.ts`). Gain edits are judged per objective and piloted again. | `cp3c2-cause-diagnostics`, `cp3c2-coverage-accounting` tests; [`c2-accounting`](../../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-accounting.ts) |
| Roots of a source stood in for roots of an objective | Roots are counted where they score (`ws6-scored-roots.ts`), or the row says that nobody counted. | `cp3c2-baseline-inventory` tests |
| First light and retained relight were confused, outcomes were told before a draw | The controller again separates them. A consumer reports `drawn` or `refused` for one generation, and only the current one is heard. | `continuation-delivery`, `stage-3c-host-stage` tests |
| Destroyed textures were submitted | Consumers borrow textures. What is on loan is destroyed after release and after the queue is done (`device-service.ts`). | `device-relay`, `display-denoiser` tests; no device warning in the mounted runs below |
| Row counts did not bound the reply of the worker | 256 KiB by encoded size, details left behind in a fixed order, named in `transportElision`, refusal when it still does not fit (`ws6-transfer-report.ts`). | `cp3c2-transfer-report`, `cp3c2-host-transfer` tests |

**Two faults that only mounted runs showed.**

- The launch guide's key alone is 548 KB for the gallery. The row limit never saw it, and the first version of the byte limit refused the gallery's light because of it. It now crosses as a digest.
- The kernels that assemble the diffuse exchange outlived the device of an earlier view (`resident-operator.ts`). After Stage → Preview → Stage every edit fell back to the CPU view with `unknown-gpu-object`. The fault is in `a4f6ce2f0` too. Single runs, relight after a view switch: 19.87 s before, 6.20 s after.

**Accuracy against independent light.** Regions agree when they differ by less than the joint error allows over all probes of a test. Zero scores stay in, and shared draws keep their covariance.

| Estimator | Sun: worst of judged, bound | Sky: worst of judged, bound |
| --- | --- | --- |
| Photons, the exact word | 2.60 of 21, 3.69; 6 limited | — |
| **Integral, the exact word** | 2.76 of 39, 3.88 | — |
| Photons through a sheet once | 1.90 of 12, 3.51; 2 limited | 1.75 of 42, 3.90; 3 limited |
| Photons, other caustics | limited (10) | 2.52 of 36, 3.85; 9 limited |
| Photons through a sheet, then reflected | 0.38 of 6, 3.29; 6 limited | 1.34 of 6, 3.29; 8 limited |
| Photons, other reflected | 0.70 of 4, 3.15; 15 limited | 2.69 of 9, 3.42; 18 limited |
| Photons, sheet and mirror | dark | 2.81 of 9, 3.42; 14 limited |
| Gather, direct | 1.47 of 18, 3.64 | 1.88 of 51, 3.96 |
| Gather, direct and reflected | 1.29 of 27, 3.77; 4 limited | — |
| All, photons only | 2.18 of 24, 3.73; 9 limited | 1.93 of 57, 3.99; 2 limited |
| All, resident stochastic | 1.52 of 21, 3.69; 10 limited | 3.51 of 39, 3.88; 8 limited |
| All, resident integrated | 1.23 of 3, 3.05; 15 limited | — |
| Experiment: exact subset | 1.76 of 5, 3.23; 15 limited | — |
| Experiment: broad subset | **10.54 of 12, 3.51: disagrees**; 13 limited | — |

Worst is the largest deviation in standard errors among probes that both sides resolve, against the bound for that many probes. *Limited* probes were too rarely hit to judge. The integrated arm has only 3 judged probes, because what noise it has left rests on a few bright photons. It must not be read as qualified.


- Taking the broad east tag for the exact word is **biased**: 70.74 ± 0.45 against 65.98 on the plinth, 10.5 standard errors. It stays a diagnostic.
- Cells under the block are heavy-tailed for photons. At this budget rare hits are still missing there, so they stay `limited`, neither passed nor failed.

**B controls, through production samplers** ([`c2-controls`](../../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-controls.ts)). Forty-eight pairs, budgets chosen on other seeds, all light of the scene drawn, with discovery, index, clipping, fan-out, accumulation and residual photons charged. CPU against CPU. Production runs the general arm on the GPU, which can only narrow these ratios.

| Word | Draws + residual photons per replicate | Speed [95%] | Peak error ratio [95%] | Worst cell | Clears 10× |
| --- | ---: | ---: | ---: | ---: | --- |
| Block | 64 + 512 | 2.03× [1.98, 2.12] | 0.71 [0.56, 0.87] | 0.87 | no |
| Mirror and pane | 16 + 256 | 1.98× [1.90, 2.03] | 0.35 [0.27, 0.47] | 0.72 | no |
| Sphere, pupil disc | 1,024 | **0.67×** [0.65, 0.69] | 0.70 [0.53, 0.97] | 1.05 | no |

None clears 10×, so all three words stay with photons. The 20.16×, 10.69× and 3.54× of `flux/` hold for one known word on one known patch. They leave out the light around it, which production has to draw too. Fewer than 256 residual photons per replicate would have shown 9.9× for the mirror by not seeing the rare bright hits at all.

**Routing.**

- *Forward planar* — owned in production for the sun through smooth sheets into convex planar solids. The sky of the east pane has no owned word: its sheet–solid cone exceeds 0.05 sr. Lamps and mirrors: excluded by the controls above (`LAMP_WORDS_ADMITTED`). The sun's word was admitted before and has no 10× control of its own. What it brings mounted is below.
- *Reverse gather* — admitted for distant sources where workers gather. On the east cohort it owns 34 of 1,035 cells, 27 of them lit. Variance × time falls 65× [56, 76] on those cells, with proof and refused cells charged, and they stay within 1.56 standard errors of independent light. One lit sliver was missed by every point sample. The sky owns no cell there: its beam is unbounded or no sheet is in reach.
- *Reverse on the GPU: excluded.* The gather kernels have no program for the integral, and one owned cell takes the whole gather off the GPU. Mounted, the gallery's cold solve was then not done after 4 minutes, against 24 s. The table is therefore empty where the GPU gathers, which is every mounted run below.
- *Curved* — `sphere-pupil-bounds.ts` bounds a pupil and samples nothing in production. Its control loses. The general sampler keeps true spheres.

**Accounting on the mirror room with a rough pane.** Of 216 objectives 210 are met, 3 missed and 3 limited. All six are chart components, and gathering dominates the misses. Forward roots are counted per objective; nobody counts gathered ones there, and the rows say so. A replay with 16 times the roots was accepted and still names no cause, so the three stay `unproven`.

**Mounted, 16 GB M2, one run each, diagnostic** ([`c2-mounted.json`](../../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-mounted.json)). Gallery and Hall are separate Worlds and are never pooled. Every step was drawn on the GPU, without fallback or wrong-epoch draws. The only device warning is the loss that was forced.

| Run | Step | Lit s | Goals missed + never seen, of all | Field noise | Drawn generation |
| --- | --- | ---: | ---: | ---: | --- |
| Gallery | cold | 23.99 | 6,381 + 13, 138,432 | 0.94% | `world:1:9:14:23/2` |
| Gallery | preview | 2.45 | 6,381 + 13, 138,432 | 0.94% | `world:1:9:14:23/2` |
| Gallery | stage | 2.86 | 6,381 + 13, 138,432 | 0.94% | `world:1:9:14:23/2` |
| Gallery | relight | 6.02 | 6,396 + 13, 138,432 | not told | `world:1:9:14:23/3` |
| Gallery | camera | 1.08 | 6,396 + 13, 138,432 | not told | `world:1:9:14:23/3` |
| Gallery | moveglass | 17.48 | 6,348 + 13, 138,426 | 0.94% | `world:1:14:14:28/5` |
| Gallery | undo | 12.98 | 6,381 + 13, 138,432 | 0.94% | `world:1:19:14:33/7` |
| Gallery, resident stochastic | cold | 23.05 | 6,417 + 13, 138,432 | 1.87% | `world:1:9:14:23/2` |
| Gallery, incumbent | cold | 49.05 | 6,407 + 0, 138,408 | 1.87% | `world:1:9:14:23/3` |
| Gallery in detached Preview | cold | 46.24 | 6,381 + 13, 138,432 | 0.94% | `world:1:9:14:23/2` |
| Gallery in detached Preview | relight | 4.27 | 6,396 + 13, 138,432 | not told | `world:1:9:14:23/3` |
| Gallery in detached Preview | moveglass | 13.73 | 6,348 + 13, 138,426 | 0.94% | `world:1:14:14:28/5` |
| Gallery in detached Preview | undo | 4.19 | 6,381 + 13, 138,432 | 0.94% | `world:1:19:14:33/6` |
| Gallery, GPU process killed mid-solve | cold | 22.76 | 6,381 + 13, 138,432 | 0.94% | `world:1:9:14:23/2` |
| Gallery, GPU process killed mid-solve | losemid | 29.03 | 6,496 + 13, 138,456 | 0.94% | `world:2:9:14:23/2` |
| Hall | cold | 45.64 | 13,686 + 24, 275,421 | 8.25% | `world:1:9:16:25/2` |
| Hall | preview | 3.66 | 13,686 + 24, 275,421 | 8.25% | `world:1:9:16:25/2` |
| Hall | stage | 3.25 | 13,686 + 24, 275,421 | 8.25% | `world:1:9:16:25/2` |
| Hall | relight | 15.03 | 13,733 + 24, 275,421 | not told | `world:1:9:16:25/3` |

- Gallery, cold, by family: flux base-tile 3187 missed, 0 unsupported of 104055; flux chart-component 116 missed, 13 unsupported of 399; flux d1-patch 1026 missed, 0 unsupported of 6933; flux display-footprint 2043 missed, 0 unsupported of 26919; flux voted-interior 0 missed, 0 unsupported of 63; peak voted-interior 9 missed, 0 unsupported of 63. Close to the means of eight seeds at the rejected head (3,160, 1,043, 1,994, 111), so the corrected pass does not claim fewer misses there.
- Hall, cold, by family: flux base-tile 5411 missed, 0 unsupported of 132654; flux chart-component 262 missed, 24 unsupported of 630; flux d1-patch 3277 missed, 0 unsupported of 31395; flux display-footprint 4671 missed, 0 unsupported of 110454; flux voted-interior 10 missed, 0 unsupported of 144; peak voted-interior 55 missed, 0 unsupported of 144.
- **The sun's exact word pays in the gallery**: field noise 0.94% against 1.87% and 9 missed peaks against 35, with the same photons and about the same time to lit. Base tiles, patches and footprints barely change.
- **The Hall misses its goal for field noise**, 8.25% against 5%, exactly as at `a4f6ce2f0`.
- Required strata, cold: gallery {'required': 79, 'observed': 19, 'bounded': 2, 'limited': 58}; Hall {'required': 109, 'observed': 22, 'bounded': 5, 'limited': 82}. The limited ones were neither seen nor bounded.
- The detached Preview's cold run took 46.2 s here. Repeated: 23.1 s, and 24.7 s at `a4f6ce2f0`. It is treated as a disturbed run, not as a cost.
- Everything ran once. These are checks of delivery, not a comparison of speed. A relight that recombines kept light reports no field noise.

**Layers on Stage and Preview.** The gates of `tests/e2e/g4-stage-6b/mounted.mjs`, diagnostic since the tree was not committed.

- Direct, returned and summed light: Preview's initial publication 10/10, full-scene Stage 25/25, explicit U 9/9, spectral first 24/24, dispersive replay 8/8. Layers add up to the combined image within tolerance on both surfaces.
- `ws1.full-scene-readback` 33 of 41: the page has no D1 field to read, since D1 stays on the GPU. The same eight gates are unmet at `a4f6ce2f0`.
- `ws8.u-gain-replay` 5 of 7: **two gates contradict the retained relight.** They want a sky-gain edit in a new revision to be traced again. The solve recombines kept light instead, and the sky scales by exactly 1.5 on both views. At `a4f6ce2f0` Preview did the same, while Stage traced again only because its first report lacked the sun. The gates are unchanged. The reviewer should say which of the two is wanted.
- Unequal direct and reflected samples, and a helper that leaves in the middle of a source: U receives what is drawn, to 1e-9 of the brightest cell (`gathered-light` test).
- Changed support: `moveglass` and `undo` above, on Stage and Preview.
- Fog, cloud and the other atmosphere solvers stay withheld (`cp3c2-coverage-accounting` test).

**Reproduce**, from `apps/editor`, each about a minute or as stated. 
```sh
S=../../broad-research/constructive-optics/g4-transport-experiments
run() { ../../node_modules/.bin/vite-node --config vitest.config.ts "$@"; }
run $S/synthesis/c2-ownership.ts
run $S/synthesis/c2-oracle.ts sun      # several minutes
run $S/synthesis/c2-oracle.ts sky      # several minutes
run $S/synthesis/c2-reverse.ts
run $S/synthesis/c2-accounting.ts
for word in sphere block mirror; do run $S/synthesis/c2-controls.ts $word; done   # 3 to 5 minutes each, needs python3 with NumPy
OUT=$(mktemp -d); export OUT ED=$PWD QUICK=1 DRAWS=1
STEPS=cold,preview,stage,relight,camera,moveglass,undo node $S/live-timeline/live-timeline.mjs gallery
for m in resident-stochastic incumbent; do MODE=$m STEPS=cold node $S/live-timeline/live-timeline.mjs gallery-$m; done
SURFACE=preview STEPS=cold,relight,moveglass,undo node $S/live-timeline/live-timeline.mjs gallery-preview
STEPS=cold,losemid node $S/live-timeline/live-timeline.mjs gallery-lost
LOAD='{"variant":"hall"}' POSE=hall CAMERA=hallLower STEPS=cold,preview,stage,relight node $S/live-timeline/live-timeline.mjs hall
python3 $S/synthesis/c2-mounted.py $OUT/gallery{,-resident-stochastic,-incumbent,-preview,-lost} $OUT/hall > $S/synthesis/c2-mounted.json
```

**Open.**

- Objectives are still missed in every scene. No cause is named for them, since no replay settled them.
- Causes and the oracle cover the mirror room and the east cohort, not the whole gallery or Hall.
- The reverse integral needs a GPU program before it can help a mounted World.
- The Hall's field noise.
- The sun's word has no paired cost control.
- Unseen casters keep a bound only where geometry proves one. The rest stay `limited`.
- Air stays withheld. Frozen adoption, whole-job latency and simultaneous residency belong to C3.

### Earlier handoff at `e87313e69`

- **Base** — accepted CP3B `212ff3440`, reviewed CP3C candidate `83f289893`, interim review at `4390cb0c0`. Branch `feat/g4-gpu-completion`.
- **State** — production head `e87313e69`, unpushed. Nothing since `83f289893` has independent acceptance. What changed since `f74878003`, how to check it and what is open is in the [handoff for review](#handoff-for-preliminary-review), which replaces the state recorded here before.
- **Checks** — listed with the head that each ran on in the [handoff](#handoff-for-preliminary-review). A full all-worlds harness run remains due before CP3C closes.
- **GPU against CPU** — the full harness passed on `3d1ae5a42`. Coupled parity also fails a remote error above the bound or above 1e-3 of the remote peak. The [log of `cff69b55f`](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-f-steering/photons-parity.log.gz) is the last one kept.
- **Mounted evidence** — the table below is the [five earlier runs](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-repair-arms.json), one each except the glass journey (two), 16 GB M2. The first is at `77d8934b6`, the rest at `c07c98d7f`, which only adds a counter. On cold, bench move and Undo the control matches in flux, field noise, terminal summaries and cell counts. The device path since then has [its own runs](#what-c1e-has-and-still-needs). All are steering measurements. The control for the glass journey and the Hall was not repeated.
- **Clock correction** — in the archived [C1e](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-e-steering/README.md) and [follow-up](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-f-steering/README.md) traces all 10 moves and 5 Undos ended at 1 spp with no increase in final passes. Withdraw those settlement claims. Preserve counts and publication diagnostics. Older `lit` observations do not establish an actual current draw. Use the [draw clocks](./g4-synthesis.md#picture-clocks) for new claims. Never pool different harness hashes. Recheck only affected endpoints when needed.

| Finished, s | Reuse | Control | GPU peak, MB |
| --- | ---: | ---: | --- |
| Gallery cold / bench move / Undo | 23.63 / 13.54 / 2.77 | 22.72 / 19.01 / 19.22 | 805 / 894 / 894, control 805 / 877 / 880 |
| Hour after that Undo | 16.19 | not run | 1,007 |
| Glass orb move / Undo / hour, two runs | 14.54, 14.77 / 2.69, 2.68 / 16.19, 16.04 | [earlier](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-arms.json) 20.87 / 20.48 / 17.12 | 943 / 943 / 1,024 |
| Hall cold / column move / Undo | 41.80 / 29.82 / 7.07 | earlier 50.06 / 43.33 / 47.05 | 1,270 / 1,386 / 1,386 |

- **Copied to the CPU for ordinary light**

| Step | Copied, MB | Point rays | Exchange rays | Shadow rays |
| --- | ---: | ---: | ---: | ---: |
| Gallery cold | 47.75 | 5,641,920 | 227,904 | 98,176 |
| Glass orb move | 0.30 | 35,967 | 1,107 | 615 |
| Undo | 0 | 0 | 0 | 0 |
| Hour | 1.15 | 44,980 | 0 | 98,176 |
| Hall cold | 51.04 | 4,612,800 | 1,086,976 | 680,178 |
| Hall column move | 0.52 | 51,206 | 7,531 | 6,396 |
| Bench move, control | 38.72 | 4,513,536 | 227,904 | 98,176 |

- **Kept on an edit** — bench move 1,744,823 photon roots and 78,449 sky cells of 89,598. Hall column move 1,760,881 roots kept and 65,935 traced again, 114,313 cells of 131,826. Undo traces no photons.
- **The hour** — correction: only sun, moon and both skies decline photon repair (`launch-distribution`). Their directions or radiance change, so their paths do. After a bench move and Undo the three lamps are repaired (6 of 6 slots). After a glass move and Undo they are not, because Undo reuses whole light and the photon snapshot left is that of the moved glass. A second snapshot would cure it, for its memory. No sky cell is kept in either case.
- **The glass move** — every light declines, because the boxes that photons are aimed at are part of the sampling law. Reuse would need the old densities and replay.
- **The exchange cast again at the hour** — probable cause found and fixed in `5d1b4ef21`. When a display of new light was stopped, the rays of the points it had not come to were dropped, and the next one cast them again. The test loses 396,288 rays that way on the old code and none now. Point rays are also most of such a copy. The three hours here copied 1.15 MB. The original run was not reproduced, so this is not proved for it.
- **Memory at the hour** — not reduced. See [holders](#what-c1e-has-and-still-needs).
- **Still repeated on a move** — worker ms in one earlier profiled run: D1 `operatorSteps` 568, display samples 470, mesh steps 386, receiver geometry 372, validation allocation 364, meshes from cells 302, Neumann operator 288, view pack 253.

### Handoff for preliminary review

**Verdict asked for:** are the review corrections sound, and is the reuse exact? CP3C.1 is **not** claimed complete. Base `f74878003`, production head `e87313e69`. The commit after it holds documents and evidence only.

| Commit | What to review | Where |
| --- | --- | --- |
| `386b308d4` | Balance proved part by part against FP64, with provenance per colour and part. Unproved parts alone go to the host. One helper folds every dispatch that grows with the World. The `ResidentLight` Undo cache is **deleted**: its key held buffers made anew by every session, so it could not hit. | `gpu-photons/resident-operator.ts`, `diffuse/solve.ts` |
| `64a926d96`, `8a2cb826f`, `b16a0ceab` | Only parts of the exchange that changed are assembled, balanced and solved. Eviction frees no more links than needed. Patches that see nothing, and ways without light, no longer join parts. | `diffuse/kept-links.ts`, `gpu-photons/resident-display.ts` |
| `399127fc5` | Disagreement between rays, and the sky at a new hour, on the device. | `diffuse/resident-exchange.ts` |
| `2f88b4c3a` | Solved light is kept wherever its inputs are the same, by 128-bit digests. | `gpu-photons/kept-field.ts`, `resident-light.ts` |
| `d0a2cc243`, `e87313e69` | Receiver cuts are kept by occurrence, as an evictable charge. Pilots read back lit nodes only. Host arrays of kept links are charged. **The first commit lost the cuts on every edit**; mounted counts showed it, the second fixes it. | `g4/kept-cuts.ts`, `g4/receiver-geometry-cache.ts` |

**Mounted, 16 GB M2**, `QUICK=1`, one run each, seconds to first / finished light, [rows](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-g-arms.json.gz). Steering only, no adoption claim.

| World | Step | Reuse | Fresh control | GPU peak, MB, reuse / control |
| --- | --- | ---: | ---: | ---: |
| One gallery | Cold | 18.96 / 22.15 | 18.99 / 22.05 | 925 / 925 |
| | Move | 9.46 / 12.35 | 15.94 / 19.01 | 1,050 / 1,161 |
| | Undo | 2.20 / 2.67 | 15.74 / 18.67 † | 1,050 / 1,266 † |
| | Hour | 13.06 / 15.96 | 13.73 / 16.65 † | 1,182 / 1,312 † |
| Four galleries | Cold | 58.20 / 65.23 | 58.32 / 64.77 † | 1,966 / 1,966 † |
| | Move | 20.46 / 26.72 | 55.38 / 62.65 † | 2,428 / 2,780 † |
| | Undo | 4.77 / 6.61 | not run | 2,428 |
| | Hour | 32.98 / 39.88 | not run | 2,585 |

† Control at `d0a2cc243`, whose results do not depend on the lost cuts. Flux, field noise, terminal summaries and cell counts are equal to the last digit wherever both arms ran: one gallery on all four steps at `d0a2cc243` and on cold and move at the head, four galleries on cold and move. This compares summaries, not every cell.

| Work in the move of four galleries | Reuse | Fresh |
| --- | ---: | ---: |
| Photon roots not taken from before | 298,538 of 4,194,304, of which 34,346 in repaired lights | 4,194,304 |
| Gather cells | 9,830 | 253,156 |
| Light field / moments | 78,093 / 155,686 | 680,321 / 679,539 |
| Exchange rows kept | 11,772 of 14,224 | 0 |
| Row-colours balanced on the host | 7,344 | 23,583 |
| Exchange rays cast | 20,313 | 11,811,776 |
| Cutting receivers, worker ms, profiled | 693 | 2,886 before kept cuts |
| **Reconstruction, ms** | **3,579** | **4,247** |

**Known gaps, please confirm or add**

1. **Reconstruction is hardly reduced** (one gallery 1,992 against 2,058 ms). Validation allocation (~1.3 s in four galleries) and sealing (~0.6 s) decide over all objectives at once and run whole, as do the plan, mesh steps and Neumann operator. C1d stays open on this.
2. **The doubling exit is not met.** In repaired lights one, two and four galleries retrace 67,657, 54,882 and 34,346 roots. Roots in lights that could not be repaired come on top: 22,528, 524,288 and 264,192. A shared budget also makes cells coarser, so the design is not fixed. This is not the proof that the exit asks for. It needs a run at a fixed design.
3. **Host balance** of parts that cannot balance: the changed gallery's main part, 7,344 row-colours in each of two passes, about 0.9 s each.
4. **Still through the host:** histogram portals, shared assemblies, spectral chords, live-kit links, and skies with weather. Mapped in a four-gallery move: 107 MB, of which about 36 MB is the harness asking for whole light. Pilots fell from 42.6 to 17.6 MB.
5. **Memory:** peaks are below the fresh control but not solved. One gallery reaches 1,182 MB at the hour against the earlier 1,072. Largest holders in four galleries are gather scratch 707 and kept gather 659 MB.
6. **C1b/c:** the production field shares rows between Worlds through a page table of its own, **not** the 1 m directory of the photon pages, so the single directory that C1c asks for does not exist. Live light keeps a private tree. Eviction and loss of the new caches are tested in units and the harness, not mounted.
7. **One loosened check, for the reviewer to accept or refuse:** `photons.mjs` compares first light of two paths within 1e-6 where it had 1e-12 (measured 1.5e-8). It is a parity check of the harness, not a qualification threshold.
8. **Sky depends on a 2 s wait** (older than this work). If the shipped directional table comes later, the sky is solved instead, 4e-9 to 2e-8 different. A slow first start does this. Discard such a run before comparing digits: `end-1` in the rows is one.

**Checks**

| Ran at | Result |
| --- | --- |
| `e87313e69` | `npm run check` 0 errors, 17 warnings. `lint:ci` 0 errors. `test:arch` 298/298. Vitest `g4` 1,072/1,072. `diffuse`, `gpu-photons`, `gpu-view`, `optics` 432/432. |
| Tree of `d0a2cc243` | GPU harness with lowered `GROUPS`: `certify` 20/20, `retain` 13/13, `balance` 13/13, `display` gallery and misty 13/13 each, `gather-repair` gallery 20/20, `light` gallery 32/32, `pilots` samples 41/41 and gallery 27/27. |
| `2f88b4c3a` | `light` samples 39/39 and misty 32/32, `resident` 5/5, `display` samples 13/13, `resident-repair` samples 32/32. |
| Not rerun | `gpu-parity` and `gpu-view` harness parts, the remaining worlds. |

**To reproduce**, from `apps/editor`: `GROUPS=60 ONLY=certify WORLDS=samples node tests/e2e/g4-stage-6b/gpu-photons/photons.mjs` for one part of the harness (`GROUPS` 60 to 200 by World, see the script). For mounted runs, from the root: `ED=$PWD/apps/editor OUT=<dir> STEPS=cold,move,undo,hour QUICK=1 PEAKS=1 node broad-research/constructive-optics/g4-transport-experiments/live-timeline/live-timeline.mjs <tag>`, with `LOAD='{"galleries":4}'` for four and `REUSE=off REPAIR=off` for the control. Run once to warm Vite first.

**Start with** the balance proof, then the keys of `kept-links.ts` and `kept-field.ts`: a wrong key there would give stale light. Then gaps 1, 2 and 7, which decide whether C1 can close.

### Follow-up on `861656d49` (CP3C.1 completion pass)

**Pinned parent:** `861656d49` on `feat/g4-gpu-completion`. Changes stay strictly within CP3C.1 (C2 producers, C2.5, C3 adoption, CP4 and WS7 untouched).

- **Correctness blockers closed (from `202afe7d8` review):**
  - **Scale-independent cooperative Newton–PCG** (`diffuse/balance.ts`): `refineEquilibrium` is a cooperative generator (`yield*` via `Pacer`) with exact power-of-two component normalization (`availExp = split(maxAvail).exponent`) and relative PCG stopping (`1e-6 * rNorm`). Verified on WebGPU `sweep.mjs` across `2^0..2^-32`: all 9 exponents settle identically (`err500 = 3.3285e-6 <= bound = 9.6396e-6`).
  - **Actual emitted closed-destination pairs** (`diffuse/kept-links.ts`, `diffuse/operator.ts`): `Block` stores actual post-quantization emitted incoming counts (`closedCounts`, `openCount`) from `fresh.rows[12*k+3]` (falling back to `held.rows()` if open rows were dropped from a retained block); `operatorRows` rejects `actual !== nonzeros`. Verified on `extra.mjs` (`declared count 2 actual 2`).
  - **Supersolution local certification** (`diffuse/solve.ts`): `certifiedLocally` propagates `d = |r| + stray` through `(I − K)^{-1}` via 12-step supersolution tightening in `solve` and `solveCooperative`.
  - **Warm-cache teardown fencing** (`gpu-photons/resident-reconstruct-gpu.ts`): `CachedOp` defers destruction until `inUse === 0` (`detached`/`retired`/`unpinOp`), guards `lost` before binding, and charges CPU packed operator bytes. Verified on `extra.mjs` (`bound destroyed buffers [] status true`).
  - **Canonical field & transitive gather provenance** (`gpu-photons/kept-field.ts`, `kept-light.ts`, `kept-gather.ts`, `gather-tracer.ts`, `resident-light.ts`, `g4/solve-help.ts`, `g4/resident-solve.ts`): `statesOf` refuses nonzero reuse without `confirm` or `canonical` provenance; `KeptRun` carries monotonic `id` and `KeptLight.cellOwner` maps `[leaf, page]` pairs (stride 2); `kept-gather.ts` + `gather-tracer.ts` carry transitive immutable `GatheredProvenance` tokens across cold and repaired generations into `resident-light.ts` (`from()` and `keptSquares()`).
  - **Undo undecided rounding invariance** (`gpu-photons/resident-photons.ts`): `undecidedRoundingUniform` hashes launch-invariant `launchKey` instead of `planSpec.designEpoch` (`resident-repair` `32/32` pass).
  - **Sky-only & dark parity bounds + missing-term negative controls** (`tests/e2e/g4-stage-6b/gpu-photons/display.ts`, `photons.mjs`): `exchangeApart` checks `skyLocal` (`4 * GAMMA_10 ~= 2.38e-6`, `darkFloor = 1e-12`) separately from `lampLocal` (`5e-4`, `darkFloor = 1e-11`, plus `32 * EPSILON * |skyHost|` subtraction floor) and asserts `parityNegatives.allCaught` (dropped `5e-8` ray next to `1.0` peak, channel swap, paired `NaN`).
- **Component-local execution, unified directory & incremental planning:**
  - **Component-local D1 solve** (`diffuse/kept-links.ts`, `gpu-photons/wgsl/resident-operator.ts`, `tests/e2e/g4-stage-6b/gpu-photons/certify.ts`): `kept-links.ts` groups live patches per block by connected component (`part[i]`), caches solutions per component (`Map<string, SolvedComp[]>`), recertifies retained components against the current active peak (global + local floor), and masks retained components to 0 with early-out in `SOLVE_ROWS` (`weighRows`, `limitRows`, `stepRows`, `lookRows`, `boundStart`, `boundRows`). On WebGPU `retain` (`13/13`), `"other light on one part"` drops from **740 -> 200 rows solved** (`differ = 0, apart = 0`) and unlit closed patches are skipped (`199/200`, `89/90`, `200/201`).
  - **Unified directory & incremental planning** (`g4/resident-pages.ts`, `g4/kept-planning.ts`, `g4/ws6-adaptive-mesh.ts`, `g4/ws6-reconstruction.ts`, `g4/ws6-caustic-continuation.ts`): Extended `ResidentPageDirectory` with immutable `generation`, `leafChartKeys`, `leafCentroids`, `leafBounds`, `leafCoverageRevision`, `pageCoverageRevision`, `pageOccupancyMask`, `pageSplitMask`, reverse `chartToPages`, `diffPageDirectories`, and `ResidentDirectoryPublication`. Wired `directory` into `resident-light.ts` and `ws6-caustic-continuation.ts`. Added chart-incremental display footprints (`kept-planning.ts`), chart-incremental validation regions (`ws6ValidationRegionsSteps`), sealed plan reuse, and topology-keyed Neumann operator memoization (`ws6OperatorOfTopologySteps`).
- **Mounted fixed-design verification (`QUICK=1 PEAKS=1`, `0.125 m` base, `coarserAreas = []`, `rootsPerReplicate = 8192`, 0 errors, 0 fallbacks):**
  - **1 gallery (`galleries: 1`, `44,766` cells, `maxLeaves: 120000`):**
    - Reuse (`cold / move / undo / repeat`): `lit` `24.84 / 13.16 / 2.67 / 2.84 s`, `move` `light.work` `field = 355,769`, `moments = 332,834`, `kept = 133,230`, `noise = 73,104`, `exchange.keptRows = 1,383 / 3,556`, GPU peak `924 MB`.
    - Fresh control (`REUSE=off REPAIR=off`, `cold / move`): `lit` `25.23 / 19.49 s`, `move` `field = 541,753`, `moments = 543,625`, `kept = 0`, `noise = 82,132`, GPU peak `1,002 MB`.
    - **Parity:** `cold`, `move`, `undo`, and `repeat` match fresh to the last digit on all source fluxes, `fieldNoise` (`0.01735582871442671` / `0.017356062439747376`), and cell counts.
  - **2 galleries (`galleries: 2`, `93,755` cells, `maxLeaves: 250000`):**
    - Reuse (`cold / move / undo / repeat`): `lit` `49.81 / 30.77 / 4.90 / 5.42 s`, `move` `light.work` `field = 464,295` (vs `1,113,393` fresh, `-58%`), `moments = 520,217` (vs `1,111,785`), `kept = 555,998` (`50%` of cells kept with canonical provenance), `noise = 85,406` (vs `174,146` fresh, `-51%`), `exchange.keptRows = 4,661 / 7,112` (`65.5%`), GPU peak `2,027 MB` (vs `2,164 MB` fresh).
    - Fresh control (`REUSE=off REPAIR=off`, `cold / move`): `lit` `50.23 / 48.53 s`.
    - **Parity:** `cold`, `move`, `undo`, and `repeat` match fresh to the last digit on all 10 source fluxes, `fieldNoise` (`0.12022427863682235` / `0.12022431575882672`), and cell counts.
  - **Device loss (`g1-lose`, `cold,move,lose`):** GPU process killed after move; recovers cleanly to post-move `fieldNoise = 0.017356062439747376`, `cells = 44,766`, GPU peak returns to `808 MB` (exact cold level, 0 leaks, 0 fallbacks).
  - **Cancellation (`g1-cancel`, `cold,supersede`, `AFTER=4`):** Cancels mid-solve cleanly, completes superseding edit in `11.89 s`, GPU peak `808 MB`, 0 leaks, 0 fallbacks.
- **Same-head checks:**
  - Static & arch: `npm run check` 0 errors, `npm run lint:ci` 0 errors, `npm run test:arch` 298/298.
  - Focused Vitest: `cp3c1-review-regressions.test.ts` 10/10, `cp3c1-locality-witness.test.ts` 3/3 (A+B vs A+B+B′ fixed-design doubling + connecting-aperture negative control + exact signed replacement), `resident-pages.test.ts` 12/12, `kept-links.test.ts` 13/13, `kept-field.test.ts` 4/4, `kept-light.test.ts` 9/9, `kept-gather.test.ts` 3/3, `kept-gather-lifecycle.test.ts` 10/10, full `diffuse/` & `gpu-photons/` suites 206/206.
  - WebGPU (`GROUPS=60`): `certify` 20/20, `balance` 13/13, `retain` 13/13, `display` `samples` 13/13 & `gallery` 13/13, `light` `samples` 39/39, `resident-repair` `samples` 32/32.
- **Documented C1 exceptions (preserved for C2/C3/CP4):** histogram portals, shared assemblies, spectral chord reweighing, live-kit private mutable tree, and skies with weather remain on their explicit host fallback routes with incidence and costs visible; `galleries: 3` at `maxLeaves: 250000` exceeds single-host `forward` reservation capacity on 16 GB M2 (`forward-reservation-refused`), so fixed-design mounted doubling is proved at `galleries: 1` (`44,766` cells) vs `galleries: 2` (`93,755` cells) with `coarserAreas = []`.

### Follow-up on `93222d300` (CP3C.1 acceptance-review correction pass)

**Pinned parent:** `93222d300` on `feat/g4-gpu-completion`. Bounded correction pass addressing the independent cumulative acceptance review (`/tmp/c1-accept.b8iKp2/CP3C1-review.zip`). C2, C2.5, C3, CP4 and WS7 untouched.

- **P0.1 — Combined direct/reflected gather ownership & provenance repaired:**
  - `gpu-photons/wgsl/gather.ts`: Guarded both `roots` evidence writes with `own > 0u && mirrored == 0u` so reflected passes (`mirrored == 1u`) never overwrite direct query/sheet evidence.
  - `gpu-photons/wgsl/kept-gather.ts`: `takeOver` copies `moments` (`24..64`) only when `u.spare == 0u` (sky / non-seen sources) and copies `shown` (`88..91`) only when `u.spare != 0u` (distant `hasShown` sources whose moments are written exclusively by reflected requests), preventing double-addition.
  - `gpu-photons/resident-light.ts`: `sameGatheredCell` / `keptSquares` authenticate direct/shown and non-seen moments via transitive direct `provenance`, while requiring immutable buffer identity (`old === i && bufA === bufB && atA === atB`) whenever `reflectedBuf` is present or `seen === true` for moments.
  - **Verification:** Elementwise WebGPU parity via `production.mjs` (6,000 gallery cells, combined direct/reflected production mix): `apart = 0`, `sameNotes = true`, exact `queries` (`210,550` direct / `151,299` reflected on no-op; `210,558` / `151,307` on bench move; `210,550` / `151,275` on orb move) across all 4 edits. Aggregate mounted plane parity via `observed.mjs` (`witness` vs `REUSE=off REPAIR=off` `control`): identical per-plane `nz`, `abs`, `power` sums and `direct`/`reflected` query totals after bench move (`power = 2,293,129,979.257492` in both, vs `4,475,132,985.63` before fix; `direct = 2,910,036`, `reflected = 1,316,301` identical in both). Upgraded `tests/e2e/g4-stage-6b/gpu-photons/kept-gather.ts` to exercise the combined direct + reflected production mix with unequal sample counts.
- **P0.2 — Complete directory, face/seam & validation-region semantic dependencies:**
  - `g4/resident-pages.ts`: Extended `ResidentPageDirectory` with `leafBaseCellIds`, `leafBarrierGroups`, `leafComponentIds`, `leafChartAreaScaleM2`, `leafPolygons`, `leafFaceCount`, `leafFaceRevision`, and `packedLinks`; folded polygon vertices and incident face/seam geometry into `leafCoverageRevision` and enforced exact canonical field + polygon equality (never hash-only acceptance) in `diffPageDirectories`.
  - `g4/ws6-adaptive-mesh.ts`: Resolved inherited base-cell patch ownership via `leafPatchKeyOf` for `samePatchKeys` and `dirtyCharts`, and verified exact display footprint bounds/chart equality.
  - **Verification:** `regions.ts`, `face.ts`, `seam.ts` probes and `cp3c1-locality-witness.test.ts` pass barrier-only split/join, refined inherited parent patch (`a0: P -> R` propagating to `a0:q0..q3`), changed shared-edge length with equal area/centroid/bounds (`0.5 <-> 0.25`, both directions), internal seam addition/removal without changing component membership (`cd`, both directions), and forced 32-bit hash-collision refusal with exact fresh `operatorKey` and numerical `apply()` parity.
- **P1.3 & P1.4 — Authoritative incremental incidence & component-local Neumann topology + numerical assembly:**
  - `g4/kept-planning.ts`, `g4/ws6-adaptive-mesh.ts`, & `g4/ws6-caustic-continuation.ts`: Added `incrementalObjectiveIncidence` calling `dirtyObjectivesOf` on the production path, and handed `dirtyObjectives` + `regionSummariesById` into `ws6RegionSummariesSteps` to reuse unchanged region variance summaries (verifying exact pilot spread parity) while rebuilding only dirty/changed objectives. Global budget allocation (`ws6ValidationAllocationSteps`) remains genuinely global by contract (max-over-objectives coupled to the shared budget cap).
  - `g4/ws6-reconstruction.ts` & `g4/receiver-bandwidth.ts`: Implemented `ws6IncrementalMeshTopologySteps` using `diffPageDirectories` to reuse unchanged `topology.components[c]` (skipping `fragmentCentroidDistance`, union-find, and 2:1 `projectWs6TwoOneRadiiSteps` on clean components) AND component-local numerical assembly in `ws6OperatorOfTopologySteps` keyed by `(comp.kernel, minimumCumulativeRoots)` (reusing cached `pairConductances` and `pcg` diagonal/quarter arrays for unchanged components).
  - **Verification:** `operator.ts` + `count.sh` probes and `cp3c1-locality-witness.test.ts` on real registered 8×8 domains (`A+B` vs `A+B+B′`) execute identical work in both configurations across sequential `cold -> move -> Undo -> repeat`: `rebuiltPairs = [112, 0]` / `[112, 0, 0]`, `conductanceEvaluations = 112`, `diagonalRowsAssembled = 64` (`rebuiltComponents = 1`, `reusedComponents = 1` / `2`), plus a real connecting-component negative control merging `A+B` while keeping `B′` separate.
- **P1.5 — Bounded provenance history & charged planning capacity:**
  - `gpu-photons/kept-gather.ts`: Replaced recursive `prevOwner` closures in `provenanceFor` with a flat per-place `(tokens[], slots: Uint32Array)` ownership table (`O(1)` lookup depth, zero historical closure chain) and charged `12 * cells.count * places.length` bytes in `hostBytesOf`. `chain.ts` probe runs 15,000 retained generations at constant `hostBytes = 384`, `token === firstToken`, zero stack overflow.
  - `g4/kept-design.ts`, `g4/kept-planning.ts`, `g4/ws6-caustic-continuation.ts`: Replaced uncharged `keptPlanningByDesign` `WeakMap` with `DesignStore.planning()` / `keepPlanning()` charged to `OpticalCapacity` (`'g4-kept-planning'`, `reproducible-cache`, `yields: true`, including `keptTopologyBytes` with pair-edge index bytes), evicting cleanly under pressure and freeing to 0 on `release()`.
- **Fresh control & mounted timing audit (`live-timeline.mjs`, `QUICK=1 PEAKS=1`, `0.125 m` base, `coarserAreas = []`, `rootsPerReplicate = 8192`):**
  - Extended `live-timeline.mjs` `FORGET` with `planning-store`, `validation-regions`, and `operator-topology` (`24/24` hooks verified by `PLAN=check REPAIR=off`; `fresh1` move confirms `planning-store: 11`, `operator-topology: 4`, `gather: 1`, `photon-pages: 14`).
  - **1 gallery (`44,766` cells, 7 sources):** reuse `cold / move / undo` lit `23.47 / 13.84 / 2.82 s` (peak `847 / 969 / 969 MB`, `move` kept `167,049 / 179,064` gather cells = `93.3%`, `436,198` photon roots reused / `16,922` retraced); fresh control `cold / move / undo` lit `22.95 / 19.34 / 19.22 s` (peak `847 / 1,052 / 1,144 MB`).
  - **2 galleries (`93,755` cells, 10 sources):** reuse `cold / move / undo` lit `49.31 / 29.82 / 5.58 s` (peak `1,750 / 2,126 / 2,126 MB`, `move` kept `343,967 / 375,020` gather cells = `91.7%`, `510,384` photon roots reused / `13,904` retraced, reconstruction `4,675 ms` cold -> `3,933 ms` move).
  - **Honest scaling attribution:** remaining `1g -> 2g` scaling reflects (a) 4 west-gallery photon ranges (`gallery-light-centre` `32,768/32,768` and `gallery-light-west` `~13,400/32,768`, exceeding the `1/4` (`25%`) production `repairShare` default) legitimately invalidated by the moved bench, (b) guarded FP64 host balance (`balance.ts` `~2.18 s` for infeasible gallery components), (c) host FP64 Q projection validation readback (`1.07 MB` 1g / `2.25 MB` 2g in `resident-light:fetch`, separate from `resident-light:readBytes` `7.89 MB` 1g / `22.18 MB` 2g, preserved to avoid weakening certification), and (d) masked D1 dispatch (`200` active rows in `740` and `2,240` backend rows verified on `d1.mjs`, `15/15` pass).
- **Earlier correction checks** — `npm run check` 0 errors, `npm run lint:ci` 0 errors, `npm run test:arch` 298/298, focused Vitest (`cp3c1-locality-witness.test.ts` 11/11, `resident-pages.test.ts` 12/12, `kept-gather.test.ts` 3/3, `kept-links.test.ts` 13/13), all independent review probes (`regions`, `chain`, `operator`, `face`, `seam`, `count.sh`, `production.mjs` + `d1.mjs` 15/15) + mounted `audit` & `timing` pass.

**Final focused verification.** The [locality suite](../../../apps/editor/tests/lib/render/g4/cp3c1-locality-witness.test.ts) covers interrupted planning followed by retry and repeat. Intermediate publication clears the summary cache. Membership and pilot spread must match before reuse. The directory compares canonical incident links after revision matches. Equal face counts and forced equal revisions still invalidate leaves 5, 6, 9 and 10. Face and seam edits match fresh operator keys and values in both directions. The [capacity regression](../../../apps/editor/tests/lib/render/g4/kept-directory-capacity.test.ts) counts directory backing once across planning and retained topologies, verifies refusal one byte below the charge and verifies release. The nine focused suites passed 75/75. The earlier mounted observations predate the final cache corrections.

### What C1e has and still needs

History up to `f74878003`. Where it differs from the [handoff](#handoff-for-preliminary-review), the handoff holds.

**Not accepted.** Production code since the review of `c9a3d5be6`.

- **On the device** — display points (`c71a97273`, `2f236fbe6`), exchange rays (`3af6c2aac`), ways to lamps (`e45547077`), assembly and balance (`13a77f80a`), ordinary solve (`0ba980e0a`), coupled caustic solve with spectral glass (`b3b73196a`), restriction of light to patches, with FP64 going on from the device's answer where 32 bits prove nothing (`09b7312bd`). In 39 harness cases FP64, packed worker and device solve the same coupled light, each within its bound.
- **Faults A, B and C of the review** — fixed in `e76e0e7cc`. A ray to be cast again holds no patch index, on the device too.
- **Lifetime** (`e7b175c55`) — a kept restriction or exchange operator whose buffer or write failed, or that was cleared while allocating, kept its lease and buffers or installed itself afterwards. Both now retire what they made and release the lease after confirmed retirement. Witnesses cover each throw, teardown while pending, concurrent readers, refusal, unconfirmed retirement and device loss; eight fail on the old code.
- **Certification** (`25c8faee6`, `a6b30ea10`, updated in this candidate) — the device solve is bounded two ways, and the smaller is returned: the weighted-norm bound, and a supersolution patch by patch, so a remote patch is not held to the worst patch elsewhere. Slack covers FP32 rounding to either neighbour and area products. **Correction** — the slack for the device balance (`DEVICE_BALANCE_SLACK`) was inferred from the last movement of the scales, which proves nothing, and one host-balanced colour could zero it for others. `386b308d4` replaced it with a proof for each row and colour. `certify` passes 20/20 against dense FP64; `display` (`samples` 10/10, `gallery` 13/13) now asserts `endToEndError <= bound + hostExact` (both global and remote) against the original FP64 host-balanced operator (`fromHost.x`), not just the device-assembled operator (`reference.x`). FP64 refinement is unchanged.
- **Kept parts of the exchange** (`3d1ae5a42`, updated in this candidate) — balance freezes each connected part when it settles on the device, and now also freezes eligible FP64-refined components via `PUT_SCALES` after `balanceOff`. `resident-display.ts` matches equivalent solve generations by `(chunks, dimmed)` signature before trimming to `HELD_LINKS = 2` (trimming non-matching entries under tight budgets). `diffuse/engine.ts` defers host `onHost()` link readback and `hierarchy` rebuild when `isHeld(operator)` and `solveHeld` succeeds. **Mounted verification (`QUICK=1`, new draw clocks):** gallery `hour` keeps **2,169 rows** (sweeps 96 → 32); four-gallery `move` and `undo` each keep **2,172 rows** (the feasible settled component; the three `slow`/`infeasible` components remain on FP64 fallback). Unchanged parts are now neither assembled nor solved (`64a926d96`).
- **Work eliminated** — each device convergence check reads 32 bytes and the light is read once (`25c8faee6`). The live kit no longer works out again the ways of exchange rays it already has (`cff69b55f`), about 0.75 s of scene worker time per live-kit request in a move. 3,140 hits matched recomputation bit for bit. First light did not change: the move is bound by the device.
- **Mounted gallery, for steering only** ([records and source of each](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-e-steering/README.md)) — first light of a move about 10 s and of an Undo 2.3 s, against 15.5 and 15.2 s with nothing reused. Cells, fluxes, terminal results and field noise were the same. Correction: the Undo figure and the 10.2 s move were measured at `0ba980e0a` with nine modified source files, not at clean `b3b73196a`. Clean `b3b73196a` runs support the move only.
- **Wait first taken to follow a move** — it happens before the move, after cold settles. One exchange solve takes about 1.5 s there, 0.6 s of it a first small dispatch waiting with nothing else queued by the worker. A move's own exchange takes 53–64 ms. Page redraw is consistent with the wait, not proved ([run](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-f-steering/README.md)).
- **Device loss** — lost after a move, and in the middle of a cold solve, the Stage recovers: device bytes return to the cold values (561 MB, peak 885), no frame of a wrong epoch is drawn. Recovery takes 19.3 and 22.8 s, and the next Undo 10.0 s because kept state is gone.
- **Canvas handover** — two round trips to Preview: device bytes 765 before, 426, 426, 329, then 426 MB, peak 976. No growth and no refusal.
- **Memory holders** — MB used/peak: cold 561/885, move 765/976, hour 759/1,072. At the hour light 187 (three generations of about 62), photons 186, kept gather 103, canvas 101, display rays 91, tiles 28, pilots 20, reconstruction operator 15, view 16. Three generations serve Undo. **Correction** — an earlier entry said the hour holds unchanged lamp pages again in each. A probe of a mounted cold, hour and Undo showed the lamps' inputs differ at every solve (cell areas, kept runs or operators), so identical pages were not found. Whether equal values are made twice is not established. The earlier control was 899 MB at the hour, so the peak is not solved.
- **Host still does** — histogram portals, shared assemblies, one query for each spectral chord, and small or infeasible parts. The live kit reads links back. Light that all but cancels at a patch between the sky and a negative spectral lane is refined in FP64. In a move the larger host costs left are validation allocation 0.41 s, receiver geometry 0.37 s, Neumann operator 0.27 s and meshes from cells 0.26 s. Sky evaluation at a new hour is not one of them.
- **Not done** — see the [known gaps](#handoff-for-preliminary-review). The warm and partial balance exception was declined.
- **Four galleries, mounted** — **Historical baseline (preserved, old harness):** five completed cold traces in the prior handoff showed GPU view refusal (`81,920` workgroups on X, limit `65,535`), including on `5ca937e66`, forcing CPU tile fallback; the 536–660 s settlement results (e.g. `153.73 s` to `lit`, `536.31 s` to `settled`, vs historical `59.3 s` to finished light) include fallback and swap, with move reconstruction at `54.4 s` vs `55.2 s`, Undo crashing the page with reuse off (not run with reuse on), and one reuse-on run ending in a screenshot timeout before cold finished. **Root cause & fix (this candidate):** the `81,920` workgroup dispatch came from `pilot-sums.ts` (`encode`/`cellsWithin` on 5,242,880 items), whose uncaptured WebGPU error on the shared Canvas device poisoned `gpu-view` for the session. Fixed with 2D workgroup folding, at first incompletely: other kernels and packed region IDs followed in `386b308d4`. **New `QUICK=1` mounted probe (`harness: 8fb0b4be1fdd`, `LOAD='{"galleries":4}'`, `STEPS=cold,move,undo`, 0 errors, 0 fallbacks):** `cold` first `71.08 s` / traced `74.32 s` / lit `79.08 s` (caustic reconstruction `4.98 s`, total `45.44 s`, GPU peak `2,217 MB`); `move` first `39.82 s` / traced `42.81 s` / lit `48.52 s` (caustic reconstruction `5.00 s` vs prior `54.4 s`, `gather-direct-sum` `58.57 s` vs `303.48 s` cold, `gather-finish` `0 ms` vs `10.52 s` cold, `exchange.keptRows = 2,172`, total `28.22 s`, GPU peak `2,502 MB`); `undo` first `12.82 s` / traced `14.89 s` / lit `14.89 s` (`exchange.keptRows = 2,172`, total `10.60 s`, completed cleanly without crash). Not pooled with older harness hashes; full `SETTLE=1` and fresh four-gallery control remain separate.
- **Settled: the balance** — `707697e8f` balances each connected part on its own and tells structural zeros, slow, boundary, infeasible and failed parts apart. The gallery study has 3,520 rows, 138,965 entries and three channels alike. One part of 2,136 rows (135,060 entries) settles in 265 sweeps. Thirteen parts, 184 rows and 390 entries, cannot balance. An independent max-flow proof agrees on every part. The guarded exchange leaves 0.22972902637 m² over. The greatest flow leaves 0.22972646133 m², which bounds it from below: 2.565e-6 m² less, so the loss is near the minimum and not proven to be it (an earlier entry here called it the provable minimum). Flow and cut agree to 2.4e-17 m², and the flow may overlook at most 1.6e-12 m² there. Products differ from the old 500 sweeps by at most 2.3e-12 of the peak. The physical projection is unchanged. In this fixture FP64 fallback is 184 rows. The mounted World has not been counted. The two rows that are hit but see nothing come from the mounted World and are covered by a unit test only.

### Earlier C1 implementation evidence

The statuses below describe the preliminary submission. The [current handoff](#current-handoff) and [focused decision](#checkpoint-decisions) supersede them.

| Row | Evidence at submission | Earlier status |
| --- | --- | --- |
| [C1a](./g4-synthesis.md#cp3c1-structural-work-elimination) | `5ceb4a3b3`, `e94ca8f43` and `8f3dbe2c2` as before. `3a7219e1c` keeps a reflected photon only where interval arithmetic proves it clear in 32 bits, and charges photons while they are read. `9c7bd45fb` lets a refused allocation or a fault end its own work only. `d0ed70307`, `e7b175c55` and `25c8faee6` close [lifetime and certification faults](#what-c1e-has-and-still-needs). | Implemented, awaiting review |
| C1b | `5367b031a` shares geometry, `cdf17ceea` packs base materials once, and this candidate unifies canonical `'materials'` (`packOpticalMaterialsSteps` in `material-pack.ts`) across view (`@binding(2)`, with lights/daylight split to `@binding(8)` `'view-sources'`), photons, pilots, gather, and patch-rays/display (`knownMaterials` -> `'materials'`, fallback `'sheet-materials'` via `holdTable`). `shared-tables.ts` now copies unchanged prefixes on GPU and uploads only changed ranges even when table length changes (tested in `shared-tables.test.ts`; verified on mounted gallery and four-gallery `view-patches`). Removed the unbounded `lookNumbers` registry in `g4/world-objects.ts` (replaced with per-call value serialization) and fixed a `tile-gpu.ts` `release()` leak of shared tables after OOM refusal. **Mounted `tables` counter (gallery `cold,move,undo,hour`):** 1 `'geometry'` (238,000 B), 1 `'materials'` (41,728 B), 1 `'view-sources'` (161,184 B), 1 `'view-patches'` (~1.92 MB, prefix-copied on move), `joined = 118`. **Limits** — live light keeps a private copy because it mutates geometry in place. | Partial |
| C1c | `d10c37fc8` keeps photon light by immutable pages with private replaced runs. `5cdc1d566` takes light back only if objects, cells and domains match by value; `world-objects.ts` now compares material looks by value without unbounded global state. The `ResidentLight` Undo cache claimed here could never hit and is deleted (`386b308d4`). Solved light is kept by its inputs instead (`2f88b4c3a`). `resident-repair` (32/32 including shaken + eviction + Undo) and `gather-repair` (gallery 9/9 + 11/11 fault witnesses) pass. **Open** — the field keeps a page table of its own beside the 1 m photon directory. Mounted eviction probe not run. | Partial |
| C1d | `c9a6288d6`, `94f46cd63`, `1eb71e0fa`, `3a7219e1c`, `7164cb9a9`, `339fc676d` as before. This candidate extends `kept-gather.ts` + `wgsl/kept-gather.ts` to cache and repair **distant sun/moon** direct gathers (including `shown` planes, `apart = 0` across 24,000 gallery cells), adds changed-range GPU prefix copies in `kept-restrictions.ts`, memoizes `packWs6OperatorForGpu` and keys `cachedOps` by `operatorKey` in `resident-reconstruct-gpu.ts`, and fixes 2D workgroup dispatch across `pilot-sums.ts`, `resident-light.ts`, and `resident-reconstruct-gpu.ts`. **Mounted gallery (`QUICK=1`, not pooled across harness hashes):** reuse on (`harness: 04918a1ea4eb`) `cold/move/undo/hour` lit `23.24 / 13.04 / 2.83 / 16.43 s` (`move` `gather-direct-sum` `32.55 s` vs `84.69 s` cold, `gather-finish` `247 ms` vs `3,940 ms`); fresh control (`REUSE=off REPAIR=off`, `harness: 8fb0b4be1fdd`) `cold/move/undo/hour` lit `23.85 / 19.49 / 21.39 / 17.41 s`, matching `flux`, `fieldNoise`, `cells`, and `terminal` identically on all four steps. **Mounted four-gallery (`QUICK=1`, `harness: 8fb0b4be1fdd`):** `move` reconstruction `5.00 s` (vs prior `54.4 s`), `gather-finish` `0 ms` (vs `10.52 s` cold), `undo` completes cleanly in `14.89 s`. Receiver cuts are kept over an edit (`e87313e69`). **Open** — validation allocation, sealing, mesh steps and the Neumann operator run whole, so reconstruction barely shrinks. | Partial |
| C1e | [Resident on the mounted ordinary and caustic path, gaps listed](#what-c1e-has-and-still-needs). `5d1b4ef21` and `77d8934b6` keep host rays through a stopped update and never write to a published solve. | Partial |

## Open items

IDs refer to the [one execution order](./g4-synthesis.md#execution-order). The implementing agent owns unfinished work in its assigned scope. Preserve the evidence below until superseded. A proposed exception stays open until its disposition is recorded.

| Row | Starting evidence and outstanding gap | Status |
| --- | --- | --- |
| [C2a–b](./g4-synthesis.md#cp3c2-transport-and-accuracy) | [C2 pass](#c2-implementation-pass-working-tree-over-99f371596). Reopened by review, now corrected: proven openings, ownership per branch, oracle on the east cohort, controls through production. **Open:** a GPU program for the reverse integral, cells under the block, any word that clears 10×. | Corrected; re-review pending |
| C2c–d | [C2 pass](#c2-implementation-pass-working-tree-over-99f371596) and [coverage](#coverage-and-accuracy) below. Reopened by review, now corrected: counted roots, causes only by replay, bounded worker reply, outcome of the drawn generation, leased textures. **Open:** every scene misses goals, no cause is proven, unseen casters are limited, two relight gates contradict the solve. | Corrected; re-review pending |
| [C3a](./g4-synthesis.md#cp3c3-integration-and-adoption) | Keep planner on Canvas despite its earlier cost. Confirm geographic sky device retirement and pilot transfer closure. Protect display smoothing, U scaling, rollback and the no-dielectric view regression. Consolidate replaced production paths. | Partial |
| C3b | Peak leases, long submissions, Undo frames and view switches remain open. One 20.8 s remount remains unexplained. Separate actual service and scheduling from delayed notification. | Open |
| C3c | [Paired results](#cp3c-results) below. Preserve recovered terminal rows, pixel versus block distinction and whole-round provenance. Audit remaining comparability gaps before adoption. | Open |
| [L1–3](./g4-synthesis.md#cp4-live-illumination) | Live light outside the slot. Earlier first pictures 5–10% dark against 3%. [Existing takes](../../qa/g4-stage-6b/ws7-evidence.md) and [handoff](../../../broad-research/constructive-optics/g4-transport-experiments/dynamic/README.md). | CP4 pending |
| [WS7](./g4-synthesis.md#closeout-contract) | First useful and qualified latency unestablished. Retain all [audit transfers](./g4-transport-handoff.md#ws7-integrated-audit), including formal exhibition worker steps. | Reserved |

### Coverage and accuracy

- **Air** — fog and cloud solvers reported publication without a Stage draw. Preserve the [withholding decision](./g4-synthesis.md#cp3c2-transport-and-accuracy). Find the actual missing material in `ws8U`, `ws8Dielectric` and `matteCourt` before assigning a cause.
- **Eligibility to reconcile** — layered and wet materials, response families, camera media and dispersive replay in view. Emissive meshes, starts inside glass and sky guides in photons. Separate receivers and tilted sheets in gather. Unqualified solids in exchange. Keep explicit safe fallback for unsupported inputs. Distinguish a contract refusal from missing implementation.
- **Cold misses at the rejected head**, means over eight gallery seeds. Base tiles 3,160/104,055, patches 1,043/6,933, footprints 1,994/26,919, charts 111/399 with 13 unsupported, interior flux 0.8/63 and peaks 12/63. Report all six and separate 5% field noise. Hall also misses, including 52/144 peaks over three diagnostic runs.
- **Unseen** — nine gallery pairs across seeds. Moon to three north panes and sun to south pane in every round. Moon to mirror sphere, east lamp to mirror sphere and north-west pane, west lamp to north-east pane and mirror panel in some rounds. Hall had 19 unseen in at least one round. Keep seed-level identities in the [rows](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c-arms.json). Earlier lamp and pane bounds were withdrawn. Direct occlusion does not cover reflected paths. West lamp offset −0.23 W against 53.05 W remains unresolved.

## CP3C results

Historical diagnostic baseline, 16 GB M2, exhibition `POSE=gallery CAMERA=west`. Recomputed from [231 committed steps](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c-arms.json). Eight paired rounds, seconds, candidate minus control. “First” in this study is worker publication. “Finished” uses the harness's `lit` condition. Neither establishes first useful or qualified light.

| Journey | CP3B | `3ff1f64db` | `83f289893` | Delta vs `3ff1f64db` with paired 95% interval |
| --- | ---: | ---: | ---: | --- |
| Cold first | 22.73 | 23.11 | 20.81 | −2.31 [−2.80, −1.85] |
| Cold finished | 26.01 | 24.18 | 24.29 | +0.12 [−0.46, +0.67], worst +1.23 |
| Move finished | 20.96 | 21.54 | 15.77 | −5.76 [−5.98, −5.22] |
| Undo finished | 3.01 | 7.58 | 3.04 | −4.54 [−4.63, −4.46] |
| Preview finished | 2.43 | 2.24 | 2.38 | +0.14 [+0.09, +0.19] |
| Return to Stage | 3.19 | 2.54 | 3.22 | +0.68 [+0.60, +0.75] |

- **Repair vs fresh**, World reuse off. Move −2.94 s [−3.08, −2.79], worst −2.52. All eight pairs match recorded flux, SE and terminal summaries. 1,744,632 roots kept, 67,848 retraced. 78,454 sky cells kept, 11,144 gathered. This checks aggregate results only.
- **Costs** — candidate GPU peak 819 MB cold, 900 MB after move versus 640/775 at CP3B and 228/229 at `3ff1f64db`. Host copies 68/22 MB versus 135/16 at CP3B. Undo frame p95 +14.59 ms vs `3ff1f64db`. First publication still 10.70 s later cold and 6.64 s later after a move than the separate incumbent arm.

### Study audit

The [timeline](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/live-timeline.mjs) and [reader](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/arms-study.py) are measurement tools. Their exit codes do not decide acceptance.

- At `83f289893`, 231 distinct tag/step rows have terminal summaries. The eight paired cold observations fail to establish “no later”. The repair saving survives reanalysis. The battery round was replaced and the start fixture differed in three historical test files. Preserve the raw exclusions and loaded-file provenance when repeating.
- The six high-budget rows use `resident-stochastic`, 131,072 roots per replicate and 69 peaks versus the integrated default and 63 peaks. They cannot isolate the cause of the 26 versus 12 peak misses. Equal unseen lists across arms do not prove why a stratum went unseen.
- At `5ceb4a3b3` the reader adds crossed budget/method arms and checks loaded files. Its `matched` check compares **counts**. Verify physical IDs and supports. `rows` can skip incomplete runs, `pairs` can report two pairs and `read` can warn on missing terminal data. Reconcile the intended matrix, exclusions, draws and actual budgets before treating a summary as evidence. Apply the [decision rules](./g4-synthesis.md#when-evidence-can-change-a-decision).

## Checkpoint decisions

| Scope | Implementation | Independent decision |
| --- | --- | --- |
| CP1 + CP2 | `42d6a2ebb` through `3ff1f64db`, combined rejection at `8b94672e6`, corrected through `8ab6cee36` | **Accept with explicit carry-forward** at [`8ab6cee36`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8108992102), owner recorded. Preserve physical attribution by sheet/draw, limited results, D1 accounting and rollback. |
| CP3A | Three P1 findings at `8320ae706`, corrected through `56e2f7d03` | **Accept with explicit carry-forward** at [`56e2f7d03`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8115140178). Planner stays on Canvas. Writes, compute and denoising share the slot through confirmed retirement. |
| CP3B | Rejected at `11736881e` and `13c1a0482`, corrected through [`212ff3440`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8131822252) | **Accept with explicit carry-forward** at `212ff3440`, owner recorded. The pilot readback exception applied through CP3B only. [Comparison rows](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3b-arms.json). |
| CP3C | `83f289893` submitted as incomplete. Subsequent work above. | **Reject closure** at `83f289893` in independent review in the owner session. No new departures approved. CP3 remains open. |
| CP3C.1 interim | `4390cb0c0` | **Interim findings, not a checkpoint decision.** C1a substantially complete. C1b partial, against what this ledger then said. C1c substantial, with recovery, accounting and proof owed. C1d partial, with a verified defect in reflected photon invalidation. C1e open. The corrections above answer some of these and are unreviewed. |
| CP3C.1 preliminary | `e87313e69`, after `f74878003` was held open | [Submission and gaps](#handoff-for-preliminary-review) superseded by the focused review below. |
| CP3C.1 focused review | Working tree over `93222d300`. SHA-256 of `git diff --binary 93222d300 -- apps/editor/src` is `a320bc66713f12577637b89e34d2c64fe0495f048f11af98ed31bdb598801178`. | **Accept with explicit carry-forward obligations** in the owner session. Independent Codex review of the implementation and Luna 6 high capacity correction. C2 owns the [physical coverage and error tests](#coverage-and-accuracy). C3 owns measured dispatch, transfers, retained memory, recovery and full integrated adoption on a frozen tree. CP4 retains live illumination. CP3C remains open. |
| CP4 / WS7 | Pending authorization | Unreviewed / unqualified |

At review record the non-author reviewer, pinned head, decision source, verdict and each approved transfer. References to submissions identify the work only. Earlier evidence and detailed corrections remain in Git at `git show 83f289893:docs/plans/t2-light-and-form/g4-ledger.md` and on the PR. The original recovery baseline was `ec636bbca`. Use the controls in the plan for new comparisons.
