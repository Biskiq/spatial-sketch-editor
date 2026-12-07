# Object Studio · frontend implementation guidance

This guide explains how production can work backward from the [specimen](./index.html) to the
definitive Studio. It does not authorize implementation. Each step below still needs its own
approved scope. The [T5 programme](../../plans/t5-expressive-geometry/README.md) owns delivery
sequencing.

The guide is grounded in the code as of this branch's base. It changes no contract.

## Boundaries that do not move

- **One authority per concern.**
  - The Camera authority (`@portfolio/camera-core`) owns framing, including Face the sheet and Stand
    back.
  - The F4 history owns chronology.
  - The selection facade owns selection.
  - Scene and object-definition planners own source.
- **Studio state is session state.** Reading, raised reading, held attempt, reveal, facing, Make
  arming, sheet choice and Measures hover are never serialized and never enter history (Studio's
  posture is already designed this way).
- **No new geometry or engines.** No new geometry algorithms, material engine or constraint solver.
  Every act produces source the existing codecs admit, through the existing planners.
- **Light & Form stays untouched.** No edits to its render, light or material modules. Appearance in
  Studio reads T2's surfaces as they are.
- **Visitor isolation holds.** Nothing in Studio is reachable from `/p/[publicationId]` or visitor
  Preview (`npm run test:arch`).

## State ownership

| Specimen state (`state.js`) | Production owner | Notes |
| --- | --- | --- |
| `doc` (objects, world, library) | `ProjectEnvelope` through planners: `create-form`, `set-form-size`, `edit-object-definition`, `edit-object-parametric`, `place-object-definition-copy` | The specimen's `model.js` mirrors the [parametric source](../../../packages/project-model/src/object-definition-parametric.ts) and its limits. |
| `workspace`, `objectId`, `worldSel`, `context` | [studio-controller](../../../apps/editor/src/lib/authoring/studio/studio-controller.svelte.ts) and [studio-model](../../../apps/editor/src/lib/authoring/studio/studio-model.ts) (`StudioPhase`, `StudioContext`, `StudioOrigin`) | Already landed. Studio extends this; it does not replace it. |
| `sel` (object, part, repeat or member) | Selection facade ([selection-pick](../../../apps/editor/src/lib/authoring/stage/facade/selection-pick.ts)) with part references from [assembly-commands](../../../apps/editor/src/lib/authoring/adapters/scene/assembly-commands.ts) | A repeat member is selected by its member id, never by a mesh name. |
| `drawing`, `draft`, `held`, `preview`, `drag` | Task sessions: [profile-revision-session](../../../apps/editor/src/lib/authoring/adapters/scene/profile-revision-session.ts), [revolve-revision](../../../apps/editor/src/lib/authoring/adapters/scene/revolve-revision.ts), [draw-session](../../../apps/editor/src/lib/authoring/adapters/scene/shape/draw-session.ts) | The held attempt is a registered proposal (`stage.session.registerProposal`), the same mechanism that blocks today's Apply-gated tasks. |
| `make`, `sheet` | Armed tile ([armed-tile](../../../apps/editor/src/lib/authoring/adapters/scene/shape/armed-tile.ts)) plus a sheet choice in the draw session | The Standing sheet reuses [upright-sheet](../../../apps/editor/src/lib/authoring/adapters/scene/shape/upright-sheet.ts). |
| `modal`, `last` | [SceneTransformInstrument](../../../apps/editor/src/lib/authoring/adapters/scene/SceneTransformInstrument.svelte) and the [stage keyboard](../../../apps/editor/src/lib/authoring/stage/route/stage-keyboard.ts) | `last` (Adjust last) waits for the shared interaction proposal. |
| `reading`, `raised`, `reveal`, `facing`, `light` | Studio session view state in the controller | `light` only selects which T2 preset Studio reads under. |
| `measure`, `measureHover` | [parametric-session](../../../apps/editor/src/lib/authoring/adapters/scene/parametric-session.ts) focus (`requestParametricFocus`) | |
| `history`, `savedCursor` | [F4 history](../../../apps/editor/src/lib/authoring/f4/history.ts) (100 entries) and Save | One entry per accepted operation. |
| `cam`, `camReturn`, `tween` | Camera authority; [studio-view](../../../apps/editor/src/lib/authoring/studio/studio-view.ts) and `reviewReturnView` | Studio requests framings; it never evaluates poses. |
| `events` | Tests | The journey steps name the assertions each acceptance test should make. |

## What exists, and what each piece needs

**Retain as it is (landed and correct):**

- the posture, entry and return ([studio-controller](../../../apps/editor/src/lib/authoring/studio/studio-controller.svelte.ts),
  [studio-entry-session](../../../apps/editor/src/lib/authoring/studio/studio-entry-session.svelte.ts));
