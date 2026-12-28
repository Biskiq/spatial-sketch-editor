# G4 implementation ledger

**CP3C.1 active, C1e open · CP3C rejected at `83f289893` · CP3 and G4 open · [PR #647](https://github.com/Biskiq/spatial-sketch-editor/pull/647) draft.** The [G4 synthesis](./g4-synthesis.md#execution-order) owns the implementation plan, proofs and exits. This ledger owns assignment, evidence and decisions. No exception, CP4 start, merge or WS7 run is authorized by this handoff.

## Start a session

1. **Previous agent** — finished C1a–c and part of C1d, and stopped before C1e. CP3C.1 is not complete.
2. **Successor** — compare the handoff head and working tree, reconcile the active rows below with code and evidence, then continue with C1e and the rest of C1d in the [CP3C.1 work](./g4-synthesis.md#cp3c1-structural-work-elimination). Do not restart completed work. Stop at the milestone boundary for focused review.
3. Follow the [evidence rules](./g4-synthesis.md#evidence-and-decisions). Update this file in place. Link detailed runs and reviews on the PR. Keep the latest instructions and unresolved work here, never solely in chat, a local report or a temporary checkout.

### Current handoff

- **Base** — accepted CP3B `212ff3440`, reviewed CP3C candidate `83f289893`. Branch `feat/g4-gpu-completion`.
- **State** — production head `56f5fe0fe`. Four source files were only reformatted after it, for CI. Run `npm run lint:ci` before a push, since `biome lint` does not check the format. Nothing since `83f289893` has independent acceptance.
- **Checks at this head** — 298 architecture and 1,060 `g4` tests, types (one old error in `scene-model-mounted.test.ts`) and lint pass. All 116 `gpu-parity` comparisons pass. The full render run passed 3,051 of 3,052. `display-denoiser.test.ts` failed once there, on a fixed 20 ms wait, and passed five times alone. The cause is not proved. GPU `rays`, `sheets` and `resident-repair` pass on samples, `gather`, `light`, `pilots` and `resident` on samples and gallery, `gather-repair` on gallery and misty. `profiled`, `far` and the other misty cases were not run. `ONLY` takes one name. A list runs nothing and still exits 0.
- **Mounted evidence** — [eight clean runs](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-arms.json) at `56f5fe0fe`, one of each, 16 GB M2. The control refuses all sixteen places where an earlier World is looked up and counts what each would have found. It keeps the aims of paths, which choose the estimator, and the exchange rays when nothing moved, as at the hour. Flux, field noise, terminal summaries and cell counts are identical in all ten pairs. Cell by cell equality is checked by the GPU and unit tests, not here. Cold runs of the two arms do the same work and differ by up to 3.1 s, so smaller differences say nothing.

| Finished, s | Reuse | Control | GPU peak, MB |
| --- | ---: | ---: | --- |
| Gallery cold / bench move / Undo | 23.59 / 14.06 / 3.04 | 25.77 / 22.17 / 22.30 | 816 / 894 / 894, control 816 / 880 / 880 |
| Glass orb move / Undo / hour | 15.43 / 2.90 / 18.19 | 20.87 / 20.48 / 17.12 | 943 / 943 / 1,024, control 880 / 880 / 899 |
| Hall cold / column move / Undo | 49.05 / 34.98 / 9.15 | 50.06 / 43.33 / 47.05 | 1,270 / 1,390 / 1,390, control 1,280 / 1,360 / 1,360 |

- **Kept on the bench move** — 1,744,823 photon roots of 1,812,480, 16,911 pages of 20,636, 78,449 sky cells of 89,598, 192,754 pilot roots. The exchange mapped 0.77 MB more, the control 38 MB or more.
- **View and loss** — changing the Stage view made no table and mapped nothing. A camera move joined one table. Relight wrote no table bytes. Killing the GPU process 6 s into an edit published whole light again, and the next move repaired 14 slots.
- **Memory of a move** — 940 → 894 MB (control before this work 900) by copying the kept sky light after the solve has read it. The rise over cold is one more light generation for Undo (62 MB), replaced photon pages (22) and pilots (11). `PEAKS=1` in the timeline names every owner at the highest point.
- **Broad fallbacks** — the glass move and the hour decline all photon repair (`launch-distribution`), so every root is traced again. The glass move still keeps 62,383 sky cells, the hour none. A moved sheet declines the sky gather (`sheets`). A bench move repacks two photon slots whole. An hour change after Undo peaks about 125 MB above the control, because two old light generations stay.
- **Unexplained** — in the clean hour run the exchange was cast again whole (37 MB instead of about 1) and finished 1.07 s after the control. Five repeats with one log line added cast about 1 MB and finished in 15.8–16.3 s against 17.12. No lease was refused and nothing was evicted. Watch for it when C1e replaces that path.
- **Still repeated on a move** — worker ms in one profiled run: D1 `operatorSteps` 568, display samples 470, mesh steps 386, receiver geometry 372, validation allocation 364 (from 799), meshes from cells 302, Neumann operator 288, view pack 253. Receiver geometry could keep the outlines of unchanged objects. Expect about 200 ms, for host memory that must be charged.
- **Next** — C1e, then the stages above, then the unexplained cast.

## Open items

IDs refer to the [one execution order](./g4-synthesis.md#execution-order). The implementing agent owns unfinished work in its assigned scope. Preserve the evidence below until superseded. A proposed exception stays open until its disposition is recorded.

| Row | Starting evidence and outstanding gap | Status |
| --- | --- | --- |
| [C1a](./g4-synthesis.md#cp3c1-structural-work-elimination) | `5ceb4a3b3` corrects packing, early reuse and leaked leases. `e94ca8f43` refuses a solve (`gathered-light-lost`) whose gathered light went with the GPU. The GPU `gather-repair` cases run mixed, unread, unreadable, no-room and no-kernel faults through the real gather, and the next World matches a fresh one. The `forward-blocks` flake is proved and fixed in `8f3dbe2c2`: a byte estimate depended on which earlier meshes had been collected. | Implemented, awaiting review |
| C1b | `5367b031a` shares geometry and photon materials. `cdf17ceea` packs the material records once for view and photons and counts standing tables, holders and bytes. **Correction** — exchange shares the geometry but not the materials. It runs before shading is known and packs its own sheet rows, 128 bytes a material. View lights, launch tables and gather sources hold different quantities. Live light keeps a private copy because it moves things in place. Handover between Canvases is not counted on the mounted path. | Implemented with stated exceptions, awaiting review |
| C1c | `d10c37fc8` keeps photon light by immutable pages with private replaced runs. Page counts above. The sixteen GPU `resident-repair` cases match fresh ones, among them a box put into empty air, removal, moved glass and Undo. Unit tests cover cells that join, leave or merge. The bytes that eviction frees are tested in `kept-light.test.ts`. No mounted run evicted anything. | Implemented, awaiting review |
| C1d | `c9a6288d6` keeps charts, links, supports, overlaps and checks. `94f46cd63` costs objectives without sealing each. `1eb71e0fa` retraces only the reflected photons that an edit came near. Direct gather of distant sources, pilot decisions, mesh steps, reconstruction operators and Q/U still run whole. | Partial |
| C1e | **Not built.** Rays are still assembled on the host, 47.75 MB mapped and about 1.05 s of worker time cold. Each balance hits its 500-sweep limit, three channels, twice a solve. Of 3,556 rows, two are hit but see nothing, so the deviation never falls, and 184 rows cannot balance and diverge. The rest settle within 300 sweeps. 1,000 sweeps change the worst row by up to 0.11 of its exchange and the total by 5.7e-5. Skipping settled rows exactly saves nothing useful. Decide how infeasible rows are treated before moving the balance to the device: it changes the operator, and needs FP64 comparison and review. | Open |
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
