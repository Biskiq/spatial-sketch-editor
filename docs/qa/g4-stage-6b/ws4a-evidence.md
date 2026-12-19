# G4 Stage 6b · WS4a lifecycle and dependency-keyed reuse

**Status: WS4a implemented on branch `feat/g4-stage-6b-ws4a-lifecycle-reuse` (source commit
`6e06dd00a`). It is not merged and does not claim Stage 6b closure. WS4b relightable retention,
WS5 capacity/scheduling policy, WS6 reconstruction corrections and WS1 dielectric transport are
not implemented here.**

This record covers the WS4a scope in the [Stage 6b design](../../plans/t2-light-and-form/g4-stage-6b.md):
dependency-keyed product reuse across D1 transitions and camera rest, receiver geometry reuse
per geometry epoch, an explicit studio/no-D1 execution route, the remaining non-glass W8
lifecycle journeys, the G3 post-interaction scheduling fix, and WS0 lifecycle observations for
G3 withholding needed by WS1 and WS7. It preserves fail-closed presentation, cancellation,
Stage/Preview isolation and existing transport semantics. It adds no parallel cache authority.

## Evidence class and boundary

| Item | Value |
| --- | --- |
| Browser M2 evidence (class P) | `evidence/ws4a/mounted.json`, `evidence/ws4a/mounted-lifecycle-summary.json`, run environment in `evidence/ws4a/run-environment.txt`. Floor tier: base Apple M2 (`Mac14,2`), 16 GiB (`17179869184` bytes), macOS 15.8.2, Node v26.7.0. Source commit `6e06dd00a`, branch `feat/g4-stage-6b-ws4a-lifecycle-reuse`; `trackedSourceDirty: false` at start and end. Run 2026-12-19T20:05:23Z to 20:16:31Z. **340/340 gates pass, 0 failures.** |
| Production worker path | `apps/editor/tests/e2e/g4-stage-6b/ws4a-run.ts` → `apps/editor/tests/lib/render/g4/stage-6b-ws4a-qualification.ts`. Real optical client, scene host, caustic controller, publication binding and producer in the in-process production worker harness. Record: `evidence/ws4a/ws4a-qualification.json`. Not a booted-browser G4 publication run. |
| Pinned baseline comparison | Independent instrument `apps/editor/tests/e2e/g4-stage-6b/ws4a-baseline-probe.ts` uses only baseline-compatible harness APIs. Three alternating candidate/baseline runs on the same M2 host: `evidence/ws4a/probe-{candidate,baseline}-{1,2,3}.json` and `evidence/ws4a/baseline-comparison.json`. Pinned baseline commit `0d4d41312`. Single-session diagnostic, not a paired quiet-session WS5/WS7 responsiveness claim. |
| Focused regression coverage | `stage-6b-ws4a-dependencies.test.ts` (12 tests), `stage-6b-ws4a-lifecycle.test.ts` (10 tests), updated `stage-3a-d1-coupling.test.ts`, `stage-3c-composition-policy.test.ts` (+studio composition), `stage-3c-host-stage.test.ts` (+post-burst/D1 transition observation). The lifecycle tests cover a real studio fog-only edit through the shared resolver, studio transport rejection and recovery, retained refusal proof, receiver eviction and cold replay. |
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
| Receiver geometry | `JSON.stringify([epoch, sceneDigest, patchSizeM, cellSizeM, maxLeaves])` | Accepted epoch key; deterministic 64-bit occurrence digest (sorted path, mesh revision, world matrix, parity, material IDs, unqualified markers; not cryptographic); receiver budget | Sources, weather, shading, route, D1 serial, presentation |
| Outcome refusal (withheld/absent/failed) | Same physical caustic product key | Same physical caustic dependencies; bound by `bindCausticOutcomeDependencies` (`reason: 'refusal-bound-to-dependencies'`) | Same presentation-only state |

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

