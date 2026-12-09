# Object Studio · interaction guidance

This guide describes how each act in Object Studio behaves, and why. The [specimen](./index.html)
demonstrates every section. The [design authority](./README.md) states the central idea, the
capability ledger and the departures.

Studio inherits the [shared spatial interaction](../interaction.md): Y-up navigation, Enter and
Esc, typed values, and refusal in words. Where Studio's domain differs, the section says so.

Every act follows one principle: **live by default, intentional by invocation, accepted at natural
completion, recoverable by Undo.**

## A quiet Stage

The Stage shows the object, the mat and the selection outline. Nothing else stays on screen
unless an act asks for it.

| Situation | What appears |
| --- | --- |
| Nothing selected | The object on the mat. The grid is faint, with 0.1 m minor and 0.5 m major lines. |
| A part selected | Its outline in ink, and the context bar above it. No dimensions, construction or ties. |
| Hovering a face of the selection | That face's arrow: drag it to resize, or hold Shift to scale. |
| A gesture in hand | That gesture's instrument and a live readout, with its value and any warning ("will be held: …"). |
| Holding **C** | A temporary peek at construction: sheets, origins, dimensions and ties. Release to hide it. |
| View › Overlays | Dimensions, Relationships, Construction or Grid kept on until turned off. |

The **context bar** offers what a selected part is ready for: Drawing (opens the Drawing View),
Push/Pull, Copy ▾ (Duplicate, Alt-drag to copy, Linked copy, Make independent), Repeat, its finish
swatch, and ✕. In World it offers Open in Studio, Duplicate and Linked copy. The bar always fits the
Stage, wrapping on a narrow one.

The **status bar** says what the pointer will do next for the active tool.

## Workspaces and scope

- **World and Studio** are tabs in the header. Studio is a dedicated workspace. In-place editing in
  World may complement it later, but does not replace it.
- **Entering Studio.** Double-click a placement in World, or choose Open in Studio from its context
  bar. The **scope path** (Garden room › Side table › Leg) shows where you are, and selecting a
  crumb steps out.
- **Object › Place in World** places the current object in the World and says so.
- **Shared use is stated before you edit.** When the open definition is shared by several World
  placements, Properties says "Shared by N placements in the World · every change here appears in
  all of them".

## Drawing

Choose **Draw** (D) and a shape: Rectangle (R), Circle (O) or Line/Outline (L).

- **The sheet locks for the session.** The first click chooses the sheet:
  - the mat (a plan sheet);
  - the top of a pushed part (the sheet sits on that face);
  - the side of a part (an upright sheet facing out).

  Curved faces refuse, in words: drawing on them needs projection, which is a future study. The
  sheet then stays put for every stroke until **Done**, **New sheet** or Esc. The pointer never
  re-picks a plane mid-session.
- **The sheet bar** names the sheet ("the top of Panel") and its two directions, *across* and
  *along*, in place of u and v. **Move origin** and **Offset** reposition the sheet explicitly, and
  the shapes already drawn stay where they are.
- **Exact values.** While drawing, type `300, 200` (or `300 x 200`) and Enter. A typed rectangle
  grows in the direction the pointer is heading. A circle takes its diameter (`60`).
- **Outline.** Click for a corner, drag for a curve, and click the first point or press Enter to
  close. Backspace removes the last point.
- **Snapping** to the grid, anchors and edges places values. It never creates a tie or alignment
  that outlives the gesture. ⌘ inverts snap; Shift refines it.
- **A drawing is only a shape.** A drawn region is not yet volume. Push/Pull or Turn decides how
  it becomes one, and a part can keep its drawing with no volume at all.

## The Drawing View

The Drawing View is the drawing of the selected part, editable in its own flat view. It shares
source, selection and Undo with the Stage.

- **Open it** from the drawing thumbnail in Properties, a Drawing step in the Recipe, the context
  bar's Drawing button, or **G**.
- **Presentations:**
  - **Split**: the view beside the Stage, with a resizable divider;
  - **Drawing** (Shift+G): maximised, with a live 3D inset;
  - **3D**: closed.
- **Edit anchors:**
  - drag an anchor, and the 3D object follows live;
  - double-click a segment to add an anchor;
  - double-click an anchor to make it smooth or a corner;
  - Delete removes an anchor (never below the minimum);
  - the footer offers exact fields for the selected anchor (*across/along*, or *radius/height* on a
    turned part).
- **It shows the construction honestly:**
  - a Turn's centre line, closure and Vessel wall;
  - recesses and joins with their depths;
  - openings marked "cut through ×N", with ghosts for repeats;
  - held issues on the anchors involved, in amber.
- **Pan and zoom** with a drag on empty space and the wheel. **Fit** reframes.

## Push/Pull

Choose **Push/Pull** (P), or the context bar button, and drag a drawn region or a face.

- **A free region becomes a part.** Drag it up or down; type a value for an exact depth.
- **A region drawn on a pushed part's top** has three readings, all one Push/Pull:
  - **pulled out**: a **Join** (a boss);
  - **pushed in**: a **Recess**;
  - **pushed to the far side**: **Cut through**. The drag snaps to "through" near the part's
    thickness.
