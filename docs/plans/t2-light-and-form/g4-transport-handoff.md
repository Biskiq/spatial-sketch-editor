# G4 transport handoff after WS6

WS6 landed on 2026-12-22 ([PR #637](https://github.com/Biskiq/spatial-sketch-editor/pull/637)).
WS8 ([PR #638](https://github.com/Biskiq/spatial-sketch-editor/pull/638)) now ports the spectral and
directional work onto that kernel, runs three transferred witnesses and moves the view to the GPU. WS9 and
WS10 [carry the rest of the compute architecture](./g4-stage-6b.md#63-ws9-and-ws10-before-ws7). WS7 then
qualifies the merged tree. This page owns the assignments. Thresholds stay in the
[Stage 6b brief](./g4-stage-6b.md#5-qualification-methodology).

| Need | Read |
| --- | --- |
| What was tried in WS6, with results | [Transport review](../../qa/g4-stage-6b/ws6-correct/transport-review.md) |
| WS6 measurements and limitations | [WS6 evidence](../../qa/g4-stage-6b/ws6-correct/README.md) |
| Derivations, literature and experiments A–H | [Transport advisory](../../../broad-research/constructive-optics/g4-transport-advisory.md) |
| Scripts and per-seed data to rerun them | [Transport experiments](../../../broad-research/constructive-optics/g4-transport-experiments/README.md) |

## Dispositions

| Advisory recommendation | Disposition | Next owner |
| --- | --- | --- |
| Exact authored spheres | **Adopted**, owner approved. Glass and pure-metal spheres clear of other geometry, WebGPU only ([rule](./transport.md#analytic-surfaces)) | Closed |
| Lookup, copying, hashing and overlap costs | **Completed**, bit-identical | Closed |
| Pausable bounce-light assembly and solve | **Completed**, bit-identical | Closed |
| Bounce-light operator reuse | **Already present** when geometry, coverage and media are unchanged | Closed |
| Eight replicates, one independent pilot, defensive guide | **Kept** | Closed |
| Extended pilot described as unbiased | **Corrected**: a heuristic for planning; pilots never enter the field | Closed |
| Triangle normals; finer sphere meshes | **Rejected**: lose the focus; never reach zero refusals | Closed |
| Covariance in the split score | **Rejected**: three variants, none better in every scene | Closed |
| Larger base share; pricing closure cells | **Rejected**: exhibition base unchanged; no test scene reached the cell limit | Closed |
| Implicit regular tiles | **Deferred** | [WS8](#1-regular-125-cm-base) |
| Compact path records | **Deferred** | [WS8](#2-compact-numerical-storage) |
| Exact response moments for U | **Deferred** | [WS8](#2-compact-numerical-storage) |
| Receiver classification, reciprocity, directional tables, procedural materials | **Deferred** | [WS8](#4-material-response-comparisons) |
| Scrambled Sobol sampling | **Deferred**, a measured gain | [Later work](#later-transport-work) |
| GPU transport; incremental edits | **Scheduled** | [WS9; WS10](./g4-stage-6b.md#63-ws9-and-ws10-before-ws7) |
| Footprints, SIMD, learned guiding | **Deferred** | [Later work](#later-transport-work) |

Closed items reopen only on new evidence that contradicts the recorded result.

## WS8 integration

Port onto the landed kernel. The [parked spectral contract](https://github.com/Biskiq/spatial-sketch-editor/blob/80a630729/docs/plans/t2-light-and-form/ws8-spectral-contract.md)
and [parked evidence](https://github.com/Biskiq/spatial-sketch-editor/blob/80a630729/docs/qa/g4-stage-6b/ws8-evidence.md)
predate it, so check each claim against `main`. The seams:

- a spectral `CausticLanes` value (basis, units, dual map);
- the U collector through `onClosedRoot`, once per complete root, with misses in the source counts;
- the U store in the candidate, charged through the swap;
- the relight key with spectral identity, and rebuild or refusal of a gain relight while U is active;
- `primeForwardPlanSteps` after binding in any new driver, and `openWs6TerminalTargetsSteps` for the
  sealed targets.

An exact surface is one V1 occurrence whose `sourceTriangle` is its part. Read `exactKindOf`; never decide
eligibility again. Drop stored U events with the geometry generation. Add a dispersive exact-sphere
test. New per-source or per-cell setup must pause, because the 32 ms worker limit has no exemption.

### 1. Regular 12.5 cm base

`ws6.full-scene-g4-qualification` requires `cellSizeM === 0.125` over the whole exhibition. WS6 falls
back to 0.5 m there. **Refined cells inside a coarse base do not meet the gate.**

- **Evidence for tiles.** 97.7–99.3% of base cells stay unsplit in the four scenes measured. The
  exhibition uses 6,619 base cells at 0.5 m. A 0.25 m base exceeds even 95% of the 16,384-cell limit.
- **Tiles alone may not be enough.** Statistics take 576 bytes per cell and source (eight replicates,
  nine FP64 values), about 3.5 KB per cell with six sources. That payload alone would fill the
  320 MiB budget near 97,000 cells. The exhibition's cell count at 0.125 m was **not measured**.
- **Order of work.** Count the exact 0.125 m cells first and price geometry, statistics, U and
  scratch. Then choose the representation. If the count does not fit, report the deficit. Options such
  as allocating statistics only where light lands need the same exact results; changing the gate needs
  the owner.
- **Rules.** Tiles are a storage form inside the same forest, not a second mesh. Keep cell identity,
  exact clipped area, barriers, 2:1 balance, flux, covariance and replay. Cut, seam and refined cells
  stay explicit. Require identical results against the explicit forest on a scene that fits both.

### 2. Compact numerical storage

**Path records.** Records, checks, digests and accumulation are 40% of a hall session; ray
intersection is 7%. Replace one object tree per path with packed numeric records per 256-root block.

- Keep complete-root ownership, root identity, misses, rejection of duplicate or changed roots,
  exact block replay and cancellation without partial updates. Build full records only at ownership
  boundaries and for diagnostics.
- The replay and digest format changes, so bump its version once, together with the spectral lanes.
- Show bit-identical fields against the current records in `rgb-control` before adding lanes.

**U storage.** For a response that factors as `c(λ)·a(ω_in)·b(ω_out)`, one moment per cell, source and
replicate replaces the events exactly ([derivation](../../../broad-research/constructive-optics/g4-transport-advisory.md#82-use-exact-sufficient-moments-for-separable-u-responses)).
At the exhibition's 7,304 cells and six sources that is about 24 MiB before overheads, and it does not
grow with paths. Explicit events remain the reference and serve every response that does not factor
(sheen, changed frames, dispersive suffixes). Compare both on the same roots: response, signed
covariance, exit direction, gain, IOR, frame and wet state. **The transferred witnesses require
`ws8-explicit-u`**, so moments do not replace it without a qualified equivalence. Derive the parked
8,192-event cap again from the landed budget.

### 3. Spectral and directional integration

- **One receiver rule.** Producer and eye must both use the Stage 4a family contract. The parked
  producer calls ordinary dielectric `f0 = 0.04` Lambert, so U is never stored and the eye refuses it
  ([finding](https://github.com/Biskiq/spatial-sketch-editor/pull/638#issuecomment-7937050103)).
- **Metalness once.** D1 reflectance already holds the `1 − metalness` factor. Test metalness 0, 0.02,
  0.5, 0.98 and 1, both struck sides, coupled and layered materials.
- **Spectral law.** Keep one wavelength along a dispersive path, signed lanes, joint covariance and one
  display projection. RGB stays a labelled control.
- **Lifecycle.** Verify gain replay, medium edits, invalidation, capacity refusal, cancellation,
  resident identity and atomic publication with U present.
- **Sampling.** Recalibrate root counts and the noise target; WS6 tuned both on RGB lanes.

### 4. Material-response comparisons

Record each decision on #638. Keep a change of physics separate from faster evaluation of the accepted
response. None of these was tested in WS6.

| Question | Smallest deciding comparison | Rule |
| --- | --- | --- |
| Is the partial-metal diffuse term reciprocal? The advisory measured a 1.164 swap ratio at roughness 0.5 | Swap grazing and normal directions. Compare outgoing-only coupling, the craft mixture and `ρ k(i) k(o) / π` | Check energy, furnace, wavelength and D1. A model change needs the owner |
| Is the 32-sample directional integral accurate? The advisory measured 5–10% low in one case | `A(μ, α) F0 + B(μ, α)` against dense integration, with grazing, azimuth and off-grid probes | Keep craft compensation. Withhold where the passivity decision is uncertain. All material response is about 5% of a hall session, so this is mainly a correctness question |
| Can wood, timber and cloth stop withholding light? | Evaluate coordinates, reflectance, tangent and struck side at the deposit; compare the average of the product with a resolved reference | Keep sheen nonseparable. Unsupported cases stay labelled |

### 5. Transferred witnesses

| Witness | Gates | Why it needs WS8 |
| --- | ---: | --- |
| `ws6.full-scene-g4-qualification` | 14 | Every owned pixel, most on dielectric receivers, and the 0.125 m base |
| `ws6.matched-g4-on-qualification` | 15 | Same receivers, with the original matched journey history |
| `ws6.exhibition-artwork-qualification` | 17 | Matte Artwork lit through dielectric walls and floor |

Ids, gates and thresholds are unchanged ([decision](./g4-stage-6b.md#62-ws6-before-ws8-and-the-transferred-gates)).
All three run at acceptance tier on the WS8 head, on the 16 GB M2 with verified WebGPU, and must pass
before WS8 is merge-ready. The matte court cannot stand in for them.

**Flags.** `ws6-correct` is still `landed: false` in
[`capabilities.json`](../../../apps/editor/tests/e2e/g4-stage-6b/capabilities.json), although #637 has
merged. WS8 sets it together with `ws8-explicit-u`; until both are true the witnesses report
`outstanding`. Link the spectral witnesses separately from these three.

## WS6 baseline for WS8

Base M2, 16 GB. Runs `20261223T001103Z-3a8a6c` (court) and `20261222T235413Z-414b09` (exhibition) are
on `0ae39ab38`; responsiveness is on `ccfff7905`. Raw run records stay on the qualification machine.

| | Matte court | Exhibition, no U |
| --- | ---: | ---: |
| Sources · total roots | 3 · 393,216 | 6 · 786,432 |
| Base cell · final cells | 0.25 m · 4,936 | 0.5 m · 7,304 |
| Update, first start to last publication | 23.4 s | 76.7 s |
| of which production paths | 9.3 s | 32.9 s |
| Receivers · reconstruction · D1 input | 1.1 · 0.3 · 0.6 s | 2.0 · 1.1 · 2.5 s |
| Cell statistics | 8.1 MiB | 24.2 MiB |
| Receiver geometry | 9.7 MiB | 19.0 MiB |
| **CPU capacity peak, of 320 MiB** | 123 MiB | **236 MiB** |
| Refused owned pixels | 0 of 138,177 | 144,000 of 144,000 (no U store) |

Phases do not add up to the total, which also holds planning and waiting. The exhibition leaves
**84 MiB** for spectral state, U and a finer base together.

| Responsiveness, gallery with metal casters | Limit | WS6 |
| --- | ---: | ---: |
| Frame p95, on · off | 33.3 ms | 17.16 · 17.38 ms |
| Upper 95% bound of the increase, settled · updating | 10% | 0.3% · 0.6% |
| Cancellation p95 | 50 ms | 5.5 ms |
| Longest worker step | 32 ms | 11.0 ms |
| First light · settled after an edit | – | 2.6 · 14.2 s |

**Same work, less time.** Only these are speedups: hall session 32.4 → 21.9 s (1.48×) and glass
30.1 → 16.6 s (1.81×), Node, bit-identical output, then a further 2–3%.

**Not a like-for-like speedup.** The court fell from 48.4 to 23.4 s while its spheres also changed from
triangles to exact surfaces. Against `main`, WS6 is more accurate at equal roots but takes longer to
reach a given root count than a uniform grid.

**How WS8 reports cost.** Measure four arms on the same head and fixtures, and quote each step alone:

1. `rgb-control` without U. Compare this one with the table above; a difference is a regression or a
   true speedup.
2. Spectral lanes added.
3. U added.
4. The 0.125 m base added.

Arms 2–4 buy richer transport. Their extra time and memory is a cost of that coverage, not a WS6
regression, and an arm-1 gain must not hide it.

## WS7 integrated audit

Freeze one configuration on the merged tree: fixtures, references, sampling and solver revisions,
seeds, budget and evidence digests. Apply [QEI validity rules](../../qa/qei/README.md#guarantees).

1. **Numerical evidence.** Follow the [statistical procedure](./ws6-statistics.md). Recalibrate changed
   configurations, spectral included: 200 independent updates, fresh 32-run phase checks, independent
   references and H8 review. A mode never observed needs its own support or a bound.
2. **`ws7.final-tree-integrated-journeys`.** Live Stage and detached Preview, exhibition, Grand Hall
   mirror and lens, graded convergence, clipping, refused-pixel attribution, relighting, cancellation
   and stale-generation probes, register reconciliation and owner visual review.
3. **`ws7.m2-capacity-responsiveness-watchdog`.** The physical M2 campaign under
   [§§5.3–5.4](./g4-stage-6b.md#53-responsiveness-and-continuity-targets), including repeated edits,
   memory growth and world-light delay.
4. **Exhibition worker steps — outstanding.** The last formal exhibition run had one 35.3 ms step
   against the 32 ms limit. The cause was split in `ccfff7905`, but the formal run was not repeated.
   Eight diagnostic sessions stayed under the limit; a Preview worker reached 31.4 ms before a second
   split. WS8's exhibition runs show it first; **WS7 closes it** with zero steps over 32 ms on the full
   exhibition, Stage and Preview.

## Remaining limitations and owners

| Limitation | Owner |
| --- | --- |
| Glossy receivers get no focused light; exhibition pixels are refused | WS8 |
| 0.125 m base over the exhibition | WS8 |
| Procedural wood, timber and cloth withhold focused light for the scene | WS8 comparison, then craft and receiver owners |
| Partly metallic receivers have no accepted family | WS8 |
| Formal exhibition worker-step result | WS7 |
| Full 200-update calibration and WS6 acceptance matrix rows | WS7 |
| Sources that need more than 131,072 roots end `limited` | G4 sampling |
| Eight replicates give a noisy standard error, leaning to `limited` | G4 sampling |
| Gain-only relight keeps the old peak cells | G4 receiver |
| Pilot overhead on evenly lit areas aligned with the grid | G4 receiver |
| Curved casters that stay triangles still refuse silhouettes | G4 geometry |
| A Stage slice through a two-sided exact sphere shows no far wall (view only) | G4 geometry |

## Later transport work

Candidates outside the Stage 6b commitments. They add no gates. WS9 now owns the GPU part of row 5 and
WS10 the incremental part of row 3.

| Order · area | Start from | Next step and what would justify adoption |
| --- | --- | --- |
| 1 · Sampling and statistics | Scrambled Sobol cuts total 6 cm error by 19–21% at 32k paths per source and 7–9% at 131k; about 32k Sobol paths match 65k independent ones ([data](../../../broad-research/constructive-optics/g4-transport-experiments/README.md)) | Redesign root counts, terminal targets and low-evidence checks for dependent points, then repeat the 200-update calibration. Run equal-time on a quiet machine, and add a scene with a rarely hit caster |
| 2 · Receivers and allocation | WS8's tiles. The split score and base share are settled | Noise after reconstruction as the planning objective; peak re-refinement on gain-only relight |
| 3 · Bounce light | Operator reuse and pausing exist | Incremental assembly after a local geometry change, then paired old/new differences, checked against fresh full solves |
| 4 · Geometry and delivery | Exact spheres | Other authored curves under the same contract; conditional Fresnel branches and photon footprints on analytic controls; prepared delivery |
| 5 · Compute | The packed records from WS8 | Profile CPU batches before SIMD or bounded WebGPU compute. Consider manifold, reservoir or learned methods only for a documented remaining failure |
