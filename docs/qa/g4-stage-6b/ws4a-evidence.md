# G4 Stage 6b · WS4a lifecycle and dependency-keyed reuse

**Status: WS4a implemented on branch `feat/g4-stage-6b-ws4a-lifecycle-reuse` (M2/qualification
evidence source commit `0bd11bca6`; review follow-up `d5f369cd6`), reconciled on top of merged
WS3 (`455bdc395`). It is not merged and does not claim Stage 6b closure. WS4b relightable
retention, WS5 capacity/scheduling policy, WS6 reconstruction corrections and WS1 dielectric
transport are not implemented here.**

This record covers the WS4a scope in the [Stage 6b design](../../plans/t2-light-and-form/g4-stage-6b.md):
dependency-keyed product reuse across D1 transitions and camera rest, receiver geometry reuse
per geometry epoch, an explicit studio/no-D1 execution route, the remaining non-glass W8
lifecycle journeys, the G3 post-interaction scheduling fix, and WS0 lifecycle observations for
G3 withholding needed by WS1 and WS7. It preserves fail-closed presentation, cancellation,
Stage/Preview isolation and existing transport semantics. It adds no parallel cache authority.

## Evidence class and boundary

| Item | Value |
| --- | --- |
| Browser M2 evidence (class P) | `evidence/ws4a/mounted.json`, `evidence/ws4a/mounted-lifecycle-summary.json`, run environment in `evidence/ws4a/run-environment.txt`. Floor tier: base Apple M2 (`Mac14,2`), 16 GiB (`17179869184` bytes), macOS 15.8.2, Node v26.7.0. Source commit `0bd11bca6`, branch `feat/g4-stage-6b-ws4a-lifecycle-reuse`; `trackedSourceDirty: false` at start and end. Run 2026-12-19T21:31:43Z to 21:40:59Z. **340/340 gates pass, 0 failures.** |
| Production worker path | `apps/editor/tests/e2e/g4-stage-6b/ws4a-run.ts` → `apps/editor/tests/lib/render/g4/stage-6b-ws4a-qualification.ts`. Real optical client, scene host, caustic controller, publication binding and producer in the in-process production worker harness. Record: `evidence/ws4a/ws4a-qualification.json`. Not a booted-browser G4 publication run. |
| Pinned baseline comparison | Independent instrument `apps/editor/tests/e2e/g4-stage-6b/ws4a-baseline-probe.ts` uses only baseline-compatible harness APIs. Three alternating candidate/baseline runs on the same M2 host: `evidence/ws4a/probe-{candidate,baseline}-{1,2,3}.json` and `evidence/ws4a/baseline-comparison.json`. Pinned baseline commit `0d4d41312`. Single-session diagnostic, not a paired quiet-session WS5/WS7 responsiveness claim. |
| Focused regression coverage | `stage-6b-ws4a-dependencies.test.ts` (15 tests), `stage-6b-ws4a-lifecycle.test.ts` (15 tests), combined WS3 `stage-6b-ws3-production.test.ts` (7 tests) and `stage-6b-ws3-resident-generation.test.ts` (10 tests), updated `stage-3a-d1-coupling.test.ts`, `stage-3c-composition-policy.test.ts` (+studio composition), `stage-3c-host-stage.test.ts` (+post-burst/D1 transition observation). The lifecycle tests cover coarsened-budget receiver reuse, deterministic `zero-caustic-rhs` absent classification and refusal reuse, shared stage/controller `shadingMemo` hits per D1 serial, early-refusal geometry release, failed/worker-cancelled recovery, a real studio fog-only edit through the shared resolver, studio transport rejection and recovery, retained refusal proof, receiver eviction and cold replay. |
| Browser-boundary limitation | The mounted exhibition World is a geographic, dielectric/geometric scene. Its full scene and `noDielectric` control still withhold G4 (`ordinary-partition-unqualified`; `forward-commit-refused` with `invalid-root-history` and `source-withheld:duplicate-source-id`). The browser run therefore verifies G3 lifecycle observations, post-burst recovery, exact refusal/start lifecycle and fail-closed epoch behavior, not published G4 product reuse on booted canvases. Product reuse, receiver geometry reuse and the explicit studio/no-D1 route are verified through the production worker path and focused tests. Booted-canvas G4 publication remains WS1/WS7. |

## Dependency model

