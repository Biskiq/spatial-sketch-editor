# X1 · Surface-anchored illustration and painterly: evidence

All figures below were produced on this branch, on the owner's machine, from the
code in this worktree. The session vocabulary is described in
`x1-presentation-proposal.md`; nothing here is a persisted Scene contract.

## What was built

- A pure style engine under `apps/editor/src/lib/render/presentation/style/`:
  stable hashing, bounded recipe, tonal and palette models, qualified artistic
  bounce emphasis, metric chart marks with nested LOD, keyed boundary and crease
  segments, S1 survival, imported islands, projection and reach.
- An instanced **pigment overlay** on render layer 4: one instanced quad mesh
  (five vec4/vec3 instance streams) and one ink-ribbon mesh. The blend is
  `destination × source` with `source = 1 − coverage·strength·(1 − pigment)`, so a
  mark **multiplies the already shaded, tone-mapped frame colour**. The renderer
  writes an sRGB-encoded target, so this is a display-space pigment law, not a
  scene-linear one. Material colour and illumination are still inherited, with
  no second light solve, no per-frame sampling and no temporal history.
- Ink is a world-metre ribbon on the chart's real boundary/crease edges, with
  polygon offset against its own surface. No depth writes, no picking, no shadow
  casting or receiving, never registered for capture, reflection or bounce.
- Mounted in the production Stage (`StageCanvas`) and Preview
  (`VisitorPreviewSurface`), with `stageCameraLayerMask` including layer 4 only
  when the World is visible, so Paper hides the treatment with the World.
- The existing Looks panel gains a Physical / Illustrated / Painterly comparison
  and a reading. Selection is session-only (`styleSession`).

Artwork is not a surface source at all (`surface-source.ts`), so a calibrated
image plane is never marked or abstracted. Models are absent for the same reason
in this slice; their own shaded colour still receives no rewrite.

## Correspondence and survival (the accepted Study, Window moved +0.5 m)

`tests/e2e/x1-qualification/qualification.test.ts`, evidence in
`tests/e2e/x1-qualification/evidence/style-qualification.json`:

| Reading | Illustrated | Painterly |
| --- | --- | --- |
| marks before / after the move | 1,954 / 1,968 | 817 |
| boundary + crease segments | 184 | 184 |
| surface area | 25.126 m² | 25.126 m² |
| refused cells (inside the old opening) | 686 | — |
| cold layout build | 25.93 ms | — |
| instance bytes | 179,768 (1,954 × 92 B) | — |

Survival through S1's own transition:

- 1,812 marks survived, 142 refused, **90 of the refused were inside the new
  opening**, and **0 marks were drawn inside it**;
- every surviving mark was present in the freshly generated next layout at its
  mapped intrinsic coordinate (`missing = 0`);
- 1,812 surviving marks on the unchanged part of the wall moved **0 m**;
- worst actual reprojection residual over five camera poses: **5.95 × 10⁻¹² px**
  (mean 1.4 × 10⁻¹³ px), with **0 unmapped** marks — far inside the 1 px
  criterion, and the criterion holds away from visibility/LOD boundaries because
  the surviving marks are a subset of the same layout;
- a second build from the same inputs in the same process is byte-identical,
  and generating either style leaves the serialized project bytes identical;
- a qualified imported island keeps its mark ids through a rigid move and
  regenerates on a replaced source.

## Browser plates and cost (production overlay code, WebGPU and WebGL2)

`tests/e2e/x1-qualification/run.mjs`, evidence `webgpu.json`, `webgl2.json` and
the PNGs beside them. The harness World is a room with a keyed window hole, a
floor, two side walls and an occluding panel (113.92 m² of surface).

| Backend | Illustrated | Painterly | Plates | Errors |
| --- | --- | --- | --- | --- |
| WebGPU | 8,905 marks · 28 segments · 820,604 B | 3,686 marks · 28 segments · 340,456 B | 3 styles + 5 orbit frames each | 0 |
| WebGL2 | same layouts | same layouts | same | 0 |

