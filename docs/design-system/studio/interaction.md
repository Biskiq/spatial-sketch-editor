# Object Studio · interaction specification

This document specifies how Object Studio responds to pointer, keyboard and viewport controls under **Graduated Composable Construction**. It inherits the shared Forest Atelier spatial language ([../interaction.md](../interaction.md)) and shares its spatial math, modal transform engine and XYZ navigator via [`../shared-spatial.js`](../shared-spatial.js).

## Shell organization & docked Viewport Header

Studio uses a disciplined four-band shell reconciled with World and Experience — eliminating floating contextual pill bars that obscure the object:

1. **Application Menu Bar (Pine):** `File · Edit · Add · Select · View · Window · Help`, plus right-aligned Save state, Undo/Redo (`⌘Z` / `⇧⌘Z`) and Save (`⌘S`). `Add` is grouped into **Draw · Generate · Refine · Compose**, and holds the specialized instruments that no longer need a permanent rail slot.
2. **Workspace Ribbon (Forest):** Project title, `World | Studio | Experience` workspace tabs, clickable Group Scope breadcrumb and `Find command (⌘K)`.
3. **Docked 3-Zone Viewport Header (Parchment, directly above the Stage):**
   - **Left zone (Context & active tool):** at rest, the compact `Select: Auto ▾` precision filter plus contextual actions for the current selection (`2D · Push/Pull · Inset · Shell · Bevel · Duplicate` for a planar part, `2D · Shell · Bevel · Duplicate` for a turned body, group commands for a group, `Push/Pull · Adjust offset · Turn · 2D` for a drawing). During Draw: the method selector (`Line / Curve | Rect | Circle`), plane locks (`XZ | XY | YZ`), the active plane name, the in-plane axis and `Finish` / `Done`. During Turn: point count, `Finish Turn` and `Cancel`.
   - **Center zone (shared spatial controls):** `Orientation (Global ▾ / Local)` · `Pivot (Origin ▾ / Center / Active)` · `Snap (⇧Tab)`. Identical position and grammar across World and Studio.
   - **Right zone (viewport display):** `3D | Split | 2D` (`V` / `⇧V`), `Peek (C)` and the `Overlays` popover (grid, references, dimensions, relations, construction marks, Workshop/Daylight light).
4. **Stage canvas (unobstructed):** only the quiet top-left title/view caption, the top-right three-endpoint XYZ navigator with the navigation capsule, and transient operation feedback while an operation is active (transform HUD, live cursor readout, held-refusal card, Repeat HUD).

## Permanent rail

`Q Select · G Move · R Rotate · S Scale · D Draw · P Push/Pull · M Measure`

Turn (`T`), Bevel (`B`), Shell (`H`), Repeat, bevel style, linking, grouping and advanced reference planes/axes are reached through the `Add` menu groups, the contextual right-click menu and `⌘K` search. Presets and library captures stay in the Inspector. Nothing important is reachable only by right-click.

## Unified keymap

