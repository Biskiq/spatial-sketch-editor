# Layout — architectural authority

**Owns:** architectural topology, levels, placed structures, reusable definitions, validated
alternatives, Walls/Junctions, Rooms/Spaces, hosted Openings, Horizontal Regions, Voids and the
runtime-safe representation. One canonical compiler produces geometry and query records.
Representation consumes that output; it never reconstructs a second topology or navigation authority.

## Wall-first model

The Wall is the authored primitive; its spatial role is derived. Walls in a closed enclosure bound
it, a Wall that encloses nothing is free-standing, and a Wall drawn across an enclosed Room divides
it. Room geometry stays derived and is never directly editable.

```text
Walls/Junctions → physical architecture + explicit connectivity
Rooms           → persistent semantic enclosed regions
Openings        → hosted by canonical Walls
Layout objects  → Level-scoped / floor-local
```

- **Junctions** are first-class, persisted nodes. A Wall's `centerline` is either a straight `line`
  between its endpoint Junctions or an explicit `cubic-chain` through them and its ordered interior
  bend points. Endpoints stay Junction-owned; the chain stores no endpoint point. Bend points carry
  stable identity; spans are positional (`spans.length === knots.length + 1`), one cubic each, and
  carry no identity. The persisted controls are the read-path authority: nothing re-derives or
  re-fits them, so subdivision and translation stay exact. Evaluating the stored cubics to render
  them is permitted.
- **Wall orientation** (start → end) is stable and identity-bearing because Opening `offset` is
  measured in metres from the canonical Wall start.
- **Connectivity is Junction ID equality, not proximity.** An explicit Junction snap or shared
  committed coordinate joins Walls. An unaccepted snap, a hover radius or a near miss connects
  nothing. Two independent Wall groups may occupy the same plan location or cross: the placement
  commits and creates no Junction, no shared Wall and no split. Within one connected component, a
  crossing, collinear overlap or self-intersection refuses.
- **Overlap is placement, not connection.** The editor may read "overlaps, not joined" on a
  coincident stretch; that is presentation state, never authored, serialized, in history or a
  validity rule, and it welds nothing.
- **A duplicate is a free island** with new ids for every copied Wall, Junction, Opening and Room.
  A copied door keeps position and size but not its relation to a Room outside the copy, and that
  dropped relation is named before placement.

**Commit identity.** Junction resolution is global: a draft endpoint within the `1e-9` identity
tolerance of any baseline Junction adopts that Junction's stored coordinate and ID. Retirement is
scoped: noding retires only coincident duplicate records participating in the committed
relationship, because a baseline already carrying two records for one node is a pre-existing defect
that a gesture must not silently rewrite. Snapping is separate: what connects is the committed
coordinate, so exact or near-exact unsnapped input can join an existing Junction deliberately. The
`1e-9` tolerance is coordinate identity only, never a screen-space acquisition or intersection
tolerance. Core and editor closure are distinct: the planner closes a chain implicitly when its
final point coincides with its first; the editor run closes by resolved Junction ID.

**Geometry envelope.** Authored Wall height/thickness, Opening offset/width/height/sill height and
each Wall span are limited to 1,000 m. A straight Wall is measured by its chord; a curved Wall by
its control-polygon length, which bounds its arc length. Junction positions are not dimensions, so
rigid translation remains unrestricted. Exactly 1,000 m is accepted; an over-limit edit refuses
without changing source or history, and canonical reads refuse an imported Layout before compilation
or Stage admission with a subject-specific issue.

**Vertical model.** `LayoutWall.height` is the Wall's **eave** and `LayoutWall.top` is its required
authored shape: `top(s) = height + rise(s)`, measured upward from the Wall's base, which is its
Level datum plus the optional floor-local `baseOffset` (absent means 0). So
`bottomY = level.elevation + (wall.baseOffset ?? 0)` and
`topY(s) = bottomY + wall.height + top.rise(s)`. `top` is one
of `level` (no payload), `slope` (`startRise`, `endRise`) or `gable` (`startRise`, `endRise`,
`apexRise`, `apexOffset`). Rise is at least `0`, linear in centerline **station** between
breakpoints, and the smallest end rise is exactly `0`, so `height` is always the lowest point of the
top and each shape has one encoding. A slope has one zero end and one end above the height epsilon;
a gable's apex must exceed both ends and lie inside the Wall's derived length
(`wall_top_apex_outside`, blocking). A closed Wall must be level (`closed_wall_level_only`).
`height + maximum rise` is within the geometry envelope, and an Opening must fit under the **lowest**
top over its own interval, not one scalar for the Wall. The compiled top profile exists only for a
non-level top, so a level Wall keeps its records, cache key and mesh buffers. Compiled Wall
sections still split only at Openings, never at the apex: a section's `topY` is the **maximum** of
the top over its span, so every height bound stays conservative, and a consumer needing the true
edge reads `topProfile` (the mesh adds the apex and any band crossing as clip knots). A Level carries a
horizontal datum only (`id`, `name`, `elevation`, no vertical extent), so there is no Level-relative
cap and a Room ceiling is the maximum of its boundary Wall heights. Walls, Regions and Objects name
their Level with `levelId`; a Room and an Opening derive theirs from their Walls. New Walls are `level`; new and
split Walls take `height` from layout-core's birth/inheritance rule: explicit height, else the unique
incident Wall height, else the named authoring default. `planSetWallTop` is the one top writer: it
normalises the stated rises to P1 by moving the lowest into `height`, and refuses P2/P3 values
(`wall_top_rise_invalid`, `wall_top_apex_invalid`), an apex outside the derived length
(`wall_top_apex_outside`), a closed Wall (`closed_wall_level_only`), the envelope and an Opening the
new top would no longer clear (`wall_top_below_opening`). `planExactWallHeight` keeps its signature
and shifts the whole top rigidly.

**Compiled vertical convention.** The compiled records keep the authored convention rather than
baking a datum into every scalar. `CompiledPhysicalWall.height`, `sections[].bottomY/topY`,
`solidSpans[].bottomY/topY`, `CompiledOpening.sillHeight/height/offset` and a Junction leg's
`bottomY/topY` and join `bands` are **floor-local**: measured from the subject's own base (a Wall's
`baseOffset`, or the Level datum at zero). `bounds3`, `CompiledPhysicalWall.bounds3`, a Room's
`floorElevation`/`ceilingElevation`, a Region's `datumY`/`bottomY`/`topY` and every query record's
`elevation` are **world**. A Junction's legs and bands are relative to its class base, named by the
Junction's own `baseOffset`; a Wall's sections and solid spans are relative to that Wall's base. A
floor-local value becomes world only through the
subject's own base, `subjectBaseY(compiled, subject)` in `geometry/subject-base.ts`, which reads the
subject's compiled `floorId` (the Level datum) and a Wall's authored `baseOffset`.
`floorDatumOf` is the one-Floor read; there is no document-wide `floors[0]` substitute, and a
subject with no compiled Floor has no datum rather than datum 0. Missing and non-finite are the
same fact to both readers — neither is a height — so `subjectBaseY` reports `null` and the indexed
reader reports the origin for exactly the same subjects; they cannot disagree about which subjects
have a base. A consumer that lifts many subjects builds `subjectBaseReader(compiled)` once: it
indexes the Floor table and takes the record, so a Wall's `baseOffset` reaches Section,
Plan, route, occlusion, cutaway, pick, visitor, Region relations and fits without a second lift.
The indexed reader is the one **total** policy: a compiled record always names the Floor it was
compiled against, so its origin is reached only by geometry the compiler did not emit or by a
datum that is not finite, which is the documented legacy fallback for those consumers. A reader
that must distinguish contradictory facts — the overhead query — uses `subjectBaseY` and handles
the `null`. The Level elevation is not a view fact: a working datum (the Plan cut, the Height
Sheet, the creation plane) is separate session state and never lifts a compiled span. `test:arch`
freezes three rules: no `floors[0]`; no statement that pairs the Floor table with a height outside
`subject-base.ts`, the compiler that writes the table and the document-datum definition; and no
`?? 0` after any scalar or indexed base read.

