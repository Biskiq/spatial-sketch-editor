# G4 · Stage 6b design and qualification brief

**Initial planning draft for review. Nothing here authorizes implementation.** This brief covers
Stage 6b, the [programme](./g4-programme.md#implementation-sequence) checkpoint that closes G4:
"Independent Lab, Stage, Preview, backend and Hall-scale evidence, self-review and reconciled
register. Record every unresolved limit."

It starts from the Stage 6a landing (`d66f4e0a3`, PR #623) and its
[evidence](../../qa/g4-stage-6a/README.md). The authorities remain:

- the [decision record](./g4-architecture.md)
- the [register and gates](./g4-programme.md#qualification-contract)
- the [commission](./directional-optics.md#g4--caustic-flux-on-actual-receivers)

This brief proposes how to discharge them. It does not restate them, and it does not change them.
An accepted decision moves into the programme or ADR, and this file is deleted with the programme.
The [advisor packets](./g4-stage-6b-advisor-packets.md) are technical input. They are not
authorization.

Classification used throughout:

- **Mandatory**: an existing acceptance obligation.
- **Correction**: a necessary architectural correction, where landed code contradicts a contract.
- **Evidence-driven**: adopt only if measurement shows a need.
- **Optional**: future optimization, outside 6b closure.

Items marked **provisional** depend on an open decision in [§7](#7-decision-register).

## 1. Principal findings

1. **Stage 6a proved isolated CPU and contract integration. The product has not yet been
   qualified.** No production canvas has been booted on WebGPU or WebGL2 (I2). Live-pixel
   acceptance (F12), measured device capacity and scheduling (U9, U11), Hall-scale comparisons
   (H5, D10) and independent audit (H8) are all open. 6a deferred each of them by name, so none is
   silently lost. All are mandatory.
2. **The commission's exit witness cannot pass today.** The witness is a curved glass lens that
   is moved, removed, roughened and resized. Any `surface.kind === 'dielectric'` material
   withholds the whole scene (`ordinary-partition-unqualified`). The cause is D1, not G4. A
   straight query that crosses a dielectric returns `refracted-path-required`, and D1's estimators
   handle that result three different ways:
   - G1 Area correction fills T = 1, so the glass counts as **open**.
   - Shadow rows keep a zero sample in the mean, so the glass counts as **occluding**.
   - Exchange classifies the sample as `UNCERTAIN` and drops it, so the energy is **lost**.

   The ADR partition already assigns `L S⁺ D` through solids to G4. What remains open is how D1
   should own the complement.
3. **Caustics disappear during navigation.** Only settled G3 view tiles consume the retained
   field: `transport/host.ts` owns a pixel when it hits a G4 receiver. No raster world-surface
   caustic term exists in the D1 display banks. This contradicts the commission ("navigation
   consumes retained world light; preserve deposits across camera moves") and the ADR row
   "Raster world surface". It is a correction.
4. **G4 holds a private full allowance.** `caustic-producer.ts` does two things here:
   - It creates its own 128 MiB `createOwnershipLedger`.
   - It creates its own `createOpticalCapacity({cpu: 128 MiB})` for the coupled solve.

   Both contradict `optics/capacity.ts` ("no family may hold either full allowance") and ADR §7
   ("Never reserve either full allowance for G4"). Settled D1 in the Grand Hall already holds
   122.3 MiB of the 128 MiB ([I2](./i2-qualification.md)). This is a correction, and it creates an
   owner decision: G4 plus the Grand Hall cannot both fit unchanged.
5. **Receiver resolution was qualified at a different scale from the one production runs at.**
   - **Qualified (U2 at 2b and 5c):** 6.25 mm cells against 2–4 cm σ features.
   - **Production:** uniform 0.125 m leaves, coarsened to 0.25 m in the Hall. The bandwidth
     defaults to √(cell area), so smoothing tracks cell size.
   - **Not wired:** the adaptive receivers (B1, B2, B6, B7, B8) were built at 2b, but production
     does not use them.
   - **The selection guard measures disagreement, not accuracy.** It compares Neumann with
     identity, one estimator against another. It measures neither against ground truth.

   The Cabinet's flux agrees with the analytic value (z +0.30). That is a total-energy result, and
   it does not establish the spatial gate (peak ≤5%, FWHM/L1 ≤8%) at production scale.
6. **Scheduling falls short of ADR §7.2, which says to yield during refinement and solve.** Hall
   phases that run with no yield:
   - receiver build: 561 ms
   - reconstruction, including CG: 864 ms
   - RHS assembly: 1,301 ms (it polls `isLive` but never yields)

   Caustic and G3 jobs share the purpose `settled` (rank 5) in a single non-preemptive slot, so a
   4–8 s G4 update can delay resting G3 tiles. The producer also waits for D1 by polling
   `d1.busy()` in a yield loop.
7. **D1 transitions throw away valid caustic work.**
   1. Camera rest triggers `producer.viewChanged`.
   2. That replans the fine pages and calls `bounce.forget()`.
   3. D1 becomes unsettled.
   4. The controller fails closed and recomputes the whole caustic (4–8 s).

   None of the caustic's world dependencies changed. A camera move therefore causes G4 world
   sampling, which contradicts the ADR §7 camera row. A gain-only edit also retraces everything
   (the A8 deviation).
8. **Per-frame work scales with field size, not with change.** Every frame:
   - `publish()` rebuilds `buildCausticPublication`, which includes a Q provider, a
     `JSON.stringify` of the reflectance, responses and bindings, and a hash.
   - The controller and the Stage recompute `transportShading`.

   In addition, every G3 tile job carries the whole caustic field and mesh from worker to main and
   back to the worker, where it is rebuilt per job.
9. **Register text to reconcile.** The 6a record still says `closure()` "returns null during any
   job". The review commit `1d86961fa` changed this: closure stays live during a restorable coupled
   caustic job, and still returns null during an ordinary D1 re-solve. This brief records the
   correction. The register row is updated at 6b closure.

## 2. Reconciled scope and outstanding obligations

| Obligation | Source | State at `d66f4e0a3` | 6b class |
| --- | --- | --- | --- |
| Live Stage and detached Preview on WebGPU and forced WebGL2, live-pixel acceptance | I2, F12, W7 | CPU and contract only; canvases not booted | Mandatory |
| Device capacity: simultaneous ceilings, reduced-device rollbacks | U9, Integration gate, ADR §7 | Modeled ledger only; private allowance (finding 4) | Mandatory + correction |
| Scheduling, cancellation latency, interference with D1/G3 | U11, ADR §7.2 | Synchronous phases; shared rank (finding 6) | Mandatory + correction |
| Gain-only rescale of retained channels | A8 deviation, ADR §7 | Full retrace | Mandatory |
| Dielectric casters and the D1 refractive partition | Commission exit witness, W1, W4, W7 | Scene-wide withholding | Mandatory (owner disposition O1) |
| Navigation-time world term | Commission, ADR "From histories to pixels" | Absent (finding 3) | Correction |
| Studio/no-D1 explicit route | ADR §5 "no retained solution", W7 "no D1" | Coverage gap | Mandatory |
| Remaining W8 journeys: IOR, absorption, weather, remote blocker, alpha arrival, Save, Escape, scrub, constrained budget, eviction, cold replay | W8 | Not exercised (several blocked on dielectric) | Mandatory |
| Genuine two-source illumination | W8 | Lifecycle covers sun + moon; spatial accuracy of the superposition not measured | Mandatory |
| Live invalidation during unsettled D1 transitions | Integration gate, ADR §7.1, 7.4 | Fails closed (correct), but discards valid work (finding 7) | Correction |
| Spatial accuracy at production budget, separated from variance | W2, H3, Spatial gate | Mean-field qualified at 6.25 mm only (finding 5) | Mandatory |
| Per-update confidence calibration | H1–H3, 6a Note 2 | 24-update SD/SE 0.84, t₇ tails | Mandatory (verify) |
| Final adoption and presentation costs | D10, H5, Adoption gate | Modeled transfer; no presentation cost | Mandatory |
| Independence of design, selection, estimation and audit | H8 | Not started | Mandatory |
| No isolated laboratory renderer | I4 | 6a evidence runner is CPU-only | Mandatory |
| Reproducible fixtures promoted to witnesses | I6 | Partial | Mandatory |
| Grand Hall caustic witness | I2 handoff ("G4 adds the caustic witness"), W8 | Hall exists without a caster | Mandatory |
| U1, U3, U4 visible policies | Remaining decisions | Implementation complete, owner acceptance pending | Owner (O4) |
| Per-frame publication and shading cost | Finding 8 | Present | Correction (cost proportional to change) |
| Conditional modes: Sinkhorn 1-hop, splitting K=1, U6, D4 assemblies off | 6a registry | Conditional | Evidence-driven; keep conditional unless 6b evidence decides |
| Experimental modes: Owen RQMC, learned guides | 6a registry, 5c | Experimental | Optional; outside 6b closure |

Nothing in the register is reclassified downward. A capability can be reduced (for example,
withholding G4 in the Grand Hall) only through an owner decision in §7.4.

## 3. Architectural assessment

### 3.1 What holds

- **One owner per path.** The language cut, tagged references and additive linear channels
  (`ordinary`, `retainedQ`, `explicitU`, `combined`; max error 4.44e−16) are sound.
- **Lifecycle tokens.** Stale-install rejection, ABA, crash restart and `wrongEpochFrames: 0` hold
  in the CPU integration.
- **Fail-closed D1 coupling.** Since `1d86961fa`, an unsettled D1 clears G4 immediately, and a
  coupled caustic job keeps `closure()` live.
- **Mode registry.** `g4-caustic-modes/1` makes each mode's disposition explicit and testable.

### 3.2 Corrections, ordered by consequence

| # | Contract | Landed behaviour | Correction direction |
| --- | --- | --- | --- |
| C1 | Commission lens witness; ADR §5 S includes solid transmission | Whole-scene dielectric withholding; D1 open, occluding or lossy by estimator | One definite ownership rule for refracted crossings in every D1 estimator, then dielectric casters (provisional, Packet A + O1) |
| C2 | Navigation consumes retained world light | Caustic only in settled G3 tiles | Raster world-surface term: Q times local response, added once through the existing D1 display/material bank |
| C3 | Shared per-Canvas ledger; never a full allowance | Private 128 MiB ledger and capacity | Reserve through the shared ledger with a phase timeline; degradation ladder under pressure (Packet C + O2) |
| C4 | Yield in every phase; 32–256 operations per slice | Synchronous receivers, CG and RHS; polling wait on D1 | Sliced CG and assembly; awaitable D1 settle; G3-at-rest ahead of G4 background, with ageing |
| C5 | Camera motion consumes, never resamples; DependencyProof reuse | D1 page replan forces a full G4 recompute | Key the caustic result on its true dependencies (epoch, D1 operator/patch set, source key, shading key), not on display pages |
| C6 | Gain only reuses raw channels | Full retrace | Retain per-source raw or RHS channels within admitted capacity; replay when evicted |
| C7 | Renderers receive transfer buffers, never live engine arrays; cost proportional to change | Per-frame rebuild, hash and round trip | Worker-resident generation referenced by id; memoize by (roots revision, D1 serial) |

### 3.3 Interactions to respect

- **C1 changes D1.** Every previously qualified D1 gate (D1/D2 RMS, LF5 sealed, P7) must be re-run
  on dielectric-free and dielectric scenes. A dielectric-free scene must show zero change.
- **C3 and C6 compete for the same bytes.** The retention decision for A8 cannot be made before
  the shared admission policy exists.
- **C2 changes what a caustic error looks like.** It makes the spatial error from finding 5
  visible during navigation, at raster resolution and without the masking of G3 tiles. That moves
  the spatial-gate measurement (WS6) ahead of visual acceptance.
- **C4 cuts latency but not throughput.** The 7.9 s Hall update remains. Responsiveness is judged
  on input and frame metrics (§4.3), not on total update time.

## 4. Qualification methodology

### 4.1 Three proofs and four evidence classes

The programme requires three distinct proofs:

1. the language cut
2. the estimator against an independent reference
3. the production pipeline

6b adds the rule that **each piece of evidence states its class**. One class never stands in for
another.

| Class | Runs on | Can establish | Cannot establish |
| --- | --- | --- | --- |
| K · CPU contract | Node/Vitest, fixed seeds | Laws, ownership, lifecycle ordering, determinism, refusal | Device memory, frame time, pixels, backend behaviour |
| S · CPU statistical | Node, independent replicate streams and a separate reference implementation | Expectation, bias, variance, discretization, confidence calibration | Anything on a device |
| P · Production pipeline | Booted Stage and detached Preview in a browser, production bindings (I4) | Pixel ownership, wrong-epoch frames, composite, per-term linear and graded images | Statistical accuracy, beyond what S provides for the same fixture |
| D · Device | Named physical hardware, both backends, Hall-scale scenes | Memory high-water, scheduling, interaction latency, rollbacks | Correctness without K, S or P |

Three further separations:

- **Total energy is not spatial accuracy.** Report flux (z against analytic) and spatial metrics
  (peak, FWHM, area-weighted L1, centroid, dark maxima) as separate rows. Neither implies the
  other.
- **Sampling efficiency is not end-to-end performance.** Variance per root and the D10 work
  ledger stay in S. Adoption needs D-class wall time, memory, transfer and presentation under the
  Adoption gate's paired protocol.
- **Throughput is not responsiveness.** Update duration is reported, but acceptance favours the
  interaction metrics in §4.3.

### 4.2 Evidence matrix

Proposed. Scene names refer to existing fixtures where they exist. "New" marks a fixture 6b must
author.

| Gate / row | Class | Scenes | Design and statistics | Current state | 6b exit |
| --- | --- | --- | --- | --- | --- |
| Conservation, validity | K, S | Cabinet, three-room Hall, dielectric slab (new), no-D1 studio (new) | Exact ledgers; FP64 reference | Passes (non-dielectric) | Passes, including dielectric and no-D1 |
| Transport ±1% | S | Analytic mirror, lens and slab controls | ≥8 randomizations; reference half-width ≤ tol/3 | Cabinet z +0.30 | All casters, including glass |
| Spatial resolution | S, then P | Lens focus on a floor (new, production scale); 2–4 cm σ controls on production receivers | Multi-scale ladder that separates variance, reconstruction bias and discretization (Packet B) | Mean field at 6.25 mm only | Gate at production budget, or an owner disposition |
| Broad transmission SE | S | Frosted pane over a room (commission) | Relative SE at lit footprints and patches | Not run (dielectric) | ≤3% / ≤1% |
| Direction, spectral, path classes | S, P | Stage 4 fixtures on production bindings | Per-class linear normalized RMS, sentinels | CPU only | Linear and graded on Stage |
| Diffuse field (regression) | S | D1 qualification scenes ± dielectric | D1/D2 RMS, LF5 sealed, P7 | Qualified before C1 | Unchanged where dielectric-free; gates met with dielectric |
| Integration | K, P, D | Cabinet, Hall, Grand Hall | Stale installs, leases, motion solves, wrong-epoch first draw (frame probe) | K passes | P and D pass on both backends |
| Capacity (U9) | D | Grand Hall + caustic witness | Measured phase timeline; ledger vs device; rollbacks | Modeled, private | Shared admission; measured |
| Scheduling (U11) | D | Hall during orbit and gesture | §4.3 metrics, paired against a G4-off control | Unmeasured | Within §4.3 targets |
| Adoption (D10, H5) | D | Cabinet, Hall | ≥8 AB/BA pairs per consequential edit; paired 95% savings | Modeled | Measured |
| Lifecycle (W8) | K, P | All W8 journeys, including dielectric and no-D1 | Scripted journeys on production Stage | 12 steps CPU | All journeys, including the remaining ones |
| Independence (H8) | process | All | Separate design, selection, estimation and audit authors | — | Audit report |

### 4.3 Responsiveness metrics

These come first, because creative interaction is the product. They are measured on the Stage,
paired against the same journey with G4 disabled:

- input-to-frame latency and frame-time p95 during background G4 work
- longest unsplittable G4 unit (ms) and cancellation latency p95 (cancel request to released
  scratch)
- caustic visible continuously during orbit (C2), with zero motion-triggered world sampling
- time to first valid caustic after an edit, and to settle; G3 tile settle delay with and without
  G4
- memory high-water and its rollback when admission refuses

Provisional targets are in [§7.2](#72-provisional-recommendations). Final thresholds need owner
agreement (O6), because they trade update time against interaction.

### 4.4 Statistical protocol additions

- Use the programme protocol unchanged: ≥8 randomizations, Student-t or paired bootstrap, and an
  inconclusive result is never a pass.
- 6a found SD/SE 0.84 over 24 updates. Calibration must be re-measured on each new production
  configuration (dielectric, adaptive receivers, coarsened Hall), not carried over.
- Ground truth for spatial metrics comes from an independent reference: a separate
  implementation, or a converged higher-budget run at finer leaves with independent seeds.
  Production's own estimator pair never supplies it (Packet B).

## 5. Workstreams

| WS | Content | Class | Depends on | Effort | Agent tier |
| --- | --- | --- | --- | --- | --- |
| WS0 | **Production qualification runner and telemetry.** Boots Stage and detached Preview through production bindings, on forced WebGL2 and on WebGPU. Adds a wrong-epoch frame probe, per-term linear readback, measured phase timeline from the ledgers, scheduling event log and device runbook. Also: register reconciliation (finding 9). | Mandatory (enabling) | — | M | Strong implementer |
| WS1 | **Dielectric partition.** One D1 ownership rule for refracted crossings across G1 Area, shadow rows, exchange and retention. Lift whole-scene withholding to per-caster admission. Raster shadow consistency. Mixed metal and glass, rough or frosted solids, thin sheets. W1/W4 dielectric controls and the lens witness. | Mandatory + correction | Packet A, O1, WS0 | XL | Frontier design and review; strong implementer |
| WS2 | **Navigation world term.** Caustic Q times local response once in the D1 display/material bank. No double count with G3 tiles (owned pixels replace). Valid during motion; withdrawn on the first affected draw. | Correction | WS3 | L | Frontier design; strong implementer |
| WS3 | **Resident generation and publication.** Keep the caustic generation worker-resident and refer to it by id. Memoize publication and shading by (roots revision, D1 serial). Stop the per-tile field round trip. | Correction | WS0 (measurement) | M | Strong implementer |
| WS4 | **Lifecycle and reuse.** (a) DependencyProof keying across D1 transitions; studio/no-D1 explicit route; remaining non-dielectric W8 journeys. (b) A8 gain-only rescale with a provisional retention policy. | Mandatory + correction | (a) WS0; (b) WS5 | L | Strong implementer; frontier review of the proofs |
| WS5 | **Shared capacity and scheduling.** Reserve through the per-Canvas ledger with a phase timeline. Degradation ladder (roots, replicates, leaves, retention). Sliced receivers, CG and RHS. Awaitable D1 settle. Coordinator ordering and ageing. | Correction + mandatory (U9, U11) | Packet C, O2, WS0 | L | Frontier policy; strong implementer |
| WS6 | **Production-scale spatial qualification.** First measure current production error against independent ground truth (multi-scale). Then wire adaptive receivers (B1–B8), or show that uniform leaves meet the gate. Re-measure confidence calibration. | Mandatory | Packet B; measurement only needs WS0 | L | Frontier statistics; strong implementer |
| WS7 | **Device and Hall qualification, final acceptance.** Live Stage and Preview on both backends. Grand Hall with a mirror and lens witness. U9, U11, D10, H5. Visual acceptance against the approved target. H8 audit, I6 promotion, reconciled register, unresolved-limit record. | Mandatory | All | L | Strong implementer; independent auditor |

### 5.1 Sequencing

```text
Wave 1 (no consultation needed)   WS0 ─┬─ WS3 ── WS2
                                       ├─ WS4a
                                       └─ WS6-measure
Wave 2 (after Packet C, O2)       WS5 ── WS4b
Wave 3 (after Packet A/B, O1)     WS1        WS6-correct
Wave 4                            WS7 (device, Hall, audit, closure)
```

- Run the WS6 measurement in Wave 1. It decides whether the spatial work is a wiring task or a
  redesign before anyone commits to either.
- WS1 can start its D1-only half (ownership semantics, dielectric-free regression) once Packet A
  and O1 return, before G4 caster admission.
- **File conflicts.** WS4b, WS5 and WS6-correct all edit `caustic-producer.ts`, so they are
  serialized (WS5 → WS4b → WS6-correct). WS2 and WS3 share the publication and stage files and
  run in sequence. WS1 touches `diffuse/` estimators that no other workstream edits.

## 6. Infrastructure leverage, risks and alternatives

### 6.1 Infrastructure worth building

| Investment | Serves | Justification |
| --- | --- | --- |
| Dependency-keyed product reuse (a `DependencyProof` check on product keys) | WS4, WS2, later D1/G3 | Avoids 4–8 s recomputes on camera rest and gain edits. The ADR already specifies the proof. |
| Worker-resident generation handles | WS3, WS2, later G3 | Removes per-tile megabyte transfers and per-frame hashing. One owner of field bytes. |
| Cooperative sparse linear algebra (sliced CG and assembly on `runCooperativeBatches`) | WS5, D1 | Same latency defect in D1 re-solves. Reuses the existing cooperative primitive. |
| Measured phase-timeline telemetry from the existing ledgers | WS5, WS7, I2 | Replaces the modeled transfer and JSON-size estimates. Needed for U9 on every device. |
| Production Stage qualification runner | WS0, WS7, I4, F12, L1 | One path from production bindings to evidence. L1 reuses it. |

Not recommended in 6b:

- a new preemptive scheduler or a general scheduling framework (ordering plus slicing first)
- a GPU port of forward transport (speculative; no measured need)
- a new mandatory external CI lane (contrary to the gates protocol)
- advancing Owen RQMC or learned guides (confirmed regression or experimental)

### 6.2 Risks

| Risk | Consequence | Mitigation |
| --- | --- | --- |
| C1 regresses qualified D1 evidence | Reopens D1 gates | Prove that dielectric-free scenes are unchanged; re-run D1 gates |
| Grand Hall cannot admit G4 within the shared ceiling | Capability reduction | Degradation ladder; owner decision O2 before WS7 |
| The spatial gate fails at production budget | Adaptive receivers exceed capacity or time | WS6 measures first; owner disposition O3 on resolution claims |
| Only one device (Apple M2) is available | U9 rollbacks unproven on reduced devices | O5: acquire devices or record the limit explicitly |
| Headless WebGPU is unavailable in CI | P/D evidence stays manual | Device runbook with pinned commands; no new CI lane |
| Scope breadth | Multi-PR stage with producer conflicts | Serialized producer edits; waves |
| Advisor answers conflict with contracts | Confusion | Adjudicated against ADR and register; contracts win unless the owner changes them |

### 6.3 Alternatives considered

- **Close G4 without dielectrics.** This contradicts the commission's exit witness and the "frosted
  pane" claim. Admissible only as an explicit owner capability reduction (O1). Not recommended.
- **Keep caustics G3-only and drop the navigation term.** This contradicts the commission and the
  ADR. Not recommended.
- **Raise the 128 MiB ceiling for G4.** This is a gate change, so it is the owner's call (O2). The
  alternatives are a shared reservation with degradation, or a labelled withholding in the Grand
  Hall.
- **Retain store moments for A8 instead of RHS vectors.** Both are linear in gain. RHS vectors
  are smaller and skip reconstruction. Moments also serve re-reconstruction (WS6). Decide by
  measured bytes (provisional).

## 7. Decision register

### 7.1 Established by contracts or evidence

| Decision | Authority |
| --- | --- |
| One owner per path; S includes rough or smooth solid transmission and TIR; diffuse-first histories stay ordinary | ADR §5 |
| Navigation consumes retained world light through a raster world-surface term | Commission; ADR "From histories to pixels" |
| G4 reserves through the shared ledger and never holds a full allowance | ADR §7; `optics/capacity.ts` |
| Gain only reuses raw channels with `g'/baseGain`; camera motion consumes without resampling | ADR §7 change classes |
| With no retained solution, supported diffuse terms take the explicit route | ADR §5 |
| Neumann is selected; Sinkhorn 1-hop is the comparator; IID is the sampling law; Owen RQMC is experimental | U2 (2b, 5c), 5c, 6a registry |
| WebGPU is the primary backend; a WebGL2 advanced producer may be withheld with safe fallback | Constructive Optics README |
| Inconclusive is never a pass; no gate weakening; no new mandatory external CI lane | Programme gates protocol |
| The conventional producer can close Hall when an accelerator loses | Dispatch graph, I2 row |

### 7.2 Provisional recommendations

| ID | Recommendation | Rationale |
| --- | --- | --- |
| R1 | Run Wave 1 (WS0, WS3, WS4a, WS6-measure) now | Needs no consultation. Unblocks every later measurement. |
| R2 | Key the caustic result on (epoch, D1 operator/patch-set key, source key, shading key). Keep the last valid result through a D1 display-page replan | ADR camera row; finding 7 |
| R3 | Order a resting G3 view tile ahead of G4 background work; age waiting G4 jobs; yield every 32–256 operations or ≤8 ms in every G4 phase | ADR §7.2; interaction priority |
| R4 | Provisional §4.3 targets: frame p95 with G4 within 10% of the G4-off control; cancellation p95 ≤50 ms; longest unit ≤16 ms; zero caustic gaps during orbit | Starting points for O6 |
| R5 | Navigation term enters through the existing D1 display bank as a separate irradiance channel, multiplied once by local response | Reuses LF/D1 bindings; one composition point |
| R6 | A8 retains per-source RHS vectors first, falling back to replay when not admitted | Linear; smallest; avoids reconstruction |
| R7 | Ground the D1 dielectric rule in ownership, not uncertainty: a crossing sample is a definite "G4-owned zero" in every D1 estimator | Removes the open/occluding/lossy inconsistency. Final form depends on Packet A. |
| R8 | Grand Hall caustic witness: one mirror and one lens in the glazed clerestory hall at T1-supported geometry | I2 handoff; commission |

### 7.3 Pending advisor consultation

| Decision | Packet |
| --- | --- |
| D1 treatment of diffuse-emitted light through glass (`L Q S Q`): labelled incumbent approximation or G4-carried | A |
| Rough and frosted solid threshold and the ownership boundary between G4 and D1 straight attenuation | A |
| Raster direct shadow of glass: consistency with the partition | A |
| Ground-truth construction and error decomposition for production-scale receivers | B |
| Whether uniform leaves can meet the spatial gate; adaptive refinement criteria at production budget | B |
| A replacement for the estimator-disagreement selection guard | B |
| Per-update confidence calibration with 8 replicates | B |
| Admission and degradation policy within the shared ceiling; phase-timeline admission | C |
| Measuring actual device memory in a browser, and what counts as qualification | C |
| Ordering and ageing among input, G3 rest, D1 and G4 in one slot | C |

### 7.4 Owner adjudication

| ID | Question | Recommendation |
| --- | --- | --- |
| O1 | Are dielectric casters mandatory for G4 closure? | Yes. The exit witness is a lens. Any reduction needs an explicit disposition. |
| O2 | Grand Hall capacity: shared reservation with degradation, labelled G4 withholding in the Grand Hall, or a ceiling change | Shared reservation with degradation first; decide after the WS5 measurement |
| O3 | If the spatial gate cannot be met at production budget, accept a coarser receiver claim, or require adaptive receivers at extra cost | Defer until WS6 measurement |
| O4 | Accept the U1, U3 and U4 dispositions (4c contact sheets) | Needed before live visual acceptance |
| O5 | Device coverage beyond the Apple M2 for reduced-device rollbacks | Acquire at least one lower-tier device, or record the limit as unresolved |
| O6 | Responsiveness targets (R4) and the approved live visual target for caustics on Stage | Needed for WS7 acceptance |

## 8. Provisional execution strategy

- **Dispatch units.** One PR per workstream (WS4 splits into a and b; WS6 into measure and correct).
  Each PR carries its own falsifiers and evidence under `docs/qa/g4-stage-6b/`, and updates the
  register rows it moves.
- **Difficulty.** WS1 is the hardest: a cross-system correctness argument that touches qualified D1
  estimators. WS5 and WS6 are next: policy and statistics under measurement. WS0, WS3 and WS4a are
  well-specified engineering.
- **Frontier reasoning** is needed for the WS1 partition design and proof, the WS6 statistical
  design, the WS5 admission policy, and the WS2 composition design. Strong implementation agents
  can take WS0, WS3, WS4 and the implementation halves once designs are fixed.
- **Independent review.**
  - Each PR gets a reviewer who did not author it. Findings are reported in full, ranked.
  - WS1 and WS6 also get a separate correctness reviewer who checks the derivation against the ADR.
  - H8 requires that the final audit author did not design or select any estimator under audit.
- **Final acceptance conditions for 6b.** Every row in §2 is either:
  - passed with K, S, P or D evidence of the stated class, or
  - dispositioned by the owner and recorded as an unresolved limit.

  In addition:
  - Every gate in the programme is met, or reported inconclusive with its cause. Nothing is
    reported as passed when it is inconclusive.
  - The register is reconciled.
  - Device evidence names its hardware.
  - The owner accepts the live visual result.
