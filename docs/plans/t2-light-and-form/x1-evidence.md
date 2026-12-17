# X1 · Surface-anchored illustration and painterly: evidence

All figures below were produced on this branch, on the owner's machine, from the
code in this worktree. The Scene 26 contract is described in
`x1-presentation-proposal.md`; the evidence here reflects that implemented
contract and the shared optical illumination field.

## What is implemented

- **Surface-owned footprints.** A mark is an oriented quad in the metric chart.
  `footprint.ts` clips it against every overlapped chart triangle in chart space
  and evaluates each fragment through `chartDomainPoint`. Pigment therefore stops
  at wall ends, openings, folds and removed regions because the geometry ends
  there; depth testing is not the clamp. Triangles, not tangent-plane rectangles,
  are what the GPU draws.
- **Smooth normal field.** `ChartDomain` carries optional per-corner normals
  aligned with `world`. Native primitives populate them from the evaluated
  geometry, and approved imported models populate them from GLB vertex normals
  transformed into world space. `chartDomainPoint` interpolates them by
  barycentrics; lighting, contour direction and hatch direction read that smooth
  field, while boundary/crease/silhouette ink still compares flat face normals.
  Curved parts shade continuously and tessellation edges stay uninked.
- **Shared read-only optical illumination field.** Presentation reads a
  read-only `IlluminationField` (stable optical input `key` + publication
  `generation`), never authored light entities. A World that publishes the LF6
  display product exposes its D1 transport terms through
  `DisplayProduct.components` (`sky`, `direct` with its settled `directTotal`,
  `firstDiffuse`, `higherDiffuse`), sampled by `fieldFromDisplay`. A stylized or
  Paper World with no LF6 display product lazily solves a bounded D1 probe
  (`solvePresentationProbe`: `PROBE_BUDGET = 32` sites, `charts: null`,
  `components: true`, `PRODUCTION_DIFFUSE_OPTIONS`). The probe identity binds
  the   incumbent V1 capture dependency (stable occurrence identities, mesh
  content keys, complete optical material content, declared apertures, local
  roles and quantized world transforms) to the accepted sources, reflectance,
  sky and probe lattice: a same-bounds internal geometry move, asset
  replacement, or optical material/coverage change changes it, while
  camera motion, presentation edits and cold reopen do not. Its publication
  generation advances on every publication, and LF6 uses a per-stage
  `fieldGeneration`; `illuminationFieldIdentity(field)` combines key and
  generation so a same-input coarse-to-fine or re-solved publication never
  reuses a stale style layout. `sampleStyleIllumination` reads those
  scene-linear terms and modulates ordinary marks even for a provisional field,
  but applies the tagged artistic bounce gain at most once only when the field
  is `qualified`; qualification is never manufactured and the probe budget is
  unchanged. The optical key excludes the presentation recipe, seed and record,
  uses stable light source identity, ordered reflectance slots without mesh ids
  and absolute `1e-6` numeric quantization.
- **Bounded presentation demand and probe lifecycle.** `StyleOverlay` acquires
  one presentation demand only while a style is shown and releases it in
  Physical or on unmount; a second consumer shares the demand without
  restarting work. The World reflection scope owns one cancellable probe at a
  time through the incumbent optical client epoch/abort authority (no second
  coordinator): a 20 ms start delay, at most two attempts (250 ms retry) after a
  failure, then passive until a meaningful optical dependency or demand change.
  Physical mode, hidden/suspended Preview (`previewing`), terminal failure and
  disposal cancel timers and in-flight requests; suspending and resuming keeps a
  published field cached. A suspected optical change masks the cached field
  immediately; the verification attempt runs `accept` through the incumbent
  optical client and reuses the cached field, generation and solve count when
  the capture dependency and stable probe key are unchanged (for example a
  presentation edit republishing scene/sky objects), otherwise it solves the new
  key as a new generation. Layout geometry and sky effects compare content
  identities, not republished object references. Hiding the document cancels
  pending and in-flight work through the incumbent optical coordinator,
  scheduling while hidden waits, and showing resumes outstanding demand or
  pending dependency verification once. Registration and demand effects keep
  lifecycle state untracked so a published field cannot re-trigger invalidation.
