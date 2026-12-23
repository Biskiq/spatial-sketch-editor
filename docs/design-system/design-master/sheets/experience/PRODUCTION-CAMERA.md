# What production's camera and tours do today

**Use this as a list of behaviour to keep.** The "Sketch" columns and the verdicts describe the first version of the sheet. Several things marked missing have since been drawn, including Presentations with several views, several tours, Update View, Plan and the preview. Production is described as read at main `ea045db`.

Read on main at `ea045db` (22 Dec 2026), code first, documents second. Read, not run: no browser, so how it feels is inferred. Paths are under `apps/editor/src/lib/` unless they start with `packages/` or `docs/`. **(inferred)** marks what the code suggests but I did not see working.

## In short
- **The big loss:** a stop in the app visits a *Presentation*: a place or an object with a name, words, an ordered list of views, and room to explore. In the sketch a stop is one camera.
- **Also flattened:** look-through as a draft, warnings about shared views, eye height, path time that fills itself in, the wall warning, several tours, and the whole visitor side.
- **Plan was not in the sketch at all.** The app has it in World and in Experience today. The master only names it in one reserved spot.

## 1. Item by item

### Views and the camera
| What the app does | Where | Sketch |
|---|---|---|
| Capture a view from where you stand | `experience/ExperienceDock.svelte`, `experience-controller.svelte.ts` | Missing. New stop only places one |
| Place a view: click, or press and drag to aim | `experience-lens-tools.svelte.ts` | Kept |
| "Present this": frame an object for you at standing height, 16:10. In Plan it asks where the camera stands, already aimed | same, `presentThis` | Missing |
| Move on the floor, turn, lift, tilt, pull the frustum's corners for the lens, each with snapping | `experience-advanced-handles.ts`, `experience-view-edit-session.svelte.ts` | Changed. Move and Turn on tools as you asked, no tilt or frustum handle |
| Lens 24, 50, 85 mm or your own | `look-through.ts`, `ExperienceViewWriter.svelte` | Kept |
| Eye height above the floor: Seated 1.15, Standing 1.65, Raised 2.5 m | same | Missing. Only raw Y |
| Level camera, tilt by steps | `ExperienceViewWriter.svelte` | Simplified to numbers |
| Look through as a draft: "moved", Update View, Exit | `StageThroughOverlay.svelte`, `experience-lens-tools.svelte.ts` | Simplified. My pick edits live, with Enter and Esc. The draft way is there as the second choice |
| Drag turns, right drag or two fingers slides sideways, wheel walks | `experience-lens-tools.svelte.ts` | Mostly kept. Sliding sideways is missing |
| 16:10 frame with corner marks | `StageThroughOverlay.svelte` | Frame kept, corner marks missing |
| Warns before you change a view that other Presentations share | `updateLookThrough`, `ExperienceMarks.svelte` | Simplified. It says which other stops use it, but never asks |
| Says where visitors see a view | `ExperienceViewWriter.svelte` | Simplified |
| Marks: selected, on the tour, or quiet, with a cap on names and cones | `experience-marks.ts` | Simplified, and untested with many views |

### What a stop is
| What the app does | Where | Sketch |
|---|---|---|
| Presentation: name, words, what it is about, ordered views, listed in Places | `ExperiencePresentationWriter.svelte`, `ExperienceViewRail.svelte`, `docs/reference/experience.md` | **Missing** |
| Steps between views inside one Presentation, each Cut or Travel, with its own time | `ExperienceViewRail.svelte` | **Missing** |
| Tied to an object, and follows its name | `ExperienceSubjectWriter.svelte` | Missing |
| The same Presentation visited twice, entering at a different view | `ExperienceStopWriter.svelte` | Simplified: two stops can share a view |
| Stay in seconds (1 s or more), or wait for Next | `ExperienceStopWriter.svelte`, `ExperienceGuideHeader.svelte` | Kept |
| Invitation to explore, with your own words | `ExperienceStopWriter.svelte` | Missing |
| Several tours, one opens first, welcome text | `ExperienceExperienceWriter.svelte`, `EditorIndexGuides.svelte` | Missing |
| Removing something shows what else it affects first | `experience-removal.ts` | Simplified to Undo |

