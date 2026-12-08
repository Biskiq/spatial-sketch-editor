# Object Studio · frontend implementation guidance

This guide explains how production can work backward from the [specimen](./index.html) to the
definitive Studio. It does not authorize implementation. Each step below still needs its own
approved scope. The [T5 programme](../../plans/t5-expressive-geometry/README.md) owns delivery
sequencing.

The guide is grounded in the code as of this branch's base. It changes no contract. Where the
creative design reaches past what landed code admits, this guide names the extension it would need
and leaves the decision to its owner. It does not narrow the design to fit today's code.

## Boundaries that do not move

- **One authority per concern.**
  - The Camera authority (`@portfolio/camera-core`) owns framing, including Face the sheet and Stand
    back.
  - The F4 history owns chronology.
  - The selection facade owns selection.
  - Scene and object-definition planners own source.
- **Studio state is session state.** Reading, lift, held attempt, reveal, facing, inspect, Make
  arming, sheet choice, stick mode and Measures hover are never serialized and never enter history
  (Studio's posture is already designed this way).
- **No new geometry or engines.** No new geometry algorithms, material engine or constraint solver.
  Every act produces source the existing codecs admit, through the existing planners or a named
  extension of one.
- **No universal modifier stack.** The Recipe is a reading of source, not a reorderable stack. This
  guidance authorizes none, and does not assume that future families need one.
- **Light & Form stays untouched.** No edits to its render, light or material modules. Appearance in
  Studio reads T2's surfaces as they are.
- **Visitor isolation holds.** Nothing in Studio is reachable from `/p/[publicationId]` or visitor
  Preview (`npm run test:arch`).

## State ownership

| Specimen state (`state.js`) | Production owner | Notes |
| --- | --- | --- |
| `doc` (objects, world, library) | `ProjectEnvelope` through planners: `create-form`, `set-form-size`, `edit-object-definition`, `edit-object-parametric`, `place-object-definition-copy` | The specimen's `model.js` mirrors the [parametric source](../../../packages/project-model/src/object-definition-parametric.ts) and its limits. |
| `workspace`, `objectId`, `worldSel`, `context` | [studio-controller](../../../apps/editor/src/lib/authoring/studio/studio-controller.svelte.ts) and [studio-model](../../../apps/editor/src/lib/authoring/studio/studio-model.ts) (`StudioPhase`, `StudioContext`, `StudioOrigin`) | Already landed. Studio extends this; it does not replace it. The mat is a render filter over the same scene; the object stays at its World placement. |
| `sel` (object, part, repeat or member) | Selection facade ([selection-pick](../../../apps/editor/src/lib/authoring/stage/facade/selection-pick.ts)) with part references from [assembly-commands](../../../apps/editor/src/lib/authoring/adapters/scene/assembly-commands.ts) | A repeat member is selected by its member id, never by a mesh name. |
| `drawing` (with `visitFrom`), `draft`, `held`, `preview`, `drag` | Task sessions: [profile-revision-session](../../../apps/editor/src/lib/authoring/adapters/scene/profile-revision-session.ts), [revolve-revision](../../../apps/editor/src/lib/authoring/adapters/scene/revolve-revision.ts), [draw-session](../../../apps/editor/src/lib/authoring/adapters/scene/shape/draw-session.ts) | The held attempt is a registered proposal (`stage.session.registerProposal`). The drawing is a persistent context; see [S3](#s3--live-revision-in-a-persistent-context). |
| `make`, `sheet`, `faceSheet` | Armed tile ([armed-tile](../../../apps/editor/src/lib/authoring/adapters/scene/shape/armed-tile.ts)) plus a sheet choice in the draw session | The Standing sheet reuses [upright-sheet](../../../apps/editor/src/lib/authoring/adapters/scene/shape/upright-sheet.ts). |
| `modal`, `last` | [SceneTransformInstrument](../../../apps/editor/src/lib/authoring/adapters/scene/SceneTransformInstrument.svelte) and the [stage keyboard](../../../apps/editor/src/lib/authoring/stage/route/stage-keyboard.ts) | `last` (Adjust last) waits for the shared interaction proposal. |
| `reading`, `lift()`, `reveal`, `facing`, `light`, `inspect` | Studio session view state in the controller | `lift()` is derived from the operation in hand and never stored. `light` only selects which T2 preset Studio reads under. |
| `leftView`, `stickMode`, `openSheaf`, `measure`, `measureHover` | Studio panels; [parametric-session](../../../apps/editor/src/lib/authoring/adapters/scene/parametric-session.ts) focus (`requestParametricFocus`) for the measure | |
| `history`, `savedCursor` | [F4 history](../../../apps/editor/src/lib/authoring/f4/history.ts) (100 entries) and Save | One entry per accepted operation. F4 stores source states keyed by `operationId`, and nothing else. |
| `cam`, `camReturn`, `tween`, per-entry scope | Camera authority; [studio-view](../../../apps/editor/src/lib/authoring/studio/studio-view.ts) and `reviewReturnView`; a Studio session record for Undo framing | Studio requests framings; it never evaluates poses. |
| `events` | Tests | The journey steps name the assertions each acceptance test should make. |

## What exists, and what each piece needs

Every piece of the design falls in one of four classes.

| Class | Meaning | Who decides |
| --- | --- | --- |
| **Existing** | Landed semantics and tests. Studio needs wiring or a surface. | Studio scope |
| **Frontend** | New interface work over existing semantics: a reading, a gesture that produces the same source, copy, an entry point, a session-side record. | Studio scope |
| **Domain extension** | A contained change to one domain owner: a planner option, or a new planner op within the current contract. No new format or codec version. | The owning contract |
| **Future** | Room is left. Nothing is simulated, and the studies are drawings only. | T5 |

| Piece | Class | Detail |
| --- | --- | --- |
| Posture, entry, return | Existing | [studio-controller](../../../apps/editor/src/lib/authoring/studio/studio-controller.svelte.ts), [studio-entry-session](../../../apps/editor/src/lib/authoring/studio/studio-entry-session.svelte.ts) |
| Place copy (Save, capture, destination) | Existing | [place-copy-journey](../../../apps/editor/src/lib/authoring/studio/place-copy-journey.ts); the destination may be another project |
| My Objects snapshot | Existing | [object-definition-library](../../../packages/project-model/src/library/object-definition-library.ts) |
| Planners and geometry-core evaluators | Existing | Unchanged |
| Candidate ghosting | Existing | [candidate-ghost](../../../apps/editor/src/lib/authoring/adapters/scene/candidate-ghost.ts) |
| Holes: pierce, move, type | Existing semantics, frontend surface | [profile-holes](../../../packages/geometry-core/src/profile-holes.ts); new holes and hole removal are admitted by `planSetFormProfile` |
| Standing sheet | Existing semantics, frontend surface | `SceneFormPlane` `elevation` and upright-sheet arithmetic |
| Repeat rail, count, hide, release, remove | Existing semantics, frontend surface | [assembly-parametric-commands](../../../apps/editor/src/lib/authoring/adapters/scene/assembly-parametric-commands.ts) |
| Measures and ties | Existing semantics, frontend surface | [SceneParametersInstrument](../../../apps/editor/src/lib/authoring/adapters/scene/SceneParametersInstrument.svelte) and the parametric session |
| Shared-definition refusal | Existing semantics, frontend surface | Banner with reach and choices |
| Turn and seam | Existing semantics, frontend surface | [SceneRevolveRevisionInstrument](../../../apps/editor/src/lib/authoring/adapters/scene/SceneRevolveRevisionInstrument.svelte) |
| Live revision accepted at natural completion | Frontend | Restructure of the profile and revolve sessions; see S3 |
| Readings and lifts, Recipe, Reveal identities, stick crowding, knots | Frontend | Readings of source and evaluation |
| Anchor guides, span slide, typed segment dimensions, Face the sheet | Frontend | Same keyed source |
| Insert and delete meridian anchors | Frontend | `planRevolveMeridianRevision` already admits them with fresh keys; the session has no gesture |
| Insert and delete outline anchors on a pushed drawing | **Domain extension** | `planSetFormProfile` fixes the outline's count and keys ("adding or removing anchors is later work") |
| Face sheet on level and upright faces | Frontend | Resolves to `plan`, or `elevation` plus a part yaw |
| Face sheet on a leaning face | **Domain extension**, parts only | Needs the part's full rotation (component rotation is a Vec3 in source); an object's root admits yaw only |
| `tie-owns-size` pre-check on Push | Frontend | Studio refuses before the planner, which would absorb the Push |
| Refusal copy that names ties | Frontend (accepted) | Same refusal paths |
| Make this placement independent | **Domain extension** | A new planner op; no landed op detaches one placement |
| Undo restores scope and framing | Frontend | A session record keyed by `operationId`; F4 is unchanged |
| Adjust last | Frontend | Waits for the shared proposal |
| Experience references to parts | Outside Studio | Presentation subjects refuse `componentId` (`component-not-admitted`); see [handoff](./handoff.md#t3-experience) |
| Sweep, loft, fitted parts, controlled surfaces, deform, solid cuts, patterns, edge treatment, linked definitions, bounded stretch | Future | See the [studies](./studies.html) and T5 |

## Reconciliation

These are the places where the creative design and landed code meet, and how each is resolved.

### Persistent context and transactions

The landed `ProfileRevisionSessionController` is one transaction per open. `open()` captures the
accepted revision and the scene unit revision, `staleReason` compares them, and `apply()` sends one
`set-form-profile` with `expectedRevision` set to the capture, then closes. Its registered proposal
says "Apply or discard".

Studio keeps the drawing open across many accepted changes. That needs four rules.

- **Own-acceptance rebase.** Each valid release sends one intent with `expectedRevision` set to the
  current capture. When the intent is accepted, the session refreshes its capture to the revision
  that intent produced, but only for an `operationId` it issued itself.
- **Stale protection stays.** Any other revision change (another writer, a World edit, Undo or Redo)
  makes the capture stale. The session then re-reads source: if the form still exists it re-captures
  and redraws, keeping the drawing open; if not, it closes with words. A held attempt does not
  survive a foreign change. It is discarded with words, and nothing is written.
- **Ordering.** Gestures are serialized. A new gesture does not start until the previous intent has
  been accepted or refused, so every intent is based on the capture before it.
- **Cancel, Undo and Redo.** Esc during a drag restores the capture and writes nothing. ⌘Z with a
  held attempt discards it. ⌘Z otherwise undoes the session's last accepted change through F4, which
  is a foreign change to the session, so it re-captures. Redo works the same way.

**Identity.** Anchor keys survive every gesture. Inserted anchors take fresh keys from `nextKey`, and
deleted keys are not reused within any accepted state. Undoing an insertion rolls `nextKey` back with
the source, which is safe because the next change drops the redo branch.

### Anchor insertion and deletion

Pulling an anchor out of an edge and deleting anchors are one gesture for the person, and two cases
for the code:

- **Meridians:** `planRevolveMeridianRevision` already admits inserted and deleted anchors with
  fresh keys at or above `nextKey`. Studio needs only the gesture.
- **Pushed outlines:** `planSetFormProfile` fixes the outer outline's anchor count and keys, and the
  anchor count of existing holes. The extension admits keys at or above `form.nextKey` as
  insertions, missing keys as deletions, advances `nextKey`, and keeps the three-anchor minimum and
  every existing validation. The source shape and format version do not change.

### Face-sheet envelope

A face sheet resolves once to a part pose and a sheet plane, and records no face link.

| Face | Resolves to | Class |
| --- | --- | --- |
| Level (top or bottom) | `plan` sheet at the face height | Frontend |
| Upright | `elevation` sheet, with the part's yaw set to the face's exact yaw | Frontend |
| Leaning | A part with full rotation and a `plan` or `elevation` sheet | Domain extension, parts only; an object's root admits yaw only (`invalid_rotation`) |
| Curved (turned) | None | Refused in words |

The specimen demonstrates the first two and refuses the last two in words (`face-leaning`,
`face-curved`). Those codes are Studio proposals.

### Shared definitions and independent placements

- Both the object-definition planner and the parametric planner refuse every mutation when another
  assembly shares the `definitionId` (`shared-definition`). Studio never weakens this.
- World's duplicate keeps the `definitionId`, so it creates a shared use. Studio's duplicate-object
  mints a fresh definition. `place-object-definition-copy` places a library item with fresh ids.
- **Make this placement independent** has no landed op. It needs one planner op that composes the
  existing copy remap with a switch of this placement's `definitionId`, in one intent and one entry.
  Other placements are unchanged. Studio then follows the copy's fresh identities (selection, open
  drawing, measure).
- **Edit all linked uses** stays future work (linked definition instances).

### Scope of driven-port refusals

`port-bound` is narrower than its name suggests:

- revise refuses changes only to bound `position-x/y/z` and bound sizes (`size-x/y/z`, through
  scale);
- repeat update refuses bound origin, spacing, count and template size;
- create-repeat refuses a part with ties (`part-has-bindings`).

Outline, extent, rotation and Finish are **not** refused on a tied part. A tied size resolves its
effective scale as target ÷ base dimension, so:

- **Push on a tied axis is absorbed.** The extent changes and the tie rescales it back, and nothing
  visible happens. Studio pre-checks this as `tie-owns-size` and names the tie.
- **A drawing edit on a size-tied part is admitted.** The outline changes, and the tie keeps the
  bound size, so the drawing's proportions change inside it. This is truthful and needs no refusal.

### Lifecycle, support and cross-project copy

- `place-copy-journey` is three acts, not one transaction: Save, capture into My Objects, then a
  destination chooser, which may name another project. Each act can fail on its own and says so.
- `place-object-definition-copy` places at a World XZ point and yaw, with fresh identities, and
  resolves the support height from what is beneath. Studio does not choose support.
- Back to World for a new object arms placement in the same project.
- The specimen shows the chooser with this project live and another project stated, not simulated.

### Framing restoration and F4

F4 `AuthoringHistory` stores source states keyed by `operationId`, with no scope, framing or
selection. Studio proposes a **session record** keyed by the same `operationId`: the workspace, the
scoped object and the framing at the time of the change. Undo and Redo look it up and request that
framing from the Camera authority. When there is no record (another session, or after reload), Undo
still restores source and Studio frames the object it lands in. F4 does not change.

### Experience references

Presentation subjects are a whole Scene entity or a Layout element. A `componentId` subject is
refused as `component-not-admitted`. Studio does not claim part-level Experience references. Its
stable part, repeat and member identities would let T3 admit them later without Studio changes.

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

### S2 · Readings, lifts and the marks layer

Add the Reading dial (Look, Shape, Measure, Relate) as Studio view state, and the lift derived from
the operation in hand. Marks read the evaluated scene and source, and they draw nothing that is not
derivable from them.

- Changing the reading writes nothing and adds no history entry.
- An operation lifts the effective reading for its own duration and names itself; the resting
  reading is unchanged when it ends. Choosing a reading mid-lift changes only the resting reading.
- Marks follow the art director's palette. Relationships are violet, refusal is amber and
  selection is ink (see [handoff](./handoff.md#art-director)).

### S3 · Live revision in a persistent context

Restructure the profile and revolve sessions as [above](#persistent-context-and-transactions). Keep
capture, keyed identity, validation and `candidate-ghost`. Replace Apply with **accept on valid
release**, and hold an invalid release as a registered proposal.

- Each valid gesture produces exactly one F4 entry. Undo restores the previous source exactly.
- After its own acceptance the session's capture equals the accepted revision. A foreign change
  re-captures or closes, never writes.
- An invalid release never reaches the document. The held proposal blocks selection change,
  leaving and Save with the reason in words.
- The release or typed value that makes a held attempt valid is accepted as one entry. Discard
  restores the capture exactly, and leaves no history entry.
- Profile and revolve validation codes reach the user as the copy in [interaction](./interaction.md#live-and-held).
- A property-based test: no sequence of gestures, including interleaved Undo, produces an accepted
  invalid source or a stale write.

### S4 · Drawing gestures

Add anchor guides, the smooth toggle, span slide, typed segment and hole dimensions, keyboard nudge,
Face the sheet with Stand back, and meridian anchor insertion and deletion. These depend on S3.

- Existing anchor keys survive every gesture, and new anchors get fresh keys.
- A pulled anchor does not exist until it leaves the edge line, so insertion never produces
  `collinear`. A snap that lands an anchor on the line is held, not corrected.
- A span slide moves exactly the anchors beyond the split, as one entry.
- Face the sheet is a Camera framing request, and Stand back restores the captured view.
- Outline anchor insertion and deletion on pushed drawings follows once its domain extension is
  approved.

### S5 · Make and sheets

Add the Ground, Standing and On a face sheets, and the Pierce and Turn tiles. Part and Repeat come
later, in S6 and S8. This step depends on S3 and S4.

- A Standing drawing stores the `elevation` plane.
- A face sheet follows the [envelope](#face-sheet-envelope). No new plane kind and no live face link
  are introduced, and the source records no relation to the face.
- Pierce adds a straight hole loop. Hole validity matches [profile-holes](../../../packages/geometry-core/src/profile-holes.ts).
  Holes are not offered on turned parts (`revolve-unsupported-topology`).
- Turn draws on the Standing sheet beside the axis. A new turned part on an existing axis records
  that axis explicitly.

### S6 · Parts, Properties and Recipe

Turn the instruments into Properties sections, and add the Recipe beside Parts. Add a part, so a form
becomes an assembly in one entry. Add Size by axis, duplicate, body drag on the mat, and the
Finish, inspect and return loop.

- Size writes through `set-form-size`, so a drag is one entry and the Card remains the one writer.
- A driven value shows its driver. Typing into it is refused as `port-bound`. Push on a tied axis
  is refused first as `tie-owns-size`, naming the tie.
- Duplicate places the copy by hand, without ties.
- Parts lists actual components and repeats only, with no hierarchy inferred from meshes.
- Every Recipe row is derived from source and returns to its construction. Undo updates it.
- Inspect appearance and Return to construction restore reading, light, drawing, selection and
  view exactly, and write nothing.

### S7 · Measures stick and ties

Add the Measures stick with its crowding rules, strings on hover, knots at Relate, carry-to-tie with
Follow, Match and Formula, name a value, and untie.

- Dragging a measure is one `edit-object-parametric` entry. Everything it drives updates in one
  evaluation.
- Follow, Match and Formula each produce the affine `ObjectBinding` described in
  [interaction](./interaction.md#measures-and-ties). Re-tying replaces the earlier tie.
- Untie writes `make-binding-independent`, and the value is unchanged.
- A count and length mismatch is refused in words. Limits (16 parameters, 128 bindings) are refused
  before they are reached in the interface.
- At 14 measures and 31 ties (the shelving wall), every measure is reachable and draggable in Scale
  and in List, at 1024 px and wider.

### S8 · Repeat rail

Add the rail, slots, the ×count handle, hide, release, Reveal identities and create-repeat. This
depends on S6 and S7.

- Raising the count mints fresh member ids, and lowering it retires the highest. Hidden and
  released state follows the identity.
- The `part-has-bindings` refusal names each tie and offers Untie or Repeat an untied part.
- A released member becomes its own part with a fresh id. Its slot stays, hidden.

### S9 · Shared definitions

Add the shared banner and the `shared-definition` refusal surface. Add *Make this placement
independent* once its planner op is approved.

- Every edit on a shared definition is refused with its reach (`Shared ×N`).
- Make independent is one entry. Only this placement switches to a detached copy with fresh
  identities, and other placements are unchanged. Studio follows the copy, and Undo returns both.

### S10 · Leave or keep

Consolidate Save, snapshot, Place a copy, Back to World and Open editable copy, each with its
sentence.

- The semantics of `place-copy-journey` are unchanged: three separate acts ending in a destination
  chooser, each able to fail on its own.
- A snapshot is immutable, and an editable copy is detached.
- A held attempt blocks every act in the popover, with the reason given.

### S11 · Undo framing and Adjust last

Add the session record that restores scope and framing on Undo and Redo. Add Adjust last after the
shared [Adjust Last Operation](../interaction.md#adjust-last-operation) lands in World; Studio
inherits it unchanged.

## Risks

- **History granularity.** Accepting at natural completion yields more history entries than Apply
  does. Today's cap of 100 holds about a session of fine drawing work. Measure this in browser QA
  before raising the limit; do not merge gestures.
- **Rebase correctness.** The own-acceptance rebase is the one new piece of session logic. Test it
  with interleaved Undo, Redo and World edits, not only with single gestures.
- **Marks performance.** Relate draws strings, rails, knots and dimensions every frame. Keep marks
  derived from the evaluated read, and draw them only for the scoped object.
- **Copy drift.** Refusal sentences in the specimen are proposals, apart from the accepted decision
  to name ties. Keep them in one table per owner, next to the refusal codes.
