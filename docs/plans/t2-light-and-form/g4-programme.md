# G4 · Caustic transport programme

**Status:** planning, at the acceptance gate. No production code is started, merged or enqueued by
this document. The draft PR stays draft until the owner accepts this plan.

**Supersedes in part:** [`g4-caustics.md`](./g4-caustics.md) where this plan or
[`g4-adjudications.md`](./g4-adjudications.md) says so. The brief's measured experiments and contract
inventory remain valid inputs.

**Scope:** the expanded G4 commission. Caustics from actual editable geometry, integrated into the
retained diffuse solve, the directional optics and the production presentation path, with reusable
infrastructure for adaptive resolution, conservative reconstruction, spectral transport, directional
receivers, sampling and statistical qualification.

---

## 1. Commissioned outcome

A creator moves a real glass object under a real source. The world shows the focused light on the
receivers it actually reaches, in a mirror or through the glass, and in the diffuse bounce it casts.
Edits move the caustic, change its colour when the glass disperses, broaden it when the glass
roughens, and remove the old product before the new one is shown. No budget, radius or resolution is
authored.

Three sentences bound the engineering:

1. **Physical partition.** The forward estimator produces the source-prefix class that G3 excludes,
   and only that class. It never reclassifies a diffuse lobe as specular to make sampling easier.
2. **One owner.** Every light path has exactly one producer. A retained solution, a camera suffix and
   a directional receiver each own a named subset, and the subset is proved by tests, not asserted.
3. **Bounded honesty.** Approximations stay bounded, labelled and measured. Unsupported receiver
   models and unsupported suffixes are excluded from the claim, not hidden.

---

## 2. Settled decisions

These carry forward from the brief and the reconciliation. Each has a consequence of error recorded
in the brief or the adjudications.

