# G4 synthesis implementation ledger

**CP1 and CP2 accepted with explicit carry-forward obligations at `8ab6cee36` · CP3 open and authorized · G4 open.** Baseline `ec636bbca` on `feat/g4-gpu-completion`. The [inherited items](#open-items) are obligations of CP3 and need no further CP1 or CP2 review. CP4, merge and WS7 need the owner's authorization.

## Start a session

This file owns checkpoint scope, status and outstanding obligations across sessions. The [synthesis](./g4-synthesis.md), [ADR](./g4-architecture.md) and [qualification contract](./g4-programme.md#qualification-contract) govern design and gates. The [dynamic handoff](../../../broad-research/constructive-optics/g4-transport-experiments/dynamic/README.md) and [motion evidence](../../qa/g4-stage-6b/ws7-evidence.md) supply controls and known gaps. Research timings are diagnostic.

Read this ledger and the linked decisions on [PR #647](https://github.com/Biskiq/spatial-sketch-editor/pull/647), compare the checkout with the reviewed head and resume the first open checkpoint. Reconcile any discrepancy against code, tests and the pinned decision. Keep disputed claims open.

At handoff the implementer updates progress, candidate SHA and open items here, linking the PR evidence. Record independent decisions separately and retain superseded decisions on the PR. Local copies and PR summaries point here. Keep detailed plans, runs and closeouts on the PR.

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
| 8 | Resource ownership, scheduling and host synchronization | CP2 scheduling and lifetime, CP3 residency | D1 and the next look run ahead under leases. Private devices remain |
| 9 | Live illumination and dynamic optical participation | CP4 | Reported 5–10% dark against 3% limit |

## Checkpoint decisions

| Checkpoint | Implementation | Independent acceptance |
| --- | --- | --- |
| CP1 | [`42d6a2ebb`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8103139212), then [r2 `9468b8890`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8103804039), [r3 `a80969dee`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8104027676), [r4 `a2e5354b7`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8104320873), [r5 `838d4dcaf`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8104480017) and [r6 `3ff1f64db`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8104917413) | **Reject** at `42d6a2ebb`. Findings outstanding at r6 [transferred to CP2](#transfer-from-cp1-to-cp2). **Reject** with CP2 at `8b94672e6`. **Accept with explicit carry-forward obligations** at `8ab6cee36`, recorded by the owner on 2026-12-26 |
| CP2 | [`8b94672e6`](https://github.com/Biskiq/spatial-sketch-editor/pull/647#issuecomment-8107402983) with the inherited CP1 items, then the [corrections](#corrections-after-8b94672e6) | **Reject, with focused corrections** at `8b94672e6`. Early publication stays. The focused review accepted CP1 and CP2 with explicit carry-forward at `6db12aa07`. Its P2 is [fixed since](#corrections-after-8b94672e6). **Accept with explicit carry-forward obligations** at `8ab6cee36`, which includes that fix, recorded by the owner on 2026-12-26 |
| CP3 | In progress from `8ab6cee36`, authorized by the owner on 2026-12-26 | Unreviewed |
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

## Open items

CP3 inherits every item below that names it. Existing thresholds and the limited label stand until an item is closed with evidence.

- **Accuracy of regions and peaks · implementer · CP3.** Under unchanged targets the exhibition misses 3,200/104,046 base tiles, 2,060/26,910 display footprints, 1,030/6,927 D1 patches and 113/399 charts (16 unsupported). 51 of 70 strata are sparse, all four gathered ones that no sample showed among them. It misses 10/63 peaks. All are as at `3ff1f64db`. With 64 times the roots 1,626, 979, 501 and 52 are missed, 3/72 peaks and 30 sparse strata, so more photons alone do not close them. The result stays limited. Closes when CP3's integrated field meets the targets, or shows each remaining miss with its cause.
- **Finished light comes later · implementer · CP3.** The first look costs a second reconstruction, coupling and display before the final one. In eight AB/BA pairs against `3ff1f64db` it cost 1.97 s cold (95% 1.19–2.75, worst 3.40) and 1.13 s after a move (0.86–1.39, worst 1.52), while first light came 3.20 s and 3.45 s earlier. The review accepted this for now as an obligation of CP3. Closes when reconstruction and publication are resident and the final light is no later than at `3ff1f64db`.
- **Five unseen strata · implementer · CP3.** Two moonlit panes and three objects under the gallery lamps showed no light at the usual budget, and nothing bounds what was missed. They stay sparse. Closes with a bound that covers the actual scattering weights at the confidence that WS6 asks for, or with samples enough to pass.
- **Cache admission and eviction accounting · implementer · CP3.** Admitting a cache can evict one and then still be refused, which costs time only. The count of evicted bytes counts a shared allocation twice. Closes with CP3 residency.
- **Rollback on detached Preview · implementer · CP3.** The mounted trace covers the Stage. Closes with the same trace on Preview, with failures before and after the final look replaces the first.
- **Pilots after a geometric edit · implementer · CP3.** Only the aims outlive such an edit, so about 3.7 s of pilots run again. Closes with spatial repair.
- **First useful light · owner and reviewer · WS7.** The first look is timed, and the blinded graded comparison that would call it useful has not been made. Qualified time does not exist while accuracy targets are missed.
- **One slow change of view · implementer · CP3.** One switch from Stage to Preview showed its light after 21.88 s instead of 1.7 s, and the return to Stage took 13.91 s, while other work used the disk. Six later runs were normal and the cause is unproven. Closes with a cause, or with repeats under load.
- **Timing test under parallel load · implementer · CP3.** In the full parallel render run one step of `caster-visibility.test.ts` took 42 ms against its limit of 20 ms. The file passed 5 of 5 times alone. Closes with a cause and a test that holds under load. The 32 ms hard watchdog is not relaxed.