| Keys | Action | Notes |
| --- | --- | --- |
| `Q` | Select | Safe return from any tool; left-drag empty Stage = marquee box select. |
| `G` / `R` / `S` | Move / Rotate / Scale | Modal transform when a selection exists; otherwise activates the pointer tool with handles. |
| `X` / `Y` / `Z` | Axis lock / segment constraint | During G/R/S: cycles Active Frame → Alternate Frame → Free. During Draw: constrains the next segment along that axis **inside** the current plane. |
| `Shift+X/Y/Z` | Plane lock | During Draw: `Shift+Z` locks XY, `Shift+X` locks YZ, `Shift+Y` locks XZ. During G/R/S (Move/Scale): locks the plane excluding that axis. |
| `D` | Draw | `1` Line / Curve, `2` Rectangle, `3` Circle. `I` is the Inset method of the same family. |
| `P` / `I` / `B` / `H` | Push/Pull · Inset · Bevel · Shell | Selection-first: an eligible selection starts the adjustment immediately under the pointer. |
| `T` | Turn | Axis-first silhouette construction; never forces Split View or a drawing sheet. |
| `M` | Measure | Click 1 starts live distance with ΔX/ΔY/ΔZ; click 2 pins it. |
| `V` / `Shift+V` | Split / Max 2D Drawing View | Zero collision with `G` (Move). |
| `C` / `Shift+C` | Hold Construction Peek | Scoped (`C`) or whole object (`Shift+C`); temporary, writes nothing. |
| `1` / `2` / `3` / `4` | Precision filter | Outside Draw and Turn: toggles Anchor / Edge / Face / Body filter (press again for Auto). |
| `Shift+Tab` | Toggle Snap | Hold `Ctrl` during a drag to invert temporarily. |
| `Enter` | Finish | Completes a Line/Curve as an open curve, a spatial curve, or the Turn silhouette. |
| `Esc` | Cancel | Unwinds the innermost state: active drag, draft points, draft, measurement, selection. It **never** commits a partially constructed object. |
| `F` / `Home` · `Num 5` · `Num 1/3/7/9` | Frame · Ortho/Persp · Aligned views | Routes through the single Camera authority. |
| `⌘A` · `⌘G` / `⇧⌘G` | Select all · Group / Ungroup | Scoped to the active Group or Object root. |
| `⌘D` · `⌘Z` / `⇧⌘Z` · `⌘S` · `⌘K` | Duplicate · Undo/Redo · Save · Find | `⌘D` is an independent duplicate; Linked Copy is explicit. |

## Navigation

- **Empty-Stage left-drag** performs marquee box selection (never trapped as orbit).
- **Orbit / pan:** right-drag, middle-drag or `Alt`+left-drag orbits; `Shift`+right/middle-drag or `Shift`+wheel pans; wheel zooms. The navigation capsule provides click/trackpad parity.
- **Right-click:** a right press that does not move opens the contextual command menu for the item under the pointer; a right **drag** still orbits. A drag never opens the menu.
- **XYZ navigator:** three visible endpoints. Clicking X, Y or Z aligns the camera to that cardinal view; clicking the aligned axis again turns to the opposite view. Hovering shows the exact target (`X axis · Align Right`). Navigation state, projection and the view caption are re-derived from the camera on every animation step, so the caption cannot disagree with the view.
- **Viewport:** one adaptive grid communicates the spatial reference and scale. It reorients to the cardinal view that owns it — Top/Bottom XZ, Front/Back XY, Left/Right YZ — and perspective keeps the ground. Near edge-on planes refuse unstable projection and keep the last stable reference instead of jumping to enormous distances.

## Draw · one continuous experience

- **Draw, constrain, construct.** `D` begins Draw; hovering shows the inferred plane (mat, host face or locked plane). No sheet is placed, no camera moves, no Split View opens.
- **Methods:** `1` Line / Curve (open curves and closed outlines), `2` Rectangle, `3` Circle, `I` Inset / Offset. All are the same instrument; the method only changes what the first two points mean.
- **Planarity is a constraint, not a workflow.** While the drawing stays in its plane, `X / Y / Z` constrain the next segment. Pressing the axis that **leaves** the plane deliberately lifts the existing points into a spatial curve, then locks subsequent segments to the chosen axis; `Enter` finishes it. The creator is told exactly what happened, and closed planar regions that never left their plane stay closed for Push/Pull.
- **Constraint changes never wipe points.** `Shift+X/Y/Z` plane locks rebase the existing points onto the new plane when they lie on it and keep them; they refuse an incompatible change with a reason instead of resetting. A drawing that has already lifted off its plane is left untouched. Empty space infers the plane from the cardinal view (Top/Bottom XZ, Front/Back XY, Left/Right YZ), so the drawn plane always agrees with the grid shown; perspective keeps the ground. Near edge-on planes keep the last stable reference instead of jumping to an unstable projection.
- **Exact input:** click point 1, move to establish direction, type `320, 220` (or a diameter for circles) and press `Enter`. Drag-release works equally well.
- **Inset / Offset:** with an eligible face selected (or acquired on hover), `I` starts a bidirectional offset drag with a live inner-boundary preview and the amount in the readout. The preview boundary tracks the pointer continuously in both directions without a held button; invalid offsets keep showing the prospective boundary in an amber dashed state with the reason in the readout instead of disappearing. Accepting leaves a selectable **Inset region** drawing whose offset remains editable; it is not automatically recessed. `P` on that region then joins, recesses or cuts through with exactly the same vocabulary as a drawn region. The preview clears on accept, cancel and tool switch. Inset is supported on the top face of an extruded body only; an unsupported acquired face is reported instead of silently substituting the top face.
- **On-curve smooth points and Bezier tangents:** smooth points lie on the curve; in 2D Drawing View (`V`), clicking an anchor reveals violet tangent handles (`Alt` breaks symmetry), double-clicking an edge inserts an anchor and double-clicking an anchor toggles smooth/corner.
- **Normalized origins:** new drawings normalise their local origin to the geometric base centre, so no drawing is detached at an arbitrary world origin.