- the Place copy journey ([place-copy-journey](../../../apps/editor/src/lib/authoring/studio/place-copy-journey.ts));
- the My Objects snapshot codec ([object-definition-library](../../../packages/project-model/src/library/object-definition-library.ts));
- all planners and geometry-core evaluators;
- candidate ghosting ([candidate-ghost](../../../apps/editor/src/lib/authoring/adapters/scene/candidate-ghost.ts));
- F4 history.

**Wire.** The semantics have landed, but Studio has no surface for them.

| Capability | Existing semantics | Missing surface |
| --- | --- | --- |
| Holes: pierce, move, type | [profile-holes](../../../packages/geometry-core/src/profile-holes.ts) validation and keyed hole loops in Scene | Pierce tile, hole loops in the drawing, hole dimensions |
| Standing sheet | Elevation plane (`SceneFormPlane`) and upright-sheet arithmetic | Sheet bar choice and draw-session routing |
| Repeat rail, count, hide, release, remove | [assembly-parametric-commands](../../../apps/editor/src/lib/authoring/adapters/scene/assembly-parametric-commands.ts) | Rail marks, slots, ×count handle, Release button |
| Measures and ties | [SceneParametersInstrument](../../../apps/editor/src/lib/authoring/adapters/scene/SceneParametersInstrument.svelte) and parametric session | Measures stick, strings, carry-to-tie |
| Shared-definition refusal | `shared-definition` refusal in the planners | Banner with reach and choices |
| Turn and seam | [SceneRevolveRevisionInstrument](../../../apps/editor/src/lib/authoring/adapters/scene/SceneRevolveRevisionInstrument.svelte) | Meridian and seam diamond on the Stage, under the live and held model |

**Restructure.** These exist, but their shape changes.

| Piece | Today | Target |
| --- | --- | --- |
| Profile and revolve revision | Draft, then Apply. "It writes nothing until Apply." | A valid release is accepted as one entry. An invalid release is held, with a registered proposal: accept when valid, or discard. The session keeps capture, keyed identity and validation unchanged. |
| Instruments | Separate cards per task | Properties sections: Recipe, Placement, Size, Drawing, Ties, Appearance and History |
| [StudioScopeStrip](../../../apps/editor/src/lib/authoring/studio/StudioScopeStrip.svelte) | Scoped name, context and the way back | A scope path with crumbs to each level. Context and Light move to Stage toggles. |
| [StudioTransferStrip](../../../apps/editor/src/lib/authoring/studio/StudioTransferStrip.svelte) | Transfer acts | **Leave or keep…** with the four lifecycle sentences |

**Add (bounded).** New interface work over existing semantics:

- the Reading dial and the raise on opening a drawing;
- anchor guides; pulling an anchor from an edge; span slide; typed segment dimensions;
- Face the sheet and Stand back;
- Reveal identities;
- carry-to-tie with Follow, Match and Formula;
- refusal copy that names ties;
- the Studio icon family (Family 07 in the [icon catalogue](../icons/index.html)).

*Make this placement independent* needs one planner entry: a single-placement detach that
composes the existing copy remap with the placement's definition switch, in one intent.

**Future (room only):**

- sweep, loft and fitted parts;
- linked definitions ("Edit all linked uses");
- bounded stretch;
- solid combine, deform and sculpt.

## Sequence

Each step depends only on the steps before it. Each step names its acceptance, and each acceptance
is the specimen's journey events made into tests. Verify with focused, sequential Vitest runs of the
touched contract, `npm run test:arch`, and browser QA of the live Stage against the specimen.

### S1 · Posture and scope path

Rework the Studio strip into the scope path. Move Context and Light to Stage toggles. Add the
Enter-steps-in and Esc-steps-out levels: object, part, drawing.

- Entering from World by double-click, Enter or the workspace tab keeps the subject in place. The
  standalone `/studio` entry is unchanged.
- Each crumb steps out to its level. Stepping out never writes.
- Return restores the prior World view, as `reviewReturnView` does today.
- Extend `studio-controller.test.ts` and `studio-model.test.ts`. No source changes.

### S2 · Readings and the marks layer

Add the Reading dial (Look, Shape, Measure, Relate) as Studio view state. Marks read the
evaluated scene and source, and they draw nothing that is not derivable from them.

