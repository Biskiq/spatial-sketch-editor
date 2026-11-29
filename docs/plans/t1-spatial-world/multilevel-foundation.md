# T1 Spatial World · multilevel foundation

**Status:** proposed for owner review. This is a multi-PR blueprint. Each implementation PR needs
its own authorization, and nothing here changes production code. **Base:** `main` at
`b1a69eceb` (after #459). **Research input:** the consolidated hand-off in #460
(`broad-research/t1-multilevel-spatial-authoring-handoff.md`). This blueprint builds on its audit
and does not repeat it. Where the two disagree, this file records the experiment that settled the
point.

**Evidence labels.**

- **[R]** ratified contract text.
- **[V]** verified here by a compiler-backed experiment, pinned below.
- **[A]** audit fact read from code at the base, with no experiment.
- **[P]** proposal. Nothing labelled [P] is authorised until the owner accepts this plan.
- **[O]** open, and named in §9 as an owner decision.

## 1. Recommendation

Add multiple Levels through a **level projection**.

- **Encoding.** One Layout document holds `levels[]` in place of the singular `floor`. `levelId` is
  stored only on Junctions and Regions. Walls, Rooms and Openings derive their level and are never
  stored with it.
- **Authoring.** Every existing topology pass, planner, validator and compile runs unchanged on a
  single-level projection. That projection is today's document shape: an ordinary format-12-shaped
  value whose `floor` is the Level. Edits splice back into the multilevel document.
- **Cross-level reading.** Consumers that cross levels read the merge of per-level compiled
  results. Each merged record carries its own `floorId`, and every floor-local value is lifted by
  the subject's own datum, never by the active one.

This is the smallest design that satisfies the ratified vertical architecture. The experiments
show four things. Stacked storeys keep independent topology and identity. A datum move touches
only derived world Y. Per-level compile costs no more cold and is several times cheaper warm. A
one-level document projects to today's exact document and the identical compile. The existing
planners and compiler need no second authority and no level parameter beyond the one they
already validate.

On sequencing, the recommendation is strategy **(b)** from the brief:

1. Land **ML0** now. It is a single-level correctness prerequisite with no format change.
2. Land **R** now. It is independent of multilevel.
3. Let **SP3** proceed whenever its own design is ready. Under the projection it is
   level-parametric by construction (§6).
4. Run the format cutover **ML1–ML7** after ML0 and outside the Chopin benchmark's critical path.
   The benchmark is single-level [A]: `chopin-project.json` has one floor, elevation 0, and seven
   rooms.

T2 needs no Scene format change and inherits three constraints (§7).

| Evidence | Authority and scope |
| --- | --- |
| Ratified semantics [R] | [`layout.md` accepted future requirements](../../reference/layout.md#accepted-future-requirements): structure-local named datums, one base and one top per Wall, Rooms derive within a level context, floor steps belong to slabs, one-shot fits, "encodings remain proposals". F.1 `layout-location { levelId, structureInstancePath }` already exists in `project-model/src/references/types.ts`. |
| Audit register [A] | #460 hand-off §7 A–H (S1/S2/S3 rows with file:line) and §8. This file cites its rows as `§7C`, `§7E` and so on. §2.3 below closes the hand-off's §14 coverage gaps. |
| Experiments [V] | Disposable compiler-backed fixtures at [`6d7236f3`][pin] in `packages/layout-core/tests/t1ml/`: 18 tests, all passing. They were removed in the following commit. |
| Benchmark scope [A] | `git show 74874388a^:apps/museum/src/lib/content/chopin-project.json`: one floor `floor-ground`, elevation 0, height 4.2, seven rooms. |
| Concurrent work [A] | T2 P1 is open as #461. It touches `workspace-host.svelte.ts`, `project-session.svelte.ts`, `stage-adapter-host.ts` and the editor finish-authoring modules. Other open PRs at writing: #453, #460. |

[pin]: https://github.com/Biskiq/spatial-sketch-editor/tree/6d7236f34529acee39094713af3efa1e06af7e2e/packages/layout-core/tests/t1ml

## 2. What is settled, by what

### 2.1 Experiments

The harness [`ml-harness.ts`][pin] simulates the proposed encoding. It provides `levelIndex`,
`projectLevel`, `spliceLevel`, `liftSingleLevel`, `mergeCompiled` and `compileLevels`, and drives
the real layout-core planners, compiler, Plan and Section evaluators, and support queries.

| # | Question | Result | Consequence |
| --- | --- | --- | --- |
| X0 | Are `CompiledSolidSpan` / `CompiledWallSection` `bottomY/topY` world or floor-local? | **[V] Floor-local.** Spans and sections are bit-identical at elevation 0 and 3.5 (bands `0..3`, `2.1..3` for a door Wall). `bounds3`, Junction `bounds3`, Room `floorElevation/ceilingElevation` and query polygons are world. `routeCrossesWall` at datum 3.5 crosses at y = 4.5 and not at y = 1.0. | Settles hand-off §8.3. `adapters/scene/support-occlusion.ts` passes floor-local span Y as world. That is a latent **S1** today for any admitted document with `floor.elevation ≠ 0`. No editor path writes a nonzero floor elevation, so it is reachable only through the codec. Fixed in ML0. |
| E1 | Identical rectangles at 0 and 3.5 | **[V]** Today's flat encoding passes codec, topology and compile with zero blocking issues, but puts both Rooms at datum 0. Under projection both levels validate alone, the merge has unique IDs, Rooms sit at (0, 3) and (3.5, 6.5), and every Wall `floorId` is correct. A Wall whose Junctions sit on two levels is refused `wall_spans_levels`. | Discrete `levelId` keys planarity. The p3-vellum continuous-elevation falsification (#460 §5.1) stands. |
| E2 | Draw, edit and delete upper Walls over a lower Room | **[V]** A stroke drawn on the level-1 projection leaves every stored level-0 Junction, Wall and Room `Object.is`-identical, and the level-0 compile hash unchanged. Splicing the original level-1 records back restores identity. In the flat encoding a crossing stroke is admitted because the crossing gate is component-scoped. `planWallChain` joins only through explicit `endpointJunctionSnaps`, never by coordinates (E2b). | Cross-level joins can only come from editor snap and pick candidate sets. Those must be level-scoped (ML4a). Reconciliation correspondence needs no level awareness. |
| E3 | Move a level datum by +0.5 m | **[V]** Authored arrays are unchanged by reference. Level 0 compiles bit-identically. Level-1 spans and sections are bit-identical, `bounds3` ΔY is exactly 0.5 (maximum error 0), Room floor and ceiling move +0.5, and polygons are unchanged. **[O]** Resting Scene objects are world-local and do not move (decision D5). | Level elevation is absolute world Y. Moving one Level never cascades. |
| E4 | Cross-level F.1 reference | **[A]** `layout-location.levelId` already exists and is validated. `unit-resolution.ts:237–251` refuses every `levelId ≠ floor.id`, and finish targets do the same (`targets.ts:502`, `register.ts:282`). `channels/negotiate.ts` already compares `levelId`. Not exercised. | No reference encoding change and no Scene bump. Resolution compares each subject's derived level (ML3). |
| E5 | Support at one (x, z) with two storeys stacked | **[V]** Unscoped `queryFloorSupports` returns both floors (0 and 3.5). Scoped `{ floorId: 'level-1' }` returns exactly one. `queryOverheadSupports` from y = 1.0 returns both lids ordered by elevation, with 3.0 first, and `resolveSceneOverheadSupportOnGeometry` takes `candidates[0]`. From y = 4.5 it returns only 6.5. | Support can be scoped by level alone. Overhead nearest-above is already correct on merged geometry. The `floors[0]` fallback in `overhead.ts:310` becomes a refusal (ML2). |
| E6 | Gable roof fit on a +3.5 m datum | **[V]** Region-to-Walls then Walls-to-Region fits write the same floor-relative `elevation` (2.2714…) and Wall heights and rises at datum 0 and 3.5, within one ulp (2.6142857142857143 vs …140). `compiled.floors[0]` in `fit.ts` / `region-relations.ts` is correct when fed the level's own compile. | The #460 "6.5 m roof writes 10.0" defect cannot occur under projection. Acceptance compares fits within 1e-12, not bit-for-bit, because fits pass through world Y. |
| E7 | Section through two storeys on merged geometry | **[V]** Cut faces: L0 Walls and Room at [0, 3], L1 at [3.5, 6.5]. Projected streams are correct per storey, because `floorElevations(compiled)` already uses each Wall's own datum. | Section consumes merged geometry unchanged. Dimensions (`section-dimensions.ts`) and Wall bottom faces remain [A] S2 (ML3). |
| E8 | Three storeys × 400 Walls (`buildScaleFixture(medium)`, 1200 Walls) | **[V]** Cold: flat 727 ms vs three per-level 648 ms (first run 1206 vs 1215; parity). Warm one-Wall edit: flat 36.2 ms vs edited level only 10.3 ms (first run 51.1 vs 14.8), with signature visits 2700 vs 900. Merge of three parts: 1.6 ms. Naive re-projection creates new Junction objects, yet `sameAuthored` still reuses 398/400 Junctions. | Use one `LayoutCompileReuse` per level. `reuse.ts` needs no restructuring. A projection identity cache is an optimisation, not a requirement. |
| P1 | Plan on merged geometry | **[V]** `wallCandidatesOf` adds the **viewer's** `datumMeters` to floor-local spans. At datum 3.5 *and* at datum 0, every storey's 56 Wall fragments are `cut`. The level-1 subset alone is clean. | The hand-off's §8.2 subject-datum risk is real in Plan. Plan reads the active level's subset, and Walls and Openings lift by their own datum (ML0 / ML3). |
| G0 | One-level differential gate | **[V]** `projectLevel(liftSingleLevel(doc))` deep-equals the format-12 document, and the compile hash is identical at 0, 3.5 and −2.75. | Single-level behaviour can be held bit-exact through the cutover. |

**Not measured, and carried as empirical risk:**

- Editor frame cost of merged readers at the `large` tier.
- Paper Plan and room-label cost with two levels.
- Section `O(document)` floor (#460 §5.3) on merged geometry.
- Creator comprehension of level switching.

### 2.2 Conventions resolved

1. **Floor-local values (§8.3).** **[V]** X0. Wall spans, sections, `Wall.height`, `Opening.sillHeight`
   and `Region.elevation` are relative to the subject's level datum. Every other compiled
   coordinate is world. ML0 documents this on the types and adds one reader,
   `floorDatumOf(compiled, floorId)`. Section's private `floorElevations` moves there.
2. **Subject datum (§8.2).** **[P]**, backed by **[V]** P1 and E7.
   - A floor-local value is lifted only by `floorDatumOf(compiled, subject.floorId)`.
   - The active level's datum is a **view fact**. It is used only for:
     - Plan cut elevation;
     - the Height Sheet;
     - the Ink working plane for **new** records;
     - camera working planes.
   - Scene entities carry no level. Their subject datum is the level returned by a scoped support
     query at their XZ, else the active level.
   - Enforcement: an `test:arch` ratchet lists subject-scoped modules that may not read
     `domain.datumMeters`. It works like `budgets.json`, shrink-only.
3. **Negative-query invalidation (§8.1).** **[P]**, backed by **[V]** E2 and E8.
   - Every topology gate, certificate, index and reuse entry lives inside one level's projection,
     compile and session. A record on level B is never an input to level A's answer, so an
     insertion on B cannot invalidate a cached "no conflict" on A. This holds by construction, not
     by bookkeeping.
   - Cross-level readers (support, overhead, route-wall, Section, the Plan below-trace) are pure
     functions of the **merged generation**, which changes when any level changes. That is
     conservative and sound.
   - Rule: no cache keyed by a level-local generation may answer a cross-level query. An arch test
     holds this.
4. **Naming.** **[P]** The authored field is `levelId`, matching F.1 and `LAYOUT_WORKING_LEVEL_INPUT`.
   Compiled records keep the existing `floorId` name, documented as the Level id. `CompiledFloor`
   is a compiled Level. Renaming compiled fields would only add churn.
5. **Region elevation.** **[A]** The code is floor-relative (`wall/types.ts:455`). `layout.md`
   "records the slab's world elevation" is contract drift. ML1 corrects the contract text to
   level-relative, which is E6-verified.

### 2.3 Audit coverage closed (#460 §14)

| Area | Finding | Lands in |
| --- | --- | --- |
| Artwork | **[A]** `artwork-hanging.ts:65` eye line = active `datumMeters` + 1.45. `ArtworkCard.svelte:47,74` Height readout is relative to the active datum. `artwork-host.svelte.ts:36` guides also use it. | Host Wall's datum (T2 P9, §7); ML4b readouts |
| Light fixtures | **[A]** `light-guides.ts:90–167`, `light-gesture-session.ts:129–192`, `light-placement-session.ts:100–486` and `LightCardFields.svelte:98` all use the active datum for stems, rings, planes and readouts. Ceiling fixtures mount through `look/fixture-placement.ts` → project-model `group-copy.ts:203` → `queryOverheadSupports(aboveElevation: pointer floor)`. That corrects #460 §12's "called nowhere": the call is in project-model, not the editor. | Overhead correct by E5. Readouts in ML4b. Scoped floor support in ML3. |
| Finishes | **[A]** Finish authoring passes `levelId: snapshot.domain.layoutLevelId`. Targets compare with `layout.floor.id`. Storage and lineage key on document-unique IDs (no change). | ML3 target check by derived level |
| Shell, Index, Experience | **[A]** `WorldScope = 'project' \| 'free' \| room:${id}` (`world-index-model.ts:3`). `source-admission.ts:130–131` is the **single** origin of `layoutLevelId` and `datumMeters`. 57 editor files read `domain.datumMeters` / `domain.layoutLevelId`, and 98 read either name. The Experience eye height is active datum + `eyeHeightMetres` (`experience-view-authoring.ts:337`). | ML4a read model; ML6 Index |
| camera-core | **[A]** No level concept. `WorkingPlane.datumMeters` is supplied by the plane owner. `rebaseViewportSource` carries the pose exactly across source changes. Camera stays the one authority; a level switch changes the supplied working plane only. | No camera-core change (D7) |
| geometry-core | **[A]** Form evaluation is local-frame. No datum or level reads. | None |
| project-model | **[A]** `LAYOUT_UNIT_FORMAT_VERSION = LAYOUT_WALL_FIRST_FORMAT_VERSION`. Package manifest v2 is independent of the Layout version, and its comment "current 8" is stale. F.4 has no level reads. `place-object.ts:312` already emits per-witness `levelId`. | ML1 bump; comment fix |
| API | **[A]** Save, Load and Publish gates go through project-model validation (`project-lifecycle.ts`, `routes/projects.ts`). Starters are editor-side (`starter-gallery.ts` via `createEmptyWallFirstLayoutDocument`). `projects.test.mjs` and `save.test.mjs` hold Layout literals. | ML1 fixtures, zero-skip `test:api` |
| Singular-floor readers | **[A]** 56 production files read `.floor.{id,elevation,name}`: 33 in layout-core, 21 in the editor, 3 in project-model. Six read `floors[0]`. 92 files reference `LAYOUT_WALL_FIRST_FORMAT_VERSION`, and 75 files hold `floor: {` literals. | Under projection, layout-core readers keep reading the level view's `floor` unchanged. Only cross-level consumers move. |

## 3. Proposed architecture [P]

### 3.1 Authored representation (Layout format 13)

```ts
type LayoutLevel = { id: string; name: string; elevation: number }; // world metres of the datum
type LayoutDocument = {                       // persisted Layout unit data
  units: 'meters'; formatVersion: 13;
  levels: LayoutLevel[];                       // ≥ 1, strictly increasing elevation, unique ids
  junctions: (LayoutJunction & { levelId: string })[];
  walls: LayoutWall[];                         // level derived from both Junctions
  rooms: LayoutWallFirstRoom[];                // level derived from boundary Walls / virtual edges
  openings: LayoutWallOpening[];               // level = host Wall's
  objects: LayoutObject[];                     // level = roomId's level; unroomed → levels[0]
  regions: (LayoutRegion & { levelId: string })[]; // elevation stays level-relative
  identity?: LayoutIdentityLedger;
};
type LayoutLevelDocument = /* today's LayoutDocumentWallFirst, unchanged: `floor` is the Level */;
```

**Why `levelId` lives only on Junctions and Regions.**

- [R] "each structure has its own Junctions and datums".
- A Wall's level is fully determined by its two Junctions. Storing it on the Wall too would add a
  contradiction state (a stored level disagreeing with the Junctions) that needs its own refusal.
- Regions have no Junctions, so they carry the field.
- Objects are world-local with optional `roomId`. Their compile already groups by Room.

The hand-off's §4 P2 put `floorId` on every entity. Its own falsifier is met: "a less invasive
encoding passes the same differentials with less churn" (E1, E2, E3, G0).

**Level order.** Elevation is strictly increasing in stored order. The codec refuses ties and
inversions with `level_order`. Reordering is an elevation edit. That keeps "above", "below", Index
order and the Plan below-trace well defined.

**Codec refusals.** Document-wide:

- `unsupported_format_version` for every version except 13;
- `empty_levels`;
- `duplicate_id` across `levels` and every record family (IDs stay document-unique);
- `level_order`;
- elevation outside ±1000 m (#460 §7A S2);
- `missing_reference` for an unknown `levelId`;
- `wall_spans_levels`;
- `space_spans_levels` (Room boundary, virtual-edge Junctions and SP3 floor Region must agree);
- `object_level_mismatch` is impossible (derived), so it is not added.

Then every level's projection passes today's `validateWallFirstLayoutDocument` and
`validateWallFirstTopology` unchanged.

**Lifetimes.** `levelIndexOf(document)`, the projections and per-level compiled results are derived,
memoised by document or record identity, and never serialized (Invariant 3). Selection, the active
level and Plan or Section context are session state.

### 3.2 Projection kernel (layout-core `level/`)

- `levelIndexOf(doc): LevelIndex` — derived level per Wall, Room, Opening and Object, plus the
  refusals above. O(records). Stored in a WeakMap keyed by the document.
- `projectLevel(doc, levelId): LayoutLevelDocument` — filters each family by derived level and
  strips `levelId` from Junctions and Regions. Unroomed objects and identity ride on `levels[0]`.
  Memoised so that an unchanged level returns the same view object. A strip cache keyed by stored
  record gives Junctions and Regions stable identity.
- `spliceLevel(doc, levelId, view): LayoutDocument` — replaces that level's records in place,
  keeps every other record's identity and order, and re-tags new Junctions and Regions. It writes
  the Level's `name` and `elevation` from `view.floor` (E2 [V]).
- `runLevelPlanner(doc, levelId, plan)` — the one adapter between every existing planner and the
  multilevel document: project, plan, splice, then re-check the level index. Planner signatures do
  not change. `LAYOUT_WORKING_LEVEL_INPUT` already validates `levelId === baseline.floor.id`.
- **Level planners** (ML3): `planCreateLevel` (above or below, a name, a non-colliding elevation),
  `planSetLevel` (name, elevation), `planRemoveLevel` (refuses `level_not_empty` unless an explicit
  contents removal is requested). Each returns one document edit with one Undo.

### 3.3 Compile, merge, reuse

`compileLayoutDocument(doc, sessions)`:

1. For each Level in order, compile `projectLevel(doc, id)` through
   `compileWallFirstLayoutGeometry` with that level's `LayoutCompileReuse`.
2. Reuse the prior per-level result whole when the projected view is the same object.
3. Merge:
   - concatenate `floors`, `rooms`, `walls`, `junctions`, `regions`, `objects` and every `queries`
     family in level order;
   - union `bounds`;
   - merged `generationId` = digest of the ordered per-level generations;
   - issues are concatenated, each carrying the level in its path.

Further rules:

- The compiler stamps `floorId` on `CompiledRoom`, `CompiledJunction` and `CompiledRegion` from
  `document.floor.id`. These are additive derived fields (#460 P3).
- The delta world (`geometry/delta/*`) stays single-floor and runs per level session.
- The editor's runtime compile host owns `Map<levelId, LayoutCompileReuse>` and prunes sessions
  for removed levels.

### 3.4 Cross-level readers

Each reader takes merged geometry and either a level scope or the subject's own `floorId`:

- `queryFloorSupports` with `scope.floorId` (existing).
- `queryOverheadSupports`: nearest above (existing). The `floors[0]` fallback becomes
  `contradictory-support-facts`.
- `routeCrossesWall`: per-Wall datum (existing).
- `evaluateLayoutSection`: per-Wall datum (existing), plus dimensions and bottom faces.
- `evaluateLayoutPlan`:
  - input is `levelGeometry(merged, activeLevelId)`, a filter by `floorId`, which supplies the
    missing upper cut bound;
  - candidates lift by subject datum;
  - an optional second evaluation of the level below supplies the reference trace.
- Pick and snap candidate sets are built from the active level's projection and compiled subset.

### 3.5 Experience inside the landed shell

These are design inputs for ML5, constrained by #460 §9. They are not final UX.

- **A Level** is a named datum that owns its own Walls, Junctions, derived Rooms and Regions.
- **The active Level** is a view fact. It decides three things:
  - where Ink draws new architecture;
  - what Plan cuts;
  - what Plan picks.
- **3D selection.** In 3D, any visible subject is selectable, and selecting it makes its level
  active. Edits apply on the subject's own level by the subject-datum rule.
- **Navigation.** The Index gains `level:${id}` scope, with crumbs `Project › Level 2 › Gallery` and
  a one-click sibling switcher. The collapsed Head location chip shows and switches the active
  Level.
- **The Level Card** holds:
  - name;
  - elevation, with its world readout;
  - Add Level above or below;
  - Remove.
- **Elevation edits.**
  - The preview moves the whole Level, and the commit is one Undo.
  - Before commit, the Card states what moves (the Level's architecture) and what does not
    (world-local Scene objects and Lights resting on it). It counts each.
  - Whether a compound Layout + Scene "carry resting objects" option exists is D5.
- **Plan** uses Paper's monochrome hierarchy, never hue:
  - active level `cut` / `projected` at full strength;
  - the level below as a quiet hairline trace, not pickable;
  - nothing from the levels above.
- **Lift** gains "hide levels above" in place.
- **The Height Sheet** stays session-only. It gains Level datum and Wall-top ticks, and never arms
  Ink or authors a Level.
- **Out of scope.** No floating storey bar, no post-commit ripple banner, no exploded view.

## 4. Implementation sequence

The rules for every PR:

- **One Layout format change** (ML1). Every other PR is format-neutral.
- **G0 stays green on every PR.** A single-level corpus compiles bit-identically, and Plan and
  Section bytes are unchanged, apart from the additive compiled `floorId` fields introduced in ML2.
- **Split before adding a line.** Every PR splits zero-headroom files first (#460 §7H).
- **Per-PR checks.** Every PR runs `npm run test:arch`, scoped vitest groups one at a time, and the
  API gates where shared codecs move.

| PR | Outcome | Size | Depends on | Review |
| --- | --- | --- | --- | --- |
| ML0 · Floor-local contract and subject datum | Placement occlusion and Plan are correct on any admitted floor elevation | S | – | Independent |
| ML1 · Layout format 13 and the level projection | Projects persist Levels; every project behaves identically | M | ML0 | Frontier (codec cutover) |
| ML2 · Level compile, merge and reuse | Multilevel documents compile with per-level reuse | M | ML1 | Frontier (compiler identity) |
| ML3 · Level planners and cross-level readers | Levels can be created and edited in core; references, finishes, support and Section are level-correct | M | ML2 | Frontier (F.1, support) |
| ML4a · Stage active level | The editor admits multilevel projects; authoring, snap and pick act on the active level | L | ML3 | Independent |
| ML4b · Subject datum across the Stage | Marks, handles, readings, readouts and grounds use the subject's datum | L | ML4a | Independent |
| ML5 · Level design target | Approved prototype for Level navigation, Card, Plan hierarchy and elevation disclosure | S | – (parallel) | Owner |
| ML6 · Level authoring | A creator adds, names, raises and removes Levels and builds on them | L | ML4b, ML5 | Independent product |
| ML7 · Scene, Visitor and two-storey acceptance | Fixtures, Artwork and objects place correctly per level; a signed-in two-storey project works end to end | M | ML6 | Independent product |

ML5 runs parallel to ML1–ML4. ML0 and R can merge before ML1. The T2 merge-order constraints are
in §7.

### ML0 · Floor-local contract and subject datum

**Outcome.** Occlusion boxes for support and placement, and Plan Wall and Opening strokes, sit at
the right height on any admitted floor elevation. A single-level project at elevation 0 is
unchanged.

**Scope.**

- **layout-core.**
  - Document the floor-local convention on `CompiledSolidSpan`, `CompiledWallSection` and
    `CompiledOpening`.
  - Add `floorDatumOf(compiled, floorId)` in `geometry/`, with `floorElevations` moved from
    `plan/section/evaluate.ts`.
  - `plan/representation/geometry.ts` `wallCandidatesOf` / `openingCandidate` and `retainer.ts`'s
    extent key lift by the subject datum.
- **Editor.**
  - `adapters/scene/support-occlusion.ts:238–242` adds the Wall's datum.
  - `lib/layout/wall-cutaway-seams.ts:94–96, 462–504` compares in one frame (#460 §7F).
- **Arch.** Add the subject-datum ratchet with today's readers allow-listed.

**Exit.**

- An X0-style differential at elevation 0, 3.5 and −2.75 asserts that every span consumer agrees:
  support occluders, Plan, route-wall, Section and cutaway seams.
- G0 byte-identical Plan and Section on the SL fixtures and the scale corpus at elevation 0.
- A placement ray test against a Wall on a 3.5 m floor.
- No format change.

**Falsifier.** A consumer that is right only when spans are world. None found in the X0 audit.

### ML1 · Layout format 13 and the level projection

**Outcome.** Saved projects carry `levels[]`. Behaviour, compile output, Plan, Section and Visitor
are byte-identical for every one-level project.

**Scope.**

- **layout-core.**
  - `wall/types.ts`: `LayoutLevel`, `LayoutDocument`, `levelId` on stored Junctions and Regions.
    `LayoutDocumentWallFirst` becomes `LayoutLevelDocument`, kept as an alias until ML7.
  - `wall/codec/{schema,parse-document,parse-structure,document}.ts`: format 13 root.
  - New `level/` module with the §3.2 kernel and the §3.1 refusals.
  - `LAYOUT_WALL_FIRST_FORMAT_VERSION = 13`, and `createEmptyLayoutDocument()` with one `level-0`.
  - Every planner keeps its level-document signature.
- **project-model.**
  - `LAYOUT_UNIT_FORMAT_VERSION` follows.
  - The `ProjectEnvelope` Layout unit type and validation move to `LayoutDocument`.
  - `unit-resolution.ts` reads `levels[0]` until ML3.
  - Package-format comment fix.
- **Editor.** Admission, compile host and authoring read `projectLevel(doc, levels[0].id)` and
  splice through `runLevelPlanner`. `source-admission.ts` refuses a project with more than one
  Level with a typed `multilevel_unavailable`, which ML4a removes.
- **API.** Fixtures regenerated.
- **Contract.** `layout.md` text (Region elevation is level-relative; `levels[]` encoding).

**Codec cutover.**

| Family | Before → after | Refusal | Fixtures regenerated in the same change |
| --- | --- | --- | --- |
| Layout wall-first (= Layout unit) | 12 → **13** (14 if SP3's bump lands first) | Every other version: `unsupported_format_version`, with per-family refusal coverage kept | layout-core, project-model, editor, `apps/api/tests/{projects,save}.test.mjs`, starters |
| Scene, Resources, Group Library, Package manifest | unchanged | – | – |

A one-off script performs the fixture lift: `floor` becomes `levels: [floor]`, and
`levelId: floor.id` is added to each Junction and Region. It is not shipped. There is no runtime
reader for 12 (memory: no versioned data obligations). Existing F.1 references keep resolving,
because the lifted Level keeps the old floor id.

**Exit.**

- G0 over every regenerated fixture and the scale corpus: projection deep-equals the old
  document; compile, Plan and Section are byte-identical.
- Version refusal for 12 and 14.
- Refusal tests for each §3.1 code.
- A two-level document passes codec, level index and per-level topology in layout-core tests.
- `check:api` and zero-skip DB-backed `test:api`.

**Falsifier.** A planner that needs another level's records to plan correctly. None found: every
§7C contamination row is eliminated by running on one level.

### ML2 · Level compile, merge and reuse

**Outcome.** A multilevel document compiles to one merged geometry, with `floorId` on every
record. Editing one Level re-evaluates only that Level.

**Scope.**

- **layout-core.**
  - `geometry/level-compile.ts` (§3.3).
  - Compiler stamps `floorId` on Room, Junction and Region.
  - `overhead.ts:310` fallback becomes a refusal.
  - `floor.ts:32` `layoutDatumMeters` is replaced by `floorDatumOf` plus an explicit active level.
  - `render/layout-region-representation.ts:152` uses `region.floorId` (#460 §7F S1 z-fight).
- **Editor.** The runtime compile host owns per-level sessions and the per-level result cache.

**Exit.**

- E8 re-run as a landed heavy test:
  - warm single-level edit on a three-level medium document re-evaluates at most one level's
    records;
  - unchanged levels' compiled parts are `Object.is`-retained;
  - cold within 10% of flat.
- E1, E5 and E7 as landed tests on merged geometry.
- G0 identical apart from the additive `floorId` fields.

**Falsifier.** A compiled record family that cannot be merged by concatenation, such as a
document-global query index. None found. Query records already carry `floorId`.

### ML3 · Level planners and cross-level readers

**Outcome.** In core, Levels can be created, renamed, raised and removed. References, finishes,
floor support, Plan and Section are correct per level.

**Scope.**

- **layout-core.**
  - Level planners (§3.2).
  - `evaluateLayoutPlan` level-subset entry plus below-trace evaluation.
  - Cross-level Region band overlap: world-band Region-vs-Region across adjacent levels, mirroring
    G5. It is refused as `region_overlap`, and Walls-vs-slab interpenetration stays admitted
    (split levels and mezzanines).
- **project-model.**
  - `unit-resolution.ts`: `level` subject per Level; each subject's `layout-location.levelId` is
    its derived level.
  - `finish/targets.ts:501–503` and `finish/plans/register.ts:281–283` compare with the derived
    level.
  - `scene-planning/operations/support.ts:343–374` `restSupport` uses at-or-below.
  - `support.ts:417–445` `queryWithDatum` passes the scope.
- **Editor.**
  - `stage/section/section-dimensions.ts`: datum per subject; the dimension reads 3.00 m, not
    9.40 m.
  - `plan/section/wall-section.ts` bottom faces (#460 §7D S2).

**Exit.**

- E4 as a landed test: a reference to a level-1 Wall resolves, and removing level 1 makes it
  `missing` with the reason stated.
- Painting a level-1 Wall side succeeds.
- `planPlaceOnFloor` under a storey above resolves without `support-choice-required`.
- P1 as a landed test: the level-1 Plan shows no level-0 `cut`, and the below-trace is separate.
- Section dimensions per storey.
- Level planner refusals and Undo.

### ML4a · Stage active level

**Outcome.** The editor opens multilevel projects. Drawing, snapping, picking and planners act on
the active Level only. A one-level project is indistinguishable from today.

**Scope.**

- `stage/accepted-read.ts` and `source-admission.ts`:
  - `layoutLevels`;
  - `activeLevelId` (session state, defaulting to `levels[0]`);
  - `datumMeters` = the active level's datum;
  - removal of the `multilevel_unavailable` gate.
- Authoring adapters route every planner call through `runLevelPlanner(doc, activeLevelId, …)`.
  This covers the 12 `adapters/layout/*` floor readers and `precision.ts` (600/600, split first).
- Level-scoped candidate sets:
  - `stage-pointer.ts` `projectedScene`;
  - `ink-targeting.ts`;
  - `chain.ts` typed points;
  - `resolveLayoutSnap` input;
  - `plan-pick-provider.ts`;
  - `room-labels.ts`;
  - `paper-plan.ts` / `paper-scene.ts` (#460 §7D–E S1/S2).
- A selection on another level re-activates its level.

**Exit.**

- A two-level fixture: draw over a lower Room, then confirm that the lower Room's id, name and
  boundary are unchanged in the accepted document (E2 in the product).
- No cross-level snap.
- Plan pick returns only active-level subjects.
- One-level browser walk unchanged against current screenshots.

### ML4b · Subject datum across the Stage

**Outcome.** Dragging, measuring or reading any subject on an upper Level never jumps by the
storey height.

**Scope.**

- Migrate the #460 §8.2 instances and the §2.3 readouts to `floorDatumOf(subject.floorId)`, and
  shrink the ratchet allowlist to the view-fact owners. Instances:
  - `layout-marks`, `layout-subjects`, `wall-scalar-session`, `wall-top-frame`, `candidate-preview`;
  - opening sill and head gestures;
  - measure snap;
  - `StageWallDevelopment` / `unfold-host`;
  - Height Sheet ticks;
  - Light, Artwork and Card readouts.
- Grounds:
  - `StageMatGround` and `WorldEnvironment` ground bind to the **lowest** Level datum and stop
    depth-writing over storeys;
  - `slice-cut.ts` lower bound.

**Exit.**

- On level 1 at +3.5 m, each of these stays put within 1e-9 m through its gesture: Wall height,
  Opening sill drag, junction drag, measure, unfold sheet, Light height and Artwork height.
- The ratchet allowlist contains only view-fact owners.
- Visual check on the live Stage.

### ML5 · Level design target

**Outcome.** Owner-approved runnable prototype states in `prototypes/` for the §3.5 decisions. It
covers:

- Index level scope;
- the Head chip switcher;
- the Level Card;
- Add above and below;
- elevation disclosure (D5);
- the Plan monochrome hierarchy;
- Lift "levels above";
- Height Sheet ticks;
- the narrow-width (iPad) states.

No product code. Starts immediately. It gates ML6, per AGENTS 7 (material UX departure).

### ML6 · Level authoring

**Outcome.** A creator adds a Level above or below, names it, sets its elevation with an honest
preview, switches levels from the Index or the Head chip, builds Walls, Rooms and Regions on it,
and removes it. Each action is one Undo.

**Scope.**

- Index `WorldScope` `level:${id}`, crumbs and switcher.
- Head location chip.
- Level Card and its writer: `layoutSubjectOf` admits Level, replacing the disabled base
  placeholder `LayoutCardFields.svelte:616–621`.
- Plan below-trace rendering.
- Lift levels above.
- Height Sheet Level ticks.
- Starter unchanged (one Level).

**Exit.**

- The ML5 states reproduced on the live Stage at the approved widths.
- Two-level journey: create level 2, draw a gallery over level 1, open, Undo and Redo, reload.
- Raising level 2 by 0.5 m moves only level 2. The disclosure counts resting objects.
- Removing a non-empty level refuses unless contents removal is chosen.

### ML7 · Scene, Visitor and two-storey acceptance

**Outcome.** Objects, Lights, fixtures and Artwork place, rest and mount per level. Visitor
Preview walks both storeys. A signed-in two-storey project round-trips.

**Scope.**

- Scene planners take the pointer-resolved or active level scope: `draw-session.ts`,
  `placement-binding.ts`, `room-membership.ts` Region witnesses, `plan-scene-hit.ts`.
- Visitor grounds at the lowest datum: `VisitorPreviewSurface`, `GroundPlinth`,
  `VisitorLayoutShell`. Portals within a level are unchanged.
- The `LayoutDocumentWallFirst` alias is deleted.
- This plan file is deleted.

**Exit.**

- A signed-in two-storey exhibition: Wall and floor Finishes on both levels, a ceiling fixture
  under each lid, Artwork on an upper Wall at eye line, Visitor walk, Save and reopen.
- `test:arch`, `check:api` and zero-skip `test:api`.

## 5. Explicit exclusions and seams kept

**Excluded from this programme:**

- stairs, ramps and vertical portals (`wall/portals.ts` stays within a level);
- voids and holes in slabs (G1 unchanged, D6);
- structures and placed instances (`structureInstancePath` stays `[]`, D4);
- per-level Scene binding;
- cross-level Wall-to-slab collision;
- negative Level elevations below the Height Sheet's zero (the codec admits ±1000 m; the Height
  Sheet clamp at ≥ 0 relative to the active datum stays).

**Seams kept, all cheap and already present:**

- `structureInstancePath`;
- `FrameReference`;
- per-level sessions, which are the broad-phase partition;
- the subject-datum reader;
- strict level order, which leaves room for split levels as Regions or later intermediate Levels.

## 6. SP3 and R

**R · Unroll the room — land now.**

- No format change. It reads `composeSpaceBoundary` and each Wall's `wall/development`, which is
  wall-local (u, v).
- Two invariants make it multilevel-safe with no later rework:
  - the strip's vertical origin is the compiled Room's own `floorElevation`, never
    `domain.datumMeters`;
  - it refuses wall-less Spaces with words.
- Nothing in ML0–ML7 touches it.

**SP3 · Space from a floor — level-parametric by construction, no ordering constraint.**

Under projection, SP3 runs inside one level's document. Of the #460 §10.1 conflicts:

1. The `{ kind: 'datum' }` surface key keeps a meaning: this level's datum. No `{ kind: 'level' }`
   rewrite is needed.
2. Same-elevation Terrace overlap bypassing I7 is SP3's own single-level defect.
3. Flat `spaceAtPoint` is level-scoped by projection. In-level picking is unchanged.
4. Raised-floor support refusal is SP3's own design: use the `region-top` witness or widen the
   equality rule.
5. "Remove the floor removes the Space unless a Wall bounds it" is SP3's shape decision (D3).

SP3 must observe three rules:

- its Room-to-Region relation stores `regionId` only, so the level derives from the Region's
  `levelId`;
- it adds no document-global pass;
- its acceptance includes one two-level case once ML2 has landed.

If SP3 merges before ML1, it takes format 13 and multilevel takes 14. The only cost is fixture
regeneration. The hand-off's §4 P8 ("SP3 with or after the cutover") was premised on SP3 needing a
level-aware key. E1 and E2 remove that premise.

## 7. T2 cross-track

- **No Scene format change.** Scene entities stay world-local, and F.1 already carries `levelId`.
  The P4 → P7 → P9 Scene slots, Resources 3 → 4 and Group Library 1 → 2 are unaffected. Layout 13
  is a different family.
- **P4 Align.** "V is world Y minus the compiled floor datum" must read "minus the subject Wall's
  compiled datum, `floorDatumOf(compiled, wall.floorId)`". This is identical single-level. If ML0
  lands first, P4 uses the helper. Otherwise ML0 converts it. Horizontal faces use published world
  elevation, which is correct on merged geometry.
- **P5.** The interior band reads world Room floor and lid (E7, X0). It is correct on merged
  geometry.
- **P8 fixtures.**
  - Overhead "at the chosen level" is already nearest-above (E5).
  - Floor support calls must pass `scope.floorId`, because unscoped calls on stacked levels return
    two candidates.
  - Mount coverage on compiled faces is world. Correct.
- **P9 Artwork.** The eye line is the host Wall's datum + `ARTWORK_EYE_LINE_METERS`, not the
  active datum (`artwork-hanging.ts:65`).
- **Merge order.**
  - **ML1** touches project-model `units/` and API fixtures. Rebase onto any T2 PR that
    regenerates API fixtures. Never land two fixture-regenerating PRs at once.
  - **ML4a** touches `workspace-host.svelte.ts` and `source-admission.ts`, the same zero-headroom
    host files as **T2 P1** (#461). ML4a starts after P1 merges. ML1's editor admission change and
    ML3's finish-target change also touch modules that #461 edits
    (`look/finish-authoring.svelte.ts`, `project-session.svelte.ts`), so both rebase onto P1.
  - **ML4b** touches Light and Artwork readouts, so it coordinates with P8 and P9: whichever lands
    second uses `floorDatumOf`.
- **#459 §5 T1 row.** "SP3 … and reconciliation remain T1" means SP3 and **R · Unroll the room**.
  This PR corrects the row.

## 8. Effort

Calibrated on observed T1 cadence:

| Series | PRs | Elapsed |
| --- | --- | --- |
| V | 10 | 11 days |
| C | 4 | 4 days |
| SL3 | plan + 3 | 2 days |

| Part | PRs | Resolved engineering | Remaining empirical uncertainty | Estimate |
| --- | --- | --- | --- | --- |
| ML0–ML3 | 4 | Design measured (E1–E8, G0, P1). Mechanical codec and fixture lift. Compiler untouched inside a level. | Fixture-regeneration breadth (≈ 75 literal files) | 5–8 working days |
| ML4a–ML4b | 2 | Seams located (single datum origin, 57 active-datum readers, §8.2 list) | Hidden subject-datum readers. Zero-headroom splits. Perf of merged readers at the `large` tier (unmeasured). | 6–12 days |
| ML5–ML6 | 2 | Shell placement fixed by #460 §9 | Design approval rounds. Creator comprehension (untested). | 5–10 days |
| ML7 | 1 | Support and overhead semantics verified (E5) | Signed-in journey and Visitor ground behaviour | 2–4 days |
| **Total** | **9** | | | **18–34 working days, ≈ 4–7 weeks calendar**, serial on the format and Stage PRs, with ML5 in parallel |

The low end assumes no T2 contention on host files. The high end assumes one design revision and
one hidden-reader class per Stage PR.

## 9. Owner decisions

| # | Decision | Recommendation | Default if not answered |
| --- | --- | --- | --- |
| D1 | Sequencing (brief §1.7) | **(b):** ML0 and R now, SP3 on its own schedule, ML1–ML7 after T2 P1 and outside the benchmark path | (b) |
| D2 | Encoding | `levels[]`, with `levelId` on Junctions and Regions only (§3.1), Layout 13 | As recommended |
| D3 | SP3 shape | Independent of multilevel under projection. Choose on SP3's own merits. The hand-off's wall-less Region Space remains the simpler model. | Unchanged from SP-plan |
| D4 | Structures in first delivery | One implicit structure (`structureInstancePath: []`) | As recommended |
| D5 | Datum-edit policy | Pre-commit disclosure with counts in ML6. A compound F.4 Layout + Scene "carry resting objects" option only if the owner wants it. It adds an F.4 planner and ≈ 2–3 days to ML6. | Disclosure only |
| D6 | Voids | Out of first delivery. Double height means lower Walls rising through, with the upper level wrapping the void. A slab hole would be a later Layout bump that lifts G1. | Excluded |
| D7 | Camera on level switch | No camera move. The host supplies the new working plane and Plan datum. "Frame this level" may reuse the existing Camera framing intent. No camera-core change. | As recommended |
| D8 | Effort | §8: 18–34 working days over nine PRs. ML0–ML3 (5–8 days) is resolved engineering; ML4–ML7 carries the empirical uncertainty. | – (estimate, not a ruling) |
| D9 | Level order (new) | Strictly increasing elevation. No equal-elevation Levels until structures exist. | As recommended |

## 10. Final acceptance and retirement

The programme is accepted when all of the following hold on the merged build:

- G0 is green over the single-level corpus.
- E1–E8 and P1 are landed as permanent tests.
- The ML7 two-storey signed-in journey passes in both render backends at the approved widths.
- The subject-datum allowlist contains only view-fact owners.
- `test:arch`, `check:api` and zero-skip DB-backed `test:api` pass.

ML7 deletes this file and updates the T1 README readiness table.

**Follow-ups outside this programme:**

- Retire the landed plans `sl-plan-slice.md`, `sl3-plan-section.md` and `v-plan-verticality.md`.
  This needs link fixes in `implementation-prs.md:94,96`, `docs/reference/layout.md:501` and the
  `layout-wall-top*.test.ts` comments.
- Fix the stale "current 8" Layout version comment beside `PACKAGE_MANIFEST_FORMAT_VERSION`. ML1
  does this if it lands first.
