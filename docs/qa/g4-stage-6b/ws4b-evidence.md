# G4 Stage 6b · WS4b relightable retention and source recombination

**Status: WS4b review-corrected on branch `feat/g4-stage-6b-ws4b-relightable-retention` (on top
of `origin/main` `2a13dbac3`). It is not merged and does not claim Stage 6b closure.
WS6-correct adaptive refinement and WS1/WS2 concurrent work are not implemented here.**

This record covers the accepted WS4b scope: per-source unprojected linear field retention
(top-K plus one residual bucket) with per-source statistics sufficient to recompute reported
intervals, gain-only recombination that skips transport and reconstruction but still projects,
restricts and solves, explicit invalidation and replay boundaries, shared WS5 capacity
admission, residency and eviction, WS3 generation and atomic publication lifecycle, and
production qualification evidence. It follows C16, R6 and ADR §7 (gain-only row).

## Evidence class and boundary

| Item | Value |
| --- | --- |
| Production worker path | `apps/editor/tests/e2e/g4-stage-6b/ws4b-run.ts` → `apps/editor/tests/lib/render/g4/stage-6b-ws4b-qualification.ts`. Real optical client, scene host, caustic controller, publication binding and producer in the in-process production worker harness. Record: `evidence/ws4b/ws4b-qualification.json`. Not a booted-browser WebGPU run. |
| Production producer path | Real V1 mirror fixtures (`stage-6a-fixtures.ts`) through `produceCaustic` on both `studio-no-d1` and `d1-coupled` routes, with real D1 settle for the coupled journey. Real transport fixtures use distant sources (plus a rect admission/withholding boundary); point/rect/profile/cone/cloud/stored-gain invalidation is qualified at the descriptor/classification unit boundary. |
| Focused regression coverage | `stage-6b-ws4b-relightable.test.ts` (12 tests), `stage-6b-ws4b-production.test.ts` (14 tests): 26 tests pass. Existing WS4a/WS3/WS5/6a checks rerun on the same tree. |
| Static and architecture checks | `npm run lint:ci` passes with 0 errors and 0 WS4b warnings (48 pre-existing warnings in untouched files). `npm run check` and `npm run check:docs` pass. Architecture suite passes with exit 0. |
| Measured | All qualification rows, byte counts, phase timings and worker wall times in this record. |
| Analytical | Recombination linearity, gain-scaled moment identities and derived avoided-forward-ms-per-MiB ratios. |
| Provisional | Top-K default `4`; retention-store capacity ladder with simulated pressure (C33); ledger bytes, not physical M2 device footprint. |
| Unexecuted | Booted-browser WebGPU publication, physical `footprint`/`vmmap`, GC pauses and paired quiet-session latency (WS5/WS7). No physical capacity ceiling calibration is claimed. Production point/rect light traces are not in the WS4b runner. |

## Delivered architecture

### Retained representation

`apps/editor/src/lib/render/g4/relightable-store.ts` owns the relight representation.

- Top-K sources (ranked by base flux luminance descending, deterministic `sourceId` tie;
  budget field `relightTopK`, default 4) retain references to the captured field's per-cell
  `ReconstructedCellSource` entries (`valuesBase`, `densityBase`, provenance fields). Base
  arrays are **not copied**; only residual sums, index wrappers and moment summaries allocate.
- Sources beyond top-K fold into one residual sum-values bucket per cell. A residual source has
  no retained channel; any gain edit outside tolerance (including zero) replays transport. A
  within-tolerance residual radiometry perturbation is normalised to exact gain 1 so
  classification and recombination cannot disagree.
- Per-source domain-integral moment summaries keep integrated base flux, the full symmetric
  3×3 covariance matrix, the covariance estimator and sampling law. `integratedFluxBase` is
  summed across domains over the same sample space as the accepted report.
- Retained values stay in the captured field's frozen linear reconstruction (operator and
  bandwidth plan recorded by `reconstruction`). Recombination works on unprojected linear
  field values before projection/restriction; material response stays in RHS/readback and is
  applied once. Signed linear values are not clamped.