Split and crossing noding evaluate fragment ends in the source Wall's station frame and
re-normalise each fragment to its own lowest end. A cut within `WALL_TOP_STATION_EPSILON` (1 nm)
of a gable's apex takes the authored peak height at the cut and produces two slopes. A cut
farther from the apex produces a gable and a slope. If either fragment fails the rise or apex
tolerances, the split refuses atomically with `wall_top_split_degenerate`.
Join and dissolve require continuity within `WALL_HEIGHT_EPSILON` and one merged level, slope
or gable. The joint may be the gable's peak. A pair that cannot be merged refuses with
`wall_top_not_joinable`. A successful Split → Join preserves the top within the height epsilon
apart from the bounded apex station snap and produces deterministic canonical bytes. Undo and
Redo restore the captured authored bytes. Explicit Split and Join also refuse
`room_ceiling_changed` if a surviving Room's derived ceiling would move by more than the
height epsilon. Noding during Wall drawing, Space claims and open-side end slides may redefine
Rooms and move their ceilings. A length or Junction edit keeps `apexOffset` in metres and
refuses whole when the apex leaves the Wall.
Duplicate, Room move and bend/straighten carry the top unchanged, and P4 reads it on the new
centerline. Within a Round Room, member arcs may carry tops: repacking to one closed Wall still
requires every member level and equal (P5), and a radius edit scales each `apexOffset` with the
circumference exactly as it scales an Opening offset. Under a flat Region, fit-walls writes a
profiled Wall level at the fitted height; under a sloped Region it derives the top from the form
(§ Horizontal Regions). Flat Region relations
and the flat roof fit read a Wall's top over each station interval the footprint covers, never the
continuous hull of disjoint intervals. The landed model
is format 16: format 15 added the Wall `baseOffset`, and format 16 adds the optional Room
`floorRegionId` (SP3, § Floor-backed Spaces). The
document gate admits several Levels, and the product capability gate admits a multi-Level project.
An Object's authored `position[1]` is floor-local to its Level
(`worldY = level.elevation + position[1]`), so a datum edit carries it without rewriting the
Object. There is no format-12 through format-15 reader; canonical reads accept format 16 only.

A Junction's Level is derived once: incident Walls name it, or, for a Junction held only by a
Space's virtual edges, that Space names it. The two routes must agree; otherwise
`junction_spans_levels` refuses the document and the Junction belongs to no projection. Projection,
splice and validation share this one rule, so an open Space cannot claim another Level's virtual
edge. The incremental gate reuses a Level's step 6 result by projection identity and re-admits only
changed Regions and the bands they reach; the full gate remains the reference for untrusted input.
Reference reuse needs an admission-time immutable proof, otherwise the candidate takes the full
gate. The session snapshots admitted family membership and identity references, so replacing a
caller-owned root array or ledger is a candidate change, not rewritten previous state. Duplicate IDs
are checked while diffing, including a retained reference repeated twice, and retained
Opening/Object dependencies are resolved by record ID rather than by an earlier array index.

**Base classes (ML11a) on any surface (ML11b).** The topology gate, face extraction and Room
reconciliation read each Wall's base through one reader, `wallBase` (`wall/base.ts`). The format-15
`baseOffset` is optional; absent and explicit zero are the same base 0, where every Level is one
class. The single-base contract compares validator verdicts, extracted faces and Room lineage at
implicit zero, explicit zero and a common raised base. Wall Chain and Delete also preserve their
accepted or refused results at either zero spelling, with no cross-class work
(`ml11a-single-base.test.ts`). With several bases:

- every Junction joins Walls of one exact base (`junction_mixed_base`), and two distinct bases on a
  Level are at least 1 mm apart (`near_coincident_bases`);
- a Wall's band is `[base, base + height + max top rise]`. Two Walls of different bases relate only
  when their bands overlap by more than ε. Then their compiled solids (sample ± thickness/2 along
  each sample normal, square ends) may touch but not overlap. Otherwise it is `wall_crossing`
  (`topology/cross-class-planarity.ts`, one plan index filtered by class and band);
- faces are extracted and Rooms reconciled per class, so another class never bounds, splits or
  holes a class's faces. A Space or lineage component spanning two classes is refused
  (`space_mixed_base`, `unsupported_component`): that is borrowed-boundary work;
- a class the edit left untouched, with identity lineage, is carried verbatim. The
  `reconcile:base-class` and `reconcile:base-class-carried` counters report it;
- a scoped edit builds one `WallClassIndex` per baseline and samples only the affected Walls. The
  `topology:wall-class-index-build`, `topology:wall-class-entry`, `topology:wall-class-index-query`
  and `topology:wall-class-index-reused` counters prove the pass is local.

**Walls on any surface (ML11b).** A Wall's `baseOffset` is floor-local metres above its Level
datum, within ±1000 m. It lifts that Wall's physical band, its Junction legs and every hosted
Opening together; a Junction refuses mixed bases (`junction_mixed_base`) and a Room whose boundary
spans classes refuses (`space_mixed_base`). The Room floor is its class base above the Level datum,
and its derived ceiling is that floor plus the boundary Walls' highest height, so a closet under a
mezzanine and the mezzanine above it remain separate surfaces on one Level. Ink takes the working
horizon as the base: an explicit height wins, else the start Junction's unique height on that base,
else `min(3 m, headroom to the next Level)`. The compiled `CompiledPhysicalWall.baseOffset`,
`CompiledRoom.baseOffset` and `CompiledJunction.baseOffset` are omitted at zero, which keeps the
compiled G0 behavioural output byte-identical in every field but the schema version (the shared
oracle projects that one field). An authored explicit `baseOffset: 0` stays explicit in the document.
Ink projects every Junction and Wall on its own base and offers only working-base subjects as
Junction or host connection targets. A declared host or Junction anchor on another base is refused
(`junction_mixed_base`), and chain noding ignores a different-base pair, so a plan overlap remains
the independent cross-class relationship the band rules above decide.

## Spaces (persisted Room records)

One persistent Room record is the product's **Space**. Room identity persists through
reconciliation; geometry remains derived.

- A Space is **enclosed** when `virtualEdges` is empty and **open** when it states virtual edges
  between existing Junctions. `boundary` remains the ordered Wall-side cycle.
- Virtual edges have no ids, height, thickness, Opening or surface and never take part in noding or
  connectivity. They are stated straight segments that close gaps between consecutive Walls.