- Changing the reading writes nothing and adds no history entry.
- Opening a drawing raises the reading to at least Measure, and closing the drawing restores it.
- Marks follow the art director's palette. Relationships are violet, refusal is amber and
  selection is ink (see [handoff](./handoff.md#art-director)).

### S3 · Live-by-default revision with held attempts

Restructure the profile and revolve sessions. Keep capture, keyed identity, validation and
`candidate-ghost`. Replace Apply with **accept on valid release**. Hold an invalid release as a
registered proposal.

- Each valid gesture produces exactly one F4 entry. Undo restores the previous source exactly.
- An invalid release never reaches the document. The held proposal blocks selection change,
  leaving and Save with the reason in words.
- Accept is available only when the held source validates. Discard restores the accepted source
  exactly, and leaves no history entry.
- Profile and revolve validation codes reach the user as the copy in [interaction](./interaction.md#live-and-held).
- A property-based test: no sequence of gestures produces an accepted invalid source.

### S4 · Drawing gestures

Add anchor guides, pulling an anchor from an edge, the smooth toggle, span slide, typed segment and
hole dimensions, keyboard nudge, and Face the sheet with Stand back. These depend on S3.

- Existing anchor keys survive every gesture, new anchors get fresh keys, and deleted keys are
  never reused.
- A pulled anchor does not exist until it leaves the edge line, so `collinear` is never produced by
  insertion.
- A span slide moves exactly the anchors beyond the split, as one entry.
- Face the sheet is a Camera framing request, and Stand back restores the captured view.

### S5 · Make and sheets

Add the Ground, Standing and On a face sheets, and the Pierce and Turn tiles. Part and Repeat come
later, in S6 and S8. This step depends on S3 and S4.

- A Standing drawing stores the `elevation` plane.
- A face sheet resolves once, to a part pose plus a plan sheet. No new plane kind and no live face
  link are introduced, and the source records no relation to the face.
- Pierce adds a straight hole loop. Hole validity matches [profile-holes](../../../packages/geometry-core/src/profile-holes.ts).
  Holes are not offered on turned parts (`revolve-unsupported-topology`).
- Turn draws on the Standing sheet beside the axis. A new turned part on an existing axis records
  that axis explicitly.

### S6 · Parts and Properties

Turn the instruments into Properties sections. Add a part, so a form becomes an assembly in one
entry. Add Size by axis, duplicate, and body drag on the mat.

- Size writes through `set-form-size`, so a drag is one entry and the Card remains the one writer.
- A driven value shows its driver. Push on a bound axis is refused as `port-bound`, with copy that
  names the measure.
- Duplicate places the copy by hand, without ties.
- Parts lists actual components and repeats only, with no hierarchy inferred from meshes.

### S7 · Measures stick and ties

Add the Measures stick, strings on hover, carry-to-tie with Follow, Match and Formula, name a
value, and untie.

- Dragging a measure is one `edit-object-parametric` entry. Everything it drives updates in one
  evaluation.
- Follow, Match and Formula each produce the affine `ObjectBinding` described in
  [interaction](./interaction.md#measures-and-ties). Re-tying replaces the earlier tie.
- Untie writes `make-binding-independent`, and the value is unchanged.
- A count and length mismatch is refused in words. Limits (16 parameters, 128 bindings) are refused
  before they are reached in the interface.

### S8 · Repeat rail

Add the rail, slots, the ×count handle, hide, release, Reveal identities and create-repeat. This
depends on S6 and S7.

- Raising the count mints fresh member ids, and lowering it retires the highest. Hidden and
  released state follows the identity.
- The `part-has-bindings` refusal names each tie (a bounded copy change in the same refusal path),
  and offers Untie or Repeat an untied part.
- A released member becomes its own part with a fresh id. Its slot stays, hidden.

### S9 · Shared definitions

Add the shared banner, the `shared-definition` refusal surface, and *Make this placement
independent*.

- Every edit on a shared definition is refused with its reach (`Shared ×N`).
- Make independent is one entry. Only this placement switches to a detached copy with fresh
  identities, and other placements are unchanged. Studio follows the copy, and Undo returns both.

### S10 · Leave or keep

Consolidate Save, snapshot, Place copy, Back to World and Open editable copy, each with its
sentence.

- The semantics of `place-copy-journey` are unchanged: three separate steps, each able to fail on
  its own.
- A snapshot is immutable, and an editable copy is detached.
- A held attempt blocks every act in the popover, with the reason given.

### S11 · Adjust last

Add this after the shared [Adjust Last Operation](../interaction.md#adjust-last-operation) lands in
World. Studio inherits it unchanged.

## Risks

- **History granularity.** Live-by-default yields more history entries than Apply does. Today's cap
  of 100 holds about a session of fine drawing work. Measure this in browser QA before raising the
  limit; do not merge gestures.
- **Marks performance.** Relate draws strings, rails and dimensions every frame. Keep marks
  derived from the evaluated read, and draw them only for the scoped object.
- **Copy drift.** Refusal sentences in the specimen are proposals. Keep them in one table per owner,
  next to the refusal codes.
