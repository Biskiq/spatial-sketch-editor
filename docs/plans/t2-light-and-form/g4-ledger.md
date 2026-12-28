# G4 implementation ledger

**CP3C.1 held open by the focused review; two items advanced, C1b–C1d and part of C1e not done · CP3C rejected at `83f289893` · CP3 and G4 open · [PR #647](https://github.com/Biskiq/spatial-sketch-editor/pull/647) draft.** The [G4 synthesis](./g4-synthesis.md#execution-order) owns the implementation plan, proofs and exits. This ledger owns assignment, evidence and decisions. No exception, CP4 start, merge or WS7 run is authorized by this handoff.

## Start a session

1. **Previous agent** — continued from `5ca937e66`: bounded the device solve patch by patch against its operator in 64 bits (`a6b30ea10`), and kept the balance scales of parts an edit leaves alone (`3d1ae5a42`). Did not do C1b, C1c, C1d or the mounted localized and broad-invalidation probes.
2. **Successor** — act on the focused review first. Then what remains under [open items](#open-items) and [C1e](#what-c1e-has-and-still-needs). Do not restart completed work. Stop at the milestone boundary.
3. Follow the [evidence rules](./g4-synthesis.md#evidence-and-decisions). Update this file in place. Link detailed runs and reviews on the PR. Keep the latest instructions and unresolved work here, never solely in chat, a local report or a temporary checkout.

### Current handoff

- **Base** — accepted CP3B `212ff3440`, reviewed CP3C candidate `83f289893`, interim review at `4390cb0c0`. Branch `feat/g4-gpu-completion`.
- **State** — last source change `3d1ae5a42`. Run `npm run lint:ci` before a push. Nothing since `83f289893` has independent acceptance.
- **Checks** — on `3d1ae5a42`: the full GPU harness passes, with certification (20 cases) and retention (6); 254 diffuse, `gpu-photons` and GPU view tests; `npm run check` with 0 errors and 17 warnings; `npm run lint:ci` with no errors. The other suites were last run on `cff69b55f`.
- **GPU against CPU** — the full harness passed on `3d1ae5a42`. Coupled parity also fails a remote error above the bound or above 1e-3 of the remote peak. The [log of `cff69b55f`](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-f-steering/photons-parity.log.gz) is the last one kept.
- **Mounted evidence** — the table below is the [five earlier runs](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-repair-arms.json), one each except the glass journey (two), 16 GB M2. The first is at `77d8934b6`, the rest at `c07c98d7f`, which only adds a counter. On cold, bench move and Undo the control matches in flux, field noise, terminal summaries and cell counts. The device path since then has [its own runs](#what-c1e-has-and-still-needs). All are steering measurements. The control for the glass journey and the Hall was not repeated.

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

### What C1e has and still needs

**Not accepted.** Production code since the review of `c9a3d5be6`.

- **On the device** — display points (`c71a97273`, `2f236fbe6`), exchange rays (`3af6c2aac`), ways to lamps (`e45547077`), assembly and balance (`13a77f80a`), ordinary solve (`0ba980e0a`), coupled caustic solve with spectral glass (`b3b73196a`), restriction of light to patches, with FP64 going on from the device's answer where 32 bits prove nothing (`09b7312bd`). In 39 harness cases FP64, packed worker and device solve the same coupled light, each within its bound.
- **Faults A, B and C of the review** — fixed in `e76e0e7cc`. A ray to be cast again holds no patch index, on the device too.
- **Lifetime** (`e7b175c55`) — a kept restriction or exchange operator whose buffer or write failed, or that was cleared while allocating, kept its lease and buffers or installed itself afterwards. Both now retire what they made and release the lease after confirmed retirement. Witnesses cover each throw, teardown while pending, concurrent readers, refusal, unconfirmed retirement and device loss; eight fail on the old code.
- **Certification** (`25c8faee6`, `a6b30ea10`) — the device solve is bounded two ways, and the smaller is returned: the weighted-norm bound, and a supersolution patch by patch, so a remote patch is not held to the worst patch elsewhere. Slack covers rounding to either neighbour and the areas the operator is made of in 32 bits. The harness compares with dense FP64 elimination of the unrounded system, 20 cases including a dim room behind a slit, and fails a settled patch above its bound. A bound divided by 1,000 fails nine. FP64 refinement is unchanged. **Not covered** — the bound does not include how far the device balance differs from the FP64 balance; the harness only measures that.
- **Kept parts of the exchange** (`3d1ae5a42`) — balance freezes each connected part when it settles, and a part whose rows, targets and links read as before takes its scales from the last assembly, with no sweep. Scales of kept rows match a fresh balance bit for bit in six synthetic edits. It is done only while the ledger has twelve times the room it needs, and gives way under pressure. **Mounted, it has kept nothing**: cold, move, hour and Undo kept 0 rows of the gallery, and no larger or disconnected World was run. Balance alone is kept; assembly and the solve still run whole.
- **Work eliminated** — each device convergence check reads 32 bytes and the light is read once (`25c8faee6`). The live kit no longer works out again the ways of exchange rays it already has (`cff69b55f`), about 0.75 s of scene worker time per live-kit request in a move. 3,140 hits matched recomputation bit for bit. First light did not change: the move is bound by the device.
- **Mounted gallery, for steering only** ([records and source of each](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-e-steering/README.md)) — first light of a move about 10 s and of an Undo 2.3 s, against 15.5 and 15.2 s with nothing reused. Cells, fluxes, terminal results and field noise were the same. Correction: the Undo figure and the 10.2 s move were measured at `0ba980e0a` with nine modified source files, not at clean `b3b73196a`. Clean `b3b73196a` runs support the move only.
- **Wait first taken to follow a move** — it happens before the move, after cold settles. One exchange solve takes about 1.5 s there, 0.6 s of it a first small dispatch waiting with nothing else queued by the worker. A move's own exchange takes 53–64 ms. Page redraw is consistent with the wait, not proved ([run](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3c1-f-steering/README.md)).
- **Device loss** — lost after a move, and in the middle of a cold solve, the Stage recovers: device bytes return to the cold values (561 MB, peak 885), no frame of a wrong epoch is drawn. Recovery takes 19.3 and 22.8 s, and the next Undo 10.0 s because kept state is gone.
- **Canvas handover** — two round trips to Preview: device bytes 765 before, 426, 426, 329, then 426 MB, peak 976. No growth and no refusal.
- **Memory holders** — MB used/peak: cold 561/885, move 765/976, hour 759/1,072. At the hour light 187 (three generations of about 62), photons 186, kept gather 103, canvas 101, display rays 91, tiles 28, pilots 20, reconstruction operator 15, view 16. Three generations serve Undo. **Correction** — an earlier entry said the hour holds unchanged lamp pages again in each. A probe of a mounted cold, hour and Undo showed the lamps' inputs differ at every solve (cell areas, kept runs or operators), so identical pages were not found. Whether equal values are made twice is not established. The earlier control was 899 MB at the hour, so the peak is not solved.
- **Host still does** — histogram portals, shared assemblies, one query for each spectral chord, and small or infeasible parts. The live kit reads links back. Light that all but cancels at a patch between the sky and a negative spectral lane is refined in FP64. In a move the larger host costs left are validation allocation 0.41 s, receiver geometry 0.37 s, Neumann operator 0.27 s and meshes from cells 0.26 s. Sky evaluation at a new hour is not one of them.
- **Not done** — device disagreement and the sky of a new hour, the routine host round trips above, and retention of assembly, hierarchy and solve. The warm and partial balance exception was declined.
- **Settled: the balance** — `707697e8f` balances each connected part on its own and tells structural zeros, slow, boundary, infeasible and failed parts apart. The gallery study has 3,520 rows, 138,965 entries and three channels alike. One part of 2,136 rows (135,060 entries) settles in 265 sweeps. Thirteen parts, 184 rows and 390 entries, cannot balance. An independent max-flow proof agrees on every part. The guarded exchange leaves 0.22972902637 m² over. The greatest flow leaves 0.22972646133 m², which bounds it from below: 2.565e-6 m² less, so the loss is near the minimum and not proven to be it (an earlier entry here called it the provable minimum). Flow and cut agree to 2.4e-17 m², and the flow may overlook at most 1.6e-12 m² there. Products differ from the old 500 sweeps by at most 2.3e-12 of the peak. The physical projection is unchanged. In this fixture FP64 fallback is 184 rows. The mounted World has not been counted. The two rows that are hit but see nothing come from the mounted World and are covered by a unit test only.

## Open items

IDs refer to the [one execution order](./g4-synthesis.md#execution-order). The implementing agent owns unfinished work in its assigned scope. Preserve the evidence below until superseded. A proposed exception stays open until its disposition is recorded.

| Row | Starting evidence and outstanding gap | Status |
| --- | --- | --- |
| [C1a](./g4-synthesis.md#cp3c1-structural-work-elimination) | `5ceb4a3b3`, `e94ca8f43` and `8f3dbe2c2` as before. `3a7219e1c` keeps a reflected photon only where interval arithmetic proves it clear in 32 bits, and charges photons while they are read. `9c7bd45fb` lets a refused allocation or a fault end its own work only. `d0ed70307`, `e7b175c55` and `25c8faee6` close [lifetime and certification faults](#what-c1e-has-and-still-needs). | Implemented, awaiting review |
| C1b | `5367b031a` shares geometry and photon materials, `cdf17ceea` packs the material records once on the host; the packed scene is made once an epoch. The view's materials with its lights, and its patches, are now tables too: an edit copies them on the device and sends what differs. Mounted gallery, `tables` counter: one geometry table of 238,000 bytes, held by all who read it, and one of each other kind, through cold, move, camera and Undo; two geometry tables stand after Undo while the older one is read. A camera move uploads nothing of the World. **Limits** — a table whose length changes is sent whole (the view's patches on a move, 1.9 MB). Consumer records that are derived stay apart: the extended photon records (41,728 bytes), the view's joined records (184,480) and exchange sheet rows (128 bytes a material). Live light keeps a private copy because it moves things in place. | Implemented, awaiting review |
| C1c | `d10c37fc8` keeps photon light by immutable pages with private replaced runs. The sixteen GPU `resident-repair` cases match fresh ones. `5cdc1d566` takes light back only if objects, cells and domains are the same by value, not by hash alone, and no longer holds the packed World for it. The looks of a material are compared by value too: each distinct look has one number. The sixteen `resident-repair` and eighteen `gather-repair` cases pass. The resident repair cases also pass shaken: sources in reverse order, one edit aimed anew, and the other caches evicted before each Undo (8 entries), after which the Undo traces again and matches fresh. **Open** — the production field does not share the page directory with the photon pages: it is made per mesh, and only photon light persists by page. No mounted eviction. | Partial |
| C1d | `c9a6288d6` keeps charts, links, supports, overlaps and checks. `94f46cd63` costs objectives without sealing each. `1eb71e0fa` with `3a7219e1c` retraces only reflected photons that an edit came near. `7164cb9a9` carries what paths say of their physics through reuse, and estimation labels are now carried the same way (seen in a mounted Undo). Pilots and sky gathers are kept by root and by cell. **Mounted gallery, one run each** — a move (local) and a new hour (broad), against the same steps with every reuse off: flux, field noise, terminal summaries and cell counts are identical on cold, move and hour. Move: 1,744,823 of 3,670,016 traced roots taken over and 67,657 retraced among those, 16,911 photon pages kept and 3,725 replaced, 78,449 of 179,196 gather cells kept, 192,754 of 401,408 pilot roots kept; first light 10.2 s against 15.9. Hour: 78,449 of 268,706 gather cells and 278,770 of 602,112 pilot roots kept; 13.8 s against 15.6. **Open** — direct gather of the sun and the sky where they changed, mesh steps, reconstruction operators and Q/U still run whole. No disconnected or larger World was run. | Partial |
| C1e | [Resident on the mounted ordinary and caustic path, gaps listed](#what-c1e-has-and-still-needs). `5d1b4ef21` and `77d8934b6` keep host rays through a stopped update and never write to a published solve. | Partial |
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
| CP3C.1 interim | `4390cb0c0` | **Interim findings, not a checkpoint decision.** C1a substantially complete. C1b partial, against what this ledger then said. C1c substantial, with recovery, accounting and proof owed. C1d partial, with a verified defect in reflected photon invalidation. C1e open. The corrections above answer some of these and are unreviewed. |
| CP4 / WS7 | Pending authorization | Unreviewed / unqualified |

At review record the non-author reviewer, pinned head, decision source, verdict and each approved transfer. References to submissions identify the work only. Earlier evidence and detailed corrections remain in Git at `git show 83f289893:docs/plans/t2-light-and-form/g4-ledger.md` and on the PR. The original recovery baseline was `ec636bbca`. Use the controls in the plan for new comparisons.