- `composeSpaceBoundary` is the only place the mixed Wall/virtual order is parsed; its cycle key
  equals the boundary-cycle key for an enclosed Space.
- `overhead` is `closed` or `open-to-sky`. `open-to-sky` omits only the generated Room lid; Wall
  heights, the derived ceiling elevation, the floor and every Wall record stay. A `closed` Space
  keeps its lid over the whole outline. Generated Room floor and lid are zero-thickness planes.
  Room and query bounds span their elevations without slab padding.
- **Existence and reconciliation.** Open, re-close, split, duplicate and merge preserve existing
  Space identity, association and overhead rules. Division keeps the landed reconciliation: split
  survivor by evidence order, one Room born.
- **Validation.** The codec and compiler refuse a gap without enough virtual edges, an unmotivated
  virtual edge, a repeated Junction origin, a non-positive or self-crossing outline, and the overlap
  and containment rules: an open Space wholly inside an enclosed Room is the one admitted nesting
  (booth in hall); any other overlap refuses.
- The collection and type keep the name Room; `LayoutObject.roomId` and draft `connectsRoomIds`
  references are unchanged. An open Space's Wall rows keep their `room:` relation.

### Floor-backed Spaces

A Space either composes Wall sides or **follows one floor Region**, never both. A floor-backed
Space stores `floorRegionId` with empty `boundary` and `virtualEdges`, no `round` and `overhead:
'open-to-sky'`. The key is the outline source only: the Region footprint is the Space outline, and
no other Space fact lives on the Region. "Floor-backed" is a derived reading, as "open" is.

| # | Invariant | Refusal |
| --- | --- | --- |
| I1′ | At least one Wall ref or one floor Region, never both | `room_boundary_empty`, `space_floor_with_walls` |
| FB1 | No `boundary`, `virtualEdges` or `round` | `space_floor_with_walls`, `space_floor_round` |
| FB2 | `floorRegionId` names an existing Region whose `role` is `floor` | `missing_reference`, `space_floor_not_floor` |
| FB3 | At most one Space follows a Region | `space_floor_shared` |
| FB4 | `overhead` is `open-to-sky`: no Walls carry a ceiling; cover is physical | `space_floor_overhead` |
| FB5 | The Space's Level is its Region's Level (derived) | – |
| FB6 | Never in face extraction, reconciliation, base classes, noding, I5, I6 or I7 | – |
| FB7 | Owned surface area is the area of `room-floor` pieces published under its ref | – |
| FB8 | Its floor is the carrier top, claimed whole; no generated membrane, lid or soffit | – |

**Derivations.** `roomBoundaryPolygon` is the one outline reader for both kinds. `roomLevelOf`
reads the Region's Level, so projection, splice, the codec derivation and `levelContents` (Delete
level counts) agree; `spliceLevel` refuses a floor-backed Space installed away from its Region's
Level. The incremental gate re-checks a following Space through `roomsByRegion`. The compiler
builds the Space from the Region source: floor and ceiling polygons are the footprint, the source
states the Region `elevation` as its `baseOffset`, so the one vertical rule a raised Room uses
(`floorElevation = datum + baseOffset`) lifts it, `ceilingElevation` equals `floorElevation`, and
`CompiledRoom.floorRegionId` is echoed. As for any Room, `CompiledRoom.baseOffset` is omitted at
zero.

**Three areas, never conflated.** *Outline area* is the footprint polygon. *Physical material
area* is the carrier's evaluated top after every cutting void, shown on the Region Card. *Owned
surface area* is read from the one stage partition, shown on the Space Card: material area minus
pieces a nested walled Room or a lower-id overlapping claimant owns. Summed over the Spaces on one
surface it never exceeds the material area.

**Precedence on one surface** falls out of the stage's total order: a walled Room inside a
floor-backed Space owns its outline and the Space keeps the rest; a floor-backed Space inside a
walled Room owns its footprint; a partial overlap where both claim goes to the lower Room id; where
only the floor-backed Space claims, it owns the piece. Different elevations never interact, and two
floor-backed Spaces cannot share a surface because G5 refuses their carriers. I7 stays the
open-Space placement gate between Wall-composed Spaces; a floor-backed Space may overlap any Space.
A closed ring of raised Walls on the floor births an ordinary Room by reconciliation; nothing is
converted or merged. Reconciliation carries every floor-backed Space verbatim at its Room-list
index. Door portal adjacency is Wall-boundary membership, so a door relation naming a floor-backed
Space is a `nonadjacent_portal_relation` that blocks Save; no surface authors one. This refusal is
intentional. It preserves the existing adjacency contract unchanged: a same-Level door portal joins
two Spaces that share a Wall, and a floor-backed Space has no Walls. SP3 does not widen portal
adjacency.

**Lifecycle.** Terrace creates a floor Region and its Space from one capture; **Make a space** names
an existing floor (default name: the Region's, else "Open Space n"). Floor edits (move, turn,
corners, elevation, thickness, cutting voids) change no Space record; the Space follows by
derivation and an editor Region edit preserves it in correspondence. Room move, rotate, Room
duplicate, exact dimensions and Add a floor above refuse with `space_follows_floor`. Duplicate
copies the floor and its Space as one Region duplicate.

Retirement is atomic and local: **Remove space** keeps the floor, and erasing or deleting the
floor removes the Space with it, each in one candidate and one history entry. Object `roomId` and
Opening `connectsRoomIds` references to the Space clear in the same planned document, and its
`room-floor` Finish prunes through lineage. Every other Space, including walled Rooms drawn on,
nested in or overlapping the floor, keeps its record, references and Finishes byte-for-byte. No
outline source is converted. Undo restores everything together.

**Lineage** names only the Space's `room-floor` and its Region's `region-face top`: Make a space
copies the top's Finish to the Space; Remove space copies it back only when the top has none of its
own; Duplicate adds source → copy `room-floor`. A nested walled Room's Finish is never a source or
target.

**Picking.** A click on the claimed top selects the Space; the Region stays reachable from the
Space Card, the Index and its edge. Plan picking runs through `plan-pick-provider` over the eligible
Plan fragments, where a `room-floor` fragment is an overhead carrier above the cut even on a
single-Level Plan, so a mezzanine above the hall's horizon never steals the hall's click.

