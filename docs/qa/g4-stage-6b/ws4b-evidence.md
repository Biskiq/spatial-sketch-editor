# G4 Stage 6b · WS4b relightable retention and source recombination

**Status: WS4b implemented on branch `feat/g4-stage-6b-ws4b-relightable-retention` (evidence
source commit `ecdd350e9`, on top of `origin/main` `2a13dbac3`). It is not merged and does not
claim Stage 6b closure. WS6-correct adaptive refinement and WS1/WS2 concurrent work are not
implemented here.**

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
| Production producer path | Real V1 mirror fixtures (`stage-6a-fixtures.ts`) through `produceCaustic` on both `studio-no-d1` and `d1-coupled` routes, with real D1 settle for the coupled journey. |
| Focused regression coverage | `stage-6b-ws4b-relightable.test.ts` (9 tests), `stage-6b-ws4b-production.test.ts` (12 tests): 21 tests pass. Existing WS4a/WS3/WS5/6a checks rerun on the same tree: 47 passed. |
| Static and architecture checks | `npm run check` passes (0 errors). Architecture suite: 281 tests passed across 10 files; the runner logged one Vitest worker `onTaskUpdate` RPC timeout after all tests passed (no test failure). |
| Measured | All qualification rows, byte counts, phase timings and worker wall times in this record. |
| Analytical | Recombination linearity and gain-scaled moment identities (exact references). |
| Provisional | Top-K default `4`; retention-store capacity ladder with simulated pressure (C33); ledger bytes, not physical M2 device footprint. |
| Unexecuted | Booted-browser WebGPU publication, physical `footprint`/`vmmap`, GC pauses and paired quiet-session latency (WS5/WS7). No physical capacity ceiling calibration is claimed. |

## Delivered architecture

### Retained representation

`apps/editor/src/lib/render/g4/relightable-store.ts` owns the relight representation.

- Top-K sources (ranked by base flux luminance descending, deterministic `sourceId` tie;
  budget field `relightTopK`, default 4) retain references to the captured field's per-cell
  `ReconstructedCellSource` entries (`valuesBase`, `densityBase`, provenance fields). Base
  arrays are **not copied**; only residual sums, index wrappers and moment summaries allocate.
- Sources beyond top-K fold into one residual sum-values bucket per cell. A residual source has
  no retained channel; any gain edit to it (including zero) replays transport.
- Per-source domain-integral moment summaries keep integrated base flux, the full symmetric
  3×3 covariance matrix, the covariance estimator and sampling law. `integratedFluxBase` is
  summed across domains over the same sample space as the accepted report.
- Retained values stay in the captured field's frozen linear reconstruction (operator and
  bandwidth plan recorded by `reconstruction`). Recombination works on unprojected linear
  field values before projection/restriction; material response stays in RHS/readback and is
  applied once. Signed linear values are not clamped.
- Zero radiometry gives gain 0 and hides the channel; zero→positive re-enables the same
  retained channel without tracing. No field entry is removed on zero gain.

### Gain classification and invalidation boundary

The transport key (`g4-relightable-transport/v2`) holds epoch key, receiver geometry key, route,
shading digest, fog digest, sky/weather digest, replicates, max bounces, top-K, and sorted
transport-only source descriptors (id, kind, identity/geometry/shadow/cone/profile/cloud
signature, stored gain). Radiometry is deliberately excluded and classified after lookup:

| Change | Decision |
| --- | --- |
| Proportional RGB radiometry (relative tolerance `1e-6`) | Recombine with relative scalar gain; statistics rebuilt from retained moments. |
| Zero radiometry | Gain 0; hide channel (or all-zero field); statistics become 0. |
| Chromaticity change | Replay transport with `chromaticity-changed`. |
| Source set, kind, position/direction/geometry, shadow, cone/profile, cloud, stored gain | Transport key miss → replay. |
| Residual-bucket source gain edit | Replay with `residual-source-gain-edit`; retained channels still serve later gain edits after the new trace retains. |
| Epoch/snapshot, shading, fog or weather invalidation | Transport key miss → replay; unpinned old entry released eagerly. |
| Higher `rootsPerReplicate` request than retained entry | Replay with `insufficient-retained-roots`. |
| Lower/equal `rootsPerReplicate` request (WS5 progressive first-valid stage) | Reuse the settled retained entry; statistics report its true retained roots. |