- Zero radiometry on a channel captured at positive radiometry gives gain 0 and hides the
  channel; zero→positive re-enables the same retained channel without tracing. A source
  captured at zero radiometry has no sampled transport or chromaticity: it remains gain 0
  (or relative gain 1 for residual) while zero so other channels can reuse, and reactivating
  it to positive radiometry fails closed with `zero-base-reactivated` and replays transport.

### Gain classification and invalidation boundary

The transport key (`g4-relightable-transport/v2`) holds epoch key, receiver geometry key, route,
shading digest, fog digest, sky/weather digest, replicates, max bounces, top-K, and sorted
transport-only source descriptors derived directly from `admitForwardSources` output (id, kind,
identity/geometry/shadow/cone/profile/cloud signature, stored gain; withheld emitters and
losing duplicate `sourceId` candidates are excluded, and `rect` shadow defaults to `true` to
match `admitAreaSource`). Radiometry is deliberately excluded and classified after lookup:

| Change | Decision |
| --- | --- |
| Proportional RGB radiometry (relative tolerance `1e-6`) | Recombine with relative scalar gain; statistics rebuilt from retained moments. |
| Zero radiometry (positive-at-capture channel) | Gain 0; hide channel (or all-zero field); positive reactivation reuses the same retained entry. |
| Zero-at-capture source staying zero / reactivated | Stays gain 0 (or residual gain 1) while zero; reactivating to positive replays with `zero-base-reactivated`. |
| Chromaticity change | Replay transport with `chromaticity-changed`. |
| Source set, kind, position/direction/geometry, shadow, cone/profile, cloud, stored gain | Transport key miss → replay. |
| Residual-bucket source gain edit beyond tolerance | Replay with `residual-source-gain-edit`; retained channels still serve later gain edits after the new trace retains. |
| Epoch/snapshot, shading, fog or weather invalidation | Transport key miss → replay; unpinned old entry released eagerly. |
| Higher `rootsPerReplicate` request than retained entry | Replay with `insufficient-retained-roots`. |
| Lower/equal `rootsPerReplicate` request (WS5 progressive first-valid stage) | Reuse the settled retained entry; statistics report its true retained roots. |

Gain values in reports are **relative multipliers** against the retained capture
(base radiometry → 1). They scale retained moments directly by `g` (variance by `g²`, standard
error by `g` for positive `g`); `baseGain` is preserved as metadata and is never divided twice.
Recombined `totalFluxReconstructed = totalFluxBase × capturedGainFactor × g`, preserving the
receiver-field scaling invariant when the captured gain factor is not 1. A regression test
covers non-unit `baseGain` and asserts the recomputed summary flux.

### Store, WS5 capacity, WS3 generations and fallback

- One store per scene host uses the existing shared `OpticalCapacity`: admission is one
  `admitTimeline` phase named `retention` in residency class `reproducible-cache`, owner
  `g4-relightable-retention`, with `registerCache` (recompute cost measured from
  forward+reconstruction). No parallel pool, scheduler or lifecycle exists.
- `acquire` pins an entry for the producer pass; `releaseHandle` unpins. The scene host pins a
  retained entry before `installAtomic`, attaches the live generation after install, and
  unpins the handoff pin. If the entry was already evicted, the candidate is stripped of
  `retentionId`/`retainedFieldBytes` and the generation charges the full field; if attachment
  unexpectedly fails, publication is withheld with `relight-retention-attachment-lost`. The
  scene host detaches on generation `released` and calls `releaseAll` on snapshot install,
  host dispose and `serveSceneHost.dispose`. Cancellation, supersession, worker disposal and
  failed delivery release pins and job scratch once.
