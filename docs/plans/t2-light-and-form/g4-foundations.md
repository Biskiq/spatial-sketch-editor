# G4 Stage 1a · Reconciled foundation candidate

**Candidate checkpoint on PR #588 (continuing from `f3df225768f9a80c713a8e3b20748215fcfea961`,
reconciled against `origin/main` `2a640f5fd` including PR #590).** This cutover executes the
owner-approved foundation reconciliation and programme amendments: it narrows the executable
Stage 1a surface to the five shared incident-measurement authorities needed before Stage 2,
retires all premature downstream executable authorities from production source, adds an
architectural retirement boundary, and prepares the candidate for independent qualification.

Do not merge, enqueue, begin Stage 1b or authorize downstream implementation from this checkpoint.
The independent acceptance suite remains outside this branch under qualification-owner custody.

## Five retained authorities and observation interfaces

All retained modules live under `apps/editor/src/lib/render/g4/` (27 pure TypeScript modules,
zero `export *`, zero barrel `index.ts`, zero imports from `apps/editor/src/` outside
`render/g4/` except the pinned `LAMBDA_MIN_NM`/`LAMBDA_MAX_NM` interval from
`apps/editor/src/lib/render/transport/spectrum.ts`).

| Authority | Modules under `apps/editor/src/lib/render/g4/` | Primary observation entry points |
| --- | --- | --- |
| Primitives & ownership | `contract.ts`, `payload.ts`, `units.ts` | `encodeCanonicalTuple`, `freezeContract`, `safeMul`, `safeSum`, `createBytePayload`, `validateBytePayload`, `copyBytes`, `transferBytePayload`, `sameBytePayload`, `readSourceUnits`, `readFieldUnits`, `createBasisLayout`, `basisHasPowerChannel`, `resolveGain`, `applyGain` |
| 1 · Accepted domain | `snapshot.ts`, `reuse.ts`, `surface-address.ts`, `domain-validation.ts`, `domain.ts` | `createAcceptedSnapshot`, `acceptedSnapshotKey`, `snapshotCurrencyKey`, `sameSnapshotCurrency`, `sameSnapshotContentDigests`, `evaluateFoundationReuse`, `readSurfaceAddress`, `resolveHalfOpenScoreTie`, `createAcceptedDomain` (`resolvePoint`, `resolveLeaf`, `listLeafIds`, `listDomainKeys`) |
| 2 · Sampling plan | `random-coordinates.ts`, `sampling-plan-validation.ts`, `sampling-plan.ts`, `replay-verify.ts` | `createSamplingPlan` (`resolveDraw`, `isIntervalPlanned`, `deriveCoordinate`), `launchIdentityKey`, `samplingPlanKey`, `randomCoordinateKey`, `launchDimension`, `bounceDimension`, `validateCheckedOrdinalIntervals`, `verifyReplayMetadata` |
| 3 · Incident history & quantity | `prefix.ts`, `path.ts`, `reverse-cut.ts`, `incident-normalization.ts`, `incident-quantity.ts`, `incident-ancestry.ts`, `incident-history.ts`, `incident-ledgers.ts` | `advancePrefixFlags`, `prefixAllowsIncidentDeposit`, `initialForwardState`, `advanceForwardPhoton`, `mixedSpecularContinuationFactor`, `stepReverseCut`, `walkReverseCut`, `parseUniformPathWord`, `evaluatePathWordCut`, `normalizeFullDomainSample`, `normalizeSelectedStratumSample`, `normalizeStratifiedBundle`, `normalizeDiscreteQuadratureNode`, `admitClosedRootHistory`, `computeSensorLedgerPower`, `evaluateExclusiveLedger` |
| 4 · Range & raw measure | `moments.ts`, `measure-types.ts`, `measure-read.ts`, `measure-store.ts` | `upperTriangleIndex`, `upperTriangleDiagonalIndices`, `outerProductUpperTriangle`, `expandUpperTriangleToFullMatrix`, `packFullMatrixToUpperTriangle`, `quadraticFormUpperTriangle`, `validateSecondMomentWitness`, `iidMeanCovariance`, `createRawMeasureStore` (`commitRange`, `getCommittedCounts`, `deriveReplayMetadata`, `readRawMeasure`, `readDomainIntegral`, `createReadSnapshot`) |
| 5 · Ownership & reservation | `allocation-validation.ts`, `allocation.ts`, `ownership.ts` | `validateAllocationPlan`, `admitSimultaneousAllocation`, `evaluateAllocationPlan`, `createOwnershipLedger` (`getStatus`, `isCurrentSnapshot`, `advanceSnapshot`, `reserveRange`, `cancelReservation`, `releaseReservation`, `inspectCommitRight`) |