### Paths and time
| What the app does | Where | Sketch |
|---|---|---|
| One path per pair of views, shared by every stop that uses it | `packages/camera-core`, `experience-paths.ts` | Kept |
| Drag to bend, double click to add a point, delete a point. Works in 3D and Plan, at one fixed height | `ExperiencePaths.svelte` | Kept, and the sketch adds height |
| Straighten, warn when a path goes through a wall | `ExperiencePathMovement.svelte` | Straighten kept, **wall warning missing** |
| Time is automatic from the length, or yours, and each direction has its own | `ExperiencePathMovement.svelte`, `camera-motion.ts` | Simplified: one number |
| Eases in and out, limits fast turns, and guards against whipping round | `packages/camera-core/src/camera/motion.ts` | Imitated only |
| Aim keys along a path, with timing presets | Evaluated in `camera-core`. Helpers in `camera/editor-camera-framing-authoring.ts`, but I found nothing on screen that uses the presets | Missing in both |
| Says a path is missing or ambiguous, and offers to draw it or cut | `ExperienceViewRail.svelte`, `experience-problems.ts` | Kept for missing |

### Playing and preview
| What the app does | Where | Sketch |
|---|---|---|
| Stop cards of one width, each with its own progress, and a small bar in true time underneath | `ExperienceGuideCards.svelte`, `ExperienceGuideTrack.svelte` | Changed: one strip where width is time |
| Compact the strip, scroll long tours, drop a Presentation onto it | same | Missing |
| Scrub, Follow the camera, play from here, preview one move | `playback.svelte.ts`, `ExperienceTransitionWriter.svelte` | Scrub and riding along kept, the other two missing |
| Preview is the real visitor run, starts paused, then puts you back where you stood | `preview-entry.ts`, `preview-handover.ts` | **Missing** |
| Pictures are drawn from the exact view, only when they can be seen | `ExperienceSnapshot.svelte`, `stage/stage-snapshots.ts` | Kept |

### Visitors
| What the app does | Where | Sketch |
|---|---|---|
| Welcome with the guided tour or Explore freely, then an ending | `visitor/VisitorEntryCard.svelte` | Missing |
| Prev, Pause, Next, Explore, and progress | `visitor/VisitorTourHud.svelte` | Missing |
| Explore stops the clock. Resume returns to the same stop with a 2 s lead-in | `docs/reference/experience.md`, `visitor/VisitorExploration.svelte` | Missing |
| Places, stepping through views, looking around | `visitor/VisitorExploration.svelte` | Missing |
| Walk is shown but not built | same | Missing |
| Reduced motion reaches the same place without the ride | `visitor/VisitorCameraDirector.svelte` | Not shown |

**Chopin museum:** the old names survive in a few places (asset folders, saved keys, `MuseumEditorEntry`). I found no separate museum camera in this repo. The shared camera engine probably grew from it (inferred).

## 2. What the sketch adds
- Edit live while looking through, with Enter, Esc and one Undo.
- Pull the frame's edge for the lens.
- Stretch a stop on the strip to change its stay, because width is time.
- Path points with height, on the same handles as World.
- One Play for the tour and the day.
- Placed sound, an ear and "What's heard".
- A visible gap after a reorder. The app adds a straight path in that same change.

## 3. Plan
**The app today**
- Plan is a *reading* of the same World, not a workspace. The bar over the picture has 3D and Plan, keys `3` and `2` (`stage/shell/StageDraftingControl.svelte`, `stage/stage-input.ts`).
- The same bar is built once and shown in World and Experience (`experience/experience-region-views.svelte.ts`, `StageToolbars.svelte`).
- Selection stays when you switch, and switching makes no Undo step (`docs/reference/scene.md`, `docs/design-system/commands.md`).
- Plan has two looks, Living and Paper, with one paper color for both readings. It also carries Level, measure, grid, snap and room labels (`StageDraftingControl.svelte`, `StageViewingPanel.svelte`).
- World: walls, openings, floor holes, forms and objects handle Plan themselves (`adapters/layout`, `adapters/scene`). A few steps belong to one reading: height handles are 3D only, unrolling a room is 3D only.
- Experience: cameras show as small cameras with a wedge. You can place, move and turn them, and bend paths (`experience-marks.ts`, `ExperiencePaths.svelte`).
- Shape editing switches to Plan by itself for a flat outline (`adapters/scene/profile-revision-binding.ts`).

**Forest Atelier and the programme**
- `docs/design-system/disciplines/world.md`: Plan, 3D and Section are "readings of canonical facts, not separate worlds". `docs/design-system/interaction.md`: "Top orthographic is not Plan", because Plan carries levels, a cut and symbols.
- Forest Atelier's page has a Perspective and Plan switch in World.
- The programme's first milestones compare Plan and 3D while keeping the selection (`docs/plans/master-showcase/adoption.md`, branch at `8bcf01f`). Section is a read-only cut for now.

**Our designs:** the master has one reserved label over the picture, "Plan or 3D, Solid or Rendered, pivot and snap". The sketch has nothing.
