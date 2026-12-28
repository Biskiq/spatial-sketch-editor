# G4 implementation ledger

**CP3C.1 active · CP3C rejected at `83f289893` · CP3 and G4 open · [PR #647](https://github.com/Biskiq/spatial-sketch-editor/pull/647) draft.** The [G4 synthesis](./g4-synthesis.md#execution-order) owns the implementation plan, proofs and exits. This ledger owns assignment, evidence and decisions. No exception, CP4 start, merge or WS7 run is authorized by this handoff.

## Start a session

1. **Previous agent** — stopped after C1b in part and recorded the handoff below. This is a change of implementer within CP3C.1.
2. **Successor** — compare the handoff head and working tree, reconcile the active rows below with code and evidence, then continue the unfinished [CP3C.1 work](./g4-synthesis.md#cp3c1-structural-work-elimination). Do not restart completed work. Stop at the milestone boundary for focused review.
3. Follow the [evidence rules](./g4-synthesis.md#evidence-and-decisions). Update this file in place. Link detailed runs and reviews on the PR. Keep the latest instructions and unresolved work here, never solely in chat, a local report or a temporary checkout.

### Current handoff

- **Base** — accepted CP3B `212ff3440`, reviewed CP3C candidate `83f289893` (production `bad94064b`). Branch `feat/g4-gpu-completion`.
- **State** — production head `5367b031a` on top of `5ceb4a3b3` (C1a), `c9a6288d6` (C1d, some of C1c) and the plan at `0f60d5ce7`. Nothing is left uncommitted. None of the three has independent acceptance and CP3C.1 is not complete.
- **Finished task, C1b in part** — `gpu-view/shared-tables.ts` holds one geometry buffer and one photon material buffer per World and device for photons, pilots, gathers and exchange rays. The view holds the same geometry. An edit copies the last buffer on the GPU and writes the changed ranges. Pane numbers moved from the geometry to the view's patches. Mounted cold, move, Undo: 2, 4, 5 tables made and 13, 25, 25 joined in total. The move wrote 152 bytes and copied 279,728.
- **Checks at this head** — 3,006 render tests, 298 architecture tests, types and lint pass. Real-GPU `rays`, `resident`, `resident-repair`, `pilots`, `light` (samples), `gather-repair` (gallery) and all 116 `gpu-parity` comparisons pass. Parity first caught a duplicate WGSL function that had put the view on its CPU fallback, since renamed.
- **Mounted effect, preliminary** — one profiled run each against `83f289893`, same draws, gallery. Flux, noise, terminal summaries and cells are identical. Finished 24.92 → 24.23 s cold, 16.04 → 14.17 s move, 3.14 → 2.92 s Undo. This covers all three commits, mostly chart and support reuse. It is no adoption evidence.
- **Still repeated on a move** — worker time: validation allocation 747 ms, D1 `operatorSteps` 628 (balance over all rows), display samples 455, gather asks 420, mesh steps 409, receiver geometry 387, meshes from cells 300, production plan 262. The exchange map is unchanged at 47.75 MB cold and 48.5 MB after the move.
- **Risks** — GPU peak 840 MB cold and 990 MB after the move against 754 and 900 for the control run. It was already 855 and 987 before C1b, so look in the two earlier commits. `kept-pilots.ts` release with readers is not audited and it charges host bytes as 0. `forward-blocks.test.ts` differed once in a full run and has passed since. The byte estimate then depended on earlier meshes and no longer does, which is the likely cause but not a proved one. Photon problems captured before `c9a6288d6` hold an older sealed plan and are refused, so capture them again.
- **Next** — C1c, the persistent page directory in `g4/resident-pages.ts`. Then C1e, which holds the largest remaining map. Run the C1 exit with its negative control and larger World only after both.

## Open items

IDs refer to the [one execution order](./g4-synthesis.md#execution-order). The implementing agent owns unfinished work in its assigned scope. Preserve the evidence below until superseded. A proposed exception stays open until its disposition is recorded.

| Row | Starting evidence and outstanding gap | Status |
| --- | --- | --- |
| [C1a](./g4-synthesis.md#cp3c1-structural-work-elimination) | 21-bit exchange packing rounded seven 0.1 transmissions to zero. Simulated device offered reuse before validation and leaked two scratch leases on two pipeline rejections. `5ceb4a3b3` corrects all three. The tests in `kept-gather-lifecycle.test.ts` cover pending and failed allocation, lost notes, repeated rejection and recovery. The GPU `rays` witness fails with the old packing. | Implemented, awaiting review |
| C1b | `5367b031a` shares geometry and photon materials and counts builds, joins and uploads. Source tables, the view's own materials and the live-light copy are still packed apart. View-only change and Canvas handover are uncounted on the mounted path. Loss is covered by unit tests only. | Partial |
| C1c | CP3B solved dense adaptive cells. The directory planned splits. `c9a6288d6` keeps charts and supports on the host. The directory itself is unchanged. Verify persistent replacement and surviving backing. | Open |
| C1d | Pilot records reduced to sums on measured paths, including glass edit. Repair saved time. `c9a6288d6` also keeps charts, links, supports, overlaps and domain checks that an edit leaves alone, compared with fresh builds in unit tests. Pilot decisions, allocation, gathers and Q/U still run whole. Confirm transfer accounting and exact affected state. | Partial |
| C1e | Exchange mapped 47.75 MB cold, down from 95.49 MB. Untouched by this work. Worker assembly and global correction still need residency evidence. | Open |
| [C2a–b](./g4-synthesis.md#cp3c2-transport-and-accuracy) | Preserve the CP3B plinth/contact correction. Broad sky reverted to sampling on measured loss. Cover joint support, residuals and B controls. | Partial |
| C2c–d | [Coverage and accuracy](#coverage-and-accuracy) below. All measured results stay limited. | Open |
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
| CP4 / WS7 | Pending authorization | Unreviewed / unqualified |

At review record the non-author reviewer, pinned head, decision source, verdict and each approved transfer. References to submissions identify the work only. Earlier evidence and detailed corrections remain in Git at `git show 83f289893:docs/plans/t2-light-and-form/g4-ledger.md` and on the PR. The original recovery baseline was `ec636bbca`. Use the controls in the plan for new comparisons.
