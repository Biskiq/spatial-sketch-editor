# G4 synthesis implementation ledger

**CP1 and CP2 accepted with explicit carry-forward obligations at `8ab6cee36`, CP3A at `56e2f7d03` · CP3 open and authorized · G4 open.** Baseline `ec636bbca` on `feat/g4-gpu-completion`. CP3 is delivered in three milestones, [CP3A, CP3B and CP3C](#cp3-milestones), each with one independent review. CP3A was reviewed at `8320ae706` with three P1 findings, which are [corrected](#corrections-after-8320ae706) and independently verified closed at `56e2f7d03`. CP3B is next. It has not begun and starts from its [entry point](#cp3b-entry-point). The [inherited items](#open-items) are obligations of CP3 and need no further CP1 or CP2 review. CP4, merge and WS7 need the owner's authorization.

## Start a session

This file owns checkpoint scope, status and outstanding obligations across sessions. The [synthesis](./g4-synthesis.md), [ADR](./g4-architecture.md) and [qualification contract](./g4-programme.md#qualification-contract) govern design and gates. The [dynamic handoff](../../../broad-research/constructive-optics/g4-transport-experiments/dynamic/README.md) and [motion evidence](../../qa/g4-stage-6b/ws7-evidence.md) supply controls and known gaps. Research timings are diagnostic.

Read this ledger and the linked decisions on [PR #647](https://github.com/Biskiq/spatial-sketch-editor/pull/647), compare the checkout with the reviewed head and resume the first open checkpoint. Reconcile any discrepancy against code, tests and the pinned decision. Keep disputed claims open.

At handoff the implementer updates progress, candidate SHA and open items here, linking the PR evidence. Record independent decisions separately and retain superseded decisions on the PR. From CP3B on, a new agent takes each milestone, so whatever the next one needs belongs here or in the files linked here, never only in a conversation or a temporary folder. Local copies and PR summaries point here. Keep detailed plans, runs and closeouts on the PR.

## Commitments

| # | Production outcome | Due | Progress at `8ab6cee36`, where CP3 starts |
| --- | --- | --- | --- |
| 1 | Persistent adaptive fields and packed receiver pages | CP3 | `ResidentPageDirectory` built and discarded |
| 2 | Integrated flux and full-support stochastic transport | CP1 gather and support, CP3 integrated field | Partial CPU planar integration and sampled sky gather. Complete evidence by sheet |
| 3 | GPU-resident accumulation, gather, reconstruction and publication | CP3 | Worker readbacks and CPU reconstruction remain |
| 4 | Balanced progressive publication from the final estimator | CP2 | Two looks of the final estimator. The first has the whole gather and planar light and a kept prefix of the photons |
| 5 | Persistent diffuse exchange and settled transport | CP3 | Separate CPU D1 and live GPU paths |
| 6 | Incremental repair, receiver reuse and retained Undo | CP2 reuse and Undo, CP3 spatial repair | Exact-key Undo takes back D1, receivers, overlaps and design. A geometric edit still runs new pilots |
| 7 | Adaptive sampling, sparse support and statistical accuracy | CP1 | Field noise measured. Two unseen strata proven to have no gathered light, five unresolved. Accuracy targets still missed |
| 8 | Resource ownership, scheduling and host synchronization | CP2 scheduling and lifetime, CP3 residency | D1 and the next look run ahead under leases. Private devices remain. CP3A since moved the scene worker and its planner to the Canvas device, [accepted](#checkpoint-decisions) at `56e2f7d03` |
| 9 | Live illumination and dynamic optical participation | CP4 | Reported 5–10% dark against 3% limit |

## Checkpoint decisions

| Checkpoint | Implementation | Independent acceptance |
| --- | --- | --- |
| CP1 | [`42d6a2ebb`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8103139212), then [r2 `9468b8890`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8103804039), [r3 `a80969dee`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8104027676), [r4 `a2e5354b7`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8104320873), [r5 `838d4dcaf`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8104480017) and [r6 `3ff1f64db`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8104917413) | **Reject** at `42d6a2ebb`. Findings outstanding at r6 [transferred to CP2](#transfer-from-cp1-to-cp2). **Reject** with CP2 at `8b94672e6`. **Accept with explicit carry-forward obligations** at `8ab6cee36`, recorded by the owner on 2026-12-26 |
| CP2 | [`8b94672e6`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8107402983) with the inherited CP1 items, then the [corrections](#corrections-after-8b94672e6) | **Reject, with focused corrections** at `8b94672e6`. Early publication stays. The focused review accepted CP1 and CP2 with explicit carry-forward at `6db12aa07`. Its P2 is [fixed since](#corrections-after-8b94672e6). **Accept with explicit carry-forward obligations** at `8ab6cee36`, which includes that fix, recorded by the owner on 2026-12-26 |
| CP3 | Open from `8ab6cee36`, authorized by the owner on 2026-12-26 and divided into three milestones the same day | Closes only with CP3C |
| CP3A | [`8320ae706`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8113296290), then the [corrections](#corrections-after-8320ae706). Submitted at [`56e2f7d03`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8114889496) | **Three P1 findings** at `8320ae706`: ownership after a handover, admission and retirement, failed submissions. The owner keeps the planner on the Canvas device. The owner then asked whether the display denoiser breaks the rule of one group. It did and is [corrected](#one-gpu-group-per-canvas) too. **[Accept with explicit carry-forward obligations](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8115140178)** at `56e2f7d03`: independent re-review verified the three P1 closed and accepted the denoiser's correction. It found one P2, [carried into CP3B](#open-items). Recorded by the owner on 2026-12-27 |
| CP3B | Not begun. Next, open since the CP3A decision | Unreviewed |
| CP3C | Not begun. Needs the CP3B decision | Unreviewed |
| CP4 | Pending | Unreviewed |
| WS7 | Reserved for authorized frozen integration | Unqualified |

Work autonomously within the current checkpoint. At its conclusion submit one pinned head with evidence for every due outcome and inherited item. A reviewer who did not author the change checks production reachability and independently challenges consequential claims. Record **Accept**, **Accept with explicit carry-forward obligations** or **Reject** with the reviewer, SHA and decision link. Only acceptance closes the checkpoint. After rejection, re-review the fixes and affected dependencies against the prior decision. Reopen affected claims if later changes invalidate them. No intermediate sign-offs.

## Exit criteria

Apply the following outcomes cumulatively. Use focused evidence for each checkpoint and reserve the full campaign for WS7.

### CP1 · Gather, physical support and allocation (2, 7)

Demonstrate one owner and no lost or doubled energy for direct, returned and summed light. Compare smooth and rough sheets across 0.045, disc, halo, sky and ground against independent controls. Prove every exclusion across actual coverage and continuous source support. Uncertainty retains the general route.

Verify positive general and aimed support, all covering MIS densities and independent pilot decisions in production. Count physical caster participation separately from proposal aims. Preserve [WS6](./ws6-correct.md) pilot evidence (64 scored roots and ESS ≥64), R8, 4,096 roots per replicate at entry, power-of-two growth, 2²¹ sparse requests and explicit cap shortfalls. Apply [tail treatment](./ws6-statistics.md) below 32 positive roots in any replicate or above 1% single-root share. Prove or bound unseen modes. Report [D5](./g4-synthesis.md#closeout-contract) misses and unsupported strata by group and measure the separate 5% field noise objective. Unresolved results stay limited.

### CP2 · Publication and reuse (4, 6, 8)

Trace the first balanced ordinary and focused publication to retained samples of the final estimator on Stage and detached Preview, including offscreen causes. Demonstrate retained work, compatible planner and receiver reuse, exact-key Undo including D1 with fresh leases, and fresh-solve parity after eviction. Trace supersession, retirement and rollback through first draw. No mixed generations, partial coupled iterates, stale frames or camera-triggered World solves. Separate [first publication, useful, traced, qualified and settled times](./g4-synthesis.md#how-fast-could-the-whole-solve-be).

### CP3 · Resident solution and repair (1, 2, 3, 5, 6, 8)

Demonstrate the [west-view slice and three comparison arms](./g4-synthesis.md#execution-order) before wider adoption. Require exact repair, lower independent error at equal cost or lower total cost at equal accuracy, and no new dark, seam or peak regression. Trace persistent pages through adaptive readout, spectral Q/U, globally certified D1 return and display on the Canvas device. Verify exact support, conservative integer replacement, joint replicate error, bounded arithmetic and packed versus FP64 residuals. Show [fresh parity after edits](./g4-synthesis.md#what-survives-an-edit), including old misses, side exits, roughness changes and Undo.

Show the same path across atmosphere, receiver families, curved and broad residuals, exchange and view. Verify full support, local work versus global return and the synthesis B controls. Account for mapped bytes, critical path and peak leases under [I1](./i1-qualification.md) and [I2](./i2-qualification.md). Eliminate routine bulk round trips and redundant rebuilds. Label, bound and price exceptions.

### CP3 milestones

The owner divided CP3 on 2026-12-26. This changes the order of delivery and review only. The CP3 criteria above, the nine commitments, the synthesis, thresholds and qualification contracts stand, and CP3 closes when all three milestones do. Each ends on one pinned head with one review, and the next begins after its decision.

| Milestone | Delivers | Exit criteria |
| --- | --- | --- |
| **CP3A · Compute infrastructure and scheduling** (8, groundwork for 3 and 6) | The scene worker's GPU work on the Canvas device, ownership of what it makes there, one scheduler, concurrent pilots, inherited lifecycle corrections | Active in production with every remaining private device named. One GPU group per Canvas through confirmed retirement, also after an edit, cancellation, a hidden Canvas, a change of Canvas and device loss. Everything made for a worker freed with it and charged under I2. Pilot decisions and physical results unchanged by concurrency. Responsiveness and comparable timings reported with regressions |
| **CP3B · Resident vertical slice** (1, 2, 3, 5, 6) | Persistent adaptive pages, integrated flux with its stochastic complement, GPU reconstruction, spectral Q/U, certified D1 return and exact repair for the west view | The [three comparison arms](./g4-synthesis.md#execution-order) with independent error at equal cost or cost at equal accuracy. Conservative integer replacement, joint replicate error, packed against FP64 residuals, fresh parity after edits, no new dark, seam or peak regression. No bulk round trip inside the slice. A failed placement or page strategy reopens that decision |
| **CP3C · Integration across the World** (1, 2, 3, 5, 6, 7, 8) | The proven path across atmosphere, receiver families, curved and broad residuals, exchange and view, complete spatial repair, removal of the paths it replaces | The remaining CP3 criteria and every item inherited by CP3, closed or with its cause and an accepted exception. Finished light no later than at `3ff1f64db` |

**Infrastructure is not residency.** After CP3A the kernels run on the Canvas device, and their results still return to the worker. Photon sums, gathered light and view tiles are read back, planar integration, reconstruction, Q/U tables and D1 coupling run on the CPU, and the view is uploaded again. CP3B owns that.

### CP4 · Live illumination (9)

Demonstrate the existing lamp, object, sky and camera takes on both surfaces, including reversal, jump, stop and recovery. Compare direct, indirect and focused motion and settled output with independent frozen poses at fixed grade. Apply the [locked motion limits](../../qa/g4-stage-6b/ws7-evidence.md) against traced references, including 3% first-picture and 1% settled light. Retain dark, colour-return, ghosting, clipping and flicker evidence.

### WS7 · Integrated qualification

Reconcile the [register](./g4-programme.md#research-coverage-register), [inventory](../../../apps/editor/tests/e2e/g4-stage-6b/inventory.json), transfers and all outstanding items under the [full closeout contract](./g4-synthesis.md#closeout-contract). Run both [integrated journeys and physical M2 watchdog](./g4-transport-handoff.md#ws7-integrated-audit) on the frozen tree. Include the dynamic videos, synchronized traces and repeats without capture. Preserve H8 independence, calibration, P6 owner review in motion and at rest, CI and [QEI validity](../../qa/qei/README.md#guarantees). Checkpoint acceptance alone never qualifies G4.

## Evidence and exceptions

- **Show the active path.** Link the production entry, affected bindings and observable result. Include focused witnesses, adversarial failures and relevant architecture checks. Keep [K, S, P, D and simulated pressure](./g4-stage-6b.md#51-proofs-and-evidence-classes) distinct. A helper, bypassed path, parity test or passing build alone cannot establish the outcome.
- **Compare like for like.** Pin both heads, harness, observed WebGPU device, fixture, settings, support, seeds, budgets, stopping rules and reference. Preserve failures, changed denominators and worst regressions. Compare independent error at equal cost or end-to-end cost at equal accuracy, including setup and presentation. For [adoption](./g4-programme.md#gates-and-decision-protocol) require ≥8 alternating AB/BA pairs per consequential edit, positive paired 95% savings and no unhandled worst regression. Single runs remain diagnostic. Invalidate affected evidence after production or harness changes.
- **Open or blocked.** Record the criterion, evidence, impact, owner, destination and closure test. A verified blocker names the failed dependency, reproduction, attempted alternatives and unblock condition. Continue unaffected work. Blocked, unobserved and inconclusive items remain open.
- **Carry-forward.** Explain why deferral preserves the current outcome. Link explicit approval in the checkpoint decision and inherit the item at its destination until verified closed. Unproved exclusions, lost transport and weakened gates preclude acceptance. Retain limited labels.
- **Departures.** Name the commitment, measured reason, alternative, matched evidence, trade-offs and preserved invariants. Record any required owner decision under existing authority. Until justified and authorized, the original obligation stands.

## Transfer from CP1 to CP2

On 2026-12-26 the owner approved carrying the findings outstanding at `3ff1f64db` into CP2, without another CP1 review of its own. That transfer did not accept CP1. Both checkpoints were [accepted later](#checkpoint-decisions) at `8ab6cee36`.

| Inherited item | Result at the CP2 candidate |
| --- | --- |
| Evidence by sheet across GPU-reduced and fallback gather, including 17 panes | Corrected. The reduction holds 128 sheets. Beyond that, and wherever part of a gather went unwatched, a sheet reads `incomplete-sheet-evidence` and stays sparse. GPU and CPU agree at 16, 17, 40 and 130 sheets |
| The separate 5% field noise objective | Measured from the R8 replicates through the production reconstruction, 0.93% on the exhibition. It says nothing about regions or peaks |
| Labels of the regional objectives | r6 named base tiles and display footprints as the 5% objective. They are 3% and 2%, charts 3%, patches 0.75% and peaks 1% |
| Seven strata that no sample showed | All stay sparse and the result limited. Geometry proves that receivers gather nothing through two of them, which does not cover light that a mirror sends there. The other five are unresolved, and the bounds given for them at `8b94672e6` are withdrawn. At 2,097,152 roots per replicate all three lamp strata were observed |

## Corrections after `8b94672e6`

| Finding | Correction |
| --- | --- |
| P1 · The bounds of three unseen lamp strata assumed a largest path weight that a shading normal can exceed | Withdrawn. The bounds of two moonlit panes are withdrawn too: they counted light off one surface, which the same factor can raise. Only the proof that opaque surfaces cover a sheet from the whole source remains |
| P1 · Evicting one kept D1 solve left what it shared uncharged | One lease pays for all kept solves and always equals what they hold, each allocation once. Eviction, refusal and admission are tested against the bytes of the survivor. Admission plans again when a cache gives back less than it was charged |
| P2 · Rollback through first draw | Traced frame by frame on the mounted Stage for a final look that breaks and for one that an edit replaces. In the first case the code had a defect, found by reading before the run: a fault took the valid first look away. It now stays, labelled `refinement-failed`, until the next edit. The focused review found that a fault after the final look was installed kept a first look that the worker had already released. Such a fault now withdraws the light and reads `withheld`. Refusals about physics or the solver still withdraw it |

## CP3A results

Measured on the 16 GB M2 at production code `85e12bd7b`. Later commits of CP3A change tests, the harness and this file only.

| Subject | Result |
| --- | --- |
| Active in production | The scene worker and its planner run on the renderer's device. A count of every device opened privately finds the geographic sky only |
| Ownership and capacity | Buffers made for the worker equal its lease when settled (58,778,000 bytes). Peak 315 MB GPU and 1.02 GB together, no refusal or overrun. Everything is freed when the worker, Canvas or device goes |
| One scheduler | At most one active group per Canvas, and every retirement confirmed, across edits, superseded solves, view switches and new Canvases. One group holds at most two submissions |
| Cancellation | A superseded solve finishes only the newer light. One resident generation, no draw of another epoch, no ghost |
| Device loss | The GPU process was killed at rest and 6 s into a solve. Both recover on a new Canvas with fresh leases: first light 24.60 and 22.13 s after the loss, finished 30.51 and 28.50 s |
| Rollback on detached Preview | A failure before the final look keeps the first. One after it withdraws the light within a frame and reports it |
| Concurrent pilots | Allocations, casters, groups and accuracy targets are identical to pilots in turn in every value compared (860), cold and after a move. Roots, streams and identities belong to each light, so order cannot enter |
| Responsiveness | Frame intervals p95 16.8 ms and p99 33 to 50 ms, as before. The longest, about 1.4 s, is the opening of the view, as before |

Eight rounds, orders rotated, 95% paired intervals in seconds. A minus is faster. "Canvas device" is `adede1b87`, which has neither concurrent pilots nor the planner on that device.

| Change | Cold, first light | Cold, finished | Move, first light | Move, finished |
| --- | --- | --- | --- | --- |
| CP3A against `841ab4b69`, before it | +0.47 (−0.20 to 1.14) | +0.13 (−0.60 to 0.87) | −0.73 (−1.15 to −0.32) | −0.95 (−1.60 to −0.30) |
| Canvas device against before | −0.27 (−0.99 to 0.46) | −0.58 (−1.50 to 0.35) | −0.98 (−1.28 to −0.67) | −1.31 (−1.76 to −0.85) |
| Planner and concurrent pilots against Canvas device | **+0.74 (0.54 to 0.94)** | **+0.71 (0.33 to 1.08)** | **+0.24 (0.03 to 0.45)** | +0.36 (−0.11 to 0.83) |

CP3A does not speed up the cold solve. The last row is a regression and an [open item](#open-items). Measured apart in eight more rounds, on a build with the rejected pacing below, moving the planner cost 1.75 s (1.37 to 2.14) of cold first light and concurrent pilots returned 0.36 s (0.09 to 0.62).

Tried and not kept: larger groups of submissions lowered their number from 910 to 585 without earlier light. Pacing each kernel by its time on the GPU alone left the cold first light 1.40 s (1.14 to 1.66) behind the Canvas device. A planner budget of 32 MiB made concurrent pilots compete and fall to the CPU.

Inherited items closed here:

- **Cache admission and eviction accounting.** A cache is evicted only for work that then fits, and a shared allocation is counted once. Tests in `kept-solves.test.ts`.
- **Rollback on detached Preview.** The mounted trace above, with failures before and after the replacement and with a superseded look.
- **Timing test under parallel load.** The thread had been descheduled or collecting garbage. Own work is about 1 ms a step. The test now times that, and passed 4 of 4 beside 12 busy processes at a limit of 8 ms. The 32 ms watchdog stands and garbage collection is not covered by the test.

### Corrections after `8320ae706`

The independent review passed 123 focused tests and reproduced three P1 defects with its own probes. Each now has tests that drive the production client, relay and coordinator. Eleven of their cases failed on the reviewed code.

| Finding | Correction |
| --- | --- |
| A replacement worker after a handover used the Canvas that made the first one, or got no device when that was gone. The Canvas that had it kept the dead worker's buffers | A worker's device follows whichever Canvas holds its World. The Canvas ends the device of a worker as soon as that worker ends, whether or not another follows. Tested for a crash after the handover and on the shelf, with the first view kept and disposed |
| Writes bypassed the slot, also while hidden or blocked. Stopping a planner gave its memory back with its group still active | Every write takes the slot and retires like a submission, at most 8 MiB a group. Buffers are freed, and leave the capacity ledger and the planner's reservation, only when their last group has retired. Without that confirmation they stay until the device ends |
| A submission that failed was asked again after its command was used up, and could hang or report success | Work gets the slot once at most. A failure ends the relay, and everything the worker waits for rejects. The slot stays taken until what did reach the GPU has retired. Completion is reported only when the coordinator confirms it |

#### One GPU group per Canvas

[I1](./i1-qualification.md) and the [ADR](./g4-architecture.md) allow one optical group in flight per Canvas, held until its retirement is confirmed. What gives the GPU work today:

| Work | In the slot |
| --- | --- |
| Scene worker and, through it, the planner: submissions and writes | Yes |
| Display denoiser: its weights, images, network and last pass | Yes, since `482961927`. Before, it ran a whole network beside the worker's group on the same queue, which broke the rule. Download and compilation come before its turn, so they do not hold the slot. A pass whose work does not retire is shown as traced, and its memory stays charged |
| The renderer's frame, with the live light encoded for that frame | No. It is presentation, which must not wait for a solve, and I1 bounds optical work beside it. Live light is a [CP4 item](#open-items) |
| Geographic sky | No. It has a device of its own, an [open item](#open-items) |

#### Evidence for the corrections

- **Tests.** `tests/lib/render/optics/gpu-slot.test.ts`, `gpu-view/device-relay.test.ts`, `g4/ws8-world-handover.test.ts`, `transport/tile-schedule.test.ts` and `transport/display-denoiser.test.ts`. They use the production client, relay and coordinator over a scripted device, and cover a crash after a handover, a hidden Canvas and unconfirmed retirement, which were not provoked on the mounted Stage.
- **Mounted**, production code `482961927`, 16 GB M2, `STEPS=cold,supersede,preview,stage` and `cold,losemid`. At most one active group, every retirement confirmed, one resident generation, no refusal, no draw of another epoch, no ghost. Every pass was cleaned for the screen. After the GPU process was killed 6 s into a solve, finished light came on a new Canvas. The 860 values of plan and accuracy equal those of `8320ae706`, cold and after a move.
- **Time.** Eight alternating pairs against `8320ae706`, seconds, a minus is faster:

| Change | Cold, first light | Cold, finished | Move, first light | Move, finished |
| --- | --- | --- | --- | --- |
| All corrections, `482961927` | +0.10 (−0.23 to 0.42) | +0.12 (−0.26 to 0.49) | −0.11 (−0.29 to 0.08) | −0.33 (−0.76 to 0.09) |
| Without the denoiser's, `d792f7943` | −0.04 (−0.36 to 0.28) | −0.16 (−0.66 to 0.34) | +0.43 (−0.16 to 1.02) | +0.71 (−0.02 to 1.44) |

No change is shown, worst single pair +0.75 cold and +0.49 after a move with all corrections. Frame intervals p95 16.8 ms, as before. The [times of every round](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3a-corrections.json) are kept.

Reproduce with the [live timeline](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/live-timeline.mjs), whose head lists its settings: `ED=<checkout>/apps/editor OUT=<folder> LIMIT=90 SETTLE=0 FRAMES=1 STEPS=cold,move node live-timeline.mjs <tag>`, one run at a time. `timeline-pairs.py` beside it gives the paired intervals and `timeline-same.py` compares plans bit for bit.

Known limits: the full render suite last ran before the CP3A candidate, 2,899 of 2,901. `c250f9f4b` corrected the two failing expectations and the whole suite was not repeated. The corrections ran the affected suites, architecture, types and lint. The denoiser calls a private step of `denoiser` 2.3.0 to load before its turn. A test fails if an update removes it.

## CP3B entry point

CP3A is [accepted](#checkpoint-decisions), so CP3B can begin. Scope and exit criteria are the [CP3B row](#cp3-milestones), the [CP3 criteria](#cp3--resident-solution-and-repair-1-2-3-5-6-8) and the first step of the [execution order](./g4-synthesis.md#execution-order). How to build it within the architecture is the implementer's choice.

**Status**

| | |
| --- | --- |
| Independently accepted, with carry-forward | CP1 and CP2 at `8ab6cee36`. CP3A at `56e2f7d03`: relay to the Canvas device, one slot, ownership and capacity, concurrent pilots |
| Carried into CP3B with approval | Planner cost, bind groups kept by the relay, the teardown without a device, long submissions. See [open items](#open-items) |
| Outstanding | All of CP3B and CP3C, CP4 and WS7. Every result is still labelled limited |

**Read first.** The [synthesis](./g4-synthesis.md) for direction, the [ADR](./g4-architecture.md) for ownership and lifecycle, [WS6 statistics](./ws6-statistics.md) and [reconstruction](./ws6-reconstruction.md) for error, the [spectral contract](./ws8-spectral-contract.md) for Q and U, [I1](./i1-qualification.md) and [I2](./i2-qualification.md) for scheduling and memory. Research to build on: [persistent fields](../../../broad-research/constructive-optics/g4-transport-experiments/light-field/README.md), [integrated flux](../../../broad-research/constructive-optics/g4-transport-experiments/flux/README.md), [joint experiments](../../../broad-research/constructive-optics/g4-transport-experiments/synthesis/README.md) and [conditional integrals](../../../broad-research/constructive-optics/g4-transport-experiments/ws8-integrals/README.md).

**Production path today**, under `apps/editor/src/lib/render/`

| Stage | Code | Where its results live |
| --- | --- | --- |
| Entry and lifecycle | `optics/client.ts`, `optics/scene-host.ts`, `g4/caustic-producer.ts` | Page and scene worker |
| Device and slot | `gpu-view/device-relay.ts`, `optics/device-service.ts`, `optics/device-port.ts`, `optics/gpu-slot.ts`, `optics/coordinator.ts` | Canvas device, replayed by the page |
| Plan and solve | `g4/ws6-caustic-continuation.ts`, `transport/tile-helpers.ts`, `g4/early-pilots.ts` | CPU |
| Photons | `gpu-photons/resident-photons.ts`, `gpu-photons/record-runner.ts` | Summed on the GPU, then **read back** |
| Integrated planar light | `g4/planar-words.ts`, `g4/planar-integrator.ts` | CPU |
| Gathered light | `g4/gathered-light.ts`, `gpu-photons/gather-tracer.ts` | GPU batches, **read back** |
| Reconstruction | `g4/ws6-reconstruction.ts`, `g4/resident-results.ts` | CPU |
| D1 return | `g4/caustic-closure.ts`, `skylight/bounce-d1.ts` | CPU |
| View and display | `gpu-view/tile-gpu.ts`, `transport/stage.ts`, `transport/overlay.ts` | GPU tile, **read back**, uploaded again |

**What CP3A gives and expects.** Work on the Canvas device goes through the slot, writes too, and holds it until retirement is confirmed. Everything made there is charged and freed by its owner only after that. A World moves between Canvases, and a device cannot follow it: what is resident has to be rebuilt or carried. After an edit, a hidden Canvas or a lost device nothing of an old generation may be shown.

**Transitional code that CP3B replaces or consolidates**

- `g4/resident-pages.ts`: `buildResidentPageDirectory` runs in every solve, but only its page count is used. Its integer arithmetic is in use.
- "Resident" photons keep only their sums on the GPU within one session. `resident-photons.ts` reads them back and nothing persists between solves.
- `planar-integrator.ts` runs on the CPU beside the GPU's stochastic part, and the two are merged there.
- The relay copies every command, write and readback through the page. It carries the present kernels and is no pattern for resident data. It also keeps bind groups until the worker leaves.
- `resolveG4ExecutionMode` in `ws6-caustic-continuation.ts` selects `incumbent`, `resident-stochastic` or `resident-integrated`, the default. It exists for comparison. The names describe today's arms, none of which is resident through display.
- `__biskiqG4Device='private'` gives the worker a device of its own. It is a development control only.

**Baselines.** Compare at `8ab6cee36` for accepted behaviour, at the accepted CP3A head for current cost, and at `3ff1f64db` for finished light. The three arms are the incumbent, resident points at identical draws, and integrated plus residual. `globalThis.__biskiqG4Mode` selects an arm and must be set inside the scene worker. [`dynamic/mounted.mjs`](../../../broad-research/constructive-optics/g4-transport-experiments/dynamic/mounted.mjs) shows how. The west view is `POSE=gallery CAMERA=west`, the default of the live timeline, on the [exhibition](../../../apps/editor/tests/e2e/g4-stage-6b/exhibition.ts). Today's accuracy misses are listed under [open items](#open-items), and times under [CP3A results](#cp3a-results).

## Open items

CP3 inherits every item below that names it. Existing thresholds and the limited label stand until an item is closed with evidence.

- **Accuracy of regions and peaks · implementer · CP3C.** Under unchanged targets the exhibition misses 3,200/104,046 base tiles, 2,060/26,910 display footprints, 1,030/6,927 D1 patches and 113/399 charts (16 unsupported). 51 of 70 strata are sparse, all four gathered ones that no sample showed among them. It misses 10/63 peaks. All are as at `3ff1f64db`. With 64 times the roots 1,626, 979, 501 and 52 are missed, 3/72 peaks and 30 sparse strata, so more photons alone do not close them. The result stays limited. Closes when CP3's integrated field meets the targets, or shows each remaining miss with its cause.
- **Finished light comes later · implementer · CP3C.** The first look costs a second reconstruction, coupling and display before the final one. In eight AB/BA pairs against `3ff1f64db` it cost 1.97 s cold (95% 1.19–2.75, worst 3.40) and 1.13 s after a move (0.86–1.39, worst 1.52), while first light came 3.20 s and 3.45 s earlier. The review accepted this for now as an obligation of CP3. Closes when reconstruction and publication are resident and the final light is no later than at `3ff1f64db`.
- **Five unseen strata · implementer · CP3C.** Two moonlit panes and three objects under the gallery lamps showed no light at the usual budget, and nothing bounds what was missed. They stay sparse. Closes with a bound that covers the actual scattering weights at the confidence that WS6 asks for, or with samples enough to pass.
- **Pilots after a geometric edit · implementer · CP3B for the slice, CP3C for the World.** Only the aims outlive such an edit, so the pilots of every light run again. CP3A lets them overlap and repairs none. The kept photon paths carry notes that say which of them an edit can touch, but moving a caster also moves its aim, which changes the density of every path of that light. Closes with spatial repair that is valid under that change.
- **Planner on the Canvas device costs time · implementer · CP3B.** The Canvas device remains the approved place for the planner, confirmed by the owner with the acceptance of CP3A, since the synthesis asks for it. The debt is outstanding. The owner accepted the 0.74 s of cold first light provisionally as performance debt. The regression is 0.74 s cold and 0.24 s after a move. The planner waits its turn behind the scene worker, where its private device ran beside it. Closes when resident results remove the planner's round trips and pairs show the time regained.
- **Bind groups kept by the relay · implementer · CP3B.** The review found that the relay keeps every temporary bind group until its worker leaves: 200 of 200 after 100 batches, with no buffer bytes to show for it. Closes with CP3B residency, when what a batch makes goes with the batch.
- **Teardown without a device · P2 · implementer · CP3B.** In `optics/device-service.ts`, `serveDevice` returns early for a null device, before `scopes` is initialized. A later `close()` throws a `ReferenceError` and interrupts the teardown of the worker. The re-review of CP3A reproduced it through the production optical client. Closes with the correction and a regression test through that client on a Canvas without a device.
- **Long submissions · implementer · CP3B.** Of about 685 in a cold solve some 60 take longer than the aim of 25 ms, the longest 170 to 340 ms. Frame intervals did not change with them. Closes when none passes the aim, or each that does is explained.
- **First useful light · owner and reviewer · WS7.** The first look is timed, and the blinded graded comparison that would call it useful has not been made. Qualified time does not exist while accuracy targets are missed.
- **One slow change of view · implementer · CP3C.** It happened again in CP3A: one return to Stage took 20.80 s instead of about 1.8 s. The page drew no frame for 19.17 s of it, while the solved light had already been taken over and only 54 small GPU groups ran, so the solver did not hold it up. The 21 other switches of CP3A showed their light within 1.92 s. Where the view had to be mounted anew, no frame came for 1.0 to 1.4 s while the GPU process worked through the first commands of the new Canvas's device. The stall falls in that window and was never caught in a trace, so its cause is unproven. Three of five recoveries from a killed GPU process were normal, starting the solve 5 to 7 s after the loss. Two waited about 23 s, so a new device is the likely place. It was not repeated under disk load. Closes with that trace, or with a Canvas change that needs no new device.
- **Private device of the sky · implementer · CP3C.** The geographic sky is solved in a worker of its own, on its own device and outside the GPU slot of the Canvas. It is the only device still opened in production beside the Canvas's own. Closes when the atmosphere joins the resident path.
- **Live light outside the slot · implementer · CP4.** It is encoded for the frame that shows it and does not wait for the slot, so a frame can follow a worker's group on the queue. Frame intervals are as before. Closes when CP4 bounds it as part of the frame, or gives it the slot.
- **Bulk round trips · implementer · CP3B.** A cold solve maps 1.50 GB in 343 readbacks and writes 389 MB, through the page's thread. Closes with resident results.