## Composable geometry operations

- **Selection-first, then acquisition:** with an eligible selection, `P / I / B / H` begin adjusting immediately — no second click on the same geometry. With nothing eligible they acquire the target under the pointer.
- **Push/Pull (`P`):** the single creator-facing instrument for extrusion, adding material, recesses, through-openings and adjusting existing extents. Dragging outward joins or pulls, dragging inward recesses; passing the far face cuts through. The readout names the outcome and depth, and the amount accepts typed input.
- **Turn (`T`):** place the centre line on the mat or an axis, then plot the silhouette bottom-up or top-down with sharp clicks and smooth drags. Reference placement and silhouette points are separate gestures, so placing the reference cannot commit a point. `Finish Turn` (or `Enter`) builds the body; nothing forces a Split View.
- **Shell (`H`):** acquires the body, names the opening face (`opening the top`), drags the wall 1:1 along the opening normal and previews the hollow result. The acquired face becomes the opening (top or bottom on an extruded body; turned bodies open their top rim); an unsupported face is reported instead of silently substituting the top face. Only eligible faces highlight during acquisition. Wall and floor remain editable afterwards, and the opening can be switched between top and bottom. Conflicts are stated in plain words with a localized amber locus and, when verified, a maximum wall.
- **Bevel (`B`):** acquires a top or bottom rim, drags the geometric amount and previews it. `Round` and `Chamfer` stay contextual in Properties alongside the numeric amount; tessellation and evaluator settings never enter the rail.

## Inspector · hierarchy and values

- **Hierarchy:** Parts & Groups, Drawings, References, Measurements and My Objects. Double-click a name to rename in place; `Enter` accepts, `Esc` restores the previous name. The row's pointer affordance and *Double-click to rename* title appear only where renaming is genuinely available.
- **Properties:** values edit where they rest — no Apply/Cancel cards, no white overlay boxes, no layout jump. `Enter` accepts, `Esc` restores. Construction lineage is shown as inline pills; expanding a part in Hierarchy reveals its ordered construction steps.
- **Read-only labels are not editable:** section headings, lineage pills and status text use the default cursor. Only real fields and triggers show a text or pointer cursor.

## Precision selection and local refinement

Auto is the default. Use the viewport filter or `1 / 2 / 3 / 4` for Points / Anchors, Edges / Rims, Faces and Bodies / Groups. A precision click keeps one semantic element selected after the pointer leaves. Group scope still governs picking. Double-click a group to drill in. Pick in Auto or Bodies / Groups, or use Select body in Properties when you want the whole subject. Multi-selection and marquee work on entities.