The pure contract is `apps/editor/src/lib/render/g4/lifecycle-dependencies.ts`
(`G4_LIFECYCLE_DEPENDENCY_CONTRACT = 'g4-lifecycle-dependencies/v1'`). Every retained artifact
carries a `DependencyProof` bound to its dependency key; reuse requires a fresh verified proof
against the stored dependencies and key. Missing, malformed, unverified or mismatched proofs
invalidate. Presentation-only changes revalidate a retained product without invalidating it.

| Artifact | Dependency key | Explicit dependencies | Not dependencies |
| --- | --- | --- | --- |
| Physical caustic product | `JSON.stringify([scope, sources, shading])`, where `scope = JSON.stringify([epoch, capture, route])` | Accepted epoch key; optical capture dependency; execution route (`d1-coupled` or `studio-no-d1`); settled source key (sky/time, fog/weather, punctual lights and gains); shading table key (reflectance rho and specular parameters) | Camera, projection, viewport, surface, grading/exposure, D1 scheduling serial, D1 settle state, telemetry/observers |
| Receiver geometry | `JSON.stringify([epoch, sceneDigest, patchSizeM, cellSizeM, maxLeaves])` | Accepted epoch key; deterministic 64-bit occurrence digest (sorted path, mesh revision, world matrix, parity, material IDs, unqualified markers; not cryptographic); requested receiver budget (`cellSizeM` is the requested budget, not the resolved coarsened size; resolved size and `receiver-coarsened` stay on the cached entry) | Sources, weather, shading, route, D1 serial, presentation |
| Outcome refusal (`withheld`/`absent` only) | Same physical caustic product key | Same physical caustic dependencies; bound by `bindCausticOutcomeDependencies` (`reason: 'refusal-bound-to-dependencies'`) | Same presentation-only state. `failed`, `cancelled` and `superseded` are never retained as refusals. |

Transition classification (`classifyLifecycleTransition`) separates physical invalidation from
presentation and scheduling:

- **Capture unavailable** (`client.dependencyKey() === null`: capture drop, uninstall or
  incomplete geometry): invalidate the product, clear the retained product and fail closed. A
  later capture with the same bytes does not resurrect the old product (ABA-safe).
- **Transient lack of physical inputs** (D1 transition): stop obsolete in-flight work and
  withhold presentation, but retain the verified product. If the same physical key returns,
  reuse it without a worker request. If physical inputs differ, the fresh proof invalidates it.
- **Presentation-only change** (camera/view, grading, D1 serial/resettle): expose the retained
  product again after fail-closed withholding, with no recomputation.
- **Epoch or physical input change** (capture, route, sources, shading): invalidate before a new
  update starts; a superseded/epoch-stale result never installs.

Retained out-of-date outcomes follow the same rule: only deterministic `absent`/`withheld`
outcomes keyed to unchanged physical dependencies are reused across a derived transition
(`outcomeReused`), while any physical key change recomputes. Reuse requires the stored
`outcomeDependencies` snapshot and a verified prior proof; a missing `prior.dependencies` snapshot
invalidates with `reason: 'unverified-prior-proof'`, all `bind*` helpers fail closed with
`reason: 'malformed-dependency'` on malformed inputs, and a missing or bad refusal dependency
snapshot clears the refusal and recomputes. A verified reuse replaces the stored proof with a
fresh `reusable` proof (`reason: 'unchanged-physical-dependencies'`, verified, no changes).
`failed` outcomes are never retained: they increment `failed`, set
`retryAfter = { serial, key: nextKey }` and clear `key = null`. Worker-side `cancelled` outcomes
also clear `key` and set `retryAfter`. D1 non-injection is deterministic: a `caustic.status ===
'off'` result (such as `zero-caustic-rhs`) returns `absent`, `withheld` returns `withheld`, and
only an injected caustic with no attached ordinary baseline returns `superseded`
(`ordinary-baseline-unavailable`).
D1-coupled retries wait for D1 to settle anew; studio-route supersession, rejection or a worker
crash waits for a dependency-key change or for capture loss and fresh acceptance. The stage
calls `controller.read()` on a D1 transition even while it publishes `null`, so the controller
observes the transition and stops obsolete in-flight work while presentation stays fail-closed.
`classifyLifecycleTransition` is the controller's classification path for transient input loss
and route changes.

## Implementation decisions

