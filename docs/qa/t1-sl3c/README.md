# T1 SL3c — Section reading browser QA

Branch `t1-sl3c-section-reading`, 2026-11-29. Live Stage at `http://localhost:5175` with the
worktree API. Desktop runs at 1440 × 900; the iPad run uses 1024 × 1366 with `hasTouch`.

## Desktop

| Shot | Flow |
| --- | --- |
| `01-starter.png` | The enclosed-room starter before the cut. |
| `02-drawn-cut-plan.png` | A **Drawn** cut made in Plan; **Flip**, **Face** and **Section** appear. |
| `03-section-extent.png` | **Section** mounts the sheet and Faces the cut. With nothing selected the sheet shows its 15 m extent. |
| `04-height-edit.png` | The cut Wall is picked through the Section; its Card edits Height 3 m → 4 m and the sheet's marks follow. Undo is enabled. |
| `05-undo.png` | Undo restores 3 m and keeps Section mounted; Redo remains available. |
| `07-drag-guard.png` | An armed **Measure** press-drag on the sheet changes no marks and writes no history. The status line reads “The Section is a reading. Edit in the Card, or press Section to put it away.” |
| `08-plan-no-sheet.png` | Plan reading while Section stays on: no sheet. |
| `09-3d-returns.png` | Back to 3D: the sheet returns. |
| `10-put-back.png` | **Put back** unmounts the sheet and ends the temporary reading. |
| `11-reload-drops.png` | A reload drops the Section; the source is unaffected. |
| `12-preview.png` | Preview after a captured View: the authoring Section is gone. The visitor canvas was still grey when captured, so this shot proves the drop, not the visitor render. |

The scripted desktop pass was 22/22: drawn affordances, extent, canonical pick, Card height edit,
Undo and Redo, the Measure drag refusal with no history, Plan/3D, Put back, reload, and Preview all
passed.

## iPad width with a coarse pointer

| Shot | Flow |
| --- | --- |
| `13-ipad-plan.png` | The Plan before the cut at 1024 × 1366. |
| `14-ipad-section.png` | A 9 m cut mounted as a Section with a 9 m extent. The **Section** control measures 64 × 44 CSS px. |
| `15-ipad-coarse-pick.png` | A touch 20 CSS px off the left cut bar selects Wall 4 and marks 0.2 m thickness and 3 m height — inside the coarse 44 px stroke tolerance. |

## Selected-but-excluded (`§G.8`)

Each run used the enclosed-room starter, a 6.138 m cut, depth 3.56 m and Section mounted. Selections
were made from the Index; the Index's own membership is Plan membership, so none of these walls had
a Reveal badge or eye. The Section's selection x-ray was the evidence.

| Shot | Selection | Result |
| --- | --- | --- |
| `16-short-crop-section.png` | — | The short 6.138 m sheet before selecting a source. |
| `17-outside-crop-selected.png` | Wall 4, outside the lateral crop | No dimensions on the sheet and no sheet ink. The wall remains drawn and gold in the world to the left of the sheet. |
| `18-beyond-depth-selected.png` | Wall 3, beyond the depth limit / removed side | Dimensions are absent. A dashed gold x-ray crosses the sheet at the wall's projection. |
| `19-front-wall-included.png` | Wall 1, included | Two dimensions (`3 m`, `3 m`) and a gold rectangle on the sheet. |

Wall 2 (also outside depth) and Wall 3 returned no dimensions; Wall 1 was the only included wall.
This matches the precedence in `§C`/`§D`: an `outside-depth` source is hidden-only and reveals as
x-ray; an `outside-crop` source emits no fragment; an included source keeps its cut ink.

## Geometry fixtures (`§G.1`–`§G.4`)

The starter has no openings, curves or gable tops. These cases were loaded from a Layout source JSON
through **Project → Open source JSON**, retargeted to the new project id. The fixtures are temporary
`/tmp` files, not repository files. In each run the cut was drawn in Plan, then Face, then Section.