Gain values in reports are **relative multipliers** against the retained capture
(base radiometry → 1). They scale retained moments directly by `g` (variance by `g²`, standard
error by `g` for positive `g`); `baseGain` is preserved as metadata and is never divided twice.
A regression test covers non-unit `baseGain`.

### Store, WS5 capacity, WS3 generations and fallback

- One store per scene host uses the existing shared `OpticalCapacity`: admission is one
  `admitTimeline` phase named `retention` in residency class `reproducible-cache`, owner
  `g4-relightable-retention`, with `registerCache` (recompute cost measured from
  forward+reconstruction). No parallel pool, scheduler or lifecycle exists.
- `acquire` pins an entry for the producer pass; `releaseHandle` unpins. `attachGeneration`
  pins a retained entry while its generation lives; the scene host attaches after
  `installAtomic`, detaches on generation `released`, and calls `releaseAll` on snapshot
  install, host dispose and `serveSceneHost.dispose`. Cancellation, supersession, worker
  disposal and failed delivery release pins and job scratch once.
- Shared per-source base arrays are charged by the retention entry; `computeOutcomeBytes` in
  `resident-generation.ts` deducts the clamped `candidate.retainedFieldBytes` from generation
  residency only when `retentionId` is present. A dedicated test checks exact subtraction,
  unreferenced no-deduction and clamp.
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

## Numerical and statistical qualification

Source fixture: two realistic distant sources on the mirror (sun 10 and moon 2.5 scaled ×2),
4 replicates × 512 roots, studio route. Evidence: `journeys.equivalence`.

| Check | Result |
| --- | --- |
| Per-cell combined field vs independent arithmetic (`base sun + 2 × base moon`) | max abs error 0; max relative error 0 |
| Gain-scaled statistics vs retained base report | max relative error `1.17e–16` (per-source flux, standard error, mean flux, relative SE) |
| Recombined phase timings | forward 0 ms, reconstruction 0 ms, relight 0.847 ms, readback 0.190 ms, producer total 3.38 ms (base trace total 940.2 ms; forward 823.1 ms, reconstruction 64.3 ms) |
| Retained footprint | entry 82,403 B; shared field bytes 75,827 B; moments 1,448 B; base field accounting 31,680 B |
| Cold full trace (fresh seeds, source key changed) | total 960 ms; 4,096 roots; mean flux 11.0768 ± SE 1.5009 vs recombined 8.2335 ± SE 1.5009 |
| Statistical agreement | mean-flux z = 1.894; sun z = 1.490; moon z = 1.576; field luminance-flux difference 2.843 ≤ 4 combined SE; all pass. Incident patch luminance relative difference 0.294 is z = 1.894 against the same relative 4-SE envelope (correlated functional, not an independent patch interval). |

The cold retrace uses fresh sampling seeds, so it is compared statistically, not bit-wise.
Per-cell samples are correlated and are not treated as independent; only integrated flux and
field luminance flux use the absolute 4 × √(SE_relit² + SE_cold²) bound. Retained moments
reproduce the accepted report's within-source covariance and independent-source SE combination;
cross-domain covariance stays `omitted` as accepted by WS6-measure.

Additional nonzero production checks: repeated gain edits, zero-gain hide, all-zero field and
reactivation reuse one entry; residual replay; chromaticity, shading, source-set and snapshot
invalidation; eviction and capacity refusal; cancellation with one pin release and zero job
scratch; progressive stages; atomic replacement with zero ghost frames.

## Latency and measured value curves

All curves are single-run in-process measurements from the production producer or worker host;
they are not paired quiet-session M2 responsiveness claims.

### Before-and-after relighting latency (production worker host)

Two-source studio scene, 4 replicates × 512 roots, 2 sources, cell 0.25 m. Comparator is a
shading edit that invalidates transport and runs a full trace (receiver geometry reused).
Gain edit multiplies moon and recombines the retained entry.

