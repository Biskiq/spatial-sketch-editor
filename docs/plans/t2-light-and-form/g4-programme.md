# G4 · Caustic transport programme

**Final planning acceptance requested.** Draft PR #586 continues from
`9923874d56da773e22edaec974eae69b83b1a63f`. This plan and its executable mathematics are the
deliverable. No implementation, approval, merge or queue action is implied.

A creator moves or roughens a real lens. Reflected and transmitted light moves, broadens, changes
colour and lights the surfaces it reaches, including remote receivers and indirect views. Obsolete
concentrated light disappears on the next draw. The same system handles a frosted pane lighting
a room. Navigation consumes retained world light. No authored bake, resolution, radius or sampling
controls are added.

| Read in order | Authority |
| --- | --- |
| [Decision record and contracts](./g4-architecture.md) | Shared measure, transport, reconstruction, ownership, statistics, lifecycle and admission |
| [Stage 1a frozen foundations](./g4-foundations.md) | Implemented contracts, review clarifications, post-review corrections, verification and fresh-agent 1b handoff |
| [Evidence and code audit](./g4-adjudications.md) · [executable fixture](./fixtures/g4-contract-fixtures.mjs) | What can be reproduced now, what changed and what remains to prove |
| [Sequence](#implementation-sequence) · [qualification](#qualification-contract) · [register](#research-coverage-register) · [handoff](#deepseek-handoff) | Future work, independent gates, decision rights and evidence |
| [Commission](./directional-optics.md#g4--caustic-flux-on-actual-receivers) · [original brief](./g4-caustics.md) · [advisor questions](./g4-advisor-packets.md) | Outcome and historical inputs. The new decision record supersedes their conflicting prescriptions. |

## Implementation sequence

Each stage is a coherent engineering outcome. Each numbered checkpoint below has its own reviewable
diff, falsifiers and evidence. They need not be separate PRs. Only planning is in scope now.

| Stage | Entry and independent work | Checkpoints and exit evidence | Former parts |
| --- | --- | --- | --- |
| **1 · Foundations** | After explicit authorization. Recheck current LF heads before defining seams. | **1a** Freeze the typed interfaces, replay manifest, response-span and lifetime matrix, units, coverage masks and simultaneous allocation model. **1b** Promote the small-model checks, build independent tagged oracles, mutation tests and reproducible scenes. No consumer starts on an undefined payload. | P1, P2 sink, interface work from P3–P10 |
| **2 · Forward field** | After 1. Develop physical transport and the receiver graph independently against the same sink. Use frozen inputs without a live diffuse solve. | **2a** All source families and importance paths on V1, raw transaction replay, gain and energy ledgers. **2b** Coverage, pilots, rebin, irregular conservation and matched operator comparison. **2c** Join them in the worker, demonstrate progressive publication, statistics, first-pass validity and bounded cancellation. | P2, P3, estimator portion of P4 |
| **3 · Hybrid GI** | After 2c. A test operator and path walker can be prepared from 1b. | **3a** Qualified Q-only caustic RHS, unchanged ordinary control, world and Lab read. **3b** Distinct eye estimator with gated suffixes and full explicit fallback, tagged contributions and primary tests. **3c** First vertical Stage/Preview slice showing primary, pane, indirect view, remote bounce, edit and real pixel replacement on both backends. | P4 composition, P5 and first P10 bindings |
| **4 · Directional and spectral fidelity** | Response quadrature and independent spectral controls can begin after 1. Integrate after 3. | **4a** Qualify Q and U terms, separable and general joint response, exact-event reference versus bounded representations. **4b** Qualify spectral sampling, projections and first response, coupled bundles, dispersive suffix join and bounded multi-bounce feasibility. **4c** Cross angular × spectral × suffix × gain, measure cost and attribution and present U1/U3/U4 evidence. | P6 and P7 with shared payload and view work |
| **5 · Adaptive transport** | Sequence generators after 1. Sampling arms after 2a, adaptive physical exchange after 3a. Independent of each other. Final comparisons include 4c. | **5a** Freeze or retire each proposal, allocation and splitting arm on matched evidence. **5b** New physical exchange partition, fine residual and D2/D4 comparisons. **5c** Combined replay probes sampling × reconstruction × propagation interactions on the chosen models. | P8 and P9 |
| **6 · Product and qualification** | Lifecycle fault injection starts in 2, visible integration in 3. Close only after 3c, 4c and 5c. | **6a** All qualified modes and reasoned fallback decisions wired through the same worker, bindings and presenter, integrated memory and edit evidence. **6b** Independent Lab, Stage, Preview, backend and Hall-scale evidence, self-review and reconciled register. Record every unresolved limit. | Remaining P10, P11 |

The dependency graph is a fork after foundations, a join at the first complete field and a
second fork after scalar ownership. Numerical qualification cannot wait until Stage integration.
Freezing the response and transaction interfaces first removes the old directional and spectral
record migrations. Merging the two ownership parts puts the solve, suffix and pixel replacement
under one acceptance test. Guidance and adaptive exchange retain independent comparisons because
one changes sampling and the other changes the equation. No numerical experiment earns production
status by being grouped with a successful one.

## Qualification contract

Use [L0](../../../apps/editor/tests/e2e/l0-laboratory/README.md) evaluated F2 scenes, a
separate double-precision exhaustive geometry and scattering implementation and matched offline
bidirectional or photon references for paths ordinary camera sampling cannot reach. Keep external
renderers offline. Tag the full physical path **before** exclusion and record emitter, event
terms, measures, side/medium, throughput, response, pixel owner and contribution by order. Compare
at the same depth, wavelength model, source, sensor, support, units and coverage. Disable filtering,
denoising and contribution clamps in the reference. Log mismatches and unavailable classes.

Require three distinct proofs. First enumerate the language and test the cut. Then measure
estimator expectation, discretization and variance against independent physical references.
Finally inspect linear output, ownership mask and displayed image through the actual production
pipeline. No one proof substitutes for the others.

### Witnesses

| ID | Exercise and required discriminators |
| --- | --- |
| W1 · Source and interface | Reverse one emitter, duplicate a proxy, integrate every PDF/mass including Type C overlap and cone limits, tilt and undersize the aperture, test remote corners, black sensor and closed furnace. Analytic Fresnel/Snell slab entry **and** exit, prism, TIR, matched index, nested identical material occurrences, absorption length, unclosed import, coverage and sheets. Check two ledgers with deliberate duplication. |
| W2 · Receiver | Uniform and impulse on irregular, clipped, curved, disjoint and hanging cells. Sweep a 2–4 cm σ Gaussian, 6.25 mm leaves and finer, slat edge, 3 cm spot on gradient across a patch, sharp bandwidth transitions, hard shadow and nearby thin wall. Include narrow off-centre features missed by a coarse pilot, roughness sweep to 1 m, zero/one-hit cells, sub-batch and refinement replay, collapsed versus exact history. |
| W3 · Hybrid | Isolated patch, unequal-area heterogeneous reflectance, feedback series, black and sealed lossless cases. Sweep label probabilities including delta mixtures. Exercise `SQ`, `SQQ`, `SQS`, `SQSQ`, `SQSQS`, `SQSQQ`, `SQSQSQ`, `SUQ`, `SQU`, `SUU`, `SQTQ`, `QSQ`, pure S and T-only. Include connectors at every position. Switch each owner off, double it, and compare G3 alone, exclusive replacement and full tagged reference. |
| W4 · Material and colour | Equal-flux normal/grazing coupled dielectric (reconstruct the reported 4.8× witness with its actual parameters or report the measured ratio), opposite-azimuth Charlie and coat, wet/dry and anisotropic rotation. Neutral slab, mono prism on coloured walls, equal-Y and equal-power mixtures, one-score publication, dispersion order, focal shift, coloured feedback, metamer and swapped angular spectra. Compare 0.5 nm and finer quadrature. |
| W5 · Sampling | IID, source-only, joint RQMC, targeted and learned mixtures, splitting, allocation and their ablations. Frosted pane over 50 m² at 10⁵–10⁶ roots and a rare focused path. Two arches, zero-probability learned bin becoming bright, screened portal, disjoint reflecting route, tails and tiny apertures. Shuffle jobs and dimensions, pause/resume and vary worker chunks with fixed root IDs. |
| W6 · Secondary field | Near-wall focal spot, hidden dogleg, remote windows, moving aperture, D2 bright-to-dark controls, repeated bays with rotation, colour override and intersected cage. Compare uniform 0.5 m, adaptive and at least 4× finer uniform linear resolution, then refine reference again. Track near-field origin, reciprocity, loss, remote readings, global residual and matrix conditioning. |
| W7 · Publication | Editable Cabinet with curved glass and mirror over two stepped receivers, thin wall, remove lens, change roughness, size and spectrum. Include sharp mixed metal, straight pane primary, jittered diffuse edge, foreground slat and refused path. Compare native 2×2 and capped 5/5, fractional filtering, valid→invalid pass, no D1, closure miss and no G4. Capture per-term linear and graded controls in Stage and detached Preview on WebGPU and forced WebGL2. Preserve ordinary G1/G2/G3, LF3, Artwork, P7 and marks. |
| W8 · Recovery and scale | Two-source gain, hidden/reborn and unsampled source, albedo-only versus material changing S, IOR, absorption, fog, weather, remote blocker, alpha asset arrival, Save/Undo/Redo and ABA. Cancel during pilot, split, rebin, solve, transfer and install. Orbit, scrub, Escape, resize, hide, loss, crash, disposal, constrained budget, long settling, eviction and cold replay. Exercise multi-room Hall workload now at supported geometry, reserve the final [Grand Hall](./instrument.md#i2--bounded-residency-prepared-reading-and-grand-hall-acceptance) claim for its T1/I2 prerequisites. |

### Gates and decision protocol

Declare comparison scenes, support, metrics, error allocation, budgets and stop points **before**
running the arms. Follow [Laboratory rules](./laboratory.md#comparison-and-release-rules) and
[repository measurement policy](../../reference/rendering.md#measurement-policy). These are
bounded optical comparisons. No suspended benchmark matrix or new mandatory external CI lane.

| Quantity | Proposed acceptance for G4, preserving stricter owning gates |
| --- | --- |
| Conservation and validity | Relative flux and constant error <1e−9 in FP64 models, <1e−5 in production reconstruction with absolute dark controls. Zero forbidden transfers or wrong-owner events. No nonfinite or negative published physical totals. Test decode and interpolation. |
| Transport and energy | Exact analytic ledgers. Require the 95% interval of exclusive residual plus declared systematic bound inside ±1% of launch on calibrated controls. Report lost/uncertain/tail separately. No conditioning on survivors. Test analytic source, slab and synthetic integrated flux within 1%. |
| Spatial resolution | Integrated physical footprint flux within 10%, centroid within one converged footprint. For the Gaussian controls peak error ≤5%, FWHM and normalized area-weighted L1 shape error ≤8%, stable under refinement. Report kernel broadening, clipping, patch phase and bias separately. No unreported seams. |
| Broad transmission | Relative standard error ≤3% at designated lit display footprints and ≤1% at lit patches under production budget. Include measured spatial bias and pointwise dark maxima. |
| Direction, spectral and path classes | Independent BRDF/reference quadrature and per-class linear image normalized RMS ≤5% of the matched illuminated control, p95 ≤10%. Also require each designated positive sentinel within 10% of its own reference above the declared noise floor. Neutral luminance error <0.5%, correct prism order, measured chromaticity and saturation loss. Evaluate pre-projection physical fields and policy-matched published fields separately. Owner reviews irreducible gamut error. |
| Diffuse field | Apply D1/D2 area-weighted normalized RMS ≤5%, p95 ≤10% of fixed exposed signal and positive remote readings within 10%. Report relative L1/L2/peak, centroid, FWHM, contraction certificate, mass moved and refinement trends. LF5 sealed median and p95 ≤1% of matched exposed control. Keep P7 and protected Artwork gates unchanged. |
| Integration | Zero stale installs, partial commits, leaked leases, motion-triggered world solves or sustained idle frames. Measured simultaneous optical ceilings and reduced-device rollbacks per ADR §7. No wrong-epoch light on the first affected draw. |
| Adoption | At equal quality report cold and warm preparation, first current result, settle, memory high-water, queue latency, wasted work, transfers and actual presentation. Alternate at least eight paired observations per consequential edit. Adopt acceleration only with positive paired 95% savings after setup/amortization and no unhandled worst-case regression. |

Use at least eight independent end-to-end randomizations per reported candidate and independent
reference runs (at least four, increase until 95% half-width is below one third of tolerance).
Keep raw readings, means, SE, covariance and paired differences where applicable. Use Student-t
intervals for independent replicate means when justified, paired bootstrap for timing and derived
metrics, and predeclare simultaneous comparisons or correct for multiplicity. For a scalar
difference require `|mean difference| + 95% half-width + remaining systematic bound ≤ tolerance`.
Do not charge the same measured bias twice. Separate sampling uncertainty from quadrature, kernel,
coverage, compression, solver, projection and tail errors. Reference under-resolution, rare-path
non-discovery or an interval too wide is **inconclusive**, never a pass. Report count and bandwidth
sweeps, nominal and achieved support, dark absolute errors and any fixed error floor. Keep image
evidence, pass masks, versions, exact commands, seeds, units, pins and hardware with the decision.

## Research coverage register

Stable row IDs keep the 78 obligations from the reconciled baseline. Additional rows make
cross-cutting duties independently reviewable. IDs are local to this register. Each row names
the target checkpoint and witness above. **Build** requires integration and tests. **Compare**
requires a bounded discriminating experiment and recorded decision, even if both candidates
lose. **Verify** requires evidence against the implemented consumer. **Exclude** documents an
architectural rejection with a falsifier. No future work is marked passed. Every adopted result
must survive 6a and 6b.

Transport ownership research maps to A, F and the ledger and exchange rows. Density and its
continuation map to B–D, G and H. Spectral research maps to E, F and H. I covers integration
across all three. Record evidence and any revised disposition by ID at each checkpoint.

### A · Emission and transport

| ID | Obligation | Checkpoint | Witness | Disposition |
| --- | --- | --- | --- | --- |
| A1 | Emission measures for every admitted family, including projected cosine and densities | 1b, 2a | W1 | Build · paired densities, discrete limits and per-family integration |
| A2 | Distant/environment aperture encloses the scene for the sampled direction | 2a | W1 | Build · projected bounds, undersize and cone calibration controls |
| A3 | Conditional source scores, cumulative roots including misses, global mixture control | 2a, 2c | W1 | Build · reject both mixed denominator conventions |
| A4 | Medium transitions, Beer, fog, sheets, coverage, sidedness, uncertainty | 2a | W1 | Build · matched forward and reverse plus refusal tests |
| A5 | Geometry-guided emission and defensive proposals | 5a | W5 | Compare · projected targets versus base and joint sampling |
| A6 | Rare-path discovery and portal targeting | 5a | W5 | Compare · aperture shapes, learned tables and unseen support |
| A7 | Emissive-mesh boundary: exclusive normalised recovery or withheld | 1b, 2a | W1 | Compare · require normalization and proxy exclusion, else withhold |
| A8 | Unit or positive stored gain, frozen compensation and relighting | 2c, 6a | W8 | Build · test hidden, absent and reactivated channels |
| A9 | Score before label selection and continue S separately, including mixed receivers | 2a | W1, W3 | Build · inspect pre-response power, use correct thinning and mass. 1a frozen contract: after a prior S score incident power once, terminate only the scored diffuse branch, allow selected-S specular continuation with bounce+1, and reject duplicate event scoring; mixed-receiver focused-illumination/specular-redirect witness and negative controls in `corrections.test.ts` |
| A10 | Importance-mode power, shading-normal adjoint and intermediate η control | 2a | W1 | Verify · directional furnace, side tests and reciprocity |

### B · Receiver topology and pilots

| ID | Obligation | Checkpoint | Witness | Disposition |
| --- | --- | --- | --- | --- |
| B1 | Independent pilot, concentration and curvature detection | 2b | W2 | Build · discovery, independent finer probe and held-out sweep |
| B2 | Sparse refinement with world covered area and uncertainty | 2b | W2 | Build · 2:1 closure and bounded coverage quadrature where exact clipping fails |
| B3 | Surface ownership, connected components, chart boundaries | 2b | W2 | Build · V1 ownership, contact, alpha, parity and seam tests |
| B4 | Bounded tile/cell allocation | 2b, 6a | W2, W8 | Build · deterministic best-first under memory, work and depth limits |
| B5 | Non-planar, non-rectangular, patch-crossing charts | 2b | W2 | Build · common area maps across cells, patches and footprints |
| B6 | Noise-corrected contrasts and independent split-half curvature | 2b | W2 | Build · test false splits in noise and missed subcell concentrations |
| B7 | Spatially adaptive initial bandwidth and bounded variation | 2b | W2 | Compare · feature, AMSE and fixed seeds, floor and neighbour-ratio sweeps |
| B8 | Independent repeated refinement epochs, discovery quota and hysteresis | 2b, 2c | W2, W8 | Build · untouched measurement streams or restart, include pilot cost |

### C · Conservation and adaptation

| ID | Obligation | Checkpoint | Witness | Disposition |
| --- | --- | --- | --- | --- |
| C1 | Deferred reconstruction from raw conditional score sums | 2b, 2c | W2 | Build · `K_i = Recon_{i,N_i}(F_i/(N_i A_C))` |
| C2 | Cumulative-emission bandwidth schedule at publish | 2b | W2 | Build · support-area slope −1/3, radius −1/6 before floor |
| C3 | Deferred reconstruction from unsmoothed flux | 2c | W2 | Verify · batch and chunk invariance at fixed milestones |
| C4 | Conservative finite-volume accumulation | 2b | W2 | Build · exact assignment and extensive score conservation |
| C5 | Conservative Neumann diffusion | 2b | W2 | Compare · multi-step harmonic face weights and residual guards |
| C6 | Symmetric Sinkhorn reconstruction | 2b | W2 | Compare · damped area margins, self support and conditioning |
| C7 | Clipped boundaries, irregular cells, varying measures | 2b | W2 | Build · constant right action and area-weighted left action |
| C8 | Independent pilot and progressive refinement | 2b, 2c | W2 | Build · compare fixed partition with independent refinement |
| C9 | Re-evaluate at current bandwidth without stale bias | 2c | W2 | Verify · final bandwidth on all history versus progressive control |
| C10 | Conservative fine/coarse transfer | 2b, 5b | W2, W6 | Build · overlap margins, restrict products, qualify prolongation |
| C11 | Separate incident measurement and exclusive reflected-power ledgers | 2a, 2c | W1 | Build · 150 W measurement versus 100 W exclusive control |
| C12 | Unweighted balancing and pointwise clipped KDE for production | 2b | W2 | Exclude · unequal-area mass loss and clipped edge/ridge witnesses |
| C13 | Progressive KDE, fixed disk, historical bandwidth and cap sensitivity | 2b | W2 | Compare · empty work, zero hits, variable batches and support clipping |
| C14 | Conservative rebinning, cross-moments and collapsed history fraction | 2b, 2c | W2 | Build · exact replay versus mass-only prolongation and peak bias bound |
| C15 | RHS and footprint integration of one reconstructed field | 2b, 3c | W2, W7 | Verify · normalization, phase sweep, no patch step or dual fields |

### D · Sampling and allocation

| ID | Obligation | Checkpoint | Witness | Disposition |
| --- | --- | --- | --- | --- |
| D1 | Randomized QMC in primary sample space | 5a | W5 | Compare · independent Owen scrambles versus IID |
| D2 | Stable bounce-indexed dimensions, power-of-two batches | 1a, 5a | W5 | Build · skip map, dimensions fixed through reordering and restart |
| D3 | Progressive sequences and independent replicates | 1a, 5a | W5 | Build · nested prefixes within each replicate |
| D4 | Full-support defensive mixtures | 5a | W5 | Build · defensive support, component ratio and tail diagnostics |
| D5 | Correct overlapping proposal densities | 5a | W5 | Build · sum targets, selection and all Jacobians |
| D6 | Variance-balanced source, target and regime allocation | 5a | W5 | Compare · root cost and regional risk, minimum allocations |
| D7 | Pilot-trained directional guiding | 5a | W5 | Compare · frozen launch and rough-event guides, separate training |
| D8 | Bounded rough-interface splitting | 5a | W5 | Compare · conditional variance, parent covariance and fan-out cap |
| D9 | Source-domain stratification | 5a | W5 | Compare · rough and smooth controls, no assumed transfer of synthetic gains |
| D10 | Equal-work and equal-quality comparisons | 5a, 6b | W5, W8 | Verify · rebuilding, pilot, memory and edit costs included |

### E · Spectral response

| ID | Obligation | Checkpoint | Witness | Disposition |
| --- | --- | --- | --- | --- |
| E1 | Continuous signed dual reconstruction | 4b | W4 | Build · signed linear moments, no per-score or pass clamping |
| E2 | Basis-consistent non-negative spectral projection and photometric accounting | 4b | W4 | Build · both Y metrics and explicit infeasible targets |
| E3 | Physical photometric, Rec.709 display and radiometric accounting distinguished | 1b, 4b | W4 | Build · observer, incumbent display and independent power integral |
| E4 | Wavelength importance sampling and strata | 4b | W4 | Build · defensive wavelength PDF, unequal widths and counts |
| E5 | Coupled bundles and covariance accounting | 4b | W4, W5 | Compare · audit distribution, shared prefix, divergence and TIR |
| E6 | Spectral first-bounce material response | 4b | W4 | Compare · actual spectral reflectance before projection |
| E7 | Neutral, coloured, dispersive, mixed references | 1b, 4b | W4 | Verify · prism order, mono, power and equal-Y controls |
| E8 | Bounded spectral multi-bounce diffuse experiment | 4b | W4, W6 | Compare · bounded per-node feedback and conditioning only |
| E9 | Preserve D1 RGB and incumbent G3 behavior | 4c | W3, W4 | Verify · off-path regression and unchanged ordinary model |
| E10 | Joint-field versus separate-channel spectral reconstruction | 4b | W4 | Compare · separate versus joint projection, signed difference |
| E11 | Local and propagated caustic colour agree | 3c, 4c | W4, W7 | Verify · identical response policy and propagated RHS |
| E12 | Bounded spectral projection and spectral first-bounce composition decided on evidence | 4c | W4 | Compare · U1 factorial evidence and owner-visible images |
| E13 | Sufficient spectral products and relighting under material changes | 1b, 4a | W4 | Verify · equal four moments with unequal reflected spectra |
| E14 | Wavelength continuity through dispersive eye suffixes | 4b, 4c | W4 | Compare · common-node quadrature versus RGB boundary, one dual |
| E15 | Universal positive-bin conversion and per-wavelength clamp | 4b | W4 | Exclude · fixed bins do not guarantee gamut or prism order, quantify bin error |

### F · Hybrid and directional ownership

| ID | Obligation | Checkpoint | Witness | Disposition |
| --- | --- | --- | --- | --- |
| F1 | Directional records and gathers | 4a | W3, W4 | Build · bounded event reference and U gather independent of Q gate. 1a frozen contract: discriminated incident payloads, U query containment in simple validated support polygons, barycentric original-triangle binding with S1 chart continuity and implicit group `-1`, matching leaf/snapshot/field/response/material/frame generations, evidence-consistent sampled-zero versus missing-evidence/unsupported fallback, source-filter checks, per-source kernels with deep-copied frozen outputs and separately attributable contributions for gain recombination |
| F2 | Sufficient moments for separable receivers | 4a | W4 | Compare · incident/exit factorization including layer attenuation |
| F3 | Lambertian, coupled dielectric diffuse and Charlie sheen qualified independently | 4a, 4c | W4 | Build · U4, each target requires independent evidence |
| F4 | State-gated suffixes and terminal control | 3b, 4c | W3 | Build · U3, qualify full walk before considering fallback. 1a frozen contract: forward terminal/continuation outcomes, mixed-receiver S continuation, explicit fallback reasons and reverse walk state; full state-gated walk and fallback qualification remain pending |
| F5 | Exclusive ownership across retained and explicit transport | 3a, 3b | W3 | Build · maximal Q run and unique first U, mixed terms |
| F6 | Demonstrate each scattering sequence independently | 1b, 3b | W3 | Verify · structural enumeration then tagged physical comparisons |
| F7 | No blanket coverage claims | 3c, 6a | W7 | Build · report omissions, unsupported terms and approximation |
| F8 | Error-bounded angular compression for directional receivers | 4a | W4 | Compare · directional bins, joint low rank and exact held-out views |
| F9 | Separate ordinary and caustic closure scoring, accumulation and continuation eligibility | 3a, 3b | W3 | Build · exclude `B₀` and ordinary sources from extra walk |
| F10 | NEE, emitter, throughput and ordinary-termination audit against G3 | 3b | W3 | Verify · closure remaining sheen, traversal and MIS provenance |
| F11 | Connector state versus retained segment eligibility | 3b | W3 | Build · attenuating T breaks incumbent exchange, never creates S. 1a frozen contract: identity C preserves reverse eye-walk `allowQ`/`gap` state rather than being rejected; T gap and Q/S/U transitions are executable
| F12 | Primary hits and real pixel mask, filtering, fog and response banks | 3c, 6a | W7 | Build · replace whole tile, cover diffuse raster suffixes without overlap |
| F13 | Joint directional-spectral support for Charlie and coupled receivers | 4a, 4c | W4 | Verify · swapped wavelength/direction, azimuth and max attenuation |

### G · Adaptive diffuse exchange

| ID | Obligation | Checkpoint | Witness | Disposition |
| --- | --- | --- | --- | --- |
| G1 | Refinement from concentrated illumination and near-field geometry | 5b | W6 | Build · physical subdivision and material discontinuities |
| G2 | Conservative fine/coarse transfer | 5b | W6 | Build · conservative overlap and constant tests |
| G3 | Correct patchwise source and reflectance integration | 3a, 5b | W6 | Build · reflected RHS without double reflectance |
| G4 | Reciprocal construction across adaptive resolution | 5b | W6 | Build · observed losses, detailed balance and refinement |
| G5 | Operator reconstruction and selective invalidation | 5b | W6, W8 | Build · recast dependencies versus full rebuild |
| G6 | Conditioning and convergence | 5b | W6 | Verify · contraction, lossless components and measured residual |
| G7 | Interaction with D2/D4 | 5b | W6 | Verify · fixed fine operator, guarded corrections and shared prototype-row transport |
| G8 | Flux versus spatial origin of secondary illumination | 5b | W6 | Verify · near-wall centroid, widths and hidden receivers |
| G9 | Physical adaptive field, ownership and scoped ordinary regression | 3a, 5b | W6 | Verify · fixed ordinary bytes and changed representation errors separately |

**D4 handoff (PR #590).** D4 now reuses canonical prototype internal exchange rows inside the single fine D1 operator; there is no second compressed operator, dense exterior elimination or boundary response. G7 verification must use that same frozen fine operator and its physical certificate, including distinct per-occurrence incident fields and global closure. Production keeps `assemblies: 'off'`; explicit `shared`/`auto` is qualified by D4 evidence and automatic activation requires a separate adoption decision. Prototype reuse correlates internal-exchange estimation errors across repeated occurrences: an independent-seed paired-panel comparison measured mean effective independent counts 2.06 shared vs 23.14 off (median 1.34 vs 2.39), with similar per-occurrence error (0.1205 vs 0.1194) and a larger shared aggregate error (0.1028 vs 0.0638). G4 adaptive exchange and uncertainty accounting must attribute internal-row variance and refinement triggers to canonical prototype rows/tables rather than occurrence count, while keeping per-occurrence exterior casts independent and covering global-coupling covariance. D4 preallocates admitted `maxRays` slabs (no refinement-time old/replacement overlap), and certificate failures clear the prototype cache, record `rejectedCertificate`, retry conventional D1, and safely withhold if that D1 result is also non-finite. G4 retains ownership of the operator/solver, caustic transport and its memory ledger.

### H · Statistics and evidence

| ID | Obligation | Checkpoint | Witness | Disposition |
| --- | --- | --- | --- | --- |
| H1 | Effective sample size and zero-hit variance | 2c | W2 | Build · occupancy and root-level sum and mean variance |
| H2 | Independent replicates, covariance | 1a, 4c | W4, W5 | Build · Welford, channel, cell and gain covariance. 1a frozen contract: seed identities bind purpose, design epoch, resolved randomization id, replicate, source and sequence independently |
| H3 | Deterministic bias versus statistical confidence separated | 2c, 6b | W2, W6 | Verify · separate systematic and confidence budgets |
| H4 | Convergence diagnostics and uncertainty reporting | 2c, 6a | W2, W4 | Build · radii, ESS, z-scores, CIs and floors |
| H5 | Matched performance comparisons | 5c, 6b | W5, W8 | Verify · matched accuracy and paired total costs |
| H6 | Do not treat correlated samples as independent | 1a, 5a | W4, W5 | Verify · bundles, split histories, shared scrambles and paired edits |
| H7 | Energy/uncertainty thresholds and memory accounting complete | 6b | W1, W8 | Verify · both energy ledgers and simultaneous peak. 1a frozen contract: simultaneous multi-plan CPU/GPU admission with generation-safe shared dedupe, consistent shared declarations, independent sums, live transfer sources, retained live generations, every listed live entry charged even in inactive phases, structurally compared ordered phase lists, common phase timelines and refusal details; thresholds remain pending 6b |
| H8 | Independence of design, selection, estimation and external audit | 1a, 6b | W5 | Verify · repeated end-to-end qualification versus conditional intervals |

### I · Integration and lifecycle

| ID | Obligation | Checkpoint | Witness | Disposition |
| --- | --- | --- | --- | --- |
| I1 | Retained world-space products through the existing worker | 2a, 2c | W8 | Build · one installed scene, resumable deterministic root transactions |
| I2 | Stage and Live Preview on both backends | 3c, 6a | W7 | Build · actual backend and detached Preview evidence |
| I3 | Invalidation, editing, resource lifetime, fallback | 2c, 6a | W8 | Build · input priority, edit classes, loss and current-key retry. 1a frozen contract: per-artifact `reuse-unconditional`/`reuse-conditional`/`invalidate`/`delegate` decisions, edit-scoped verified dependency proofs, conservative withholding for unknown dependencies and ordinary-owner delegation; camera changes invalidate directional U; roughness, IOR, absorption and lobe changes invalidate or withhold remote receivers and earlier misses unless proved; refined/storage-pressure changes invalidate pending publications whose inputs change |
| I4 | No isolated laboratory renderer | 6b | W7, W8 | Verify · same authored source and production bindings |
| I5 | `B₀` byte-identity scoped to unchanged ordinary operators and representations | 3a, 5b | W6 | Verify · unchanged-system and new-generation controls |
| I6 | Retained reproducible fixtures promoted to witnesses | 1b, 6b | W1–W8 | Verify · executable evidence with negative controls |
| I7 | Source × replicate × moments, branches, score multiplicity and coexistence | 1a, 6a | W8 | Build · reserve before dispatch, test rollback and replay. 1a frozen contract: required medium stacks, launch-event consistency, specular-prefix eligibility for positive incident deposits, expected-child and contiguous split-index closure, malformed-entry refusal, executable branch ancestry, terminal/cancelled closure, unique sink event IDs, per-source/replicate complete-root normalization counts, generation-safe simultaneous allocation phase admission charging idle retained entries, and typed-array payload ownership via private copies
| I8 | I1 scheduling and I2 logical page, validity and eviction interfaces | 3c, 6a | W7, W8 | Build · worker fairness, generation pinning, parent pages and live/prepared parity |

## Remaining decisions

**The only immediate owner decision is acceptance of the plan and separate permission to
begin implementation.** No numerical winner or product downgrade is assumed.

| Question | Evidence and owner boundary |
| --- | --- |
| U1 · Visible colour policy | At 4c present matched neutral, prism, coloured wall and bounce images with physical Y, display luminance, saturation, attribution and timings for both projections, both response orders and joint composition. Recommend the best qualified result. Owner adjudicates visible trade-offs. Separate, labelled bounded projection is the comparison baseline. |
| U3 · Default suffix coverage | Target full state-gated coverage. At 4c and again at 6a show missing energy, images, time and memory versus labelled terminal fallback. Owner decides any default that sacrifices coverage. |
| U4 · Receiver claims | Qualify Lambert, coupled dielectric diffuse and Charlie sheen independently, including crossed spectral cases. At 4c present measured limits and alternatives. A failed model needs evidence and an explicit owner disposition before reducing scope. |

Engineering decisions stay with their evidence. U2 chooses reconstruction at 2b and verifies
it again at 5c. U5 chooses proposals and splitting at 5a with IID/no splitting as control.
U6 judges physical subdivision at 5b against the uniform baseline. U7 tests exclusive emitter
recovery at 2a, retaining explicit withholding without an admitted model. U8 tests bounded
spectral feedback and U10 bundle sharing at 4b. Keep D1 RGB and independent wavelength paths
as controls. U9 capacity and U11 scheduling start in 1a and close on measured device evidence
at 6a. If neither arm qualifies, report the failure and investigate the cause. A negative
research result may retire a method. It cannot silently retire a capability or weaken a gate.

## DeepSeek handoff

1. **Wait for authorization.** Then record the exact approved planning head, current base and
   in-flight LF heads. Diff the interfaces in the [audit](./g4-adjudications.md), including
   D3 engine extractions, V1 capture, C2 admission, G3 sample ownership and X1 ordering.
   Preserve concurrent changes. Resolve a changed physical contract before consuming it.
2. Start 1a with the schemas and invariants in [ADR §1](./g4-architecture.md#1-interfaces-frozen-before-producer-work).
   Provide representative Q, U, spectral, mixed, sparse and replay-only layouts plus worst-case
   reservation failures. Specify the request/response state transitions, deterministic dimension
   and branch map, overlap and operator lease signatures, isolation of ordinary sums and pixel
   coverage tests. No fixed record layout is a prerequisite for the interface. The frozen 1a
   contracts, review clarifications, post-review corrections and handoff are recorded in
   [Stage 1a foundations](./g4-foundations.md). Consume the corrected basis layout, root prefix
   and normalization, replay seed identity, query evidence/binding, directed restriction,
   operator factor entries, publication binding and lifecycle token rules directly; do not
   reconstruct their relationships from caller labels.
3. For 1b run the [fixture command](./g4-adjudications.md#reproduction), port the assertions to
   the owning test families and build W1–W8 input manifests through L0. Start with W1–W3,
   W4's metamer and W7's primary-loss control. Add a tagged reference independent of production
   predicates, V1 exhaustive geometry control, direct spectral quadrature and a converged fine
   solve. Require deliberately wrong alternatives (wrong basis or stale identity, missing
   specular prefix, unchanged randomization seed, withdrawn evidence admitted, conflicting
   suffix owner, stale install/completion, reused kernel scratch, idle retained bytes omitted)
   to fail before measuring a production arm.
4. After 1a/1b, work on 2a and 2b against the frozen sink. Use the existing emitters, optics,
   transport, diffuse and skylight ownership boundaries. Start the first integration with one
   analytically checkable Q receiver and one S path. Demonstrate same-root chunk invariance and
   complete rollback before opening the broader sampling comparisons. Follow the entry and exit
   conditions in the sequence. Re-run affected incumbent tests at each seam.
5. At every checkpoint publish the source revision, commands, fixtures, raw measurements,
   rejected controls, uncertainty and bias budget, memory high-water, coverage and fallback
   labels, decisions by register ID and next eligible work. Keep implementation-specific reports
   on their PR. On completion preserve enduring evidence and promote only accepted contracts
   under the [blueprint retirement rule](../README.md). No production completion claim until
   every row has evidence and all retained modes run in the real product.

**Stop here for planning acceptance.** The numerical fixture is a planning check. It does not
authorize 1a or count as a production milestone.
