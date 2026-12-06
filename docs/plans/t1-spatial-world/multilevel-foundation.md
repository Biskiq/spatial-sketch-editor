# T1 Spatial World · multilevel foundation

**Status:** final blueprint for owner authorization. The owner accepted the architectural direction
at `1b501eb15`; this revision makes the six bounded contract corrections requested before final
authorization (sloped evaluation, claim precedence, stage invalidation, base-aware topology, horizon
edge cases, carry terminology). It is a multi-PR plan. Each implementation PR needs its own authorization, and this
document changes no production code. **Base:** `main` at `b1a69eceb` (after #459). **Inputs:** the
#460 hand-off (`broad-research/t1-multilevel-spatial-authoring-handoff.md`), the owner's product
directions for movement (A1) and working context (A2), and three independent advisor responses on
the Height Sheet (A3), physical slabs and voids (A4) and cross-elevation compilation (A5). Advisor
claims were tested against the repository, not adopted on authority. **Companion:** the T2
[production foundation][t2-ml] holds the shared contracts C1–C11 and the merge order.

**Evidence labels.**

- **[R]** ratified contract text or an owner ruling.
- **[V]** verified by a compiler-backed experiment: round 1 at [`b0f93c4fa`][pin1], round 2 at
  [`0f7217b4b`][pin2].
- **[A]** audit fact read from code at the base, with no experiment.
- **[P]** prescribed by this blueprint. Each [P] item is the single chosen direction.

[t2-ml]: https://github.com/Biskiq/spatial-sketch-editor/blob/e41b80c30/docs/plans/t2-look-atmosphere/production-foundation.md#multilevel-compatibility-shared-with-t1
[pin1]: https://github.com/Biskiq/spatial-sketch-editor/tree/b0f93c4fa4be84351ecb1a64fb7a1c60d06b5a16/packages/layout-core/tests/t1ml
[pin2]: https://github.com/Biskiq/spatial-sketch-editor/tree/0f7217b4baad99a962ccf20d799a5d4639c553d5/packages/layout-core/tests/t1ml

## 1. Direction

### 1.1 Rulings and product direction [R]

- Level projection is the architectural direction. Multilevel is delivered concurrently with T2.
- The Chopin Study/Salon is a single-level benchmark, independent of this programme. The later
  integrated multilevel museum (the Grand Hall, §11) is a separate checkpoint at the end of it.
  Dock the T1 single-level support, surface correspondence and working-horizon contracts with T2
  before the focused [T5 period](../t5-expressive-geometry/umbrella-plan.md#capability-sequence).
  The Study consumes that accepted single-level path; it does not require ML12.
- One implicit Structure in the first delivery. Level elevations strictly increase.
- SP3 keeps its intended expressive capabilities.
- Moving architecture may carry content physically dependent on it: conservative,
  support-qualified, previewed, one-shot, one Undo, never persistent following (A1).
- Looking, Working and Selecting are separate intentions that never trigger one another (A2).
- Brought forward: a Height Sheet that is a continuous working horizon, physical floor thickness
  reconciled with Regions, Rooms and SP3, and bounded editable vertical openings.
- Still deferred: native stairs and ramps, walkable vertical navigation, freeform booleans,
  persistent attachment, general constraint solving, more than one Structure.
- **Levels organize architecture; they do not imprison it.**

### 1.2 The architecture [P]

**Level projection with qualified boundaries and one physical surface stage.**

1. **Canonical model.** One Layout document with normalized record tables. A Level is a named datum.
   A Wall's `levelId` is its base reference. Regions and Layout Objects name their Level. Junctions
   belong to the Structure and derive their Level from their Walls.
2. **Topology and editing.** Every existing planner, validator and compile runs unchanged on a
   single-Level projection. Connectivity is Junction identity inside one projection. Relations
   between datums, such as an upper partition stopping on a tall Wall, are non-topological and
   explicit. Operations that span Levels are document operations: they compose per-Level steps into
   one candidate under one document gate and one Undo.
3. **Compilation.** Per-Level sessions with record-level reuse, merged for readers. Then one
   document step, the **physical surface stage**, resolves what is physically there. It computes
   carrier material with voids, membrane precedence, semantic claims on carrier faces, and the
   floor and overhead hosts every consumer reads.
4. **Experience.** One working horizon (a Level plus a signed height), one selection, one Camera
   authority. Creation captures the horizon. Edits act on the subject's own Level and base.

| Concern | Owner in this design | Evidence |
| --- | --- | --- |
| Canonical identity | Document-wide ids and one ledger, across every Level | R1 [V] |
| Vertical anchoring | Each record's base reference: a Wall's `levelId` (and, from ML11b, `baseOffset`), a Region's `levelId` and floor-relative elevation, a void's `levelId` and floor-local span | E1f [V] |
| Topology participation | Junction identity within one Level projection. Cross-datum relations are explicit abutments or borrowed boundaries (§12) | E1a, E1d [V] |
| Editing scope | Level planners for topology-local edits; document operations for movement, Add a floor above, voids and dependent carries | E1e [V] |
| Compile granularity | Per-Level sessions for topology and Wall geometry; the surface stage keyed by world band and plan extent | E8, E3b [V] |
| Physical truth | The surface stage, the one source of carrier material and exposed surfaces | E2, E3 [V] |

### 1.3 Why this, and not a replacement

A5 argued that pure Level projection conflates datum, ownership, topological partition and cache
boundary. Three of its four premises do not hold for Biskiq's design.

- **Records are not nested in Levels.** Tables are normalized, and a Wall already spans several
  datums with one identity (a 6 m Ground Wall under a 3 m Upper datum compiles once).
- **Projection is not lossy.** A projection exposes the Level's records by identity, unchanged.
  Splice replaces exactly those records. Other Levels' records and the ledger are read-only (R1,
  E1a).
- **The retained compiler is finer than a Level.** A one-Wall edit evaluates one Wall (E8).

The fourth premise holds, and it is answered without replacing the model:

- Junctions move from Level ownership to Structure ownership (§3).
- Cross-elevation topology becomes an explicit, additive relation.
- Physical horizontal truth moves into one document stage.

The decisive witnesses:

- **Borrowed boundaries.** The unchanged planner closes upper Spaces against a tall Ground Wall when
  that Wall is injected read-only into the Upper projection (E1a).
- **Per-height junctions.** The existing junction band solver already resolves a leg that is solid
  only above 3 m (E1b).

A Structure-scoped universal anchor model, delta-based transactions in place of projection, and a
general dependency-DAG compiler would add machinery that no admitted case needs. Their extension
points are kept as seams (§12).

A4's layered 2.5D model is adopted with five corrections:

- Surface references stay as they are.
- A void cuts explicit carriers rather than everything in its span.
- The geometry kernel is the existing exact-sign convex-piece clip, not fixed-point quantization or
  a third-party library.
- Room lifecycle and ceiling authority are not changed.
- Sloped carriers never suppress membranes.

A3's horizon grammar is adopted with five corrections:

- Ownership is chosen explicitly, not derived from elevation.
- The Plan cut is clamped below the next datum.
- Plan reading follows physical presence, not ownership.
- The working plane is never an invisible floor.
- One Camera authority stays.

### 1.4 Survived, changed, rejected

| Previous ML assumption | Disposition | Why |
| --- | --- | --- |
| Level projection, document gate, per-level sessions, merged readers, capability gate, G0, floor-local Object Y | **Survived** | Round 1 and E1 |
| `levelId` stored on Junctions; Walls derive | **Changed**: `levelId` stored on Walls (base reference); Junctions derive; `junction_spans_levels` is a liftable policy refusal | Ratified "one base reference" and "each Structure has its own Junctions"; keeps a future elevation-dependent junction additive (E1b, E1f) |
| Upper-floor soffit mesh depth-biased behind coincident lids | **Rejected**: membrane precedence in the surface stage, with no depth bias | E2 |
| Overhead candidates added piecemeal (soffits, floor-Region undersides) | **Changed**: every downward surface of the stage is an overhead host | E2, E2b |
| Carry eligibility by Level id ("rests on another level") | **Changed**: support-qualified over physical surfaces, with footprints and group atomicity | A1 |
| Selection activates its Level | **Rejected** (owner A2): selection never changes the working context | E4 J4 |
| Height Sheet = height ≥ 0 above the active datum = Plan cut | **Changed**: the Sheet is the working horizon; the Plan cut is derived above it | E4 J2, J12 |
| Plan: only the active Level's subjects are pickable | **Changed**: what the cut passes through is pickable, whoever owns it. Marquee and topology snaps stay with the working Level | A2 |
| Native slab holes excluded | **Changed**: bounded voids (ML10) | E3 |
| G5 over authored footprints | **Changed**: G5 over evaluated material | E3 |
| Add a floor above puts the new datum at the ceiling | **Changed**: it creates a slab on the Walls; datum = ceiling + slab thickness | E2 wall/slab coherence |

### 1.5 Ceiling and first delivery

| Tier | Contents |
| --- | --- |
| **Phase 1, the usable foundation (ML0–ML9)** | Levels; stacked and offset storeys; tall Walls through datums; thick slabs serving several Rooms with distinct finishes; mezzanine slabs without a Level; correct floor and overhead hosts; working horizon; support-qualified carry; capability lift |
| **Phase 2, expressive architecture (ML10–ML12, SP3)** | Bounded voids (stairwells, atriums); Walls on any surface (railings, mezzanine and balcony partitions); floor-backed Spaces; the Grand Hall checkpoint |
| **Additive extensions, seams kept (§12)** | Borrowed boundaries; elevation-dependent junctions; contour arcs on Regions and voids; paintable reveals and soffits; partial-depth voids; native connectors; several Structures |
| **Outside the ceiling** | Leaning or battered room-bounding Walls; continuous sloped or helical room-bounding floors; non-vertical voids and freeform 3D booleans. Each would need a new Wall or floor kind or a 3D kernel |

## 2. Evidence

### 2.1 Round 1 ([pin][pin1]), condensed

| # | Result [V] | Consequence |
| --- | --- | --- |
| X0 | Wall spans and sections are floor-local; `bounds3`, Room floor and ceiling are world. `support-occlusion.ts` misreads them on a raised datum | ML0 |
| E1 | Projection keys planarity by Level; identical plans at 0 and 3.5 validate apart | Discrete Levels |
| E2 | An upper edit leaves every lower record `Object.is`-identical. Joins come only from explicit snaps | Level-scoped candidates |
| E3 | A datum move changes only derived world Y | Datums are absolute |
| E5 | Unscoped support returns one candidate per storey; scope selects one | C3 |
| E6 | Fits on a raised datum write floor-relative values within 1e-12 | Fits stay per Level |
| E7 | Section cuts each storey at its own band | Section on merged geometry |
| E8 | Per-level session: one-Wall edit evaluates 1 Wall, reuses 399, other sessions untouched | One reuse session per Level |
| P1 | Merged Plan input marks every storey's Walls `cut` | World cut by physical presence (§6.4) |
| G0 | One-level projection deep-equals format 12; compile identical at 0, 3.5, −2.75 | Single-level held exactly |
| R1 | Cross-level duplicate ids pass per-level validation; only the document gate catches them; a projection must not run the ledger | Document-scoped identity |
| R2 | A level-0 roof overlaps a level-2 platform; adjacent-only G5 misses it | G5 over every intersecting band |
| R3 | Object ownership explicit; Y floor-local | §3.3 |
| R4, R5 | Overhead and carry partitions by Level id | **Superseded** by E2 and A1 |
| R6 | Equal or descending elevations refused | `level_order` |

### 2.2 Round 2 ([pin][pin2])

The harness `ml2-harness.ts` simulates the following, and labels each in its tests:

- encoding v2;
- borrowed proxies;
- the convex-piece material kernel;
- the surface stage;
- the carry planner.

Everything else is production code: `planWallChain` and `planDeleteWall`, the compiler and junction
solver, `queryFloorSupports` and `queryOverheadSupports`, and `evaluateLayoutSection`. The harness
has 54 assertions and no timing, and `tsc` is clean.

| # | Question | Result [V] | Consequence |
| --- | --- | --- | --- |
| E1a | Tall 6 m Ground Wall, a Ground divider and an Upper partition at the same plan point (Upper datum 3 m) | The Ground divider's T join already splits the tall Wall into two Walls (wall-first identity is per Junction span). The Upper partition joins nothing and splits nothing. Every Ground record stays `Object.is`, and the Ground compile hash is unchanged. It stops flush on the tall face, with spans at x = 0.1 and 11.9 to 1e-12. Without borrowing, the Upper Level has no Space. **Extension witness:** read-only proxies of the Ground Walls rising above 3 m (six; the 3 m divider is correctly excluded) let the unchanged planner close two Upper Spaces. Each is bounded by its own and borrowed sides. The real junction solver resolves the partition as `trim` against the borrowed Wall, and each Space is 48 m². | Level projection hosts cross-datum Room closure additively. The extension needs four observed changes (§12.1) |
| E1b | Can junction geometry vary with height? | A branch with an Opening from 0 to 3 m at its junction end resolves `trim`, with a solid band only at [3, 6]. The through Walls' interface bands start at 3; none spans [0, 6]. | Elevation-dependent junction regimes are per-band leg presence, which the solver already has. A future cross-datum leg supplies its bands from its base, not from an Opening |
| E1c | Opening straddling a datum | A 2.2–4.2 m clerestory on the tall Wall compiles as one Opening across the 3 m datum | Openings stay host-owned, never split by Levels |
| E1d | Split-level spine (datums 0, 1.5, 3) | Each datum validates alone. Only the same-Level join splits the spine. Moving East 1.5 → 1.8 leaves both West compiles byte-identical and lifts East by exactly 0.3 | Offset wings are ordinary Levels |
| E1e | Revising a tall Wall that another datum abuts | A derived abutment check reads 0, then exactly 0.3 m after the Ground move. Carrying the abutting Upper end in the same candidate validates both Levels. A carried end that would cross an Upper Wall refuses the whole candidate (`topology:upper`) | Report, carry or refuse atomically, through one gate |
| E1f | Encoding v2 | A Wall reusing another Level's Junction is `junction_spans_levels`. A one-Level document projects to its stored records by identity and compiles identically | Encoding decided before ML1 |
| E2 | One slab under three Upper Rooms, the Ground Room below | One carrier. Each Upper Room's floor is one surface, a partition of the slab top equal to its outline area. The 3.24 m² strip under the outer wall halves stays the slab's own top. The Ground lid at 3.75 is straddled and claimed by the slab underside (48 m²). Ground Walls top out at the underside. Deleting an Upper divider merges the Rooms (16 + 32 m²); the slab material hash and the slab's own top area are unchanged, and the retired Room keeps no surface | Physical carrier and semantic surface are separate; refs unchanged |
| E2 | Supports today | The real query already merges a coincident Room floor and slab top into one candidate with two witnesses. The stage gives one support claimed by the Room floor, and the Ground overhead at 3.75 is `room-lid` on the slab | No duplicate-support problem to solve, only ownership |
| E2b | Mezzanine at 2.4 in an 8 m hall, no Level | Membranes stay whole (96 m²). Supports [0, 2.4]. Overhead is 2.1 under the mezzanine, 8 beside it and 8 above it. Today the real query returns 8 under it | Floor-carrier undersides become overhead hosts |
| E3 | Stairwell void through the slab and a lower 3 m ceiling | Material loses exactly 4 m². Supports at the hole are [0], with no phantom floor. Overhead from the Ground floor looks through to the Upper ceiling at 7. Each reveal edge is 2 m with its logical id. Nothing in the void's span contains the hole point | Precedence plus explicit targets keep openings open |
| E3 | Edge notch, bisection, overlap, restore, order, curved | Notch: area −2.2, only in-material reveals, carrier edge shortened by 2. Bisection: two components, one identity. Overlap: union subtracted, no reveal inside the other void. Delete restores the original pieces byte-identically. Void order does not matter. Circle at 5 mm and 1 mm chords: identical logical tag sets, one `arc` reveal identity | No case needs refusal for the kernel's sake |
| E3 | Bridge across an atrium | An explicit-target void leaves the bridge whole (3.2 m²) and supported at 2.0. A spatial-all void erases 2.4 m² of it | Explicit carrier targets (§3.5) |
| E3 | Real consumers | Today `queryFloorSupports` reports a phantom floor in the opening. With one query polygon per material piece it reports `none` there and the slab beside it. Section today cuts the slab continuously [0.9, 5.1]; per piece [0.9, 2] and [4, 5.1]. **Pieces sharing one source id are silently excluded by Section's per-source membership** | Consumers iterate material rings inside one source |
| E3b | Locality | Moving the void changes only surfaces owned by its target carrier or by Rooms its box and span reach. Upper ceilings at 7 are untouched | The stage is retained by dependency window |
| A1 | Carry over stage surfaces | Carried: bench, a three-high stack, a cylinder lamp whose circumscribed 32-gon clears a stationary corner, a Wall-hung work, and a pendant in a Ground Room whose soffit is the moving slab. Staying: a straddler in confirmed contact with both (`mixed-support`, warned; a centre-sample rule would carry it), a group whose other member straddles (`group-member-stays`), the same lamp as a bounds-only model whose bounds reach the terrace (production reason `possible-stationary-support`), a tilted model (`unknown-contact`), a mutual pair (`unresolved-support`), a hovering drone (`not-resting`), a light (`keeps-position`), art on a Ground Wall. A Ground statue newly intersected by the lowered slab is warned, not refused. Reversed input order gives the same plan | The production contract in §6.10 |
| E4 | Working horizon state machine, 15 journeys | Scrubbing never moves the camera. Resting on a Level tick works on that Level; clicking it navigates, lifting by horizon difference. Selection never changes the working Level. An in-flight gesture ignores Sheet, Level and selection changes. Physical placement refuses empty air unless asked. Plan cut is clamped below a close datum (0.75). Empty destination: lift; out of view: fit. Rapid steps sum exactly. Navigating down offers Reveal interior and hides nothing. No event creates a Level | The grammar in §6 |

**Labelled limits.**

- The carry footprints, stage and kernel are simulations, and their production forms are specified
  in §5.2 and §6.10.
- The simulation classified each root with one footprint. The production contract brackets contact
  between an inner and an outer footprint and names approximations as approximations (§6.10).
- The stage simulation covered flat carriers only. Sloped surfaces keep today's evaluators (§5.2),
  with ML4's differential as acceptance.
- The proxy experiment shows feasibility, not the persisted encoding of borrowed refs.
- E4 is a state machine, not a rendered prototype. Creator comprehension is measured in ML8.

### 2.3 What would falsify the direction

| Observation | Response |
| --- | --- |
| The surface stage re-evaluates the whole document on ordinary single-Level edits (ML4 counters) | Move membranes into per-Level sessions and keep only cross-Level carriers in the document step |
| Claimed faces break T2 Align phase or paint correspondence (ML4 with P4) | Keep claim seams in UV world phase only (C6), or fall back to whole-face refs for carriers spanning several Rooms |
| Borrowed-boundary reconciliation cannot map proxy pieces to canonical Wall sides with station spans | The extension needs canonical cross-Level topology. ML1's encoding still holds; Phase 2's §12.1 slice is redesigned |
| Creators misread working ownership in ML8 | Revise the detent rule. Never revert to selection-driven activation |
| A planner needs another Level's records to plan correctly | Not found: every §7C contamination row disappears on one Level |
| The stage changes a sloped overhead elevation, normal, mount, pick or Section result (ML4 differential) | Keep sloped Regions outside the stage's surface list, read by today's evaluators directly, and add only their hosts |
| Incremental stage output differs from a full evaluation on any edit-list step | The dependency extents are wrong. Fall back to re-evaluating the affected Levels' bands until they are corrected |

### 2.4 Conventions

1. **Floor-local values [V].** Wall solid spans and sections, `Wall.height`, Opening sill and head,
   Region `elevation`, Layout Object `position[1]` and (Phase 2) void span and Wall `baseOffset` are
   relative to the subject's Level datum. Every other compiled coordinate is world.
2. **Subject base [P] (C1).** A floor-local value becomes world only through
   `subjectBaseY(compiled, subject)`:
   - the Level datum, plus the Wall's `baseOffset` from ML11b;
   - for a Scene entity, the elevation of the qualified surface it rests on or hangs from.

   The working horizon is a view fact. It sets the Plan cut, the Sheet, the creation plane and
   Camera working planes. A shrink-only `test:arch` ratchet lists the view-fact owners allowed to
   read the active datum.
3. **Negative-query invalidation [P].**
   - Topology gates, certificates and reuse entries live inside one Level's session.
   - Document checks (ids, references, G5, abutments) and the surface stage use a per-document
     index that changes when any Level changes.
   - An arch test forbids a Level-local cache from answering a cross-Level query.
4. **Naming.** Authored `levelId` (matches F.1 and `LAYOUT_WORKING_LEVEL_INPUT`). Compiled records
   keep `floorId`, documented as the Level id.
5. **Region elevation [A]** is floor-relative in code (`wall/types.ts:455`). The `layout.md` "world
   elevation" sentence is drift, corrected in ML1.

### 2.5 Audit coverage (#460 §14)

| Area | Finding [A] | Lands in |
| --- | --- | --- |
| Artwork | `artworkHangingGuides(scene, candidate, datumMeters)`: eye line at datum + 1.5; callers pass the active datum; `ArtworkCard` Height reads the active datum | Subject base: T2 P9 (C1); readouts ML6b |
| Light fixtures | `light-guides`, `light-gesture-session`, `light-placement-session`, `LightCardFields` use the active datum; ceiling mounts via `group-copy.ts:203` → `queryOverheadSupports` | Hosts: C4; readouts ML6b |
| Finishes | Targets compare `layout.floor.id`; storage keys on document-unique ids; a Region edge has no Finish (`finish/targets.ts:446`) | ML3; reveals stay non-paintable (C6) |
| Height Sheet | One fact, metres ≥ 0 above the datum, default 1.2 (`PLAN_DEFAULT_CUT_HEIGHT_METERS`). It is both the Plan cut (`stage-facade.ts:1058`) and Region creation elevation (`region-ink-session.ts:109`) | Working horizon: ML6a |
| Scene contact | Contact is the entity's X/Z plus analytic or verified `contactMinY`. Non-upright, planes, lights and artwork have none (`region-contact.ts`). Clusters are flat member lists moved rigidly | Carry contract §6.10 |
| Region consumers | Section `region-cut.ts` and Plan `region-section.ts` read `CompiledRegion.footprint`; support reads one query polygon per Region; relations read the footprint | Material seam: ML4 |
| Shell, Index, Experience | `source-admission.ts:130–131` is the single origin of `layoutLevelId` and `datumMeters`, read by 57 editor files; Experience eye height uses the active datum | ML6a, ML8 |
| camera-core | No level concept. `lift` instant (`intent.ts:377`). `set-view {transition}` and `face` share one in-place transition. `projectWorld` exists | ML6a: `lift.transition`, pure in-view helper |
| API, project-model, Visitor, Room duplicate, Stage keys, singular-floor readers | As recorded in round 1: Save/Load, image repair and visitor reads validate through project-model; Publish refuses; Visitor lifts Openings per Wall datum; `cloneRoomEnclosure` and `duplicateRoomSurfaceLineage` exist; `stageKeyAction` is the one keyboard map; 56 files read `.floor` | ML1, ML5, ML7, ML8 |

## 3. Authored model [P]

### 3.1 Layout format 14 (ML1, ML10)

```ts
type LayoutLevel = { id: string; name: string; elevation: number }; // world metres of the datum
type LayoutDocument = Brand<{                        // the stored Layout unit, never a projection
  units: 'meters'; formatVersion: 14;
  levels: LayoutLevel[];                             // ≥ 1, strictly increasing elevation
  junctions: LayoutJunction[];                       // Structure-owned; Level derived from Walls
  walls: (LayoutWall & { levelId: string })[];       // the Wall's base reference
  rooms: LayoutWallFirstRoom[];                      // Level derived from boundary Walls
  openings: LayoutWallOpening[];                     // Level derived from host Wall
  objects: (LayoutObject & { levelId: string })[];   // position[1] floor-local
  regions: (LayoutRegion & { levelId: string })[];   // elevation floor-relative
  voids: LayoutVoid[];                               // format 14; floor-local span, explicit cuts
  identity?: LayoutIdentityLedger;                   // document-scoped
}, 'LayoutDocument'>;
type LayoutLevelDocument = /* today's LayoutDocumentWallFirst: `floor` is the Level */;
```

**Derivation and refusal.**

- A Junction's Level is the Level of its Walls. A Junction whose Walls name different Levels is
  `junction_spans_levels`. That is a policy refusal, lifted only by a future elevation-dependent
  junction regime (§12.2).
- A Junction referenced only by virtual edges takes its Space's Level.
- A Room's Level is its boundary Walls' Level, else `space_spans_levels`.
- An Opening's Level is its host Wall's Level.
- A Layout Object's `roomId` names a Room on the same Level, else `cross_level_reference`. Ownership
  is never inferred from `roomId` or from Level order.
- Stored Level order is strictly increasing elevation; ties and inversions are `level_order`. A
  Level never passes a neighbour.

### 3.2 Why the Wall carries the Level

- [R] "A Wall has one base reference" and "each structure has its own Junctions and datums".
- A Junction is a plan node of the Structure. A Wall stands on a datum. Storing the Level on the
  Wall makes the base reference explicit and leaves Junction identity free for a future cross-datum
  join (E1b).
- The contradiction state that Junction-owned Levels avoided (a Wall between two Levels) becomes one
  derived refusal, `junction_spans_levels` (E1f).

### 3.3 Layout Objects and lifetimes

- `position[1]` is floor-local. `geometry/objects.ts` lifts it by the projection's datum, so splice
  is a pure replacement and a datum edit moves the Level's Objects with no authored change (R3).
- Projections, Level indexes, per-Level compiles and the surface stage are derived, memoised by
  record identity and never serialized (Invariant 3). Selection, the working horizon and Plan or
  Section context are session state.

### 3.4 Single-level differential (G0)

- For product-written projects (elevation 0), projection deep-equals format 12. Compile, Plan and
  Section are byte-identical apart from the additive compiled `floorId` (ML0).
- For codec fixtures with a nonzero elevation, Object Y is compared within 1e-12 (E6 precedent).
- **Intentionally revised behaviour, ML4 only:**
  - A flat Region straddling a generated Room floor or lid suppresses that membrane under its
    footprint. A datum floor Region inside a Room keeps its own ref, as the depth-biased top shows it
    today, and the depth bias is removed.
  - Flat carriers whose union contains a Room's outline at its floor or lid claim that Room's ref.
    A datum floor Region drawn over a whole Room outline therefore shows the Room floor, and an
    overhead flat Region covering a lid shows the Room lid, where two coplanar faces fight today.
  - Internal faces between touching carriers are no longer rendered.
  - A floor Region's underside becomes an overhead host.
  - **Sloped Regions: no change.** Elevation, normal, mounting, fits, pick and Section are held
    bit-identical (§8 ML4).

  ML4 lists every affected fixture instance with before and after.

### 3.5 Phase 2 records, decided now and added later

Each is an additive Layout bump in its own PR (C7). None changes a format-13 field.

```ts
// ML10 · Voids (format 14; landed)
type LayoutVoid = {
  id: string; levelId: string; name?: string;
  contour: { kind: 'rectangle'; center: LayoutVec2; width: number; depth: number; rotation: number };
  //        future: { kind: 'contour'; segments: { id: string; kind: 'line' | 'arc'; ... }[] }
  cuts: string[];                         // Region ids cut through their full thickness, any Level
  span: { bottom: number; top: number };  // floor-local; generated membranes inside it are cut
};
// ML11b · Walls on any surface (format 15)
type LayoutWall = { /* … */ levelId: string; baseOffset: number }; // floor-local base, default 0
```

- **Void edges** have stable logical ids. A rectangle has `front`, `right`, `back` and `left`,
  relative to its rotation. A future contour uses persistent segment ids, so a chord never carries
  identity (E3 curved).
- **`cuts` is explicit.** A bridge, landing or balcony is never erased by a void it was not targeted
  by (E3 bridge). Generated membranes have no authored independence, so the void cuts them
  spatially inside `span`. A Room split or a new lid never reopens an opening.
- **SP3** adds its Room↔Region relation (`Room.floorRegionId`) in format 16 (§9), after ML11b's
  format 15. Each bump refers only to `LAYOUT_WALL_FIRST_FORMAT_VERSION`, regenerates fixtures in
  its own PR and refuses the previous version strictly.

## 4. Document gate, identity and atomic acceptance [P]

### 4.1 `validateLayoutDocument`

One layout-core function. Each step runs only when the earlier steps pass, so a refusal names its
first cause.

1. **Shape.**
2. **Levels:** `empty_levels`, `level_order`, ±1000 m.
3. **Identity:** `duplicate_id` across Levels and every family (Objects and, from ML10, voids).
4. **References:**
   - `missing_reference`;
   - `cross_level_reference` for an Object `roomId`, an Opening `connectsRoomIds` entry or an SP3
     relation;
   - from ML10, void `cuts` naming an unknown Region.
5. **Derivation:** `junction_spans_levels`, `space_spans_levels`.
6. **Per-Level topology:** each projection passes today's `validateWallFirstLayoutDocument` and
   `validateWallFirstTopology`. From ML11a, planarity is band-gated and Room discovery runs per base
   class (§8).
7. **Physical:**
   - G5 `region_overlap` over canonical evaluated material in world bands (§5.3);
   - from ML10, `void_consumes_region`.

   Overlapping Spaces are admitted, including at one elevation (owner decision, 2026-12-02). No
   slice adds a coincident-Space refusal without owner approval.

Callers: the codec, project-model `validateLayoutPayload` (then the capability gate), editor
acceptance, and every Level planner and document operation.

### 4.2 Incremental use

- A Level planner projects, plans and splices.
- Unchanged Levels reuse their step 6 result by projection identity.
- Steps 3, 4 and 7 test the changed records against the per-document index.
- A datum edit re-runs steps 2 and 7 for that Level and its band neighbours.
- A differential test holds incremental equal to full over a fixed edit list: add, remove,
  re-level, duplicate id, cross-level reference, datum edit into overlap, void add, move and remove.
- Removing a void that leaves two carriers overlapping refuses, naming both: "Removing the opening
  would make Deck and Slab overlap".

### 4.3 Identity lifecycle across projections and splices

- **Capture.** Planners mint ids from the operation's capture (`${seed}.${nonce}`). Occupancy stays
  a refusal. After the splice, step 3 checks captured ids against the whole document.
- **Promotion.** `promoteLayoutIdentity` runs once per candidate on the spliced `LayoutDocument`,
  never on a projection. It assigns references to every new record across all Levels touched.
- **Retirement.** A record removed by a splice keeps its retired entry. A retired reference is never
  reassigned (existing rule).
- **Resolution.** `resolveLayoutIdentity` prunes against the stored document only. Identity
  functions accept only the branded `LayoutDocument`; passing a projection is a type error (R1).
- **Read-only ledger.** A projection carries the stored ledger read-only, and `spliceLevel` keeps
  the stored ledger.

### 4.4 Document operations

An operation whose writes span several projections composes per-Level steps into one candidate:

- a datum edit with carry;
- Add a floor above, which creates a Level, a slab and a copied enclosure;
- deleting a Level;
- a void whose targets lie on another Level;
- a future dependent abutment carry (E1e).

Each step runs its Level's planner on the projection of the previous step's result. The document
gate runs once on the final candidate. A refusal anywhere refuses the whole operation and writes
nothing.

### 4.5 Preview and commit

- An operation produces one candidate: a spliced `LayoutDocument`, plus Scene operations for a
  compound edit.
- The gate runs before the candidate is shown, so a refused candidate never previews.
- Commit accepts the identical candidate through the Stage candidate-to-acceptance path, stamped
  with the session epoch and accepted revision.
- Each accepted operation is one Undo. Layout + Scene composes through F.4 with
  `writes: ['layout', 'scene']`.

## 5. Compile, the physical surface stage and readers [P]

### 5.1 Per-Level compile and merge

`compileLayoutDocument(doc, sessions)` compiles each Level's projection with its own
`LayoutCompileReuse` and reuses a whole Level result when its projection is the same object. It then
merges:

- families concatenated in Level order;
- bounds unioned;
- `generationId` the digest of per-Level generations and the surface stage revision (§5.2).

The editor host owns `Map<levelId, LayoutCompileReuse>`.

### 5.2 The physical surface stage

One pure layout-core step after the merge. Its output is part of `CompiledLayoutGeometry` and is
the only source of physical horizontal truth.

**Inputs:**

- compiled Rooms: outline (`floorPolygon`, on Wall centerlines), floor and ceiling elevations,
  `overhead`;
- compiled Regions: footprint, form, band, role;
- from ML10, voids.

**Surface evaluation.** A stage surface is a set of planar pieces. Each piece says how its
elevation is evaluated, and no scalar elevation ever stands for a sloped surface.

- **Flat pieces** carry their elevation.
- **Sloped pieces** carry `{ kind: 'region-form', regionId, face }`.
  - Their pieces are the existing form faces from `partitionRegionForm`: one plane for a shed, and
    two split at the ridge for a gable.
  - Every elevation, normal and point query calls the existing evaluators (`regionUndersideAt`,
    `regionTopAt`, `regionUndersideNormalAt`). That includes the deterministic below-side branch at
    the ridge, so overhead mounting, fits, picking and Section results stay bit-identical to today.
- Sloped Regions are overhead-only (`region_form_requires_overhead`). Their material is their
  footprint. They never suppress a membrane, never claim a Room ref, and in the first delivery are
  never void targets (`void_target_sloped`). G5 keeps today's conservative band for them.

**Rules:**

1. **Carrier material.** A flat Region's material is its footprint's convex pieces, minus every
   void that names it, in void-id order. Every piece edge carries provenance:
   - `{ kind: 'carrier', edge }` for an authored footprint edge;
   - `{ kind: 'void', voidId, edge }` for a reveal;
   - internal, for a triangulation or clip seam.

   One canonical function, `evaluateCarrierMaterial(region, targetingVoids)`, computes it. It is
   memoised by input identity and read by both the stage and G5 (§4.1), so there is no second
   material evaluation.
2. **Membrane precedence.**
   - A generated Room floor or lid at elevation `y` is suppressed under the **uncut** footprint of
     every **flat** carrier whose band straddles `y` (`bottom − ε ≤ y ≤ top + ε`, with
     `ε = LAYOUT_GEOMETRY_EPSILON`).
   - It is also cut inside every void whose span strictly contains `y`.
   - The uncut footprint keeps a membrane from reappearing in a void (E3).
   - **Coincident membranes.** On the same Level, the innermost eligible contained Room owns
     the semantic surface inside its outline. Enclosing Rooms keep the remainder. This covers
     floors and closed lids, including the admitted booth inside a hall. Containment must be
     strict in at least one direction.
   - **Ambiguous overlaps.** Independent Rooms may overlap, including at one elevation. Where neither
     containment nor the cross-Level order below decides, the Room with the lower id owns the shared
     piece. This deterministic fallback keeps physical coverage whole, keeps each Room's identity and
     Finish on its remaining surface, and never refuses the compile. It adds no shared-surface record,
     topology reconciliation or Finish merge.
   - Across Levels, the Room with the highest floor owns a coincident downward lid. Coincident
     upward floors share one datum, so Levels at the same elevation and fully coincident volumes
     use the ambiguous-overlap fallback.
   - These rules form one total order (higher Level, then deeper same-Level nesting, then lower
     Room id), so pairwise decisions cannot cycle and drop shared area.
3. **Carrier contact.**
   - Where one carrier's face coincides within ε with the opposite face of another carrier's
     **material** (an underside resting on a top), both faces are internal there and publish
     nothing: they are not a support, not a host, and not rendered.
   - Where carriers abut laterally, their edge faces are internal over the shared band interval.
     The rest of the taller edge stays exposed.
   - G5 admits only touching (overlap ≤ ε in band or in plan), so these are the only coincidences
     between carriers.
4. **Semantic claims.** Every piece has exactly one ref.
   - **A Room's floor** is claimed by the flat floor carriers whose tops lie within ε of the Room
     floor, **when the union of their uncut footprints contains the Room outline**. Each publishes
     `room-floor` on its pieces inside the outline, so one ref can span pieces of several carriers
     (a slab drawn as two Regions).
   - **Otherwise**, for a partial slab, a dais or an inlay, no carrier claims. Each publishes its
     own `region-face top` inside the Room, and the Room membrane keeps `room-floor` outside their
     footprints. This is the visible result today's datum-biased Region top gives, now without a
     depth bias, so existing inserts keep their identity.
   - **A Room's lid** follows the same rule. Flat carriers of either role whose undersides lie
     within ε of the lid elevation, and whose union contains the outline, publish `room-lid`.
     Otherwise each publishes its own `region-face underside`.
   - G5 forbids shared plan area with overlapping bands, so claiming carriers are interior-disjoint
     and no piece has two refs.
   - Claims use uncut footprints, so a void never flips a claim. Claimed area reads material.
   - Apply the same-Level containment and cross-Level vertical precedence above to eligible
     claims. The ref belongs to the Room, while material and the physical `owner` stay the
     carrier's. A semantic boundary introduces no physical edge or duplicate face. Finishes,
     picking and both support queries read the same partition.
5. **Soffits.**
   - A remaining floor membrane above the lowest datum has a derived downward soffit.
   - It is suppressed where a coincident closed lid below claims the same piece.
   - It is non-paintable, uses the unassigned-lid appearance, and needs no depth bias.
6. **Hosts.**
   - Upward surfaces are floor supports: floor membranes, claimed floors and floor-carrier tops.
   - Downward surfaces are overhead hosts: lids, claimed lids, carrier undersides of both roles
     (sloped included, evaluated as above) and soffits.
   - Roof tops are not floor supports (unchanged).
7. **Covered fact.** Each compiled Room has a `cover` value:

   | Value | Meaning |
   | --- | --- |
   | `closed` | A closed Room. Its lid membrane, claimed lid pieces and suppressing carrier material cover the whole outline, which holds by construction |
   | `perforated` | A closed Room whose only uncovered area lies inside void contours |
   | `open` | An open-to-sky Room, whatever lies above it (today's documented approximation) |

**Output.**

- `CompiledRegion.material { pieces: LayoutVec2[][]; edges: { from, to, bottom, top, provenance }[] }`.
  Faces, query polygons and Plan and Section rings come from the pieces, with **one source and many
  rings** (E3: duplicated sources are excluded by Section membership).
- `CompiledLayoutGeometry.surfaces: { ref, owner, facing, pieces: { ring, evaluation }[] }[]`.
  `owner` is the Room (membrane) or the Region (carrier). A pick on a claimed piece returns both the
  surface ref and the carrier.
- `CompiledRoom.cover`.

**Numerical contract.**

- Convex pieces come from the existing ear-clip (`room/region/form-partition.ts`).
- Clipping uses exact orientation signs from `robust-predicates`, already a layout-core dependency,
  with float64 intersections.
- Pieces below 1e-12 m² are dropped. That is below `LAYOUT_GEOMETRY_EPSILON²`, so no admissible
  feature is removed.
- Point membership uses the support query's boundary tolerance.
- There is no quantization, no new dependency and no general 3D CSG.

**Invalidation and generation identity.**

- **Dependency extents.** Each stage input has a plan box and a world band:
  - carrier: its uncut footprint and `[bottom − ε, top + ε]`;
  - Room: its outline and floor and lid elevations ± ε;
  - void: its contour, with its span united with its targets' bands.
- **Dirty set.** Each edit diffs inputs by record identity into added, removed and changed. The
  dirty set is the union of:
  - the **previous** extents of removed and changed inputs;
  - the **new** extents of added and changed inputs;
  - for a void whose `cuts` changed, its old and new targets by id.

  A datum edit dirties the old and new extents of every input on that Level.
- **Re-evaluation.**
  - Every surface whose own extent meets the dirty set (positive plan area, overlapping band) is
    re-evaluated. Every other surface is reused by identity.
  - Previous extents restore membranes when a carrier or void is removed or moves away. New extents
    cut them where it arrives.
  - A claim depends on every carrier at the Room's floor or lid elevation within its outline, so
    claim changes are re-evaluated too.
- **Revision.** Each surface has a content digest. The stage revision is the digest of the sorted
  surface digests. `generationId` is the digest of the per-Level generations and the stage revision,
  so every retained consumer keyed by generation invalidates exactly when a surface changes.
- **Equivalence.**
  - A differential test runs a fixed edit list incrementally and from scratch. It requires deep-equal
    surfaces, materials and covers and an identical revision after every step.
  - The edit list: add, remove, move, re-target, re-level, datum edit, void add, move and remove, a
    second carrier completing a claim, and removal restoring a membrane.
  - Counters record the surfaces re-evaluated.

**Determinism.** Canonical id order everywhere, and pure functions. Void order is irrelevant (E3).

### 5.3 Readers

| Reader | Rule |
| --- | --- |
| `queryFloorSupports` | Over stage upward surfaces. A Level scope filters enumeration only; the authority for a placement is the pointer-resolved qualified surface (C3) |
| `queryOverheadSupports`, `overheadHostFacets` | Nearest downward stage surface above (C4). The `floors[0]` fallback becomes `contradictory-support-facts` (ML0) |
| Section, Plan, pick, Region relations | Read material rings within one source; void edges carry reveal provenance |
| G5 | World bands, sweep and AABB over **every** Level, narrow phase with `polygonsShareInteriorArea` over the canonical material from `evaluateCarrierMaterial`: the same memoised objects the stage reads. Sloped carriers keep today's conservative band. Cross-level admission equals same-level admission |
| F.1 resolution, finish targets | Compare the subject's derived Level (ML3) |
| `restSupport` | At or below the subject, over stage surfaces (ML3, ML7) |

### 5.4 Walls meeting slabs

- **Lower Walls** meet a slab's underside. Add a floor above builds it that way (§6.9). A lower Wall
  rising into a slab reads **Crosses**, and its fit is the existing one-shot fit against the
  carrier underside.
- **Upper Walls** stand on the slab top: their base is the Level datum, which is the slab top.
- **Under a Wall:** a slab footprint reaching the outer Wall faces contains the Room outlines (Wall
  centerlines), so it claims each Room's floor and is divided at the outlines. The strip under the outer Wall halves is the slab's own top (E2: 3.24 m²).
- **Thresholds:** under a door, the threshold is split at the centerline between the two Rooms'
  floors.
- **Variable thickness** changes only that strip.
- **Section** draws Wall and slab cut fills in one hatch, as same-level Walls through Regions do
  today. No depth bias is used anywhere.

## 6. Experience [P]

Surfaces reuse the shell landmarks in [design-system.md](../../design-system.md) and the accepted
Vellum evidence ("the sheet is the plane you draw on… rail shows magnetic labelled heights"; "a snap
is only a position"; "Add a floor above"). E4 is the executable witness for §6.1–6.7.

### 6.1 Three intentions

| Intention | Session fact | Changed by | Never changed by |
| --- | --- | --- | --- |
| Looking | Camera pose (camera-core) | Viewport navigation, Fit, explicit navigation | Selection, Sheet scrubbing, gestures |
| Working | Working horizon `{ levelId, height }`, world Y = datum + height | Sheet, Level control, surface navigation, `Work here` | Selection, camera, Undo |
| Selecting | Selection | Picks, Index, Find, Undo restore | Sheet, Level navigation |

All three are session-only: never persisted, never in Undo.

### 6.2 The working horizon and the Sheet

- **On open.** The Level nearest elevation 0 (lower on a tie), at height 0, which is on its floor.
  The old default height of 1.2 was the Plan cut and moves to §6.4.
- **Range.** From 5 m below the lowest datum to 5 m above the highest compiled top. Height is
  relative to the working Level. It may be negative, and it may pass another Level's datum without
  changing ownership; the chip names both.
- **Rail ticks.**
  - **Level ticks** carry the Level name.
  - **Surface ticks** mark flat carrier tops and undersides. Furniture never makes a tick.
  - **Coincident ticks.**
    - Level ticks never merge with each other.
    - Surface ticks within `HEIGHT_TICK_MERGE_TOLERANCE_METERS` (5 mm) merge into one tick that
      lists every owner.
    - A merged tick that includes a Level tick behaves as that Level tick. Its surfaces are listed
      in its tooltip and menu.
    - When several ticks lie within the detent, the nearest wins. Ties prefer a Level tick, then a
      working-Level surface, then the lower elevation.
  - **Pins** are session-only, as today.
  - The working Level's band (its datum up to the next datum) is tinted.
- **Drag scrubs.** Detents of 8 CSS px on the rail apply to every tick, and Alt suspends them.
  - Releasing at rest on a **Level tick** works on that Level at height 0.
  - Resting on a surface tick never changes ownership.
  - Passing over a tick changes nothing.
  - Releasing anywhere else keeps the working Level and sets the height.
  - Scrubbing never moves the camera and never clears the selection.
- **Click.**
  - A Level label is explicit navigation (§6.5).
  - A surface tick is surface navigation: the horizon goes to that surface, on the surface's owning
    Level.
  - On a merged surface tick whose owners include the working Level, ownership is kept. Otherwise a
    menu lists the owners ("Mezzanine · Ground", "Bridge · Gallery"), and choosing one is surface
    navigation.
- **Keys.** When the Sheet slider has focus, arrows nudge by 0.05 m (Shift 0.5 m) as a scrub.
  PageUp and PageDown are Level steps, under the guards in §6.5.
- **Removing the working Level.** This covers Delete level, the Undo of an Add level, and a reload
  without the Level.
  - The horizon keeps its world height and re-homes to the highest remaining Level whose datum is at
    or below it, else the lowest Level.
  - The camera does not move. A polite announcement says "Gallery was removed. Working on Ground at
    +4.00 m."
  - Undo restoring the Level does not restore the old working context (§6.7).
  - A gesture whose captured Level no longer exists commits nothing; its planner refuses with
    "Gallery no longer exists".
- **Chip.** The Sheet handle reads `Ground · +2.40 m` with the world elevation beneath. At or past
  another Level's datum without working on it, it reads `Ground · +4.00 m (at Gallery)`,
  `Ground · +6.00 m (above Gallery)` or `Ground · −4.00 m (below Basement)`. Ownership is always
  visible.
- **Why explicit ownership.** Elevation alone does not decide ownership (E4 J8). In an offset wing,
  a west mezzanine at 2.4 must not belong to an east split level at 1.5 just because it is higher.
  Ownership changes only by resting on a Level tick, clicking a Level or surface, or choosing a
  Level, and the chip names it.

### 6.3 What creation does on the horizon

| Tool | Alignment | Phase |
| --- | --- | --- |
| Floor (Terrace, slab, platform, mezzanine, bridge) | Top at the horizon; thickness downward (default 0.10 m) | 1 |
| Overhead (flat roof, canopy, ceiling) | Underside at the horizon; at the datum it takes the Wall creation default (3 m), as today | 1 |
| Walls | Base at the horizon. In Phase 1 the horizon must be at a Level datum. Otherwise Ink refuses: "Walls start on a level's floor until raised walls are available. Move the sheet to Ground or Gallery." | 1. From ML11b, any surface (§8) |
| Openings | Hosted on the picked Wall; sill and head relative to that Wall's base, never to the horizon | 1 |
| Regions at a negative height | Floor Regions need a top at or above their Level's datum, and overhead Regions an underside above it (today's codec). Below the datum both tools refuse: "Floors below Ground's floor belong to a level below. Add a level below, or raise the sheet." | 1 |
| Voids | Footprint drawn at the horizon on a slab; targets and span from §6.14 | 2 |
| Scene objects | Qualified physical support under the pointer: 3D raycast, or a Plan downward query from the cut over stage material. Over no support, placement refuses: "Nothing to stand on here. Hold Alt to place in the air at 2.40 m." Alt places at the horizon as free placement | 1 |

The horizon is never an invisible floor. Inside a stairwell or beyond a slab edge, nothing supports
an object unless the creator asks for the air.

### 6.4 Plan reading

- **Cut** = horizon + `min(1.2 m, B − horizon − 0.05 m)`, never below the horizon (E4 J12).
  - `B` is the lowest of the next datum above the horizon and the undersides of that next Level's
    storey slabs (flat floor carriers whose tops are at its datum). From Ground at 3.0 m under a
    0.25 m Gallery slab, the cut is 3.70 m, not 3.95 m inside the slab.
  - A cut that still passes through a carrier, such as a mezzanine, draws it as cut.
  - There is no cut slider, and Section remains the tool for any other height.
- **Depth** reaches down to the highest datum of any Level at or below the horizon. Below the lowest
  datum it reaches the horizon − 1.2 m, so a negative horizon reads a pit or sunken court on its
  own Level.

| Tier | Contents | Drawing | Picking |
| --- | --- | --- | --- |
| Cut | Anything whose world extent spans the cut, from any Level (a tall Ground Wall from the Gallery) | Paper `cut`; an owner badge on hover when not the working Level | Pickable |
| Beneath | Between depth and cut | Paper `projected` | Pickable by click when nothing in the cut tier is hit |
| Overhead | Flat carriers and lids between the cut and the next datum | Dashed outline | Never |
| Level below | The Level directly below, at its datum + 1.2 | Hairline trace | Never |
| Above | Beyond the next datum | Not drawn | – |

- **Marquee** selects only working-Level subjects in the cut and beneath tiers.
- **Topology snaps** (Junction, host Wall) are offered only for working-Level records whose base
  equals the horizon. Every other snap is a position with a dotted guide and never joins (E2b).
- Void outlines draw with the Paper opening convention: outline plus diagonals, quiet weight.
- Monochrome hierarchy only.

### 6.5 Level control, navigation and Camera

- **Control.** A `Level ▾` segment in `StageDraftingControl.svelte`, right of `[3D | Plan]`.
  - It shows the working Level, plus the height when nonzero (`Ground +2.40`), truncated at 14
    characters with the full label for accessibility.
  - At ≤820 px it shows `L2`. Coarse pointers keep 44 px targets.
  - It is shown in World whenever the capability gate is open.
  - Menu: Levels top-down with elevations; `Add level above`, `Add level below`; `Reveal interior`
    when offered.
- **Explicit navigation:** the Level menu, a Level label on the rail, PageUp/PageDown, Find, Card
  `Go to level`. It lands on the destination's floor (height 0).
  - **3D.** camera-core `lift { deltaMeters: destination horizon − current horizon, transition: true }`.
    ML6a adds `transition?` to `lift`, reusing the in-place transition of `face` and `set-view`, and
    reduced motion cuts.
    - If no part of the destination's compiled bounds would overlap the frustum after the lift,
      issue `fit` instead. The test is a new pure camera-core helper beside `projectWorld`: it
      projects box corners through the would-be pose.
    - An eye inside the box counts as in view. A corner behind the near plane counts as in view
      when the eye lies over the box footprint.
    - The test is a conservative frustum overlap, never a visibility claim.
  - **Plan.** Instant `lift` (keeps XZ and zoom), with the same fit rule on the footprint.
  - **Empty destination** (no bounds): lift only.
  - **Rapid navigation.** Each delta is measured from the previous destination horizon. A lift
    during a running transition retargets from the current evaluated pose to the running target
    lifted by the delta, so deltas sum exactly (E4 J10).
  - **PageDown from a raised horizon** returns to the working Level's own floor first (J11).
  - **Announcement:** a polite live region says `Level: Gallery, 4.00 m`.
- **Keyboard guards.** Stage keys go through `stageKeyAction` and keep its guards
  (`stageKeyFromTextEntry`, `stageKeyFromControl`).
  - ML6a extends the control guard to `[role="slider"]`, `[role="menu"]`, `[role="listbox"]`,
    `[role="dialog"]`, and panes that page natively (the Index list and Card bodies). There,
    PageUp and PageDown keep their native meaning.
  - Sheet arrow nudges apply only while the Sheet slider has focus, and the Stage's arrow-pan does
    not run then.
  - Level steps ignore `event.repeat` and IME composition: one press, one step.
  - Escape cancels an in-flight gesture before any other Escape handling (§6.7).
- **Surface navigation:** a surface tick, or `Work here` on a selected subject's Card. The horizon
  adopts the surface's owning Level and height. The camera does not move unless the surface would
  be out of view, in which case it fits (J14).
- **Reveal interior.** After explicit navigation in 3D, when any Level above overlaps the
  destination footprint, the Level menu and a transient chip offer `Reveal interior`. That is a
  geometric fact, never inferred visibility. It arms the existing Slice Level cut at the Plan cut
  height, and its `Put back` is unchanged. Nothing is hidden automatically (J13).
- **Plan/3D switching** keeps horizon and selection. Exact pose and FOV stay in camera-core.

### 6.6 Selection and existing-subject editing

- Any visible subject is selectable in 3D. In Plan, the cut and beneath tiers are selectable.
- Selecting never changes the working horizon and never moves the camera.
- An existing-subject edit captures the subject's own Level and base at pointer-down and acts on
  them, using subject-base readouts (C1). Example: an 8 m Ground atrium Wall edited from the Gallery
  stays Ground-owned (E4 J4).
- A Card for a subject on a non-working Level shows `On Ground` with `Work here`.
- Index rows and Find select. They change the working Level only through `Go to level` or `Work
  here`.

### 6.7 Gesture lifetime

- **Capture.**
  - A creation gesture captures `{ levelId, height, generation }` at pointer-down.
  - An existing-subject gesture captures the subject id and its Level and base.
- **During the gesture.**
  - Sheet drags, Level navigation, Level steps and selection changes are ignored, with a polite
    notice ("The sheet stays put until the current gesture ends").
  - Viewport navigation is allowed and retargets nothing.
- **Escape** cancels with no write.
- **Release** commits through F.4 with the captured context. A refusal writes nothing.
- **Undo and Redo** restore source and selection per existing rules. They never change the working
  horizon or the camera.

### 6.8 Index and Level Card

- **Index.** With two or more Levels, the project scope groups Spaces under Level headings, top-down.
  Crumbs read `Project › Gallery › East room`. A heading row selects the Level and opens its Card.
  With one Level the Index is unchanged.
- **Level Card.** `layoutSubjectOf` admits a Level. Its Card replaces the disabled base placeholder
  at `LayoutCardFields.svelte:616–621`.

| Field | Behaviour |
| --- | --- |
| Name | Text; empty refused; duplicates allowed |
| Elevation | World metres, 0.01 display; editing previews movement and carry (§6.10) |
| Height to level above | Next datum − this one; absent on the top Level |
| Contents | Counts of Spaces, Walls, Openings, Regions, voids |
| Actions | `Go to level`, `Add level above`, `Add level below`, `Delete level` |

### 6.9 Adding Levels

- **Add level above or below** is one Layout write and one Undo, then explicit navigation to the new
  Level.
  - Storey height H on the source Level is the largest compiled Room `ceilingElevation − datum`,
    else the largest Wall height, else the Wall default.
  - Datum ± H. If that meets a neighbour, use the midpoint, rounded to 0.01 m. Outside ±1000 m it is
    refused.
  - The name is the next unused `Level N`.
  - No slab is created.
- **Room → Add a floor above** (the main path to a storey) is one document operation and one Undo.
  - E is the Room's compiled `ceilingElevation`. The slab thickness `t` defaults to 0.25 m and is
    editable in the preview, where 0 means no slab.
  - The new datum is E + t. A Level within 1 mm is reused; otherwise one is inserted in order.
  - **Slab:** a floor Region on the new Level with elevation 0 and thickness `t`. Its footprint is
    the Room's outer envelope: the boundary Walls' outer faces and Junction corners from the
    compile. Lower Walls meet its underside. Their lid at E is straddled, so the slab underside
    claims the Room's `room-lid` and the lid Finish survives.
  - **Enclosure:** `cloneRoomEnclosure` with delta (0, 0) and a policy that omits Openings and
    Objects. Walls keep centerline kind, thickness and height. `duplicateRoomSurfaceLineage` carries
    Wall-side, floor and lid Finishes. The new Room's floor is its claim on the slab top.
  - **An overhead Region over the Room:** `Lift it onto the new storey` reassigns its `levelId`
    (floor-relative elevation unchanged). It is the default when its footprint lies inside the Room
    (`polygonContainsPolygon`). Otherwise `Leave it where it is` is the default.
  - Nothing stays linked. The new Room is selected and the operation ends with explicit navigation.

### 6.10 Moving architecture and carrying what depends on it

First delivery: a Level elevation edit. The planner, `planArchitecturalMovement`, is written for any
rigid architectural movement, so independent slab, Wall, ceiling and Structure moves reuse it
later.

**Preview.**

- The moved architecture and the carried content preview together, from one candidate.
- A `Carry what rests on it` toggle appears when at least one root qualifies. It is on by default,
  since leaving resting content behind buries or floats it.
- A disclosure line reads `Carries 12 · 3 stay · 1 needs attention`. Expanding it names each staying
  root with its reason, and each warning.
- Warnings draw an amber outline in the preview.

**First-delivery qualification contract** (project-model, from accepted geometry and the stage
before the edit):

- **Moving set.** Every stage surface whose `owner` moves rigidly, every Wall side whose Wall moves,
  and every void that moves. For a datum edit, that is the Level's Rooms, Regions, Walls and voids.
  A claimed lid piece is owned by its carrier, so a pendant in a Ground Room under a moving slab is
  carried (A1).
- **Contact per root.** A root has a contact plane and up to two footprints that bracket its true
  contact:
  - the **inner** footprint lies inside the true contact, so meeting a support with it proves
    contact;
  - the **outer** footprint contains the true contact, so missing a support with it proves no
    contact.

  Only an upright box's rectangle is exact, with inner equal to outer. Everything else is an
  approximation and is named as one.

  | Root | Contact plane | Inner (proves contact) | Outer (bounds contact) |
  | --- | --- | --- | --- |
  | Upright box | Analytic | Rotated rectangle | The same rectangle (exact) |
  | Upright cylinder | Analytic | Inscribed 32-gon | Circumscribed 32-gon |
  | Upright sphere | Analytic | The tangent point | The tangent point; a point within the boundary tolerance of a support edge is undecided |
  | Form | Analytic when geometry-core evaluates a planar base face | That face | That face; without one, local bounds and no inner footprint |
  | Upright model with verified `contactMinY` | Verified | None | Local bounds |
  | Non-upright root, plane, model without verified contact | Unknown | – | – |
  | Artwork | Wall-hosted, by the existing hanging predicate | – | – |
  | Ceiling fixture | Overhead, at its top plane | Canopy rectangle of an admitted fixture | The same; otherwise bounds |
  | Free Light, Experience View | Free | – | – |

- **Support classification.** Candidate supports are:
  - stage surfaces facing the right way within
    `FLOOR_SUPPORT_TOLERANCES.coplanarElevationMeters` of the contact plane;
  - roots whose top plane is within that tolerance, using their own outer top footprint.

  Each candidate is then classified against the root, with "positive area" meaning area above
  `LAYOUT_GEOMETRY_EPSILON²`:

  | Class | Test |
  | --- | --- |
  | **confirmed contact** | The inner footprint meets the candidate's material with positive area, or the tangent point lies inside it beyond the boundary tolerance |
  | **candidate overlap** | Only the outer footprint meets it with positive area, or the point is undecided |
  | **no contact** | Neither |

  Box overlap of bounds is a broad phase that only nominates candidates. It is never contact.
- **Eligibility.** The least fixpoint: a root is carried when all of these hold:
  - its contact plane is analytic or verified;
  - it has at least one confirmed or overlapping support;
  - every confirmed and overlapping support moves or is carried.

  Because the outer footprint contains the true contact, the true contact then lies entirely on
  moving things. A cluster is carried whole or not at all. A cycle never qualifies itself.
- **Stay reasons and copy.**

  | Reason | When | Copy |
  | --- | --- | --- |
  | `mixed-support` | A stationary support is in confirmed contact | "Also rests on Terrace, which stays" (warning: loses part of its support) |
  | `possible-stationary-support` | A stationary support is only a candidate overlap | "May also rest on Terrace, which stays" |
  | `rests-on-stationary` | Every support stays | "Rests on Floor, which stays" |
  | `rests-on-content-that-stays` | A supporting root stays | "Rests on Plinth, which stays" |
  | `group-member-stays` | Another cluster member stays | "Its group stays: Settee also rests on Terrace" |
  | `unknown-contact` | Unknown contact plane, listed when its bounds meet moving architecture | "Couldn't confirm what it rests on" |
  | `unresolved-support` | Supports depend on each other | "Its supports depend on each other" |
  | `not-resting` | No confirmed or overlapping support at its contact plane, listed when its base lies in the moving band and footprint | "Not resting on this level" |
  | `keeps-position` | Free roots | "Lights and Views keep their position" (count) |

- **Warnings** on staying content, never refusals:
  - `loses-part-of-support`, only for confirmed contact;
  - `intersects-moved-architecture`, when a moved carrier's new band and footprint meet a root's
    outer bounds;
  - `opening-no-longer-reaches`, when a moved void's span stops reaching a membrane it cut.
- **Refusals** come only from the Layout gate:
  - `level_order`: "Gallery must stay between Ground (0.00 m) and Upper (8.00 m)";
  - the range;
  - `region_overlap` over canonical material: "At 3.40 m, Deck on Gallery would overlap Ceiling
    on Ground".
- **Scene and F.4 validity** apply to every carried root as for any Scene write. A carried root that
  fails them refuses the whole candidate with that refusal. It is never silently dropped from the
  carry.
- **Commit** is one F.4 compound operation, layout-core `planSetLevelElevation` plus Scene
  translations, under one Undo whose label says whether content was carried.
- **Named limits.**
  - A model, or a Form without a base face, stays whenever its bounds reach a stationary support,
    even if its true base does not. It is disclosed as "may also rest", never guessed.
  - Contact inside a model's non-planar top is not detected.
  - There is no mesh contact analysis.
- **Connectors.** A future native stair or bridge has explicit endpoints on qualified surfaces
  (§12.6). A movement of one endpoint reports it broken or offers deliberate regeneration. It never
  stretches, recounts or moves the other end.

### 6.11 Deleting a Level

- **Empty:** deleted at once, one Undo.
- **Not empty:** a confirmation names the counts. "Delete Gallery and its 3 spaces, 14 walls, 1 slab
  and 1 void? 8 things resting on it stay where they are." The choices are `Delete level and
  contents` and `Cancel`. One Undo restores everything, including Finish assignments pruned by
  lineage.
- **Voids on other Levels** naming a deleted Region lose that target and are disclosed.
- **The working Level** may be deleted. The horizon re-homes (§6.2).
- **The last Level** cannot be deleted. The action is disabled with "A project keeps at least one
  level".

### 6.12 3D and grounds

- Every Level is visible and every visible subject is pickable.
- Interiors are read through `Reveal interior` and the existing Slice. There is no hide-levels mode.
- `StageMatGround`, `WorldEnvironment` and Visitor grounds sit at the lowest datum and do not
  depth-write over storeys.

### 6.13 Scene placement and Visitor

- New placement resolves the pointer to a qualified stage surface and records its Level through
  the support witness (C10). Ceiling fixtures mount on the nearest downward stage surface (C4).
- Visitor and Preview reach upper storeys through Camera Views. Visitor movement is View stepping
  and look-around, so no stairs are needed.

### 6.14 Voids (Phase 2)

- **Cut opening.** Build › `Cut opening` arms Ink Box on a flat carrier picked under the pointer,
  or on the horizon in Plan. The creator reviews and excludes proposed targets before accepting;
  `Create opening` stays disabled while no target is chosen. The tool discovers:
  - **Targets:** the picked carrier, plus every flat carrier of any Level below it whose footprint
    meets the void, down to the first floor surface beneath. These include lower ceilings and drop
    Regions.
  - **Span:** from 0.01 m above the highest target top down to the nearest obstruction: 0.01 m below
    a lid, or 0.01 m above a floor, so the obstruction is never cut. Obstructions include generated
    Room floors and lids. Each obstruction is listed, and lower membranes stay whole: "Stops at Hall
    ceiling · 2 lower membranes stay whole".
  - **Names** are Index labels (an authored name, else `Region n`, `<Room> floor|ceiling`, `Opening
    n`), the same in the proposal, the Card and the Card title; raw ids are never shown.
  - **One reading.** Discovery reads the full Layout, not the working-Level projection. The Card
    re-reads the same column with the opening's own span, so the membranes its own cut removed still
    count as obstructions, and the Card matches what the proposal disclosed. A proposal is accepted
    only against the revision it was discovered on.
- **Editing.** A selected void has a Card with name, size, rotation, floor-local span and its
  explicit target list, plus handles to move, resize and rotate.
  - Moving it off a target leaves the target listed as `No longer cuts Gallery slab`, and moving it
    back cuts again.
  - Targets are never added implicitly. When a moved void newly meets a flat carrier at a target's
    elevation, the preview offers `Also cut <name>`.
- **Deletion** restores every carrier exactly (E3).
- **Admission and refusals.**
  - Targets must be flat Regions in the first delivery: `void_target_sloped`, "Skylights through
    sloped roofs come later".
  - A void that consumes a whole carrier is refused: `void_consumes_region`, "That opening would
    remove all of Gallery slab".
  - Notches, bisection and overlap are admitted (E3).

### 6.15 Failure states

| Situation | Behaviour |
| --- | --- |
| Datum edit passes a neighbour | Inline error naming the bounding Levels; preview holds the last valid value; commit disabled |
| Datum edit creates a material overlap | Refusal naming both Regions and Levels |
| Wall tool with the horizon off a datum (Phase 1) | Ink refusal with the move-the-sheet sentence (§6.3) |
| Placement over no support | Refusal sentence with the Alt alternative |
| Level change during a gesture | Ignored, with a polite notice |
| Add a floor above: Room not bounded by Walls | "Add a floor above needs a room bounded by walls." |
| Add a floor above: target Level already has Walls along the outline | "Gallery already has walls along East room's outline." (per-Level topology gate) |
| Levels beyond ±1000 m | "Levels stay within ±1000 m." |
| Multi-Level project before ML8 | `multilevel_unavailable`: "This project has more than one level, which this version can't open yet." |
| Cross-level reference to a deleted Level | F.1 resolves `missing` with its reason |
| Void target sloped, or whole carrier consumed | §6.14 refusals |
| Region tool below the working Level's datum | Refusal with the add-a-level sentence (§6.3) |
| Gesture whose captured Level was removed | Nothing written; "Gallery no longer exists" |
| Working Level removed | Horizon re-homes at the same world height; announced (§6.2) |
| Removing a void would expose a carrier overlap | Refusal naming both carriers (§4.2) |

## 7. Capability gate and intermediate admission [P]

- project-model holds `ADMITTED_LAYOUT_CAPABILITIES = { multilevel: false }`. While it is false,
  `validateLayoutPayload` refuses `levels.length > 1` as `multilevel_unavailable`. It is a
  production constant, not a test seam.
- The one check covers Editor admission, Save and Load, image repair and visitor reads. Publish
  stays globally refused as `prepared-reader-required`.
- The codec and document gate admit multi-Level documents from ML1. Tests before ML8 call
  layout-core, project-model and editor modules below admission.
- **Single-level work ships as it lands.** The surface stage (ML4), the working horizon (ML6a),
  voids (ML10) and raised Walls (ML11b) need no gate on one-Level projects. Their multi-Level use
  opens with ML8.
- ML8 sets the constant to `true` once ML5, ML6b and ML7 have landed, with API Save and Load
  (zero-skip `test:api`), image repair, visitor read and editor admission tests. Every PR before ML8
  keeps G0 (with ML4's listed revisions) and proves that a two-Level Save is refused.

## 8. Implementation sequence [P]

**Rules for every PR.**

- At most one Layout format change per PR; fixture regeneration serializes with T2 (C7).
- G0 green.
- Split zero-headroom files before adding lines.
- `npm run test:arch`, scoped vitest groups run one at a time, and the API gates wherever shared
  codecs move.
- Acceptance uses assertions and deterministic counters. No PR has a wall-clock threshold.

**Decided before ML1, because persistence and every later PR depend on them:**

- Wall-owned Level with derived Junction Level;
- floor-local semantics for Wall, Region, Object and (later) void values;
- strict Level order;
- one Structure;
- document-scoped identity;
- surface refs unchanged.

**Free to evolve after ML1, each by an additive bump or no format change:**

- voids (14), Wall `baseOffset` (15), the SP3 floor relation (16);
- ML11a's band-gated topology, which is behaviour-identical while every base is 0;
- borrowed refs, elevation-dependent junctions and contour arcs (§12);
- the surface stage's internal representation.

| PR | Outcome | Size | Depends on | Review |
| --- | --- | --- | --- | --- |
| **ML0** Subject base | Occlusion, Plan and overhead correct on any datum; `subjectBaseY`; raised-datum witness | S | – | Independent |
| **ML1** Layout 13 and document gate | Levels persist; Wall-owned Level; gate; capability gate; G0 | M | ML0 | Frontier (codec) |
| **ML2** Level compile, merge, reuse | Per-Level sessions, merged geometry | M | ML1 | Frontier (compiler identity) |
| **ML3** Cross-level readers | References, finishes, Section dimensions, rest support, Plan world cut | M | ML2 | Frontier (F.1) |
| **ML4** Physical surface stage | Material, precedence, claims, carrier contact, `cover`, soffits, hosts; sloped surfaces on today's evaluators; extent invalidation and stage revision; consumers read rings; G5 over canonical material; render of claimed pieces | L | ML3 | Frontier (compiler, render) |
| **ML5** Level and movement planners | Level CRUD, Add a floor above with slab, `planArchitecturalMovement` with qualified carry | M | ML4 | Frontier (compound acceptance) |
| **ML6a** Working horizon | Session model, Sheet redesign, gesture capture, level-scoped candidates, camera `lift.transition` and in-view helper; single-level behaviour live | L | ML0, #461 | Independent product |
| **ML6b** Subject base across the Stage | Marks, handles, readouts and grounds use the subject's base | L | ML6a, ML3 | Independent |
| **ML7** Scene placement on physical surfaces, Visitor grounds | Placement over stage material; refusal in air; Visitor per Level | M | ML4, ML6a | Independent |
| **ML8** Level authoring and capability lift | Level control, rail ticks, navigation, Index, Level Card, Add a floor above, datum edit with carry, Reveal interior | L | ML5, ML6b, ML7 | Independent product |
| **ML9** Two-storey acceptance | Signed-in two-storey exhibition, both backends | S–M | ML8 | Independent product |
| **ML10** Voids | Format 14; Cut opening; targets and span; consumers | L | ML4 (UI: ML6a) | Frontier (geometry) |
| **ML11a** Base-aware planar participation | Band-gated planarity, base classes for Room discovery, `junction_mixed_base`, abutment; no format change; G0 exact | M | ML2 | Frontier (topology) |
| **ML11b** Walls on any surface | Format 15 `baseOffset`; Room floor from base; Openings from base; Ink Walls on any horizon | L | ML11a, ML6b | Frontier (junction bands) |
| **SP3** Space from a floor | Format 16; floor-backed Spaces on any Level (§9; [Layout reference](../../reference/layout.md#floor-backed-spaces)) | M–L | ML4, ML11b | Frontier (topology, surface stage) |
| **ML12** Grand Hall checkpoint and retirement | §11 specimen built natively; plan retired | M | ML9, ML10, ML11b, SP3 | Independent product |

**Landed:** ML0–ML11b. ML10 ships format-14 Voids, the `voids` identity family, stage subtraction,
§6.14 pre-commit target/obstruction review, the opening's slab gaps in Section, and the imported-GLB
stair witness in 3D (including the drawn Slice) and Visitor; its E3/E3b evidence is `packages/layout-core/tests/layout-voids.test.ts`. Curved void
contours remain deferred under the current format. ML11a and ML11b (format 15) have landed; SP3
(format 16) is in owner acceptance; ML12 remains unshipped.

**Parallel lanes.**

- **Core lane:** ML0 → ML1 → ML2 → ML3 → ML4 → ML5 → ML8 → ML9.
- **Stage lane:** ML6a (after ML0 and #461) → ML6b, then ML7.
- **Phase 2:** ML10 and SP3 start after ML4, in parallel with ML5–ML8. ML11a can start any time
  after ML2. ML11b starts after ML11a and ML6b.

### Per-PR scope, exit and falsifier

**ML0 · Subject base.**

- **Scope.**
  - Document the floor-local convention on spans, sections and Openings.
  - `floorDatumOf` and `subjectBaseY` in `geometry/`; Section's private `floorElevations` moves
    there.
  - Additive compiled `floorId` on Room, Junction and Region.
  - Plan candidate lifting and the retainer extent key use the subject base.
  - `overhead.ts` fallback becomes a refusal.
  - `raisedDatumLayout()` test fixture.
  - `support-occlusion.ts:238–242`, `wall-cutaway-seams.ts`, `layout-region-representation.ts:152`.
  - The subject-base ratchet.
- **Exit.**
  - X0-style differential at 0, 3.5 and −2.75 across occluders, Plan, route, Section, seams and
    overhead.
  - G0 byte-identical apart from `floorId`.
- **Falsifier.** A consumer right only when spans are world (none in X0).

**ML1 · Layout 13 and document gate.**

- **Scope.**
  - `wall/types.ts` and codec: `levels[]`, Wall/Region/Object `levelId`.
  - `level/` module: `levelIndexOf`, `projectLevel`, `spliceLevel`, `runLevelPlanner`,
    `validateLayoutDocument` (§4).
  - Identity signatures (§4.3).
  - `LAYOUT_WALL_FIRST_FORMAT_VERSION = 13` (or the next number). The starter has one Level `floor`.
  - project-model gate and capability gate.
  - Editor admission reads `levels[0]`.
  - API fixtures; `layout.md` corrections.
  - A one-off script lifts fixtures: `floor` → `levels: [floor]`, `levelId` on Walls, Regions and
    Objects, Object Y minus elevation. There is no reader for 12.
- **Exit.**
  - G0 over every fixture.
  - Refusal tests for 12 and 14 and for each §4.1 code.
  - R1, R2, R3, R6 and E1f landed.
  - Incremental equals full gate.
  - A two-Level Save refused in `test:api`; `check:api`.
- **Falsifier.** A planner that needs another Level's records (none).

**ML2 · Level compile, merge, reuse.**

- **Scope.** `geometry/level-compile.ts`; `floor.ts:32` replaced by `floorDatumOf` plus the working
  horizon; host sessions.
- **Exit.**
  - E8 as a heavy test with exact counters.
  - E1, E1d, E5 and E7 landed on merged geometry.
- **Falsifier.** A compiled family that cannot merge by concatenation (none).

**ML3 · Cross-level readers.**

- **Scope.**
  - `unit-resolution.ts` `level` subjects.
  - Finish target Level checks.
  - `restSupport` at or below.
  - Section dimensions by subject base.
  - `wall-section.ts` bottom faces.
  - `evaluateLayoutPlan` with world cut, depth bound and physical-presence tiers (§6.4).
- **Exit.**
  - E4-r1 references resolve, and go `missing` on delete.
  - Painting an upper Wall side works.
  - `planPlaceOnFloor` under a storey resolves.
  - Plan from the Gallery draws a tall Ground Wall as pickable `cut` and the Level-below trace as
    unpickable.

**ML4 · Physical surface stage.**

- **Scope.**
  - The stage (§5.2) in layout-core, with `CompiledRegion.material` and
    `CompiledLayoutGeometry.surfaces`.
  - Query polygons, Section `region-cut`/`regionBody`, Plan `region-section`, picking and Region
    relations iterate material rings within one source.
  - `overheadHostFacets` (C4) over downward surfaces; G5 over material.
  - Sloped surfaces evaluated through today's form evaluators (§5.2).
  - Claims, carrier contact, coincident membranes and `cover`.
  - Dependency-extent invalidation and the stage revision in `generationId`.
  - Render: claimed pieces carry their Room refs, soffit pieces, membranes cut by precedence, in
    Stage and Visitor. The datum-top depth bias is removed.
  - T2 C11: one ref per piece.
- **Exit.**
  - E2, E2b and E3b as landed tests, plus a coincident Flat Roof over a Room claiming its `room-lid`.
  - **Claims:**
    - a slab drawn as two Regions jointly claims one Room floor, and a Finish on it reads across the
      seam;
    - a partial slab and a datum inlay keep their own refs, with the membrane remainder still
      `room-floor`;
    - a platform resting on a slab hides the coincident faces;
    - abutting slabs of different thickness expose only the taller strip;
    - coincident lids across Levels keep the innermost Room's;
    - `cover` is `closed`, `perforated` and `open` on the three witnesses.
  - **Sloped regression:**
    - every existing sloped suite stays green unchanged (`layout-region-forms`,
      `layout-region-form-consumers`, `layout-region-vertical-fits`, `layout-region-wall-extrema`,
      `layout-section-representation`, the overhead query tests, and the editor
      `region-strip-mesh-reference` and Section adapter tests);
    - a differential over shed, centred-gable and off-centre-gable fixtures checks a lattice of
      points including eave, ridge (both sides) and footprint boundary. Overhead elevation, normal
      and witness order, Section rings and picks must be bit-identical to golden values recorded on
      `main` before ML4;
    - D8 ceiling-fixture placement on a gable still refuses.
  - **Invalidation:** the full-versus-incremental edit list (§5.2) passes with identical revisions.
  - The G0 revisions (§3.4) listed with before and after fixtures.
  - Counters: a single-Level Wall edit re-evaluates no stage surface on another Level; a Region
    edit re-evaluates only its dependency extent.
  - Live Stage check: a slab under three painted Rooms keeps three Finishes, and a mezzanine
    pendant mounts at the underside.
- **Falsifier.** Whole-document stage work on ordinary edits (§2.3).

**ML5 · Level and movement planners.**

- **Scope.**
  - `planCreateLevel`, `planSetLevel`, `planSetLevelElevation`, `planRemoveLevel`.
  - `planAddFloorAbove` with slab and envelope (§6.9), adding a copy policy to `cloneRoomEnclosure`.
  - project-model `planArchitecturalMovement` with the §6.10 contract and F.4 composition.
- **Exit.**
  - A1 as landed tests against compiled surfaces, including group atomicity, exact vs conservative
    footprints, cycles and warnings.
  - Compound preview equals commit; one Undo restores both units.
  - Add a floor above: slab underside claims the lower `room-lid`; lower Walls meet the slab;
    Finish lineage copied; Level reuse within 1 mm; each overhead default.

**ML6a · Working horizon.**

- **Scope.**
  - `stage-height-sheet.ts` becomes the horizon fact `{ levelId, height }` with signed range, Level
    and surface ticks, and detent ownership.
  - `stage-facade.ts` Plan cut derived (§6.4).
  - `region-ink-session.ts` creates at the horizon.
  - Wall Ink refuses off-datum.
  - Placement refuses empty air (Alt for free).
  - Gesture capture in the Stage gesture and acceptance authorities.
  - `accepted-read.ts`/`source-admission.ts` expose `layoutLevels` and the horizon.
  - Level-scoped candidate sets.
  - camera-core `lift.transition` and the in-view helper.
  - Host `navigateToLevel` and `navigateToSurface`.
- **Exit.**
  - E4 journeys as editor module tests, plus the §6.2–6.5 edge cases:
    - a negative horizon and its Plan depth;
    - merged ticks with distinct owners;
    - the cut clamped under a storey slab;
    - removing the working Level;
    - PageUp and PageDown inside the Index list and a Card field;
    - arrows on the focused slider.
  - Single-level browser walk: Terrace at the horizon, Plan cut follows the horizon by 1.2 m, a
    platform catches a placed object, empty air refuses.
  - Visual check at the approved widths.

**ML6b · Subject base across the Stage.**

- **Scope.** Migrate the #460 §8.2 instances and §2.5 readouts to `subjectBaseY`, and shrink the
  ratchet to view-fact owners.
- **Exit.**
  - On the raised-datum witness and on a constructed two-Level read, Wall height, Opening sill,
    Junction drag, measure, unfold sheet, Light height and Artwork height each stay within 1e-9 m
    through their gestures.
  - Live Stage visual check.

**ML7 · Scene placement and Visitor grounds.**

- **Scope.**
  - `draw-session.ts`, `placement-binding.ts`, `room-membership.ts`, `plan-scene-hit.ts` take the
    pointer-resolved stage surface.
  - Visitor grounds at the lowest datum.
- **Exit.**
  - Placement, rest, ceiling mount and Artwork hang choose the right surface on a two-Level read,
    including a mezzanine underside and a claimed slab piece.
  - An upper View renders in Preview.

**ML8 · Level authoring and capability lift.**

- **Scope.** §6.2 rail Level ticks and navigation, §6.5 control and keys, Find, announcement, §6.8
  Index and Card, §6.9 Add a floor above, §6.10 datum edit with carry, §6.11 delete,
  `Reveal interior`, and the capability constant.
- **Exit.**
  - The §6 states on the live Stage at 1440×900, 1024×768 with the Index open, and 820×1180 with
    coarse/touch emulation, with no wrapping or clipping.
  - Each journey: Add a floor above; navigation by every route, with lift, cut under reduced motion,
    fit and empty cases; scrubbing with no camera motion; a tall Ground Wall edited from the
    Gallery; a datum edit whose carry disclosure equals the planner's carry and stay sets; refusals.
  - Capability tests on every surface.
  - Comprehension check: five creator tasks, recorded.

**ML9 · Two-storey acceptance.**

- **Exit.** In both render backends at the approved widths:
  - Wall, claimed-floor and lid Finishes on both storeys;
  - a fixture under a slab and under a soffit;
  - Artwork at eye line on an upper Wall;
  - a datum edit with carry;
  - Views on both storeys;
  - Save and reopen.

  `test:arch`, `check:api`, zero-skip `test:api`.

**ML10 · Voids.**

- **Landed.** Format 14 `voids[]` and the `voids` identity family, the carrier-material subtraction
  and reveal provenance in the physical surface stage, `Cut opening` target and span discovery with
  pre-commit target/obstruction review, the opening Card, Plan symbology, and datum movement with the
  `opening-no-longer-reaches` warning. The E3/E3b evidence is
  `packages/layout-core/tests/layout-voids.test.ts`; format-14 admission, invalid geometry and the
  material round-trip are in the same suite. The live witness imported a dimensioned staircase GLB
  through the ordinary model-import route, cut the Upper slab, read the stair through the opening in
  3D (including the drawn Slice) and Visitor Preview, and read the slab gaps in the Section sheet; the
  fixture is
  `apps/editor/tests/fixtures/staircase.glb`, generated by `tools/fixtures/generate-stair-glb.mjs`.
- **Acceptance evidence (WebGPU, `three.js r187 webgpu`).** Seeded project, Upper Level at 3.20 m,
  screenshots in [evidence/ml10](./evidence/ml10/):
  - `01-proposal.jpg`: the Ink Box proposal reads "Targets: Region 2 · Stops at Ground room ceiling ·
    1 lower membrane stays whole", with all four contour edges drawn.
  - `02-created-card.jpg`: `Opening 2` Card matching the proposal; width edited 1.88 → 1.5, with Undo
    and Redo.
  - `03-reloaded-reselected.jpg`: after Save and reload, reselected by its outline; Delete then Undo
    restored it.
  - `04-editor-3d-level-cut.jpg`: Editor 3D Level cut at 4.00 m, both openings, the stair through the
    first and the ground floor intact under the second.
  - `05-visitor-through-opening.jpg`: Visitor Preview looking down through the opening onto the stair.
  - `06-section-drawn.jpg`: drawn Section showing the Upper slab gaps at both openings and the
    ground floor whole. The stair is absent **by design**, on both backends: Section is Layout's
    reading, Scene models are a declared loss (SL3 §B.9), and the opaque vellum occludes Scene
    content behind the cut (`section-reading.test.ts`, "occludes a farther Scene winner"). The
    earlier WebGL2 run's Section sheet omits it the same way; its 3D drawn Slice shows the stair.
  The earlier pre-review run (WebGL2, headless) covered the import, Save, Undo/Redo, refusal wording
  and `Create opening` enablement. WebGL2 stays a supported fallback; it was not requalified.
- **Scope.**
  - Format 14 `voids[]` and identity family `voids`.
  - Codec refusals.
  - The stage subtracts voids.
  - `Cut opening` with targets and span discovery (§6.14), including pre-commit target exclusion and
    obstruction disclosure.
  - Opening Card with size, rotation, span and target editing, plus move/resize/rotate handles.
  - Plan symbology.
  - Datum edits move voids and warn `opening-no-longer-reaches`.
- **Exit.**
  - Every rectangular E3 case as a landed test, through the real consumers: notch, bisection,
    overlap, exact restore, order, bridge preservation, cross-Level targets and locality. The E3
    curved-contour case (circle arc chords with one `arc` reveal identity) is **deferred**: format 14
    admits rectangles only, so it cannot land in ML10.
  - Live Stage: the imported staircase GLB placed through a void in 3D and Visitor, with the slab
    gaps in Section (Scene models are not in Section, SL3 §B.9);
    the opening was created on the Upper slab, edited, saved, reopened, undone and restored.
- **Falsifier.** A consumer still reading the uncut footprint.

**ML11a · Base-aware planar participation** (implementation prerequisite for ML11b, no format change).

- **Scope.** In the per-Level topology validator, planners and reconciliation:
  - A Wall's vertical band is `[base, base + height]`, floor-local. Until ML11b every base is 0.
  - **Junctions:** a Junction's incident Walls must share one base, compared on the exact stored
    value: `junction_mixed_base`.
  - **Band-gated planarity:** the pairwise checks (crossing, collinear overlap, an end inside
    another Wall's thickness) apply to two Walls only when their bands overlap by more than ε. Walls
    whose bands are disjoint or only touch may cross or coincide in plan with no Junction, such as a
    railing over a closet wall or a parapet stacked on a lower Wall.
  - **Abutment:** a different-base Wall end may stop flush on the face of a Wall whose band it
    overlaps. That is an explicit abutment (E1e), with no Junction. Entering the other Wall's
    thickness is refused as `wall_crossing`.
  - **Room discovery and reconciliation** run per **base class**, the planar subgraph of one Level's
    Walls with one base.
    - Another class never bounds, splits or holes a class's faces.
    - A Room's floor is its class's base.
    - Closure against another class's Wall is borrowed-boundary work (§12.1), not ML11.
  - Distinct bases within 1 mm on one Level are refused as `near_coincident_bases`, so classes never
    chain by tolerance.
  - **Locality:** an edit re-reconciles only its own class. The cross-class band test reads the
    Level's Wall index filtered by band.
- **Exit.**
  - G0 is exact: with every base 0 there is one class and every band overlaps, so validator and
    reconciliation outputs are byte-identical across the corpus apart from the projected schema
    version.
  - Constructed below-codec cases:
    - a railing crossing a closet wall with disjoint bands is admitted, and refused when the bands
      overlap;
    - stacked coincident Walls are admitted;
    - a ring of raised Walls inside a Room yields an independent raised Room and leaves the outer
      Room's face unchanged;
    - an edit in one class leaves the other class's reconciliation untouched, shown by counters.
- **Falsifier.** A co-base Room whose discovery needs another class's Walls. Borrowed boundaries
  (§12.1) would then become an ML11b prerequisite.
- **Implementation notes (ML11a).** The falsifier was not met: a raised ring inside a Room, and a
  raised partition across one, leave the co-base face unchanged. Rulings that refine the scope:
  - The band top is `base + height + max top rise`, not the eave. A gable apex that rises into a
    railing above the eave is a physical clash, and the eave band would admit it.
  - The cross-class rule is one predicate on the compiled solids: two different-base Walls with
    overlapping bands may touch, but their solids may not overlap by more than ε. It refuses
    crossing, collinear overlap, a T, an end inside the thickness and side-by-side
    interpenetration. It admits a square end flush on a face, a parallel Wall flush on a face and
    end-to-end contact. With no Junction a Wall compiles square ends, so an oblique square end on a
    face, or one on a concave face, overlaps at its corners and is refused. A different-base pair
    involving a closed Wall takes this rule too, not the closed-Wall contact codes.
  - The 1 mm rule carries a 1e-9 m rounding slack: `1.001 − 1` evaluates just under 1 mm.
  - Same-base Walls in different Junction components keep the landed component-scoped rule and may
    still cross. Only different-base pairs with overlapping bands are refused.
  - A Space bounded by two classes is `space_mixed_base`. Reconciliation refuses a mixed Room or a
    lineage component spanning classes as `unsupported_component`.
  - **The compiled solid** is the strip of quads between consecutive samples offset by
    ±thickness/2 along each sample's own normal, as the face builder emits it. A centerline-only
    test admits side-by-side interpenetration. A rectangle per segment differs at a curved Wall's
    sample joints: it leaves a wedge on the convex side through which a radial Wall reaches the
    centerline, and it overhangs both chord faces.
  - A carried (untouched) class returns exactly the single-class result: one `preserved` record per
    Room, in component order. It is taken only when the components claim every face and every Room
    of the class once, each Room's boundary is its face's, and no Room is Round or open. Any other
    lineage, including a duplicate or missing claim, takes the single-class pass and its refusal.
  - Planners, the document gate and the session are untouched: topology-changing edits reach the new
    stages through `validateWallFirstTopology` and `reconcileRooms`. The admitted format still
    refuses `baseOffset`, so base-aware chain noding and open-Space placement have no reachable case
    until ML11b. ML11b owns them with its first raised planner input.
- **ML11b obligations from ML11a.** These assumptions hold only while every base is fixed and 0:
  - A scoped (patch) topology pass skips `validateBaseClasses`, because no ML11a patch changes a
    base or Junction membership. Once `baseOffset` is editable, or a merge, split or rewire changes
    which Walls meet at a Junction, the scoped pass must re-run the class rules for the touched
    Junctions and Walls, or that edit must take the full pass.
  - The scoped cross-class stage checks only pairs with an affected Wall. The subject's Wall set
    must then include every Wall whose base, height or top changed, since those move its band, and
    not only Walls whose plan geometry changed.
  - The carry trusts record identity: a class whose Wall, Junction and Room records are the same
    objects is untouched. Records stay immutable. A planner that rebuilds unchanged records only
    loses locality.
  - Exact Wall height and thickness edits certify as scalar deltas and never run the topology
    gate, because before ML11a neither could change topology. Under several classes, height and top
    move a band and thickness moves a solid. Those edits must run the cross-class stage for the
    edited Wall, and the "height is independent of X/Z topology" premise retires.
  - The cross-class stage samples every Wall and builds a fresh plan index per call, even in a
    scoped pass, and filters affected pairs afterwards. That is inert on one-class Levels. With
    several classes, a scoped pass must read a maintained Level Wall index and sample only affected
    Walls and their candidates, to keep the affected-extent locality the scoped verdict promises.
  - The quad-strip predicate assumes a fold-free offset (convex quads), which the compiler enforces
    (`wall_offset_fold`). If raised Walls reach the topology gate before compile, the gate must
    refuse a fold first, or the predicate must handle non-convex quads.

**ML11b · Walls on any surface.**

- **Scope.**
  - Format 15 `baseOffset`.
  - Spans and sections from the base.
  - Room floor from the class base.
  - Opening sill from the Wall base.
  - Ink draws Walls at any horizon. Default height is the unique incident height, else
    `min(Wall default, next datum − horizon)`.
  - The subject-base reader includes the offset.
- **Exit.**
  - A mezzanine railing and a closet under it validate on one Level without joining.
  - A balcony partition stands on a slab.
  - E1b's band solver case is landed for a different-base pair meeting by abutment.
  - G0 at offset 0.
- **Evidence.** [ML11b evidence](./evidence/ml11b/README.md).

**SP3** is reconciled in §9; its landed contract is in
[Layout reference · Floor-backed Spaces](../../reference/layout.md#floor-backed-spaces). SP3
conforms to the shared contracts ML11b landed: `CompiledRoom.baseOffset` is a Space's floor height
above its datum (omitted at zero), and `compileRoom` keeps ML11b's one rule, `floorElevation = datum
+ (baseOffset ?? 0)`, with a floor-backed Space passing its Region's elevation as `baseOffset`.
Topology entry points (the base-class wrapper, open-Space placement per class) receive walled
Spaces only, through the floor-backed partition every planner reconciles through;
`roomBoundaryPolygon` stays the one outline reader; and raised Rooms and floor-backed Spaces are
picked in Plan through the same `plan-pick-provider` tier rule. Raised Walls on a floor-backed
Space's floor birth an ordinary raised Room by reconciliation
(`packages/layout-core/tests/sp3-floor-spaces-raised-walls.test.ts`).

**ML12 · Grand Hall checkpoint.**

- **Scope.**
  - The §11 specimen built natively in the editor and saved.
  - Delete the `LayoutDocumentWallFirst` alias and this plan file; update the T1 README.
- **Exit.** Every §11 category 1–2 row works natively. Category 3 rows are recorded as their follow-up
  plans. An imported stair is witnessed through the drawn Slice in 3D, not on the Section sheet,
  which is Layout-only until a Scene section unit exists (SL3 §B.9).
- **Carried obligation.** When the Height Sheet's cut plane exactly equals a raised Wall's base,
  the cutaway currently leaves that Wall's cap group open (edges without a filled cap). ML12
  integration acceptance must resolve this or record an explicit product acceptance; ML11b records
  the observed diagnostic without claiming it fixed. Geometry, topology, Save and reload are
  unaffected.
- **Carried from SP3 (owner closeout, 2026-12-06).** ML12's integrated acceptance on the live
  Stage owns these three obligations:
  - **Remaining W16 creator interactions.** SP3 recorded live on WebGPU: Terrace, Duplicate,
    Remove space, Make a space, Erase in Plan and 3D, the 3D floor pick, Undo and Redo, a raised
    pavilion on a +0.30 m terrace, and visitor Preview (`evidence/sp3/`). Still to exercise in the
    Grand Hall journey: rename a Space, place an object on it, resize its floor, cut an opening,
    save and reopen, name a gallery walkway beside two walled Rooms on one slab, and the one-step
    WebGL2 smoke.
  - **Overlapping label placement.** A floor-backed Space's Plan label reads its owned area, as its
    Card does. Its placement is unchanged: it sits at the widest scan-span midpoint of the full
    floor, so it can land over a walled Room nested on that floor. ML12 resolves this or records a
    product acceptance.
  - **SP1 empty Card after creating an open Space.** `space-create-session.ts` selects a new open
    Space by reference only, without its `room-floor` representation, so the Card is empty until
    you select the Space again. SP3 fixed the same defect for floor-backed Spaces
    (`floor-space-card-actions.ts` `selectCreatedSpace`).

## 9. SP3 and R [P]

**SP3 · Space from a floor**, reconciled with physical slab authority:

- A floor-backed Space follows one floor carrier explicitly. Its outline is the carrier's authored
  footprint, and I1 is relaxed to "or follows a floor Region". This explicit relation is for
  **outline only**.
- Finish, support and overhead for every Space, walled or floor-backed, come from the stage's
  claims (§5.2). One slab can therefore serve several walled Rooms and floor-backed Spaces with
  distinct finishes. The Room-to-one-Region relation is never the only relation.
- The Space's floor surface is its claim on the carrier top, publishing `room-floor`. Its outline is
  the carrier's footprint, so the containment rule always holds. Its area reads material, so a void
  reduces it. Its outline stays the authored footprint, so I4 holds.
- Floor-backed Spaces are born `open-to-sky`, so their `cover` is `open`. Their overhead host
  resolves physically to the nearest downward surface: a gallery soffit, a roof, or an upper slab.
- Galleries, balconies, mezzanines and terraces work on any Level. A double-height Space with a
  gallery inside its footprint is admitted.
- Integration rules:
  - the relation stores `regionId` only, and the gate refuses a cross-Level relation;
  - SP3 adds no document pass outside the gate and the stage;
  - it takes the next Layout number in the C7 order;
  - its acceptance includes a two-Level case below admission once ML2 lands.
- Same-elevation terrace overlap, raised-floor support and floor-removal semantics stay SP3's own
  decisions. Multilevel adds no constraint. They are settled in the
  [Layout reference](../../reference/layout.md#floor-backed-spaces).

**R · Unroll the room.** It lands whenever ready, with no format change. The strip's vertical origin
is each Wall's subject base (C1). It refuses wall-less Spaces with words.

## 10. T2

The T2 [production foundation][t2-ml] carries C1–C11 and the merge order. Changes from the earlier
reconciliation:

- C1 is the subject **base** through one reader. ML11b's `baseOffset` changes only that reader.
- C3 separates support filtering (Level scope) from support authority (the pointer-resolved
  surface).
- C4 hosts come from the surface stage (ML4).
- C4 keeps sloped hosts on today's evaluators.
- C5 adds the stage's `cover` fact (`closed`, `perforated`, `open`) for P5.
- C6 keeps refs unchanged. Claims follow §5.2: a Room ref when carriers jointly contain the outline,
  otherwise the carrier's own ref.
- C7 lists Layout 13, 14 and 15.
- C10 adopts horizon capture and subject-owned edits.
- New **C11**: one ref per piece; a claimed ref spans pieces of several carriers with continuous
  phase.
- New **C12**: retained consumers key on `generationId`, which includes the stage revision.

T2 slices still prove compatibility on the raised-datum witness and never wait for the capability
gate.

## 11. The Grand Hall: compatibility assessment

A monumental hall:

- ground at 0, an enclosure about 8 m high, a gallery at about 4 m on a thick slab with a central
  opening;
- a mezzanine at 2.4 without a named Level;
- a grand staircase from ground to gallery, an intermediate landing or bridge;
- an offset upper exhibition room and a curved balcony boundary;
- different finishes across Rooms sharing slabs;
- furniture and sculpture on slabs, Artwork on tall Walls, fixtures under slabs.

**Evidence status.** The categories separate what production already does, what is specified with
compiler-backed evidence, and what is only shown to be additive.

| Category | Meaning |
| --- | --- |
| 1 · production today | Works on `main` now |
| 2 · Phase 1, specified | Mechanism specified here and witnessed by compiler-backed simulation (§2.2). It becomes production-qualified only at the named PR's exit |
| 3a · Phase 2, specified | Specified here with experiment evidence. ML11b depends on the ML11a prerequisite |
| 3b · additive feasibility shown, not specified | An experiment shows the existing planners or solvers accept it without changing a fundamental assumption. Persisted encoding and UX are not designed |
| 3c · future capability, not qualified | A seam is kept (§12), but there is no experiment and no production qualification |
| 4 · outside the ceiling | Needs a new Wall or floor kind or a 3D kernel |

| Capability | Category | How |
| --- | --- | --- |
| Ground floor, 8 m enclosure, curved Walls | 1 | Wall height, curved centerlines |
| Artwork on tall Walls at eye line | 1, with C1 in T2 P9 | Wall sides; the eye line from the host Wall's base |
| Mezzanine slab at 2.4 without a Level | 1 for the slab; 2 for its underside host (ML4, E2b) | Terrace at the horizon |
| Landing or bridge across the atrium | 1 for the floor Region; 3a for protection by explicit void targets (ML10, E3 bridge) | – |
| Curved balcony boundary | 1 as a sampled Region polygon; 3c for contour arcs (§12.3) | – |
| Gallery at 4 m with its own walled rooms | 2 (ML1–ML8) | A Gallery Level, Add a floor above, or Walls on the Gallery |
| Thick gallery slab with exposed edge and underside | 2 (ML4, E2) | Region thickness; stage claims; exposed edges |
| Distinct finishes across Rooms sharing one slab | 2 (ML4, E2) | Semantic claims; refs unchanged |
| Furniture and sculpture on slabs; fixtures under slabs | 2 (ML4, ML7, A1, E2b) | Stage supports and overhead hosts |
| Offset upper exhibition room | 2 (E1d) | An Upper Level with its own footprint |
| Central opening through the slab and the ceiling below | 3a (ML10, E3, simulated kernel) | Voids |
| Grand staircase through the opening | 3a for an imported or T5 stair placed through a void (ML10 exit); 3c for a native stair (§12.6) | – |
| Railings on balconies and mezzanines; rooms on the mezzanine | 3a (ML11a and ML11b; SP3) | Base-aware topology, Walls on any surface, floor-backed Spaces |
| Gallery partitions against the tall enclosure | 3b (E1a proxies; §12.1) | Borrowed boundaries. Persisted refs and reconciliation are not designed |
| A roof spanning wings at different elevations | 1 for one Region on one Level; 3c for a cross-Level fit as a document operation | – |
| A second, independently placed building | 3c (§12.7) | `structures[]` with a transform |
| Category 4 | None in the specimen | Outside the ceiling: leaning room-bounding Walls, helical room-bounding floors, non-vertical voids (§1.5) |

**Claim.** The evidence shows no row needs a change to a fundamental assumption. That is a
feasibility claim, not a production one:

- category 2 and 3a rows are qualified only when their PRs pass their exits;
- 3b and 3c rows are not qualified at all;
- a §2.3 falsifier could still move a row.

Rendering a static mesh of the hall proves nothing, and no row relies on one. Every row is native,
editable records, refs and compiled surfaces, read by the same consumers.

## 12. Deferred extensions and the seams that keep them additive

### 12.1 Borrowed boundaries (cross-datum abutment)

**Witness.** E1a: proxies plus the unchanged planner close upper Spaces against a tall Wall, and the
junction solver trims the abutting partition.

**What the extension adds**, each observed in E1a or E1e:

- Persisted borrowed refs `{ wallId, direction, span: [from, to] }`.
- I5 exemption: a face bounded only by borrowed edges, the atrium, is not a Space.
- I6 per-Level side sharing.
- Dependent reconciliation: a change to a borrowed Wall re-reconciles the borrowing Levels in the
  same document operation.
- The abutment check, reported broken, carried by `planArchitecturalMovement`, or refused by the
  gate.

**Seam kept:** Wall-owned Levels, the document operation path (§4.4), and Level-scoped candidate
sets.

### 12.2 Elevation-dependent junctions

**Witness.** E1b: per-band leg presence already exists.

**What the extension adds:** legs whose bands come from their base. `junction_spans_levels` and
`junction_mixed_base` are lifted for qualified pairs.

**Seam kept:** Junctions are not Level-owned.

### 12.3 Contour arcs on Regions and voids

A `contour` kind with persistent segment ids beside `polygon` and `rectangle`. The kernel samples
arcs and keeps one logical id per arc (E3 curved).

### 12.4 Paintable reveals, edges and soffits

New `LayoutSurfaceRef` kinds keyed by `(regionId, voidId, edge)` and by the soffit's Room. The
compiled provenance already carries the keys.

### 12.5 Partial-depth voids

A void with an explicit depth cuts a carrier into strata of the same 2D material. This is
admissible later, and not implied by the through-cut rule.

### 12.6 Native connectors (stairs, ramps, bridges)

- Endpoints reference qualified **uncut** carrier surfaces (`{ regionId, face: 'top' }` and a plan
  station). They emit voids against uncut carriers, so there is no cycle with the material they cut.
- They have their own revision semantics: broken or deliberately regenerated, never stretched.
- T5 may supply stair geometry and components. T1 owns openings, surfaces and connection semantics.

### 12.7 Several Structures

- `structures[]` with a translation and yaw transform, each with its own Levels and Junctions
  ([R]).
- Connections between Structures are declared, checked and reported broken.
- Seam kept: `structureInstancePath` and normalized tables.

## 13. Effort and risk

Calibration: V was 10 PRs in 11 days, C 4 PRs in 4 days, SL3 a plan and 3 PRs in 2 days.

| Part | PRs | Active implementation | Uncertainty | Integration risk | Estimate (working days) |
| --- | --- | --- | --- | --- | --- |
| ML0–ML3 | 4 | Codec cutover and fixture lift, merge, readers: measured in round 1 | Fixture breadth (≈75 literal files) | Serialization with T2 Scene bumps | 12–19 |
| ML4 | 1 | Stage and consumer seam: E2/E3 measured; claims, invalidation and the sloped differential specified | Render of claimed pieces in both backends; extent correctness | Shares `overheadHostFacets` with P8; C11 with P1–P4 | 7–10 |
| ML5 | 1 | Planners and carry: A1 measured | Form base polygons for exact contact | F.4 compound | 4–6 |
| ML6a–ML7 | 3 | Horizon, subject base, placement: seams located | Hidden subject-datum readers; host files shared with #461 | Stage visual approval | 12–20, parallel to the core lane |
| ML8–ML9 | 2 | UX resolved in §6 | Comprehension of horizon ownership | Signed-in journey | 7–11 |
| ML10, ML11a, ML11b, SP3, ML12 | 5 | Voids measured (E3); bands measured (E1b); base classes specified | Base-class reconciliation cases; SP3's own decisions | Grand Hall assembly with T5 assets | 21–32, partly parallel |
| **Total** | **16** | | | | **≈ 63–98 agent-days.** Phase 1 critical path ≈ 30–45 days (6–9 weeks); Phase 2 adds ≈ 3–5 weeks. About 9–14 weeks of calendar alongside T2 |

**Risks.**

- ML4 is the largest new mechanism. It is pure and measured, and it is retained by dependency
  extent. Its falsifiers are the counters, the full-versus-incremental differential and the sloped
  differential.
- ML11b depends on ML11a's base classes. If a co-base Room needs another class's Walls, borrowed
  boundaries move forward (§12.1).
- The Sheet change revises landed single-level behaviour in ML6a (horizon at the floor by default;
  Terrace at the horizon). This is intended, and the PR lists it.

**Blockers.** None material.

## 14. Final acceptance

The programme is accepted when, on the merged build:

- G0 is green over the single-level corpus with ML4's listed revisions;
- X0, E1–E8, R1–R3, R6, E1a–f (except the proxy witness, which stays §12.1 evidence), E2, E2b, E3,
  E3b, A1 (in the corrected confirmed and candidate form) and the E4 journeys are permanent tests;
- the ML4 claim cases, sloped differential and full-versus-incremental differential and the ML11a
  base-class cases are permanent tests;
- ML9's two-storey journey and ML12's Grand Hall pass in both backends at the approved widths;
- the subject-base allowlist contains only view-fact owners;
- `test:arch`, `check:api` and zero-skip DB-backed `test:api` pass.