| Pair | Full recompute wall (producer total) | Forward | Gain relight wall (producer total) | Relight phase | Forwarded roots | Speedup |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | 1084 ms (1081) | 1030 ms | 6.70 ms (2.98) | 0.894 ms | 0 / full 4,096 | 161.6× |
| 1 | 1096 ms (1092) | 1035 ms | 6.53 ms (2.20) | 0.385 ms | 0 / full 4,096 | 167.9× |
| 2 | 791.1 ms (788.3) | 744.0 ms | 4.75 ms (1.99) | 0.320 ms | 0 / full 4,096 | 166.5× |

Median: full recompute 1084 ms, gain relight 6.529 ms, 166.0× wall speedup. Every gain row
had `mode: recombined`, `forwardSkipped: true`, `rootsForwarded: 0`; the worker held one
retained entry, three retained lookup hits, and zero ghost frames. Worker wall includes
cooperative slicing and publication polling; producer total and phases show the computation.

Progressive WS5 journey (`journeys.progressiveJourney`): budget 4 replicates × 1024 roots,
stages [128, 1024]. Base traces 8,192 roots across two retained stores. Gain edit hits the
settled 1024-root entry at both stages: mode `recombined`, 0 forwarded roots, retained roots
reported as 1024, variability roots 1024, 2 hits, 1 entry, no `refining` label. The
`insufficient-retained-roots` rule is exercised by the base refinement stage (128-root entry
cannot satisfy a 1024-root request).

D1-coupled journey: base 235.9 ms, gain relight 59.8 ms (coupled D1 solve still runs), mode
`recombined`, 0 forwarded roots, arithmetic error 0. Full recompute includes the coupled solve
and is not directly comparable to studio rows.

### Source-count value curve

Two-source base plus extra sources, 2 replicates × 128 roots, cell 0.25 m, top-K 4, studio
route. Base trace, then one retained-source ×2 gain edit.

| Sources | Retained / residual | Entry bytes | Shared field bytes | Moment bytes | Base total (forward + reconstruction) | Gain relight | Retained phase | Readback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 / 0 | 43,319 | 37,681 | 782 | 84.6 ms (47.5 + 17.4) | 1.97 ms | 0.248 ms | 0.182 ms |
| 2 | 2 / 0 | 82,115 | 75,539 | 1,448 | 136.7 ms (95.0 + 22.3) | 1.93 ms | 0.303 ms | 0.160 ms |
| 4 | 4 / 0 | 159,147 | 150,687 | 2,788 | 251.9 ms (186.1 + 39.2) | 4.11 ms | 0.469 ms | 0.111 ms |
| 8 | 4 / 4 | 174,403 | 151,171 | 5,468 | 481.4 ms (391.5 + 72.3) | 2.55 ms | 0.570 ms | 0.241 ms |
| 16 | 4 / 12 | 181,971 | 150,783 | 10,828 | 1000 ms (816.5 + 160.3) | 2.94 ms | 0.751 ms | 0.128 ms |

Retained entry memory grows with top-K channels (1→4), then is nearly flat while residual
sources add only sum buffers and moment summaries; avoided forward time grows with source
count. Gain rows all forwarded 0 roots and had 0 forward/reconstruction phases.

### Top-K value curve

Eight sources, same budget; top-K changed from 1 to 8. Retained-source ×1.5 edit, then a
residual-source ×2 edit.

| Top-K | Retained / residual | Entry bytes | Shared field bytes | Base total | Retained gain edit | Residual-source edit |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 / 7 | 61,171 | 37,777 | 497.9 ms | 3.31 ms (recombined) | 459.4 ms (traced, `residual-source-gain-edit`) |
| 2 | 2 / 6 | 98,723 | 75,351 | 456.8 ms | 3.23 ms (recombined) | 401.4 ms (traced, replay) |
| 4 | 4 / 4 | 173,923 | 150,783 | 432.7 ms | 2.23 ms (recombined) | 559.4 ms (traced, replay) |
| 8 | 8 / 0 | 313,787 | 301,559 | 468.2 ms | 2.01 ms (recombined) | no residual source |

Retaining each extra channel costs about 35–47 KB (shared base entries plus residual fold).
Residual edits regain full-trace latency and must replay; after replay the new trace retains
again and serves later retained-channel edits.

### Capacity ladder and fallback