- **Controller retention (`g4/caustic-controller.ts`).** One published product (`current`) is
  retained with its verified dependencies, route and stage request. On D1 loss the controller
  returns `null` (the G3 binding fails closed and clears presentation) but keeps `current`; on
  return it proves reuse with `proveCausticProductReuse` and returns the same request. No starts,
  worker requests or publication builds occur on a verified reuse. On proof invalidation it drops
  the retained product before starting a new update. Retained refusals store their dependency
  snapshot and bound proof; a verified reuse rewrites the proof as `reusable` with no changes,
  and a failing proof check clears the refusal. Failed and cancelled outcomes are never retained
  as refusals; failed sets `retryAfter = { serial, key: nextKey }` and clears `key`, and
  worker-side cancelled also clears `key` and sets `retryAfter`. D1 non-injection returns
  `absent` for `caustic.status === 'off'` and `withheld` for `withheld`; only a missing ordinary
  baseline on an injected caustic returns `superseded`. Stats add `reused`,
  `outcomeReused`, `retainedOutcome`, `retainedKey`, `route` (the current route or the last valid
  route when an outcome is withheld) and `lastDependencyProof`; events add `reused`. Added option
  `studio?: () => StudioCausticLighting | null` supplies explicit non-geographic lighting only
  when D1 is absent.
- **Receiver geometry cache (`g4/receiver-geometry-cache.ts`).** One bounded entry per
  `OpticalScene` in a `WeakMap`, keyed by the requested-budget geometry proof; the resolved cell
  size and `coarsened` flag are stored on the entry, so a coarsened build reuses across shading
  and source edits with `builds: 1`, `reuses >= 1`, `invalidations: 0`, `releases: 0`. Lookup
  proves reuse first; a mismatched key or unverified entry clears the old entry and records the
  invalidation and release before any rebuild, including when the rebuild is refused. Store
  replaces a different geometry epoch entry. `releaseReceiverGeometry(scene)` clears the entry
  (incrementing invalidations and releases, setting `lastProof: null`) and is called on snapshot
  commit, host/serve disposal, and at the top of `produceCaustic` for a stale epoch before early
  admission exits. After a refused or absent new epoch, `residentKey` is `null` and
  `residentBytesModeled` is `0`. Stats expose
  `builds/reuses/invalidations/releases/residentBytesModeled/residentKey/lastProof`. It is a
  geometry lifetime cache inside the producer, not a solver, scheduler or capacity ledger. The
  scene digest is deterministic across renders (occurrence structure, not page/display state).
- **Explicit studio/no-D1 route (`transport/non-geo-lighting.ts`, `g4/studio-readback.ts`).**
  G3 and G4 share one resolver for `sky === null` or the explicit `studio` preset with punctual
  lights (`sources.key = non-geo#<punctual.key>#fog=<JSON.stringify(fog ?? [])>`, label
  `non-geographic-sources`), so both use the same physical sources, fog and reflectance for
  exact reuse; a fog-only edit changes the shared source key and invalidates the retained
  product. Other stylized non-geographic skies
  remain withheld; geographic skies stay D1-coupled. The G4 readback is a distinct
  `studio-no-d1` provenance with certificate
  `{ kind: 'explicit-no-d1', route: 'studio-no-d1', fieldStatus, reason: 'no-d1-route' }`,
  labels `studio-no-d1` and `explicit-diffuse-route`, zero ordinary patch terms, caustic
  `firstResponse` only and zero bounce. Composition (`g4/composition-policy.ts`) composes Q on
  this explicit route even when D1 is missing, while preserving `no-d1`, `closure-miss` and
  `qualified: false`; generic missing D1 without this explicit route still falls back to ordinary
  radiance. The G3 stage wires the same non-geo sources in `transport/world-g3.svelte.ts`.
- **G3 `endedFor` fix and D1 observation (`transport/stage.ts`).** `endedFor` is now cleared
  when the view key changes, when scene/camera/size is unavailable, and on invalid-shown hide.
  The former defect (`endedFor` surviving a camera burst and matching the exact base inputs
  forever) is fixed; the two failing WS0 baseline gates now pass on both backends. On an
  unsettled D1 transition the stage still calls the caustic controller's `read()` so it observes
  the transition, cancels obsolete work and retains its verified product, but publishes `null`
  so presentation stays fail-closed.
- **WS0 runner observations (`tests/e2e/g4-stage-6b/mounted.mjs`).** `lifecycleObservations`
  records G3 owned/unresolved/`withheldRatio`/epoch/labels and caustic controller state at
  `initial`, `noDielectric`, `skyEdit`, `interactionHidden` and `interactionSettled` on Stage and
  Preview; `row.interaction.causticLifecycle` records burst deltas. New gates check observation
  availability, current epoch, finite ratios, explicit labels, post-burst finality/ownership,
  0 burst caustic starts and exactly one new dependency-keyed G4 update per accepted source
  change. Existing gates are unchanged.

