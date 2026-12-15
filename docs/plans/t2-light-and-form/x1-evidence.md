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
  read-only `IlluminationField`, never authored light entities. A World that
  publishes the LF6 display product exposes its D1 transport terms through
  `DisplayProduct.components` (`sky`, `direct` with its settled `directTotal`,
  `firstDiffuse`, `higherDiffuse`), sampled by `fieldFromDisplay`. A stylized or
  Paper World with no LF6 display product lazily solves a bounded D1 probe
  (`solvePresentationProbe`: `PROBE_BUDGET = 32` sites, `charts: null`,
  `components: true`, `PRODUCTION_DIFFUSE_OPTIONS`) keyed only by optical
  inputs. `sampleStyleIllumination` reads those scene-linear terms and applies
  the tagged artistic bounce gain at most once; the pigment law stays artistic.
  The optical key excludes the presentation recipe, seed and record, uses stable
  light source identity, ordered reflectance slots without mesh ids and absolute
  `1e-6` numeric quantization, so a presentation switch, camera move or cold
  reopen neither changes nor re-solves transport.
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

`tests/e2e/x1-qualification/qualification.test.ts`, evidence
`tests/e2e/x1-qualification/evidence/style-qualification.json`:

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

`tests/e2e/x1-qualification/run.mjs`, evidence `webgpu.json`, `webgl2.json` and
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
| frame call, WebGPU | 3.65 ms | 3.63 ms (physical 3.50) |
| frame call, WebGL2 | 4.57 ms | 4.46 ms (physical 4.27) |

Mark byte accounting is per vertex: position 12 + uv 8 + pigment 12 + params 16
+ phase 4 = **52 B per vertex**, plus 4 B per index. The reported
`instanceBytes` also includes **296,200 B** of ink-ribbon attributes and indices
for both styles. Frame times are single-run renderer-call samples and vary with
machine load; the layout counts and GPU bytes are deterministic.

Checks that passed on **both** backends with 0 browser/shader errors:

- **Footprint integrity:** of 318,077 (WebGPU) / 318,070 (WebGL2) pixels changed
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
- **Relight and recolour** change the styled frame hash; cold reopen reproduces
  the layouts exactly and the same styled frame hash on WebGPU and WebGL2.
- **Camera-only LOD:** perspective zoom, orthographic wide/close
  (`ortho(1.8)`, `ortho(0.42)`) and grazing-angle projection (`grazing(6°)`)
  leave every qualified layout byte-identical; each LOD plate changes
  111,764–424,274 styled pixels with **0 leak pixels**, keeps the qualified
  mark count and keyed ink, and renders the `fwidth` continuous refinement /
  coverage prefilter. Plates: `illustrated-ortho-wide`,
  `illustrated-ortho-close`, `illustrated-grazing`.
- **Motion / orbit plates:** 5 orbit frames per style, 6 motion frames, far/near
  zoom, imported move/replace, opening/relight/recolour and reopened plates are
  committed.

### Updated plates compared with the pre-change evidence

The refreshed plates were compared pixel by pixel with the previous committed
plates. Physical harness plates are byte-identical. Layout counts (marks,
fragments, segments, refused cells) are identical. Styled harness plates differ
(mean │Δ│ 4.99 illustrated, 5.98 painterly) and Stage plates differ (mean │Δ│
1.41 illustrated, 2.80 painterly) because mark load and pigment temperature now
read the shared optical field instead of evaluating authored light entities; the
Artwork, openings and mark placement are unchanged. The physical Stage frame
differs by mean │Δ│ 0.003 on WebGPU and 0.000 on WebGL2 (run-to-run frame
noise). Preview plates are now real live-Preview captures rather than the old
blank headless CDP crops.

## Production Stage and Preview (real `/project/<id>/spatial` route)

`tests/e2e/x1-qualification/stage.mjs`, two seeded LF1 Study projects (one per
backend), accepted Scene 26 record, Undo/Redo, Save and cold reopen:

| Reading | WebGPU | WebGL2 |
| --- | --- | --- |
| Stage draws the World (luma σ) | 61.12 | 61.14 |
| imported occurrences / qualified islands | 1 / 5,971 | 1 / 5,971 |
| mean │Δ│ physical → illustrated | 1.710 | 1.724 |
| mean │Δ│ physical → painterly | 15.633 | 15.631 |
| mean │Δ│ physical reset | 0.003 | 0.000 |
| Undo / Redo frame difference | 0.000 / 0.003 | 0.000 / 0.000 |
| Save + cold reopen Stage / Preview difference | 0.000 / 0.000 | 0.000 / 0.000 |
| browser/shader errors | 0 | 0 |

- **Optical field:** both presentations consume the same keyed field
  (`source: d1-presentation-probe`) with no re-solve on switch
  (`noReSolveOnPresentationSwitch: true`, `identityAcrossPresentations: true`);
  cold reopen reproduces the same optical key. On the real Study the probe
  reports `qualified: false` because the bounded solve is provisional and the
  solver returns quality labels; the field still carries real solved D1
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
  10,884 segments and differs from Physical by 20.181 / 20.189 and from
  Illustrated by 19.545 / 19.546. Both consume one imported occurrence and
  5,971 islands and the **same optical field key as Stage** for each
  presentation.
- **Camera motion:** dragging in Preview changes the live camera (Δ 0.331) and
  the frame (mean │Δ│ 36.625) with no mark rebuild (`layoutStable: true`) and no
  optical re-solve (`opticalKeyStable: true`).
- **Relight:** the Sky time-of-day control changes the Stage field key, Preview
  consumes the new key and the Painterly frame changes (mean │Δ│ 2.163) while
  imported marks remain.
- **Cold reopen:** reopening the saved project selects Painterly and reproduces
  the accepted Stage and Preview frames (difference 0 on both backends). Plates:
  `*-preview-{physical,illustrated,painterly,painterly-moved,painterly-reopened,painterly-relit,physical-reset,physical-final}.png`.

## Unresolved limitations and genuine blockers

1. **The presentation probe is provisional.** Stylized/Paper Worlds use a
   bounded 32-site D1 probe lattice (charts null, production diffuse options)
   with no converged global illumination solve; a 128-site solve took about
   73 s in a headless Stage run, so the budget is deliberately small. The field
   reports `qualified: false` on the real Study when solver quality is
   provisional or labels are present. It is real solved transport, not a
   converged qualification.
2. **Preview qualification uses a DEV readback.** Headless CDP screenshots of
   Preview's continuously rendering canvas return blank frames, so the Preview
   plates come from the readback of the live renderer (`__biskiqCanvasCapture`).
   Production Preview mode and `preserveDrawingBuffer` are unchanged. Visual
   acceptance of Preview on a real display remains an owner check.
3. **Pigment multiplies only.** The blend runs on the tone-mapped sRGB target, so
   a mark can darken/tint but cannot add a highlight or a second light bounce.
   Tone and artistic bounce drive mark choice and temperature, not a per-pixel
   relight.
4. **Owner review and merge decision pending.** Scene 26 is implemented on this
   branch; the PR is not merged or enqueued.
5. **Hardware coverage.** Both backends ran on the same ANGLE/Metal stack; no
   other GPU or driver was tested.