- Shared per-source data retained by identity in the pinned entry is measured by exact
  inclusion-exclusion (`sharedFieldBytes(entryId, field)` using `plainDataAccountedBytes`),
  guaranteeing `(fieldBytes - shared) + entry.retainedBytes === unionBytes + 256` for both
  captured and recombined fields. When `recombineRetainedField` allocates new
  `ReconstructedCellSource` wrappers for `gain !== 1`, those wrappers are not in the retained
  graph and are charged 100% to the generation. `computeOutcomeBytes` in
  `resident-generation.ts` deducts the clamped `candidate.retainedFieldBytes` from generation
  residency only when `retentionId` is present. Dedicated unit and production tests verify
  exact shared-byte ownership across top-K, residual, gain=1 vs gain≠1 recombination,
  replacement, eviction, refusal and generation detachment.
- Admission is fail-closed and non-destructive: idle old entries can be evicted by the shared
  ledger to pay for a new entry, but an admission refusal does not destroy an existing cached
  entry. Refused production traces still publish and report `outcome: retention-refused` with
  `relight-retention-capacity-admission-refused`; the next edit misses and traces again.
- Evicted entries free their lease and replay on the next edit (`transport-key-miss`). Absent
  observers (`relightable` not supplied) keep the existing standalone path with
  `retention-unavailable`. No stale partial field is published; the scene host keeps atomic
  dual-slot publication and release ordering.

### Report and memory integration

`lifecycle.relight` reports mode (`traced`/`recombined`), outcome (`traced`, `retained`,
`recombined`, `retention-refused`, `retention-unavailable`), transport fingerprint, top-K,
retained channels, residual sources, entry/shared/moment bytes, retained entry id and roots,
relative gains, `statisticsRecomputed`, `forwardSkipped`, `missReason` and recompute cost.
`memory` adds retained channel count, entry bytes, shared field bytes, residual source count,
forward-skipped flag and recombined cell count. Candidates carry optional `retentionId` and
`retainedFieldBytes`.

## Numerical verification and statistical compatibility

Source fixture: two realistic distant sources on the mirror (sun 10 and moon 2.5 scaled ×2),
8 replicates × 256 roots (2,048 roots per source), studio route. Evidence: `journeys.equivalence`.
This separates two distinct claims:

1. **Exact frozen-field arithmetic proof:** On the captured frozen field, per-cell linear
   recombination (`base sun + 2 × base moon`) and gain-scaled moment recomputation are verified
   against independent algebra with **0 max absolute error and 0 max relative error**.
2. **Independent cold-trace statistical compatibility (not a proven equivalence bound):**
   Comparing the single 8-replicate recombined trace against 8 independent cold full traces
   using a two-sided 95% Welch Student-t test checks **statistical compatibility** (failure to
   reject equal means within sampling SE). Passing this check does **not** establish a proven
   equivalence bound (such as TOST) or certify WS6 spatial accuracy.

| Check | Result |
| --- | --- |
| Per-cell combined field vs independent arithmetic (`base sun + 2 × base moon`) | max abs error 0; max relative error 0 (exact) |
| Gain-scaled statistics vs retained base report | max relative error 0 (exact) |
| Recombined phase timings | forward 0 ms, reconstruction 0 ms, relight 0.599 ms, readback 0.133 ms, producer total 3.41 ms (base trace total 686 ms; forward 569.3 ms, reconstruction 54.8 ms) |
| Retained footprint | entry 82,211 B; base shared field 73,949 B; recombined shared field 57,093 B (new `gain !== 1` wrappers charged to generation); moments 1,448 B |
| Cold reference: 8 independent full traces with fresh seeds | 4,096 roots per run; mean wall 536.1 ms; mean flux 10.4031, sample SD 0.8078, mean SE 0.2856; per-source means sun 6.96054, moon 3.44254 |
| Recombined result | mean flux 9.95132 ± SE 0.93066 (relative SE 0.0935) |
| Statistical compatibility: two-sided 95% Welch Student-t (`|mean − ref| ≤ t·√(SE_prod² + SE_ref²)`) | difference 0.4518, combined SE 0.9735, t = 0.4641, df = 8.31, t₀.₉₇₅ = 2.306 → **statistically compatible (not an equivalence bound)**. Identity reconstruction is the same frozen operator on both traces. |
| Per-source Student-t compatibility | sun: 6.16082 ± 0.69374 vs 6.96054 ± 0.29343, t = 1.062, df 9.43, crit 2.262; moon: 3.79050 ± 0.62037 vs 3.44254 ± 0.19238, t = 0.5357, df 8.33, crit 2.306 → both statistically compatible. |
| Field luminance flux | relit 9.95132 vs cold mean 10.4031, difference 0.4518; within the same 95% t half-width. |
| Incident patch luminance | relit 39.8053 vs cold mean 41.6123, relative difference 0.04439, relative t = 0.4641 ≤ 2.306 → within relative 95% t half-width. This is a correlated functional of the same samples, not an independent patch interval. |

