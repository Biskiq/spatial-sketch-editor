# G4 · Stage 6b advisor adjudication

**All three packets are answered and adjudicated.** This file records how the
[advisor](./g4-stage-6b-advisor-packets.md) answers were checked against the repository and the
canonical contracts:

- the [decision record](./g4-architecture.md) (ADR)
- the [programme gates](./g4-programme.md#qualification-contract)
- the [product policy](./g4-stage-6b.md#1-product-policy-for-stage-6b)

Answers are technical input. Where an answer conflicts with an established decision, the decision
stands. The advisors' numerical results come from their own simulations, and none of them is
evidence. Each one is reproduced by a named witness before it is relied on. The
[brief](./g4-stage-6b.md) carries the outcome. This file keeps the reasoning, and it is deleted
with the programme.

Items marked **C-coupled** in A and B are closed in
[Packet C interactions](#interactions-between-the-packets).

## Packet A · Refractive ownership

### Repository facts the adjudication relies on

| Fact | Source |
| --- | --- |
| The ADR classifies **every admitted solid crossing** as S, "even a matched-index admitted solid crossing (V1 cannot certify a straight segment through it)" | ADR §5, letter table |
| Diffuse-first histories, including `L Q S Q E`, stay ordinary: D1 owns them, "subject to the incumbent's own approximations" | ADR §5 |
| T, a straight-through thin sheet, is removed for classification and keeps attenuation, so G4 already crosses sheets without becoming a caustic. This is the advisor's `has_S` rule. | ADR §5 |
| D1 already applies admitted **sheet** transmission once in H₀ and in sky display. Exchange through a sheet is broken, and the ADR permits clearing the break only if the exchange and traversal predicates switch together. | `diffuse/sources.ts`, `diffuse/display.ts`, `diffuse/exchange.ts`; ADR §5 |
| G4 already emits from rectangle area lights | `g4/forward-source-admission.ts`, `caustic-producer.ts` |
| G4 has a validated `ForwardSkyField` contract (uniform and lat-long grid), but the producer does not wire sky and labels it `untransported-sky` | `g4/forward-source-admission.ts`; `caustic-producer.ts` |
| Optical-solid admission requires known interior and exterior media, and diagnoses unresolved nested boundaries | Commission, `optical-solid/v1` |
| The commission claims "a frosted pane lighting a room" | Programme narrative |

### Dispositions

| # | Advisor recommendation | Disposition | Reason |
| --- | --- | --- | --- |
| A1 | Replace `uncertain` with a definite, retained, caster-revision-tagged G4-owned zero in G1, H₀ shadow rows and the raster shadow map | **Adopted** | Matches R7 and the ADR partition. The advisor's "atomic with G4 area emission" condition already holds, because G4 emits rectangles. Rule: the zero applies per source family only where G4 transports that family. A family G4 does not transport carries a labelled gap, never T = 1. |
| A2 | Zero samples stay in the Monte Carlo denominator; never renormalize rows | **Adopted** | This is the existing shadow-row convention. It becomes an invariant for every estimator. |
| A3 | Approach 1 alone for diffuse exchange | **Rejected** | `L Q S⁺ Q` is D1's ordinary class (ADR §5), so dropping it loses energy D1 owns. Clear n = 1.5 glass passes about 85% of diffuse light, so a black absorber visibly darkens what lies under a lens or glass table. |
| A4 | Guarded straight-chord transmission (entry and exit Fresnel, Beer–Lambert, exit-face TIR, continuous traversal through opaque cores) in D1 exchange and display gather only, terminating only on diffuse patches | **Adopted provisionally** | This is D1's own approximation of its own class, so it is ADR-consistent. It needs a new V1 chord query through admitted solids. Two consequences: D1 exchange now depends on glass optical parameters (IOR and absorption edits invalidate the affected F rows), and the advisor's error figures must be reproduced by W5a and W5b before adoption is final. |
| A5 | `T_eq`: admit flat solid glazing as straight-through to D1 | **Rejected** | It contradicts ADR §5, which makes every admitted solid crossing S. Architectural glazing uses the existing **designated thin-sheet recipe** (T), which D1 already transmits in H₀ and sky. Flat solid slabs, such as glass tables, stay S: G4 owns their direct light, and A4 carries their diffuse light. |
| A6 | Approach 4 (G4 carries diffuse light through glass) and Approach 5 (subtractive correction) | **Rejected** | The advisor's reasons hold: Approach 4 couples the solves, and Approach 5 is not single-owner. |
| A7 | Sky through refractive casters (`L_sky S⁺ (Q \| U)`) closed by caster-guided sky emission in G4 | **Adopted as mandatory** | The frosted-pane commission claim, P1 and P6 require it, and the ADR makes G4 the owner. The contract exists; only production wiring is missing. A new change class follows: sky, weather and time-of-day edits invalidate the sky part of G4. The labelled D1 sky fallback is rejected, because it would give `L_sky S⁺` a second owner. **C-coupled**: cost and invalidation frequency. |
| A8 | Rough sheets with blur above patch scale become S; microfacet frosted solids stay S | **Adopted for solids; measured for sheets** | Frosted solids are S in the ADR already. For sheets, the ADR rule "use the actual nonzero scattering terms" makes a rough transmission lobe S, not T. WS1 measures straight sheet transmission at the grammar's roughness ceiling of 0.2, using the thin-sheet variant of W6a. If it fails the D1 gates, rough sheet transmission routes to G4. This is an engineering correction, not a partition change. |
| A9 | `Q_trans`: a two-sided diffuse translucent D1 patch for opal or milk glass | **Not in 6b** | It is a new D1 patch type. Opal-like finishes stay U (coupled dielectric diffuse) or are refused with a label. It is recorded as a limit if the exhibition needs it. |
| A10 | Raster: settled S casters are opaque in the shadow map, plus G4 Q | **Adopted** | Already consistent once casters are admitted. Sheet handling in the raster pass is outside 6b. |
| A11 | While a caster's job is pending, a raster-only, per-caster labelled approximate transmission (`preview-approx-transmission`), never written into D1, replaced on settle, and off in qualification | **Adopted provisionally** | Serves P6 continuity, and P4 admits labelled fallbacks. It is not stale presentation, because it is a current-epoch, labelled approximation. WS2 confirms it against the ADR §7 lifecycle. |
| A12 | Per-component invalidation through a conservative specular dependency graph | **Evidence-driven** | Efficiency, not correctness. Scene-wide recompute is correct. Per-component deposit buckets cost memory. **C-coupled**. |
| A13 | One unified G4 forward walk over metal and glass | **Adopted** | This is the existing producer; only the dielectric withholding goes. |
| A14 | Nested dielectric priority stack | **Not in 6b** | Admission diagnoses unresolved nesting, per the commission. W7b becomes a refusal witness, unless admission already resolves the declared media. |
| A15 | Read-side invariant: read B/π or the separated terms, never both | **Already established** | Register F5. Re-verified with glass in W2 and W3. |
| A16 | D1 conditioning improves when glass attenuates F | **Accepted as expectation** | Standard M-matrix monotonicity. The D1 gates with glass are the evidence. |

### Witnesses for WS1

From the advisor's set, adjusted to the dispositions:

| Witness | Content | Pass |
| --- | --- | --- |
| W1 | Glass-free regression | Numerically unchanged; D1 gates unchanged |
| W2 | Area rectangle above a lens | G1 zero plus G4 matches the tagged reference; no double count; no unretained recasts after warm-up |
| W3 | Sun and lens with move, resize, roughen and remove, plus a second static lens | Settled reference match; flux bound; camera orbit never withdraws Q |
| W4 | Thin-sheet window versus a solid slab, under sun and sky | The sheet stays on D1's sheet path; the slab is S with G4 plus chord exchange; D1 gates met |
| W5a | F/1.0 lens over a table in a 10:1 diffuse room | Chord exchange meets D1's 5% NRMS and 10% p95 locally; flux error under 1% |
| W5b | 45°–90°–45° TIR prism bridging a lit room and a sealed chamber | Sealed leakage ≤1% |
| W6a | Frosted pane under sun and overcast sky, as a solid and as a rough sheet at roughness 0.2 | Solid: G4 with sky closes the room within the D1 gates. Sheet: measured; disposition per A8. |
| W7a | Sun → sheet → mirror → lens → wall, and the reverse | Tagged reference match; one walk |
| W7b | Nested media | Refused with a diagnostic, or matched if declared media resolve |

## Packet B · Production-scale reconstruction

### Repository facts the adjudication relies on

| Fact | Source |
| --- | --- |
| The spatial gate states thresholds and "stable under refinement", requires reporting patch phase, and does not say whether it applies per update or to the settled field | Programme qualification contract |
| U2 was measured at 6.25 mm on one alignment (σ = 2 cm Neumann peak −3.04%), with no phase sweep | Programme, U2 matched disposition |
| 6a reports the Cabinet flux as a z-test against its own SE. 0.308 is one SE (relative 4.8%), so the t₇ half-width is 11.4% of the analytic value. | 6a evidence |
| The ADR already specifies adaptive 2:1 leaves. Refinement uses **fresh, independent pilots**, a noise-subtracted score `Σ A max(0, d² − Var)`, a frozen topology per measurement epoch, and "no selection on the reported samples". | ADR §4 |
| R must satisfy R ≥ 0, R1 = 1 and aᵀR = aᵀ. A symmetric graph Laplacian with nonnegative conductances satisfies all three with spatially varying diffusivity. | ADR §4 |
| Progressive receiver delivery exists (Stage 2c): raw flux accumulates across chunks, and milestones reconstruct from the full history | `g4/receiver-progressive.ts` |
| Production emission is sampled over the scene aperture | `caustic-producer.ts`, `forward-aperture` |

### Corrections to the current reading of the evidence

- **The production budget leaves the per-update footprint-flux gate inconclusive.**
  - The point estimate passes (+1.45%), but |difference| + HW₉₅ = 12.9% > 10%.
  - The pooled 24-update mean (z +0.44) supports unbiasedness, not a per-update pass.
  - 6a did not claim the gate, but the brief must not read the z-test as a pass.
- **The successive-update cell L1 of 0.29 implies a flux-weighted cell relative SE near 26%.**
  - That is about 20% single-update sampling L1, against an 8% gate.
  - It is consistent with the reported variance, and still to be confirmed by the R_L1 ratio
    diagnostic.
- **The U2 qualification is single-phase.** On the advisor's analysis, worst-phase (corner)
  alignment at h/σ ≈ 0.3 sits at or beyond the 5% peak gate. WS6 re-measures U2 over a phase sweep.

### Dispositions

| # | Advisor recommendation | Disposition | Reason |
| --- | --- | --- | --- |
| B1 | Five-term error decomposition (sampling, solver, kernel, coverage, projection), each isolated with paired operators on shared fields | **Adopted** | It separates what finding 5 conflated, and charges no systematic term twice. |
| B2 | Three-tier ground truth: analytic; independent unsmoothed fine-cell forward integrator cross-checked by a reverse estimator; Richardson triplet with GCI on asymptotic rungs only | **Adopted** | Satisfies "independent reference". The reference uses its own PRNG stream and code path (H8). |
| B3 | Ladders: scene {250, 125, 62.5, 31.25} mm, per room; lens ROI {125, 31.25, 7.81, 3.91, 1.95} mm | **Adopted** | Minimal, and it brackets the production scales. |
| B4 | Acceptance formula: \|mean − ref\| + t·√(SE²prod + SE²ref) + δ_sys,ref ≤ tol, with Welch df and only unmeasured reference systematics in δ | **Adopted** | Consistent with the programme protocol. Makes "inconclusive" mechanical. |
| B5 | Gate against the consumed continuous field, or a fixed mesh-independent display kernel; the cell average is diagnostic only | **Adopted** | Prevents the gate from moving with h. |
| B6 | A resolution envelope σ_res(h); features below it report peak, FWHM and L1 as `INCONCLUSIVE — UNDER-RESOLVED`, never pass | **Adopted** | Under P3 this is a reporting rule, not a narrowed claim. Adaptive refinement is how features get resolved. |
| B7 | Phase sweep of ≥8 sub-cell alignments | **Adopted; gate on the worst phase** | A creator's focus lands anywhere, so the honest claim covers every phase. This is a stricter reading of "stable under refinement", not a weaker one. |
| B8 | Retire the disagreement guard; per-region **Replicate-SURE** bandwidth, continuous λ, one spatially varying Neumann solve | **Adopted with modification** | λ is selected on **independent pilot replicates**, or cross-fitted, never on the replicates being reported (ADR §4 step 5). The spatially varying operator keeps the ADR's R properties. |
| B9 | Split by the replicate MISE-reduction score, ranked per added leaf including 2:1 closure, with a discovery quota and coarsen hysteresis | **Adopted as the ADR §4 pilot protocol** | Same score family as the ADR, computed on fresh pilots, not on the reported samples. |
| B10 | Adaptive 2:1 refinement to an h_min near 3.9 mm for σ = 2 cm, about 530–1,160 leaves per focus | **Adopted as the production default** | P3. WS6 measurement fixes h_min. The leaf cap of 8,192 is a §5.4 value-curve quantity, not a constant: one extended caustic arc can saturate it. **C-coupled**. |
| B11 | One 32,768-root update cannot meet the 5% lens peak gate (about 1.5–5 × 10⁵ focus hits are needed) | **Accepted as the governing constraint** | Spatial gates qualify the **settled field**: progressive accumulation (Stage 2c) on unchanged dependencies. Earlier generations are valid light, labelled `refining`, and are not gated on spatial shape. P6 accepts the longer refinement. |
| B12 | Caster-guided root allocation | **Adopted as a WS6 candidate** | Without it, settling a lens focus needs tens of millions of aperture roots. Guiding is an ADR §6 proposal with explicit PDFs. **C-coupled**: settle time. |
| B13 | Interactive common random numbers and λ smoothing (EMA or hysteresis), disabled in qualification | **Rejected** | Production would differ from the qualified estimator. Dependency-keyed reuse (R2) already leaves untouched results unseeded and unchanged. Flicker after a relevant edit is reduced by progressive refinement. |
| B14 | Keep uniform cells and narrow the resolution claim | **Rejected** | P3. |
| B15 | Calibration: M = 200 independent updates, stratified (footprint flux, lit patches, lit and peak cells), against converged truth rather than the sample mean; plus an Anderson–Darling test against t₇ | **Adopted** | M = 24 cannot detect 90% coverage. Runs in class S, per production configuration. |
| B16 | Aggregate intervals (patch, footprint, centroid, peak, FWHM, L1) come from replicate-level functionals, never from cell SEs combined in quadrature | **Adopted** | Neumann smoothing correlates cells. This also replaces 6a's "cross-domain covariance omitted". |
| B17 | R = 16 × 2,048 instead of 8 × 4,096 when cells are well populated | **Evidence-driven** | WS6 selects it per configuration. R ≥ 8 stays the minimum. |
| B18 | The six inconclusive conditions (half-width, unconverged reference, under-resolution or leaf-cap saturation, calibration failure, unisolated systematics, target mismatch) | **Adopted** | Added to the 6b statistical protocol. |

## Packet C · Shared capacity, retention and scheduling

### Repository facts the adjudication relies on

| Fact | Source |
| --- | --- |
| An accepted edit detaches incompatible world terms before the next draw and hides dependent tiles | ADR §7 lifecycle, step 1 |
| Reserve bytes before dispatch; alternate bounded photon work with D1 and resting G3, ageing waiting jobs; yield even during solve, packing and upload; one active tracing worker initially | ADR §7 lifecycle, step 2 |
| Commit only full deterministic root ranges; a visible pass binds matching RHS, response, labels and coverage atomically | ADR §7 lifecycle, step 3 |
| G3 pins one immutable field generation per tile and never mixes samples across fields; reserve a finite tile interval between field promotions | ADR §7 lifecycle, step 4 |
| Restart a crashed worker once from the accepted manifest, then fall back | ADR §7 lifecycle, step 5 |
| Camera motion consumes valid world light without launching new world sampling, exchange or view accumulation | ADR §7 change table |
| Gain-only reuse rescales source channels **and recomputes statistics, projections and RHS**. A lost channel loses exact gain reuse and triggers replay. Eviction removes only unleased reproducible detail. | ADR §7 change table |
| Every yield helper uses `setTimeout(0)`. Chromium clamps nested timers to ≥4 ms, so a yield inside an 8 ms slice budget can cost a third of the throughput. | `g4/caustic-producer.ts:277`, `g4/receiver-worker-delivery.ts:129`, `diffuse/host.ts:50` |
| The only physical M2 has 16 GB. The 8 GB M2 configuration has no physical device. | `hw.memsize` on the qualification machine |

### Dispositions

| # | Advisor recommendation | Disposition | Reason |
| --- | --- | --- | --- |
| C1 | Five efficiency changes before sizing: caustic lifetime independent of display pages, worker-resident G3 handles, epoch-gated publication with transferable buffers, retained receiver geometry and per-source RHS, optional `SharedArrayBuffer` | **Adopted, except SAB** | The first four are R2, C7 and finding 10, and are §5.4 step 2. A returned staging pool is consistent with "fresh transfer buffers, never live engine arrays", because pool buffers are never engine state. SAB needs cross-origin isolation and adds a second cancellation path, so it is added only if measured message-based cancellation misses 50 ms. |
| C2 | Verify savings with paired before/after runs, transferred bytes, main-thread timings, GC pauses, physical footprint, and asserted zero traces on camera rest and gain edits | **Adopted** | Becomes the §5.4 step 2 record |
| C3 | Separate CPU and GPU ledger caps plus a joint unified-memory cap on UMA devices | **Adopted** | On the M2, worker and Metal memory share one pool. Two independent caps would understate pressure. |
| C4 | Amplification factor α (device-observed ÷ ledger bytes, p95 over scenes and operating points) | **Adopted** | It is how ledger bytes translate into physical pressure, and it makes the "modeled" label measurable |
| C5 | A pressure knee from a 64 MiB sweep on the M2, on both backends. The knee is the first of OS pressure WARN, sustained swap, frame-time p95 > 1.10× control, or a context or worker loss. | **Adopted** | Implements §5.4 step 4. The 1.10× trigger is the §5.3 target itself. |
| C6 | Margin rule: B_max = ((1 − m)(M_safe − M_base) − Δ_GC − σ_O) / α, with m = 0.25 | **Adopted as the starting rule** | m = 0.25 is a declared engineering default, reported with its sensitivity. The rule never selects a budget that fails a §5.3 target. |
| C7 | B_min = the largest mandatory peak over the scenes × (1 + ε), with ε = 0.15 from leave-one-scene-out. B_min > B_max fails qualification and triggers compaction, never withholding. | **Adopted** | Matches P2 and the §8.5 trigger. Compaction comes first. Escalate only if compaction cannot close the gap. |
| C8 | Above B_min, admit optional increments by value per MiB, weighted across scene archetypes, down to a diminishing-returns cutoff; round to 32 MiB | **Adopted with a constraint** | Every qualification scene must meet its gates at the selected budget. Weights only order optional increments. Per-scene results are reported, so the weighted sum cannot hide a failing scene. |
| C9 | One shared pool with four residency classes: pinned structural, committed optical, reproducible caches, job scratch | **Adopted** | Implements "no family holds a private allowance" (8.1). Evictable class = the ADR's "unleased reproducible detail". |
| C10 | Whole-job timeline for deterministic jobs; a preflight hard envelope with clamping and true-up for data-dependent jobs (D1, adaptive G4) | **Adopted with labels** | Implements R9. A clamp that changes the result (packing, subdivision) is a labelled `capped` coverage, never silent. |
| C11 | Two-stage adaptive G4: the trace reserves exactly; refinement requests an increment and clamps to the base envelope if refused | **Adopted** | The clamped result carries `receiver-coarsened` and qualifies only if its gates pass |
| C12 | Atomic swap declaring both generations live; dry-run eviction before refusal; refusal names phase, domain, entry and deficit | **Adopted** | Already the ledger contract, plus dry-run eviction |
| C13 | Immutable generations, O(1) cancellation rollback, and crash restart at one lower ladder level | **Adopted** | ADR §7 steps 3 and 5. The single restart may choose a lower level; after it, the ADR's fallback holds until a changed key or explicit retry. |
| C14 | Ladder L0–L6: evict caches; suspend G3 and defer ranks 6–8; float32 working buffers and serialized peak phases; cap adaptive cells; coarse D1 plus unrefined G4; withhold | **Adopted as the starting order** | §5.4 step 5 makes the ladder the reverse of the measured value order, so this order is checked against the value curves. L4 and L5 are labelled and qualify only if their gates pass. |
| C15 | Withholding criterion: inadmissible at minimum viable caustic; solver failure **or measured L1 > 35%**; stability breach **including macOS CRITICAL pressure** | **Adopted with corrections** | Production cannot measure L1 against truth, and a browser cannot read OS pressure. The runtime criteria are observable: admission deficit; solver non-convergence or an R-property violation (negative or non-conserving field); worker loss, device loss, or frame-time breach. The L1 and OS-pressure triggers are lab diagnostics only. |
| C16 | Retained per-source RHS, sparse float32, top-K sources plus one residual bucket for the rest | **Adopted with three conditions** | (1) Scaling a per-source RHS is exact only while the reconstruction operator is frozen per source key. Topology and Replicate-SURE λ are measurement-epoch quantities (ADR §4 step 5) and do not change on a gain edit. (2) The ADR gain-only row recomputes statistics, so the retained form includes per-source replicate data, or moment summaries sufficient for every reported interval, not only the mean. That is up to R × the mean's bytes, and it enters the value curve. (3) A source folded into the residual bucket has lost its channel: its gain edit replays (ADR "lost channels"). float32 is accepted only after comparison with float64 on the gates. |
| C17 | Break-even R_c = λ·T/b, and cost-aware GreedyDual-Size eviction with decay | **Adopted as the eviction rule** | λ, τ½ and top-K come from the measured edit mix. Eager purge on invalidation is the ADR rule. |
| C18 | Slices at 8 ms soft and 16 ms watchdog, with adaptive micro-batches and an elapsed check after every batch | **Adopted** | Already R3 |
| C19 | Yield through `MessageChannel` instead of `setTimeout(0)` | **Adopted, subject to measurement** | All current helpers use `setTimeout(0)`. WS5 measures the clamp in the worker and changes all three helpers together. |
| C20 | Per-phase cursor state machines: receiver build in four sub-stages; adaptive root batches; CG sliced inside iterations by row blocks with Jacobi-family preconditioning; RHS assembly and coupled D1 solve in chunks | **Adopted** | Root batches still commit only full deterministic ranges (ADR §7 step 3). The preconditioner changes only the iteration count. |
| C21 | Suspend and resume rank-5 work in coordinator quanta, with at most one suspended heavy job | **Adopted** | A change to the coordinator, from non-preemptive selection to resumable cursors. Bounded suspended scratch keeps the ledger predictable. |
| C22 | Split rank 5 into 5a (D1 refined, first-valid G4) and 5b (G3, G4 refinement); weighted round-robin G3 : G4 = 2 : 1 after first-valid G4; defer G3 tiles while first-valid G4 is pending | **Adopted** | ADR §7 steps 2 and 4: alternation, and finite tile intervals between promotions. A tile against an outgoing field would be wrong-epoch presentation. Refines R3. |
| C23 | Ageing with floors (rank 5 never above 4; ranks 6–8 never above 5) | **Adopted** | Starvation-free without letting background work outrank interaction. T_age comes from measurement. |
| C24 | Navigation cooldown: launch no world sampling during camera input and for 150 ms after | **Adopted** | ADR camera row. The 150 ms is measured against edit-to-first-valid-light. |
| C25 | Pace uploads to 2–4 MiB per frame; avoid per-frame object churn; pre-warm pipelines | **Adopted as WS5 engineering** | Bounds main-thread work outside the slices |
| C26 | Epoch discipline: an optical-epoch change detaches the old caustic on the commit frame; a gain edit swaps atomically | **Adopted** | ADR §7 step 1. The A11 labelled transmission preview is the only interim term. |
| C27 | First generation: base receivers, 10–15% of roots, **CG tolerance relaxed to 10⁻²** | **Adopted with a condition** | Early generations must still be valid light: nonnegative and flux-conserving under the ADR §4 R properties, and labelled `refining` (R11). Fewer roots is the preferred lever. A looser solve is used only where it keeps the R properties. |
| C28 | Root doubling per idle generation, normalized by cumulative roots; refinement only after idle | **Adopted** | ADR §2 progressive normalization; Stage 2c |
| C29 | Dual-slot commit binding caustic and coupled D1 on the same frame; a 120 ms cross-fade between generations of the same epoch, never across epochs | **Adopted provisionally** | A convex blend of two valid same-epoch fields is valid light. WS2 checks it against the G3 generation pin and the atomic-binding rule (ADR §7 steps 3 and 4). |
| C30 | Tier signals: `deviceMemory` only as a downward guard; adapter limits, backend and runtime telemetry trusted; no automatic expansion from browser strings | **Adopted** | A browser cannot tell an 8 GB M2 from a 24 GB one |
| C31 | Tiers 2 and 3 through a user-visible quality setting; a probe; a circuit breaker persisted per device profile | **Not in 6b** | A quality control is a material UX addition, and the design system has not specified one. A persisted profile is derived state the product does not store. In 6b every device runs the floor policy; higher tiers are recorded as unqualified (§5.4 step 6). A sub-floor guard (Tier 0) and a session-only demotion on device loss are adopted. |
| C32 | Lab measurement: `footprint` and `vmmap` on renderer and GPU processes, `memory_pressure`, `vm_stat`, CDP tracing for GC and slices, separate leak journeys, interleaved AB/BA pairs with n ≥ 8 | **Adopted** | A local or lab harness, not CI. Satisfies P5 and the evidence labelling. |
| C33 | Simulated pressure is valid for admission, eviction, ladder transitions, withholding integrity and recovery, but not for physical ceilings | **Adopted** | Matches P5 |
| C34 | No second worker on the floor tier | **Adopted** | ADR §7 "one active tracing worker initially" |
| C35 | Eight questions settled only by measurement | **Adopted** | Folded into brief §8.4 |

### The 8 GB question

P5 names "the Apple M2 MacBook" as the floor. The only physical M2 has 16 GB, and the base
configuration of the same machine had 8 GB. A browser cannot tell them apart, so whatever budget
ships runs on both.

**Engineering default:** qualify physically on the 16 GB M2, and derive an 8 GB envelope as
**modeled + simulated pressure**. The floor budget is the smaller of the two, so an 8 GB device is
protected. The 8 GB envelope stays labelled until a physical 8 GB unit is measured. This is the
conservative and reversible choice, and the brief records it as consequential.

## Interactions between the packets

| Interaction | Closure |
| --- | --- |
| Settle time for a lens focus (B11, B12) | Progressive generations (C28) under 2 : 1 alternation (C22), with caster-guided roots. Settled refinement time is reported with no threshold (P6). |
| Progressive history and pilot replicates (B8, B11) | Forward moments are a reproducible cache while refining and demote once settled (C17). Pilot replicates are job scratch. |
| Adaptive leaves beyond 8,192 (B10) | The leaves the gates need enter B_min (C7). Extra leaves are an optional increment (C8). The clamp is labelled (C11). |
| Per-source statistics for gain reuse (B16, C16) | Retained replicate data per source enters the value curve. Without it, a gain edit reselects nothing but recomputes intervals by replay. |
| Per-component deposit buckets (A12) | An optional reproducible cache, ranked by value per MiB |
| Sky as a G4 source (A7) | Sky is one more source key. Sky gain is gain-only. Sky shape, time of day or weather retrace the sky source only. |
| Glass parameters reach D1 exchange (A4) | Already in the ADR broad-invalidation row (IOR, Beer). WS1 adds the affected F rows to the D1 change-class map. |