Retained out-of-date outcomes follow the same rule: a settled `absent`/`withheld`/`failed`
outcome keyed to unchanged physical dependencies is not recomputed across a derived transition
(`outcomeReused`), while any physical key change recomputes. Each retained refusal stores its
physical dependency snapshot and the bound proof; a verified reuse replaces the stored proof
with a fresh `reusable` proof (`reason: 'unchanged-physical-dependencies'`, verified, no
changes), and a failed proof check clears the refusal and recomputes. Retry semantics are
preserved: D1-coupled supersession/rejection retries only after D1 settles anew; studio-route
supersession, rejection or a worker crash waits for a dependency-key change or for capture loss
and fresh acceptance. The stage calls `controller.read()` on a D1 transition even while it
publishes `null`, so the controller observes the transition and stops obsolete in-flight work
while presentation stays fail-closed. `classifyLifecycleTransition` is the controller's
classification path for transient input loss and route changes.

## Implementation decisions

- **Controller retention (`g4/caustic-controller.ts`).** One published product (`current`) is
  retained with its verified dependencies, route and stage request. On D1 loss the controller
  returns `null` (the G3 binding fails closed and clears presentation) but keeps `current`; on
  return it proves reuse with `proveCausticProductReuse` and returns the same request. No starts,
  worker requests or publication builds occur on a verified reuse. On proof invalidation it drops
  the retained product before starting a new update. Retained refusals store their dependency
  snapshot and bound proof; a verified reuse rewrites the proof as `reusable` with no changes,
  and a failed proof check clears the refusal. Stats add `reused`, `outcomeReused`,
  `retainedOutcome`, `retainedKey`, `route` (the current route or the last valid route when an
  outcome is withheld) and `lastDependencyProof`; events add `reused`. Added option
  `studio?: () => StudioCausticLighting | null` supplies explicit non-geographic lighting only
  when D1 is absent.
- **Receiver geometry cache (`g4/receiver-geometry-cache.ts`).** One bounded entry per
  `OpticalScene` in a `WeakMap`, keyed by the geometry proof. Lookup proves reuse first; a
  mismatched key or unverified entry clears the old entry and records the invalidation and
  release before any rebuild, including when the rebuild is refused. Store replaces a different
  geometry epoch entry; stats expose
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

Source commit `6e06dd00a`; 340/340 gates pass on WebGPU and forced WebGL2 (WS0 baseline was
248/252 with the four post-burst G3 failures). The evidence bundle files were tracked and
modified in place during this run (`evidenceOutputsDirty: true`); `trackedSourceDirty` is false
at start and end and no source file changed.

| Measure | WebGPU | Forced WebGL2 |
| --- | --- | --- |
| Initial D1/G3 settle (Stage / Preview) | 96,425 ms (96,425 / 95,671) | 99,676 ms (98,671 / 99,676) |
| `noDielectric` accepted-source journey | 53,106 ms; hide and epoch change on both | 67,000 ms; hide and epoch change on both |
| Sky-edit accepted-source journey | 52,909 ms; hide and epoch change on both | 157,215 ms; hide and epoch change on both |
| Post-burst new final G3 pass (Stage / Preview) | 24,486 / 24,509 ms after burst end | 54,850 / 55,598 ms after burst end |
| Post-burst overlay presentation (Stage / Preview) | 24,487 / 24,511 ms after burst end | 54,857 / 55,603 ms after burst end |
| Post-burst recovery work | 1 requested, 1 final pass, 0 cancelled, 0 superseded | 1 requested, 1 final pass, 0 cancelled, 0 superseded |
| Final wrong-epoch presentations (Stage / Preview) | 0 / 0 | 0 / 0 |
| Mounted stale-draw fault injection | 1 real stale draw, wrong-epoch delta 1, cleared, hidden fail-closed | Same |
| G4 caustic starts, initial → `noDielectric` → sky edit | 1 → 2 → 3 (each accepted source change starts one update) | 1 → 2 → 3 |
| G4 caustic starts during 90-frame interaction burst (telemetry on) | delta 0 (starts 3 → 3) | delta 0 (starts 3 → 3) |
| G4 publications / withheld outcomes | 0 / 3 (`ordinary-partition-unqualified`, `forward-commit-refused`, `ordinary-partition-unqualified`) | 0 / 3 (same reasons) |
| G4 caustic observation route / refusal proof | `d1-coupled`; retained refusal proof `reusable` (`unchanged-physical-dependencies`) | Same |
| Receiver geometry cache after sky edit | 1 build, 0 reuses, 0 invalidations, 0 releases; 4,629,616 modeled bytes | 1 build, 0 reuses, 0 invalidations, 0 releases; 4,629,616 modeled bytes |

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

