# Object Studio · design authority

This directory holds the specialist commission's design proposal for Object Studio, now revised
under the owner-endorsed direction **Quiet Stage, construction on demand**. It contains:

- an interactive specimen with real geometry, four guided creation journeys (Learn) and separate
  engineering acceptance checks (Verify);
- a page of construction studies;
- three guides:
  - [Interaction](./interaction.md): how each act feels and reads.
  - [Implementation](./implementation.md): how production works backward to this target. Each piece
    is classed as working in the specimen, needing a production extension, or a future study.
  - [Handoff](./handoff.md): what T1 World, T2 Surface & Light, T3 Experience and the art director
    receive.
- [Studies of future construction](./studies.html): eight families the Studio does not have yet,
  drawn in the revised grammar. They are studies, not designs of capabilities.

Until the owner approves it:

- the [Forest Atelier foundation](../README.md) stays a proposal;
- the [Object Studio discipline](../disciplines/object-studio.md) stays the retained knowledge;
- domain contracts and code keep semantic authority;
- production implementation is not authorized.

```sh
python3 -m http.server 8861 --bind 127.0.0.1 --directory docs/design-system
```

Open <http://127.0.0.1:8861/studio/index.html>. Useful URL variants:

- `?learn=vase` (or `panel`, `table`, `shelf`) starts a guided journey;
- `?verify` adds the Verify menu entry and the acceptance-check panel.

About the specimen:

- It is self-contained ES modules and WebGL2, with no dependencies.
- It writes no project data, and it resets on reload.
- Its renderer is a specimen renderer, not the product Stage, and it is not a material or lighting
  proposal.

## Central idea · quiet Stage, legible construction

An object in Biskiq is still a short recipe a person can read back:

1. Draw a shape on a sheet.
2. Make it volume: Push/Pull it, or Turn it about a centre line.
3. Shape it further: recess, join or cut through it, and round or chamfer its edges.
4. Compose parts: duplicate, link or repeat them.
5. Name the values that matter, and tie others to them with `=`.

The first proposal drew that recipe on the object all the time: a Reading dial, a Measures stick,
strings and rails. The revision keeps the recipe and quiets the Stage:

- **Selection shows an outline, and nothing else.** No dimensions, construction geometry or
  relationship strings appear just because something is selected.
- **Instruments appear for the gesture in hand.** A Push/Pull drag shows its arrow and live amount.
  A Turn shows its centre line, closure and live solid. A Repeat shows its count, spacing handle and
  members. They leave when the gesture ends.
- **Construction on demand.** Hold **C** to peek at construction: sheets, origins, dimensions and
  ties. View › Overlays keeps any of them on (Dimensions, Relationships, Construction, Grid). The
  peek is temporary and changes nothing.
- **Precision is contextual.** Type a number while drawing, pushing or dragging, and it becomes the
  exact value. Properties gives every value a field, and the Drawing View gives every anchor one.

Legible construction survives in three places that are always one step away: the **Recipe** (the
saved construction, step by step), **Values** (named values and their ties), and the **Drawing
View** (the drawing itself, editable).

### The principle

**Live by default. Intentional by invocation. Accepted at natural completion. Recoverable by
Undo.**

- **Live by default.** A gesture shows its result on the evaluated body while you make it. This
  includes drags in the Drawing View, which update the 3D object live.
- **Intentional by invocation.** Relationships come only from an act that names them: `=` in a
  field, Name…, Linked copy, Repeat, Make independent. Snapping places a value; it never creates a
  tie, a fit, a link or an alignment that outlives the gesture.
- **Accepted at natural completion.** The release or typed value that leaves the source valid is
  accepted as one change. There is no Accept or Apply button.
- **Recoverable by Undo.** Every accepted change is one Undo step. Confirmation is kept for acts that
  Undo cannot recover, and the specimen has none.

### Commitments

