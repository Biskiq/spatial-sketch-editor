# G4 Stage 1a · Frozen foundations

**Checkpoint 1a on branch `g4-stage-1a`, based on `origin/main` `103607b9c` (merge of #586).**
This checkpoint freezes the typed contracts, executable invariants and representative fixtures that
producers and consumers implement against. It adds pure contract modules and tests under
`apps/editor/src/lib/render/g4` and `apps/editor/tests/lib/render/g4`. It adds no engine, worker,
renderer or authoring integration and does not start 1b, open a UI surface, merge or enqueue work.

The authority remains the [decision record](./g4-architecture.md), the
[programme and register](./g4-programme.md), and the
[evidence and adjudications](./g4-adjudications.md). This note records what 1a froze, the three
review clarifications, the post-review contract corrections, the basis used against current LF
heads, and the 1b handoff.

## Base and current LF reconciliation

- Base is `103607b9c` (merge of planning PR #586). PR #585 (D3 portal sampling and correlated
  differences) is merged at `3a15a2013`. X1 (#587) is not merged on this base; 1a does not depend on
  it.
- The G4 modules import no solver, path, worker or renderer module. The only production import
  outside `render/g4` is the pinned `LAMBDA_MIN_NM` / `LAMBDA_MAX_NM` pair from
  `apps/editor/src/lib/render/transport/spectrum.ts`, so G3's 380–780 nm spectral basis remains
  one authority.
- Later integration points remain at the current owners: V1 capture and hit identity
  (`apps/editor/src/lib/render/optics/types.ts`), D1 exchange/operator/solve
  (`apps/editor/src/lib/render/diffuse/`), G3 paths (`apps/editor/src/lib/render/transport/path.ts`),
  the worker protocol and scene worker (`apps/editor/src/lib/render/optics/protocol.ts`,
  `apps/editor/src/lib/render/optics/scene.worker.ts`), and the C2 material split
  (`packages/project-model/src/materials/craft-bsdf.ts`, `apps/editor/src/lib/render/transport/surface.ts`).
- D3's engine extraction, weighted exchange/gather, aperture support and exact proposal keys are
  concurrent LF developments on this base. Preserve them when implementing producers; do not fork
  or rename their measures. X1 surface footprints, presentation treatments and ordering stay
  independent: physical caustic kernels, keys and measurements never include artistic emphasis.
  Recheck the actual heads again before starting 1b or 2a.
- Ordinary G3 behavior stays independent. G4 change classes never block the ordinary render,
  shadow or transport owners from performing their required invalidation; each G4 artifact gets
  an explicit reuse-unconditional, reuse-conditional, invalidate or delegate decision, unknown
  dependencies are withheld, and the path and operator contracts add no G4 terms to ordinary
  closure, NEE, captures, shadows, measurements, editor marks or calibrated inspection.

## Frozen modules

Every contract uses the same validation pattern: `validateX` returns structured
`ValidationIssue[]` with stable codes and paths; `readX` returns `ValidationResult<X>` without
throwing; `createX` / `freezeContract` asserts and freezes accepted values. Independent version
fields identify recipes, identities, packing, units, spectral modes, dimensions and branches. No
module uses `export *`. After the locality split, the historical entry modules keep explicit named
re-exports of moved names so importers and tests keep one path.

| Area | Modules under `apps/editor/src/lib/render/g4/` | Frozen content |
| --- | --- | --- |
| Shared contract | `contract.ts`, `payload.ts` | Version tags, issue/result helpers, checked vector/math helpers, contract error and deep freeze. `payload.ts` owns private byte copies in a WeakMap and named access/copy/equality helpers; `freezeContract` rejects raw ArrayBuffer, SharedArrayBuffer and typed-array views instead of claiming to freeze their contents. |
| Units and spectral mode | `units.ts` | Pinned 380–780 nm interval, RGB/monochromatic/coupled spectral models, source and field units, explicit power conversion, gain resolution/application and power-basis comparison. No inferred watts. |
| Coverage and purpose | `coverage.ts` | Path letters S/Q/U, masks, five coverage statuses, complete term coverage and world-term purpose masks, forbidden G4 terms for protected purposes, playback isolation helpers. |
| Snapshot, address, measure | `snapshot.ts`, `address.ts`, `tie.ts` | Accepted revision/session/V1 epoch, pins and content digests; surface frame/address/parity; world and covered area, coverage/contact revisions, support error, leaf binding and exchange/display overlaps; stable half-open tie intervals. |
| Response and U receiver | `response-types.ts`, `response.ts`, `response-span.ts`, `response-output.ts`, `moment-validation.ts`, `u-receiver-types.ts`, `u-receiver-geometry.ts`, `u-receiver-event-validation.ts`, `u-receiver-validation.ts`, `u-receiver-eval.ts` | Additive nonnegative response terms and families, separable/joint sheen and coupled dielectric descriptors, versioned basis layout, shared moment-requirement validation, angular bases, six-row `RESPONSE_SPAN_MATRIX` with sufficient-moment alternatives, nonnegative output policy; minimum explicit U contract, discriminated incident payloads with normalization stage and unique event provenance, simple nondegenerate support-polygon validation/containment, barycentric original-triangle binding with S1 chart continuity, snapshot/field/response/material/frame generations, evidence-consistent sampled-zero versus missing evidence/unsupported fallback, source-filter validation, per-source kernels with deep-copied frozen outputs and separately attributable contributions, support/fallback decisions and tagged radiance output. |
| Sources and randomization | `source.ts`, `source-root.ts`, `source-root-ancestry.ts`, `source-root-validation.ts`, `prefix.ts`, `randomization.ts` | Complete source strata including misses and zero-root strata, replicate-bound complete root ranges with per-interval sequence bindings reconciled both ways with root counts and replay manifests; root transactions with draw-identity design epoch/randomization, required medium stacks, launch-event consistency, expected-child and contiguous split-index closure, one shared prefix transition for forward walks and root validation, sheet reflection distinct from straight sheet transmission, straight-sheet `exchangeGap` separated from first-arrival eligibility (`hasSpecular && !hasDiffuse`), coupled-spectral incident nodes/wavelength lanes preserving conditional weight and normalization stage (rejecting projected RGB for coupled incident sinks), malformed descendant/sink refusal, executable branch ancestry, terminal/cancelled outcomes, matching sink event IDs, complete/status admission and per-source/replicate normalization counts; deterministic collision-free seed tuples binding recipe, role, purpose, design epoch, randomization, replicate, source, sequence and stream; composed rejection lane/ancestry streams, launch slots 0–7 and bounce stride 8. |
| Field and reconstruction | `field.ts`, `field-page-validation.ts`, `field-range-validation.ts`, `reconstructed.ts`, `reconstructed-moment-validation.ts`, `field-query.ts`, `field-query-validation.ts` | Sparse field pages/cells/blocks with versioned basis layout and dimension-derived sums/cross-products, complete sample ranges with safe endpoints and sorted-interval overlap checks, reconciled root counts, occupied-block sampled support, retention and boundary lengths in metres; immutable reconstructed field with basis layout, material/response/frame/side binding, typed tuple `(sourceId, replicateId)` sampling evidence, moment vector shapes and error/coverage/replay metadata; moment channel kind/signedness and nonnegative physical values enforced at storage and reconstruction; sampled-zero and all-miss evidence cannot carry positive values; private immutable metadata-only query directory built from ownership-transfer evidence (zero payload reads on provisional preflight, frozen isolated decisions) enforcing full `SurfaceMeasure` validity, field-area coverage, unit compatibility (with explicit exitance-to-radiance `1/π` boundary), complete replicate-specific selected-source evidence, generation/binding identity and measured-support patch/route/solution admission. |
| Operator and publication | `overlap.ts`, `operator.ts`, `operator-validation.ts`, `composition-policy.ts`, `publication.ts` | Directed restriction overlap map bound to source/target partition generations and separate source/target leaf measures with source/target margins, matched remainder, aggregate bounds and conservation-complete row/column accounting including explicit excluded and unresolved area; partial diagnostic maps cannot authorize conservative physical use. Operator lease with cached owned index, active Q-mask route (`q-exchange` with nonzero mask) and active-system key, optional factor cache with complete expected-entry reuse checks, explicit incident-H0/already-reflected RHS tags, per-patch validity and multi-patch solution admission (`admitOperatorSolutionForPatches`); ordinary-isolation precondition. Discriminated publication binding keying effective `worldTermMask`, `suffixOwner` and `spectralConversionKey`, separated syntactic policy parsing (`readCompositionPolicy`) vs physical admission (`admitCompositionPolicy` consulting live `OperatorLease` authority), enabled-term coverage/quality checks, pixel ownership binding/domain/fallback plus pass and request-token authority, and premultiplied composite formula. |
| Replay, protocol, lifetime | `replay-helpers.ts`, `replay.ts`, `protocol-tokens.ts`, `protocol-lifecycle.ts`, `protocol.ts`, `lifetime.ts` | Canonical replay manifest/identity and deterministic seed names resolving randomization, purpose, sequence and design; per-interval draw-plan agreement (`validateReplayStratumAgreement`) with source strata and order-independent ordinal lookup. Bounded message families, token ledger with expected-install barrier, revocation and bounded retired leases; cancelling the targeted pending install clears its expectation. Atomic lifecycle completion (`acceptLifecycleCompletion`) validating request, attempt, result, failure reason and product generation, preserving reason and generation on legal transitions, clearing generation to null on failure/refusal/cancellation and rejecting late/duplicate completions. Per-artifact `reuse-unconditional` / `reuse-conditional` (verified dependency proof scoped to edit identity) / `invalidate` / `delegate` decisions with conservative withholding. |
| Allocation, paths, experiments | `allocation.ts`, `path.ts`, `experiments.ts` | Checked safe-integer allocation plans with CPU/GPU ceilings, headroom and refusal details; simultaneous multi-plan admission with generation-safe shared dedupe, consistent shared declarations, independent sums, live transfer sources and retained live generations; forward photon and reverse eye-walk state rules including `C` preservation; bounded Stage 2c/3c feasibility manifest with explicit measurement declarations. |

## Post-review correction pass

The independent frontier review of PR #588 found nine contract gaps at the prior head. Each was
repaired at its owning contract authority with a discriminating negative witness. A second
independent re-review at `037960240cbc863d1616073395164aaf0e1ed88b` found six remaining blockers:
path classification, replay identity, measurement validity, surface conservation, solution and
publication authority, and lifecycle cancellation/retry. Those repairs are also at their owning
contract authorities; the focused suite now encodes 57 checks over four files. No high-level
architectural decision changed.

- **Moment representation:** `field-page-validation` derives sums, cross-products and channel
  dimensions from a versioned `basisLayout`; RGB plus independent power has four channels, not a
  scalar pair.
- **Root accounting:** complete root ranges bind replicate ids and optional per-interval sequences
  reconciled both ways with root counts and replay manifests (`validateReplayStratumAgreement`);
  one shared prefix transition serves forward walks and root validation; sheet reflection is
  distinct from straight sheet transmission; positive incident deposits require a specular prefix
  with no prior diffuse (`hasSpecular && !hasDiffuse`), while straight-sheet transmission remains
  transparent to first-arrival eligibility (`STQ`/`STU`) and carries an operator-dependent
  inter-patch exchange break (`SQTQ`); coupled-spectral incident sinks preserve wavelength-conditioned
  nodes/lanes and reject irreversible projected RGB; normalization returns per-source/replicate
  counts; draw identity includes design epoch and randomization.
- **Statistical independence:** replay seeds bind recipe, role, purpose, design epoch, resolved
  randomization id, replicate, source, sequence and stream through collision-free JSON tuples;
  changing only `randomizationId` changes the seed; rejection streams compose lane and ancestry.
- **Query admission:** metadata-only admission uses a cached directory, checks field-area
  coverage, compatible units, replicate-specific selected-source evidence, generation/material/
  frame/side binding and matching operator/solution identities before bytes; withheld evidence
  cannot become a physical measurement. Physical admission requires an owned immutable field;
  unowned mutable metadata is provisional and is never cached.
- **Surface addressing:** the implicit V1 material group sentinel `-1` is accepted distinctly
  from group zero; overlap validation is a directed restriction map with partition generations,
  separate source and target leaf measures, source/target margins, matched remainders and
  aggregate bounds, so input order cannot change ownership. A complete map must reconcile every
  row and column with explicit excluded or unresolved area; a map accounting for only part of
  coincident support is rejected, and a partial diagnostic map cannot authorize conservative use.
- **Operator compatibility:** factors are optional; reuse requires matching active-system key,
  Q-mask route and complete expected matrix/basis/reciprocal/key entries; ordinary isolation is
  an explicit precondition, not verified byte equality. Propagated Q requires an admitted,
  applicable, non-withheld solution reference, and publication bindings must agree on gains,
  composition mode, coverage and solution.
- **Publication and invalidation:** publication binding, composition suffix owner/mode and
  enabled-term evidence are validated together; pixel ownership carries binding/domain/fallback;
  camera changes invalidate directional U; edit-scoped dependency proofs and pending publication
  invalidation close the reuse gaps.
- **Lifecycle and ownership:** install barriers bind expected assets/target/request/snapshot;
  revocation and bounded retired leases reject stale installs; cancelling the targeted pending
  install clears its expectation; crash retry is internal, monotone and consumed atomically with
  rotated attempt identity; late completions are rejected in failed, refused, queued, complete and
  restarting states; U kernel outputs are deep-copied and frozen before scratch reuse.
- **Resource admission:** all listed live entries are charged even in inactive phases; ordered
  phase lists are compared structurally including length; idle retained bytes cannot disappear
  from the reported peak.

Downstream producers must consume these corrected identities instead of reconstructing implicit
relationships: exact basis layout and moment vectors, prefix-qualified incident roots, resolved
randomization/sequence seed components, query evidence and binding, directed restriction margins,
complete expected operator factor entries, publication binding/suffix ownership and validated
lifecycle tokens. Stage 1b must add independent physical oracles and mutation witnesses against
these repaired contracts.

## Three review clarifications

### 1. Minimum explicit U receiver contract for Stage 3b

`U_RECEIVER_MIN_STAGE_3B` (`g4-explicit-u-receiver/v1`) freezes the smallest contract Stage 3b can
consume:

- Query surface address, side, outgoing hemisphere, leaf, snapshot, field generation, response
  generation, material/frame generation, spectral and unit basis; store simple nondegenerate
  support polygon in the matching chart, coverage state, support area/error and matching
  generations. Surface identity alone is insufficient: the query point must be contained in the
  store's covered support polygon, and all applicable leaf/snapshot/generation keys must match.
  Polygon validation rejects duplicate vertices, zero/negligible area, self-intersection and
  backtracking. Barycentric support vertices must stay inside the original triangle domain and
  the region binds the store's active range/group/triangle identity; a cross-triangle query with
  coincident barycentric coordinates fails `support-mismatch`. S1 chart polygons retain same-chart
  continuity across triangles.
- Exact incoming first-arrival events. Each event carries a discriminated `incident` payload
  (`linear-rgb` vector, `monochromatic` wavelength/value or `coupled-spectral` nodes), a declared
  `normalizationStage`, `eventId`, `rootKey`, source/history/family provenance and a positive
  incident weight. The kernel adds no second arrival cosine, copies and freezes each owned output
  before the next callback invocation so reused kernel scratch cannot corrupt source attribution,
  and rejects duplicate provenance within a source and family. The implicit V1 material group
  sentinel `-1` is accepted distinct from explicit group zero, and geometric incoming side is
  checked. Store coverage and evidence must agree:
  `sampled-zero` forbids positive events, `supported` requires positive events, and unavailable
  coverage forbids positive evidence. Query evidence checks precede any store-wide sampled-zero
  result: a declared family or requested source with no exact incident events returns
  `explicit-fallback` with `evidence-unavailable`, even when store coverage is `sampled-zero`.
  An empty `sourceFilter` list is invalid. A query with selected zero-score evidence for its
  requested family and source returns `sampled-zero`; missing evidence, an empty event list or an
  unsampled source is never returned as an empty radiance result or measured zero. Uncovered,
  missing, uncertain or withheld support fails closed as `explicit-fallback` without being
  mislabelled a sampled zero.
- Explicit Lambert and coupled dielectric diffuse families. A coupled dielectric query requires
  the coupled incident-factor moment and exact events; no scalar copy is accepted as a surrogate.
- Kernel evaluation is per source: `(sourceId, events, query)` returns a separate contribution
  record for that source. Output carries tagged nonnegative radiance (RGB, monochromatic or
  coupled spectral nodes) with owner, family, source, value kind, coverage and replay manifest
  keys. No inseparable aggregate output attaches multiple source labels; gain recombination
  consumes the attributed contributions.
- Stage 4 work — angular bins, low-rank joint kernels, qualified compression and a streamed
  replay-only store — is listed as deferred. These cases return `explicit-fallback` so the caller
  traverses the full explicit suffix. `explicit-fallback` reasons are `missing-functional`,
  `joint-kernel-required`, `replay-required`, `family-not-provided`, `identity-mismatch`,
  `support-mismatch`, `hemisphere-mismatch`, `coverage-unavailable`, `evidence-unavailable` and
  `kernel-unavailable`.
- Charlie sheen's joint kernel fails closed. A store without joint qualification or joint events
  cannot be served by independent angular and spectral marginals; the result is an explicit
  fallback, never a surrogate Lambert term. A replay-only store (`events: null`) is also an
  explicit fallback.
- Replay tests cover exact Lambert and coupled events, discriminated payload and normalization
  validation, duplicate provenance rejection, geometric side rejection, swapped scratch-buffer
  attribution, containment and polygon-validity rejection, barycentric triangle binding and S1
  continuity, generation mismatch, evidence-aware sampled-zero distinction, empty source-filter
  rejection, missing-evidence fallback, per-source gain recombination, joint-sheen failure,
  replay-only failure, hemisphere mismatch, missing functionals, identity mismatch and
  nonnegative tagged output.

### 2. Bounded interactive feasibility experiments for Stages 2c and 3c

`STAGE_2C_EXPERIMENTS` (7 entries) and `STAGE_3C_EXPERIMENTS` (4 entries) define small,
deterministic scenes and viewports with finite caps and stop points. Together they cover every
bounded cancellation and publication boundary needed for the first vertical slice:

- 2c: progressive complete publication; cancellation after a pilot chunk, split, solve, rebin,
  transfer and before install; chunk invariance and rollback/release; first-pass validity.
- 3c: WebGPU and forced WebGL2 vertical slices; actual pixel replacement; protection of captures,
  shadows, Artwork and marks; an exclusive-vs-duplicate negative control; edit and cancel.
- Every experiment has a deterministic seed, a 160×90 viewport (manifest bounds are at most
  320×320), finite root/chunk/query/pass/second/memory caps (at most 2048 roots and 64 MiB), a
  `stopPoint` in the declared seven-value set, and behavioural assertions. Explicit measurements
  for first useful illumination, accepted-edit recovery, settling and concurrent D1/G3
  contention are distributed across the experiments (not repeated in every experiment); each
  measurement has start/end markers and a named cap key, and validation requires every
  experiment to declare at least one measurement while their union covers all four kinds. It
  rejects missing kinds, unknown cap keys, `correctnessGate !== false` and performance claims.
  The manifest policy sets `scheduledCiGate: false`, `wallClockThresholdIsCorrectnessGate: false`
  and `suspendedComprehensiveBenchmark: true`; validation rejects attempts to turn it into a
  scheduled performance gate or comprehensive benchmark matrix.
- The manifest is a contract only. The experiments are not run in 1a and no timing, residency or
  image-quality claim is made from them. Their purpose is the bounded interactive feasibility
  demonstration required before the joined 2c/3c slices, not a revival of the suspended
  benchmarking programme.

### 3. Mixed-receiver specular continuation

The forward path contract makes the before-S and after-S rules explicit:

- Before any S event, a mixed receiver never scores. Its selected S lobe may continue with
  `f_S |n·d_out| / q_S` for an S-only proposal, `f_S |n·d_out| / q` for a full mixture that
  evaluates S on every draw, or `f_S |n·d_out| / (q p_S(d))` only for label-after-direction
  sampling with `p_S` and non-S selections stopping. Resample-until-S is unsupported
  (`MIXED_RESAMPLE_UNTIL_S_SUPPORTED = false`). A non-S selection ends ordinary without deposit.
- After at least one S event, arrival at an eligible receiver (mixed or diffuse) scores incident
  power once and records that event ID. A selected non-S lobe ends that scored branch
  (`scored-arrival`); a selected S lobe is independently admitted and continues the specular
  branch with `bounce+1` and `hasSpecular: true`. The scored diffuse branch ending never kills
  independently admitted specular continuation; this preserves a witness where a mixed receiver
  receives focused illumination while redirecting a specular contribution toward another
  receiver. Re-scoring an already recorded event ID is rejected (`duplicate-event-scoring`). The
  eye-side suffix belongs to the separate explicit reverse walk.
- The reverse eye walk starts at `{ allowQ: true, gap: false }`. Identity connector `C` preserves
  the complete reverse eye-walk state (`allowQ`, `gap`, eligibility) and is not rejected. An
  exchange-breaking straight sheet `T` sets `gap` and preserves `allowQ`; a unit transmission
  admitted by the current qualified exchange link does not create a gap. `Q` scores when
  `allowQ || gap` then sets `allowQ = false`; `S` and `U` set `allowQ = true`; `U` always scores;
  `gap` clears after a non-`T` vertex decision. The stored word helper and representative `SQ`, `SQQ`, `SQS`, `SQU`,
  `SQTQ`, `QSQ` and `C`-connector cases exercise the fixture's path-cut rules.

### 4. Corrected lifetime, root, allocation and byte-ownership invariants

- **Lifetime:** each change class produces per-artifact decisions: `reuse-unconditional`,
  `reuse-conditional`, `invalidate` or delegate to `render-owner`, `shadow-owner` or
  `transport-owner`. A verified `DependencyProof` must match the change, artifact, dependency,
  edit identity and current artifact key; a proof from another edit cannot be reused for the
  same stored key. Camera/exposure changes invalidate cached directional U radiance while
  preserving incident evidence. Gain-only reuse requires an existing positive channel, and
  refinement/storage-pressure rows conditionally preserve or invalidate fields, U, operator
  factors and pending publication. Roughness, IOR, absorption and lobe-composition changes
  conditionally withhold or invalidate incident fields, remote receivers and earlier misses.
  Unknown dependencies withhold by default; unchanged receiver coverage is not a field-validity
  proof. Plans expose reusable/withheld/invalidated/delegated sets and decisions; G4 does not
  block ordinary owners from running their own invalidation.
- **Root transactions:** roots carry draw identity (`sourceId`, `replicateId`, `designEpoch`,
  `randomizationId`, snapshot, sequence, ordinal), status/complete consistency and descendants
  with parent history, status, bounce/event, split ancestry, explicit `expectedChildCount`,
  required medium stack, prefix flags and outcome; sinks carry unique event IDs, cancellation
  state, incoming direction and discriminated incident payload. Validation checks required
  medium stacks, launch/event consistency, ancestry, bounce, split-ancestry prefix, prefix-flag
  accumulation (launch empty; specular/transmission/sheet set S; diffuse sets diffuse), positive
  incident eligibility only after a nonempty S prefix, exact direct child counts with
  contiguous unique sibling indices, closed-history expectations, sink binding and existence of
  a closed terminal leaf. Malformed descendant/sink entries are refused without throwing. The
  explicit `expectedChildCount` is the chosen executable closure evidence for dropped split
  branches; per-history counts and contiguous indices close every branch from the single
  launch. `admitRootTransaction` and `admitRootTransactions` reject incomplete, cancelled and
  duplicate roots from normalization (identity excludes proposal choice), and return
  `normalizationCounts` per source and replicate rather than one pooled denominator; only
  complete roots enter the denominator.
- **Simultaneous allocation:** schema version 2 plans carry `planId`, entries with
  `kind: shared | independent | transfer`, shared keys, transfer sources, generation keys/state
  and complete phase lists of all live entries. Shared allocations dedupe once only for matching
  physical identity (domain + `sharedKey` + `generationKey`) with consistent bytes, category,
  generation state and live flag; duplicate physical identity inside one plan is refused, and
  distinct resident generations charge independently even under one logical key. Independent
  allocations sum per occurrence; transfers require a live source in the same phase and count
  overlapping generations; retained live generations are counted and reported. Every listed
  live entry is charged regardless of `phase.active`, so idle retained copies cannot hide from
  the peak; ordered phase lists are compared structurally including length.
  `admitSimultaneousAllocation` combines overlapping plans under common phase timelines,
  headroom owner and CPU/GPU ceilings, reporting phase/domain/category/entry/plan on refusal;
  `evaluateAllocationPlan` delegates to it. Static incumbent bytes are not double-counted, and
  this is an admission contract rather than a competing production allocation authority.
  Range validation uses safe-integer endpoints and sorted half-open intervals per draw domain,
  scaling with the number of ranges rather than emitted ordinals.
- **Byte ownership:** typed arrays are mutable even inside a frozen object. `payload.ts`
  stores private byte copies in a module WeakMap (`createBytePayload`, `validateBytePayload`,
  `readBytePayload`, `copyBytes`, `sameBytePayload`) and only its metadata is frozen;
  `freezeContract` throws on raw ArrayBuffer/SharedArrayBuffer/typed-array views. Boundary
  consumers use fresh copies, never live shared buffers. The U receiver deep-copies and freezes
  each kernel output before the next invocation so a kernel reusing one scratch array cannot
  alias earlier source contributions.

## Evidence and fixture mapping

The accepted fixture script remains the numerical source:
`node docs/plans/t2-light-and-form/fixtures/g4-contract-fixtures.mjs`. The 1a tests reproduce its
planning assertions in the repository test families:

| Evidence | Foundation contract |
| --- | --- |
| E3 spectral/photometric and power accounting | Pinned 380–780 nm basis matches the accepted photometric vector; photometric and radiometric sources declare observer/efficacy and power conversion; RGB working values never imply watts. Gain fixture: stored 300 at gain 3 resolves to 200 at gain 2 against frozen base gain 1. |
| D2/D3/H2/H6 sampling and randomization | Collision-free seed tuples key recipe, role, purpose, design epoch, resolved randomization id, replicate, source, sequence and root/rejection/child stream; rejection streams compose branch lane and split ancestry; launch slots 0–7 and bounce stride 8 stay fixed through reordering. Changing only a declared randomization id changes the replay seed, and intentional sharing needs explicit reason. This freezes the seed/dimension contract, not an estimator or a claim that correlated samples are independent. |
| A9/F5/F9/F11 mixed receivers, ownership and connectors | Coverage/path masks identify classes; forward before-S scoring prohibition and S continuation proposals; after-S once-only incident deposit plus independently admitted S continuation (mixed-receiver witness with focused illumination and specular redirect) and duplicate-event rejection; identity `C` connector preserves reverse eye-walk state; reverse state walk including `T` gap; ordinary closure and protected purposes exclude G4 terms. |
| F1/F2/F3/F4/F13 U receiver | Explicit Stage 3b U contract, discriminated exact incident payloads with normalization stage and unique provenance, query containment in simple validated support polygons, barycentric original-triangle binding with S1 continuity, implicit material group `-1` acceptance and geometric side checks, leaf/snapshot/field/response/material/frame generation checks, coverage/evidence consistency, missing-evidence versus sampled-zero semantics, empty source-filter refusal, per-source kernels with deep-copied frozen outputs and attributable contributions for gain recombination, coupled dielectric factor requirement, joint-sheen fallback, replay-only fallback, nonnegative tagged radiance and coverage/replay keys. |
| Response span and fail-closed projection | `RESPONSE_SPAN_MATRIX` has all six query rows; sheen requires joint events/directional basis; coupled dielectric rejects scalar basis surrogates; dispersive suffix requires wavelength samples or an alternative replay set; fixed-material spectral Lambert no longer promises same-basis coefficient edits; output policy rejects negative physical values and signed publishable totals. |
| Reconstruction, source and query validity | Sparse pages with versioned basis layout, four-channel RGB+power sums and ten cross-products, scalar signedness checks, reconciled complete sample ranges and root counts, occupied-block sampled support and metre-length boundary links; reconstructed field binding/sampling/moment vector dimensions; metadata-only query directory rejecting withheld sampling, missing selected-source evidence, wrong units, stale material/frame/side, unrelated operator/solution identities, unsupported/replay-only queries and caller-label coverage overrides before reading bytes; root draw identity, specular-prefix incident eligibility, medium stacks, launch events, expected-child and contiguous split-index closure, malformed-entry refusal, branch ancestry, terminal/cancelled closure, unique sink event IDs and per-source/replicate complete-root normalization counts. |
| D1 operator and reflected RHS | Factor guard key includes operator, basis, Q-mask route, active-system key, reflectance, reciprocal generation and solver options; reuse compares complete actual and expected matrix/basis/reciprocal/key entries and rejects changed or incomplete factors; factorization is optional (null or empty cache); explicit RHS reflection tag prevents the D1 double-reflection trap; caustic-only updates report an isolation precondition, not verified byte equality. |
| I7/I8 allocation and lifecycle | CPU 128 MiB and GPU 64 MiB policy ceilings minus shared headroom; checked safe-integer arithmetic; every listed live entry charged regardless of phase activity; ordered phase lists compared structurally including length; per-plan live phase peaks and simultaneous overlapping-plan admission with generation-safe shared dedupe, shared-declaration consistency, duplicate physical-identity refusal, independent sums, live transfer sources with overlapping generation accounting and retained live generations; refusal reports required/available/phase/domain/category/offending entry/plan; fixture plans reproduce the accepted four memory rows (4-source 109.125 MiB fits, 8-source 157.125 MiB refused, retained 622.875 MiB refused, streamed 110.875 MiB fits with the fixture's 32 MiB shared prior). Fixture byte counts are explicitly illustrative planning assumptions, not hardware measurements. |
| W7 composite and ownership | Premultiplied composite formula matches the fixture at alpha 0, 1/4 and 1; a raster-only primary loses fraction alpha, tile ordered+caustic terms sum before one premultiply. The test verifies the composite algebra; duplicate-path refusal is enforced separately by suffix ownership, composition mode and publication binding. Pixel completeness never follows from alpha; ownership records binding key, full-frame/sparse domain with fallback and one owner per pixel with validity reasons. |
| Protocol and lifetime faults | Bounded install/request/cancel/release/response families; token ledger rejects stale epoch/generation, future generation, lease/request/token mismatch, ABA lease reuse, revoked authority and mismatched expected-install barrier/snapshot/assets/target/request; ready barrier advances generation and bounds retired lease history; one worker crash retry is consumed atomically on restart, rotates attempt identity, rejects obsolete completions and permits one release; every change class has a decision for every artifact; camera change invalidates directional U; roughness/IOR/absorption/lobe changes withhold or invalidate unproved fields, remote receivers and earlier misses; edit-scoped verified dependency proofs permit conditional reuse; ordinary artifacts delegate to their incumbent owners; no invalidation/preservation overlap. |
| Byte ownership and feasibility measurements | `OwnedBytePayload` copies input bytes into private ownership, read/copy/equality helpers do not expose mutable storage, `freezeContract` rejects raw buffers/views; Stage 2c/3c experiments are distributed over the four measurement kinds (first useful illumination, accepted-edit recovery, settling and concurrent D1/G3 contention), each experiment declares at least one measurement with markers and a cap key, the union covers every kind, and `correctnessGate: false` with no performance claims. |

These are executable contract and small-model checks. They do not establish production G4 image
quality, PDF correctness, backend qualification, wall-clock performance or device memory
residency.

## Reflected-RHS and connector traps to preserve

- D1's current solve multiplies an incident `h0` by reflectance. Passing an already-reflected
  `b_c = P(L_Q)` through that wrapper would reflect twice. The operator contract therefore records
  `rhsInput: 'incident-h0' | 'already-reflected'` together with `reflectanceApplied`; validation
  rejects `already-reflected` with `reflectanceApplied: true` (`double-reflection`) and
  `incident-h0` with `reflectanceApplied: false` (`missing-single-reflection`). Stage 2a/3a must
  use the explicit seam and the ordinary wrapper unchanged.
- Factor reuse is valid only when the factor guard key, active-system key, Q-mask route and
  reciprocal operator generation still match and the complete actual factor set equals the
  expected matrix/basis/reciprocal/key entries. A missing expected entry or changed reflectance,
  Q mask, route, active system, solver option or reciprocal generation rebuilds or withholds
  factors.
- An attenuating straight-sheet `T` breaks an incumbent exchange link without becoming an `S`
  event. The reverse walk carries `gap`; Stage 2a must keep the exchange break and traversal
  predicate switching together (F11) and distinguish unit transmission from duplicate crossings.
- A caustic RHS update declares `affectsOrdinary: false` and must leave the ordinary generation
  and bytes unchanged. A change that alters ordinary sources or representation is not an
  isolated caustic update.

## Verification

Run from the repository root on this branch:

```sh
node docs/plans/t2-light-and-form/fixtures/g4-contract-fixtures.mjs
npx vitest run --mode fast apps/editor/tests/lib/render/g4
npm run check -w @portfolio/editor
npx biome check apps/editor/src/lib/render/g4 apps/editor/tests/lib/render/g4
npx vite-node tools/metrics/metrics.ts --check
npm run check:docs
git diff --check
```

At this takeover checkpoint the focused G4 suite has 64 passing tests in five files
(`foundations.test.ts`, `field-and-sources.test.ts`, `publication-and-lifecycle.test.ts`,
`corrections.test.ts`, `takeover-invariants.test.ts`), `npm run check -w @portfolio/editor` passes,
Biome reports no diagnostics on the G4 files, the locality budget check reports
`locality budgets: ok`, and the fixture, documentation-reference, architecture and `git diff --check`
checks pass on this diff.

## Unresolved limitations and deliberate choices

- **Interfaces only.** No producer, worker job, stage binding, preview path or UI is implemented
  here. In particular, field reconstruction/progressive KDE, spectral projection, covariance
  estimation, angular compression, streamed replay, worker scheduling and pixel presentation are
  later work. The contracts name the inputs, outputs, failure branches and invariants those
  implementations must satisfy.
- **U Stage 3b minimum.** Barycentric support is bound to its original triangle and S1 support
  keeps same-chart continuity; support polygons must be simple and nondegenerate. Coverage and
  incident evidence must agree, and missing family/source evidence returns `evidence-unavailable`
  instead of a measured zero. Joint Charlie sheen needs exact joint events; independent marginals
  are never accepted. Angular bins, low-rank kernels, qualified compression and streamed
  replay-only stores wait for Stage 4 and must preserve the explicit-fallback branch until
  separately qualified.
- **Feasibility experiments are declared, not executed.** The manifest records explicit
  measurement descriptors for first useful illumination, accepted-edit recovery, settling and
  concurrent D1/G3 contention, but no timings, residency or image-quality results are claimed.
  No scheduled CI performance gate, wall-clock correctness threshold or comprehensive benchmark
  is introduced. The 1a tests validate manifest bounds, measurement descriptors and assertions
  only.
- **Allocation fixture assumptions.** The 32 MiB shared prior and fixture footprint constants are
  illustrative planning inputs, not measured device usage. Real device measurements replace them
  only at the owning qualification checkpoint.
- **Module layout.** Pure modules live under `apps/editor/src/lib/render/g4/`; the locality split
  uses explicit named re-exports on the historical modules (`address`, `field`, `operator`,
  `publication`, `protocol`, `response`, `source`, `u-receiver`) and no `export *`. Extracted
  validation modules (`composition-policy`, `source-root-validation`,
  `u-receiver-event-validation`) remain private contract seams behind those entry modules. There
  are no known deviations from the architecture; split seams are implementation layout, not
  contract changes.
- **Downstream consumer obligations.** Stage 2a/2b/3a/3b/3c and Stage 1b physical oracles must
  implement the repaired binding, evidence, prefix, directed-restriction, factor-entry,
  publication and lifecycle relationships directly; they must not infer them from legacy fixtures
  or caller-supplied labels. In particular, positive incident deposits require a specular prefix,
  replay identity must resolve the declared randomization, query admission must verify evidence
  and operator/solution currency, and stale installs/completions must fail closed.

## Fresh-agent handoff to Stage 1b

1. **Start from the actual branch state.** Re-read this note, run the verification commands above,
   and recheck current `origin/main` and in-flight LF heads, especially X1 (#587) and any post-D3
   changes. Do not restore superseded assumptions from the earlier planning baseline.
2. **Port fixture assertions to owning witnesses.** Promote the fixture's normalization, spectral,
   reconstruction, path and memory checks into repository test families. Build independent tagged
   oracles, mutation controls and reproducible W1–W3 scenes plus W4's metamer case and W7's
   primary-loss control through L0. Deliberately wrong alternatives (duplicate primary, missing
   sheen joint event, wrong gain denominator, wrong basis layout, missing specular prefix on a
   positive incident deposit, replayed seed unchanged by a new randomization id, unrelated
   operator/solution identity admitted, wrong unit/withheld evidence admitted, duplicate overlap
   ownership accepted, stale matrix/basis factor reuse accepted, conflicting suffix owners or
   provisional promotion accepted, stale install/completion accepted, reused kernel scratch
   corrupting attribution, idle retained bytes omitted from a peak, dropped continuation PDF,
   double reflection, incomplete root admitted, dropped split branch accepted, cancelled root
   counted, reused field without verified edit-scoped proof, cross-triangle barycentric U query
   accepted, missing source/family evidence reported as sampled zero, invalid support polygon
   accepted, distinct shared generations double-deduped, incoherent shared declaration accepted,
   source label merged into an inseparable aggregate) must fail before measuring a producer arm.
3. **Implement against frozen seams, not parallel authorities.** Consume `units`, `coverage`,
   `snapshot`/`address`, `payload`, `response`/`moment-validation`, `u-receiver`,
   `source`/`source-root`/`randomization`, `field`/`reconstructed`/`field-query`,
   `overlap`/`operator`, `lifetime` and `allocation` as the shared contracts. Route every
   material, coverage or geometry change through explicit lifetime decisions, verify
   dependency proofs before conditional reuse and always delegate ordinary-owner invalidation.
   Admit complete root transactions only with required medium stacks, launch-event consistency,
   exact expected-child closure, a nonempty specular prefix for positive incident deposits and
   per-source/replicate normalization counts, bind barycentric U support to its original triangle
   while preserving S1 chart continuity, keep sampled-zero consistent with incident evidence,
   check family/source evidence before any sampled-zero result and return missing evidence
   explicitly, preserve per-source U contributions through deep-copied frozen outputs and
   generation-safe simultaneous allocation phases (charging every listed live entry, including
   idle retained entries), use owned payload copies across worker and renderer boundaries, and
   keep `C` translating reverse eye-walk state unchanged. Consume the corrected publication
   binding/suffix ownership and lifecycle token rules directly; do not accept stale installs,
   revoked tokens or replayed attempt identities. Reuse V1/D1/G3/C2 measures for ordinary
   behavior, keep ordinary bytes, keys and tests unchanged, and ensure G4 isolation never blocks
   ordinary invalidation. Do not import G4 terms into ordinary closure, captures, shadows,
   measurements, editor marks or inspection.
4. **Wire the minimum U path and fallback first.** Stand up the Stage 3b explicit U receiver for
   Lambert and coupled dielectric exact events with every fallback branch tested. Keep sheen's
   joint kernel withheld until joint evidence exists. Add angular bins, compression or streamed
   replay only with a versioned capability and explicit qualification.
5. **Add bounded 2c/3c feasibility checks only.** Use the declared manifest scenes, viewports, caps
   and stop points to demonstrate progressive publication, cancellation rollback, first-pass
   validity and actual Stage/Preview pixel replacement on the qualified backends. Keep timing
   observations as evidence, not correctness gates, and do not revive the suspended comprehensive
   benchmark programme.
6. **Record evidence and limits.** Publish commands, seeds, raw readings, negative controls,
   coverage/fallback labels, memory high-water and decisions by register ID. Stop before claiming
   production G4 quality, backend parity or a production milestone that the staged gates do not
   support.
