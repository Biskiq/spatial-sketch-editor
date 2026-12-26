# G4 Stage 1 · Reconciled foundation & Stage 1b qualification candidate

**Stage 1b candidate checkpoint on PR #588 (continuing from Stage 1a head `91a7599098cc01e7d305180869b897a266b5c8ef`).**

- **Stage 1a narrow qualification disposition (coordinator findings):** 39/40 independent comparisons
  passed with zero disagreements; 12/12 source mutation controls distinguished incorrect
  implementations; 14/14 mathematical identities and 26/26 analytical negative controls passed;
  fresh repository certification passed. The reconciled five-authority architecture (exact 32
  modules under `apps/editor/src/lib/render/g4/`) is accepted.
- **Preserved Stage 2b obligation:** The sole outstanding Stage 1a observation—**pilot-only
  provisional publication**—is explicitly deferred to **Stage 2b** alongside its actual consumer.
  Pilot and training data remain excluded from independent `RawMeasureStore` measurement.
- **Stage 1b independent physical qualification:** Adds reproducible L0 F2 scene manifests, a
  standalone Python 3 stdlib FP64 physical reference (`https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/g4-stage-1b/reference/g4_stage1b_reference.py`,
  zero shared code with TypeScript/Three/BVH/`render/g4`), tagged transport witnesses, and **19**
  discriminating Stage 1b mutation controls across W1–W8 (**37/37 independent FP64 checks passed**,
  **19/19 Stage 1b mutants killed** = 17 observation-payload + 2 L0 geometry-export, 0 survivors;
  12 actual runtime source mutations remain under coordinator custody in the Stage 1a acceptance
  package). A7 emissive-proxy producer admission is explicitly deferred to **Stage 2a** (reference
  expectation retained in Stage 1b), and W6 two-patch radiosity enforces exact area-weighted
  exchange reciprocity (`A = [1, 3]`, `F = [[0, 0.6], [0.2, 0]]`, `A_0 F_{01} = A_1 F_{10} = 0.6`)
  with a reciprocity-violation negative control (`W6-M19`). Zero new production modules and zero
  Stage 2 producers, reconstruction, solver or publication machinery were introduced.

**Stop at the Stage 1 exit review.** Do not merge, enqueue, freeze the foundation unilaterally or
begin Stage 2. The separately held independent Stage 1a acceptance package remains under
coordinator custody outside this branch.

## Five retained authorities and observation interfaces

All retained modules live under `apps/editor/src/lib/render/g4/` (32 pure TypeScript modules
strictly within the five pre-Stage 2 authorities, zero `export *`, zero barrel `index.ts`, zero
withdrawn downstream authorities, zero imports from `apps/editor/src/` outside `render/g4/` except
the pinned `LAMBDA_MIN_NM`/`LAMBDA_MAX_NM` interval from
`apps/editor/src/lib/render/transport/spectrum.ts`).

| Authority | Modules under `apps/editor/src/lib/render/g4/` | Primary observation entry points |
| --- | --- | --- |
| Primitives, units & ownership | `contract.ts`, `payload.ts`, `units.ts`, `basis-layout.ts` | `encodeCanonicalTuple`, `freezeContract`, `safeMul`, `safeSum`, `createBytePayload`, `validateBytePayload`, `copyBytes`, `transferBytePayload`, `sameBytePayload`, `readSourceUnits`, `readFieldUnits`, `samePowerBasis`, `validateQualifiedUnitConversion`, `resolveUnitConversionFactor`, `createBasisLayout`, `validateBasisUnitsCompatibility`, `basisHasPowerChannel`, `resolveGain`, `applyGain` |
| 1 · Accepted domain | `snapshot.ts`, `reuse.ts`, `surface-address.ts`, `domain-validation.ts`, `domain.ts` | `createAcceptedSnapshot`, `acceptedSnapshotKey`, `snapshotCurrencyKey`, `sameSnapshotCurrency`, `sameSnapshotContentDigests`, `evaluateFoundationReuse`, `readSurfaceAddress`, `resolveHalfOpenScoreTie`, `validateDomainPartition`, `createAcceptedDomain` (`resolvePoint(addr, domainKey?, expectedPartitionGeneration?)`, `resolveLeaf(leafId, expectedPartitionGeneration?)`, `listLeafIds`, `listDomainKeys`) |
| 2 · Sampling plan | `random-coordinates.ts`, `sampling-plan-validation.ts`, `sampling-plan.ts`, `replay-verify.ts` | `createSamplingPlan` (`resolveDraw`, `isIntervalPlanned`, `deriveCoordinate`, `SpectralSamplingSpec`, `ProposalOrigin`), `validateProposalOrigin`, `launchIdentityKey`, `samplingPlanKey`, `randomCoordinateKey`, `launchDimension`, `bounceDimension`, `validateCheckedOrdinalIntervals`, `verifyReplayMetadata` |
| 3 · Incident history & quantity | `prefix.ts`, `path.ts`, `reverse-cut.ts`, `incident-normalization.ts`, `incident-spectral-binding.ts`, `incident-quantity.ts`, `incident-ancestry.ts`, `incident-history.ts`, `incident-ledgers.ts` | `advancePrefixFlags`, `prefixAllowsIncidentDeposit`, `initialForwardState`, `advanceForwardPhoton`, `mixedSpecularContinuationFactor`, `stepReverseCut`, `walkReverseCut`, `parseUniformPathWord`, `evaluatePathWordCut`, `normalizeFullDomainSample`, `normalizeSelectedStratumSample`, `normalizeStratifiedBundle`, `normalizeDiscreteQuadratureNode`, `validateLawLaneCorrespondence`, `validatePayloadAgainstPlan`, `admitClosedRootHistory`, `computeSensorLedgerPower`, `evaluateExclusiveLedger` |
| 4 · Range & raw measure | `moments.ts`, `measure-types.ts`, `measure-uncertainty.ts`, `measure-stage.ts`, `measure-read.ts`, `measure-store.ts` | `upperTriangleIndex`, `upperTriangleDiagonalIndices`, `outerProductUpperTriangle`, `checkedOuterProductUpperTriangle`, `expandUpperTriangleToFullMatrix`, `packFullMatrixToUpperTriangle`, `quadraticFormUpperTriangle`, `validateSecondMomentWitness`, `iidMeanCovariance`, `replicateMeanCovariance`, `evaluateDesignCovariance`, `findMissingDesignReplicates`, `createRawMeasureStore` (`commitRange`, `getCommittedCounts`, `deriveReplayMetadata`, `readRawMeasure`, `readDomainIntegral`, `tryCreateReadSnapshot`, `createReadSnapshot`, `release`, `isReleased`, `listResidentHandles`) |
| 5 · Ownership & reservation | `allocation-validation.ts`, `allocation.ts`, `ownership-residents.ts`, `ownership.ts` | `validateAllocationPlan`, `admitSimultaneousAllocation`, `evaluateAllocationPlan`, `isRegisteredResidentHolding`, `createOwnershipLedger` (`getStatus` with `peakReservedBytes`/`peakResidentBytes`/`peakLiveBytes`, `isCurrentSnapshot`, `advanceSnapshot`, `reserveRange`, `cancelReservation`, `releaseReservation`, `releaseResident`, `isResidentLive`, `inspectCommitRight`) |

## Qualification observation mappings (`surface.bound`, `raw.zero`, `raw.epoch`)

| Observation | Retained interface mapping | Status / boundary closed |
| --- | --- | --- |
| `surface.bound` | Partition validity against snapshot: `validateDomainPartition(partition, snapshot)` / `createAcceptedDomain(snapshot, partition)` (rejects mismatched `snapshotKey`, `coverageRevision`, `contactRevision`, `meshRevision`, `parity`). Generation-bound lookup: `domain.resolveLeaf(leafId, expectedPartitionGeneration)` and `domain.resolvePoint(address, domainKey?, expectedPartitionGeneration?)`; also `store.readRawMeasure({ support: { ..., expectedPartitionGeneration } })` and `store.readDomainIntegral({ expectedPartitionGeneration, ... })` returning `unavailable` with `reason: 'stale-partition-generation'` on mismatch. Snapshot currency: `createRawMeasureStore` rejects a stale `domain` relative to `ownership.isCurrentSnapshot`, and live reads return `unavailable` (`reason: 'stale-snapshot'`) after `ownership.advanceSnapshot`. | Existing partition/snapshot checks plus explicit `expectedPartitionGeneration` guard and stale-domain store-construction check closed in this pass. |
| `raw.zero` | Pilot/training refusal: `createRawMeasureStore` rejects every non-estimation purpose (`discovery`, `split-a`, `split-b`, `training`). Bounded truncation: `admitClosedRootHistory` / `commitRange` reject truncated roots unless `allowBoundedTruncation: true`; provisional stores return `unavailable` (`provisional-not-permitted`) unless `allowProvisional: true`, and when permitted return `status: 'provisional'`, `isSampledZero: false`, `omittedMassBound > 0`. Genuine measured zero: untruncated complete-design zero-deposit reads with at least one positive-gain source return `status: 'measured'`, `isSampledZero: true`, `omittedMassBound: 0`; zero-gain masked reads return `isSampledZero: false`. | Existing pilot/provisional gating plus fix preventing `isSampledZero: true` on provisional truncated reads or all-zero-gain masked reads. |
| `raw.epoch` | Estimation plans (`purpose: 'estimation' \| 'external-audit'`) validated by `readSamplingPlanSpec` / `createSamplingPlan` / `validateProposalOrigin`: reject `proposalEpoch === measurementEpoch` (`proposal-epoch-collides-with-measurement-epoch`); accept `proposalOrigin: { kind: 'analytic-fixed' }` or `{ kind: 'frozen-pilot', pilotPurpose, pilotMeasurementEpoch, pilotDesignEpoch, pilotRandomizationIds }` only when pilot epochs and randomizations are strictly disjoint from reported estimation (`self-fitted-estimation-epoch`, `shared-pilot-design-epoch`, `shared-pilot-randomization`); reject `{ kind: 'in-sample-fitted', fittedMeasurementEpoch }` for estimation (`self-fitted-estimation-epoch`) and verify `proposalOrigin` verbatim in `verifyReplayMetadata` (`replay-proposal-origin-mismatch`). Pilot/training plans remain free to fit in-sample and are refused from `RawMeasureStore`. | Genuine implementation gap closed in Authority 2 (`random-coordinates.ts`, `sampling-plan-validation.ts`, `replay-verify.ts`) and enforced at Authority 4 (`measure-store.ts`). |

## Retirement proof

Every premature downstream module from the `f3df22576` baseline remains deleted from
`apps/editor/src/lib/render/g4/`:

- **Withdrawn modules (re-entry only with first qualified consumer):**
  - Page codecs / packed storage (`field-page-validation.ts`) → Stage 2b/2c
  - Omnibus reconstructed field and general physical query (`reconstructed.ts`, `reconstructed-moment-validation.ts`, `field-query.ts`, `field-query-validation.ts`) → Stage 2b/2c/3a/3b
  - Speculative response span and family validators (`response.ts`, `response-types.ts`, `response-output.ts`, `response-span.ts`) → Stage 3/4a
  - Area-declaration overlap admission (`overlap.ts`) → Stage 2b/3a/5b
  - Placeholder D1 operator lease and factor cache (`operator.ts`, `operator-validation.ts`) → Stage 3a
  - Parallel worker message parser, attempt rotation and completion state machine (`protocol.ts`, `protocol-lifecycle.ts`, `protocol-tokens.ts`) → Stage 2c in existing `optics/protocol.ts`
  - Prospective render-purpose / playback masks (`coverage.ts`) and speculative downstream lifetime matrix (`lifetime.ts`, `lifetime-types.ts`, `lifetime-matrix.ts`) → Stage 2c/3c
  - Production experiment manifests (`experiment-definitions.ts`, `experiments.ts`) → moved to planning documentation below (`Stage 2c/3c feasibility bounds`)
