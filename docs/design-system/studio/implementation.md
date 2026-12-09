# Object Studio · frontend implementation guidance

This guide explains how production can work backward from the [specimen](./index.html) to the
definitive Studio. It does not authorize implementation, and each step below still needs its own
approved scope. The [T5 programme](../../plans/t5-expressive-geometry/README.md) owns delivery
sequencing.

The guide is grounded in the code as of this branch's base, and it changes no contract. Where the
design reaches past what landed code admits, it names the extension needed and leaves the decision
to that extension's owner. It does not narrow the design to fit today's code.

## Boundaries that do not move

- **One authority per concern.**
  - The Camera authority (`@portfolio/camera-core`) owns framing.
  - The F4 history owns chronology.
  - The selection facade owns selection.
  - Scene and object-definition planners own source.
  - geometry-core evaluates native forms.
- **Studio state is session state.** These are never serialized and never enter history: the
  tool, the locked sheet, overlays and the peek, view mode and split, the Drawing View's pan and
  zoom, held attempts, the Repeat HUD, previews, Learn progress and session measures.
- **No engines without approval.** No new material engine and no constraint solver. Every geometry
  extension named below is a contained change to geometry-core or a planner, decided by its owner.
- **No universal modifier stack.** The Recipe is a reading of source, not a reorderable stack.
- **Light & Form stays untouched.** Studio reads T2's surfaces as they are.
- **Visitor isolation holds.** Nothing in Studio is reachable from `/p/[publicationId]` or visitor
  Preview (`npm run test:arch`).
- **One admitted format version.** Any extension that changes source shape bumps its codec version
  and regenerates fixtures in the same change.

## State ownership