## Measured results

### Booted production canvases (WS0 runner, floor M2)

Source commit `0bd11bca6`; 340/340 gates pass on WebGPU and forced WebGL2 (WS0 baseline was
248/252 with the four post-burst G3 failures). The evidence bundle files were tracked and
modified in place during this run (`evidenceOutputsDirty: true`); `trackedSourceDirty` is false
at start and end and no source file changed.

| Measure | WebGPU | Forced WebGL2 |
| --- | --- | --- |
| Initial D1/G3 settle (Stage / Preview) | 112,372 ms (112,372 / 111,363) | 107,314 ms (106,054 / 107,314) |
| `noDielectric` accepted-source journey | 57,868 ms; hide and epoch change on both | 55,580 ms; hide and epoch change on both |
| Sky-edit accepted-source journey | 57,589 ms; hide and epoch change on both | 56,569 ms; hide and epoch change on both |
| Post-burst new final G3 pass (Stage / Preview) | 24,919 / 25,004 ms after burst end | 24,884 / 25,057 ms after burst end |
| Post-burst overlay presentation (Stage / Preview) | 24,920 / 25,006 ms after burst end | 24,886 / 25,060 ms after burst end |
| Post-burst recovery work | 1 requested, 1 final pass, 0 cancelled, 0 superseded | 1 requested, 1 final pass, 0 cancelled, 0 superseded |
| Final wrong-epoch presentations (Stage / Preview) | 0 / 0 | 0 / 0 |
| Mounted stale-draw fault injection | 1 real stale draw, wrong-epoch delta 1, cleared, hidden fail-closed | Same |
| G4 caustic starts, initial → `noDielectric` → sky edit | 1 → 2 → 3 (each accepted source change starts one update) | 1 → 2 → 3 |
| G4 caustic starts during 90-frame interaction burst (telemetry on) | delta 0 (starts 3 → 3) | delta 0 (starts 3 → 3) |
| G4 publications / withheld outcomes | 0 / 3 (`ordinary-partition-unqualified`, `forward-commit-refused`, `ordinary-partition-unqualified`) | 0 / 3 (same reasons) |
| G4 caustic observation route / refusal proof | `d1-coupled`; retained refusal proof `reusable` (`unchanged-physical-dependencies`) | Same |
| Receiver geometry cache after sky edit | `builds 1, reuses 0, invalidations 1, releases 1`; 0 modeled bytes; `residentKey: null` | Same |
| Receiver geometry cache at interaction hidden/settled | `builds 1, reuses 0, invalidations 1, releases 1`; 0 modeled bytes; `residentKey: null` | Same |

Browser G3 lifecycle observations (Stage ratios; Preview confirms the same withholding):

| Transition | WebGPU Stage owned / unresolved / withheld | WebGL2 Stage owned / unresolved / withheld | Observation state |
| --- | --- | --- | --- |
| Initial full scene | 1,213 / 7,325 / 85.79% | 1,193 / 7,345 / 86.03% | Final, epoch current, overlay shown, explicit labels |
| `noDielectric` control | 289 / 6,181 / 95.53% | 305 / 6,165 / 95.29% | Final, epoch current, overlay shown |
| Sky edit | 1,316 / 7,222 / 84.59% | 1,307 / 7,231 / 84.69% | Final, epoch current, overlay shown |
| Interaction hidden (burst end) | 1,316 / 7,222 / 84.59% | 1,307 / 7,231 / 84.69% | Final, epoch current, overlay hidden fail-closed |
| Interaction settled | 1,316 / 7,222 / 84.59% | 1,307 / 7,231 / 84.69% | Final, epoch current, overlay shown |

Preview withheld ratios: WebGPU 86.07% initial, 95.55% `noDielectric`, 84.59% sky edit and
post-burst; WebGL2 85.93%, 95.39%, 84.50% sky edit and post-burst. Labels on every observation
include `caustic-omitted`, `closure-diffuse-only`, `closure-directional-coupling`,
`mixed-resolution-conservative-ownership`, `shading-normal-leak`, `tile-resolution-capped`,
`uncertain-paths` (and `path-truncated` on WebGL2 observations). **This is honest withholding
evidence for WS1/WS7: WS4a does not resolve the 84.6%–95.5% G3 primary-pixel withholding or the
graded-frame speckle.** The full-scene baseline rate (85.8%–86.0%) is preserved, not improved.

