# G4 Stage 6b · WS8 spectral-first production integration

**Status: implementation and focused verification on branch `feat/g4-stage-6b-ws8-spectral`
(PR #638, from `origin/main` `a7c1a6ee1`). Not merged; independent acceptance, mounted
WebGPU-exclusive qualification and the independent audit remain outstanding. WS1 dielectric
transport/admission is not merged; dispersive caster admission is not claimed.**

This record covers the WS8 scope: the canonical spectral contract handoff to WS6, production
spectral-first transport/composition/display projection with labelled RGB control, signed
spectral lanes through RHS/D1, accepted Stage 4c receiver families, spectral-first-only
labelled terminal fallback, dispersive replay publication/runtime hook, spectral gain reuse
and invalidation, and spectral-versus-RGB resource measurements on the mirror fixture.

## Evidence class and boundary

| Item | Value |
| --- | --- |
| Contract handoff | `apps/editor/src/lib/render/g4/spectral-contract.ts`, `docs/plans/t2-light-and-form/ws8-spectral-contract.md`; posted to WS6 PR #637. |
| Production paths | Real V1 mirror fixtures (`stage-6a-fixtures.ts`) through `produceCaustic` on the D1-coupled route; composition via `composeCausticSample`; publication/trace runtime via `buildCausticPublication` / `buildCausticTraceRuntime`; relight store via `createCausticRelightableStore`. |
| Focused regression coverage | `spectral-contract.test.ts` (7), `stage-6b-ws8-spectral.test.ts` (9), `stage-6a-producer.test.ts` (14), `stage-3c-composition-policy.test.ts`, `stage-3c-publication.test.ts`, `stage-4c-qualification.test.ts`, `stage-6b-ws4b-production.test.ts` (14), `stage-6b-ws4b-relightable.test.ts` (12), plus targeted publication/resident runs. |
| Static checks | `npm run check`: 0 errors, 17 warnings in untouched files. |
| Measured | Producer phase timings, wall elapsed time, store moment bytes, ledger peak bytes, shared D1/field/receiver bytes on the mirror fixture. |
| Analytical / accepted references | Neutral composition parity, display projection, signed-lobe preservation, gain proportionality/frozen reuse, replay/suffix invalidation, packed covariance sizing; Stage 4c accepted obligations E9/E11/E12/E14/F3/F4/F8/F13/H2/U1/U3/U4 rerun green (including neutral parity, prism ordering, independent dispersive reference, suffix/replay, receiver families). |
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

### Production integration (priority 2)

| Area | Module(s) | Behavior |
| --- | --- | --- |
| Mode selection | `caustic-producer.ts` | Default `spectral-first`; explicit `rgb-control` only as labelled comparison control. Report carries `spectral {mode,basisId,basisKey,dimension,measureTag,samplingKey,responsePolicy}` and `receiverFamilies`. |
| Plan and sampling | `caustic-producer.ts` | Plan uses `spectralSourceUnits()` (`coupled-lanes`), full-domain sampling 380–780 nm expected lane 0, `spectrumKey: 'spectral-dual-rec709'`, `spectralDualMap` display projection. RGB keeps `CAUSTIC_RGB_BASIS`, RGB units and `spectrumKey: 'rgb-linear-rec709'`. |
| Storage accounting | `spectral-contract.ts`, `caustic-producer.ts` | Spectral-first preflight and exact store sizing use `spectralStorageSizing({dimension:3, leaves, domains, sources, replicates})` (raw moments + packed covariance). RGB control keeps legacy replicate/source storage. Field reports signed channels and units. |
| Signed lanes | `caustic-producer.ts`, `caustic-rhs.ts`, `diffuse/engine.ts`, `diffuse/engine-types.ts` | Explicit `spectralFirst`/`signedSpectral` gating permits signed field lanes and signed RHS/incident linearly; legacy signed `responseByCell` rejection remains fail-closed (Stage 4c E11). RHS labels `spectral-first-rhs` / `signed-spectral-lanes-preserved`. |
| Composition | `composition-policy.ts` | Linear signed channels accumulate without clamping; single labelled E2 display projection (`display-projection-e2`) attached at output; `signed-negative-lobe-preserved` when negative lobes exist. |
| Terminal suffix | `composition-policy.ts` | Under `spectralFirst`, terminal approximation is accepted with labels `terminal-fallback` and `terminal-approximation-composed`, keeps `qualified:false`, and composes contributions additively (no double count). Legacy path still refuses ordinary-only. |
| Receiver families | `receiver-families.ts`, `caustic-producer.ts` | Production shading classifies to `lambert-uncoupled` (Q, `spectral-lambert`), `coupled-dielectric-diffuse` (U, coupled query), `charlie-sheen-layered` (U, Charlie query) and validates through `createResponseDescriptor`. Only the Lambert Q response is currently applied by production RHS/Q transport (`transport: lambert-q-rho`); the accepted Stage 4c U families stay descriptor-valid but fail closed (`qualified:false`, `transport:not-wired`, `u-receiver-response-not-wired-in-production`) until the explicit U response path is wired. Non-conforming shading (for example metalness ≠ 0) stays `receiver-family-withheld`. |
| Signed Q response | `q-receiver.ts` | Under `allowSignedResponse` (set from `trace.spectralFirst`), signed field cells and signed bounce lanes are accepted and preserved without clamping; negative lobes keep `signed-negative-lobe-preserved`/`linear-spectral-first` labels. Legacy RGB gating still rejects signed bounce/field lanes fail-closed. |
| Dispersive hook | `publication.ts`, `resident-generation.ts`, `transport/host.ts`, `eye-transport.ts` | `EyeDispersiveReplayInput` carries through candidate, resident candidate, trace input/reference/runtime, resident publication version key, resident runtime key and eye transport sampling. Dielectric scenes remain fail-closed `ordinary-partition-unqualified` with `dispersive-caster-ws1-admission-unavailable` until WS1 admission/transport merges. The injected payload is a typed pass-through hook, not a newly validated WS1 dispersive transport record. |
| Gain reuse | `relightable-store.ts`, `caustic-producer.ts` | Relight transport key v3 includes spectral identity (`spectral-dual-rec709` vs `rgb-linear-rec709`). Same-mode gain edits reuse retained field; spectral-mode change invalidates and replays. |
| WS2 navigation | `navigation-display.ts` | Navigation bank consumes signed spectral-first fields/readback by projecting each triple once to nonnegative E2 display RGB, labels `linear-spectral-first` + `display-projection-e2`, and fails closed on non-finite or infeasible luminance; RGB generations keep the existing nonnegative validation path. |
| Lifecycle/publication | `caustic-controller.ts`, `resident-generation.ts`, `optics/scene-host.ts`, `publication.ts` | `spectralFirst` threads through controller identity/candidate, resident descriptor/initial options and scene-host outcome; `dispersiveReplay` threads through publication trace runtime and runtime options hash. |

## Verification evidence

Focused commands run from `apps/editor` in the WS8 worktree:

- `npx vitest run --mode fast tests/lib/render/g4/spectral-contract.test.ts tests/lib/render/g4/stage-6b-ws8-spectral.test.ts`
  → 15 passed.
- `npx vitest run --mode fast tests/lib/render/g4/stage-6b-ws8-spectral.test.ts`
  → 9 passed (spectral-first report/labels/signed storage, RGB control, neutral composition
  parity, signed negative-lobe preservation, terminal fallback, receiver families, replay
  hook, spectral gain reuse/invalidation, spectral-vs-RGB measurement).
- `npx vitest run --mode fast` on `stage-4c-qualification.test.ts`, `spectral-contract.test.ts`,
  `stage-6b-ws8-spectral.test.ts`, `stage-6a-producer.test.ts`,
  `stage-6b-ws4b-production.test.ts`, `stage-6b-ws4b-relightable.test.ts`,
  `stage-6b-ws3-resident-generation.test.ts` → 78 passed total; producer+composition pair
  → 30 passed. Publication/resident/composition subset → 59 passed.
- WS2 navigation: `stage-6b-ws2-production.test.ts` + `stage-6b-ws2-review.test.ts` → 10 passed.
  The accepted Q × response parity test runs on the labelled RGB comparison control; the
  production-default spectral-first navigation path runs in the invalidation/lifecycle test
  and asserts the `linear-spectral-first` / `display-projection-e2` labels while installing
  and withdrawing banks.
- WS6-measure: `stage-6b-ws6-measure.test.ts` → 13 passed. Its RGB calibration runner pins
  `produceCaustic` to the labelled `rgb-control` comparison path for bit-identical parity;
  production default remains spectral-first.
- Full `tests/lib/render/g4` fast run: 489 passed, 8 skipped (Stage 5c qualification hook
  under concurrent CPU load), 4 failed (WS2 production parity, WS2 review timeout, Stage 5c
  qualification hook timeout, WS6-measure RGB parity). After the fixes above, the affected
  WS2 production/review tests pass (10/10), WS6-measure passes (13/13), and Stage 5c
  qualification passes alone (8/8). The WS2 parity/review fixes also rely on the display
  projection and labelled-control pin described here.
- `npm run check` → 0 errors (17 pre-existing warnings in untouched files).
- Audit corrections verified: WS8 suite is 10 tests (added signed Q-provider negative-lane round-trip and replay-version invalidation); `stage-4c-qualification.test.ts` 12 passed, `spectral-contract.test.ts` 7 passed, composition policy 16 passed. Combined targeted run: 95 passed, 1 WS2-review timing assertion (`144 ms < 100 ms`) failed under concurrent CPU load; it passed alone earlier and is rerun alone.
- Audit hardening: terminal fallback forces `qualified:false` even when the eye sample claims `qualified:true`; resident publication version includes `dispersiveReplay`; `spectralResponseDescriptorKey` delegates to the existing Stage 4a/4c `responseDescriptorKey`; zero-gain proportionality requires exact zero lanes; `spectralReplayMatches` now reports optional material/frame/stored-gain/geometry/coverage/proposal invalidation causes when present; stale moment-size docs updated.

### Spectral versus RGB measurement

Measured inside `stage-6b-ws8-spectral.test.ts` on the mirror fixture with budget
`{replicates: 2, rootsPerReplicate: 128, cellSizeM: 0.25}` (528 leaves, 1 source; not a
qualification benchmark):

| Quantity | Spectral-first | RGB control | Observation |
| --- | --- | --- | --- |
| Producer wall elapsed | 504.9 ms | 357.5 ms | One small-budget sample; earlier run 418.4 ms vs 284.5 ms. Timing is noisy; no speedup claim. |
| Producer phase `forward` | 124.2 ms | 78.8 ms | RHS/solve are comparable; phase timing includes shared receiver work. |
| `storeMomentBytes` | 76,320 B | 50,688 B | 1.51×: D=3 signed moments + packed upper covariance vs legacy 2×3 replicate/source storage. |
| `ledgerPeakLiveCpuBytes` | 414,880 B | 414,080 B | Peak dominated by shared receiver/D1 data; +800 B in this sample. |
| D1 retained / peak bytes | 556,148 / 601,560 B | 556,148 / 601,560 B | Shared D1 solve unchanged by spectral mode at this fixture. |
| Receiver accounted bytes | 966,004 B | 966,004 B | Shared receiver mesh/wrapper; unchanged. |
| Reconstructed field bytes | 76,032 B per D=3 | 76,032 B per D=3 | Legacy RGB also uses dimension 3; spectral lanes carry signed units. |
| RHS resident / capacity peak | 21,120 B | 21,120 B | Shared at coarse fixture. |
| Transport bytes modeled | 993,272 B | 993,272 B | Coarse fixture dominated by shared payload. |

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
- **Dispersive transport:** WS1 physical dielectric admission/transport is not merged (draft
  PR #632 and its evidence states no chord dispersion yet). WS8 provides the replay hook and
  keeps dielectric scenes fail-closed; no dispersive production admission or new independent
  dispersive reference is claimed. Accepted Stage 4c E14 evidence remains the dispersive
  reference.
- **Receiver families:** production classification fails closed for shadings outside the
  accepted three families (for example metallic mirror shading is reported
  `receiver-family-withheld`), rather than silently mapping it to a non-metal family.

## Remaining obligations

1. Independent audit (`freebuff-auditor`) and fixes for named issues; rerun affected checks.
2. WS1 integration once dielectric admission and physical transport merge (draft PR #632):
   wire admitted glass caster transport into the spectral path and validate dispersive
   replay against the WS1 contract, then retire the fail-closed label for admitted casters.
   WS8 keeps dielectric scenes fail-closed and does not claim dispersive production
   admission; accepted Stage 4c E14 evidence remains the independent dispersive reference.
3. WS6 integration against the canonical contract (PR #637) and reconciliation of shared
   producer/forward/receiver edits.
4. Accepted Stage 4c U receiver families (`coupled-dielectric-diffuse`,
   `charlie-sheen-layered`): descriptors and classification are validated and reported, but
   production RHS/Q transport still applies only the Lambert diffuse response. Wiring the
   explicit U response evaluation through production eye/RHS is outstanding and is not
   claimed as complete; non-conforming shadings remain withheld.
5. Mounted G4 qualification on WebGPU-exclusive hardware, coordinated with WS1/WS6; no final
   integrated qualification is claimed from isolated tests.
6. Full `tests/lib/render/g4` fast suite run after the audit fixes is not repeated; the
   earlier full run and targeted reruns are recorded above.