## Retirement proof

Every premature downstream module from the `f3df22576` baseline has been deleted from
`apps/editor/src/lib/render/g4/`:

- **Withdrawn modules (re-entry only with first qualified consumer):**
  - Page codecs / packed storage (`field-page-validation.ts`) → Stage 2b/2c
  - Omnibus reconstructed field and general physical query (`reconstructed.ts`, `reconstructed-moment-validation.ts`, `field-query.ts`, `field-query-validation.ts`) → Stage 2b/2c/3a/3b
  - Speculative response span and family validators (`response.ts`, `response-types.ts`, `response-output.ts`, `response-span.ts`) → Stage 3/4a
  - Standalone explicit U evaluator and store (`u-receiver.ts`, `u-receiver-types.ts`, `u-receiver-geometry.ts`, `u-receiver-event-validation.ts`, `u-receiver-validation.ts`, `u-receiver-eval.ts`) → Stage 3b/4a/4b
  - Area-declaration overlap admission (`overlap.ts`) → Stage 2b/3a/5b
  - Placeholder D1 operator lease and factor cache (`operator.ts`, `operator-validation.ts`) → Stage 3a
  - Physical publication, composition policy and pixel ownership (`composition-policy.ts`, `publication-binding.ts`, `publication.ts`) → Stage 3c
  - Parallel worker message parser, attempt rotation and completion state machine (`protocol.ts`, `protocol-lifecycle.ts`, `protocol-tokens.ts`) → Stage 2c in existing `optics/protocol.ts`
  - Prospective render-purpose / playback masks (`coverage.ts`) and speculative downstream lifetime matrix (`lifetime.ts`, `lifetime-types.ts`, `lifetime-matrix.ts`) → Stage 2c/3c
  - Production experiment manifests (`experiment-definitions.ts`, `experiments.ts`) → moved to planning documentation below (`Stage 2c/3c feasibility bounds`)
- **Architectural guard:** `apps/editor/tests/lib/render/g4-retirement-boundary.arch.case.ts` (run
  by `apps/editor/tests/arch/render.arch.test.ts` and `npm run test:arch`) asserts the exact
  27-module allowlist under `apps/editor/src/lib/render/g4/`, confirms zero production imports of
  `render/g4` across editor, Stage, detached Preview and workers, confirms zero `export *`,
  zero barrel files, zero exported withdrawn symbols, and verifies the scanner catches a
  deliberately reintroduced deep import of retired G4 APIs.

## Dated evidence register

Date: **2026-12-15**. Status values: `proposed`, `witnessed`, `accepted`, `withdrawn`,
`deferred`. **"Witnessed" describes a local observation only; it never grants acceptance or stage
authority.** Acceptance requires independent qualification against the separately held suite and
a human Stage 1 exit review after Stage 1b.

