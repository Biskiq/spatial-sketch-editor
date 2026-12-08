# Object Studio · handoff

This document covers what Object Studio gives to, and needs from, each neighbouring discipline. The
[design authority](./README.md) states the design. This document states the joints.

Each item says whether it is a **request** (the neighbour decides) or a **record** (a fact the
neighbour should rely on).

## T1 World

- **Record · entry.** Studio opens on a World object by double-click, by Enter on a selected
  object, or from the workspace tab.
  - It never moves, replaces or duplicates the object on entry.
  - The scope path starts at World, so the way back is always one click.
- **Record · return.** Back to World restores the prior World view and selects the placement that
  was edited.
  - A new object made in Studio is placed where Studio was entered from, as one World entry.
  - Studio does not choose support. It hands T1 the placement, and T1's support rules apply.
- **Record · Place a copy.** The landed place-copy journey is unchanged: Save, capture into My
  Objects, then a destination chooser that may name this project or another. Each act can fail on
  its own. The copy is placed at a World point and yaw with fresh identities, its height is
  resolved from what is beneath it by T1's support rules, and it does not follow later edits.
- **Record · World duplicate shares.** Duplicating a placement in World keeps its definition, so the
  two placements share it and Studio will refuse edits to either until one is made independent.
  Studio's own duplicate-object mints a fresh definition.
- **Request · shared placements.** When a definition is used by several placements, World should
  show the same reach Studio shows (`Shared ×N`).
  - *Make this placement independent* needs a new planner op (no landed op detaches one
    placement). Studio would use it to switch one placement to a detached copy in one entry.
  - T1 decides whether World offers the same command on the placement's card, and whether World's
    duplicate should offer "duplicate as independent".
- **Request · World context reading.** Studio's Context toggle (Mat or World) shows the
  surroundings without moving anything. World's cutaway and level visibility should apply
  unchanged, and Studio adds no second visibility model.
- **Record · Undo.** One F4 chronology crosses Studio and World. F4 stores source only. Studio
  proposes a session record keyed by each entry's `operationId` to restore the workspace, scope and
  framing on Undo and Redo; without a record, Undo restores source and Studio frames the object it
  lands in. T1 may share the record for World framing, or keep its own.
- **Record · the mat.** The Studio mat is a render filter over the same scene. The object never
  leaves its World placement while it is edited.

## T2 Surface and Light

- **Record · Studio owns no material and no light.**
  - The Appearance section in Properties shows the selected part's Finish and opens T2's shared
    Finish context.
  - Studio's Make tiles never create materials, and its renderer is a specimen stand-in.
- **Request · two reading lights.** Studio's Light toggle asks T2 for two presets:
  - **Workshop:** steady, neutral and shadowed enough to judge form.
  - **World:** the room's own light at the object's placement.

  Studio needs only to choose between them. T2 owns what they are, and they are never stored in the
  object.
- **Record · finish, inspect, return.** Studio's craft loop is create → Finish → inspect →
  return. *Inspect appearance* sets the Look reading, the World light and a whole-object framing,
  and *Return to construction* restores the exact construction state. Studio designs no material or
  light instrument; T2 owns what appears inside Appearance.
- **Record · geometry is upstream of material.**
  - Push, Size and span slide change the evaluated body. The Finish follows the part.
  - A hole adds side faces. A turn adds a seam that T2 may use for mapping. The seam's angle is
    authored source (the seam diamond), not a render setting.
  - Studio exposes no UV or mapping control.
- **Request · face roles for future mapping.** Turned and pushed parts have stable faces: cap,
  side and hole side, and for turns, the seam. T2 should name the face roles it needs for per-face
  appearance. Studio will show them in the Shape reading when they exist, and will not invent them
  earlier.
- **Request · grain and edge treatment.** The [treatment study](./studies.html) shows grain
  direction as a Shape mark and per-face finish regions as Relate ties to face identities. If T2
  admits grain or per-face finishes, Studio would read them this way. These are studies, not
  requests for capability.
- **Record · Light & Form is undisturbed.** This commission touches no render, light or material
  module, and the specimen's renderer shares no code with the product Stage.

## T3 Experience