### Production worker-path qualification

From `evidence/ws4a/ws4a-qualification.json` (2026-12-19, commit `0bd11bca6`; fixture is the
two-surface harness, not the exhibition World):

| Journey | Result |
| --- | --- |
| D1 transition then camera rest | Initial publication 1 start/1 worker request; during D1 transition presentation withheld while product retained; on return `reused = 1`, starts delta 0, worker requests delta 0, presentation restored in 0.969 ms; camera frames keep starts and worker requests unchanged; later source edit proves `changed:sources` invalidation and a new publication |
| Receiver geometry per epoch | 8 shading-only edits reuse one geometry (`builds 1`, `reuses 8`, 8 row proofs `unchanged-geometry-dependencies`; receiver timings total 48.41 ms vs 63.7 ms first build); epoch/scene edit evicts, producing `builds 2`, `invalidations 1`, `releases 1`, `reuses 8`, modeled resident 293,504 bytes |
| Explicit studio/no-D1 route | Initial publication on `studio-no-d1` with worker request 1, readback `qualified: true`, certificate `explicit-no-d1`; shading edit proves `changed:shading`, source edit proves `changed:sources` (2 starts each); presentation withheld and republished; zero D1 terms and zero bounce verified in tests |
| Real studio fog-only edit | A real `Scene` + `DirectionalLight` + `weatherScenes` fog volume through `resolveNonGeoLighting` (the same resolver both G3 and G4 use): `nonGeoRouteAvailable` accepts null/studio and refuses stylized; the shared source key includes `fog=`; a density-only edit changes that key, hides presentation, proves `changed:sources` (`matched: ['epoch','capture','route','shading']`), republishes on `studio-no-d1` and marks `receiverGeometryReused: true` |
| Weather, remote blocker, alpha arrival | Each material source change produces a verified invalidate proof (`changed:sources`/`changed:sources`/`changed:sources`) and a new publication; weather edit reuses the geometry key. This journey is a settled source-key edit on the D1-coupled route; the real fog mechanics are covered by the studio fog journey |
| Repeated frames, accepted-state restore, scrub | These are modeled production-controller journeys, not UI actions. Repeated unchanged frames/views do not start a new update; capture dependency loss clears retained state fail-closed (modeled Escape/cancel path); fresh acceptance starts a new update; scrub converges a new publication with no stale layer. No UI Save/Escape/Undo/Redo action is mounted in this harness (the manual roughness reset and `queries.invalidate('source')` stand in for accepted-state restore) |
| Constrained budget + refusal reuse | Geometry budget refusal (`withheld`, `receiver-leaf-budget-exceeded`) is retained across a D1 transition: same key returns `outcomeReused = 1` with no new worker request and a verified proof (`outcome: 'reusable'`, `reason: 'unchanged-physical-dependencies'`, no changes); `route` reports `d1-coupled`; a new physical key re-attempts once |
| Cold replay | Same-process replays share one process with different `world:N` project scopes (different Monte Carlo seeds): deterministic receiver geometry, contract, caster/source and report parity; mean flux relative difference 0.0271 (Monte Carlo tolerance). Focused test resets the module scope to produce a **bit-identical** caustic field and geometry on cold replay |
| Two-source studio gain | Sun and moon are represented separately (`perSource`); changing moon gain 2.5 → 5 hides presentation, proves `changed:sources`, publishes again with moon flux ratio 1.954 and sun still present; route `studio-no-d1` |

### Pinned baseline comparison (independent probe)

Median of three alternating runs on the same M2 host (`baseline-comparison.json`):

| Measure | Pinned baseline `0d4d41312` | WS4a candidate `0bd11bca6` | Change |
| --- | --- | --- | --- |
| D1 transition starts / publications / worker requests | +1 / +1 / +1 | 0 / 0 / 0 (`reused = 1`) | Recomputation eliminated |
| Time to valid presentation after D1 resettle | 324.2 ms | 0.304 ms | −323.9 ms (−99.91%) |
| Total after D1 resettle | 327.3 ms | 3.453 ms | −323.8 ms |
| Valid immediately after D1 resettle | false | true | Fail-closed during transition, immediate verified reuse |
| 8 shading edits: receiver timings total (median per edit) | 531.1 ms (65.43 ms) | 53.96 ms (6.276 ms) | −477.1 ms (−89.84%) |
| 8 shading edits: total shading latency (median per edit) | 2,474 ms (299.4 ms) | 1,869 ms (230.1 ms) | −605 ms (−24.45%) |
| 8 shading edits: receiver geometry builds / reuses | 8 / 0 | 1 / 8 | 7 builds eliminated |
| Orbit camera frames | 0 starts / 0 publications / 0 requests | 0 / 0 / 0 | Unchanged (camera never physical) |
| D1 transition hidden fail-closed | true | true | Preserved |

