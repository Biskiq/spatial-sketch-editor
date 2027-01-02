# Where each Studio tool's detail lives
Forest Atelier's Studio owns the detail; the master sheet owns the shell, the places and the feel. Paths are in the repo under `docs/design-system/studio/`, read at main ea045db. "Spec" is `interaction.md`.

| Tool | Owner | Sketch: simpler or different |
| --- | --- | --- |
| Bevel | Spec, "Composable geometry operations", Bevel. Controls: `ui.js`, `renderPartProperties`, Refinements. Shape: `geometry.js`, `band`. Model: `model.js`, `setBevel` | Atelier: amount for the Top edge and the Bottom edge, Round or Chamfer. Sketch: Amount only, on upright edges, which Atelier doesn't bevel. |
| Push/Pull | Spec, same section, and "Precision selection" table | Atelier joins, recesses and cuts through. Sketch only pulls. Sketch calls it Extrude: a disagreement, unsettled. |
| Draw | Spec, "Draw · one continuous experience" | Sketch moves outline points, draws nothing. |
| Inset | Spec, Draw section, "Inset / Offset" | Named only. |
| Turn | Spec, "Composable geometry operations", Turn | Named Revolve, only drawn. |
| Shell | Spec, same section, Shell | Named only. Atelier has wall, floor, open top or bottom. |
| Repeat, copies | Spec, "Parameters, expressions and dependencies", Repeat; `ui.js`, `hud` and Copies & Repeat | Four linked legs, no controls. |
| Parameters | Same spec section; `expressions.js` | An on/off ƒx. Atelier has expressions, drivers, Unbind. |
| Dimensions | `ui.js`, Dimensions; `model.js`, `applyPortInObject` | Read-only. Atelier resizes without stretching bevels, walls or openings. |
| Move, rotate, scale, snapping | Spec, "Unified keymap"; `docs/design-system/interaction.md` | Icons only. |
| Picking points, edges, faces | Spec, "Precision selection and local refinement" | Agrees. Atelier defaults to Auto; the sketch starts on Part. |
| Invalid edits | Spec, "Truthful limits, held attempts and Measure" | Disagrees: Atelier holds and explains the attempt; the sketch stops at the limit. Atelier should win. |
| Measure | Same spec section | Icon only. |

Not in Atelier's Studio: Union, Difference, Intersect between two parts; free mesh edits; a Finish library (it uses placeholder swatches; the production library owns that); Bevel Segments or a Shape curve. Its spec keeps tessellation out of the rail, and its rounding is a fixed quarter curve.