- **Held locally, never blocking.** A release that the evaluator would refuse is *held on its
  part*:
  - The part shows an amber dashed outline, a short card names the issue in words, and the accepted
    part stays as it was.
  - Everything else keeps working. Another part can be selected and edited, Save works, and a
    duplicate copies the accepted source.
  - Keep adjusting, use the card's suggested fix, or type a value, and the repairing change is
    accepted as one entry, labelled "(repaired)".
  - Undo or Discard drops the attempt.

  See [interaction](./interaction.md#held-attempts).
- **No silent distortion.**
  - Nothing invalid is clamped, merged, clipped or re-topologized to make it valid.
  - A new Turn silhouette that crosses its centre line is refused, and the drawing stays open to be
    corrected.
  - An edit that would make a part invalid is held.
- **Truthful reach.**
  - A tie, a linked group and a shared definition are each stated before you edit.
  - A refusal names the tie or owner that caused it. *This is an accepted owner decision.*
  - Driving a tied value from the Stage previews every part that moves with it.
- **Recipe, not history.** The Recipe is what the object is made of, and it is saved. History is
  what you did, for Undo, and it is not. Adjust chips revise only the most recent change.
- **One project, one history.** Studio and World share one Undo chronology. Save writes accepted
  source only.
- **Honest capability.** Every control does what it says, on real geometry. Whatever needs a
  production extension is labelled so in the [ledger](#capability-ledger). Future families live
  only in the [studies](./studies.html), and nothing is simulated.

## Recipe, History and Adjust last

| Layer | Where it lives | What it is |
| --- | --- | --- |
| Source | Inspector › Recipe | The saved construction, by part: Drawing, Push or Turn, Recess / Join / Cut through, Edges, Repeat, Finish. Each step opens the construction it names. |
| Evaluated | The Stage body | Derived from source on every change, and never stored. |
| Drawing | Drawing View | The drawing of the selected part, editable, sharing selection, source and Undo with the Stage. |
| Values | Inspector › Values | Named values first (they drive), then ties, each with Make independent. |
| History | Inspector › Recipe › History | Session chronology for Undo and Redo. Not saved, never edited. |
| Adjust last | Chips at the bottom left of the Stage | Interpretations of the most recent change: Join / Cut / New part after a Push/Pull; Solid / Vessel / Custom after a Turn; Round / Chamfer after an edge drag. Each one revises that change in place without adding a second entry. |

**No universal stack.** The Recipe is not a modifier stack, and this proposal does not assume that
any future family needs one. The [studies](./studies.html) test that against eight families.

## Workspace

| Region | Role |
| --- | --- |
| Header | Object · Edit · View · Learn menus. World · Studio workspace tabs, then the **scope path** (Garden room › Side table › Leg). Save state, including the held count. |
| Rail (left) | **Select** (V), **Draw** (D: Rectangle, Circle, Line/Outline), **Push/Pull** (P), **Turn** (T), **Edges** (E), **Measure** (M). Only working tools are shown, and future families never appear here. |
| Stage | The object on a quiet workshop mat. Frame, Top, Front and orthographic controls sit at the top right. View modes sit at the bottom left: 3D · Split · Drawing, plus Construction. |
| Sheet bar | Appears only while a drawing sheet is open. It names the sheet's directions (across, along), Move origin, Offset and New sheet, and Done. For Turn it shows Finish and Cancel. |
| Context bar | Floats above the selection: Drawing, Push/Pull, Copy ▾ (Duplicate, Linked copy, Make independent), Repeat, the finish swatch, and ✕. In World: Open in Studio, Duplicate, Linked copy. |
| Drawing View | Split beside the Stage, or maximised with a live 3D inset. Opened from the part's drawing thumbnail, the Recipe, the context bar or **G**. |
| Inspector (right) | **Parts** · **Recipe** · **Values** tabs, then **Properties** for the selection: drawing thumbnail, size, volume, position, copies and repeats, and finish. |
| Status | What the pointer will do next, snap, units, and Undo depth. |

## Learn and Verify

**Learn** is for creators. Each journey starts from an empty Studio and builds a real object with
the same operations as the Stage. The specimen ships no prebuilt shortcuts.

| Journey | Builds | Teaches |
| --- | --- | --- |
| **Vase** | A turned ceramic vase | Axis-first Turn, a silhouette with corners and curves, Vessel with a wall, editing the drawing in the Drawing View, a finish |
| **Decorative panel** | A routed panel | Rectangle with typed size, Push/Pull, a circle recess, a through cut that stays through, a repeated cut, a rounded rim, a finish |
| **Side table** | A table with four legs and a top | Linked copies of a leg, a top drawn on the legs as a New part, edge rounding, one change followed by every linked leg, finishes |
| **Parametric bookshelf** | Sides, shelves and a fitted repeat | Naming a value, `=` ties, a duplicate tied to a name, Repeat with Fit, and driving the whole object from Values |

Every step offers three ways forward:

- **Do it** yourself. The step completes when the model meets its condition, never on a timer.
- **Show me**. An animated cursor performs the step with the real operation, over ghost geometry
  and a highlight on the control.
- **Next**, which moves on once the step is met.

You can alternate freely between them, or choose **Watch all**.

**Verify** is for reviewers and engineers. It is separate from Learn: open it with `?verify`.
Each of its 30 checks starts from an empty workspace and drives the same actions:

- history granularity;
- the held-attempt lifecycle (selection, Save, duplication, Undo, repair);
- collinear admission;
- through intent;
- Join / Recess / Cut switching;
- resize (stretch) versus scale;
- repeat identities;
- snapping without ties;
- duplicates and linked copies;
- names and `=`;
- driven manipulation;
- the multi-name refusal;
- refusal wording;
- Turn refusal and repair;
- Vessel;
- Drawing View Undo;
- World duplicates;
- an end-to-end build of each Learn journey.

All 30 pass.

## Capability ledger

The specimen labels each capability with one of three classes.

| Class | Meaning |
| --- | --- |
| ● **works in this specimen** | Real geometry and real source in the specimen. Where production already has the semantics, Studio needs only an interface. |
| ◐ **needs a production extension** | The specimen implements it so the design can be judged, but production code would have to change a domain owner first. [Implementation](./implementation.md#what-exists-and-what-each-piece-needs) names the owner. |
| ○ **future study, not simulated** | Drawn in the [studies](./studies.html). No control in the specimen pretends to do it. |

| Capability | Specimen | Production today |
| --- | --- | --- |
| Draw rectangle, circle, outline on a locked sheet; typed sizes | ● | Landed draw session (plan and elevation sheets); a session-long sheet lock and Move origin / Offset are frontend |
| Push/Pull a drawn region into a part | ● | Landed `create-form` and extent revision |
| Drawing View: split, maximised with 3D inset, shared Undo | ● | Frontend over the landed profile session |
| Insert, delete and smooth anchors in the Drawing View | ● meridians · ◐ pushed outlines | `planRevolveMeridianRevision` admits insertion; `planSetFormProfile` fixes the outline's anchor count |
| Collinear anchors admitted with their identities | ◐ | geometry-core refuses `collinear` today |
| Through cut (a hole loop) that stays through as the part thickens | ● | Landed profile holes are through by construction |
| Curved (smooth) cut-through openings | ◐ | geometry-core refuses `curved-hole` today |
| Recess and Join (boss) on a pushed part | ◐ | No landed feature kind |
| Join / Cut / New part interpretations of one Push/Pull | ● Cut through and New part · ◐ Recess and Join | Cut through is a hole loop; New part is `create-form` |
| Repeat an opening or a recess inside one part | ◐ | No landed in-part pattern |
| Edge round and chamfer, top and bottom | ◐ | No landed edge treatment |
| Axis-first Turn, Solid | ● | Landed full-turn revolve with axis and seam |
| Turn as Vessel (wall and floor) and Custom profile | ◐ Vessel · ● Custom | Vessel needs a shell option; Custom is an authored closed meridian |
| Independent duplicate (part) | ● | Landed `duplicate-part` |
| Linked copy (parts sharing drawing, volume and finish) | ◐ | No landed linked-part group |
| Repeat with count, direction, spacing and Fit, with a spacing handle | ● count, spacing, direction · ◐ Fit | Landed linear repeats; Fit has no landed relation |
| Name a value; `=` with one name (`= Height − 18 mm`) | ● | Landed parameters and single-driver affine bindings |
| `=` naming two values | ○ refused in words | Needs production confirmation of multi-term bindings |
| Driven manipulation: drag or type a tied value, which solves through its one driver and previews every dependant | ● | Frontend over landed parameters |
| A tied size stretches the drawing, preserving regions such as holes and recesses | ◐ | The landed size port scales (effective scale = target ÷ base) |
| Held attempts local to a part | ● | Frontend session state over landed validation |
| World: Duplicate gives an independent object; Linked copy shares one definition | ◐ | Landed World duplicate keeps the definition shared; see [handoff](./handoff.md#t1-world) |
| Make independent (linked part) | ● | Frontend in the specimen; for World placements it needs a planner op |
| Sweep, loft, fitted parts, controlled surfaces, deform, solid combine, edge craft beyond rims, linked definitions | ○ | See the [studies](./studies.html) and the T5 programme |

## Departures

Each departure is from landed behaviour, from the first proposal, or from the Forest Atelier
foundation. Each one is deliberate and reversible before implementation.

1. **Quiet selection, instead of readings.** The Reading dial, its lifts and the Measures stick are
   retired. Their information lives in hold-C peek, View overlays, the Values tab, Properties and the
   Drawing View. *Why:* constant marks competed with the object, and choosing a reading was a mode
   that people had to manage.
2. **Accepted at natural completion, instead of Apply.** The landed profile and revolve sessions
   write on Apply. The Studio accepts each valid release as one entry, and holds the invalid ones
   locally.
3. **A session-long sheet.** The landed draw session resolves a plane per stroke. The Studio locks
   the sheet when drawing begins, and keeps it until Done or New sheet. Move origin and Offset
   reposition it explicitly without moving the authored geometry.
4. **Held attempts do not block.** The first proposal blocked selection, leaving and Save while an
   attempt was held. The revision keeps each attempt on its own part and lets work continue.
5. **Independent duplicates by default, in World too.** The landed World duplicate shares its
   definition. The Studio proposes that World's Duplicate makes an independent object, and that
   Linked copy is the explicit way to share. This needs T1's agreement.
6. **Stretch for tied sizes.** A tied width preserves the regions inside it (openings stay their
   size) rather than scaling them. *Why:* a bookshelf that widens should not widen its holes.
   Scale stays available as its own act (Shift while dragging a face arrow).

## Discoveries

Each of these came from building against real geometry. Each is filed with its owner in
[handoff](./handoff.md) or [implementation](./implementation.md).

- **Two collinear anchors can be legitimate.** A rectangle with an extra anchor on one edge, kept
  so that a later edit has somewhere to start, is a valid drawing. The specimen admits it, keeps
  every key, and never merges anchors. Production refuses `collinear` today.
- **Through intent must be a property of the loop, not a depth.** A cut that was pushed "through"
  is stored as an opening, so it stays through when the part thickens from 24 to 50 mm. A depth
  equal to the old thickness would have quietly become a recess.
- **A held Turn and a refused Turn differ.** Dragging an existing silhouette anchor across the
  centre line is a revision, so it is held and repairable. Finishing a new silhouette that crosses
  it is a creation that has no accepted state to fall back to, so it is refused and the draft stays
  open.
- **Sampled curves can produce false refusals.** Vessel walls derived from a smooth silhouette
  produced sub-millimetre segments, which the evaluator refused as `edge-too-short`. Derived samples
  must be thinned before validation. Authored anchors are never touched.
- **Driven manipulation needs exactly one driver.** Dragging a tied value is unambiguous only when
  one named value drives it. The specimen solves through that driver and refuses expressions that
  name two, rather than guessing.
- **A repeat's Fit is a relation, not a count.** "Four shelves fitted to the height" needs a fit
  length that can itself be tied (`= Height − 18 mm`). Landed repeats have spacing only.
- **The held card and the context bar compete for the same place.** On a narrow Stage (Split at
  1024 px) both must stack, and both must shrink to fit. Both now do.
- **A World linked copy needs a shared-use statement in Studio.** When Studio opens a definition
  shared by several placements, it says so ("Shared by 2 placements in the World") before any
  edit.

## Files

| File | Holds |
| --- | --- |
| [index.html](./index.html), [studio.css](./studio.css) | Specimen shell and styling |
| [studies.html](./studies.html), `studies.js` | Studies of future construction and their plate painter |
| `app.js` | Start-up and wiring |
| `stage.js` | Stage rendering, outlines, instruments, construction overlays and repeat handle |
| `tools.js` | Pointer and keyboard: Select, Draw, Push/Pull, Turn, Edges, Measure, type-in |
| `ui.js` | Menus, rail, sheet bar, context bar, held cards, Repeat HUD, inspector and Properties |
| `dview.js` | Drawing View |
| `learn.js` | Learn journeys: steps, ghosts, animated gestures, completion |
| `verify.js` | Verify: engineering acceptance checks |
| `actions.js` | The one path from any gesture, lesson or check to source |
| `model.js`, `geometry.js` | Source shapes, validation, evaluation and operations |
| `renderer.js`, `math.js`, `state.js` | Specimen renderer, maths, session state, history and held attempts |

The Studio glyphs are proposed for the shared [icon family](../icons/README.md) as Family 07.
