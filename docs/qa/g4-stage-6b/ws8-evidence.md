# G4 Stage 6b · WS8 spectral-first production integration

**Status: implementation and verification on branch `feat/g4-stage-6b-ws8-spectral`
(PR #638, open from base `origin/main` `a7c1a6ee1`; latest base commit before this body
of work `f66bcd4b2`). Do not merge; independent acceptance remains required. WS1 dielectric
transport/admission is not merged (draft PR #632) and WS6-correct design is not merged
(draft PR #637). Mounted WebGPU-exclusive qualification is not run and no final integrated
qualification is claimed.**

This record covers the WS8 scope: the canonical spectral contract handoff to WS6, production
spectral-first transport/composition/display projection with labelled RGB control, signed
spectral lanes through RHS/D1, accepted Stage 4c receiver families with production explicit-U
transport, spectral-first-only labelled terminal fallback, dispersive replay
publication/runtime hooks, spectral gain reuse and invalidation, production U resource and
identity handling, and spectral-versus-RGB resource measurements on the mirror fixture.

## Evidence class and boundary

| Item | Value |
| --- | --- |
| Contract handoff | `apps/editor/src/lib/render/g4/spectral-contract.ts`, `docs/plans/t2-light-and-form/ws8-spectral-contract.md`; delivered to WS6 PR #637. The canonical module is unchanged in this turn; WS6 is authorized to consume it and any correction is coordinated directly with WS6. |
| Production paths | Real V1 mirror fixtures (`stage-6a-fixtures.ts`) through `produceCaustic` on D1-coupled and studio routes; closed-root forward deposits -> production U event store -> publication -> trace runtime -> trace host G4 composition; resident generation store -> publication descriptor/reference -> runtime -> eye transport; relight store; worker/controller lifecycle. |
| Focused regression coverage | `stage-6b-ws8-spectral.test.ts` (16), `stage-6b-ws4b-production.test.ts` (14), `stage-6b-ws4b-relightable.test.ts` (12), `stage-5b-qualification.test.ts` (7), `stage-5c-qualification.test.ts` (8), `stage-6a-producer.test.ts` (14), `stage-6a-integration.test.ts` (8), `stage-6b-ws3-production.test.ts` (7), `stage-6b-ws3-resident-generation.test.ts` (10), `stage-6b-ws2-review.test.ts` (6), `stage-6b-ws4a-lifecycle.test.ts`, `stage-3b-eye-transport.test.ts` (15), `stage-3c-host-stage.test.ts` (9), `stage-3c-publication.test.ts` (7), `stage-4c-qualification.test.ts` (12), `stage-6b-ws6-measure.test.ts` (13), `spectral-contract.test.ts` (7), `u-receiver.test.ts` (9). |
| Static checks | `npm run check`: 0 errors, 17 warnings in 11 files (pre-existing warnings outside WS8 edits). |
| Measured | Producer phase timings, wall elapsed time, store moment bytes, ledger/capacity bytes, U store entries/events/bytes/withheld leaves, U store phase true-up accounting on the mirror fixture. |
| Analytical / accepted references | Neutral composition parity, single display projection, signed-lobe preservation, gain proportionality/frozen reuse, replay/suffix invalidation, packed covariance sizing; Stage 4c accepted obligations E9/E11/E12/E14/F3/F4/F8/F13/H2/U1/U3/U4 rerun green (including neutral parity, prism ordering, independent dispersive reference, suffix/replay, receiver families). Production U responses are checked against the accepted Stage 4c exact response evaluator and independent kernel/projection reference. |
| Provisional | Small-budget timing sample (2 replicates × 128 roots, 0.25 m cells, 528 leaves) is a smoke measurement only, not a precision benchmark. |
| Unexecuted | Mounted WebGPU-exclusive G4 qualification, physical footprint/vmmap, paired quiet-session latency, WS1 dielectric transport admission, final integrated qualification. |

## Implemented production capabilities

### Canonical spectral contract (priority 1, for WS6)

- `DEFAULT_SPECTRAL_BASIS`: three ordered signed dual lanes `r,g,b`, unit `W`, signedness
  true, per-lane absolute bounds, basis `g3-dual-rec709-v1`, measure tag
  `radiometric-extensive`; CIE 1931 2° observer basis v1, 380–780 nm.
- `DEFAULT_SPECTRAL_SAMPLING`: conditional wavelength law on 380–780 nm, uniform PDF
  `1/400`, joint PDF normalization `1`, quadrature `coupled-lanes` (the accepted
  `full-domain-sampling` with shared nodes; `sampling-plan-validation.ts` rejects
  `shared-nodes` quadratics under `full-domain-sampling`).
- `createSpectralResponseContract` validates a production `ResponseDescriptor` through the
  existing Stage 4a/4c descriptor contract and returns response/frame validity, frozen span
  row, descriptor/span keys and basis compatibility (RGB descriptors are labelled comparison
  controls and are basis-incompatible).
- Observer projection policy, source ranking, gain proportionality, frozen reuse, replay and
  suffix identity, invalidation causes, packed upper covariance and
  `spectralStorageSizing` for actual dimensionality `D`.
- `DEFAULT_SPECTRAL_PRODUCTION_CONTRACT` / `createSpectralProductionContract` compose the
  policy for WS6 physical requests, realization proofs and retained reuse.
- Handoff doc records quadrature (`coupled-lanes`), response descriptor/span consumption,
  projection and storage/invalidation rules. No competing spectral contract is introduced
  by WS8 production changes.

### Production integration (priority 2)

| Area | Module(s) | Behavior |
| --- | --- | --- |
| Mode selection | `caustic-producer.ts` | Default `spectral-first`; explicit `rgb-control` only as labelled comparison control. Report carries `spectral {mode,basisId,basisKey,dimension,measureTag,samplingKey,responsePolicy}` and `receiverFamilies`. |
| Plan and sampling | `caustic-producer.ts` | Plan uses `spectralSourceUnits()` (`coupled-lanes`), full-domain sampling 380–780 nm expected lane 0, `spectrumKey: 'spectral-dual-rec709'`, `spectralDualMap` display projection. RGB keeps `CAUSTIC_RGB_BASIS`, RGB units and `spectrumKey: 'rgb-linear-rec709'`. |
| Storage accounting | `spectral-contract.ts`, `caustic-producer.ts` | Spectral-first preflight and exact store sizing use `spectralStorageSizing({dimension:3, leaves, domains, sources, replicates})` (raw moments + packed covariance). RGB control keeps legacy replicate/source storage. Field reports signed channels and units. |
| Signed lanes | `caustic-producer.ts`, `caustic-rhs.ts`, `diffuse/engine.ts`, `diffuse/engine-types.ts` | Explicit `spectralFirst`/`signedSpectral` gating permits signed field lanes and signed RHS/incident linearly; legacy signed `responseByCell` rejection remains fail-closed (Stage 4c E11). RHS labels `spectral-first-rhs` / `signed-spectral-lanes-preserved`. |
| Composition | `composition-policy.ts` | Linear signed channels accumulate without clamping; single labelled E2 display projection (`display-projection-e2`) attached at output; `signed-negative-lobe-preserved` when negative lobes exist. |
| Terminal suffix | `composition-policy.ts` | Under `spectralFirst`, terminal approximation is accepted with labels `terminal-fallback` and `terminal-approximation-composed`, keeps `qualified:false`, and composes contributions additively (no double count). Legacy path still refuses ordinary-only. |
| Receiver families | `receiver-families.ts` | Production shading classifies to `lambert-uncoupled` (Q, `spectral-lambert` query), `coupled-dielectric-diffuse` (U, coupled query), `charlie-sheen-layered` (U, Charlie query) and validates through `createResponseDescriptor`. Accepted U families report `qualified:true`, `transport:'exact-u-events'`; non-conforming/metallic U stays `qualified:false`, `transport:'not-wired'`, reason `metallic-u-receiver-response-unsupported`, labels `receiver-family-withheld`. Plain production materials whose only dielectric cue is the default `f0 = 0.04` from `surfaceShading()` classify as `lambert-uncoupled`; an authored non-default `f0` or explicit coupled feature (`ior`, clearcoat, wet film, anisotropy) selects coupled U. Sheen selects Charlie U. |
| Production U transport | `production-u-store.ts`, `forward-executor.ts`, `caustic-producer.ts` | Collector subscribes to closed-root forward deposits for planned U leaves, converts incoming directions into the local tangent frame of `address.shadingNormal`, skips non-positive local z, matches leaf/chart side/family, and builds a validated `UReceiverStore` with deterministic identity (`snapshotKey`, `partitionGeneration`, `fieldGeneration`, `responseGeneration`, `materialGeneration`, `frameGeneration:'production-frame-v1'`). Spectral event `measure = lane.extensiveWeight / (cell.coveredAreaM2 * totalRoots)` and `power = measure`; no RGB upsampling. Sampled leaves without positive deposits carry zero-valued evidence per admitted source with coverage `sampled-zero` (valid contract zero answer, not inferred power and not a refusal). RGB-control U events preserve only an explicitly declared non-negative independent incident-power channel; if positive linear RGB lacks independent power the whole U store is withheld (`u-store-independent-power-unavailable`). Event capacity is capped from budget (`min(8192, max(1024, floor(cpuBytes/4096)))`). |
| Eye / host response application | `eye-transport.ts`, `transport/host.ts`, `publication.ts`, `resident-generation.ts` | Production publication carries the validated U store and expected identity; `buildCausticTraceRuntime` resolves the retained point -> exact Stage 4c response evaluator (`queryUReceiver`) per source; eye transport applies each source's response once as the explicit-U contribution in linear signed channels; terminal projection stays single at display. Host G4 ownership uses `uReceiverTransportAvailable` requiring a matching store entry with usable source events at the matching side/family; unsupported/withheld U leaves fall back to raster instead of being owned, while valid sampled-zero U leaves are owned and compose zero without refused pixels. Publication U identity rules are centralized in `resolvePublicationUStore` for inline and resident paths; resident generations charge U store bytes and publish `uExpectedIdentity`; worker/runtime fallback resolves the worker payload store. Memory report exposes `uStoreEntries`, `uStoreEvents`, `uStoreBytes`, `uStoreWithheldReason`, `uStoreWithheldLeaves`; resident generation accounts U bytes and publication memory estimates include U bytes. |
| U capacity / replay | `caustic-producer.ts`, `relightable-store.ts` | A second capacity `trueUp` charges U store bytes to remaining timeline phases/current forward and refuses `capacity-admission-refused` on overrun. On a gain edit in a U-active scene, relight acquisition is skipped (`relight-replay`, `relight-replay-u-receiver-store-required`, `missReason:'u-receiver-store-required'`) and forward transport replays to rebuild/scale the U store instead of dropping explicit U; the recombined branch defensively refuses `relight-u-receiver-store-required` if a collector is active. Non-U scenes retain gain-only recombination and invalidation behavior unchanged. |
| Signed Q response | `q-receiver.ts` | Under `allowSignedResponse` (set from `trace.spectralFirst`), signed field cells and signed bounce lanes are accepted and preserved without clamping; negative lobes keep `signed-negative-lobe-preserved`/`linear-spectral-first` labels. Legacy RGB gating still rejects signed bounce/field lanes fail-closed. |
| Dispersive hook | `publication.ts`, `resident-generation.ts`, `transport/host.ts`, `eye-transport.ts` | `EyeDispersiveReplayInput` carries through candidate, resident candidate, trace input/reference/runtime, resident publication version key, resident runtime key and eye transport sampling. Dielectric scenes remain fail-closed `ordinary-partition-unqualified` with `dispersive-caster-ws1-admission-unavailable` until WS1 admission/transport merges. The injected payload is a typed pass-through hook, not a newly validated WS1 dispersive transport record. |
| Gain reuse | `relightable-store.ts`, `caustic-producer.ts` | Relight transport key v3 includes spectral identity (`spectral-dual-rec709` vs `rgb-linear-rec709`). Same-mode gain edits reuse retained field for non-U scenes; spectral-mode change invalidates and replays; U-active scenes replay forward as above. |
| WS2 navigation | `navigation-display.ts` | Navigation bank consumes signed spectral-first fields/readback by projecting each triple once to nonnegative E2 display RGB, labels `linear-spectral-first` + `display-projection-e2`, and fails closed on non-finite or infeasible luminance; RGB generations keep the existing nonnegative validation path. |
| Lifecycle/publication | `caustic-controller.ts`, `resident-generation.ts`, `optics/scene-host.ts`, `publication.ts` | `spectralFirst`, expected U identity and inline U store thread through controller identity/candidate; resident descriptor/initial options carry `uExpectedIdentity`; resident publication validates identity against the generation descriptor; `dispersiveReplay` threads through publication trace runtime and runtime options hash. |

## Verification evidence

Focused commands run from `apps/editor` in the WS8 worktree:

- `npx vitest run --mode fast tests/lib/render/g4/stage-6b-ws8-spectral.test.ts`
  → 16 passed: spectral-first report/labels/signed storage, RGB labelled control,
  spectral-vs-RGB resource measurement, signed Q negative-lane preservation, spectral field
  gain reuse + spectral-mode invalidation, composition linear signed channels + single
  display projection, terminal fallback, receiver family classification/descriptors,
  production coupled-dielectric-diffuse spectral-first transport through eye/publication
  against independent exact response/kernel reference (including signed negative-lobe case),
  production charlie-sheen-layered transport with the same exact parity checks, RGB-control
  U withholding when independent power is absent, trace host G4 channel consumption with zero
  refused pixels, stale U identity rejection + U gain-edit forward replay, worker-resident U
  store/expected identity/generation-store exact eye parity, and dispersive replay
  publication/trace pass-through.
- Production U path checks in that suite: collector build from real forward deposits on the
  mirror fixture (spectral-first event measure normalization and local tangent direction),
  exact response parity against accepted independent Stage 4c references for both U families,
  signed lanes preserved through query/eye contribution, single application of U response and
  single terminal projection, publication U identity rules, resident generation U bytes and
  descriptor identity, and host G4 composition with explicit-U channel energy and no refused
  path.
- Affected regression suites (final tree, `--maxWorkers=2`):
  - `stage-3b-eye-transport.test.ts` (15), `stage-4c-qualification.test.ts` (12),
    `stage-6b-ws3-resident-generation.test.ts` (10), `stage-6b-ws2-review.test.ts` (6),
    `stage-5b-qualification.test.ts` (7), `stage-5c-qualification.test.ts` (8),
    `stage-6b-ws6-measure.test.ts` (13) → 56 passed in the first targeted batch, plus
    `stage-5c-qualification` / `forward-transport-physics` rerun 15 passed after timing-only
    failures under external CPU load.
  - `stage-5b-qualification.test.ts`, `stage-5c-qualification.test.ts`,
    `stage-6a-producer.test.ts` (14), `stage-6a-integration.test.ts` (8),
    `stage-6b-ws4b-production.test.ts` (14), `stage-6b-ws4b-relightable.test.ts` (12),
    `stage-3c-host-stage.test.ts` (9), `stage-3c-publication.test.ts` (7),
    `stage-6b-ws3-production.test.ts` (7), `stage-6b-ws4a-lifecycle.test.ts` (15) →
    final affected pass 88 tests in the second batch and 30 in the WS4b/WS8 pair (all
    passing in the final tree; earlier WS4b relight failures exposed default `f0 = 0.04`
    classification and were fixed before final verification).
- Full `tests/lib/render/g4` fast suite (final tree): `npx vitest run --mode fast --maxWorkers=2 tests/lib/render/g4` → **61/61 test files passed, 508/508 tests passed, 0 failed, 0 skipped, exit 0** (148.33 s). Earlier concurrent-load attempts had two timing-only failures (`stage-5c-qualification` 60 s hook and `forward-transport-physics` 15 s test); both passed together when rerun alone (15/15) and the clean full rerun above passed completely.
- `npm run check` → 0 errors, 17 pre-existing warnings in 11 files.
- Final-state audit fixes were verified in the suites above: relight no longer drops U
  (replay labels and scaled store rebuild), sampled-zero U leaves compose as valid zero,
  RGB-control U withholds absent independent power, publication U identity is centralized
  and tested through inline/resident paths, U bytes enter the shared capacity timeline,
  dead collector state was removed, and the resident U path has an end-to-end test.

### Spectral versus RGB measurement

Measured inside `stage-6b-ws8-spectral.test.ts` on the mirror fixture with budget
`{replicates: 2, rootsPerReplicate: 128, cellSizeM: 0.25}` (528 leaves, 1 source; not a
qualification benchmark):

| Quantity | Spectral-first | RGB control | Observation |
| --- | --- | --- | --- |
| Producer wall elapsed | 555.3 ms | 565.4 ms | Clean full-suite sample under concurrent load (148 s total run); earlier samples 207–505 ms spectral vs 210–358 ms RGB. Timing is noisy; no speedup claim. |
| Producer phase `forward` | 122.2 ms | 105.7 ms | Clean full-suite sample; phase timing includes shared receiver work. |
| `storeMomentBytes` | 76,320 B | 50,688 B | 1.51×: D=3 signed moments + packed upper covariance vs legacy 2×3 replicate/source storage. |
| `ledgerPeakLiveCpuBytes` | 402,656 B | 402,496 B | Clean full-suite sample; peak dominated by shared receiver/D1 data. |
| D1 retained / peak bytes | 556,148 / 601,560 B | 556,148 / 601,560 B | Shared D1 solve unchanged by spectral mode at this fixture. |
| Receiver accounted bytes | 966,004 B | 966,004 B | Shared receiver mesh/wrapper; unchanged. |
| Reconstructed field bytes | 76,032 B per D=3 | 76,032 B per D=3 | Legacy RGB also uses dimension 3; spectral lanes carry signed units. |
| RHS resident / capacity peak | 21,120 B | 21,120 B | Shared at coarse fixture. |
| U store on mirror fixture | 0 entries / 0 B / 16 withheld leaves | 0 entries / 0 B / 16 withheld leaves | Fixture's metallic mirror U configuration is explicitly withheld; no U store for Lambert floor. |
| Production U store (coupled/Charlie overlay fixture, separate WS8 test) | built and charged to shared capacity timeline | withheld without independent power | Actual bytes are outcome-authoritative; capacity `trueUp` includes U bytes. |

Responsiveness: producer remains phase-cooperative (`yieldTask`, cancellation checks); existing
WS4b/WS3/WS5 cancellation and atomic publication checks pass. Paired interactive latency was
not measured here.

## Deviations and decisions

- **Quadrature default:** sampling contract uses `coupled-lanes` rather than shared nodes
  because `sampling-plan-validation.ts` rejects full-domain sampling with `shared-nodes`;
  this is documented in the WS6 handoff.
- **Terminal fallback:** accepted only under explicit `spectralFirst` and always labelled
  unqualified (`qualified:false`); legacy composition remains fail-closed. This preserves the
  accepted Stage 4c suffix policy without silently promoting approximations.
- **Stage 6a analytic oracle:** retained on the explicitly labelled `rgb-control`; the
  spectral-first estimator uses signed-dual uniform-wavelength sampling with its own
  sampling-law-aware variability. Neutral parity and display projection are verified in the
  composition and Stage 4c acceptance tests instead of forcing RGB arithmetic onto the
  spectral estimator.
- **Production receiver classification:** `surfaceShading()` gives ordinary Three materials
  a default dielectric `f0 = 0.04`. That default alone classifies as `lambert-uncoupled` so
  existing Lambert scenes keep their accepted Q transport and gain-only relight recombination.
  An authored non-default `f0` (or explicit `ior`, clearcoat, wet film, anisotropy) selects
  `coupled-dielectric-diffuse`; sheen selects `charlie-sheen-layered`. Metallic U shading stays
  withheld (`metallic-u-receiver-response-unsupported`), never mapped to a diffuse family.
- **U response transport:** U responses are applied as explicit signed linear contributions
  from exact per-source event queries, with local tangent-frame directions, calibrated
  extensive measure normalization and no RGB upsampling. RGB-control U requires independent
  incident power; linear RGB is never used to invent power. Sampled-zero leaves carry
  zero-valued events per admitted source instead of being unowned or refused.
- **U gain edits:** when an active explicit-U store is present, gain-only retained spectral
  field reuse would drop U evidence, so the producer replays forward and rebuilds/scales the
  U store with explicit replay labels. Non-U scenes keep unchanged gain reuse. A retained
  recombined branch defensively refuses `relight-u-receiver-store-required` if a U collector
  becomes active.
- **Dispersive transport:** WS1 physical dielectric admission/transport is not merged (draft
  PR #632; no chord dispersion yet). WS8 provides the replay hook and keeps dielectric scenes
  fail-closed; no dispersive production admission or new independent dispersive reference is
  claimed. Accepted Stage 4c E14 evidence remains the independent dispersive reference.
- **WS6 coordination:** canonical contract handoff is delivered (PR #637 comment/handoff doc);
  WS6 is authorized to consume it. WS8 production changes consume the same contract and add
  no competing schema. Shared producer/storage/realization/retention seams remain on one
  production architecture; contract corrections, if any, are coordinated directly with WS6.

## Remaining obligations

1. **WS1-dependent dispersive integration (blocked on merged WS1):** PR #632 is still draft
   and unmerged with no chord dispersion. When it lands, consume its actual admission and
   transport interfaces, wire admitted dielectric caster transport into spectral production,
   complete wavelength-dependent replay and invalidation checks, and prove production
   reference agreement against WS1. No competing dielectric transport path will be added;
   until then dielectric scenes remain fail-closed with documented labels and unblocked
   dispersive hook work is complete.
2. **WS6 shared-seam coordination:** consume canonical contract PR #637 handoff; reconcile
   shared producer/storage/realization/retention seams on one architecture and coordinate any
   contract corrections directly with WS6.
3. **Mounted qualification:** mounted WebGPU-exclusive G4 qualification and exclusive M2/
   quiet-session measurements were not run. Coordinate integrated qualification across WS1,
   WS8 and WS6 so the same expensive mounted evidence is generated once and reused; no final
   integrated qualification is claimed from isolated fast tests.
4. **Independent acceptance:** PR #638 stays open; do not merge. Independent acceptance
   remains required.