The probe baseline keeps the original recomputation path on D1 transitions; the candidate
eliminates it. Timings are single-session diagnostics with host and circular-timing variation;
they are not a paired WS5/WS7 responsiveness claim.

## Verification summary

| Check | Result |
| --- | --- |
| `npm run check` | exit 0; svelte-check 0 errors (17 warnings in 11 files) |
| Combined WS3+WS4a focused fast suite (ws4a dependencies 15 + lifecycle 15, WS3 production 7 + resident generation 10) | 4 files, 47 tests pass |
| Focused G4 fast suite (stage-6a-producer, stage-6a-integration, ws4a dependencies/lifecycle, stage-3c host-stage/composition/publication, stage-3b q-receiver, stage-3a d1-coupling) | 7 files, 77 tests pass; with the combined WS3 tests, 11 files and 122 tests pass |
| Review follow-up checks on `d5f369cd6` plus withheld-branch test `9e4c8b5b2` | lifecycle file full run 15/15; focused 11-file suite 122/122; `npm run check` exit 0 (0 errors, 17 warnings); `ws4a-run.ts` exit 0 into a temporary directory. M2 evidence was not rerun and remains from `0bd11bca6`. |
| Merge-queue timeout follow-up `97aa35062` | `stage-6a-integration.test.ts` transition waits raised to 90 s and the test timeout to 180 s for concurrent fast-shard load; single-file run 8/8 and `npm run check` exit 0. |
| Full G4 fast directory `apps/editor/tests/lib/render/g4` | 52 files, 421 tests pass on `0bd11bca6` |
| Architecture tests `npx vitest run --mode arch apps/editor/tests/arch` | 10 files, 281 tests pass on `0bd11bca6` |
| WS4a qualification runner | exit 0; `ws4a-qualification.json` artifact from `0bd11bca6`; rerun on the follow-up tree into a temporary directory passes |
| Floor M2 WS0 runner into `evidence/ws4a` | exit 0; 340/340 gates, 0 failures, both backends, `trackedSourceDirty: false`; sky-edit and interaction caches show `residentKey: null`, `residentBytesModeled: 0` |
| `npm run check:docs` | passes after this evidence commit |

## Integration with WS3 (landed)