- **Through intent is kept.** Cut through is stored as an opening, not a depth. When the host
  thickens later, the opening stays through.
- **Adjust chips** after a Push/Pull let you reinterpret the same change in place without a second
  entry: Join, Cut and New part. New part keeps the region as its own part rather than adding to the
  host.
- **Typed depths** of recesses and joins are editable in Properties. A recess as deep as the part is
  held, never clipped.

## Turn

Choose **Turn** (T). Turn is axis-first:

1. **Place the centre line.** Click the mat. The view splits so the silhouette can be drawn flat in
   the Drawing View, and the Stage shows the half-sheet and the centre line.
2. **Draw the silhouette** from the base upward, on either view: click for a corner, drag for a
   curve. The live solid turns as you draw. The closure (back to the centre line at the base and
   top) is drawn dashed: it is derived, not authored.
3. **Finish** with Enter, double-click or the sheet bar's Finish.

**Interpretations**, offered as chips after Finish and in Properties:

- **Solid**: the silhouette turned about the centre line.
- **Vessel**: a hollow body with a **Wall** and a **Floor** thickness. A wall too thick for the
  silhouette is held, and its fix offers the thickest wall that fits.
- **Custom**: the closed meridian becomes an authored, keyed loop that you can shape freely.

**No silent distortion.** A new silhouette that crosses the centre line is refused at Finish. The
amber point is named, the draft stays open, and Backspace removes the last point. Dragging an
anchor of an existing turned part across the line is held on the part, and its fix moves it onto
the line.

## Edges

Choose **Edges** (E) and drag down from a rim of a pushed part to round it. The amount is live and
typed values are exact.

- **Round** and **Chamfer** are chips after the drag and buttons in Properties.
- Top and bottom edges are separate fields.
- A round too large for the part is held. The card says why: the part is too thin for both edges,
  the outline is too tight, or the round reaches an opening. Its fix offers the largest round that
  fits.

## Size, stretch and scale

These are different acts with different results.

| Act | Gesture | What changes |
| --- | --- | --- |
| **Resize** (stretch) | Drag a face arrow; type Width, Depth or Height | Anchors beyond the middle move with the face; openings, recesses and joins keep their size and move with their side |
| **Scale** | Shift while dragging a face arrow | Everything grows together about the base, including openings, depths and edges |
| **Push/Pull** | Push/Pull tool | Thickness only (Height of a pushed part) |
| **Edit the drawing** | Drawing View | The anchors you move, and nothing else |

