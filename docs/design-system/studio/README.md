# Object Studio · design authority

This directory holds the specialist design authority and executable specimen for **Object Studio** under the endorsed direction **Graduated Composable Construction** — built on Forest Atelier's unified visual language and shared spatial interaction system. It contains:

- an interactive WebGL2 specimen (`index.html`) sharing `../shared-spatial.js` with World/Experience (`../interaction.html`), retaining 5 working guided journeys (`Learn`) and deterministic model-level checks (`?verify`);
- three operational guides:
  - [Interaction](./interaction.md): shared spatial parity, docked viewport header, keymap, composable operations, parametrics and truthful refusal/repair.
  - [Implementation](./implementation.md): reconciliation with landed Scene/Layout/Camera contracts, separating immediate UX work from geometry/domain extensions while respecting existing dependency licensing constraints.
  - [Handoff](./handoff.md): shared shell and visual system reconciliation with T1 World, T2 Surface & Light, T3 Experience and the art director.
- [Studies of future construction](./studies.html): eight future construction families expressed in the composable grammar (studies, not authorized implementation).

Until owner approval for production integration:

- the [Forest Atelier foundation](../README.md) and this Studio authority remain proposed specifications;
- domain contracts and code retain semantic authority;
- production implementation under `apps/` and `packages/` is not authorized.

```sh
python3 -m http.server 8861 --bind 127.0.0.1 --directory docs/design-system
```

Open <http://127.0.0.1:8861/studio/index.html> (`?verify` runs deterministic model-level invariant checks; `?learn=vase|panel|table|shelf|assembly` opens a guided journey).

## Central idea · Graduated Composable Construction

Creative ambition should grow naturally without switching into incompatible silos or accumulating permanent UI chrome:

1. **Independent references and drawings.** Draw on inferred ground/face planes, locked standing planes (`Shift+X/Y/Z`), explicit Reference Planes/Axes, or 3D spatial paths (`D → 4`) — without compulsory camera or Split View transitions.
2. **Unified composable operations.** Drawings become solids through Push/Pull (`P`) or direction-agnostic Turn (`T`). Refinements — face Inset (`I`), universal Shell (`H`), and universal Bevel (`B`) — compose in meaningful authored order (`part.ops[]`) across both extruded and turned bodies. The separate `Vessel` silo is retired.
3. **Shared spatial fluency.** Object Studio reuses the canonical Forest Atelier spatial interaction module (`../shared-spatial.js`) for `Q / G / R / S`, `X / Y / Z` and `Shift+X/Y/Z` axis/plane locks, `Adjust Last Operation`, `Shift+Tab` Snap, and the Brass-and-Vellum Astrolabe XYZ Navigator.
4. **Coherent hierarchy and reusable assemblies.** Multi-level selection (`Q` + empty-Stage marquee), nested Groups (`⌘G` / `⇧⌘G`), drill-in scope, drag-and-drop pose-preserving reparenting, independent ordinary duplication (`⌘D`), explicit Linked Copies, and detached **My Objects** library save/insert.
5. **Values-first parametrics that scale.** Ordinary editable dimensions (`Width ↔`, `Depth ↔`, `Height ↔`, `Diameter ↔` — distinct from geometric Scale `S`) graduate smoothly into named drivers, multi-term affine expressions (`= Width - 2 * Wall`), explicit multi-driver selection when driven manipulation is ambiguous, and `Span` / `Spacing` Repeats.
6. **Quiet Stage, docked command architecture.** Eliminate floating contextual pill bars that obscure the object. Command surfaces divide cleanly across four structural zones reconciled with World and Experience:
   - **Application Menu Bar (Pine):** `File · Edit · Add · Select · View · Window · Help` + right-aligned Save state, Undo/Redo icons, and Save (`⌘S`).
   - **Workspace Ribbon (Forest):** Project identity, `World | Studio | Experience` workspace tabs, Scope breadcrumb, and `Find command (⌘K)`.
   - **Docked 3-Zone Viewport Header (Parchment):** Left = active Draw/Turn controls OR compact `Select: Auto ▾` precision filter + contextual selection actions; Center = shared `Orientation | Pivot | Snap`; Right = `3D | Split | 2D`, `Peek (C)`, and `Overlays` popover.
   - **Inspector (Ivory):** Two tabs (`Hierarchy | Values`) — the permanent `Recipe` tab is retired in favor of inline Hierarchy disclosure, inline clickable/removable construction pills in Properties, and scoped `C` Peek.

## Core principles

- **Live by default, accepted at natural completion, recoverable by Undo.** No modal Accept/Apply walls for ordinary modelling; every accepted change is one chronological Undo entry shared across Studio and World.
- **Direct acquisition without mandatory mode traps.** `P / I / B / H` acquire eligible faces, edges, and bodies directly on hover/drag; `1 / 2 / 3 / 4` precision selection filters assist precision without forcing mode switches.
- **Resize versus Scale.** Editable `Width / Depth / Height` fields and face-stretch handles perform region-preserving resizing (keeping walls, openings, and bevels their authored thickness); `S` performs uniform, axis, or plane geometric scaling.
- **Truthful limits and validated repairs.** Geometric refusals are held locally on the affected part with a localized amber locus and plain-language domain cause. The UI offers a numeric max or one-click fix **only** when genuinely verified against the part validator (`verifiedMaxParam`); otherwise it guides manual recovery honestly. Zero synthetic derived-anchor errors ever surface.
- **Visual craft as an acceptance standard.** Refined Forest Atelier visual language: Brass-and-Vellum Astrolabe XYZ Navigator + unified frosted Navigation Capsule, architectural inline SVG iconography, anti-aliased typography with tabular figures, and quiet-paper rest-vs-edit Properties fields (`../panels.md`).