**Authoring copy.** Selecting the Space shows its floor's handles (corners, body drag, turn mark,
height ray); each writes the Region planner. The Card reads Kind **Open space**, Area (owned, "· n
opening(s)"), Floor (`<floor> · +0.30 m · 0.10 m thick`, the step to the Region), Overhead **Open to
sky** fixed with its reason (· under *name* where covered), Bounds **Follows a floor**, and actions
Duplicate, **Remove space** ("Keeps the floor · *Space* stops being a space.") and Lift where an
overhead covers it. An unnamed backing Region reads "*Space* floor"; the Index lists it with
"Floor of *Space*". Deleting the floor reads "Removes *Space* and its floor." Refusals: "*Region*
already belongs to *Space*." (`space_floor_shared`), "Only a floor can carry a space."
(`space_floor_not_floor`), "*Space* follows its floor. Move or resize the floor instead."
(`space_follows_floor`), and the FB4 reason for a closed overhead.

## Connected curves and closed circular Walls

- A **connected rotunda** is a ring of arc Walls whose identity is its Room. Arc-ring planning
  carries Room identity; it is not a second topology vocabulary.
- A **circular Room** is one ordinary Wall whose `startJunctionId` and `endJunctionId` are the same
  Junction, enclosing one persistent Room derived by the ordinary face and Room path and carrying
  `round: { center, radius }`. The single Junction is the canonical seam, authored at the rim point
  of the centre → rim gesture.
- The Wall is not a parametric circle object. Its persisted `centerline` is a `cubic-chain` of
  exactly 16 symmetric cubic spans (15 interior bend points). The codec rejects any other closed
  representation, a missing `round` fact on an enclosed closed circle, `round` on a virtual-edge or
  non-cubic boundary, and any chain whose controls fall outside the centre-local binary64
  uncertainty-aware certification bounds. Measured error at a 5 m reference radius is bounded at
  **3.4e-7 m radial** and **1.1e-6 m circumference**. All controls fit one seam phase and one
  ordered partition of the 16-span template; adjoining subspans share their cut parameter; a
  certificate with unresolved or collapsed cuts refuses.
- For Junction resolution, rounding explains a tangent continuation only when the stored centerline
  endpoints or cubic handles support antiparallel tangents. Wall thickness does not determine
  angular continuity.
- **Closed Walls are isolated.** A Wall may not connect at the seam, end on or attach to the circle,
  cross it or be noded onto it (`closed_wall_isolated`). Split and dissolve refuse; bending refuses
  (`closed_wall_not_bendable`). Walls wholly inside the circle are allowed. The seam keeps its
  identity through Save/Load; radius and centre are read from `room.round`, never inferred by
  fitting controls.
- **Rigid move** rebuilds the centre-local chain at the translated centre, adding the destination
  centre once per point; radius, seam station, bend-point ids and hosted Openings stay unchanged.
- **Radius edits** retain the seam angle and rebuild the chain at the new radius. Every hosted
  Opening keeps its angular station by scaling `offset` with the circumference and keeps its
  physical width. The whole edit refuses if an Opening no longer fits or would overlap; nothing is
  clamped.
- **Round authoring.** A selected Round Room reads **Room · Round** with Radius, Diameter, Area and
  the ordinary Room actions plus **Release round**. Radius and Diameter are one Room-owned writer:
  the Card field and the Stage's centre → seam ray submit the same `layout-round-room-radius`
  intent, so a typed value and a drag agree, and a drag previews the canonical planner on every
  move. A member arc reads **set by Radius**, hides Bend point and the geometry writers, and refuses
  bend/knot, straighten, length, angle and rim-Junction moves with **This wall is part of a round
  room. Change Radius, or release round.** Height, thickness, name and Opening edits remain
  ordinary. A Wall Card names each Room it bounds as **Go to <Room>**; a Round member that also
  separates an ordinary neighbour names both destinations. That action changes only the selection. **Release round** clears `room.round` on a ring and splits an isolated circle into two
  open arcs of the same locus; both are one undoable F.4 acceptance with captured correspondence.
  A Round Room's move carries its complete attached physical component, and Duplicate uses the A5
  enclosure copy with the seam mapped and fresh captured ids. Removing a Wall that clears the fact
  says **<name> stops being round.**

## Hosted Openings

- An Opening is hosted by a canonical Wall; interaction resolves from the **hosted relation** plus
  compiled intervals/profile — including the void and cut cap — never from boolean faces or
  nearest-face heuristics.
- `offset` is metres along the segment from the canonical start, never a sample index. Door-only
  `connectsRoomIds: [string, string]` relations are explicit and validated, never inferred from
  geometry; windows are unpaired.
- **Periodic hosts.** A closed Wall's seam is both station 0 and the circumference. One authored
  Opening record has one host, one `offset` in `[0, L)` and one `width < L`; the circumference is
  not a second spelling of the seam. An interval crossing the seam compiles into two derived
  intervals (before and after station 0) that share the Opening id, profile range and host. Plan
  strokes, mesh voids, door relations and picking consume both; selecting either fragment selects
  the one Opening. Sliding wraps continuously modulo `L`; same-Wall overlap validates modulo the
  circumference. An Opening as wide as the circumference, or one that aliases `L` as its offset,
  refuses.
- **Head-fixed arch rise.** Independent Opening arch rise with the head held is accepted
  vocabulary. Today rise derives from `width / 2` and the Wall top is one scalar height, so
  head-fixed rise needs coherent codec, profile sampling, validation, mesh and Section consumption;
  it is not a UI field alone. One authoritative Wall top definition with level as the current
  scalar case is a proposal, not an encoding.

## Wall development, Unroll and Face

The development map is the one runtime-safe Layout algorithm for flattening a Wall. It serves
straight, open multi-Bézier, S-curve, inflection and closed Walls from canonical samples; it is
never a second Wall model, writer or topology source.

- **Unroll is a session reading**, never authored data: it holds the Wall, canonical anchor station,
  closed-Wall display cut, displayed face and unroll amount. It is never serialized, never enters
  history, and Undo never changes it. The sheet is built from the same development map and samples
  as the Wall; Opening edits go through canonical planners.
- **Reference surface.** The development is isometric along the **centerline**. Stations, Opening
  offsets and widths, and Wall length are centerline quantities. Wall faces at a signed offset are
  not isometric: at full flattening both face polylines take the centerline's developed length, so
  the inner face stretches and the outer shrinks. No face length is labelled true; sheet dimensions
  are centerline stations.
- At amount 0 the map reproduces the canonical polyline and interpolation exactly. At amount 1 the
  centerline is a straight sheet where canonical station `s` sits `s − anchorStation` from the
  anchor; corrected per-segment lengths preserve that station map. Normals come from the developed
  centerline. Every developed vertex and triangle carries canonical station and source-span
  attribution, which inverse picking resolves back to canonical stations.
- An open Wall develops around its anchor. A closed Wall rotates the sheet so the display cut is at
  the sheet ends; its canonical seam remains station 0. The display cut is opposite the anchor,
  moved to the nearest solid Wall gap when it would fall inside an Opening; if the Wall is fully
  occupied, the raw cut is used. An Opening spanning the cut shows as two display fragments of one
  canonical Opening.
- `developmentOverlap` reports the first meeting stations on the developed centerline and its two
  offset faces for `0 < u < 1`; `u = 0` and `u = 1` are always safe. An overlap never adjusts the
  amount and is never written to the document.
- **Entry** uses the session pin when one exists, otherwise the selected Opening's centre when it is
  on the Wall, otherwise the station nearest the view centre, and always opens on the Room/Inside
  face. **Camera:** entry, scrub, peel, face change, pin and Opening edits do not move the Camera;
  Bring into view is the explicit framing action. Put back folds the sheet and writes no Camera
  intent. The reading never substitutes a nearby Wall.
- **Station identity.** Openings on the sheet are the as-built kit through the development map.
  Selection, slide, jamb resize, sill/head and Undo address the same canonical Opening id in
  canonical stations.
- **Faces** are named **Inside** and **Outside**. The face switch is a rigid half-turn of the sheet
  about the pin's vertical; the Camera does not move and stations stay canonical.
- Shape edits (centerline, bend point, body bend) refuse with a specific reason while unrolled;
  Opening placement/measures and Wall height remain canonical edits.
- **UI words:** Unroll, Put back, pin, bend point. Unfold, Refold, Flip, Done and Peel are not used.

**Unroll the room** is the same reading applied to one Space: its boundary Walls developed as one
straight band, from the same development maps, with no second geometry. Order is
`composeSpaceBoundary`'s cycle, rotated to start at the selected Wall or at the first boundary Wall
when the Space is selected. The cycle is developed so the Space is always on the band's `+lateral`
side: a cycle whose winding puts the interior on its right is walked backwards, and a Wall whose
reference opposes that walk has its samples reversed (order, `distance → L − distance`, tangent and
normal negated, Openings re-based and their profiles mirrored in `u`). A station-dependent Wall top
is mirrored with them (`topProfile`: `distance → L − distance`, reversed), so an asymmetric slope
keeps its high end at the correct end of the developed band. An open Space's virtual edges are **gaps**: a labelled span with
its measured length and no body. Each panel stands on its own subject base, so a raised Wall needs
no special case. Openings are the as-built canonical Openings at their canonical stations, cut from
the developed body as real voids. The whole strip is a pure function of the accepted revision and
never writes the document, history, Save, Preview or a release. A Space with no Walls refuses with
words; a Wall that is not on the Space's boundary refuses rather than starting elsewhere. A press
picks the canonical Wall, or the Opening whose **displayed** band contains the ray's hit on the
panel's sheet plane; a press in Plan belongs to the Plan, because the strip draws nothing there.
**Camera:** the reading makes no intent — entering and Put back leave the standpoint exactly where
it is. The strip contributes no bounds to **Fit**; framing stays explicit through **Face this wall**,
which squares up to the selected Wall's developed panel while the strip is open, or manual
navigation, never an automatic consequence of entering. When an accepted revision removes the Room, replaces the document or makes
the boundary (or its starting Wall) stop composing, the reading ends rather than leaving the last
strip pickable; a valid edit rebuilds it and keeps the session.

**Face this wall** is one explicit Look action on the selected Wall, offered from the Card's `•••`
menu. Layout supplies the framed **bounds** and a horizontal **look** direction; camera-core's
`face` intent derives eye, target and distance and its evaluator realises them, so no UI component
writes the Camera. A folded Wall is faced at the station nearest the view centre, on the side the
settled eye is on; Plan has no eye and faces the Wall's left/Room face. A curved Wall is faced as one
plane at that station and framed by its whole extent as a face footprint — the extent moved so the
eye's side sits on the target plane, keeping the near station inside the same padding. While the
Unroll sheet is open the same action faces the displayed sheet; while a Room strip is open it faces
the selected Wall's developed panel from the Room side (Plan keeps the canonical face, where the
strip draws nothing). **Put back** returns the Camera to
the exact standpoint Face started from — pose and reading. One Face exists at a time; it is a
session reading, never serialized, never in history, never in Preview, a snapshot or a release.