The cold reference uses fresh sampling seeds and independent full production traces. Per-cell
samples are correlated and are not treated as independent; only the aggregate flux and
per-source flux use the Student-t compatibility check. Retained moments reproduce the accepted
report's within-source covariance and independent-source SE combination; cross-domain
covariance stays `omitted` as accepted by WS6-measure. The full qualification runner completes
in about 12.0 s.

Additional nonzero production checks: repeated gain edits, zero-gain hide, all-zero field and
reactivation reuse one entry; residual replay; chromaticity, shading, source-set and snapshot
invalidation; eviction and capacity refusal; cancellation with one pin release and zero job
scratch; progressive stages; atomic replacement with zero ghost frames. Descriptor/classification
unit tests cover point position/shadow/cone/profile/decay/range/stored gain, rect
center/shadow/stored gain, cloud weather and proportional/zero radiometry per kind.

## Latency and measured value curves

All curves are single-run in-process measurements from the production producer or worker host;
they are not paired quiet-session M2 responsiveness claims.

### Before-and-after relighting latency (production worker host)

Two-source studio scene, 4 replicates × 512 roots, 2 sources, cell 0.25 m. Comparator is a
shading edit that invalidates transport and runs a full trace (receiver geometry reused).
Gain edit multiplies moon and recombines the retained entry.

| Pair | Full recompute wall (producer total) | Forward | Gain relight wall (producer total) | Relight phase | Forwarded roots | Speedup |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | 506.1 ms (503.4) | 470.6 ms | 4.042 ms (2.474) | 0.233 ms | 0 / full 4,096 | 125.2× |
| 1 | 478.9 ms (477.5) | 447.1 ms | 3.070 ms (1.917) | 0.261 ms | 0 / full 4,096 | 156.0× |
| 2 | 476.0 ms (474.6) | 445.4 ms | 2.826 ms (1.767) | 0.217 ms | 0 / full 4,096 | 168.4× |

Median: full recompute 478.9 ms, gain relight 3.070 ms, 156.0× wall speedup. Every gain row
had `mode: recombined`, `forwardSkipped: true`, `rootsForwarded: 0`; the worker held one
retained entry, three retained lookup hits, and zero ghost frames. Worker wall includes
cooperative slicing and publication polling; producer total and phases show the computation.

Progressive WS5 journey (`journeys.progressiveJourney`): budget 4 replicates × 1024 roots,
stages [128, 1024]. Base traces 8,192 roots across two retained stores. Gain edit hits the
settled 1024-root entry at both stages: mode `recombined`, 0 forwarded roots, retained roots
reported as 1024, variability roots 1024, 2 hits, 1 entry, no `refining` label. The
`insufficient-retained-roots` rule is exercised by the base refinement stage (128-root entry
cannot satisfy a 1024-root request).

D1-coupled journey: base 133.2 ms, gain relight 37.74 ms (coupled D1 solve still runs), mode
`recombined`, 0 forwarded roots, arithmetic error 0. Full recompute includes the coupled solve
and is not directly comparable to studio rows.

### Source-count value curve

