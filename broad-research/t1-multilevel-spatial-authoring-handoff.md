# T1 · Multilevel spatial authoring — consolidated hand-off

**Status:** research and planning only. No product code, contract, codec or test is changed by
this document. It records what a ratified requirement is, what is still only a proposal, what was
measured, what the code actually does today, and where the work stopped.

| | |
| --- | --- |
| Research PR | [#460](https://github.com/Biskiq/spatial-sketch-editor/pull/460) (this branch) |
| Branch | `t1-multilevel-spatial-architecture-plan` |
| Findings anchored at | `13d3d51e0` (`#458`), `LAYOUT_WALL_FIRST_FORMAT_VERSION = 12` |
| Mandate source | T1 multilevel research brief, 2026-11-29 (restated in §1) |
| State | Research converged; **no blueprint, no PR sequence, no experiment, no effort estimate exists** |

Everything below is reproducible from the repository at the anchor commit. Line references are to
that commit; the only external anchors are the PR numbers cited inline (`#152`, `#287`, `#293`–`#459`).

## How to read the evidence labels

This document uses four labels. They are not interchangeable, and the biggest risk in continuing is
mistaking one for another.

| Label | Meaning |
| --- | --- |
| **[R] Ratified** | Accepted contract text in `docs/reference/` or an accepted PR. Binding on any future implementation |
| **[P] Proposed** | A recommendation from this research. **Not authorised.** May be changed or rejected by the owner |
| **[V] Verified** | Measured or proved, with the method recorded. Includes falsifications |
| **[A] Audit fact** | What the code does today, read at `13d3d51e0`. A fact about the present, not a decision about the future |
| **[O] Open** | Unresolved. Needs an experiment, a measurement or an owner decision before it can become [R] |

---

## 1. The mandate

The brief asked for a research programme that establishes an extensible vertical architecture for
Biskiq — not merely "multiple floors" — supporting expressive geometry, direct manipulation,
opinionated smart intents and progressive precision without asking creators to think like CAD or
BIM operators. Seven parts:

1. **Choose the architectural model.** Investigate named datums, level-scoped topology,
   structure-local frames, continuous elevation, architectural horizons and explicit vertical ties.
   Study professional, creative-tool and kernel precedents for *mechanisms*, not feature lists.
   Challenge floor-based BIM as the creator-facing model. Determine what a Level means
   semantically, geometrically and interactively; whether Levels, Stories, datums and working planes
   are distinct concepts; how Walls, Junctions, derived Rooms, Regions, Openings and overheads
   participate; how independent elevations and overlapping footprints affect topology; how
   active-level authoring relates to world-space manipulation; how upper-floor support, open spaces,
   double-height rooms and future voids coexist without competing authorities.
2. **Design the Biskiq-native experience** inside the landed shell (Head, Index, Stage, Card, Dock,
   Height Sheet, Ink, Plan↔3D). Cover: adding a storey above or below; building on a selected floor
   or datum; mezzanines and elevated galleries; changing a storey elevation with a truthful account
   of what moves; navigating between storeys while keeping context; editing overlapping architecture
   without ambiguous selection; inspecting the building through Section, Lift and Plan. Say where a
   smart proposal removes repetition and where an explicit creator decision is required.
3. **Bound a first delivery.** Hypothesised scope: create/name/edit/reorder/remove Levels;
   independent elevations and qualified datums; level-aware Walls, Junctions and derived Rooms;
   upper-floor Regions and valid placement support; active-level Plan and contextual 3D authoring;
   multilevel Section and existing readings; selection, reference resolution, persistence,
   Undo/Redo and Visitor integration. Take a position on whether that is genuinely usable, and keep
   inexpensive extension seams toward stairs, ramps, split levels, mezzanines, atriums, voids,
   interlevel connections, complex roofs, reusable structures and semantic hosting — without
   building them.
4. **Reconcile the engineering.** Find every material single-Level assumption and trace it through
   source, topology, compiler, validation and derivation; wall base/top, openings, Room identity and
   Region relations; qualified references, surface correspondence, lineage and frames; Scene
   placement, support and architectural attachment; material mapping, enclosure detection, lighting
   and fixture mounting; picking, snapping, dimensions, Plan, Section, Unroll, Lift and visibility;
   Camera, Experience, Preview and delivery; project formats, Library, acceptance, history and
   Save/Load; geometry caching, invalidation, indexing and scale. Preserve the existing semantic
   authorities: no second compiler, authored Room volumes, competing topology model or independent
   camera.
5. **Resolve uncertainty by experiment**, not by handing implementers a list of questions. The named
   falsifiers: identical planar geometry at different elevations; overlapping storeys and
   independent topology; datum movement with source identity preserved; cross-level references and
   invalidation; floor support and overhead interference; sloped/gabled walls on nonzero datums;
   multilevel Section geometry and visibility; geometry reuse and invalidation across local edits.
   Use frozen references and exact differentials where existing behaviour must not move, and separate
   correctness evidence from performance evidence.
6. **Produce an implementation-ready programme** on the `#459` standard: per PR, the creator-visible
   outcome and exact scope; owning modules and contracts; authored vs. derived representation and
   lifetimes; concrete types, algorithms, transforms and invariants; planner/compiler integration;
   state transitions, invalidation, refusal and recovery; identity, lineage, reference and Undo;
   codec changes and strict version cutover; dependencies and parallel execution; focused tests and
   observable acceptance; explicit exclusions and falsifiers. Resolve routine choices during
   planning; reserve frontier review for sensitive mathematics and cutovers.
7. **Decide sequencing** against the Chopin Museum benchmark and the parallel T2 foundation
   (`#459`, its P4 surface mapping, P5 enclosure-dependent reflection, P8 fixture support, P9
   Artwork). Weigh: (a) finish `SP3`/`R` then multilevel before the benchmark; (b) land justified
   prerequisites now and full multilevel after; (c) finish T1/T2 unchanged and deliver multilevel
   afterwards. Investigate whether `SP3` must change before implementation to avoid immediate
   rework. Give a realistic effort estimate and separate resolved engineering from remaining
   empirical uncertainty.

Explicitly authorised: isolated worktrees, disposable experiments, fixtures, prototypes.
Explicitly forbidden: merging the planning PR, starting production implementation.

**What the brief actually produced:** parts 1 and 4 largely converged (§4–§8); part 5 produced no
new experiment (all [V] evidence below is inherited); parts 2, 3, 6 and 7 are **unfinished**.
That is the honest boundary of this hand-off, and §16 is the route through it.

---

## 2. Repository snapshot at the anchor

**Landed:** `A0–A8` (split, join, arc, duplicate ×2, face-wall, parity, opening repeat) · `S1–S2` ·
`X0–X2` (Lift, near-wall cutaway) · `C1–C4` (connected curves, round rooms; `c-plan` retired) ·
`V-plan`, `V1a–d`, `V2a–c`, `V3a–c` (Regions, Terrace/flat roof, wall `top` profiles, shed/gable) ·
`SP-plan`, `SP1a–d`, `SP2` (open Spaces, Room tool) · `SL1`, `SL2`, `SL3-plan`, `SL3a–c`,
`SL3-perf` · `J` (surface references and lineage).

**Unlanded — the entire remaining T1 product scope:**

| Slice | Meaning | Blockers |
| --- | --- | --- |
| `SP3` | Space that follows a floor Region | Five schema/compiler/support conflicts (§11) |
| `R` | `layout.room-unroll`, "Unroll the room" | Two invariants only; disabled in `EditorCard.svelte:25–26` |

**Documentation drift to fix, not preserve:** `sl3-plan-section.md` and `sl-plan-slice.md` should
have been deleted on `#452` (`docs/plans/t1-spatial-world/README.md:455` still says "SL3c is
review-ready in this PR"); `v-plan-verticality.md` should have been retired on `#441` yet is still
cited by `docs/reference/layout.md:501`; `docs/plans/README.md:10` mislabels `R` as
"reconciliation" and lists `SL3` as remaining; `EditorCard.svelte:25–28` carries disabled
placeholders (`Section through here`, `Face this opening`, `Face this`, `Present this in
Experience`, `Unroll the room`).

---

## 3. What is ratified [R], and what ratification does **not** say

`docs/reference/layout.md:476–478` is explicit and governs how the rest of this document must be
read:

> "These preserve approved spatial depth. They are not claims that multi-level authoring, arbitrary
> top profiles or Section are implemented; **encodings remain proposals**."

The accepted vertical architecture (`layout.md:480–489`, `architecture.md:208–212`) states, in
substance:

- One canonical compiler owns **structure-local named datums, placed structures** and independently
  identified roof, canopy, ceiling, slab and void elements.
- World-local placement has explicit **qualified internal frames** and never requires a Room frame.
- A structure supports **translation and yaw only**; tilt, scale and reflection refuse until
  explicitly supported. **Each structure has its own Junctions and datums.**
- A connection between structures is **declared, checked and reported broken** after an incompatible
  edit. It never silently follows or shares a Junction across independently moving frames.
- A Wall has **one base reference and one authoritative top** (height, datum or supported roof-fit),
  with cycles refused.
- **Floor steps belong to slabs.** Rooms derive **within a level context** and never own overheads.
  Fitting is **one-shot** unless an explicit membership/following policy is accepted.

Already present in code as accepted types: `ReferenceLocation` =
`{ kind: 'project-root' } | { kind: 'layout-location'; levelId; structureInstancePath }`,
`FrameReference` (`project-world | owner-frame`) and `FramePlacement.datumMeters`
(`packages/project-model/src/references/types.ts:58–87, 121–142`). Section/representation splits
typed primitives (`cut / projected / hidden / symbol`) — also ratified (`layout.md:490–500`).

**What is therefore still open, and must not be presented as settled:** the document encoding of
multiple levels, whether `CompiledRoom/Junction/Region` gain `floorId`, the `SP3` relation schema,
the cutover format number, and the entire delivery sequence. Ratification covers *semantics and
authority*, not *encoding or implementation*. §5 lists the proposals separately for exactly this
reason.

---

## 4. Proposed decisions — **not authorised**

These are the research's recommendations. None has been accepted. Each records what would falsify it.

| # | Proposal | Rationale | Falsified if |
| --- | --- | --- | --- |
| P1 | **Structure-local named datums + level-scoped topology** is the destination; planarity keyed by discrete `levelId`, never by float Y | §5 [V] falsification of Y-bucketing; ratified semantics already assume it | A single-level document cannot be made bit-identical under the encoding, or level-scoped topology cannot preserve stacked Room identity |
| P2 | **Multi-level document encoding: `floors[]` replacing singular `floor`, every authored entity carrying `floorId`, format 13** | Every [A] finding below is caused by one scalar `document.floor` | A less invasive encoding (implicit level scope by ID prefix, or per-level documents) passes the same differentials with less churn |
| P3 | **`CompiledRoom`, `CompiledJunction`, `CompiledRegion` gain `floorId`** (`CompiledPhysicalWall` and all query records already have it) | Consumers must resolve a subject's own datum; string-parsing IDs is not acceptable | The three types can always derive their floor from an already-carried source without ambiguity |
| P4 | **`LayoutCompileReuse` becomes `Map<floorId, RetainedCompiledFloor>`** instead of one `retainedFloor` | Editing one storey should reuse every other storey by reference | Per-level reuse measures no better than whole-document reuse at realistic storey counts |
| P5 | **`SP3` stays a wall-less floor-Region Space**, and its surface key becomes `{ kind: 'level'; floorId } \| { kind: 'region'; regionId }` | A hybrid Region+Wall boundary composer is required otherwise (§11); `'datum'` has no meaning multi-level | The owner wants Wall-bounded Spaces on Regions, or `SP3` ships before the cutover |
| P6 | **Four inexpensive seams adopted up front**: level-keyed broad phase, per-level compile reuse, per-elevation projection bounds with exact fallback, single-level bit-exact differential gate | §13; they prevent an `O(building)` floor per edit | Any of them regresses a measured single-level case |
| P7 | **Delivery spine**: codec 13 → compiled floor-keying + differential → level-scoped topology/validation/queries → F.1 + Finish targets → Stage datum plumbing → Plan/Section per level → level UX → Scene support/overhead → Visitor/release | Follows the dependency order of the [A] findings | Owner reorders around the benchmark; see §16 |
| P8 | **`SP3` and `R` land with or after the cutover**, not before | Avoids a second schema bump and a second change to Terrace birth semantics | `SP3` is needed for the Chopin benchmark and cannot wait |

---

## 5. Experimental and measured evidence [V]

All of this was produced *before* this research; none of it was re-run here. It is the strongest
evidence available and should not be re-derived.

### 5.1 The decisive falsification: continuous elevation cannot key planarity

`prototypes/p3-vellum` stored continuous `baseY` on every element and no named Levels
(`DESIGN.md:48–57`, `src/model/types.ts:19–68`). To derive 2D Rooms from Walls it had to **quantise**
`lvl(y) = round(y / 0.05) * 0.05` and partition `arrange()` into 5 cm `baseY` buckets
(`src/model/settle.ts:18–67`). Two Walls more than 2.5 cm apart silently land in different planar
graphs and fail to enclose a Room. Vellum's own conclusion (`DESIGN.md:159–160`): *"Lifting a room on
stilts, and moving a whole building across storeys: both want real levels, not just per-element
heights."*

**Consequence:** continuous offsets belong to Horizontal Regions (slabs, overheads) or explicit
datum elevations. This is the single result that decides P1.

### 5.2 Interaction and geometry prototypes

- **Vellum** proved Ripple-style post-commit choices ("Carry it up" vs "Keep as mezzanine") read as
  honest when a *tied* ceiling moves; and that `+ Add a floor above` works best **untied**
  (`restsOn: null`, `src/model/ops.ts:579–588`). Its `carryStanding()` moved walls by coordinate
  proximity within ±3 cm — rejected as proximity inference.
- **`p3-depth`** proved roofs as a lower envelope of per-eave planes (composed across volumes by
  upper envelope; 30 fixtures in **< 2 ms**) and that a stair is one evaluator over an authored
  walking line (line/L/helix) with railings derived as walk offsets. It also surfaced three kernel
  bugs in a *clean* solver: per-volume `u`-normalisation broke pitch, eave planes leaked past segment
  endpoints into L-notches, and courtyard holes inherited outer gable flags
  (`p3-depth/DESIGN.md:246–262`). Roof-to-wall junctions and roof/slab openings remain unbuilt.

### 5.3 Section (`#452`, `#458`) — measured, with exact parity

- Cut-plane slicing itself: **0.4–1.8 ms** across 5 fixtures. This **falsified** "Plan B"
  (cached per-object 3D solids).
- At realistic 1–2 m depth, classification is **0.1–0.3 ms** (10–58 pairs), exposing a
  **~15 ms depth-independent `O(document)` floor** in `evaluateLayoutSection` — every call
  re-collects and sorts all sources. At 1 m on `wide`, **3,706 of 4,242** faces of included walls lie
  wholly outside `[ε, depth]` yet still run `clipSectionFace` (**5.23 ms** vs 1.41 ms for real cuts)
  and `suppressedFaceSegments` (**7.09 ms**).
- Occluder SAH-BVH (`#458`): occluder visits **~100× lower** on `wide`; classifier
  **102.2 → 30.3 ms (3.37×)**; end-to-end **207–291 → 135–152 ms (1.5–1.9×)**;
  **0 bit-level mismatches**. Never regresses small fixtures (a uniform-grid prototype ran 0.4–1.6×
  and was rejected).
- Fragment pick grid + proven perspective radius: **18.2–41.9×** faster picks
  (`wide` 1281.8 → 70.4 µs, `curved` 328.0 → 7.8 µs), bit-identical `distanceCss`, fragment, layer and
  local point. The bound `f·h / (wMax·distMax)` was verified over **147,636** queries (tightest
  empirical ratio 1.0017× the floor) and holds **only** for `projectionKind === 'perspective-3d'`
  with `wMin > 0`; otherwise it falls back to the exact linear scan — never a guessed multiplier.
- `layout.plan@1` retention: **0.9–3.1 ms** for `Plan (SL1)` even on the 213-wall `wide` fixture.
- **Scope limit:** `N13` certifies `cut` caps only. It does **not** certify `projected`, `hidden`,
  occlusion or picking (`docs/README.md:101`, `apps/editor/perf/sl-family/FINDINGS.md:359`).

### 5.4 What was never measured

No multilevel fixture, differential, prototype or probe was built. The eight experiments in §15 are
owed, and every claim about multilevel cost in this document is an inference from the single-level
measurements above, not a result.

---

## 6. Precedent mechanisms and their design implications

Feature comparisons are useless here. Each row records the *mechanism* and the *failure mode*, then
the implication for Biskiq. This is the material most easily lost when transcripts are pruned.

### 6.1 Professional BIM and CAD

| Precedent | Actual mechanism | Failure mode | Implication |
| --- | --- | --- | --- |
| **Revit** | `Levels` are infinite planes used as base/top parametric constraints with numeric offsets; plan visibility is computed mathematically per view via 4-plane `View Range` (Top, Cut, Bottom, View Depth) + a 16-weight cut/projection line table + optional halftone underlay | Hard **modal tool locks**: Level creation is only available in elevation/section, Walls cannot be drawn in elevation. Slanted walls, split-level galleries and sunken courts outside the active Cut Plane/View Depth **vanish from plan** unless rescued by per-category view filters | *Copy* the mathematical 4-plane view range as the model for active-level Plan cut+depth, and the cut-vs-projection weight table as the model for `cut/projected/hidden/symbol`. *Refuse* the modality: Biskiq authors levels from Index/Head, not by switching view type |
| **Vectorworks** | Three tiers: `Stories` (Z containers that cannot hold objects) → `Story Levels` (abstract binding planes, max one per type per story) → `Design Layers` (workspaces at Story Z + offset). Editing a Story Z prompts a modal cascade (this story only / this and above / all) | Double-height and split-level push a Story Level past its parent Story bounds → brown overlap conflicts; friction is severe enough that experienced users **abandon Stories** and set raw Z on Design Layers | *Copy* the cascade as an **explicit pre-commit choice** (this level / this and above / all) rather than a modal on a datum edit. *Refuse* the three-tier container proliferation: a Level in Biskiq is a datum + planarity key, not a container that owns or forbids geometry |
| **Archicad** | Fixed Story hierarchy + Floor Plan Cut Plane + `Virtual Trace` (ghost any story/section/elevation alongside the active plan) + Pet Palette boolean cutouts on slabs + Solid Element Operations | `Virtual Trace` on dense models causes severe frame drops; atria need separately coordinated slab holes per story | Validates ghosting an inactive storey (Biskiq's quiet hairline trace). Also warns that ghosting must be **semantically filtered** and that per-storey slab holes need one explicit void authority |
| **Snaptrude / Rayon** | Snaptrude renders 3–10 storeys simultaneously at >30 FPS using perceptual encoding (active = heavy black, above = translucent blue, below = translucent red, distant = ghost grey) and updates upper stair landings live. Rayon puts plan and drafted sections side by side | Dense furniture on 3+ co-rendered floors becomes visual soup without semantic LOD filtering. Rayon has **zero volumetric sync**: move a wall in plan and the section is stale | Confirms that multi-storey co-rendering *works* only with (a) semantic LOD on inactive levels and (b) one authority feeding every view. Biskiq already has (b); (a) is a requirement. The colour scheme itself is **unusable here** — see §10 |
| **Chief Architect** | Closed Wall loops implicitly form Rooms whose dialog `Floor` and `Rough Ceiling` drive Wall heights; `Open Below` deletes the floor platform | No direct 3D floor/ceiling handles (multi-tab modal Room Specification); split-level party walls expose exterior siding indoors unless manually split; **top-down dependency trap** — `Build New Floor` resets customised Floor 1 ceilings, and two different Floor 2 floor heights over one Floor 1 room **disable Floor 1's Ceiling field with a blocking alert** | This is the canonical failure of Room-owned vertical data. Biskiq's ratified model already forbids it (Rooms derive, never own overheads; Wall `top` is the only top authority). The `Open Below` concept survives only as `overhead: 'open-to-sky'`, and the locking alert must never appear: refusals happen at the gesture, in words, before commit |
| **Rhino 8 / VisualARQ; Shapr3D** | Rhino `ClippingPlane`/`SectionTools` with per-layer/object `Clip Participation` and finite `Clipping Depth`. Shapr3D pairs adaptive construction planes + cursor parameter cards with `Section Views` that draw **bold silhouettes around section capping polygons** | Rhino bug **RH-75238**: dragging an object *through* an active clipping plane collides unclipped mesh, yellow wireframe and live cap. Pure layer-include or object-include clip lists go stale the moment new walls are drawn | Two direct requirements: (1) **suspend or ghost clipping on the object being dragged** (Biskiq's `SL1` currently clips Scene objects mid-drag); (2) clip participation must be `include set, except objects`, not a static list. The bold cap silhouette is the reason wall-on-slab contact reads correctly and is worth copying for caps |
| **SketchUp** | Per-floor Groups/Components in Outliner + Tags + Scenes; double-click with `Hide Rest of Model` hides other floors **and recomputes the OpenGL near plane**; one Section Plane per group context | Ungrouped faces weld ("sticky geometry"); coplanar Floor 1 ceiling + Floor 2 floor **z-fight** across groups; only one section plane per context, so horizontal + vertical cuts need nested groups; post-Push/Pull edits to thickness/pitch are destructive | The near-plane recompute is the real mechanism behind comfortable interior zoom — relevant to Biskiq's camera framing on a storey. The z-fighting and stickiness are exactly the two failure modes Biskiq's derived model must avoid, and the `floors[0]` bias bug (§8F) is the same z-fight by another name |

### 6.2 Creative tools, games and spatial viewers

| Precedent | Actual mechanism | Failure mode | Implication |
| --- | --- | --- | --- |
| **The Sims 4** | 7-storey stack including 2 basements. Wall push/pull arrows carry furniture; selecting a room and stepping up a floor exposes a **glowing yellow perimeter** with one-click Remove Ceiling / Remove Floor; stairs auto-cut upper tiles and widen by side drag; `Platform` tool steps sub-room floors in discrete 15 cm clicks | Lot-wide **global foundation slider** made a grade-level pavilion beside a plinth building impossible; upper storeys must start their drag over existing support, forcing build-then-delete for floating volumes | Validates one-click overhead removal and discrete risers (Biskiq: Lift, Region elevation). Explicitly rejects a **global** datum slider and the "must start over support" gesture rule: Biskiq must allow creating a level with no support beneath and disclose what rests on what |
| **Tiny Glade** | Decoupled boundary gizmos (`Z_min` base vs `Z_max` eave, side-normal pulls) instead of pivot scaling; continuous roof morph (`ridge ∈ [0,1]`, curvature `[-1,1]`); Tier 0 source separate from Tier 1 spatial chemistry (elevating `Z_min` spawns piers/stilts/arches; path ∩ wall cuts archways; overlapping masses union); raycast against smooth analytical proxies | Opaque exteriors with **zero interiors**; L/T/U plans need overlapping boxes with hidden internal seams; grazing path×wall crossings flicker without Schmitt-trigger hysteresis (25° spawn / 15° destroy); proximity gluing fuses buildings across alleys; no non-grid alignment inference | The strongest precedent for Biskiq's own division: authored source, derived chemistry, proxy picking. The parameterisation (base and top as separate handles, not a scale) is what makes Wall `height` vs `top` feel direct. The hysteresis and gluing failures are why Biskiq refuses proximity-inferred topology and float-bucket grouping |
| **Townscaper** | Relaxed irregular quadrangular 2D grid extruded into voxel columns; Marching-Cubes/WFC corner lookup turns subtractive base deletion into arches, bridges, courtyards and stairs with no UI | Locked to grid topology and a pre-authored tile library; no interiors, no slab-vs-ceiling control, no exact dimensions | Proves subtractive vertical authoring is satisfying; useless as a representation. Do not import voxel abstraction to get arched openings |
| **TrenchBroom / Hammer / UE5; House Flipper** | Convex brushes and CSG greyboxing; UE5 adds instant 1:1 character playtest for vertical sightlines | Brush/CSG loses semantic room/wall/opening identity once cut; runtime mesh booleans stall at **50–500 ms** and emit non-manifold slivers | Confirms the ratified refusal of authored room volumes and runtime CSG. 1:1 eye-height inspection is nonetheless the right *reading*, and Biskiq has it (Experience/Preview) without needing CSG |
| **Matterport / Zillow 3D Home / Arkio / ShapesXR** | Dollhouse views, floor-plan overlays, and (Arkio/ShapesXR) continuous scale-shifting between macro worktable and 1:1 human sightlines | Empirical usability work shows Matterport's 3D dollhouse is **slower and more error-prone for clicking interior rooms than a clean 2D plan** because upper walls and slabs occlude | Directly supports Biskiq's Plan-first selection and active-level opacity policy. Do not make the dollhouse the primary editing surface |

### 6.3 Geometry kernels and invariants

| Mechanism | Failure mode | Implication |
| --- | --- | --- |
| **Weighted straight skeletons** (wavefronts `n_i · x = d_i + w_i max(0, t − δ_i)`) unify hip/gable/jerkinhead/mansard over holed polygons | IEEE-754 split/vertex-event inversions near 180°, ridge-axis popping when `W ≈ L`, facet-fan explosion on polygonised curved walls | A skeleton roof is a possible future `top` evaluator, not a first-delivery feature. Exact predicates, not float tolerances, are required before it is trusted |
| **Interior ceiling offsets** need dihedral miter planes (`n̂_miter = Σn̂_i / ‖Σn̂_i‖²`) or exact plane-arrangement offsetting | Naive vertex-normal averaging self-intersects at valleys | Any "ceiling follows the roof underside" feature must offset by arrangement, not by averaged normals |
| **3D curve frames** — Frenet-Serret | Normal flips 180° at inflections | Curved Walls must not use Frenet. Double-reflection RMF gives `O(h⁴)` twist-free sweeps, but architectural walls and `upright` balustrades must lock plumb to world **+Y**, while a moulded handrail follows a `pitch` frame. Two frames, chosen by element, not one |

---

## 7. Audit facts [A] — what breaks today, de-duplicated

Severity: **S1** corrupts topology or data · **S2** wrong geometry, pick or support · **S3** cosmetic
or ergonomic. Two independent read-only audits overlapped; entries are merged and de-duplicated.

### A. Schema, codec, authored representation

| Sev | Fact | Reference |
| --- | --- | --- |
| S1 | Singular `floor: LayoutWallFirstFloor`; **no `floorId`/`levelId` on `LayoutJunction`, `LayoutWall`, `LayoutWallFirstRoom`, `LayoutWallOpening`, `LayoutRegion`, `LayoutObject`** | `wall/types.ts:428–448`, `34–42, 111–114, 244–264, 280–296, 337–358, 451–461` |
| S1 | Codec root admits `'floor'` only; `'floors'` is `unknown_key` | `wall/codec/schema.ts:30–41, 57` |
| S2 | `parseFloorV5` bounds `Number.isFinite` only — no 1,000 m clamp on level elevation | `wall/codec/parse-structure.ts:170–183` |
| S2 | `parseRegion` rejects `elevation < 0` and `overhead @ 0` — sunken slabs and basements are unrepresentable | `wall/codec/parse-structure.ts:527–544` |
| — | Correct as-is: `Wall.height`, `Opening.sillHeight`, `Region.elevation` are all floor-relative | `wall/types.ts:197–212, 249, 286–287, 455` |
| S1 | `LayoutObject.position` and every `SceneEntity` pose are **absolute world Y with no floor or support binding** — a datum edit strands them | `wall/types.ts:34–42`; `scene/contracts.ts:252–406` |

### B. Compiler, derived geometry, caching

| Sev | Fact | Reference |
| --- | --- | --- |
| — | **Seam:** `CompiledPhysicalWall.floorId`, every `CompiledQuery*` `floorId`, and `CompilerSource.floors[]` already exist | `geometry/types.ts:166–170, 318, 341, 364, 370, 392, 635–652` |
| — | **Seam:** `compileLayoutGeometrySource` already loops `source.floors`; `routeCrossesWall` already resolves per-wall datum | `geometry/compiler.ts:391–533`; `world/route-wall-read.ts:41–44, 155–163` |
| S1 | **`CompiledRoom`, `CompiledJunction`, `CompiledRegion` carry no `floorId`** (Room keeps scalar `floorElevation`) | `geometry/types.ts:257–278, 610–633` |
| S1 | Single-floor compile: `document.floor.elevation`, `floors: [{ floor, rooms }]`, Room reuse keyed on one `floor.id` | `geometry/compiler.ts:241, 278, 283, 289, 334, 365` |
| S1 | `physical-walls.ts` / `junctions.ts` read `document.floor`; junction `bounds3` uses one scalar elevation | `geometry/physical-walls.ts:84–85, 225–266, 360–367, 386–388, 448, 479–550, 616–618`; `geometry/junctions.ts:35, 122, 160, 165, 196` |
| S1 | `LayoutCompileReuse.retainedFloor` caches **one** `CompiledFloor`; prune omits regions and extra floors | `geometry/reuse.ts:156–164, 242, 435–492` |
| S1 | The **delta world** hardcodes one `floorId`/`floorElevation`, builds `floors: [floor]`, merges all bounds, and stamps one elevation on every wall patch | `geometry/delta/{units,world,retained,delta-builders,snapshots,seed,diff}.ts` (e.g. `diff.ts:141`, `snapshots.ts:18–22, 99`) |
| S2 | `buildCowWrapper` / `withLayoutVectors` copy `floor: baseline.floor` — would drop a `floors` array | `world/cow.ts:523`; `kernel/source-collections.ts:81` |

### C. Topology, validation and queries — the cross-floor contamination cluster

This cluster is the highest risk: it does not merely mis-render, it **merges two storeys into one
connected component** and then rewrites authored geometry.

| Sev | Fact | Reference |
| --- | --- | --- |
| — | **Seam:** components partition by shared Junction IDs, never coordinates; disconnected graphs at identical XZ already coexist and skip coincidence/chord/crossing checks | `room/topology-components.ts:43–90, 198–216`; `topology/wall-first.ts:29–62, 239, 294, 343, 402` |
| S1 | `validateClosedWallContacts` is **document-global** — any upper wall touching a lower round room's XZ locus fails `closed_wall_isolated` | `topology/wall-first.ts:106–213` (called `L252`) |
| S1 | All unattached junctions share one component → stacked junctions within 1e-9 fail `duplicate_junction_point` | `room/topology-components.ts:183, 210–214`; `topology/wall-first.ts:233–239` |
| S1 | `planWallChain` validates `levelId` on the baseline but **never checks snap targets belong to it** — adopting a cross-level `hostWallId`/`junctionId` merges floors | `wall/chain-plan.ts:89–245`; `wall/chain-noding.ts:114–158` |
| S1 | `planWallSegment` coordinate-matches junctions document-wide to inherit birth height | `wall/chain-segment.ts:79–81, 93–97` |
| S1 | `resolveLayoutSnap` has no floor filter and synthesises phantom `wall-intersection` snaps where two floors' walls cross in plan | `plan/snap/resolve.ts:121–291`; `plan/snap/features.ts:339–367` |
| S1 | `spacePlacementIssues` runs pairwise 2D XZ across **all** Rooms when any Space is open; `space-create` screens against all Walls and Rooms; the certified index invalidates on it; reconciliation's carried-outline gate retires Spaces | `room/space-placement.ts:42–85`; `room/space-create.ts:239–295`; `world/certified-index.ts:185`; `room/reconciliation.ts:489–540` |
| S2 | `reportNestedLoops` runs 2D XZ containment across all faces → false `nested_boundary_loop` for stacked Rooms | `geometry/face-extraction/polygons.ts:45–82` (via `extract.ts:207`) |
| S2 | `spaceAtPoint`, `findPolygonContaining`, `regionsOverSpace`, `projectPointToSpans` are level-blind | `geometry/queries.ts:63–96, 110–126, 189–262` |
| S1 | `regionGeometryIssues` calls `regionVerticalBand(region, 0)` — hardcoded `datum = 0` gives false `region_overlap` for stacked slabs **and** misses real inter-storey collisions | `room/region-validation.ts:190` |
| S1 | Wall↔roof relations and both fits hardcode `compiled.floors[0]` — a 6.5 m roof on a +3.5 m storey writes `wall.height = 10.0` | `room/region-relations.ts:196, 222–250`; `room/region/fit.ts:263, 282–317, 369, 388, 405–432`; `room/region/fit-sloped.ts:66–146, 251–282, 311–331` |
| — | **Seam:** reconciliation correspondence is component-authorised — stacked Rooms keep identity when upper walls are drawn | `room/reconciliation-correspondence.ts:55–116, 376–384` |

### D. Plan (`layout.plan@1`) and Section (`layout.section@1`)

| Sev | Fact | Reference |
| --- | --- | --- |
| S1 | Plan adds `context.datumMeters` to **every** wall and opening regardless of `wall.floorId` → all storeys drawn as `cut`/`symbol` on the active datum | `plan/representation/geometry.ts:169–212, 237–260`; `membership.ts:382–390`; `retainer.ts:175–262, 738–816` |
| S1 | **No upper cut ceiling** — `depthMeters` bounds downward only (default **100 m**), so upper `room-floor`s and objects are `included` and drawn `projected` | `geometry.ts:143, 153`; `membership.ts:237–266`; `stage/plan-parameters.ts:21` |
| S2 | Plan support → Space association is pure 2D XZ → `{ kind: 'ambiguous' }` for stacked Rooms; paint bleeds across floors | `plan/surface-reference.ts:529–565, 601–611` |
| S2 | Paper Plan stamps **all** Scene footprints at one elevation and sorts only by `PAPER_LAYER` | `stage/paper-plan.ts:875–898`; `stage/paper-scene.ts:298–343` |
| S2 | Room labels emitted for all floors; 2D overlap culling lets lower-floor labels suppress upper ones | `stage/room-labels.ts:15–35, 54–76`; `stage/route/stage-viewport.svelte.ts:279–290` |
| — | **Seam:** `evaluateLayoutSection` already builds `floorElevations(compiled)` and offsets each wall/opening by its own `wall.floorId` | `plan/section/evaluate.ts:161–165, 182–208, 240–301` |
| S2 | `wall-section.ts` emits side/top/end caps but **no bottom face** — cantilevered upper walls lack undersides | `plan/section/wall-section.ts:160–252` |
| S2 | Section dimensions emit one `±0.00 m` datum and measure from `v = 0` → a 3.0 m wall on a +6.4 m storey reads **9.40 m** | `stage/section/section-dimensions.ts:67–75, 251–269, 325–329, 411` |

### E. Stage, interaction and authoring

The migration's centre of gravity is one scalar read everywhere: **90 files / 345 occurrences of
`datumMeters`; 22 files reference `layoutLevelId`**.

| Sev | Fact | Reference |
| --- | --- | --- |
| S1 | `StageDomainRead` exposes **singular** `layoutLevelId` and `datumMeters`; every Stage consumer reads them | `stage/accepted-read.ts:24–26`; `stage/source-admission.ts:103–105, 130–131` |
| S1 | `projectedScene` projects **all** junctions and walls to `y = datumMeters` with no floor filter, and `inkTargetAt` hit-tests against it → drawing on Level 2 splices into Level 0 topology | `adapters/layout/stage-pointer.ts:28–144`; `ink-targeting.ts:46–127` |
| S1 | `classifyTypedChainPoint` / `boxChainDraft` search all document junctions and walls when typing coordinates | `adapters/layout/chain.ts:112–177, 432` |
| S1 | Region Ink calls `pointerDatumPoint` instead of a working-plane point at `datum + elevationNow()` | `stage-pointer.ts:28–33, 66–145`; `region-ink-session.ts:233` |
| S1 | Openings **cannot be placed** on a wall whose floor ≠ `datumMeters`; sill/head drags subtract `datumMeters` instead of the host wall's floor | `opening-placement-session.ts:272–300, 688`; `opening-gesture-session.ts:212–276, 349, 415` |
| S1 | Every precision/region/split/join/room planner rejects any level but `data.floor.id` | `precision.ts:390–407`; `precision-planners.ts:641–646` |
| S1 | `StageMatGround` is an **opaque, depth-writing** plane at `datumMeters − 0.004` — a raised datum buries lower floors; datum 0 buries basements | `stage/shell/StageMatGround.svelte:6–10, 63–66, 81, 96, 106` |
| S1 | Unroll/development uses global `datumMeters` instead of the wall's floor → the unfolded sheet, hinge, pin and grid teleport vertically | `stage/shell/StageWallDevelopment.svelte:39, 190, 203–204, 252, 274–278, 313, 340, 381`; `readings/unfold-host.svelte.ts:24` |
| S2 | `slice-cut.ts` forces `lowerY = null` whenever `lowerY <= datumMeters` → cannot clip a storey out of the one below in 3D | `stage/slice/slice-cut.ts:216–226` |
| S2 | Height Sheet clamps `heightMeters >= 0` and drops negative ticks → basements and sunken slabs unrepresentable | `stage/stage-height-sheet.ts:77–79, 109–111, 214–216`; `shell/StageHeightSheet.svelte:88, 136–138, 347` |
| S2 | Height ticks publish only `Floor @ 0`, Regions and box/cylinder objects — **no level datums, no wall tops** | `adapters/layout/layout-contributions.ts:440–470` |
| S2 | 3D wall pick quads and cutaway caps mix `datumMeters + span.bottomY`; measure snaps every junction to `datumMeters`; the `innermost` Room tie-break ignores elevation | `layout/plan-pick-geometry.ts:370–448`; `plan-pick-provider.ts:507–549, 591–610` |
| S2 | Lift moves only `room-lid` and `overhead` Regions — the storey above (floor, walls, furniture) still blocks the view | `layout/interior-lift-store.svelte.ts:86–103`; `readings/lift-host.svelte.ts:1–161` |
| S2 | Region authoring treats `region.elevation` as offset from one datum, forbids negative Terrace / `<= 0` Roof, and "Fit to space" point-in-polygons across all Rooms | `LayoutRegionCard.svelte:219, 339–358`; `region-planners.ts:253` |
| S3 | **No Floor/Level Card or writer exists** — `layoutSubjectOf` admits only wall/opening/object/region; the base field is a disabled placeholder | `precision.ts:462`; `LayoutCardFields.svelte:616–621` |

### F. Render and Visitor

| Sev | Fact | Reference |
| --- | --- | --- |
| S1 | Region representation hardcodes `floors[0]` as the datum for the coplanar-slab `polygonOffset` bias → upper-storey floor Regions **z-fight**; a cacheKey match can skip recomputing the bias | `render/layout-region-representation.ts:152, 158–160` |
| S2 | Room floor/ceiling are single-sided zero-thickness polygons → from below you see through an upper Room's floor | `render/layout-room-representation.ts:284–317` |
| S2 | Vertical surface UV `v` is floor-local → a visible texture seam at every storey boundary | `lib/layout/wall-mesh-sections.ts:224–236, 439–442` |
| S2 | `wall-cutaway-seams` mixes **world** `minY/maxY` with **floor-local** bands → empty intervals above datum 0, dropping junction seam caps; `wallTop` also ignores the sloped peak | `lib/layout/wall-cutaway-seams.ts:94–96, 462–466, 500–504` |
| S2 | World ground disc sits at `groundY − 0.05` and is bound to `datumMeters` → slices the building when the datum rises, hides basements at 0 | `WorldEnvironment.svelte:49, 165`; `StageCanvas.svelte:449` |
| S2 | Visitor carries three hardcoded `y ≈ 0` ground meshes (preview plane −0.02, environment disc, radius-22 m plinth at −0.08) | `VisitorPreviewSurface.svelte:390, 395`; `VisitorLayoutShell.svelte:28, 261–263`; `GroundPlinth.svelte:10` |
| S3 | No enclosure/reflection probe exists (one global procedural sky) — a T2 `P5` dependency, not a multilevel regression | `lib/render/**` survey |

### G. Scene, project-model and F.1

| Sev | Fact | Reference |
| --- | --- | --- |
| S1 | `restSupport` calls unconstrained `resolveSupport(..., null, ...)` instead of `resolveSceneSupportAtOrBelow` → with a storey above, `sceneEntityLift`, `planSetLift`, `planResizeOnFloor` and `planPlaceOnFloor` fail `support-choice-required` | `scene-planning/operations/support.ts:343–374` (L361); `transform.ts:135–136` |
| S1 | `queryOverheadSupports` takes no `scope.floorId`, selects the floor by `roomIds.includes`, falls back to `floors[0]`, and emits undersides only from `room-lid` and `overhead` Regions → a Level-1 pendant can mount on **Level 2's** lid | `room/floor-support/overhead.ts:237–433` (L309–310); `scene-planning/group-copy.ts:183–214` |
| S1 | `unit.layout@1` resolution rejects every `levelId !== floor.id` and every non-empty `structureInstancePath`; `frameResolvers: []` | `references/unit-resolution.ts:237–251, 372, 604` |
| S1 | Finish target validation hardcodes `layout.floor.id` → painting a second-floor surface refuses `invalid-target` | `scene-planning/finish/targets.ts:501–503`; `finish/plans/register.ts:281–283` |
| S2 | `queryWithDatum` omits `scope.floorId` and falls back to `geometry.floors[0]` | `scene-planning/support.ts:417–445` |
| S2 | Room membership filters witnesses to `source.kind === 'room'`, ignoring Region witnesses | `adapters/scene/room-membership.ts:84–86` |
| S2 | Compose-task moves discard `support.worldPoint[1]`; select-mode drags pass it — inconsistent support choice on overlapping floors | `placement-binding.ts:702–709`; `scene-session.ts:167–199` vs `object-mark-session.ts:455–493` |
| S2 | Drawn Forms intersect the datum plane and call `planCreateForm` with `position: [0,0,0]` and no support choice | `adapters/scene/shape/draw-session.ts:145–191, 237–254` |
| S2 | Plan Scene picking intersects the datum plane and probes halo at `input.datumMeters`, not the entity Y | `scene-contributions.ts:580–602`; `plan-scene-hit.ts:151–200` |
| S3 | Portals require both Rooms to reference one `opening.wallId`; no schema exists for stair/void vertical connection | `wall/portals.ts:45–106` |
| — | **Seam:** placement evidence already emits per-witness `layout-location { levelId }` and `floorId` | `scene-planning/place-object.ts:300–335` |
| — | **Seam:** `surfaceFinishes` / `applySurfaceLineage` key on document-unique IDs → already work across levels unchanged | `scene-surface-reference.ts:5–13`; `surface-lineage.ts:71–210` |

### H. Build ratchet

`tools/metrics/budgets.json` enforced by `npm run test:arch` is shrink-only: unbudgeted files ≤ 600
lines, top-level functions ≤ 200. **Zero headroom** on the files most exposed:
`look/finish-authoring.svelte.ts` 1366 · `project-session.svelte.ts` 1338 ·
`region-gesture-session.ts` 1225 · `look/finish-card.svelte.ts` 1121 · `stage-session.ts` 1088 ·
`stage-facade.ts` 1064 · `ink-session.ts` 1062 · `drawing-planners.ts` 1056 ·
`scene-session.ts` 1048 · `workspace-host.svelte.ts` 1016 · `paper-plan.ts` 1006 ·
`curve-gesture-session.ts` 1000 · `wall-gesture-session.ts` 990 · `LayoutRegionCard.svelte` 940.
At the ceiling: `precision.ts` **600/600**, `layout-marks.ts` 585, `layout-contributions.ts` 568.
Every multilevel PR must **split before it adds a line**; budget work is part of scope, not polish.

---

## 8. Three cross-cutting risks that need explicit resolution

These are not rows in the register because they are conventions, not single-file defects.

### 8.1 Negative spatial-query invalidation [O]

`broad-research/all-visible-editing-and-town-overview.md:160–176` establishes the rule that any
multilevel implementation inherits:

> "Cache negative spatial queries as dependencies too: inserting an entity into a previously empty
> region must invalidate the old 'no conflict' result. Merely tracking entities returned by the
> previous query is unsound. Record query cells/ranges or index node versions, old and new extents,
> and conservative invalidation."

Why it matters *more* multi-level: the compiler is expected to reuse per-level derived geometry
(P4). A cached "no conflict" certificate for a region of Level 1 is invalidated by inserting a Wall
or slab on Level 2 at the same XZ if any query is level-blind — and several are ([A] §7C). The same
document separates topology maintenance from embedding updates inside the one compiler
(`:138–158`) and warns that a bounding box with no nearby segment is not a proof about enclosing
faces. **Unresolved:** whether Biskiq's `DynamicBvh` / `createPlanBoxIndex` / certified world index
carry negative-query dependencies at all, and what a level-qualified certificate key looks like
(`(floorId, cell, nodeVersion)` is the obvious candidate, unproven).

### 8.2 Subject-datum gesture risk [A]/[O]

A distinct failure class recurs across §7E and §7G: a gesture, mark, handle or snap resolves the
**active level's** datum instead of the **subject's own** floor. Every instance produces the same
symptom — the thing you are dragging, measuring or drawing jumps by the storey elevation.

Known instances: `layout-marks.ts:116, 465`; `layout-subjects.ts:195`; `wall-scalar-session.ts:138,
219`; `wall-top-frame.ts:64, 102–103`; `candidate-preview.ts:52–266`; `layout.adapter.ts:124, 631`;
`opening-gesture-session.ts:212, 349, 415`; `plan-pick-provider.ts:598–610` (measure snap);
`StageWallDevelopment` and `unfold-host`; `scene-contributions.ts:240` (Height Sheet ticks skip
anything not within 5 cm of the active datum).

**Rule to adopt before implementation [P]:** every gesture and mark resolves its datum through
`elevationByFloor.get(subject.floorId)` (or the compiled subject's own `floorId` once P3 lands) and
never through `snapshot.domain.datumMeters`. The active level's datum is a *view* fact; the subject's
is a *geometry* fact. A lint-style test that fails on `datumMeters` inside subject-scoped code would
be cheaper than the migration itself.

### 8.3 Unresolved wall-span coordinate convention [O]

`CompiledSolidSpan.bottomY/topY` (`geometry/types.ts:197–205`) are **floor-local** in two canonical
readers: `plan/representation/retainer.ts:227–234` compares `entry.extent.minY !== datumMeters +
span.bottomY`, and `world/route-wall-read.ts` computes `bottom = datum + first.bottomY` per wall
datum. But `adapters/scene/support-occlusion.ts:241–242` passes `span.bottomY / span.topY` straight
into `boxFromSpan` as world Y.

Only one reading can be right. If spans are floor-local — which the two canonical readers and the
`LayoutWall.height` contract imply — then `supportOccluders` is a latent **S1** bug at any nonzero
datum: occlusion boxes for every wall sit a storey low, so support and placement rays pass through
the wrong volume. If spans are world-space, both readers double-add the datum and the Plan retention
key is wrong. Nothing in the type comment states the convention.

**Settle this before any datum moves.** The differential is trivial: compile one Wall at elevation 0
and again at 3.5 m and assert which consumer agrees. Do not "fix" `support-occlusion` first; the
convention must be decided once and documented on the type.

---

## 9. UX and shell constraints — non-negotiable, from the landed shell

The historical research predates the landed shell. These are collisions, not preferences.

| Area | Historical proposal | Landed reality / required adaptation |
| --- | --- | --- |
| Active vs. reference storeys | Chromatic overlays: active black, below terracotta-red 35 %, above dashed cyan 40 % | **Direct mark-grammar collision.** Cobalt dashed = *proposal*, red dashed = *refusal/erase*, gold = *selection*, and "owner and state never depend on hue alone" (`docs/design-system.md:172–194`). Use Paper's monochrome hierarchy: active `cut`/`projected` at full strength, below as a quiet hairline trace, above as `hidden` dashed. Reinforce with weight and dash, never hue |
| Level creation | Persistent floating Horizon Bar; `+ Add a floor above` with a post-commit **Ripple banner** | No floating elevator sidebar; no post-commit mutating ripple (violates preview-equals-commit and single-intent F.4). Level management belongs in **Index scope / Head location chip + Card actions**; roof-lift vs. leave is a **pre-commit option or a separate one-shot action** |
| Height Sheet | Pulling the sheet up auto-arms Draw and becomes mid-air paper | The landed sheet is **pure session view state** (`heightMeters` above the active datum, session-only pins). It must never arm Ink or author a Level; it feeds `cutHeightMeters` + `SL1` and `elevationNow()` only to Terrace/Roof Ink |
| Index | Outliner trees / story dialogs | Widen `WorldScope` (`'project' \| 'free' \| 'room:${id}'`) with `level:${id}`; crumbs `Project › Structure › Level 2 › Gallery`; sibling switcher = one-click level change; the collapsed **Head location chip** shows and switches the active level |
| Plan picking | — | Two storeys emitting `cut`/`projected` fragments make coincident walls and equal-area stacked Rooms ambiguous in `plan-pick-provider`. Active-level scoping, or non-pickable inactive ghosting, is mandatory |
| Readings | Interactive 2D section workbench; `L` explodes floors along Z | Section is an opaque vellum sheet that **refuses all edits** (`SECTION_EDIT_REFUSAL`). Lift hides lids/overheads **in place** with a dashed outline, not an exploded view. Dragging a Scene object across an active `SL1` slice clips it — needs gesture-scoped clip suspension or ghosting (Rhino RH-75238, §6) |
| Voids / mezzanines | Sims `Open Below` or a boolean void box | Double-height works today if lower Walls simply rise across both levels and the upper level wraps the void. **`G1` forbids holes in a `LayoutRegion`**, so a stairwell or lightwell inside a slab has no representation — a real gap |

**Historical traps that survive into this codebase** (verified at format 12):

1. Wall `top` is the only top authority; Room thickness was deleted in the V-series. `Split`/`Join`
   already refuse with `room_ceiling_changed`; any level move must respect P1–P8.
2. **`G1`** (single simple ring, no holes) and **`G5`** (conservative `[eave, eave + rise + thickness]`
   AABB band) mean a mezzanine under a high ridge refuses `region_overlap` even with 3 m of headroom.
3. `SP3` Space-on-surface scoping is unshipped; with one global `floor`, Level 2 cannot sit over
   Level 1 in XZ without partition.
4. Shared party walls across a split level: a `+0.6 m` Terrace raises the walkable floor but boundary
   Walls still start at the datum, so a `sillHeight: 0` door sits 0.6 m buried.
5. Datum-plane parallax: any 3D drawing or snapping on an upper level through `pointerDatumPoint`
   introduces severe perspective error.
6. `layout.section@1` is Layout-only (no Scene content), and `SL1` mesh caps scale linearly with
   triangles (Stop Condition 9: ~32 ms at 7k, ~200 ms at 50k, 120 ms settle, 250 ms ceiling).
7. F.1 multiplicity: `levelId` is defined but rejected, and world-local Scene objects will float when
   a level elevation changes — choose between honest resting-object disclosure and a compound F.4
   `layout + scene` planner.

---

## 10. `SP3` and `R`

### 10.1 `SP3` — five conflicts that must be resolved before implementation

These are [A]; the resolution in §10.3 is [P].

1. **Surface key `{ kind: 'datum' } \| { kind: 'region'; regionId }` has no meaning multi-level** —
   there is no singleton datum. It needs `{ kind: 'level'; floorId }`, which rewrites
   `spacePlacementIssues` (`room/space-placement.ts:42`).
2. **Same-elevation overlap is already broken on one level:** a Terrace at `elevation: 0` bypasses
   `I7`, because `G5` compares Region-vs-Region volumes only, never Region-vs-Room-floor planes.
3. **`spaceAtPoint` and Plan hit testing are flat 2D XZ** — a smaller upper Space steals the click
   from a larger lower Room (`geometry/queries.ts:110–126`; `plan-pick-provider.ts:507–549`).
4. **`queryFloorSupports` deliberately refuses raised Room floors.** `floor.ts:213–221` returns
   `contradictory-support-facts` unless `room.floorElevation` agrees with its floor datum — "two
   compiled facts describe one support: only their agreement is an elevation we may act on". A Space
   on a `0.3 m` Terrace therefore fails every Scene placement and membership query. Also
   `roomCeilingHeight` is `undefined` for a wall-less boundary (`geometry/rooms.ts:172–174`), so
   `ceilingElevation` must be defined for wall-less Spaces.
5. **"Remove the floor removes the Space unless a Wall still bounds it" contradicts the model:**
   Regions are world-local with no Junctions, while Walls require Junctions and have no base-elevation
   field. A hybrid Region+Wall boundary composer would be required.

### 10.2 `R` — low risk, two invariants

`R` is a session-only reading (no format change): it concatenates a Space's boundary Walls via
`composeSpaceBoundary`, clockwise seen from inside, showing the Room-side face through
`wall/development`, with `virtualEdges` as labelled gaps and V2 top profiles preserved. Invariants:
read the strip's vertical origin from the Space's **own** `floor.elevation`, never `document.floor`;
and refuse with words on wall-less Spaces.

### 10.3 Proposed resolution [P]

Keep `SP3` a **pure wall-less floor-Region Space**; anything with Walls belongs on a **Level**, where
the existing Junction/Wall `composeSpaceBoundary` already works. Sequence `SP3` with or after the
cutover. **This is a recommendation, not an authorised decision** — the owner may prefer
Wall-bounded Spaces on Regions, which would require the hybrid composer in (5).

---

## 11. Existing multi-floor support and Visitor seams

Already multi-floor-shaped. Build on these; do not replace them.

| Seam | Evidence |
| --- | --- |
| Per-wall and per-query `floorId`; `CompilerSource.floors[]`; compiler already loops floors | `geometry/types.ts:166–170, 318, 341, 364, 370, 392, 635–652`; `geometry/compiler.ts:391–533` |
| Section already resolves `floorElevations(compiled)` per Wall/Opening | `plan/section/evaluate.ts:161–165, 182–208, 240–301` |
| Component keys by Junction ID (never coordinates); disconnected graphs coexist at identical XZ | `room/topology-components.ts:43–90, 198–216`; `topology/wall-first.ts:29–62, 239, 294, 343, 402` |
| Stacked Room identity preserved by component-authorised correspondence | `room/reconciliation-correspondence.ts:55–116, 376–384` |
| `queryFloorSupports` already takes `scope.floorId`, validates it against the snapshot, filters polygons by it, and keeps per-floor witnesses separate even when coplanar | `room/floor-support/floor.ts:87–317`; `choice.ts:69–77, 138–140` |
| Per-wall datum resolution at read time (`wallDatum`, `datum + span.bottomY`) | `world/route-wall-read.ts:41–44, 76–100, 150–163` |
| Plan retention keyed by exact consumed fields, not generation | `plan/representation/retainer.ts:169–250` |
| **Local Wall development/unroll** is wall-local `(u, v)` on `[0..length] × [0..peakHeight]`, independent of floor datum — already correct on upper floors and sloped/gabled tops | `wall/development/core.ts` (`prepareWallDevelopment`), `wall/development/mesh.ts:35–190` |
| **Visitor already resolves each Wall's floor datum** for produced geometry: `floorElevationById` from `geometry.floors`, `roomElevation(wall.floorId)` for door portals and frames | `visitor/VisitorLayoutShell.svelte:76–86, 274–282` |
| F.1 `layout-location { levelId, structureInstancePath }`, `FrameReference`, `FramePlacement.datumMeters` | `project-model/src/references/types.ts:58–87, 121–142`; `validate.ts:131–156, 231–271`; `resolve.ts:206–260, 380–404` |
| Placement evidence already per-witness `levelId` / `floorId` | `scene-planning/place-object.ts:300–335` |
| Finish storage/lineage keyed on document-unique IDs — no schema change needed | `scene-surface-reference.ts:5–13`; `surface-lineage.ts:71–210` |
| `LAYOUT_WORKING_LEVEL_INPUT` + `levelId` already threaded through ~16 creation/deletion/duplicate planners | `plan/id-capture.ts:161–170` |
| Section evaluation memo (4-entry LRU, normalised reveal, `WeakMap` pick grid) | `stage/section/section-evaluation.ts`; `section-pick.ts:65` |

---

## 12. Scene and support specifics worth not rediscovering

- `queryFloorSupports`'s equality rule (§10.1-4) is a **deliberate invariant**, not an oversight.
  Any raised walkable surface must either resolve support through a different witness kind
  (`region-top` already exists at `floor.ts:254–311`) or the rule must be explicitly widened.
- `supportOccluders` omits `room-lid` and upper `room-floor` polygons, so a downward ray from above
  passes through a closed ceiling and places objects inside a sealed Room; conversely a lifted
  `overhead` Region still occludes because the function never consults `liftedSourcesNow()`.
- `acceptedSceneRoomMembership` computes `base = position[1] + contact·scale`, queries with a
  required elevation first, then falls back to `support(null)` when lifted — verify that
  `resolveSceneSupport` treats `requiredElevation: null` as "that surface" and not "all surfaces",
  or a lifted object on Level 1 will refuse between Level 0 and Level 1.
- Lights and artworks are pure world-space `position/rotation` with `project-root` F.1 targets: they
  will not follow a datum edit, and that must be disclosed or planned (§8.3 / trap 7).
- `queryOverheadSupports` / `overheadSupportSnapshotOf` appear to be called **nowhere in
  `apps/editor/src`** (tests only). **Open:** how ceiling fixtures actually mount today. Confirm in
  `look/fixture-placement.ts` and `adapters/light/light-placement-session.ts` before designing
  fixture support.

---

## 13. Performance: adopt vs. do not absorb [P]

**Adopt up front** (cheap, prevents an `O(building)` floor per edit):

1. **Level-keyed broad phase** — partition topology gates, `spacePlacementIssues`, `spaceAtPoint`,
   Plan candidates and compile reuse by `floorId`, plus a `[bottomY, topY]` / slab-AABB reject before
   face generation. See §5.3 for the measured cost of document-wide scans.
2. **Per-level compile reuse** — `Map<floorId, RetainedCompiledFloor>`, keying each Wall/Room/Region
   on its own datum, so editing Level 2 reuses all of Level 1 by reference.
3. **Per-elevation projection bounds with exact fallback** — storeys at different Y have different
   px-per-metre scales; derive the bound from `ViewportEvaluation` for that level's plane and fall
   back to exact ray–plane when `wMin <= 0` or edge-on. Never a heuristic multiplier.
4. **Single-level bit-exact differential gate** — a 1-level document under the multilevel encoding
   must produce `Object.is`-identical compiled Walls, Junctions, Rooms, Regions, `layout.plan@1` and
   `layout.section@1` versus the pre-multilevel baseline (`docs/README.md:98–100`; the `T-P1` /
   `T-R1` / `#458` precedent).

**Do not absorb** (deferred SL work, independent of multilevel): per-object cached 3D section shells
("Plan A"); the unreviewed `convex + seam-union` occlusion predicate; the `mesh-plane-section`
cap-rebuild rewrite (owner-sanctioned off-frame on 2026-11-17); and the falsified directions (derived
per-object solids, incremental Section visibility, Liang–Barsky fast paths, allocation-free scratch
classifier, global layered 2D coverage).

---

## 14. Unfinished audit coverage

Two read-only audits were cut off mid-scan. Their **completed** coverage is what §7 records. These
files were **never read** and must be audited before the blueprint claims completeness.

**Editor (`apps/editor/src/lib/**`)**

1. **Artwork** — `artwork/artwork-authoring.svelte.ts` (L172 `datumMeters`), `artwork-hanging.ts`
   (L60, L65 `eyeY = datumMeters + ARTWORK_EYE_LINE_METERS`), `ArtworkCard.svelte` (L47),
   `artwork-host.svelte.ts` (L36), `artwork-placement.ts`, `artwork-wall-move.ts`,
   `stage/route/stage-artwork-interaction.svelte.ts` (L256, 266, 310, 363).
2. **Light fixture mounting** — `adapters/light/light-placement-session.ts` (L100, 110, 202, 228, 291,
   401, 448, 455, 475, 486, 516), `light-gesture-session.ts` (L129, 136, 170, 187, 192),
   `light-guides.ts` (L90, 156, 162, 167), `light-marks.ts` (L28), `LightCardFields.svelte` (L98),
   `look/fixture-placement.ts`, `look/light-presentation.ts` (L132–161), `light-recipes.ts`,
   `light-aim.ts`, `aim-through-windows.ts`, `content/fixtures.ts`.
3. **Finishes / Paint / Align** — `look/finish-authoring.svelte.ts` (L756, 839
   `levelId: snapshot.domain.layoutLevelId`), `finish-library.svelte.ts` (L675),
   `colour-coat-port.ts` (L62), `finish-card.svelte.ts`, `finish-align.svelte.ts`, `align-chart.ts`,
   `paint-pick.ts`, `stage/stage-painter.ts`, `StageFinishAlign.svelte`,
   `look/appearance/world-sample.ts` (L60–120), `look/sky/sky-host.svelte.ts` (L50).
4. **Shell / Index / camera / experience** — `apps/editor/tests/lib/authoring/integration-ownership.manifest.ts`;
   `workspace/{escape-ladder,region-ownership,lifecycle-order,protocol}.ts` and
   `workspace/host/workspace-host.svelte.ts` (L280, 341, 347, 487, 656) +
   `host/wiring/stage-region-models.svelte.ts` (L77); `world-toolbar/*` (`WorldToolbar.svelte`,
   `InkPlate`, `SlicePlate`, `registry.ts`); `EditorCard/Head/HeadLocation/Index/IndexWorld`,
   `world-index-model.ts`, `index-labels.ts`; `stage-handles.ts`, `stage-session.ts`,
   `host-acceptance.ts`, `semantic-selection.ts` (L174 `layoutLevelId`), `selection-requalification.ts`,
   `route/stage-selection-view.ts` (L493 `Datum` fact), `route/stage-unfold-gestures.svelte.ts`
   (12 hits), `stage-input/keyboard/shell-commands/shell-selection/shell-state`;
   `experience/*` (controller L337–340, 373, 610, 811); `camera/editor-camera-framing*.ts`.
   Remaining gesture sessions: `wall-` (L650, 838, 858, 922), `junction-` (L256, 321, 355, 462, 550),
   `curve-` (L177, 197, 308, 437, 514), `round-room-` (L152, 210, 224, 238), `open-side-` (L297),
   `room-gesture-session.ts` (L126), `opening-repeat.ts` (L211), `LayoutOpeningRepeat.svelte` (L255),
   `round-room-card-actions.ts` (L52). Remaining `adapters/scene/*`: `scene.adapter.ts` (L87, 222),
   `candidate-presenter.ts` (L146–281), `group-preview.ts` (L44–45), `shape/upright-sheet.ts`
   (L20–49), `object-mark-form-geometry.ts` (L50), `object-card.ts`.

**Packages and API**

1. `packages/project-model/src/**`: `f4/*` (`prepareIntent`, cross-domain layout+scene lineage,
   working-level/frame/target checks), `channels/*` (`layout.plan@1` / `layout.section@1`
   negotiation, `datumMeters` handoff), `units/*` (F.2 `ProjectEnvelope`,
   `LAYOUT_UNIT_FORMAT_VERSION`, digests, `validateLayoutUnit`, Camera/Experience planners),
   `program/**`, `save/**`, `scene-codec/**`, `materials/{bind,target}.ts`, `package-format.ts`,
   `package-sha.ts`.
2. `packages/camera-core/src/**`: `viewport/{types,evaluate,intent,pose,projection,rebase,state}.ts`,
   `navigation.ts`, `camera/{framing-guard,motion,paths,types}.ts`, `scene-types.ts`,
   `experience-controllers.ts`, `guide-time-map.ts` — plan/orthographic projection, cut-plane and
   `datumMeters` assumptions, framing guards, connectivity across floors.
3. `packages/geometry-core/src/**`: `extrude.ts`, `profile.ts`, `predicates.ts`, `digest.ts`,
   `errors.ts` — confirm Form evaluation is local-frame and level-independent.
4. `apps/api/{src,tests}/**`: starter templates (`floor: { id: 'floor', … }`), Save/Publish codec
   gates, DB columns, v12 fixtures.
5. `docs/reference/{architecture,layout,scene}.md` — contract text vs. landed code for F.1
   `LayoutLocation`, `FrameReference` and multilevel semantics.

---

## 15. The eight decisive experiments still owed

None of these was run. Each must be a disposable compiler-backed fixture, with a frozen reference
where single-level behaviour must not move. Do not replace them with reasoning.

| # | Experiment | Passes if | Falsifies |
| --- | --- | --- | --- |
| E1 | Identical planar geometry at elevation 0 and 3.5 | Two components, two Rooms, no `duplicate_junction_point`, no cross-floor `space_overlap` | Level-scoped keying is insufficient; planarity needs a structure frame too |
| E2 | Overlapping storeys, then draw/edit/delete upper walls | Lower Room IDs, names and boundary cycles unchanged | Correspondence authorisation does not extend to levels |
| E3 | Move a level datum by +0.5 m | Authored sources unchanged; derived world Y moves exactly; every resting object is accounted for | World-local Scene objects cannot be carried honestly without a compound F.4 |
| E4 | Resolve a cross-level F.1 reference, then invalidate the target | Resolves to the right level; invalidation is explained, never approximated | `layout-location` needs an additional qualifier |
| E5 | Place an object at one `(x, z)` with two floors stacked | Support choice is unambiguous when scoped; overhead mounting picks the right ceiling | Support queries cannot be scoped by level alone |
| E6 | Sloped and gabled Wall on a +3.5 m datum, then fit to a roof | `wall.height`, `startRise`, `endRise`, `apexRise` are floor-relative and correct | The `floors[0]` fix is not local to the fit planners |
| E7 | Multilevel Section cut through two storeys | Correct per-storey cut faces, datum dimension marks, no phantom bottom face | The existing `floorElevations` seam does not extend to dimensions and bottom faces |
| E8 | Edit Level 2 only; measure compile and Plan retention | Level 1 compiled geometry retained by reference; work is `O(storey)` not `O(building)` | Per-level reuse is not reachable without restructuring the delta world |

Add to these the **wall-span convention probe** (§8.3): one Wall compiled at elevation 0 and at 3.5 m,
assert which consumer's arithmetic agrees.

---

## 16. Continuation path

**Step 0 — rebase.** `#459` merged after the anchor (`origin/main` is `b1a69eceb`). Re-read
`docs/plans/t2-look-atmosphere/production-foundation*`: its P4 surface mapping, P5
enclosure-dependent reflection, P8 fixture support and P9 Artwork are now authoritative and are
upstream of several rows in §7F and §7G.

**Step 1 — close the audit.** Read only §14. Do not re-scan `layout-core` or the editor Stage/adapter
core; §7 is the line-audited record.

**Step 2 — run §15.** Eight experiments plus the span probe. Freeze the current single-level outputs
first (that is P6's differential gate, and it is the only way to prove nothing moved).

**Step 3 — settle the conventions.** §8.1 negative-query invalidation, §8.2 subject-datum rule,
§8.3 span convention. Each is a short decision with a test, and each blocks a whole family of fixes.

**Step 4 — make the owner decisions** in §17. Do not write a blueprint that presumes them.

**Step 5 — write the blueprint** to the `#459` standard, with §4's P-items marked as proposals until
the owner accepts them. Budget splits (§7H) belong in each PR's scope.

**Step 6 — only then** implement, slice by slice, with the differential gate green throughout.

**Proposed spine [P]** (shape only): codec 13 → compiled floor-keying + bit-exact differential →
level-scoped topology/validation/queries → F.1 + Finish targets → Stage datum plumbing (~90 files) +
ground/plinth → Plan and Section per level → level authoring UX (Index scope, Head chip, Card actions,
Height Sheet ticks) → Scene support and overhead → Visitor and release. This is a recommendation from
the dependency order in §7, **not an authorised sequence**; the owner may reorder around the benchmark.

---

## 17. Decisions that require owner authorisation

1. **Sequencing:** which of the brief's three strategies (§1.7) — and therefore whether `SP3`/`R`
   wait for the cutover.
2. **Encoding:** `floors[]` + `floorId` everywhere + format 13, or a less invasive scheme (P2).
3. **`SP3` shape:** wall-less Region Space (P5) or Wall-bounded Spaces on Regions (needs a hybrid
   composer).
4. **Structures in the first delivery:** the contract ratifies structure-local frames, but no code
   exists; a single implicit structure is the smaller first step.
5. **Datum-edit policy:** honest resting-object disclosure, or a compound F.4 `layout + scene` move.
6. **Voids:** how a stairwell or lightwell cuts a slab, given `G1`.
7. **Camera datum transition** when the active level changes, without violating `@portfolio/camera-core`
   authority (Invariant 1).
8. **Effort estimate**, split into resolved engineering versus remaining empirical uncertainty. None
   exists; §15 is the input to producing one.

---

## 18. Where the evidence lives

All pinned to this repository at `13d3d51e0`; no external session state is required.

| Claim class | Source |
| --- | --- |
| Ratified semantics | `docs/reference/layout.md:476–500`, `architecture.md:208–212`, `scene.md`, `persistence.md`, `docs/design-system.md` |
| Rejected/competing models | `broad-research/multi-level-spatial-authoring-ux.md`, `research-6-unified-reconciliation.md`, `procedural-architectural-authoring-assessment.md`, `biskiq-integrated-product-synthesis.md`, `north-star-2026-11.md` |
| Continuous-elevation falsification | `prototypes/p3-vellum/DESIGN.md:48–57, 159–160`; `src/model/{types,settle,ops,offers,derive}.ts` |
| Roof/stair/railing evidence | `prototypes/p3-depth/DESIGN.md:101–339` |
| Section and pick measurements | `apps/editor/perf/sl-family/FINDINGS.md`, `probe.ts`, `variants/audit.ts`; `docs/README.md:94–112`; `docs/reference/layout.md:444–455` |
| Planning/compilation doctrine | `broad-research/all-visible-editing-and-town-overview.md` (topology vs embedding `:138–158`; negative queries `:160–176`) |
| T1 slice history | PRs `#293`–`#458`; `docs/plans/t1-spatial-world/` |
| T2 cross-track | PR `#459`; `docs/plans/t2-look-atmosphere/` |

**Provenance.** The findings above were produced by a read-only research programme on 2026-11-29 that
was interrupted before it wrote its blueprint; its raw transcripts are not retained. Everything it
established is restated here from the sources listed above, which are all in-tree or in PR history.
Nothing in §5 was measured by that programme: those figures are inherited, and §15 lists what it
never measured.