- **Re-entered at Stage 3b with qualified consumers:** the standalone explicit U evaluator and
  store (`u-receiver.ts`, `u-receiver-types.ts`, `u-receiver-geometry.ts`,
  `u-receiver-event-validation.ts`, `u-receiver-validation.ts`, `u-receiver-eval.ts`) now
  serve the Stage 3b eye estimator and tests; eye walk/transport (`eye-walk.ts`,
  `eye-transport.ts`) and the primary Q readback provider (`q-receiver.ts`) are Stage 3b
  additions.
- **Re-entered at Stage 3c with qualified consumers:** physical publication, versioned
  binding, composition policy and pixel ownership (`composition-policy.ts`,
  `publication.ts`, `publication-binding.ts`) now serve the opt-in Stage 3c Host/Stage
  overlay path, shared capacity ledger and W7 qualification, with focused unit/integration
  tests and the `apps/editor/tests/e2e/g4-stage-3c/run.ts` runner.
- **Architectural guard (retired in Lean Engineering P3):** the G4 Stage 1a retirement boundary
  guard was retired; the withdrawn-module inventory above remains the reference for API re-entry.

## Dated evidence register

Date: **2026-12-15**. Status values: `proposed`, `witnessed`, `accepted`, `withdrawn`,
`deferred`. **"Witnessed" describes a local observation only; it never grants acceptance or stage
authority.** Acceptance requires independent qualification against the separately held suite and
a human Stage 1 exit review after Stage 1b.