WS3 (`feat/g4-stage-6b-ws3-resident-generation`, PR #627) merged to `main` as `455bdc395`
before this branch was reconciled. The WS4a work is rebased onto that merged WS3 tree as source
commit `0bd11bca6`; this record and its evidence are generated from that combined tree. Both
workstreams edit `caustic-controller.ts`, `world-skylight.svelte.ts`,
`transport/world-g3.svelte.ts`, `transport/stage.ts`, `transport/shading.ts` (WS3),
`stage-6a-worker-harness.ts`, `publication.ts` and `publication-binding.ts` (WS3), and the
programme/QA docs. The combined tree keeps:

1. **Controller (`g4/caustic-controller.ts`).** WS3 resident-generation fields
   (`generationId`, `residentBytes`, `releasedGenerations`, `releaseRequests`, `shadingMemo`),
   `released` event, `requestOf` resident-generation branch, client union return
   `CausticOutcome | CausticResidentOutcome`, optional `releaseCausticGeneration` client method,
   and `shadingMemo` option are preserved. WS4a retained product/outcome proof fields (`reused`,
   `outcomeReused`, `retainedOutcome`, `retainedKey`, `route`, `lastDependencyProof`), `reused`
   event, `studio` option, `route` job field, refusal dependency snapshot/proof and the
   stage-observed D1 transition path are combined with them. A retained product keeps its
   generation token live while presentation is withheld across a transient D1 loss; the
   generation releases only on capture loss (`dependencyKey() === null`), verified proof
   invalidation/key change, realm loss or disposal. A retained resident request republishes the
   same generation token; physical invalidation releases the token before the new job starts.
2. **Shading memo (`transport/shading.ts`).** WS3's shared `createTransportShadingMemo()` is
   passed into the WS4a controller and G3 stage; the physical dependency proof uses the
   returned `TransportShading.key` (material/rho/specular key), not the memo stats key that
   includes D1 serial. One memo is shared; no second shading cache exists. The controller
   passes the full settled D1 state (including `serial`) to the memo, matching `stage.ts` on
   D1-coupled frames, so both callers share one cached entry per D1 serial while `shading.key`
   stays invariant to D1 rescheduling.
3. **Publication binding/generation (`publication-binding.ts`, `publication.ts`).** Both the
   inline candidate (WS4a studio route and existing tests) and WS3's generation candidate are
   supported. WS4a request identity (`sceneRevision`, dependencies, expected identity,
   reflectance) and route/certificate provenance pass through the WS3 publication version and
   descriptor readback summary, so studio `explicit-no-d1` publications keep their labels and
   certificates. WS3's publication memo re-checks liveness on retained request reuse; a
   released generation fails closed even when a retained product exists. WS4a's
   `qualified: false` composition behavior for `no-d1`/`closure-miss` remains.
4. **Stage and World wiring.** The WS4a `endedFor` clearing and the controller `read()` call on a
   D1 transition (while publishing `null`) are preserved alongside WS3's
   `CausticAnyPublication`/shared `shadingMemo` changes. `world-skylight.svelte.ts` passes the
   shared shading memo and WS4a's studio callback (`nonGeoRouteAvailable`/
   `resolveNonGeoLighting`); `world-g3.svelte.ts` keeps the non-geo sources. The shared
   `sources.key` keeps `fog=...`; both G3 and G4 observe the same fog key so a fog-only edit
   invalidates the retained caustic product. Stage/Preview separation and retained-generation
   staging remain.
5. **Capacity and lifetime.** WS3's capacity ledger charges the resident generation; a retained
   generation across a D1 transition keeps its lease while presentation is withheld. Release
   stays aligned with generation release (capture loss, physical invalidation, replacement,
   disposal). WS4a adds no ledger or eviction policy; WS5 owns capacity/scheduling policy.
6. **Harness/tests.** WS4a `{ studio, deterministicMaterials }` options and `accept()` helper are
   combined with WS3's release instrumentation in `stage-6a-worker-harness.ts`; both `ws4a` and
   `ws3` evidence scripts remain. Combined verification on `0bd11bca6` passed: 45 WS3+WS4a
   focused tests (15 dependencies, 13 lifecycle, 7 WS3 production, 10 WS3 resident generation),
   11 focused G4 files / 119 tests, `npm run check`, architecture tests (281), `npm run
   check:docs`, `ws4a-run.ts`, and the M2 runner (340/340 gates on both backends from clean
   tracked source). Review follow-up `d5f369cd6` plus the producer withheld-branch test
   `9e4c8b5b2` reran the lifecycle file (15), focused 11-file suite (122), `npm run check` and
   `ws4a-run.ts` (all pass); merge-queue timeout follow-up `97aa35062` widened the
   `stage-6a-integration` transition waits and timeout (single-file run 8/8, `npm run check`
   pass); architecture and M2 evidence remain on `0bd11bca6`.

## Remaining limitations

- **G3 withholding and visual convergence are not resolved.** Mounted evidence preserves
  84.6%–95.5% unresolved primary pixels and coarse graded-frame speckle. Root cause and
  reduction remain WS1/WS4c (`uncertain-paths`, `shading-normal-leak`, 64 spp full-pixel
  rejection); graded-frame visual acceptance remains WS7. WS4a only captures lifecycle
  observations and gates.
- **Booted-canvas G4 publication is not demonstrated.** The exhibition World still withholds
  the full dielectric scene with `ordinary-partition-unqualified` and `noDielectric` with
  `forward-commit-refused` (`invalid-root-history`, `source-withheld:duplicate-source-id`).
  Those are pre-existing WS1/WS6 transport/admission deficiencies, not WS4a changes. Product
  reuse and studio/no-D1 execution are demonstrated on the production worker path, not on
  booted canvases.
- **Explicit studio/no-D1 route coverage is narrower than D1.** It applies only to `sky === null`
  or the `studio` preset with at least one punctual light. Other stylized non-geographic skies
  remain withheld by G3. Its readback is qualified on its own explicit route (no D1 terms,
  zero bounce), while G3 composition keeps `no-d1`, `closure-miss` and `qualified: false`.
