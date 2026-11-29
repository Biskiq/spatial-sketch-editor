# T1 · Multilevel Spatial Architecture — interrupted-session handoff

**Read this first.** It distils the interrupted Antigravity session `bb822692`, removing
duplicate exploration while keeping every decisive finding, file reference and reasoning
trace that a continuation needs. Raw evidence stays in the sibling transcripts.

| | |
| --- | --- |
| PR | [#460](https://github.com/Biskiq/spatial-sketch-editor/pull/460) — `research(t1): extract interrupted multilevel Antigravity session`, **open**, +30,617 / −0, 8 files |
| Branch | `t1-multilevel-spatial-architecture-plan` @ `142c46fea` |
| Worktree | `spatial-sketch-editor/.freebuff/worktrees/t1-multilevel-plan` (deps installed) |
| Base | `13d3d51e0` (`#458`). `origin/main` has since moved to `b1a69eceb` (`#459` merged): the branch is **1 ahead / 4 behind** — **rebase before adding anything** |
| Session | Antigravity conversation `bb822692-e328-4fcd-b79e-8f039f5f92b7`, 68 steps, 175,939 in / 29,509 out tokens |
| Outcome | **Died mid-programme on quota exhaustion.** Research and audit largely complete; **no blueprint, no PR sequence, no experiments, no effort estimate.** |

## TL;DR for the next agent

1. The architecture is effectively **decided**: structure-local named datums + level-scoped
   topology, with `levelId` as the planarity key. Everything else was rejected with evidence.
2. The codebase is **single-level at the schema level** (`formatVersion: 12`, singular
   `document.floor`, no `floorId` on any authored entity) but has several **real multi-floor
   seams already** (§7) that the plan must build on, not replace.
3. The blast radius is dominated by one pattern: a scalar `datumMeters` /
   `document.floor.id` read by ~90 editor files (345 occurrences). That is the migration.
4. `SP3` and `R` are the only unlanded T1 product slices, and **`SP3` must not be built as
   sketched** — 5 concrete conflicts (§6).
5. What is genuinely missing is the *deliverable*: the consolidated blueprint, the decisive
   experiments, the sequencing decision vs. Chopin, and the effort estimate. §10 is the
   ordered pick-up path.

---

## 1. What the session was asked to do

A seven-part research-and-planning mandate (full text: `00-orchestrator.md`, Step 0):

1. Choose the right architectural model for vertical organisation (named datums, level-scoped
   topology, structure-local frames, continuous elevation, horizons, explicit vertical ties),
   challenging floor-based BIM as the creator-facing model.
2. Design the Biskiq-native authoring experience inside the **landed** shell (Head, Index, Stage,
   Card, Dock, Height Sheet, Ink, Plan↔3D).
3. Bound a first delivery (create/name/edit/remove Levels, qualified datums, level-aware
   Walls/Junctions/Rooms, upper-floor Regions, active-level Plan, multilevel Section, selection,
   F.1, persistence, Undo/Redo, Visitor).
4. Reconcile the engineering architecture — find **every** material single-Level assumption and
   trace it through compiler, references, Scene, picking, camera, codecs, caching.
5. Resolve uncertainty with **experiments**, not a list of questions for implementers.
6. Produce an **implementation-ready programme** using `#459` as the clarity standard: per-PR
   outcome, owning modules, types/algorithms/invariants, planner integration, codec cutovers,
   acceptance tests, exclusions, falsifiers.
7. Decide sequencing vs. the Chopin benchmark and the parallel T2 foundation (`#459`).

Explicitly authorised: isolated worktrees, disposable experiments, fixtures, prototypes.
Explicitly forbidden: merging the planning PR, starting production implementation.

### What actually exists

| Deliverable | State |
| --- | --- |
| Architectural model + rationale | **Converged**, held only in sub-agent prose (§3) |
| Creator workflow design | **Partial** — UX synthesis + collisions, no journey spec (§5) |
| Experimental evidence | **None new.** No fixture, probe or prototype was created or run. All evidence cited is inherited from `p3-vellum`, `p3-depth`, `#452`, `#458` |
| Single-level assumption audit | **~85%** — `layout-core` 100%, `project-model` ~65%, editor audit ~90% (§9) |
| Implementation PR sequence | **Absent** |
| Effort estimate | **Absent** |
| Cross-track / `#459` reconciliation | **Read only** — contracts loaded, no written reconciliation |
| Sequencing recommendation (Chopin) | **Absent** — this is the single most consequential gap |

The orchestrator's own last reasoning (Step 57) was: *"Nearly all tiers and performance slices
are already landed, leaving only the space-following floor region and room unrolling
unimplemented… implementing the legacy `SP3` assumption triggers immediate failures across
singleton datum assumptions, flat query testing, support lookups and wall boundary constraints."*
It then received two WIP handoffs and was killed before synthesising.

---

## 2. Repository snapshot the session reasoned against

`HEAD = 13d3d51e0`, `LAYOUT_WALL_FIRST_FORMAT_VERSION = 12`.

**Landed:** `A0–A8` (split, join, arc, duplicate ×2, face wall, parity, opening repeat) ·
`S1–S2` · `X0–X2` (Lift, near-wall cutaway) · `C1–C4` (connected curves, round rooms, `c-plan`
retired) · `V-plan`, `V1a–d`, `V2a–c`, `V3a–c` (Regions, Terrace/flat roof, wall `top` profiles,
shed/gable) · `SP-plan`, `SP1a–d`, `SP2` (open Spaces, Room tool) · `SL1`, `SL2`, `SL3-plan`,
`SL3a–c`, `SL3-perf` · `J` surface references/lineage.

**Unlanded, the entire remaining T1 product scope:**

| Slice | Meaning | Blockers |
| --- | --- | --- |
| `SP3` | Space that follows a floor Region | 5 pre-implementation conflicts (§6) |
| `R` | `layout.room-unroll` — "Unroll the room" | 2 invariants only; disabled in `EditorCard.svelte:25–26` |

**Documentation drift found (cheap to fix, do not propagate):**

1. `sl3-plan-section.md` and `sl-plan-slice.md` should have been deleted on `#452`;
   `docs/plans/t1-spatial-world/README.md:455` still says "SL3c is review-ready in this PR".
2. `v-plan-verticality.md` should have been retired on `#441`; still referenced by
   `docs/reference/layout.md:501` (for the `SP3` surface-key handoff).
3. `docs/plans/README.md:10` mislabels `R` as "reconciliation" (it is room unroll) and lists
   `SL3` as remaining.
4. `EditorCard.svelte:25–28` still carries disabled placeholders: `Section through here`,
   `Face this opening`, `Face this`, `Present this in Experience`, `Unroll the room`.

---

## 3. The architectural decision (converged, not yet written up)

### Recommended model — structure-local named datums + level-scoped topology

Each **Structure** owns an explicit world frame (`translation + yaw` only; tilt, scale and
reflection refuse) and its own **Junctions** and **named datums (Levels)**. Walls have **one
base reference** + **one authoritative top**, Rooms derive *within* a level context, cross-structure
links are declared and reported broken on incompatible edits. This is already ratified in
`docs/reference/layout.md:480–489`, `docs/reference/architecture.md:208–212`,
`packages/project-model/src/references/types.ts:58–65`, and
`research-6-unified-reconciliation.md`.

### The three concepts must stay separate

The single most useful conceptual result of the session — do not collapse these:

| Concept | Owns | Not |
| --- | --- | --- |
| **Level** | Planarity key (`levelId`), base datum for its Walls, Rooms, Regions | A view state, a slicer, a filled container |
| **Datum elevation** | The Level's world Y (structure-local) | A per-element offset |
| **Height Sheet** | Session cut/working height above the active datum; pins are session-only | An authored Level; an Ink arming control |

### Rejected alternatives, and why (one line each)

| # | Model | Killed by |
| --- | --- | --- |
| 1 | Global pancake story stack + sub-platforms | Fractures on multi-wing incompatible storey heights and split-level lofts; kept only as an optional workflow |
| 2 | Hollow 3D room-blocks + CSG | Violates Wall-first derived Rooms; box management; coplanar boolean slivers |
| 3 | Mass-first procedural source (`BuildingMassNode`) | Two wall authorities, index-keyed anchors (illegal under F.1), fabricated walls, proximity topology |
| 4 | Continuous per-element elevation + quantised buckets | **Falsified in code:** `p3-vellum/src/model/settle.ts:18–67` had to quantise Y to 5 cm buckets; walls >2.5 cm apart silently split planar graphs and fail to enclose |
| 5 | Elastic horizons / continuous slicer | Good as view bookmark → became Height Sheet + `SL1`; `floorOffset` on derived Rooms breaks P23.6 wall-height semantics |
| 6 | Explicit vertical ties + geometric carrying | One-shot fit accepted; automatic following conflicts with the D3 no-hidden-constraints rule; `carryStanding` is proximity inference |
| 7 | **Structure-local named datums + level-scoped topology** | **Recommended** — resolves all five architectural scenarios without BIM bloat |
| 8 | Field-over-plan roofs + walk-offset circulation | Exploratory geometry only; landed V3 shipped a simpler 1-profile shed/gable first |

**Invariants this fixes in place:** planarity is keyed by discrete `levelId`, never by float Y.
Continuous offsets belong to Horizontal Regions or explicit datum elevations. Rooms never own
thickness or overheads. One-shot fits only, never persistent follow constraints.

---

## 4. Blocker register — what actually breaks, de-duplicated

Severity: **S1** = corrupts topology or data; **S2** = wrong geometry/pick/support;
**S3** = cosmetic or ergonomic. Two independent audits overlapped; entries are merged and
de-duplicated, with the strongest reference kept.

### A. Schema, codec, authored representation — `packages/layout-core`

| Sev | Finding | Reference |
| --- | --- | --- |
| S1 | Singular `floor: LayoutWallFirstFloor`; **no `floorId`/`levelId` on `LayoutJunction`, `LayoutWall`, `LayoutWallFirstRoom`, `LayoutWallOpening`, `LayoutRegion`, `LayoutObject`** | `wall/types.ts:428–448`, `34–42, 111–114, 244–264, 280–296, 337–358, 451–461` |
| S1 | Codec root admits `'floor'` only; `'floors'` rejected as `unknown_key` | `wall/codec/schema.ts:30–41, 57` |
| S2 | `parseFloorV5` bounds `Number.isFinite` only — no 1000 m clamp on level elevation | `wall/codec/parse-structure.ts:170–183` |
| S2 | `parseRegion` rejects `elevation < 0` and `overhead @ 0` — sunken slabs and basements impossible | `wall/codec/parse-structure.ts:527–544` |
| — | Field bases already floor-relative and correct: `Wall.height`, `Opening.sillHeight`, `Region.elevation` | `wall/types.ts:197–212, 249, 286–287, 455` |
| S1 | `LayoutObject.position` and every `SceneEntity` pose are **absolute world Y with no floor/support binding** → a datum edit strands them | `wall/types.ts:34–42`; `scene/contracts.ts:252–406` |

### B. Compiler, derived geometry, caching

| Sev | Finding | Reference |
| --- | --- | --- |
| — | **Seam:** `CompiledPhysicalWall.floorId`, `CompiledQueryPoint/Span/Polygon/Aabb.floorId`, `CompilerSource.floors[]` already exist | `geometry/types.ts:166–170, 318, 341, 364, 370, 392, 635–652` |
| — | **Seam:** `compileLayoutGeometrySource` already loops `source.floors`; `routeCrossesWall` already resolves per-wall datum | `geometry/compiler.ts:391–533`; `world/route-wall-read.ts:41–44, 155–163` |
| S1 | **`CompiledRoom`, `CompiledJunction`, `CompiledRegion` have no `floorId`** (Room keeps a scalar `floorElevation`) | `geometry/types.ts:257–278, 610–633` |
| S1 | Single-floor compile path: `document.floor.elevation`, `floors: [{ floor, rooms }]`, room reuse keyed on one `floor.id` | `geometry/compiler.ts:241, 278, 283, 289, 334, 365` |
| S1 | `physical-walls.ts` and `junctions.ts` read `document.floor`; junction `bounds3` uses one scalar elevation | `geometry/physical-walls.ts:84–85, 225–266, 360–367, 386–388, 448, 479–550, 616–618`; `geometry/junctions.ts:35, 122, 160, 165, 196` |
| S1 | `LayoutCompileReuse.retainedFloor` caches **one** `CompiledFloor`; prune omits regions and multi-floor | `geometry/reuse.ts:156–164, 242, 435–492` |
| S1 | Entire **delta world** hardcodes one `floorId`/`floorElevation`, builds `floors: [floor]`, merges all bounds, and `diffCompiledWalls` stamps one `elevation` on every patch | `geometry/delta/{units,world,retained,delta-builders,snapshots,seed,diff}.ts` (e.g. `diff.ts:141`, `snapshots.ts:18–22, 99`) |
| S2 | `buildCowWrapper` / `withLayoutVectors` copy `floor: baseline.floor` — would drop a `floors` array | `world/cow.ts:523`; `kernel/source-collections.ts:81` |

### C. Topology, validation, queries — the cross-floor contamination cluster

This is the highest-risk cluster: it does not merely mis-render, it **merges two storeys into one
connected component** and then rewrites authored geometry.

| Sev | Finding | Reference |
| --- | --- | --- |
| — | **Seam:** topology components partition by shared Junction IDs, never coordinates; disconnected graphs at identical XZ already coexist and skip coincidence/chord/crossing checks | `room/topology-components.ts:43–90, 198–216`; `topology/wall-first.ts:29–62, 239, 294, 343, 402` |
| S1 | `validateClosedWallContacts` is **document-global** — any upper-floor wall touching a lower round room's XZ locus fails `closed_wall_isolated` | `topology/wall-first.ts:106–213` (called `L252`) |
| S1 | All unattached junctions share `UNATTACHED_JUNCTION_COMPONENT` → stacked junctions within 1e-9 fail `duplicate_junction_point` | `room/topology-components.ts:183, 210–214`; `topology/wall-first.ts:233–239` |
| S1 | `planWallChain` validates `levelId` on the baseline but **never checks that snap targets belong to that level** → adopting a cross-level `hostWallId`/`junctionId` merges floors | `wall/chain-plan.ts:89–245`; `wall/chain-noding.ts:114–158` |
| S1 | `planWallSegment` coordinate-matches junctions **across the whole document** to inherit birth height | `wall/chain-segment.ts:79–81, 93–97` |
| S1 | `resolveLayoutSnap` has no floor filter and synthesises phantom `wall-intersection` snaps where two floors' walls cross in plan | `plan/snap/resolve.ts:121–291`; `plan/snap/features.ts:339–367` |
| S1 | `spacePlacementIssues` runs pairwise 2D XZ across **all** rooms when any Space is open; `space-create` screens against all walls and rooms; certified index invalidates on it; reconciliation's carried-outline gate retires Spaces | `room/space-placement.ts:42–85`; `room/space-create.ts:239–295`; `world/certified-index.ts:185`; `room/reconciliation.ts:489–540` |
| S2 | `reportNestedLoops` runs 2D XZ containment across all faces → false `nested_boundary_loop` for stacked rooms | `geometry/face-extraction/polygons.ts:45–82` (via `extract.ts:207`) |
| S2 | `spaceAtPoint`, `findPolygonContaining`, `regionsOverSpace`, `projectPointToSpans` are level-blind | `geometry/queries.ts:63–96, 110–126, 189–262` |
| S1 | `regionGeometryIssues` calls `regionVerticalBand(region, 0)` — hardcoded `datum = 0`: false `region_overlap` for stacked slabs **and** missed real inter-storey collisions | `room/region-validation.ts:190` |
| S1 | Wall↔roof relations and both fits hardcode `compiled.floors[0]` → a 6.5 m roof on Level 2 writes `wall.height = 10.0` | `room/region-relations.ts:196, 222–250`; `room/region/fit.ts:263, 282–317, 369, 388, 405–432`; `room/region/fit-sloped.ts:66–146, 251–282, 311–331` |
| — | **Seam:** reconciliation correspondence is component-authorised — stacked rooms keep identity when upper walls are drawn | `room/reconciliation-correspondence.ts:55–116, 376–384` |

### D. Plan (`layout.plan@1`) and Section (`layout.section@1`)

| Sev | Finding | Reference |
| --- | --- | --- |
| S1 | Plan adds `context.datumMeters` to **every** wall and opening regardless of `wall.floorId` → all storeys drawn as `cut`/`symbol` on the active datum | `plan/representation/geometry.ts:169–212, 237–260`; `membership.ts:382–390`; `retainer.ts:175–262, 738–816` |
| S1 | **No upper cut ceiling** — `depthMeters` bounds downward only (default **100 m**), so upper `room-floor`s/objects are `included` and `projected` | `geometry.ts:143, 153`; `membership.ts:237–266`; `stage/plan-parameters.ts:21` |
| S2 | Plan supports → Space association is pure 2D XZ → `{ kind: 'ambiguous' }` for stacked rooms; paint bleeds across floors | `plan/surface-reference.ts:529–565, 601–611` |
| S2 | Paper Plan stamps **all** Scene footprints at one elevation and sorts only by `PAPER_LAYER`, ignoring elevation | `stage/paper-plan.ts:875–898`; `stage/paper-scene.ts:298–343` |
| S2 | Room labels emitted for all floors; 2D overlap culling lets lower-floor labels suppress upper ones | `stage/room-labels.ts:15–35, 54–76`; `stage/route/stage-viewport.svelte.ts:279–290` |
| — | **Seam:** `evaluateLayoutSection` **already** builds `floorElevations(compiled)` and offsets each wall/opening by its own `wall.floorId` | `plan/section/evaluate.ts:161–165, 182–208, 240–301` |
| S2 | `wall-section.ts` emits side/top/end caps but **no bottom face** — cantilevered upper walls lack undersides in section | `plan/section/wall-section.ts:160–252` |
| S2 | Section dimensions emit one `±0.00 m` datum and measure from `v = 0` → a 3.0 m wall on a +6.4 m storey reads **9.40 m** | `stage/section/section-dimensions.ts:67–75, 251–269, 325–329, 411` |

### E. Stage, interaction and authoring (`apps/editor`)

The migration's centre of gravity: one scalar read everywhere.

| Sev | Finding | Reference |
| --- | --- | --- |
| S1 | `StageDomainRead` exposes **singular** `layoutLevelId` and `datumMeters`; every Stage consumer reads them. **90 files / 345 occurrences of `datumMeters`; 22 files reference `layoutLevelId`** | `stage/accepted-read.ts:24–26`; `stage/source-admission.ts:103–105, 130–131` |
| S1 | `projectedScene` projects **all** junctions and walls to `y = datumMeters` with no floor filter, and `inkTargetAt` hit-tests against it → drawing on Level 2 splices into Level 0 topology | `adapters/layout/stage-pointer.ts:28–144`; `ink-targeting.ts:46–127` |
| S1 | `classifyTypedChainPoint` / `boxChainDraft` search all document junctions and walls when typing coordinates | `adapters/layout/chain.ts:112–177, 432` |
| S1 | `pointerDatumPoint` is called even by region Ink instead of a working-plane point at `datum + elevationNow()` | `stage-pointer.ts:28–33, 66–145`; `region-ink-session.ts:233` |
| S1 | Openings **cannot be placed** on any wall whose floor ≠ `datumMeters` (`y >= datum && y <= datum + height`), and sill/head drags subtract `datumMeters` instead of the host wall's floor | `opening-placement-session.ts:272–300, 688`; `opening-gesture-session.ts:212–276, 349, 415` |
| S1 | Every precision/region/split/join/room planner rejects any level but `data.floor.id` | `precision.ts:390–407`; `precision-planners.ts:641–646` |
| S1 | `StageMatGround` is an **opaque, depth-writing** plane at `datumMeters − 0.004` — raised datum buries lower floors; datum 0 buries basements | `stage/shell/StageMatGround.svelte:6–10, 63–66, 81, 96, 106` |
| S1 | Unroll/development uses global `datumMeters` instead of the wall's floor → unfolded sheet, hinge, pin and grid teleport vertically | `stage/shell/StageWallDevelopment.svelte:39, 190, 203–204, 252, 274–278, 313, 340, 381`; `readings/unfold-host.svelte.ts:24` |
| S2 | `slice-cut.ts` forces `lowerY = null` whenever `lowerY <= datumMeters` → cannot clip a storey out of the one below in 3D | `stage/slice/slice-cut.ts:216–226` |
| S2 | Height Sheet clamps `heightMeters >= 0` and drops negative ticks → basements and sunken slabs unrepresentable | `stage/stage-height-sheet.ts:77–79, 109–111, 214–216`; `shell/StageHeightSheet.svelte:88, 136–138, 347` |
| S2 | Height ticks publish only `Floor @ 0`, Regions and box/cylinder objects — **no level datums, no wall tops** | `adapters/layout/layout-contributions.ts:440–470` |
| S2 | 3D wall pick quads and cutaway caps mix `datumMeters + span.bottomY`; measure snaps every junction to `datumMeters`; `innermost` room tie-break ignores elevation | `layout/plan-pick-geometry.ts:370–448`; `plan-pick-provider.ts:507–549, 591–610` |
| S2 | Lift only lifts `room-lid` and `overhead` Regions — the storey above (floor, walls, furniture) still blocks the view | `layout/interior-lift-store.svelte.ts:86–103`; `readings/lift-host.svelte.ts:1–161` |
| S2 | Region authoring treats `region.elevation` as offset from one datum, forbids negative Terrace / `<= 0` Roof, and "Fit to space" point-in-polygons across all rooms | `LayoutRegionCard.svelte:219, 339–358`; `region-planners.ts:253` |
| S3 | **No Floor/Level Card or writer exists** — `layoutSubjectOf` admits only wall/opening/object/region; the base field is a disabled placeholder | `precision.ts:462`; `LayoutCardFields.svelte:616–621` |

### F. Render and Visitor

| Sev | Finding | Reference |
| --- | --- | --- |
| S1 | `layout-region-representation` hardcodes `floors[0]` as the datum for the coplanar-slab `polygonOffset` bias → upper-storey floor Regions **z-fight**; a cacheKey match can skip recomputing the bias | `render/layout-region-representation.ts:152, 158–160` |
| S2 | Room floor/ceiling are single-sided zero-thickness polygons → from below you see straight through an upper room's floor | `render/layout-room-representation.ts:284–317` |
| S2 | Vertical surface UV `v` is floor-local → visible texture seam at every storey boundary | `lib/layout/wall-mesh-sections.ts:224–236, 439–442` |
| S2 | `wall-cutaway-seams` mixes **world** `minY/maxY` with **floor-local** bands → empty intervals above datum 0, dropping junction seam caps; `wallTop` also ignores the sloped peak | `lib/layout/wall-cutaway-seams.ts:94–96, 462–466, 500–504` |
| S2 | World ground disc sits at `groundY − 0.05` and is bound to `datumMeters` → slices through the building when the datum rises, hides basements at 0 | `WorldEnvironment.svelte:49, 165`; `StageCanvas.svelte:449` |
| S2 | Visitor carries three hardcoded `y ≈ 0` ground meshes (preview plane `−0.02`, environment disc, radius-22 m plinth at `−0.08`) | `VisitorPreviewSurface.svelte:390, 395`; `VisitorLayoutShell.svelte:28, 261–263`; `GroundPlinth.svelte:10` |
| S3 | No enclosure/reflection probe exists (one global procedural sky) — T2 `P5` dependency, not a multilevel regression | `lib/render/**` survey |

### G. Scene, project-model, F.1

| Sev | Finding | Reference |
| --- | --- | --- |
| S1 | `restSupport` calls unconstrained `resolveSupport(..., null, ...)` instead of `resolveSceneSupportAtOrBelow` → with a storey above, `sceneEntityLift`, `planSetLift`, `planResizeOnFloor`, `planPlaceOnFloor` fail with `support-choice-required` | `scene-planning/operations/support.ts:343–374` (L361); `transform.ts:135–136` |
| S1 | `queryOverheadSupports` has no `scope.floorId`, ignores upper `room-floor`s and `floor`-role slabs → a Level-1 pendant mounts on **Level 2's** ceiling lid | `room/floor-support/overhead.ts:237–433`; `scene-planning/group-copy.ts:183–214` |
| S1 | `unit.layout@1` resolution rejects every `levelId !== floor.id` and every non-empty `structureInstancePath`; `frameResolvers: []` | `references/unit-resolution.ts:237–251, 372, 604` |
| S1 | Finish target validation hardcodes `layout.floor.id` → painting a second-floor surface refuses `invalid-target` | `scene-planning/finish/targets.ts:501–503`; `finish/plans/register.ts:281–283` |
| S2 | `queryWithDatum` omits `scope.floorId` and falls back to `geometry.floors[0]` | `scene-planning/support.ts:417–445` |
| S2 | `queryFloorSupports` **already supports `scope.floorId`** and keeps per-floor witnesses separate — but rejects any room whose `floorElevation` ≠ `floor.elevation` (`contradictory-support-facts`), which blocks a raised `SP3` surface | `room/floor-support/floor.ts:87–317, 213–221`; `choice.ts:69–77, 138–140` |
| S2 | Room membership filters witnesses to `source.kind === 'room'`, ignoring Region witnesses | `adapters/scene/room-membership.ts:84–86` |
| S2 | Compose-task moves discard `support.worldPoint[1]`; select-mode drags pass it — inconsistent support choice on overlapping floors | `placement-binding.ts:702–709`; `scene-session.ts:167–199` vs `object-mark-session.ts:455–493` |
| S2 | Drawn Forms intersect the datum plane and call `planCreateForm` with `position: [0,0,0]` and no support choice | `adapters/scene/shape/draw-session.ts:145–191, 237–254` |
| S2 | Plan Scene picking intersects the datum plane and probes halo at `input.datumMeters`, not the entity Y | `scene-contributions.ts:580–602`; `plan-scene-hit.ts:151–200` |
| S3 | Portals require both rooms to reference one `opening.wallId`; no schema exists for stair/void vertical connection | `wall/portals.ts:45–106` |
| — | **Seam:** placement evidence already emits per-witness `layout-location { levelId }` and `floorId` | `scene-planning/place-object.ts:300–335` |
| — | **Seam:** `surfaceFinishes` / `applySurfaceLineage` key on document-unique IDs → already work across levels unchanged | `scene-surface-reference.ts:5–13`; `surface-lineage.ts:71–210` |

### H. Build-constraint ratchet (`tools/metrics/budgets.json`, `npm run test:arch`)

Shrink-only. Unbudgeted files ≤ 600 lines, top-level functions ≤ 200. **Zero headroom** on the
files most in the blast radius — every multilevel PR must split before it adds a line:

`look/finish-authoring.svelte.ts` 1366 · `project-session.svelte.ts` 1338 ·
`region-gesture-session.ts` 1225 · `look/finish-card.svelte.ts` 1121 · `stage-session.ts` 1088 ·
`stage-facade.ts` 1064 · `ink-session.ts` 1062 · `drawing-planners.ts` 1056 ·
`scene-session.ts` 1048 · `workspace-host.svelte.ts` 1016 · `paper-plan.ts` 1006 ·
`curve-gesture-session.ts` 1000 · `wall-gesture-session.ts` 990 · `LayoutRegionCard.svelte` 940.

Near the ceiling: `precision.ts` **600/600** · `layout-marks.ts` 585 · `layout-contributions.ts` 568.

---

## 5. UX and shell constraints (non-negotiable, from the landed shell)

The historical research predates the landed shared shell in several places. These are collisions,
not preferences:

| Area | Historical proposal | Landed reality / required adaptation |
| --- | --- | --- |
| Active vs. reference storeys | Chromatic overlays: active black, below terracotta-red 35 %, above dashed cyan 40 % | **Direct mark-grammar collision.** Cobalt dashed = *proposal*, red dashed = *refusal/erase*, gold = *selection*, and "owner and state never depend on hue alone" (`docs/design-system.md:172–194`). Use Paper's monochrome hierarchy: active `cut`/`projected` at full strength, below as quiet hairline trace, above as `hidden` dashed. Reinforce with weight/dash, never hue |
| Level creation | Persistent floating Horizon Bar; Vellum `+ Add a floor above` with a post-commit **Ripple banner** | No floating elevator sidebar, no post-commit mutating ripple (violates preview-equals-commit and single-intent F.4). Level management belongs in **Index scope / Head location chip + Card actions**; roof-lift vs. leave must be **pre-commit options or separate one-shot actions** |
| Height Sheet | Pulling the sheet up auto-arms Draw and becomes mid-air paper | Landed sheet is **pure session view state** (`heightMeters` above the active datum, session-only pins). It must never arm Ink or author a Level; it feeds `cutHeightMeters` + `SL1` and `elevationNow()` only to Terrace/Roof Ink |
| Index | Outliner trees / story dialogs | Widen `WorldScope` (`'project' \| 'free' \| 'room:${id}'`) with `level:${id}`, crumbs `Project › Structure › Level 2 › Gallery`, sibling switcher = 1-click level change, and the collapsed **Head location chip** shows/switches the active level |
| Plan picking with stacked storeys | — | Two storeys emitting `cut`/`projected` fragments make coincident walls and equal-area stacked rooms **ambiguous in `plan-pick-provider`**. Active-level scoping or non-pickable inactive ghosting is mandatory |
| Readings | Interactive 2D section workbench; `L` explodes floors along Z | Section is an opaque vellum sheet that **refuses all edits**. Lift hides lids/overheads **in place** with a dashed outline, not an exploded view. Dragging a Scene object across an active `SL1` slice clips it — needs gesture-scoped clip suspension or ghosting |
| Voids / mezzanines | Sims-style `Open Below` button or boolean void box | Double-height works today if the lower walls simply rise across both levels (`height = 7 m`) and the upper level wraps the void. **`G1` forbids holes in a `LayoutRegion`**, so stairwells and lightwells inside a slab need explicit void support — a real gap |

**Traps inherited from historical research that survive into this codebase** (verified against
`formatVersion: 12`):

1. Wall `top` is the only top authority; Room thickness was deleted in the V-series. `Split`/`Join`
   already refuse with `room_ceiling_changed`. Any level move must respect P1–P8.
2. `G1` (no holes) and `G5` (conservative `[eave, eave + rise + thickness]` AABB band) mean a
   mezzanine under a high ridge **refuses `region_overlap`** even with 3 m of headroom.
3. `SP3` Space-on-surface scoping is unshipped; the single global `floor` means Level 2 cannot sit
   over Level 1 in XZ without partition.
4. Shared party walls across a split level: a `+0.6 m` Terrace raises the walkable floor but
   boundary walls still start at datum, so a `sillHeight: 0` door sits 0.6 m buried.
5. Datum-plane parallax: any 3D drawing or snapping on an upper level through
   `pointerDatumPoint` produces severe perspective error.
6. `layout.section@1` is Layout-only (no Scene content) and `SL1` mesh caps scale linearly with
   triangle count (Stop Condition 9: ~32 ms at 7k, ~200 ms at 50k triangles).
7. F.1 multiplicity: `levelId` is defined but rejected, and world-local Scene objects will float
   when a level elevation changes — decide between honest resting-object disclosure and a compound
   F.4 `layout + scene` planner.

---

## 6. `SP3` and `R` — sequencing consequence

The T1 analyst's conclusion: **do not implement `SP3` as currently sketched**, before or beside
multilevel. Its five conflicts, condensed:

1. **Surface key `{ kind: 'datum' } \| { kind: 'region', regionId }` has no valid meaning
   multi-level** — there is no singleton datum. Needs `{ kind: 'level', floorId }`, which rewrites
   `spacePlacementIssues` (`room/space-placement.ts:42`).
2. **Same-elevation overlap already broken on one level:** a Terrace at `elevation: 0` bypasses
   `I7`, because `G5` only compares Region-vs-Region volumes, never Region-vs-Room-floor planes.
3. **`spaceAtPoint` and Plan hit testing are flat 2D XZ** — an upper smaller Space steals the click
   from a lower larger one.
4. **`queryFloorSupports` hard-refuses raised Room floors** (`contradictory-support-facts`), so a
   Space on a `0.3 m` Terrace fails every Scene placement and membership query. Also
   `roomCeilingHeight` returns `undefined` for wall-less boundaries (`geometry/rooms.ts:172–174`).
5. **"Remove the floor removes the Space unless a Wall still bounds it" contradicts the model:**
   Regions are world-local with no Junctions, while Walls require Junctions and have no base
   elevation field. A hybrid Region+Wall boundary composer would be required.

**Clean resolution:** keep `SP3` a **pure wall-less floor-Region Space**; put anything with Walls
on a **Level** (where the existing Junction/Wall `composeSpaceBoundary` already works). Sequence
`SP3` with or after the multilevel format cutover to avoid a second Schema bump and a second
change to Terrace birth semantics.

**`R` is low-risk** (session-only reading, no format change), with two invariants: read the strip's
vertical origin from the Space's **own** `floor.elevation`, never `document.floor`; and refuse with
words on wall-less `SP3` Spaces.

---

## 7. Seams to build on (do not replace these)

Already multi-floor-shaped and cheap to generalise:

- `CompiledPhysicalWall.floorId` and all `CompiledQuery*` `floorId` fields; `CompilerSource.floors[]`;
  the compiler's existing `for (const [floorIndex, floorEntry] of source.floors.entries())` loop.
- `CompiledLayoutGeometry.floors[]` and `floorElevations(compiled)` in `evaluateLayoutSection`.
- `room/topology-components.ts` component keys by Junction ID (never coordinates) and the
  correspondence authorisation that keeps stacked Room identity stable.
- `queryFloorSupports`'s `scope.floorId` and per-floor witness separation (`choice.ts`).
- `layout.plan@1` retainer (`createPlanRetainer`, O(1) fork, `Plan (SL1)` 0.9–3.1 ms on 213 walls).
- Section evaluation memo (4-entry LRU, normalised reveal, `WeakMap` pick grid).
- F.1 `ReferenceLocation.layout-location { levelId, structureInstancePath }` and `FramePlacement.datumMeters`
  already defined and validated.
- `PlacementSupportEvidence` already emits per-witness `levelId` / `floorId`.
- `surfaceFinishes` + `applySurfaceLineage` need no schema change.
- `routeCrossesWall` already resolves per-wall datum.
- `LAYOUT_WORKING_LEVEL_INPUT` + `levelId` parameter already threaded through ~16 creation/deletion planners.

---

## 8. Performance — adopt vs. do not absorb

**Adopt up front (inexpensive, prevents an `O(building)` floor per edit):**

1. **Level-keyed broad phase.** Partition topology gates, `spacePlacementIssues`, `spaceAtPoint`,
   Plan candidates and compile reuse by `floorId`, plus a cheap `[bottomY, topY]` / slab-AABB
   reject before face generation. `FINDINGS.md:267–270, 298–306` shows scanning every entity for a
   one-cut operation is the dominant cost.
2. **Per-level `LayoutCompileReuse`.** Replace scalar `retainedFloor` with
   `Map<floorId, RetainedCompiledFloor>` and key each Wall/Room/Region on its own `floorId`
   (`reuse.ts:242`, `region-compile.ts:172–180`) so editing Level 2 reuses 100 % of Level 1.
3. **Per-elevation projection bounds with exact fallback.** Storeys at different Y have different
   px-per-metre scales; derive any 3D pick/snap bound from `ViewportEvaluation` for that level's
   plane, and fall back to exact ray–plane when `wMin <= 0` or edge-on. Never a heuristic multiplier
   (`section-pick.ts:79–174`, `395eacf1f`).
4. **Single-level bit-exact differential gate.** Prove a 1-level document under the multilevel
   schema produces `Object.is`-identical compiled Walls, Junctions, Rooms, Regions, `layout.plan@1`
   and `layout.section@1` versus the pre-multilevel baseline (`docs/README.md:98–100`, the `T-P1` /
   `T-R1` / `#458` precedent).

**Do not absorb (deferred SL work, independent of multilevel):** per-object cached 3D section
shells ("Plan A"); the unreviewed `convex + seam-union` occlusion predicate; the `mesh-plane-section`
cap-rebuild rewrite (owner-sanctioned off-frame); and the falsified directions (derived per-object
solids, incremental Section visibility, Liang–Barsky fast paths, allocation-free scratch classifier,
global layered 2D coverage).

---

## 9. What is unfinished — the actual WIP boundary

### Sub-agent coverage

| Agent | Transcript | State |
| --- | --- | --- |
| Orchestrator `bb822692` | `00-orchestrator.md` (2,484 lines) | Killed after receiving handoffs |
| T1 Programme & SL Analyst `1ab9ab62` | `01-…` (3,988 lines) | **Finished** |
| Historical Research & UX Researcher `65d607ac` | `02-…` (3,474 lines) | **Finished** |
| Editor Render/Stage/Authoring Auditor `9d993c29` | `03-…` (9,785 lines) | 214 steps, **429 at 18:18:47** — WIP handoff delivered |
| Core Packages & Codec Auditor `ad576e94` | `04-…` (10,109 lines) | 222 steps, **429 at 18:18:54** — WIP handoff delivered |

Both 429s fired in the same minute; the session was killed by plan quota, not by a technical
failure. Transcripts truncate tool output to 2,000 chars but keep thinking, tool calls and responses
verbatim; inter-agent messages are verbatim.

### Uninspected files, exactly as handed off

**Editor (`9d993c29` remaining):**

1. **Artwork** — `artwork/artwork-authoring.svelte.ts` (L172 `datumMeters`), `artwork-hanging.ts`
   (L60, L65 `eyeY = datumMeters + ARTWORK_EYE_LINE_METERS`), `ArtworkCard.svelte` (L47),
   `artwork-host.svelte.ts` (L36), `artwork-placement.ts`, `artwork-wall-move.ts`,
   `stage/route/stage-artwork-interaction.svelte.ts` (L256, 266, 310, 363).
2. **Light fixture mounting** — `adapters/light/light-placement-session.ts` (L100, 110, 202, 228,
   291, 401, 448, 455, 475, 486, 516), `light-gesture-session.ts` (L129, 136, 170, 187, 192),
   `light-guides.ts` (L90, 156, 162, 167), `light-marks.ts` (L28), `LightCardFields.svelte` (L98),
   `look/fixture-placement.ts`, `look/light-presentation.ts` (L132–161), `light-recipes.ts`,
   `light-aim.ts`, `aim-through-windows.ts`, `content/fixtures.ts`.
   **Open question flagged:** `queryOverheadSupports` / `overheadSupportSnapshotOf` appear to be
   called **nowhere in `apps/editor/src`** (only `layout-core` tests) — verify how ceiling lights
   actually mount.
3. **Finishes / Paint / Align** — `look/finish-authoring.svelte.ts` (L756, 839
   `levelId: snapshot.domain.layoutLevelId`), `finish-library.svelte.ts` (L675),
   `colour-coat-port.ts` (L62), `finish-card.svelte.ts`, `finish-align.svelte.ts`, `align-chart.ts`,
   `paint-pick.ts`, `stage/stage-painter.ts`, `StageFinishAlign.svelte`,
   `look/appearance/world-sample.ts` (L60–120), `look/sky/sky-host.svelte.ts` (L50).
4. **Shell / Index / camera / experience** — `integration-ownership.manifest.ts`;
   `workspace/{escape-ladder,region-ownership,lifecycle-order,protocol}.ts` and
   `workspace/host/workspace-host.svelte.ts` (L280, 341, 347, 487, 656) +
   `host/wiring/stage-region-models.svelte.ts` (L77); `world-toolbar/*`; `EditorCard/Head/HeadLocation/Index/IndexWorld`,
   `world-index-model.ts`, `index-labels.ts`; `stage-handles.ts`, `stage-session.ts`,
   `host-acceptance.ts`, `semantic-selection.ts` (L174 `layoutLevelId`), `selection-requalification.ts`,
   `route/stage-selection-view.ts` (L493 `Datum` fact), `route/stage-unfold-gestures.svelte.ts`
   (12 hits), `stage-input/keyboard/shell-commands/shell-selection/shell-state`;
   `experience/*` (controller L337–340, 373, 610, 811); `camera/editor-camera-framing*.ts`;
   plus the remaining gesture sessions (`wall-`, `junction-`, `curve-`, `round-room-`,
   `open-side-`, `room-gesture-session.ts`) and `adapters/scene/*` (`scene.adapter.ts`,
   `candidate-presenter.ts`, `group-preview.ts`, `upright-sheet.ts`, `object-mark-form-geometry.ts`,
   `object-card.ts`).

**Core / project-model (`ad576e94` remaining):**

1. `packages/project-model/src/**`: `f4/*` (`prepareIntent`, cross-domain layout+scene lineage,
   working-level/frame/target checks), `channels/*` (`layout.plan@1` / `layout.section@1`
   negotiation, `datumMeters` handoff), `units/*` (F.2 `ProjectEnvelope`,
   `LAYOUT_UNIT_FORMAT_VERSION`, digests, `validateLayoutUnit`, Camera/Experience planners),
   `program/**`, `save/**`, `scene-codec/**`, `materials/*`, `package-format.ts`, `package-sha.ts`.
2. `packages/camera-core/src/**`: viewport types/evaluate/intent/pose/projection/**rebase**/state,
   `navigation.ts`, `camera/{framing-guard,motion,paths,types}.ts`, `experience-controllers.ts`,
   `guide-time-map.ts` — plan/orthographic projection, cut-plane and `datumMeters` assumptions.
3. `packages/geometry-core/src/**`: verify Form evaluation is local-frame/level-independent.
4. `apps/api/{src,tests}/**`: starter templates (`floor: { id: 'floor' … }`), Save/Publish codec
   gates, DB columns, v12 fixtures.
5. `docs/reference/{architecture,layout,scene}.md` — contract text vs. landed code for F.1
   `LayoutLocation`, `FrameReference`, multilevel semantics.

### Open technical decisions nobody resolved

- Does `floors[]` replace `floor` in **format 13**, and what is the exact cutover/refusal story?
- Do `CompiledRoom`, `CompiledJunction`, `CompiledRegion` gain `floorId` (strongly implied by every
  finding above), and does `CompiledRegion` inherit `datumY` from its own level?
- Are **Structures** in the first delivery, or only Levels inside one implicit structure? The
  contract ratifies structures; no code exists.
- Does a level-elevation edit carry Scene objects (compound F.4) or disclose them as resting?
- Should `SP3`'s surface key be level-keyed now (recommended) or shipped then migrated?
- How are vertical voids/stairwells represented given `G1`'s no-holes rule?
- Camera: what is the datum transition rule when the active level changes, without violating
  `@portfolio/camera-core` authority (Invariant 1)?

---

## 10. Where to pick up

**Step 0 — rebase.** `git rebase origin/main` in the worktree (`#459` landed after the snapshot;
its P4/P5/P8/P9 surfaces are now authoritative, not a draft). Then re-read
`docs/plans/t2-look-atmosphere/production-foundation*` for the surface/enclosure/fixture contracts.

**Step 1 — close the audit (half a day).** Read only §9's remaining files. Everything else is
already line-audited; do not re-scan `layout-core` or the editor Stage/adapter core.

**Step 2 — run the decisive experiments the prompt demanded (none exist yet).** The eight the
mandate named, each as a disposable compiler-backed fixture:

1. Identical planar geometry at two elevations → does `arrange` keep two components and two Rooms?
2. Overlapping storeys with independent topology → identity stability across an edit.
3. Datum movement with source identity preserved → what moves, what strands.
4. Cross-level F.1 reference resolve + invalidation.
5. Floor support and overhead interference at a stacked `(x, z)`.
6. Sloped/gabled wall on a nonzero datum (`planFitWallsToRegion` with `floors[0]` removed).
7. Multilevel Section geometry and visibility (`floorElevations` already exists — extend, don't rewrite).
8. Compile reuse and invalidation across floors (`retainedFloor` → `Map<floorId, …>`).

Each should be a frozen-reference differential where existing single-level behaviour must not move.

**Step 3 — write the missing decisions down.** Sequencing (SP3/R before or after; multilevel before
or after Chopin), effort split into resolved engineering vs. remaining empirical uncertainty, and the
cross-track `#459` reconciliation. Nothing in the transcripts answers these; they are judgement calls,
not rediscoveries.

**Step 4 — write the blueprint.** One consolidated document under `docs/plans/`, `#459` clarity
standard, containing per PR: creator-visible outcome and exact scope; owning modules; authored vs.
derived representation and lifetimes; concrete types/algorithms/coordinate transforms/invariants;
planner and compiler integration; state transitions, invalidation, refusal, recovery; identity,
lineage, reference and Undo behaviour; codec changes and strict version cutover; dependencies and
parallelism; focused correctness tests and observable acceptance; explicit exclusions and
falsifiers. Budget splits are part of the scope, not an afterthought (§4H).

**Step 5 — suggested PR spine** (shape only; the audit supports it, the session never wrote it):
schema + codec 13 (`floors[]`, `floorId` on every entity, refusal/recovery) → compiled geometry and
cache floor-keying + bit-exact single-level differential → level-scoped topology/validation/queries →
F.1 resolution and Finish targets → Stage datum plumbing (the ~90-file `datumMeters` migration) +
StageMatGround/ground/plinth → Plan and Section per-level → level authoring UX (Index scope, Head
chip, Card actions, Height Sheet ticks) → Scene support and overhead → Visitor and release.

**Do not** start production implementation, merge the planning PR, or touch `broad-research/`
outside the session folder.

---

## 11. Evidence map

| File | Lines | What it is good for |
| --- | --- | --- |
| `README.md` | 13 | Agent/step index |
| `00-orchestrator.md` | 2,484 | The mandate (Step 0), repo orientation, worktree setup, thinking trace (steps 1–64), the kill |
| `01-t1-programme-and-sl-performance-analyst.md` | 3,988 | Slice ledger, `SP3`/`R` analysis, SL perf findings, adopt/don't-absorb list |
| `02-historical-research-and-ux-synthesis-researcher.md` | 3,474 | 8-model comparison, precedent mechanisms/failure modes, shell collisions, the 7 traps |
| `03-editor-render-stage-and-authoring-auditor.md` | 9,785 | Every `datumMeters`/`layoutLevelId` site in `apps/editor`, render/visitor ground bugs, budget ratchet |
| `04-core-packages-and-codec-single-level-auditor.md` | 10,109 | `layout-core` 100 % audit, `project-model` 65 %, file:line blocker matrix |
| `messages.md` | 763 | The four handoff reports verbatim + the two 429 notices. **Fastest read** |

**Caveats.** Tool output is truncated at 2,000 chars, so a file:line cited from a transcript was
verified by the sub-agent but not preserved in full here — re-open the file before relying on a
specific line. The session never wrote to the repo; the only commit on this branch is the transcript
extraction itself, and the worktree is otherwise clean. Nothing in this report is a measurement
produced by the session: all performance numbers are inherited from `#452`/`#458` and `p3-vellum`/`p3-depth`.