Two-source base plus extra sources, 2 replicates × 128 roots, cell 0.25 m, top-K 4, studio
route. Base trace, then one retained-source ×2 gain edit.

| Sources | Retained / residual | Entry bytes | Recombined shared bytes | Moment bytes | Base total (forward + reconstruction) | Gain relight | Retained phase | Readback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 / 0 | 43,319 | 20,291 | 782 | 53.78 ms (29.57 + 12.71) | 2.861 ms | 0.195 ms | 0.152 ms |
| 2 | 2 / 0 | 82,115 | 56,997 | 1,448 | 129.5 ms (91.30 + 17.50) | 2.484 ms | 0.217 ms | 0.080 ms |
| 4 | 4 / 0 | 159,147 | 129,841 | 2,788 | 150.7 ms (113.1 + 25.17) | 2.707 ms | 0.330 ms | 0.085 ms |
| 8 | 4 / 4 | 174,403 | 130,325 | 5,468 | 267.8 ms (216.5 + 38.11) | 2.905 ms | 0.332 ms | 0.089 ms |
| 16 | 4 / 12 | 181,971 | 129,937 | 10,828 | 550.8 ms (433.4 + 104.3) | 2.609 ms | 0.384 ms | 0.136 ms |

Retained entry memory grows with top-K channels (1→4), then is nearly flat while residual
sources add only sum buffers and moment summaries; avoided forward time grows with source
count. Gain rows all forwarded 0 roots and had 0 forward/reconstruction phases. Derived
avoided-forward time per MiB of retained entry (measured forward ms ÷ entry MiB): 0.72, 1.17,
0.75, 1.30 and 2.50 s/MiB for 1, 2, 4, 8 and 16 sources. These ratios are analytical
quotients of single-run measurements, not independent throughput claims.

### Top-K value curve

Eight sources, same budget; top-K changed from 1 to 8. Retained-source ×1.5 edit, then a
residual-source ×2 edit.

| Top-K | Retained / residual | Entry bytes | Base shared field bytes | Base total | Retained gain edit | Residual-source edit |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 / 7 | 61,171 | 37,457 | 271.4 ms | 2.204 ms (recombined) | 248.2 ms (traced, `residual-source-gain-edit`) |
| 2 | 2 / 6 | 98,723 | 73,841 | 269.2 ms | 1.853 ms (recombined) | 278.5 ms (traced, replay) |
| 4 | 4 / 4 | 173,923 | 146,897 | 262.5 ms | 2.421 ms (recombined) | 252.3 ms (traced, replay) |
| 8 | 8 / 0 | 313,787 | 292,913 | 262.1 ms | 2.816 ms (recombined) | no residual source |

Retaining each extra channel costs about 35–47 KB (shared base entries plus residual fold).
Residual edits regain full-trace latency and must replay; after replay the new trace retains
again and serves later retained-channel edits.

### Capacity ladder and fallback

Pilot production trace (2 sources, 2 × 128): retained entry 80,894 B in the ladder store
(81,827 B reported by the producer with full covariance moments), base shared field 73,565 B,
geometry cache 331,937 B; base trace 79.73 ms. The ladder runs the production
`retain`/`acquire`/eviction path over this real field, with store CPU capacity as a fraction
of the measured entry size (simulated pressure, C33).

| Entry capacity | Retention outcome | Owner bytes | Retained gain edit | After pressure eviction |
| --- | --- | --- | --- | --- |
| 0.75× (60,671 B) | refused (`capacity-admission-refused`) | 0 | traced, `transport-key-miss` | — |
| 0.95× (76,850 B) | refused | 0 | traced, `transport-key-miss` | — |
| 1.00× (80,894 B) | retained | 80,894 | recombined | 1 eviction; acquire misses `transport-key-miss` |
| 1.02× (82,512 B) | retained | 80,894 | recombined | 1 eviction; acquire misses |
| 1.50× (121,341 B) | retained | 80,894 | recombined | 1 eviction; acquire misses |

