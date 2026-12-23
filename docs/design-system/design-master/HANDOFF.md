# Design handoff · what to build, what is settled, what is missing

[Sheet map](./README.md) · [Master sheet](./sheets/master/index.html) · [Programme](../../plans/master-showcase/README.md) · [Milestones](../../plans/master-showcase/roadmap.md) · [Execution](../../plans/master-showcase/execution.md) · [T5 plan](../../plans/t5-expressive-geometry/umbrella-plan.md)

**For the technical planner.** Use this to turn the design into milestone deliverables, find the gaps, see what is locked and set the order. It assumes no earlier conversation. It authorizes no implementation and changes no programme text: the owner asked for the handoff on 22 December 2026, and sequencing is yours.

**Read at.** Production at main `ea045dbc5`, programme at `8bcf01f45`, both on 22 December 2026. Code was read, not run. Re-check a row before you dispatch it.

> **Decided after the sheets were drawn.** On 22 December the owner chose **champagne, `#f2dcae`, and `#94753a` on Paper**, as the default colour for picked things. The owner asked for the sheets to stay as they are, so they still show honey and call the colour open. Read honey as champagne everywhere.

## How to read a row

| Status | Meaning |
| --- | --- |
| **Locked** | The owner said this, in words that name it. Build from it. |
| **Accepted** | The owner approved the sheet it sits on ("everything else in the brainstorm sheet, i like the idea") without naming this item. Safe to plan. Show it working before you polish it. |
| **Proposed** | The design side's answer. The owner has not reacted to it. |
| **Open** | Needs the owner. See [questions](#questions-for-the-owner). |
| **Later** | A place is kept. There is no design yet, on purpose. |

**Kind** follows the first planning rule in the [documentation router](../../README.md#planning-non-trivial-work), and it stands in for a size. **Wire**: the capability exists and lacks its interface. **Extend**: an existing planner, evaluator or format has to grow. **New**: no semantics exist yet. No estimates are given, because nothing here was prototyped in the production code.

IDs are this page's own and never mean a programme milestone (M1 to M11), stage or track. Tracks are the repository's own: **T1** World and shared Stage, **T2** surface and light, **T3** Experience, **T4** release, **T5** Studio geometry. Where no document names an owner, the row says so.

## The rules everything inherits

These cost little alone and shape every other row. Hold each new tool to them.

| ID | Rule | Status and source |
| --- | --- | --- |
| R1 | **World lays out, Studio shapes.** Walls, roofs, stairs and placing in World. The form of one object in Studio. | **Locked.** "think of world as more architectural layout … each object like revolve outlines can be done in studio" |
| R2 | **Predictable by default.** Contained drags that stay in good shapes, typed values that go where they are told. | **Locked.** "i would rather a predictable tiny glade style level of control as default" |
| R3 | **No scolding, no blocking on taste.** Only what cannot exist is held and explained. | **Locked** as a principle: "good default, but explicit control does not need hand holding". Where "cannot exist" starts is [Q6](#questions-for-the-owner). |
| R4 | **Handles only with a tool on and something picked.** `G` `R` `S` act at once with no handles. | **Locked.** "only when we select the size and scale then select the object. short cut keys only invoke scale and move directly" |
| R5 | **Axis colours only while a line or plane is locked,** and on the Move and Scale handles. Y is up. | **Locked.** "with axis lock showing the lines or plane lock", "y up is fine" |
| R6 | **Slim white marks, no large icons on the Stage.** | **Locked.** "follow the same white elegant icon tiny glade style … no need to slap big icon everywhere" |
| R7 | **One colour means picked:** champagne, `#f2dcae`, and `#94753a` on Paper. | **Locked.** "champaign looks good, let's go with that option as the default". A second edge colour was set aside earlier as a "risk of over designing with both color ?". |
| R8 | **Nothing plays when a dragged object lands.** | **Locked.** The expanding ring is "uneceesary". |
| R9 | **One guest on the right side.** Light & Sky, Surface and Paint take turns there. Libraries sit along the bottom. | **Accepted** |
| R10 | **Shared keys keep one meaning** across World, Studio, Experience and Plan. | **Accepted.** The `H` and `W` change is [Q9](#questions-for-the-owner). |
| R11 | **The 13-inch MacBook Air is the only screen to design the editor for.** | **Locked.** "do not even try to optimize for phone … just focus on the machine reference laptop" |
| R12 | **Skills should transfer to Blender,** in keys and in words. | **Locked** as a guiding principle |

## Deliverables

### Colour and marks · shared Stage (T1), no single owner named

Sheets: [colours](./sheets/colors/index.html) · [Moving things](./sheets/master/moving.html)

| ID | Deliverable | Status | Today | Build | Needs | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| CO1 | **A reference system** that carries several themes, which people can edit and customize | **Locked** that it comes, **Later** as a design: "ideally we design a reference system later so multiple theme is supported and editable/customizable" | [spatial-paint.ts](../../../apps/editor/src/lib/design/spatial-paint.ts) names twelve roles and the 3D view reads them. [presentation-tokens.css](../../../apps/editor/src/lib/design/presentation-tokens.css) repeats them by hand. Comments in both name a parity test that no longer exists: commit `05d87c75e` removed it. Values are also typed in at [paper-marks.ts](../../../apps/editor/src/lib/authoring/stage/paper-marks.ts) and other files listed on the sheet. | Design first. See [GAP10](#gaps). The roles on the [colour sheet](./sheets/colors/index.html#roles) are the starting list. | Q2 | Changing one value changes 3D, Plan and panels together. A second theme needs no code change. |
| CO2 | **The picked colour is champagne** | **Locked** as the default: `#f2dcae` in 3D and Living, `#94753a` on Paper. On the sheet it is "Champagne, lighter". **Not** Atelier's champagne `#e6c78d`, which is darker. | Gold `#d4ad45` with a dark edge | **Wire.** One named value per drawing look, read by every mark and by Plan. It doesn't wait for CO1. | None. How it shows on pale surfaces is [GAP11](#gaps). | No picked mark has its own typed-in colour. The owner has seen it on oak, brick, cream plaster, grass, terracotta and Paper in the real editor. |
| CO3 | **Selection outline:** one thin line, softer while moving, no second accent | **Locked.** "keeping the thin white outline but making it more subdued" while dragging. Its white was later questioned, see CO2. | [StageSelectionLayer.svelte](../../../apps/editor/src/lib/authoring/stage/shell/StageSelectionLayer.svelte) draws a gold contour | **Extend.** Exact widths and opacities are on [Moving things](./sheets/master/moving.html). | CO2 | Overlapping objects and an assembly stay readable while one moves. |
| CO4 | **White marks with a dark edge that never softens** | **Accepted** | Marks vary by adapter in [StageOverlay.svelte](../../../apps/editor/src/lib/authoring/stage/shell/StageOverlay.svelte) | **Extend.** One mark component for arrows, dots, rings and numbers. | CO2 | Each mark is legible on cream plaster and on dark timber. |

### Moving, turning and sizing · T1

Sheets: [Moving things](./sheets/master/moving.html) · detail in [Forest Atelier interaction](../interaction.md)

| ID | Deliverable | Status | Today | Build | Needs | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| MV1 | **`G` `R` `S`** with `X` `Y` `Z`, `Shift` for a plane, typed values, Enter and Esc | **Locked** | [stage-input.ts](../../../apps/editor/src/lib/authoring/stage/stage-input.ts) maps none of these. `P B M E L V 2 3 F` are taken. | **Extend.** One modal controller over existing planners. | CO4 | `G X 1.5 Enter` moves exactly 1.5 m, one Undo step, no handles shown. |
| MV2 | **Move, Rotate, Scale tools** with their own handles | **Locked** (R4) | Marks show on selection: [object-marks.ts](../../../apps/editor/src/lib/authoring/adapters/scene/object-marks.ts) | **Extend** | MV1 | Picking alone shows no handle. A tool alone shows none either. |
| MV3 | **Dotted start position and one distance number** while moving | **Accepted** | Partial numbers on marks | **Extend** | CO4 | Both vanish on release. No landing effect. |
| MV4 | **Free placement:** through walls, overlapping, stacked on objects | **Locked.** "moving an object to the wall : no need to block it"; refusing to stack two rocks was the counterexample. | Refused when something hides the floor under the pointer: [pointer-support.ts](../../../apps/editor/src/lib/authoring/adapters/scene/pointer-support.ts). Objects are not support, per the [Scene contract](../../reference/scene.md). | **Extend**, and a **contract change** for stacking | Q6 | A table passes through a wall to the outside. One rock rests on another. |
| MV5 | **Snap key and empty-drag** follow Studio: `Ctrl` flips snap, a drag on empty space selects by box | **Proposed.** From the audit. | `Alt` suspends a fixed 0.5 m snap: [StageDraftingControl.svelte](../../../apps/editor/src/lib/authoring/stage/shell/StageDraftingControl.svelte). An empty drag pans. | **Extend** | MV1 | The same hand movement does the same thing in World and Studio. |

### Shell, panels and icons · T1 shell

Sheets: [master](./sheets/master/index.html) · [brainstorm, parts 1 to 3](./sheets/brainstorm/index.html) · [icons](./sheets/master/icons.html) · detail in [panels](../panels.md), [commands](../commands.md), [icon source](../icons/README.md)

| ID | Deliverable | Status | Today | Build | Needs | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| SH1 | **Three workspaces in one shell:** World, Studio, Experience | **Locked** in intent. The owner calls Atelier's Studio "an approved design" and wants "one coherent app". | Two lenses in [EditorHeadLens.svelte](../../../apps/editor/src/lib/authoring/stage/shell/EditorHeadLens.svelte). Studio is a scope over World: [studio-model.ts](../../../apps/editor/src/lib/authoring/studio/studio-model.ts). | **Extend.** A posture and a tab, not a new document or renderer. | Q3 | `Tab` enters and leaves Studio on the same object, camera, history and Save. |
| SH2 | **Panels resize by their edges and hide completely** | **Locked.** "able to completely hide, like blender … resize, drag to resize the window" | Fixed panels | **New** interface state, no document change | None | `N` hides the right side, `Shift N` leaves only the picture, and the Window menu restores it. |
| SH3 | **A list that stays short:** by place, by kind, repeats folded | **Locked** need ("one ever expanding list"), **Accepted** answer | [world-index-model.ts](../../../apps/editor/src/lib/authoring/stage/shell/world-index-model.ts) groups by Level and filters by kind. It cannot fold a Level or repeats. | **Extend** | None | A project with 490 objects opens as a list that fits one screen. |
| SH4 | **The accepted 70 icons**, one meaning each | **Locked.** "our earlier accepted icon set" | A separate set: [shell-icons.ts](../../../apps/editor/src/lib/authoring/stage/shell/shell-icons.ts) | **Wire.** The thirteen the master draws for gaps are **Proposed**. | None | No icon has two meanings between workspaces. |
| SH5 | **World keeps its density** | **Locked.** "no need to be calmer this is good enough" | n/a | Nothing. Don't commission a calmer version. | None | n/a |
| SH6 | **One owner for the strip above the Stage** | **Later.** Five designs claim it. | [StageDraftingControl.svelte](../../../apps/editor/src/lib/authoring/stage/shell/StageDraftingControl.svelte) already wraps at narrow widths | Design first. See [GAP1](#gaps). | None | One sheet lists every control there and which leave. |

### Looking inside, storeys and Plan · T1

Sheets: [master](./sheets/master/index.html) · [brainstorm, part 3](./sheets/brainstorm/index.html) · [Experience and Plan](./sheets/experience/index.html) · [rules and values](./sheets/experience/NOTES.md)

| ID | Deliverable | Status | Today | Build | Needs | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| LK1 | **Hide a whole wall on purpose,** with its art, and bring it back | **Locked** direction: "prefer exploring full-wall hiding over the current half-wall cutaway", "an intentional invocation". The triggers (`H`, right click, the list's eye) and the dotted line that returns it are **Accepted**. | Automatic near-wall cut with a stub, on by default: [near-wall-cutaway.svelte.ts](../../../apps/editor/src/lib/authoring/stage/cutaway/near-wall-cutaway.svelte.ts) | **Extend.** A session set of hidden ids for drawing and picking. Never affects light, photographs or visitors. | Q5 | Hide a wall from outside, work inside, restore it in one act. Saved source is unchanged. |
| LK2 | **Show everything:** one way back for all temporary views | **Proposed.** From the audit. | Put back, Done, 3D, Exit and others, ordered by [escape-ladder.ts](../../../apps/editor/src/lib/authoring/workspace/escape-ladder.ts) | **Extend** | LK1 | Any mix of hidden walls, lifted roofs and slices clears with one command. |
| LK3 | **The sliding storey instrument stays,** with "Lift off above" in words | **Locked** to keep the slider. The words are **Accepted**, after the eye icon was "not sure what [it] is for". | [StageHeightSheet.svelte](../../../apps/editor/src/lib/authoring/stage/shell/StageHeightSheet.svelte), and Lift in [StageModePills.svelte](../../../apps/editor/src/lib/authoring/stage/shell/StageModePills.svelte) | **Wire** | None | Changing storey carries "Lift off above" with it. |
| LK4 | **Plan is a view switch** in World and Experience, keys `2` and `3` | **Locked** to include ("yes add both"), **Accepted** in form | Ships as a reading of the same World | **Wire** into the new shell. Outside Studio only: `1` `2` `3` mean points, edges and faces there. | SH1 | A picked table stays picked through the switch. No Undo entry. |
| LK5 | **Plan's drawing:** solid cut walls, quieter black lines, no white on Paper | **Locked.** "prefer the earlier drawing wall language with just quieter black lines", "white on paper does not look good" | Living and Paper ship: [paper-plan.ts](../../../apps/editor/src/lib/authoring/stage/paper-plan.ts) | **Extend.** Line weights are in the [notes](./sheets/experience/NOTES.md#plan). Living first, Paper second is **Proposed**. | CO2 | Walls lead, furniture is thin, floor edges are faint. |

### Roofs, openings and stairs · T1

Sheets: [brainstorm, parts 4 to 6](./sheets/brainstorm/index.html) · [an earlier drawn roof outline](./sheets/roof-outline/index.html#roofs). Linked detail: the owner chose to keep openings out of the master.

| ID | Deliverable | Status | Today | Build | Needs | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| AR1 | **The contained roof:** pull a slope, ridge, ridge end or eave with a slim arrow | **Locked** direction: "control the fullness of the roof, roundess, all contained in a sandbox". The arrow is locked by R6. | Flat, Shed and Gable with stage handles: [region-gesture-session.ts](../../../apps/editor/src/lib/authoring/adapters/layout/region-gesture-session.ts), and a Card of numbers: [LayoutRegionCard.svelte](../../../apps/editor/src/lib/authoring/adapters/layout/LayoutRegionCard.svelte) | **Wire** the arrows on today's three forms first. **New** for fullness, roundness, drawn outlines, dormers and wings: today's Region form cannot hold them. | CO4 | No drag makes nonsense. A typed value passes straight through. |
| AR2 | **Overlapping roofs are allowed** | **Proposed.** Follows R3. | Refused in volume: [region-validation.ts](../../../packages/layout-core/src/room/region-validation.ts) | **Contract change** in Layout | Q6 | Two roofs can cross, or the editor says why this one case cannot exist. |
| AR3 | **Pick, slide and size an opening** as its own thing | **Accepted** | Ships: [opening-gesture-session.ts](../../../apps/editor/src/lib/authoring/adapters/layout/opening-gesture-session.ts) | **Wire** into the new marks | CO4 | The opening lights up, not the wall. |
| AR4 | **Opening shapes:** square, arched, pointed, then round | **Accepted** | Rectangular, rounded and pointed: [opening-planners.ts](../../../apps/editor/src/lib/authoring/adapters/layout/opening-planners.ts) | **Extend** for round and for an arch-height handle | AR3 | One bend handle covers arch and round. |
| AR5 | **Frames, bars, sill and colour** in the first version | **Accepted.** Agreed with the sheet as a whole, on which it was a direct question. | Nowhere. T5 [avoids a window kit](../../plans/t5-expressive-geometry/umbrella-plan.md#single-level-chopin-exit) on purpose. | **New.** Even bars by number first, then splitting one pane. | AR4, and T5's scope reopened | Resizing the hole keeps the frame fitted. Copies share a look and keep their own size. |
| AR6 | **Openings on wing walls, dormer fronts and gable ends** | **Locked** need ("opening cannot be drawn on the part of roof like the wings or dormer"), **Accepted** answer | Wings and dormers don't exist. Openings must fit under the lowest wall top, per the [Layout contract](../../reference/layout.md). | **Extend.** Their walls become real walls. A gable measures against the slope. | AR1 | A window climbs into a gable and never pokes out. |
| AR7 | **Skylights on straight slopes** | **Accepted** as a second step | Refused with "Skylights through sloped roofs come later": [shared.ts](../../../packages/layout-core/src/room/void/shared.ts) | **New** | AR6 | One click turns a skylight into a dormer and back. |
| AR8 | **Your own opening outline** | **Accepted** as a second step | Nowhere | **New** | AR5 | Holes, frames and glass follow any closed outline. |
| AR9 | **Stairs with no taste warnings** | **Locked** rule ("this shouldn't be enforced at all"), **Later** as a design | A placeholder: [registry.ts](../../../apps/editor/src/lib/authoring/world-toolbar/registry.ts). The programme specifies a [dogleg](../../plans/master-showcase/construction.md#stair-and-bridge). | Design the new shell's version first. See [GAP4](#gaps). | Q6 | A steep stair is built without comment. |

### Studio · T5

Sheets: [brainstorm, parts 8a to 8d](./sheets/brainstorm/index.html). Atelier's [Studio](../studio/README.md) owns the detail of each tool, and the [tool map](./sheets/brainstorm/REFERENCES.md) says where to look.

| ID | Deliverable | Status | Today | Build | Needs | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| ST1 | **Points, edges and faces,** with every act kept as a step you can reopen | **Accepted** for the first version. Goal **Locked**: "direct mesh edit + parametric cad is the goal". Free single corners wait. | Outline and turned-profile editing. Extrude and revolve are the only families in [geometry-core](../../../packages/geometry-core/src/index.ts). | **New.** T5 lists direct edits under [later depth](../../plans/t5-expressive-geometry/umbrella-plan.md#later-depth-with-bounded-next-decisions). | SH1, T5 reordered | Change a leg's thickness after rounding it, and the rounding keeps its size. |
| ST2 | **Draw, Push/Pull, Turn, Inset, Shell** | **Accepted** by way of Atelier's Studio | Draw, height and Turn exist. No Inset or Shell. | **Extend**, then **New** for the ordered steps described in [Studio implementation](../studio/implementation.md) | ST1 | Push says whether it adds, recesses or cuts through as you drag. |
| ST3 | **Bevel,** round or chamfer, top and bottom amounts | **Accepted** | None | **New** | ST1 | As Atelier's specification |
| ST4 | **How much a bevel curves** | **Locked** want ("how sharp, howw muchcurve"), **Later** design | None | Design first. See [GAP5](#gaps). | ST3 | n/a |
| ST5 | **Two ways to make a hole:** draw and push every day, Boolean to combine two parts | **Proposed.** The owner asked whether both stay. | Holes in a drawn outline ship. No Boolean. | **New** | ST1, Q7 | Only the named part changes. |
| ST6 | **Boolean shows four live results** and names its target | **Accepted** | None. T5 keeps general booleans out of the Study cut. | **New** | ST5 | Parts the tool doesn't touch never change. |
| ST7 | **Finishes you can tune on a part** | **Locked** need ("no option to custmize or tweak"), **Accepted** answer | Parts take a catalogue Finish only, per the [Scene contract](../../reference/scene.md) | **Extend.** The programme's [assembly-root assignments](../../plans/master-showcase/construction.md#bay-pattern-and-finish) solve the same problem. | R9 | A tuned oak goes on one leg of a table. |
| ST8 | **Its own Finish on one face** | **Accepted** for after the first version | None | **New** | ST7 | n/a |
| ST9 | **One Repeat that fills four corners** | **Proposed** | Linear repeats: [object-definition-parametric.ts](../../../packages/project-model/src/object-definition-parametric.ts) | **Extend** | Q8 | n/a |
| ST10 | **Technical names,** each icon with its word | **Locked.** "better to be more technical when it come to studio" | Mixed | **Wire** | ST2 | The rail uses the names in part 8d. |

### Light, sky and surface · T2

Sheets: [Observatory](../observatory/README.md) owns the instrument. [Brainstorm, part 2](./sheets/brainstorm/index.html) says where it opens. [Paint a wall](./sheets/paint/index.html).

| ID | Deliverable | Status | Today | Build | Needs | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| SU1 | **The Observatory instrument,** complete | **Locked**, accepted 16 December | A form and a small dial: [SkyPanel.svelte](../../../apps/editor/src/lib/authoring/environment/SkyPanel.svelte). Its edits rebuild time from hours and minutes, so seconds are lost. | **Extend**, as its [handoff](../observatory/HANDOFF.md) says. The programme already carries it. | None | Its own verification cases |
| SU2 | **It opens on the right even when the list is hidden,** and can float | **Locked.** "the light should not be hidden if trigger and the side hierachy tab is hidden", then "yes fix it … looks good" | Opens from a corner control: [StageEnvironmentControl.svelte](../../../apps/editor/src/lib/authoring/stage/shell/StageEnvironmentControl.svelte) | **Wire** | SH2 | Closing it leaves the panels as they were. |
| SU3 | **Find sunlight gets its button** | **Locked** through SU1 | [look-geographic.ts](../../../apps/editor/src/lib/authoring/look/look-geographic.ts) has `acceptSunlight`, with no caller | **Wire** | SU1 | An accepted second survives every later edit. |
| SU4 | **Paint:** Fill, Brush, Stamp, Eraser and simple layers | **Locked** as a direction ("simple, predictable, user friendly and fun"). **Not a programme requirement:** the owner calls it "a separate design exploration". | A Brush drawn and switched off: [StagePaintTray.svelte](../../../apps/editor/src/lib/authoring/stage/shell/StagePaintTray.svelte) | **New** | Q10 | n/a until it is in scope |
| SU5 | **Masks, nodes, painting on objects, unwrapping** | **Later.** "ideally future we will have uv unwrapping for object and painting on anything reusing the same system" | None | **New** | SU4 | n/a |

### Experience, camera and sound · T3

Sheets: [Experience, Plan and sound](./sheets/experience/index.html) · [what production's camera does today](./sheets/experience/PRODUCTION-CAMERA.md) · the accepted [November sheet](https://github.com/Biskiq/spatial-sketch-editor/blob/closed/259-pre-final-prune/docs/reference/design-system/experience-interaction-sheet.html)

| ID | Deliverable | Status | Today | Build | Needs | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| EX1 | **The structure stays:** several experiences, several tours each, stops in a line, optional views. A tour doesn't split. | **Locked.** "it cannot split. i would like to keep it this way first" | Ships: [linear Guides](../../reference/experience.md) | Nothing. It rules out [Gates](../../plans/master-showcase/experience.md#what-changes-in-experience) for now. | Q4 | n/a |
| EX2 | **An optional view joins a tour only by adding a stop** | **Locked.** "by explicitly adding a stop, or just in the list of the views" | Close: [ExperienceViewRail.svelte](../../../apps/editor/src/lib/authoring/experience/ExperienceViewRail.svelte) | **Wire** | None | Each view reads "Stop 2" or "Explore only". |
| EX3 | **Calm by default:** opens on the whole scene, no camera window until asked, the strip folded | **Locked.** "default view should not have that window covering 3rd of the screen", "deliberate trigger", "tour strip should also be able to collapse" | The Guide starts closed. There is no slim bar. | **Extend** [ExperienceGuide.svelte](../../../apps/editor/src/lib/authoring/experience/ExperienceGuide.svelte) | SH1 | Opening Experience covers nothing. Picking a stop opens the strip, never the camera window. |
| EX4 | **Keep production's camera behaviour** in the new shell | **Locked.** "don't have to re-design precise" camera interaction | Look through as a draft, lens, eye heights, shared-view warning | **Wire.** Don't drop what the comparison lists as missing from the sketch. | EX3 | Nothing in the comparison is lost. |
| EX5 | **A new stop order never draws a path by itself.** A gap says "No way yet". | **Accepted.** The sheet calls it the owner's rule. The owner's own wording wasn't found: [Q11](#questions-for-the-owner). | A straight connection is added in the same change, per the [contract](../../reference/experience.md#authoring-invariants) | **Contract change** | Q11 | Play stops at the last good stop, and one press draws the path. |
| EX6 | **One Play button** | **Accepted** | Tour playback only | **Extend** when a second clock exists | SU1 | Space never has to guess. |
| EX7 | **Sound:** placed like a lamp, heard along the tour | **Later.** A silent sketch only. "detailed implementation should leave when we build the things" | No audio code anywhere | The programme's [sound design](../../plans/master-showcase/sound.md) owns the engine. The sketch gives it a place. | P6b | n/a |

### Learning the tool · no owner named

Sheet: [guided lessons](./sheets/lessons/index.html)

| ID | Deliverable | Status | Today | Build | Needs | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| LE1 | **Step-by-step lessons** with highlights and hint outlines, reusable as the guide | **Locked** as a want ("no need to animate the actual mouse movement, but highlight what to click"). The hint style is **Proposed**. | Shelved Studio journeys only, in the [Studio specimen](../studio/README.md) | **New.** A lesson names commands and results, never positions. | The tools it teaches | Every lesson performs itself from start to finish before a release. |

## Gaps

### Needs design before it can be planned

| ID | Gap | Why it matters |
| --- | --- | --- |
| GAP1 | **The strip above the Stage.** Atelier, the Observatory, Plan, the programme's working edge and its motion strip each put controls there, roughly 25 in all. | It is touched in M1, M3, M4 and M5. Without one owner each milestone adds a row. |
| GAP2 | **One rule for keeping a change.** Atelier says live with no Apply. Shipped Studio Cards use Apply and Discard. The programme wants Apply for fits. | M2's fitted run is the first case. |
| GAP3 | **The first fifteen minutes.** The owner's promise is "15 minutes to make something beautiful". No document owns it. | Lessons cover tools, not the opening screen or the starter. |
| GAP4 | **Stairs in the new shell.** The programme's stair is well specified, but only for a dogleg, and its refusals predate R3. | M5 |
| GAP5 | **How much a bevel curves,** and bevels on any edge | Wanted by the owner. Atelier fixes the curve. |
| GAP6 | **Several things picked at once:** shared fields and mixed values | [SceneSelectionSetFields.svelte](../../../apps/editor/src/lib/authoring/adapters/scene/SceneSelectionSetFields.svelte) lists names and reasons only. |
| GAP7 | **Doors and glass in Plan,** Paint in Plan, a crowded tour of fifty stops | Not drawn or tried. |
| GAP8 | **The visitor's page.** The sheets design the maker's side only. | M10 and M11 |
| GAP9 | **Doors that move, ground, water, plants, wind, lamp spread** | A place is kept in the shell for each. The programme designs their behaviour, not their place in this shell. |
| GAP10 | **The reference system and themes** (CO1). Which values belong in it, what a theme may change, where someone edits one, and where it is saved. | Wanted by the owner, for later. Until then one named picked colour is enough. The hand-kept copy and the missing check are the first things it has to replace. |
| GAP11 | **Champagne on pale surfaces.** In the pictures on the colour sheet it nearly disappears on cream walls and pale stone. By calculation it has about 1.1 to 1 contrast against cream. | Atelier's [identity page](../foundation.md) already asks for "contrast support" and doesn't say what that is. The gold in the app today relies on a dark edge. The owner set aside a second colour, so treat that as a constraint and test answers on real materials. It touches the first M1 screenshot with a cream wall. |

### What production refuses or lacks

- It refuses a move when something hides the floor under the pointer, and never rests one object on another (MV4).
- It refuses overlapping roofs (AR2) and any opening in a slope (AR7).
- It has no Inset, Shell, Bevel or Boolean (ST2, ST3, ST6), and no tuned Finish on an object's part (ST7).
- It draws glass, cloud and wet ground with no control to create them. The solver behind Find sunlight has no button (SU3).
- The check that kept panel and 3D colours equal is gone, and comments still cite it (CO1).

### Where the programme's text and the design disagree

Nothing here has been edited. Each line needs an owner decision or a planner's correction.

| Where | It says | The design says | Reaches |
| --- | --- | --- | --- |
| [instruments.md, A place to work](../../plans/master-showcase/instruments.md#a-place-to-work) and [product.md](../../plans/master-showcase/product.md) | Keep two lenses. Don't promote Atelier's shell or the Studio proposal. | Three workspaces. The owner calls Studio approved (SH1). **No milestone delivers it, and no document permits building it.** | M1, M2 |
| [Forest Atelier](../README.md) and [Studio](../studio/README.md) | Studio is a proposal | As above | Wording |
| [instruments.md, The edge of the building](../../plans/master-showcase/instruments.md#the-edge-of-the-building) | A 1 m stub, paper caps, a 2 px ink edge, no hiding of single walls. Mounted work stays. | The whole wall goes, with its art, on purpose (LK1). | M1 |
| Same section | Selection stays gold, distinct from proposal blue | One picked colour, champagne `#f2dcae` (CO2). The new Plan draws unplaced walls in dashed black, and nobody asked the owner (Q2). | M1 |
| [experience.md](../../plans/master-showcase/experience.md#what-changes-in-experience) | Choices of two to four that rejoin | Tours don't split, for now (EX1). | **P6c, M6, M7, M8, M10** |
| [experience contract](../../reference/experience.md#authoring-invariants) | A reorder adds a straight path | It never does (EX5). | M3 |
| [product.md, Author the house](../../plans/master-showcase/product.md#author-the-house) | Qualify at six sizes down to 320 px | The editor targets one laptop (R11). | Every milestone's checks |
| [instruments.md](../../plans/master-showcase/instruments.md#a-place-to-work) and [construction.md](../../plans/master-showcase/construction.md#stair-and-bridge) | Refuse failed headroom and clearance | Never block on taste (R3). Is headroom taste? | M5 |
| [product.md](../../plans/master-showcase/product.md#author-the-house) | "No linked-copy fiction" | Atelier's Studio has an explicit Linked Copy. | M2 |
| [materials.md](../../plans/master-showcase/materials.md) | No generalized graph editor | Optional nodes are part of the Paint exploration (SU5). | Only if Paint enters scope |
| [T5 plan](../../plans/t5-expressive-geometry/umbrella-plan.md#single-level-chopin-exit) | No window kit. Bevel and direct edits come later. | Frames, bars, points, edges and faces in the first version (AR5, ST1). | M1 to M4 |
| [Studio implementation](../studio/implementation.md#3-future-research-out-of-current-production-scope) | Sweep is future research | The programme needs it for M5's rail. | M5 |
| Programme titles | The Absent Hand | The owner now says House of Impressions. | Wording |

## Questions for the owner

Ordered by what they hold up.

| ID | Question | Holds up |
| --- | --- | --- |
| Q1 | **Answered on 22 December: champagne** (CO2). | Nothing now |
| Q2 | Does the reference system hold colours only, or type, line weights, spacing and motion too? Does a wall that isn't placed yet stay dashed blue, as in the app and the November sheet, or go dashed black, as in the new Plan? Are X, Y and Z Atelier's muted colours, or the brighter ones the master draws? | CO1, CO4, LK5 |
| Q3 | Which programme builds Studio as a workspace: T5, or House of Impressions? | SH1, ST1 to ST10 |
| Q4 | Tours don't split "first". Does House of Impressions drop its rejoining choice, or does it wait for a later version? | P6c and the visits in M6 to M8 and M10 |
| Q5 | Does hiding a whole wall replace the automatic near-wall cut, or join it? Does art really go with the wall, against today's ruling that it stays? | LK1, and M1's first adoption test |
| Q6 | What still counts as impossible? Stacking, crossing roofs, and stairs without headroom are the three cases. | MV4, AR2, AR9 |
| Q7 | Keep both ways to make a hole? | ST5 |
| Q8 | When one linked copy is reshaped, do all change, with "Only this one" as the way out? Does Repeat fill four corners by itself? | ST9, M2 |
| Q9 | `H` hides everywhere and Shell moves to `W`. Atelier gave `H` to Shell, and World uses `W` today to hold walls whole. Agreed? | R10, LK1, ST2 |
| Q10 | Does Paint join a milestone, or stay an exploration? If it joins, walls and floors first? | SU4 |
| Q11 | After a reorder, should a missing path stay a gap until someone draws it? | EX5 |
| Q12 | Is the visitor's page also laptop only, or must it work on phones? | GAP8, M10, M11 |

## A possible fit with the milestones

**A suggestion only.** It follows where each milestone already touches the same control, so that nothing is built twice.

| When | What fits | Because |
| --- | --- | --- |
| Before M1 | CO2, GAP11, answers to Q2 to Q6 | Each accepted M1 screenshot fixes a colour and a way of looking inside. |
| M1 | LK1, LK3, LK4, LK5, CO3, CO4, MV1 to MV3, AR3, SH4, SU3 | M1 already covers Plan and 3D, the arch, looking inside and the sunlight search. |
| M2 | SH1 to SH3, ST1 to ST3, ST7, ST10, LE1 (table and chair) | M2 is the first real Studio work: a seat, a frieze and stock. |
| M3 | EX1 to EX5, AR4, AR5 | M3 rehearses both Guides and glazes the opening. |
| M4 | SU1, SU2, EX6, MV4 | M4 completes the Observatory and furnishes a pressure case. |
| M5 | AR9 | The stair |
| M6 | AR1, AR2, AR6, AR7, ST5, ST6 | Three roofs, a clerestory and pressed relief |
| M6 to M8 | Rework the visits if Q4 confirms no splitting | The programme's return path depends on a choice. |
| M10 | GAP3, GAP8, lessons tried on a stranger | An unfamiliar maker and a fresh visitor |
| Outside | CO1, SU4, SU5, ST4, ST8, AR8 | No milestone consumes them yet. |

M2 carries the most risk: ST1 needs an ordered step model in the Scene format, and T5 doesn't plan it yet.

## What was checked, and what wasn't

- **Checked:** each production claim above against code or contract at main `ea045dbc5`; each programme claim at `8bcf01f45`; the 46 interaction families in the [audit](./audit/README.md).
- **Tested by script only:** the sheets run in simulated browsers. The owner has used earlier versions in a real one. The current master and Experience sheet have not been tried that way.
- **Status words:** where a tag on a sheet and this page differ, this page is the later check. It calls something locked only where the owner's words were found. The master marks these parts **Locked** and no wording of the owner's was found for them, so don't rely on that tag:
  - A new stop order never edits a path (EX5, Q11).
  - `H` hides and Shell moves to `W` (R10, Q9). The `N` and `Shift N` keys for hiding panels are the design side's too.
  - The dotted line that brings a hidden wall back (LK1). Hiding the wall itself is the owner's.
  - The November World and Experience sheets as whole pages. They were accepted when merged, not named again in this round, and the newer sheets override parts of both.
- **Never tested:** a trackpad, smoothness on the reference laptop, Safari, Firefox, colour blindness, screen readers, or a beginner.
- **Drawn only:** each sheet says which of its controls are pictures.