## Horizontal Regions

A Horizontal Region is an independent Layout slab with a counterclockwise polygon footprint,
datum-relative elevation and positive thickness. Its authored `form` is **flat**, **shed** or
**gable**. A floor Region is always flat; a sloped form is admitted only on an overhead Region
(G7). **A floor region's elevation is its top; an overhead region's elevation is its underside at
its lowest point, the eave.** The distinction is the elevation datum, not a second kind. A Region
can span Spaces or sit outside them; its volume may touch another region at a boundary. Generated
Room planes are derived at their own elevations. The physical surface stage resolves contact and
publishes the exposed pieces shared by the renderer, picking, Plan and Section, floor support, and
overhead queries.

A sloped form is one profile extruded across the footprint and clipped by it: no hips, valleys,
dormers or further joints. Let `d = (cos azimuth, sin azimuth)`, `q(p) = p · d`, and `qMin`/`qMax`
the footprint's projected extremes. `azimuth` is stored canonically in `(-π, π]`; it points uphill
for a shed and perpendicular to the ridge for a gable. `rise` is metres above the eave. A gable's
`ridgeOffset` is metres from the projected mid-extent toward `qMax` and must lie strictly inside the
half extent. With `qr = (qMin + qMax) / 2 + ridgeOffset`:

```text
shed   underside(p) = eave + rise * (q(p) - qMin) / (qMax - qMin)
gable  underside(p) = eave + rise * (q(p) - qMin) / (qr - qMin)       q(p) <= qr
                    = eave + rise * (qMax - q(p)) / (qMax - qr)       q(p) >= qr
top(p) = underside(p) + thickness
```

A flat Region has no form parameters and evaluates at its datum everywhere. `regionUndersideAt` and
`regionTopAt` are the shared evaluator pair: the codec/compiler, overhead-support query and V3b fits
all read the same functions. `regionUndersideNormalAt` derives the true downward normal from the same
profile, including the slope reversal across an off-centre ridge.

Layout compiles each Region into bounds and material rings under one physical owner, shared by Stage
and Visitor. The stage hides internal carrier contact faces and cuts coincident Room membranes.
When the union of coplanar carrier footprints covers a Room outline, the exposed carrier pieces
inside that outline use the Room floor or lid reference. Nested eligible Rooms on the same Level
own their own outlines. A claim boundary does not create an edge, and the carrier keeps its Region
identity. Partial coplanar inlays keep their Region face reference. A sloped slab's top and underside are emitted as maximal planar faces on
each side of the ridge; every crossing is shared exactly, perimeter faces are vertical, and every
top vertex is exactly `thickness` above its underside. A concave footprint or a ridge through a
notch may produce several faces per side. `bounds3` is conservative over the whole footprint
(`[eave, eave + rise + thickness]`); Plan records and pick polygons keep the authored footprint. A
flat Region without cuts, claims or contact keeps its original face order, winding and mesh buffers.
Room cover is derived from the remaining lids and solid carrier material.

Slabs with overlapping material interiors and elevation intervals refuse. An overhead Region's
overlap interval is the same conservative rise band; an overlap under the high side still refuses
even where the true underside is above the other slab. Declared intentional gaps keep their Wall references through
topology splits and dissolves and lose the reference when that Wall is removed. No Room edit creates
a Region.

**Form edits.** `planSetRegionForm` sets one Region's form. Omitted values keep the current ones
within a kind and take deterministic defaults on a kind change: the azimuth follows the longest
footprint edge (endpoints ordered by `(x, z)`, ties broken by the smallest ordered endpoint pair,
`θ = atan2(Δz, Δx)`), a shed rising along `θ` and a gable turned a quarter so its ridge parallels
that edge; `ridgeOffset` is 0; the rise is `tan 30°` times the run (the whole run for a shed, the
longer ridge side for a gable). A sloped form on a floor Region refuses
(`region_form_requires_overhead`). Resize keeps an explicit azimuth; rotation turns it with the
footprint.