Production refusal and recovery (`journeys.capacityLadder.productionRefusal`): with a pinned
structural hold at reconstruction, the real producer publishes with
`outcome: retention-refused`, label `relight-retention-capacity-admission-refused`, no entry;
after hold release the next gain edit misses (`transport-key-miss`), traces 512 roots and
re-retains (78.34 ms refused trace, 68.92 ms recovery trace).

Fallback replay rows (`journeys.fallbackScenarios`): chromaticity change 68.66 ms (512 roots,
`chromaticity-changed`); source-set addition 97.76 ms (768 roots); shading change 118.1 ms
(768 roots, receiver geometry reused). All are `mode: traced`, `forwardSkipped: false`.

## Verification and production reachability

- `stage-6b-ws4b-relightable.test.ts` (12 tests): transport key construction and invariants;
  admitted-source descriptor alignment and `rect` shadow default; zero-at-capture reuse and
  `zero-base-reactivated` fail-closed replay; gain classification and tiny-residual
  normalisation; non-unit `baseGain` moment and summary flux scaling; point/rect/profile/cone/
  shadow/cloud/stored-gain invalidation; residual fold and replay; store capacity admission/
  refusal, pinning by producer pin and generations, eviction, invalidation and release; exact
  inclusion-exclusion `sharedFieldBytes` across top-K, residual, gain=1 vs gain≠1 recombination
  and eviction; recombination exactness and cancellation; statistics recomputation.
- `stage-6b-ws4b-production.test.ts` (14 tests): direct producer gain edit against independent
  arithmetic and cold full trace, repeated edits/zero/reactivation, top-K residual replay,
  invalidation boundaries, eviction/refusal fallback, cancellation ledger; production source-
  admission invariants (withheld emitters, reordering, duplicate-ID swap invalidation, zero-at-
  capture reactivation); exact shared-byte ownership across top-K, residual, recombination,
  dual-slot replacement, eviction and detachment; production worker host gain-only relight,
  progressive stages, zero/all-zero/reactivation, chromaticity/shading/snapshot invalidation
  with atomic replacement and no stale presentation, supersession; and generation residency
  deduction.
- Existing accepted tests rerun clean: `stage-6a-producer`, `stage-6b-ws4a-lifecycle`,
  `stage-6b-ws3-production`, `stage-6b-ws5-scheduler-policy`, and
  `stage-6b-ws3-resident-generation`.

## Acceptance disposition

| Accepted WS4b requirement | Disposition |
| --- | --- |
| Per-source unprojected linear field under frozen reconstruction, top-K plus residual bucket, per-source statistics (C16/R6) | Implemented; exact frozen-field arithmetic and moment scaling verified (0 error); residual gain replays. |
| Gain edit recombines, projects, restricts and solves; no duplicate material response or normalization | Implemented; studio readback and D1-coupled RHS/solve run after recombination; signed linear values preserved; material response applied once; reconstructed summary flux preserves captured gain factor. |
| Statistics recomputed for every reported interval; no correlated-sample overclaim | Implemented from retained flux/covariance/estimator/sampling law; 8-replicate recombined trace is statistically compatible (two-sided 95% Welch Student-t, not a proven equivalence bound) with 8 independent cold full traces; patch luminance reported as correlated relative diagnostic. |
| Precision invalidation boundaries and bucketed replay | Implemented and covered for chroma, source set, shading, source signature, epoch/snapshot, fog/weather, stored gain, profile/cone/shadow/cloud and residual gain; roots-sufficiency rule documented and tested. |
| WS3 resident generations, WS4a proofs, WS5 capacity/admission/scheduling/cancellation | Implemented through the shared pool and existing generation/controller paths; producer pin and generation attachment handoff fail closed; progressive reuse and shared-byte deduction verified. |
| Atomic publication, replacement, zero stale illumination or wrong-epoch presentation | Existing atomic scene-host/binding path preserved; production journeys report zero ghost frames and released old generations on invalidation/supersession. |
| Explicit unavailable/refused/evicted/insufficient behaviour | `retention-unavailable`, `retention-refused`, eviction miss, higher-root miss and replay exits covered with labels and reports. |
| Measured value curves and latency/memory vs recomputation | Source-count, top-K, capacity ladder, progressive and paired latency rows recorded in `ws4b-qualification.json`, with derived avoided-forward time per MiB. |
| Presentation, responsiveness and lifecycle invariants | Focused production tests and worker journeys cover publication, cancellation, refusal and capacity cleanup. Booted-canvas presentation remains WS1/WS7. |

