# Object Studio · interaction specification

This document specifies how Object Studio responds to pointer, keyboard, and viewport controls under **Graduated Composable Construction**. It inherits the shared Forest Atelier spatial language ([../interaction.md](../interaction.md)) and shares its spatial math, modal transform engine, and XYZ astrolabe compass via [`../shared-spatial.js`](../shared-spatial.js).

## Shell organization & docked Viewport Header

Studio uses a disciplined four-band shell reconciled with World and Experience — eliminating floating contextual pill bars that obscure the object:

1. **Application Menu Bar (Pine):** `File · Edit · Add · Select · View · Window · Help`, plus right-aligned Save state, Undo/Redo buttons (`⌘Z` / `⇧⌘Z`), and Save (`⌘S`).
2. **Workspace Ribbon (Forest):** Project title, `World | Studio | Experience` workspace tabs, clickable Group Scope breadcrumb, and `Find command (⌘K)`.
3. **Docked 3-Zone Viewport Header (Parchment, directly above Stage):**
   - **Left zone (Context & Active Tool):**
     - At rest: compact `Select: Auto ▾` precision filter (`Auto / Points 1 / Edges 2 / Faces 3 / Bodies 4`) + contextual actions for the current selection (`2D · Shell · Bevel · Duplicate · Repeat` for a part; `Open group · Ungroup · Save to My Objects` for a group; `Group ⌘G · Delete` for multi-selection; `Push/Pull · Turn · 2D` for a drawing).
     - During `Draw`: docked shape selector (`Outline | Rect | Circle | 3D Path`), plane locks (`XZ | XY | YZ`), plane offset, `Finish`, and `Done` — zero floating flyouts or sheet cards over the canvas.
     - During `Turn`: point count, `Finish Turn`, and `Cancel`.
   - **Center zone (Shared Spatial Controls):** `Orientation (Global ▾ / Local)` · `Pivot (Origin ▾ / Center / Active)` · `Snap (⇧Tab)`. Identical position and grammar across World and Studio.
   - **Right zone (Viewport Display):** `3D | Split | 2D` (`V` / `⇧V`), `Peek (C)`, and `Overlays` popover (Grid, References, Dimensions, Relations, All Construction, Workshop / Daylight).
4. **Stage Canvas (Unobstructed):** Holds only the quiet top-left title/view caption, top-right **Brass-and-Vellum Astrolabe XYZ Navigator + unified Navigation Capsule**, and transient operation feedback while actively invoked (`Move/Rotate/Scale` HUD, `Adjust Last Operation`, `Repeat` HUD, localized Held Refusal card, and live cursor readout).

## Unified keymap (conflict-free across World & Studio)

| Keys | Action | Notes |
| --- | --- | --- |
| `Q` | Select | Safe return from any tool; left-drag empty Stage = marquee box select. |
| `G` / `R` / `S` | Move / Rotate / Scale | Modal transform when selection exists (or activates pointer tool with 3D handles). |
| `X` / `Y` / `Z` | Axis lock | During G/R/S: cycles Active Frame → Alternate Frame → Free; during 3D Path: locks segment axis. |
| `Shift+X/Y/Z` | Plane lock | During G/R/S (Move/Scale): locks plane excluding that axis; during Draw: locks cardinal/standing plane (`Shift+Z` = Standing XY, `Shift+X` = Standing YZ, `Shift+Y` = Ground XZ). |
| `D` | Draw | Sub-shapes: `1` Outline, `2` Rectangle, `3` Circle, `4` 3D Spatial Path. |
| `P` / `I` / `T` | Push/Pull · Inset · Turn | Direct face/region acquisition; Turn never forces Split View. |
| `B` / `H` / `M` | Bevel · Shell · Measure | Bevel & Shell work universally on extruded and turned bodies. |
| `V` / `Shift+V` | Split / Max 2D Drawing View | Zero collision with `G` (Move). |
| `C` / `Shift+C` | Hold Construction Peek | Scoped (`C`) or whole object (`Shift+C`); temporary, writes nothing. |
| `1` / `2` / `3` / `4` | Optional precision filter | Outside Draw: toggles Anchor / Edge / Face / Body filter (press again for Auto). |
| `Shift+Tab` | Toggle Snap | Persistent snap toggle; hold `Ctrl` during drag to invert temporarily. |
| `F` / `Num .` · `Home` | Frame Selected · Frame All | Uses single Camera authority. |
| `Num 5` · `Num 1/3/7/9` | Ortho/Persp · Aligned Views | Matches `../interaction.md` verbatim. |
| `⌘A` · `⌘G` / `⇧⌘G` | Select All · Group / Ungroup | Scoped to active Group or Object root. |
| `⌘D` · `⌘Z` / `⇧⌘Z` · `⌘S` · `⌘K` | Duplicate · Undo/Redo · Save · Find | `⌘D` creates an independent duplicate; Linked Copy is explicit. |