- **Accepted Scene 26 presentation.** `environment.presentation` holds
  `{ kind, seed, markMeters, edge, tone, palette, bounce? }` under
  `SceneEnvironment`; absence is **Physical**. The Looks panel writes that
  record through the normal acceptance coordinator; Save, Undo/Redo and cold
  reopen carry it. Scene 25 documents read losslessly with no `presentation`
  member and normalize to Scene 26 Physical; a Scene 25 document carrying
  `presentation` is refused. Stage and detached Preview share the accepted
  record. The session comparison overlay remains transient and is never
  persisted.
- **Two art directions.** Illustrated is a printed plate: coherent hatch bands
  along the chart direction, three pen striations inside each stroke, ink load
  from shade, contour-directed strokes on curved native parts, and boundary /
  crease / silhouette ink. Painterly is loaded brushwork: opaque directional
  strokes with warm light and cool shade, bristle lanes, value variation and a
  light ink line. Both stop at the same footprints.
- **LOD and bounds.** Marks are born at a nested level; the fragment shader
  measures the projected footprint with `fwidth(positionGeometry)`, fades a
  refinement over a finite pixel range, and prefilters marks below a pixel by
  coverage. The same fragment path is qualified under perspective zoom,
  orthographic zoom and grazing-angle projection; camera-only changes never
  rebuild the layout. Cell enumeration is bounded before allocation (`maxCells`;
  the chart coarsens deterministically if needed) and candidates are capped.
- **Ink silhouettes.** Shared edges carry two adjacent face normals. Boundaries
  and creases always draw; a smooth shared edge draws only when the two normals
  straddle the view. Edge keys merge across chart domains, so tessellation does
  not become a wireframe.
- **Authority.** The layout is derived from the accepted recipe, the World
  signature and the optical field; selections are per-World and session-only.
  Flat/Clay, neutral inspection, editor ink and Stage camera masks keep their
  existing ownership; the overlay is on layer 4, casts/receives no shadow, is
  not pickable and is not registered for capture.
- **Reach.** Walls, floors, panels, folded charts, native primitives and
  approved imported models go through `surface-source.ts`. Artwork is never a
  surface source. `approvedModelPins` admits both creator `model` resources and
  pinned shipped catalogue `asset` resources; a shipped asset resolves directly
  to its immutable static file, while a creator derivative is fetched by hash.
  `import-loader.ts` lazily parses each approved URL and builds one occurrence
  per scene model entity, keyed by the resource pin hash, the scene entity id
  and the parser's `node:mesh:primitive` identity; a rigid move keeps every
  island role and mark, while a re-export or replaced pin regenerates marks.
  Curved native parts and imported islands both carry the smooth normal field.

## Correspondence and survival (Study wall, Window moved +0.5 m)

`https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/x1-qualification/qualification.test.ts`, evidence
`https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/x1-qualification/evidence/style-qualification.json`:

| Reading | Illustrated | Painterly |
| --- | --- | --- |
| marks before / after the move | 3,918 / 3,934 | 3,593 |
| boundary + crease segments | 524 | 524 |
| surface area | 25.126 m² | 25.126 m² |
| refused cells (inside the old opening) | 1,362 | — |
| cold layout build | 127.50 ms | — |
| GPU bytes | 313,440 | — |

- 3,629 marks survived, 289 were refused, **182 of the refused were inside the
  new opening**, and **0 marks were drawn inside it**;
- every survivor is present in the fresh next layout at its mapped intrinsic
  coordinate (`missing = 0`) and moved 0 m on the unchanged wall;
- worst reprojection residual over five camera poses: **5.95 × 10⁻¹² px**
  (mean 1.3 × 10⁻¹³ px), 0 unmapped;
- a second build is byte-identical and generating either style leaves the
  serialized project bytes unchanged.

## Browser qualification (production overlay, WebGPU and WebGL2)

`https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/x1-qualification/run.mjs`, evidence `webgpu.json`, `webgl2.json` and
the PNG plates beside them. The page solves the production D1 presentation
probe through the real optical client and passes the shared read-only field to
the mark layout; it owns no lighting approximation. The World is an
8 × 3.2 × 6 m room (126.73 m² of styled surface) with a keyed window opening,
floor, folded screen, occluding panel, smooth-normal cylinder, sphere, a pinned
imported TorusKnot sculpture, three lights, and an Artwork proxy that renders
but is never in a style domain.

