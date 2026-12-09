# Object Studio · handoff

This document covers what Object Studio gives to, and needs from, each neighbouring discipline. The
[design authority](./README.md) states the design. This document states the joints.

Each item says whether it is a **request** (the neighbour decides) or a **record** (a fact the
neighbour should rely on).

## T1 World

- **Record · entry.** Studio opens on a World placement by double-click or the context bar's Open
  in Studio.
  - It never moves, replaces or duplicates the placement on entry.
  - The scope path starts at the project, so the way back is always one click.
- **Record · Studio stays a dedicated workspace.** In-place editing in World may complement it
  later. Nothing in this proposal depends on it.
- **Request · Duplicate is independent; Linked copy shares.** Today World's duplicate keeps the
  `definitionId`, which creates a shared use that both object-definition planners then refuse to
  edit. The Studio proposes:
  - **World › Duplicate** mints a fresh definition, so the copy is independent.
  - **World › Linked copy** keeps the definition. Studio then edits every placement that shares
    it, and says so before any edit ("Shared by N placements in the World · every change here
    appears in all of them").

  Copies are placed beside the original along its own width and clear of other placements. T1
  decides whether this replaces the landed duplicate, and how shared uses that already exist are
  presented.
- **Request · Make this placement independent.** This needs a new planner op that switches one
  placement to a detached copy in one entry (no landed op does). T1 decides whether World offers it
  on the placement's context bar.
- **Record · Place in World.** Object › Place in World places the open object in the World as one
  entry. The landed place-copy journey (Save, capture into My Objects, destination chooser) is
  unchanged for copies.
- **Record · support.** Studio does not choose support. It hands T1 a placement, and T1's support
  rules apply.
- **Record · Undo.** One F4 chronology crosses Studio and World, and F4 stores source only. Studio
  proposes a session record keyed by each entry's `operationId` to restore workspace, scope and
  framing.
- **Record · the mat.** The Studio mat is a render filter over the same scene. The object never
  leaves its World placement while it is edited.

## T2 Surface and Light

- **Record · Studio owns no material and no light.**
  - Properties › Finish offers preview swatches, and the context bar shows the part's swatch.
  - Studio creates no materials, and its renderer is a specimen stand-in.
- **Request · two reading lights.** View offers **Workshop light** (steady, neutral, shadowed enough
  to judge form) and **Daylight** (the room's light at the placement). Studio only chooses between
  them. T2 owns what they are, and they are never stored in the object.
- **Record · geometry is upstream of material.**
  - Push/Pull, resize, scale, recess, join, cut through, edges and Vessel all change the evaluated
    body. The finish follows the part.
  - A linked copy shares its finish with its group. An independent duplicate copies the finish
    once.
  - Recesses, cut-through sides, rounded and chamfered rims, and a vessel's inner wall add faces.
    The Studio exposes no UV or mapping control.
- **Request · face roles.** Pushed parts have cap, side, opening-side, recess-floor, recess-wall
  and rim faces. Turned parts have outer, inner (Vessel), floor and seam. T2 should name the face
  roles it needs for per-face appearance. Studio will read them, and will not invent them earlier.
- **Request · grain and per-face finish.** The [treatment study](./studies.html) draws grain
  direction and per-face finish regions. They are studies, not requests for capability.
- **Record · Light & Form is undisturbed.** This commission touches no render, light or material
  module.

## T3 Experience

- **Record · Experience does not reference parts today.** A Presentation subject is a whole Scene
  entity or a Layout element. A `componentId` subject is refused as `component-not-admitted`. An
  Experience stop that references a Studio object references the whole placement, and keeps that
  reference through every Studio revision.
- **Record · identities are stable.**
  - Anchor keys, opening keys, feature ids, part ids, repeat ids and member ids survive every
    gesture.
  - New ones are minted fresh, and retired ones are never reused.
  - If T3 later admits part or member subjects, a reference to a retired member should become a
    missing subject, never be redirected to another member.
- **Record · World duplicates.** Under the [T1 proposal](#t1-world), a World Duplicate is a new
  placement of a new definition, and a Linked copy is a new placement of the same definition. An
  Experience reference to the original placement is unaffected by either.
- **Record · Studio authors no views.** Frame, Top, Front and the Drawing View are session
  presentations. Studio writes no View, route or presentation.

## Art director

- **Accepted.** Refusal copy names the responsible ties. The wording itself stays open.
- **The quiet Stage.** Selection is an outline only. Instruments appear for the gesture in hand.
  Construction is on demand (hold C, or View › Overlays). Tune these:
  - the outline weight on dark and light finishes;
  - the context bar's position and density;
  - the held card's tone, so it reads as "needs attention" without alarm.
- **Proposals for reconciliation.** These are the specimen's answers, not settled conventions:
  - the menu line Object · Edit · View · Learn;
  - the six-tool rail with a Draw flyout;
  - the floating context bar;
  - across / along in place of u / v;
  - snapping with ⌘ to invert and Shift to refine;
  - grey italic for measured values, violet for tied ones;
  - Learn's animated cursor, ghost geometry and pulsing target ring.
- **Marks palette.** These are proposals for refinement, not final values.

  | Role | Value |
  | --- | --- |
  | Accepted source, selection outline | forest ink |
  | Axes | `--axis-x` `#d86157` · `--axis-y` `#71a957` · `--axis-z` `#769fe2` |
  | Relationships (tied fields, linked notes, shared use) | violet `--relate` `#7d5fa8` |
  | Held and refused | amber `--refuse` `#c46d12` |
  | Gesture in hand, readouts, active chips | champagne `#e6c78d` |

- **Typography.** The serif carries names: the object title and the Properties subject. The sans
  carries acts. Mono carries typed values and fields.
- **Icons.** Family 07 in the [icon catalogue](../icons/index.html) proposes eight Studio glyphs.
  The revised rail draws its six tools (Select, Draw, Push/Pull, Turn, Edges, Measure) as inline
  glyphs in the same 24-unit grammar. Unify them with Family 07 at final sizes. `#sweep` and `#loft`
  stay with the studies, because future families never appear in the rail.
- **The mat.** A measured workshop mat with a 0.1 m grid, 0.5 m major lines and a fade beyond about
  1.2 m. The revision raises the grid's contrast slightly so an empty Studio reads as a place to
  draw. It still never competes with the object. Tune its tone with T2's Workshop light.
- **Motion.** Camera framings ease over about 400 ms. Instruments appear without animation, so
  construction feels exact. Learn's cursor moves at a readable pace and never hides the control it
  presses.
- **Not settled.** Final Stage materials, shadows and anti-aliasing are the art director's to settle
  on the product Stage, not in this specimen.

## Consolidated authority

This commission adds or updates the following:

- the [Object Studio design authority](./README.md), its interaction, implementation and handoff
  guides, and the [studies of future construction](./studies.html);
- pointers from the [Forest Atelier entry point](../README.md), the
  [Object Studio discipline](../disciplines/object-studio.md), the
  [Object Studio pointer](../object-studio.md) and the
  [T5 programme](../../plans/t5-expressive-geometry/README.md);
- the [command index](../commands.md#contextual-depth-not-a-permanent-specialist-menu) Studio row;
- Family 07 (Object Studio) in the shared [icon family](../icons/README.md).

Once the owner approves this proposal, it becomes the Studio target that production works backward
to, and the discipline note keeps its retained journeys as history.