Pilot production trace (2 sources, 2 × 128): retained entry 80,894 B in the ladder store
(81,827 B reported by the producer with full covariance moments), shared field 75,251 B,
geometry cache 331,937 B; base trace 126.4 ms. The ladder runs the production `retain`/`acquire`/eviction path over
this real field, with store CPU capacity as a fraction of the measured entry size (simulated
pressure, C33).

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
re-retains (132.1 ms refused trace, 132.3 ms recovery trace).

Fallback replay rows (`journeys.fallbackScenarios`): chromaticity change 106.1 ms (512 roots,
`chromaticity-changed`); source-set addition 155.7 ms (768 roots); shading change 154.4 ms
(768 roots, receiver geometry reused). All are `mode: traced`, `forwardSkipped: false`.

## Verification and production reachability

- `stage-6b-ws4b-relightable.test.ts` (9 tests): transport key construction and invariants;
  gain classification; non-unit `baseGain` scaling; residual fold and replay; store capacity
  admission/refusal, pinning by generations, eviction, invalidation and release; shared byte
  charging; recombination exactness and cancellation; statistics recomputation.
- `stage-6b-ws4b-production.test.ts` (12 tests): direct producer gain edit against independent
  arithmetic and cold full trace, repeated edits/zero/reactivation, top-K residual replay,
  invalidation boundaries, eviction/refusal fallback, cancellation ledger; production worker
  host gain-only relight, progressive stages, zero/all-zero/reactivation, chromaticity/shading/
  snapshot invalidation with atomic replacement and no stale presentation, supersession; and
  generation residency deduction.
- Existing accepted tests rerun clean: `stage-6a-producer` (14), `stage-6b-ws4a-lifecycle`
  (16), `stage-6b-ws3-production` (7), `stage-6b-ws5-scheduler-policy` (11),
  `stage-6b-ws3-resident-generation` (10) — 47 passed.

## Acceptance disposition

| Accepted WS4b requirement | Disposition |
| --- | --- |
| Per-source unprojected linear field under frozen reconstruction, top-K plus residual bucket, per-source statistics (C16/R6) | Implemented; exact arithmetic and moment scaling measured; residual gain replays. |
| Gain edit recombines, projects, restricts and solves; no duplicate material response or normalization | Implemented; studio readback and D1-coupled RHS/solve run after recombination; signed linear values preserved; material response applied once. |
| Statistics recomputed for every reported interval; no correlated-sample overclaim | Implemented from retained flux/covariance/estimator/sampling law; measured flux z within 4 combined SE; patch luminance reported as correlated relative diagnostic. |
| Precision invalidation boundaries and bucketed replay | Implemented and covered for chroma, source set, shading, source signature, epoch/snapshot, fog/weather and residual gain; roots-sufficiency rule documented and tested. |
| WS3 resident generations, WS4a proofs, WS5 capacity/admission/scheduling/cancellation | Implemented through the shared pool and existing generation/controller paths; progressive reuse and shared-byte deduction verified. |
| Atomic publication, replacement, zero stale illumination or wrong-epoch presentation | Existing atomic scene-host/binding path preserved; production journeys report zero ghost frames and released old generations on invalidation/supersession. |
| Explicit unavailable/refused/evicted/insufficient behaviour | `retention-unavailable`, `retention-refused`, eviction miss, higher-root miss and replay exits covered with labels and reports. |
| Measured value curves and latency/memory vs recomputation | Source-count, top-K, capacity ladder, progressive and paired latency rows recorded in `ws4b-qualification.json`. |
| Presentation, responsiveness and lifecycle invariants | Focused production tests and worker journeys cover publication, cancellation, refusal and capacity cleanup. Booted-canvas presentation remains WS1/WS7. |

## Limitations and deferred obligations

- Booted-browser WebGPU publication, physical footprint, GC pauses and paired quiet-session
  responsiveness are not measured here; the in-process worker timings include cooperative
  slicing but not browser worker IPC or GPU upload.
- The capacity ladder uses ledger bytes and simulated pressure, not physical M2 ceilings.
  Final capacity calibration, eviction half-life and top-K selection remain WS5/programme work;
  top-K default 4 is provisional.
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
- Preserve the single shared WS5 capacity entry per retained field and the WS3
  `retentionId`/`retainedFieldBytes` shared-byte deduction when adding refinement payloads.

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