| Reading | Illustrated | Painterly |
| --- | --- | --- |
| marks / footprint fragments / vertices | 19,637 / 22,323 / 89,624 | 17,294 / 19,906 / 80,040 |
| boundary + crease segments | 1,481 (268 creases) | 1,481 (268 creases) |
| refused cells | 20,839 | 49,102 |
| chart cell (coarsened factor) | 0.16 m (1) | 0.28 m (1) |
| GPU bytes (attributes + indices) | 5,496,384 | 4,941,016 |
| frame call, WebGPU | 3.35 ms | 3.36 ms (physical 3.51) |
| frame call, WebGL2 | 3.29 ms | 3.22 ms (physical 3.39) |

Mark byte accounting is per vertex: position 12 + uv 8 + pigment 12 + params 16
+ phase 4 = **52 B per vertex**, plus 4 B per index. The reported
`instanceBytes` also includes **296,200 B** of ink-ribbon attributes and indices
for both styles. Frame times are single-run renderer-call samples and vary with
machine load; the layout counts and GPU bytes are deterministic.

Checks that passed on **both** backends with 0 browser/shader errors:

- **Footprint integrity:** of 252,802 (WebGPU) / 252,813 (WebGL2) pixels changed
  by the illustrated style, **0** fall outside the visible surface mask
  (1200 × 760).
- **Physical invariance:** removing the style restores every pixel; the
  physical frame hash is identical before and after (`resetDeltaPixels = 0`).
- **Artwork protection:** 5,626 Artwork-proxy pixels in Physical and
  Illustrated, identical count and unaffected by style, edits or relighting.
- **Imported islands:** 352 marks are laid on the pinned imported sculpture;
  `moveImport(+0.8 m)` keeps every mark id and moves the mark centroid by
  exactly 0.8 m; replacing the pin regenerates every mark id
  (`movedIdsPreserved: true`, `replacedIdsFresh: true` on both backends).
- **Opening edit:** after `moveOpening(+0.35 m)` the layout rebuilds
  (19,637 → 19,638 marks; 22,323 → 22,313 fragments) and **0 of 89,581** mark
  vertices lie inside the moved opening.
- **Relight and recolour** change the styled frame hash; cold reopen reproduces the
  layouts exactly and the same styled frame hash on each backend.
- **Field identity and emphasis:** the harness probe is `qualified: true` with
  `generation: 1`; camera motion and the Illustrated↔Painterly switch keep the
  same key digest and generation with no re-solve (`fieldSolves: 1`), the moved
  opening publishes generation 6, relight generation 7, and a replaced import
  pin changes the key. Painterly reports `artisticEmphasis: true`; Illustrated
  reports `false`.
- **Camera-only LOD:** perspective zoom, orthographic wide/close
  (`ortho(1.8)`, `ortho(0.42)`) and grazing-angle projection (`grazing(6°)`)
  leave every qualified layout byte-identical; each LOD plate changes
  84,106–342,906 styled pixels with **0 leak pixels**, keeps the qualified
  mark count and keyed ink, and renders the `fwidth` continuous refinement /
  coverage prefilter. Plates: `illustrated-ortho-wide`,
  `illustrated-ortho-close`, `illustrated-grazing`.
- **Motion / orbit plates:** 5 orbit frames per style, 6 motion frames, far/near
  zoom, imported move/replace, opening/relight/recolour and reopened plates are
  committed.

### Refreshed plates compared with the preceding evidence

The final refreshed plates were compared pixel by pixel with the plates at the
preceding head (`c8780c546`). All Stage and harness plates are pixel-identical;
`webgpu-preview-painterly.png` differs in 5 channel samples of 1,776,960 (mean
│Δ│ < 0.0001, run-to-run noise). JSON changes are confined to the
content-bound probe keys, frame-time samples and layout build timings; mark,
fragment and segment counts, Artwork, openings, leak pixels and qualification
readings are unchanged. Preview plates remain real live-Preview captures rather
than blank headless CDP crops.