Element identity follows the owner and its construction keys. An authored segment remains one segment through remeshing. A turned lip is one rim, and an extruded cap is one face with its holes. Rendering samples, internal triangulation and generated seams carry no selection identity. Unsupported surfaces produce no precision affordance. A compact point, contour or quiet face tint identifies selection. A lighter mark reports hover. The selected mark follows evaluated geometry during preview, while the readout shows the proposed edit.

| Selection | Working action |
| --- | --- |
| Planar anchor or segment, including an extrusion’s profile edge | `G` moves the anchor or both segment endpoints in the drawing plane. The extrusion and connected profile update together. |
| Spatial drawing point or segment | `G` moves the source points in the current view plane. |
| Closed drawing region | Push/Pull extrudes the region or edits a hosted region through join, recess or cut-through. |
| Plain extrusion top or straight side face | Push/Pull edits extent at the top or offsets the side by moving its two source endpoints. |
| Plain extrusion bottom face | Shell can open this face. Independent movement of the bottom requires further support. |
| Open turned rim, or solid turned upper rim/cap | `S` changes the radius at the upper silhouette endpoint. On a shelled vessel the readout gives the nominal inner diameter. Wall, floor, lower silhouette and part transform retain their authored values. An open centre has no selectable cap. |
| Whole body or group | Shared `G / R / S` with axis and plane constraints. Feature-preserving dimensions and the whole-body Resize handle remain available. |

Move the pointer to preview. Click or press Enter to accept. Type a length for the rim, extrusion extent or side offset. Escape cancels, and Undo reverses the accepted source edit. Properties shows operations for the selected element and unsupported commands explain the limitation. Refined extrusion boundaries, generalized surface edits and local rotation require additional production geometry support.

## Parameters, expressions and dependencies

- **Properties and Repeat:** the ordinary numeric field shows its evaluated value and accepts direct edits. The adjacent `ƒx` is muted for independent values and fern-accented for driven values. Click it or type `=` in the number field to open the same editor. Properties wraps long expression lines.
- **Discover and compose:** the editor lists compatible parameters and current values. Type a prefix at the current operand, use arrow keys and Enter to insert a suggestion, or click one. Apply or press Enter with no active suggestion to accept. Escape dismisses the editor. Length expressions admit affine sums, coefficients, division by a number and length offsets. Repeat Count binds to a count parameter. Invalid expressions report their cause inline.
- **Create and bind:** New parameter asks for an explicit name and uses the evaluated value. Creation and binding accept together in one Undo entry.
- **Adjust, edit and Unbind:** changing a driven number solves its driver. Multiple drivers require explicit choice. Editing the expression changes the relationship. Unbind retains the evaluated value, parameter and other dependencies. Undo restores the binding.
- **Values:** create independent parameters, edit names and values, inspect usage counts and named targets, and Unbind a specific expression. Renaming preserves parameter identity. Session Measurements and copyable readings remain in their own section.
- **Repeat:** Spacing holds step distance. Span holds total distribution length. Count is an integer. Unbind a driven spacing or span before switching away from its distribution mode.

## Truthful limits, held attempts and Measure

- **Local held attempts:** an invalid edit never blocks the workspace or silently clamps geometry. The accepted body stays intact, a pulsing amber locus marks the failure, only the attempted field is highlighted, and the notice states the domain cause in plain language.
- **Verified repairs only:** a one-click fix (for example `Use max wall (89.5 mm)`) appears only when `verifiedMaxParam` confirms the value passes full part validation. Otherwise the creator is told what to change.
- **Measure (`M`):** hover snaps to corners, face centres, origin and grid; click 1 starts a live rubber-band measurement with ΔX/ΔY/ΔZ legs; click 2 pins it to the Stage and Values tab with `Copy`.

## Learn

Learn is not part of the normal workspace. The incomplete journeys were removed from the creator-facing menus; tutorial fixtures stay reachable only through `?learn=vase|panel|table|shelf|assembly` for a future onboarding slice built on production instruments. `?verify` remains the model-level qualification surface.