| Specimen state (`state.js`) | Production owner | Notes |
| --- | --- | --- |
| `doc` (objects, world) | `ProjectEnvelope` through planners: `create-form`, `set-form-profile`, `set-form-size`, `edit-object-definition`, `edit-object-parametric`, `place-object-definition-copy` | `model.js` mirrors the [parametric source](../../../packages/project-model/src/object-definition-parametric.ts), its limits (16 values, 128 ties) and refusal codes. |
| `workspace`, `objectId` | [studio-controller](../../../apps/editor/src/lib/authoring/studio/studio-controller.svelte.ts), [studio-model](../../../apps/editor/src/lib/authoring/studio/studio-model.ts) | Already landed. The mat is a render filter over the same scene. |
| `sel` | Selection facade ([selection-pick](../../../apps/editor/src/lib/authoring/stage/facade/selection-pick.ts)) with part references from [assembly-commands](../../../apps/editor/src/lib/authoring/adapters/scene/assembly-commands.ts) | A repeat member is selected by member id, never by mesh name. |
| `tool`, `draft` (with its locked `sheet`, origin and offset) | [draw-session](../../../apps/editor/src/lib/authoring/adapters/scene/shape/draw-session.ts) and [armed-tile](../../../apps/editor/src/lib/authoring/adapters/scene/shape/armed-tile.ts) | The sheet lock lasts the whole session; see [S2](#s2--drawing-session-and-sheet-lock). |
| `held` (per part or value) | Per-part proposals registered with the Stage session | Never written; see [held attempts](#held-attempts). |
| `preview`, `drag` | Task sessions and [candidate-ghost](../../../apps/editor/src/lib/authoring/adapters/scene/candidate-ghost.ts) | A preview is evaluated, never stored. |
| `view` (mode, split), Drawing View pan and zoom | Studio session view state | Split, maximised and 3D inset are presentation only. |
| `overlays`, `peek` | Studio session view state | Read from source and evaluation, drawing nothing that cannot be derived. |
| `last` (Adjust chips) | The session that made the last change | Each chip replaces that change's entry; see [S4](#s4--pushpull-regions-and-interpretations). |
| `repeatHud`, `repeatHandle` | The Repeat instrument | Creation is one entry (`replaceLast`) however many adjustments it takes. |
| `history`, `savedCursor` | [F4 history](../../../apps/editor/src/lib/authoring/f4/history.ts) and Save | One entry per accepted act. F4 stores source states keyed by `operationId` and nothing else. |
| `cam`, framing | Camera authority, [studio-view](../../../apps/editor/src/lib/authoring/studio/studio-view.ts) | Studio requests framings, and never evaluates poses. |
| `learnOverlay`, lesson progress | A Learn surface outside the authoring core | Lessons call the same actions as gestures. |
| `measures` | Studio session | Session distances are never saved and never tie. |

## What exists, and what each piece needs

| Class | Meaning | Who decides |
| --- | --- | --- |
| **Existing** | Landed semantics and tests. Studio needs wiring or a surface. | Studio scope |
| **Frontend** | New interface work over existing semantics. | Studio scope |
| **Domain extension** | A contained change to one domain owner: a planner option, a planner op, a geometry-core admission, or a new source field with a codec bump. | The owning contract |
| **Future** | Room is left. Nothing is simulated, and the studies are drawings only. | T5 |

| Piece | Class | Owner and detail |
| --- | --- | --- |
| Posture, entry, return, Place in World | Existing | [studio-controller](../../../apps/editor/src/lib/authoring/studio/studio-controller.svelte.ts), [place-copy-journey](../../../apps/editor/src/lib/authoring/studio/place-copy-journey.ts) |
| Quiet selection, peek, overlays, context bar | Frontend | Readings of source and evaluation |
| Session-long sheet lock, Move origin, Offset | Frontend | Draw session state; source still records the resolved plane only |
| Sheet on a part's top or side | Frontend | Resolves to `plan` or `elevation` plus yaw. A leaning side needs part rotation (domain extension, parts only), and curved faces refuse |
| Drawing View (split, maximised, 3D inset) | Frontend | The profile and revolve sessions, presented flat |
| Live acceptance at release; held attempts | Frontend restructure | Profile and revolve sessions; see [S3](#s3--live-revision-and-held-attempts) |
| Insert and delete meridian anchors | Frontend | `planRevolveMeridianRevision` already admits them with fresh keys |
| Insert and delete outline anchors on pushed drawings | **Domain extension** | `planSetFormProfile` fixes the outline's count and keys |
| Collinear anchors admitted | **Domain extension** | geometry-core [profile](../../../packages/geometry-core/src/profile.ts) refuses `collinear` |
| Curved (smooth) openings | **Domain extension** | geometry-core [profile-holes](../../../packages/geometry-core/src/profile-holes.ts) refuses `curved-hole` |
| Push/Pull to a new part | Existing | `create-form` |
| Cut through (an opening) with kept through intent | Existing | Profile holes are through by construction |
| Recess and Join (boss) | **Domain extension** | A new feature kind on pushed forms: a keyed loop, a depth or height, and its own validity (`recess-too-deep`) |
| Repeat of an opening or recess within a part | **Domain extension** | An in-part linear pattern (count, step) on a hole loop or feature |
| Edge round and chamfer | **Domain extension** | A rim treatment on pushed forms (kind, top, bottom) with `edge-too-large` validity |
| Turn Solid | Existing | Landed full-turn revolve with axis and seam |
| Turn Custom | Existing | An authored closed meridian |
| Turn Vessel (wall, floor) | **Domain extension** | A shell option on revolve, with thinned derived samples and `wall-too-thick` validity |
| Independent duplicate (part) | Existing | `duplicate-part` (drops ties, fresh identity) |
| Linked copy (part group sharing drawing, volume, finish) | **Domain extension** | A linked-part group in the object definition, with Make independent as its exit |
| Repeat count, direction, spacing | Existing | Linear repeats with keyed members |
| Repeat Fit (fit length, tie-able) | **Domain extension** | A fit mode on linear repeats |
| Name a value, `=` with one name | Existing | Parameters and single-driver affine bindings |
| `=` with two names | Future, refused | Needs confirmation that multi-term bindings are admitted end to end |
| Driven manipulation | Frontend | Solve through the single driver: value = (target − c) ÷ k |
| Region-preserving stretch for size ports | **Domain extension** | The landed size port scales (effective scale = target ÷ base) |
| World Duplicate as an independent definition, Linked copy as shared | **T1 decision** | See [shared definitions](#shared-definitions-world-duplicates-and-linked-copies) |
| Make a World placement independent | **Domain extension** | A planner op; none detaches one placement today |
| Learn | Frontend | Content over the same actions; see [S9](#s9--learn-and-verify) |
| Sweep, loft, fitted parts, controlled surfaces, deform, solid combine, linked definitions | Future | See the [studies](./studies.html) and T5 |

## Reconciliation

### Persistent context and transactions

The landed `ProfileRevisionSessionController` is one transaction per open: `open()` captures the
revision, `apply()` sends one `set-form-profile` with `expectedRevision`, then closes.

The Studio keeps a drawing open across many accepted changes. That needs four rules.

- **Own-acceptance rebase.** Each valid release sends one intent with `expectedRevision` set to the
  current capture. Once it is accepted, the session refreshes its capture, but only for an
  `operationId` it issued itself.
- **Stale protection stays.** Any other revision change (another writer, a World edit, Undo or
  Redo) makes the capture stale. The session re-reads source. If the form still exists, it
  re-captures and keeps the drawing open; if not, it closes with words.
- **Ordering.** Gestures are serialized, so every intent is based on the capture before it.
- **Cancel.** Esc during a drag restores the capture and writes nothing.

**Identity.** Anchor keys survive every gesture. Inserted anchors take fresh keys from `nextKey`,
and deleted keys are never reused within any accepted state.

### Held attempts

A held attempt is a session proposal attached to one part or one named value. It is never written.

- **Local.** It blocks nothing: selection, other edits, Save and duplication all proceed. Save writes
  accepted source only, and a duplicate copies accepted source.
- **Repair.** A repairing change, whether a gesture, a typed value or a fix, is accepted as one
  intent labelled "(repaired)", against the current capture.
- **Undo.** ⌘Z discards the newest held attempt if it is newer than the last accepted entry, and
  otherwise undoes history. Discard drops a specific attempt.
- **Foreign change.** *The specimen keeps an attempt unchanged when its part's accepted source
  changes by another route, for example a named value or a linked group.* Production must instead
  re-validate the attempt against the new capture: rebase it if it is a pure gesture delta, and
  otherwise discard it with words. It must never write a stale attempt.
- **Removal.** Removing the part discards its attempt.
- **Creation is refused, not held.** A creation has no accepted state to fall back to (for example,
  a Turn silhouette crossing its centre line), so it is refused and the draft stays open.

### Shared definitions, World duplicates and linked copies

Landed:

- Both object-definition planners refuse mutation when another assembly shares the `definitionId`
  (`shared-definition`).
- World's duplicate keeps the `definitionId`, so it creates a shared use.
- Studio's duplicate-object mints a fresh definition.

Proposed (T1 reconciliation):

- **World › Duplicate** makes an independent object, minting a fresh definition (as Studio's
  duplicate-object does today), placed beside the original clear of other placements.
- **World › Linked copy** keeps the `definitionId`. Studio then edits *all* of its placements, and
  says so before any edit ("Shared by N placements in the World"). This replaces today's refusal for
  linked uses with an explicit, stated reach. Unlinked shared uses created before the change keep
  the landed refusal until they are made independent.
- **Make this placement independent** needs a new planner op. It composes the copy remap with a
  switch of this placement's `definitionId`, in one intent.

The specimen implements the first two; Verify checks "2 definitions for 3 placements".

### Size ports, stretch and scale

`port-bound` refuses changes only to bound positions and bound sizes. A tied size resolves its
effective scale as target ÷ base dimension, so production today *scales* a tied size.

The Studio proposes **region-preserving stretch** for size ports. Anchors beyond the middle of the
axis move by the change, whole openings and features move with their side, and nothing inside is
resized. Scale remains a distinct act (Shift while dragging a face arrow), and it scales everything
about the base, including openings, depths, edges and walls. This is a domain extension of the size
port's evaluation. Verify checks that a resize keeps an opening its size and that a scale grows
it.

### Multi-parameter expressions

The landed binding is affine with a terms array, but the Studio's driven manipulation, refusals
and copy assume a **single driver**. The specimen refuses `=` expressions that name two values, in
words. Admitting them needs:

- confirmation that every planner and evaluator accepts multi-term affine bindings end to end;
- a rule for driven manipulation when two drivers could absorb a change (the Studio proposes
  refusing it and naming both);
- copy for a value driven by two names.

### Collinear anchors and curved openings

- **Collinear.** geometry-core refuses `collinear` triples today. The Studio proposes admitting them:
  they are valid geometry, they keep authored identities for later edits, and snapping can produce
  them legitimately. Triangulation and side generation must tolerate them without merging anchors.
- **Curved openings.** profile-holes refuses smooth hole anchors (`curved-hole`). Circles and slots
  are the most common openings in craft objects. Admitting them needs the same sampling as smooth
  outlines and the same separation checks.

### Features, edges and vessels

These three are the largest domain extensions. Each adds source to the native form:

| Extension | Source | Validity |
| --- | --- | --- |
| Recess / Join | `features: [{ id, kind: 'recess' or 'boss', loop, depth or height, pattern? }]` on a pushed form | Inside the outline, clear of openings, a recess shallower than the part (`recess-too-deep`) |
| In-part pattern | `pattern: { count, step: [across, along] }` on a hole loop or feature | Every repeated ring valid, at most eight openings and recesses per drawing (`too-many-holes`) |
| Edge | `edge: { kind: 'round' or 'chamfer', top, bottom }` on a pushed form | Top + bottom thinner than the part; the inset outline still simple; clear of openings (`edge-too-large` with a reason) |
| Vessel | `mode: 'vessel', wall, floor` on a revolve | Wall and floor fit the silhouette (`wall-too-thick`); derived samples thinned before validation |

Each needs a codec bump in its own change, version-refusal coverage, and fixtures.

### Lifecycle and framing

- `place-copy-journey` is unchanged: Save, capture into My Objects, then a destination chooser.
- F4 stores source only. A Studio session record keyed by `operationId` restores workspace, scope
  and framing on Undo and Redo. Without a record, Undo restores source and Studio frames the object
  it lands in.

### Experience references

Presentation subjects are a whole Scene entity or a Layout element. A `componentId` subject is
refused (`component-not-admitted`). The Studio's stable part, repeat and member identities would let
T3 admit them later without Studio changes.

## Sequence

Each step depends only on the steps before it. Each names its acceptance, and the Verify checks
name the assertions its tests should make. Verify locally with focused, sequential Vitest runs of
the touched contract, `npm run test:arch`, and browser QA of the live Stage against the specimen.

### S1 · Quiet Stage and context bar

Selection outline only. Add the context bar, hold-C peek, View › Overlays, and the status hints.
Retire any persistent reading control.

- Selecting writes nothing and adds no marks beyond the outline.
- The peek and overlays draw only what can be derived from source and evaluation.

### S2 · Drawing session and sheet lock

Lock the sheet when the drawing session starts, on the mat, a part's top or an upright side. Add
the sheet bar with across/along, Move origin, Offset, New sheet and Done. Add typed rectangle and
circle sizes that follow the pointer's direction.

- Every stroke in one session lands on the same sheet.
- Moving the origin or offsetting the sheet moves no authored anchor.
- Curved faces refuse in words.

### S3 · Live revision and held attempts

Restructure the profile and revolve sessions [as above](#persistent-context-and-transactions). Add
the Drawing View: split, maximised with 3D inset, anchor fields, insert, delete and smooth, with
live 3D preview while dragging.

- Each valid release is exactly one F4 entry, and Undo restores the previous source exactly.
- An invalid release is held on its part, never written, and blocks nothing.
- The repair is one entry labelled "(repaired)". Undo discards the newest attempt first.
- A property-based test: no sequence of gestures, including interleaved Undo and foreign changes,
  produces an accepted invalid source or a stale write.

### S4 · Push/Pull, regions and interpretations

Push/Pull a drawn region to a new part, or a region on a host's top to Cut through. Add Adjust
chips (New part, Cut) that replace the last entry. Recess and Join follow their domain extension.

- Cut through is stored as an opening and stays through when the host thickens.
- Switching interpretation never adds a second entry.

### S5 · Turn

Axis-first Turn: place the centre line, draw the silhouette on the Stage or in the Drawing View,
and Finish. Add Solid and Custom, then Vessel after its extension.

- A new silhouette crossing the centre line is refused and the draft stays open. It is never
  clamped.
- Dragging an anchor of an existing turned part across the line is held, and repairable.

### S6 · Copies and Repeat

Add Duplicate (⌘D, Alt-drag), Repeat with its HUD and spacing handle, and member identities. Add
Linked copy and Fit after their extensions.

- Duplicate has a fresh identity, carries no ties and copies accepted source only.
- Repeat creation is one entry. Raising the count mints identities, and lowering it retires the
  highest.
- Snapping and moving never create a tie, a link or a repeat.

### S7 · Values and ties

Add Name… on every value, `=` in every field (including the Repeat HUD), the Values tab with Make
independent, and driven manipulation through a single driver.

- `= Name` and `= Name ± c` and `= k × Name` produce single-driver affine bindings.
- An expression naming two values is refused in words.
- Make independent keeps the evaluated value.
- A driven change that would invalidate a dependant is held; one with no single driver is refused,
  naming the tie.

### S8 · Edges, stretch and scale

Add the Edges tool with Round and Chamfer, after its extension. Add face arrows with resize
(stretch) and Shift-scale, and the scale-driver chooser for tied sizes.

- A round too large is held with its reason and a fit fix.
- Resize keeps openings and features their size. Scale changes everything together.

### S9 · Learn and Verify

Learn ships as content over the same actions: four journeys, each from an empty workspace. Each
step has a target, a completion condition on the model, Show me and Next. Verify's checks become
the acceptance tests of S1–S8, and the end-to-end build of each Learn journey becomes a browser QA
lane.

- No journey loads a prebuilt result.
- Every step's condition is observable in source, not in UI state.

## Risks

- **History granularity.** Live acceptance produces more history entries than Apply. Measure this
  against the 100-entry cap in browser QA before raising the limit, and do not merge gestures.
- **Rebase correctness.** The own-acceptance rebase and the held-attempt rebase are the new session
  logic. Test them with interleaved Undo, Redo, value changes and World edits.
- **Extension creep.** Features, edges, vessels, linked copies and Fit are five separate domain
  extensions. Each needs its own owner decision, and none should ride along with another.
- **Copy drift.** Refusal and held sentences are proposals, apart from the accepted decision to
  name ties. Keep them in one table per owner, next to the codes.
