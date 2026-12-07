# Object Studio · design authority

This directory is the specialist commission's definitive design proposal for Object Studio, submitted
for owner approval. It is made up of an interactive specimen with real geometry and complete
journeys, plus three pieces of guidance:

- [Interaction](./interaction.md): how each act feels and reads.
- [Implementation](./implementation.md): how production works backward to this target in dependency
  order.
- [Handoff](./handoff.md): what T1 World, T2 Surface & Light, T3 Experience and the art director
  receive.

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

Four commitments carry the idea.

- **One object, four readings.** The Reading dial sets how much of the recipe is drawn:
  - **Look** shows the object as it will be seen.
  - **Shape** adds drawings, Push and Turn marks.
  - **Measure** adds sizes and spans.
  - **Relate** adds measures, ties and repeats.

  Readings never change source. Opening a drawing raises the reading to Measure while you work, and
  closing the drawing lowers it again.
- **Live by default, held when needed.**
  - A valid gesture becomes one accepted change when you release it.
  - An invalid release is *held*. It shows amber issue marks, with the accepted drawing dashed
    beneath. Accept is enabled once the attempt is fixed, and Discard (Esc) drops it.
  - Nothing invalid is ever accepted silently, and nothing valid waits behind an Apply button.
- **Truthful reach.**
  - A shared definition, a tie, a bound port and a repeat's identities are each stated before you
    edit, as the reason something is refused and the way forward. They are never discovered
    afterwards.
  - A refusal always names the tie or owner that caused it.
- **One project, one history.** Studio is a posture over the same Stage, Scene, Camera and F4
  history.
  - Leaving never discards.
  - Undo crosses Studio and World in one chronology, and restores the framing of the object it
    returns to.
  - Save, a library snapshot, a placed copy and an editable copy are four different acts, with four
    different sentences.

## Workspace

| Region | Role |
| --- | --- |
| Workspace strip | World · Studio · Experience, then a **scope path** (World › Side table › Leg 2 › Drawing). Selecting a crumb steps out to it. Enter steps in and Esc steps out. **Leave or keep…** gathers the lifecycle acts. |
| Rail (left) | Select · Move · Rotate · Scale, then Undo and Redo. These are the shared tools; Studio adds no tool modes. |
| Stage | The object on a quiet workshop mat (or in World context). It also holds the compass, Frame, Ortho and Home controls, the Light and Context toggles, and the Reading dial. Sheet, held and shared banners stack at the top left. Operation readouts and **Adjust last** sit at the bottom left. |
| Make (bottom) | Outline · Rectangle · Round · Turn · Pierce, then Part · Repeat, then Sweep · Loft (future, disabled). Each tile carries its capability badge. |
| Measures (bottom) | The **Measures stick**, a ruler holding the object's named measures. Drag a mark to change it, carry it onto a dimension to tie it, or hover it to see its strings. |
| Parts (right) | The object's actual parts and repeats, with tie glyphs. It is not a construction history. |
| Properties (right) | The selection's Recipe (how it is made) and Placement, Size, Drawing and Ties as relevant. It also holds Appearance (owned by T2) and a History list that is the F4 chronology. |
| Status | What the pointer will do next, snap, units, Undo depth and the scoped subject. |

## Journeys

Each journey resets the specimen, sets its scene and ticks its steps in any order. The specimen
ticks on the same events a production acceptance test would assert.

| Journey | Depth | Demonstrates |
| --- | --- | --- |
| `first` · A first object in fifteen minutes | Beginner | Draw on the Ground sheet, Push, Finish, add a part (the form becomes an assembly in one Undo), return to World at the entry point |
| `revise` · Revise a drawing | Experienced | Anchor guides, pulling an anchor from an edge, smooth anchors, span slide, held self-intersection, Accept or Discard, Face the sheet and Stand back |
| `pierce` · Pierce and refine | Experienced | Cut and move a hole, type a hole dimension, a hole pressed against the edge is held, Undo |
| `turn` · Turn a candlestick | Experienced | Shared-definition refusal, make one placement independent, meridian revision, an axis crossing is held, seam, a new coaxial turned part |
| `parts` · Parts and placement | Beginner → Experienced | Select, G·X modal with typed value, Adjust last, Size by axis, a bound-height refusal, duplicate and slide on the mat |
| `measures` · Measures and ties | Advanced | Strings on hover, one drag drives many, name a value without moving anything, tie by carrying (Follow, Match or Formula), untie keeps value |
| `repeat` · Repeat and identity | Advanced | Count handle on the rail, hide a slot, reveal identities, release a member, refusal to repeat a tied part, create a repeat |
| `lifecycle` · Keep, leave and return | Beginner | World to Studio by double-click, Save, snapshot, placed copy, editable copy from My Objects, Undo and Redo across workspaces |