| Item | Owner | Exact input / observable | Stage | Independent standard | Falsifier | Status | Evidence / test | Unavailable fallback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Canonical tuple, TOCTOU guard & byte ownership | `contract.ts`, `payload.ts` | `encodeCanonicalTuple`, `isPlainObject`, `freezeContract`, `createBytePayload`/`copyBytes` | 1a | Collision-free typed tuples; private byte copies; getter/buffer/collection rejection | Delimiter/null collision; getter-trapped TOCTOU input; caller mutation altering owned bytes | `witnessed` | `domain-and-primitives.test.ts`, `retained-core-corrections.test.ts` | Fail closed on read |
| Accepted domain & half-open support | `snapshot.ts`, `domain.ts`, `surface-address.ts`, `reuse.ts` | `createAcceptedDomain.resolvePoint`/`resolveLeaf` (`expectedPartitionGeneration`), `validateDomainPartition`, `sameSnapshotCurrency`, `evaluateFoundationReuse` | 1a | Exact `[uMin, uMax) × [vMin, vMax)` resolution across 2 domains; group `-1 ≠ 0`; ABA currency separation; generation-bound lookup & stale partition/snapshot rejection | Boundary tie misassignment, cross-triangle barycentric match, ABA content hit granting currency, stale `partitionGeneration` admitted, uncertain support forming density | `witnessed` | `domain-and-primitives.test.ts`, `qualification-corrections.test.ts` | `stale-partition-generation` / `stale-snapshot` / `ineligible-support` / `outside-domain-support` |
| Sampling plan, draw identity, independent proposal epoch, spectral membership & replay | `sampling-plan.ts`, `sampling-plan-validation.ts`, `random-coordinates.ts`, `replay-verify.ts` | `resolveDraw`, `launchIdentityKey`, `deriveCoordinate`, `SpectralSamplingSpec`, `ProposalOrigin`, `validateProposalOrigin`, `verifyReplayMetadata` | 1a | Launch identity excludes `proposalId`; independent frozen estimation (`proposalEpoch !== measurementEpoch`, disjoint pilot epochs/randomizations); `spectralSampling` & `proposalOrigin` bind plan/coordinate/replay; disjoint intervals across sequences | Proposal label buying a 2nd launch, in-sample-fitted or shared-pilot estimation plan admitted, missing/incompatible `spectralSampling`, overlapping sequences | `witnessed` | `sampling-path-and-history.test.ts`, `mutation-and-boundary-controls.test.ts`, `retained-core-corrections.test.ts`, `qualification-corrections.test.ts` | Refuse plan / draw / fail replay verification |
| Path cut & mixed continuation | `prefix.ts`, `path.ts`, `reverse-cut.ts` | `advanceForwardPhoton`, `mixedSpecularContinuationFactor`, `evaluatePathWordCut` | 1a | `S+` before diffuse with `C`/`T` transparent; `label-after-direction` `f_S\|cos\|/(q·p_S)`; per-link `T` preserved; ungated `U`; single `Q` per run | Sheet gate blocking `STQ`, duplicate `Q` on `SQQ`, gated `U`, dropped `p_S`, lossy `T` projection | `witnessed` | `sampling-path-and-history.test.ts`, `mutation-and-boundary-controls.test.ts` | Explicit refusal / uneligible arrival |
| Incident quantity, complete spectral normalization, unit compatibility & closed history | `incident-normalization.ts`, `incident-spectral-binding.ts`, `incident-quantity.ts`, `incident-history.ts`, `units.ts`, `basis-layout.ts` | 4 normalization laws, `validateLawLaneCorrespondence`, `validatePayloadAgainstPlan`, `resolveUnitConversionFactor`, `validateBasisUnitsCompatibility`, `admitClosedRootHistory` | 1a | Unconditional prefix gate BEFORE magnitude; exact plan ↔ law ↔ lane ↔ closed-history correspondence; exact algebraic weighting check; compatible physical units or explicitly qualified `W ↔ lm` conversion bound to observer/efficacy/spectrum | Incomplete bundle, duplicate lane, double-weighted/wrong weight, ancestry mismatch, `lm`/relative power entering `W` channel without qualified conversion | `witnessed` | `sampling-path-and-history.test.ts`, `mutation-and-boundary-controls.test.ts`, `retained-core-corrections.test.ts` | Reject history before commit |
| Atomic numerical commit, design-complete raw measure, provisional separation & sampling-law-aware uncertainty | `measure-store.ts`, `measure-stage.ts`, `measure-read.ts`, `measure-uncertainty.ts`, `moments.ts` | 3-phase atomic `commitRange`, `findMissingDesignReplicates` (`missingReplicates`), worked vertical example (`13/2`, `38/9`, `115/6`, jackknife `17/16`), `evaluateDesignCovariance`, `iidMeanCovariance`, `replicateMeanCovariance` | 1a | Complete numerical & memory staging before irreversible commit; every declared replicate of positive-gain sources must have `roots > 0` before `measured` / `isSampledZero`; provisional truncated & zero-gain reads never set `isSampledZero: true`; uncertainty bound to actual `samplingLaw` | Torn commit or consumed handle on overflow; incomplete multi-replicate plan reporting `measured` / `isSampledZero: true`; truncated zero reporting `isSampledZero: true`; IID covariance minted on RQMC/mixture/heterogeneous draws | `witnessed` | `joined-measure-and-ownership.test.ts`, `mutation-and-boundary-controls.test.ts`, `retained-core-corrections.test.ts`, `qualification-corrections.test.ts` | `pending` (`missingReplicates`) / `provisional` / zero state change / withhold uncertainty |
| Authoritative resident memory ownership & lifetime | `allocation.ts`, `ownership.ts`, `ownership-residents.ts`, `measure-store.ts` | `admitSimultaneousAllocation`, `createOwnershipLedger` (`reserveRange`, `advanceSnapshot`, `releaseResident`, `isResidentLive`, `getStatus`), `tryCreateReadSnapshot`, `store.release()`, `reader.release()` | 1a | Single authoritative lifetime binding storage, resident charge and observation availability across direct external `releaseResident`, sibling holdings, retained read snapshots, same-store vs cross-store `replacesResident` and explicit release; retiring charge drops backing storage synchronously | Readable measurement after external `releaseResident`; zombie sibling holding; cross-store replacement leaving prior store readable; over-capacity admission while prior holding remains resident | `witnessed` | `joined-measure-and-ownership.test.ts`, `mutation-and-boundary-controls.test.ts`, `retained-core-corrections.test.ts`, `qualification-corrections.test.ts` | `allocation-refused` / `store-released` / `snapshot-released` |
| Retirement of premature downstream APIs | `g4-foundations.md` | Retained module inventory and withdrawn API list above | 1a | Zero withdrawn files/exports; zero production consumers | Any surviving withdrawn module or hidden barrel | `witnessed` | Guard retired in P3; inventory recorded above | Withdraw the re-entry |
| Independent W1–W8 reference suite & L0 manifests (A1, E3, E7, E13, F6, I6; A7 reference expectation) | `https://github.com/Biskiq/spatial-sketch-editor/tree/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/g4-stage-1b` | 4 L0 F2 manifests (`furnace-plane`, `sealed-room`, `partition-plane`, `lf1-study` + F4 `study-l0` ABA replay), 37 independent Python 3 FP64 checks across W1–W8, 19 Stage 1b mutation controls (17 observation-payload including W6 reciprocity control `W6-M19` + 2 L0 geometry-export `L0-M17`/`L0-M18`; 12 actual runtime source mutations remain in coordinator Stage 1a custody) | 1b | Standalone Python 3 stdlib FP64 reference (exhaustive Möller–Trumbore, Gauss–Legendre quadrature aligned to `C¹` smoothstep knots, direct XYZ dual elimination, exact `Fraction` normalization/measure, 97,655-word forward/reverse automata, `(I−K)x=b` & area-reciprocal two-patch solve `A_0 F_{01}=A_1 F_{10}=0.6`, ABA/ownership state machine) | Any of 19 Stage 1b mutants surviving, non-reciprocal two-patch exchange, L0 audit/bounds error, SHA-256 drift between live candidate and committed Python FP64 reference | `witnessed` | `g4-stage-1b.test.ts`, `g4-stage-1b-parity.heavy.test.ts`, `evidence/l0-manifests.json`, `evidence/reference-comparison.json`, `evidence/mutation-evidence.json` | Hold Stage 1 exit review / Stage 2 |
| Emissive proxy exclusion producer admission (A7) | `forward-source-admission.ts`, `forward-emission.ts` | `admitForwardSources` counting G1 Area once, enforcing unique physical `sourceId` (`duplicate-source-id`), validating `storedGain`, independent power quantities (`scorePower`) and normalized emissive-mesh triangle geometry/measures, excluding linked Glow/proxy (`linked-fixture-proxy`), and withholding unnormalized or invalid meshes; admitted source generations are field-only, deeply frozen (`freezeContract`) and registered in a private `WeakMap` (`isRegisteredAdmittedForwardSource`), opaque sky closures are withheld explicitly as `unverifiable-sky-identity`, and all derived sampling structures (sky sampler, point proposal table, emissive CDF, rect/disc normals/areas, distant radiometry) are privately derived and cached by owned source identity rather than stored or accepted from callers | 2a | Exclusive normalized source emission ledger against Stage 1b A7 reference expectation | Duplicated `sourceId`, duplicated Glow/proxy launch power, invalid triangle area/normal/power, or unnormalized mesh emission admitted; caller-mutated candidate buffers or fabricated spread source with injected callables accepted | `witnessed` | `forward-sources-and-aperture.test.ts`, `forward-correctness-controls.test.ts` | Withhold unnormalized, invalid, duplicate or opaque-closure sky sources; refuse unregistered sources |
| Physical forward transport producer over V1 (A1, A2, A3, A4, A9, A10, C11, I1) | `forward-rng.ts`, `forward-aperture.ts`, `forward-source-admission.ts`, `forward-emission.ts`, `forward-scattering.ts`, `forward-surface-address.ts`, `forward-receiver-resolver.ts`, `forward-walk-handlers.ts`, `forward-transport.ts`, `forward-executor.ts` | Unconditional producer identity & recipe binding (`deriveForwardProducerRecipe` rejecting unregistered sources, deriving `physicalRecipeKey`, `samplingRecipeKey`, `proposalKey` and `pdfFamily` directly from actual admitted emitter contents including complete point profile tables and aperture area/launchDistance, complete `ForwardSkyField` data with explicit refusal of opaque closure skies, `OpticalScene` epoch/participant snapshot binding, `shading`, `fog`, `weather`, `rectEmitters`, admitted receiver-resolver descriptor, proposals, spectral mode and limits; `iid`-only sampling law), immutable validated generation snapshots (`validateForwardProducerBinding` deeply owns/clones transport inputs including a closure-backed immutable `ReadonlyMap` for shading and a narrow frozen executor view returned by `validatedForwardTransportContextFor` with no shading/resolver handle, refuses unregistered closure resolvers as `unqualified-receiver-resolver`, captures the admitted resolver and scene generation, and binds a WeakMap verification token; `traceForwardRoot` consumes that snapshot, rejects `scene-generation-changed` on epoch/map/index drift and applies per-ordinal planning/law checks on token reuse; `executeForwardRange` derives bounds and reservation plan from the validated context; global-mixture arms trace with their verified tokens), owned declarative receiver resolvers (`admitForwardSurfaceResolver` deep-clones/freezes spec into a private registry, closes only over that owned data, includes its canonical descriptor in `physicalRecipeKey`, and preserves `surfaceAddressFromOpticalHit` for admitted default/rule mappings), V1 published scene generations (`OpticalScene` exposes stable frozen read-only occurrence/index views without `refit`; `install()` clones occurrence wrappers before admission, freezes occurrence metadata/world/inverse/bounds/normal/materials/solid/record/mesh shells and public aperture/unqualified copies while V1-owned typed-array capture buffers and BVH internals remain immutable-after-install trust boundaries), independent physical units (`spectrumScale * powerConversion` applied once, no RGB-luminance power inference, coloured spectral integrals), V1 multi-group/triangle receiver correspondence distinguishing proven intentional exclusion from null resolver, nonexistent domain key, wrong chart/UV/triangle and invalid/stale/ambiguous/uncertain support (never `sampled-zero`), deterministic directional-hemispherical lobe accounting (VNDF specular quadrature, closed white furnace, Veach tilted shading-normal BSDF reciprocity, non-passive `R_D + R_S > 1` commitment refusal never publishing an exact measurement, exclusive terminal-flow breakdown), registered-store-layout allocation bounds (`computeConservativeForwardRangeBytes` / `computeForwardRangeMemoryBoundsForStore` deriving basis dimension from `getRegisteredStoreBasisLayout`, refusing unregistered stores, and modeling `O(B²)` deep histories, simultaneous staging/admission/commitment clones and accumulated replicate state), remaining V1 triangle budgets, `try/finally` reservation retirement, medium-stack probe-budget refusal, and fail-closed global-mixture control | 2a | Analytic Fresnel/Beer/fog/quadrature references, independent 2D branch-integral & coloured spectral quadrature, closed furnace, Veach adjoint reciprocity, Stage 1 `admitClosedRootHistory`/`RawMeasureStore`/`OwnershipLedger` contracts | Same-ID/same-gain physical emitter, unregistered/fabricated source or injected executable closure, off-axis sky, opaque sky closure, candidate buffer mutation after admission, passive shading/fog/weather/rectEmitter/scene or live context/resolver/aperture/limits mutation after validation, mid-range scene generation drift, proposal substitution, misattributed source/gain/law, RGB-luminance power fabrication, double unit scaling, null/unknown-domain/wrong-chart correspondence turning into `sampled-zero`, non-passive surface publishing an exact measurement, underdeclared basis-dimension, deep-history or accumulated-replicate reservation or unregistered store or leaked lease on throw, refused root counted as miss in global mixture | `witnessed` | `forward-sources-and-aperture.test.ts`, `forward-transport-physics.test.ts`, `forward-correctness-controls.test.ts` | Refuse mismatched, unregistered, unverifiable-sky, scene-generation-changed, unresolved, truncated, non-passive, unregistered-store or over-budget ranges |
| Pilot-only provisional publication | Stage 2c consumer (deferred from 1a) | Provisional publication of pilot-only discovery state without contaminating independent estimation | 2c | Separate pilot publication boundary preserving exclusion of pilot/training data from independent `RawMeasureStore` measurement; fresh per-epoch pilots; default integration refuses provisional fields | Pilot or training data admitted into independent estimation store; reused epoch/randomization accepted; provisional field integrated by default | `witnessed` | `stage-2c-replay-statistics.test.ts`, `receiver-epochs.ts` | Refuse non-estimation plans in `RawMeasureStore`; `provisional-not-permitted` / `provisional-field-not-permitted` |
| Page codecs, I1 worker delivery & progressive streaming | Stage 2c | Packed receiver page codecs, bounded worker host/client delivery, progressive milestones, cancellation and crash recovery | 2c | Round-trip vs dense reference + worker fault injection + isolated worker probe | Corrupted decode, duplicate partial commit, leaked lease, stale identity accepted, swap peak hidden | `witnessed` | `stage-2c-codec-worker.test.ts`, `stage-2c-bridge-progressive.test.ts`, `stage-2c-qualification.test.ts`, `apps/editor/tests/e2e/g4-stage-2c/run.ts` | Unpacked in-memory reference store / ordinary fallback; withhold non-finite or invalid pages |
| Q-only caustic RHS restriction & single D1 coupling | Stage 3a | `buildCausticQOnlyRhs` / `buildCausticQOnlyRhsFromPackedPages`, `DiffuseCausticRequest`, one D1 solve `(I−K)x = b_ordinary + b_caustic_Q`, `rescaleReconstructedFieldGains`, V1 patch chart bindings | 3a | Exact unequal-area product-before-average (2.05 vs naive 1.75), sealed-room feedback series, linearity, black/lossless controls, reused Stage 2c packed pages and V1 geometry | Naive `mean(f)·mean(ρ)`, double reflectance, second solver/operator, split ordinary/caustic quality, stale identity admitting caustic light | `witnessed` | `stage-3a-caustic-rhs.test.ts`, `stage-3a-d1-coupling.test.ts`, `stage-3a-isolation.test.ts`, `stage-3a-v1-pipeline.test.ts`, `apps/editor/tests/e2e/g4-stage-3a/run.ts` | Withhold caustic injection (`withheld`/`off`, explicit reason) and keep ordinary D1 field qualified |
| World/Lab caustic attribution & fail-closed withholding | Stage 3a | `buildCausticWorldReadback` / `buildCausticLabReadback`, `DiffuseCausticReadback`, matched ordinary baseline, D1 physical certificate | 3a | Separate ordinary/caustic first-response/bounce terms, stale baseline rejection, provisional opt-in never qualified, certificate fields | Unmatched baseline accepted; caustic total includes ordinary term; provisional labelled qualified | `witnessed` | `stage-3a-d1-coupling.test.ts`, `stage-3a-caustic-rhs.test.ts`, `apps/editor/tests/e2e/g4-stage-3a/run.ts` | Fail closed readback on identity/baseline mismatch; withheld terms null |
| Stage 3a caustic residency, shared capacity & worker page consumption | Stage 3a | `createCausticRhsResident`, `createCausticPageStaging`, shared `optics/capacity.ts`, `OwnershipLedger`, `diffuse/memory.ts` caustic ledger, bounded worker leases | 3a | Pre-allocation refusal, synchronous external release/snapshot advance clear, single-ledger peak/reservations, real V1 worker pipeline with zero live handles and capacity `{cpu:0,gpu:0}` | Allocate before capacity admission; readable buffers after `releaseResident`; leaked worker lease or hidden caustic bytes | `witnessed` | `stage-3a-caustic-rhs.test.ts`, `stage-3a-v1-pipeline.test.ts`, `apps/editor/tests/e2e/g4-stage-3a/run.ts` | `allocation-refused` before allocation; `store-released` / `snapshot-released` fail-closed reads |
| Explicit directional U store, validation & exact evaluation | Stage 3b | `createUReceiverStore`, `queryUReceiver`, `evaluateExactResponse`, `createV1UReceiverHitResolver`, support/chart geometry validators | 3b | Simple non-backtracking support, barycentric triangle-domain binding, S1 chart continuity, generation/leaf identity, event/family/source validation before sampled-zero; exact per-source RGB and spectral response | Missing/empty/unsampled evidence fabricating zero; stale identity or Q-class response admitted; support mismatch returning a response | `witnessed` | `u-receiver.test.ts`, `stage-3b-q-receiver.test.ts`, `stage-3b-qualification.ts` | `evidence-unavailable` / `invalid` / `withheld` with explicit reason |
| Reverse eye walk, state-gated suffixes & connectors | Stage 3b | `stepEyeWalk`, `evaluateEyeWalkWord`, sheet policy predicates | 3b | W3 words and both `T` policies match Stage 1 `stepReverseCut`; 63/63 `C` insertions preserve state; sheet policy switches admission/gap | Gated U, duplicated Q, dropped connector state or sheet policy divergence from Stage 1 | `witnessed` | `stage-3b-eye-walk.test.ts`, `stage-3b-qualification.ts` | Refuse unqualified traversal / withhold unsupported policy |
| Primary Q provider, tagged eye contributions & explicit fallback | Stage 3b | `createCausticQProvider`, `queryCausticQAtHit`, `traceEyePathSample` | 3b | Stage 3a world-domain `H_Q = (ρE + bounce)/π` from real Stage 2c→3a RHS→D1→world readback/field pipeline (22 cells; eye-Q residual 0), exact isolated/unequal/feedback/black controls, lab-domain/malformed/stale/provisional/withheld/off/coverage fail-closed (provisional unqualifies eye sample, explicit U expected identity required), exclusive retained-Q/explicit-U tags, owner off/double linearity, G3 separation, real thin-sheet T traversal, unbiased thin-sheet-cavity roulette, and labelled terminal/fallback/spectral boundaries | Second solver, ordinary NEE/emitter contribution, silent omission, untagged/double ownership or fallback without label | `witnessed` | `stage-3b-q-receiver.test.ts`, `stage-3b-eye-transport.test.ts`, `stage-3b-qualification.test.ts`, `apps/editor/tests/e2e/g4-stage-3b/run.ts` | Explicit `q-unavailable:*`, `missing-response:*`, `explicit-u-fallback`, `g3-only-fallback` or terminal fallback labels |
| Composition policy, exclusive pixel ownership & F7 coverage | Stage 3c | `composeCausticSample`, `filterFractionalComposition`, `resolvePixelOwnership`, `tileReplacesRasterSuffix`, `checkAdditiveChannels` | 3c | Separate linear `ordinary`/`retainedQ`/`explicitU`/`combined` channels additive to `1e-12` (W7 max error 4.44e−16), whole-tile raster suffix replacement with no overlap, single fog application, native 2×2 vs capped 5/5 ownership and fractional mask/surface/foreground-slat boundaries; explicit provisional-Q/dispersive controls stay unqualified | Overlapping D1 suffix, double fog, blanket qualified claim, renormalized soft alpha or unlabelled omission/refusal | `witnessed` | `stage-3c-composition-policy.test.ts`, `stage-3c-qualification.ts`, `apps/editor/tests/e2e/g4-stage-3c/run.ts` | Explicit `no-d1`, `closure-miss`, `g3-only-fallback`/`no-g4`, `refused-path`, provisional and dispersive labels; fall back to ordinary G3/D1 |
| Physical publication, versioned binding & capacity release | Stage 3c | `buildCausticPublication`, `createCausticPublicationBinding`, `createCausticTraceRuntime`, shared `optics/capacity.ts` ledger | 3c | Immutable version with cloneable trace payload, grading-independent attribution, dependency pinning of lens/roughness/size/spectrum; each edit invalidates synchronously with zero ghost frames, zero overlay bytes and `{cpu:0,gpu:0}` capacity; stale/released/withheld states clear synchronously; release/dispose clears bytes and leases | Stale publication accepted, dependency edit silently rebinding, ghost frame after clear, second capacity allowance or leaked overlay bytes | `witnessed` | `stage-3c-publication.test.ts`, `stage-3c-host-stage.test.ts`, `apps/editor/tests/e2e/g4-stage-3c/run.ts` | Synchronous `clear()`/`withhold` with labels `g3-only-fallback`, `no-g4`, `path-invalidated`; ordinary G3/D1 fallback |
| Stage/overlay opt-in integration, Preview isolation & W7 Cabinet qualification | Stage 3c | `transport/host.ts`, `stage.ts`, `overlay.ts`, `world-g3.svelte.ts`, skylight/reflection seams, `stage-3c-qualification.ts` | 3c | Real host passes on Cabinet (primary Q 16.64608, diffuse floor 27.52438, straight pane 79.84412, indirect 9.29432, remote bounce 5.31178 with zero-local cell-16 bounce witness, sharp metal 8.26603), clean qualified diffuse-floor and straight-pane passes, 934→816 foreground-slat ownership drop, all 14 W7 gates true, exact float32 ordinary G3 identity and zero baseline repeat delta, Preview isolation, LF3/Artwork/P7/marks preserved; historical raw WebGL2 probe pass is retained; WebGL2 is now superseded (`webgpu-required`) and the probe records WebGPU availability | Stage/Preview overlay leak, altered ordinary G3 when G4 off/absent, leaked caustic into Preview/marks/grading, fake WebGPU evidence | `witnessed` | `stage-3c-host-stage.test.ts`, `stage-3c-qualification.test.ts`, `apps/editor/tests/e2e/g4-stage-3c/run.ts` | Opt-out/absent G4 preserves ordinary G3/D1; explicit backend limitation recorded |
| Dispersive eye-suffix replay, wet-film admission, field-matched representation, U adoption, spectral-first composition & covariance transforms (E9, E11, E12, E14, F3, F4, F8, F13, H2, U1, U3, U4) | Stage 4c | `g4/spectral-integration.ts`, `g4/eye-transport.ts`, `g4/composition-policy.ts`, `g4/publication.ts`, `g4/response-types.ts`, `g4/response.ts`, `g4/response-eval.ts`, `g4/response-compression.ts`, `g4/u-receiver-eval.ts`, `optics/types.ts`, `transport/shading.ts`, `stage-4c-qualification.ts`, `stage-4c-visual-data.ts`, `tests/e2e/g4-stage-4c/visual.mjs`, `docs/qa/g4-stage-4c/*` | 4c | Real V1 cauchy slab replay scores the selected spectral payload directly at `band.lambda` (1 final dual projection, no RGB upsample round-trip), attaches `dispersive-eye-suffix-replayed`/`single-dual-projection`/`wavelength-continuous-suffix` only when a nonzero contribution scores, converges 2.11e−4→2.52e−5→3.87e−6 with joint inversions 0 vs boundary 1790/2016, zero-radiance receiver hits score `[0, 0, 0]` with no replay labels and replay reuse/multi-contribution fails closed (`dispersive-eye-suffix-replay-reuse`, `qualified: false`), the 4096-draw 64-stratum deterministic check is reported as stratified quadrature parity (matches join to 8.37e−15, 0.185 from boundary) while genuine unstratified 4096-draw MC gives relative error 0.0593, relative SE 0.0399 and z=1.74 (0.233 from boundary), escaping 0-contribution ray gets no replay labels and prism deviation strictly decreases 0.6924→0.6698 rad over 420→680 nm; absent/invalid replay preserves fail-closed labels; dry `SurfaceShading` has no `wetFilm` and is bit-identical, wet porous/nonporous admitted with kernel-vs-exact 1.39e−17 and moments 2.17e−19/1.08e−19; field-family policy selects separable Lambert/coupled exact rank-1 low-rank-joint, Charlie lowrank-24 on RGB (RMS 4.92e−3) and bins-40x20 on narrowband (1.75e−2) with fail-closed mismatches; local area-weighted Q exitance matches RHS to 0 neutral / 1.73e−18 coloured across 22 patches, incident metamers give nonzero reflected gap 1.88e−3 with local-vs-spectral-first agreement 3.47e−18/6.94e−18 and post-projection gap 3.47e−18; U adoption Lambert 2.17e−19 + gain, coupled normal/grazing 1.45 and frame rotation 2.19e−3, wet/dry 0.227/0.120, Charlie opposite azimuth 0.049 and non-separable fail-closed; signed linear spectral-first preserves negative lobes with labeled E2 display projection (Y residual 0, spectral-first vs post-projection gap 0.0538), publication version change and signed publication runtime round-trip (signedFirst query succeeds labelled `signed-negative-lobe-preserved`; non-spectral-first rejects `invalid-cell-response` eagerly at publication, and direct `createCausticQProvider` rejects with `allowSignedResponse: false`); coupled covariance 1.503e−1 vs naive 2.605e−2 (82.7% underestimate) with G Σ Gᵀ parity 2.17e−19 and coupled gain variances [1.029e−3, 8.14e−4, 7.69e−4] matching transformed diagonal within 1.08e−19 vs naive [4.23e−4, 4.35e−4, 5.78e−4]; U1 54 matched cells with gain-transformed exact reference errors 0/1.03e−16/4.08e−17 for exact×spectral-first×replay across gains and per-channel covariance D C D matching H2, U3 fallback/terminal plus radiance/timing/payload, U4 numeric linear/graded controls plus crossed spectral fields and CPU-raytraced 2D optical U1/U3/U4 contact sheets + matched visual-evidence.json (28 gates pass, 12 evidence + 16 render; 37 guards; identical [0, 0, 0] U4 sphere geometry; shared exposure EV 0.5 with displayScale 1.0000; Yobs/Y709 to 4 decimals; prism spatial dispersion, localized caustic loss, U3 12-stratum screen-independent multi-wavelength integration on a 48×32 lens sphere with separated caustic-hit vs rim-exit labels, and Jensen-convexity luminance sanity gates; U4 structured summary table with no raw JSON dump; implementation complete, owner acceptance pending), and E9 ordinary D1/G3 0 delta with 238 G3 owned pixels | Overlapping or unlabeled spectral boundary, clamping signed linear channels, dry/wet conflation, wrong field basis/family or exceeded bound, second D1 solver or production auto-activation, G3/D1 ordinary drift | `witnessed` | `stage-4c-qualification.test.ts`, `stage-4c-qualification.ts`, `apps/editor/tests/e2e/g4-stage-4c/run.ts`, Stage 3a/3b/3c/4a/4b suites | Fail closed to Stage 3b/3c boundary labels, dry response path, explicit U/terminal fallback or withheld display projection; no worker/UI/schema/Stage 5c/6a activation |
| Adaptive physical exchange, conservative transfer, D2/D4 and U6 judgement (G1–G9, I5, U6) | Stage 5b (`adaptive-exchange.ts`, `adaptive-attribution.ts`, `adaptive-residual.ts`) | Real V1 triangles, bounded physical splits from flux/material/near-field/visibility signals, conservative transfer, fine residual on the frozen D1 operator, D2/D4 comparisons, selective invalidation and canonical prototype attribution | 5b | Reference refinement 0.125→0.1 m ordering stable; accuracy gate passes; total-ray/memory/triangle budgets pass; strict total-cost gate fails on sweeps and contraction q (U6 conditional); cold parity exact; D4 guards and certificate; corrected prototype variance and trigger invariant to occurrence count | Area loss, nonconservative transfer, wrong-owner seam, non-reciprocal row sum, stale target accepted, occurrence-count trigger, D4 fallback, unmeasured cost claim | `witnessed` | `stage-5b-qualification.ts`, `stage-5b-qualification.test.ts`, `apps/editor/tests/e2e/g4-stage-5b/run.ts`, Stage 5b programme record | Withhold adaptive plan/transfer/assembly; retain uniform 0.5 m/matched and D1 ordinary controls with `assemblies: 'off'` |
| Combined adaptive replay, U2 re-verification, rough GGX splitting/covariance & H5 paired costs (U2, H5, I5) | Stage 5c (`combined-adaptive-replay.ts`) | Pure runtime-safe orchestration of Stage 5a sampling × Stage 2b reconstruction × Stage 5b exchange, unbiased ANOVA rough GGX splitting guard & 8-replicate RGB covariance, Stage 4c U1/U4 preservation, H5 AB/BA dispositions & separated ledgers, and live `createDiffuseHost` D1/G3/G4 seam | 5c | 9/9 obligations `true`; U2 passes all 4 canonical cases with explicit FWHM applicability and `20×20 → 24×24` refinement stability (Neumann selected, Sinkhorn 1-hop retained); unified `N=256/1024` rough GGX crossover shows variance vs bias²; ANOVA shared `ρ_cond = 0.9377 → K=1` prevents `2.313×` inflation and decorrelated `ρ_cond = 0 → K=3` gives `0.806×`; `G Σ Gᵀ` parity `0`; `ordinaryReusedOnCausticEdit`, `closureStaysOrdinaryOnly` & `ordinaryClearMaxDiff: 0`; explicit H5 dispositions (`confirmed-regression` for pure-JS RQMC vs Mulberry32 despite `2.95×` root reduction; `inconclusive` under worst-pair guard for `sinkhorn-1hop vs neumann` `-0.790 ms`) | Reopened 3c/4c decisions, unlabelled bias², negative densities, law violations >1e−8, unmeasured wall-time speedup claims, leaked caustic into ordinary closure | `witnessed` | `stage-5c-qualification.ts`, `stage-5c-qualification.test.ts`, `apps/editor/tests/e2e/g4-stage-5c/run.ts`, `apps/editor/tests/e2e/g4-stage-5c/visual.mjs`, `docs/qa/g4-stage-5c/*` | No production auto-activation, worker/options/schema/UI changes; Stage 6a/6b out of scope |
| Production integration, mode dispositions, worker residency, memory accounting & W8 lifecycle (A8, B4, F7, F12, H4, H7, I2, I3, I7, I8, U9, U11) | Stage 6a (`caustic-modes.ts`, `caustic-producer.ts`, `caustic-controller.ts`) | One production G4 product in the existing optical scene worker through coordinator recipe `g4-caustic/1`, publication binding and Stage 3c G3 stage; registry `g4-caustic-modes/1` (IID, Neumann and identity fallback active; Sinkhorn 1-hop, K=1 splitting, U6, D4 and dielectric casters conditional; Owen RQMC and learned guides experimental) | 6a | Cabinet 8 × 4096 at 0.125 m: flux 6.457 ± 0.308 vs analytic 6.365 (z +0.30, Neumann L1 0.0345); 0.25 m selects identity (L1 0.104 > 0.08); 24 production updates give SD/RMS SE 0.84 and t₇ tail rates (1 vs 2.05 beyond 2, 0 vs 1.2 beyond 2.365); Hall 3 rooms 5.99/6.09/6.50 (`receiver-coarsened`); ledger peak 22.6/26.5 MB with matrix-free accounting and dense matrix 0; IID fast path `confirmed-improvement` 530.9 ms per 20k draws; W8 lifecycle 0 stale installs, wrong-epoch, ghost and motion-triggered solves, residency peak 1 and 0 after disposal | Stale install, leaked lease or residency, motion-triggered solve, wrong-epoch light, unqualified producer law activated, weakened guard, dense estimate inherited | `witnessed` | `stage-6a-producer.test.ts`, `stage-6a-integration.test.ts`, `stage-6a-rng-differential.test.ts`, `stage-6a-qualification.ts`, `apps/editor/tests/e2e/g4-stage-6a/run.ts`, `docs/qa/g4-stage-6a/*` | Gain re-traces (A8), device U9/U11, booted Stage/Preview backends (I2), dielectric casters and studio/no-D1 coverage handed to Stage 6b |
| Reconstruction, clipped overlap, D1 operator, U eval, response spans | Stages 2b, 4a–4c | Real consumers over retained incident measure | 2b–4c | W2, W3, W4, W6, W7 gates per [programme](./g4-programme.md#qualification-contract) | Area loss, double reflection, duplicate primary, out-of-span projection | `withdrawn` (from 1a) | Re-enters with first qualified consumer | Explicit fallback / ordinary G1–G3 + D1 |

## Remaining limitations (explicit Stage 1 scope)

- Stage 1a + 1b establish pure contracts, validators, in-memory reference store, joined-operation
  checks and finite mathematical/physical reference qualification (L0 manifests, standalone Python 3
  FP64 references, tagged transport witnesses, 18 mutation controls). No Stage 2–6 producer,
  worker delivery, reconstruction, fine D1 solver, explicit eye walk, Stage/Preview, WebGPU/WebGL2
  or UI integration exists on this branch.
- **Mutation evidence taxonomy:** (a) **12 actual runtime source mutations** live in the separately
  held Stage 1a coordinator acceptance package (12/12 killed against the 32 retained runtime
  modules on `91a759909`); (b) **17 observation-payload mutations** (`W1-M01`..`W8-M16`, `W6-M19`)
  verify Stage 1b comparator discrimination; (c) **2 geometry-export mutations** (`L0-M17`, `L0-M18`)
  verify Stage 1b L0 export audit and exhaustive geometry discrimination.
| Stage 2b receiver coverage, adaptive reconstruction & conservative rebin (B1–B8, C1, C2, C4–C8, C10, C12–C15, W2, U2) | `chart-geometry.ts`, `receiver-*.ts`, `domain.listLeaves` | Covered-area mesh, discovery/split pilots, bounded refinement allocation, adaptive bandwidth, Neumann/Sinkhorn operators, deferred raw-field reconstruction, exact/fine/collapsed rebin, footprint/RHS integration & conservative transfer | 2b | Analytic Gaussian/spot references on 6.25 mm 400-cell and 3.125 mm 1,600-cell grids; independent 32×32 cell quadrature; operator constant/weighted-left laws, positivity and conservation; matched U2 gates; end-to-end adaptive refinement and held-out fixed/feature/AMSE sweep; sharp bandwidth transition; measured single-process timing and heap/RSS samples; W2 controls (noise-only splits, clipped gather, unweighted/progressive KDE, nearest-cell seam, collapsed history) | Nonnegative/law/mass violation; spatial gate exceedance by selected operator; unlabelled fallback; receiver-class omission | `witnessed` | `receiver-coverage-and-pilots.test.ts`, `receiver-reconstruction.test.ts`, `receiver-rebin-and-integration.test.ts`, `stage-2b-qualification.test.ts`, `apps/editor/tests/e2e/g4-stage-2b/run.ts` | Withhold provisional/invalid/non-finite fields; refuse unsupported seams/transfers; replay collapsed history; fall back to labelled identity or coarse coverage |
- **Stage 2a scope and explicit limitations:** Stage 2a adds 10 pure TypeScript forward-transport
  producer modules under `apps/editor/src/lib/render/g4/` (`forward-rng.ts`, `forward-aperture.ts`,
  `forward-source-admission.ts`, `forward-emission.ts`, `forward-scattering.ts`,
  `forward-surface-address.ts`, `forward-receiver-resolver.ts`, `forward-walk-handlers.ts`,
  `forward-transport.ts`, `forward-executor.ts`) connecting actual V1 `OpticalScene` geometry, G1/G2/G3/dielectric optics
  and A7 source admission to the retained five-authority foundation (`AcceptedDomain`,
  `SamplingPlan`, `admitClosedRootHistory`, `RawMeasureStore`, `OwnershipLedger`). No Stage 2b
  reconstruction/pilots, Stage 2c worker delivery/page codecs, Stage 3 D1/U/presentation
  integration or UI bindings exist on this branch. Unnormalized or geometrically invalid emissive
  meshes, duplicate `sourceId` entries and opaque closure sky sources (`unverifiable-sky-identity`)
  remain withheld while preserving ordinary geometry hits; admitted sources are owned frozen
  field-only data registered by private identity, with sampling structures derived privately and
  caller-retained candidate buffers unable to alter accepted sampling or plans; validated producer
  bindings consume immutable owned input generations, refuse accessor/non-plain transport objects
  and scene-generation drift, and permit token reuse only inside planned `iid` intervals; the
  validated context accessor returns only frozen executor authorities (`plan`, `source`, `domain`,
  `limits`), never shading, resolver or mutable scene handles; shading is owned by a closure-backed
  immutable `ReadonlyMap` whose values are deep-frozen; receiver resolvers are admitted as deeply
  owned frozen declarative specs via `admitForwardSurfaceResolver`, registered by private identity,
  bound into `physicalRecipeKey`, and arbitrary closure resolvers are refused as
  `unqualified-receiver-resolver`; an admitted resolver's externally retained spec cannot alter
  qualified attribution (Stage 2c worker publication must serialize the admitted spec descriptor,
  never a function closure); V1 published generations expose stable frozen read-only
  occurrence/index views (no map/index mutators or `refit`), frozen occurrence metadata, transforms,
  bounds, materials and mesh shells, while V1-owned captured typed-array buffers and acceleration
  BVH internals remain immutable-after-install trust boundaries rather than per-root defensive
  clones; non-`iid` sampling laws and mismatched producer identity/gain/unit bindings are refused
  before tracing;
  unshaded opaque materials, invalid/stale/ambiguous/uncertain receiver support,
  exhausted medium-stack discovery and V1 uncertainty terminate as `unresolved` with explicit
  `omittedMassBound` and are refused from exact measurement commitment (never converted into
  `sampled-zero`); bounded truncation remains refused unless `allowBoundedTruncation: true` is
  declared.
- **Stage 2b candidate scope and measured limitations (2026-12-17):** Stage 2b adds
  `chart-geometry.ts` and the eight `receiver-*.ts` modules listed in the register row above,
  plus `domain.listLeaves()`. It consumes frozen Stage 2a raw measurements, preserves the
  reconstruction-leaf/D1/D2/I2 separation and adds no live diffuse solve, worker lifecycle,
  Stage 3a RHS, saved schema or UX. Matched qualification on the 6.25 mm 400-cell grid selects
  conservative Neumann diffusion (worst |peak| 3.04%, FWHM 1.66%, normalized L1 1.71%, mass
  ≤5.3 × 10⁻⁵, condition 2.34, mean 30 iterations) with lowest conditioning and exact laws.
  Symmetric Sinkhorn maxHops=1 passes all matched gates (worst |peak| 2.41%, FWHM 1.35%, L1
  1.21%, condition 3.22, 17 iterations), is the default Sinkhorn configuration, and remains the
  qualified comparator. After `buildCompactAffinity` uses `sigma = sqrt((rA² + rB²)/8)` to match
  the Neumann pair diffusion variance, explicit Sinkhorn maxHops=2 also passes all matched gates
  (worst |peak| 2.43%, worst normalized L1 1.23%, condition 3.21, 17 iterations). Finer-grid
  stability on 3.125 mm cells gives Neumann peak −0.79%, FWHM +0.48%, L1 0.44% and Sinkhorn
  maxHops=1 peak −0.61%, FWHM +0.39%, L1 0.31%, both mass 2.3e-6 and constant error ≤8.6e-13.
  End-to-end adaptive refinement on an off-centre 1.5 cm Gaussian uses 100 split-half pilots
  (1,800 observations), 84 positive candidates and 8 selected cells; 100 → 124 cells reduces
  normalized L1 from 10.28% to 7.96% and peak error from −16.77% to −9.06% with mass error
  ≤8.62e-4. A sharp 4× bandwidth
  transition reconstructs with converged projection, mass error 1.35e-5 and positive minimum
  value; the held-out fixed/feature/AMSE sweep gives fixed h/2 peak −1.34%, fixed h −3.04%,
  fixed 2h −9.19% (fails 5% peak gate), feature-half default equal to fixed h, feature 2h equal
  to fixed 2h, and local AMSE radii 3.125–14.32 mm with peak −2.39%, FWHM −0.55%, L1 3.81% and
  mass 1.0e-5 (curvature from raw 4×4 cell averages with a declared 3% relative noise model; the
  32×32 reference is held out from seed selection). W2/controls: noise-only refinement 1/48 trials (2.1%, within a 5% control allowance for the
  heavy-tailed product of independent Gaussian fits at 3σ) after the 3σ noise floor (mean floor 9.375) vs raw
  curvature positive 52.1%, true detection 100%; hard-shadow wall leakage 0 vs 0.00727 no-wall;
  historical progressive-KDE bias −14.3796%; collapsed-history peak loss 75% and collapsed
  fraction 1 requiring replay; footprint phase step 0.15 vs nearest-cell 4; bounded-quadrature
  uncertainty 0.5 m². Guards cover masked explicit-overlap transfer, out-of-support/zero-weight
  pilot observations, exact-rebin target area/polygon mismatch and overlap, non-finite deferred
  raw densities, and identity-only chart seams (non-identity transport, scale mismatch and
  overlapping seam cells rejected). Storage proxies: mesh estimate 200,960 bytes, field JSON
  7.3–8.0 KB, materialized dense qualification matrix 1.28 MB, non-zero operator entries 79,500
  Neumann vs 1,920 Sinkhorn maxHops=1. Measured single-process median apply timing over 21
  measured repeats after 3 warmups and sampled heap/RSS are reported in `workMemory`. Limits:
  synthetic deterministic qualification, not independent
  custody evidence; single-process timing/memory samples are not isolated worker high-water or
  paired costs before Stage 2c; seam proofs accept only identity frame transport with matched
  chart scale and non-overlapping cells, and seam footprinting cannot span disconnected
  components; adaptive refinement qualification uses fresh fine raw samples rather than coarse
  event replay, so W2 refinement replay is not closed here (exact event replay is qualified
  separately); B3 Stage 2b evidence covers ownership, components and identity seams, not V1
  contact, alpha or parity; collapsed/inherited history is withheld unless a certified bound is
  supplied and non-finite raw densities are withheld; progressive KDE is an excluded negative
  control;
  ESS/confidence intervals remain Stage 2c. Reproduction:
  `npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-2b/run.ts`
  and `npx vitest run --mode fast apps/editor/tests/lib/render/g4`.
- **Stage 2c candidate scope and measured limitations (2026-12-17):** Stage 2c adds
  `receiver-bridge.ts`, `receiver-replay.ts`, `receiver-progressive.ts`,
  `receiver-statistics.ts`, `receiver-epochs.ts`, `receiver-page-codec.ts`,
  `receiver-worker-delivery.ts` and `receiver-v1-geometry.ts`, plus optional `snapshotKey` /
  `partitionGeneration` identity fields in the existing I1/I2 bounded protocol. It preserves the
  reconstruction-leaf/D1/D2/I2 separation and adds no Stage 3a RHS, Stage 3b eye/U, Stage 3c
  rendering, saved schema or UX. Measured evidence: chunk-split vs monolithic C3 milestone max
  absolute difference **0**; C9 full-history radius at N=4 **0.8908987181403394 m** with drift
  **0** versus **14.4573%** progressive-KDE negative-control drift; W2 exact event replay vs fresh
  refined resolution max absolute difference **0** with mass-only history withheld as
  `replay-required`; balanced IID SE **0.6454972243679028**, CI **[0.44573974323951315,
  4.554260256760487]**, ESS **3.3333333333333335**; merged-cell SE **2** vs naive **1.4142135623730951**
  preserving root correlation; prototype clustering gives 2 clusters, df 1 and ESS
  1.7241379310344827; multi-replicate `rqmc-prefix` requires explicit root assignment and uses
  replicate-mean variance (df = R − 1), while clustered RQMC is withheld; signed dipole codec
  max absolute error **0**, weighted L1 relative error **0**, `NaN` withheld as
  `nonfinite-field-value`; pre-allocation refusal `allocation-refused` at **9936 bytes** with
  capacity used/peak **0**; swap coexistence **10592 bytes** and swap peak **30464 bytes**;
  external `releaseResident` leaves typed-array and ledger bytes **0** and fails closed as
  `store-released`; V1 contact cuts expose **14.999995999995999 m²** floor (4 cuts) and
  **20.999995999996003 m²** total, planar patches share chart frames and face links, alpha
  cutout covers **2.999755859375 m²** with error bound **0.03125 m²**, mirrored
  parity/determinant **−1**, seams **identity-only**. Isolated worker probe (one child OS process
  run): heap high-water **8,981,808 bytes** (~8.57 MiB), session estimate **9936 bytes**,
  typed-array bytes **112**, ledger bytes **12,320**, swap peak **20,528**, coexistence **10,592**,
  chunk latencies **1.904 / 0.507 ms**, publish latencies **3.035 / 0.580 ms**, cancellation
  waste **48 / 48 bytes**, worker install **1.422 ms**, milestone latencies **4.115 / 1.447 ms**,
  2 pages / **642 bytes**, `liveHandlesAfterRelease` **0**, capacity used after release
  `{cpu: 0, gpu: 0}`, peak `{cpu: 23856, gpu: 0}`. Limits: deterministic synthetic qualification
  plus a small real V1 geometry corpus, not independent custody evidence; isolated probe is a
  child OS process, not a browser Web Worker; heap high-water is sampled process heap and
  latency varies run to run; packed pages use fixed header plus JSON metadata and
  Float32/Float64 payloads without compression (checksum covers fixed header, metadata and
  payload; overflow, malformed metadata and short buffers fail closed); non-finite values and
  negative nonnegative channels are withheld; chart seams remain identity-only; provisional
  previews are refused by default integration; collapsed/inherited history is withheld unless
  replay or certified bounds are supplied. Stage 3a handoff: D1 fine operator/RHS coupling must
  consume the Stage 2c raw/reconstructed fields, packed pages, worker host/client,
  capacity/ownership hooks and V1 geometry builder without adding a second scheduler, protocol or
  memory allowance. Reproduction:
  `npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-2c/run.ts`
  and `npx vitest run --mode fast apps/editor/tests/lib/render/g4 apps/editor/tests/lib/render/optics`.
- **Stage 3c candidate scope and measured limitations (2026-12-18):** Stage 3c re-enters
  `composition-policy.ts`, `publication.ts` and `publication-binding.ts`; adds opt-in
  Host/Stage/overlay integration (`transport/host.ts`, `stage.ts`, `overlay.ts`,
  `world-g3.svelte.ts`) and skylight/world-reflection seams; adds W7 Cabinet qualification
  (`stage-3c-qualification.ts`), runner `apps/editor/tests/e2e/g4-stage-3c/run.ts` and
  focused tests (`stage-3c-*.test.ts`). It preserves ordinary G3/D1 when G4 is
  absent/off, `PRODUCTION_DIFFUSE_OPTIONS`, saved schemas and UI; adds no second
  solver/operator/worker/capacity allowance and does not pull in Stage 4c/5c/6a. Measured
  evidence: W7 Cabinet real Stage 3a witness readback/field (22 cells, qualified, bounce
  ratio 0.048287, 171354 published bytes) through real host passes gives primary Q 16.64608
  (702 owned px, 697/5 qualified/refused), diffuse-floor primary 27.52438 (972 owned,
  972/0 clean qualified), straight pane 79.84412 (934 owned, 934/0 clean qualified),
  indirect 9.29432 (357), remote bounce 5.31178 (972; targeted `v1-cell-16` center witness
  `localExitance=[0,0,0]`, `bounceExitance=[0.00562292,…]`, `radiance=[0.00178983,…]`),
  sharp mixed metal 8.26603 (231); max additive error 4.44e−16 and owned-channel error
  1.18e−7; jittered diffuse edge and foreground slat fractional exclusions
  (`surfaceBoundary=1`/`zeroCoverage=1`, `foregroundOccluder=1`) with slat owned `816` vs
  straight `934` (Q `78.32596`); lens/roughness/size/spectrum edits each clear synchronously
  with zero ghost frames, zero overlay bytes and `{cpu:0,gpu:0}`; native 2×2 owns `960` vs
  capped 5/5 `858` with conservative partial ownership; `no-d1` and `closure-miss` own
  `433` px with Q `0`, `no-g4`/`g3-only`, `refused-path`, provisional-Q and
  dispersive-boundary controls all label explicitly and stay unqualified where required;
  Stage valid→invalid shows overlay `6144 B`/capacity `{gpu:6144,cpu:171354}`, then
  `overlayVisibleAfterEdit=false`, zero texture/overlay bytes, zero ghost frames and
  ordinary fallback, Preview scenes do not leak either overlay, dispose leaves
  `{cpu:0,gpu:0}` and zero leases; linear vs graded terms stay physical-version invariant
  with shoulder highlight calibrated `[243,188,137]` vs graded `[237,182,133]`;
  preservation passes ordinary G3 float64-vs-float32 rounding delta 5.84e−8, exact float32
  ordinary identity on all 238 shared owned pixels (0 mismatches), zero difference between
  two G4-absent baseline runs, G1/G2 384 owned px with G4 absent, LF3 1 room `[3,1.5,2.5]`
  area 30, Artwork frame-only, P7 emission `[0.25,0.5,0.125]`, marks 200/59744 B/layer mask
  16/Stage masks `[0,2,4]` vs `[2]`. All 14 W7 gates pass and 30 Stage 3c focused tests
  pass (120 across the 13-file Stage 3c + G3 transport + presentation suite). Backend:
  headless Chromium
  `153.0.8010.12` passes a real raw WebGL2 compile/link/clear/triangle/readback contract
  (`glError=0`, deterministic), but WebGPU is unavailable (`navigator.gpu` false, no
  adapter) and production Stage/Preview canvases are not booted; this limitation is
  recorded rather than extrapolated. Limits: deterministic single-run fixture
  qualification, declared test-only zero-diffuse closure fixture (`cabinetClosureSource`)
  so the host takes its D1-available branch without re-solving D1, controlled lifecycle
  client for Stage/Preview transitions and isolation, the thin wall and foreground slat are
  zero-reflectance geometric occluders in the Cabinet shading fixture (only floor/box carry
  Q receiver bindings), uncovered-Q edge pixels carry `refused-path`/`qualified-false`, and
  no independent acceptance, paired convergence or WebGPU/canvas parity evidence.
  `filterFractionalComposition` and `tileReplacesRasterSuffix` are qualified policy
  contracts tested in unit/W7 controls, not per-pixel runtime paths inside
  `host.ts`/`overlay.ts` yet. Stage 4c handoff: wet/Charlie adoption, physical dispersive
  suffix replay and real-fixture U; Stage 6a handoff: adaptive exchange wiring, full mode
  matrix, provenance invalidation and residency costs; when live `DiffuseHost.closure()`
  replaces the test-only zero-diffuse `cabinetClosureSource`, ordinary G3's `ctx.closure`
  MUST read ordinary-only D1 exitance (`B_ordinary / pi`), never combined `B_combined / pi`,
  to prevent double-counting caustic bounce. Reproduction:
  `npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-3c/run.ts`.
- **Stage 4c candidate scope and measured limitations (2026-12-18):** Stage 4c adds opt-in
  dispersive eye-suffix replay (`eye-transport.ts`, `composition-policy.ts`), optional
  `SurfaceShading.wetFilm` propagation (`optics/types.ts`, `transport/shading.ts`) and C2
  porous/nonporous admission/response (`response-types.ts`, `response.ts`,
  `response-eval.ts`), field-family angular representation selection/validation
  (`response-compression.ts`), signed linear spectral-first handling and labeled display
  projection (`u-receiver-eval.ts`, `composition-policy.ts`, `publication.ts`,
  `q-receiver.ts`, `transport/host.ts`), and pure integration helpers
  (`spectral-integration.ts`). It adds the deterministic harness
  `stage-4c-qualification.ts`, focused `stage-4c-qualification.test.ts` and runner
  `apps/editor/tests/e2e/g4-stage-4c/run.ts`. Measured evidence: real V1 cauchy slab replay
  evaluates the selected spectral payload directly at `band.lambda` (single dual projection,
  no RGB upsample round-trip), validates absent/invalid fail-closed controls, attaches
  `dispersive-eye-suffix-replayed`/`single-dual-projection`/`wavelength-continuous-suffix`
  only when a nonzero Q/U contribution scores (escaping 0-contribution ray has none; zero-
  radiance receiver hits score `[0, 0, 0]` with no synthetic replay energy and no replay
  labels; replay is consumed at most once per eye path and a second nonzero contribution
  fails closed with `dispersive-eye-suffix-replay-reuse` and `qualified: false` without
  multiplying radiance), converges 2.11e−4→2.52e−5→3.87e−6 (32/64/128), the 4096-draw
  64-stratum deterministic check is reported honestly as stratified quadrature parity
  (averages identical copies of `eyeJoin.rgb` with `beta[0] = 1`, matching join to 8.37e−15,
  0.185 from boundary) while genuine unstratified 4096-draw MC (seed `0x4d`) reports
  relative error 0.0593 to join, relative standard error 0.0399 and z-score 1.74 (0.233 from
  boundary), has joint prism inversions 0 vs boundary 1790/2016
  (relative error 0.2303), and prism deviation strictly decreases 0.6924→0.6698 rad over
  420→680 nm; dry shading has no `wetFilm` key and stays bit-identical, dry descriptor is
  refused `dry-descriptor-not-wet`, porous and nonporous wet descriptors admit with
  kernel-vs-exact 1.39e−17 and spectral moments 2.17e−19/1.08e−19, porous-vs-dry gap 0.1961;
  separable Lambert/coupled policy selects exact rank-1 low-rank-joint while Charlie selects
  lowrank-24 on RGB (RMS 4.92e−3) and bins-40x20 on monochromatic/narrowband (1.75e−2) with
  fail-closed basis/family/bound mismatch; area-weighted local Q exitance across all 22
  witness patches matches neutral/coloured RHS to 0 / 1.73e−18, incident metamers have power
  gap 3.55e−15 and incident RGB gap 2.78e−17 but reflected colour gap 1.88e−3 with
  local-vs-spectral-first 3.47e−18/6.94e−18 and post-projection gap 3.47e−18; U adoption
  gives Lambert relight 2.17e−19 plus gain, coupled coated normal/grazing 1.45, anisotropic
  frame-rotation 2.19e−3, wet/dry gaps 0.227/0.120, Charlie opposite-azimuth 0.049 and
  non-separable fail-closed; E11 520 nm signed response rejected fail-closed by propagated
  RHS; E12 signed linear composition preserves the negative lobe (clamp loses 9.76e−4, E2
  display Y residual 0, spectral-first vs post-projection gap 0.0538, publication version
  changed, calibrated graded sRGB8 `[0,5,2]` vs clamped `[0,7,0]`) and signed publication
  runtime round-trip succeeds with `spectralFirst: true` (`signed-negative-lobe-preserved`)
  while `spectralFirst: false` rejects `invalid-cell-response` eagerly at publication and
  direct `createCausticQProvider` rejects with `allowSignedResponse: false` (host forwards
  `spectralFirst`);
  H2 coupled variance 1.503e−1 vs naive 2.605e−2 (82.7% underestimate), `G Σ Gᵀ` parity
  2.17e−19, coupled gain variances [1.029e−3, 8.14e−4, 7.69e−4] matching transformed diagonal
  within 1.08e−19 vs naive [4.23e−4, 4.35e−4, 5.78e−4] (no double G); U1 records all 54
  matched-fixture cells with physical error (exact×spectral-first×replay 0/1.03e−16/4.08e−17
  across 1x/2x/spectral-gain vs gain-transformed reference, rgb-collapsed control projecting
  `spectralEventsU1` directly 0.0215/0.0271/0.0198), cost (lowrank-24 11032 B/48 calls vs
  bins-40x20 38488 B/1600 calls), per-channel covariance `D C D` matching H2 (parity 0) and
  attribution; U3 fallback/terminal with radiance, ownership/stats, CPU trace timing and
  payload bytes; U4 numeric owner-visible controls with crossed 450/520/620 nm spectral fields
  for Lambert/coupled/Charlie; and E9 ordinary D1 (80 patches, 0 repeat/assemblies-off delta)
  plus ordinary G3 Cabinet (238 owned pixels, 0 repeat/caustic-off delta) all pass; 37
  guards reject (including zero-radiance receiver, replay-reuse/no-duplication, stratified
  parity plus genuine MC SE/z-score, additive terms parity, separate-RGB label purity and
  descriptor material params). CPU-raytraced 2D optical contact sheets in `docs/qa/g4-stage-4c`
  are computed by `optical-frames.ts` at 240×160 with shared exposure EV 0.5, E2 display
  projection and spatial-v1 shoulder/sRGB grading (no WebGL/GPU or inspection-prop tinting):
  16 U1 panels (analytic rooms + exact G4 kernels + `causticBounceField` for
  neutral/coloured-wall, Cauchy Snell forward splat + exact G4 Lambert kernel +
  `prismCausticTerms` for prism, real V1 `opticalWorld` + `traceEyePathSample` for bounce),
  3 U3 panels (real V1 lens-and-room `opticalWorld` with 48×32 sphere tessellation;
  screen-independent 12-stratum wavelength integration on `dispersive-replay` and
  `terminal-fallback` with separated caustic-hit vs grazing-rim labels) and 9 U4 panels
  (identical `[0, 0, 0]` sphere geometry: 8 BSDF spheres via exact G4 kernels and
  `wetFilmCraftBsdf` plus a Cauchy Snell glass sphere over 400–700 nm whose matched numeric
  row uses the harness `spectral-eye-suffix` replay) with matched `visual-evidence.json`
  (prism response-order band-ROI mean |ΔsRGB| 4.087, full-frame 0.463, coloured wall 12.386;
  prism band hue zones 2036 red / 428 green / 1231 blue-violet px with ordered centroids;
  bounded baseline and spectral-first display match max delta 0 while physical Yobs differs,
  printed to 4 decimals as 0.1286 vs 0.1293; separate RGB panels never carry
  `linear-spectral-first`; U3 fallback vs replay mean |ΔsRGB| 4.475 with localized caustic
  ROI 5519 px losing 0.136 linear luminance (0.352 → 0.216) and outside-ROI mean |ΔsRGB|
  0.008, caustic pixels 5563/5601 (core 5223, fringe 421, rim/miss 2176, off-grid 1222)/0,
  mean non-bg linear luminance 0.168 vs 0.187, display luminance gap 21.84%; all panels use
  `displayScale` 1.0000 and satisfy Jensen convexity on non-background luminance with max
  shortfall `0.00e+0`; U4 panels differ from Lambert by mean |ΔsRGB| 3.56–24.15 (`dispersive`
  24.00) with the dispersive sphere covering 12 hue buckets (4203 saturated px, 409
  blue/violet) vs Lambert 8; the U4 sheet uses a structured summary table with no raw JSON
  dump; 28 gates pass, 12 evidence + 16 render). Recommended dispositions (owner adjudication pending): U1 keep
  spectral-first linear composition + separate labelled E2 display projection and RGB
  baseline only; U3 keep full state-gated coverage default + labelled fail-closed terminal
  fallback; U4 accept Lambert, coupled dielectric diffuse including wet porous/nonporous
  with partial-coverage wet on Stage 4b bridge, Charlie field-matched representation policy,
  and dispersive single-dual-projection replay. Implementation is complete; owner acceptance
  is pending for U1/U3/U4. Limits: deterministic single-run fixture qualification, synthetic
  deterministic spectral receiver field for the V1 replay slab, deterministic CPU-raytraced
  2D optical qualification renders rather than hardware-GPU/WebGPU or Grand Hall acceptance
  (panels are computed through the real G3/G4 evaluators, not WebGL or inspection-prop
  previews), U3 CPU time and payload
  bytes rather than GPU/peak memory, full-coverage coupled wet only (partial coverage stays
  on the Stage 4b bridge), signed narrowband `responseByCell` rejected by propagated Stage 3a
  RHS (signed path shown via local Q/U + composition + E2 display + spectralFirst publication
  runtime round-trip), and U1 is an additive matched-fixture factorial with no chosen winner.
  Stage 5c handoff: adaptive sampling × reconstruction × propagation mode matrix and `U2`
  using U1 cells and H2 covariance; Stage 6a/6b handoff: worker/options auto-activation,
  Grand Hall acceptance, UI chrome, residency costs and saved schema. Reproduction:
  `npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-4c/run.ts`
  and `node apps/editor/tests/e2e/g4-stage-4c/visual.mjs docs/qa/g4-stage-4c`.
- **Stage 3b candidate scope and measured limitations (2026-12-18):** Stage 3b adds
  `eye-transport.ts`, `eye-walk.ts`, `q-receiver.ts` and the re-entered explicit U evaluator
  and store (`u-receiver*.ts`) with Stage 3b tests and `tests/e2e/g4-stage-3b/run.ts`. It
  preserves the landed forward transport, Stage 3a Q readback/single D1 solve, diffuse
  coupling and Stage 4a/4b spectral contracts, and adds no Stage 3c rendering/compositing, no
  Stage 4c wet/Charlie/real-fixture adoption, no Stage 5 adaptive exchange, no saved
  schema/UX and no second solver/operator/worker protocol/memory allowance. Measured
  evidence: 15 W3 words × 2 break modes match Stage 1; 63/63 connectors preserved; non-unit
  smooth-sheet mixture 1000 samples 143 reflect/857 transmit vs independent closed-form
  1/7 and 6/7 (max error 1.43e−4); 64 continuation samples split 55 specular/9 diffuse with
  sum error 0, U scored once and ownership drift 0; isolated patch exact (error 0);
  unequal-area product-before-average 2.05 vs naive 1.75; feedback rel error 0/1.11e−16; black
  `sampled-zero` and no-scattering eye; sealed lossless `q-readback-withheld`; Q/U doubled
  ratio 2 with full tagged reference residual 0; G3 ordinary 0.4444 independent of zero
  `g3-only-fallback`; real V1 floor primary Q/U with fallback, omission and terminal cap
  labels; real Stage 2c worker→Stage 3a RHS→D1→world readback/field consumption on the
  fixture world (22 cells; eye-Q residual 0), real thin-sheet T traversal and unbiased
  thin-sheet-cavity roulette; physical two-bounce QQ cavity with Q provider and
  lambert-uncoupled U store mounted scores vertex 0 retained-Q once and gates vertex 1 out
  as `q-prefix-closed` without scoring Q or U; dispersive dielectric traversal to floor Q
  fails closed unqualified with both spectral boundary labels; scored vertices that break
  on `!sample` keep their path letter and aligned light order; all 34 qualification gates
  and 39 primary tests pass. Limits: deterministic single-run qualification with real
  pipeline witnesses on one fixture world plus isolated thin-sheet/roulette/dispersive
  scenes, not browser/GPU residency or independent custody; mixed Q/U ownership is proven
  by tagged physical samples summed, not one two-surface path; dispersive eye suffixes are
  RGB-boundary labels only and physical replay remains Stage 4c; Stage 3c owns multi-term
  compositing and real pixel replacement.
  Reproduction:
  `npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-3b/run.ts`.
- **Stage 3a candidate scope and measured limitations (2026-12-17):** Stage 3a adds
  `caustic-rhs.ts`, `caustic-resident.ts` and `caustic-readback.ts`, optional caustic RHS
  injection to the existing D1 solve (`solve.ts`, `engine.ts`, `engine-types.ts`,
  `memory.ts` caustic ledger) and V1 patch chart bindings in `receiver-v1-geometry.ts`.
  It preserves the single D1 operator, ordinary control path and Stage 2c packed pages/worker,
  and adds no Stage 3b eye/U, Stage 3c rendering, Stage 4a–4c direction/spectral fidelity,
  Stage 5 adaptive partition, saved schema or UX. Measured evidence: unequal-area cells inside
  one D1 patch give exact RHS **[2.05, 3.7, 4.95]** versus naive **mean(f)·mean(ρ)
  [1.75, 3.25, 4.5]**; sealed-room ρ=0.5 feedback contraction **0.5** with residual
  **1.15e−13**, bound **2.30e−13**, mass relative error **2.65e−13**, area-weighted normalized
  RMS **3.13e−13** (gate ≤5%), p95 **6.08e−13** (gate ≤10%), relative L1 **2.65e−13**, L2
  **3.13e−13**, peak **9.08e−13**, mass moved **47.0**, remote bounce relative error
  **3.99e−13** (gate ≤10%); ρ=0.85 matches analytic **5.6667** with feedback relative error
  **1.50e−12** and mass relative error **1.51e−12**; black patch bounce **0**; sealed lossless
  ρ=1 withheld `unsupported-lossless`; provisional/collapsed/stale/unit/non-finite/corrupt/
  NaN-page/over-ceiling/external-release controls fail closed with the ordinary D1 field
  qualified; linearity holds to **<1e−7** relative; owner-off equals ordinary, doubled owner
  gain doubles caustic terms only, hidden/reactivated gains give zero/restored RHS. Real V1
  contact-cut floor+box pipeline: **22 cells / 22 patches**, **1 page** (`milestone-2`),
  Stage 3a RHS qualified total **1.31250002375** / incident **2.6250000475** with zero flux
  relative error, D1 solve converged quality qualified residual **3.68e−16**, bound
  **5.57e−16**, contraction **0.21477**; readback qualified with max caustic total **0.26247**
  and bounce **0.028549**; D1 per-update caustic buffers **1080 B** (`memory.caustic`, counted in
  `peak` only; caller resident bytes remain in `OpticalCapacity`), retained **117,205 B**, peak
  **124,269 B**, `retainedBytes` **105,445 B** (no caustic bytes in retained/`#extras`/
  `retainedBytes`); resident **3520 B** and staging **2276 B**
  charged to shared capacity (used **46,204 B**, peak **77,852 B** within 128 MiB CPU / 64 MiB
  GPU, 11 reservations, 0 refusals, 0 overruns); release clears buffers (`store-released`),
  `liveHandlesAfterDispose` **0**, resident holdings **0**, capacity used `{cpu: 0, gpu: 0}`.
  Limits: deterministic synthetic plus small real V1 corpus, not independent custody evidence;
  single-run samples, not browser Web Worker or GPU residency; fixed D1 patch partition
  (Stage 5 adaptive exchange deferred); D4 local-frame `samplingKey` patches withheld
  `local-frame-patch-unsupported`; seams identity-only; packed pages uncompressed; chart
  seams and provisional/collapsed bounds remain fail-closed; D1 physical certificate governs
  combined quality. Stage 3b handoff: distinct eye estimator, camera suffixes, explicit
  directional U, tagged contributions and primary tests must consume the Stage 3a request/
  readback contracts, single D1 solve, shared capacity/ownership ledger and Stage 2c worker
  page path without a second solver, operator, scheduler, protocol or memory allowance.
  Reproduction: `npx vite-node --config apps/editor/vitest.config.ts
  apps/editor/tests/e2e/g4-stage-3a/run.ts` and
  `npx vitest run --mode fast apps/editor/tests/lib/render/g4 apps/editor/tests/lib/render/diffuse apps/editor/tests/lib/render/optics`.
- **Stage 5a candidate scope and measured limitations (2026-12-17):** Stage 5a adds pure
  sampling-side modules `sampling-rqmc.ts`, `sampling-proposal.ts`, `sampling-guide.ts`,
  `sampling-allocation.ts`, `sampling-splitting.ts`, `sampling-stratification.ts` and
  `sampling-inference.ts`; `forward-rng.ts` dispatches planned `rqmc-prefix` roots to the
  Owen-scrambled Sobol stream while `forward-transport.ts` producer guards remain unchanged. No
  worker, presentation, D1 operator, Stage 3a or Stage 4b integration is added. Measured evidence
  (8 independent randomizations): RQMC smooth/rough MSE ratios 0.0629/0.00886 with misaligned
  higher-dimension control (dimensions 8–11) 4.94× worse; tiny-aperture defensive geometry mixture
  variance reduction
  5067.9× and bounds-face ratio 75.7×; joint two-arches mixture unbiased with single-target bias
  bound 9.92e−3; zero-probability learned bin detected 0/8 by bare guide versus 8/8 by defensive
  mixture; learned rough guide 15.2× reduction (8704 B, floor 0.1) with edit stale/fresh MSE ratio
  2.42; allocation measured MSE ratios 0.509 vs fixed and 0.117 vs flux-proportional at matched
  cost; bounded splitting measured MSE ratio 0.676 vs predicted 0.611 and correlation-aware guard
  refuses naive `K=8` (4.28× worse); stratification 4×4 smooth/rough/narrow ratios
  0.342/0.230/0.570; full 8-replicate covariance correlation 0.950 and full/diagonal variance ratio
  0.057; correlated bundles show ESS diagnostic 64 but 5.47× naive IID variance. Limits:
  deterministic synthetic controls, analytical work/storage models, single-process diagnostic
  timing, frozen histogram guides requiring re-piloting after edits, declared normal splitting
  model, synthetic allocation risk model; not independent acceptance evidence or production worker
  measurements. Stage 5b handoff: consume the sampling contracts inside adaptive exchange/D2–D4
  comparisons, preserve independent replicate fields and re-measure covariance on real rough
  interfaces. Stage 5c re-verifies U2 with matched sampling/reconstruction/propagation; Stage 6a
  wires policies with IID/no-splitting fallbacks, provenance invalidation and residency costs;
  Stage 4c carries full covariance and gain transforms. Reproduction:
  `npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-5a/run.ts`
  and the focused Stage 5a vitest command in the programme checkpoint record.
- **Stage 5b adaptive physical exchange candidate scope and measured limitations (2026-12-17):**
  Stage 5b adds pure `adaptive-exchange.ts`, `adaptive-attribution.ts` and `adaptive-residual.ts`,
  deterministic qualification `stage-5b-qualification.ts`, focused test
  `stage-5b-qualification.test.ts` and runner `apps/editor/tests/e2e/g4-stage-5b/run.ts`. No
  production engine, worker, option default, ordinary D1 path, Stage 3a/3b or Stage 5c
  integration changed; production remains `assemblies: 'off'` with conventional D1 defaults.
  Measured evidence on real V1 geometry (2×1×2 m room, 0.45 m shelf, 0.5 m base partition 65
  patches, 0.1 m reference 1616 patches, refinement check 0.125 m 1040 patches): adaptive combined
  performs 8 quad splits/24 new patches to 89 patches and conserves geometry area (split witness
  error 0); conservative transfer conserves flux to 6.47e−13 relative versus 0.379 nearest-cell
  flux conservation error (the separate 0.587 nearest-cell field relative L2 is a field
  discrepancy, not the flux control), with exact split/merge/same-base relayout/non-rectangular
  triangle-target unit paths passing (diagonal triangle targets on non-constant quadrants give
  exact area-weighted averages 2.25/2.75; incomplete descendant merges fail closed) and unrelated
  paths failing closed; Stage 2b Neumann reconstruction is not called directly, but its
  per-area/integrated-flux conservation requirement is verified. Matched
  0.4116 relative L2 versus uniform-matched 0.5455 (ratio 0.755, accuracy gate ≤0.92; refinement
  ratio 0.836/0.755 stable). Adaptive uses 6059 total rays (1136 probe rays, 4923 operator rays)
  versus 6097 uniform operator rays and 289,112 B versus 392,232 B retained memory, but spends
  53,852 versus 52,216 triangles (+3.1%, within the 5% budget), 51 versus 45 solve sweeps and
  higher contraction q (0.763 versus 0.681). The strict total-cost gate therefore fails on sweeps
  and conditioning: U6 is conditional, adaptive stays unselected and uniform 0.5 m/matched
  controls remain. Selective source relayout retains 2517/4272 records, recasts 219 reciprocal
  records and creates 1536 new partition rows (1755/4272 changed, 41.1%) with exact row/operator
  cold parity; shelf move retains 3591, invalidates/recasts 489 and creates 192 new rows
  (681/4272 changed, 15.9%) with exact row/operator cold parity; material edit preserves operator
  identity, recasts zero exchange
  rays and closes residual 0.3724 → 7.36e−14; nearby gain warm residual propagation uses 10
  versus 21 sweeps. D1 retention padding/domain rules are reused for changed-box invalidation.
  Reciprocity error ≤6.94e−18 m² and row sums ≤1.0000000000000004. Probe inference aggregates 65
  base patches over 4 replicates (520 actual probe weights): mean hit fraction 0.9846, 95%
  half-width 0.01731, paired probe-minus-primary bootstrap [−0.01186, 0.00545], occupancy
  0.9846 (8 rejected), ESS diagnostic 512 and max weight share 0.00195. D2 arms are guarded and
  bounded on the fixed frozen 89-row operator (residual 1.87e−7–6.52e−7, relative solution
  difference ≤1.82e−8) but none reduces sweeps (off selected); D4 guards pass with one
  four-instance shared group, certificate matching solve, 0.0237 patch gap, 0.00266 receiver gap
  and 0.021 bay caustic spread. Controlled canonical attribution witness triggers prototype
  `bay:floor-a:row0` independent of occurrence count, with corrected prototype variance of the
  mean 1.273e−3, raw prototype/exterior sample covariance 8.16e−4 and mean-level covariance
  2.04e−4 (raw/R, R=4); prototype totals sum each canonical row once while exterior totals are
  occurrence-weighted, and trigger invariance holds across expanded and single-occurrence
  measurements. Limits: deterministic synthetic qualification with analytic localized density
  and declared ordinary H0 control, not L0 F2 or independent acceptance or eight end-to-end
  randomizations; 0.125→0.1 m reference difference remains 0.193;
  memory is the analytical ledger, not worker heap/GPU/transfer high-water; timings are
  diagnostic only and not in the deterministic gate; D4 is a separate repeated-bay scene and the
  canonical witness is controlled because the D4 table does not store per-row replicates; adaptive
  matched total rays include independent probes while retained memory excludes unretained probes.
  Stage 5c handoff: consume adaptive plans and conservative transfer with Stage 5a sampling on real
  rough interfaces, re-measure covariance and verify U2 on matched sampling × reconstruction ×
  propagation controls; Stage 6a owns worker wiring, simultaneous residency/transfer and edit
  invalidation; Stage 3b consumes unchanged ordinary control and Stage 3a Q-only RHS. Reproduction:
  `npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-5b/run.ts`,
  `npx vitest run --mode fast apps/editor/tests/lib/render/g4/stage-5b-qualification.test.ts`,
  `npm run check -w @portfolio/editor`, `npm run check:docs`, `npx biome check
  apps/editor/src/lib/render/g4/adaptive-exchange.ts apps/editor/src/lib/render/g4/adaptive-attribution.ts
  apps/editor/src/lib/render/g4/adaptive-residual.ts`.
- **Deferred downstream obligations:** Stage 2c closes pilot-only provisional publication and
  worker lifecycle (pilot/training plans remain excluded from independent `RawMeasureStore`
  measurement; provisional fields remain refused unless explicitly allowed; deferred
  reconstruction withholds non-finite raw densities). Stage 3a closes Q-only caustic RHS,
  single D1 solve coupling, World/Lab attribution, fail-closed withholding and shared
  capacity/ownership consumption. Stage 3b eye/U/camera suffixes, Stage 3c
  rendering/compositing, Stage 4a–4c fidelity and Stage 5c/6 adaptive adoption remain deferred;
  Stage 5b adaptive physical exchange is witnessed above.
- Uncertainty estimation covers homogeneous within-replicate IID (`N >= 2`) and balanced
  independent replicates (`R >= 2` with identical homogeneous `iid` or identical-prefix
  `rqmc-prefix` geometry); mixture designs, unequal-count replicates, mismatched RQMC prefixes and
  heterogeneous sampling laws explicitly withhold uncertainty.
- Qualified unit conversion is limited to explicit calibrated `W ↔ lm` conversions bound to
  `cie-1931-2deg`, positive finite `efficacyLmPerW` and matching `spectrumKey`; `relative` scales
  never convert to or from calibrated physical units.
- Stage 1b numerical investigations recorded: (a) on elongated `sealed-room`, the overhead `+Y`
  direction exposes corner clipping under a max-coordinate radius (`17.05 m < 17.173 m`), whereas
  the half-diagonal enclosing sphere (`17.262 m`) encloses all 8 corners across every direction;
  (b) composite 16-point Gauss–Legendre spectral quadrature must align subinterval boundaries to
  the exact `C¹` smoothstep basis knots `[380, 480, 510, 570, 600, 780]` nm to avoid `O(h³)`
  derivative-jump degradation.

## Stage 2c/3c feasibility bounds (planning specification, not production code)

Stage 2c bounds remain planning hypotheses; Stage 3c modules have re-entered with qualified
consumers as recorded in the Stage 3c candidate scope above, and the historical 4-case
planning bounds are superseded by the measured W7 qualification runner:

- **Bounds:** deterministic seeds, viewport ≤ 320×320 (default 160×90), finite caps ≤ 2048 roots
  and ≤ 64 MiB incremental optical budget, `scheduledCiGate: false`,
  `wallClockThresholdIsCorrectnessGate: false`, `suspendedComprehensiveBenchmark: true`.
- **Stage 2c (7 cases):** progressive complete publication; cancellation after pilot, split, solve,
  rebin, transfer and before install; chunk invariance and rollback/release; first-pass validity.
- **Stage 3c (4 planned cases, re-entered in Stage 3c):** the measured W7 runner now covers
  real pixel replacement, capture/shadow/Artwork/marks protection, exclusive-vs-duplicate
  ownership controls, Preview isolation and a raw WebGL2 contract; WebGPU remains an
  explicitly recorded environment limitation.
- **Required measurement kinds across the manifest union:** first useful illumination,
  accepted-edit recovery, settling and concurrent D1/G3 contention (each with explicit start/end
  markers and cap key; `correctnessGate: false`).
- **Hall trial planning assumptions (test fixtures only):** 128 MiB CPU and 64 MiB GPU ceilings
  with 32 MiB shared incumbent prior live solely in `apps/editor/tests/lib/render/g4/g4-fixtures.ts`
  and `docs/plans/t2-light-and-form/fixtures/g4-contract-fixtures.mjs`, subject to smaller real
  device ceilings.

## Reproducible local commands

Run from repository root:

```sh
node docs/plans/t2-light-and-form/fixtures/g4-contract-fixtures.mjs
npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-1b/run.ts
npx vitest run --mode fast apps/editor/tests/lib/render/g4 apps/editor/tests/e2e/g4-stage-1b/g4-stage-1b.test.ts
npx vitest run --mode arch apps/editor/tests/arch/render.arch.test.ts
npx biome check apps/editor/src/lib/render/g4 apps/editor/tests/e2e/g4-stage-1b
npm run check -w @portfolio/editor
npm run check:docs
git diff --check
```

## Qualification handoff (Stage 1 exit review candidate)

This combined Stage 1a + 1b candidate is ready for **independent requalification** and **Stage 1
exit review** by the coordinator:

1. Run the separately held Stage 1a independent acceptance suite (remaining under coordinator
   custody outside this branch) against the exact pushed head of PR #588.
2. Re-run `npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-1b/run.ts`
   to verify all 4 L0 F2 manifests, 37/37 independent Python 3 FP64 checks, and 19/19 Stage 1b
   mutation kills (17 observation-payload + 2 geometry-export) at that exact revision.
3. Do not merge, enqueue, freeze the foundation unilaterally or begin Stage 2 until independent
   requalification and human Stage 1 exit review authorize it.
