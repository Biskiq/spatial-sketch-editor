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
| `26-door-window.png` | One 12 m Wall with a 1 m door and a 1.5 m window; cut parallel to and inside the Wall. | The whole elevation is poché with the door void full height and the window void between its sill and head. The cut-width mark reads `0.25 m`; this was a parallel cut, not the square-on case, so it does not establish the thickness equality in `§G.1` — that remains the 0.2 m square-on result in `04`/`15`. |
| `27-gable-arch.png` | Gable-topped Wall with a rounded (arched) Opening; cut parallel to the Wall. | The top polyline has the apex vertex, and the opening head follows the arch. |

The exact-junction shots are honest about the live pick surface: the display fill is closed in every
case, but at a shared cut station some wall faces coincide. The Section pick returns one owning Wall
for that shared ink. An offset cut (`21`) proves the per-source ownership where the pieces are
distinct. The per-source L/T/X/Y pieces and patch bands are also covered by the SL3b fixtures (F9,
F10) and N13, which is where their geometry contract is asserted.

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

Already green on this branch: `section-n13.test.ts` (8), `section-reading.test.ts` (19), the mounted
press-drag guard, the A-S1 rendered fixture, `test:fast` (6,618), `test:heavy` (99), `test:arch`
(460), `test:tooling` (105), `lint:ci`, `check` and build. The `appendNumbers` regression is in
`stage-outline.test.ts` (17/17).

This browser pass exercised the geometry cases above, but did not click through floor Regions, flat,
shed or gable overheads, closed/open-to-sky Spaces, an open-side dashed mark, or a Section round trip
after Flip. Those remain covered by the unit, N13 and rendered-fixture suites, not by these shots.
The door/window run used a parallel cut, so only the square-on 0.2 m width from the earlier desktop
and iPad passes supports the thickness equality. Preview was entered with a captured View; its
visitor canvas was not yet rendered when the shot was taken.
