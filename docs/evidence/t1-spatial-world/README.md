# T1 ML12 Grand Hall acceptance

ML12 closes the T1 multilevel foundation with the Grand Hall specimen from historical §11. The
original specification and its acceptance ledger are kept at
`git show 79d8bc2b1:docs/plans/t1-spatial-world/multilevel-foundation.md`. Earlier phase evidence
lives in [acceptance](./acceptance). Future seams are recorded in the
[Layout contract](../../reference/layout.md#accepted-future-requirements).

## Specimen

- The local project **Grand Hall** (`project:e4e31bbd-3023-4c70-8183-396ccfa55d8e`) was built from
  New project through the running editor using pointer, keyboard and file-input interactions. The
  stair and Artwork came in through the creator UI from the checked-in ML10 GLB and P9 orientation
  image.
- The final accepted revision is `2bdf1bb3-3665-4128-bd1f-154442be7495`. It was cold-reopened and
  exported with the editor's [Download source JSON](./grand-hall/grand-hall.source.json) action.
  The export records the authored units and dependency references. The local DB and object storage
  hold the editable specimen and its project-scoped asset bytes.

## Live evidence

WebGPU unless noted. Captures 01–04, 06 and 08 come from earlier saved revisions of the same project.

| Evidence | Observed |
| --- | --- |
| [Gallery Plan](./grand-hall/01-gallery-plan.jpg) | Gallery Walk beside the East and West Galleries on one +4 m slab, with a 0.45 m thickness, a central void and separate Plan labels. |
| [SP1 open Space Card](./grand-hall/02-open-space-card.jpg) | Three-wall Room Ink creates an Open Space and opens its Card with rename focused. |
| [Raised base](./grand-hall/03-raised-wall-base.jpg), [above base](./grand-hall/04-above-raised-wall-base.jpg) | The +2.40 m mezzanine with a curved 1.10 m railing Wall, read at its base and one step above. |
| [Railing at exact base](./grand-hall/09-railing-exact-base-plan.jpg), [one step above](./grand-hall/10-railing-above-base-plan.jpg) | Paper Plan on the final revision at horizons 2.40 and 2.45 m. The derived Plan cut sits 1.2 m above the horizon, clamped below the Gallery datum, so it passes through the 2.40–3.50 m railing at both horizons. The console stayed clean. |
| [Level cut at exact base](./grand-hall/11-level-cut-exact-base.jpg), [one step above](./grand-hall/12-level-cut-above-base.jpg) | 3D Level cut at 2.40 and 2.45 m. At 2.40 the railing lies wholly above the cut and is removed. At 2.45 its curved section is capped beside the enclosure and stair. No seam-only cap diagnostic. |
| [Drawn Slice through the stair](./grand-hall/13-drawn-slice-stair.jpg) | A 5.02 m drawn cut along the imported stair, squared to the cut. It shows the stair profile, the capped Gallery slab on both sides of the atrium opening, the crossing deck and the upper slabs. |
| [3D with stair](./grand-hall/06-hall-3d-with-stair.jpg) | The stair, cut Gallery slab, two Gallery finishes, offset Upper Exhibition and editable plinth. |
| [Artwork placement](./grand-hall/07-artwork-placement.jpg) | Atrium Study hangs flat on the inner face of the back Wall at position [-2.82, 1.50, -5.898], yaw 0, with a 150 cm centre. Its Picture spot is 1.4 m in front and 30° above. |
| [Last saved Gallery Plan](./grand-hall/08-last-saved-gallery-plan.jpg) | The Gallery Walk, crossing, central opening, named walled galleries, borrowed chair and fixture. |
| [Visitor Preview](./grand-hall/05-visitor-first-stop.jpg) | Final revision. The Gallery overlook Guide Stop plays without editor ink, labels or handles. It was also checked at phone width, and the editor at tablet width. |
| [WebGL2 smoke](./grand-hall/14-webgl2-smoke.jpg) | Headless Chromium with `navigator.gpu` removed. The Stage reports `data-backend="webgl2"`, the project loads, Atrium Study selects with its 150 cm hang, and there are no page or console errors. |

**Cold reopen of the final save.**
- The project, asset list, Artwork image, stair GLB, fixture and chair all returned HTTP 200.
- After reload the export carries the renamed Curved Balcony, the chair copy at [1.014, 6.65, -3.721], the widened footprint and the balcony opening, which stops at the Gallery Walk floor.
- The Artwork pose and Picture spot match the table above.
- The mezzanine selects from Plan at its 2.40 m horizon. Its Card reads `Mezzanine floor · +2.40 m · 0.10 m thick` and offers to draw an overhead.
- At the default horizon, clicking its label selects the enclosing Atrium, because the slab lies above the Plan cut.

**Diagnostic.** Svelte logged one dev-only `derived_inert` warning on entering Visitor Preview. No
error was logged, and nothing in the product behaved differently.

## Artwork placement defect

The handoff recorded Atrium Study saved at about `[0.84, 1.50, -16.48]`, 10 m behind the back Wall,
while the Stage showed a wall highlight and an eye-line snap. There were three independent causes
in one authority, `artworkPlacement` and the Artwork drag commit:

1. **A free pose outside the architecture.** When the pick missed a qualified Wall face, the free
   pose was admitted anywhere along the ray. It is now admitted only inside a compiled Room floor
   polygon and not behind a Wall solid (`routeCrossesWall`); otherwise placement returns no
   candidate. The free pose's eye line is measured from the working Level's elevation.
2. **Yaw from the drawn triangle.** The hang yaw came from the rendered triangle normal. A sliver
   triangle on the back Wall tilted the hang by 0.38°. The yaw now comes from the nearest compiled
   Wall sample normal, oriented to the picked side. Drawn normals are render derivatives.
3. **A move that committed only its position.** A move drag showed the face's yaw but committed
   only the position, so a move onto a differently oriented face kept the old rotation. A move now
   commits position and rotation together, through one `artworkDragTransform` helper shared by
   move, turn and resize.

`apps/editor/tests/lib/content/artwork.test.ts` covers all three: a free pose behind a Wall is
refused, a tilted drawn normal still hangs at yaw 0 (π from the reverse side), and a move commits
the yaw it showed. The specimen Artwork and its Picture spot were repaired through the editor,
saved and reload-verified.

## Datum labels

Working-horizon ticks showed unnamed carriers by canonical id, for example
`Terrace region.440086f4-…`. Ticks now use the same derived display name as the Index, Card and
opening review (`Terrace Gallery Walk floor`, `Terrace Atrium Crossing floor`), or the bare kind
word when nothing names the carrier. A regression case is in `layout-region-authoring.test.ts`.

## §11 adjudication

| §11 row | Result |
| --- | --- |
| Ground, 8 m enclosure, curved Walls | Qualified (category 1). |
| Artwork on tall Walls at eye line | Qualified after the placement repair above. |
| Mezzanine at 2.4 without a Level | Qualified. It is a slab at the Floor horizon with an underside overhead host (ML4, E2b). |
| Landing or bridge across the atrium | Qualified as a floor Region (category 1). It is protected because the atrium void's explicit `cuts` list only the Gallery Walk floor (category 3a). The Atrium Crossing deck sits +0.50 m above the Gallery with about 2.1 m clear over the stair. Access from the Gallery is a 0.50 m step at both ends. A native stair or ramp connector is §12.6 (category 3c), so access is recorded, not built. |
| Curved balcony boundary | Qualified as a sampled Region polygon (category 1). A 7-point arc Terrace on Level 1 was created and renamed Curved Balcony. A chair copy rests on it, and a vertex drag widened it from 1.26 to 1.65 m. A balcony opening cuts it and stops at the Gallery Walk floor. Contour arcs remain §12.3 (category 3c). |
| Gallery at 4 m with walled rooms | Qualified (ML1–ML8). |
| Thick slab; distinct finishes across shared Rooms | Qualified (ML4, E2). |
| Furniture and sculpture on slabs; fixtures under slabs | Qualified. The chair and plinth are at +4.00 m. The fixture canopy hangs at +3.55 m on the Gallery slab underside, with its emitter below. The balcony chair is at +6.65 m. |
| Offset upper exhibition room | Qualified. Upper Exhibition sits on the +6.65 m Level and moves independently. It moved exactly 1.00 m west while its Level slab Region stayed in place, because Room and Region are separate subjects. |
| Central opening through slab and ceiling below | Qualified (ML10). |
| Grand staircase through the opening | Qualified for an imported stair placed through a void (ML10). A native stair remains §12.6. |
| Railings on mezzanines; rooms on the mezzanine | Qualified (ML11a, ML11b, SP3). |
| Gallery partitions against the tall enclosure; cross-Level roof fit; second building | Not qualified (categories 3b and 3c). They are kept as seams, not built. |

No row needed a change to a fundamental assumption. No category 4 capability is used.

## Corrections carried in this PR

- **Cutaway caps.** The cap assembler intersects requested Walls with drawn meshes, so an
  Align-hidden Wall cannot contribute seam paper alone. A physical overlap case checks an exact
  2.60 m cut and a +1 cm cut. The live Level cut on the final tree is clean, as above.
- **SP1 Card and SP3 labels.** Space creation shares one room-floor selection path for open and
  floor-backed Spaces (`select-created-space`). Floor-backed Plan labels anchor in owned material,
  outside nested Room claims and voids.
- **Opening names.** The cut review and Void Card use the Index's derived floor name.
- **Vertical Lift and Add a floor above.** A lower Roof is no longer presented as overhead to an
  upper Space. A raised Room's Add a floor above no longer lifts a physically lower Roof or copies
  Walls above their destination slab.
- **Datum labels and Artwork placement**, as above.

## G0 retirement

The historical G0 fixtures, absolute digests and freeze tool were removed. The current-format
successor (`ml11a-single-base.test.ts` with `ml11b-walls-any-surface.test.ts`) keeps 26 fixtures
and 52 comparisons of implicit against explicit zero base. They cover topology, lineage, planners,
admission and canonical JSON. A targeted `wall.baseOffset ?? 0.01` mutation fails 22 planner
comparisons and passes on the unmodified control. The other independent surface and topology
oracles (18 files, 222 tests) are unchanged.

The guarantee given up is the frozen cross-runtime digest. Under the pre-beta single-format rule,
the format guarantee is now the current-format equivalence.

Product code moved mechanically from the `LayoutDocumentWallFirst` alias to `LayoutDocumentFields`.
The alias stays exported only for the base-overlaid verifier helpers (`apps/editor/tests/kit`,
`tests/helpers`), so this PR is not a verifier change. It retires with those helpers in one. Formatting-only
edits in `packages/layout-core` and the layout adapters are separate from the behavioural changes
listed above. The behavioural edits are:
- cutaway caps;
- `select-created-space`;
- Plan room labels;
- derived floor names;
- the overhead-region underside rule;
- the Add a floor above roof rule;
- room duplicate dropping a source `baseOffset` on the destination.

Each has a focused regression.
