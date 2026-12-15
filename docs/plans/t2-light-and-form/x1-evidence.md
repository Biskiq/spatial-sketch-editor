# X1 · Surface-anchored illustration and painterly: evidence

All figures below were produced on this branch, on the owner's machine, from the
code in this worktree. The session vocabulary is described in
`x1-presentation-proposal.md`; nothing here is a persisted Scene contract.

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
- **Continuous tonal response from scene lights.** `illumination.ts` samples the
  accepted Scene's Spot (direct), Point (first diffuse) and Area/sky (higher
  diffuse) contributions, keeps them separate and runs them through
  `bounce.ts`'s tagged artistic emphasis once. `tonal.ts` bands the normalized
  luminance continuously; the overlay uses that level to set ink load and
  pigment temperature. The frame is still multiplied in display space after
  tone mapping, so the pigment law is artistic, not a second physical solve.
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
- **Authority.** The layout is keyed by recipe plus World signature; selections
  are per-World and session-only. Flat/Clay, neutral inspection, editor ink and
  Stage camera masks keep their existing ownership; the overlay is on layer 4,
  casts/receives no shadow, is not pickable and is not registered for capture.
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
the PNG plates beside them. The World is an 8 × 3.2 × 6 m room (126.73 m² of
styled surface) with a keyed window opening, floor, folded screen, occluding
panel, smooth-normal cylinder, sphere, a pinned imported TorusKnot sculpture,
three lights, and an Artwork proxy that renders but is never in a style domain.

| Reading | Illustrated | Painterly |
| --- | --- | --- |
| marks / footprint fragments / vertices | 19,637 / 22,323 / 89,624 | 17,294 / 19,906 / 80,040 |
| boundary + crease segments | 1,481 (268 creases) | 1,481 (268 creases) |
| refused cells | 20,839 | 49,102 |
| chart cell (coarsened factor) | 0.16 m (1) | 0.28 m (1) |
| GPU bytes (attributes + indices) | 5,496,384 | 4,941,016 |
| frame call, WebGPU | 2.57 ms | 2.43 ms (physical 2.52) |
| frame call, WebGL2 | 3.09 ms | 3.28 ms (physical 3.04) |

Mark byte accounting is per vertex: position 12 + uv 8 + pigment 12 + params 16
+ phase 4 = **52 B per vertex**, plus 4 B per index. The reported
`instanceBytes` also includes **296,200 B** of ink-ribbon attributes and indices
for both styles.

Checks that passed on **both** backends with 0 browser/shader errors:

- **Footprint integrity:** of 311,584 (WebGPU) / 311,579 (WebGL2) pixels changed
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
  91,941–412,896 styled pixels with **0 leak pixels**, keeps the qualified
  mark count and keyed ink, and renders the `fwidth` continuous refinement /
  coverage prefilter. Plates: `illustrated-ortho-wide`,
  `illustrated-ortho-close`, `illustrated-grazing`.
- **Motion / orbit plates:** 5 orbit frames per style, 6 motion frames, far/near
  zoom, imported move/replace, opening/relight/recolour and reopened plates are
  committed.

## Production Stage (real `/project/<id>/spatial` route)

`tests/e2e/x1-qualification/stage.mjs`, two seeded LF1 Study projects:

| Reading | WebGPU | WebGL2 |
| --- | --- | --- |
| Stage draws the World (luma σ) | 61.12 | 61.14 |
| imported occurrences / qualified islands | 1 / 5,971 | 1 / 5,971 |
| mean │Δ│ physical → illustrated | 3.057 | 3.073 |
| mean │Δ│ physical → painterly | 17.708 | 17.707 |
| mean │Δ│ physical reset | 0.000 | 0.000 |
| browser/shader errors | 0 | 0 |

Plates: `*-stage-{physical,illustrated,painterly,reset}.png`. The framed
Artwork in the Stage plate stays untouched under both treatments. The approved
Study model (a lantern) is a pinned shipped `asset`; its static file reaches
`StyleOverlay` through the same approved-source map as a creator model, and the
Stage check fails if the source reports zero imported occurrences or islands.
The lantern crop in the fresh illustrated plate shows its own marks.

## Live Preview blank headless capture: root cause

The blank Preview plate is **not** a renderer or product bug; it is a headless
Chromium/CDP capture limitation for a continuously rendering,
`preserveDrawingBuffer: false` canvas:

- Preview's `CanvasHost` is ready on both backends at 1400 × 900. WebGL2 runs a
  continuous animation loop (~200–300 render calls in 3 s), the main render
  camera is valid (Doorway view, layer mask includes World + style layer 4), and
  all visible meshes match the camera layers. No WebGL/browser errors occur.
  The Stage check records `previewCanvases: 1` and `previewContrast: 0` on both
  backends; it does not hardcode a cause in the report.
- `gl.readPixels` from the Preview default framebuffer immediately after the
  renderer's main render returns real room colour (`[166,124,80,255]`), and
  manually clearing the framebuffer magenta after stopping the loop shows
  magenta `[240,0,240]`; the canvas is connected and the only Preview canvas.
- Playwright/CDP screenshots of the Preview canvas are uniform opaque white
  (or `240,240,240` with the welcome brightness filter), including the centre
  crop (`previewContrast: 0` on both backends); UI chrome in the full plate is
  captured, the canvas itself is not. Hiding the canvas exposes the placeholder
  background, and no element overlays the canvas.
- Stage uses on-demand rendering: after the first pointer pass its presented
  frame is retained and CDP screenshots show the World (luma σ 61.1). Preview
  stays in `renderMode="always"` with `preserveDrawingBuffer: false`, so its
  drawing buffer is cleared before the headless compositor capture; stopping
  the loop and reading after a manual render returns the same cleared/white
  buffer, and a pre-load rAF hook reading immediately after the Threlte frame
  callback also sees the cleared buffer.
- Conclusion: Preview content, camera, layers and renderer are correct; the
  headless CDP compositor does not expose a continuously rendering WebGL/WebGPU
  canvas frame. Visual Preview acceptance needs an owner check on a real
  display. The fresh Stage plates and harness plates above are the qualified
  visual evidence from this run.

## Unresolved limitations and genuine blockers

1. **Live Preview visual acceptance needs a real display.** The headless
   capture limitation above prevents a reliable Preview screenshot in this
   environment; the Preview component/route, layer enabling, imported-model
   wiring and error-free Preview entry are covered, and the Stage/harness plates
   qualify the shared overlay.
2. **Pigment multiplies only.** The blend runs on the tone-mapped sRGB target, so
   a mark can darken/tint but cannot add a highlight or a second light bounce.
   Tone and artistic bounce drive mark choice and temperature, not a per-pixel
   relight.
3. **Scene schema is proposed, not activated.** Selection is session-only; the
   Scene 26 migration/validation decision is in `x1-presentation-proposal.md`
   and awaits owner approval.
4. **Hardware coverage.** Both backends ran on the same ANGLE/Metal stack; no
   other GPU or driver was tested.