| Shot | Fixture and cut | Result |
| --- | --- | --- |
| `20-l-apex-closed.png` | Two 6 m walls meeting at 90°; oblique cut through the apex. | The fill is one closed bar and Wall 1 is selected with `0.283 m` (oblique cut width) × `3 m`. Wall 2's apex face is not a separate pick on this exact shared station. |
| `21-l-offset-two-walls.png` | Same L; oblique cut through both legs but offset from the apex. | Two closed cut bars. The left bar selects Wall 1 (`0.227 m` × `3 m`); the right bar selects Wall 2 (`0.221 m` × `3 m`). |
| `22-t-junction.png` | Left and right walls plus an up branch, all at one junction; oblique cut through the junction. | Closed fill. Wall 1 and Wall 2 are separately pickable (`0.142 m`/`0.141 m` × `3 m`). Wall 3 is not separately pickable at the shared station. |
| `23-x-junction.png` | Four arms at one junction; oblique cut through the junction. | Closed fill. Wall 4 and Wall 1 are separately pickable (`0.141 m`/`0.142 m` × `3 m`). Walls 2 and 3 are not separately pickable at the shared station. |
| `24-y-junction.png` | Three arms at ~120°; oblique cut through the keel. | Closed fill. Wall 3 and Wall 2 are pickable (`0.08 m`/`0.06 m` wide at this oblique angle × `3 m`). The remaining arm is not separately pickable. |
| `25-curved-twice.png` | One bowed cubic Wall crossed twice by a straight cut; Wall 1 selected. | Two gold cut bars for the same Wall, no seam lines between them, and the back half is drawn as a dashed gold x-ray across the sheet. |
| `26-door-window.png` | One 12 m Wall with a 1 m door and a 1.5 m window; cut parallel to and inside the Wall. | The whole elevation is poché with the door void full height and the window void between its sill and head. The mark read `0.25 m` before the dimension rewrite; the square-on Opening case is now `31`/`32`. |
| `27-gable-arch.png` | Gable-topped Wall with a rounded (arched) Opening; cut parallel to the Wall. | The top polyline has the apex vertex, and the opening head follows the arch. |

The exact-junction shots are honest about the live pick surface: the display fill is closed in every
case, but at a shared cut station some wall faces coincide. The Section pick returns one owning Wall
for that shared ink. An offset cut (`21`) proves the per-source ownership where the pieces are
distinct. The per-source L/T/X/Y pieces and patch bands are also covered by the SL3b fixtures (F9,
F10) and N13, which is where their geometry contract is asserted.

## Bounded re-review closure (`§G`)

This pass used the same live Stage. Regions were made from **Form → Terrace / Roof → Box**; Spaces
and Openings from the starter, the Room's subject actions and **Build → Opening**. Dimensions were
read from `[data-section-dimensions]` (mark count) and its rendered labels. A label missing from a
shot is the sheet's deterministic collision culling, not a missing mark: the count is quoted so the
underlying measurement stays auditable.

| Shot | Flow | Result |
| --- | --- | --- |
| `28-g-regions-section.png` | A 0.4 m / 0.3 m Terrace and a Flat Roof crossed by one cut, nothing selected. | Both Region bars are in the sheet. The Index lists the Roof as Region 1 and the Terrace as Region 2 even though the Terrace was created first; the Card confirms each identity. |
| `29-g-flat-overhead.png` | Region 1, the Flat Roof at world 1.2 m. | 3 marks: underside `1.2 m`, thickness `0.1 m`; the top `1.3 m` label is collision-culled. |
| `30-g-floor-region.png` | Region 2, the Terrace at authored elevation 0.4 m and thickness 0.3 m. | 3 marks: underside `0.1 m`, thickness `0.3 m`; the top `0.4 m` label is collision-culled. The thickness is measured at the interval's station, not inferred from the Card. |
| `31-g-opening-door-square-on.png` | One 12 m Wall with a 1 m door and a 1.5 m window, cut parallel to and inside the Wall. The Door is selected. | 2 marks: head `2.1 m` and width `1 m`, equal to the authored 1.0 m width. The door void is full height. |
| `32-g-opening-window-square-on.png` | Same cut, Window selected. | 3 marks: sill `0.9 m`, head `2.1 m`; the third (width) mark's label is collision-culled. The 1.5 m width equality is therefore not claimed from this shot; `31` carries the square-on width equality. |
| `33-g-space-closed.png` | Closed starter Room, vertical cut, Room selected. | 1 mark: clear height `3 m`. |
| `34-g-space-open-sky.png` | Room → subject actions → **Open to sky**. | 1 mark: floor level `±0.00 m`; the lid is gone and no clear-height mark remains. |
| `35-g-space-open-side.png` | South boundary Wall erased (second press confirms), then the same cut and Room selection. | Relations read `Bounds 3 Walls · 1 open side`, `Overhead Closed`. The sheet keeps `3 m` clear height and draws the dashed open-side seam at the missing boundary. |
| `36-g-shed-overhead.png` | Shed Roof, eave 3 m, thickness 0.2 m, rise 0.8 m, cut along the slope. Region selected. | 5 marks: endpoint underside elevations `3 m` and `3.8 m`, thickness `0.2 m`. The 0.8 m vertical bounding range is not reported as thickness. |
| `37-g-gable-overhead.png` | Same Roof switched to **Gable**. | 3 marks: ridge underside `4.415 m`, thickness `0.2 m`; the eave/top labels are culled. The form change rebuilt the sheet without ending Section. |
| `38-g-flip-before.png` / `39-g-flip-after.png` | Shed Roof Section with the Region selected, before and after **Flip**. | The same five marks survive with the same values (`3 m`, `3.8 m`, `0.2 m`); only their placement/order swaps as the slope mirrors. Flip does not mutate the authored geometry. |
| `41-g-entry-standpoint.png` / `42-g-return-standpoint.png` | Plan entry, cut, Face, Section, Flip, Put back, then the same Room selection and pointer placement. | The two 1440 × 900 frames differ by **0 pixels** (canvas comparison, threshold 2/255), so the standpoint and camera are restored exactly, not approximately. |
| `43-g-visitor-preview.png` | Experience lens → **Capture** (one View) → **Preview**. | The visitor canvas renders the room, with no alerts, console errors or authoring UI; the presentation bar and Exit preview are present. |