When a size is tied, resizing it drives the named value through its tie (see
[driven manipulation](#driven-manipulation)). Scaling a part whose sizes are tied would change named
values, so a chooser on the context bar asks which tied size drives the scale. Nothing is guessed.

## Copies and Repeat

Three acts, three results. **None of them is created by snapping.**

| Act | How | Result |
| --- | --- | --- |
| **Duplicate** | ⌘D, Copy ▾ › Duplicate, or Alt-drag | An independent part with a fresh identity and the accepted source. It drops ties. |
| **Linked copy** | Copy ▾ › Linked copy | A part that shares drawing, volume and finish with its group. Change one, and all follow. Properties says "Linked with N other parts". **Make independent** keeps the current shape and leaves the group. |
| **Repeat** | Repeat in the context bar | A persistent repeat with a count, a direction, and spacing or fit. Members are identities, minted and retired, never re-derived from slots. |

**Repeat is discoverable during creation.** Choosing Repeat starts with two members and opens a HUD
above the Stage:

- **− / +** or digits for the count;
- **X / Y / Z** for direction;
- **Spacing** or **Fit**: spacing is the gap between members, fit spreads them across a length;
- a value field, which accepts `=` to tie the value to a name;
- **Done**.

The Stage shows the spacing **handle** at the end of the repeat, labelled "every 350 mm · drag".
Drag it to set spacing (or fit length) directly. The whole creation is one entry, however many
adjustments it takes.

**Repeats inside one part.** An opening or a recess can repeat within its part from Properties ›
Repeat…. An inline form asks how many and the step across and along. The pattern stays one feature
with one count.

## Values, names and `=`

**Values first, names on demand.**

- Every size and position is just a value until it matters. Measured values read grey and italic
  ("300 mm measured").
- **Name…** beside any value creates a named value holding it, tied to it. Names live in the
  **Values** tab and *drive* what is tied to them.
- **`=` ties.** Type `= Height` or `= Width − 18 mm` or `= 2 × Gap` into any value field, including
  the Repeat HUD. The field turns violet and shows its expression. Ties are listed in Values, each
  with **Make independent**.
- **One name per expression.** `= Width − Gap` names two values and is refused in words. The
  current binding model is a single-driver affine form, and the specimen does not pretend
  otherwise.
- **Make independent** keeps the evaluated value as an ordinary value, so nothing jumps.
- **Measure** (M) takes a session distance between two points. It is listed in Values under
  "Measured · this session", is never saved, and never ties.

### Driven manipulation

A tied value can be changed where you see it:

- Type it in Properties, or drag the face arrow of a part whose size is tied.
- The change solves through its **single driver**: the named value changes, and everything tied to
  it moves together, previewed live.
- If an affected part would become invalid, the change is held. Nothing is clamped or detached.
- A change that would need two drivers, or that targets a value with no driver path, is refused
  with the tie named.

## Held attempts

A held attempt is an edit the evaluator would refuse, kept so it can be repaired.

| Situation | Behaviour |
| --- | --- |
| Appearance | The part shows an amber dashed outline with the proposed shape. A card above the context bar says, for example, "Held · Round top edge 50 mm: the round is wider than the outline allows. The accepted drawing is unchanged." The save state counts held attempts. |
| Repair | Keep adjusting, type a valid value, or use the card's fix ("Use the largest round that fits"). The repairing change is one accepted entry, labelled "(repaired)". |
| Discard | Discard on the card, or Undo, which discards the newest held attempt before it undoes history. |
| Selection | Select other parts freely. The held part shows a small "● held" marker; click it to return. |
| Save | Writes accepted source only. Held attempts stay in the session. |
| Duplicate | A duplicate copies the accepted source, never the attempt. |
| Other edits | Other parts and values remain editable. A named value change that would make a dependant invalid is itself held. |
| Creation | A creation that has nothing accepted to fall back to (a new Turn crossing its centre line) is refused instead, and the drawing stays open. |

**Collinear anchors are admitted.** An anchor exactly on its neighbours' line is legitimate (for
example, kept for a later edit). It keeps its key, and nothing is merged.

## Recipe, History and Adjust last

- **Recipe** (Inspector) lists each part's steps in words, for example: "Drawing · rectangle
  300 × 200 mm", "Push 24 mm", "Recess · circle Ø 60 mm · 8 mm", "Cut through · ×5",
  "Edges · round 4 mm", "Finish · Sage". Clicking a step selects its part and opens what it names:
  the Drawing View for a drawing, the field for a value.
- **History** sits under the Recipe: what you did, for Undo and Redo, in words.
- **Adjust chips** appear at the bottom left after a change that has interpretations. Choosing one
  revises that change in place.

## Learn and Verify

**Learn** (header button or Learn menu) offers four journeys: Vase, Decorative panel, Side table and
Parametric bookshelf. Each starts from an empty Studio.

- A step card says what to do and why.
- The control it needs is highlighted. Ghost geometry shows where, and a pulsing ring marks the
  point.
- **Show me** performs the step with an animated cursor and the real operation.
- **Next** moves on once the step's condition is met in the model. **Restart** and **All lessons**
  are always there. **Watch all** builds the whole object.

**Verify** (`?verify`) is a reviewer's instrument, not a tutorial. It runs acceptance checks on a
fresh workspace and reports each one in words.

## Keyboard

| Keys | Act |
| --- | --- |
| V · D · P · T · E · M | Select · Draw · Push/Pull · Turn · Edges · Measure |
| R · O · L (with Draw) | Rectangle · Circle · Line/Outline |
| digits, `.`, `-` during a gesture | Type an exact value; Enter accepts, Esc cancels |
| Enter | Finish a Turn silhouette or an outline |
| Esc | Cancel a drag, clear draft points, close the Repeat HUD, leave the drawing, deselect |
| Backspace · Delete | Remove the last draft point, the hovered anchor, or the selected part |
| hold C | Peek at construction |
| F | Frame |
| G · Shift+G | Split Drawing View · maximised Drawing View |
| Arrows | Orbit (Shift for larger steps) |
| ⌘D · ⌘Z · ⇧⌘Z (⌘Y) · ⌘S | Duplicate · Undo · Redo · Save |

## Visual grammar

| Colour or mark | Meaning |
| --- | --- |
| Ink (forest) | Accepted source and the selection outline |
| X red · Y green · Z blue | Axes |
| Violet (`--relate`) | Relationships: tied fields, ties, linked notes, shared use |
| Amber (`--refuse`) | Held or refused: dashed outline, held card, issue anchors |
| Champagne | The gesture in hand: readouts, hover anchors, active chips |
| Grey italic | A measured value that nothing drives |
| Dashed | Derived closure of a Turn, a held proposal, repeat ghosts, the centre line |

## Devices and accessibility

- **Devices.** Desktop and iPad, tablet portrait or wider. Below 1000 px the inspector stacks under
  the Stage. The context bar and held card shrink and stack to fit a narrow Stage. The editor does
  not support phones.
- **Keyboard and focus.** The Stage is a focusable region with instructions, and every Stage act
  has a field, button or menu equivalent:
  - sizes, positions, depths, edges, walls and anchors can be typed;
  - Linked copy, Make independent, Repeat and Discard are buttons;
  - overlays and view modes are menu items.
- **Spoken feedback.** Toasts are a polite live region. Production must add spoken descriptions of
  held cards and Stage instruments; the specimen does not demonstrate them.