**Vertical relations under a sloped form.** With `D(p) = underside(p) − wallTopY(p)` over the whole
covered Wall body strip (both faces, resolved ends, mitres and bevel or keel junction pieces),
`contact = min D`, `gap = max D` and `overrun = −contact − thickness`. A `through` Wall reads
**Crosses** when `overrun > ε`; otherwise a `through` or `edge` Wall reads a vertical **Gap** of
`gap` when `gap > ε`, and **Meets** otherwise; `near` keeps the horizontal rule. The extrema are
certified, not sampled: each strip cell is a ruled quad whose top is linear between Wall-top knots,
so `D` is bilinear on each side of the ridge, and the certifier enumerates cell corners, footprint
vertices, cell-edge and footprint-edge crossings, ridge crossings and the closed-form stationary
points along each footprint edge's preimage. Each reading carries a floating-point error bound
computed in a frame local to the footprint, so it holds at any world position; the result is
certified only when both extrema are pinned within `1e-9` m. A folded or degenerate cell, an
ill-conditioned station or any other unproven case reads **Not certified** (`unavailable`) and
refuses both fits (`region_wall_extrema_uncertified`). A Junction wedge is solid, and read, only up
to the highest band where both Walls are solid, as the rendered Wall body is.

**Vertical fits under a sloped form.** Fit roof to walls moves the eave by `−min contact`, to first
contact. Fit walls to roof takes every chosen Wall whose centerline lies in the footprint (others
are named and left alone), derives a level, slope or one-apex gable top from the underside at the
ends and any interior ridge crossing, raises it by the uniform sealing allowance `max(0, gap)` and
admits it only when every fitted Wall then reads **Meets**. It refuses the whole selection, naming
its subject, for a closed Wall (`region_fit_closed_wall`), a curved Wall whose top would not be level
(`region_fit_curved_wall_not_level`), a sealed top that would project through the roof
(`region_fit_wall_overrun`, with the overrun in metres) and an Opening above the new top
(`opening_set_invalid`). Neither fit stores a constraint.

**Authoring.** **Terrace** creates a floor region and **Roof › Flat** an overhead region; sloped
forms are format- and compiler-ready in V3a, while their creator interactions are V3c. Both use
Ink: **Box** names two plan corners, **Line** takes corner points until Finish closes the ring. The Height Sheet supplies elevation; an overhead drawn at the Floor
datum takes the Wall creation default (3 m); a new Region starts **0.10 m** thick. Every Ink point is
sampled on the plane of the elevation captured by the first press, never on the Level floor datum;
changing the Sheet between corners cannot shear the footprint.

**Working horizon.** The Height Sheet is one session fact, `{levelId, height}`, where world Y is the
Level's datum plus a **signed** height. On open, and again after a project replacement, it is the
Level nearest elevation 0 (lower on a tie) at height 0; a catalog change inside one project instead
keeps the world height and rehomes only a removed working Level. Its range runs from 5 m below the lowest datum to 5 m above the highest compiled top.
Level ticks name Levels; surface ticks mark flat carrier tops and undersides, and **furniture never
makes a tick**. A surface tick is declared in the frame of its own ML1 Level (`floorId`/`levelId`),
not the working Level. Coincident ticks within 5 mm merge into one mark that lists every owner; Level
ticks never merge with each other, and a merged tick containing a Level behaves as that Level. Dragging scrubs; releasing on a Level tick
works on that Level at height 0, while a surface tick keeps ownership. A Level label navigates and
a surface label adopts its owning Level and height without moving the camera unless that surface's
own bounds are out of view, when it fits those bounds. A Level label lifts by the horizon difference
and fits that Level's own compiled bounds only when they are out of view. A merged surface owned by neither the working
Level nor a single Level offers its owners. Arrows nudge 0.05 m (Shift 0.5 m); PageUp/PageDown step
Levels, and PageDown first returns a raised horizon to its own floor. Removing the working Level
keeps the world height, rehomes to the highest remaining Level at or below it (else the lowest),
and announces who took over. Selection never changes the working horizon, and scrubbing never
moves the camera.

The Plan cut is **derived**, never authored: 1.2 m above the horizon, clamped 5 cm below the next
datum above it or that Level's hanging storey slab, and never below the horizon. The slice depth
reaches the highest Level datum at or below the horizon; below the lowest datum it reaches 1.2 m
under the horizon, so a negative horizon reads a pit on its own Level. There is no cut slider.

On a multi-Level compile a Plan reads its physical tier: sources within the depth window are present,
and a source wholly below the cut is hidden but still pickable. Depth bottoms at the working Level's
datum — the highest Level datum at or below the horizon — so the storey below is not pickable Plan
content. A source based at the next datum above is `outside-depth`; a tall Wall that spans the cut
stays a pickable `cut`, and flat carriers and lids between the cut and the next datum draw as a
dashed outline but are never pickable. Eligibility is per fragment, so a sloped Region can keep a
pickable cut while its overhead part is only ink. Reveal cannot recover a source that is outside the
physical tier. The storey directly below is replayed as `levelBelow`: the
below Level's own Plan at its datum + 1.2 (clamped below the working datum), reduced to hidden,
unpickable trace fragments outside the
evaluation's `fragments`, membership and bounds. The trace respects the evaluation's
`sourceKindFilter` and skips sources its own cut does not draw. A single-Level Plan has no tiers and
no trace. Creation is one
captured, accepted Layout operation with the id derived from that capture; Undo removes it and Redo
reuses the id.

A selected Region's Card is its editor: kind, name, Level-relative and world elevation, thickness,
exact Width and Depth (scaled about the footprint bounds centre), Area and the derived **Relations**
list. Each related Wall reads **Meets**, **Crosses**, or a measured **Gap**, with that gap's one-shot
fit and **Mark intended**. Picking an edge adds **Add corner here**; the Card offers Space and Wall
fits and **Duplicate**. Corner knobs move footprint points and dragging one onto its neighbours'
chord removes it; the body drags to move, the turn mark rotates, and the height ray sets elevation.
A release is one accepted intent and one history entry; a refused or no-op release changes nothing.
Erase removes a Region and, for a floor Region, first discloses the derived count of Scene roots
resting on it — a read, never a Scene write.

Selected Region gaps are measured dimensions on Stage; an unselected Region draws no cue. **Lift**
consumes typed overhead sources, so a Flat Roof is lifted with Room lids, retains identity and is
addressed through its own outline in Plan and 3D. A lifted Region stays on `LIFTED_RENDER_LAYER`, and
every point, spot and sun shadow camera includes that layer. Put back ends the reading; Preview and
Look-through render as built. The Index groups Regions, and a Space's Card lists their plan
associations. The **Open to sky · under *name*** reading and scoped Lift qualify a roof when its
underside rises above the Space floor over a positive area of overlap. Height Sheet ticks expose
Region tops and undersides.

**Surface references.** `resolveLayoutSurfaceReference` is the Layout-local geometry resolver. The
canonical tagged `LayoutSurfaceRef` names authored identities and fixed roles:
`{kind:'wall-side', wallId, side}`, `{kind:'room-floor', roomId}`, `{kind:'room-lid', roomId}` and
`{kind:'region-face', regionId, face}` where `face` is `top`, `underside` or `edge`. The authored
`resolveLayoutSurface` reads identity lifecycle only: a move, footprint, elevation or thickness edit
keeps a stable reference; deleting the subject retires it rather than redirecting to a coincident
successor. A closed Space lid resolves; an open-to-sky lid is dormant while its floor remains
present. `surfacesOfSpace` and `spaceOfSurface` read the oriented authored boundary for Wall-side
membership, each Space's floor and present lid, and whole-footprint containment for Region faces (a
face in several Spaces is ambiguous; a straddling Region is excluded and named).
`queryOverheadSupports` is the matching downward geometry query: closed lids and overhead-region
undersides; open-to-sky is no lid. For a sloped Region it evaluates the underside at the queried
point and reports that point's true downward normal; a flat face reports exactly `(0, -1, 0)`.
Height Sheet ticks and surface references continue to name the whole Region face, not one split
piece.

