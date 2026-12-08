# Object Studio · design authority

This directory is the specialist commission's definitive design proposal for Object Studio,
refined after the owner accepted its central direction, **Legible Construction**. It is made up of
an interactive specimen with real geometry and complete journeys, a page of construction studies,
and three pieces of guidance:

- [Interaction](./interaction.md): how each act feels and reads.
- [Implementation](./implementation.md): how production works backward to this target, with each
  piece classed as existing, frontend work or a domain extension.
- [Handoff](./handoff.md): what T1 World, T2 Surface & Light, T3 Experience and the art director
  receive.
- [Studies of future construction](./studies.html): eight families the Studio does not have yet,
  drawn in its marks to test the metaphors. They are studies, not designs of capabilities.

Until the owner approves it, the [Forest Atelier foundation](../README.md) stays a proposal and the
[Object Studio discipline](../disciplines/object-studio.md) stays the retained knowledge. Domain
contracts and code keep semantic authority. Production implementation is not authorized by this
work.

```sh
python3 -m http.server 8861 --bind 127.0.0.1 --directory docs/design-system
```

Open <http://127.0.0.1:8861/studio/index.html>. To start straight into a journey, add a parameter,
for example <http://127.0.0.1:8861/studio/index.html?journey=revise>.

The specimen behaves like this:

- It is self-contained ES modules and WebGL2, with no dependencies.
- It writes no project data.
- It resets on reload.
- Its renderer is a specimen renderer. It is not the product Stage and it is not a material or
  lighting proposal.

## Central idea · legible construction

An object in Biskiq is a short recipe that a person can read back:

1. Draw on a sheet.
2. Give the drawing depth, or turn it about an axis.
3. Pierce it.
4. Compose parts.
5. Tie the measures that matter.

The Studio shows that recipe on the object itself. A drawing is a sheet you can face. Depth is an
arrow you push. A turned body has its meridian and its seam. A repeat has a rail with numbered
slots. A measure has violet strings to everything it drives.

The result is a construction you can read back. You can return a year later and see why the shelf
rises when the height changes, without opening a node graph or a feature tree.

### The principle

**Live by default. Intentional by invocation. Accepted at natural completion. Recoverable by
Undo.**

- **Live by default.** A gesture shows its result while you make it, on the evaluated body.
- **Intentional by invocation.** Relationships come only from an act that names them: carrying a
  measure onto a dimension, choosing Repeat, choosing Make independent. Snapping places a value; it
  never creates a tie, a fit or an alignment that outlives the gesture.
- **Accepted at natural completion.** The release that leaves the source valid is accepted as one
  change. A held attempt is accepted by the release or typed value that repairs it. There is no
  Accept or Apply button anywhere in the Studio.
- **Recoverable by Undo.** Every accepted change is one Undo step. Sophistication is not a reason to
  confirm. Confirmation is kept for acts that Undo cannot recover; the specimen has none.

### Commitments

- **One object, four readings.** The Reading dial sets how much of the recipe is drawn:
  - **Look** shows the object as it will be seen.
  - **Shape** adds drawings, Push and Turn marks.
  - **Measure** adds sizes and spans.
  - **Relate** adds measures, ties and repeats.

  The dial is a *resting* depth. An operation in hand **lifts** the depth of its own subject for as
  long as it lasts, and the dial names the lift ("↑ Measure · Move"). The resting reading never
  changes by itself, so nobody switches modes to see what an act needs. Readings never change
  source.
- **Held, never silently accepted.** An invalid release is *held*: amber issue marks, the accepted
  drawing dashed beneath, the issue in words. Keep adjusting and the repairing release is accepted;
  Esc discards. Nothing invalid lands, and nothing valid waits.
- **Truthful reach.**
  - A shared definition, a tie, a bound port and a repeat's identities are each stated before you
    edit, as the reason something is refused and the way forward. They are never discovered
    afterwards.
  - A refusal always names the tie or owner that caused it. *This is an accepted owner decision.*