## Limitations and deferred obligations

- Booted-browser WebGPU publication, physical footprint, GC pauses and paired quiet-session
  responsiveness are not measured here; the in-process worker timings include cooperative
  slicing but not browser worker IPC or GPU upload.
- The capacity ladder uses ledger bytes and simulated pressure, not physical M2 ceilings.
  Final capacity calibration, eviction half-life and top-K selection remain WS5/programme work;
  top-K default 4 is provisional.
- Real production fixtures in the WS4b runner use distant sources. Point, rect, profile, cone,
  shadow, cloud and stored-gain transport descriptors are covered by unit classification and
  key tests, not by a separate WS4b production trace with those emitters.
- The cold statistical reference has 8 end-to-end randomisations × 2,048 roots; the retained
  trace has 8 replicates × 256 roots. It tests the accepted estimator on one scene, not the
  M = 200 production calibration required for adaptive/receiver changes by WS6/WS7.
- The retained representation assumes the frozen reconstruction operator is linear in the
  raw per-source field (current identity/Neumann reconstruction). A future nonlinear or
  spatially adaptive operator cannot reuse these values without a new retained form.
- Cross-domain covariance remains omitted as accepted; per-cell or per-patch intervals are not
  claimed from retained moments (only domain-integral flux and derived report intervals).
- Stored-gain edits are a transport change and replay; only radiometry gain edits reuse.
- The cache keeps the active entry plus entries pinned by live generations; idle superseded
  entries are released on the next retention admission or snapshot/dispose. A multi-entry idle
  history and eviction policy tuning remain WS5 work.

## WS6-correct handoff

WS6-correct can begin production integration on these contracts:

- Retain the captured field's linear per-cell values and frozen `reconstruction` report;
  inherited basis/sampling law keys, covariance estimator, sampling law and source moments are
  available in the entry. Any adaptive spatial refinement or changed bandwidth plan must
  either update the transport/reconstruction key (forcing replay) or extend retention with a
  versioned linear operator proof. Nonlinear reconstruction invalidates gain reuse.
- Keep the transport key separation: radiometry excluded (gain classified), geometry, shading,
  fog/weather, source signatures and top-K included; `rootsPerReplicate` is a minimum-quality
  match (`entry.roots >= request`), not a transport-key field. Adaptive stage budgets must
  preserve that ordering or request a fresh trace.
- Keep source identity and top-K/residual membership in retained moments; WS6 interval work
  that needs cross-domain covariance or additional moments must extend `RetainedSourceMoment`
  and its documented variance rules instead of reusing per-patch diagnostics as independent.
- Preserve the single shared WS5 capacity entry per retained field, the producer
  `pinEntry`/`attachGeneration`/`unpinEntry` handoff and the WS3 `retentionId`/
  `retainedFieldBytes` shared-byte deduction when adding refinement payloads.

## Reproduction

```sh
npx vite-node --config apps/editor/vitest.config.ts \
  apps/editor/tests/e2e/g4-stage-6b/ws4b-run.ts docs/qa/g4-stage-6b/evidence/ws4b
npx vitest run --mode fast \
  apps/editor/tests/lib/render/g4/stage-6b-ws4b-relightable.test.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws4b-production.test.ts
npm run check
npx vitest run --mode arch apps/editor/tests/arch
```

The runner writes `ws4b-qualification.json` next to this record; write to a scratch directory
if historical evidence must not be overwritten.