- Both styles differ from the physical frame; removing the style restores it.
- Cost is the renderer call, not the display interval: WebGPU 0.86 / 0.26 /
  0.31 ms (physical / illustrated / painterly), WebGL2 0.20 / 0.19 / 0.18 ms.
  These are single runs after the module split; earlier runs read 0.34 / 0.33 /
  0.31 and 0.28 / 0.27 / 0.28 ms, so the spread is machine noise.
  The overlay is **two extra draw calls** and no per-frame CPU work; the
  difference is inside run-to-run noise at this resolution. Instance data is
  92 B per mark and 48 B per segment.
- The same five-pose interior orbit runs on both backends without a shader or
  browser error; LOD refinement fades by camera distance (per-mark thresholds in
  `overlay.ts`), and level 0 never fades.

## Production Stage (real `/project/<id>/spatial` route)

`tests/e2e/x1-qualification/stage.mjs`, two seeded LF1 Study projects
(`webgpu-stage.json`, `webgl2-stage.json`):

| Reading | WebGPU | WebGL2 |
| --- | --- | --- |
| Stage draws the World (luma σ) | 61.12 | 61.14 |
| mean │Δ│ physical → illustrated | 2.055 | 2.091 |
| mean │Δ│ physical → painterly | 8.004 | 8.008 |
| mean │Δ│ physical → physical reset | 0.000 | 0.000 |
| browser/shader errors | 0 | 0 |

Both Stages show the treatment on the accepted room, with the Artwork plane left
untouched, and the reset is pixel-identical to the physical frame. Plates:
`*-stage-{physical,illustrated,painterly}.png`.

## Performance implications

- One extra instanced draw and one ribbon draw when a style is selected; nothing
  when Physical.
- No per-frame CPU work, no readback, no history, no shadow-map or pick
  participation, no optical capture registration.
- Layout build is CPU-only and only on a recipe or accepted-geometry identity
  change: 25.93 ms for the 25 m² Study, 8,905 marks for the 114 m² harness room.
- GPU memory: 0.82 MB of instance data for the largest qualified layout here
  (8,905 marks), 0.34 MB for painterly.

## Unresolved limitations

1. **No view-dependent silhouette ink on smooth curved surfaces.** Boundaries,
   openings and creases are inked from real chart edges; a sphere or cylinder
   silhouette is not derived per view in this slice.
2. **No impasto / light-adding pigment.** A mark can only multiply the shaded
   surface, so the treatment cannot add a highlight. That is deliberate: an
   additive term would be an optical claim the style has not qualified.
3. **Tone and artistic bounce are qualified models, not per-pixel composites.**
   `tonal.ts` and `bounce.ts` are pure, tested and bounded, but the visible
   treatment does not posterise the frame (that would be screen-space
   quantisation) and does not add a second bounce solve. The proposal records
   them as vocabulary with explicit semantics.
4. **Live Preview was entered on both backends but its detached surface stayed
   blank in this headless profile — in Physical as well** (`previewContrast` 0,
   recorded in the stage JSON). The Stage result is the visual qualification;
   Preview needs an owner check on a real display. Its mount and layer enabling
   are covered by the component and the camera-mask test.
5. **Hardware coverage.** Both backends run on the same ANGLE/Metal stack; no
   other GPU, driver or a physical 32-bit float check was performed.
6. **Scene schema is not decided.** The record is session-only. Scene 26 versus
   accepting the optional key at Scene 25 is the owner's call in the proposal.
7. The production Stage plate is a bird's-eye of a small room; at that distance
   the painterly wash reads as a mottled surface rather than individual strokes.
   The close harness plates are the art-direction reference for normal viewing
   distance.
8. **Curved native parts are untested.** Every qualified surface is planar, so a
   mark quad never spans a strong curvature. On a small cylinder or sphere the
   quad corners could sink below the surface and clip; a curvature-aware mark
   size or a per-vertex conform is not in this slice.
9. **AOV hashes were not compared.** The determinism check covers the layout,
   the serialized project bytes and the Stage readings; it does not hash the
   physical AOV set before and after a style change. The overlay is layer 4 with
   no shadow, capture or optical registration, but that is an argument, not a
   measured hash.
