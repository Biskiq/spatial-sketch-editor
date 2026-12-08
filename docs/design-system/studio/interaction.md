# Object Studio · interaction guidance

This guidance describes how each act in Object Studio behaves, and the reason for that behaviour.
The [specimen](./index.html) demonstrates every section, and the [design authority](./README.md)
states the central idea, capability levels and departures.

Studio inherits the [shared spatial interaction](../interaction.md):

- Y-up navigation;
- G/R/S modal transforms with axis keys and typed values;
- Enter and Esc;
- refusal in words.

Studio adds nothing that contradicts these. Where Studio's domain differs, the section below says so.

Every act follows one principle: **live by default, intentional by invocation, accepted at natural
completion, recoverable by Undo.** A gesture shows its result as you make it. A relationship exists
only when an act names it. The release or typed value that leaves the source valid is the
acceptance, so there is no Accept or Apply button. Undo recovers every accepted change, so nothing
asks for confirmation because it is sophisticated.

## Posture and scope

Studio is a **posture over the same Stage**. It is not a second application. There are three ways
to enter it, and each keeps the subject where it is:

- double-click a World object;
- press Enter on a selected World object;
- choose Studio in the workspace strip.

The **scope path** is the only place depth is shown, for example World › Side table › Shelf slat ×6
› 3 › Drawing.

- **Enter** steps in one level: object, then part, then drawing.
- **Esc** steps out one level.
- Selecting a crumb steps out to that level.

The Stage never hides the way back, and stepping out never discards anything.

**Context** is a reading, never a mutation. *Mat* isolates the object on a measured workshop mat.
*World* shows its surroundings. Neither moves the object nor rewrites its support.

