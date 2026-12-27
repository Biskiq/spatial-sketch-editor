# G4 synthesis implementation ledger

**CP1 and CP2 accepted with explicit carry-forward obligations at `8ab6cee36`, CP3A at `56e2f7d03`, CP3B at `212ff3440` · CP3C authorized and in progress · CP3 open · G4 open.** Baseline `ec636bbca` on `feat/g4-gpu-completion`. CP3 is delivered in three milestones, [CP3A, CP3B and CP3C](#cp3-milestones), each with one independent review. CP3A was reviewed at `8320ae706` with three P1 findings, which were [corrected](#corrections-after-8320ae706) and independently verified closed at `56e2f7d03`. CP3B was rejected at `11736881e` and `13c1a0482`, corrected, and accepted at `212ff3440`. Its [results](#cp3b-results) stand as reviewed. CP3C carries [five groups of obligations](#obligations-inherited-from-cp3b) from it and starts from its [entry point](#cp3c-entry-point). The [inherited items](#open-items) remain governed by this ledger. CP4, merge and WS7 need the owner's authorization.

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
| CP3B | `11736881e`, then `13c1a0482`, then [`212ff3440`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8131822252) | **Reject** at `11736881e` (seven findings). **Reject** at `13c1a0482`: [seven obligations outstanding](#rejection-at-13c1a0482-and-what-was-done). **Accept with explicit carry-forward obligations** at `212ff3440`: independent review passed, with the [obligations](#obligations-inherited-from-cp3b) that CP3C inherits. Recorded by the owner on 2026-12-27 |
| CP3C | In progress from `212ff3440`, authorized by the owner on 2026-12-27 | Unreviewed |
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

This is what CP3B started from, at accepted CP3A. What is there now is under [CP3B results](#cp3b-results). Scope and exit criteria are the [CP3B row](#cp3-milestones), the [CP3 criteria](#cp3--resident-solution-and-repair-1-2-3-5-6-8) and the first step of the [execution order](./g4-synthesis.md#execution-order). How to build it within the architecture is the implementer's choice.

**Status**

| | |
| --- | --- |
| Independently accepted, with carry-forward | CP1 and CP2 at `8ab6cee36`. CP3A at `56e2f7d03`: relay to the Canvas device, one slot, ownership and capacity, concurrent pilots |
| Carried into CP3B with approval | Planner cost, bind groups kept by the relay, the teardown without a device, long submissions. See [open items](#open-items) |
| Outstanding | All of CP3B and CP3C, CP4 and WS7. Every result is still labelled limited |

**Read first.** The [synthesis](./g4-synthesis.md) for direction, the [ADR](./g4-architecture.md) for ownership and lifecycle, [WS6 statistics](./ws6-statistics.md) and [reconstruction](./ws6-reconstruction.md) for error, the [spectral contract](./ws8-spectral-contract.md) for Q and U, [I1](./i1-qualification.md) and [I2](./i2-qualification.md) for scheduling and memory. Research to build on: [persistent fields](../../../broad-research/constructive-optics/g4-transport-experiments/light-field/README.md), [integrated flux](../../../broad-research/constructive-optics/g4-transport-experiments/flux/README.md), [joint experiments](../../../broad-research/constructive-optics/g4-transport-experiments/synthesis/README.md) and [conditional integrals](../../../broad-research/constructive-optics/g4-transport-experiments/ws8-integrals/README.md).

**Production path at CP3A**, under `apps/editor/src/lib/render/`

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

**Transitional code that CP3B was to replace or consolidate**

- `g4/resident-pages.ts`: `buildResidentPageDirectory` runs in every solve, but only its page count is used. Its integer arithmetic is in use.
- "Resident" photons keep only their sums on the GPU within one session. `resident-photons.ts` reads them back and nothing persists between solves.
- `planar-integrator.ts` runs on the CPU beside the GPU's stochastic part, and the two are merged there.
- The relay copies every command, write and readback through the page. It carries the present kernels and is no pattern for resident data. It also keeps bind groups until the worker leaves.
- `resolveG4ExecutionMode`, now in `g4/execution-mode.ts`, selects `incumbent`, `resident-stochastic` or `resident-integrated`, the default. It exists for comparison. The names describe today's arms, none of which is resident through display.
- `__biskiqG4Device='private'` gives the worker a device of its own. It is a development control only.

**Baselines.** Compare at `8ab6cee36` for accepted behaviour, at the accepted CP3A head for current cost, and at `3ff1f64db` for finished light. The three arms are the incumbent, resident points at identical draws, and integrated plus residual. `globalThis.__biskiqG4Mode` selects an arm and must be set inside the scene worker. [`dynamic/mounted.mjs`](../../../broad-research/constructive-optics/g4-transport-experiments/dynamic/mounted.mjs) shows how. The west view is `POSE=gallery CAMERA=west`, the default of the live timeline, on the [exhibition](../../../apps/editor/tests/e2e/g4-stage-6b/exhibition.ts). Today's accuracy misses are listed under [open items](#open-items), and times under [CP3A results](#cp3a-results).

## CP3B results

Two candidates were rejected, `11736881e` with seven findings and `13c1a0482` on re-review. This section replaces what they reported. Their text is in the history of this file. The third, `212ff3440`, was [accepted with carry-forward](#checkpoint-decisions), and "candidate" below means that one. Every result keeps the label `limited`.

### Rejection at `13c1a0482` and what was done

Paths are under `apps/editor/src/lib/render/`.

| Outstanding obligation | What was wrong | What the candidate does | Evidence |
| --- | --- | --- | --- |
| **1 · Persistent adaptive residency** | The page directory was planned and only counted. Values lived on the CPU | `gpu-photons/resident-light.ts` owns the production values: one solved page of 49 numbers a cell for each source, made from exact 64-bit sums by replicate that stay on the GPU. An edit carries those sums to the new mesh and replaces them, old roots subtracted and new ones added. The CPU has shape, fluxes, checks and noise (`g4/resident-solve.ts`). A cell read too early throws `light-on-gpu` | Pages are dense in the solved cells. Adaptation decides which cells there are: 44,799 against 44,421 in CP3A. The page directory (`resident-pages:1474`) still only plans those splits. World-wide replacement is CP3C |
| **2 · Bulk round trips** | 224.39 MB went to the CPU inside the slice, because the field, the receiver table and the reconstruction read it there | Photons, gather, planar cohorts, reconstruction, the sources of D1, probe classes, patch solve and view stay on the GPU | 39.54 MB cold, 14.54 MB after a move. [What is left](#what-still-goes-to-the-cpu) |
| **3 · Solar transport** | See [below](#the-sun-was-2027-w-too-bright) | Fixed in `g4/planar-words.ts` and `planar-integrator.ts` | −34.1 ± 34.8 W against the independent reference, where CP3A has +2,027.1 ± 33.6 W |
| **4 · Flux and joint uncertainty** | Uncertainty was added up by domain | Each replicate sums all its domains first (`g4/joint-moments.ts`), then the spread of the eight sums is taken | Eight independent runs a side. The error claimed for the sun, 72.6 W, stands beside 64.5 W found |
| **5 · Incremental estimation repair** | `repairHits` was 0 on a move | Every root of a kept prefix is noted, also those that miss. A changed root is traced twice, to be taken away and to be added. Any doubt traces the source afresh, as does a share of changed roots over a quarter | 14 of 14 sources repaired after a move, 14 of 14 taken back by Undo, none after a caster moved. Fluxes and errors equal a fresh solve bit for bit |
| **6 · Lifetime accounting** | Room was given back before the GPU had let go | `gpu-view/let-go.ts`: a lease ends once retirement is confirmed after the buffers were destroyed, or when the device ends | `device-relay.test.ts`, 0 refusals and 0 overruns in 66 runs |
| **7 · Adoption evidence** | One seed, one reference run, CP3A compared cold only | Four arms in one round, eight rounds, a reference of eight runs with salts of its own | [Studies](#studies). Raw results and settings are in the repository |

Five points of a preliminary review, answered:

1. **Opaque faces.** A face stops a whole beam only if its triangles leave no opening inside its outline. This is shown from edges, not from areas, and only for materials that are opaque everywhere. A mask, a tint or an edge that meets another in its middle is sampled instead. A point that no query settles is drawn again, and after eight such draws the integration fails rather than call it dark.
2. **D1 restriction.** What each patch gets, P(ρE), is computed again in double precision for every patch, from a copy of the light of the cells (0.54 MB), where cells reflect differently too. A wrong reflectance, or two cells that changed places, is refused (`resident-projection.test.ts`).
3. **Ownership.** Dense pages, adaptive cells. Work saved is listed [below](#work).
4. **Return to the CPU.** Measured [below](#what-still-goes-to-the-cpu).
5. **Work.** Removed, reused, waits and throughput are [told apart](#work).

**Found on the way.** Since `11736881e` the display that stays on the GPU had left out the averaging of bounced light between neighbouring pixels, and gave the denoiser unit normals instead of means. Dim surfaces were about 0.3 of 255 levels too dark, and timings lacked work that CP3A does. The parity harness could not show it: it covered only the path that reads pixels back, and an import that came with `11736881e` made it refuse to run. The filter now runs on the GPU (`gpu-view/bounce-layers.ts`). `gpu-parity` compares both displays, also with pixels that the CPU traces and with a display that fails, and fails when the filter is taken out.

### The sun was 2,027 W too bright

Light through the east pane into the glass block was turned back whole by the block's lower face, as if it hung in air. It stands on a plinth, and there the light ends. The planar integrator now asks what touches a solid or stands in it (`solidContacts`, `glassPassage`): all of the light passes, none, or each point is looked at. A test compares it with brute-force tracing on a plinth, half over its edge and beside it. The same error is in CP3A at `22370ed6f` and in both rejected candidates.

Difference from the reference, eight runs an arm, eight reference runs at four times the roots, points only:

| Source | Reference | Integrated | Points | CP3A |
| --- | ---: | ---: | ---: | ---: |
| `sun` (W) | 245,497.6 ± 26.2 | −34.1 ± 34.8 | −20.8 ± 44.1 | **+2,027.1 ± 33.6** |
| `sky` (W) | 53,188.6 ± 9.9 | −12.7 ± 16.9 | −12.7 ± 16.9 | −13.1 ± 16.5 |
| `sky-ground` (W) | 37,504.1 ± 11.2 | +73.2 ± 26.9 | +73.2 ± 26.9 | +72.8 ± 27.0 |
| `gallery-light-west` (W) | 52.932 ± 0.036 | −0.042 ± 0.078 | −0.042 ± 0.078 | −0.042 ± 0.078 |
| `gallery-light-east` (W) | 45.248 ± 0.031 | −0.138 ± 0.079 | −0.138 ± 0.079 | −0.138 ± 0.079 |
| `gallery-light-centre` (W) | 37.897 ± 0.030 | +0.065 ± 0.038 | +0.065 ± 0.038 | +0.065 ± 0.038 |

The incumbent is within 0.001 W of points. `sky-ground` is 2.7 standard errors high in all arms, which share their random numbers. Eight more rounds with other numbers gave −3.8 ± 25.8 W, so it reads as chance. The first eight stay in the table.

### Studies

On the 16 GB M2, exhibition, `POSE=gallery CAMERA=west`, each run in a browser and server of its own. 66 runs, no failure. Sources `1f02de2ff9e2`, CP3A `22370ed6f` (sources `69c23d68cb75`). Mean of paired differences, 95 % intervals of Student, then the worst pair.

**Against CP3A**, eight pairs:

| | CP3A | Candidate | Difference | Worst |
| --- | ---: | ---: | --- | ---: |
| Cold, first light (s) | 22.39 | 22.93 | **+0.54** (+0.19 to +0.89) | +1.33 |
| Cold, finished light (s) | 28.04 | 26.17 | −1.87 (−2.25 to −1.49) | −1.13 |
| Cold, settled (s) | 30.69 | 28.68 | −2.01 (−2.40 to −1.62) | −1.23 |
| Move, first light (s) | 17.25 | 17.86 | **+0.61** (+0.38 to +0.83) | +1.07 |
| Move, finished light (s) | 22.55 | 20.98 | −1.57 (−2.09 to −1.06) | −0.47 |
| Undo, finished light (s) | 3.35 | 3.08 | −0.27 (−0.38 to −0.16) | −0.10 |
| Preview, finished light (s) | 2.22 | 2.45 | **+0.23** (+0.17 to +0.29) | +0.35 |
| Preview, longest frame (ms) | 1,102 | 1,125 | **+23** (+5 to +41) | +50 |
| Back to Stage, finished light (s) | 3.31 | 3.08 | −0.23 (−0.41 to −0.05) | −0.06 |
| Back to Stage, settled (s) | 8.13 | 7.29 | −0.84 (−1.52 to −0.16) | −0.25 |
| Copied to the CPU, cold / move (MB) | 1,713 / 1,432 | 135 / 16 | −1,578 / −1,416 | |
| Peak GPU lease, cold / after the move (MB) | 315 / 316 | 640 / 775 | **+325 / +459** | |

95 % of frames came within 16.8 ms cold, after a move and in Preview, in both.

**Against the other arms**, eight pairs:

| Difference of the candidate | Points, same roots | Incumbent |
| --- | --- | --- |
| Cold, first light (s) | +0.90 (+0.55 to +1.26) | **+13.03** (+12.66 to +13.40) |
| Cold, finished light (s) | +0.90 (+0.59 to +1.22), 25.27 to 26.17 | −13.85 (−14.18 to −13.51) |
| Move, first light (s) | +0.72 (+0.58 to +0.86) | **+11.75** (+11.57 to +11.93) |
| Move, finished light (s) | +0.73 (+0.56 to +0.89) | −9.11 (−9.67 to −8.56) |
| Undo, finished light (s) | 0.00 (−0.12 to +0.11) | −1.99 (−2.10 to −1.88) |
| Undo, frame p95 (ms) | 0.0 | **+12.5** (+6.1 to +18.9) |
| Preview, finished light (s) | +0.03 (−0.02 to +0.09) | **+0.19** (+0.12 to +0.26) |

**The adoption case.** Against CP3A the error claimed for each source and the noise of the field (0.0094) are alike, finished light comes earlier in every pair cold and after a move, and the error of the sun is gone. Against points alone, integration costs 3.6 % more time cold. It takes the claimed error of the sun from 111.3 to 72.6 W, which points would need about 2.4 times the roots for, the noise of the field from 0.0192 to 0.0094, and the peaks missed from 34.1 to 10.1 of 63 on average. The error found in eight single runs is 64.5 against 92.7 W. That points the same way but is not significant alone. The other sources have no integrated part and are the same.

**Pictures** in graded levels of 255 against the reference. The reference shares the display path of the candidate:

| Cold, settled, mean of eight | Mean | RMS | Darkest pixel | Largest step to a neighbour | Brightest 0.1 % |
| --- | ---: | ---: | ---: | ---: | ---: |
| Candidate | 0.00 | 0.28 | −1.38 | +3.21 | −0.02 |
| Points | 0.00 | 0.30 | −3.66 | +4.25 | −0.02 |
| Incumbent | 0.00 | 0.30 | −3.70 | +4.25 | −0.03 |
| CP3A | 0.00 | 0.32 | −9.82 | +9.31 | −0.04 |

By these measures the candidate has no darkening, seam or lost peak that CP3A does not have. This is one still view. Motion is CP4.

**Repair**, four rounds with no World reused: fluxes and errors equal the fresh solve exactly. Finished light after a move is −0.06 ± 0.09 s from tracing afresh. **Repair saves work here, not time.**

**Kernels that the driver never saw**, five pairs with CP3A: first light +3.01 ± 2.28 s (worst +4.41), finished light +0.91 ± 2.32 s (worst +2.39). The first start on a machine is slower.

### Work

| Kind | What changed |
| --- | --- |
| Removed | The estimator traces as many roots as CP3A in a cold solve, 1,835,008. Nothing is saved there. For equal error of the sun, integration replaces about 2.4 times the roots of points |
| Reused | After a move 1,744,748 roots are kept and 67,732 traced again. Undo keeps all. Pilots are kept after an edit, so their 25.46 MB are cold only |
| Waits | 277 copies to the CPU cold, against 370 in CP3A and 2,752 in the incumbent. |
| Throughput | Reconstruction 4.45 to 2.32 s cold, on the GPU. The whole solve 13.30 to 10.92 s, incumbent 25.78 s |

### What still goes to the CPU

Megabytes by step, round 1:

| | Cold | Move | Undo | Preview | Stage |
| --- | ---: | ---: | ---: | ---: | ---: |
| Records of pilots | 25.46 | 0 | 0 | 0 | 0 |
| Variances for the terminal check of the plan | 7.76 | 7.76 | 0 | 0 | 0 |
| Counters and ledgers of the photons | 3.82 | 3.82 | 0 | 0 | 0 |
| Double-precision check of D1's sources | 1.08 | 1.08 | 0.54 | 0 | 0 |
| Notes of roots that an edit may change | 0 | 0.60 | 0 | 0 | 0 |
| Light taken along when the World changes its Canvas | 0 | 0 | 0 | 61.46 | 0 |
| Probe sweep of a new device | 0 | 0 | 0 | 11.52 | 0 |
| Patch rays for the exchange of the whole World | 95.49 | 1.54 | 0.36 | 0.36 | 0.90 |

The rest is under 1.5 MB a step. **The light itself is never copied to be used in the slice.** What is left are inputs of the CPU planner, checks and counters. The 61.46 MB are a device boundary: Stage and Preview have a device each, and a page dies with its own. The World's exchange is CP3C.

**Return to the CPU as a fallback.** For a lamp or pixel that the GPU gives back, only the cells it reads are fetched. Mean over eight runs: under 0.01 MB cold, in every run, for returned light. 0 of 8 after a move, on Undo and on Stage. 72.98 MB in every Preview, the two lines above. One Undo of the points arm fetched less than 0.01 MB. CP3A reads 65.5 MB cold for the same.

### Regressions and limits

- **First light is later:** +0.54 s cold and +0.61 s after a move against CP3A, about 13 and 12 s against the incumbent, whose first look comes from a worker of its own.
- **GPU memory doubles**, to 640 MB cold and 775 MB after a move. CPU leases fall from 1,296 to 938 MB at the end of the steps.
- **Preview** shows finished light 0.23 s later.
- **Long submissions.** One takes 2.5 to 2.9 s by the clock in 7 of 8 cold runs, waits for its turn included. Frames keep coming, 95 % within 16.8 ms.
- **Repair saves no time**, and a driver without cached kernels starts slower.
- **39.54 MB in the slice cold**, 25.46 of them pilots that the planner reads. CP3B asks for no bulk round trip inside the slice. The review accepted the planner's inputs for CP3B only. CP3C closes that exception.
- **Accuracy** is not met. See [open items](#open-items).

### Reproduce

`live-timeline/arms-study.py` runs, reads and scores the studies, and [`cp3b-arms.json`](../../../broad-research/constructive-optics/g4-transport-experiments/live-timeline/cp3b-arms.json) has the raw result of each run and step with its arm, salt, budget and sources. From the repository, with a checkout of `22370ed6f` in `$CP3A` that has its dependencies:

```bash
python3 -I broad-research/constructive-optics/g4-transport-experiments/live-timeline/arms-study.py run arms "$OUT" 1 8 "$CP3A"
```

`ref 1 8`, `flux 1 8`, `repair 1 4` and `fresh 1 5` take the same form, then `read "$OUT" <file>` and `pictures "$OUT"`. An arm is chosen in the scene worker by `MODE`, streams by `SALT`. The components are checked by `gpu-photons/photons.mjs` and `gpu-parity/parity.mjs` under `apps/editor/tests/e2e/g4-stage-6b/`.

**Local checks on these sources:** 2,963 tests of `tests/lib/render`, 298 architecture tests, `svelte-check` without errors, `biome ci` without errors on the render sources and their tests, 124 component checks of photons and resident light, 83 parity gates and `check:docs`.

### Items inherited from CP3A

| Item | State at `212ff3440` |
| --- | --- |
| Teardown without a device (P2) | Implemented and unit tested in `ws8-world-handover.test.ts` |
| Bind groups kept by the relay | Implemented and unit tested in `device-relay.test.ts` |
| Pilots after a geometric edit | Done for the slice. The World is CP3C |
| Bulk round trips | Done for the light of the slice. Pilots and the World's exchange remain |
| Planner on the Canvas device costs time | Open. First light is another 0.54 s behind CP3A |
| Long submissions | Open |

## CP3C entry point

CP3C began on 2026-12-27 from `212ff3440`. Scope is the [CP3C row](#cp3-milestones), the obligations below and all remaining [open items](#open-items). Commitments, thresholds and checkpoint boundaries are unchanged.

### Obligations inherited from CP3B

| # | Obligation | Closes when |
| --- | --- | --- |
| 1 | Residency across the World, replacement of pages, spatial repair, atmosphere, exchange and the remaining receiver families | The CP3 criteria hold for the World and the paths replaced are gone |
| 2 | The planner's pilot records on the CPU, 25.46 MB. The exception was accepted through CP3B only. They come back after an edit of a caster that invalidates the pilots, not only cold | The planner's sums are made on the GPU, cold and after such an edit |
| 3 | First light, GPU memory, the cost of Preview, long submissions, and repair that saves no measurable time. What finished light gained is kept, and the comparison with `3ff1f64db` still has to be made | Each is recovered, or its cause and an accepted exception are recorded |
| 4 | Accuracy stays `limited`. Regional, peak and sparse failures are resolved or accounted for under the unchanged contracts, and which strata go unseen is reported by seed | Targets are met, or each miss has its cause |
| 5 | Evidence: terminal accuracy kept in the committed measurements, means over blocks told apart from single pixels, paired bootstrap intervals for times, and a study resumed only from results that are complete and from the same sources | The tools do so and the committed results show it |

**Row 5, done for the tools and for CP3B's results.** `terminal` was null in all 210 committed rows: the reader looked for it in the wrong file. It was recovered from the raw runs, and nothing else in the rows changed. Misses of the regional aims are as many in CP3A and in the incumbent as in CP3B (cold, about 3,150 to 3,170 of 104,046 base tiles and 1,031 to 1,039 of 6,927 D1 patches), so CP3B did not bring them. Intervals are now paired bootstraps of whole rounds, pictures are scored by single pixels and by means of 4 × 4 apart, and a run is resumed only when it is complete and its sources and settings match. The intervals in the CP3B section above are Student's, as they were reviewed; none of its cold or move times changes sign.

Expensive studies run on frozen sources only. Independent evidence that a later change does not touch is kept, and only comparisons that it invalidates are repeated. Adoption still needs eight alternating pairs with comparable controls.

**Row 3, first light, in progress.** Two pieces of work moved to where nothing waited for them. The numbers are the same bit for bit in every step measured.

- Planar light is drawn on the two helpers as soon as the cells of a plan are settled (`g4/planar-ahead.ts`).
- The first look begins then too (`beginCausticLook`). Every plan starts with the same 32,768 roots of each light and the same gathered samples, so the GPU traces them while the CPU still counts out the rest. A look whose roots, aims or cells differ from the finished plan is dropped, and the solve is opened in its turn.

One diagnostic run each on `POSE=gallery CAMERA=west`, seconds, before (sources of `212ff3440`) and after. They steer the work and are not adoption evidence; the eight pairs follow on frozen sources.

| Step | First light | Finished light |
| --- | ---: | ---: |
| Cold | 22.96 → 19.74 | 26.29 → 22.90 |
| Move | 17.90 → 14.68 | 21.22 → 17.87 |
| Undo | 2.54 → 2.22 | 3.08 → 2.89 |
| Move the glass | 18.40 → 15.03 | 21.71 → 18.71 |

### Where to start

- Take the resident path across the World: atmosphere (`geographic-sky.worker.ts` off its private device), all receiver families, curved and broad residuals, the exchange (`gpu-patch-rays:records`, 95.49 MB cold) and World-wide replacement and repair of pages.
- Close or explain every accuracy miss, and bring finished light to no later than `3ff1f64db`.
- Remove the paths that are replaced, after parity, and close the one slow change of view (`20.80 s`).

## Open items

CP3 inherits every item below that names it. Existing thresholds and the limited label stand until an item is closed with evidence.

- **Records of pilots go to the CPU planner · implementer · CP3C.** 25.46 MB, cold and again after an edit of a caster that invalidates the pilots. Accepted through CP3B only. Closes when the planner's sums are made on the GPU.
- **Accuracy of regions and peaks · implementer · CP3C.** Under unchanged targets the exhibition misses 3,181 of 104,046 base tiles, 1,949 of about 26,913 display footprints, 1,028 of 6,927 D1 patches and 103 of 399 charts, 16 of them unsupported, and 2 fluxes and 6 peaks of 63 interiors in round 1. Over eight rounds 6 to 13 peaks are missed, by points alone 29 to 39. About 51 casters are listed as sparse. At CP3A 64 times the roots still missed 1,626, 979, 501 and 52, so more photons alone do not close them. Closes when CP3C's integrated field meets the targets, or shows each remaining miss with its cause.
- **Finished light comes later · implementer · CP3C.** 26.17 s cold, against 28.04 s at CP3A. Closes when it is no later than at `3ff1f64db`.
- **First light and memory · implementer · CP3C.** +0.54 s cold and +0.61 s after a move against CP3A, and 775 MB of GPU leases against 316 MB. Closes with both explained and reduced, or accepted.
- **Repair saves no time · implementer · CP3C.** 96 % of the roots are kept after a move and light is finished no sooner. Closes when it is, or with the stage named that bounds it.
- **Five unseen strata · implementer · CP3C.** Two moonlit panes and three objects under the gallery lamps showed no light at the usual budget, and nothing bounds what was missed. They stay sparse. Closes with a bound that covers the actual scattering weights at the confidence that WS6 asks for, or with samples enough to pass.
- **Pilots after a geometric edit · implementer · CP3C (World scale).** Works for the slice. Closes for the World.
- **Planner on the Canvas device costs time · implementer · CP3C.** Part of the later first light above. Closes with it.
- **Long submissions · implementer · CP3C.** Up to 2.9 s by the clock, waits included. Closes when each is bounded without them.
- **First useful light · owner and reviewer · WS7.** The first look is timed, and the blinded graded comparison that would call it useful has not been made. Qualified time does not exist while accuracy targets are missed.
- **One slow change of view · implementer · CP3C.** Unchanged from CP3A (`20.80 s` stall on one Canvas remount, cause unproven). Closes with a trace or a Canvas change that needs no new device.
- **Private device of the sky · implementer · CP3C.** `geographic-sky.worker.ts` remains the sole private device opened outside the Canvas device. Closes when the atmosphere joins the resident path.
- **Live light outside the slot · implementer · CP4.** Unchanged; closes when CP4 bounds it as part of the frame or gives it the slot.