## Voids

A **Void** is authored absent material through one or more flat carrier Regions: a stairwell, an
atrium or a ceiling opening. It is not a visual hole and not a second geometry authority. The
record was introduced in format 14 and is persisted as a required `voids` array (empty on a document without
openings) and is compiled into world geometry by the physical surface stage:

```text
LayoutVoid = {
  id; levelId; name?;
  contour: { kind: 'rectangle'; center: [x, z]; width; depth; rotation };
  cuts: string[];              // explicit Region ids, any Level, ordinal order, unique
  span: { bottom; top };       // floor-local, bottom < top
}
```

- **Contour.** A rectangle in its Level's plan frame, with `width`, `depth` and a canonical
  `rotation` in `(-π, π]`. The ring is `[back-left, back-right, front-right, front-left]` in world
  X/Z; its four logical edge ids rotate with the contour as `back`, `right`, `front`, `left`.
  Resizing, moving or turning the void keeps those edge identities, so reveal provenance is stable.
- **Span.** The absent-material band is floor-local: world band = `level.elevation + span`. It is
  the full material band, never a partial-depth cut. Authoring requires at least one explicit
  `cuts` target; discovery proposes targets, planning never adds one implicitly.
- **Targets.** Every id in `cuts` names a Horizontal Region on any Level. First delivery admits
  flat Regions only: a sloped target refuses as `void_target_sloped` ("Skylights through sloped
  roofs come later"). A void that removes a carrier whole refuses as `void_consumes_region`
  ("That opening would remove all of …"). Moving a void off a target keeps the target listed; it
  simply cuts nothing there. Deleting a Region drops it from every opening's `cuts`, and an
  opening left without targets is removed with that carrier.
- **Material.** `evaluateCarrierMaterial` is the one subtraction function, shared by the surface
  stage and G5. It returns the remaining pieces, `outline: null` when anything was cut, carrier
  edges split at the opening, and four reveal edges with provenance
  `{ kind: 'void', voidId, edge }`. Those pieces are the only physical material the renderer,
  picking, Plan, Section, floor and overhead support, Finishes and Visitor read; there is no uncut
  footprint behind them. Removing a void restores the exact uncut material. Because G5 compares the
  same evaluated material, an opening that exposes an overlap refuses as `region_overlap`.
- **Identity and ownership.** Voids are an identity family (`voids`) with the `V-` reference
  prefix, allocated from the captured nonce like every other authored record. `levelId` owns the
  contour and span; `cuts` may cross Levels. Datum edits move a void rigidly with its Level, and an
  opening whose span no longer meets a target reports `opening-no-longer-reaches` in the editor.

The approved first delivery excludes sloped targets, partial-depth voids and general 3D CSG.

## Canonical compiler and representation

- `@portfolio/layout-core` owns the schema, validation, planning, the architectural compiler and
  the Plan representation. `LayoutDocumentWallFirst` is authored semantic CAD;
  `CompiledLayoutGeometry` is derived, cacheable, renderer-neutral and never serialized.
- **No consumer reconstructs topology.** Plan and unified 3D consume the same compile; no consumer
  resamples curves or reinterprets Opening topology. Junction resolution is derived in the same
  compile (network-aware, per-Wall attributed) and never serialized. Degree ≥ 3 Junction material is
  partitioned locally across all incident Walls: continuations suppress their shared interface,
  branches are trimmed against resolved Junction material, and every exposed Junction surface has
  one deterministic owner, so per-Wall meshes never rely on overlapping solids for closure. A
  Junction with no straight-through continuation pair (Y or star) is partitioned by its own
  equal-clearance sector beams; a configuration admitting no beam fails closed with a blocking
  `junction_partition_failed` issue and no mesh.
- No SVG strings, `THREE.*`, DOM, WebGL/WebGPU handles, materials, cameras or UI state below the
  layout boundary. The Three adapter owns buffers, materials, resource lifetime and raycast identity
  adaptation.
- **Do not deep-proxy compiled geometry through reactive session state.** Reuse and comparison work
  must measure the actual input the editor hands to the operation. Output equivalence alone does not
  establish a performance improvement; measure the candidate before adopting it.
- **Identity through Section and peel.** Every selectable derived primitive carries canonical source
  identity (`{sourceId, stream, subRef?}`, including outlines); there is no section-local entity
  identity. Selection belongs to canonical entities rather than a view, so a view transition may
  change handles but never identity. Peel is display-only: a seam-crossing Opening may show as two
  sheet fragments, but both select and edit one Opening. No merging on selectable streams; merging
  is allowed only in export paths with membership records preserved.
- **Finite depth** is a required derivation parameter with a finite default, never optional state a
  consumer may ignore. Lateral and vertical crop are range operations on the same derivation.
  Exclusion is reasoned: the single membership stage emits `outside-depth`, `outside-span`,
  `outside-crop`, `filtered-type` or `no-meaningful-projection`, and depth/crop exclusions surface a
  Reveal affordance that changes presentation and interaction eligibility for one source without
  touching depth or document history.

## Section (`layout.section@1`)

A Section is a pure, finite-depth vertical cut through the **compiled** representation. It never
slices meshes, rasterises visibility or re-derives topology: Walls, Junctions, Openings, Regions,
objects and Spaces are read through the compiler and the Plan/Region partition seams.

- **Parameters** are `{origin, along, normal, halfLength, depthMeters, datumMeters,
  sourceKindFilter, reveal}`. `along` and `normal` are unit plan vectors and perpendicular;
  `halfLength > 0`; `depthMeters` is finite and at least the contact epsilon. Odd-length vectors,
  non-finite values, a zero/negative span or a datum outside the finite range are refused with a
  Section issue; never clamped or repaired.
- **Frame.** A plan point is `origin + along·u + normal·w`; height is `v = y - datumMeters`. The
  cut line is `L_ε` at `w = ε` (`ε = LAYOUT_SLICE_CONTACT_METERS`), so a face exactly on the cut
  plane is retained instead of flickering out. The evaluated slab is `ε ≤ w ≤ depthMeters` and
  `|u| ≤ halfLength`; the crop is a range operation, not a second geometry authority.
- **Cut geometry** comes from component-preserving clipping of the compiled faces: Wall strip cells,
  Junction seam patches and corner-owned patches with their vertical bands, Opening head profiles
  (including pointed/segmental arches), Region top and underside surfaces, Layout object extents and
  Space outlines. Concave faces go through the existing `convexPiecesOf` → split → boundary-loop
  path; convex faces use the same half-plane clip. Every output vertex lies on the source face,
  a compiled cell edge or a cut/clip line; every loop is closed and non-zero-area.
- **Streams** carry source correspondence, never Section-local identity:
  - `cut` — the face at the line, clipped to the slab. Original source edges on a clip line keep
    their provenance; only edges the clip invented are marked as clip edges.
  - `projected` — a feature behind the line (`w > depthMeters`) that is still in front of the first
    analytic occluder along the ray, with the occluder's depth recorded. Occlusion uses the same
    cut geometry, not a depth buffer.
  - `symbol` — authored/compiled glyphs that are conventionally drawn rather than cut: Opening
    swing leaves, door/window heads, open-side Space marks and free-end Wall caps.
  - `hidden` — a feature behind an occluding source, or beyond the finite depth/span/crop.
- **Membership** is emitted once per source with its reason, in this precedence: a depth-only
  exclusion is `outside-depth`; a full cut/occlusion test that fails the slab is `outside-crop`; a
  filter match is `filtered-type`; a source with nothing meaningful at this line is
  `no-meaningful-projection`; otherwise `included`. A source may be `included` while all of its
  fragments are `projected` or `hidden`. `reveal` is a presentation/interaction override for one
  source: it changes filtering and eligibility, never `depthMeters`, geometry or document history.
- **Determinism.** Fragments are ordered by stream, then source kind/id, then the first frame
  point; clipping and ear partitioning are deterministic. The evaluation is pure and depends only
  on the compiled geometry and the parameters, so a Flip that mirrors the plan and reverses
  `along`/`normal` maps every fragment by `u → -u` and keeps `v`.
- **Visibility is exact under acceleration.** Occluder and fragment indexes narrow candidates; they
  never change output. Classification must equal the unindexed scan piece for piece, in emission
  order, bit for bit. Coverage is an order-independent union whose spans merge within `1e-9`; a
  traversal stops early only on an exact `[0, 1]` cover. Interior seams are material: a side within
  `1e-9 + 0.5e-9` of a seam is never separable, and a dominated face is dropped only when the
  nearer face carries every interior seam of the farther one. Overlap subtraction stays after
  classification, because hidden-minus-projected depends on the labels.
- **Section pick** has one exact per-fragment test and one rank: layer descending, CSS distance,
  source id, emission order. A spatial index may only cut candidates by a radius proven from the
  evaluation's own projection. With no proof, it scans linearly: a non-perspective projection, a
  sheet point at or behind the eye, or an eye in the sheet's plane.

## Editing-path rules

These govern pointer preview, release, Undo/Redo, Open and retained roots.

| Path | Rule |
| --- | --- |
| **Pointer move → preview** | Capture the accepted baseline and affected set once. Draw transient geometry from Layout's proposal math. Reuse unchanged samples and use bounded canonical checks for live refusals. Treat unchecked proposals as pending. Keep full validation, Room reconciliation, document capture and history off the per-move path. Where canonical candidate Paper needs compilation, compile and build Paper once per **distinct candidate** through the canonical read (one whole compile per distinct candidate; an Opening Repeat proposal instead reads the planner's own delta through the project compile context), then reuse it while unchanged; never compile on an idle tick. Use the same snapped intent for preview and release. A still pointer builds at most once, compiles at most once and does no work after its first tick (`layout-candidate-memo`). |
| **Release → accepted edit** | Submit one exact intent to F.4. Validate through the canonical planner, certify the affected extent when supported and fall back to the full path when the proof is inconclusive. Share unchanged source and compiled roots and reuse the accepted result through admission. A valid release writes one history entry; cancellation or refusal writes none. |
| **Undo/Redo** | Restore the qualified immutable source and its retained geometry roots when they match. Update changed render entries and release replaced resources. Avoid revalidating, recompiling or rehashing a matching historical root. |
| **Open → usable Stage** | Validate and prepare the envelope once, then pass the qualified result to admission. Retain meshes by compiled identity, install changes in place, invalidate shadows only when their inputs change, and stop drawing at rest. Track admission and the first matching nonempty Stage presentation separately. Cold Open still has whole-project and render setup costs. |
| **Pan, pick and refresh** | Keep the evaluated Plan when its real inputs stay the same. Use a spatial pick index and maintain changed Plan sources from a certified compiler delta. Count work where it happens, including a lazy rebuild on the first pick after Open or commit. |