## Production Stage and Preview (real `/project/<id>/spatial` route)

`https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/x1-qualification/stage.mjs`, two seeded LF1 Study projects (one per
backend), accepted Scene 26 record, Undo/Redo, Save and cold reopen:

| Reading | WebGPU | WebGL2 |
| --- | --- | --- |
| Stage draws the World (luma σ) | 61.12 | 61.14 |
| imported occurrences / qualified islands | 1 / 5,971 | 1 / 5,971 |
| mean │Δ│ physical → illustrated | 1.707 | 1.724 |
| mean │Δ│ physical → painterly | 15.622 | 15.623 |
| mean │Δ│ physical reset | 0.000 | 0.000 |
| Undo / Redo frame difference | 0.000 / 0.000 | 0.000 / 0.000 |
| Save + cold reopen Stage / Preview difference | 0.000 / 0.000 | 0.000 / 0.000 |
| browser/shader errors | 0 | 0 |

- **Optical field:** both presentations consume the same keyed field
  (`source: d1-presentation-probe`, `generation: 1`) with no re-solve on switch
  (`noReSolveOnPresentationSwitch: true`, `identityAcrossPresentations: true`,
  `generationAcrossPresentations: true`); cold reopen reproduces the same
  optical key and generation. On the real Study the probe reports
  `qualified: false` because the bounded solve is provisional and the solver
  returns quality labels, so `artisticEmphasis` is `false` for Illustrated,
  Painterly and Preview Painterly; the field still carries real solved D1
  transport terms.
- **Stage plates:** `*-stage-{physical,illustrated,painterly,reset,undo-painterly,redo-physical,presave-painterly,reopened-painterly}.png`.
  The framed Artwork in the Stage plate stays untouched under both treatments.
  The approved Study model (a lantern) is a pinned shipped `asset`; its static
  file reaches `StyleOverlay` through the same approved-source map as a creator
  model, and the Stage check fails if the source reports zero imported
  occurrences or islands.
- **Preview plates and checks:** captured through the DEV-only offscreen
  readback of the live Preview renderer (`__biskiqCanvasCapture`, existing
  production render mode and `preserveDrawingBuffer: false` unchanged). Physical
  Preview draws the World (luma σ 28.46), mounts no marks, and restoring
  Physical matches the first Physical frame exactly (`resetDiff: 0`);
  Illustrated draws 33,482 marks / 10,884 segments and differs from Physical by
  mean │Δ│ 2.285 (WebGPU) / 2.293 (WebGL2); Painterly draws 30,289 marks /
  10,884 segments and differs from Physical by 20.134 / 20.142 and from
  Illustrated by 19.499 / 19.500. Both consume one imported occurrence and
  5,971 islands and the **same optical field key and generation as Stage**
  (`generation: 1`) for each presentation, with `qualified: false` and
  `artisticEmphasis: false`.
- **Camera motion:** dragging in Preview changes the live camera (Δ 0.331) and
  the frame (mean │Δ│ 36.592 / 36.593) with no mark rebuild
  (`layoutStable: true`), no optical re-solve (`opticalKeyStable: true`) and no
  generation change (`opticalGenerationStable: true`).
- **Relight:** the Sky time-of-day control changes the Stage field key, Preview
  consumes the new key and the Painterly frame changes (mean │Δ│ 2.163 / 2.162) while
  imported marks remain.
- **Cold reopen:** reopening the saved project selects Painterly and reproduces
  the accepted Stage and Preview frames (difference 0 on both backends). Plates:
  `*-preview-{physical,illustrated,painterly,painterly-moved,painterly-reopened,painterly-relit,physical-reset,physical-final}.png`.

## Illumination closeout: identity, currency, qualification, lifecycle

Findings were reproduced before correction with a temporary failing witness
(then removed): moving an interior blocker with identical occupied bounds
produced the same probe key; an unqualified field applied artistic bounce
(`0.86` luminance vs `0.60` physical for the same terms); a cached style layout
was reused for a second field sharing the stale key but new illumination; and
neither the capture lease nor the field carried a dependency/generation.

Corrections:

- **Dependency and generation.** `CaptureLease.dependency` is a SHA-256 of the
  accepted optical structure: sorted occurrence identity, mesh content key,
  complete optical material content (side, surface classification, coverage
  cutoff/opacity/vertex and texture content hashes) and declared apertures,
  local roles and `1e-6`-quantized world transform, independent of runtime UUIDs
  and presentation; `createWorldOpticalQueries` exposes `dependencyKey()`. Probe
  identity is
  `presentation-probe|stylizedKey|sourcesKey|reflectanceKey|dependency|gridKey`.
  `IlluminationField` carries stable input `key` and publication `generation`,
  combined by `illuminationFieldIdentity`. LF6 uses
  `lf6-d1|sourcesKey|reflectanceKey|gridKey` with a per-stage `fieldGeneration`
  that increments on every publication, including coarse and fine with equal
  inputs. The style-layout cache keys full field identity, layout options and
  caller `lightIdentity`; `marks.ts` folds `lightIdentity` into the layout
  identity, so a same-key re-publication cannot reuse stale marks.
- **Currency across presentation edits.** Probe outcomes are discriminated
  (`published`, `reused`, `cancelled`, `superseded`, `failed`). A suspected
  optical change masks the cached field immediately and verifies through the
  incumbent optical client's `accept()` capture; if the capture dependency and
  stable key are unchanged (for example a presentation edit republishing scene
  or sky objects), the field is reused with its existing generation and solve
  count (`reused`); a same-bounds geometry move or an alpha-cutout, transmission
  coverage or aperture change changes the dependency, solves a new key, and
  publishes a new generation. Layout geometry effects compare `surfaceRevision`
  and sky effects compare serialized sky content instead of republished object
  references; a timer callback clears a stale running signature before
  rescheduling, so equivalent sky republication during a pending timer does not
  strand scheduling. Artwork structural changes invalidate through
  `markWorldChanged('assets')`, not a raw client epoch bump.
- **Qualification gate.** `artisticBounceEnabled(field, bounce)` requires a
  `qualified` field and a defined bounce. Provisional fields still modulate
  ordinary marks with their physical terms, but artistic bounce gain is
  withheld; `PROBE_BUDGET` remains 32 and qualification comes only from solver
  quality/labels (never manufactured).
- **Bounded lifecycle.** `StyleOverlay` acquires demand only while a style is
  shown and releases on Physical/unmount; a second consumer shares demand.
  The World scope runs one cancellable probe through the incumbent optical
  client epoch/abort (no second coordinator): 20 ms start delay, at most two
  attempts (250 ms retry), then passive until a dependency or demand change.
  Hidden/suspended Preview, Physical, terminal failure and disposal cancel
  timers and in-flight work; terminal failure clears the cached field. Document
  visibility is handled independently of Preview suspension: hiding cancels
  pending and in-flight probes through the coordinator, no probe schedules or
  fires while hidden, and showing resumes valid outstanding demand and pending
  dependency verification once without polling. Demand and registration effects
  keep lifecycle state untracked so a publish cannot release and reacquire
  demand or invalidate the new field in a loop.
- **Regression witnesses.** `illumination-currency.test.ts` (17 tests) covers
  same-bounds geometry move, asset replacement, alpha-cutout and thin-sheet
  transmission dependency changes, equivalent-rebuild dependency stability,
  probe field refusal after cutout change, stable capture dependency across
  rebuilt/camera/presentation changes, probe key/outcomes/reuse without
  re-solving, provisional vs qualified bounce, LF6 coarse→fine key/generation/
  qualification, layout cache/identity freshness and field generation.
  `illumination-lifecycle.svelte.test.ts` (9 tests) covers bounded failure and
  one restart, hidden Preview cancel/resume, equivalent sky republication
  during a pending timer, document hide/show cancelling pending and in-flight
  probes and resuming demand once, demand/dependency acquisition while hidden,
  effect-held demand stability across publish, dependency verification reuse,
  demand release/reacquire cache reuse, second-consumer sharing, immediate
  masking of stale fields, disposal abort and no late publish. The focused
  presentation + lifecycle suite passes 89 tests; `npm run check` reports 0
  errors and root `npm run check:project-model` passes.

### Final review closeout and CI disposition