From `evidence/ws4a/ws4a-qualification.json` (2026-12-19, commit `6e06dd00a`; fixture is the
two-surface harness, not the exhibition World):

| Journey | Result |
| --- | --- |
| D1 transition then camera rest | Initial publication 1 start/1 worker request; during D1 transition presentation withheld while product retained; on return `reused = 1`, starts delta 0, worker requests delta 0, presentation restored in 3.309 ms; camera frames keep starts and worker requests unchanged; later source edit proves `changed:sources` invalidation and a new publication |
| Receiver geometry per epoch | 8 shading-only edits reuse one geometry (`builds 1`, `reuses 8`, 8 row proofs `unchanged-geometry-dependencies`; receiver timings total 58.03 ms vs 72.65 ms first build); epoch/scene edit evicts, producing `builds 2`, `invalidations 1`, `releases 1`, `reuses 8`, modeled resident 293,504 bytes |
| Explicit studio/no-D1 route | Initial publication on `studio-no-d1` with worker request 1, readback `qualified: true`, certificate `explicit-no-d1`; shading edit proves `changed:shading`, source edit proves `changed:sources` (2 starts each); presentation withheld and republished; zero D1 terms and zero bounce verified in tests |
| Real studio fog-only edit | A real `Scene` + `DirectionalLight` + `weatherScenes` fog volume through `resolveNonGeoLighting` (the same resolver both G3 and G4 use): `nonGeoRouteAvailable` accepts null/studio and refuses stylized; the shared source key includes `fog=`; a density-only edit changes that key, hides presentation, proves `changed:sources` (`matched: ['epoch','capture','route','shading']`), republishes on `studio-no-d1` and marks `receiverGeometryReused: true` |
| Weather, remote blocker, alpha arrival | Each material source change produces a verified invalidate proof (`changed:sources`/`changed:sources`/`changed:sources`) and a new publication; weather edit reuses the geometry key. This journey is a settled source-key edit on the D1-coupled route; the real fog mechanics are covered by the studio fog journey |
| Repeated frames, accepted-state restore, scrub | These are modeled production-controller journeys, not UI actions. Repeated unchanged frames/views do not start a new update; capture dependency loss clears retained state fail-closed (modeled Escape/cancel path); fresh acceptance starts a new update; scrub converges a new publication with no stale layer. No UI Save/Escape/Undo/Redo action is mounted in this harness (the manual roughness reset and `queries.invalidate('source')` stand in for accepted-state restore) |
| Constrained budget + refusal reuse | Geometry budget refusal (`withheld`, `receiver-leaf-budget-exceeded`) is retained across a D1 transition: same key returns `outcomeReused = 1` with no new worker request and a verified proof (`outcome: 'reusable'`, `reason: 'unchanged-physical-dependencies'`, no changes); `route` reports `d1-coupled`; a new physical key re-attempts once |
| Cold replay | Same-process replays share one process with different `world:N` project scopes (different Monte Carlo seeds): deterministic receiver geometry, contract, caster/source and report parity; mean flux relative difference 0.0271 (Monte Carlo tolerance). Focused test resets the module scope to produce a **bit-identical** caustic field and geometry on cold replay |
| Two-source studio gain | Sun and moon are represented separately (`perSource`); changing moon gain 2.5 → 5 hides presentation, proves `changed:sources`, publishes again with moon flux ratio 1.963 and sun still present; route `studio-no-d1` |

