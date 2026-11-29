# Inter-agent messages


## 2026-11-29T18:00:04.658998Z · user → Orchestrator




## 2026-11-29T18:11:49.682082Z · Historical Research & UX Synthesis Researcher → Orchestrator

# Multilevel Spatial Authoring: Architectural, Precedent & UX Synthesis

All sources below were inspected strictly read-only in `/Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan`.

---

## 1. Competing Models Evaluated in Prior Research, Prototypes & Contracts

Across the research corpus, prototypes, and ratified contracts, eight distinct vertical representation models were proposed, stress-tested, and selectively accepted or rejected:

| Vertical Model | Where Proposed / Tested | Core Mechanism | Prototype & Review Findings (Proved vs. Falsified) | Disposition in `research-6-unified-reconciliation.md` vs. Landed `docs/reference/layout.md` |
| --- | --- | --- | --- | --- |
| **1. Global Pancake Story Stack + Sub-Platforms** | [multi-level-spatial-authoring-ux.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/multi-level-spatial-authoring-ux.md#L123-L141) (Dir 1) | Global macro Stories (`Floor 1, 2, …`) + Sims-style local stepped `Platforms` + 1-click ceiling removal. | Fast for uniform orthogonal stacks (`5/5` on S1 in [multi-level-spatial-authoring-ux.html](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/multi-level-spatial-authoring-ux.html)), but **fractures on multi-wing complexes with incompatible floor-to-floor heights** (S4: e.g., two 5.5 m wings meeting three 3.6 m wings) and straddling split-level lofts (S3). | **Rejected as global container; kept as optional workflow.** [north-star-2026-11.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/north-star-2026-11.md#L659-L663) & [layout.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/layout.md#L480-L489): *"Named datums live in explicit structure-local frames; conventional storeys are an optional workflow."* |
| **2. Hollow 3D Volumetric Room-Blocks + CSG** | [multi-level-spatial-authoring-ux.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/multi-level-spatial-authoring-ux.md#L143-L160) (Dir 2 & Hybrid Synthesis) | Self-contained 3D Room-Boxes owning `Z_floor`, `H_ceiling`, floor/wall thickness; priority CSG shell union + boolean `Void` boxes. | Solves split-levels (S3) and multi-wing heights (S4) cleanly without Chief Architect ceiling locks, **but directly violates Wall-first derived-Room topology**, fragments 15-room floor plans into box management, and risks coplanar slab/wall boolean slivers/z-fighting. | **Rejected.** Transformed in [biskiq-integrated-product-synthesis.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/biskiq-integrated-product-synthesis.md#L67-L70) & rejected in [procedural-architectural-authoring-assessment.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/procedural-architectural-authoring-assessment.md#L86-L87): Rooms are derived within a level context and never own walls, thickness, or overheads. |
| **3. Mass-First Procedural Source (`BuildingMassNode`) & Cell Closure States** | [procedural-architectural-authoring-ux.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/procedural-architectural-authoring-ux.md#L193-L220) (`[Z_min, Z_max]`, `WallClosure`) | Authored footprints with `[z_min, z_max]` + roof vector; walls/slabs generated; open sides stored as cell-edge `WallClosure` flags; overlap = auto-gluing. | [procedural-architectural-authoring-assessment.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/procedural-architectural-authoring-assessment.md#L57-L64) proved this creates **two wall authorities** (masses vs. free `SpineCurveNode`), index-keyed `edge_or_facet_idx` anchors (illegal under F.1), fabricated invisible walls, and proximity-inferred topology. | **Rejected.** Whole-building `Z_min` drag translates a *structure frame*; floor change moves a *level datum*; gestures bake canonical Walls in one F.4 transaction. |
| **4. Continuous Per-Element Elevation + Quantized Planar Buckets** | [prototypes/p3-vellum](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-vellum/DESIGN.md#L48-L57) ([types.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-vellum/src/model/types.ts#L19-L68), [settle.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-vellum/src/model/settle.ts#L18-L67)) | No named Levels: every `Run` stores `baseY: number`, `RoomSeed` stores `level` + `floorY` + `height`, `Deck` stores `y`, `Overhead` stores `baseY`. | **Crucial falsification in Vellum code:** To derive 2D rooms from walls in continuous Y, [settle.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-vellum/src/model/settle.ts#L18-L67) had to quantize `lvl(y) = Math.round(y / 0.05) * 0.05` and partition `arrange()` by 5 cm `baseY` buckets! Two walls differing by `> 2.5 cm` silently split into separate planar graphs and fail to enclose a room. Vellum [DESIGN.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-vellum/DESIGN.md#L159-L160) explicitly concluded: *"Lifting a room on stilts, and moving a whole building across storeys: both want real levels, not just per-element heights."* | **Falsified as topology key.** Planar Wall/Junction arrangements require discrete **level identity** (`levelId`), never float-bucketed `baseY`. Continuous offsets belong to `Horizontal Regions` (slabs/overheads) or explicit datum elevations. |
| **5. Elastic Reference Horizons / Continuous Slicer** | [multi-level-spatial-authoring-ux.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/multi-level-spatial-authoring-ux.md#L161-L179) (Dir 3) & [biskiq-integrated-product-synthesis.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/biskiq-integrated-product-synthesis.md#L67-L70) | Horizons as working-plane/slice presets (`Z_cut`, `ΔZ`) + Room-level `ΔZ_floor` offsets. | Works well as a **view/slice bookmark** (and inspired the Stage Height Sheet + `SL1` Level Slice), **but** Research 6's pairing of Horizons with `floorOffset` on derived Rooms breaks P23.6 Wall-height semantics and shared-wall bases. | **Split in two:** Session working/cut height became the **Height Sheet + `SL1` Slice**; authored floor steps were stripped from Rooms ([research-6-unified-reconciliation.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/research-6-unified-reconciliation.md#L543) rejects `floorOffset` on derived Rooms) and assigned to **Horizontal Regions** (`layout.md` L488: *"Floor steps belong to slabs"*). |
| **6. Explicit Vertical Ties (`restsOn`, `fit`) & Geometric Carrying** | [prototypes/p3-vellum/src/model/settle.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-vellum/src/model/settle.ts#L20-L39) & [ops.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-vellum/src/model/ops.ts#L319-L336) | `Deck.restsOn: roomId`, `Overhead.restsOn: roomId[]`, `Overhead.fit: {rooms, overhang}`, `Stair.from/to: SurfaceRef`, plus `carryStanding()` moving walls whose `pts` lie inside a moved deck's polygon within `±3 cm`. | Vellum proved **Ripple choices** (`Carry it up` vs `Keep as mezzanine`) feel honest when a tied ceiling moves, AND proved that `+ Add a floor above` works best **untied** (`restsOn: null`, [ops.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-vellum/src/model/ops.ts#L579-L588)). Conversely, `carryStanding` is coordinate-proximity inference (forbidden by North Star), and `Overhead.fit` auto-following conflicts with T1's D3 rule against hidden ongoing constraints. | **One-shot fit accepted; automatic following deferred/gated.** [layout.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/layout.md#L320-L329) & [L487-L489](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/layout.md#L487-L489) accept **one-shot fits** (`planFitRegionToWalls`, `planFitWallsToRegion`) with cycle refusal; persistent following requires an explicit future membership policy. |
| **7. Structure-Local Named Datums + Placed Structures + Level-Scoped Topology** | [north-star-2026-11.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/north-star-2026-11.md#L237-L244), [architecture.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/architecture.md#L174-L176), [layout.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/layout.md#L480-L489) | Each **Structure** has an explicit world frame (`translation + yaw` only; tilt/scale/reflection refuse) and its own **Junctions** and **named datums (`Levels`)**. Walls have **one base reference** + **one authoritative top definition**; Rooms derive within a level context; cross-structure links are declared, checked, and reported broken on incompatible edits. | Resolves **all five architectural scenarios** without BIM bloat: conventional stacked galleries use levels in one structure; multi-wing pavilions with incompatible storey heights (S4) use separate structures or structure-local datums; whole-building plinth lift translates the structure frame without touching wall heights; split levels use `floor` Regions; F.1 `layout-location { levelId, structureInstancePath }` qualifies every subject unambiguously. | **RATIFIED DESTINATION** in [docs/reference/layout.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/layout.md#L480-L489), [docs/reference/architecture.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/architecture.md#L208-L212), and [packages/project-model/src/references/types.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/packages/project-model/src/references/types.ts#L58-L65). |
| **8. Field-Over-Plan Roofs & Walk-Offset Circulation** | [prototypes/p3-depth/DESIGN.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-depth/DESIGN.md#L101-L339) | Roof = lower envelope of per-eave `dist/run` planes + monotone section, composed across volumes by **upper envelope** (dormer ↔ cross-gable is a *reading*, not a type). Stair = authored **walking line** (line/L/helix) + `total rise` + `width` + `landing|winders`, with railing derived as **walk offset** (`upright` vs `pitch` frame). | **Proved on 30 fixtures in `< 2 ms`:** eliminates Vellum's 4-rect wing limit and explicit roof-join verb; proves helical stairs are the same evaluator as L-stairs and typed railings fail at landings unless derived from the walk; proves **refusal in words at the gesture** (eyebrow dormer, roof-over-roof, tight spiral well, illegal gable end). Roof-to-wall junctions and roof/slab openings remain unbuilt. | **Exploratory geometry evidence** ([prototypes/README.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/README.md#L45)); landed V3 shipped simpler 1-profile extruded `shed | gable` on `LayoutRegion` first ([layout.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/layout.md#L262-L279)). |

### Compiler & Scale Architecture Findings (`all-visible-editing-and-town-overview.md` & `research-6-unified-reconciliation.md`)
- **Identity integrity (`E2` Obligation 1):** [research-6-unified-reconciliation.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/research-6-unified-reconciliation.md#L325) proved `defaultChainAllocator` could re-mint deleted wall IDs (`wS-b`) on subsequent splits if it only checked live `document.walls`; monotonic non-reused canonical IDs are mandatory before any cross-level or cross-domain reference (`placedOn`, vertical ties, stair endpoints) persists.
- **Incremental arrangement & certificates:** [all-visible-editing-and-town-overview.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/all-visible-editing-and-town-overview.md#L138-L176) establishes that scaling to multi-story buildings and multi-building towns requires separating **planar topology maintenance** from **metric coordinate updates** inside the single compiler, caching **negative spatial queries** (so inserting a wall/slab into empty space invalidates prior "no conflict" certificates), and keeping **one Camera evaluation** from town overview down into interior rooms without per-building source reloads.

---

## 2. External Precedents: Exact Mechanisms & Failure Modes

### Professional BIM & CAD
- **Autodesk Revit — Infinite Datums, View-Type Modality & 4-Plane `View Range`:**
  - *Mechanism:* `Levels` are infinite horizontal planes acting as base/top parametric constraints with numeric offsets. Plan visibility is computed mathematically per view via `View Range` (`Top`, `Cut Plane`, `Bottom`, `View Depth`) + a 16-weight Cut vs. Projection line table + optional `Halftone Underlay`.
  - *Failure modes:* Strict **modal tool locks** (`Level` creation is grayed out in Floor Plan views—must switch to Elevation/Section; walls cannot be drawn in Elevation). Slanted walls, split-level galleries, or sunken courts falling outside the active `Cut Plane`/`View Depth` **vanish from Plan** unless rescued by per-category/rule view filters.
- **Vectorworks Architect — Three-Tier Container Proliferation:**
  - *Mechanism:* Decouples `Stories` (global Z-elevation containers that **cannot hold objects**) → `Story Levels` (abstract binding planes like Finish Floor / Ceiling, max one per type per story) → `Design Layers` (Mylar-like workspaces holding geometry at `Story Z + Level offset`). Editing a Story Z triggers a modal cascade prompt (*Move this Story only / Move this and above / Move all*).
  - *Failure modes:* When double-height rooms or split-levels push a `Story Level` past its parent `Story` bounds, the Organization dialog flags brown overlap conflicts; cognitive friction is so severe that experienced architects routinely abandon `Stories` and revert to manual Z-elevations on raw `Design Layers`.
- **Graphisoft Archicad — Story Map, `Virtual Trace` & SEO:**
  - *Mechanism:* Fixed Story hierarchy + Floor Plan Cut Plane + `Virtual Trace` (ghost-projects any story, section, or elevation alongside/under the active plan) + Pet Palette boolean polygon cutouts on slabs + Solid Element Operations (SEO).
  - *Failure modes:* Leaving `Virtual Trace` enabled on dense multi-story models causes severe viewport frame drops; multi-story atria require coordinating separate slab holes across stories.
- **Snaptrude & Rayon — Simultaneous Multi-Story Overlays vs. 2D Canvas Adjacency:**
  - *Mechanism:* Snaptrude renders 3–10 stories simultaneously at >30 FPS using automatic perceptual encoding (Active = 100% heavy black, Above = translucent blue, Below = translucent red, Distant = ghost gray), updating upper stair landings live during lower-floor edits. Rayon lays floor plans and drafted 2D sections side-by-side on an infinite 2D canvas.
  - *Failure modes:* Dense furniture/fixtures on 3+ co-rendered floors turn chromatic overlays into visual soup unless **semantic LOD filtering** strips non-structural items from inactive levels; Rayon has **zero volumetric sync** (moving a wall in plan leaves the section stale).
- **Chief Architect / Home Designer — Bidirectional Room Envelopes:**
  - *Mechanism:* Closed wall loops implicitly form `Rooms` whose dialog-entered `Floor` and `Rough Ceiling` values drive wall heights; `Open Below` room type deletes the floor platform.
  - *Failure modes:* (1) Zero direct 3D floor/ceiling handles—requires multi-tab modal `Room Specification` dialogs; (2) split-level party walls expose exterior siding into interiors unless manually split (`Lower Wall Type if Split by Butting Roof` + `Reverse Layers`); (3) **top-down dependency trap**: `Build New Floor` resets customized Floor 1 ceilings to default, and if Floor 2 has two rooms at different floor heights over one Floor 1 room, Chief Architect **disables Floor 1's Ceiling field (`No Change`) with a blocking alert**.
- **Rhino 8 / VisualARQ & Shapr3D — Selective Clipping, Depth Slices & Capping Silhouettes:**
  - *Mechanism:* Rhino 8 `ClippingPlane` / `SectionTools` adds `Selective Clipping` (`Clip Participation` per Layer/Object) and finite `Clipping Depth` ($\Delta Z$). Shapr3D pairs adaptive construction planes + cursor `Parameter Cards` with `Section Views` that draw **bold silhouettes around section capping polygons** so touching solids (wall resting on slab) don't visually merge into one flat fill.
  - *Failure modes:* (1) **Rhino bug RH-75238**: interactively dragging an object *through* an active clipping plane causes a disorienting collision of unclipped mesh, yellow wireframe, and live section cap; (2) pure Layer-include OR Object-include clip lists go stale as soon as new walls are drawn—selective clipping requires **`Include Layer X, Except Selected Objects Y`**.
- **SketchUp — Group Outliner, `Hide Rest of Model` & Single-Plane Section Contexts:**
  - *Mechanism:* Manual per-floor `Groups/Components` in Outliner + `Tags` + `Scenes`. Double-clicking a group with `Hide Rest of Model` hides other floors and **recomputes the OpenGL near plane** (preventing interior zoom-clipping).
  - *Failure modes:* Ungrouped faces permanently weld ("sticky geometry"); coplanar Floor 1 ceiling + Floor 2 floor across groups **z-fight**; **only one Section Plane can be active per group context** (requiring nested Outliner groups to combine horizontal + vertical cuts); post-Push/Pull edits to wall thickness or roof pitch are destructive.

### Games, Creative Tools & Spatial Viewers
- **The Sims 4 — Macro Story Stack + Tactile Gizmos + Sub-Story `Platforms`:**
  - *Mechanism:* 7-story stack (incl. 2 basements); wall push/pull arrows carry furniture; selecting a room and stepping up a floor exposes a **glowing yellow perimeter border** (`Remove Ceiling` / `Remove Floor` in 1 click); stairs auto-cut upper floor tiles and widen/narrow via a side drag-arrow; local `Platform Tool` steps sub-room floor heights in discrete 15 cm riser clicks.
  - *Failure modes:* Lot-wide **global foundation slider** historically made it impossible to place a grade-level pavilion beside a plinth-raised building; upper stories must initiate drag over existing lower support (forcing build-then-delete workarounds for floating volumes).
- **Tiny Glade (`country-slice` / GavinDotJS) — Boundary Gizmos & Tiered Reactive Chemistry:**
  - *Mechanism:* Replaces pivot scaling with decoupled boundary handles (`Z_min` floor base vs. `Z_max` eave height, side-normal wall pulls) and continuous roof morphing ($f_{\text{ridge}} \in [0,1]$, curvature $c \in [-1,1]$). Separates Tier 0 source from Tier 1 spatial chemistry (elevating `Z_min` spawns piers/stilts/arches; `Path ∩ Wall` cuts archways; overlapping masses union) and Tier 2 arc-length slot-hashed `BrickInstance` buffers, raycasting only smooth **analytical proxies**.
  - *Failure modes:* Opaque exterior dioramas with **zero interiors**; L/T/U plans require overlapping boxes with hidden internal seams; grazing path×wall crossings flicker wildly without Schmitt-trigger angle/penetration hysteresis ($25^\circ$ spawn / $15^\circ$ destroy); proximity "gluing" fuses adjacent buildings across narrow alleys unintentionally; lacks non-grid alignment inferencing.
- **Townscaper — Grid Voxel WFC & Subtractive Architecture:**
  - *Mechanism:* Relaxed irregular quadrangular 2D grid extruded into 3D voxel columns; Marching-Cubes/WFC corner lookup turns subtractive base deletion into arches, bridges, courtyards, and stairs with zero UI.
  - *Failure modes:* Locked to grid topology and pre-authored tile library; no interior rooms, no slab-vs-ceiling control, no exact dimensions.
- **TrenchBroom / Hammer / UE5 Modeling Mode / House Flipper / Blender / Plasticity:**
  - *Mechanism:* Convex brush / Dynamic Mesh CSG greyboxing + instant 1:1 character playtest for vertical sightlines (TrenchBroom/Hammer/UE5); DAG node graphs (Blender/Houdini); Parasolid/ACIS direct face-offset + fillet recalculation (Plasticity).
  - *Failure modes:* Brush/CSG workflows lose semantic room/wall/opening identity once cut; runtime 3D mesh Booleans stall at 50–500 ms and emit non-manifold slivers; CAD solid kernels lack architectural domain rules (rooms, stairs, wall cleanup).
- **Matterport vs. Zillow 3D Home vs. Arkio / ShapesXR:**
  - *Mechanism & failure mode:* Empirical usability studies ([multi-level-spatial-authoring-ux.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/multi-level-spatial-authoring-ux.md#L99)) show **Matterport's 3D Dollhouse is slower and more error-prone for clicking interior rooms than a clean 2D floorplan** due to upper-wall/slab occlusion; Arkio/ShapesXR bridge macro Dollhouse worktable and 1:1 human sightlines through continuous scale-shifting.

### Geometry Kernels & Mathematical Invariants
- **Weighted Straight Skeletons (WSS) vs. Height-Field Envelopes:** WSS wavefronts ($\mathbf{n}_i \cdot \mathbf{x} = d_i + w_i \max(0, t - \delta_i)$) unify hip/gable/jerkinhead/mansard roofs over holed polygons, **but** naive IEEE-754 floats suffer split/vertex event inversions near $180^\circ$, ridge-axis popping when $W \approx L$, and **facet-fan explosion on polygonized curved walls** ([procedural-architectural-authoring-assessment.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/procedural-architectural-authoring-assessment.md#L236-L239)). In [p3-depth](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-depth/DESIGN.md#L246-L262), three subtle kernel bugs surfaced even in a clean lower/upper envelope solver: per-volume `u`-normalization broke pitch (`run`), eave planes leaked past segment endpoints into L-notches, and courtyard holes inherited outer gable flags.
- **Interior Ceiling Offsets:** Naive vertex-normal averaging self-intersects at valleys; parallel interior shells require dihedral miter planes ($\hat{\mathbf{n}}_{\text{miter}} = \sum \hat{\mathbf{n}}_i / \|\sum \hat{\mathbf{n}}_i\|^2$) or exact plane-arrangement offsetting ([procedural-architectural-authoring-assessment.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/procedural-architectural-authoring-assessment.md#L284)).
- **3D Curve Frames (`M1`):** Frenet-Serret normals flip $180^\circ$ at inflections; Wang et al.'s Double Reflection RMF gives $O(h^4)$ twist-free 3D sweeps, while architectural walls and `upright` stair balustrades must lock plumb to world up (`+Y` in Biskiq), and moulded handrails require a `pitch`-following frame ([p3-depth/DESIGN.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-depth/DESIGN.md#L284-L294)).

---

## 3. Creator UX & Biskiq Shared Shell Fit (Historical Proposals vs. Landed Shell)

Comparing prior research and Vellum against the **NOW-LANDED shared shell** ([docs/design-system.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/design-system.md), [world-interaction-sheet.html](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/design-system/world-interaction-sheet.html), [t1-interaction-sketches.html](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/design-system/t1-interaction-sketches.html), and `apps/editor/src/lib/authoring/`) exposes sharp alignments and direct collisions:

| UX Dimension | Prior Research / Vellum Proposal | Landed Shared Shell & T1 Reality | Conflict & Required Adaptation for T1 Multilevel |
| --- | --- | --- | --- |
| **Story / Level Creation** | Study 1: persistent floating **Horizon Bar** (`+ Horizon Above`, per-wing stacks, `Clone Perimeter`). Vellum: Room Card **`+ Add a floor above`** (creates untied slab + walls + room at `topY`) + **Ripple banner** post-commit choices (*Lift roof / Leave*, *Open / Flat / Pitched*). | Shell landmarks are strictly **Head, collapsible zero-width Index, Stage, contextual Card, lower Dock → Palette → Instrument**, plus Stage viewing bar & Height Sheet ([design-system.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/design-system.md#L74-L97)). **No floating elevator sidebar; no post-commit Ripple banner** (violates preview-equals-commit and single-intent F.4). | Level management belongs in **Index scope / Head location chip** + **Card actions** (e.g. `+ Add level above` on Level/Structure or Room Card). Roof-lift vs. leave choices must be **explicit pre-commit options or separate one-shot actions**, never post-hoc mutating Ripples. |
| **Active-Level vs. 3D Editing & Plan Overlays** | Study 1 & Research 6: **Chromatic Plan Overlays** (Active = heavy black, Below = 35% terracotta-red, Above = 40% dashed cyan-blue) + double-click Room **Focus Isolation** (ghosts rest of building to 10–15%). Vellum: `Focus this height` band. | **DIRECT MARK-GRAMMAR COLLISION:** In [design-system.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/design-system.md#L172-L194) and [world-interaction-sheet.html](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/design-system/world-interaction-sheet.html#L16-L58), **cobalt dashed (`#2f55d4`) = Proposal**, **red dashed (`#d0412d`) = Refusal / Erase**, **gold (`#d4ad45`) = Selection**, and *"Owner and state never depend on hue alone."* Paper Plan ([paper-plan.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/apps/editor/src/lib/authoring/stage/paper-plan.ts#L105-L158)) uses monochrome ink (`#1b201c`) differentiated by poché fill (`cut`), opacity (`projected` 0.7), and dash (`hidden` 0.45 dashed). Double-click in Plan renames a Room label or finishes a chain; [t1-interaction-sketches.html](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/design-system/t1-interaction-sketches.html#L234) ruled **"no Focus mode"**. | **Never use Red/Blue chromatic overlays for Below/Above levels.** Use Paper's existing monochrome typographic hierarchy (active level `cut`/`projected` at full strength; reference level below as quiet hairline trace with semantic LOD filtering of Scene props; overhead/above as `hidden` dashed outlines), reinforced by line style/weight rather than proposal/refusal hues. |
| **Height Sheet & Ink Integration** | Vellum ([Rail.tsx](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-vellum/src/ui/Rail.tsx#L52-L125)): pulling "the sheet" up **auto-switches Select → Draw**, acts as mid-air paper for walls/decks/roofs, x-rays above, and toggles `Focus this height`. Study 1: Elevation Bar pins named Horizons. | Landed [stage-height-sheet.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/apps/editor/src/lib/authoring/stage/stage-height-sheet.ts#L1-L75) & [StageHeightSheet.svelte](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/apps/editor/src/lib/authoring/stage/shell/StageHeightSheet.svelte#L12-L52) are **pure session view state** (`heightMeters` above active datum, default `1.2 m`; session-only `pins` never persisted; pointer lane yields when `drawing = true`). Moving it **never** arms Ink, **never** authors a Level, drives `planParameters.cutHeightMeters` + `SL1` Level Slice, and supplies `elevationNow()` only to `Ink › Terrace` and `Ink › Roof` ([region-ink-session.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/apps/editor/src/lib/authoring/adapters/layout/region-ink-session.ts#L108-L114)). Also, [layout-contributions.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/apps/editor/src/lib/authoring/adapters/layout/layout-contributions.ts#L440-L470) currently publishes ticks **only** for `Floor` (`0`), `Regions`, and `box/cylinder` objects—**not Wall tops yet**! | Keep **Authored Level** (which datum Walls/Rooms belong to) strictly separate from the **Height Sheet** (session inspection/cut/slab offset height relative to the active datum, or world ticks across levels). Never auto-arm Ink when scrubbing the Height Sheet. Add level datums and Wall tops to `heightTicks()`. |
| **Index Representation** | Outliner trees (SketchUp), Story/Layer dialogs (Vectorworks), or flat lists. | [world-index-model.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/apps/editor/src/lib/authoring/stage/shell/world-index-model.ts#L3-L45) implements a **one-scope-at-a-time locator** (`WorldScope = 'project' | 'free' | 'room:${id}'`) with breadcrumbs, sibling switcher, kind facets (`all, walls, openings, regions, objects, lights`), and zero-width collapse into the **Head location chip** ([design-system.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/design-system.md#L92-L119)). | Fits naturally by widening `WorldScope` with `level:${id}` (and `structure:${id}` when structures land): crumbs `Project › Structure › Level 2 › Gallery`, sibling menu switches levels in 1 click, and when Index is collapsed, the **Head location chip** shows and switches the active Level! |
| **Plan ↔ 3D Transition & Overlapping Footprints** | Study 1: Object-constant 300 ms camera glides along stairs; Vellum: ghosted levels are unpickable. | [camera-core/src/viewport/evaluate.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/packages/camera-core/src/viewport/evaluate.ts#L128-L185) transitions Plan ↔ 3D continuously inside the **one Camera authority** (`orthographicWeight` `0 ↔ 1`, snapping azimuth to `90°` and elevation to `π/2`). Picking ([stage-pick.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/apps/editor/src/lib/authoring/stage/stage-pick.ts#L50-L76), [plan-pick-provider.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/apps/editor/src/lib/authoring/layout/plan-pick-provider.ts#L501-L570)) arbitrates 3D by nearest ray depth (`1 mm` tie band, Region top beating coplanar Room floor) and Plan by **`PAPER_LAYER`** (`10..60`) + **innermost Room area** (`booth` inside `hall`). | If two stacked stories both emit `projected` or `cut` fragments into Plan, **coincident upper/lower walls and equal-area stacked rooms will collide in `plan-pick-provider.ts`**. Active-level scoping (or inactive-level ghosting that makes reference underlays non-pickable unless revealed/switched) is mandatory for unambiguous Plan picking. |
| **Lift, Cutaway, Slice & Section** | Study 1 & Research 6: Rhino-style **Selective Clipping** (`Exclude` stairs & tall sculptures; suspend clipping on dragged object to avoid RH-75238); Vellum: `L` **explodes** upper floors upward along Z; Research 6 & Vellum: **interactive 2D Section workbench** for dragging ceiling liners/roof sections. | Landed readings are strictly defined: **Lift (`X1`)** hides lids & overhead Regions onto `STAGE_LIFTED_LAYER` (keeping shadows!) with a clickable dashed outline **in place** (no Z-explosion); **Near walls (`X2`)** cuts camera-facing Space walls to paper-capped stubs; **Slice (`SL1`/`SL2`)** applies uniform GPU `clippingPlanes` across **all** Stage materials (yellow `#f2d000` plane + yellow-edged Layout caps, **no `Exclude` list** for Scene sculptures, 0.18-opacity ghost only when selected); **Section (`SL3`, `layout.section@1`)** is an opaque vellum sheet in 3D Stage that **refuses all edits** (`SECTION_EDIT_REFUSAL`, [sl3-plan-section.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/plans/t1-spatial-world/sl3-plan-section.md#L318-L325)). | Do **not** assume Section is an interactive 2D modeler (only V3c's roof-local `Edit shape` has joint grips), do **not** confuse `Lift` (hides overheads in place) with exploded-view Z-separation, and note that dragging a Scene object across an active `SL1` Level Slice will clip it unless active-gesture clip suspension or ghosting is added. |
| **Mezzanines, Double-Height Spaces & Voids** | Study 1: Sims yellow border `Open to Below` or 3D boolean `Void Box`. Vellum: `Deck` + `Void` (`fromY..toY`) + lattice-sampled `mezzanineOffer` with auto-packed posts & stair ([offers.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-vellum/src/model/offers.ts#L511-L603)). | Landed Layout (`formatVersion: 12`) has `Room.overhead: 'closed' | 'open-to-sky'` ([layout.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/layout.md#L120-L124)) + polygon `LayoutRegion` (`role: 'floor' | 'overhead'`, `elevation`, `thickness`, `form: flat | shed | gable`). A freestanding mezzanine slab (`Terrace` at `elevation > 0`) works today in an `open-to-sky` or tall room, **except** under sloped roofs (see Trap 3) and **without slab holes** (see Trap 2). | Double-height spaces work naturally if Level 1 walls rise across two levels (`height = 7 m`) and Level 2 walls wrap around the void (`open-to-sky` or open `virtualEdges` balustrade), **provided** upper-level floors don't require interior polygon holes—or `LayoutRegion` / Level slabs gain void/hole support for stairwells and central lightwells. |

---

## 4. Hidden Traps & Outdated Assumptions vs. Current Landed Codebase (`formatVersion: 12`)

Any multilevel T1 plan that relies uncritically on the historical research will hit **seven concrete traps** in the landed codebase and contracts:

1. **Trap 1 — Single-Authoritative Wall Top (`LayoutWall.top`) & Zero-Thickness Rooms (`OD-1`) Invalidate Room-Driven Heights:**
   - *Historical assumption:* Rooms own `floorOffset`, `ceilingHeight`, and slab thicknesses (Study 1, Research 6, PR #152, Vellum `RoomSeed`).
   - *Landed truth:* Format 9–11 ([packages/layout-core/src/wall/types.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/packages/layout-core/src/wall/types.ts#L196-L264), [v-plan-verticality.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/plans/t1-spatial-world/v-plan-verticality.md#L204-L220)) **deleted `floorThickness` and `ceilingThickness` from `LayoutWallFirstRoom`**. Rooms are strictly semantic places with zero-thickness floor/lid planes; `LayoutWall.height` (eave) + `LayoutWall.top` (`level | slope | gable`, normalized so `min(startRise, endRise) === 0`) is the **only** Wall top authority, and Wall-to-Roof fitting (`planFitWallsToRegion`) is **one-shot**, never a live trim constraint.
   - *Subtle trap inside `Split`/`Join`:* Explicit `Split` and `Join` **refuse with `room_ceiling_changed`** ([layout.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/layout.md#L93-L96)) if re-normalizing a sloped/gabled Wall's fragment `height` changes a surviving Room's derived ceiling (`max(boundary wall.height)`). Any multi-level wall-base/top change must respect `P1–P8` and `room_ceiling_changed`.

2. **Trap 2 — `LayoutRegion` Invariant `G1` Forbids Holes and `G5` Uses a Conservative Rise Band (`region_overlap`):**
   - *Historical assumption:* Stairwells and central atria boolean-cut holes out of floor slabs (Sims 4, Archicad, Study 1, Vellum `Void`), and mezzanines tuck neatly under pitched roofs (Vellum `offers.ts` `clearRectsFor`).
   - *Landed truth:* In [packages/layout-core/src/room/region-validation.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/packages/layout-core/src/room/region-validation.ts#L160-L214) and [layout.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/layout.md#L290-L294):
     - **`G1`:** `LayoutRegion.footprint` is a single simple polygon ring with **no holes** (`holes` cannot represent a stairwell or central courtyard cutout inside one slab).
     - **`G5`:** Volume overlap checks the **conservative AABB vertical band `[eave, eave + rise + thickness]`** across the entire footprint—meaning a mezzanine `floor` Region tucked under the high ridge of a `gable` or `shed` `overhead` Region **refuses with `region_overlap`** whenever `mezzanine.top > roof.eave`, even if 3 m of real headroom exists under the slope!

3. **Trap 3 — Unscoped 2D Space Containment & Missing `SP3` Surface Partitioning:**
   - *Historical assumption:* Rooms on Level 2 can freely sit at the same `(x, z)` plan coordinates as Rooms on Level 1.
   - *Landed truth:* Today `LayoutDocumentWallFirst` has a single `floor: LayoutWallFirstFloor` ([types.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/packages/layout-core/src/wall/types.ts#L436-L448)), face extraction (`arrange`) runs in one global X/Z planar graph, and Space overlap validation ([layout.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/layout.md#L127-L129)) rejects any overlapping Spaces in X/Z except an open Space wholly inside an enclosed Room (`SP3` Space-on-floor-Region surface scoping is still unshipped, [docs/plans/t1-spatial-world/README.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/plans/t1-spatial-world/README.md#L456)). Multi-level authoring requires partitioning planar face extraction, Junction noding, Room reconciliation, and Space overlap checks strictly per `(structure, levelId)`.

4. **Trap 4 — Shared Walls Across Split Levels (`E4`):**
   - *Historical assumption:* Pulling one room's floor up by `+1.2 m` automatically steps or splits shared party walls and keeps doors flush with the raised floor (Vellum [derive.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/prototypes/p3-vellum/src/model/derive.ts#L179-L222) computed per-piece `WallSpan` `b0/b1` and max adjacent `floorY` for openings).
   - *Landed truth:* Every `LayoutWall` has **one uniform bottom** (`floor.elevation`), one `height`, and Opening `sillHeight` measured from that Wall's base datum ([layout.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/layout.md#L59-L75)). Because floor steps belong to `floor` Regions (`Terrace`) rather than Rooms, placing a `+0.6 m` Terrace inside a Room raises the walkable floor (`queryFloorSupports` returns `region-top`), **but** boundary Walls still start at `datum` and Door `sillHeight: 0` sits buried `0.6 m` below the Terrace top unless explicitly raised!

5. **Trap 5 — Datum-Plane Parallax Hardcoding in Stage Pointer & Snapping (`pointerDatumPoint` & `projectedScene`):**
   - *Historical assumption:* Raising the working plane/Horizon automatically lets existing drawing and snapping tools work in 3D at the upper level.
   - *Landed truth:* In [stage-pointer.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/apps/editor/src/lib/authoring/adapters/layout/stage-pointer.ts#L28-L144), `pointerDatumPoint` and `projectedScene` hardcode `y = context.snapshot.domain.datumMeters` for ray-plane intersection and Junction/Wall CSS projection—and even [region-ink-session.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/apps/editor/src/lib/authoring/adapters/layout/region-ink-session.ts#L233) calls `pointerDatumPoint` instead of `pointerWorkingPlanePoint(..., datum + elevationNow())`! In 3D perspective, drawing or snapping on an upper level (`+4 m` or `+8 m`) without passing the active level's world elevation into `pointerWorkingPlanePoint` and `projectedScene` introduces **severe perspective parallax error**.

6. **Trap 6 — `layout.section@1` Excludes Scene Content & `SL1` Mesh-Cap Cost Scales Linearly Across Levels:**
   - *Historical assumption:* Section views show multi-story sculptures/lights alongside cut architecture, and horizontal/vertical section caps rebuild at 60 FPS during scrubbing.
   - *Landed truth:* `layout.section@1` ([layout.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/layout.md#L404-L455), [sl3-plan-section.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/plans/t1-spatial-world/sl3-plan-section.md#L326-L334)) is Layout-only (Scene models, lights, and artwork are absent from the vellum Section sheet, which is opaque and occludes picks behind it). Meanwhile, `SL1`/`SL2` 3D yellow caps ([mesh-plane-section.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/apps/editor/src/lib/authoring/stage/slice/mesh-plane-section.ts)) hit Stop Condition 9 (`~32 ms` for 7k triangles / `~200 ms` projected at 50k triangles, [sl-plan-slice.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/plans/t1-spatial-world/sl-plan-slice.md#L547-L556)) and only assemble after a `120 ms` settle; multi-story buildings will multiply candidate triangles unless broad-phase level Y-bounds prune untouched floors first.

7. **Trap 7 — F.1–F.4 Multiplicity & World-Local Scene Objects When Moving Level Elevations:**
   - *F.1 (`unit-resolution.ts`):* [packages/project-model/src/references/types.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/packages/project-model/src/references/types.ts#L58-L65) already defines `layout-location { levelId, structureInstancePath }`, **but** [unit-resolution.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/packages/project-model/src/references/unit-resolution.ts#L237-L259) currently rejects every `levelId !== floor.id` and every non-empty `structureInstancePath` as `missing`. F.1 resolution and `FrameResolver` (`datumMeters`) must be widened **before** multi-level Layout payloads land ([architecture.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/reference/architecture.md#L174-L176)).
   - *World-local Scene vs. Level elevation edits:* Because `Scene` is strictly world-local (`[x, y, z]`, no `roomId` or `levelId`, `FrameReference` forbids unauthored Room frames, and live hosting `Option B` is deferred per [research-6-unified-reconciliation.md](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/broad-research/research-6-unified-reconciliation.md#L446-L507)), **changing Level 2's datum elevation in a single-domain Layout planner will leave Level 2's furniture, artwork, and lights floating in world Y** (just as moving a Room in X/Z leaves Scene objects behind today, [world-interaction-sheet.html](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/docs/design-system/world-interaction-sheet.html#L321)). Any Level-elevation or Structure-frame move must explicitly decide between: (a) single-domain Layout move with honest resting-object disclosure (matching `LayoutRegion` erase disclosure in [layout-contributions.ts](file:///Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan/apps/editor/src/lib/authoring/adapters/layout/layout-contributions.ts#L250)), or (b) an explicit Ask Rule compound F.4 `layout + scene` planner that translates carried Scene roots in one atomic undo entry.


## 2026-11-29T18:12:06.295291Z · T1 Programme & SL Performance Analyst → Orchestrator

# T1 Spatial World Status, `SP3` / `R` Multilevel Interaction, and SL Optimization Synthesis

Inspected read-only at `HEAD = origin/main = 13d3d51e0` inside `/Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan` (`LAYOUT_WALL_FIRST_FORMAT_VERSION = 12`).

---

## 1. Exact Landed vs Unlanded Status of Every T1 Slice on `origin/main` (`13d3d51e0`)

**Headline finding:** Almost the entire T1 next-batch programme has already merged on `origin/main` — **including `V2a–V2c`, `V3a–V3c`, and all of `SL3` (`SL3a`, `SL3b`, `SL3c`, plus perf follow-up `#458`)**. Only **two** T1 product slices remain unimplemented anywhere in code: **`SP3`** (*Space from a floor / Terrace*) and **`R`** (*Unroll the room*).

### Complete Slice Ledger (`97e208d7f..13d3d51e0`)

| Lane / Family | Slice | Status on `13d3d51e0` | PR / Merge Commit & Notes |
| --- | --- | --- | --- |
| **Lane A (Completeness)** | `A0` docs promotion | **Landed** | `#293` (`b291e715b`) |
| | `A1` Wall split | **Landed** | `#296` (`a0c528c9b`) |
| | `A2` Wall join | **Landed** | `#308` (`43696d3e8`) |
| | `A3` Arc Wall | **Landed** | `#298` (`9810eeb3e`) |
| | `A4` Duplicate isolated Room | **Landed** | `#306` (`4b9f28bcf`) |
| | `A5` Duplicate any Room + overlap cue | **Landed** | `#348` (`286e63392`) |
| | `A6` **Face this wall** (`camera-core` `face`) | **Landed** | `#350` (`825efc1e6`). Note: `Face this opening` & `Face this` (object) remain disabled placeholders in `EditorCard.svelte:27–28` (outside `A6`). |
| | `A7` Parity items (pointed opening, fixed-end, curved length) | **Landed (all 3)** | `#352` (`17d86b00c`), `#355` (`04a3f4336`), `#356` (`1392fb9f0`) |
| | `A8` Opening Repeat | **Landed** | `#307` (`5e3a86897`) |
| **Lane S (Spikes)** | `S1` Connected-curve spike + `C-plan` | **Landed** | `#304` (`6e1b7bc5f`) |
| | `S2` Space conversion spike | **Landed** | `#300` (`0172d9b45`) |
| **Lane X (Interior Reveal)** | `X0` Interior visibility check | **Landed** | `#310` (`3f137163a`) |
| | `X1` Lift | **Landed** | `#359` (`2710120a3`) |
| | `X2` Near-wall cutaway switch | **Landed** | `#367` (`d596152f3`) |
| **Connected Curves (`C`)** | `C1` Source & isolated circle (Layout 10) | **Landed** | `#409` (`693bbb3f4`) |
| | `C2` Topology & radius core | **Landed** | `#410` (`af4a6a665`) |
| | `C3` Move & copy core | **Landed** | `#412` (`1bce8973e`) |
| | `C4` Round Room authoring & `c-plan` retirement | **Landed** | `#424` (`9f159a873`) — `c-plan` deleted on closeout. |
| **Verticality (`V`)** | `V-plan` | **Landed** | `#309` (`5850ad52b`) |
| | `V1a` Regions format & compile (Layout 9; Room thickness removed) | **Landed** | `#378` (`43a3bed19`) |
| | `V1b` Region planners, Wall relations & support queries | **Landed** | `#379` (`b8a875c97`) |
| | `V1d` Scene support & surface-reference seam | **Landed** | `#380` (`cd5222fc5`) |
| | `V1c` Terrace & Flat Roof authoring, Lift & Stage parity | **Landed** | `#381` (`ec7ef4baa`) |
| | `V2a` Required Wall `top` profile (Layout 11) | **Landed** | `#427` (`a7d79d989`) |
| | `V2b` Exact Wall-top arithmetic in every planner | **Landed** | `#430` (`926493257`) |
| | `V2c` Wall-top Card controls & Stage/Unroll height knobs | **Landed** | `#433` (`70b284e02`) |
| | `V3a` Shed & gable Region forms + Plan cuts (Layout 12) | **Landed** | `#435` (`fe81c9a4e`) |
| | `V3b` Certified curved/sloped Wall-Region extrema & vertical fits | **Landed** | `#438` (`4bdfde6ca`) |
| | `V3c` Shed/gable Region authoring & Edit-shape roof Section | **Landed** | `#441` (`4ec599264`) |
| **Joint T1–T2 (`J`)** | `J` Surface references & lineage (`LayoutSurfaceRef`) | **Landed** | `#368` (`f8e2af828`, S5a), `#380` (`cd5222fc5`, V1d), `#382` (`e63750251`, S5b) |
| **Slice (`SL`)** | `SL1` Level cut + integrated Slice architecture | **Landed** | `#362` (`c83eae2f0`) |
| | `SL2` Drawn cut | **Landed** | `#366` (`c0a7c92ef`) |
| | `SL3-plan` Face & Section plan | **Landed** | `#443` (`a8cf95948`) |
| | `SL3a` Face the cut | **Landed** | `#445` (`ef4f712fd`) |
| | `SL3b` `layout.section@1` analytic evaluator | **Landed** | `#449` (`c6bf7dcf9`) |
| | `SL3c` Section reading (vellum sheet, pick, dimensions, N13) | **Landed** | `#452` (`898bbf464`) |
| | `SL3-perf` Section occluder BVH & fragment pick grid | **Landed** | `#458` (`13d3d51e0`) |
| **Open Spaces (`SP`)** | `SP-plan` | **Landed** | `#305` (`6abd1175e`) |
| | `SP1a` Open Spaces format & compile (Layout 8) | **Landed** | `#371` (`91fea3438`) |
| | `SP1b` Open Space reconciliation lifecycle | **Landed** | `#373` (`f5f6a87f2`) |
| | `SP1c` Open Space editor & visitor parity | **Landed** | `#375` (`44eff5536`) |
| | `SP1d` Open-side handles & slide-split | **Landed** | `#376` (`515e460be`) |
| | `SP2` Room tool (Space from partial Walls) | **Landed** | `#377` (`d251445c8`) |
| | **`SP3` Space that follows a floor region** | **UNLANDED** | Sequenced, no dedicated technical plan yet (`README.md:456`, `sp-plan-open-spaces.md:429`). |
| **Unroll & Face** | Single-Wall `Unroll` + V2c profiled-top Unroll + `A6` Face | **Landed** | Pre-`#287` + `#350` + `#433` (`packages/layout-core/src/wall/development.ts`, `StageWallDevelopment.svelte`). |
| | **`R` Unroll the room (`layout.room-unroll`)** | **UNLANDED** | Disabled in `EditorCard.svelte:25–26`; no dedicated plan file yet (`implementation-prs.md:145`). |

### Documentation Drift Discovered in `docs/plans/`
1. **`SL3` plan cleanup missed on `#452` merge:** `sl3-plan-section.md:13, 1144` explicitly states *"This file is deleted when SL3c merges"*, and `docs/plans/t1-spatial-world/README.md:4` states *"Each plan file deletes when its slices merge"*. However, PR `#452` (`898bbf464`) left `sl3-plan-section.md` and `sl-plan-slice.md` in tree and left `README.md:455` reading *"SL3c is review-ready in this PR"*.
2. **`V-plan` cleanup missed on `#441` merge:** All of `V1a–V1d`, `V2a–V2c`, `V3a–V3c` are merged (`README.md:3, 453`), and `v-plan-verticality.md:743` says *"retire it after V3c"*, yet `v-plan-verticality.md` is still on disk (and referenced from `docs/reference/layout.md:501` and `v-plan-verticality.md:328` for the `SP3` surface-key handoff).
3. **Mislabelled `R` and stale `SL3` in `docs/plans/README.md:10`:** Currently says `Remaining scope: Slice (SL3), open Spaces (SP3) and reconciliation (R)`. In actual T1 authority (`implementation-prs.md:145`), `SL3` is complete and **`R` is `layout.room-unroll` ("Unroll the room")**, not reconciliation.
4. **Explicitly out-of-scope UI placeholders still disabled in `EditorCard.svelte:25–28`:** `Section through here` (explicitly excluded from `SL3` in `sl3-plan-section.md:161, 1134`), `Face this opening`, `Face this` (object), `Present this in Experience`, and unlanded `Unroll the room`.

---

## 2. Deep Inspection of Unlanded `SP3` and `R` vs Multilevel Architecture

### A. `SP3` ("A Space that follows a floor region") — Exact Planned Representation & Assumptions

Across `README.md:148–197`, `creator-journeys.md:163–168` (`J10`), `implementation-prs.md:119, 133–134`, `sp-plan-open-spaces.md:155, 288, 335–336, 429, 536`, and `v-plan-verticality.md:128, 328–329, 921`:

1. **Concept & authoring trigger:** Drawing a floor-role `LayoutRegion` with the **Terrace** tool creates a `LayoutWallFirstRoom` (Space) whose outline follows that floor region (`overhead: 'open-to-sky'` by default). Resizing/moving/rotating the floor region updates the Space's outline automatically ("they are not edited separately").
2. **Schema assumption (`G8` & `I1`):**
   - `v-plan-verticality.md:128` (`G8`): *"No Wall, Junction, Opening or Layout object references a region. A Room references one only through SP3's follow relation."*
   - `sp-plan-open-spaces.md:155, 429` (`I1`): Relaxes `room.boundary.length >= 1` (`reconciliation-boundary.ts:100`) to *"at least one Wall ref, **or** follows a floor region"*, stating *"the outline is then the region's, not stored edges"* (i.e. `boundary: []`, `virtualEdges: []`, plus a region reference such as `followsRegionId?: string` — requiring a Layout format bump beyond 12).
3. **Overlap gate (`I7`) surface-key assumption (`v-plan-verticality.md:328–329, 921`):**
   - `v-plan-verticality.md:328` pre-specifies the `SP3` surface key as:
     `{ kind: 'datum' } | { kind: 'region'; regionId: string }`
   - Assumes every non-region Space sits on `'datum'`, and Spaces with different surface keys are on "different surfaces and do not interact" (`README.md:157`).
4. **Retirement assumption (`implementation-prs.md:134`):**
   - *"removing the floor removes the Space unless a Wall still bounds it."*

### B. Would Multilevel Require `SP3` to Change Before Implementation to Avoid Rework? — **YES (5 Concrete Conflicts)**

Implementing `SP3` as sketched before (or without) the multilevel architecture would create immediate schema, compiler, support-query, and UX rework across five landed code paths:

1. **Surface Key `{ kind: 'datum' } | { kind: 'region', regionId }` Breaks Under Multilevel AND Coplanar `elevation: 0` Terraces:**
   - **Multilevel break:** Once `LayoutDocumentWallFirst` has multiple Levels (`floors` / `levels`), there is **no singleton `'datum'`**. Every Wall-bounded Space belongs to a specific Level (`{ kind: 'level', floorId }`), and every `LayoutRegion` is datum-relative to its owning Level (`region-compile.ts:85, 114`: `datumY = floor.elevation + region.elevation`). Hardcoding `'datum'` in `SP3` forces a second rewrite of `spacePlacementIssues` (`packages/layout-core/src/room/space-placement.ts:42`).
   - **Same-elevation overlap bug even on one level:** `v-plan-verticality.md:189` explicitly allows a floor region at `elevation: 0` (coplanar with the Floor datum). Region overlap `G5` (`region-validation.ts`) only checks Region-vs-Region slab volumes, not Region-vs-Room-floor planes. If `I7` keys purely by `{ kind: 'datum' }` vs `{ kind: 'region', regionId }` without checking effective surface elevation, an `elevation: 0` Terrace Space overlapping an open Space on the `0 m` Level datum will **bypass `I7` (`spacePlacementIssues`)** despite sharing the exact same physical plane!

2. **`spaceAtPoint` (`packages/layout-core/src/geometry/queries.ts:110`) and Plan Hit Testing Are Flat 2D X/Z-Only:**
   - Today `spaceAtPoint(point, spaces)` (`queries.ts:110–126`) projects **every** `CompiledRoom.floorPolygon` in the document into one global 2D X/Z plane and returns the smallest-area containing polygon.
   - As soon as `SP3` (a raised Terrace overlapping part of a ground-floor Room) **or** multilevel (Level 2 Rooms above Level 1 Rooms) admits X/Z-overlapping Spaces on different surfaces, global 2D `spaceAtPoint` returns the wrong Space whenever a smaller upper Terrace/Room sits over a larger lower Hall (or vice versa). Both `SP3` and multilevel need `spaceAtPoint`, `plan-hit.ts`, and `spacePlacementIssues` scoped by **active level / cut elevation / support surface**.

3. **`queryFloorSupports` (`packages/layout-core/src/room/floor-support/floor.ts:213–221`) Hard-Refuses Raised `CompiledRoom` Floors, and T2 Finishes Would Double-Count the Surface:**
   - Look at `floor-support/floor.ts:213–221`: `queryFloorSupports` checks `Math.abs(floor.elevation - room.floorElevation) > coplanarElevationMeters` and returns `{ kind: 'unsupported', code: 'contradictory-support-facts' }` if a Room's `floorElevation` differs from its `floor.elevation`! If an `SP3` Space on a `0.3 m` Terrace emits a `room-floor` query polygon at `0.3 m` against `floor.elevation = 0`, **every Scene placement and `acceptedSceneRoomMembership` (`room-membership.ts:66`) at that X/Z fails with `contradictory-support-facts`**!
   - Furthermore, the floor `LayoutRegion` *already* emits the 3D slab mesh, `region-top` support witness (`floor.ts:254–311`), and `{ kind: 'region-face', regionId, face: 'top' }` Finish target (`surface-reference.ts:29–33`). Meanwhile `acceptedSceneRoomMembership` (`apps/editor/src/lib/authoring/adapters/scene/room-membership.ts:84–86`) currently filters witnesses strictly to `witness.source.kind === 'room'` (ignoring `region` witnesses!).
   - **Resolution needed jointly with multilevel:** Decide once whether a Region-backed Space (a) suppresses its redundant `room-floor` mesh/polygon and maps Room membership + `Paint floor…` through the backing `regionId`, or (b) resolves its support datum through its backing surface (`level` vs `region`). Also note `geometry/rooms.ts:172–174`: `roomCeilingHeight(room.boundary, wallById)` returns `undefined` when `boundary` is empty, so `SP3` must define `ceilingElevation` for wall-less Spaces (needed by `space-section.ts` and if `overhead` is toggled to `'closed'`).

4. **The `"unless a Wall still bounds it"` Clause (`implementation-prs.md:134`) Contradicts World-Local Region Footprints and Wall Base Rules:**
   - Regions deliberately have **no Junctions** (`v-plan-verticality.md:935`: *"Footprints that reference Junctions — rejected; Regions are world-local"*), whereas `LayoutWall` endpoints are strictly Junctions and `LayoutWall` has **no base-elevation field** (`bottomY = floor.elevation` is hardcoded in `wall/types.ts:223`).
   - Thus a Space following a `0.3 m` Terrace Region has no Junctions for Walls to share and Walls cannot stand at `+0.3 m` unless they stand on a **Level datum**!
   - **How multilevel resolves this cleanly:** Upper floors/mezzanines with Walls belong to **Levels** (where Walls stand on the Level's datum and Spaces use the existing Junction/Wall `composeSpaceBoundary`). `SP3` then stays a **pure wall-less floor-Region Space** (matching `J10`'s Terrace and Pavilion on posts), eliminating any hybrid Region+Wall boundary composer!

5. **Live `Terrace` Tool & Format Bump Coordination:**
   - Since `V1c` (`#381`), the **Terrace** tool is already shipped in `apps/editor/src/lib/authoring/adapters/layout/region-ink-session.ts` creating standalone `LayoutRegion { role: 'floor' }` records (`docs/reference/layout.md:293`: *"No Room edit creates a Region"*), and `V1–V3` burned formats 9 → 11 → 12. Sequencing `SP3` *after* (or inside) the multilevel plan avoids an extra Layout format cutover and prevents changing `Terrace` birth semantics twice.

### C. `R` (`layout.room-unroll` — "Unroll the room") vs Multilevel

- **Planned scope (`README.md:350–354`, `implementation-prs.md:145, 160–161`, `sp-plan-open-spaces.md:539`, `v-plan-verticality.md:924`):**
  - Session-only reading (no format bump) concatenating a Space's boundary Walls via `composeSpaceBoundary` clockwise seen from inside, starting at the selected Wall (or `boundary[0]` when the Space is selected), showing each Wall's Room-side (`Inside`) face via `packages/layout-core/src/wall/development.ts`, with `virtualEdges` drawn as labelled gaps, Openings as-built, and V2 `topProfile` heights preserved.
- **Multilevel impact on `R` (low risk, two clean invariants to enforce):**
  1. **Single-level Room boundary invariant:** Because `docs/reference/layout.md:488` states *"Rooms derive within a level context"*, all boundary Walls of a Room share one `floorId` and therefore one base elevation (`floor.elevation`). `R`'s developed strip must read its vertical origin from **the Space's owning Level datum (`floor.elevation` of `room.floorId`)**, never `document.floor.elevation` or `floors[0]`. (If Walls of different base elevations ever bounded one Room, the strip baseline would step — keeping Rooms single-level preserves `R`'s flat baseline).
  2. **Wall-less `SP3` Spaces:** If `SP3` introduces wall-less floor-Region Spaces (`boundary.length === 0`), **Unroll the room** must be disabled/refused with words on wall-less Spaces.

---

## 3. SL Optimization Findings from PR `#452` (`898bbf464`) and PR `#458` (`13d3d51e0`)

Primary sources: `apps/editor/perf/sl-family/FINDINGS.md`, `apps/editor/perf/sl-family/probe.ts`, `apps/editor/perf/sl-family/variants/audit.ts`, `docs/reference/layout.md:444–455`, `docs/README.md:94–112`, `packages/layout-core/src/plan/section/visibility*.ts`, and `apps/editor/src/lib/authoring/stage/section/section-*.ts`.

### A. Reusable Derived Geometry & Compile-Context Caching

1. **What is already cached and retained in production:**
   - **Canonical compiler session (`packages/layout-core/src/geometry/session.ts`, `reuse.ts`, `delta.ts`):** `LayoutCompileSession` + `LayoutCompileReuse` retains per-entity compiled units (`walls`, `junctions`, `roomSources` + `WeakMap<CompilerRoomSource, RetainedRoom>`, `regions`, `objects`, `retainedFloor`, `retainedDocAabb`). Uses O(1) `CowDocumentDelta` reference checks when available, `sameAuthored` (`Object.is`) structural fallback otherwise, `WeakMap` historical snapshot restore for constant-root-work Undo/Redo, and synchronous `withLayoutCompileSession` binding for precision planners.
   - **Plan retainer (`packages/layout-core/src/plan/representation/retainer.ts`):** `createPlanRetainer` retains generation-independent `PlanEntry` placements per source inside `PersistentMap` (`O(1)` `fork`), checking exact consumed fields (`wallUnchanged`, etc.) with zero allocations on untouched sources (`Plan (SL1)` takes only **0.9–3.1 ms** even on the 213-wall `wide` fixture!).
   - **Section evaluation memo (`apps/editor/src/lib/authoring/stage/section/section-evaluation.ts`):** `createSectionEvaluator` holds a 4-entry LRU keyed by `(geometry reference, generationId, sectionParameterKey)` and **normalizes `reveal` to effective IDs** (`outside-depth` / `outside-crop` / unknown only). Selecting an already-`included` source reuses the `reveal: []` base result instead of re-evaluating Section; `WeakMap<SectionEvaluation, { xrayIds, index }>` (`section-pick.ts:65`) caches the pick grid per evaluation.

2. **The O(document) bottleneck uncovered by the SL depth-sweep & 4-bucket audit (`FINDINGS.md:251–345`, `variants/audit.ts`):**
   - Synthetic Section fixtures originally used `depthMeters = diagonal / 2` (13 m on `wide` → 153–176 ms). Sweeping to realistic **1–2 m** section depth dropped classification to **0.1–0.3 ms** (10–58 pairs), exposing a **~15 ms depth-independent `O(document)` floor** in `evaluateLayoutSection` (`evaluate.ts:177–370`):
     - Every call re-collects and sorts all compiled sources across the whole building, rebuilds `legJoinsByWall`, measures membership, and reconstructs 3D `SectionFace`s from semantic Wall strips/bands.
     - Worse, at 1 m depth on `wide`, **3,706 of 4,242 faces** of `included` walls lie completely `outside` `[ε, depth]` yet still run through `clipSectionFace` (**5.23 ms** vs **1.41 ms** for actual cut faces!) and `suppressedFaceSegments` (**7.09 ms**).
   - Meanwhile **cut-plane slicing itself is only 0.4–1.8 ms** across all 5 fixtures (`FINDINGS.md:297`), which **falsified "Plan B" (building a cached CSG/derived 3D solid per object)**.

### B. Conservative Spatial Queries, BVH / Interval Indexing & Exact Parity Requirements

PRs `#452` and `#458` landed three complementary acceleration layers alongside `layout-core`'s existing `DynamicBvh` (`world/bvh.ts`) and `createPlanBoxIndex` (`world/plan-box-index.ts`):

1. **Exact Screening Cascade & Seam-Material Invariants (`#452` commits `472effa37`, `5e6e7a7ce` — `visibility.ts`, `visibility-edges.ts`, `visibility-occluders.ts`, `visibility-dominance.ts`):**
   - **Numeric edge hashing with exact confirm (`visibility-edges.ts:46–84`):** Replaced string-allocated keys with 32-bit FNV-1a `edgeHash` over `1e7`-quantized coords as a bucket selector, confirmed by `edgeMatches` and per-source projected-`u` buckets padded on both insert and query by `SUPPRESSION_BUCKET_PAD = 2e-7` (fixing a 1-ULP clip reconstruction miss at `u = -1.66e-16`).
   - **Interior seams are material (`visibility-occluders.ts:350–409`, `docs/reference/layout.md:447–449`):** Coplanar tiled faces of one source/side share interior seams. `openSides` (`1|2|4|8` bitmask) enables strict box-side separation (`box.maxU <= minU + 0.5e-9`) *only* on sides where no interior seam reaches within `1.5e-9` (`1e-9` interior eps + `0.5e-9` strip), including tilted seams.
   - **Dominated back-face culling (`visibility-dominance.ts:85–120`):** Parallel Wall front/back faces projecting to the identical polygon (`1e-12` vertex match) drop the far face *only* if `nearDepth <= farDepth - 1e-6` at every vertex **and** `coversInterior(near, far)` holds (near face carries every interior seam of the far face).
   - **Commutative `1e-9` span union & exact `[0, 1]` early exit (`visibility.ts:39–65`):** Hidden parameter intervals merge within `1e-9` regardless of insertion order; traversal aborts *only* when `spans.length === 1 && start <= 0 && end >= 1` (snapping a `5e-8` near-full span shifted emitted endpoints and was reverted in `5e6e7a7ce`).

2. **Flat Typed-Array 2.5D SAH-BVH for Occluders (`#458` — `visibility-occluder-index.ts`):**
   - Built once per evaluation when `occluders.length >= 24` (below 24, build exceeds linear scan).
   - All nodes stored in flat `Float64Array` / `Int32Array` arrays (`capacity = 2 * count + 1`, zero heap node objects, zero per-query allocations), 8-bin SAH over `(u, v, wMin)`, `LEAF_SIZE = 6` insertion-sorted front-to-back by `wMin`.
   - Stack traversal visits nearer child (`nodeW`) first, pruning a subtree when `nodeW >= wMax - 1e-6 + 1e-12` or `(u, v)` boxes are disjoint.
   - **Result:** Occluder visits drop ~100× on `wide`; classifier `102.2 → 30.3 ms` (**3.37×**), end-to-end `evaluateLayoutSection` on `wide` `207–291 → 135–152 ms` (**1.5–1.9×**), **0 bit-level mismatches**; never regresses on small fixtures (unlike a uniform-grid occluder prototype that ran `0.4–1.6×` on small sheets and was rejected, `FINDINGS.md:199–201`).

3. **Uniform `(u, v)` Fragment Pick Grid + Proven Perspective Radius Bound (`#458` — `section-pick-index.ts`, `section-pick.ts`):**
   - Uniform grid (`cellSize = clamp(sqrt(spanU * spanV / N), 0.25, 4)`, `SPILL_CELLS = 64` always-checked spill list for room-wide fills), **closed on both ends** with `LATTICE_EPSILON = 1e-9 * scale` padding on both insert and query (`section-pick-index.ts:297–331`).
   - **Analytically proven radius, never a heuristic multiplier (`section-pick.ts:79–174`, `docs/reference/layout.md:451–455`):** `sectionPickRadiusMeters` proves `‖P(p) − P(q)‖_css ≥ (focal · planeDistance / (wMax · distMax)) · ‖p − q‖` over the 4 corners of `face ∪ extent` directly from `ViewportEvaluation`'s `projectionMatrix` and `viewProjectionMatrix` (verified across 147,636 queries: tightest empirical ratio was `1.0017×` the floor, never `< 1`).
   - **Explicit domain-of-validity guard & exact fallback (`395eacf1f`):** The `f·h / (wMax·distMax)` bound holds **only** for `evaluation.projectionKind === 'perspective-3d'` with `wMin > 0` and `planeDistance > 1e-12 * distMax` (in orthographic views, an edge-on sheet has zero `v` speed regardless of `h`). Whenever unproven or `radius >= span`, `sectionPickCandidateAt` falls back to `sectionPickCandidatesLinear` — **never a guessed `1.5×` factor**.
   - **Result:** **18.2–41.9×** faster pointer picks (`wide`: `1281.8 → 70.4 µs`, `curved`: `328.0 → 7.8 µs`), bit-identical `distanceCss`, fragment, layer, and local point.

### C. Exact Differential Verification Patterns Established (`docs/README.md:94–112`)

1. **Frozen verbatim pre-change code in CI (`packages/layout-core/tests/__fixtures__/section-classify-898bbf464.ts` + `layout-section-occluder-index-differential.test.ts`):**
   - Literally freezes `898bbf464`'s `classifySectionEdges` with only imports/export renamed, and tests 40 random convex-occluder seeds, 20 tessellated seam-tile seeds on the `1e-9` merge boundary, and degenerate BVH trees (64 identical boxes, 1 huge covering occluder + 200 tiny ones).
   - Asserts **piece-for-piece emission order and `Object.is` on every coordinate and depth** (`layout-section-occluder-index-differential.test.ts:76–88`) — no sorting, no epsilon tolerance. Loosening the BVH prune margin immediately fails 2 of the 3 suites.
2. **Structural single-predicate sharing + fallback differential (`section-pick-index.test.ts`):**
   - Both `SectionPickIndex.query` and `sectionPickCandidatesLinear` call the **one** `pickOnFragment` and the **one** total-order `rankOf` (`layer desc, distanceCss asc, sourceId asc, emissionOrder asc`), then sweep 529 positions × 3 poses + cell boundaries + coarse 44 px tolerance + direct random-pair checks of the Lipschitz bound inequality.
3. **Mutation-checked regressions (`395eacf1f`, `docs/README.md:111`):**
   - Caught a subtle false-green test: testing the `WeakMap` x-ray cache across two separately constructed `SectionEvaluation` objects passed even when the `xrayIds` check was deleted! Fixed by mutating `xrayIds` against **one** `SectionEvaluation` instance and confirming deletion fails the test.
4. **Scoped cross-representation geometric certification (`N13` — `section-n13.test.ts` + `n13-geometry.ts`):**
   - Compares SL3b analytic cut polygons against SL2 mesh-section caps (`mesh-plane-section.ts`) on `L_ε` (`w = 1e-4 m`) using adaptive boundary subdivision (`certifyWithin <= 2τ`, `τ = 5e-5 m`) and symmetric-difference area — while explicitly documenting (`docs/README.md:101`, `FINDINGS.md:359`) that **N13 certifies `cut` caps only**, never `projected`, `hidden`, occlusion, or picking.

### D. Deferred SL Items NOT to Over-Absorb vs Inexpensive Seams Multilevel SHOULD Adopt

#### Do NOT Over-Absorb into Multilevel
1. **SL "Plan A" per-object cached 3D section shell & coplanar convex face merging (`FINDINGS.md:323–330`):** Targets 4 m Section cuts on 213-wall sheets (`32.6 ms → 8–15 ms`), carries unresolved geometric risks at non-convex joins and T-junctions, and is completely independent of multilevel authoring/data model.
2. **Unreviewed `convex + seam-union` occlusion predicate (`FINDINGS.md:235, 357`, pinned at `1303d35ed`):** Saves ~5.8 ms at 13 m depth and <0.2 ms at realistic 1–2 m depth; belongs to its own focused Section review if ever needed.
3. **SL1/SL2 `mesh-plane-section.ts` 4 ms cap-rebuild rewrite (`sl-plan-slice.md:547–556`):** Owner-sanctioned on 2026-11-17 to stay off the drag frame (120 ms settle + 250 ms regression ceiling).
4. **Falsified / shelved directions (`FINDINGS.md:195–213, 332–340`):** Derived per-object 3D solids ("Plan B"), incremental Section visibility (loses on oblique cuts where churn > output), axis-aligned Liang–Barsky fast paths (breaks last-ULP seam parity), allocation-free scratch classifier (0 speedup), and global layered 2D coverage.

#### Inexpensive Seams Multilevel SHOULD Adopt Up Front
1. **Level-keyed / `[bottomY, topY]` broad-phase partitioning (`O(active level/band)`, never `O(building)`):**
   - `FINDINGS.md:267–270, 298–306` demonstrated that scanning every building entity when a view/operation addresses one cut or slab creates an `O(document)` floor. Multilevel multiplies total walls/rooms/regions by storey count `K`. Partitioning topology gates, `spacePlacementIssues` (`I7`), `spaceAtPoint`, Plan candidates, and `LayoutCompileReuse` by `floorId` (plus cheap `[bottomY, topY]` / slab AABB rejection before face generation in `evaluateLayoutSection`, which *already* resolves `floors = floorElevations(compiled)` by `wall.floorId` in `evaluate.ts:161–165`!) keeps per-storey edits and cuts `O(storey)`.
2. **Per-Level `LayoutCompileReuse` (`packages/layout-core/src/geometry/reuse.ts:156, 242`, `region-compile.ts:172–180`):**
   - Today `LayoutCompileReuse` holds a single `retainedFloor: RetainedCompiledFloor | null` (`reuse.ts:242`) and `compileRegions` keys every region on `document.floor.id, document.floor.elevation` (`region-compile.ts:173–174`). Replacing `retainedFloor` with `Map<floorId, RetainedCompiledFloor>` and keying each Wall/Room/Region solely on **its own `floorId` datum** ensures editing Level 2 reuses 100% of Level 1's compiled geometry, meshes, and `createPlanRetainer` entries by reference.
3. **Proven Per-Elevation Projection Bounds + Exact Fallback (`section-pick.ts:119`, `docs/README.md:103–105`):**
   - In 3D perspective, storeys at different `Y` elevations have different CSS-px-per-metre scales (`1/w` varies with elevation relative to the eye). Any multi-level 3D pick or snap radius on elevated level planes should derive its bound from `ViewportEvaluation` for that level's plane `Y = floor.elevation` (and fall back to exact ray–plane intersection when `wMin <= 0` or edge-on), never a single datum's scale or heuristic multiplier.
4. **Single-Level Bit-Exact Differential Gate (`docs/README.md:98–100`, `T-P1` / `T-R1` / `#458` precedent):**
   - Commit a differential test proving that a 1-level document under the multilevel schema produces `Object.is` / byte-identical compiled Walls, Junctions, Rooms, Regions, `layout.plan@1`, and `layout.section@1` outputs to the pre-multilevel single-floor baseline.


## 2026-11-29T18:15:05.647322Z · user → Orchestrator




## 2026-11-29T18:18:47.225354Z · Editor Render, Stage & Authoring Auditor → Orchestrator

# WIP Read-Only Multi-Level Code Audit (`apps/editor/src/lib/**` + `tools/metrics/budgets.json`)

Worktree audited (strictly read-only, zero modifications):
`/Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan`

---

## 1. Coverage Status (Clean Continuation Handoff)

### A. Fully Read & Line-Audited
1. **Metrics & Schema Context:**
   - `tools/metrics/budgets.json` (L1–1333), `tools/metrics/metrics.ts` (L1–538)
   - `packages/layout-core/src/geometry/types.ts` (L1–669 — verified `CompiledLayoutGeometry`)
2. **`apps/editor/src/lib/layout/**` (100% — all 13 files):**
   - `wall-mesh-types.ts`, `wall-mesh-standalone.ts`, `wall-mesh-room.ts`, `wall-mesh-sections.ts`, `wall-mesh-top.ts`, `wall-mesh-corners.ts`, `wall-mesh-emit.ts`, `wall-mesh-geometry.ts`, `wall-cutaway-seams.ts`, `wall-face.ts`, `wall-unfold.ts`, `wall-unfold-pick.ts`, `wall-unfold-opening-drag.ts`.
3. **`apps/editor/src/lib/render/**` (Core layout, clip, materials, environment, lighting, shadows, artwork, models):**
   - `layout-wall-representation.ts`, `layout-room-representation.ts`, `layout-region-representation.ts`, `layout-object-representation.ts`, `wall-geometry-adapter.ts`, `layout/region-mesh-builder.ts`, `layout/GroundPlinth.svelte`, `layout/RoomPortal.svelte`, `layout/door-frame.ts`, `layout/scene-surface-look.ts`, `layout/surface-look.ts`, `layout/wall-material-factory.ts`, `render-layers.ts`, `render-identity.ts`, `clip/slice-clip-mask.ts`, `materials/target-analysis.ts`, `materials/inspection-world.ts`, `materials/inspection-subject.ts`, `WorldEnvironment.svelte`, `world-environment.ts`, `stage-neutral-lighting.ts`, `shadow-invalidation.ts`, `resources/light-store.ts`, `scene-artwork-representation.ts`, `artwork/artwork-geometry.ts`, `scene-light-representation.ts`, `scene-light-description.ts`, `scene-form-support.ts`, `models/scene-model-support.ts`.
4. **`apps/editor/src/lib/visitor/**` & Public Route (100%):**
   - `VisitorLayoutShell.svelte`, `VisitorPreviewSurface.svelte`, `VisitorCameraDirector.svelte`, `VisitorExploration.svelte`, `VisitorEntities.svelte`, `VisitorEntityGroups.svelte`, `visitor-cold-runtime.ts`, `visitor-camera-route.ts`, `room-presentation.ts`, `src/routes/p/[publicationId]/+page.svelte`.
5. **`apps/editor/src/lib/authoring/stage/**` & `lib/authoring/layout/**` (Core Stage, Plan, Section `SL3`, Slice, Cutaway, Lift, Height Sheet, Measure, Eraser, Picking):**
   - `accepted-read.ts`, `source-admission.ts`, `stage-facade.ts`, `camera-session.ts`, `facade/plan-view.ts`, `facade/selection-pick.ts`, `plan-parameters.ts`, `readings/plan-parameters.svelte.ts`, `paper-plan.ts`, `paper-marks.ts`, `paper-scene.ts`, `paper-selection.ts`, `room-labels.ts`, `stage-grid.ts`, `stage-pick.ts`, `stage-height-sheet.ts`, `stage-measure.ts`, `stage-eraser.ts`, `lift-ink.ts`, `shell/StageCanvas.svelte`, `shell/StagePaper.svelte`, `shell/StageGrid.svelte`, `shell/StageMatGround.svelte`, `shell/StageWallDevelopment.svelte`, `shell/StageHeightSheet.svelte`, `route/stage-viewport.svelte.ts`, `route/stage-content-bounds.svelte.ts`, `route/stage-height-state.svelte.ts`, `readings/unfold-host.svelte.ts`, `readings/lift-host.svelte.ts`, `readings/slice-host.svelte.ts`, `readings/cutaway-host.svelte.ts`, `section/*` (all except `paper-section.ts`, `section-pick-index.ts`), `slice/slice-cut.ts`, `slice/slice-reading.svelte.ts`, `slice/slice-draw.svelte.ts`, `cutaway/*` (all), `layout/interior-lift-store.svelte.ts`, `layout/plan-pick-provider.ts`, `layout/plan-pick-geometry.ts`, `layout/opening-faces.ts`.
6. **`apps/editor/src/lib/authoring/adapters/layout/**` (Core adapter, Ink, Snapping, Precision, Cards, Regions, Openings, Space create):**
   - `layout.adapter.ts`, `layout-contributions.ts`, `layout-subjects.ts`, `layout-marks.ts`, `layout-card-actions.ts`, `LayoutCardFields.svelte`, `LayoutRegionCard.svelte`, `LayoutRoomCard.svelte`, `precision.ts`, `precision-facts.ts`, `precision-planners.ts`, `instrument.ts`, `adapter-support.ts`, `stage-pointer.ts`, `snap.ts`, `ink.ts`, `ink-session.ts`, `ink-targeting.ts`, `chain.ts`, `drawing-planners.ts`, `opening-placement-session.ts`, `opening-gesture-session.ts`, `space-create-session.ts`, `region-ink-session.ts`, `region-gesture-session.ts`, `region-planners.ts`, `region-resting.ts`, `region-section.ts`, `wall-top-frame.ts`, `wall-scalar-session.ts`, `candidate-preview.ts`.
7. **`apps/editor/src/lib/authoring/adapters/scene/**` & `lib/authoring/scene/**` (Core Placement, Support/Occlusion, Marks, Footprints, Pick Source):**
   - `support-occlusion.ts`, `pointer-support.ts`, `room-membership.ts`, `placement-binding.ts`, `scene-session.ts`, `object-mark-session.ts`, `scene-contributions.ts`, `shape/draw-session.ts`, `scene/plan-scene-footprint.ts`, `scene/plan-scene-hit.ts`, `scene/scene-pick-source.ts`.

### B. Remaining Uninspected Areas (Exact Files for Continuation, with Grep Hits Already Located)
1. **Artwork Authoring (`lib/authoring/artwork/**` & `stage/route/stage-artwork-interaction.svelte.ts`):**
   - Files to read: `artwork/artwork-authoring.svelte.ts` (grep hit L172 `snapshot.domain.datumMeters`), `artwork/artwork-hanging.ts` (grep hit L60, L65 `eyeY = datumMeters + ARTWORK_EYE_LINE_METERS`), `artwork/ArtworkCard.svelte` (grep hit L47 `datumMeters`), `artwork/artwork-host.svelte.ts` (grep hit L36 `datumMeters`), `artwork/artwork-placement.ts`, `artwork/artwork-wall-move.ts`, `stage/route/stage-artwork-interaction.svelte.ts` (grep hits L256, 266, 310, 363 `snapshot.domain.datumMeters`).
2. **Light Fixture Mounting & Ceiling/Overhead Support (`lib/authoring/adapters/light/**`, `lib/authoring/look/fixture-placement.ts`, `lib/content/fixtures.ts`):**
   - Files to read: `adapters/light/light-placement-session.ts` (grep hits L100, 110, 202, 228, 291, 401, 448, 455, 475, 486, 516 `datumMeters`), `adapters/light/light-gesture-session.ts` (grep hits L129, 136, 170, 187, 192 `datumMeters`), `adapters/light/light-guides.ts` (grep hits L90, 156, 162, 167 `datumMeters`), `adapters/light/light-marks.ts` (grep hit L28 `datumMeters`), `adapters/light/LightCardFields.svelte` (grep hit L98 `datumMeters`), `look/fixture-placement.ts`, `look/light-presentation.ts` (grep hits L132–161 `datumMeters`), `look/light-recipes.ts`, `look/light-aim.ts`, `look/aim-through-windows.ts`, `content/fixtures.ts`. (Note: `rg` confirmed `queryOverheadSupports` / `overheadSupportSnapshotOf` is NOT currently called anywhere in `apps/editor/src` — only in `packages/layout-core` tests! Must verify `look/fixture-placement.ts` & `light-placement-session.ts` to see how ceiling/wall lights mount today!)
3. **Surface Finishes, Paint & Align (`lib/authoring/look/**`, `stage/stage-painter.ts`, `stage/shell/StageFinishAlign.svelte`):**
   - Files to read: `look/finish-authoring.svelte.ts` (grep hits L756, 839 `levelId: snapshot.domain.layoutLevelId`), `look/finish-library.svelte.ts` (grep hit L675 `layoutLevelId`), `look/colour-coat-port.ts` (grep hit L62 `layoutLevelId`), `look/finish-card.svelte.ts`, `look/finish-align.svelte.ts`, `look/align-chart.ts`, `look/paint-pick.ts`, `stage/stage-painter.ts`, `stage/shell/StageFinishAlign.svelte`, `look/appearance/world-sample.ts` (grep hits L60–120 `datumMeters`), `look/sky/sky-host.svelte.ts` (grep hit L50 `datumMeters`).
4. **Shell Chrome, Cards, Index Hierarchy, Unfold Gestures, Camera/Experience & Workspace Ownership:**
   - Files to read:
     - `apps/editor/tests/lib/authoring/integration-ownership.manifest.ts`
     - `lib/authoring/workspace/escape-ladder.ts` (`ESCAPE_LADDER` at L3–85), `lib/authoring/workspace/region-ownership.ts` (`REGION_KEY_OWNER` at L46–219, including `datumMeters: 'core'` at L70), `lib/authoring/workspace/lifecycle-order.ts`, `lib/authoring/workspace/protocol.ts`, `lib/authoring/workspace/host/workspace-host.svelte.ts` (grep hits L280, 341, 347, 487, 656 `datumMeters`), `lib/authoring/workspace/host/wiring/stage-region-models.svelte.ts` (grep hit L77 `datumMeters`).
     - `lib/authoring/world-toolbar/WorldToolbar.svelte`, `InkPlate.svelte`, `SlicePlate.svelte`, `registry.ts`.
     - `stage/shell/EditorCard.svelte`, `EditorHead.svelte`, `EditorHeadLocation.svelte`, `EditorIndex.svelte`, `EditorIndexWorld.svelte`, `world-index-model.ts`, `index-labels.ts`.
     - `stage/stage-handles.ts`, `stage/stage-session.ts`, `stage/host-acceptance.ts`, `stage/semantic-selection.ts` (grep hit L174 `layoutLevelId`), `stage/selection-requalification.ts`, `stage/route/stage-selection-view.ts` (grep hit L493 `Datum` fact!), `stage/route/stage-unfold-gestures.svelte.ts` (grep hits L82, 164, 177, 185, 289, 370, 480, 530, 595, 606, 776, 796 `datumMeters` & `layoutLevelId`), `stage/route/stage-input.svelte.ts`, `stage/route/stage-keyboard.ts`, `stage/route/stage-shell-commands.ts`, `stage/route/stage-shell-selection.ts`, `stage/route/stage-shell-state.svelte.ts`.
     - `experience/experience-level-authoring.svelte.ts`, `experience/experience-controller.svelte.ts` (grep hits L337–340, 373, 610, 811 `datumMeters`), `experience/experience-view-authoring.ts` (grep hit L337 `ports.datumMeters() + framing.eyeHeightMetres`), `experience/experience-host-ports.svelte.ts` (grep hits L25, 41 `datumMeters`), `camera/editor-camera-framing*.ts`.
     - Remaining minor `adapters/layout/*` gesture sessions (`wall-gesture-session.ts` L650/838/858/922, `junction-gesture-session.ts` L256/321/355/462/550, `curve-gesture-session.ts` L177/197/308/437/514, `round-room-gesture-session.ts` L152/210/224/238, `open-side-gesture-session.ts` L297, `room-gesture-session.ts` L126, `opening-repeat.ts` L211, `LayoutOpeningRepeat.svelte` L255, `round-room-card-actions.ts` L52) and `adapters/scene/*` (`scene.adapter.ts` L87/222, `candidate-presenter.ts` L146–281, `group-preview.ts` L44–45, `shape/upright-sheet.ts` L20–49, `object-mark-form-geometry.ts` L50, `object-card.ts`).

---

## 2. File-by-File, Line-Referenced Audit Findings

### Section I — `apps/editor/src/lib/layout/**` (3D Mesh Builders, Cutaway Seams, Unfold)

- **`lib/layout/wall-mesh-standalone.ts`**
  - **Existing seam (L90–94, L170–178, L478–479, L515, L528, L574–575, L612–613):** Accepts explicit `floorElevation: number` per Wall; extrudes solid spans, Opening reveals/lintels/sills, Junction bridges, resolved surfaces, and keels at `floorElevation + bandLo .. floorElevation + bandHi`.
  - **Single-floor assumption (L467–589):** Assumes all incident legs of a `CompiledJunction` share one `floorElevation` (`CompiledLegJoin.bands` and `CompiledJunctionSurface.bands` are floor-local `0..height`, not world Y). Cross-floor junction sharing is impossible (which aligns with per-floor planar graphs).
- **`lib/layout/wall-mesh-sections.ts`**
  - **UV datum reset across stacked storeys (L224–236, L439–442):** Vertical surface UV `v` is floor-local height above `floorElevation` (`v = 0` at each floor's base, not world Y). Two exterior brick/tile walls stacked on Floor 0 (`0m`, height `3.1m`) and Floor 1 (`3.1m`) will have a visible horizontal texture seam at `3.1m` unless Finish UV offset compensates or world-Y UVs are opted into.
- **`lib/layout/wall-cutaway-seams.ts`**
  - **LATENT NON-ZERO ELEVATION BUG (L94–96, L462–466, L500–504):**
    - `minY = input.stubTopY - SEAM_EMBED_METERS` and `maxY = Math.min(cutTop, wallTop(otherWall, otherElevation))` are **world Y**, whereas `otherJoin.bands` and `cutJoin.bands` passed into `intersectBands(otherJoin.bands, cutJoin.bands, minY, maxY)` (L500, L504) are **floor-local** (`[0, wall.height]`)!
    - On any floor with `elevation > wall.height` (e.g., Floor 1 at `+3.2m`, `stubTopY = 4.2m`, `bands = [0, 3.0]`), `bottom = max(0, 4.19) = 4.19 > top = min(3.0, 6.2) = 3.0`, producing **empty bands** and dropping cutaway junction seam caps!
    - Also `wallTop` (L94) computes `elevation + wall.height` without `compiledWallTopPeak` (truncates sloped/gable walls).
- **`lib/layout/wall-face.ts`**
  - **Existing seam (L91–138):** `wallFaceFrame` reads `wall.bounds3` (already world-space Y). `wallSheetFaceFrame` (L145–183) takes explicit `floorY: number`.
- **`lib/layout/wall-unfold.ts` & `lib/layout/wall-unfold-pick.ts`**
  - **Default `floorY = 0` fallbacks:** `wall-unfold.ts:183` (`wallUnfoldTopPoint(..., floorY = 0)`) and `wall-unfold-pick.ts:244` (`const floorY = options.floorY ?? 0`). Safe only if all callers pass the Wall's own floor elevation (currently callers pass global `datumMeters` — see `StageWallDevelopment.svelte` below!).

---

### Section II — `apps/editor/src/lib/render/**` & `apps/editor/src/lib/visitor/**`

- **`lib/render/layout-wall-representation.ts`**
  - **Existing multi-floor seam (L351–433):** Retains `WallEntry` by `meshKey = ${wall.cacheKey}\0${endKeys}`. Uses `diffCompiledWalls(previousGeometry, geometry)` (`patch.elevation` at L359) and `elevationByFloor = new Map(geometry.floors.map(...))` (L390–392, L409) on full updates. Undo/Redo works cleanly *provided* `wall.cacheKey` in `@portfolio/layout-core` hashes the owning floor's `elevation`.
  - **Cutaway seam floor lookup (L497–505):** Passes `elevationOf = (floorId) => elevationByFloor.get(floorId) ?? 0`, which triggers the `wall-cutaway-seams.ts` world-vs-local band bug above whenever `elevation !== 0`.
- **`lib/render/layout-room-representation.ts`**
  - **Existing seam (L284–317):** Places `VisitorFloor` at `y = room.floorElevation` (`FrontSide`, normal `+Y`) and `VisitorCeiling` at `y = room.ceilingElevation` (`FrontSide`, normal `-Y`). Retains by `roomGeometryKey` (includes `room.floorElevation`, `room.ceilingElevation`).
  - **Multi-level slab gap (L284–317):** `VisitorFloor` is a zero-thickness single-sided (`FrontSide`) polygon facing `+Y`. If an upper-floor Room cantilevers/overhangs beyond Floor 0, or sits above a Floor 0 Space marked `open-to-sky`, looking up from below sees **straight through the invisible underside of the upper Room's floor** into the upper Room!
- **`lib/render/layout-region-representation.ts`**
  - **HARDCODED `floors[0]` BUG (L152, L158–160):**
    - L152: `const datum = geometry.floors[0]?.elevation;`
    - L160: `const biased = region.role === 'floor' && region.topY === datum;`
    - Only Regions coplanar with `floors[0]` receive `datumTop` `polygonOffset` (`-1, -1`) and `renderOrder = 1`! Any floor-role Region sitting at Floor 1/2's datum (`topY === floor1.elevation !== floors[0].elevation`) gets `biased = false` and **z-fights** with `VisitorFloor` on upper/lower levels. Also `previous.cacheKey === region.cacheKey` (L158) skips updating `biased` if floor elevation changes without changing `region.cacheKey`.
- **`lib/render/WorldEnvironment.svelte`, `lib/render/world-environment.ts`, `lib/render/resources/light-store.ts`, `lib/render/shadow-invalidation.ts`**
  - **Enclosure & reflection probes:** Verified across `lib/render/**` — there is **no room-enclosure reflection probe or per-room PMREM cubemap switching** in world rendering (`PMREMGenerator` is only in `render/materials/inspection-lighting.ts` for isolated material sphere preview). World environment uses one global procedural Sky + hemisphere/sun rig (`WorldEnvironment.svelte`) + authored `PointLight`/`SpotLight` (`scene-light-representation.ts`).
  - **Ground disc occludes basements / tracks single `groundY` (`WorldEnvironment.svelte:49, 165`):** Renders a massive ground disc at `position.y = groundY - 0.05` (`default groundY = 0`). `StageCanvas.svelte:449` binds `groundY={datumMeters}`. If `datumMeters` moves up to Floor 2 (`+6.4m`), the sky ground disc rises to `+6.35m` and slices through Floor 0 and Floor 1! If `groundY = 0`, any Basement (`elevation < 0`) lies beneath the opaque ground disc!
  - **Sun shadow box (`world-environment.ts:104–166`, `StageCanvas.svelte:411–414, 493`):** Uses `snapshotBounds` (`geometry.bounds`, which spans all floors' `bounds3` if `layout-core` aggregates them) merged with `datumMeters`.
  - **Lift shadow layer (`render-layers.ts:28`, `light-store.ts:103, 113, 143`):** `LIFTED_RENDER_LAYER = 3` is enabled on Point, Spot, and Sun shadow cameras so lifted ceilings/roofs keep casting interior shadows.
- **`lib/render/scene-artwork-representation.ts`**
  - **3D rendering is world-space (L150–260):** Uses `entity.position`, `entity.rotation`, `entity.widthMeters`, `entity.heightMeters` directly in world space (no `y = 0` assumption in the renderer itself).
- **`lib/visitor/VisitorLayoutShell.svelte`, `lib/visitor/VisitorPreviewSurface.svelte`, `lib/render/layout/GroundPlinth.svelte`, `routes/p/[publicationId]/+page.svelte`**
  - **Visitor isolation (`AGENTS.md` Invariant 4):** Cleanly isolated; `VisitorLayoutShell.svelte:76–83, 279` builds `floorElevations = new Map(geometry.floors.map(...))` and places `RoomPortal` door frames at `floorElevations.get(wall.floorId) ?? 0`.
  - **THREE HARDCODED `y ≈ 0` GROUND MESHES IN VISITOR:**
    1. `VisitorPreviewSurface.svelte:390`: Studio/Paper ground plane hardcoded at `position={[0, -0.02, 0]}`.
    2. `VisitorPreviewSurface.svelte:395`: `<WorldEnvironment {sky} bounds={geometry.bounds ?? null} />` omits `groundY` (defaults to `0`, ground disc at `-0.05`).
    3. `VisitorLayoutShell.svelte:28, 261–263` + `GroundPlinth.svelte:10`: Default `showPlinth = true` renders a radius-22m cylinder at `position={[0, -0.08, 0]}`! Slices through any basement (`elevation < 0`) and floats detached below elevated ground floors (`elevation > 0`).

---

### Section III — `apps/editor/src/lib/authoring/stage/**` & `lib/authoring/layout/**`

- **`stage/accepted-read.ts` (L24–26) & `stage/source-admission.ts` (L103–105, L130–131)**
  - **Root single-level bottleneck in Stage:**
    - `StageDomainRead` defines singular `readonly layoutLevelId: string` (`envelope.units.layout.data.floor.id`) and singular `readonly datumMeters: number` (`layoutDatumElevation(runtime.geometry)` -> `floors[0]?.elevation ?? 0`).
    - Every Stage consumer (`StageCanvas`, `StagePaper`, `StageMatGround`, `StageGrid`, `StageHeightSheet`, `StageWallDevelopment`, `plan-view`, `slice-host`, `camera-session`, and all 4 domain adapters) reads this single `snapshot.domain.datumMeters` and `snapshot.domain.layoutLevelId`!
- **`stage/stage-facade.ts` (L434–438, L488–492) & `stage/camera-session.ts` (L265)**
  - Passes `snapshot.domain.datumMeters` as `displayGroundYMeters` to `camera.rebaseSource` / `@portfolio/camera-core` session initialization (turntable orbit ground & Plan target plane). Switching active floor will need an explicit Camera datum/focus transition rule without violating Invariant 1 (`@portfolio/camera-core` authority).
- **`stage/shell/StageMatGround.svelte` (L6–10, L63–66, L81, L96, L106)**
  - **CRITICAL 3D OCCLUSION HAZARD:** Renders an **opaque, depth-writing (`depthWrite = true`) ground plane** across the entire camera reach at `y = datumMeters - 0.004`!
  - If `datumMeters` tracks an active upper floor (e.g. Floor 1 at `+3.2m`), `StageMatGround` **completely buries and hides Floor 0 in 3D**! If `datumMeters` stays at `0`, any **Basement (`elevation < 0`) is buried underneath `StageMatGround`**!
- **`stage/shell/StageWallDevelopment.svelte` (L39, L190, L203–204, L252, L274–278, L313, L340, L381) & `stage/readings/unfold-host.svelte.ts` (L24) & `StageCanvas.svelte` (L514)**
  - **UNROLL / UNFOLD MULTI-LEVEL BUG:** Uses global `datumMeters` instead of resolving `wall.floorId -> floor.elevation`! Unrolling a curved/closed Wall on Floor 1/2 teleports its unfolded sheet, hinge, pin, elevation grid, and wireframe vertically to `datumMeters`!
- **`stage/facade/plan-view.ts` (L92, L129, L143), `stage/plan-parameters.ts` (L18–21), `stage/paper-plan.ts` (L740, L875–898), `stage/paper-scene.ts` (L126–157, L298–343), `stage/room-labels.ts` (L8–78)**
  - **Paper Plan multi-level collisions:**
    1. `plan-parameters.ts:21`: `PLAN_DEFAULT_DEPTH_METERS = 100`! Cutting Floor 2 (`+6.4 + 1.2 = +7.6m`) looks **100m downward** (`lowerElevation = -92.4m`), projecting **every lower floor's walls, openings, room floors, and regions** onto Floor 2's Paper Plan!
    2. `paper-plan.ts:875–898`: Stamps **ALL Scene entity footprints** at `elevationMeters: options.datumMeters ?? 0` with **zero vertical-band or floor filtering**! Furniture on Floors 0, 1, and 2 all draw superimposed in Plan.
    3. `paper-scene.ts:298–343`: Draws Paper fills/lines with `depthTest: false`, sorted only by `PAPER_LAYER` (`10..60`), ignoring `elevationMeters` within a treatment.
    4. `room-labels.ts:15–35` & `stage-viewport.svelte.ts:279–290`: Emits labels for **all `geometry.rooms` across all floors**; in Plan, 2D overlap culling (`projectRoomLabels`, L54–76) keeps earlier rooms in array order, so **Floor 0 room labels suppress Floor 1/2 room labels above them**!
- **`stage/stage-height-sheet.ts` (L77–79, L109–111, L214–216) & `stage/shell/StageHeightSheet.svelte` (L88, L136–138, L347) & `stage/route/stage-height-state.svelte.ts` (L1–119)**
  - Clamps `heightMeters` to `>= 0` (`finiteNonNegative`) and **drops all ticks with `heightMeters < 0`** (`mergeStageHeightTicks`, L215). Cannot represent basement levels or sunken slabs below datum.
  - `StageCanvas.svelte:386`: Height Sheet 3D plane indicator sits at `datumMeters + heightMeters`.
- **`stage/slice/slice-cut.ts` (L216–226)**
  - **LOWER CLIP BUG:** `return { kind: 'level', cutY, lowerY: lowerY > datumMeters ? lowerY : null };` (L224) forces `lowerY = null` whenever `lowerY <= datumMeters`! Even if `datumMeters` is set to Floor 2 (`+6.4m`), you cannot enable a lower clip plane at `+6.4m` to isolate Floor 2 from Floors 0–1 in 3D!
- **`stage/section/section-dimensions.ts` (L67–75, L251–269, L325–329, L411) & `stage/section/section-frame.ts` (L53–76)**
  - **SECTION (`SL3`) DIMENSION BUG:**
    1. Emits only a single `±0.00 m` datum mark at `v = 0` (`section-dimensions.ts:68, 411`); ignores other `geometry.floors` datums.
    2. `wallMarks` (L251–269) and `openingMarks` (L325–329) call `elevationMark(u, v)` (`[u, 0] -> [u, v]`), measuring Wall heights and Opening sill/head heights **from `v = 0` (Ground Floor datum)** instead of the Wall's own floor datum (`startExtent.low` / `wallFloorV`)! A `3.0m` wall on Floor 2 (`+6.4m`) reads `9.40 m`!
- **`layout/interior-lift-store.svelte.ts` (L86–103) & `stage/readings/lift-host.svelte.ts` (L1–161)**
  - `initialLiftScope` (L89–98) is 3D-aware (`room.floorElevation <= eye[1] <= room.ceilingElevation`).
  - **Multi-storey Lift limitation:** Lift only moves `room-lid` and `overhead` Regions to `LIFTED_RENDER_LAYER (3)`. When Floor 1 sits above Floor 0, lifting Floor 0's ceiling leaves Floor 1's `VisitorFloor`, Floor 1's `floor` Regions, Floor 1's Walls, and Floor 1's furniture blocking the view into Floor 0!
- **`layout/plan-pick-geometry.ts` (L370–448) & `layout/plan-pick-provider.ts` (L95, L150–174, L507–549, L591–610) & `stage/facade/selection-pick.ts` (L10–18, L129–133)**
  - **CRITICAL 3D WALL PICKING BUG (`plan-pick-geometry.ts:386–392, 414–420, 444` & `plan-pick-provider.ts:527`):**
    - `pickSurfacesOf` computes Wall 3D pick quads using **`datumMeters + span.bottomY .. datumMeters + span.topY`** (global `context.snapshot.domain.datumMeters`) instead of `elevationByFloor.get(wall.floorId)`! (Wait: double-check whether `span.bottomY` in `CompiledWallSolidSpan` is already world-Y or floor-local! Let's note: in `support-occlusion.ts:241–242`, `boxFromSpan` uses `span.bottomY, span.topY` directly as world Y! If `span.bottomY` is ALREADY world Y, then `datumMeters + span.bottomY` double-adds `datumMeters` when `datumMeters !== 0`; if `span.bottomY` is floor-local or world-Y, whenever `wall.floor.elevation !== datumMeters`, `pickSurfacesOf` places upper-floor Wall pick quads at the WRONG Y!)
    - Same bug in `cutawayCapSurfacesOf` (`plan-pick-geometry.ts:444`: `localStub = stubTopY - datumMeters`).
  - **Measure tool snap bug (`plan-pick-provider.ts:598–610`):** Snaps all Wall endpoints and Junctions to `y = context.snapshot.domain.datumMeters` instead of the Wall/Junction's own floor elevation!
  - **Overlapping Room floor pick bug (`plan-pick-provider.ts:507–549`):** `innermost` tie-breaker compares `roomArea` across all `room-floor` hits without checking whether the two rooms are on the **same elevation / `surfaceDepth`**! In 3D (or multi-floor Plan), a smaller Room on Floor 0 behind Floor 1's larger Room steals the click from Floor 1!

---

### Section IV — `apps/editor/src/lib/authoring/adapters/layout/**`

- **`precision.ts` (L390–407) & `precision-planners.ts` (L641–646)**
  - **Planner gate hardcodes singular `document.floor`:**
    - `capturedWorkingLevel` (`precision.ts:400`): `if (levelId !== request.snapshot.domain.source.units.layout.data.floor.id) return rejected('stale-level', ...)` — every precision, region, split, join, and room planner calls `preparedLayoutCandidate` -> `capturedWorkingLevel`, rejecting any level other than singular `data.floor.id`!
    - `plinthPlanner` (`precision-planners.ts:641`): checks `floorElevation !== data.floor.elevation`.
- **`stage-pointer.ts` (L28–33, L66–145), `ink-targeting.ts` (L46–127), `chain.ts` (L112–177, L432), `snap.ts` (L82–157)**
  - **CRITICAL CROSS-FLOOR TOPOLOGY CORRUPTION IN INK / BOX / SPACE DRAWING:**
    1. `pointerDatumPoint` (`stage-pointer.ts:32`): intersects `datumWorkingPlane(context.snapshot.domain.datumMeters)`.
    2. `projectedScene` (`stage-pointer.ts:73–144`): projects **ALL `document.junctions` and ALL `document.walls` across the entire building** onto `y = datumMeters` with **zero `floorId` filtering**!
    3. `inkTargetAt` (`ink-targeting.ts:60–118`): hit-tests cursor CSS and snap winners against `projectedScene` (all floors) and returns `{ kind: 'junction', junctionId }` or `{ kind: 'host', wallId }`! Drawing on Floor 2 over a Floor 0 Wall/Junction attempts to **wire Floor 2 Walls into Floor 0 Junctions or split Floor 0 Walls**!
    4. `classifyTypedChainPoint` & `boxChainDraft` (`chain.ts:112–177`): searches **ALL `document.junctions` and `document.walls`** without `floorId` filtering when typing X/Z or deriving the two opposite corners of a **Box**!
    5. `space-create-session.ts` (L103–108, L158, L298): `createSpaceCreationOutlineQuery(document, levelId)` (L77) takes `levelId`, but manual Draw/Follow (`sceneFor` at L158, `physicalJunctions` at L103) uses unfiltered `projectedScene(document, context)` at `datumMeters`!
- **`opening-placement-session.ts` (L272–362, L688) & `opening-gesture-session.ts` (L212–276, L349, L415)**
  - **CRITICAL 3D OPENING PLACEMENT & RESIZE BUGS:**
    1. `openingFaceAt` (`opening-placement-session.ts:272, 289–300`): intersects Wall vertical plane at `datum = snapshot.domain.datumMeters` and rejects hits unless `y >= datum && y <= datum + data.height`! **In 3D, Openings CANNOT be placed on any Wall whose floor elevation differs from `datumMeters`!**
    2. `opening-gesture-session.ts:212, 349, 415`: computes `pointerY = openingWorldAtPress[1] - datumMeters` and `yMeters = openingWorldPoint[1] - datumMeters` instead of subtracting the host Wall's `floor.elevation`! Dragging sill/head/corner handles in 3D on an upper floor jumps by `+floorElevation`!
- **`layout-marks.ts` (L116, L465), `layout-subjects.ts` (L195), `wall-scalar-session.ts` (L138, L219), `wall-top-frame.ts` (L64, L102–103), `candidate-preview.ts` (L52–266), `layout.adapter.ts` (L124, L631)**
  - All selected Wall, Curved Wall, Closed Wall, Round Room, and Opening Stage marks/handles (`layout-marks.ts:116`), Wall height/slope/gable/thickness handles (`wall-scalar-session.ts:138`), and 3D candidate preview wireframes (`layout.adapter.ts:631`, `candidate-preview.ts`, `opening-faces.ts:70`) use `snapshot.domain.datumMeters` instead of the subject's own floor elevation!
- **`layout-contributions.ts` (L157, L380–418, L440–470), `LayoutCardFields.svelte` (L234, L616–621), `LayoutRegionCard.svelte` (L103, L219–225, L339–358, L470), `precision-facts.ts` (L258–261), `adapter-support.ts` (L182, L188), `instrument.ts` (L202, L788), `region-planners.ts` (L253), `region-ink-session.ts` (L108–114, L146, L233), `region-gesture-session.ts` (L346, L522, L561, L612, L641, L690, L726, L769, L929, L976)**
  - **No Floor Card / Floor writer exists:** `layoutSubjectOf` (`precision.ts:462`) only admits `'wall' | 'opening' | 'object' | 'region'`. Wall Card More has a disabled placeholder `<input value="—" disabled data-field-placeholder="base" />` (`LayoutCardFields.svelte:616–621`).
  - **Height ticks (`layout-contributions.ts:442–449`):** Hardcodes `{ kind: 'datum', heightMeters: 0, label: 'Floor' }` (no ticks for other Floors!) and skips any Region with `heightMeters <= 0` relative to `datum`.
  - **Region Card `roomUnderRegion` ("Fit to space", `LayoutRegionCard.svelte:339–358`):** Point-in-polygon search over `geometry.rooms.find(...)` ignores floor/elevation — matches Floor 0 rooms when editing a Region on Floor 2!
  - **Regions lack `floorId`:** Region authoring (`region-ink-session.ts`, `region-gesture-session.ts`, `LayoutRegionCard.svelte`, `precision-facts.ts:260`) treats `region.elevation` as offset above the single project `datumMeters` / `document.floor.elevation`, and `LayoutRegionCard.svelte:219` forbids negative Terrace elevation or `<= 0` Roof elevation. `region-planners.ts:253` seeds `documentIds` with `[document.floor.id]`.
  - **Room rename & Instrument levelId:** `adapter-support.ts:182, 188` and `instrument.ts:202, 788` read `document.floor.id` and `document.floor.elevation` directly.

---

### Section V — `apps/editor/src/lib/authoring/adapters/scene/**` & `lib/authoring/scene/**`

- **`adapters/scene/support-occlusion.ts` (L113–137, L230–287, L604–681) & `pointer-support.ts` (L85–103, L184–287)**
  - **Existing multi-level strength:** `upwardSupportFaces` (L113–137) already collects **every `geometry.rooms` at `room.floorElevation`** and **every `floor`-role Region at `region.topY`**, and `floorSupport` (L623–649) picks the **nearest unoccluded upward face** along a downward ray (`ray.direction[1] < -EPSILON`), falling back to `datumMeters` only if no face is hit! `snappedPlaceSupport` (`pointer-support.ts:207–228`) pins `SceneSupportChoice = { kind: 'elevation', elevation, generationId }`!
  - **CRITICAL MULTI-LEVEL OCCLUSION GAP (`supportOccluders`, L230–287):**
    - `supportOccluders` includes Walls (`solidSpans`), Layout objects, Regions (`polygon-prism`), and Scene primitives/forms, **but OMITS `room-lid` (Room ceilings) and `room-floor` (upper-floor Room floors from below/oblique)!**
    - Thus, when Lift is **OFF**, a downward ray from outside/above an enclosed Room passes **straight through its closed `VisitorCeiling` (`room-lid`)** and places objects on the floor inside the closed room! And when Lift **IS ON**, lifted `overhead` Regions ARE still in `supportOccluders`, blocking placement into the room beneath a lifted roof Region! (`supportOccluders` does not consult `liftedSourcesNow()`!)
- **`adapters/scene/placement-binding.ts` (L225, L702–709) & `scene-session.ts` (L167–199) vs `object-mark-session.ts` (L455–493)**
  - **Multi-level Move mismatch:**
    - Select-mode drag (`object-mark-session.ts:478–492`) **DOES** pass `choice: { kind: 'elevation', elevation: support.worldPoint[1], generationId }` to `planSceneObjectMark` — multi-level ready!
    - Compose-task move (`placement-binding.ts:702–709` -> `session.previewMove(x, z)` -> `scene-session.ts:194` `planMoveHorizontal`) **DISCARDS `support.worldPoint[1]` and omits `choice`**, so dragging in `scene-compose` where Floor 0 and Floor 1 overlap at `(x, z)` will fail/refuse on ambiguous floor support!
- **`adapters/scene/shape/draw-session.ts` (L145–191, L237–254)**
  - **Drawn Forms (`Box`, `Round`, `Free` tiles) single-datum bug:**
    - `datumPoint` (L154) intersects `datumWorkingPlane(context.snapshot.domain.datumMeters)` instead of the visible `pointerFloorSupport` elevation!
    - `planCreateForm` (L173–187, L237–254) is called with `position: [0, 0, 0]` and **no `choice` (`SceneSupportChoice`)**, so drawing a Form on Floor 1 over Floor 0 either projects onto Floor 0's datum with huge perspective parallax or fails support ambiguity!
- **`adapters/scene/scene-contributions.ts` (L212–247, L580–602) & `scene/plan-scene-hit.ts` (L151–200) & `scene/plan-scene-footprint.ts` (L66–114)**
  - **Height Sheet ticks (`scene-contributions.ts:240`):** `if (Math.abs(bounds.min[1] - datum) > 0.05) continue;` — ignores all Scene objects on upper/lower floors or raised regions!
  - **Plan Scene picking (`scene-contributions.ts:580–597`, `plan-scene-hit.ts:167–194`):** Intersects `datumWorkingPlane(datumMeters)` and tests `footprints` across **all floors**; when probing halo visibility (`plan-scene-hit.ts:191`), projects `[probe[0], input.datumMeters, probe[1]]` instead of the entity's actual Y! (Note: `pickScene(ray)` in 3D/orthographic hits the topmost visible mesh, which helps containment hits, unless upper-floor objects aren't clipped by Plan `cutY`!)
- **`adapters/scene/room-membership.ts` (L39–97)**
  - **Existing multi-level seam:** `acceptedSceneRoomMembership` computes `base = entity.position[1] + contact * scale` and queries `resolveSceneSupport({ ..., requiredElevation: base })` first, falling back to `support(null)` if lifted (`base > beneath.support.elevation`). NOTE: If `support(null)` returns *all* floors at `(x, z)` when `requiredElevation === null`, check `@portfolio/project-model/scene-planning` (`resolveSceneSupport`) so a lifted object on Floor 1 (`base = 3.8m`) resolves to Floor 1 (`3.2m`) rather than refusing because both Floor 0 (`0m`) and Floor 1 (`3.2m`) exist at `(x, z)`!

---

## 3. Locality & File-Size Ratchet Constraints (`tools/metrics/budgets.json`)

Enforced by `tools/metrics/metrics.ts` (`npm run test:arch`):
- **Shrink-only ratchet:** Unbudgeted files MUST stay `<= 600` lines; unbudgeted top-level functions/arrow-factories MUST stay `<= 200` lines. Any budgeted file or function in `budgets.json` **cannot grow by even 1 line** above its recorded `lines` without splitting/extracting modules first (and if it shrinks, `budgets.json` must be ratcheted down).
- **Critical `apps/editor` budgeted files directly in multi-level blast radius (0 lines of headroom):**
  - `look/finish-authoring.svelte.ts`: **1366** (`createFinishAuthoring`: **1245**)
  - `project-session/project-session.svelte.ts`: **1338**
  - `adapters/layout/region-gesture-session.ts`: **1225**
  - `look/finish-card.svelte.ts`: **1121** (`createFinishCard`: **1007**)
  - `stage/stage-session.ts`: **1088**
  - `stage/stage-facade.ts`: **1064**
  - `adapters/layout/ink-session.ts`: **1062**
  - `adapters/layout/drawing-planners.ts`: **1056**
  - `adapters/scene/scene-session.ts`: **1048**
  - `workspace/host/workspace-host.svelte.ts`: **1016** (`createWorkspaceHost`: **907**)
  - `stage/paper-plan.ts`: **1006**
  - `adapters/layout/curve-gesture-session.ts`: **1000**
  - `adapters/layout/wall-gesture-session.ts`: **990**
  - `adapters/layout/LayoutRegionCard.svelte`: **940**
  - `stage/host-acceptance.ts`: **889**
  - `experience/experience-controller.svelte.ts`: **888** (`createExperienceController`: **566**)
  - `adapters/layout/region-planners.ts`: **876**
  - `stage/route/stage-input.svelte.ts`: **865** (`createStageInputArbiter`: **783**)
  - `stage/route/stage-shell-state.svelte.ts`: **864** (`createStageShellState`: **741**)
  - `adapters/layout/instrument.ts`: **844** (`createLayoutInstrument`: **645**)
  - `adapters/layout/LayoutCardFields.svelte`: **830**
  - `stage/stage-handles.ts`: **828**
  - `adapters/scene/scene-contributions.ts`: **820** (`createSceneContributions`: **551**)
  - `adapters/layout/open-side-gesture-session.ts`: **801**
  - `stage/route/stage-unfold-gestures.svelte.ts`: **799** (`createStageUnfoldGestures`: **618**)
  - `adapters/scene/placement-binding.ts`: **798** (`createPlacementBinding`: **684**)
  - `world-toolbar/WorldToolbar.svelte`: **795**, `stage/shell/EditorHead.svelte`: **793**, `stage/shell/EditorCard.svelte`: **792**
  - `adapters/layout/space-create-session.ts`: **786**, `lib/layout/wall-unfold.ts`: **784**, `adapters/layout/opening-placement-session.ts`: **781** (`createOpeningPlacementSession`: **658**), `adapters/scene/object-marks.ts`: **777**, `stage/shell/StageSliceLayer.svelte`: **770**, `stage/route/stage-shell-commands.ts`: **748** (`createStageShellCommands`: **662**), `stage/facade/adapter-contract.ts`: **737**, `adapters/layout/precision-planners.ts`: **725**, `adapters/layout/opening-gesture-session.ts`: **721**, `adapters/layout/junction-gesture-session.ts`: **711**, `adapters/scene/object-mark-session.ts`: **711**, `stage/facade/contribution-view.ts`: **708**, `stage/shell/StageCanvas.svelte`: **697**, `stage/shell/StageFinishAlign.svelte`: **687**, `adapters/scene/support-occlusion.ts`: **681**, `layout/plan-pick-geometry.ts`: **670**, `adapters/layout.adapter.ts`: **665** (`createAdapter`: **601**), `visitor/VisitorPreviewSurface.svelte`: **656**, `adapters/layout/room-gesture-session.ts`: **652**, `lib/layout/wall-mesh-standalone.ts`: **651**, `adapters/layout/layout-card-actions.ts`: **644**, `layout/plan-pick-provider.ts`: **642** (`createPlanPickProvider`: **600**), `lib/layout/wall-unfold-pick.ts`: **638**, `visitor/VisitorCameraDirector.svelte`: **632**, `stage/camera-session.ts`: **627**, `adapters/layout/wall-scalar-session.ts`: **618**, `stage/stage-painter.ts`: **607**, `stage/shell/StageHeightSheet.svelte`: **601**
  - **Budgeted functions (>200 lines) in files <600 lines:** `light-placement-session.ts#createLightPlacementSession` (431), `shape/draw-session.ts#createObjectDrawSession` (423), `stage-artwork-interaction.svelte.ts#createStageArtworkInteraction` (422), `adapter-bindings.ts#createAdapterBindings` (413), `scene-pick-source.ts#createScenePickSource` (399), `stage-keyboard.ts#createStageKeyboard` (354), `stage-viewport.svelte.ts#createStageViewport` (300), `stage-shell-selection.ts#createStageShellSelection` (295), `stage-selection-view.ts#createStageSelectionView` (293), `stage-region-models.svelte.ts#createStageRegionModels` (258), `paper-scene.ts#createPaperScene` (256), `experience-level-authoring.svelte.ts#createExperienceLevelAuthoring` (222), `light-gesture-session.ts#createLightGestureSession` (216).
  - **Files near the 600-line ceiling (must not cross 600):** `precision.ts` (600 — 0 lines headroom!), `layout-marks.ts` (585 — 15 lines!), `layout-contributions.ts` (568 — 32 lines!), `paper-marks.ts` (561 — 39 lines!), `shape/draw-session.ts` (548 — 52 lines!), `slice-cut.ts` (538 — 62 lines!), `wall-cutaway-seams.ts` (527 — 73 lines!).


## 2026-11-29T18:18:47.916980Z · system → Orchestrator

The subagent Editor Render, Stage & Authoring Auditor (self) with id "9d993c29-150a-4866-a445-eed090cf8fc5" encountered an error and has either stopped or failed to start execution: RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h37m15s.


## 2026-11-29T18:18:54.901027Z · Core Packages & Codec Single-Level Auditor → Orchestrator

# Multi-Level Code Audit — Handoff Report (WIP, Strictly Read-Only)

Worktree audited (untouched, clean):
`/Users/tony/Documents/Biskiq/spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan`

---

## Coverage Summary

- **Fully audited (100%)**: `packages/layout-core/src/**` (schema, codec v12, limits, validation, topology, junctions, noding, face extraction, Room reconciliation, open Spaces, Round Rooms, Wall tops/heights/openings/unroll, HorizontalRegions + V3 wall-roof relations/fits, floor/overhead support, surface references, `layout.plan@1` representation + retainer, `layout.section@1`, snap/align/duplicate/precision planners, identity capture, persistent incremental/delta compile, and certified world index).
- **Partially audited (~65%)**: `packages/project-model/src/**` (`references/{types,validate,resolve,unit-resolution}.ts`, `scene/{contracts,model}.ts`, `project-layout-semantics.ts`, `scene-surface-reference.ts`, `surface-lineage.ts`, `scene-validation.ts`, and `scene-planning/{support,place-object,frame,footprint,region-contact,rigid,light-operations,artwork-planners,group-motion,group-copy,group-template,operations/support,operations/transform,finish/targets,finish/model,finish/assignment,finish/context,finish/plans/register,finish/plans/assign}.ts`).
- **Remaining uninspected (listed with exact paths in Section 4)**: `packages/project-model/src/{f4,channels,units,save,materials,scene-codec,program}`, `packages/camera-core/src/**`, `packages/geometry-core/src/**`, `apps/api/{src,tests}/**`, and `docs/reference/{architecture,layout,scene}.md` contract text comparison.

---

## 1. Executive Matrix — What Breaks by Multi-Level Scenario

1. **Identical XY footprints at different elevations / overlapping stories**:
   - **Plan representation (`layout.plan@1`) teleports ALL levels onto the viewed datum**: `plan/representation/geometry.ts:169-212, 237-260`, `membership.ts:382-390`, `retainer.ts:175-262, 738-816` add `context.datumMeters` to **every** `CompiledPhysicalWall` and `CompiledOpening` in `compiled.walls` regardless of `wall.floorId`, drawing every story's walls/openings as `'cut'`/`'symbol'` on the active plan. Furthermore, `geometry.ts:143, 153` & `membership.ts:237-266` have **no upper cut ceiling** (`depthMeters` only bounds downward, default `100 m`), so upper-story `room-floor`s and `object`s (`minY >= cutElevation`) are `'included'` and drawn as `'projected'` alongside lower stories.
   - **Open Spaces (`virtualEdges.length > 0`) collide across levels in 2D XZ**: `room/space-placement.ts:42-85` (`spacePlacementIssues`), `room/reconciliation.ts:489-540`, `geometry/rooms.ts:293-302`, `world/certified-index.ts:185`, and `room/space-create.ts:239-295` test open-Space overlap/containment (`space_overlap` / `space_contains_space`) and virtual-edge Wall crossings across **all** `document.rooms` and `document.walls` in 2D XZ without level scoping.
   - **Horizontal Regions (`LayoutRegion`) collide falsely AND miss real 3D collisions**: `room/region-validation.ts:190` (`regionGeometryIssues`) calls `regionVerticalBand(region, 0)` with hardcoded **`datum = 0`**. Two floor slabs (`elevation: 0, thickness: 0.2`) on Floor 1 (`0 m`) and Floor 2 (`3.5 m`) at the same XY both evaluate to `[-0.2, 0]` and falsely fail `region_overlap`. Conversely, a Floor 1 overhead slab (`elevation: 3.0, thickness: 0.3` -> world `[3.0, 3.3]`) and a Floor 2 floor slab (`floor: 3.0, elevation: 0.2, thickness: 0.3` -> world `[2.9, 3.2]`) physically collide in 3D yet pass validation (`[3.0, 3.3]` vs `[-0.1, 0.2]`).
   - **Closed circular Walls (`startJunctionId === endJunctionId`) collide across levels**: `topology/wall-first.ts:106-213` (`validateClosedWallContacts`, called at `L252`, `circular-room.ts:220, 385`, `chain-execute.ts:443`) checks `document.walls × document.walls` in 2D XZ with no component or level scoping — any wall on Floor 2 crossing or touching a Floor 1 circle's XZ locus fails `closed_wall_isolated`.
   - **Unattached Junctions share one global component**: `room/topology-components.ts:183, 210-214` assigns `UNATTACHED_JUNCTION_COMPONENT` across the whole document, so two unattached junctions at `(x, z)` on different levels fail `duplicate_junction_point` (`topology/wall-first.ts:233-239`).
   - **Surface-to-Space association (`surfacesOfSpace`, `spaceOfSurface`) is pure 2D XZ**: `plan/surface-reference.ts:529-565, 601-611` associates `LayoutRegion`s with Spaces by 2D containment/overlap only; stacked rooms make `spaceOfSurface` return `{ kind: 'ambiguous', roomIds: [room1, room2] }` and painting a Space paints other floors' slabs.
   - **Snap (`resolveLayoutSnap`) & Spatial Queries (`spaceAtPoint`, `regionsOverSpace`) are level-blind**: `plan/snap/resolve.ts:121-291` & `features.ts:339-367` snap across all floors and synthesize phantom `'wall-intersection'` snaps where Floor 1 and Floor 2 walls cross in plan; adopting a cross-level `junctionId` or `hostWallId` in `planWallChain` (`wall/chain-plan.ts`, `chain-noding.ts`) merges two floors into one topology component! Also `wall/chain-segment.ts:79-81` (`planWallSegment`) coordinate-matches `baseline.junctions` across all floors to inherit birth `height`.
   - **Scene lifted-object support (`restSupport`) breaks under an upper story**: `scene-planning/operations/support.ts:343-374` (`restSupport`, used by `sceneEntityLift`, `planResizeOnFloor`, `planSetLift`, `planPlaceOnFloor`) calls unconstrained `resolveSupport(context, point, null, choice)` at `L361` instead of `resolveSceneSupportAtOrBelow`. When Floor 2 exists above a lifted object on Floor 1 (e.g. a lamp on a table at `0.8 m`), `resolveSupport(..., null, undefined)` sees 2 floors (`0 m` and `3.5 m`), fails with `support-choice-required`, and breaks Lift reading, `set-lift`, and `resize-on-floor`!
   - **Overhead pendant/chandelier mounting (`queryOverheadSupports`) skips upper-floor slabs/rooms**: `room/floor-support/overhead.ts:237-433` & `scene-planning/group-copy.ts:185-208` only emit downward support from `room.overhead === 'closed'` lids and `role === 'overhead'` regions. An `open-to-sky` Floor 1 room beneath Floor 2's `room-floor` / `role === 'floor'` slab has no Floor 1 overhead support and instead mounts the chandelier up on **Floor 2's ceiling lid**!
2. **Nonzero datums & upper-story wall-roof fits (including sloped/gabled walls on upper floors)**:
   - **Wall-Region relations & fits hardcode `compiled.floors[0]`**: `room/region-relations.ts:196, 222-250`, `room/region/fit.ts:263, 282-317, 369, 388, 405-432`, and `room/region/fit-sloped.ts:66-146, 251-282, 311-331` all read `const floor = compiled.floors[0]`. On Floor 2 (`elevation = 3.5`), fitting a flat, sloped, or gabled wall to a roof at world `Y = 6.5` subtracts `floors[0].elevation` (`0`), writing `wall.height = 6.5` (world top `10.0 m`!) and computing `startRise = regionUndersideAt(...) - floors[0].elevation`, corrupting sloped/gable tops on upper floors!
   - **Scene datum fallback hardcodes `floors[0]`**: `scene-planning/support.ts:437` calls `layoutDatumElevation(geometry)` (`room/floor-support/floor.ts:29-33`), which returns `geometry.floors[0]?.elevation ?? 0`. Placing an object outside an enclosure on Floor 2 drops it to Floor 1's datum.
3. **Datum elevation edits**:
   - **Incremental delta world invalidates on datum change & stores one scalar datum**: `geometry/delta/world.ts:240-241`, `units.ts:167-168`, `retained.ts:34-40`, `diff.ts:141`.
   - **World-space `LayoutObject` (`wall/types.ts:34-42`) and `SceneEntity` (`scene/contracts.ts:252-406`) store absolute `position[1]` (world Y) with no `floorId`/support binding**: editing a floor's `elevation` leaves objects floating/sunken and strands resting `SceneEntity`s off their floor support (causing subsequent `move-horizontal` / `resize-on-floor` / `set-lift` to refuse with `no-support`).
4. **Cross-level references & Scene Finish painting**:
   - **`unit.layout@1` resolver (`references/unit-resolution.ts:238-244, 372-447`)** and **Finish target validators (`scene-planning/finish/targets.ts:501-503`, `finish/plans/register.ts:281-283`)** hardcode `layout.floor.id`; any F.1 `SemanticReference` with `location: { kind: 'layout-location', levelId: 'floor-2', ... }` is rejected as `missing` / `invalid-target`.
   - **Portal `connectsRoomIds` (`wall/portals.ts:45-106`)**: requires both rooms in `connectsRoomIds: [roomA, roomB]` to reference `opening.wallId` in `room.boundary`, naturally preventing cross-level door portals once walls are per-level, though stair/void vertical connections have no schema representation yet.

---

## 2. File-by-File Audit — `packages/layout-core/src/**` (100% Inspected)

### 2.1 Document Schema, Codec & Structural Validation (`wall/types.ts`, `wall/codec/*`, `geometry/limits.ts`, `geometry/validation.ts`)
- `wall/types.ts:82, 94, 312-316, 428-448`: `LAYOUT_WALL_FIRST_FORMAT_VERSION = 12`. `LayoutDocumentWallFirst` has **singular** `floor: LayoutWallFirstFloor` (`{ id: string; name: string; elevation: number }`), **not** `floors[]`.
- `wall/types.ts:34-42, 111-114, 244-264, 280-296, 337-358, 451-461`: None of `LayoutJunction`, `LayoutWall`, `LayoutWallFirstRoom`, `LayoutWallOpening`, `LayoutRegion`, or `LayoutObject` carry `floorId` / `levelId`.
  - `LayoutWall.height` (`L249`) & `LayoutWallTop` (`L197-212`): floor-relative metres above the wall's floor datum.
  - `LayoutWallOpening.sillHeight` / `height` (`L286-287`): wall-base-relative (floor-relative).
  - `LayoutRegion.elevation` (`L455`): **floor-relative** metres (`role === 'floor'` top at `floor.elevation + elevation`, extruding down by `thickness`; `role === 'overhead'` underside at `floor.elevation + elevation`, extruding up by `form.rise + thickness`).
  - `LayoutObject.position` (`L37`): **world-space** `Vec3` (`[x, y, z]`), optional `roomId?: string` (`L41`).
- `wall/codec/schema.ts:30-41, 57`: `ROOT_KEYS` admits `'floor'` only (`'floors'` rejected as `unknown_key`).
- `wall/codec/document.ts:15-28, 58`: `createEmptyWallFirstLayoutDocument()` seeds `floor: { id: 'floor', name: 'Floor', elevation: 0 }`. Line 58 runs `regionGeometryIssues(parsed.regions)` with no floor datum map.
- `wall/codec/parse-document.ts:46-49, 75, 102-120, 144-183`: Reads singular `record.floor`; enforces document-global unique IDs across `floor.id`, `regions`, `junctions`, `walls`, `rooms`, `openings`, `objects` (`L75`). `seenWallPairs` (`L102-120`) and `wallSideOwner` (`L144-183`) are keyed by Junction/Wall IDs (safe across levels if IDs remain document-unique).
- `wall/codec/parse-structure.ts:170-183, 527-544`:
  - `parseFloorV5` (`L170-183`): checks `Number.isFinite(elevation)` only — **no `MAX_LAYOUT_DIMENSION_METERS` (`1000 m`) bound on `floor.elevation`**!
  - `parseRegion` (`L527-544`): caps `Math.abs(elevation) <= 1000`, and **rejects `elevation < 0 || (role === 'overhead' && elevation === 0)`** (`region_elevation_out_of_range` / `overhead_at_floor`). Sunken floor slabs (`elevation < 0` relative to floor datum) are forbidden.
- `geometry/limits.ts:39, 102-142`: `MAX_LAYOUT_DIMENSION_METERS = 1_000` checks `wall.height`, `wall.thickness`, `wallSpan`, and opening fields, not `floor.elevation` or world `floor.elevation + wall.height`.
- `geometry/validation.ts:79-92, 128-135, 285-305`: Opening fit checks `sillHeight + height <= wallTopRange(...).min` in wall-local coordinates (works cleanly on nonzero/upper floor datums).

### 2.2 Topology, Junctions, Noding & Wall Operations (`topology/*`, `room/topology-components.ts`, `wall/*`)
- **EXISTING SEAM — Connected-Component Scoping**:
  - `room/topology-components.ts:43-90, 198-216`: `topologyComponentKeyByWallId` & `topologyComponentKeyByJunctionId` partition walls/junctions by transitive shared `Junction` IDs, never coordinates.
  - `topology/wall-first.ts:29-62, 239, 294, 343, 402`: `coincidenceFailure` (`duplicate_junction_point`), straight `chordFailure`, and curved `detectWallCurveTopologyCrossings` skip pairs in different connected components! Disconnected floor graphs at identical XY already pass these checks.
  - `wall/chain-noding.ts:114-158, 348-372` & `wall/chain-repair.ts:42-89, 385-480`: `nextNodingFix` and `adoptableJunctionAt` only node/adopt against declared host walls or same-component walls; independent strokes do not join overlapping components.
- **MULTI-LEVEL BREAKS IN TOPOLOGY & AUTHORING**:
  - `topology/wall-first.ts:106-213` (called at `L252`): `validateClosedWallContacts` is **document-global** (not component- or level-scoped). Any wall on another floor crossing or touching a closed circular Wall's XZ curve/seam fails `closed_wall_isolated`.
  - `room/topology-components.ts:183, 210-214` & `topology/wall-first.ts:233-239`: All unattached junctions across the entire document share `UNATTACHED_JUNCTION_COMPONENT`, failing `duplicate_junction_point` if two floors have unattached junctions within `1e-9 m` (`coincidesAsJunction`, `wall/junction-identity.ts:19-40`).
  - `wall/chain-plan.ts:89-245` & `wall/chain-noding.ts:114-158`: `planWallChain` checks `layoutWorkingLevelIssue(options.baseline, options.levelId)` (`chain-plan.ts:95`), **but never verifies that `endpointJunctionSnaps` or `endpointHostSnaps` belong to `options.levelId`**. Passing a cross-level snap target merges two floors into one connected component!
  - `wall/chain-segment.ts:79-81, 93-97`: `planWallSegment` searches `options.baseline.junctions.find(j => coincidesAsJunction(j.point, options.start))` across the whole document to inherit `resolveWallBirthHeight` (`wall/heights.ts:118-158`), inheriting wall height from another floor's junction at `(x, z)`.
  - `wall/chain-virtual-edges.ts:33-88`: `absorbPartialVirtualEdgeWalls` checks `authoredWallIds` against `document.rooms` via shared `Junction` IDs (`matchPartialVirtualEdge` `L99-106`), so it is safe *unless* cross-level junction IDs were adopted.
  - `wall/heights.ts:52-116, 192-210`: `deriveRoomCeilingHeight` (`Math.min` of boundary wall `height`s) and `findRoomCeilingChange` are floor-relative (multi-level safe).
  - `wall/development/core.ts:56-248` & `mesh.ts:35-190`: Wall unroll/development operates in wall-local `(u, v)` `[0..length] × [0..peakHeight]` (floor-datum-independent, works on upper floors and sloped/gabled walls).
  - `wall/portals.ts:45-106`: `validateWallFirstPortalRelations` verifies `connectsRoomIds` reference distinct existing rooms sharing `opening.wallId`.

### 2.3 Face Extraction, Room Derivation, Reconciliation & Open Spaces (`geometry/face-extraction/*`, `room/reconciliation*.ts`, `room/space-*.ts`, `room/circular-room.ts`, `room/round-*`)
- **EXISTING SEAM — D-12 Component-Authorized Correspondence**:
  - `geometry/face-extraction/extract.ts:16-212`: Half-edge planar walk follows explicit `Junction` IDs; disconnected floor subgraphs extract independent faces without topological interference.
  - `room/reconciliation-correspondence.ts:55-116, 376-384`: `correspondenceAuthorization` + `unionAuthorized` forbid geometric overlap/witness containment from unioning a predecessor Room and a candidate face in different Wall-ID connected components! Enclosed Rooms on Floor 1 keep their IDs/names/metadata when Floor 2 walls are drawn/edited/deleted directly above them.
- **MULTI-LEVEL BREAKS**:
  - `geometry/face-extraction/polygons.ts:45-82` (called at `extract.ts:207`): `reportNestedLoops(faces, diagnostics)` runs 2D XZ containment across **all** extracted faces in the document, emitting false `nested_boundary_loop` / `touching_nested_loop` diagnostics when a room on Floor 2 sits inside/touches a room footprint on Floor 1.
  - `room/space-placement.ts:42-85`: `spacePlacementIssues(document)` runs pairwise 2D XZ `spacePairIssue` across **all `document.rooms`** whenever at least one is an open Space (`virtualEdges.length > 0`). An open Space (balcony/terrace/alcove/booth) on Floor 1 and any Room/Space at the same XY on Floor 2 fail with `space_overlap` or `space_contains_space`!
  - `room/reconciliation.ts:104, 489-540`:
    - `L489-540`: Carried open-Space outline gate runs `spacePairIssue` against `provisional = [...finalRooms, ...carriedRooms]` across the **whole document in 2D XZ**, retiring (`invalidOutline: 'retire'`) or rejecting (`invalidOutline: 'reject'`) open Spaces on Floor 1 when Floor 2 has an overlapping Room!
    - `L104`: `takenNames` (`Draft Room N` auto-naming) is document-global (harmless/intended or level-agnostic).
  - `room/space-create.ts:165-189, 239-295, 519, 863, 916`:
    - `L519, 863, 916`: Hardcodes `levelId !== baseline.floor.id` / `levelId: baseline.floor.id`.
    - `L239-276`: `screenPlacement` tests virtual open sides against `read.boxes` (**all** `document.walls` in 2D XZ) — an open side on Floor 2 crossing a Floor 1 wall in XY refuses with `'wall-contact'`.
    - `L277-294`: `screenPlacement` tests `spacePairIssue` against `read.roomBoxes` (**all** `document.rooms` in 2D XZ) — refuses `space_overlap` / `space_contains_space` across floors.
  - `room/circular-room.ts:180, 220, 385` & `room/round-ops/release.ts:141` & `room/round-ops/resize.ts:341, 406, 438`:
    - `circular-room.ts:180`, `release.ts:141`: `layoutWorkingLevelIssue` checks `document.floor.id`.
    - `circular-room.ts:220, 385`: `validateClosedWallContacts` fails against walls on other floors.
    - `resize.ts:341, 406, 438`: `validateWallFirstTopology` (`closed_wall_isolated`) and `spacePlacementIssues` fail across floors. (`planResizeRoundRoomRadius` itself has no `levelId` check.)

### 2.4 Compiler, Query Records, Incremental Session/Delta & Certified World Index (`geometry/compiler.ts`, `geometry/types.ts`, `geometry/physical-walls.ts`, `geometry/junctions.ts`, `geometry/rooms.ts`, `geometry/query-records.ts`, `geometry/reuse.ts`, `geometry/session.ts`, `geometry/delta/**`, `world/**`)
- **EXISTING SEAMS**:
  - `geometry/types.ts:166-170, 318, 341, 364, 370, 392, 635-652`: `CompilerSource.floors: readonly CompilerFloorEntry[]`, `CompiledLayoutGeometry.floors: CompiledFloor[]`, `CompiledPhysicalWall.floorId: string`, `CompiledQueryPoint.floorId: string`, `CompiledQuerySpan.floorId: string`, `CompiledQueryPolygon.floorId?: string`, `CompiledQueryAabb.floorId?: string` **already exist**!
  - `geometry/compiler.ts:391-533`: `compileLayoutGeometrySource` already loops `for (const [floorIndex, floorEntry] of source.floors.entries())`!
  - `world/route-wall-read.ts:41-44, 155-163`: `routeCrossesWall` **already** resolves each wall's floor datum via `geometry.floors.find(c => c.floorId === wall.floorId)?.elevation ?? 0` and clips 3D `[datum + bottomY, datum + topY]`!
- **SINGLE-LEVEL HARDCODINGS & BREAKS**:
  - `geometry/types.ts:257-278, 610-616, 618-633`: **`CompiledRoom`, `CompiledJunction`, and `CompiledRegion` have NO `floorId` field!** (`CompiledRoom` only stores scalar `floorElevation: number` at `L262`.)
  - `geometry/compiler.ts:241, 278, 283, 289, 334, 365`: `compileWallFirstLayoutGeometryOnce` uses `document.floor.elevation`, keys Room reuse on `floorElevationOf(document)` & `document.floor.id`, computes global `defaultWallThickness = layoutItem(document, 'walls', 0)?.thickness ?? 0.1`, and passes single-element `floors: [{ floor: document.floor, rooms }]` (`L365`).
  - `geometry/rooms.ts:174, 228, 293`: `buildWallFirstRoomSource` uses `document.floor.elevation + ceilingHeight`; `spacePreflight` hardcodes issue path `floors[0].rooms[${index}]` (`L228`) and runs global `spacePlacementIssues(document)` (`L293`).
  - `geometry/physical-walls.ts:84-85, 225-266, 360-367, 386-388, 448, 479-550, 616-618`: Reads `const floor = document.floor` (`L84`) and compiles every wall, junction, and region against `document.floor.id` and `document.floor.elevation`.
  - `geometry/junctions.ts:35, 122, 160, 165, 196`: `compileWallFirstJunctions` takes a single scalar `floorElevation: number` and stamps `compiledJunctionId(document.floor.id, junctionId)`. Note: degree >= 3 junction partitioning/mitering (`resolveJunctionGeometry`) groups legs by `Junction` ID; if each floor has distinct Junction IDs, miters don't cross floors, **except** `bounds3` (`L160, 165`) uses the single `floorElevation`!
  - `geometry/query-records.ts:516-570` & `geometry/reuse.ts:156-164, 242`: `reuse.retainedFloor: RetainedCompiledFloor | null` caches only **one** `CompiledFloor`! (Also `pruneLayoutCompileReuse` at `reuse.ts:435-492` prunes `walls`, `junctions`, `roomSources`, `objects`, not `regions` or multiple floors.)
  - `geometry/delta/units.ts:167-168`, `world.ts:240-241`, `retained.ts:34-40, 204-205, 346-347, 390-391`, `delta-builders.ts:75, 94, 186-187, 325, 366-406, 461-477`, `snapshots.ts:18-37, 99`, `seed.ts:47, 198, 240-241, 259-286`, `diff.ts:141`:
    - The entire incremental delta world (`RetainedCompileWorld`) hardcodes scalar `floorId: document.floor.id`, `floorElevation: document.floor.elevation`, builds `floors: [floor]` (`snapshots.ts:99`), merges all rooms/walls/junctions/regions into one `floorBounds` (`snapshots.ts:18-22`), and `diffCompiledWalls` (`diff.ts:141`) stamps `elevation: b.floorElevation` on every `CompiledWallPatch`!
  - `world/cow.ts:523` & `kernel/source-collections.ts:81`: `buildCowWrapper` and `withLayoutVectors` copy `floor: baseline.floor` (would drop `floors` once `floor` becomes `floors`).
  - `world/certified-index.ts:185, 296` & `world/planar-map.ts:165-186`:
    - `certified-index.ts:185` calls global `spacePlacementIssues(document)` (invalidating world index if an open Space on Floor 1 overlaps a Room on Floor 2!).
    - `planar-map.ts:165-186` checks 1-to-1 correspondence between `positiveFaceBoundaryByKey` and `enclosedRooms` across all `document.walls` / `document.rooms` — note this **works** across disconnected floor subgraphs because `canonicalBoundaryCycleKey` uses Wall IDs!

### 2.5 Horizontal Regions & V3 Wall-Roof Relations / Fits (`room/region*.ts`, `room/region/*.ts`)
- `room/region-compile.ts:85, 131`: `datumY = floor.elevation + region.elevation` (using single `floor` passed from `physical-walls.ts:539`). Only `role === 'floor'` emits a query polygon (`L131`, with `floorId: floor.id`). `CompiledRegion` (`geometry/types.ts:618-633`) has **no `floorId`**.
- `room/region/form.ts:172-186`: `regionUndersideAt` and `regionTopAt` evaluate **world Y** (`CompiledRegion.datumY + rise...`).
- `room/region-validation.ts:140, 190`:
  - `L190`: `regionGeometryIssues(regions)` calls `regionVerticalBand(region, 0)` with **`datum = 0`** (causing false `region_overlap` across floors AND missing real 3D inter-story slab collisions!).
  - `L140`: Checks `region.elevation + form.rise + region.thickness > MAX_LAYOUT_DIMENSION_METERS` (floor-relative, ignoring `floor.elevation`).
- `room/region-relations.ts:196, 222-250`: `const floor = compiled.floors[0]` (`L196`); iterates **all** `compiled.walls` across all floors using `floors[0].elevation` (`L222-250`)!
- `room/region/fit.ts:263, 282-317, 369, 388, 405-432` & `room/region/fit-sloped.ts:66-146, 251-282, 311-331`:
  - Both `planFitRegionToWalls` and `planFitWallsToRegion` hardcode `const floor = compiled.floors[0]`.
  - On upper floors (`elevation > 0`), fitting walls to regions or regions to walls uses `floors[0].elevation` instead of the wall's/region's own floor datum, miscomputing `wall.height`, `startRise`, `endRise`, `apexRise`, and `region.elevation` by `floor_k.elevation - floors[0].elevation`!
- `room/region/edits.ts:33-114, 401-436`: `planCreateRegion` and `planDuplicateRegion` take **no `levelId`** and store no `floorId` on `LayoutRegion`.

### 2.6 Floor & Overhead Support (`room/floor-support/*`)
- **EXISTING SEAM**: `room/floor-support/floor.ts:87-317` (`queryFloorSupports`) **already supports `input.scope?.floorId`**, validates it against `snapshot.floors`, filters `polygon.floorId !== scopeFloorId`, verifies `room.floorElevation === floor.elevation`, and `choice.ts:69-77, 138-140` keeps witnesses from different `floorId`s separate even when coplanar!
- **GAPS / BREAKS**:
  - `room/floor-support/floor.ts:29-33`: `layoutDatumElevation` returns `geometry.floors[0]?.elevation ?? 0`.
  - `room/floor-support/overhead.ts:237-433`: `queryOverheadSupports` has **no `scope?.floorId`**, falls back to `snapshot.floors[0]` (`L309-310`), and ignores upper-floor `room-floor`s and `role === 'floor'` slabs (only `room-lid` and `role === 'overhead'` regions emit undersides).

### 2.7 Surface References, Queries, Snap, Align, Duplicate, Identity & Precision (`plan/**`, `geometry/queries.ts`, `precision/**`)
- `plan/surface-reference.ts:529-565, 601-611`: `surfacesOfSpaceFrom` & `membershipOf` match `LayoutRegion`s to Rooms purely by 2D XZ containment/overlap (`ambiguous` across stacked rooms; cross-floor paint bleed).
- `plan/representation/geometry.ts:143, 153, 169-212, 237-260`, `membership.ts:237-266, 382-390`, `retainer.ts:175-262, 738-931`, `region-section.ts:28-115`:
  - **CRITICAL**: `wallCandidates` & `openingCandidates` add `context.datumMeters` to **every** wall/opening in `compiled` instead of looking up `wall.floorId`'s datum, and never filter out other floors! And `roomFloorCandidate`/`objectCandidate` have no upper cut plane above `cutElevation`!
- `plan/section/evaluate.ts:161-165, 182-208, 240-301` (**EXISTING SEAM**) & `wall-section.ts:160-252` (**GAP**):
  - `evaluateLayoutSection` **already** builds `floorElevations(compiled)` (`Map<floorId, elevation>`) and offsets each wall/opening by its own `wall.floorId` datum!
  - Minor gap: `wall-section.ts:160-252` emits side, top, and end-cap `SectionFace`s, but **no bottom `SectionFace`** at `y = floorElevation` (cantilevered upper-floor walls lack underside faces/occlusion in section).
- `geometry/queries.ts:63-96, 110-126, 189-262`: `projectPointToSpans`, `findPolygonContaining`, `spaceAtPoint`, `overheadSourcesOf`, and `regionsOverSpace` have **no `floorId` filter**.
- `plan/snap/types.ts:1-140`, `resolve.ts:121-291`, `features.ts:339-367`: `resolveLayoutSnap` has **no `floorId` filter** (even though `CompiledQueryPoint.floorId` and `CompiledQuerySpan.floorId` already exist!) and synthesizes cross-floor `'wall-intersection'` snaps.
- `plan/id-capture.ts:161-170`:
  - **EXISTING SEAM**: `LAYOUT_WORKING_LEVEL_INPUT = 'layout-working-level'` and `levelId: string` already exist on creation/delete/duplicate planners (`planWallChain`, `planWallSegment`, `planCreateCircularRoom`, `planCreateOpenSpace`, `planCreateWallFirstOpening`, `planDissolveJunction`, `planDeleteWall`, `planDeleteWalls`, `planRemoveRoom`, `planRemoveSpace`, `planReleaseRoundRoom`, `planDuplicateRoom`, `planDuplicateIsolatedRoom`, `planRepeatWallOpening`, `planRepeatLayoutObject`, `planCommitLayoutObjectPreset*`).
  - **GAPS**: `layoutWorkingLevelIssue` (`L167`) checks `levelId !== document.floor.id`. Also `planDuplicateRoom` / `planDuplicateIsolatedRoom` (`plan/duplicate/rooms.ts:144-150`) keep `object.position[1]` verbatim (cannot duplicate a room onto a *different* floor's elevation), and `planCommitLayoutObjectPreset*` (`plan/preset-explicit.ts:65-160`) reads `floorElevation = document.floor.elevation` (`L95`) when seating `LayoutObject` presets!
  - Precision/move/region/metadata planners (`planExactJunctionMove`, `planRigidWallMove`, `planExactWallLength`, `planExactWallAngle`, `planExactWallHeight`, `planExactWallThickness`, `planWallSubdivision`, `planSetWallTop`, `planConvertWallToCurve`, `planConvertWallToLine`, `planInsertWallCurveKnot`, `planMoveWallCurveKnot`, `planDeleteWallCurveKnot`, `planBendWallCurveKnot`, `planWallFirstRoomMove`, `planWallFirstRoomRotation`, `planResizeClosedWallRadius`, `planTranslateClosedWall`, `planResizeRoundRoomRadius`, `planSpaceOpenSideOffset`, `planSpaceOpenSideEndSlide`, `planCreateRegion`, `planDuplicateRegion`, `planRoomMetadataUpdate`, `planWallMetadataUpdate`, `planOpeningMetadataUpdate`) take **no `levelId`**.

---

## 3. File-by-File Audit — `packages/project-model/src/**` (Inspected So Far)

### 3.1 F.1 References (`references/{types,validate,resolve,unit-resolution}.ts`)
- **EXISTING SEAMS**:
  - `references/types.ts:63-65, 75-87, 121-142`: `ReferenceLocation` (`{ kind: 'project-root' } | { kind: 'layout-location'; levelId: string; structureInstancePath: readonly string[] }`), `SemanticReference`, `FrameReference` (`project-world` | `owner-frame`), and `FramePlacement` (`{ originMeters, yawRadians, datumMeters: number | null }`) **already exist in code**, with full validation (`validate.ts:131-156, 231-271`), frame resolution (`resolve.ts:206-260`), and deterministic ID-path ordering (`resolve.ts:380-404`).
- **SINGLE-LEVEL HARDCODINGS**:
  - `references/unit-resolution.ts:216-291, 371-449, 604`:
    - `L372`: `const levelId = layout.floor.id;` — builds one `layoutLocation` for **every** room, region, wall, opening, junction, and object in the Layout unit (`L400-446`).
    - `L237-251`: `layoutScoped` rejects any `reference.location.levelId !== levelId`, rejects `structureInstancePath.length > 0`, and treats `{ kind: 'project-root' }` as a valid alias for any Layout subject (`L237`).
    - `L604`: `createUnitReadContext` hardcodes `frameResolvers: []` (no `owner-frame` resolver is wired for Layout levels/rooms).

### 3.2 Scene Models, Surface Lineage & Scene Planners (`scene/*`, `surface-lineage.ts`, `scene-planning/**`)
- `scene/contracts.ts:44-50, 252-406, 489-525` & `scene/model.ts:39-72`:
  - `SCENE_WORLD_LOCAL_FORMAT_VERSION = 1`: all `SceneEntity` poses (`model`, `primitive`, `form`, `light`, `artwork`) and legacy `SceneNavigationNode` / `SceneConnection` poses are **world-space `Vec3`**, with **no `roomId`, `floorId`, `levelId`, or `supportRef`**.
  - `SceneSurfaceRef = LayoutSurfaceRef` (`contracts.ts:45`): keyed by `wallId` + `side`, `roomId` (`floor`/`lid`), or `regionId` (`top`/`underside`) via `surfaceKey` (`scene-surface-reference.ts:5-13`, `surface-lineage.ts:71-210`). Because Wall/Room/Region IDs are document-unique, `surfaceFinishes` storage and `applySurfaceLineage` **already work across multiple levels** without schema change!
- **SINGLE-LEVEL BREAKS IN SCENE PLANNING**:
  - `scene-planning/finish/targets.ts:485-511` (`surfaceTargetProblem`, called by `assign.ts:248, 321`) & `scene-planning/finish/plans/register.ts:268-298` (`planSceneFinishRegister`):
    - Both hardcode `target.location.levelId !== layout.floor.id` (`targets.ts:502`, `register.ts:282`)! Painting or registering a Finish on any surface belonging to a second floor (`levelId !== layout.floor.id`) **refuses with `'invalid-target'`**!
  - `scene-planning/support.ts:417-445`:
    - `queryWithDatum` calls `queryFloorSupports` **without `scope.floorId`** and falls back to `layoutDatumElevation(geometry)` (`geometry.floors[0]?.elevation ?? 0` at `L437`), dropping outdoor/unbounded placements onto Floor 1's datum regardless of working level.
  - `scene-planning/operations/support.ts:320-374` (`sceneEntityLift`, `restSupport`) & `transform.ts:110-273`:
    - **CRITICAL**: `restSupport` (`L361`) calls `resolveSupport(context, point, null, choice)` instead of `resolveSceneSupportAtOrBelow`. When an upper floor exists above a lifted object on a lower floor, `resolveSupport(..., null, undefined)` fails with `support-choice-required`, breaking `sceneEntityLift` (returns `null`), `planResizeOnFloor`, `planSetLift`, and resetting `lift` to `0` in `planPlaceOnFloor` (`transform.ts:135-136`)!
  - `scene-planning/support.ts:349-415` & `scene-planning/group-copy.ts:183-214`:
    - Overhead mount resolution (`origin.kind === 'overhead'`) first calls unconstrained `resolveSceneSupportOnGeometry(..., requiredElevation: null)` (`group-copy.ts:185`, refusing with `support-choice-required` under stacked rooms unless floor `choice` is supplied), then calls `queryOverheadSupports(aboveElevation: floor.elevation)`, which ignores upper-floor `room-floor`s and `role === 'floor'` slabs and can mount a Floor 1 fixture onto **Floor 2's ceiling lid**!
  - `scene-planning/place-object.ts:300-335`:
    - **EXISTING SEAM**: `PlacementSupportEvidence` **already** populates per-witness `location: { kind: 'layout-location', levelId: witness.floorId, structureInstancePath: [] }` (`L310-314`) and `floorId: support.witnesses[0]?.floorId ?? null` (`L324`)!
  - `scene-planning/region-contact.ts:77-112`:
    - `countSceneRootsOnFloorRegion` checks `Math.abs(candidate.elevation - base) <= coplanarElevationMeters` AND `witness.regionId === input.regionId` — multi-level safe once `CompiledRegion` / floor-support polygons carry the region's true floor `datumY`!
  - `scene-planning/light-operations.ts:125-333` & `scene-planning/artwork-planners.ts:54-345`:
    - Pure world-space `position: Vec3` / `rotation: Vec3` with `location: { kind: 'project-root' }` on F.1 targets (`artwork-planners.ts:72`). No `floor.id` checks, but lights/artworks do not follow floor datum elevation edits.

---

## 4. Remaining Uninspected Areas for Continuation

1. **Remaining `packages/project-model/src/**`**:
   - `f4/**` (`intent.ts`, `prepare.ts`, `types.ts`, `unit-acceptance.ts`) — check `prepareIntent`, cross-domain Layout+Scene surface lineage orchestration, working-level / frame / target checks.
   - `channels/**` (`families.ts`, `negotiate.ts`, `handoff.ts`, `camera-output.ts`, `validate.ts`) — check `layout.plan@1` / `layout.section@1` channel negotiation, `datumMeters` handoff, `FrameReference` usage.
   - `units/**` (`types.ts`, `envelope.ts`, `canonical.ts`, `acceptance.ts`, `acceptance-staging.ts`, `camera-connectivity.ts`, `runtime.ts`, `save.ts`, `source.ts`, `planning/**`, `experience/**`, `validate/**`) — check F.2 `ProjectEnvelope` (`LAYOUT_UNIT_FORMAT_VERSION`, unit headers, content digests, `validateLayoutUnit`, starter/empty envelope builders, Camera/Experience planners & lowering).
   - `program/**`, `save/**`, `scene-codec/**`, `materials/{bind,target}.ts`, `package-format.ts`, `package-sha.ts`.
   - `docs/reference/{architecture,layout,scene}.md` — compare contract wording for F.1 `LayoutLocation`, `FrameReference`, and multi-level semantics against landed code.
2. **`packages/camera-core/src/**`**:
   - `viewport/{types,evaluate,intent,pose,projection,rebase,state}.ts`, `navigation.ts`, `camera/{framing-guard,motion,paths,types}.ts`, `scene-types.ts`, `experience-controllers.ts`, `guide-time-map.ts` — check plan/orthographic/elevation viewport projection, `datumMeters` / cut plane assumptions, framing guards, camera connectivity across floors, and Experience controller evaluation.
3. **`packages/geometry-core/src/**`**:
   - `extrude.ts`, `profile.ts`, `predicates.ts`, `digest.ts`, `errors.ts` — verify native Form evaluation is local-frame / level-independent.
4. **`apps/api/src/**` & `apps/api/tests/**`**:
   - `project-persistence.ts`, `save-persistence.ts`, `publication-persistence.ts`, `scene-registry.ts`, `routes/{projects,saves,publications}.ts`, `database.ts`, `migrate.ts`, and `apps/api/tests/{projects,save,save-units,publication}.test.mjs` + `test-support.mjs` — check starter project templates (`floor: { id: 'floor', ... }`), codec validation gates on Save/Publish, DB columns/indexes, and v12 fixtures.


## 2026-11-29T18:18:55.656658Z · system → Orchestrator

The subagent Core Packages & Codec Single-Level Auditor (self) with id "ad576e94-2503-4b2e-b43f-a37bd518aee2" encountered an error and has either stopped or failed to start execution: RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h37m7s.
