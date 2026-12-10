# Object Studio · design authority

This directory holds the specialist design authority and executable specimen for **Object Studio** under the endorsed direction **Graduated Composable Construction** — built on Forest Atelier's unified visual language and shared spatial interaction system. It contains:

- an interactive WebGL2 specimen (`index.html`) sharing `../shared-spatial.js` with World/Experience (`../interaction.html`) and deterministic model-level checks (`?verify`);
- three operational guides:
  - [Interaction](./interaction.md): shared spatial parity, docked viewport header, keymap, the Draw family, composable operations, parametrics and truthful refusal/repair.
  - [Implementation](./implementation.md): reconciliation with landed Scene/Layout/Camera contracts, separating immediate UX work from geometry/domain extensions while respecting existing dependency licensing constraints.
  - [Handoff](./handoff.md): shared shell and visual system reconciliation with T1 World, T2 Surface & Light, T3 Experience and the art director.
- [Studies of future construction](./studies.html): eight future construction families expressed in the composable grammar (studies, not authorized implementation).

The executable specimen is the working Studio interaction reference submitted for owner acceptance. Production integration has its own approval:

- the [Forest Atelier foundation](../README.md) supplies the shared creative direction and visual language;
- domain contracts and code retain semantic authority;
- production implementation under `apps/` and `packages/` is not authorized.

```sh
python3 -m http.server 8861 --bind 127.0.0.1 --directory docs/design-system
```

Open <http://127.0.0.1:8861/studio/index.html> (`?verify` runs deterministic model-level invariant checks). Guided journeys are retired from the normal workspace and load only through the development entry `?learn=vase|panel|table|shelf|assembly`; they are not a qualification gate.

## The Studio instruments

1. **One Draw family.** `D` starts Draw, and `1 / 2 / 3` choose **Line / Curve**, **Rectangle** or **Circle**. Inset (`I`) is the boundary-derived Draw method: it previews and accepts an inner region on an eligible face instead of recessing it. Outline and 3D Path are no longer separate workflows — a planar drawing keeps its plane, and the same drawing lifts into a spatial curve only when the creator presses the axis that leaves the plane. `path3d` is retired as a method.
2. **One grid, no drawing sheets.** The Stage's grid is the spatial reference. It reorients to the view that owns it — Top/Bottom draw XZ, Front/Back draw XY, Left/Right draw YZ — and perspective keeps the ground. Compulsory localized drawing sheets, sheet placement ceremony and forced camera/Split View transitions on Draw are removed.
3. **Selection-first invocation.** With an eligible selection, `P / I / B / H` begin the adjustment immediately under the pointer; capture, Enter/finish and Reset remain in the shared contract. With nothing eligible, the same keys acquire a target directly.
4. **A seven-instrument rail.** Select, Move, Rotate, Scale, Draw, Push/Pull, Measure. Turn, Bevel, Shell, Repeat, bevel style and advanced references live in the `Add` menu groups (**Draw · Generate · Refine · Compose**), the contextual right-click menu and `⌘K` search.
5. **Three-endpoint navigator, synchronized captions.** X, Y and Z endpoints only; clicking aligns, clicking the aligned axis turns to the opposite. Caption, projection and navigator state are re-derived from the camera on every tween step, so an oblique view can no longer display a cardinal caption.
6. **Restrained feedback and honest cursors.** Hover is a champagne contour and tint; floating hint labels and generator pills are gone. Renaming is inline in Hierarchy, values edit in place, `Enter` accepts and `Esc` restores, and only genuinely editable chrome shows a text cursor.
7. **Learn retired from the workspace, Verify retained.** The incomplete journeys were weakening the specimen; tutorial fixtures stay behind `?learn=` for a future onboarding slice built on production instruments.

## Central idea · Graduated Composable Construction

Creative ambition should grow naturally without switching into incompatible silos or accumulating permanent UI chrome:

1. **Draw, constrain, construct.** Draw infers a useful plane from the view, the mat, the hovered face or an explicit `Shift+X/Y/Z` lock. `X / Y / Z` constrain the next segment inside that plane; pressing the axis that leaves the plane lifts the drawing into a spatial curve, deliberately. Closed planar regions become solids through Push/Pull; open and spatial curves remain construction geometry for future Sweep/Loft.
2. **Unified composable operations.** Drawings become solids through Push/Pull (`P`) or direction-agnostic Turn (`T`). Refinements — Inset (`I`), Shell (`H`) and Bevel (`B`) — compose in meaningful authored order (`part.ops[]`) across extruded and turned bodies. There is no `Vessel` silo and no separate Extrude instrument.
3. **Shared spatial fluency.** Object Studio reuses the canonical Forest Atelier spatial module (`../shared-spatial.js`) for `Q / G / R / S`, `X / Y / Z` and `Shift+X/Y/Z` axis/plane locks, `Adjust Last Operation`, `Shift+Tab` Snap and the XYZ navigator.
4. **Coherent hierarchy and reusable assemblies.** Multi-level selection, nested Groups (`⌘G` / `⇧⌘G`), drill-in scope, drag-and-drop pose-preserving reparenting, independent duplication (`⌘D`), explicit Linked Copies and the detached **My Objects** library.
5. **Progressive parametrics.** Edit dimensions directly. Open `ƒx` or type `=` to discover parameters, compose affine expressions, or create and bind a parameter from the current value. Values manages names, values and dependencies across the object.
6. **Quiet Stage, docked command architecture.** Application menu bar (Pine), workspace ribbon (Forest), docked 3-zone viewport header (Parchment), and a two-tab inspector (Hierarchy | Values) with contextual Properties. No floating contextual pill bars obscure the object.

## Core principles

Biskiq serves ordinary creation and technically ambitious modelling in one workspace. A learning curve is worthwhile when it unlocks creative control. Direct manipulation, clear entry points and transferable keyboard habits keep that depth accessible.