- **UI lifecycle actions are modeled, not mounted.** The qualification journeys for repeated
  frames, accepted-state restore (called Escape/cancel in the WS4a scope) and scrub drive the
  production controller through capture loss, fresh acceptance and source-key edits. No UI
  Save, Escape, Undo or Redo action is mounted in this harness; Save with unchanged inputs is
  modeled by repeated frames/views. The manual roughness reset and `queries.invalidate('source')`
  stand in for accepted-state restore. Browser evidence covers only the mounted lifecycles
  recorded in `mounted.json`.
- **Studio transport rejection and crash recovery.** A studio-route supersession, rejection or
  worker crash holds presentation fail-closed and does not hot-retry the same key. Recovery
  needs a dependency-key change or capture loss and fresh acceptance (verified by the focused
  crash test). A typed worker-restart acknowledgment or scheduling policy is WS5 scope.
- **Studio wiring verification boundary.** The real-fog test and qualification journey exercise
  the shared `resolveNonGeoLighting` resolver, `weatherScenes`, the controller and the studio
  readback in the production worker harness. The Svelte `world-g3`/`world-skylight` binding is
  covered by typecheck and composition policy tests, not by a booted browser studio World (the
  exhibition World is geographic).
- **Cold replay.** The qualification runner compares two same-process replays with distinct
  project-scoped Monte Carlo seeds (mean flux relative difference 0.0271 in the recorded run,
  geometry/contract parity exact). Bit-identical cold parity is verified by the focused test
  using a fresh module scope. Cross-process hardware replay has not been measured.
- **Baseline comparison scope.** Three alternating single-session probe runs, not a paired
  quiet-session responsiveness study; timings include host noise and are not WS5/WS7 adoption
  claims.
- **Out of scope:** WS4b relightable retention/gain recombination, WS5 capacity/scheduling
  policy and eviction, WS6 reconstruction corrections, WS1 dielectric transport and final WS7
  qualification are not implemented. WS3 generation integration is present on this branch
  (reconciled onto merged WS3 `455bdc395`).

## Reproduction commands (repo root)

```sh
npx vitest run --mode fast \
  apps/editor/tests/lib/render/g4/stage-6a-producer.test.ts \
  apps/editor/tests/lib/render/g4/stage-6a-integration.test.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws4a-dependencies.test.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws4a-lifecycle.test.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws3-production.test.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws3-resident-generation.test.ts \
  apps/editor/tests/lib/render/g4/stage-3c-host-stage.test.ts \
  apps/editor/tests/lib/render/g4/stage-3c-composition-policy.test.ts \
  apps/editor/tests/lib/render/g4/stage-3c-publication.test.ts \
  apps/editor/tests/lib/render/g4/stage-3b-q-receiver.test.ts \
  apps/editor/tests/lib/render/g4/stage-3a-d1-coupling.test.ts
npx vite-node --config apps/editor/vitest.config.ts \
  apps/editor/tests/e2e/g4-stage-6b/ws4a-run.ts docs/qa/g4-stage-6b/evidence/ws4a
npx vite-node --config apps/editor/vitest.config.ts \
  apps/editor/tests/e2e/g4-stage-6b/ws4a-baseline-probe.ts /tmp/ws4a-candidate-probe.json candidate
docs/qa/g4-stage-6b/run-m2.sh docs/qa/g4-stage-6b/evidence/ws4a
npm run check
npm run check:docs
npx vitest run --mode arch apps/editor/tests/arch
cd apps/editor && npx vitest run tests/e2e/g4-stage-6b/exhibition.test.ts
```

## Evidence files

- `evidence/ws4a/mounted.json` — full booted-browser M2 report, gates, provenance, telemetry
  and screenshots list; `mounted-lifecycle-summary.json` — compact lifecycle/timing extract,
  including the receiver geometry cache state for each observation (sky edit and interaction:
  `residentKey: null`, `residentBytesModeled: 0`).
- `evidence/ws4a/run-environment.txt` — floor-tier host, commit and dirty flags.
- `evidence/ws4a/ws4a-qualification.json` — production worker-path journey record.
- `evidence/ws4a/baseline-comparison.json`, `probe-{baseline,candidate}-{1,2,3}.json` — pinned
  baseline comparison and raw probe runs.
- Backend images and telemetry logs (`{backend}-*.png`, `{backend}-telemetry-*.json`) are the
  WS0 runner outputs for the WS4a source commit.
