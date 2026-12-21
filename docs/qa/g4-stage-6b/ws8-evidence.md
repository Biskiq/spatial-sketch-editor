# G4 Stage 6b · WS8 spectral-first production integration

**Status: parked checkpoint after implementation and verification on branch
`feat/g4-stage-6b-ws8-spectral` (PR #638, open from base `origin/main` `a7c1a6ee1`; latest
base commit before this body of work `f66bcd4b2`). Do not merge; independent acceptance
remains required. WS1 dielectric admission/transport is not merged (draft PR #632, head
`c83041bd5`) and WS6-correct is not merged (draft PR #637, head `3f3c59b`). QEI is clean
at head `b50543b4a`; it tracks `ws8.spectral` as an outstanding obligation and has no WS8
witness yet. Mounted WebGPU-exclusive qualification is not run and no final integrated
qualification is claimed. Exact resume conditions are in "Integration dependency status"
below.**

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

## Integration dependency status (parked checkpoint)

Coordination check on 2026-12-21 against:

- WS1 draft PR #632, head `c83041bd5` (not merged; no chord dispersion).
- WS6 draft PR #637, head `3f3c59b` (not merged).
- QEI worktree read-only, clean head `b50543b4a` (`ws8.spectral` remains in `OBLIGATIONS`;
  no WS8 witness yet).
- WS8 implementation `575280a16`; this checkpoint adds the dependency record and removes one
  redundant delivered-outcome field in `optics/scene-host.ts`.

### WS6 seam coordination and actionable resolution

WS8 `scene-host.ts` no longer writes top-level `spectralFirst` on the delivered resident
outcome. `CausticGenerationDescriptor.spectralFirst` is authoritative; `caustic-controller.ts`
reads the outcome field or the descriptor. This resolves the `scene-host.ts` merge conflict
with WS6.

`git merge-tree` against WS6 `3f3c59b` now reports conflicts only in:

- `apps/editor/src/lib/render/g4/caustic-controller.ts`: both-keep option declarations
  (`spectral?: CausticJob['spectral']` from WS8 and `capacity?: OpticalCapacity` from WS6).
  WS8 outcome/identity/U threading auto-merges.
- `apps/editor/tests/lib/render/g4/stage-6a-worker-harness.ts`: both-keep test options
  (`spectral?` from WS8 and `allocationPlanExponent?` from WS6).
- `apps/editor/src/lib/render/g4/caustic-producer.ts`: WS6 replaces the producer body with
  wrapper calls into `ws6-caustic-continuation.ts`; WS8 spectral/U changes live in the
  replaced body. This is a real kernel port, not a mechanical conflict: the WS6
  `ws6-caustic-continuation.ts` kernel is RGB-only.

Required WS6 kernel ports (exact seams):

1. **Canonical spectral contract and plans:** `ws6-caustic-continuation.ts` imports
   `CAUSTIC_BASIS` at lines 124, 260, 1325 and 1815, and calls `planForSource` (RGB
   `rgbUnits()`, `spectrumKey: 'rgb-linear-rec709'` in `caustic-producer.ts:652-700`). It
   hardcodes `spectral: { mode: 'rgb-control' }` at lines 1134, 1170 and 1276,
   `basisKey: basisLayoutKey(CAUSTIC_BASIS)` at 2095,
   `expectedChannelUnits: ['rgb', 'rgb', 'rgb']` at 2142; `buildProducerSnapshot` also uses
   RGB `fieldUnits` (`caustic-producer.ts:608-637`). Consume `DEFAULT_SPECTRAL_BASIS`,
   `DEFAULT_SPECTRAL_SAMPLING`, `DEFAULT_SPECTRAL_PRODUCTION_CONTRACT` /
   `createSpectralProductionContract`, `spectralSourceUnits()` and the canonical sampling
   plan (`units: DEFAULT_SPECTRAL_BASIS.units`, full-domain sampling 380-780 nm with
   `expectedLane: 0`, `spectrumKey: 'spectral-dual-rec709'`; transport/recipe spectral
   `{ mode: 'full-domain-sampling', spectralBasisId: 'g3-dual-rec709-v1', measureTag:
   'radiometric-extensive' }`) for the default mode. Keep `rgb-control` only as an
   explicitly labelled comparison control.
2. **Raw store, covariance and reconstruction:** `storeMomentBytes = rawStoreMomentBytes(...)`
   at `ws6-caustic-continuation.ts:2068` already matches the packed covariance formula
   (`8(L+domains)(D+D(D+1)/2)` per source/replicate, lines 254-263) and must use the active
   signed D=3 basis dimension, not RGB `CAUSTIC_BASIS`. Pass `DEFAULT_SPECTRAL_BASIS.layout`
   to both pilot and production `createRawMeasureStore` (lines 1325, 1815), pass
   `spectralDualMap: projection` (as WS8 producer `caustic-producer.ts:1474-1480`) and
   `channelSignedness: basis.channels.map((channel) => channel.signed === true)` to
   `resolveRawReceiverFieldFromReaderCooperative` (WS6 ~line 1961; currently omits both).
   `ws6-reconstruction.ts` / `buildWs6ReconstructedField` already supports signed lanes via
   `nonnegative: raw.channelSignedness[channel] !== true`
   (`caustic-producer.ts:853-857`); preserve that path. Replace hardcoded `3 * 8 * 2` field
   sizing at `ws6-caustic-continuation.ts:265-273,840,1000` with basis dimension/units; pass
   `spectralFirst: true` to the RHS request so WS8 signed-lane support in `caustic-rhs.ts`
   activates. The report must include `spectral`, `receiverFamilies`, `casterAdmission` and
   `transmissionFallback`, as the WS8 producer does.
3. **U event storage, collector and relight:** add `createProductionUCollector`
   (`production-u-store.ts`) from `mesh`, `bindings`, `leafPatchKeys`,
   `shadingByMaterialId`, `spectralMode`, `basisKey`, `snapshotKey`, `partitionGeneration`,
   `sourcesKey`, `maxEvents`; invoke the `onClosedRoot` callback on every forward path and
   ordered-prefix replay path. The WS6 kernel uses `executeForwardRange` at lines 1343 and
   1861 and direct `traceForwardRoot` at lines 1186 and 1295; all four need the collector
   callback or equivalent replay handling. Build once after forward with `totalRootsBySource`;
   attach `uStore` and `uExpectedIdentity` to the candidate; add labels `u-store-built` or
   `u-store-withheld:<reason>`; report `uStoreEntries/Events/Bytes/WithheldReason/WithheldLeaves`.
   On a U-active gain edit, skip retained-field acquisition (`relight-replay`,
   `relight-replay-u-receiver-store-required`, `missReason:'u-receiver-store-required'`),
   replay forward and rebuild or scale U; refuse `relight-u-receiver-store-required` on the
   recombined branch. Extend relight transport key v3 with spectral identity (WS8 does).
   Charge actual U store bytes through `timelineLease.trueUp` across remaining phases and
   atomic swap (WS8 producer `caustic-producer.ts:1560-1580`); resident generation bytes
   include `payload.uStore` (`resident-generation.ts:304`). Preserve `spectralFirst`,
   `uExpectedIdentity`/`uStore` and `dispersiveReplay` through WS6 delivery and
   `installPublishedOutcome`; flow controller option `spectral` to `CausticJob.spectral`.
4. **Merge order decision:** WS8 does not duplicate WS6's ordered-prefix/adaptive kernel.
   Either WS6 consumes the WS8 producer helper seams above into `ws6-caustic-continuation.ts`
   before merging, or WS6 merges first and WS8 ports its spectral/U changes onto the WS6
   kernel. Resume WS8 only after that kernel seam is agreed or WS6 has landed.

### WS1 admission and transport interfaces required

Checked WS1 PR #632 head `c83041bd5` (draft; no chord dispersion):

- **Admission already present:** `scanCausticCasters(scene, shading)` returns `CasterScan`
  `{ kind: 'casters' | 'none', casters, maxRoughness, dielectric, admission:
  CausticCasterAdmission[] }`; each record is `{ caster, kind: 'specular' | 'dielectric',
  occurrencePath, revision, materials, admitted, reason }`. A dielectric occurrence is
  admitted only when `occurrence.solid.status === 'qualified'`; refused casters keep their
  own reason and do not withhold other casters. Report carries `casterAdmission` and
  `transmissionFallback: 'preview-approx-transmission' | null`; labels include
  `dielectric-caster-active`, `caster-refused:<reason>` and `preview-approx-transmission`.
- **Query and transport already present:** `optics/types.ts` has `DielectricPolicy =
  'refuse' | 'g4-owned-zero' | 'chord'`, `Query.incident/segment.dielectrics?`, nearest
  `ignoreRefusedDielectrics?` and `QueryResult.dielectric?: DielectricQueryInfo { policy,
  crossings, media, g4Owned, caster, tir }`; `optics/query.ts` exports
  `dielectricSceneSignature(scene)` and `casterRevision(hit)`; `forward-scattering.ts`
  `initForwardMediumStack` uses `ignoreRefusedDielectrics: true` and
  `scatterForwardDielectric` accepts `lambdaNm` and returns `bsdfWeight`;
  `forward-walk-handlers.ts` consumes dielectric boundaries; `forward-aperture.ts` exports
  `createSkyCasterGuide` / `SkyCasterGuide` consumed by `forward-emission.ts`.
- **Required for WS8 to replace fail-closed dielectric admission** (`ordinary-partition-unqualified`,
  `dispersive-caster-ws1-admission-unavailable`): WS1 must land and WS8 must adopt WS1's
  `scanCausticCasters` admission semantics (qualified dielectric casters admitted;
  per-caster `revision`/`materials` in the caster and invalidation key) instead of WS8's
  current `kind: 'dielectric'` fail-closed scan. WS1 chord currently uses sodium-D IOR and
  RGB-like transmittance; D1 exchange uses RGB mean chord transmission; rough-sheet routing
  to G4 is incomplete. WS8 needs a wavelength-parameterized chord/D1 path (or an explicit
  replay interface) that returns selected wavelength, spectral weights and
  `DielectricQueryInfo`, plus production reference agreement for spectral chord/prism
  ordering. Until then WS8 keeps dielectric scenes fail-closed and never wires
  `preview-approx-transmission` as physical input. Consume
  `dielectricSceneSignature(scene)` and caster revision/material changes in the WS8 relight
  transport key/replay identity (current WS8 key v3 has spectral identity only); drive
  `EyeDispersiveReplayInput { quadrature: DispersiveEyeQuadrature; incoming:
  CommonNodeSpectralField; suffix: CommonNodeSuffixResponse }` from validated replay data
  through candidate/publication/trace/runtime/eye; add wavelength-dependent invalidation
  tests and production reference agreement against WS1. No competing dielectric transport
  path or speculative interface is added.

### WS8-specific QEI witnesses and prerequisites

QEI worktree (read-only, clean head `b50543b4a`) has phases, `CAPABILITIES` (only
`ws6-correct`, `landed: false`), witnesses for WS1/WS6/WS0/WS4/WS5 and lanes
`ws1-preview | ws1 | integrated`. Its `OBLIGATIONS` keeps `ws7.final-tree-integrated-journeys`,
`ws7.m2-capacity-responsiveness-watchdog` and `ws8.spectral` outstanding. The QEI README in
the QEI worktree gives the WS8 adoption path: add a witness to `witnesses.mjs` and a `capabilities.json`
entry, regenerate `inventory.json`, and remove `ws8.spectral` from `OBLIGATIONS`. Proposed
WS8-specific mounted witnesses (owner WS8, new `ws8` lane; apply these adoption steps when
the QEI owner is ready):

1. `ws8.spectral-first-publication` (context independent; phases `caustic-terminal-stage` /
   `collect-full` and preview equivalent; capability `ws8-spectral` [owner WS8, source PR
   #638, `landed: false` until merge]): report.spectral
   `{ mode: 'spectral-first', basisId: 'g3-dual-rec709-v1', dimension: 3, measureTag:
   'radiometric-extensive', samplingKey non-empty, responsePolicy:
   'spectral-first-display-projection' }`; labels `spectral-first`, `linear-spectral-first`,
   `display-projection-e2` and no `rgb-control`; generation/publication carries
   `spectralFirst: true` (descriptor); signed storage accounting present; single E2 display
   projection; existing `g4.*` finite/additive channel gates reused. Prerequisite: QEI
   already captures `casterAdmission` in `control.ts` `waitSettled` and `mounted.mjs`
   `readLifecycleState`/`baselineCaustic`; the report/lifecycle capture must additionally
   expose `spectral`, `receiverFamilies`, U memory/identity and generation
   descriptor/publication fields (`causticLifecycleSummary.lastReport` lacks them today).
   Mounted `noDielectric` is the valid scene while glass scenes are WS1-blocked.
2. `ws8.explicit-u-publication` (context independent; requires a mounted scene with an
   accepted non-metallic U receiver family, coupled-dielectric-diffuse or
   charlie-sheen-layered; capability `ws8-spectral`): receiver family report has
   `qualified: true`, `transport: 'exact-u-events'`; no metallic misclassification; labels
   `u-store-built`; memory `uStoreEntries > 0`, `uStoreEvents > 0`, `uStoreBytes > 0`,
   `uStoreWithheldReason === null`; generation descriptor `uExpectedIdentity` matches the
   store; publication label `u-store-bound`; G4 channels finite/additive with
   `explicitU.nonzero > 0` and `explicitU.sum > 0`, no refused U pixels. Prerequisite: QEI
   mounted fixture must add an accepted U receiver scene and expose U memory, identity,
   publication labels and channels; existing exhibition U materials are metallic
   mirror/brass (withheld), so the existing fast-test overlay is not mounted.
3. `ws8.u-gain-replay` (context canonical; phases `journey-skyGain`/`journey-skyEdit` or a
   dedicated WS8 gain journey; capability `ws8-spectral`): U-active gain edit reports
   `relight-replay`, `relight-replay-u-receiver-store-required`,
   `missReason: 'u-receiver-store-required'`, `forwardSkipped: false`, rebuilt U store
   entries/bytes > 0, explicitU nonzero, no stale U identity; non-U spectral gain edit
   retains (`relight-retained` / forward skipped) only when spectral keys match; spectral
   mode or replay change invalidates and replays. Prerequisite: a mounted journey must edit
   a scripted diffuse source gain on a U-active scene (existing `journey-skyGain` varies
   sky; confirm or add journey) and capture relight report/replay labels/U memory.
4. `ws8.dispersive-admission-replay` (context independent; blocked; capabilities
   `ws8-spectral`, `ws1-dielectric` [owner WS1, source PR #632, `landed: false`] and
   `ws6-correct` if run on the WS6 kernel): full dielectric scene admits qualified
   dielectric casters (`casterAdmission` admitted records, `dielectric-caster-active`, no
   `dispersive-caster-ws1-admission-unavailable` / `ordinary-partition-unqualified`),
   `transmissionFallback: null` when G4 qualified; publication carries validated
   `dispersiveReplay` and the replay key includes dielectric signature and caster revision;
   wavelength/medium edit invalidates and replays; production reference agrees with WS1.
   While unavailable, QEI records `outstanding` through pending capabilities, not fail or
   waiver. Prerequisite: WS1 wavelength-dependent chord/transport interface and WS8
   admission wiring merged; QEI harness must expose `dispersiveReplay`/invariant labels and
   a dielectric medium-edit journey.

**Distinction from final WS7 integrated obligations:** these four witnesses are WS8-owned
slices (spectral-first publication, explicit U, U replay/invalidation, dispersive
admission/replay). They do not replace WS7's two QEI `OBLIGATIONS`:
`ws7.final-tree-integrated-journeys` (integrated lane at acceptance tier on the final
merged tree with WS1, WS4, WS5, WS6-correct and WS8 landed) and
`ws7.m2-capacity-responsiveness-watchdog` (physical floor-M2 capacity, responsiveness and
watchdog qualification outside the mounted runner). They also do not replace the full
mounted WebGPU-exclusive campaign, exclusive M2 qualification slot, paired quiet-session
latency and physical footprint/vmmap measurements, or independent acceptance of PR #638.
QEI `integrated` lane/WS7 sign-off remains outstanding; WS8 witnesses are inputs, not final
acceptance.

### Preserved references and artifacts

- Existing independent references stay authoritative and are not rerun or duplicated for
  this checkpoint: accepted Stage 4c E14 independent dispersive reference and
  E9/E11/E12/F3/F4/F8/F13/H2/U1/U3/U4 (prism ordering, suffix/replay, exact response and
  covariance parity) in `stage-4c-qualification.test.ts`; `stage-3b-eye-transport.test.ts`;
  `stage-6b-ws8-spectral.test.ts` (16); `spectral-contract.test.ts` (7);
  `u-receiver.test.ts` (9).
- Clean G4 fast-suite evidence at `575280a16`: 61/61 files, 508/508 tests passed, 148.33 s
  (`--maxWorkers=2`). This checkpoint changes docs and removes one redundant
  delivered-outcome field; it does not repeat the fast suite. Focused checkpoint checks:
  33/33 tests (`stage-6b-ws8-spectral`, `stage-6b-ws3-resident-generation`,
  `stage-6b-ws3-production`) and `npm run check` 0 errors / 17 pre-existing warnings.
- QEI mounted harness and evidence conventions are preserved; the QEI worktree is read-only
  at clean head `b50543b4a`, so no QEI files were changed. Existing WS1/WS6/WS0/WS4/WS5
  witnesses and `ws1-preview`/`ws1`/`integrated` lanes stay intact; `ws8.spectral` remains
  in `OBLIGATIONS`; WS8 additions above are proposals for the QEI owner.

## Resume conditions (exact)

Resume WS8 only when all applicable conditions are met; otherwise keep PR #638 open and
parked:

1. **WS1 ready:** PR #632 is merged or its exact admission/transport interfaces above are
   available on the integration base, including wavelength-dependent chord/D1 transport,
   `dielectricSceneSignature`/caster revision invalidation inputs and a production spectral
   reference; WS8 can replace fail-closed dielectric withholding with WS1 admission and
   prove wavelength replay, invalidation and reference agreement.
2. **WS6 ready:** the shared kernel seam is settled (WS6 ports the canonical spectral/U/
   capacity/relight seams into `ws6-caustic-continuation.ts`, or WS6 lands and WS8 rebases
   onto it); remaining mechanical conflicts (controller `capacity` + `spectral` options,
   worker-harness `allocationPlanExponent` + `spectral` options) are resolved by keeping
   both; no RGB-only default or RGB expected units remain on the production spectral path.
3. **QEI ready:** follow the QEI README adoption path: declare the WS8 witness(es) in
   `witnesses.mjs`, add `ws8-spectral` and `ws1-dielectric` capability entries to
   `capabilities.json`, regenerate `inventory.json`, and remove `ws8.spectral` from
   `OBLIGATIONS` when the WS8 witnesses are declared/qualified. QEI must expose mounted
   observations (`report.spectral`, `receiverFamilies`, U memory/identity, relight replay,
   generation descriptor/publication labels, with `casterAdmission` already captured) and
   add a U receiver mounted fixture (plus dielectric medium-edit journey when WS1 is ready).
   Only then run mounted WS8 witnesses; do not run a full mounted campaign or exclusive M2
   qualification before these prerequisites and WS7 scheduling.
4. **Acceptance:** independent acceptance and WS7 final integrated obligations remain
   outstanding; PR #638 stays open and unmerged until then.