- **Live by default, accepted at natural completion, recoverable by Undo.** No modal Accept/Apply walls for ordinary modelling; every accepted change is one chronological Undo entry.
- **Selection first, acquisition second.** An unambiguous eligible selection starts the operation immediately; an empty selection falls back to direct acquisition on hover.
- **Direct acquisition without mode traps.** `P / I / B / H` acquire eligible faces, edges and bodies directly; `1 / 2 / 3 / 4` precision filters assist without forcing modes.
- **Transform, Resize and local refinement.** Body `S` scales the transform basis. Dimensions and whole-body face Resize preserve authored features. Precision selection gives `G`, `S` and Push/Pull local meaning on supported elements. See the [interaction mapping](./interaction.md#precision-selection-and-local-refinement).
- **Truthful limits and validated repairs.** Refusals are held locally with a localized amber locus, plain-language cause, and a numeric max or one-click fix **only** when `verifiedMaxParam` confirms it against the part validator.
- **Restrained craft.** Forest Atelier palette, architectural inline icons, tabular numerals, quiet-paper fields, and no decoration over geometry.

## Capability ledger

Legend: `●` **works in specimen** · `◐` **production extension required** · `○` **future study only**

| Capability | Status | Notes & owning authority |
| --- | --- | --- |
| Shared `Q/G/R/S`, `X/Y/Z`, `Shift+X/Y/Z`, Adjust Last Op, `Shift+Tab` Snap | ● | Reuses `../shared-spatial.js`; production shares one spatial controller across World, Studio, Experience. |
| Three-endpoint XYZ navigator with opposite-view toggle and synced caption | ● | `../shared-spatial.js` + `camBasis`; caption is derived from the camera, never from a stored label. |
| Docked 3-zone viewport header (zero floating context/bottom pills) | ● | Reconciled across `../interaction.html` and `studio/index.html`. |
| One adaptive grid, reoriented per cardinal view; no drawing sheets | ● | Grid frame is uploaded per view (`gridFrameForView`); perspective keeps the ground. |
| Draw family: Line/Curve, Rectangle, Circle + Inset/Offset | ● / ◐ | Works in specimen; Inset is a hosted offset drawing, production needs a boundary-region primitive. |
| Planar drawings, intentional spatial curves, on-curve smooth anchors + Bezier tangents | ● / ◐ | Works in specimen (`spatial` drawings); requires geometry-core spline extension. |
| Extrude, Join, Recess, Cut through, Inset region | ● / ◐ | Extrude & through-holes landed in Scene; arbitrary face features need geometry-core extension. |
| Direction-agnostic Turn + universal Shell + universal Bevel (Round/Chamfer) | ● / ◐ | Works on extruded and turned bodies in specimen; production needs geometry-core Shell/Bevel/revolve. |
| Ordered construction ops (`part.ops[]`) & inline lineage (no Recipe tab) | ● / ◐ | Preserves authored order without mandating a universal B-rep kernel. |
| Multi-level selection, nested Groups, drill-in, DnD reparent | ● / ◐ | Pose-preserving reparenting; requires Scene hierarchy extension. |
| Independent Duplicate vs explicit Linked Copy, My Objects library | ● / ◐ | Requires T1 World/Library reconciliation (`handoff.md`). |
| Persistent semantic selection and local refinement | ● / ◐ | Anchors, drawing segments, plain extrusion edges/faces, turned caps and opening rims. Production needs evaluator-provided element identity and eligibility. |
| Inline expressions and Values | ● / ◐ | `ƒx` / `=`, parameter discovery, create-and-bind, driver choice, rename and Unbind. Native Scene already supports affine bindings on admitted ports. Refinement bindings depend on native refinement operations. |
| Repeat count, spacing and span | ● / ◐ | Shared expression workflow. Count uses a count parameter. Native Span distribution and its port require extension. |
| Truthful geometric limits, localized amber locus & verified-only repairs | ● | Validated binary-search fixes; zero synthetic derived-anchor key leaks. |
| Continuous live `Measure` (`M`) with ΔX/ΔY/ΔZ + Values Copy | ● | Session-only measurement overlay. |
| General-purpose geometric Bevel/Chamfer, controlled Shell/hollow, generalized region refinement | ○ | Requested future capability; specimen evaluators are approximate and demonstrated only on representative cases. |
| Independent face removal, open-surface construction, Solidify/surface thickness | ○ | Not implemented; must not be constrained to solid-only or mesh-only authoring. |
| Generalized face/body operations across generator types, Sweep, Loft, Booleans | ○ | Documented in [Studies of future construction](./studies.html). |

## Verification & acceptance gates

The specimen is qualified by `?verify` (14 deterministic model-level invariant checks) plus targeted real-input browser checks. Current gates:

1. **Shared interaction parity:** `interaction.html` and `studio/index.html` share `../shared-spatial.js` and pass real-input `Q/G/R/S`, axis/plane locks, Adjust Last Operation, Snap, navigator alignment and opposite-view toggle, marquee, right-drag orbit and Undo/Redo.
2. **Draw & plane behaviour:** rectangle/line/circle creation, `Shift+X/Y/Z` locks, in-plane axis constraints, intentional lift into a spatial curve, near-edge-on guard and no forced camera or Split View change.
3. **Composability:** Inset preview (valid and invalid), accepted region selection, Push/Pull join/recess/through on that region, and re-invocation of the offset relationship.
4. **Refinement truthfulness:** Shell and Bevel live preview, verified maxima, refusal wording and localized held repair; excessive values never commit.
5. **Editing & chrome:** inline rename (`Enter` accept / `Esc` restore), in-place numeric editing, contextual right-click versus right-drag orbit, search coverage, and cursor semantics on non-editable labels.
6. **Precision and relationships:** exercise real Stage hover, persistent selection and preview on an anchor, edge, planar face and shelled rim. Check cancellation and Undo. Exercise discovery, shared drivers, rename, explicit driver choice and Unbind in Properties and Values, including refinement and Repeat fields.
7. **Learn stays outside qualification.** `?learn=` fixtures remain for a future onboarding slice; incomplete journeys are no longer claimed as qualified.