## Capability ledger

Legend: `●` **works in specimen** · `◐` **production extension required** · `○` **future study only**

| Capability | Status | Notes & owning authority |
| --- | --- | --- |
| Shared `Q/G/R/S`, `X/Y/Z`, `Shift+X/Y/Z`, Adjust Last Op, `Shift+Tab` Snap | ● | Reuses `../shared-spatial.js`; production shares one spatial controller across World, Studio, Experience. |
| Brass-and-Vellum Astrolabe XYZ Navigator & Navigation Capsule | ● | Reconciled in `../shared-spatial.js`, `../interaction.css`, and `studio.css`. |
| Docked 3-Zone Viewport Header (zero floating context/bottom pills) | ● | Reconciled across `../interaction.html` (World) and `studio/index.html` (Studio). |
| Empty-Stage marquee select + Right/Middle/Alt-drag/Orbit/Pan nav | ● | Reliable mouse and trackpad alternatives; no middle-button-only trap. |
| Immediate hover drawing-plane preview & `Shift+X/Y/Z` standing planes | ● | Standing XY/YZ extrude upright along plane normal; independent of Turn. |
| Independent Reference Planes & Axes + 3D spatial paths (`D → 4`) | ● / ◐ | Works in specimen (`refs[]`, `spatial` drawings); requires Scene unit extension for persistence (`docs/reference/scene.md`). |
| On-curve smooth anchors + optional cubic Bezier tangent handles (`V` 2D View) | ● / ◐ | Works in specimen (symmetric + `Alt`-broken tangents); requires geometry-core spline extension. |
| Extrude, Join, Recess, Cut through, Face Inset | ● / ◐ | Extrude & through-holes landed in Scene; Face Inset & arbitrary face features need geometry-core extension. |
| Direction-agnostic Turn + Universal Shell (`H`) + Universal Bevel (`B`) | ● / ◐ | Both work on extruded AND turned bodies in specimen (Vessel silo retired); production needs geometry-core Shell/Bevel & revolve extensions. |
| Ordered construction ops (`part.ops[]`) & inline lineage (no Recipe tab) | ● / ◐ | Works in specimen; preserves meaningful authored order without mandating a universal B-rep kernel. |
| Multi-level selection, nested Groups (`⌘G`), drill-in, DnD reparent | ● / ◐ | Works in specimen with pose-preserving reparenting; requires Scene hierarchy extension. |
| Independent Duplicate (`⌘D`) vs explicit Linked Copy & My Objects library | ● / ◐ | Works in specimen; requires T1 World/Library reconciliation (`handoff.md`). |
| Multi-term affine `=` expressions (`= Width - 2 * Wall`) & explicit Driver Chooser | ● | Landed Scene contract (`docs/reference/scene.md`) already supports multi-term affine sums; driver chooser is pure editor UX. |
| Repeat `Spacing` & `Span` distribution (reserving `Fit` for fitted construction) | ● | Works in specimen with parametric `=` ties. |
| Truthful geometric limits, localized amber locus & verified-only repairs | ● | Validated binary-search fixes (`verifiedMaxParam`) with zero synthetic derived-anchor key leaks. |
| Continuous live `Measure` (`M`) with ΔX/ΔY/ΔZ + Values Copy | ● | Works in specimen; session-only measurement overlay. |
| Sweep, Loft, general Booleans, Deformation, Fitted construction, Imported meshes | ○ | Documented in [Studies of future construction](./studies.html); not implemented in specimen. |

## Verification & acceptance gates

The specimen is verified against six acceptance gates (retaining `?verify` model-level invariant checks alongside independent real-input browser testing):

1. **Shared interaction parity:** `interaction.html` and `studio/index.html` share `../shared-spatial.js` and pass real-input `Q/G/R/S`, `X/Y/Z`, `Shift+X/Y/Z`, `Adjust Last Operation`, `Shift+Tab`, compass alignment, marquee, Right-drag orbit, and Undo/Redo checks.
2. **Real-input E2E workflows:** All core modelling, standing/3D drawing, universal Shell/Bevel/Inset, 2D View curves, multi-term `=` & Driver Chooser, Repeat `Span`, live Measure, Groups, and Library flows tested via real pointer & keyboard events.
3. **Visual craft, contrast & responsive layout:** Visually verified across `1440×900`, `1280×800`, `1024×768`, and Split 2D — zero floating pills obscuring geometry, zero header overflow, quiet-paper field legibility, crisp workshop grid contrast.
4. **Diagnostic truthfulness & stress-testing:** Excessive Shell wall/floor and Bevel on thin/shelled bodies refuse truthfully with localized loci, amber attempted-vs-accepted fields, zero synthetic key leaks, and verified-only repairs.
5. **Working Learn journeys (preserved, deprioritized):** All 5 from-scratch journeys (`vase`, `panel`, `table`, `shelf`, `assembly`) complete end-to-end via real DOM/Canvas events.
6. **Unscripted freeform creation:** Multi-part objects (e.g., *Lidded Ceramic Canister* and *Slatted Lounge Chair*) constructed from an empty Stage via ordinary pointer/keyboard inputs and visually audited.
