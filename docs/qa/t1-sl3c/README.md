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

The run's checks were 22/22: drawn affordances, extent, canonical pick, Card height edit, Undo and
Redo, the Measure drag refusal with no history, Plan/3D, Put back, reload, and Preview all passed.

## iPad width with a coarse pointer

| Shot | Flow |
| --- | --- |
| `13-ipad-plan.png` | The Plan before the cut at 1024 × 1366. |
| `14-ipad-section.png` | A 9 m cut mounted as a Section with a 9 m extent. The **Section** control measures 64 × 44 CSS px. |
| `15-ipad-coarse-pick.png` | A touch 20 CSS px off the left cut bar selects Wall 4 and marks 0.2 m thickness and 3 m height — inside the coarse 44 px stroke tolerance. |

## Automated coverage vs. this pass

Already green on this branch: `section-n13.test.ts` (8), `section-reading.test.ts` (19),
the mounted press-drag guard, A-S1 rendered fixture, `test:fast` (6,618), `test:heavy` (99),
`test:arch` (460), `test:tooling` (105), `lint:ci`, `check` and build.

This browser pass did **not** click through every §G geometry case: the oblique L/T/X/Y mitres,
curved Walls, gable/arch tops, Regions/overheads, and the selected-but-excluded / Reveal pairs
are covered by the unit and N13 fixtures above, not by these screenshots. The starter room also
has no door or window, so the door/window poché, sill and head marks were not exercised live.
Preview was entered with a captured View; its visitor canvas was not yet rendered when the shot
was taken.

## Known limitation observed in exploratory use

Drawing a Wall in 3D at an arbitrary point after a Section produced
`RangeError: Maximum call stack size exceeded` in `StageSelectionLayer.svelte`. The same Wall draw
in Plan was clean. This pass did not establish whether the 3D stack overflow is Section-specific;
it is outside the Section acceptance set and is called out for review rather than treated as a pass.
