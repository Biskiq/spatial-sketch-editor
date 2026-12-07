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
- **Record · Place a copy in World.** This places a detached copy with fresh identities beside the
  original. It does not follow later edits. The landed place-copy journey (Save, then capture, then
  leave) is unchanged.
- **Request · shared placements.** When a definition is used by several placements, World should
  show the same reach Studio shows (`Shared ×N`).
  - Studio's *Make this placement independent* switches one placement to a detached copy in one
    entry.
  - T1 decides whether World offers the same command on the placement's card.
- **Request · World context reading.** Studio's Context toggle (Mat or World) shows the
  surroundings without moving anything. World's cutaway and level visibility should apply
  unchanged, and Studio adds no second visibility model.
- **Record · Undo.** One F4 chronology crosses Studio and World. Undo into World restores World and
  its framing, and Undo back into Studio restores the scope and the object's framing.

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
- **Record · geometry is upstream of material.**
  - Push, Size and span slide change the evaluated body. The Finish follows the part.
  - A hole adds side faces. A turn adds a seam that T2 may use for mapping. The seam's angle is
    authored source (the seam diamond), not a render setting.
  - Studio exposes no UV or mapping control.
- **Request · face roles for future mapping.** Turned and pushed parts have stable faces: cap,
  side and hole side, and for turns, the seam. T2 should name the face roles it needs for per-face
  appearance. Studio will show them in the Shape reading when they exist, and will not invent them
  earlier.
- **Record · Light & Form is undisturbed.** This commission touches no render, light or material
  module, and the specimen's renderer shares no code with the product Stage.

## T3 Experience

- **Record · identities are stable across revision.**
  - Anchor keys, hole keys, part ids, repeat ids and member ids survive every Studio gesture.
  - New ones are minted fresh, and retired ones are never reused.
  - An Experience stop that references an object or part keeps its reference through revision.
- **Record · repeat members.** Lowering a count retires the highest member identities. An
  Experience reference to a retired member becomes a missing reference and is never redirected to
  another slat. Experience should present that as a missing subject.
- **Record · Studio authors no views.**
  - Face the sheet, Stand back and every framing are Camera requests in session.
  - Studio writes no View, route or presentation.
  - Experience remains the only author of sequenced viewing.
- **Request · Experience in the workspace strip.** The specimen shows Experience as disabled. When
  T3 lands its workspace, the scope path should hand over at World, and Studio should not be
  reachable from inside an Experience edit.

## Art director

- **Marks palette.** These are proposals for refinement, not final values.

  | Role | Value |
  | --- | --- |
  | Accepted source | forest ink |
  | Axes | `--axis-x` `#d86157` · `--axis-y` `#71a957` · `--axis-z` `#769fe2` |
  | Relationships | violet `--relate` `#7d5fa8` |
  | Held and refused | amber `--refuse` `#c46d12` |
  | Raised reading and active chips | champagne `#e6c78d` |
  | Held-valid banner | green `#4f7a52` |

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
  guides.
- Pointers from the [Forest Atelier entry point](../README.md), the
  [Object Studio discipline](../disciplines/object-studio.md), the
  [Object Studio pointer](../object-studio.md) and the
  [T5 programme](../../plans/t5-expressive-geometry/README.md).
- The [command index](../commands.md#contextual-depth-not-a-permanent-specialist-menu) Studio row, updated for
  landed revolve, holes and parametric assemblies.
- Family 07 (Object Studio) in the shared [icon family](../icons/README.md).

Once the owner approves this proposal, it becomes the Studio target that production works backward
to, and the discipline note keeps its retained journeys as history.