### Pinned baseline comparison (independent probe)

Median of three alternating runs on the same M2 host (`baseline-comparison.json`):

| Measure | Pinned baseline `0d4d41312` | WS4a candidate `6e06dd00a` | Change |
| --- | --- | --- | --- |
| D1 transition starts / publications / worker requests | +1 / +1 / +1 | 0 / 0 / 0 (`reused = 1`) | Recomputation eliminated |
| Time to valid presentation after D1 resettle | 270.2 ms | 2.591 ms | −267.6 ms (−99.04%) |
| Total after D1 resettle | 272.9 ms | 5.533 ms | −267.4 ms |
| Valid immediately after D1 resettle | false | true | Fail-closed during transition, immediate verified reuse |
| 8 shading edits: receiver timings total (median per edit) | 443.0 ms (55.205 ms) | 48.6 ms (5.94 ms) | −394.4 ms (−89.03%) |
| 8 shading edits: total shading latency (median per edit) | 2,065 ms (254.5 ms) | 1,731 ms (214.2 ms) | −334 ms (−16.17%) |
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
| Focused G4 fast suite (stage-6a-producer, stage-6a-integration, ws4a dependencies/lifecycle, stage-3c host-stage/composition/publication, stage-3b q-receiver, stage-3a d1-coupling) | 9 files, 96 tests pass after final edits (see reproduction) |
| Architecture tests `npx vitest run --mode arch apps/editor/tests/arch` | 10 files, 281 tests pass |
| WS4a qualification runner | exit 0; `ws4a-qualification.json` |
| Floor M2 WS0 runner into `evidence/ws4a` | exit 0; 340/340 gates, 0 failures, both backends, `trackedSourceDirty: false` |
| `npm run check:docs` | passes after this evidence commit |

## Integration requirements with WS3

WS3 (`feat/g4-stage-6b-ws3-resident-generation`, commits `5baf8676f` and `07048886a`) was
inspected read-only. Both workstreams edit `caustic-controller.ts`,
`world-skylight.svelte.ts`, `transport/world-g3.svelte.ts`, `transport/stage.ts`,
`transport/shading.ts` (WS3), `stage-6a-worker-harness.ts`, `publication.ts` and
`publication-binding.ts` (WS3), and the programme/QA docs. This branch does not merge WS3 or
claim its resident-generation evidence. Required coordination and landing order:

1. **Land WS4a first, then rebase WS3** (or merge in the reverse order with the same edits).
   WS4a is the smaller lifecycle surface; re-run both qualification suites and the M2 runner
   after integration. Resolve `g4-programme.md`/README conflicts by keeping both records.
2. **Controller merge (`g4/caustic-controller.ts`).** Keep WS3 resident-generation fields
   (`generationId`, `residentBytes`, `releasedGenerations`, `releaseRequests`, `shadingMemo`),
   `released` event, `requestOf` resident-generation branch, client union return
   `CausticOutcome | CausticResidentOutcome`, optional `releaseCausticGeneration` client method,
   and `shadingMemo` option. Add WS4a retained product/outcome proof fields (`reused`,
   `outcomeReused`, `retainedOutcome`, `retainedKey`, `route`, `lastDependencyProof`),    `reused` event, `studio` option, `route` job field, refusal dependency snapshot/proof and
   the stage-observed D1 transition path. Change WS3's current
   `releaseCurrent('unsettled')` on `!d1` to retain the product **and its generation token
   live** while presentation is null; release the generation only on capture loss
   (`dependencyKey() === null`), verified proof invalidation/key change, or disposal. Do not
   call `releaseCurrent` merely because D1 is unsettled. When a retained resident request is
   reused, republish the same generation token; on physical invalidation release the token
   before starting the new job. Update WS3 controller tests that assert release on transient D1
   loss to assert retention until capture loss/physical invalidation/disposal. In
   `transport/stage.ts`, keep WS4a's `endedFor` clearing and the call to `controller.read()` on
   a D1 transition while publishing `null`; a stage that skips `read()` when D1 is unsettled
   would leave obsolete controller work running and would not observe the transition.