| Item | Owner | Exact input / observable | Stage | Independent standard | Falsifier | Status | Evidence / test | Unavailable fallback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Canonical tuple & byte ownership | `contract.ts`, `payload.ts` | `encodeCanonicalTuple`, `freezeContract`, `createBytePayload`/`copyBytes` | 1a | Collision-free typed tuples; private byte copies; getter/buffer/collection rejection | Delimiter/null collision; caller mutation altering owned bytes or frozen output | `witnessed` | `domain-and-primitives.test.ts` | Fail closed on read |
| Accepted domain & half-open support | `snapshot.ts`, `domain.ts`, `surface-address.ts`, `reuse.ts` | `createAcceptedDomain.resolvePoint`/`resolveLeaf`, `sameSnapshotCurrency`, `evaluateFoundationReuse` | 1a | Exact `[uMin, uMax) × [vMin, vMax)` resolution across 2 domains; group `-1 ≠ 0`; ABA currency separation | Boundary tie misassignment, cross-triangle barycentric match, ABA content hit granting currency, uncertain support forming density | `witnessed` | `domain-and-primitives.test.ts` | `ineligible-support` / `outside-domain-support` / withhold |
| Sampling plan, draw identity & replay | `sampling-plan.ts`, `random-coordinates.ts`, `replay-verify.ts` | `resolveDraw`, `launchIdentityKey`, `deriveCoordinate`, `verifyReplayMetadata` | 1a | Launch identity excludes `proposalId`; `proposalEpoch` & `randomizationId` bind plan/coordinate/replay; disjoint intervals across sequences | Proposal label buying a 2nd launch, ignored `proposalEpoch`, unchanged coordinate on new `randomizationId`, overlapping sequences | `witnessed` | `sampling-path-and-history.test.ts`, `mutation-and-boundary-controls.test.ts` | Refuse draw / fail replay verification |
| Path cut & mixed continuation | `prefix.ts`, `path.ts`, `reverse-cut.ts` | `advanceForwardPhoton`, `mixedSpecularContinuationFactor`, `evaluatePathWordCut` | 1a | `S+` before diffuse with `C`/`T` transparent; `label-after-direction` `f_S\|cos\|/(q·p_S)`; per-link `T` preserved; ungated `U`; single `Q` per run | Sheet gate blocking `STQ`, duplicate `Q` on `SQQ`, gated `U`, dropped `p_S`, lossy `T` projection | `witnessed` | `sampling-path-and-history.test.ts`, `mutation-and-boundary-controls.test.ts` | Explicit refusal / uneligible arrival |
| Incident quantity, normalization & closed history | `incident-quantity.ts`, `incident-normalization.ts`, `incident-history.ts`, `incident-ledgers.ts` | 4 normalization laws, `admitClosedRootHistory`, sensor vs exclusive ledgers | 1a | Unconditional prefix gate BEFORE scalar/spectral magnitude; single normalization edge; exact `expectedChildCount` & contiguous `0..k-1`; sensor 150 W vs exclusive 100 W | No-S path with scalar 0 or positive 550 nm lane admitted, double-weighted quadrature node, dropped split child, wrong hemisphere | `witnessed` | `sampling-path-and-history.test.ts`, `mutation-and-boundary-controls.test.ts` | Reject history before commit |
| Atomic range commit, raw measure & second moments | `measure-store.ts`, `measure-read.ts`, `moments.ts` | Worked vertical example (`13/2`, `38/9`, `115/6`, jackknife `17/16`), `getCommittedCounts`, `readRawMeasure`, `readDomainIntegral`, `iidMeanCovariance` | 1a | Single committed draw set for counts/replay/reads; denominator includes misses; exact `d=4` upper-triangle slots `0,4,7,9`; `N<2` refuses variance; frozen snapshots | Unsealed range counted, hit-count normalization, mutable returned evidence, RGB summed to infer watts, non-estimation pilot admitted | `witnessed` | `joined-measure-and-ownership.test.ts`, `mutation-and-boundary-controls.test.ts` | `pending` / `unavailable` with fallback reason |
| Ownership, reservation & simultaneous allocation | `allocation.ts`, `ownership.ts` | `admitSimultaneousAllocation`, `createOwnershipLedger` (`reserveRange`, `advanceSnapshot`, `cancelReservation`) | 1a | Idle retained entries charged even when `active: false`; transfer source live in same phase; generation-safe shared dedupe; one-use commit right revoked on ABA | Omitted idle retained bytes, stale/revoked handle committing, cancelling pending replacement disturbing committed generation | `witnessed` | `joined-measure-and-ownership.test.ts`, `mutation-and-boundary-controls.test.ts` | `allocation-refused` / revoke without visible mutation |
| Retirement of premature downstream APIs | `g4-retirement-boundary.arch.case.ts` | Module allowlist, zero production imports, zero withdrawn symbols, deep-import scanner check | 1a | Zero withdrawn files/exports; zero production consumers; scanner flags reintroduced deep import | Any surviving withdrawn module, hidden barrel, or uncaught deep import | `witnessed` | `apps/editor/tests/arch/render.arch.test.ts` | Fail `test:arch` |
| Independent W1–W8 reference suite & L0 manifests | Qualification owner / Stage 1b | Independent finite reference, L0 scenes, mutation controls | 1b | Separately held qualification pack + L0 double-precision controls | Unreproducible input, mutation survivor, missing witness | `deferred` | Pending Stage 1b authorization | Hold Stage 2 |
| Page codecs, I1 worker delivery & progressive streaming | Stage 2c | Tested encoder/decoder, worker protocol, attempt/retry & resume | 2c | Round-trip vs dense reference + worker fault injection | Corrupted decode, duplicate partial commit, leaked lease | `withdrawn` (from 1a) | Re-enters at Stage 2c | Unpacked in-memory reference store / ordinary fallback |
| Reconstruction, clipped overlap, D1 operator, U eval, response spans, publication | Stages 2b, 3a–3c, 4a–4c | Real consumers over retained incident measure | 2b–4c | W2, W3, W4, W6, W7 gates per [programme](./g4-programme.md#qualification-contract) | Area loss, double reflection, duplicate primary, out-of-span projection | `withdrawn` (from 1a) | Re-enters with first qualified consumer | Explicit fallback / ordinary G1–G3 + D1 |

## Stage 2c/3c feasibility bounds (planning specification, not production code)

Withdrawn from `apps/editor/src/lib/render/g4/` and retained here as planning hypotheses for
Stages 2c and 3c (no timing, residency or quality claim is made in Stage 1):

- **Bounds:** deterministic seeds, viewport ≤ 320×320 (default 160×90), finite caps ≤ 2048 roots
  and ≤ 64 MiB incremental optical budget, `scheduledCiGate: false`,
  `wallClockThresholdIsCorrectnessGate: false`, `suspendedComprehensiveBenchmark: true`.
- **Stage 2c (7 cases):** progressive complete publication; cancellation after pilot, split, solve,
  rebin, transfer and before install; chunk invariance and rollback/release; first-pass validity.
- **Stage 3c (4 cases):** WebGPU and forced WebGL2 vertical slices; real pixel replacement;
  protection of captures, shadows, Artwork and marks; exclusive-vs-duplicate negative control.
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
npx vitest run --mode fast apps/editor/tests/lib/render/g4
npx vitest run --mode arch apps/editor/tests/arch/render.arch.test.ts
npx biome check apps/editor/src/lib/render/g4
npx vite-node tools/metrics/metrics.ts --check
npm run check -w @portfolio/editor
npm run check:docs
git diff --check
```

## Qualification handoff (candidate checkpoint)

This candidate is ready for **independent qualification** by the qualification owner:

1. Port **only** the independent observation bridge to the 27 retained modules listed above.
2. Run all 40 retained comparisons, independent mathematical identities, wrong-algorithm controls,
   retirement audit and all 12 mutation classes (7 existing + 5 added) from independent custody.
3. No Stage 1b work, merge, enqueue or downstream consumer work begins until independent
   qualification and human review disposition authorize it.
