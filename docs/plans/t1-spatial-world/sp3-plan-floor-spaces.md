# T1 SP3 · Space from a floor: implementation blueprint

**Status:** **accepted by the owner, 2026-12-05, with the rulings in §15.1**, folded in below.
Implementation follows this PR's merge with no further planning cycle (§18). This file changes no
production code, schema or fixture. Everything not ruled is settled here under the standing
delegation ("simple, predictable concepts; sensible defaults; explicit workarounds") and the owner
rulings already recorded. **Capability:** `layout.space` (extended). **Base:** `main` at
`719131814` (#542, ML10 merged). **Concurrent lane:** ML11a in review (#543); ML11b follows it.

**Authority.** The approved [T1 proposal](./README.md#spaces) (rules 1–7, Q8, Q13, Q14), the
[SP3 slice](./implementation-prs.md#lane-sp-spaces), the ratified [SP-plan](./sp-plan-open-spaces.md)
(I1–I11, B1–B4), the [multilevel foundation](./multilevel-foundation.md) §3.5, §4, §5.2, §6 and §9,
the owner decision of 2026-12-02 admitting overlapping Spaces (foundation §4.1), the
[Layout contract](../../reference/layout.md) and design sketch 7c in
[t1-interaction-sketches.html](../../design-system/t1-interaction-sketches.html).

**Evidence limit.** Current behaviour was read from code at the base and cites `file:line`. Nothing
was run. Line numbers drift; the named functions are the anchor.

## 1. Verdict

SP3 is one cohesive implementation PR with **one format bump** (provisionally Layout 16) and no
new geometry kernel. The delivered foundation already does the hard part: the physical surface
stage claims a carrier top for any Room plane whose outline the carrier contains, publishes
`room-floor` on it, resolves nesting and overlap by one total order, and feeds supports, hosts,
Finishes, picking, Plan and Section from that one partition. A floor-backed Space is a Room record
whose outline is read from one floor Region instead of composed from Walls. What SP3 must build is
the **relation, its gate, its exclusion from Wall topology, its lifecycle and its authoring**.

The read of the code found six seams that would silently misbehave if the relation were added
naively (§3). The plan fixes each and witnesses it (§14).

| Layer | Owner | SP3 adds |
| --- | --- | --- |
| **Authored outline** | The floor Region's `footprint` | Nothing: the Space stores only `floorRegionId` |
| **Physical material** | The Region (carrier), minus voids, through `evaluateCarrierMaterial` | Nothing |
| **Semantic ownership** | The Room record (identity, name, `roomId` associations), and the stage's claim of the carrier top as `room-floor` | The relation, and a by-construction claim |

## 2. Destination and creator journeys

The destination is a building in which every meaningful horizontal place can be named without
enclosing Walls, on any Level and at any height, and in which naming a place never moves, cuts or
re-owns material.

| Place | Today | With SP3 |
| --- | --- | --- |
| **Terrace** outside a building, 0.30 m up (J10) | A floor Region; no name in the Spaces group; objects on it belong to no Space | Drawn with Terrace, it arrives as Space "Terrace", open to sky. Resize the floor and the Space follows |
| **Pavilion** (J10): floor, canopy, posts | Same, plus a canopy Region | Card reads **Open to sky · under Canopy 1** (existing readout) |
| **Mezzanine** at 2.4 m inside an 8 m hall, no Level (Grand Hall) | A floor Region on Ground; what rests on it is grouped in the hall | Space "Mezzanine" on Ground. A plinth on it belongs to Mezzanine; a plinth beneath it belongs to the hall |
| **Gallery slab** on Gallery Level with walled rooms on it | Rooms claim the slab inside their outlines; the remainder is anonymous slab top | **Make a space** names the slab "Gallery". Rooms keep their outlines (deeper nesting); the walkway between them is Gallery's floor |
| **Balcony** cantilevered from an upper Level | A floor Region | A named Space; railings arrive with ML11b and stand on it without changing it |
| **Atrium** opening through a gallery slab | A void cuts the slab | The Space's outline is unchanged; its area reads the cut material ("38.4 m² · 1 opening") |

Category changes in the [Grand Hall table](./multilevel-foundation.md#11-the-grand-hall-compatibility-assessment):
"rooms on the mezzanine" and "railings on balconies and mezzanines" move from 3a to production when
SP3 and ML11b both land. SP3 alone qualifies "named mezzanine, gallery, balcony and terrace".

## 3. What the code establishes

**Already correct, no change.**

- **Claim.** `claimsPlane` (`geometry/surface-stage/evaluate.ts:107`) claims a Room floor plane
  when flat floor carriers with a coincident top cover its convex rings by their **uncut** material
  (`material(carrier, true)`). A Room plane whose outline is the carrier footprint is claimed, and
  a void never flips the claim.
- **Precedence.** `planeRanker` (`surface-stage/precedence.ts:26`) orders coincident planes of one
  Level by nesting depth, then Room id; claimed area is partitioned among claiming planes only
  (`evaluate.ts:197–205`). Planes at different elevations never interact (`coincident`).
- **Membership.** `acceptedSceneRoomMembership` (`apps/editor/.../scene/room-membership.ts:42`)
  derives a Scene object's Space from the support witness of the surface it rests on. A claimed
  piece reports `source: { kind: 'room' }` (`room/floor-support/stage-support.ts:95`). Membership is
  therefore elevation-qualified already: an object on the mezzanine and one beneath it resolve to
  different surfaces.
- **Hosts and cover.** Overhead hosts are every downward stage surface (`stage.ts`); a Room with
  `overhead: 'open-to-sky'` emits no lid plane (`surface-stage/inputs.ts:93`) and its cover is
  `open`.
- **Subject base.** `subjectBaseReader` (`geometry/subject-base.ts:133`) lifts a record by its
  Level datum plus an optional `baseOffset`, so a compiled Space can carry its floor height to every
  consumer through the record, without editing them.

**Would break with a naive relation** (each is a §14 witness).

| # | Seam | Failure if untreated |
| --- | --- | --- |
| **F1** | `projectLevel` keeps a Room when `room.boundary.every(...)` (`level/projection.ts:59`) | An empty boundary passes `every`, so a floor-backed Space is projected into **every** Level. Splice then compounds it: `roomLevelOf` (`wall/junction-ownership.ts:227`) returns `undefined` for an empty boundary, so `spliceLevel`'s `rooms` predicate (`projection.ts:242`) never matches the stored record, and each Level edit appends a **duplicate** id |
| **F2** | Reconciliation's support rule retires a carried Space whose boundary is empty (`room/reconciliation.ts:472`, `'last-boundary-wall'`) | Any Wall edit anywhere on the Level retires every floor-backed Space |
| **F3** | `composeSpaceBoundary` fails `room_boundary_empty` (`room/reconciliation-boundary.ts:100`); the codec refuses an empty boundary (`wall/codec/parse-structure.ts:440`) | The record cannot load; `roomBoundaryPolygon` returns `null`, so `spacePlacementIssues`, membership's `floorArea` and duplicate readers skip it silently |
| **F4** | The codec's `roomLevelById` is filled only from boundary Walls (`wall/codec/parse-document.ts:470–500`) | `cross_level_reference` on an Object `roomId` or a door's `connectsRoomIds` naming a floor-backed Space is **never** checked: `roomLevel` is `undefined` |
| **F5** | The incremental gate re-checks Rooms through `roomsByWall` and `roomsByJunction` (`level/document-gate-changed.ts:190–200`) | A Region edit never re-admits the Space that follows it |
| **F6** | ML11a (#543) partitions Rooms into base classes by their boundary Walls (`room/base-class-reconciliation.ts`) | A Wall-less Room has no class; the wrapper refuses it as mixed or drops it |

Two smaller facts shape the design. `planRemoveRegion` (`room/region/edits.ts:393`) rewrites no Room
and drops the Region from void `cuts`; Region duplicate's lineage (`duplicateRegionSurfaceLineage`,
attached by the editor adapter in `region-planners.ts`) carries only `top` and `underside`. And
`levelContents` counts `projectLevel(...).rooms` (`level/planners.ts:321`), so F1 also miscounts the
Delete level confirmation.

## 4. Authored model

### 4.1 Encoding (Layout format 16, provisional; §12.2)

```ts
type LayoutWallFirstRoom = {
  id: string;
  name: string;
  boundary: OrientedWallRef[];        // empty exactly when floorRegionId is present
  virtualEdges: LayoutSpaceVirtualEdge[];
  overhead: LayoutSpaceOverhead;
  round?: LayoutRoomRound;
  /** The floor Region whose footprint is this Space's outline. Outline only. */
  floorRegionId?: string;
};
```

One optional key, following the precedent of `round` (presence states the fact). The collection,
type name, ledger family (`rooms`), `LayoutObject.roomId`, `connectsRoomIds` and
`LayoutSurfaceRef` are unchanged. "Floor-backed" is a derived reading of the record, as "open" is.

**Why a key on the Room and not a key on the Region.** Room identity is what every reference
already names (Objects, doors, Finishes, Experience targets). The foundation fixes the direction:
"the relation stores `regionId` only" (§9). A Region carries no Space fact (V-plan G8).

### 4.2 Invariants

| # | Invariant | Enforced by | Code |
| --- | --- | --- | --- |
| **I1′** | A Space has at least one Wall ref **or** follows one floor Region, never both | Codec | `room_boundary_empty` (neither), `space_floor_with_walls` (both) |
| **FB1** | A floor-backed Space has empty `boundary` and `virtualEdges` and no `round` | Codec | `space_floor_with_walls`, `space_floor_round` |
| **FB2** | `floorRegionId` names an existing Region whose `role` is `floor` | Codec | `missing_reference`, `space_floor_not_floor` |
| **FB3** | At most one Space follows a given Region | Codec | `space_floor_shared` |
| **FB4** | A floor-backed Space's `overhead` is `open-to-sky` | Codec | `space_floor_overhead` |
| **FB5** | The Space's Level is its Region's `levelId` (derived; there is nothing to disagree) | Derivation, step 5 | – |
| **FB6** | A floor-backed Space never takes part in face extraction, reconciliation, base classes, noding, I5, I6 or I7 | Topology entry points filter it out first | – |
| **FB7** | Its outline is the Region footprint, simple and positive by the Region's own validation. Its **owned surface area** is the area of the `room-floor` pieces published under its ref (§4.4) | Compiler, stage | – |
| **FB8** | Its floor surface is the carrier top inside the footprint, published as `room-floor` by construction; no generated membrane, lid or soffit exists for it | Surface stage | – |

**FB4, decided.** The proposal's rule 6 said Spaces made from a floor *default* to open to sky. A
`closed` intent generates a lid at the Space's ceiling, and a Space with no Walls has no ceiling
elevation to put one at. Physical cover is what a canopy, a roof or an upper slab supplies, and the
stage already reads it (Q8: intent on the Space, geometry physical). The Overhead control is shown
fixed with the reason. This narrows a default to a fact; it removes no admissible result.

### 4.3 Derivations

| Fact | Walled Space (unchanged) | Floor-backed Space |
| --- | --- | --- |
| Level | Boundary Walls' Level | `floorRegionId`'s `levelId` |
| Outline | `composeSpaceBoundary` | The Region footprint points, in stored order |
| Floor elevation (world) | Datum (+ class base from ML11b) | Datum + Region `elevation` (the floor's top) |
| `CompiledRoom.baseOffset` | Absent (class base from ML11b) | Region `elevation` |
| Ceiling elevation | Floor + max boundary Wall height | Equal to the floor elevation; no lid exists to place |
| Area shown on the Space Card | Compiled `floorPolygon` (unchanged) | Owned surface area (§4.4) |
| Cover | Stage rule 7 | `open` |
| Overhead host | Nearest downward stage surface above | Same |

### 4.4 Three areas, never conflated (owner ruling)

| Quantity | Definition | Shown on | Changes when |
| --- | --- | --- | --- |
| **Outline area** | Area of the authored footprint polygon | Nowhere as a headline; footprint readouts in the Region's Floor plate | The footprint is edited |
| **Physical material area** | Area of the carrier's evaluated top material: footprint minus every void that cuts it (`evaluateCarrierMaterial`) | **Region Card** | The footprint or a cutting void changes |
| **Owned surface area** | Area of the stage pieces published as this Space's `room-floor`: material area minus the pieces another Space owns by §6 precedence (nested walled Rooms, a lower-id overlapping claimant) | **Space Card** | Any of the above, or a nested or overlapping Space appears, moves or retires |

Owned surface area is read from the one stage partition, never recomputed by polygon Booleans in
the editor. It is exclusive by construction: summed over every Space on one surface, it never
exceeds that surface's material area, and no piece counts twice (W8). On the Gallery slab with two
walled rooms, the Region Card reads the slab's material, the Gallery Card reads the walkway, and
each room's Card keeps its own outline area as today.

### 4.5 One outline reader

`roomBoundaryPolygon` becomes the one **outline reader** for both kinds: it returns the footprint
for a floor-backed Space. That fixes F3's silent skips in every reader at once. Reconciliation never
asks it for a floor-backed Space (FB6), so its use as reconciliation evidence is unaffected.

## 5. Document gate and codec

Inserted into the existing step order (foundation §4.1), so a refusal still names its first cause.

| Step | Change |
| --- | --- |
| 1 Shape | `ROOM_KEYS` gains `floorRegionId` (`wall/codec/schema.ts:87`). `parseRoom` reads a non-empty string |
| 3 Identity | None |
| 4 References | FB2 (`missing_reference`, `space_floor_not_floor`), FB3 (`space_floor_shared`). I1′ replaces the unconditional `room_boundary_empty`. FB1 and FB4 |
| 5 Derivation | `roomLevelById` includes floor-backed Spaces from their Region (fixes F4). `space_spans_levels` is unreachable for them |
| 6 Per-Level topology | A floor-backed Space is present in exactly its Region's projection and is invisible to the topology validator (FB6) |
| 7 Physical | None: G5 already admits the carrier; the Space adds no material |

**Incremental gate (F5).** `document-gate-index.ts` gains `roomsByRegion`. A changed or removed
Region re-checks the Space that follows it, through the same path as `roomsByWall`. The existing
full-versus-incremental differential gains three edits: make a space, resize its floor, remove its
floor.

**Projection and splice (F1).** `roomLevelOf` gains the Region case (one Level reader for Rooms,
used by projection, splice and the codec derivation). `projectLevel` admits a floor-backed Space
only on its Region's Level. `spliceLevel` refuses a projection that installs a floor-backed Space whose Region is on
another Level, as it refuses a cross-Level boundary Wall today (`projection.ts:190`). `levelContents`
then counts correctly.

## 6. Compile and the surface stage

**Compile** (`geometry/rooms.ts`). A floor-backed Space is compiled in its Level's projection
from the Region source, not through `roomSourceFor`'s Wall path:

- `floorPolygon` and `ceilingPolygon` are the footprint; `walls`, `openings` and `openSides` are
  empty or absent; `overhead` is `open-to-sky`;
- `floorElevation` = datum + `elevation`; `ceilingElevation` = `floorElevation`;
- `baseOffset` = `elevation` (the shared reader of §12.1);
- `floorRegionId` is echoed on `CompiledRoom` for readers that must tell the kinds apart;
- `spacePreflight` (`rooms.ts:226`) skips it: the Region's own validation already proves a simple,
  positive footprint;
- the Room retention key adds the Region record identity, so a footprint edit recompiles exactly
  that Space (§13 locality).

**Stage.** No new rule. One by-construction short-circuit and one invariant:

- `claimsPlane` returns `true` without subtraction for the floor plane of a floor-backed Space
  against its own carrier. The geometric test would also pass, but proving equality of two convex
  partitions of one polygon in floating point is a needless dependence (witness W7 runs both).
- `surfaceInputs` builds the floor plane as today. Because the plane is claimed over its whole
  outline, no membrane piece and no soffit remain, so FB8 holds with no new branch. A debug
  assertion in tests checks that no `room-floor` membrane piece is ever published for a
  floor-backed Space.

**Precedence, as it falls out of the existing total order.**

| Configuration on one surface | Owner of the shared piece |
| --- | --- |
| Walled Room wholly inside a floor-backed Space (rooms on a slab) | The walled Room, inside its outline; the floor-backed Space keeps the remainder |
| Floor-backed Space wholly inside a walled Room (an inlay at datum named "Stage") | The floor-backed Space, inside its footprint |
| Partial overlap where both claim | Lower Room id (owner decision, 2026-12-02) |
| Partial overlap where only the floor-backed Space claims (a partial slab under a Room's outline) | The floor-backed Space: only claiming planes partition carrier area (`evaluate.ts:197`) |
| Different elevations (mezzanine over hall floor; gallery over terrace) | No interaction |

Two floor-backed Spaces can never share a surface: their carriers would overlap in plan and band,
which G5 already refuses.

## 7. Reconciliation and topology

FB6 is enforced at the entry points, not inside the delicate modules:

- `reconcileRooms` partitions the baseline into walled Spaces, which run unchanged, and
  floor-backed Spaces, which are **carried verbatim** into the result in baseline order (fixes F2).
- ML11a's base-class wrapper receives walled Spaces only (fixes F6). A floor-backed Space has no
  class and is never "mixed".
- Face extraction, I5 certification and `spacePlacementIssues` iterate walled Spaces only.
  `spacePlacementIssues` already filters to open Spaces first (`space-placement.ts:42`); the
  floor-backed filter goes in the same place.
- `planRemoveRoom`, `planWallFirstRoomMove`, rotation, Room duplicate, exact dimensions, Round and
  Add a floor above refuse a floor-backed Space with words (§11). None of them can reach it
  through a Wall, since it has none.

**Raised Walls on a floor (ML11b, either merge order).** A railing drawn on a terrace edge does
not change the Space. A ring of raised Walls that closes on the terrace forms a face in its own base
class, and reconciliation births an ordinary Room there. Its outline (Wall centerlines) lies
inside the footprint, so §6's precedence gives the new Room its outline and leaves the terrace the
rim. This is the slab-with-rooms case, deterministic and admitted. It is not converted or merged.

## 8. Lifecycle

| Operation | Result | History |
| --- | --- | --- |
| **Terrace** stroke (Box or Line) | One floor Region and one Space following it, created from one capture | One entry |
| **Make a space** on a floor Region's Card | One Space following it; lineage carries the top's Finish (§10) | One entry |
| Move, rotate, resize, add or remove a corner of the floor | The Space follows by derivation; no Space record changes | One entry, as today |
| Set the floor's elevation or thickness | The Space's floor moves with the top | One entry |
| A void cuts the floor | Outline unchanged; area reduced; the void's reveal is not part of the Space | Per ML10 |
| Datum edit with carry | The Space moves with its Level; content resting on it is carried by the existing qualification, since its claimed pieces are owned by the carrier | Per ML5 |
| **Remove space** on the Space's Card | The Space retires (§8.1); the floor stays; lineage returns the Space's floor Finish to the Region top (§10) | One entry |
| **Erase or delete the floor** | The Region goes and the Space retires with it in the same candidate (§8.1); the consequence line names both and the resting disclosure is kept | One entry |
| **Duplicate** the floor (Region Card) or the Space (Space Card) | A new Region and a new Space; the copy carries the same Finish (Q3) | One entry |
| **Delete level** | The Space is counted and removed with its Level | Per ML8 |
| **Add a floor above** on a floor-backed Space | Refused, existing words: "Add a floor above needs a room bounded by walls." | None |
| Rename | `planRoomMetadataUpdate`, as for any Space | One entry |
| Overhead change | Refused with the FB4 reason | None |
| Undo, Redo | Snapshot restore with captured ids; the Space and the floor return together | – |

### 8.1 Retirement is atomic and local (owner ruling)

A floor-backed Space retires through exactly two operations, Remove space and erasing its floor
(Delete level removes it with everything else on the Level). Retirement is one candidate, one gate
run, one history entry:

1. **Layout references** naming the Space are cleared in the same planned document: every Object
   `roomId` and every Opening `connectsRoomIds` entry (the portal relation). A door left with one
   remaining related Space keeps it; the gate admits the result or refuses the whole operation.
2. **Scene references**: the Space's `room-floor` Finish assignment is pruned by the existing
   lineage application (`applySurfaceLineage` prunes refs that resolve `retired`), in the same
   compound Layout + Scene candidate. Scene carries no other Room id (the Scene codec rejects
   `roomId`).
3. **Nothing else changes.** Walled Rooms, including Rooms drawn on the floor, nested in its
   footprint or overlapping it, keep their records, ids, boundaries, names, Finishes and every
   reference to them byte-for-byte. No Wall is created, moved or rewritten; no outline is converted;
   no other Space is renamed or re-ownered except by the stage re-partitioning pieces the retired
   Space no longer claims (an overlapping walled Room may now own them).
4. **When the floor goes too**, walled Rooms that stood on it lose that carrier. Their floors fall
   back to whatever the stage gives a Room plane with no claiming carrier (their own generated
   floor), exactly as erasing an unnamed slab does today. Their records are untouched.

Undo restores the Space, the Region, the cleared references and the pruned Finish together from
the snapshot. A refusal at any step leaves the document, Scene and history unchanged.

**Remove space** is generalised from open Spaces to floor-backed Spaces in `planRemoveSpace`
(`wall/topology/rooms.ts:141`). Its `not_open_space` refusal stays for enclosed Rooms. A
floor-backed removal releases no Junction.

**Erasing the floor removes the Space** is ruling E1 (§15.1). It supersedes the original
acceptance sentence "unless a Wall still bounds it": there is no automatic outline-source
conversion, and independently authored walled Rooms are preserved (§8.1).

**No other operation creates a floor-backed Space.** Add a floor above's storey slab, a Region
duplicated from a floor without a Space, Cut opening and every fit leave the Spaces table alone.

## 9. Overlap, nesting and the I7 boundary

- **I7 is unchanged and does not apply to floor-backed Spaces.** It remains the open-Space placement
  gate between Wall-composed Spaces. Extending it would make a Region move or a Terrace stroke
  refuse because of a name, which the owner's 2026-12-02 decision forbids without approval.
  A floor-backed Space may therefore overlap any Space, on any surface, with ownership from §6.
- **Point ownership** for Scene objects is the support witness (§3), never a 2D polygon test.
  `spaceAtPoint` (`geometry/queries.ts:110`) has no production caller and is left alone.
- **Plan picking.** `findPlanHitRoom` (`apps/editor/.../layout/plan-hit.ts:466`) prefers the
  highest `room-floor` polygon under the pointer. It must read only Space floors the Plan's
  physical tier admits as pickable (cut or beneath), so a mezzanine above the cut never steals the
  hall's floor click. This is the ML8 tier rule applied to the Space's floor plane; witness W12.

## 10. Identity, lineage and T2

- **Ids.** The Space and, for Terrace and Duplicate, the Region are allocated from the operation's
  one capture (`rooms` and `regions` families). Redo replays both.
- **Surface references.** Unchanged kinds. The floor-backed Space's floor is
  `{ kind: 'room-floor', roomId }`; the carrier keeps `region-face` for its underside and edges.
  A pick on the claimed top returns both the Space ref and the carrier (stage output, unchanged).
- **Lineage** (C6, world phase on horizontal faces, no chart shift):

  | Operation | Lineage row |
  | --- | --- |
  | Make a space | `region-face top` → `room-floor` of the new Space |
  | Remove space | `room-floor` → `region-face top` |
  | Terrace | None: nothing is finished yet |
  | Duplicate | The existing Region rows, plus source Space `room-floor` → copy's `room-floor` |
  | Erase the floor | Both retire; Finish assignments prune; Undo restores (existing rule) |

  `RegionPlan` gains the optional `surfaceLineage` already carried by Wall-first plans, and the
  editor applies it through the existing Layout + Scene compound path. Lineage application
  **copies** an assignment to its target and keeps a live source's own assignment
  (`project-model/src/surface-lineage.ts`).
- **Nested Rooms keep their own finishes (owner ruling).** SP3's lineage rows name only two refs:
  the floor-backed Space's `room-floor` and its Region's `region-face top`. They never source or
  target another Room's `room-floor`, so a walled Room nested on the slab keeps its own assignment,
  or its own absence of one, byte-for-byte through Make a space, Remove space, Duplicate and floor
  erase. Make a space copies the top's Finish to the new Space ref only; because the stage renders
  each piece by its owner's ref, the walkway keeps its look and each nested Room keeps its own.
  Remove space copies the Space's Finish back to the top only when the top has no assignment of its
  own; when it does, the top's own assignment wins (the existing winner rule) and the report says
  so. W13 and W17 witness both.
- **C11** holds: each piece has one ref; a floor-backed Space's ref spans the carrier's pieces with
  continuous world phase across void cuts.
- T2 needs no change. Space scope (`surfacesOfSpace`) answers the floor-backed Space with its floor
  only; it has no Wall sides and no lid.

## 11. Authoring experience

Shell surfaces are reused; no new landmark. Copy below is final unless review changes it.

**Create.**

- **Terrace** creates a floor Region and its Space in one gesture. The live tag reads
  `Terrace · new space · +0.30 m`. The name is the next unused "Terrace", "Terrace 2" through the
  existing Room allocator (`createAuthoringRoomAllocator(capture, 'Terrace')`), and the name field
  is ready to type on commit, as for SP2.
- **Make a space** on a floor Region's Card, offered when no Space follows it. The default name is
  the Region's authored name, else "Open Space n". Add a floor above's slab is the typical subject:
  naming the gallery walkway.

**Select and edit.**

- A click on a floor-backed Space's floor (3D, or Plan where the tier admits it) or on its name
  label selects the **Space**. The carrier is the Space's material, so the floor is one subject to
  the creator: selecting the Space shows the **floor's handles** (corner knobs, body drag, turn
  mark, height ray). Each handle writes the Region planner it writes today; the Space follows by
  derivation. This is sketch 7c's "not edited separately: the dashed edge has no grips here".
- The **Region** stays a subject. It is reached from the Space Card (`Floor · Terrace floor ›`), the
  Index and its edge, which still offers **Add corner here**. A Region that backs a Space and has no
  authored name is labelled "*Space* floor" everywhere names appear (§6.14 label rule extended).
- **Plan ink.** The outline draws with the existing Region outline; the name label sits at the
  footprint's pole of inaccessibility as for Rooms. No dashed open-side ink: a floor-backed Space
  has no virtual edges.

**Space Card.**

| Field | Floor-backed Space |
| --- | --- |
| Kind line | **Open space** (the existing word), with the Level chip on a non-working Level |
| Name | Editable |
| Area | Owned surface area (§4.4); "· 1 opening" when a void cuts it. The Region Card shows the material area |
| Floor | `Terrace floor · +0.30 m · 0.10 m thick ›` (the step to the Region Card) |
| Overhead | **Open to sky**, fixed, with the reason on hover: "A space on a floor has no walls to carry a ceiling. Draw an overhead region to cover it." Reads **· under *name*** where the existing readout applies |
| Bounds | **Follows a floor** (in place of "3 walls · 1 open side") |
| Actions | **Remove space**, **Duplicate**, **Work here**, Lift where an overhead lies over it |

**Index.** One Spaces group per Level, as today. A floor-backed row reads **Open space**. The
Regions group keeps the Region, with the relation "Floor of *Space*".

**Erase and delete.**

- Eraser or Delete on the floor: the consequence line reads **Removes Terrace and its floor**, then
  the existing resting disclosure ("4 things resting on it stay where they are").
- **Remove space**: **Keeps the floor · Terrace stops being a space**.
- Delete level: the count of Spaces includes floor-backed Spaces.

**Readings.** Lift offers nothing for an open-to-sky Space, as the SP-plan already rules; *Lift
everything* still lifts lids above it. Slice, Section and Reveal interior read the carrier as
today. Section labels the floor-backed Space on its cut floor like a Room. **Visitor** receives the
same compiled carrier with its `room-floor` Finish and nothing editor-only: no outline ink, no
label, no handles.

**Refusal copy.**

| Situation | Code | Words |
| --- | --- | --- |
| Overhead set to Closed | `space_floor_overhead` | "A space on a floor has no walls to carry a ceiling. Draw an overhead region to cover it." |
| Make a space on a floor that already has one | `space_floor_shared` | "Terrace floor already belongs to Terrace." |
| Make a space on an overhead Region | `space_floor_not_floor` | "Only a floor can carry a space." |
| Room move, rotate, Room duplicate, exact dimensions on a floor-backed Space | `space_follows_floor` | "Terrace follows its floor. Move or resize the floor instead." (the selection's handles already do) |
| Add a floor above | existing | "Add a floor above needs a room bounded by walls." |
| A gesture whose captured Region was removed | `unknown_region` | "Terrace floor no longer exists." |

## 12. Coordination with ML11b and format admission

### 12.1 Shared contracts

| # | Contract | SP3 obligation | ML11b obligation | Whoever lands first |
| --- | --- | --- | --- | --- |
| **SC1** | `CompiledRoom.baseOffset?: number`, read by `subjectBaseReader`, is a Space's floor height above its datum | Sets it to the Region `elevation` | Sets it to the class base | Adds the optional field and its reader test; the second fills its own case |
| **SC2** | One compiled floor-elevation rule: `floorElevation = datum + (baseOffset ?? 0)` in `compileRoom` | Uses it | Uses it | Same |
| **SC3** | Topology entry points receive **walled** Spaces only (FB6) | Adds the filter before the base-class wrapper and the open-Space gate | Keeps the filter when it re-enables open-Space placement per class (#543 ruling 6) | SP3 adds it; until then nothing Wall-less exists |
| **SC4** | Plan picking reads a Space floor at its own elevation through the physical tier (W12) | Required: a mezzanine | Required: a raised Room | Same function, `findPlanHitRoom`; one witness per lane |
| **SC5** | `roomBoundaryPolygon` is the outline reader for every kind | Footprint case | Unchanged | SP3 |
| **SC6** | One Layout format change per PR, fixtures regenerated in the PR that bumps (C7) | Bumps once | Bumps once | See §12.2 |

Neither lane edits the other's field: `Wall.baseOffset` lives in `WALL_KEYS`, `Room.floorRegionId`
in `ROOM_KEYS`. Code overlap is confined to `geometry/rooms.ts` (SC1, SC2), `room/reconciliation.ts`
or the base-class wrapper (SC3) and `plan-hit.ts` (SC4), each a few lines.

### 12.2 Format admission

- **Provisional reservation:** format 15 for ML11b (`Wall.baseOffset`), format 16 for SP3
  (`Room.floorRegionId`).
- **State at acceptance (2026-12-05):** `main` admits 14. ML11a (#543) is open and changes no
  format; ML11b has no PR. SP3 implementation therefore starts by reading `main`'s constant and
  bumps it by one; it rebases onto whatever lands first and re-reads.
- **Merge order decides, not the reservation.** Whichever PR merges first takes **15**. The other
  rebases, takes **16**, and regenerates fixtures in its own PR. Neither waits for the other.
  `KNOWN_LAYOUT_FORMAT_VERSIONS` always holds exactly one value.
- **Code is version-neutral.** Each PR refers to `LAYOUT_WALL_FIRST_FORMAT_VERSION`, never a
  literal, in code and tests. Its docs say "the format that adds `floorRegionId`" until it merges.
  The rebase is then one constant and one fixture regeneration.
- **Strict refusal, no migration.** The new reader refuses the previous version as
  `unsupported_format_version`, per Invariant 5 and the standing pre-beta rule. The refusal
  coverage per family moves with the bump.
- **Serialization with T2.** Fixture regeneration takes its turn in the C7 order with any Scene
  bump in flight.

## 13. Locality and integration boundaries

**Locality guarantees** (counted, never timed; foundation §8 rules):

| Edit | Re-evaluated | Witness |
| --- | --- | --- |
| Resize the floor | That Region, that Space's compile slot, and stage surfaces meeting the old and new extents | Counters `compile:room`, `stage:surface` |
| Rename or remove the Space | That record; the stage re-evaluates only the surfaces its ref was published on | Same |
| Any Wall edit on the Level | No floor-backed Space is touched by reconciliation | `reconcile:floor-backed-carried` equals the count, and no other counter names them |
| Edit on another Level | Nothing on this Level | Existing per-Level reuse counters |

**Integration boundaries.**

| Unit | SP3 touches | SP3 does not touch |
| --- | --- | --- |
| layout-core codec and gate | Keys, references, derivation, `roomsByRegion` | Region or void validation; G5 |
| layout-core projection | Room admission and splice guard | Junction ownership |
| layout-core compile and stage | Floor-backed compile source; one claim short-circuit; retention key | Material, contact, precedence, mount, sloped evaluation |
| layout-core planners | Terrace (Region + Space), Make a space, Remove space, Region remove, Region and Space duplicate, refusals in Room planners | Wall chain, noding, dissolve, voids |
| layout-core reconciliation | One partition at the entry | Correspondence, survivors, carry rule internals |
| project-model | Inherits the bump through `validateLayoutPayload` | Capability gate, envelope, Scene |
| Editor adapters | Terrace session, Space Card, Region Card action, selection routing, plan-hit tier, Index row, consequence lines | Scene placement, Camera, Experience, Look |
| Visitor | Nothing new: parity test only | – |
| camera-core | Nothing | – |

`npm run test:arch` holds: no new import edge; the visitor reaches the carrier through the
existing compiled Region path. Files at zero headroom in `tools/metrics/budgets.json` are split
before lines are added; `room/reconciliation.ts` takes its partition through the existing
`base-class-reconciliation.ts` wrapper rather than growing.

## 14. Implementation slice and acceptance

### 14.1 One PR, in commit order

1. **Format and gate.** Key, I1′, FB1–FB4, derivation (F4), `roomsByRegion` (F5), projection and
   splice (F1), the bump and fixture regeneration.
2. **Topology exclusion.** SC3 partition (F2, F6); `roomBoundaryPolygon` footprint case (F3, SC5).
3. **Compile and stage.** Floor-backed source, `baseOffset` (SC1, SC2), claim short-circuit,
   retention key.
4. **Planners.** Terrace, Make a space, Remove space, Region remove and duplicate with the Space,
   lineage, refusals.
5. **Editor.** Terrace tag and naming, selection routing and handles, Space and Region Cards, Index,
   plan-hit tier (SC4), consequence lines.
6. **Docs.** Promote §4–§9 into the [Layout contract](../../reference/layout.md#spaces-persisted-room-records)
   and [persistence](../../reference/persistence.md); update the T1 README and this programme's
   indexes; delete this file.

**Split line, only if review asks for it.** Commits 1–4 can land alone as `SP3a` (format and core,
no producer in the editor, as SP1a did) and 5–6 as `SP3b`. The evidence does not require it: the
core is filters and one compile source, and the editor reuses the Region and Space surfaces.

### 14.2 Acceptance witnesses

Core tests through the real planners and gate. Every refusal is byte-identical before and after,
with no history entry.

**Browser backend (owner ruling).** **WebGPU is the required acceptance backend**: W12, W15 and W16
run and are recorded on WebGPU at the approved widths. WebGL2 compatibility is retained, not
qualified exhaustively: one smoke on WebGL2 loads the W16 project, renders the terrace and the
gallery walkway with their Finishes, selects a floor-backed Space and reports no console error.

**G0 without fragile goldens (owner ruling).** Exact correspondence is asserted where it is exact
across runtimes, and differentially in one process where it is computed:

- authored bytes: every regenerated fixture's canonical serialization differs from its base text
  **only** in `formatVersion` (a string-level assertion; canonical JSON is runtime-stable, as the
  existing `canonicalSha256` contract already relies on);
- derived output: a **Space-free differential** in one process. For each fixture with a
  floor-backed Space, compiling with the Space and with it removed gives identical outputs except
  that Space's compiled record, its `room-floor` ref on the pieces it owns, and membership read
  from those pieces. Existing tests run unchanged;
- SP3 adds **no** frozen digest of derived float geometry. Where an existing frozen derived digest
  covers a fixture, its expectation must not move in this PR; a move is a G0 failure, not a
  re-pin.

| # | Witness | Falsifier |
| --- | --- | --- |
| **W1** | G0 as defined above: authored bytes differ only in `formatVersion`; the Space-free differential holds on the Grand Hall subset, the J10 pavilion and the gallery slab; no existing derived-digest expectation moves | The new key leaks into keys, order or reuse, or a frozen expectation is re-pinned |
| **W2** | Codec refusals, one fixture each: I1′ neither and both, FB1 round, FB2 missing and overhead Region, FB3 shared, FB4 closed; previous format refused | A greedy parse accepts a mixed record |
| **W3** | Two-Level document below admission and admitted: the Space projects into its Region's Level only; `levelContents` counts it once; a planner run on either Level splices back with the Space present exactly once; splice refuses a foreign install (F1) | It appears on every Level, or a splice duplicates its id |
| **W4** | An Object `roomId` and a door `connectsRoomIds` naming a floor-backed Space on another Level refuse `cross_level_reference` (F4) | Silent admission |
| **W5** | Full-versus-incremental gate differential with make, resize, remove floor (F5) | A Region edit leaves the Space unchecked |
| **W6** | Every Wall planner (chain, delete, split, join, move, round, duplicate) on a Level with a floor-backed Space carries it verbatim; ML11a raised-class edits likewise (F2, F6) | Retired as `last-boundary-wall`, or refused as mixed |
| **W7** | Stage: the floor-backed claim equals the geometric claim on a convex, an L-shaped and a 64-point footprint; no `room-floor` membrane piece and no soffit for it; incremental equals from-scratch after each §8 edit | Two partitions disagree, or a membrane reappears inside a void |
| **W8** | Precedence table of §6, one case per row, including rooms on a slab made a Space (rooms keep their outlines; walkway is the Space's). Owned surface areas on one surface sum to at most its material area; the Space Card reads owned area and the Region Card material area (§4.4) | A walled Room loses its floor to the slab Space, or a piece counts twice |
| **W9** | Membership: plinths on the mezzanine, beneath it on the hall floor, and on a gallery walkway resolve to Mezzanine, Hall and Gallery | 2D containment groups the plinth beneath into Mezzanine |
| **W10** | A void through the floor: outline and claim unchanged, area reduced by the cut, Space ref continuous across the cut, Undo restores | The void flips the claim or the outline |
| **W11** | Lifecycle table §8, one test per row; Undo and Redo byte-identical with the same capture. Retirement (§8.1) by Remove space and by floor erase clears every Object `roomId` and door `connectsRoomIds` naming the Space and prunes its Finish in one candidate | A floor erase leaves an orphan Space or a dangling reference, or cleanup takes a second entry |
| **W12** | Plan from Ground at the default horizon: a click on the hall floor under a 2.4 m mezzanine selects the hall; from a horizon on the mezzanine it selects the mezzanine (SC4) | Highest floor wins regardless of tier |
| **W13** | Lineage: Make a space keeps the top's Finish visible on the same pieces; Remove space returns it (and yields to a top that has its own); Duplicate carries it | A Finish disappears on naming, or a Remove overwrites the top's own Finish |
| **W17** | Nested Rooms preserved: on a slab with two walled rooms, one finished and one unfinished, Make a space, Remove space, Duplicate and floor erase leave both Room records, their references and their Finish assignments byte-identical (rendered floors fall back only when their carrier goes) | Any nested Room record, reference or Finish changes, or a Wall is synthesized |
| **W14** | Locality counters of §13 on a 40-Space fixture | Any Wall edit counts a floor-backed Space |
| **W15** | Visitor parity: the visitor's Layout primitives for the Grand Hall subset equal the editor's minus editor streams; no outline ink or label | Editor ink ships |
| **W16** | Live journey on WebGPU, signed in: draw a terrace, rename it, place a bench, resize the floor, cut an opening, save, reopen, erase the floor, Undo; then name a gallery walkway beside two walled rooms on a slab. Plus the WebGL2 smoke | Any step needs a workaround |

## 15. Decisions

### 15.1 Owner rulings (2026-12-05)

| # | Ruling | Folded into |
| --- | --- | --- |
| **R1** | **E1 accepted**: one outline source; erasing the floor retires the Space. No automatic outline-source conversion. Independently authored walled Rooms are preserved when a floor-backed Space retires | §8, §8.1, W11, W17 |
| **R2** | **E2 accepted**: Terrace always creates a Space. No Terrace palette toggle | §8, §11 |
| **R3** | Physical material area and exclusively owned Space surface area are distinct quantities | §4.4, §11, W8 |
| **R4** | Retirement clears references atomically; Finish lineage preserves independently finished nested Rooms | §8.1, §10, W11, W13, W17 |
| **R5** | WebGPU is the required browser acceptance backend; WebGL2 compatibility is retained without exhaustive fallback qualification | §14.2 |
| **R6** | SC1–SC6 are coordinated with ML11b and format admission is reconciled in actual merge order | §12 |
| **R7** | Exact G0 correspondence without cross-runtime golden-digest fragility | §14.2, W1 |
| **R8** | Implementation proceeds after this PR merges with no further planning cycle; implementer owns verification and fix–review cycles; a fresh-context frontier reviewer checks consequential correctness and contract violations only; green exact-head CI and durable acceptance evidence; the implementation PR is not merged by the implementer | §18 |

The decision records below are kept as the reasoning behind R1 and R2.

**E1. Erasing the floor removes the Space; Walls never keep a floor-backed Space alive.**
The approved SP3 sentence reads "removing the floor removes the Space unless a Wall still bounds
it" (sketch 7c says the same).

- *Recommended:* a Space's outline has **one source**, Walls or a floor (I1′). Erasing the floor
  removes the Space, named in the consequence line, and Undo restores both. A creator who wants a
  walled place on a terrace draws the Walls: they form an ordinary Room whose floor the terrace
  claims (§7).
- *Why not keep the sentence:* the multilevel foundation made the floor relation "outline only".
  Keeping a Space alive on Walls after its floor goes means converting a footprint into Wall refs
  and virtual edges. Footprints are drawn to outer Wall faces and Space boundaries run on Wall
  centerlines, so the conversion is a tolerance match that rarely applies and is never predictable.
  A mixed record (Walls *and* a floor) would also give the Space two outlines to reconcile, the
  "two truths" the SP-plan rejected for virtual edges.
- *Cost of the alternative:* a conversion planner, a tolerance policy, a mixed-record encoding with
  a precedence rule between the two outlines, and reconciliation of floor-backed Spaces. Roughly
  doubles SP3's core scope and enters the module the plan otherwise leaves untouched.

**E2. Terrace always creates a Space.** Design authority (J10, sketch 7c, the proposal) says a
floor drawn with Terrace "arrives as a Space". After ML, Terrace is also the tool for platforms,
daises and inlays, so a creator drawing a plinth-like platform gets a named Space too.

- *Recommended:* keep the approved behaviour. **Remove space** is one action on the Space Card,
  leaves the floor, and its consequence line says so. The Spaces group gains entries only for things
  drawn with Terrace.
- *Alternative:* a **Space** toggle in the Terrace palette, on by default and remembered for the
  session. Adds one control; no core change either way.

### 15.2 Settled here

| # | Decision | Reason |
| --- | --- | --- |
| D1 | One optional key `floorRegionId` on the Room record | Every reference already names the Room; foundation §9 "stores `regionId` only" |
| D2 | Floor role only; overhead Regions never carry a Space | A canopy is physical cover, not a place (Q8) |
| D3 | FB4: a floor-backed Space is open to sky | No Walls, no ceiling elevation; physical cover is read from the stage |
| D4 | Floor-backed Spaces are outside I7 and admit overlap with any Space; ownership by the stage total order | Owner decision 2026-12-02; G5 already separates floor-backed Spaces from one another |
| D5 | The claim is by construction for the followed carrier | Removes a floating-point dependence; W7 proves equivalence |
| D6 | Membership stays the support witness; no 2D point test | Already elevation-correct |
| D7 | Selecting the Space shows the floor's handles; the Region stays reachable | Sketch 7c: one subject to the creator, no second editing path |
| D8 | Make a space and Remove space carry the Finish both ways by lineage | Naming a place never changes how it looks |
| D9 | Duplicate copies Region and Space together, from either Card | Q3: copies, never shares |
| D10 | Raised-Wall rings on a floor become ordinary Rooms nested in the floor-backed Space | Existing precedence; no conversion |
| D11 | Merge order assigns 15 and 16 | Neither lane waits |
| D12 | One PR, with a stated split line | Core is filters and one compile source |

## 16. Risks, limits and deferred work

1. **Two names for one floor.** The Space has a name and the Region may have one. The derived
   "*Space* floor" label avoids two invented names; an authored Region name is shown as authored.
2. **Owned area versus outline area.** A floor-backed Space's Card reads owned surface area,
   which shrinks with a void or a nested Room; a walled Room's Card reads its outline area, as
   today. The Card states the opening count so the difference reads as intended. Aligning walled
   Rooms to owned area is outside SP3.
3. **Plan picking (SC4)** is the one editor seam whose current tier handling for Room floors was not
   read to the end. W12 is its acceptance; if the tier is not available to `findPlanHitRoom`, the
   PR threads it from the Plan evaluation rather than adding a second tier rule.
4. **Whether a 3D click on a claimed slab piece selects the Room or the Region today** was not
   established. SP3 routes claimed pieces of floor-backed Spaces to the Space (D7) and leaves
   walled-Room claims as they are; the PR records the current behaviour in a test before changing
   anything.
5. **Deferred, seams kept:** a floor-backed Space on a sloped surface (floors are flat by G7); contour
   arcs on footprints (§12.3 of the foundation, inherited automatically when Regions gain them);
   borrowed boundaries that let a floor-backed Space stop at a tall Wall (§12.1); a portal relation
   from a door to a floor-backed Space on the same Level is admitted by the existing gate once F4 is
   fixed, but no authoring surface offers it in SP3.
6. **Outside:** Zones; Space-to-Space adjacency graphs; partial-depth floors; any automatic Space
   creation from geometry.

## 17. Effort

M–L, consistent with foundation §13. Core 3–4 days (gate, projection, partition, compile, planners,
W1–W11, W13–W14); editor 2–3 days (Terrace, Cards, selection, plan-hit, journeys W12, W15–W16).
No dependency on ML11a or ML11b beyond §12; a concurrent ML11b costs one rebase of the format
constant and a fixture regeneration.

## 18. Execution and closeout

- **Start.** On this PR's merge, branch from `main`, re-read the format constant (§12.2) and the
  ML11a/ML11b state, and implement §14.1 in order without another planning cycle.
- **Verification.** Focused runs of the touched contracts per commit (`layout-core` groups one at
  a time, `npm run test:arch`, `check:docs`), then the browser witnesses on WebGPU. CI runs the broad
  lanes.
- **Review.** After the core and again before closeout, a fresh-context frontier reviewer checks
  only consequential correctness and architectural-contract violations (the AGENTS.md invariants,
  FB1–FB8, §8.1, SC1–SC6, G0), reporting every verified finding, ranked. Findings are fixed and
  re-reviewed until none remain.
- **Evidence.** The acceptance record (W1–W17 with test names, the WebGPU journey screenshots and
  the WebGL2 smoke) lives on the implementation PR, linked to the passing run on its exact head.
- **Closeout.** The PR is marked ready (or labelled `verify`) on its final head and declared
  ready to enqueue only with that head's required checks green. The implementer does not merge it.
  §14.1 step 6 promotes this plan into the reference docs and deletes this file in that PR.