## Capability ledger

The badges tell you how far each capability is from production today.

| Badge | Meaning |
| --- | --- |
| ● landed | The semantics exist in code and tests. Studio wiring or a surface is still needed. |
| ◐ bounded improvement | A small, contained change to an existing owner: copy, a new entry point, a reading, or a planner option within its current contract. |
| ○ future | Room is left in the composition. Nothing is simulated. |

The specimen mirrors the landed source shapes, so every refusal it shows is one the code makes:

- keyed outline anchors with smooth flags, straight holes, and full-turn meridians with an axis and
  seam;
- part components, length and integer parameters with affine bindings, and linear repeats with
  keyed members;
- the same limits and the same refusal codes.

| Capability | Level | Code owner today |
| --- | --- | --- |
| Draw outline, rectangle or round on the Ground sheet; Push depth | ● | [draw-session](../../../apps/editor/src/lib/authoring/adapters/scene/shape/draw-session.ts), `create-form` |
| Standing sheet (elevation plane) | ● model and arithmetic; no Stage control | [upright-sheet](../../../apps/editor/src/lib/authoring/adapters/scene/shape/upright-sheet.ts) |
| Sheet *on a face* of a part, captured once | ◐ | New reading over existing plane arithmetic; source stores the resolved plane, not a live face link |
| Revise anchors, smooth anchors, depth | ● | [profile-revision-session](../../../apps/editor/src/lib/authoring/adapters/scene/profile-revision-session.ts) |
| Pull an anchor out of an edge, span slide, typed segment dimensions | ◐ | Same session, new gestures that produce the same keyed source |
| Live by default, held when needed | ◐ restructure | Today the profile and revolve tasks write nothing until Apply; see [departures](#departures) |
| Profile holes (pierce, move, type) | ● semantics; no Studio surface | [profile-holes](../../../packages/geometry-core/src/profile-holes.ts), Scene contract |
| Turn: meridian, axis, seam; new turned part | ● | [revolve-revision](../../../apps/editor/src/lib/authoring/adapters/scene/revolve-revision.ts), [revolve](../../../packages/geometry-core/src/revolve.ts) |
| Parts, add a part (form becomes assembly in one Undo) | ● | [assembly-commands](../../../apps/editor/src/lib/authoring/adapters/scene/assembly-commands.ts) |
| Size by axis | ● | [form-size](../../../apps/editor/src/lib/authoring/adapters/scene/shape/form-size.ts), `set-form-size` |
| Measures, ties (Follow, Match, Formula), untie | ● semantics; ◐ the stick and carry gesture | [object-definition-parametric](../../../packages/project-model/src/object-definition-parametric.ts), [parametric-session](../../../apps/editor/src/lib/authoring/adapters/scene/parametric-session.ts) |
| Repeat, count, hide (suppress), release (make member independent), remove | ● | [object-definition-parametric-ops](../../../packages/project-model/src/scene-planning/object-definition-parametric-ops.ts) |
| Reveal identities | ◐ | A reading over existing member ids |
| Shared-definition refusal | ● | [object-definition-planner](../../../packages/project-model/src/scene-planning/object-definition-planner.ts) |
| Make this placement independent | ◐ | A detached-copy path exists for library and copy placement; a one-placement switch needs a planner entry |
| Save, My Objects snapshot, Place copy, editable copy | ● | [place-copy-journey](../../../apps/editor/src/lib/authoring/studio/place-copy-journey.ts), [object-definition-library](../../../packages/project-model/src/library/object-definition-library.ts) |
| Adjust last | ◐ | The shared [Adjust Last Operation](../interaction.md#adjust-last-operation) proposal; not yet in the editor |
| Face the sheet / Stand back | ◐ | A Camera-owned framing request |
| Bounded stretch | ○ in the ledger; T5 [bounded stretch](../../plans/t5-expressive-geometry/umbrella-plan.md#bounded-stretch) | Distinct from Size and span slide; see [interaction](./interaction.md#four-ways-to-change-a-size) |
| Sweep, loft, fitted parts, linked definitions | ○ | T5 [after the Study](../../plans/t5-expressive-geometry/umbrella-plan.md#after-the-study) and [linked definition instances](../../plans/t5-expressive-geometry/umbrella-plan.md#linked-definition-instances) |
| Solid combine, deform, sculpt | ○ | T5 [solid route](../../plans/t5-expressive-geometry/umbrella-plan.md#solid-route-evidence-and-admitted-cutadd) |

## Demonstrated and proposed

**Demonstrated in the specimen.** These run against real geometry:

- every journey above;
- live evaluation of extrusions, holes and full-turn solids, including validity, held attempts and
  refusals;
- chronological Undo and Redo with reframing;
- the Measures stick layout, ties and strings;
- the repeat rail with identity reveal;
- the full lifecycle simulation.

It has been verified in the browser at 1440 × 900, 1280 × 720, iPad landscape (1024 × 768) and
tablet portrait (820 × 1180).

**Proposed and not demonstrated:**

- production performance on large assemblies;
- touch-only gesture equivalents beyond larger coarse-pointer targets;
- screen-reader narration of Stage marks beyond the focusable Stage, its labels and live toasts;
- the final material and lighting look (T2);
- Experience behaviour (T3);
- every future capability.

## Departures

Each departure is from landed behaviour or from the Forest Atelier foundation. Each is deliberate
and reversible before implementation.

1. **Live by default, instead of Apply-gated tasks.** The landed profile and revolve tasks collect
   a draft and write on Apply. Studio instead accepts each valid gesture on release as one F4 entry,
   and holds only invalid ones.

   *Why:* Apply makes every anchor drag a two-step act and hides the history granularity that Undo
   already provides. The held state keeps the one guarantee that matters: invalid source never
   lands.

   A drag of several selected anchors is still one gesture, so it is still one entry.
2. **Commands use Make, Insert and Object menus, not the foundation's File · Edit · Add · Select
   line.** In the specimen menu line, Make is Studio's Add and Object is its File. The words name
   the acts in this workspace. The shared Search command (⌘K) remains the index.
3. **No Shift+Tab snap toggle.** Snap is a status-bar toggle. Shift+Tab is left for reverse focus
   order, which keyboard users need on the Stage.
4. **Refusal copy names the ties.** The landed `part-has-bindings` refusal is generic. Studio names
   each tie, for example "Leg 1 is tied (Height → height). Untie it to repeat it, or repeat an
   untied part." This is a bounded copy change in the same refusal path.
5. **Measures live on a stick, not only in an inspector list.** A list of numbers does not show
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
  shows the scaled anchors, and a later Push does not undo the scale. The size dimension and the
  Properties field both say "scales the whole drawing".
- **A bound size blocks Push on that axis.** If Height drives a leg's height, Push on the leg is
  refused as `port-bound` and the refusal names the measure. Untie first.
- **The collinear-anchor rule conflicts with fillets drawn by hand.** Three nearly aligned anchors
  are refused. The specimen pulls new anchors off an edge only once they leave the line. A future
  fillet tool must produce smooth anchors, not near-collinear corners.
- **Lowering a repeat count retires member identities, and raising it mints fresh ones.** Hidden
  and released state belongs to identities, not to slots. Reveal identities makes this visible
  before anyone relies on slot numbers.
- **A tied part cannot be repeated (`part-has-bindings`).** Studio must offer Untie, or Repeat an
  untied part, never a silent unbind.
- **Duplicating a part drops its ties, and releasing a member drops its lift tie.** Both are
  truthful. The Ties section then reads "Placed by hand".
- **A count can exceed the rail.** Raising Slats past the shelf length lets slats hang beyond the
  shelf. Repeats have no fit relation, and the specimen does not invent one. Fitted repeat is future
  work in T5.
- **A face sheet is captured once.** Drawing on a face records the resolved plane. Later edits to
  the face do not move the drawing, and Studio says so when the sheet is chosen.
- **A new turned part on an existing axis lands coaxially.** That is the useful default for turned
  objects, and the source records it as an explicit axis, not as a relation.
- **Small-hole dimensions crowd in oblique views.** Face the sheet resolves this, and the dimension
  chips de-overlap.
- **Copy in commands.md was out of date.** Its Studio row called revolve and parametric
  relationships extensions; both have landed. This change updates the row.

## Files

| File | Holds |
| --- | --- |
| [index.html](./index.html), [studio.css](./studio.css) | Specimen shell and its styling |
| `app.js` | Pointer, keyboard, modal transforms and render loop |
| `marks.js` | Stage marks: anchors, guides, dimensions, rails and strings |
| `panels.js` | Menus, scope path, lifecycle, Make, Measures stick, Parts and Properties |
| `actions.js` | Acts on the model and history; refusals; Camera framing |
| `model.js`, `geometry.js` | Source shapes, planners, validation and evaluation that mirror the landed families |
| `renderer.js`, `math.js`, `state.js`, `journeys.js` | Specimen renderer, maths, session state and guided journeys |

The Studio glyphs used by the specimen are proposed for the shared [icon family](../icons/README.md)
as Family 07.