Keep deterministic checks at the **mounted gesture boundary**. Drive real pointer moves, assert the
preview changes without a full compile or history write, then check release installs the same
proposal once and Escape restores the accepted view. A large compile fixture checks the compiler, so
it cannot detect a Stage adapter calling it on every sample. Review the call sites that drive an
interaction whenever a planner is wired into a gesture; a correct planner called per pointer move
still makes the Stage choppy.

## Accepted future requirements

The foundation supports named Levels, flat slab Regions, explicit through-voids, raised
Walls, floor-backed Spaces and the Layout Section. The following extensions are deferred.

- **Vertical architecture.** One canonical compiler owns structure-local named datums, placed
  structures and independently identified roof, canopy, ceiling, slab and void elements. World-local
  placement has explicit qualified internal frames and never requires a Room frame. A structure
  initially supports translation and yaw; tilt, scale and reflection refuse until explicitly
  supported. Each structure has its own Junctions and datums. A connection between structures is
  declared, checked and reported broken after an incompatible edit; it never silently follows or
  shares a Junction across independently moving frames. A Wall has one base reference and one
  authoritative top definition (height, datum or supported roof-fit), with cycles refused. Floor
  steps belong to slabs. Rooms derive within a level context and never own overheads. Fitting is
  one-shot unless an explicit membership/following policy is accepted.
- **Section and representation.** Derivation splits typed primitives (**cut / projected / hidden /
  symbol**) with per-source tagging and styles at render. Nested Look/return, the view trail and
  document Undo are three separate things. A recipe records camera/framing/projection plus
  cut/depth/crops, side/station/peel, lift, mirror, Reveal and parent; different context kinds nest
  and same-kind hops replace the current level. View steps never enter document Undo and Undo does
  not navigate. An "undo these" exit summary is valid only for a verified contiguous,
  still-available suffix, invalidated by any new edit, Undo/Redo, replacement or history truncation.
  Exact return is guaranteed for still-valid references; invalidation unwinds to the nearest valid
  parent and is explained — never approximated or resolved by choosing a nearby entity.
- **Borrowed boundaries and multiband junctions.** Upper Spaces that close against a Wall
  owned by another Level need authored Wall-span references and reconciliation of dependent
  faces in the same transaction. An atrium bounded only by borrowed spans should remain open.
  Joining different-base or different-Level legs needs explicit band presence and qualified
  pairs. Current Level ownership and separate base classes stay authoritative.
- **Region and void profiles.** Region and void contour arcs need persistent segment IDs
  independent of sampling. Partial-depth voids require explicit depth and material strata.
  Paintable edges, reveals and soffits need persistent surface reference kinds that follow
  the physical surface stage's carrier and edge provenance.
- **Native connectors.** Stairs, ramps and bridges need endpoints qualified on **uncut**
  carriers and explicit broken/rebuild behavior when an endpoint changes. Reading uncut
  support avoids a dependency cycle when the connector emits a void in its carrier. An
  imported stair remains a Scene model. The Section sheet reads Layout exclusively.
- **Multi-Level roof fit.** A Region can span a footprint today. An operation fitting one
  roof to multiple Levels needs its own compound admission and reference rules.
- **Open presentation seams.** D5: any remaining presentation or recovery rule for an intermediate
  self-overlapping sheet is display-only and cannot change canonical periodic or seam identity.
  D6: exit-summary copy for the unavailable case and adaptive-teaching/instant/reduced-motion
  scheduling remain tunable; exact durations and thresholds are open.
