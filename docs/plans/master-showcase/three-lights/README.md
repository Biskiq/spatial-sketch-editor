# M0 · Three Lights

[House programme](../README.md) · [Nine returns](../roadmap.md) · [Transfers to House](#what-house-may-inherit) · [After G4](#one-session-after-g4)

![Concept view of the room](plates/room-view.svg)

**One room, three lights, and a world that remembers its illumination.** Three tall windows face south. Each feeds one thing a visitor can touch: a prism, a basin of water and a mirror. Architects call each part of a divided window a light.

M0 is a small public work that stands on its own and comes before House. It introduces Biskiq to people who build with Three.js, and to people who build with the help of AI. It also takes foundational light work out of House, so that House can be mostly architecture and storytelling.

| State on 28 December 2026 | |
|---|---|
| Concept and artistic direction | **Locked** by the owner |
| House roadmap | **Reconciled** with M0 on this page and in the pages it links |
| Engineering that depends on evidence | **Recorded as conditional** below |
| Agenda for the session after G4 | **Ready** |
| Implementation, assets, engine extraction, publication | **Not authorized.** Each needs the owner's word |

M0 is this programme's own label. The M2 to M5 in the [design handoff](../../../design-system/design-master/HANDOFF.md) are retired milestone names, and M1 to M4 in the [finish schedule](../materials.md#finish-schedule) are metals.

## The room

![Plan](plates/plan.svg)

- **Shell.** 7.8 × 5.4 × 3.6 m inside. South wall 0.35 m thick with three openings, 1.6 m wide, sill 0.3 m, head 3.0 m, 0.5 m between them. Door in the east wall.
- **Opening moment.** 8 October, 11:00 UTC, at House's [fictional orchard](../environment.md). The plates call this 1 PM, which is UTC+2. House's calendar uses a fixed +01:00 and would show 12:00. Store the instant, not the label.
- **Reach.** By the set-out geometry all three branches can catch sun between about 12:15 and 3 PM on the plates' clock.

![When each object can catch sun](plates/hours.svg)

| Prism | Water |
|---|---|
| ![Section through the prism](plates/section-prism.svg) | ![Section through the water](plates/section-water.svg) |
| A 45° bar of dense glass turns the sun almost level, so the spectrum lands on shaded plaster at eye level. | A flat surface returns about 4% of this sunlight. A ripple 1 mm high and 30 cm long would swing that patch by about 18 cm. |

Three separate branches won over one chain and over a single roof opening. A visitor can spoil one and still have two. The two others stay here as the record of that choice: [one line](plates/layout-one-line.svg), [three lights](plates/layout-three-lights.svg), [lantern](plates/layout-lantern.svg).

**How the plates were made.** [Four small scripts](geometry/plates.py) calculate the sun, the shadows and the rays. Glow, ripples, dust and the colours of the light diff are drawn. No plate came from the engine and none is evidence.

### Its place beside House

Three Lights is a separate small World. Nothing in it is part of the estate, and House starts from its own project.

They should still look like the work of one hand. The room uses House's orchard sun and House's [finish schedule](../materials.md#finish-schedule): lime plaster (L1), oak (W1), brass (M2), linen (T1), slate and one red, the madder (P2) of the sitting room.

It has to be beautiful with every overlay off, by proportion, material, making and light. Joints, edges, thickness and the way a panel meets its rail carry it. Every object is a simple native shape, and existing stock materials or plain colour controls come first. No imported model is required. If the room seems to need one, look at the composition first. Judge it by the [artistic table](../art-direction.md#artistic-qualification) House uses.

## Seven things to do

There is no toolbar. A slim white mark appears when an object is within reach.

| Touch | Motion and limit | What it shows |
|---|---|---|
| **Madder screen** | Slides and turns inside the dashed zone on the plan | Coloured light spreading from an ordinary painted object |
| **Mirror** | Slides along its bench, turns, tilts | Aimed light that can cross the room |
| **Prism** | Slides along its bench, rolls about its length | Bending and colour. Past the right angle the spectrum leaves |
| **Linen panel** | Slides along the windows, covers one at a time | A hard patch of sun turning soft |
| **Water** | Touch or draw a finger through it. It settles | Light written on a wall by a moving surface |
| **Hour** | A slim arc from morning to evening | The whole room answering at once |
| **Before** | Hold to see the light before the last change | The light diff |

Undo steps back. **Put it back** restores the opening arrangement and hour. The visitor walks freely. Objects cannot leave their zones, so any arrangement still reads as a room.

## Two diffs, never merged

| The room before | What the light did | Where paths were cast again |
|---|---|---|
| ![Before](plates/diff-before.svg) | ![Light diff](plates/diff-light.svg) | ![Paths](plates/diff-work.svg) |

A small spectrum may need every focused path again. A moved screen may change a whole wall and keep most of them. So the light and the work are shown apart.

### The light diff

**The quantity.** For a point on a surface, the difference in light arriving there:

`ΔE = E(after) − E(before)`

E is irradiance on the lit side of the surface, in scene-linear RGB and in the World's own declared unit. It is taken before the surface's reflectance, the viewing direction, exposure, white balance, highlight shoulder and display encoding. It is the sum of light straight from the sun, from the sky, returned by matte surfaces, and focused by the mirror, glass or water together with its return. Each part counts once.

It is never one picture subtracted from another. Repainting a wall changes the picture of that wall. It changes ΔE only where other surfaces receive the difference.

- **Shown on clay.** The room turns to plain clay. Gold is a gain, blue a loss, by the luminance of ΔE. Keep the three channels, because a colour change at equal luminance would read as no change. The prism is the case to test.
- **Fixed scale.** One scale for the whole visit, set from a neutral card in the opening arrangement. Never rescaled for each edit. Changing exposure or moving the camera must leave every value of ΔE as it was.
- **No reading** on the mirror, clear glass and water, where arriving light on a matte surface is the wrong question. Leave them neutral.
- **Unresolved is not zero.** Where the difference is smaller than the two solves can tell apart, show no change and say so in the key.
- **Settled against settled.** Both sides are finished solves of the same kind and quality. A live preview is never one side. Early live pictures came out [5 to 10% dark](https://github.com/Biskiq/spatial-sketch-editor/blob/f748780034e839a741217e44628f39ffe455a63e/docs/plans/t2-light-and-form/g4-ledger.md#open-items), which would paint a loss that never happened.

**The same place on the same surface.** Compare by object, surface, side and position on that surface, not by position in the room or in the picture.

| Case | Rule |
|---|---|
| A wall or floor that stayed | The same point, even if the solver sampled it on another grid. Evaluate both solves at common points when the grids differ |
| An object that moved | Its own surface against itself. The screen's face can lose light by moving |
| Where the object stood | No surface is there now, so no value. Draw an outline |
| Covered or uncovered area, such as under a foot | No value on the covered side. Mark it as covered, not as a loss |
| Water after a touch | Compare the walls. The water surface itself has no reading |

**Who owns "before".** The visit does, as one held state. It is the previous arrangement and hour together with its settled light, reserved for as long as it is held. It ends on a new hold, on Put it back, on leaving and on loss of the graphics device. It is never saved, never written to the project and never a list. If there is no room in memory, the hold is refused in one line and Undo remains.

**What the code has today**, read at [f7487800](https://github.com/Biskiq/spatial-sketch-editor/tree/f748780034e839a741217e44628f39ffe455a63e) and not run. G4 is open, so every row is a lead to check again and none is acceptance.

| Question | Interim observation | To settle with G4 |
|---|---|---|
| Is there such a quantity? | [An illumination interface](https://github.com/Biskiq/spatial-sketch-editor/blob/f748780034e839a741217e44628f39ffe455a63e/apps/editor/src/lib/render/illumination/field.ts) already defines irradiance by part for drawn styles. [Its source](https://github.com/Biskiq/spatial-sketch-editor/blob/f748780034e839a741217e44628f39ffe455a63e/apps/editor/src/lib/render/illumination/display-field.ts) fills sky, direct and matte return. It leaves focused light empty | Can focused light and its return join it once each? Without them the prism, mirror and water have no diff |
| Is it the full direct light? | The complete direct part is computed only when components are asked for. The ordinary bank stores a correction to the drawn light | Cost of asking for components in this room |
| Does live light have it? | Live focused light reaches the view as [a picture for that view](https://github.com/Biskiq/spatial-sketch-editor/blob/f748780034e839a741217e44628f39ffe455a63e/apps/editor/src/lib/render/live-light/stage.ts) | Keep the diff to settled light |
| Do places correspond? | Moved surfaces keep the charts they were solved with while live. A new solve may sample them again | A common set of points for both sides |
| Can Undo's store be "before"? | [Two earlier solves](https://github.com/Biskiq/spatial-sketch-editor/blob/f748780034e839a741217e44628f39ffe455a63e/apps/editor/src/lib/render/diffuse/kept-solves.ts) are kept as a cache that may be dropped at any time | Reserve a kept solve, or copy only the values the clay view needs. Take the smaller |

### The receipt

After the room settles, a short receipt says what the engine did. Any touch dismisses it.

| Line | Rule |
|---|---|
| **You did** | The action, in words |
| **Light** | How much of the room's surface changed by more than the solves can tell apart |
| **Paths** | Kept and cast again, by kind, each in its own unit. Never added together |
| **Other work** | Exchange between surfaces, reconstruction, gathering and display. Each marked reused, partly redone or redone |
| **Time** | From the action to the first useful picture and to the settled one, on this machine |

**Kept paths are not saved time.** The receipt never turns one into the other and never prints a percentage beside a time. In the interim ledger a moved bench kept about 96% of its photon launches, and single runs finished in 13.54 s with reuse against 19.01 s without. That is 29% less time, not 96%. These are [steering runs under review](https://github.com/Biskiq/spatial-sketch-editor/blob/f748780034e839a741217e44628f39ffe455a63e/docs/plans/t2-light-and-form/g4-ledger.md#current-handoff), used here only to show why the lines stay apart.

A saving can be claimed only on the evidence page, from repeated pairs of the same edit with and without reuse, at the same error. Work the engine did not record is printed as not recorded.

![Expected spread of the actions](plates/change-and-work.svg)

**This room is a hard case for reuse.** The interim code casts every photon path again when a glass or mirror object moves, and again for the sun and sky when the hour changes. Judging by what its [reuse key](https://github.com/Biskiq/spatial-sketch-editor/blob/f748780034e839a741217e44628f39ffe455a63e/apps/editor/src/lib/render/gpu-photons/kept-paths.ts) holds, moving the linen would do the same. The room has no lamp, so the madder screen may be the only touch that keeps most of its photon paths. Ordinary light between surfaces is kept more often. If this still holds after G4, the receipt says so.

"A diff for light" remains the thesis. It promises that a visitor can see what changed. It does not promise that little was redone. The final wording waits for evidence.

## Scope

| Needed to launch | Can slip | Cut |
|---|---|---|
| The room, walking and the hour. Screen, mirror and prism with live light. Before, the light diff and the receipt. A flat sheet at the window. Visible dust in the window beams. Still water with its reflection. The link, the film and the evidence page | Moving ripples. Dust in the mirror's beam. Dragging the light patch itself. Light prepared before arrival. Path blocks in the receipt | A glass sphere, a lamp, a folded curtain, a list of saved arrangements, dust behind the prism |

No new capability without a use in this room. No cloth, fluid, weather, authoring or publishing system.

### A fallback is not a foundation

A fallback lets the room open. It establishes nothing for House.

| Intended | What it would qualify | Fallback that may launch | What the fallback leaves open |
|---|---|---|---|
| Taut linen carrying light by its own measured transmission | One flat, thin cloth, front and back | Frosted glass | **All fabric transmission.** H4 keeps towel, bed linen and folded hem. H5 keeps drying paper. H6 and H7 keep leaves |
| Small ripples whose reflected light moves | Bounded moving water optics in one shallow basin | Still water | **All dynamic water optics.** H6 keeps the pond's moving surface and ring. H7 keeps wind, rain and any moving underwater light |
| Dust seen in the window beams, drawn separately from the solved light, with its error stated | The look of a beam, blocked correctly by the shutter edge and objects | A faint shaft without motes | **Coupled participating media**, in either case. The dust neither dims nor returns light. H5 keeps the shutter shaft in the air of the room. H7 keeps haze, mist and rain |
| A lit room on arrival | One prepared state handed over to live light | The opening still, or a plain wait, while the room solves | Nothing in H9 changes. Prepared light never blocks the launch and justifies no new format, service or cache |

Still water has a condition of its own. The engine admits only [closed optical solids that do not touch](https://github.com/Biskiq/spatial-sketch-editor/blob/f748780034e839a741217e44628f39ffe455a63e/apps/editor/src/lib/render/optics/solid-admission.ts) another optical solid, and House's notes already ask for a [basin with one shared boundary](../dynamics.md#the-water-table). Check early that water resting in slate is admitted.

## What House may inherit

**Every row is conditional.** A return may drop its own first proof only when this column reads *qualified* and links accepted evidence for the scope named. Until then the return keeps its whole obligation, and a fallback changes nothing. H1 to H9 stay complete without M0.

| Foundation | Used in M0 by | What a qualified M0 would prove | What House could inherit | What stays with House | M0 result |
|---|---|---|---|---|---|
| **Sun and hour** | The hour arc | One day of direct, sky and returned light in one room | H1 morning light, H2 afternoon, H3 borrowed light, H7 scrubbing the day | H1 aperture search and the sun really blocked by the wall. H7 seasons, cloud and practical lamps | Open |
| **Moving solid** | Madder screen | Returned colour follows an opaque object | H1 and H2 furniture and colour trials | A whole furnished floor, many lamps, creator edits. **Load** and **Light** at H8 | Open |
| **Mirror and flat dispersing glass** | Mirror, prism | Focused light follows an edit and settles to the reference | H2 the behaviour of light after an edit. H4 and H6 flat reflections | **H2 the glass weight itself.** A prism has flat faces and says nothing about curved focusing. H2 lacquer and coats, H6 many panes | Open |
| **Flat thin sheet** | Linen panel | Hard light turned soft by one flat cloth | H4 towel, H5 paper seen from behind | Folds, overlap, hems, weave up close, wet cloth, leaves with veins | Open |
| **Bounded water** | Basin | Reflection from a surface with a few small waves | H6 first optics for still water and ring | Depth, silt, banks, plants, wind, rain, impact timing, sound, overflow. **Pond** stays open at H6 and H7 | Open |
| **Visible beam** | Window beams | A beam shaped by real blockers, with a stated error | H5 the look of the shaft | Light lost and scattered in the air. **Air** stays open at H4 to H7 | Open |
| **Walking and bounded handling** | Every touch | Strangers move and handle authored things without breaking the room | H5 lever, H8 free exploration | Swept collision, stops, sound, captions, Guides. **Move** stays open at H2 to H7 | Open |
| **Hold and compare** | Before | One earlier light state held and shown on surfaces | H2 and H5 lamp and layer comparisons, as an aid | Artistic judgment, and the [paired tests](../rendering.md#paired-controls-in-motion) with their references | Open |
| **Public visitor page** | The link | One fixed World opens without an account | H9 lessons about loading and first picture | The independent reader, editions, rights, recovery and rollback. **Edition** stays open at H9 | Open |

**What cannot move.** Ten [construction rows](../adoption.md#construction-register) serve the maker of a house: Load, Fit, Face, Seat, Batch, Section, Skin, Climb, Grade and Grove. This room gives them no use, so they stay. Listen stays because M0 is silent. The rest stay for the reasons in the table: curved glass, folded and living materials, air that takes part in the light, weather, a loaded estate, and a visit that survives without the editor.

M0 can shorten the light work in H1, H2, H5 and H6. It cannot remove any return, and it does not touch most of the maker's work.

## Decisions

### Settled

- Audience: the Three.js community first, people building with AI second.
- Three separate branches, the room above, its materials and seven touches.
- A light diff on clay and a receipt, never merged.
- One launch: one room, one link, one straight recording, one evidence page, readable source and one question to the community.
- M0 comes before House proper. House keeps its own project and its own proofs until M0's are accepted.

### Conditional

| Decision | Preferred | If it fails |
|---|---|---|
| Light diff | Clay room with gold and blue | Before and after in the ordinary view, with no claim about amounts |
| Before | One held settled state | Undo alone |
| Player | A fixed route in the existing app on the visitor player | A separate page in the same app. No engine package |
| Walking | A free-move controller owned by Camera. The visitor page shows [Walk as not built yet](../../../../apps/editor/src/lib/visitor/VisitorExploration.svelte) | Today's look-around with a few standing places |
| Arrival | Prepared light, then live | A still or a plain wait |
| Water | Ripples from a few simple waves | Still water |
| Linen | Flat cloth with measured transmission | Frosted glass, described as glass |
| Dust | Drawn over solved light, error stated | A faint shaft |
| Slow settling | The receipt appears when it is true | Leave it on request, if waiting spoils the room |

### Waiting for qualified G4

Frame rate and settling targets. How much is kept, by kind of edit. Whether Undo returns the same light. Whether mirror and prism stay smooth in the hand. What moving the camera costs. Accuracy of the first and the settled picture. Memory on the 16 GB reference Mac. Any comparison with other engines. The sentences "only redoes what changed", "looking is free" and "Undo is exact".

### Open dependencies

| Needed | From | Holds up |
|---|---|---|
| G4 closed, with its live light stage and integrated audit. On 28 December [the first was not begun and the second not authorized](https://github.com/Biskiq/spatial-sketch-editor/blob/f748780034e839a741217e44628f39ffe455a63e/docs/plans/t2-light-and-form/g4-ledger.md#open-items) | G4's owner | Everything that is live |
| A licence for the repository. It is public and has no licence file, so others may read it and not reuse it | The owner | The promise of source people can learn from and adapt |
| Permission to redistribute each material map in a public page | The [source drawer](../samples.md) and its records | Launch |
| The owner's word to publish. `/p` stays inactive and [T4](../../t4-release/README.md) keeps its reader | The owner | Launch |
| Whether H1's shell and load work may begin while M0 finishes. Default: House waits for M0's launch or its closure | The owner | The start of House |

## One session after G4

It checks this design against the finished engine. It does not reopen the programme. Pin the accepted revision first.

1. **Evidence.** Read what G4 accepted. Mark each touch supported, supported with limits, or missing. Ask the same of water resting in slate.
2. **Light diff.** Confirm the quantity, with focused light in it, at common points on both sides. Choose who reserves "before" and its cost in memory.
3. **Receipt.** List what the engine really records for each stage. Drop any line it cannot fill honestly.
4. **Mirror, prism and linen.** Are they smooth in the hand, and what is kept or cast again? How long until the room settles?
5. **Changing shape and air.** Today a surface that changes shape, a changed glass recipe or changed air [ends live light](https://github.com/Biskiq/spatial-sketch-editor/blob/f748780034e839a741217e44628f39ffe455a63e/apps/editor/src/lib/render/live-light/surfaces.ts). Decide whether ripples are worth lifting that. Name the acceptable error for dust.
6. **Prepared to live.** Can a saved lit room accept an edit without solving again? If not, take the plain wait and move on.
7. **Words and targets.** Rewrite the public claims to match what was proved. Set targets from evidence. Where there is none, take them from the first playable room: screen, mirror, prism and hour in plain materials.

It returns a list of gaps, the fallbacks accepted, the transfer table brought up to date and one request for authorization. Anything not on that list is outside M0.

## Done

- With all overlays off, the owner accepts the room as a place worth visiting.
- A stranger opens the link on the reference Mac, walks, uses all seven touches within their limits and puts the room back. A visitor without WebGPU gets the film and one line saying why.
- The light diff passes its own traps. Exposure and camera leave it unchanged. An edit that is undone returns to no resolved change. The moved screen, the covered floor and the prism's colour read as the rules say. A sample agrees with an independent reference under House's [measurement rules](../qualification.md#measurement).
- The receipt matches the engine's own record, expensive cases included.
- The film is a straight capture. The evidence page gives the method, the limits and the way to repeat it, credits stock Three.js for drawing the room, and names each library.
- "How this room is built" follows the prism from its record in the scene, to its limits, to the light that answers, with the real files. It promises no kit.
- Every row of the transfer table reads qualified, fallback or not delivered, with a link.

**How it ends.** When everything needed to launch passes, anything in "can slip" that is not ready takes its fallback and its obligation stays in House. The owner launches or closes M0. If it is closed early, House proceeds with every obligation it has today.