## Navigation & empty-Stage marquee

- **Empty-Stage left-drag** performs **marquee box selection** (never trapped as orbit).
- **Reliable navigation alternatives (mouse & trackpad):** Right-drag or Middle-drag or `Alt+Left-drag` orbits; `Shift+Right/Middle-drag` or `Shift+wheel` pans; wheel zooms; dedicated `Orbit` & `Pan` rail tools and the **Astrolabe XYZ Navigator** + **Navigation Capsule** provide full click/touch/trackpad parity without requiring a middle mouse button.

## Drawing, references & 2D Drawing View

- **Immediate hover plane preview:** Entering `Draw` (`D`) projects a dashed preview drawing grid on hover *before* click 1 (mat, host face, or Reference Plane).
- **Hands-free exact drawing:** Click corner 1, move pointer to establish direction, type `320, 220` (or `Ø` for circle) without holding the mouse button, and press `Enter`. Drag-release works equally smoothly.
- **Normalized base-center origins:** New drawings normalize their local origin to their geometric base center (`pos` holds world center, local anchors center around `[0, 0]`), eliminating detached `[0, 0, 0]` origins.
- **Standing drawings & 3D paths:** Lock `Standing XY` (`Shift+Z`) or `Standing YZ` (`Shift+X`) anywhere — no coupling to Turn. Standing extrusions stand upright along their plane normal. `3D Path` (`D → 4`) plots points in 3D space with `X/Y/Z` axis locks.
- **On-curve smooth points & optional cubic Bezier tangent handles:** Smooth points always lie ON the curve. In 2D Drawing View (`V`), clicking an anchor reveals draggable violet tangent handles (`Alt` breaks handle symmetry); double-clicking an edge inserts an anchor; double-clicking an anchor toggles smooth/corner.

## Composable geometry operations

- **Direct acquisition:** `Push/Pull` (`P`), `Inset` (`I`), `Bevel` (`B`), and `Shell` (`H`) highlight and acquire eligible faces, rims, and drawings directly on hover/drag. Hosted drawings sketched on a face receive raycast priority over the coplanar host face.
- **Universal Shell & Bevel (Vessel silo retired):** Both `Shell` (wall, floor, open top/bottom) and `Bevel` (round/chamfer, top/bottom) operate uniformly on extruded AND turned bodies and compose in authored order (`part.ops[]`), visible as inline lineage pills in Properties and expandable rows in Hierarchy.
- **Smart safe defaults:** Adding Bevel to an already-shelled or thin body initializes a valid default radius (`<= 0.35 × wall` and `<= 0.25 × height`) instead of immediately refusing.
- **Resize vs Scale:** Editing `Width ↔`, `Depth ↔`, `Height ↔`, or `Diameter ↔` (or dragging a face-stretch handle) performs region-preserving resizing while keeping unit transform scale. Pressing `S` scales the transform basis (`scale[x,y,z]`) uniformly, by axis, or by plane.

## Parametrics, Repeat & explicit driver selection

- **Values-first:** Dimensions start as quiet right-aligned numbers on warm ivory. Hovering a row reveals a quiet `Name` action to promote it into a named driver in the `Values` tab.
- **Multi-term affine formulas:** Any numeric field accepts `=` expressions such as `= Width - 2 * Wall` or `= Height / 2 + 15mm`. Full formulas render cleanly beneath bound fields so narrow panels never clip them.
- **Explicit multi-driver disambiguation:** Directly editing a port driven by a single parameter solves backward cleanly through that driver. Editing a port driven by *multiple* parameters opens an inline **Which value should adjust?** chooser card in Properties so the user picks the intended driver explicitly rather than guessing.
- **Repeat (`Spacing` | `Span`):** `Spacing` holds step distance between members; `Span` distributes `count` members evenly across total length from first to last (reserving `Fit` for future face-to-face fitted construction).

## Truthful limits, held attempts & live Measure

- **Local held attempts:** An invalid edit never blocks the workspace or silently clamps geometry. The accepted body stays intact, a localized pulsing amber locus marks the exact geometric failure (`issue.at`), Properties highlights *only* the attempted field in amber alongside `Held attempt · kept <value>`, and a non-overlapping refusal notice explains the domain cause.
- **Verified repairs only:** A one-click fix button (e.g. `Use max wall (38 mm)`) appears **only** when `verifiedMaxParam` confirms that the proposed value passes full part validation alongside all existing ops (including active bevels/openings). Zero synthetic derived-anchor keys (`i0`, etc.) ever appear.
- **Continuous Measure (`M`):** Hovering snaps to corners, face centers, origin, and grid; click 1 starts a live rubber-band measurement showing total distance plus `ΔX / ΔY / ΔZ` projection legs; click 2 pins it to the Stage and `Values` tab with one-click `Copy`.