- **Incomplete dependency identity (P1).** Reproduced before correction: an
  alpha-cutout edit and a thin-sheet transmission edit on the same geometry
  produced the same capture dependency (`bb4505a6…` and `39fdddb…`), and a probe
  field was reused after the cutout change. Corrected by hashing complete
  optical material content (side, double-sided flag, surface classification,
  coverage cutoff/opacity/vertex and texture content digests) and declared
  apertures alongside stable occurrence identities; equivalent realizations and
  cold reopen keep the same identity, and no runtime UUID is used.
- **Stranded sky scheduling (P2).** Reproduced before correction: republishing
  an equivalent sky object while the probe timer was pending left zero solves
  and no armed timer despite a matching running signature. Corrected by
  comparing sky content identity in both the effect and scheduling path, and by
  clearing stale running state before rescheduling; a matching signature with
  neither timer nor controller re-arms.
- **Document visibility recovery (P2).** Reproduced before correction: hiding
  while a timer was pending let the timer fire while hidden, hiding did not
  abort an in-flight probe signal, and demand acquired while hidden armed work.
  Corrected with visibility-driven `cancelProbe`/`scheduleProbe` and a hidden
  gate in scheduling and the timer callback; the witnesses dispatch actual
  browser `visibilitychange` events without Preview suspension and verify one
  resume on show, no polling, no duplicate work and no indefinite retries.
- **CI failure disposition.** Readiness run [49696484465](https://github.com/Biskiq/spatial-sketch-editor/actions/runs/49696484465)
  fast shard 4 failed only `atmosphere-residency.test.ts:47`
  (`keeps at most the current and one retired aerial texture`) with
  `Test timed out in 5000ms` at 5013 ms; the remaining 2,086 tests passed. The
  test was added by E1 commit `889185f9e` (2026-12-12), which is on
  `origin/main`; this branch touches none of its test, atmosphere, aerial
  perspective or geographic environment modules. Five local runs of the exact
  test passed in 1.35–1.43 s (full file 1.67–2.05 s), about 3.5× faster than the
  CI timeout crossing. Disposition: inherited runner timing sensitivity under
  shard load, not a regression of this branch. The 5 s timeout and assertions
  are unchanged and were not weakened or bypassed; repository certification is
  re-run on the final pushed head.

Qualification below separates **provisional illumination** (the Study field is
`qualified: false`; ordinary marks read its solved physical terms, while
artistic bounce emphasis is withheld: `artisticEmphasis: false`) from
**qualified artistic emphasis** (the harness probe is `qualified: true`;
Painterly applies its tagged bounce gain with `artisticEmphasis: true`, while
Illustrated claims none).

## Unresolved limitations and genuine blockers

1. **The presentation probe is provisional on the real Study.** Stylized/Paper
   Worlds use a bounded 32-site D1 probe lattice (charts null, production
   diffuse options) with no converged global illumination solve; a 128-site
   solve took about 73 s in a headless Stage run, so the budget is deliberately
   small. The Study field reports `qualified: false` because solver quality is
   provisional or labels are present; it is real solved transport, not a
   converged qualification. Its ordinary marks still read the physical terms,
   but artistic bounce emphasis is withheld until a publication qualifies. The
   harness World's probe reports `qualified: true`, demonstrating the qualified
   emphasis path without manufacturing Study qualification.
2. **Preview qualification uses a DEV readback.** Headless CDP screenshots of
   Preview's continuously rendering canvas return blank frames, so the Preview
   plates come from the readback of the live renderer (`__biskiqCanvasCapture`).
   Production Preview mode and `preserveDrawingBuffer` are unchanged. Visual
   acceptance of Preview on a real display remains an owner check.
3. **Pigment multiplies only.** The blend runs on the tone-mapped sRGB target, so
   a mark can darken/tint but cannot add a highlight or a second light bounce.
   Tone and qualified artistic bounce drive mark choice and temperature, not a
   per-pixel relight.
4. **Owner review and merge decision pending.** Scene 26 is implemented on this
   branch; the PR is not merged or enqueued.
5. **Hardware coverage.** Both backends ran on the same ANGLE/Metal stack; no
   other GPU or driver was tested.