3. **Shading memo (`transport/shading.ts`).** Use WS3's `createTransportShadingMemo()` in the
   WS4a controller instead of rebuilding `transportShading` every read, passing roots, D1
   reflectance and D1 serial as WS3 defines. The physical dependency proof must use the returned
   `TransportShading.key` (material/rho/specular key), not the memo's internal stats key that
   includes D1 serial. Keep one shading memo shared by controller and G3 stage; no second
   shading cache.
4. **Publication binding/generation (`publication-binding.ts`, `publication.ts`).** Support both
   the inline candidate (used by WS4a studio route and existing tests) and WS3's generation
   candidate. Preserve WS4a request identity (`sceneRevision`, dependencies, expected identity,
   reflectance) and route/certificate provenance through the WS3 publication version and
   descriptor readback summary so studio `explicit-no-d1` publications and labels are not
   rejected by a D1-only assumption. WS3's publication memo must re-check liveness on retained
   request reuse; a released generation must fail closed even if the retained product exists.
   Keep WS4a's `qualified: false` composition behavior for `no-d1`/`closure-miss` labels.
5. **Stage and World wiring.** Keep the WS4a `endedFor` clearing in `transport/stage.ts`
   alongside WS3's `CausticAnyPublication`/shared `shadingMemo` changes. In
   `world-skylight.svelte.ts`, pass both the shared shading memo and WS4a's studio callback
   (using `nonGeoRouteAvailable`/`resolveNonGeoLighting`) plus the WS4a G3 non-geo sources in
   `world-g3.svelte.ts`. Keep the shared `sources.key` including `fog=...`; both G3 and G4 must
   observe the same fog key so a fog-only edit invalidates the retained caustic product. Keep
   Stage/Preview separation and the staging of retained generations.
6. **Capacity and lifetime.** WS3's capacity ledger charges the resident generation; a retained
   generation across a D1 transition keeps its lease while presentation is withheld. Release
   must stay aligned with generation release (capture loss, physical invalidation, replacement,
   disposal). WS4a adds no ledger or eviction policy; WS5 owns capacity/scheduling policy.
7. **Harness/tests merge.** Combine WS4a `{ studio, deterministicMaterials }` options and
   `accept()` helper with WS3's release recipe/instrumentation in
   `stage-6a-worker-harness.ts`; retain both `ws4a` and `ws3` evidence scripts. Re-run
   `ws4a-run.ts`, WS3 production/resident tests, `npm run check`, arch tests and the M2 runner
   after merging.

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
  qualification are not implemented. WS3 generation integration is specified above but is not
  present in this branch.

## Reproduction commands (repo root)

```sh
npx vitest run --mode fast \
  apps/editor/tests/lib/render/g4/stage-6a-producer.test.ts \
  apps/editor/tests/lib/render/g4/stage-6a-integration.test.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws4a-dependencies.test.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws4a-lifecycle.test.ts \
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
  and screenshots list; `mounted-lifecycle-summary.json` — compact lifecycle/timing extract.
- `evidence/ws4a/run-environment.txt` — floor-tier host, commit and dirty flags.
- `evidence/ws4a/ws4a-qualification.json` — production worker-path journey record.
- `evidence/ws4a/baseline-comparison.json`, `probe-{baseline,candidate}-{1,2,3}.json` — pinned
  baseline comparison and raw probe runs.
- Backend images and telemetry logs (`{backend}-*.png`, `{backend}-telemetry-*.json`) are the
  WS0 runner outputs for the WS4a source commit.