- **Correction · Experience does not reference parts today.** The first proposal implied that an
  Experience stop could reference a part or repeat member. It cannot: a Presentation subject is a
  whole Scene entity or a Layout element, and a `componentId` subject is refused as
  `component-not-admitted`. An Experience stop that references a Studio object references the whole
  placement, and keeps that reference through every Studio revision.
- **Record · identities are stable across revision.**
  - Anchor keys, hole keys, part ids, repeat ids and member ids survive every Studio gesture.
  - New ones are minted fresh, and retired ones are never reused.
  - This leaves room for T3 to admit part or member subjects later without any Studio change. If
    it does, a reference to a retired repeat member should become a missing subject, never be
    redirected to another member.
- **Record · Make independent changes the placement's definition.** An Experience reference to the
  placement survives; the placement now points at a fresh definition with fresh part identities.
- **Record · Studio authors no views.**
  - Face the sheet, Stand back and every framing are Camera requests in session.
  - Studio writes no View, route or presentation.
  - Experience remains the only author of sequenced viewing.
- **Request · Experience in the workspace strip.** The specimen shows Experience as disabled. When
  T3 lands its workspace, the scope path should hand over at World, and Studio should not be
  reachable from inside an Experience edit.

## Art director

- **Accepted.** Refusal copy names the responsible ties. The wording itself stays open.
- **Proposals for reconciliation.** These are the specimen's answers, offered for art direction,
  not settled conventions:
  - the Studio menu line (Object, Edit, Make, View, Insert) against the foundation's File · Edit ·
    Add · Select;
  - snapping as a status-bar toggle, with ⌘/Ctrl to invert it during a drag and Shift to refine;
  - the lift tag above the Reading dial;
  - the stick's sheaf, loupe and chip list, and knots at Relate;
  - the studies' translucent cutter and hollow, dashed marks for derived values.
- **Marks palette.** These are proposals for refinement, not final values.

  | Role | Value |
  | --- | --- |
  | Accepted source | forest ink |
  | Axes | `--axis-x` `#d86157` · `--axis-y` `#71a957` · `--axis-z` `#769fe2` |
  | Relationships | violet `--relate` `#7d5fa8` |
  | Held and refused | amber `--refuse` `#c46d12` |
  | Lifted reading, lift tag and active chips | champagne `#e6c78d` |

  Strings are the one place violet is a line rather than a fill. Keep them hairline and dashed, so
  they read as relations, not geometry.
- **Typography.**
  - The serif carries names: the object title and the Properties subject.
  - The sans carries acts.
  - Mono carries ids and typed values: the Properties caption, Reveal identities, and value entry.
- **Icons.** Family 07 in the [icon catalogue](../icons/index.html) proposes eight Studio glyphs:
  `#sheet`, `#turn`, `#part-add`, `#assembly`, `#repeat`, `#tie`, `#sweep` and `#loft`. The Make
  tiles in the specimen use larger pictorial variants of the same subjects. Unify the two at the
  final sizes.
- **The mat.** A measured workshop mat with a faint 0.1 m grid, 0.5 m major lines, and a fade
  beyond about 1.2 m. It is a reading surface and should
  never compete with the object. Tune its tone together with T2's Workshop light.
- **Motion.** Camera framings ease over about 400 ms. Readings and marks appear without animation,
  so construction feels exact. The held banner pulses only when something is blocked.
- **Not settled.** Final Stage materials, shadows and anti-aliasing, and the Make tile artwork, are
  the art director's to settle on the product Stage, not in this specimen.

## Consolidated authority

This commission adds or updates the following:

- [Object Studio design authority](./README.md), plus its interaction, implementation and handoff
  guides, and the [studies of future construction](./studies.html).
- Pointers from the [Forest Atelier entry point](../README.md), the
  [Object Studio discipline](../disciplines/object-studio.md), the
  [Object Studio pointer](../object-studio.md) and the
  [T5 programme](../../plans/t5-expressive-geometry/README.md).
- The [command index](../commands.md#contextual-depth-not-a-permanent-specialist-menu) Studio row, updated for
  landed revolve, holes and parametric assemblies.
- Family 07 (Object Studio) in the shared [icon family](../icons/README.md).

Once the owner approves this proposal, it becomes the Studio target that production works backward
to, and the discipline note keeps its retained journeys as history.