**Light** has two settings, *Workshop* (steady and neutral, for judging form) and *World* (a preview
of the room's light). T2 owns the light itself. Studio only chooses which light it reads under (see
[handoff](./handoff.md#t2-surface-and-light)).

**Leave or keep…** gathers the four lifecycle acts in one place, each with the sentence that says
what it does:

| Act | Effect |
| --- | --- |
| Save project | Writes every accepted change. Undo still reaches back through the session. |
| Save snapshot to My Objects | Adds an immutable copy to My Objects. Later edits do not change it. |
| Place a copy… | Saves, captures a snapshot into My Objects, then asks where the copy goes: this project or another. The copy gets fresh identities, rests on what is beneath its point and does not follow later edits. |
| Back to World | Opens World with this placement selected. A new object is placed where Studio was entered from. |
| Open editable copy (from My Objects) | Opens a detached copy in Studio. The snapshot stays as it was saved. |

Leaving never discards. The only thing that blocks leaving, saving or changing the selection is a
held attempt, and its banner pulses to say why.

## Reading dial

The dial at the bottom of the Stage (Alt+1 to Alt+4) sets how much of the recipe the Stage draws.
Each step adds to the one before it.

| Reading | Adds |
| --- | --- |
| **Look** | Nothing: the object as it will be seen, with selection outline only. |
| **Shape** | The selected part's drawing, Push arrow, Turn axis and seam, and hole loops. |
| **Measure** | Sizes and spans: segment dimensions, hole dimensions and Size by axis. |
| **Relate** | Measures, violet strings to what they drive, repeat rails with slots, and tie glyphs in Parts. |

The dial sets a **resting** depth. An operation in hand **lifts** the depth of its own subject for
as long as it lasts:

| In hand | Lifts to | Dial says |
| --- | --- | --- |
| An open drawing | Measure | ↑ Measure · the open drawing |
| G, R, S or E, or a drag | Measure | ↑ Measure · Move (or Rotate, Size, Push) |
| A measure dragged on the stick, or carried to tie | Relate | ↑ Relate · the measure in hand |

The lifted level is drawn in champagne on the dial with a small tag above it that names the
operation. When the operation ends, the lift falls away by itself. Choosing a reading during a lift
changes only the resting depth; the operation keeps its marks. This resolves *preferred depth*
against *operation-revealed controls* without any manual mode switch. A reading is never stored in
the project.

## Making

The **Make** tiles arm one act at a time. When the act needs a sheet, the **sheet bar** asks where
to draw:

| Sheet | Badge | Meaning |
| --- | --- | --- |
| Ground | ● | The plan plane at the object's base. |
| Standing | ● | An elevation plane through the object, facing the view. |
| On a face | ◐ | Click a flat face of a part. The sheet is captured there **once** and does not stay linked to the face. A level face gives a plan sheet and an upright face an elevation sheet at its exact yaw. A leaning face is refused (`face-leaning`): it would need a full part rotation, which source admits for a part but not for an object's root. A turned face is curved and refused (`face-curved`). |

The drawing gestures are these:

- **Outline.** Click anchors. Close the outline by clicking the first anchor, or press Enter. Use
  Backspace to remove the last anchor and Esc to drop the draft.
- **Rectangle.** Press and drag from corner to corner.
- **Round.** Press at the centre and drag out the radius.
- **Turn.** Turn draws on the Standing sheet beside a dashed axis. Draw a half-profile that starts
  and ends on the axis. It becomes a full-turn solid with a seam.
- **Pierce.** Press and drag on a part to cut a straight-sided hole into its drawing.
- **Part.** This adds a block or turned part. A single form becomes an assembly in **one** accepted
  change, so one Undo returns it to a form.
- **Repeat.** This repeats the selected part along a rail (see [Repeat](#repeat)).

Closing a drawing accepts it. Studio then shows the **Push** arrow, and dragging the arrow up gives
the drawing depth, as one change on release.

**Snap** (5 mm and 15°) is a status-bar toggle. ⌘ or Ctrl inverts it for the current drag, and Shift
refines it to 1 mm. Snapping places a value; it never creates a tie, a fit or an alignment that
outlives the gesture. There is no Shift+Tab toggle, because reverse focus order needs that key. The
toggle and its modifiers are a proposal for art-direction reconciliation.

## Revising a drawing

Double-click a part, or press Enter on a selected part, to open its drawing. The drawing sits on its
sheet with keyed anchors.

| Gesture | Result |
| --- | --- |
| Drag an anchor | It moves live. Violet guides align it with its neighbours' horizontals and verticals. |
| Press the **+** at an edge's midpoint and drag | A new anchor is pulled out of the edge. It appears only once it leaves the line, so a near-collinear corner is never created. A meridian admits this in landed source; a pushed outline needs a domain extension (see [implementation](./implementation.md#s4--drawing-gestures)). |
| Double-click an anchor | Toggles smooth: the corner becomes a curve through its neighbours. |
| Drag the end of a **span dimension** | Every anchor beyond the split line slides, so the parts of the drawing keep their own shapes. |
| Click a dimension | Type an exact value. Enter accepts it, Esc cancels. |
| Arrow keys | Nudge the selected anchors 5 mm, or 1 mm with Shift. |
| Delete | Removes the selected anchors. If that would leave fewer than three, it is refused in words. |
| ⇧ Num 7 | **Face the sheet**: the Camera frames the sheet square-on, in orthographic. Esc or ⇧ Num 7 **Stands back** to the prior view. |

A turned part opens its **meridian** instead. Its anchors live on one side of the axis. Drag the
**seam diamond** around the base to rotate the seam.

**One context, many changes.** An open drawing stays open across every gesture you make in it. Each
valid release is accepted as its own change and its own Undo step, and the Drawing section counts
them: "3 changes in this visit · each one Undo step". The drawing closes only when you step out
(Esc, a crumb, or another subject).

### Four ways to change a size

These are different operations and must look different.

| Operation | Where | What it changes |
| --- | --- | --- |
| **Size** (by axis) | Size dimension or Properties, on a selected part | Scales the whole drawing along that axis. Every anchor moves proportionally. |
| **Span slide** | Span dimension, inside a drawing | Moves only the anchors beyond a split, so a leg stays a leg. |
| **Push** (E) | Push arrow or E | Changes depth (extent) only. |
| **Stretch** | Future (T5 bounded stretch) | Stretches across a declared boundary with fixed regions. It is not offered until it lands. |

## Live and held

A valid gesture is accepted **on release** as one F4 history entry. Studio has no Apply step.

An invalid release is **held**:

- the amber banner names the issue in words, for example "The outline crosses itself";
- amber marks point at the offending anchors or the crossing point;
- the accepted drawing is drawn dashed beneath, so you can see what you would return to.

While an attempt is held:

- **Keep adjusting.** Each further gesture revalidates. The release, or typed value, that makes the
  attempt valid **is** its acceptance: one change, labelled with the gesture that started it. There
  is no Accept button. Enter only repeats what still blocks it.
- **Discard** (Esc, or ⌘Z) returns to the accepted drawing. Nothing was written.
- Selection change, leaving, Save and new gestures elsewhere are blocked. The banner pulses and says
  why.

**Held** and **refused** are different states:

- *Held* means the geometry is invalid but repairable on the spot.
- *Refused* means the operation itself is not admitted here (a shared definition, a bound port, a
  tied part or a kind mismatch). A refusal is a toast and never a pending state, and its copy names
  the cause and the way forward. For example: "Height drives this height. Untie it to push by hand,
  or change Height." Naming the responsible ties is an accepted owner decision.

## Parts and transforms

Selecting a part in Parts or on the Stage gives its Properties:

- **In words**: how the part is made, in sentences;
- **Placement**;
- **Size** by axis;
- **Drawing**;
- **Ties**;
- **Appearance** (T2).

- **G, R, S** and **E** (Push) start the shared modal transforms. Axis keys constrain them. Typing a
  value shows the typed number, Enter accepts and Esc cancels. Each transform is one entry.
- **Adjust last** (bottom left) revises the last transform's amount against its original state, as
  the shared [Adjust Last Operation](../interaction.md#adjust-last-operation) proposes. This is a ◐
  proposal; the editor does not offer it yet.
- **Body drag** slides a part on the mat. The drag plane is horizontal at the height of the grabbed
  point, so the place under the pointer stays under the pointer.
- **⇧D** duplicates a part. The copy is placed by hand and does not inherit ties.
- A driven value in Properties shows its driver, for example "Height drives this". Typing into it is
  refused as the landed `port-bound`, with the way forward.
- **E** (Push) on a part whose size along the Push axis is tied is refused first as `tie-owns-size`
  (a Studio pre-check). The landed planner would accept the Push and the tie would rescale it back,
  so nothing would visibly happen.

Parts lists the object's **actual parts and repeats**. It is not a construction history and not an
invented hierarchy. History stays in the History list and Undo.

## Recipe, History and Adjust last

Three things that other tools blur are kept apart.

| | Recipe | History | Adjust last |
| --- | --- | --- | --- |
| Is | What the object is made of | What you did, in time order | The most recent transform's amount |
| Saved | Yes, it is the source | No, session only | No |
| Where | **Recipe** tab beside Parts | Properties › History | Bottom left of the Stage |
| Acts | Each row returns to its construction | Undo, Redo | Retype the amount; the change is replaced, not added |

**The Recipe** lists measures first (each with "drives N"), then each part's steps in order: its
sheet and anchor count, Push or Turn, Pierce, tied sizes, placement ("Placed by hand" or "Placed by
measures") and Finish, then each repeat with its template's steps and its rail. A tied step carries
the tie glyph and its measure's name. The last line says what it evaluates to and that the body is
never stored.

**Returning.** Choosing a step returns to the construction it names:

- a sheet step opens the drawing where it was made; a Pierce step opens it with Pierce armed;
- a measure step selects the measure and shows its strings;
- a repeat step shows its rail;
- a Finish step selects the part and brings Appearance into view.

The resting reading is kept; the construction lifts what it needs. Undo while the Recipe is open
updates it to the source as it now is. The Recipe never shows a step that is not in source, and it
is never reordered: there is no modifier stack.

## Appearance · finish, inspect, return

The craft loop is create → Finish → inspect → return.

1. **Finish.** Appearance in Properties offers T2's finishes for the selected part. Choosing one is
   one change.
2. **Inspect appearance.** One act sets the Look reading, World light and frames the whole object,
   and remembers the construction state: the reading, light, open drawing, selection and view.
3. **Compare.** The Light toggle switches Workshop and World while inspecting.
4. **Return to construction** (Esc, or the same button) restores exactly what was remembered. Opening
   a drawing or choosing a Recipe step also returns.

Geometry stays upstream of appearance. A hole pierced after the Finish gets side faces in the same
Finish. Material and light instruments belong to T2 and are not designed here.

## Measures and ties

The **Measures stick** is a ruler holding the object's named measures. Lengths sit along the ruler
and counts sit on a rail beside it. When labels would collide, they rise to lanes with leaders, and
the heads stay on the baseline.

- **Hover** a measure to see violet strings to everything it drives.
- **Drag** a measure to change it. Everything it drives follows, as **one** change.
- **+ name** beside any dimension in Properties turns that value into a measure. Nothing moves.
- **Carry** a measure up onto a dimension on the Stage to tie that dimension. A small menu then asks
  for the intent:

  | Intent | Binding | Effect now |
  | --- | --- | --- |
  | **Follow** | target = measure + current offset | Nothing moves. Future changes carry the offset. |
  | **Match** | target = measure | The target jumps to the measure's value. |
  | **Formula** | target = k × measure + c | Typed coefficients. Shown in the Recipe as a sentence. |

- A count measure ties only to a repeat count, and a length measure never ties to a count. A mismatch
  is refused in words.
- **Untie** keeps the current value. The target is then placed by hand.
- Tying a dimension that is already tied replaces the earlier tie, and the toast says so.

There is no constraint solver. Ties are one-way affine bindings evaluated in order, exactly as the
model stores them.

### When the stick is crowded

| Pressure | Answer |
| --- | --- |
| Heads within 18 px | They gather into a **sheaf** labelled with its first name and a count ("Gap +3"). Equal counts gather the same way. |
| A sheaf needs reading | Hover or focus it: a **loupe** opens below the stick and spreads its members. Values that span more than 4× get a proportional loupe (1 · 2 · 5 ticks). Dragging on the loupe moves in 1 mm steps. |
| Loupe labels collide | Labels take up to three lanes; past that they fan out on slanted leaders. |
| Ruler numbers collide | They thin to every 0.2, 0.5 or 1 m. A mark's "drives N" line takes precedence over a ruler number. |
| The stick is narrow or full | **Auto** folds it to a list of chips when it is under 280 px wide or holds more heads than its width can label. Chips scrub sideways and carry up onto a dimension to tie. **Scale** and **List** pin either form. |
| Relate has many ties | Above 12 ties, each tied port wears a **knot** instead of a string. Strings appear only for the measure under the pointer or in hand. |
| Mixed types | Lengths on the ruler, counts on their rail; a count never ties to a length. |

## Repeat

Select a part, then choose **Repeat**. The part becomes the template of a linear repeat, with a
**rail** along its axis.

- The rail shows numbered **slots**, a spacing label and a **×count** handle. Dragging the handle
  changes the count, or the driving measure when the count is tied (Slats).
- **Double-click a slot** to hide that member (it is suppressed, and its identity is kept). Double-
  click it again to show the member.
- **Release** a member in Properties. It becomes its own part with a fresh identity and is placed by
  hand. Its slot stays, hidden, so the rail keeps counting.
- **Reveal identities** (View menu) labels each slot with its member id. Raising the count mints
  fresh ids, and lowering it retires the highest ones. Hidden and released state follows the
  identity, not the slot number.
- A part with ties cannot be repeated. The refusal names each tie and offers both ways forward:
  untie it, or repeat an untied part.

Repeats have no fit. A count that overruns the shelf overruns it visibly, and Studio does not invent
a fit relation.

## Shared definitions

An object used by several placements is **shared**:

- The scope path shows `Shared ×N`.
- A violet banner states the reach.
- Any edit is refused as `shared-definition`, with two choices:
  - **Make this placement independent** (◐, a domain extension: no landed op does this) switches
    only this placement to a detached copy with fresh identities, in one change, and Studio follows
    the copy.
  - **Edit all linked uses** is future work (linked definitions) and is shown disabled.

Studio never silently edits every use. Sharing usually comes from World: duplicating a placement
there keeps its definition, so both placements share it. Studio's own duplicate-object mints a
fresh definition and shares nothing.

## Inspection and recovery

- **Source and evaluated.** The Recipe states source in sentences. The Stage shows the evaluated
  body. In a drawing the accepted source stays visible beneath a held attempt.
- **Candidate states.** There are three, each with its own mark:
  - live drag: solid;
  - held: amber, with the dashed accepted drawing beneath;
  - refused: a toast and no candidate.

  A valid attempt is never left waiting: it is accepted at the release that makes it valid.
- **Invalid geometry** is named in words, and its marks point at the anchors involved. It never
  leaves a broken body on the Stage.
- **Undo** walks one F4 chronology across Studio and World. Undo into another object or workspace
  restores that scope and its framing. F4 stores source only; Studio keeps the scope and framing
  in a session record keyed by each entry's operation (a proposal).

## Keyboard

| Keys | Act |
| --- | --- |
| Q · G · R · S · E | Select · Move · Rotate · Scale · Push |
| X · Y · Z (during a transform) | Constrain to an axis |
| digits, `.`, `-`, Enter, Esc | Type a value, accept, cancel |
| Enter · Esc | Step in · step out (Esc discards a held attempt; Enter says what still blocks it) |
| ⇧D · Delete | Duplicate · remove (in a drawing: remove anchors) |
| Arrows | Nudge anchors (5 mm, or 1 mm with Shift); otherwise orbit when the Stage has focus |
| Num 1 · 3 · 7 (Ctrl for opposite) · Num 5 · Num . · Home · F | Front · right · top · ortho · frame selected · frame all · frame |
| ⇧ Num 7 | Face the sheet · Stand back |
| Alt+1 to Alt+4 | Look · Shape · Measure · Relate |
| ⌘Z · ⇧⌘Z (⌘Y) · ⌘S · ⌘K | Undo · Redo · Save project · Search |

## Visual grammar of marks

| Colour or mark | Meaning |
| --- | --- |
| Ink (forest) | Accepted source: anchors, drawing loop and dimensions |
| X red · Y green · Z blue | Axes and Size by axis |
| Violet (`--relate`) | Relationships: guides, strings, tie glyphs, shared banner |
| Amber (`--refuse`) | Invalid or refused: held banner, issue marks |
| Champagne | Lifted reading and its tag; dimension chips under the pointer |
| Dashed | The accepted drawing beneath a held attempt; the turn axis |
| Hollow diamond | The seam of a turned part |
| Knot | A tied port, when Relate has more ties than strings can carry |
| Hollow triangle, dashed chip | A derived value you cannot drag (studies; proposal) |

Dimension chips de-overlap: a chip that would cover another moves to the next free line.

## Devices and accessibility

- **Supported devices.** Desktop and iPad (tablet portrait or wider). On a coarse pointer, Studio
  enlarges the rail tools and navigation buttons to 44 px, and pads the Reading dial and toggle
  targets. From 1001 px to 1180 px wide
  (iPad landscape) the Make tiles fold into two rows, so the Measures stick keeps its length. Below
  1000 px the workbench stacks (Make above Measures) and the Make tiles scroll. The Light and Context
  toggles wrap or rise above the Reading dial rather than cover it. The editor does not support
  phones.
- **Keyboard and focus.** The Stage is a focusable `application` region with instructions, and
  arrow keys orbit it. Focus moves into panels without scrolling the page. Every Stage act has a
  panel or menu equivalent:
  - Size, Placement, hole dimensions and measures can be typed;
  - Release, Untie and Make independent are buttons;
  - Reveal and Face the sheet are menu items.
- **Spoken feedback.** Toasts are a polite live region, and the held banner is an alert.
- **Production work.** Production must add spoken descriptions for Stage marks. The specimen does
  not demonstrate them.