- **Recipe, not history.** The Recipe is what the object is made of, and it is saved. History is
  what you did, for Undo, and it is not. Adjust last revises only the most recent change. These are
  three different things with three different places (see [Recipe, History and Adjust
  last](#recipe-history-and-adjust-last)).
- **One project, one history.** Studio is a posture over the same Stage, Scene, Camera and F4
  history.
  - Leaving never discards.
  - Undo crosses Studio and World in one chronology. Restoring the scope and framing it returns to
    is a Studio session proposal, not something F4 stores.
  - Save, a library snapshot, a placed copy and an editable copy are four different acts, with four
    different sentences.

## Recipe, History and Adjust last

The refinement takes one lesson from Blender: keep **source**, **evaluated result**, **construction
steps** and **history** apart, and let each be read on its own.

| Layer | Where it lives | What it is |
| --- | --- | --- |
| Source | The Recipe, in sentences | The saved construction: measures first, then each part's steps (sheet, Push or Turn, Pierce, sizes, placement, Finish), then each repeat. |
| Evaluated | The Stage body | Derived from source on every change and never stored. The Recipe says so in its last line. |
| Construction steps | Recipe rows | Each row returns to its construction: the drawing opens where it was made, a measure shows its ties, a repeat shows its rail, a Finish opens Appearance. |
| History | Properties › History | Session chronology for Undo and Redo. Not saved, never edited. |
| Adjust last | Bottom left of the Stage | The most recent transform's amount, revised against its own start. |

**Returning to the construction.** An open drawing is one editing context that lasts many accepted
changes. Each release is its own transaction and its own Undo step; the drawing stays open until you
step out, and the Drawing section counts the changes in this visit. Production must refresh the
session's captured baseline after each of its own acceptances (see
[implementation](./implementation.md#s3--live-revision-in-a-persistent-context)).

**No universal stack.** The Recipe is not a modifier stack, and this proposal does not assume that
every future family needs one. Each family brings its own steps, in its own words, in the part it
belongs to. The [studies](./studies.html) test this against eight families and find that none needs a
shared reorderable stack to be legible.

## Workspace

| Region | Role |
| --- | --- |
| Workspace strip | World · Studio · Experience, then a **scope path** (World › Side table › Leg 2 › Drawing). Selecting a crumb steps out to it. Enter steps in and Esc steps out. **Leave or keep…** gathers the lifecycle acts. |
| Rail (left) | Select · Move · Rotate · Scale, then Undo and Redo. These are the shared tools; Studio adds no tool modes. |
| Stage | The object on a quiet workshop mat (or in World context). It also holds the compass, Frame, Ortho and Home controls, the Light and Context toggles, and the Reading dial with its lift tag. Sheet, held and shared banners stack at the top left. Operation readouts and **Adjust last** sit at the bottom left. |
| Make (bottom) | Outline · Rectangle · Round · Turn · Pierce, then Part · Repeat, then Sweep · Loft (future, disabled). Each tile carries its capability badge. The Make menu's *Room is left for* group links the studies. |
| Measures (bottom) | The **Measures stick**: a ruler holding the object's named measures. Drag a mark to change it, carry it onto a dimension to tie it, or hover it to see its strings. **Auto · Scale · List** chooses how it folds when crowded. |
| Parts · Recipe (right) | **Parts** lists the object's actual parts and repeats, with tie glyphs. **Recipe** lists the saved construction, step by step, each step a way back. |
| Properties (right) | The selection's Placement, Size, Drawing and Ties as relevant, Appearance (owned by T2) with *Inspect appearance*, and History, the F4 chronology. |
| Status | What the pointer will do next, snap, units, Undo depth and the scoped subject. |

## Journeys

Each journey resets the specimen, sets its scene and ticks its steps in any order. The specimen
ticks on the same events a production acceptance test would assert.

| Journey | Depth | Demonstrates |
| --- | --- | --- |
| `first` · A first object in fifteen minutes | Beginner | Draw on the Ground sheet, Push, Finish, add a part (the form becomes an assembly in one Undo), return to World at the entry point |
| `revise` · Revise a drawing | Experienced | Anchor guides, pulling an anchor from an edge, smooth anchors, span slide, a held self-intersection repaired by the next release (no Accept), Face the sheet and Stand back |
| `pierce` · Pierce and refine | Experienced | Cut and move a hole, type a hole dimension, a hole pressed against the edge is held and repaired on release, Undo |
| `turn` · Turn a candlestick | Experienced | Shared-definition refusal, make one placement independent, meridian revision, an axis crossing is held, seam, a new coaxial turned part |
| `parts` · Parts and placement | Beginner → Experienced | Select, G·X modal with typed value, Adjust last, Size by axis, the landed `port-bound` refusal, Studio's `tie-owns-size` pre-check on Push, duplicate and slide on the mat |
| `measures` · Measures and ties | Advanced | Strings on hover, one drag drives many, name a value without moving anything, tie by carrying (Follow, Match or Formula), untie keeps value |
| `repeat` · Repeat and identity | Advanced | Count handle on the rail, hide a slot, reveal identities, release a member, refusal to repeat a tied part, create a repeat |
| `lifecycle` · Keep, leave and return | Beginner | World to Studio by double-click, Save, snapshot, Place a copy (saved, captured, then placed where you choose), editable copy from My Objects, Undo and Redo across workspaces |
| `finish` · Finish, inspect, return | Beginner | Choose a Finish, *Inspect appearance* (Look, World light, whole object), compare lights, return to construction exactly, pierce and see the Finish follow |
| `recipe` · Return to the construction | Experienced | Open the Recipe, return to a sheet step, two accepted changes in one visit, return to a measure, Undo while the Recipe stays true |
| `disclosure` · Readings and lifts | Beginner | A Move at Look lifts the dial and names it, the lift falls away, an open drawing lifts without changing the resting reading, choosing a reading mid-lift |
| `stress` · A crowded object | Advanced | The 14-measure shelving wall: a sheaf opens on a loupe, millimetres dragged exactly, knots at Relate, the stick folded to scrubbable chips, a count changed as one change |

## Capability ledger

The badges tell you how far each capability is from production today.

| Badge | Meaning |
| --- | --- |
| ● landed | The semantics exist in code and tests. Studio wiring or a surface is still needed. |
| ◐ bounded improvement | A contained change to one existing owner. [Implementation](./implementation.md#what-exists-and-what-each-piece-needs) says whether it is **frontend** work (a reading, a gesture, copy, an entry point) or a **domain extension** (a planner option or a new planner op within the current contract). |
| ○ future | Room is left in the composition. Nothing is simulated. |

The specimen mirrors the landed source shapes, so every landed refusal it shows is one the code
makes:

- keyed outline anchors with smooth flags, straight holes, and full-turn meridians with an axis and
  seam;
- part components, length and integer parameters with affine bindings, and linear repeats with
  keyed members;
- the same limits and the same refusal codes.

Refusals the code does not make today are marked as Studio proposals where they appear
(`tie-owns-size`, `face-leaning`, `face-curved`).

| Capability | Level | Code owner today |
| --- | --- | --- |
| Draw outline, rectangle or round on the Ground sheet; Push depth | ● | [draw-session](../../../apps/editor/src/lib/authoring/adapters/scene/shape/draw-session.ts), `create-form` |
| Standing sheet (elevation plane) | ● model and arithmetic; no Stage control | [upright-sheet](../../../apps/editor/src/lib/authoring/adapters/scene/shape/upright-sheet.ts) |
| Sheet *on a face* of a part, captured once | ◐ frontend | Level faces resolve to plan, upright faces to elevation with yaw. Leaning faces need a full part rotation; curved faces admit none |
| Revise anchors, smooth anchors, depth | ● | [profile-revision-session](../../../apps/editor/src/lib/authoring/adapters/scene/profile-revision-session.ts) |
| Span slide, typed segment dimensions | ◐ frontend | Same session, new gestures that produce the same keyed source |
| Pull an anchor out of an edge; delete anchors | ◐ domain extension for pushed drawings; ◐ frontend for meridians | `planSetFormProfile` fixes the outline's anchor count today; `planRevolveMeridianRevision` already admits insertion and deletion |
| Live by default, accepted at natural completion | ◐ frontend restructure | Today the profile and revolve tasks write nothing until Apply; see [departures](#departures) |
| Profile holes (pierce, move, type) | ● semantics; no Studio surface | [profile-holes](../../../packages/geometry-core/src/profile-holes.ts), Scene contract |
| Turn: meridian, axis, seam; new turned part | ● | [revolve-revision](../../../apps/editor/src/lib/authoring/adapters/scene/revolve-revision.ts), [revolve](../../../packages/geometry-core/src/revolve.ts) |
| Parts, add a part (form becomes assembly in one Undo) | ● | [assembly-commands](../../../apps/editor/src/lib/authoring/adapters/scene/assembly-commands.ts) |
| Size by axis | ● | [form-size](../../../apps/editor/src/lib/authoring/adapters/scene/shape/form-size.ts), `set-form-size` |
| Measures, ties (Follow, Match, Formula), untie | ● semantics; ◐ frontend for the stick and carry gesture | [object-definition-parametric](../../../packages/project-model/src/object-definition-parametric.ts), [parametric-session](../../../apps/editor/src/lib/authoring/adapters/scene/parametric-session.ts) |
| Repeat, count, hide (suppress), release (make member independent), remove | ● | [object-definition-parametric-ops](../../../packages/project-model/src/scene-planning/object-definition-parametric-ops.ts) |
| Reveal identities; Recipe; readings and lifts; stick crowding | ◐ frontend | Readings over existing source and member ids |
| Shared-definition refusal | ● | [object-definition-planner](../../../packages/project-model/src/scene-planning/object-definition-planner.ts) |
| Make this placement independent | ◐ domain extension | No op detaches one placement today; a new planner op composes the existing copy remap with the placement's definition switch |
| `tie-owns-size` pre-check on Push | ◐ frontend | The landed planner absorbs a Push on a tied size axis without refusing; Studio refuses first and names the tie |
| Save, My Objects snapshot, Place copy (to this or another project), editable copy | ● | [place-copy-journey](../../../apps/editor/src/lib/authoring/studio/place-copy-journey.ts), [object-definition-library](../../../packages/project-model/src/library/object-definition-library.ts) |
| Adjust last | ◐ frontend | The shared [Adjust Last Operation](../interaction.md#adjust-last-operation) proposal; not yet in the editor |
| Face the sheet / Stand back | ◐ frontend | A Camera-owned framing request |
| Scope and framing restored on Undo | ◐ frontend | A session record keyed by each entry's `operationId`; F4 stores source only |
| Bounded stretch | ○ in the ledger; T5 [bounded stretch](../../plans/t5-expressive-geometry/umbrella-plan.md#bounded-stretch) | Distinct from Size and span slide; see [interaction](./interaction.md#four-ways-to-change-a-size) |
| Sweep, loft, fitted parts, linked definitions | ○ | T5 [after the Study](../../plans/t5-expressive-geometry/umbrella-plan.md#after-the-study) and [linked definition instances](../../plans/t5-expressive-geometry/umbrella-plan.md#linked-definition-instances); see the [studies](./studies.html) |
| Solid combine, deform, patterns, edge treatment | ○ | T5 [solid route](../../plans/t5-expressive-geometry/umbrella-plan.md#solid-route-evidence-and-admitted-cutadd); see the [studies](./studies.html) |

## Measures under stress

The refinement stress-tested the stick, dimensions and relationship marks with the shelving wall:
14 measures, 31 ties (28 affine, 3 counts), values from 6 mm to 1.8 m, three repeats.

- **Sheaves.** Heads closer than 18 px gather into one sheaf ("Gap +3"). Nothing overlaps and
  nothing is hidden: the sheaf says how many it holds.
- **Loupe.** Hovering or focusing a sheaf spreads it on a loupe below the stick. When the values
  span more than 4×, the loupe is proportional (1 · 2 · 5 ticks), so 6 mm and 80 mm both get room.
  Dragging on the loupe moves in millimetres. Labels take lanes; when lanes run out they fan out on
  slanted leaders.
- **Counts.** Counts sit on their own rail beside the ruler, and equal counts gather too.
- **Ruler numbers** thin to every 0.2, 0.5 or 1 m when a long object packs the ruler, and give way to
  a mark's "drives N" line.
- **Folding.** Auto folds the stick to a list of chips when it is narrower than 280 px or holds more
  heads than it can label. Chips are scrubbable and can still be carried onto a dimension to tie.
  *Scale* and *List* pin either form.
- **Knots.** Above 12 ties, Relate stops drawing every string. Each tied port wears a knot, and
  strings appear for the measure in hand or under the pointer.
- **Derived values** in the [studies](./studies.html) carry a hollow mark and a dashed chip, so a
  value you cannot drag never looks like one you can.

## Demonstrated and proposed

**Demonstrated in the specimen.** These run against real geometry:

- every journey above;
- live evaluation of extrusions, holes and full-turn solids, including validity, held attempts
  repaired on release, and refusals;
- the Recipe and its returns, the lift model, and the visit count in an open drawing;
- chronological Undo and Redo with reframing;
- the Measures stick under crowding: sheaves, loupe, fold, knots;
- the repeat rail with identity reveal;
- the full lifecycle simulation, including the Place-copy destination chooser;
- Finish, inspect appearance and return.

It has been verified in the browser at 1440 × 900, 1280 × 720, iPad landscape (1024 × 768) and
tablet portrait (820 × 1180). The studies page is verified at 1440 and 800 wide.

**Proposed and not demonstrated:**

- production performance on large assemblies;
- touch-only gesture equivalents beyond larger coarse-pointer targets;
- screen-reader narration of Stage marks beyond the focusable Stage, its labels and live toasts;
- the final material and lighting look (T2);
- Experience behaviour (T3);
- every future capability. The studies are drawings, not simulations.

## Shared decisions and proposals

**Accepted.** Naming the responsible ties in refusal feedback. For example: "Leg 1 is tied (Height →
height). Untie it to repeat it, or repeat an untied part." This is a bounded copy change in the
same refusal path as the landed `part-has-bindings`.

**Proposals for art-direction reconciliation.** These remain open, and the specimen's choices are
one answer, not the answer:

- the Studio menu line (Object, Edit, Make, View, Insert) in place of the foundation's File · Edit
  · Add · Select;
- snapping as a status-bar toggle with ⌘/Ctrl to invert it during a drag, and no Shift+Tab toggle;
- the marks palette (violet relationships, amber refusals, champagne lifts);
- the translucent cutter and hollow derived marks in the studies.

## Departures

Each departure is from landed behaviour or from the Forest Atelier foundation. Each is deliberate
and reversible before implementation.

1. **Accepted at natural completion, instead of Apply-gated tasks.** The landed profile and revolve
   tasks collect a draft and write on Apply. Studio accepts each valid release as one F4 entry, and
   accepts a held attempt at the release that repairs it.

   *Why:* Apply makes every anchor drag a two-step act and hides the history granularity that Undo
   already provides. The held state keeps the one guarantee that matters: invalid source never
   lands.

   A drag of several selected anchors is still one gesture, so it is still one entry.
2. **A persistent drawing context.** The landed session is one transaction per open. Studio keeps a
   drawing open across many accepted changes, so the session must refresh its captured revision
   after each acceptance of its own while still refusing a stale source changed by anyone else.
3. **Measures live on a stick, not only in an inspector list.** A list of numbers does not show
   what drives what. The stick makes the measure set spatial and directly draggable. Properties
   still offers exact entry.

## Discoveries

These are findings from building against real semantics. Each is filed with its owner in
[handoff](./handoff.md) or [implementation](./implementation.md).

- **Size, span slide, Push and Stretch are four different operations.**
  - Size scales the drawing along one axis.
  - A span slide moves every anchor beyond a split line.
  - Push changes depth.
  - Stretch is a T5 bounded capability.

  The interface must keep them visibly separate (see
  [interaction](./interaction.md#four-ways-to-change-a-size)).
- **Size is not a drawing edit.** Sizing a part scales its drawing source. Reopening the drawing
  shows the scaled anchors, and a later Push does not undo the scale.
- **A Push on a tied size axis is absorbed, not refused.** `port-bound` refuses typed sizes and
  positions on a bound port, but a Push changes the extent, and the bound size then rescales it back:
  nothing visible happens. Studio refuses the Push first as `tie-owns-size` and names the tie.
- **Snapping can produce a collinear anchor.** A snap can land an anchor exactly on its neighbours'
  line. The result is held as collinear rather than corrected, because a snap never creates a
  relationship; the release that leaves the line is accepted.
- **Anchor insertion differs by family.** A meridian already admits inserted and deleted anchors
  with fresh keys; a pushed outline fixes its anchor count. The same gesture needs a frontend change
  for one and a domain extension for the other.
- **World duplicate and Studio duplicate are different acts.** Duplicating a placement in World
  keeps its definition, so the copies share it; Studio's duplicate-object mints a fresh one. Make
  independent has no landed op.
- **Place copy is three acts and may cross projects.** Save, capture into My Objects, then place
  in the chosen project, each able to fail on its own. The copy rests on what is beneath its point.
- **Lowering a repeat count retires member identities, and raising it mints fresh ones.** Hidden
  and released state belongs to identities, not to slots.
- **A tied part cannot be repeated (`part-has-bindings`).** Studio offers Untie, or Repeat an
  untied part, never a silent unbind.
- **Duplicating a part drops its ties, and releasing a member drops its lift tie.** Both are
  truthful. The Recipe then reads "Placed by hand".
- **A count can exceed the rail.** Repeats have no fit relation, and the specimen does not invent
  one. The [fit study](./studies.html) shows what an invoked fit would add.
- **A face sheet is captured once, and only on a flat face.** Level faces give a plan sheet,
  upright faces an elevation sheet with their exact yaw. A leaning face needs a full part rotation,
  which the source admits for parts but not for an object's root; a turned face is curved.
- **Six of the shelving wall's 31 ties only restate "between these sides".** Fits would remove that
  bookkeeping, if they are invoked and never inferred.
- **Experience cannot yet point at a part.** Presentation subjects refuse component references
  (`component-not-admitted`); Studio's stable identities leave room for a later extension.

## Files

| File | Holds |
| --- | --- |
| [index.html](./index.html), [studio.css](./studio.css) | Specimen shell and its styling |
| [studies.html](./studies.html), `studies.js` | Studies of future construction and their plate painter |
| `app.js` | Pointer, keyboard, modal transforms and render loop |
| `marks.js` | Stage marks: anchors, guides, dimensions, rails, strings and knots |
| `panels.js` | Menus, scope path, lifecycle, Make, Measures stick, Parts, Recipe and Properties |
| `actions.js` | Acts on the model and history; refusals; returns; Camera framing |
| `model.js`, `geometry.js` | Source shapes, planners, validation and evaluation that mirror the landed families |
| `renderer.js`, `math.js`, `state.js`, `journeys.js` | Specimen renderer, maths, session state and lifts, and guided journeys |

The Studio glyphs used by the specimen are proposed for the shared [icon family](../icons/README.md)
as Family 07.
