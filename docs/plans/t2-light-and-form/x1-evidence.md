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
  measures the projected footprint with `fwidth(position)` and fades a
  refinement over a finite pixel range, and prefilter marks below a pixel by
  coverage. Cell enumeration is bounded before allocation (`maxCells`; the chart
  coarsens deterministically if needed) and candidates are capped.
- **Ink silhouettes.** Shared edges carry two adjacent face normals. Boundaries
  and creases always draw; a smooth shared edge draws only when the two normals
  straddle the view. Edge keys merge across chart domains, so tessellation does
  not become a wireframe.
- **Authority.** The layout is keyed by recipe plus World signature; selections
  are per-World and session-only. Flat/Clay, neutral inspection, editor ink and
  Stage camera masks keep their existing ownership; the overlay is on layer 4,
  casts/receives no shadow, is not pickable and is not registered for capture.
- **Reach.** Walls, floors, panels, folded charts and native primitive (Form)
  triangle charts go through `surface-source.ts`. Artwork is never a surface
  source. Imported islands have qualified domains (`import-domains.ts`) and
  survival tests, but production `surface-source` does not yet consume imported
  model geometry (see limitations).

## Correspondence and survival (Study wall, Window moved +0.5 m)

`tests/e2e/x1-qualification/qualification.test.ts`, evidence
`tests/e2e/x1-qualification/evidence/style-qualification.json`:

| Reading | Illustrated | Painterly |
| --- | --- | --- |
| marks before / after the move | 1,954 / 1,968 | 817 |
| boundary + crease segments | 184 | 184 |
| surface area | 25.126 m² | 25.126 m² |
| refused cells (inside the old opening) | 686 | — |
| cold layout build | 25.93 ms | — |
| GPU bytes | 179,768 | — |

- 1,812 marks survived, 142 were refused, **90 of the refused were inside the
  new opening**, and **0 marks were drawn inside it**;
- every survivor is present in the fresh next layout at its mapped intrinsic
  coordinate (`missing = 0`) and moved 0 m on the unchanged wall;
- worst reprojection residual over five camera poses: **5.95 × 10⁻¹² px**
  (mean 1.4 × 10⁻¹³ px), 0 unmapped;
- a second build is byte-identical and generating either style leaves the
  serialized project bytes unchanged.

## Browser qualification (production overlay, WebGPU and WebGL2)

`tests/e2e/x1-qualification/run.mjs`, evidence `webgpu.json`, `webgl2.json` and
the PNG plates beside them. The World is an 8 × 3.2 × 6 m room (124.28 m² of
styled surface) with a keyed window opening, floor, folded screen, occluding
panel, cylinder, sphere, three lights, and an Artwork proxy that renders but is
never in a style domain.

| Reading | Illustrated | Painterly |
| --- | --- | --- |
| marks / footprint fragments / vertices | 19,285 / 21,971 / 88,101 | 17,079 / 19,691 / 79,132 |
| boundary + crease segments | 941 (49 creases) | 941 (49 creases) |
| refused cells | 14,351 | 33,477 |
| chart cell (coarsened factor) | 0.16 m (1) | 0.28 m (1) |
| GPU bytes (attributes + indices) | 6,356,572 | 5,729,648 |
| frame call, WebGPU | 1.77 ms | 1.83 ms (physical 1.86) |
| frame call, WebGL2 | 2.16 ms | 2.16 ms (physical 2.15) |

Byte accounting is now per vertex: position 12 + normal 12 + uv 8 + pigment 12 +
params 16 + phase 4 = **64 B per vertex**, plus 4 B per index. The old “92 B per
mark” figure belonged to the instanced-quad design and is retired.

Checks that passed on **both** backends with 0 browser/shader errors:

- **Footprint integrity:** of 311,969 pixels changed by the illustrated style,
  **0** fall outside the visible surface mask (1200 × 760).
- **Physical invariance:** removing the style restores every pixel; the
  physical frame hash is identical before and after (`resetDeltaPixels = 0`).
- **Artwork protection:** 5,626 Artwork-proxy pixels in Physical and
  Illustrated, identical count and unaffected by style, edits or relighting.
- **Opening edit:** after `moveOpening(+0.35 m)` the layout rebuilds
  (19,285 → 19,286 marks; 21,971 → 21,961 fragments) and **0 of 88,058** mark
  vertices lie inside the moved opening.
- **Relight and recolour** change the styled frame hash; cold reopen reproduces
  the layouts exactly and the same styled frame hash on WebGPU and WebGL2.
- **Projected LOD:** zoom is camera-only (mark counts unchanged), far/near
  plates show coverage prefiltering and continuous refinement; motion frames run
  a 6-pose orbit-and-zoom path at normal-speed increments.
- **Motion / orbit plates:** 5 orbit frames per style, 6 motion frames, far/near
  zoom, opening/relight/recolour and reopened plates are committed.

## Production Stage (real `/project/<id>/spatial` route)

`tests/e2e/x1-qualification/stage.mjs`, two seeded LF1 Study projects:

| Reading | WebGPU | WebGL2 |
| --- | --- | --- |
| Stage draws the World (luma σ) | 61.12 | 61.14 |
| mean │Δ│ physical → illustrated | 2.967 | 2.983 |
| mean │Δ│ physical → painterly | 17.625 | 17.624 |
| mean │Δ│ physical reset | 0.000 | 0.000 |
| browser/shader errors | 0 | 0 |

Plates: `*-stage-{physical,illustrated,painterly}.png`. The framed Artwork in
the Stage plate stays untouched under both treatments.

## Unresolved limitations and genuine blockers

1. **Imported model islands are not in production surface reach.** The
   qualified island domains and survival path exist and are tested, but
   `surface-source.ts` consumes layout geometry, panels and native primitives
   only. Imported objects keep their physical shading and are explicitly
   unmarked; wiring evaluated model geometry is the remaining production gap.
2. **Curved native parts are conformed but faceted.** Each sphere/cylinder
   triangle is its own chart with its own plane normal, so footprints and
   contour hatching follow curvature, but illumination and marks change per
   triangle and show seams/mosaic patches. A smooth normal field across
   triangle-local charts is needed for clean curved shading.
3. **Live Preview stayed blank in headless on both backends, in Physical too**
   (`previewContrast` 0, `previewRendered: false` in the stage JSON). Its mount
   and layer enabling are covered by component tests; visual Preview acceptance
   still needs an owner check on a real display.
4. **Pigment multiplies only.** The blend runs on the tone-mapped sRGB target, so
   a mark can darken/tint but cannot add a highlight or a second light bounce.
   Tone and artistic bounce drive mark choice and temperature, not a per-pixel
   relight.
5. **Scene schema is proposed, not activated.** Selection is session-only; the
   Scene 26 migration/validation decision is in `x1-presentation-proposal.md`
   and awaits owner approval.
6. **Hardware coverage.** Both backends ran on the same ANGLE/Metal stack; no
   other GPU or driver was tested.
