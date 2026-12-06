# SP3 — Floor-backed Spaces

**Format 16.** A Room may carry an optional `floorRegionId`: a floor-backed Space follows a floor
Region, with an empty boundary and `virtualEdges`, open to sky. Format 15 (ML11b) added the Wall
`baseOffset`. SP3 conforms to ML11b's landed vertical rule: a floor-backed Space passes its Region's
elevation as `baseOffset`, so `floorElevation = datum + baseOffset`. G0 is projectable for formats 14,
15 and 16. The contract lives in [`docs/reference/layout.md` § Floor-backed Spaces](../../../../reference/layout.md).

## Automated qualification

| Suite | What it holds |
| --- | --- |
| `packages/layout-core/tests/sp3-floor-spaces-gate.test.ts` | W2–W3: codec admission and refusals; the previous format refused outright; one Level per Space |
| `packages/layout-core/tests/sp3-floor-spaces-topology.test.ts` | W6: Wall planners carry a Space verbatim at its Room-list index through chains, dividers, deletes, splits and moves |
| `packages/layout-core/tests/sp3-floor-spaces-lifecycle.test.ts` | W11: Terrace and Make a space; the Space follows its floor; retirement is atomic and local |
| `packages/layout-core/tests/sp3-floor-spaces-stage.test.ts` | W7–W8: a terrace claims its whole top; walled Rooms on a slab partition it; upper-Level balconies; retained recompile |
| `packages/layout-core/tests/sp3-floor-spaces-raised-walls.test.ts` | SP3 × ML11b: a raised Wall ring on a +0.30 m Space floor births an ordinary Room; the carrier top is partitioned; a void, Remove space and floor erase stay local |
| `packages/project-model/tests/sp3-floor-space-lineage.test.ts` | Finish lineage (W17) at the datum and on a raised +0.30 m slab |
| `apps/editor/tests/lib/authoring/stage/sp3-floor-space-editor.test.ts` | Card actions, Index labels, handles, Terrace; a created Space's selection carries its `room-floor` representation |
| `apps/editor/tests/lib/authoring/layout/sp3-floor-space-plan-pick.test.ts` | Plan picks, including the raised pavilion (Space outside, carrier Region inside per D7) |

## Live WebGPU creator journey (local stack, 2026-12-05)

| # | Screenshot | Shows |
| --- | --- | --- |
| 01 | `01-terrace-stroke-card.jpg` | A Terrace stroke births the floor and its Space; the full Card opens at once |
| 02 | `02-duplicate.jpg` | Duplicate copies the floor and the Space beside the original |
| 03 | `03-remove-space-consequence.jpg` | Remove space names its consequence: the floor stays |
| 04 | `04-make-a-space.jpg` | Make a space on a plain floor Region |
| 05–06 | `05-erase-floor-plan-hover.jpg`, `06-erase-floor-plan-done.jpg` | Erase in Plan removes the Space with its floor |
| 07 | `07-3d-floor-click-selects-space.jpg` | A 3D click on the floor selects the Space |
| 08–09 | `08-erase-floor-3d-hover.jpg`, `09-erase-floor-3d-done.jpg` | Erase in 3D |
| 10 | `10-erase-floor-card-consequence.jpg` | The floor Card's Delete names the Space it retires |
| 11 | `11-raised-pavilion-terrace-pick.jpg` | Floor at +0.30 m with a raised Wall pavilion: a Plan click outside the pavilion selects the Terrace (owned 95.20 m² = 120.20 − 25.00) |
| 12 | `12-raised-pavilion-carrier-pick.jpg` | A click inside the pavilion selects the carrier Region (D7) |
| 13 | `13-raised-pavilion-3d.jpg` | The pavilion's Walls stand on the raised terrace in 3D |
| 14 | `14-visitor-preview.jpg` | Visitor Preview renders the floors and Walls with no Space ink, labels or handles |

Undo and Redo were exercised across every step above.

**WebGL2.** SP3 changes no renderer-backend, material or render-layer code. The floor-backed Space
renders through the existing Region slab and surface paths. Under the standing policy, WebGL2 is a
transitional fallback, so its compatibility is held by the unchanged shared paths and no
dual-backend journey was run.

## Closeout

- **Plan label area.** A floor-backed Space's label now reads its owned area, the same value its
  Card shows (`sp3-floor-space-plan-pick.test.ts`). A walled Room's label keeps its floor-polygon area.
- **Carried to ML12** ([Grand Hall acceptance](../../README.md)): the remaining W16 creator interactions,
  overlapping label placement, and SP1's empty Card after creating an open Space.
- **Door portal.** A same-Level door naming a floor-backed Space is refused. This intentionally
  preserves the existing adjacency contract (`layout.md` § Floor-backed Spaces).