| ID | Decision | Basis |
| --- | --- | --- |
| D1 | Caustic class is `L S⁺ D X* E` in light-to-eye order: at least one designated specular event before the first diffuse event. Classification is by physical lobe, anchored at the source. | [`directional-optics.md`](./directional-optics.md#g4--caustic-flux-on-actual-receivers), code `causticPrefix` |
| D2 | Deposit **incident power** at the first eligible diffuse opportunity, before outgoing-lobe selection. The scored history ends there; the specular lobe continues as a separate history with its own proposal and weight. | Adjudications §1–2; D1 `B/π` closure and `ρ` |
| D3 | Photon throughput is power transport: dielectric importance mode, no `η²`, no radiance `etaScale`. | [`dielectric.ts`](../../../packages/project-model/src/materials/dielectric.ts) |
| D4 | One receiver lattice: D1 chart cells, area means, 2:1 adaptive refinement. Patches stay D1's 0.5 m exchange lattice. | Brief; §3.2 |
| D5 | D1's solve splits into existing `B₀` plus caustic `B_c`; the local closure returns `B₀/π + (ρ E_c + B_c − b_c)/π`, which reduces to `B₀/π + (ρ/π)(E_c + F B_c)` for patch-constant `ρ`. It never adds `B_c` twice. `B₀` stays byte-identical. | Brief, adjudications §4, counterexample 6 |
| D6 | Conservative reconstruction: finite-volume flux accumulation plus a deferred, doubly stochastic publish. Pointwise clipped KDE is not a production estimator. | Adjudications §7 |
| D7 | Normalise by **cumulative root emissions**; deposits carry gain-free power per root. Empty batches are safe. | Adjudications §8 |
| D8 | Source channels are gain-free; a gain edit rescales `g'/g`, never a recomputed selection probability. | Adjudications §10 |
| D9 | Spectrum accumulates signed continuous dual weights with a fourth radiometric channel; project once after accumulation; no per-photon clamp. | Adjudications §5–6 |
| D10 | Luminance is the pinned Rec.709 Y row `(0.2126, 0.7152, 0.0722)`, not the advisor's green dual. | Adjudications §5 |
| D11 | Straight-through thin-sheet transmission is a connector; sheet reflection and admitted dielectric crossings are specular. | Adjudications §12 |
| D12 | G4 claims `LS⁺Q⁺S*E` under terminal closure and the full excluded class under state-gated continuation; `Q` is qualified Lambertian. | Adjudications §4 |
| D13 | No MIS between G3 and G4: the classes are disjoint by construction. | Brief |
| D14 | Emissive meshes stay withheld unless a P1 spike proves an exclusive contract. | Adjudications §12 |
| D15 | Adaptive diffuse patch refinement is in scope (P9), not deferred to I2. | Commission |

### 2.1 Brief sections superseded

The brief remains the record of its own experiments. These sections conflict with the decisions above
and are not authoritative.

| Brief section | Replaced by | Reason |
| --- | --- | --- |
| §4.3 deposit predicate (deposit only when the sampled lobe is diffuse) | D2 | Selection is an estimator property; the deposit is incident power before lobe choice |
| §5.2–5.4 kernel support, radius recursion and clipped normalisation | D6, D7 | Conservative cell flux with deferred reconstruction; no pointwise clipped kernel |
| §5.6 gain edit through a recomputed global normaliser | D8 | Photons keep their original sampling compensation; scale by `g'/g` |
| §5.7 per-deposit wavelength with RGB reconstruction at gather | D9, D10 | Signed continuous dual accumulation with a fourth radiometric channel |
| §8.1 settled rows that assume a selected-lobe deposit or the normaliser gain rule | D2, D8 | The remaining rows stand |
| §12 corrections C1–C8 | Adjudications | The reconciliation confirms, narrows or replaces each one |

---

## 3. Target architecture

### 3.1 Layers

```text
sources ──► photon producer (worker) ──► receiver field ──► D1 caustic bank ──► closure ──► Stage
 G1 sampler      V1 + G3 vertices        adaptive cells      B_c solve          H_c(x,j)     both
```

- **Producer.** A new optical worker job kind `photons` beside `diffuse` and `trace`. It reuses the
  accepted V1 scene, G3's vertex handlers in importance mode, G1's emitter sampler and the existing
  epoch/cancel/withhold machinery. It never shares worker state with a D1 solve or a G3 tile.
- **Receiver field.** A bounded set of surface-owned cells with exact covered area, a 2:1 adaptive
  hierarchy and conservative flux. It is a *derived optical product*, never authored state.
- **Caustic bank.** Coarse D1 patches carry `E_c` (area mean) and `B_c` (exitance). The fine field
  supplies display detail and the local first-arrival term.
- **Composition.** D1 solves one extra right-hand side with the retained operator. The closure reads
  `B₀`, `B_c` and the local `E_c`. No second transport authority exists.
- **Camera channel.** G3's tracer gains one closure-eligibility state, so the retained solve owns the
  maximal contiguous diffuse run and the camera owns the remaining suffixes.

### 3.2 Data contracts

| Record | Fields | Bound |
| --- | --- | --- |
| `CausticCell` | chart/site key, level, covered area, parent/child, flux (3 or 4 channels), roots, bandwidth, flags | 32 B per leaf, pool ≤ 8 MiB |
| `CausticField` | cells, roots per source, schedule, quality, labels | one per source epoch |
| `CausticChannel` | source key, gain-free `E_c` per patch and per fine cell, `B_c` per patch | 3 (+1) floats per patch/cell |
| `PhotonRecord` (P6 only) | position, incident direction, power, source, side, surface key | 24 B, capped slice |
| `PhotonJob` | epoch, sources, scene identity, budget, batch size, passes, directional flag | protocol addition |
| `PhotonOutcome` | field, diagnostics, labels, bytes, milliseconds | one final plus progress |

The field's cells are keyed by D1's chart/site identity, so a hit resolves to a cell through the same
`patchOfHit`-style mapping the closure already uses. Cells carry their own covered area; no cell
assumes a rectangle.

### 3.3 Estimator

For source channel `i` and cell `C`:

```text
Φ_p            photon power (gain-free, per root, includes transport and sampling weights)
E_i(C)         = (1 / E_root,i) · Σ_p Φ_p · 1[x_p ∈ C] / |C|
publish E_i    = conservative reconstruction of E_i at bandwidth Z(E_root)
```

- Deposit is incident power; no cosine is applied at the deposit.
- The support area `Z` follows a cumulative-emission schedule `Z(E) = max(Z_min, Z_0 (1+E/E_ref)^{α−1})`, `α = 2/3`.
- Reconstruction is a doubly stochastic, non-negative smoothing of the conservative cell flux. The
  primary operator is implicit conservative Neumann diffusion on the 2:1 leaf graph with harmonic-mean
  edge conductance; the comparison is a symmetric Sinkhorn-balanced compact kernel.
- Projection and gamut mapping happen after summation, once per publication.

### 3.4 Composition

```text
b_c      = P(ρ · E_c)                     area- and reflectance-weighted restriction
A B_c    = b_c                            same operator and factorization as B₀, new RHS
H_c(x,j) = B₀[j]/π + (ρ_j E_c(x) + B_c[j] − b_c[j])/π
```

The patch mean of `H_c` is `(B₀+B_c)/π`, so detail does not change the coarse solution. For
patch-constant `ρ` (every accepted D1 patch today) the bracket equals `B_c + ρ(E_c − P E_c)`, the
brief's form; the general form is what P9's refined patches need. `B₀` is untouched; the caustic
RHS is an additional column of the retained solve. When only incident light is needed, consumers read
`E_c`; when radiance is needed, they read `H_c`.

### 3.5 Ownership

| Channel | Owns | Never owns |
| --- | --- | --- |
| Ordinary G3/D1 | `L D …`, direct light, sky, non-caustic suffixes | paths with a specular prefix before the first diffuse event |
| G4 photons + retained solve | `L S⁺ Q⁺ S* E` (terminal) or the full `L S⁺ D X* E` (gated) | diffuse-first paths, emissive-mesh endpoints |
| Directional gather (P6) | non-Lambertian physical diffuse terms at eligible vertices | Lambertian terms the retained solve already owns |
| G3 tiles | view-owned pixels under their existing ownership rule | receiver flux |

The state rule: walking eye to light, evaluate `H_c` at the first qualified diffuse vertex while
`allowClosure` is true; set it false after traversing that vertex; set it true again after a
designated specular event; preserve it through connectors. This partitions the class exactly
(adjudications §4).

### 3.6 Lifecycle

- One job per accepted epoch; progressive batches publish cumulatively; a new epoch, a cancel or a
  superseding job stops at the next chunk and publishes nothing further.
- Gain-only edit: recombine retained source channels by `g'/g` and re-solve. No retrace.
- Geometry, IOR, roughness, absorption, source geometry or spectrum edit: discard affected transport
  and retrace. A final-receiver albedo edit reuses incident data and updates the solve.
- Obsolete products are withheld before the rebuild starts; no stale caustic survives an edit.
- All memory is charged to the worker ledger; the incremental cap remains 128 MiB.

---

## 4. Programme decomposition

Eleven parts. P0 is this plan. The parts are cohesive enough to review and small enough to land as
checkpoints inside PR #586. Each part names its acceptance evidence; a part is not complete without
it.

### P1 · Foundations, fixtures and the path oracle

**Purpose.** Make the class, the ownership rule and the reference scenes executable before any
producer exists.

- Path-language oracle: enumerate `S`/`D` sequences, classify at the source, compute the claim under
  terminal and gated rules. Property tests: exactly one owner per path, no ordinary path claimed, no
  caustic path unclaimed.
- Reference scenes and independent references: lossless slab (transmitted and reflected), prism
  (dispersion order), lens with two receivers, mirror-mediated diffuse transfer (`L S D S D E`),
  thin-sheet connector, monochromatic caustic on a coloured wall, frosted pane illuminating a large
  room, two-source relight, emissive-mesh control.
- A tagged reference estimator that accumulates by physical class before applying production
  exclusion. It may be slow; it is the oracle.
- Emission algebra fixtures: selection probability, position and direction densities, projected
  cosine and wavelength density for every admitted family.

**Evidence.** Oracle tests; analytic slab and prism values; each reference scene reproducible by a
documented command; a table of which sequence each scene exercises.

**Depends.** None. Can start immediately after acceptance.

**Risk.** Building too many scenes before the estimator exists. Mitigation: scenes are data and
checks, not renderer features; each maps to a named falsifier.

### P2 · Receiver field and conservative reconstruction

**Purpose.** The reusable spatial and numerical core, independent of V1.

- Chart/site cell model: covered area, ownership, sides, normals, connectivity, chart and patch
  nesting, arbitrary non-rectangular coverage.
- Bounded 2:1 adaptive hierarchy with pilot-driven refinement (sub-cell moments and a concentration
  test), a fixed tile pool and deterministic priority.
- Conservative finite-volume deposit and deferred publish: Neumann diffusion on the leaf graph,
  harmonic-mean conductances, zero-flux boundaries; Sinkhorn-balanced compact kernel as the
  comparison.
- Restriction to D1 patches: exact area weights and reflectance-weighted restriction.
- Diagnostics: flux error, constant-field error, positivity, effective sample count, per-cell
  variance.

**Evidence.** Flux relative error `< 1e-9` in double precision on irregular and clipped domains;
constant field preserved to `< 1e-9`; no negative published value; no cross-component leak; clipped
gather audit reproduces `0.6932 / 1.1219` (adjudications §7); a 2 cm spot at 6.25 mm leaves holds peak
bias under 5 %; memory under the 8 MiB pool. Neumann versus Sinkhorn decided here on measured
equal-quality cost, not preference.

**Depends.** P1 (cell keys, ownership). Parallel with P3.

**Risk.** The hierarchy is the hardest numerical component. Mitigation: pure functions, independent
tests, no V1 dependency, one operator adopted and the other retired.

### P3 · Forward photon producer

**Purpose.** The physical forward transport and the worker job.

- Emission for every admitted family: rectangles, discs, cones (Sun/Moon), sky, punctual limits.
  Reuse G1's `sampleEmitter`, densities and selection; add the emitted power per root and the
  wavelength density. Distant apertures enclose the scene for the sampled direction.
- Transport on V1 with G3's vertex handlers in `importance` mode: Snell/Fresnel, rough GGX
  transmission, TIR, Beer, medium stack, sheet connectors, fog where admitted, Russian roulette.
- Score-before-selection: at the first eligible diffuse opportunity after `seenS`, record power;
  continue only specular; count every termination reason.
- Source-separated, gain-free channels; cumulative root count; batch and chunk boundaries.
- Worker job `photons` through `optics/protocol.ts`, `client.ts` and the scene worker, with the same
  epoch, cancellation and withholding discipline.
- Emissive-mesh spike: can an exclusive, normalised envelope recover decor at the end of a specular
  prefix without double counting proxy lighting? If not, keep withheld and label.

**Evidence.** Lossless slab and prism match analytic transmission and dispersion; aperture test
encloses the receiver; no deposit without a specular prefix; batch-size invariance; a cancelled job
publishes nothing; a gain edit changes only the channel scale. Energy is audited with the brief's
accounting identity: launched power is partitioned into first-`D` with and without a specular
prefix, absorption, escape, opaque and emitter termination, and unresolved power, per source and
channel. The caustic channel must equal the with-prefix term; a deliberately duplicated control must
fail.

**Depends.** P1, P2 (sink interface). Uses G3 code but does not change its classification yet.

**Risk.** V1 cost per photon. Mitigation: bounded batches, early termination, reuse of the accepted
medium stack, measurement against G3's path cost.

### P4 · Estimator, D1 composition and publication

**Purpose.** Turn deposits into a named incident field and a D1 channel.

- Progressive accumulation, schedule, empty batches, per-source channels, variance and z-scores.
- `b_c = P(ρ E_c)`; solve with the retained operator; `H_c` closure; quality and labels; withholding.
- Display/direct-response bank integration so the caustic is visible without a second solve.
- `B₀` byte-identity check across a caustic rebuild.

**Evidence.** Isolated patch counterexample (no doubling); accounting identity across classes;
`B₀` byte-identical; D1 regression suite; the caustic appears on a receiver, through a specular view
(`L S D S E`, terminal-covered) and in the bounce; gain-only edit matches a fresh per-source render;
an edit removes the old spot before the new one. The mirror-mediated transfer (`L S D S D E`) is P5's
evidence, not P4's.

**Depends.** P2, P3.

**Risk.** The closure is the point where double counting is easy. Mitigation: the counterexample is a
permanent test; the accounting identity is a release gate.

### P5 · Camera-side ownership and suffix coverage

**Purpose.** Recover the suffixes the simple closure cannot.

- Add `allowClosure` to G3's path state and the bounded continuation through diffuse vertices.
- Change the closure vertex's sampling contract. [`surface.ts`](../../../apps/editor/src/lib/render/transport/surface.ts)
  currently removes the diffuse lobe from the proposal after a closure (`diffuseClosed`) and
  [`vertex.ts`](../../../apps/editor/src/lib/render/transport/vertex.ts) returns when no specular lobe
  remains. The gated mode must keep the diffuse lobe sampleable, add `H_c` with the **incoming camera
  throughput, before the new BSDF weight** (the closure already contains the response), and continue
  through the diffuse event with its sampling weight. Without this change the tracer follows the
  current early-return path and `L S D S D E` is lost again.
- Align G3's exclusion predicate with the new producer. When no caustic product exists, G3 keeps its
  current behaviour and labels the omission.
- Measure the cost of the extra continuation; choose the production default (terminal or gated) from
  measured image and time data, with the other mode available and labelled.
- Qualify `L S D D E`, `L S D S E`, `L S D S D E`, `L D S D E` independently.

**Evidence.** Tagged-reference agreement per sequence; exactly one owner; no duplicate diffuse
transfer; `L D S D E` stays ordinary; cost and memory measured. Terminal mode's **sequence**
coverage is quantified (56 of 120 caustic sequences at length ≤ 7); the image deficit is measured
here, not inferred from that count.

**Depends.** P1, P4. Touches shared G3 state: coordinate with concurrent G3/LF work.

**Risk.** The gated continuation touches the accepted tracer. Mitigation: a flag defaulting off until
qualified; sequence fixtures before the flag; no change to G3's own pixel ownership.

### P6 · Directional receivers

**Purpose.** Support non-Lambertian diffuse responses without pretending scalar irradiance is enough.

- Directional photon records within a bounded slice; gather at eligible vertices; evaluate the
  physical diffuse lobe at gather time.
- Qualified receivers: coupled dielectric diffuse and Charlie sheen. Separable models may use a small
  moment basis if it passes the same falsifiers.
- Extend ownership: `Q` (qualified scalar Lambertian) versus `U` (directional); the state rule enables
  the retained closure after `S` or `U` and disables it after `Q`.
- Cost and memory of the records; fallback for unsupported models.

**Evidence.** Normal-versus-grazing dielectric test (4.8× separation); opposite-azimuth sheen test;
record memory within cap; no Lambertian double count; unsupported receivers labelled.

**Depends.** P3, P4, P5.

**Risk.** Memory and gather cost. Mitigation: bounded records, per-vertex gather only, moments first
for separable lobes.

### P7 · Spectral caustics

**Purpose.** Dispersive caustics with correct colour, without breaking the RGB solver.

- Signed continuous dual accumulation into three channels plus a radiometric fourth; no binning, no
  per-photon clamp.
- Wavelength importance sampling and stratified, coupled bundles; shared traversal only until the
  first dispersive interface, audited for wavelength-dependent Fresnel, absorption and source
  distribution.
- Basis-consistent gamut projection with the pinned Y row after summation; luminance accounting;
  error decomposition into sampling, spectral fit, projection and material response.
- Variance: independent replicates and Welford covariance, coupled-bundle covariance; z-scores to
  separate noise from genuine out-of-gamut colour.
- Bounded feasibility experiment for spectral multi-bounce diffuse transport; D1 stays RGB unless
  that experiment proves a better product.

**Evidence.** Neutral slab round-trip; prism pointwise out-of-gamut and global luminance preserved;
coloured wall non-negative; mixed 490/610 pair exact after summation; clamp counterexample; 16–32 B per
receiver; spectral path cost measured.

**Depends.** P3, P4.

**Risk.** Colour policy is a product decision as much as a numerical one. Mitigation: bounded,
labelled saturation; the owner sees the measured prism before acceptance.

### P8 · Sampling and variance infrastructure

**Purpose.** Spend photons where they matter without changing the physics.

- Joint primary-sample-space randomized QMC with stable bounce-indexed dimensions, power-of-two
  batches and independent replicates.
- Defensive mixtures and portal/geometry targeting with bounded weight ratios; pilot-trained
  directional guiding only if it survives equal-work comparison.
- Bounded rough-interface splitting, amortising upstream cost, never on smooth caustic lenses.
- Variance-balanced allocation across sources, optical targets and regimes.
- Measurement: equal-quality variance and time, not equal ray count.

**Evidence.** Frosted-pane and caustic-spot variance ratios with confidence intervals; no bias against
the reference; dimension-misalignment test; firefly bound; allocation does not starve a rare aperture.

**Depends.** P3. Experiments can start as soon as the producer exists; some work (sequences,
replicates) can start in P1.

**Risk.** Advisors' synthetic factors do not transfer. Mitigation: negative results retire the
technique; PRNG plus the conservative estimator is the fallback.

### P9 · Adaptive diffuse propagation

**Purpose.** Keep secondary illumination near the caustic, not smeared across a 0.5 m patch.

- Refinement driven by concentrated incident flux, near-field receiver geometry and material
  discontinuities.
- Reciprocal operator construction across levels; correct area and reflectance integration;
  conditioning and convergence; factorization reuse.
- Conservative fine-to-coarse and coarse-to-fine transfer; distinguish flux from spatial origin.
- Interaction with D2 and D4: reuse, do not duplicate.

**Evidence.** Secondary illumination centroid and width against a fine uniform reference; flux
conservation; convergence and conditioning; near-field scene; no regression in D2 arms.

**Depends.** P2, P4. Coordinate with D2 ownership.

**Risk.** A second adaptive system duplicating D2. Mitigation: the programme extends D2's hierarchy
and operator, or clearly retires the overlapping part; no parallel solver.

### P10 · Product integration and lifecycle

**Purpose.** Make it real on Stage and Live Preview, both backends.

- Scheduling and priority with D1 and G3 jobs; progressive publication; cancel, supersede, resume.
- Stage and Preview bindings; WebGPU and WebGL2; fallback labels and quality reporting.
- Memory ledger, residency, edit recovery, gain-only fast path, invalidation classes.
- Creator-facing defaults: no budget, radius or resolution controls.

**Evidence.** Both backends on the reference scenes; edit, undo, relight and camera moves; stale
product withheld; latency and settle time; memory within the 128 MiB increment; no regression in LF
behaviour.

**Depends.** P4, P5, P7, P9.

**Risk.** Integration cost dominates. Mitigation: the producer is a worker job from P3; the product
is a bank, not a new render path; no new persistent format.

### P11 · Programme qualification and handoff

**Purpose.** Prove the whole, not the parts.

- L0-style qualification: every scene, both backends, per-class images, flux, colour, variance,
  convergence, equal-quality performance.
- Independent references: analytic, tagged path, CPU double-precision transport, fine uniform
  radiosity.
- Documentation: coverage register closed, limitations, measurements, commands.
- Final self-review against the architecture and the acceptance evidence.

**Depends.** All.

---

## 5. Sequence and checkpoints

**Critical path:** P1 → P2/P3 → P4 → P5 → P10 → P11. P7 and P6 branch after P4; P8 overlaps P3–P5;
P9 overlaps P5.

| Checkpoint | Parts | What the owner can inspect |
| --- | --- | --- |
| C0 | P1 | Class oracle, scenes, emission algebra, tagged reference |
| C1 | P2 | Conservative field, reconstruction choice, memory |
| C2 | P3 | Photon job, energy audit, source channels, batch invariance |
| C3 | P4 | Visible caustic, D1 channel, `B₀` identity, relight |
| C4 | P5 | Suffix coverage, cost, image agreement |
| C5 | P6/P7 | Directional receivers and spectral colour |
| C6 | P8/P9 | Sampling and secondary illumination measurements |
| C7 | P10/P11 | Product qualification and handoff |

A checkpoint is a commit boundary inside PR #586 with its evidence and its updated register. Work
continues into the next ready part; a checkpoint is not a request to stop.

**Why this order.** The field and the producer are independent after P1, so they can proceed in
parallel. Composition needs both. Ownership needs a product to own. Spectral and directional work
change the receiver contract, so they follow composition. Sampling is an optimization over a working
producer; doing it first would measure the wrong baseline. Adaptive diffuse propagation needs a
caustic RHS to refine for, so it follows P4.

**Alternative considered and rejected.** One monolithic "caustic renderer" part. It would hide the
three independent risks (reconstruction, transport, ownership) inside one review and make negative
results hard to retire. The chosen split lets an inferior sampling or reconstruction candidate be
dropped without losing the producer.

---

## 6. Research coverage register

Every substantive obligation from the commission and the advisors, with its disposition. `Impl` means
production implementation; `exp` a bounded experiment with a recorded result; `qual` qualification
only; `rej` rejected with evidence.

| # | Obligation | Part | Disposition |
| --- | --- | --- | --- |
| A1 | Emission measures for every admitted family, including projected cosine and densities | P1, P3 | Impl |
| A2 | Distant/environment aperture encloses the scene for the sampled direction | P3 | Impl |
| A3 | Normalise by cumulative root emissions, not deposits or batches | P3, P4 | Impl |
| A4 | Medium transitions, Beer, fog, sheets, coverage, sidedness, uncertainty | P3 | Impl |
| A5 | Geometry-guided emission and defensive proposals | P8 | exp |
| A6 | Rare-path discovery and portal targeting | P8 | exp |
| A7 | Emissive-mesh boundary: exclusive normalised recovery or withheld | P1, P3 | exp, fallback withheld |
| B1 | Independent pilot, concentration and curvature detection | P2 | Impl |
| B2 | Sparse hierarchical refinement with exact covered area | P2 | Impl |
| B3 | Surface ownership, connected components, chart boundaries | P2 | Impl |
| B4 | Bounded tile/cell allocation | P2 | Impl |
| B5 | Non-planar, non-rectangular, patch-crossing charts | P2 | Impl, qualification |
| C1 | Corrected progressive density estimation | P4 | Impl; `D += ΔΦ/Z`, divide by cumulative roots; empty-batch and batch-invariance tests |
| C2 | Cumulative-emission bandwidth schedule | P2, P4 | Impl |
| C3 | Deferred reconstruction from unsmoothed flux | P2 | Impl |
| C4 | Conservative finite-volume accumulation | P2 | Impl |
| C5 | Conservative Neumann diffusion | P2 | Impl, primary candidate |
| C6 | Symmetric Sinkhorn reconstruction | P2 | exp, comparison |
| C7 | Clipped boundaries, irregular cells, varying measures | P2 | Impl |
| C8 | Independent pilot and progressive refinement | P2, P4 | Impl |
| C9 | Re-evaluate at finer bandwidth without stale bias | P2 | Impl |
| D1 | Randomized QMC in primary sample space | P8 | exp |
| D2 | Stable bounce-indexed dimensions, power-of-two batches | P8 | Impl if adopted |
| D3 | Progressive sequences and independent replicates | P7, P8 | Impl |
| D4 | Full-support defensive mixtures | P8 | Impl |
| D5 | Correct overlapping proposal densities | P8 | Impl |
| D6 | Variance-balanced allocation | P8 | exp |
| D7 | Pilot-trained directional guiding | P8 | exp, optional |
| D8 | Bounded rough-interface splitting | P8 | exp |
| D9 | Source-domain stratification | P8 | Control only: does not survive rough transmission; measured as a negative result |
| D10 | Equal-work and equal-quality comparisons | P8, P11 | Impl, qualification |
| E1 | Continuous signed dual reconstruction | P7 | Impl |
| E2 | Basis-consistent non-negative projection | P7 | Impl, corrected vector |
| E3 | Radiometric and photometric accounting | P7 | Impl |
| E4 | Wavelength importance sampling and strata | P7 | Impl |
| E5 | Coupled bundles and covariance accounting | P7 | exp |
| E6 | Spectral first-bounce material response | P7 | exp |
| E7 | Neutral, coloured, dispersive, mixed references | P1, P7 | Impl |
| E8 | Bounded spectral multi-bounce diffuse experiment | P7 | exp |
| E9 | Preserve D1 RGB unless a better product is proved | P7 | gate |
| E10 | Joint-field versus separate-channel spectral reconstruction | P7 | exp; compare conditioning, memory, attribution and cost |
| E11 | Local and propagated caustic colour agree | P4, P7 | qualification; one field, one projection |
| F1 | Directional records and gathers | P6 | Impl |
| F2 | Sufficient moments for separable receivers | P6 | exp |
| F3 | Coupled dielectric diffuse and sheen | P6 | Impl |
| F4 | State-gated eye continuation | P5 | Impl |
| F5 | Exclusive ownership across retained and explicit transport | P5, P6 | Impl, qualification |
| F6 | Demonstrate each scattering sequence independently | P1, P5 | Impl, qualification |
| F7 | No blanket coverage claims | P5, P6 | Impl, labels |
| F8 | Error-bounded angular compression for directional receivers | P6 | exp; only if the compact basis meets the receiver falsifiers |
| G1 | Refinement from concentrated illumination and near-field geometry | P9 | Impl |
| G2 | Conservative fine/coarse transfer | P9 | Impl |
| G3 | Correct patchwise source and reflectance integration | P9 | Impl |
| G4 | Reciprocal construction across adaptive resolution | P9 | Impl |
| G5 | Operator reconstruction and selective invalidation | P9 | Impl |
| G6 | Conditioning and convergence | P9 | Impl, measured |
| G7 | Interaction with D2/D4 | P9, P10 | Integration |
| G8 | Flux versus spatial origin of secondary illumination | P9 | qualification |
| C10 | Conservative fine-to-coarse and coarse-to-fine restriction | P2, P9 | Impl; area and reflectance weights; conservation test |
| H1 | Effective sample size and zero-hit variance | P2, P4 | Impl |
| H2 | Independent replicates, covariance | P7, P8 | Impl |
| H3 | Bias versus variance separation | P2, P11 | Impl |
| H4 | Convergence diagnostics and uncertainty reporting | P4, P10 | Impl |
| H5 | Matched performance comparisons | P8, P10, P11 | Impl |
| H6 | Do not treat correlated samples as independent | P2, P7, P8 | Impl, audited |
| I1 | Retained world-space products through the existing worker | P3, P4 | Impl |
| I2 | Stage and Live Preview on both backends | P10 | Impl |
| I3 | Invalidation, editing, resource lifetime, fallback | P10 | Impl |
| I4 | No isolated laboratory renderer | P10, P11 | gate |

**Advisor recommendations adopted as rules:** score before selection; mixed surfaces continue
specular; source channels and frozen probabilities; conservative publish; deferred reconstruction;
zero-hit variance; bounded weights; no per-photon clamp; state-gated suffix ownership.

**Advisor recommendations rejected or narrowed:** M-bin spectral storage (rejected: exact dual plus
4th channel is cheaper and exact for the basis); per-photon or per-pass projection (rejected); naive
clipped gather (rejected for production); source-only stratification as a caustic fix (rejected);
sheen reclassified as specular (rejected); the green-dual luminance vector (corrected to the Rec.709
Y row); full spectral multi-bounce diffuse replacement (experiment only).

---

## 7. Qualification strategy

### 7.1 References

1. **Analytic**: lossless slab (Fresnel, TIR), prism (deviation and dispersion), isolated patch
   (radiosity), uniform disk gather (flux weights).
2. **Tagged path reference**: one CPU estimator that records the full scattering sequence and sums by
   class. Production exclusion is applied only when comparing.
3. **Double-precision transport**: the same scene with independent geometry and no production
   shortcuts.
4. **Fine uniform radiosity**: a 4× finer patch solve with more rays for the secondary-illumination
   comparison.
5. **Spectral quadrature**: 0.5 nm direct integration for colour oracles.

### 7.2 Metrics

| Metric | Threshold (proposal) |
| --- | --- |
| Global deposited flux vs emitted, per class | `< 1e-3` at production counts; `< 1e-6` in double-precision fixtures |
| Constant-field preservation | `< 1e-5` relative |
| Spot peak bias / FWHM bias at 2–4 cm | `≤ 5 % / ≤ 8 %` |
| Broad receiver relative standard error | `≤ 3 %` at the display field, `≤ 1 %` at patches |
| Per-class image difference vs tagged reference | within the combined confidence interval |
| Luminance error on a neutral scene | `< 0.5 %` |
| Negative published values | zero |
| Memory increment | `≤ 128 MiB`, field pool `≤ 8 MiB` |
| Time to equal quality vs the baseline | measured, no regression without a stated trade |

### 7.3 Statistical protocol

- Independent replicates `R ≥ 8`; report the mean, the standard error and a confidence interval.
- Use `z = value / sqrt(variance)` to separate sampling noise from genuine out-of-gamut colour.
- Never claim a variance improvement from one run or from correlated split children.
- Publish the sample count, support radius and convergence trend with every qualification image.

### 7.4 Falsifiers

Each is a test that fails the implementation, not a demonstration that passes it.

- A mixed receiver with varying diffuse selection probability changes the field.
- A delta mirror plus diffuse mixture breaks conditional compensation.
- Isolated receiver output does not scale linearly with `ρ`.
- Normal and grazing illumination produce the same response on a coupled dielectric diffuse.
- Opposite incident azimuths produce the same sheen.
- `L S D D E` transfers diffuse energy twice.
- `L S D S D E` loses the mirror-mediated contribution.
- `L D S D E` is claimed by the caustic channel.
- A thin sheet alone produces a caustic.
- A two-source gain edit disagrees with a fresh per-source render.
- An IOR or roughness edit leaves stale downstream illumination.
- A diffuse-feedback scene disagrees with the geometric-series reference.
- Photon count and bandwidth sweeps do not converge toward the reference.
- A clipped-edge caustic loses or invents flux beyond tolerance.
- A cancelled job publishes a partial field.
- The old product survives an edit that moved the caustic.

### 7.5 Equal-quality performance

Measure preparation, tracing, reconstruction, propagation, publication, retained memory, temporary
coexistence peaks and edit recovery. Compare against the baseline at matched image error, not matched
ray count. A faster approximation that fails a physical test is retired; a correct method that misses
its time budget is labelled and bounded, not silently shipped.

---

## 8. Remaining material uncertainties

| ID | Uncertainty | Why it matters | Test and decision point | Fallback |
| --- | --- | --- | --- | --- |
| U1 | Colour policy for out-of-gamut caustics: constant-luminance saturation now, or spectral first-bounce response | Visible saturation on a prism or a saturated receiver is a product decision | P7 prism and coloured-wall qualification; owner sees the measured images | Bounded saturation, labelled; no claim of exact colour |
| U2 | Reconstruction operator: Neumann diffusion or Sinkhorn-balanced kernel | The numerical core of every receiver | P2 equal-quality test on clipped, adaptive and spot cases | The other operator; the part does not proceed with both |
| U3 | Camera suffix cost: terminal closure or state-gated continuation by default | The full class costs extra eye-side traversal | P5 measured image and time; owner chooses the product default | Terminal mode with the coverage label |
| U4 | Qualified receiver set: dielectric diffuse, sheen, both, or neither in the first release | Determines P6 scope and the coverage claim | P6 material audit and the falsifier tests | Lambertian only, labelled |
| U5 | QMC and splitting benefit under rough transmission | Advisors' factors are synthetic; the frosted pane may not improve | P8 equal-work comparison | PRNG and no splitting; keep the conservative estimator |
| U6 | Adaptive diffuse patch refinement versus the existing D2 arms | Duplicate hierarchy or solver authority is a real risk | P9 comparison and a written ownership boundary with D2 | Uniform 0.5 m patches, labelled near-field limitation |
| U7 | Emissive-mesh recovery at the end of a specular prefix | Decor is currently withheld; recovering it risks double counting | P1/P3 spike with an exclusive normalisation | Keep withheld, labelled |
| U8 | Spectral multi-bounce diffuse replacement | Memory and conditioning could dominate | P7 bounded experiment | D1 RGB propagation unchanged |
| U9 | Memory envelope for directional and spectral fields | 128 MiB is a hard worker budget | P10 ledger against the reference scenes | Reduce records or pool, label the quality loss |
| U10 | Wavelength bundle sharing across a dispersive interface | Sharing is only legal while transport is wavelength independent | P7 audit of Fresnel, absorption and source spectra | Independent wavelengths per path |
| U11 | Job priority with G3 tiles and D1 solves | A photon job must not starve settled view tiles | P10 scheduling measurement | Sequential jobs with a bounded slice |

None of these blocks P1 or P2. U1, U3 and U4 need owner adjudication after their measured evidence;
the rest have an engineering fallback and are decided inside the part.

---

## 9. Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Scope: eleven parts exceed a single review cycle | High | Schedule | Checkpoints with independent evidence; parts can land in sequence without the whole |
| P5 touches the accepted G3 tracer | Medium | Regression in settled view tiles | Flag default off; sequence fixtures; G3 pixel ownership unchanged |
| D1 `B₀` changes indirectly | Medium | Retained products invalid | Byte-identity test; separate RHS; no operator change |
| Adaptive field misbehaves on arbitrary charts | Medium | Visual seams, flux loss | P2 owns clipped, disconnected and non-planar fixtures before P3 |
| Spectral memory and colour policy | Medium | Worker budget, product surprise | 4 channels, no bins; bounded saturation; owner sees prism |
| Sampling experiments do not transfer | High | Time spent for no gain | Negative results accepted; PRNG fallback |
| D2/D4 overlap in P9 | Medium | Parallel solver authority | Written boundary before P9; reuse or retire |
| Browser/backend differences | Medium | Preview breaks | Both backends from P4; no compute-only path |
| Qualification depends on slow references | Medium | Checkpoint delays | Tagged reference is CPU and offline; scenes are small |

---

## 10. Integration boundaries

- **D1.** The caustic bank is a second RHS on the same operator. `B₀`, its operator generation, its
  patch set and its display bank keep their contracts. A caustic rebuild never re-solves D1's
  ordinary system except through the shared factorization.
- **D2/D3/D4.** P9 extends or retires overlapping acceleration; it does not add a second solver.
  P8 reuses D3's proposal infrastructure where the mathematics is the same, instead of a parallel
  implementation.
- **G3.** P5 adds one path-state flag and one continuation rule. G3's pixel ownership, tile
  resolution and view products do not change. G3 keeps working when no caustic product exists.
- **G1.** The emitter sampler is shared; no second rectangle or disc sampler.
- **G2.** Sheets are connectors for both D1 and G4. Transmission is applied once.
- **C2.** Directional lobes are evaluated from the resolved material, not from a name.
- **LF/I1/I2.** The product is a retained world-space field and a closed contribution. It does not add
  a post effect, a screen-space pass or a persistent format.
- **Concurrent work.** Any change to `transport/`, `diffuse/` or `optics/` records its dependency in
  the part checkpoint. Shared files are not overwritten; contracts are extended.

---

## 11. Completion conditions

The programme is complete when:

1. Every register row has a disposition and its evidence.
2. The production algorithms are integrated, not laboratory-only.
3. Reflected and transmitted caustics appear on actual editable receivers, in a mirror or glass view
   and in the diffuse bounce.
4. Narrow concentrated caustics and broad rough transmission both meet §7.2.
5. Ownership is proved by the sequence tests; `B₀` is unchanged.
6. Spectral and directional behaviour is qualified, with unavoidable approximations documented.
7. Stage and Live Preview work on WebGPU and WebGL2.
8. Editing, relighting, cancellation, retention, resume and invalidation behave correctly.
9. Performance and memory are measured at architectural scale.
10. Existing LF capabilities and the relevant test lanes pass.
11. The register and the limitations match what was delivered.

---

## 12. Budget and measurement plan

| Item | Target | Measured at |
| --- | --- | --- |
| Worker incremental data | `≤ 128 MiB` | P10 |
| Fixed tile pool | `≤ 8 MiB` | P2 |
| Receiver cell | `32 B` | P2 |
| Deposit record | `≤ 20 B` per root photon | P3 |
| Directional record | `24 B`, capped slice | P6 |
| Spectral receiver | `16 B` signed + `4 B` radiometric per cell | P7 |
| Default photon budget | `1 M` roots per source epoch, cap `4 M` | P3, P10 |
| Publication cadence | bounded batches; no partial publish after cancel | P3 |

Every figure is a proposal until measured. The owner sees the measured values at the checkpoint, not
the target.

---

## 13. Handoff record

**Current state.** Planning gate. No production code, no worker job, no field, no solve change. The
documents in this PR are the deliverable.

**Next action after approval.** P1: the class oracle, the reference scenes and the emission algebra
fixtures. P2 and P3 start in parallel after P1's contracts are fixed.

**Record to maintain.** Each checkpoint appends: completed part, files, commands, measurements,
decisions, rejected alternatives, known failures and the next ready work. The register above is the
single source of coverage truth; a row moves only with evidence.

**Acceptance boundary.** The plan is accepted when the owner approves the decomposition, the
dependency order and the qualification criteria. U1, U3 and U4 stay open at acceptance: their
evidence arrives at C3, C4 and C5, and the owner adjudicates them there. Implementation starts only
after plan acceptance; until then PR #586 stays draft and no production code is written.