The re-review code points behind these shots:

- **Contextual dimensions.** `verticalExtentAt` / `unionExtentAt` read corresponding underside and
top points at the same `u`, so a sloped Region reports its endpoint elevations and its real
thickness instead of its bounding range; interval endpoints, hosted Opening sills/heads (through
`SectionFragment.hostWallId`) and projected Wall tops are all measured from the evaluated geometry.
The six-label cap and deterministic collision ordering are unchanged; the culled labels above are
that rule in the browser.
- **Press ownership.** The guard reuses the front-side ray (`sectionLocalHitAtCssOf`) and the pick
winner's ray depth. A back-facing sheet and nearer world content do not claim an editing press;
blank vellum still blocks content behind it but defers to a pick the arbitration places at/before
the sheet (plus 1 mm). The mounted Section's no-authoring/no-history refusal is unchanged, and the
coarse-pointer route is asserted through `sectionPressClaimForEvent` in `section-reading.test.ts`.
- **Rebuild scheduling.** `sectionXrayIds` is a camera-independent derived set, and
`StageSectionSheet` memoises its Paper rebuild by the evaluation identity (plus x-ray, size and
selection/hover), so a camera-only orbit or projection change no longer mints a new drawing. The
mount keeps the single `presented` prop.
- **N13.** The differential now uses genuine three-/four-way sectors (junction keel patches) on the
Junction assembly union mesh, densified to 5 mm and named `sampledHausdorff`. It establishes the
approved `2τ = 1e-4 m` bound for the samples taken; it is a sampled comparison, not a continuous
proof, and it is not claimed per source Wall.
- **Junction selection.** At an exact shared station the visible fill is coincident ink and the pick
returns one deterministic owning Wall. Re-running the live fixtures at this head reaches Wall 1 for
L, Walls 1/2 for T, Walls 4/1 for X and Walls 3/1/2 for Y. Where the arms have distinct pieces, the
live offset L cut (`21`) selects each owning Wall; the per-source L/T/X/Y pieces and patch bands are
asserted geometrically by F9/F10 and N13, not by a live pick of every arm. There is no separate
piece to pick for the arms whose faces coincide at the exact station. The square-on Opening case is
now `31`: the measured width equals the authored 1.0 m.

## Stack overflow after Section

`StageSelectionLayer.svelte` built its selection ink by spreading rendered geometry into
`positions.push(...)`. Both spread sites predate SL3c: `git blame` puts them in `727a596011`
(2026-11-02) and `79ce57e08d` (2026-11-10); SL3c's first commit is 2026-11-28. A large enough
selection buffer therefore hits the engine's argument-count limit independently of Section.

The spread sites now use `appendNumbers()` from `stage-outline.ts`, and
`stage-outline.test.ts` appends 200,000 values and asserts the component source no longer contains
`positions.push(...`. The focused test file passes 17/17.

The original live path was retried at this head: a fresh 3D Wall draw after Section, a Wall draw in
Plan, and an armed Wall tool pressed on the sheet all completed without `RangeError` (the sheet press
was refused and wrote no history). The current head does not reproduce the reported overflow, so the
fix is a bounded hardening plus regression rather than a demonstrated Section-specific cure.

## Automated coverage vs. this pass

Already green at this re-review head: `section-reading.test.ts` (28), `section-n13.test.ts` (10),
`layout-section-representation.test.ts` (74), the mounted press-drag guard, the A-S1 rendered
fixture, `test:arch` (460), `check` and Biome. The `appendNumbers` regression is in
`stage-outline.test.ts` (17/17). The re-review's 16–27 evidence remains valid.

This browser pass now also covers floor and overhead Regions, flat/shed/gable forms, closed,
open-to-sky and open-sided Spaces, square-on Opening sill/head/width, Flip with a selected sloped
Region, exact standpoint restoration (0 px) and a fully rendered Visitor Preview. The exact-station
junction remains one deterministic owning Wall on coincident ink; offset cuts and the per-source
fixtures carry the per-arm ownership evidence. The dimension shots always quote the mark count, so
a collision-culled label is not mistaken for an absent measurement.
