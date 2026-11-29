# T1 Spatial World · multilevel foundation

**Status:** final blueprint for owner authorization. It is a multi-PR plan. Each implementation PR
needs its own authorization, and this document changes no production code. **Base:** `main` at
`b1a69eceb` (after #459). **Research input:** the #460 hand-off
(`broad-research/t1-multilevel-spatial-authoring-handoff.md`). This blueprint builds on its audit
and does not repeat it. **Companion:** the T2 [production foundation][t2-ml] holds the shared
contracts C1–C10 and the merge order. This file cites them and does not restate them.

**Evidence labels.**

- **[R]** ratified contract text or an owner ruling.
- **[V]** verified by a compiler-backed experiment at the [pinned commit][pin].
- **[A]** audit fact read from code at the base, with no experiment.
- **[P]** prescribed by this blueprint. Each [P] item is the single chosen direction.

[t2-ml]: ../t2-look-atmosphere/production-foundation.md#multilevel-compatibility-shared-with-t1
[pin]: https://github.com/Biskiq/spatial-sketch-editor/tree/b0f93c4fa4be84351ecb1a64fb7a1c60d06b5a16/packages/layout-core/tests/t1ml

## 1. Direction

**Owner rulings [R].**

- Level projection is the architecture.
- Multilevel is delivered concurrently with T2. The Chopin benchmark is single-level and
  independent: it is neither a prerequisite for multilevel nor held by it.
- The first delivery has one implicit Structure.
- Level elevations strictly increase within a Structure.
- Editing a Level's elevation can carry resting Scene content. The carry is explicit, previewed,
  one-shot and one Undo. Nothing follows a Level afterwards.
- Native slab holes, stairs and vertical portals are excluded.
- Switching Level keeps useful framing relative to the selected Level, through the existing Camera
  authority.
- SP3 keeps its intended expressive capabilities.

**The design [P].**

1. **Encoding.** Layout format 13 replaces the singular `floor` with `levels[]`. `levelId` is
   stored on Junctions, Regions and Layout Objects. Walls, Rooms and Openings derive their Level.
   A Layout Object's `position[1]` becomes floor-local, like `Wall.height` and Region `elevation`.
2. **Authoring through a projection.** Every existing planner, validator and compile runs unchanged
   on a single-level projection, which is today's document shape. `runLevelPlanner` projects, plans,
   splices and re-validates.
3. **One document gate.** `validateLayoutDocument` owns document-wide identity, references,
   derivation, per-level topology and cross-level Region overlap. The codec, project-model, editor
   acceptance and `runLevelPlanner` all call it. Preview and commit use one validated candidate.
4. **Cross-level reading.** Readers consume the merge of per-level compiles. Every floor-local value
   is lifted by its own subject's datum (C1).
5. **Capability gate.** Every product surface refuses a multi-Level document as
   `multilevel_unavailable` until the authoring PR. That PR lands after per-level Scene placement and
   Visitor grounds.

The experiments show why this is the smallest sound design. Stacked storeys keep independent
topology and identity. A datum move changes only derived world Y. A level-scoped edit evaluates only
that level. A one-level document projects to today's exact document and compile. No second
authority, evaluator or planner signature is needed.

**Sequencing [P].**

1. **ML0** lands first. It fixes single-level correctness and is the prerequisite for T2 P4, P8 and
   P9.
2. **R** (Unroll the room) lands whenever ready. It is independent of multilevel.
3. **SP3** lands whenever its design is ready, with its full capability on every Level (§9).
4. **ML1–ML8** run concurrently with T2 under C7's fixture serialization. This planning PR lands
   before T2 P2–P10 begin. T2 P1 (#461) continues.

| Evidence | Authority and scope |
| --- | --- |
| Ratified semantics [R] | [`layout.md` accepted future requirements](../../reference/layout.md#accepted-future-requirements): structure-local named datums, one base and one top per Wall, Rooms derive within a level context, floor steps belong to slabs, one-shot fits, "encodings remain proposals". F.1 `layout-location { levelId, structureInstancePath }` exists in `project-model/src/references/types.ts`. |
| Audit register [A] | #460 hand-off §7 A–H and §8, cited here as `§7C`, `§7E` and so on. §2.3 closes the hand-off's §14 coverage gaps. |
| Experiments [V] | Disposable compiler-backed fixtures at [`b0f93c4fa`][pin] in `packages/layout-core/tests/t1ml/`: 36 tests, every claim an assertion, no timing. They are removed in the following commit. |
| Accepted interaction evidence [R] | [`prototypes/p3-vellum`](../../../prototypes/README.md): "Add a floor above", the sheet as the working level, "A snap is only a position", and lifting a room on stilts needing real levels. |
| Benchmark scope [A] | `git show 74874388a^:apps/museum/src/lib/content/chopin-project.json`: one floor, elevation 0, height 4.2, seven rooms. |
| Concurrent work [A] | T2 P1 is open as #461. It touches `workspace-host.svelte.ts`, `project-session.svelte.ts`, `stage-adapter-host.ts` and the finish-authoring modules. |

## 2. Evidence

### 2.1 Experiments

The harness [`ml-harness.ts`][pin] simulates the encoding: `levelIndex`, `projectLevel`,
`spliceLevel`, `liftSingleLevel`, `compileLevels`, `globalIssues`, `worldRegionOverlaps`,
`overheadProposed`, `carryPartition` and `stableProjector`. It drives the real layout-core planners,
compiler, Plan and Section evaluators and support queries.

| # | Question | Result | Consequence |
| --- | --- | --- | --- |
| X0 | Are `CompiledSolidSpan` / `CompiledWallSection` `bottomY/topY` world or floor-local? | **[V] Floor-local.** Spans and sections are identical at elevation 0 and 3.5, with bands `0..3` and `2.1..3` for a door Wall. Wall and Junction `bounds3` Y is `[3.5, 6.5]` and Room floor/ceiling is `[3.5, 6.5]`, so those are world. `routeCrossesWall` at datum 3.5 crosses `R-w0` once at y = 4.5 and nothing at y = 1.0. | `adapters/scene/support-occlusion.ts` passes floor-local span Y as world: a latent S1 for any document with `floor.elevation ≠ 0`. It is reachable only through the codec today. Fixed in ML0. |
| E1 | Identical rectangles at 0 and 3.5 | **[V]** The flat encoding admits both and puts both Rooms at datum 0. Under projection each level validates alone. The merge has unique ids, Rooms at (0, 3) and (3.5, 6.5) and correct Wall `floorId`. A Wall whose Junctions sit on two levels is refused as `wall_spans_levels`. | Discrete `levelId` keys planarity. The p3-vellum continuous-elevation falsification (#460 §5.1) stands. |
| E2 | Draw over a lower Room | **[V]** A stroke on the level-1 projection leaves every level-0 record `Object.is`-identical and the level-0 compile unchanged. Splicing restores identity. In the flat encoding a free stroke across the Room adds walls (4 → 5) and new Junctions without dividing the Room, because the crossing gate is component-scoped. E2b: `planWallChain` joins only through explicit `endpointJunctionSnaps`; an unsnapped coincident corner never joins. | Cross-level joins can only come from editor candidate sets, which become level-scoped (ML5a). Snaps to another level are position-only. |
| E3 | Move a level datum by +0.5 m | **[V]** Authored arrays are unchanged by reference. Level 0 compiles identically. Level-1 spans and sections are identical, `bounds3` ΔY is exactly 0.5 and Room floor and ceiling move +0.5. | Level elevation is absolute world Y. Moving one Level never cascades. |
| E4 | Cross-level F.1 reference | **[A]** `layout-location.levelId` exists and is validated. `unit-resolution.ts:237–251` refuses every `levelId ≠ floor.id`, and so do finish targets (`targets.ts:502`, `register.ts:282`). `channels/negotiate.ts` already compares `levelId`. | No reference encoding change and no Scene bump. Resolution compares the subject's derived level (ML3). |
| E5 | Support at one (x, z) under two storeys | **[V]** Unscoped `queryFloorSupports` returns floors at 0 and 3.5; scoped to `level-1` it returns 3.5 only. `queryOverheadSupports` from y = 1 returns the 3.0 lid first; from y = 4.5 it returns 6.5. | Support is scoped by level alone (C3). Nearest-above already works on merged geometry. |
| E6 | Gable roof fit on a +3.5 m datum | **[V]** Both fit directions write the same floor-relative elevation and Wall heights and rises at datums 0 and 3.5, within 1e-12. | The #460 "6.5 m roof writes 10.0" defect cannot occur under projection. Fits are compared within 1e-12. |
| E7 | Section through two storeys | **[V]** Cut faces: level 0 at [0, 3], level 1 at [3.5, 6.5], for Walls and Rooms. | Section consumes merged geometry. Dimensions and Wall bottom faces are [A] S2 (ML3). |
| E8 | Three storeys × 400 Walls | **[V]** Deterministic counters, no timing. Per-level spans and sections equal the flat compile, and `bounds3` is offset by exactly the datum. A one-Wall edit in the flat 1200-Wall session evaluates 1 Wall, reuses 1199 and makes 2700 signature visits. The same edit in the level-2 session evaluates 1 Wall, 1 Opening, 2 Junctions and 1 Room, reuses 399 Walls, 398 Junctions and 99 Rooms, and makes 900 visits. Other sessions' counters are unchanged. Naive re-projection creates new Junction objects with the same counters. A strip cache keeps record identity. | One `LayoutCompileReuse` per level. `reuse.ts` needs no change. Acceptance uses counters only. |
| P1 | Plan on merged geometry | **[V]** Lifting every candidate by the viewer's datum marks every storey's Walls `cut` at datum 3.5 and at datum 0. Evaluating only the level-1 subset is clean, but it cannot show a lower double-height Wall that rises through the upper cut. | Plan takes merged input with subject-datum lifting, a world cut and level-scoped picking (§5.5). |
| G0 | One-level differential gate | **[V]** `projectLevel(liftSingleLevel(doc))` deep-equals the format-12 document, and the compile hash is identical at 0, 3.5 and −2.75. | Single-level behaviour is held exactly through the cutover (§3.4 for Objects). |
| R1 | Identity across projection and splice | **[V]** A duplicate Region id on two levels passes both per-level validations; only the document gate reports `duplicate_id`. A cross-family duplicate (a level-1 Region named like a level-0 Wall) is also caught. Ids captured by a level planner pass the document gate. `withLayoutIdentity` run on the level-1 projection prunes the ledger to that level's records (`['L1-room']`); a splice that keeps the stored ledger preserves it. | Identity and the ledger are document-scoped (§4.3). |
| R2 | Cross-level Region overlap | **[V]** The world-band check agrees with same-level `regionGeometryIssues`. With levels at 0, 3.5 and 7, a level-0 gable roof (elevation 3.2, thickness 0.2, rise 4.5) overlaps a level-2 platform. An adjacent-only check misses it; the full check reports `platform`/`roof`. Lowering level 1 to 3.4 makes a level-1 deck overlap a level-0 ceiling, refused by the same check. | G5 runs over every intersecting world band (§5.3). A datum edit is refused by the same gate. |
| R3 | Layout Object ownership | **[V]** A level-1 Object's world AABB Y is `[3.5, 4]`. Raising the datum 0.5 moves it with the same `objects` array. A `roomId` on another level reads as `missing_reference` inside the projection but `cross_level_reference` in the document gate. A round trip keeps the level-relative Y. | Ownership is explicit and Y is floor-local (§3.2). |
| R4 | Overhead under storeys | **[V]** Under an open-to-sky lower Room, today's query returns 6.5 (the upper lid); with Room-floor undersides it returns 3.5. A closed lower Room returns its lid at 3. A mezzanine floor Region at 1.5 (thickness 0.2): today 3, proposed 1.3; from above it, 3. A double-height hall with 7 m Walls and a level-1 gallery: 7 in the void, 3.5 under the gallery. | Upper floors and floor Regions are overhead hosts (§5.4). |
| R5 | Carry eligibility | **[V]** Level 1 is edited. Carried: a bench on the level-1 floor, a statue on a level-1 dais, a vase on the statue. Staying: a table on the level-0 floor (`rests-on-another-level`), a hovering drone (`not-resting`), an urn on the bust (`rests-on-content-that-stays`), and a bust touching both the level-1 floor and a level-0 plinth top at 3.5 (`also-rests-on-another-level`). | Deterministic partition (§6.7). |
| R6 | Level order | **[V]** Equal or descending elevations are refused as `level_order`. | Stored order is elevation order. |
| R0 | Regression | **[V]** A single-level compile has no blocking issues. | – |

**Carried as empirical risk:**

- editor frame cost of merged readers at the `large` tier;
- Paper Plan and room-label cost with several levels;
- the Section `O(document)` floor (#460 §5.3) on merged geometry;
- creator comprehension of level switching, which ML7's acceptance observes.

ML2, ML5 and ML7 record counters and captures for these. No PR has a wall-clock pass/fail threshold.

### 2.2 Conventions

1. **Floor-local values [V] X0, R3.** Wall solid spans and sections, `Wall.height`,
   `Opening.sillHeight` and head, Region `elevation` and, from format 13, Layout Object
   `position[1]` are relative to the subject's Level datum. Every other compiled coordinate is world.
2. **Subject datum [P] (C1), backed by [V] P1, E7.**
   - A floor-local value is lifted only by `floorDatumOf(compiled, subject.floorId)`.
   - The active Level's datum is a view fact. It sets the Plan cut, the Height Sheet, the working
     plane of new records and Camera working planes.
   - A Scene entity carries no level. Its subject datum is the Level of the scoped support under it
     (C3, C10).
   - A `test:arch` ratchet lists the modules allowed to read `domain.datumMeters`. It is shrink-only,
     like `budgets.json`.
3. **Negative-query invalidation [P], backed by [V] E2, E8.**
   - Every topology gate, certificate, index and reuse entry lives inside one level's projection,
     compile and session. An insertion on level B cannot invalidate a cached "no conflict" on level A.
   - The document gate's cross-level checks (ids, references, G5) run against a per-document index
     that changes when any level changes.
   - Cross-level readers (support, overhead, route-wall, Section, the Plan trace) are functions of the
     merged generation.
   - An arch test forbids a cache keyed by a level-local generation from answering a cross-level
     query.
4. **Naming [P].** The authored field is `levelId`, matching F.1 and `LAYOUT_WORKING_LEVEL_INPUT`.
   Compiled records keep `floorId`, documented as the Level id. `CompiledFloor` is a compiled Level.
5. **Region elevation [A].** The code is floor-relative (`wall/types.ts:455`). `layout.md` "records
   the slab's world elevation" is contract drift. ML1 corrects the text.

### 2.3 Audit coverage closed (#460 §14)

| Area | Finding | Lands in |
| --- | --- | --- |
| Artwork | **[A]** `artworkHangingGuides(scene, candidate, datumMeters)` places the eye line at `datumMeters + 1.5`. Callers pass `domain.datumMeters` (`artwork-host.svelte.ts:36`, `stage-artwork-interaction.svelte.ts`). `ArtworkCard.svelte:47,74` Height is relative to the active datum. | Host Wall's datum: T2 P9 (C1). Readouts: ML5b |
| Light fixtures | **[A]** `light-guides.ts:90–167`, `light-gesture-session.ts:129–192`, `light-placement-session.ts:100–486` and `LightCardFields.svelte:98` use the active datum. Ceiling fixtures mount through project-model `group-copy.ts:203` → `queryOverheadSupports`. | Overhead: C4. Readouts: ML5b |
| Finishes | **[A]** Finish authoring passes `levelId: snapshot.domain.layoutLevelId`. Targets compare with `layout.floor.id`. Storage keys on document-unique ids. | ML3 derived-level check |
| Shell, Index, Experience | **[A]** `WorldScope = 'project' \| 'free' \| room:${id}` is navigation-only (`world-index-model.ts`). `source-admission.ts:130–131` is the single origin of `layoutLevelId` and `datumMeters`, read by 57 editor files. The Experience eye height is active datum + `eyeHeightMetres` (`experience-view-authoring.ts:337`). | ML5a read model; ML7 Index |
| camera-core | **[A]** No level concept. `WorkingPlane.datumMeters` comes from the plane owner. `lift {deltaMeters}` is instant (`intent.ts:377`). `set-view {transition: true}` and `face` share one in-place transition. `projectWorld` exists in `viewport/projection.ts`. | ML5a: `lift.transition` and a pure in-view helper |
| Visitor | **[A]** Visitor movement is View stepping and look-around, not floor walking. `VisitorLayoutShell.svelte:76–82` already lifts Openings by each Wall's own floor datum. | Grounds only (ML6) |
| geometry-core | **[A]** Form evaluation is local-frame. | None |
| project-model | **[A]** `LAYOUT_UNIT_FORMAT_VERSION = LAYOUT_WALL_FIRST_FORMAT_VERSION`. The package manifest comment "current 8" is stale. `place-object.ts:312` already emits per-witness `levelId`. | ML1 |
| API | **[A]** Save and Load validate through project-model (`project-lifecycle.ts:179,254`, `routes/projects.ts:116`). Image repair (`image-repair/repair.ts:81`) and visitor reads (`public-release-client.ts:392`) do too. Publish refuses `prepared-reader-required` (`routes/publications.ts:49`). | ML1 gate; ML7 lift |
| Singular-floor readers | **[A]** 56 production files read `.floor.{id,elevation,name}` (33 layout-core, 21 editor, 3 project-model). Six production reads of `floors[0]` in five files, plus two diagnostic path strings. 75 files hold `floor: {` literals. | Inside a projection they are unchanged. Only cross-level consumers move. |
| Room duplicate | **[A]** `plan/duplicate/rooms.ts` `cloneRoomEnclosure` is the one clone and remap implementation. `duplicateRoomSurfaceLineage` carries Wall-side, floor and lid Finishes. | Reused by Add a floor above (ML4) |
| Stage keys | **[A]** `stage-input.ts` `stageKeyAction` is the one keyboard map. PageUp/PageDown are used only inside focused Sky and Guide-track controls. | ML7 Level keys |

## 3. Authored model [P]

### 3.1 Layout format 13

```ts
type LayoutLevel = { id: string; name: string; elevation: number }; // world metres of the datum
type LayoutDocument = Brand<{                        // the stored Layout unit, never a projection
  units: 'meters'; formatVersion: 13;
  levels: LayoutLevel[];                             // ≥ 1, strictly increasing elevation
  junctions: (LayoutJunction & { levelId: string })[];
  walls: LayoutWall[];                               // level = both Junctions' level
  rooms: LayoutWallFirstRoom[];                      // level = boundary Walls' / virtual edges' level
  openings: LayoutWallOpening[];                     // level = host Wall's level
  objects: (LayoutObject & { levelId: string })[];   // position[1] is floor-local
  regions: (LayoutRegion & { levelId: string })[];   // elevation is floor-local
  identity?: LayoutIdentityLedger;                   // document-scoped
}, 'LayoutDocument'>;
type LayoutLevelDocument = /* today's LayoutDocumentWallFirst: `floor` is the Level */;
```

**Why these fields carry `levelId`.**

- [R] "each structure has its own Junctions and datums".
- A Wall's level is fixed by its Junctions; storing it again would add a contradiction state.
- Regions have no Junctions.
- Layout Objects need explicit ownership. Ownership through `roomId` fails for unroomed Objects, and
  "unroomed Objects belong to the lowest Level" is a hidden rule that breaks when a Level is added
  below. `levelId` is required, and a `roomId` must name a Room on the same Level.

**Level order.** Stored order is strictly increasing elevation. The codec refuses ties and inversions
as `level_order`. A Level never passes a neighbour; reordering does not exist.

### 3.2 Layout Objects

- `levelId` is required. `roomId`, when present, names a Room on the same Level, else
  `cross_level_reference`.
- `position[1]` is floor-local. The compiler lifts it in `geometry/objects.ts` by the projection's
  `floor.elevation`, exactly as Wall spans are lifted downstream. The projection does not transform
  Objects, so splice is a pure replacement and an untouched Object is never rewritten.
- A datum edit moves the Level's Objects with no authored change (R3).
- The format-13 fixture lift subtracts the floor elevation from each Object's Y once.

### 3.3 Lifetimes

`levelIndexOf(document)`, projections and per-level compiled results are derived, memoised by
document or record identity, and never serialized (Invariant 3). Selection, the active Level and the
Plan or Section context are session state.

### 3.4 Single-level differential (G0)

- Every product-written project has elevation 0. For those, projection deep-equals the format-12
  document, and compile, Plan and Section are byte-identical, apart from the additive compiled
  `floorId` fields from ML0.
- For codec-admitted fixtures with a nonzero elevation, Layout Object Y passes through
  `e + (y − e)`. Those fixtures compare Object positions and compiled Object bounds within 1e-12 m,
  following the E6 precedent. Everything else stays byte-identical.

## 4. The document gate and atomic acceptance [P]

### 4.1 `validateLayoutDocument`

One layout-core function, run in this order. Each step runs only when the earlier steps pass, so a
refusal names its first cause.

1. **Shape.** Codec structure.
2. **Levels.** `empty_levels`; `level_order`; elevation within ±1000 m (#460 §7A S2).
3. **Identity.** `duplicate_id` across `levels` and every record family, Objects included.
4. **References.**
   - `missing_reference` for an unknown `levelId`.
   - `cross_level_reference` for an Object `roomId`, an Opening `connectsRoomIds` entry, or an SP3
     Room↔Region relation whose target is on another Level.
5. **Derivation.** `wall_spans_levels`; `space_spans_levels` (Room boundary Walls, virtual-edge
   Junctions and SP3 floor Region must agree).
6. **Per-level topology.** Each projection passes today's `validateWallFirstLayoutDocument` and
   `validateWallFirstTopology` unchanged.
7. **Cross-level Region overlap.** The world-band G5 check (§5.3), refused as `region_overlap` with
   both Region ids and Levels.

Callers:

- the layout-core codec after parsing;
- project-model `validateLayoutPayload`, followed by the capability gate (§7);
- editor acceptance, through the Stage candidate-to-acceptance path;
- `runLevelPlanner` after every splice.

### 4.2 Incremental use

`runLevelPlanner(doc, levelId, plan)` projects, runs the planner, splices, then runs the gate
incrementally:

- unchanged levels reuse their step 6 result by projection identity;
- steps 3, 4 and 7 test only the edited level's records against a per-document index of ids,
  references and Region bands;
- a datum or name edit re-runs steps 2 and 7 for that Level.

A differential test holds incremental and full results equal over a fixed list of edits: add,
remove, re-level, duplicate id, cross-level reference, datum edit into overlap.

### 4.3 Identity

- Captured ids stay `${seed}.${nonce}` (`plan/id-capture.ts`). Occupancy stays a refusal. After the
  splice, step 3 checks captured ids against the whole document.
- `withLayoutIdentity`, `promoteLayoutIdentity`, `resolveLayoutIdentity` and
  `layoutIdentityIsComplete` accept only the branded `LayoutDocument`. Passing a
  `LayoutLevelDocument` is a type error, because `resolveLayoutIdentity` prunes entries that are not
  live in its input (R1).
- A projection carries the stored ledger as a read-only value. `spliceLevel` ignores `view.identity`
  and keeps the stored ledger.
- `parseIdentityLedger` keeps its current behaviour (no cross-check of records).

### 4.4 Preview and commit

- An operation produces one candidate: the spliced `LayoutDocument`, plus Scene operations for a
  compound edit.
- The gate runs on the candidate before it is shown. A refused candidate shows its refusal and never
  previews an invalid state.
- Commit accepts the identical candidate object through the existing Stage candidate-to-acceptance
  path, stamped with the project/session epoch and accepted revision.
- Each accepted operation is one Undo. A compound Layout + Scene edit composes through F.4 with
  `writes: ['layout', 'scene']`.

## 5. Compile and cross-level readers [P]

### 5.1 Compile, merge, reuse

`compileLayoutDocument(doc, sessions)`:

1. For each Level in order, compile `projectLevel(doc, id)` through
   `compileWallFirstLayoutGeometry` with that Level's `LayoutCompileReuse`.
2. Reuse the prior per-level result whole when the projection is the same object.
3. Merge:
   - concatenate `floors`, `rooms`, `walls`, `junctions`, `regions`, `objects` and every `queries`
     family in level order;
   - union `bounds`;
   - merged `generationId` = digest of the ordered per-level generations;
   - issues concatenated, each with the Level in its path.

The delta world (`geometry/delta/*`) runs per level session. The editor's runtime compile host owns
`Map<levelId, LayoutCompileReuse>` and prunes sessions for removed Levels.

### 5.2 Readers

| Reader | Rule |
| --- | --- |
| `queryFloorSupports` | Scoped by `scope.floorId` (C3). |
| `queryOverheadSupports` | Nearest above over the extended candidates (§5.4). The `floors[0]` fallback is `contradictory-support-facts` (ML0). |
| `routeCrossesWall`, `evaluateLayoutSection` | Per-Wall datum (existing). Section dimensions and Wall bottom faces lift by subject datum (ML3). |
| `evaluateLayoutPlan` | Merged input, world cut, level-scoped picking (§5.5). |
| F.1 resolution, finish targets | Compare the subject's derived Level (ML3). |
| `restSupport` | At-or-below the subject (ML3). |
| Pick and snap candidate sets | Plan: active Level's Layout subjects. 3D: every visible subject (C10). |

### 5.3 Cross-level Region overlap (G5 in world bands)

- Every Region gets a world band, `regionVerticalBand(region)` plus its Level datum.
- A sweep over band bottoms, then a footprint AABB test, yields candidate pairs from **all** Levels.
  Adjacency is not assumed (R2).
- The narrow phase is today's `polygonsShareInteriorArea` with `LAYOUT_GEOMETRY_EPSILON`.
- **Mirror principle.** Cross-level admission equals same-level admission. The band stays
  conservative for sloped forms, as same-level G5 is today. Walls through slabs, crossing Walls on
  different Levels and enclosed Room overlap stay admitted.
- An exact narrow phase for sloped slabs is a T1 follow-up that changes same-level and cross-level G5
  together (§12).

### 5.4 Overhead hosts

Candidates for `queryOverheadSupports`, nearest above wins:

- closed Room lids (existing);
- overhead-Region undersides (existing);
- **Room-floor undersides** on every Level: a zero-thickness soffit at the Room's world floor;
- **floor-Region undersides**: top minus thickness.

`overheadHostFacets(compiled, witness)` (C4) returns the facets of each kind.

**Soffit representation.**

- The representation emits a downward-facing soffit mesh for every Room floor that has a Level
  below it. The soffit is what makes an upper floor visible from beneath an open-to-sky Room or a
  double-height void.
- The soffit is a derived, non-paintable surface, like a Region `edge`. It uses the unassigned-lid
  appearance.
- It is depth-biased behind coincident downward Layout faces, so a lower closed Room's paintable lid
  at the same height always wins.
- It receives shadow under T2 P6's ceiling rule and casts under the Room floor's existing policy.
- A paintable soffit needs a new surface reference and Scene keys. It is a follow-up (§12).

### 5.5 Plan

| Element | Rule |
| --- | --- |
| Input | Merged compiled geometry. Floor-local values lift by subject datum. |
| Cut | World plane at active datum + Height Sheet height. Depth reaches down to the active datum. |
| Active Level | Paper `cut`/`projected` hierarchy at full strength; pickable and snappable. |
| Other Levels crossing the cut | Lower double-height Walls and tall Regions draw as `cut` in Paper's quieter context weight. Never pickable. Snaps are position-only. |
| Level directly below | A hairline trace of its own Plan at its datum + the same height. Never pickable. Snaps are position-only and never create Junction joins (E2b). |
| Levels above the cut | Not drawn. |
| Colour | Monochrome hierarchy only, no hue. |

## 6. Experience [P]

The interaction model is resolved here, so ML5 needs no separate design gate. The surfaces reuse the
shell landmarks in [design-system.md](../../design-system.md) and the accepted Vellum interaction
evidence.

### 6.1 The active Level

- The active Level is an editor session fact. It is never persisted or undone.
- It sets where Ink draws new architecture, what Plan cuts and picks, and the Height Sheet datum.
- **On open:** the Level whose elevation is nearest 0, the lower one on a tie.
- **When removed** (Delete or Undo of Add): the nearest remaining Level, the lower one on a tie.

### 6.2 The Level control

- **Place.** A `Level ▾` segment in the Stage viewing bar (`StageDraftingControl.svelte`),
  immediately right of `[3D | Plan]`. It shows the active Level's name, truncated at 14 characters
  with the full name as its accessible label. At ≤820 px it uses the existing `.short` label: the
  Level's 1-based position from the lowest (`L2`). Coarse pointers keep 44 px targets.
- **Visibility.** Shown in World whenever the capability gate is lifted, including single-level
  projects, because it is where a creator adds a Level.
- **Menu.** Levels listed top-down, each with name and elevation (`Level 2 · 3.50 m`); the active one
  checked. Below them: `Add level above`, `Add level below`. When a Level above overlaps the active
  Level's footprint and the reading is 3D, the menu adds `Cut above <name>` (§6.10).
- **Keys.** `stageKeyAction` gains `{ kind: 'level', step: 1 | -1 }` for PageUp/PageDown. It is
  ignored when the text-entry guard applies, when the event target has `role="slider"`, or when the
  event is `defaultPrevented`, so the focused Sky and Guide-track controls keep their keys.
- **Find** indexes Levels by name. Choosing one is an explicit switch.
- **Announcement.** A polite live region says `Level: Level 2, 3.50 m`.

### 6.3 Switching and Camera

**Explicit switch** (Level menu, PageUp/PageDown, Find, Card `Go to level`) from Level A to B:

- **3D.** Issue camera-core `lift { deltaMeters: datum(B) − datum(A), transition: true }`.
  - ML5a adds `transition?: boolean` to `lift`. With `true` it uses the existing in-place transition
    that `face` and `set-view` use, so no new interpolation exists.
  - The host's existing reduced-motion rule cuts to the endpoint.
  - If no part of B's compiled bounds would be in view after the lift, issue camera-core `fit` on
    B's bounds instead.
  - The in-view test is a new pure camera-core helper beside `projectWorld`. It projects the
    corners of a world box through the would-be pose and tests overlap with the viewport.
- **Plan.** Lift instantly, keeping XZ and zoom. The Plan cut moves to B's datum + Sheet height. The
  same fit rule applies to B's footprint.
- The host re-supplies the working plane at B's datum. A live Slice Level cut keeps its height above
  the new datum.

**Implicit activation.** Selecting a Layout subject on another Level, by 3D pick, Index, Find or
Undo/Redo selection restore, makes its Level active. The camera does not move. Selecting a Scene
entity never changes the active Level.

Exact pose and FOV evaluation stay in camera-core (Invariant 1).

### 6.4 Index

- With two or more Levels, the project scope groups Room contexts under Level headings, top-down,
  matching the Level menu. Crumbs read `Project › Level 2 › Gallery`. With one Level the Index is
  unchanged.
- A Level heading row selects the Level and opens its Card. That is implicit activation.
- Index scope stays a navigation projection. It never changes source, selection or Camera on its
  own.
- The collapsed Index location in the Head shows the same crumbs.

### 6.5 Level Card

`layoutSubjectOf` admits a Level subject. Its Card replaces the disabled base placeholder at
`LayoutCardFields.svelte:616–621`.

| Field | Behaviour |
| --- | --- |
| Name | Text. An empty name is refused. Duplicate names are allowed; ids stay unique. |
| Elevation | World metres, 0.01 m display. Editing previews the Level's move and the carry (§6.7). |
| Height to level above | Readout of the next datum minus this one. Absent on the top Level. |
| Contents | Counts of Rooms, Walls, Openings and Regions. |
| Actions | `Go to level` (explicit switch), `Add level above`, `Add level below`, `Delete level`. |

### 6.6 Adding Levels

**Add level above or below** (Level menu or Card): one Layout write, one Undo, then an explicit
switch to the new Level.

- Storey height H on the source Level: the largest compiled Room `ceilingElevation − datum`; else
  the largest Wall height; else the Wall creation default.
- Above: datum + H. Below: datum − H.
- If that meets or passes a neighbour, use the midpoint between the source and that neighbour,
  rounded to 0.01 m.
- Outside ±1000 m it is refused.
- Name: the next unused `Level N`, starting at the new Level count. The starter's single `Floor`
  keeps its name.

**Room → Add a floor above** (Room Card; accepted Vellum evidence). This is the main path to a second
storey.

- Target elevation E is the Room's compiled `ceilingElevation`. A Level within 1 mm of E is reused.
  Otherwise a Level is inserted at E, keeping strict order.
- The Room enclosure is cloned onto the target Level through `cloneRoomEnclosure`, with delta (0, 0)
  and a copy policy that omits Openings and associated Objects.
  - Boundary Walls keep centerline kind, thickness and height.
  - The new Room keeps the source's overhead kind and takes the default name a newly drawn Room
    gets.
  - `duplicateRoomSurfaceLineage` carries Wall-side, floor and lid Finishes, so the storey matches
    the one below.
  - Nothing stays linked afterwards.
- **An overhead Region over the Room** (its band overlaps the new storey and its footprint
  intersects the Room) gets a choice in the preview:
  - `Lift it onto the new storey` re-assigns its `levelId`. Its floor-relative elevation is
    unchanged, so it sits on the copied Walls exactly as it sat on the originals. This is the default
    when the Region's footprint lies inside the Room's floor polygon (`polygonContainsPolygon`).
  - `Leave it where it is` keeps it. This is the default otherwise, for example a roof spanning
    other Rooms.
- One Layout planner, one candidate, one Undo. The new Room is selected and its Level becomes active
  through an explicit switch.

### 6.7 Editing a Level's elevation and carrying

**Preview.** Editing Elevation previews the Level's architecture, Regions and Layout Objects at the
new datum. Those move because they are floor-local. A `Carry what rests on it` toggle appears when
at least one Scene root is eligible. It is on by default: leaving resting content behind would bury
it in a raised floor or leave it floating under a lowered one. The disclosure line reads
`Carries 12 · 3 stay`, and expands to name what stays and why.

**Eligibility** (project-model carry planner, deterministic from accepted geometry):

- A root's supports are every unscoped floor-support candidate at its footprint samples within the
  floor-support rest tolerance of its base, plus any root whose top is within that tolerance under
  it.
- **Carried** when every support is on the edited Level: its floor, one of its Region tops, or
  another carried root. The rule is applied transitively up a stack.
- **Also carried:** Artwork whose back lies on a Wall side of the edited Level, by the same predicate
  as Artwork wall placement; and entities mounted on an overhead host of the edited Level (lid,
  soffit or Region underside).

**What stays, with copy:**

| Reason | Copy |
| --- | --- |
| `rests-on-another-level` | "Rests on Floor" |
| `also-rests-on-another-level` | "Also rests on Floor" |
| `rests-on-content-that-stays` | "Rests on Plinth, which stays" |
| `not-resting` | "Not resting on this level" (listed only when its base lies in the Level's band and footprint) |
| Free Lights and Experience Views | "Lights and Views keep their position" (count) |

**Rules.**

- Carrying never refuses. Ineligible content stays and is disclosed.
- Only the Layout gate refuses: `level_order` ("Level 2 must stay between Floor (0.00 m) and
  Level 3 (7.00 m)"), the elevation range, or `region_overlap` ("At 3.40 m, Deck on Level 2 would
  overlap Ceiling on Floor").
- Commit is one F.4 compound operation: layout-core `planSetLevelElevation` plus the Scene
  translations. One Undo restores both units.
- With the toggle off, only Layout moves. The Undo label states which it was.

### 6.8 Deleting a Level

- Empty: deleted at once, one Undo.
- Not empty: a confirmation names the counts, "Delete Level 2 and its 3 rooms, 14 walls and 2
  regions? 8 things resting on it stay where they are." with `Delete level and contents` and
  `Cancel`. One Undo restores everything, including Finish assignments that the existing lineage
  rules pruned.
- The last Level cannot be deleted. The action is disabled with "A project keeps at least one level".

### 6.9 Plan

§5.5 is the rendering contract. The creator sees the active Level at full weight. Lower double-height
Walls show as context, not selectable. The Level below shows as a faint trace to align to. A trace
snap is a position, never a join.

### 6.10 3D

- All Levels are visible. Any visible subject is pickable. Ink draws on the active Level.
- Working inside a lower storey uses the existing Slice Level cut, armed from `Cut above <name>` in
  the Level menu, Build or Find. It cuts at active datum + Sheet height with depth to the floor. Its
  `Put back` is unchanged. No new hide-levels mode exists.
- Display grounds (`StageMatGround`, `WorldEnvironment`) sit at the lowest Level's datum and do not
  depth-write over storeys.

### 6.11 Height Sheet

- Height stays metres above the active datum, clamped at ≥ 0.
- Ticks gain a `'level'` kind at the next Level up (its datum minus the active datum), labelled with
  its name.
- The Sheet stays session-only. It never arms Ink or authors a Level.

### 6.12 Scene placement and Visitor

- New Scene placement uses the `floorId` of the pointer-resolved support (C10). In Plan, placement is
  scoped to the active Level's supports.
- Ceiling fixtures mount on the nearest overhead host above their floor support (C4).
- Visitor and Preview reach upper storeys through Camera Views. Visitor movement is View stepping and
  look-around, so it needs no stairs. The ground plinth sits at the lowest datum.

### 6.13 Failure states

| Situation | Behaviour |
| --- | --- |
| Datum edit passes a neighbour | Inline field error with the bounding Levels; the preview holds the last valid elevation; commit is disabled. |
| Datum edit creates a Region overlap | Refusal naming both Regions and Levels; no commit. |
| Add a floor above: Room not bounded by Walls | "Add a floor above needs a room bounded by walls." |
| Add a floor above: target Level already has Walls along the outline | The per-level topology gate refuses: "Level 2 already has walls along Gallery's outline." |
| Add above/below outside ±1000 m | "Levels stay within ±1000 m." |
| Multi-Level project before ML7 | `multilevel_unavailable`: "This project has more than one level, which this version can't open yet." No product path can write one. |
| Cross-level reference to a deleted Level | F.1 resolves `missing`, with the reason. |

## 7. Capability gate and intermediate admission [P]

- project-model holds the production constant `ADMITTED_LAYOUT_CAPABILITIES = { multilevel: false }`.
  `validateLayoutPayload` refuses `levels.length > 1` as `multilevel_unavailable` while it is false.
  It is a constant, not a test seam.
- That one check covers Editor admission, Save and Load, image repair and visitor reads (§2.3).
  Publish stays refused globally as `prepared-reader-required`. When T4's prepared reader lifts that,
  its fixtures include a two-Level project.
- The layout-core codec and document gate admit multi-Level documents from ML1. Tests before ML7
  call layout-core, project-model planners and editor modules directly with constructed multi-Level
  reads, below admission.
- ML7 sets the constant to `true` once ML4, ML5 and ML6 have landed. Its tests cover every surface:
  API Save and Load of a two-Level project (zero-skip `test:api`), image repair, visitor read, and
  editor admission.
- Every PR before ML7 keeps single-level behaviour exactly (G0) and proves that a two-Level Save is
  refused.

## 8. Implementation sequence [P]

**Rules for every PR.**

- One Layout format change (ML1). Every other PR is format-neutral.
- G0 stays green.
- Split zero-headroom files before adding lines (#460 §7H).
- `npm run test:arch`, scoped vitest groups run one at a time, and the API gates wherever shared
  codecs move.
- Acceptance uses assertions and deterministic counters. No PR has a wall-clock pass/fail threshold.

| PR | Outcome | Size | Depends on | Review |
| --- | --- | --- | --- | --- |
| ML0 · Floor-local contract and subject datum | Occlusion, Plan and overhead are correct on any admitted floor elevation; T2 can build on C1–C4 | S | – | Independent |
| ML1 · Layout 13, projection and document gate | Projects persist Levels; every project behaves identically; multi-Level refused | M | ML0 | Frontier (codec cutover) |
| ML2 · Level compile, merge and reuse | Multi-Level documents compile with per-level reuse | M | ML1 | Frontier (compiler identity) |
| ML3 · Cross-level readers | Overhead, references, finishes, Section, Plan and rest support are level-correct | M | ML2 | Frontier (support, F.1) |
| ML4 · Level planners and carry | Levels created, edited, removed and carried in core; Add a floor above | M | ML3 | Frontier (compound acceptance) |
| ML5a · Stage active Level | Editor modules act on the active Level; Camera switch behaviour | L | ML3, #461 | Independent |
| ML5b · Subject datum across the Stage | Marks, handles, readouts and grounds use the subject's datum | L | ML5a | Independent |
| ML6 · Scene placement and Visitor grounds | Scene placement and Visitor/Preview are per-level correct | M | ML3; ML5a for editor placement sessions | Independent |
| ML7 · Level authoring and capability lift | A creator builds and edits a multi-storey project | L | ML4, ML5b, ML6 | Independent product |
| ML8 · Two-storey acceptance and retirement | Signed-in two-storey exhibition end to end; plan retired | S–M | ML7 | Independent product |

ML4 runs in parallel with ML5a/ML5b. ML6 runs in parallel with ML5b. T2 merge order is in [C1–C10
and the shared merge order][t2-ml].

### ML0 · Floor-local contract and subject datum

**Outcome.** Support and placement occluders, Plan strokes and overhead hosts sit at the right
height on any admitted floor elevation. Elevation-0 projects are unchanged.

**Scope.**

- **layout-core.**
  - Document the floor-local convention on `CompiledSolidSpan`, `CompiledWallSection` and
    `CompiledOpening`.
  - `floorDatumOf(compiled, floorId)` in `geometry/`. Section's private `floorElevations` moves
    there.
  - Additive compiled `floorId` on Room, Junction and Region (C2).
  - `plan/representation/geometry.ts` `wallCandidatesOf` / `openingCandidate` and `retainer.ts`'s
    extent key lift by subject datum.
  - `overhead.ts` `floors[0]` fallback becomes `contradictory-support-facts`.
  - A shared test fixture, `raisedDatumLayout()`, a single-level document at elevation 3.5, for T2's
    raised-datum exits.
- **Render and editor.**
  - `adapters/scene/support-occlusion.ts:238–242` adds the Wall's datum.
  - `lib/layout/wall-cutaway-seams.ts:94–96, 462–504` compares in one frame (#460 §7F).
  - `layout-region-representation.ts:152` uses `region.floorId` (#460 §7F z-fight).
- **Arch.** The subject-datum ratchet with today's readers allow-listed.

**Exit.**

- An X0-style differential at 0, 3.5 and −2.75: support occluders, Plan, route-wall, Section,
  cutaway seams and overhead agree.
- G0 byte-identical apart from the additive `floorId`.
- A placement ray test against a Wall on the raised datum.

**Falsifier.** A consumer that is right only when spans are world. None found in the X0 audit.

### ML1 · Layout 13, projection and document gate

**Outcome.** Saved projects carry `levels[]`. Every one-level project behaves identically. Every
product surface refuses a multi-Level document.

**Scope.**

- **layout-core.**
  - `wall/types.ts`: `LayoutLevel`, branded `LayoutDocument`, `LayoutLevelDocument`, `levelId` on
    stored Junctions, Regions and Objects.
  - `wall/codec/{schema,parse-document,parse-structure,document}.ts`: format 13 root.
  - `geometry/objects.ts` lifts Object Y by `floor.elevation` (§3.2).
  - New `level/` module: `levelIndexOf`, `projectLevel`, `spliceLevel`, `runLevelPlanner`, and
    `validateLayoutDocument` with incremental use (§4).
  - Identity function signatures take `LayoutDocument` only (§4.3).
  - `LAYOUT_WALL_FIRST_FORMAT_VERSION = 13`. `createEmptyLayoutDocument()` has one Level
    `{ id: 'floor', name: 'Floor', elevation: 0 }`.
  - Planners keep their level-document signatures.
- **project-model.**
  - `LAYOUT_UNIT_FORMAT_VERSION` follows. The envelope's Layout unit becomes `LayoutDocument`.
  - `validateLayoutPayload` calls the document gate, then the capability gate (§7).
  - `unit-resolution.ts` reads the single Level until ML3.
  - Fix the package manifest "current 8" comment.
- **Editor.** Admission, compile host and authoring read `projectLevel(doc, levels[0].id)` and
  splice through `runLevelPlanner`.
- **API.** Fixtures regenerated.
- **Contract.** `layout.md`: `levels[]`, Object ownership and floor-local Y, Region elevation is
  floor-relative, the document gate.

**Codec cutover.**

| Family | Before → after | Refusal | Fixtures regenerated in the same change |
| --- | --- | --- | --- |
| Layout wall-first (= Layout unit) | 12 → **13** (the next number if SP3 bumps first) | Every other version: `unsupported_format_version`, per-family coverage kept | layout-core, project-model, editor, `apps/api/tests/{projects,save}.test.mjs`, starters |
| Scene, Resources, Group Library, Package manifest | unchanged | – | – |

A one-off, unshipped script lifts fixtures. `floor` becomes `levels: [floor]`. `levelId: floor.id`
is added to each Junction, Region and Object, and each Object's Y has the floor elevation subtracted.
There is no runtime reader for 12. F.1 references keep resolving because the Level keeps the old
floor id.

**Exit.**

- G0 over every regenerated fixture and the scale corpus (§3.4).
- Version refusal for 12 and 14. A refusal test for each §4.1 code.
- R1, R2, R3 and R6 as landed tests. A two-Level document passes the codec and gate in layout-core.
- Incremental and full gate agree on the §4.2 edit list.
- A two-Level Save is refused `multilevel_unavailable` in `test:api`.
- `check:api` and zero-skip DB-backed `test:api`.

**Falsifier.** A planner that needs another level's records to plan correctly. None found: every
§7C contamination row disappears on one level.

### ML2 · Level compile, merge and reuse

**Outcome.** A multi-Level document compiles to one merged geometry. Editing one Level re-evaluates
only that Level.

**Scope.**

- layout-core `geometry/level-compile.ts` (§5.1).
- `floor.ts:32` `layoutDatumMeters` is replaced by `floorDatumOf` plus an explicit active Level.
- The editor runtime compile host owns per-level sessions and the per-level result cache.

**Exit.**

- E8 as a landed heavy test with exact counters: a one-Wall edit on a three-Level medium document
  evaluates only the edited Level's records, and unchanged Levels' compiled parts are
  `Object.is`-retained.
- E1, E5 and E7 as landed tests on merged geometry.
- G0 identical apart from the additive `floorId`.

**Falsifier.** A compiled family that cannot merge by concatenation. None found: query records
already carry `floorId`.

### ML3 · Cross-level readers

**Outcome.** Overhead, references, finishes, Section, Plan and rest support are correct on every
Level.

**Scope.**

- **layout-core.**
  - Overhead candidates and `overheadHostFacets` gain Room-floor soffits and floor-Region undersides
    (§5.4). Whichever of ML3 and T2 P8 lands second covers the other's kinds.
  - `evaluateLayoutPlan` takes a world cut, a floor-depth bound and a pick Level, plus the
    below-trace evaluation (§5.5).
- **Render.** The soffit mesh (§5.4).
- **project-model.**
  - `unit-resolution.ts`: a `level` subject per Level. Each subject's `layout-location.levelId` is
    its derived Level.
  - `finish/targets.ts:501–503` and `finish/plans/register.ts:281–283` compare the derived Level.
  - `scene-planning/operations/support.ts:343–374` `restSupport` resolves at or below the subject.
    `support.ts:417–445` `queryWithDatum` passes the scope.
- **Editor.** `section-dimensions.ts` uses subject datum (3.00 m, not 9.40 m).
  `plan/section/wall-section.ts` bottom faces (#460 §7D S2).

**Exit.**

- R4 as landed tests, including the soffit winning under an open-to-sky Room and a coincident lid
  winning over a soffit.
- E4: a reference to a level-1 Wall resolves; deleting level 1 makes it `missing` with its reason.
- Painting a level-1 Wall side succeeds.
- `planPlaceOnFloor` under a storey above resolves without `support-choice-required`.
- Plan on level 1 draws a lower double-height Wall as unpickable context and the level-0 trace
  separately.
- Section dimensions per storey.

### ML4 · Level planners and carry

**Outcome.** In core, Levels are created, renamed, re-elevated with carry, removed, and added above a
Room.

**Scope.**

- **layout-core.** `planCreateLevel`, `planSetLevel` (name), `planSetLevelElevation`,
  `planRemoveLevel` (refuses `level_not_empty` unless contents removal is requested), and
  `planAddFloorAbove` (§6.6), which adds a copy policy parameter to `cloneRoomEnclosure`.
- **project-model.** The carry planner (§6.7) returning Scene translations and the stay partition,
  and the F.4 compound composition.

**Exit.**

- R5 as a landed test, plus Artwork-on-Wall and ceiling-mount carry.
- Compound preview equals commit, and one Undo restores both units.
- Every §6.13 core refusal.
- Add a floor above with each overhead-Region default, Finish lineage, and reuse of a Level within
  1 mm.

### ML5a · Stage active Level

**Outcome.** Editor modules act on the active Level. A one-level project is indistinguishable from
today.

**Scope.**

- `stage/accepted-read.ts` and `source-admission.ts`: `layoutLevels`, session `activeLevelId` (§6.1),
  and `datumMeters` as the active datum.
- Authoring adapters call `runLevelPlanner(doc, activeLevelId, …)`. This covers the 12
  `adapters/layout/*` floor readers and `precision.ts`, which is split first.
- Level-scoped candidate sets: `stage-pointer.ts` `projectedScene`, `ink-targeting.ts`, `chain.ts`
  typed points, `resolveLayoutSnap` input, `plan-pick-provider.ts`, `room-labels.ts`,
  `paper-plan.ts` / `paper-scene.ts`.
- Implicit activation (§6.3).
- camera-core: `lift.transition` and the in-view helper. A host `switchLevel(levelId)` implements
  §6.3 for ML7's controls.

**Exit.** Module tests with a constructed two-Level read:

- drawing over a lower Room leaves its id, name and boundary unchanged (E2 in the editor);
- no cross-level Junction join;
- Plan pick returns only active-Level subjects;
- the switch issues `lift` with transition, or `fit` when B is out of view;
- implicit activation issues no Camera intent.

The single-level browser walk matches current screenshots.

### ML5b · Subject datum across the Stage

**Outcome.** Dragging, measuring or reading any subject on an upper Level never jumps by the storey
height.

**Scope.**

- Migrate the #460 §8.2 instances and the §2.3 readouts to `floorDatumOf(subject.floorId)`, and
  shrink the ratchet to view-fact owners:
  - `layout-marks`, `layout-subjects`, `wall-scalar-session`, `wall-top-frame`,
    `candidate-preview`;
  - Opening sill and head gestures;
  - measure snap;
  - `StageWallDevelopment` / `unfold-host`;
  - Light, Artwork and Layout Object readouts.
- Height Sheet `'level'` ticks (§6.11).
- Display grounds at the lowest datum. `slice-cut.ts` lower bound.

**Exit.**

- On the raised-datum witness and on level 1 of a constructed two-Level read, each of these stays
  within 1e-9 m through its gesture: Wall height, Opening sill drag, Junction drag, measure, unfold
  sheet, Light height and Artwork height.
- The ratchet allowlist contains only view-fact owners.
- The live Stage visual check on the raised-datum witness.

### ML6 · Scene placement and Visitor grounds

**Outcome.** Objects, Lights, fixtures and Artwork place, rest and mount on the right Level. Visitor
and Preview are correct per Level.

**Scope.**

- Scene planners take the pointer-resolved scope: `draw-session.ts`, `placement-binding.ts`,
  `room-membership.ts` Region witnesses, `plan-scene-hit.ts`.
- Visitor grounds at the lowest datum: `VisitorPreviewSurface`, `GroundPlinth`,
  `VisitorLayoutShell`.

**Exit.**

- With a constructed two-Level read, placement, rest, ceiling mount and Artwork hang choose the
  right storey.
- An Experience View on level 1 renders the upper storey in Preview.

### ML7 · Level authoring and capability lift

**Outcome.** A creator adds, names, re-elevates (with carry) and deletes Levels, adds a floor above a
Room, switches Levels and builds on them. Each edit is one Undo.

**Scope.**

- The Level control, keys, Find entries and announcement (§6.2).
- Index grouping and crumbs (§6.4).
- The Level Card and its writer (§6.5–6.8).
- Room Card `Add a floor above` (§6.6).
- Plan trace and context rendering (§5.5).
- `Cut above <name>` (§6.10).
- `ADMITTED_LAYOUT_CAPABILITIES.multilevel = true` (§7).

**Exit.**

- The §6 states on the live Stage at 1440×900, 1024×768 with the Index open, and 820×1180 with
  coarse/touch emulation. The viewing bar does not wrap or clip, and `L2` short labels apply at
  ≤820 px.
- **Add a floor above** on a Gallery: the new Level sits at its ceiling, Walls and Finishes are
  copied, the new Room is selected and the camera lifts. Undo removes the Level and restores the
  active Level.
- **Switching** by control, PageUp/PageDown, Find and Go to level lifts with transition (a cut under
  reduced motion). Plan keeps XZ and zoom. B out of view fits.
- **Implicit activation** by 3D pick, Index, Find and Undo does not move the camera.
- **Plan on Level 2:** lower double-height Walls are unpickable context. The Level 1 trace is a
  hairline, and a trace snap creates no join.
- **Datum edit with carry:** preview equals commit, the disclosure matches the partition, and one
  Undo restores both units.
- **Refusals:** `level_order`, `region_overlap`, non-empty delete confirmation, last Level disabled.
- **Single-level projects:** only the Level segment is new.
- **Capability:** API Save and Load of a two-Level project, image repair, visitor read and editor
  admission. Zero-skip `test:api`.

### ML8 · Two-storey acceptance and retirement

**Outcome.** A signed-in two-storey exhibition works end to end.

**Scope.**

- Delete the `LayoutDocumentWallFirst` alias.
- Delete this plan file and update the T1 README readiness table.

**Exit.**

- In both render backends at the approved widths: Wall and floor Finishes on both storeys, a ceiling
  fixture under a lid and under a soffit, Artwork on an upper Wall at eye line, a datum edit with
  carry, Visitor Views on both storeys, Save and reopen.
- `test:arch`, `check:api` and zero-skip `test:api`.

## 9. SP3 and R [P]

**R · Unroll the room.** It lands whenever ready, with no format change. It reads
`composeSpaceBoundary` and each Wall's wall-local `wall/development`. Two rules make it
multilevel-safe:

- the strip's vertical origin is the compiled Room's own `floorElevation`, never
  `domain.datumMeters`;
- it refuses wall-less Spaces with words.

**SP3 · Space from a floor.** SP3 keeps its full design on every Level, because it runs inside one
Level's projection. Nothing in this plan narrows it.

- Spaces from floor Regions, including wall-less Spaces, terraces and raised floors, work on any
  Level.
- A terrace Space on level 1 above a level-0 Room is admitted, as same-level enclosed overlap is.
- A double-height Space with a gallery Level inside its footprint is admitted. Its overhead resolves
  to the nearest host, including the gallery soffit (§5.4).
- Same-elevation Terrace overlap (#460 §10.1 item 2), raised-floor support (item 4) and floor-removal
  semantics (item 5) are SP3's own single-level decisions. Multilevel adds no constraint.
- The `{ kind: 'datum' }` surface key means the Space's own Level datum.

SP3 observes three integration rules:

- its Room↔Region relation stores `regionId` only, and the document gate refuses a cross-level
  relation;
- it adds no document-global pass outside the document gate;
- once ML2 has landed, its acceptance includes one two-Level case below admission.

If SP3 bumps Layout before ML1, ML1 takes the next number. The only cost is fixture regeneration.

## 10. T2

T2's [production foundation][t2-ml] carries contracts C1–C10 and the shared merge order. In summary:

- ML0 delivers C1, C2 and the C4 fallback refusal before T2 P4, P8 and P9 merge.
- T2 slices prove compatibility on the raised-datum witness and never wait for the capability gate.
- ML3 and P8 share `overheadHostFacets` in either order.
- Layout 13 and the Scene bumps serialize their fixture regeneration (C7).
- No Scene format change comes from multilevel (C9).

## 11. Exclusions and seams kept

**Excluded:**

- stairs, ramps and vertical portals (`wall/portals.ts` stays within a Level);
- native slab holes (G1 unchanged). Double height is lower Walls rising through, with the upper
  Level wrapping the void;
- Structures beyond the one implicit Structure (`structureInstancePath` stays `[]`);
- per-level Scene binding and any persistent support following;
- rooms on stilts and whole-building moves;
- cross-level Wall-to-slab collision.

**Seams kept:** `structureInstancePath`, `FrameReference`, per-level sessions as the broad-phase
partition, the subject-datum reader, strict Level order.

## 12. Follow-ups outside this programme

- An exact narrow phase for sloped Region slabs, changing same-level and cross-level G5 together.
- A paintable upper-floor soffit: a new `LayoutSurfaceRef` kind and Scene keys.
- Retire the landed `sl-plan-slice.md`, `sl3-plan-section.md` and `v-plan-verticality.md`, with link
  fixes in `implementation-prs.md:94,96`, `docs/reference/layout.md:501` and the
  `layout-wall-top*.test.ts` comments.

## 13. Effort

Calibrated on observed T1 cadence: V was 10 PRs in 11 days, C 4 PRs in 4 days, SL3 a plan and 3 PRs
in 2 days.

| Part | PRs | Resolved engineering | Remaining empirical uncertainty | Estimate |
| --- | --- | --- | --- | --- |
| ML0–ML2 | 3 | Design measured (X0, E1–E8, G0, R1–R3, R6). Mechanical codec and fixture lift. | Fixture breadth (≈ 75 literal files) | 6–10 working days |
| ML3–ML4 | 2 | Overhead, carry and lineage reuse verified (R4, R5) or located | Soffit depth bias on both backends | 5–8 days |
| ML5a–ML6 | 3 | Seams located: single datum origin, 57 readers, §8.2 list | Hidden subject-datum readers; zero-headroom splits; merged-reader frame cost at `large` | 9–15 days, with ML4 and ML6 in parallel |
| ML7–ML8 | 2 | UX resolved in §6 | Creator comprehension; signed-in journey | 6–10 days |
| **Total** | **10** | | | **26–43 working days, ≈ 6–9 weeks calendar** alongside T2 |

The low end assumes no host-file contention with T2. The high end assumes one hidden-reader class
per Stage PR and one visual revision in ML7.

## 14. Advisor questions

Two decisions were taken here on reasoning, with no direct evidence. The blueprint prescribes the
answers in §6.7 and §6.3. Each question is self-contained for relay to an independent advisor, and
§6 is revised critically if an answer changes the balance.

**Q1 · Carrying objects when a storey's height is edited.**

> A 3D exhibition editor models buildings as stacked storeys. Each storey is a horizontal datum at a
> world height. Architecture on a storey is stored relative to its datum, so editing the datum moves
> that storey's architecture rigidly. Free-standing objects (furniture, sculpture, lamps, framed
> artwork) are stored in world coordinates with no persistent attachment to anything; a product rule
> forbids hidden persistent "following". When a creator edits a storey's height, the editor offers a
> one-shot, previewed "carry" that translates resting objects by the same Δ in one undoable step.
> The preview must equal the commit exactly, and the result must be deterministic from the geometry
> at edit time.
>
> Hard cases: (a) an object whose base touches both the edited floor and a surface belonging to a
> different storey, for example a bust straddling the edited floor and a plinth below whose top is
> coplanar with it; (b) an object resting on something that is not carried; (c) stacks such as a
> vase on a statue on a dais; (d) artwork hung on the storey's walls and lamps mounted on its
> ceilings; (e) unsupported things such as free lights and saved camera viewpoints.
>
> Candidate policies: (1) carry if any support moves; (2) carry only if every support moves
> (transitively), otherwise leave it and list it with a reason; (3) refuse the whole edit until each
> ambiguous object is resolved; (4) ask per ambiguous object inline in the preview; (5) an area- or
> contact-weighted majority rule. Separately: should the carry toggle default on (raising a floor
> otherwise buries what stands on it; lowering leaves it floating) or off (nothing moves that the
> creator did not opt into)?
>
> Evidence: ambiguity arises only when a lower-storey surface is exactly coplanar with the edited
> datum. The product discloses consequences in previews rather than through modal questions. Undo is
> one step.
>
> Question: which policy for ambiguous and dependent objects, and which toggle default, best balances
> predictability against intent? Name the concrete failure each rejected option causes. Does policy
> (2) have a failure mode, such as an object left buried in a raised slab without the creator
> noticing, that justifies refusal or a per-object choice instead?

**Q2 · Camera and working storey when switching storeys.**

> An editor has a 3D orbit view and an orthographic top-down Plan. A project has N stacked storeys
> about 3–4 m apart. One "active storey" is the working datum: new walls are drawn on it, and the
> Plan cuts a horizontal plane at its datum plus an adjustable height. A single camera authority owns
> every pose and offers pan, orbit, zoom, fit(bounds), lift(Δy) and set-view(pose), with one standard
> in-place transition and a reduced-motion cut; no second interpolator may exist. In 3D, upper
> storeys can occlude a lower one; a separate explicit section cut exists.
>
> Switch behaviours considered: (A) lift the camera by the datum difference with the standard
> transition, and fit the target storey instead if none of it would be in view; (B) keep the camera
> pose and change only the working plane; (C) remember a per-storey framing for the session and
> restore it; (D) always fit the target storey.
>
> Selection coupling considered: (i) selecting an architectural element on another storey (by 3D
> click, search or a list) makes its storey active without moving the camera; (ii) selection never
> changes the active storey, and only explicit switching does.
>
> Question: which switch behaviour and which coupling minimise disorientation and wrong-storey edits
> for creators moving back and forth between storeys? Give the concrete failure scenarios of the
> alternatives you reject.

## 15. Final acceptance

The programme is accepted when, on the merged build:

- G0 is green over the single-level corpus;
- X0, E1–E8, R1–R6 and the corrected P1 are permanent tests;
- the ML8 two-storey signed-in journey passes in both render backends at the approved widths;
- the subject-datum allowlist contains only view-fact owners;
- `test:arch`, `check:api` and zero-skip DB-backed `test:api` pass.
