# T1 R — Unroll the room (`layout.room-unroll`)

**Status:** implemented on branch `t1-r-room-unroll` (on `main`); the desktop WebGPU browser pass
is recorded below. `locality-budgets` passes: `StageCanvas.svelte` 697 → 711 is the authorized
raise, its reason is recorded in `tools/metrics/budgets.json`, and the other reductions stand. It is
the last remaining T1 completeness slice that can land alone;
`SP3` (`Space from a floor`) and `ML11b`/`ML12` continue in their own PRs. This file records the
plan and the evidence; the programme folders retire the R *future-work* entries in the same change.

Authority, inherited and not re-derived:

- [README](./README.md) §Face and Unroll the room and §Spaces.
- [implementation-prs.md](./implementation-prs.md) Lane D row **R** and its acceptance; decision
  Q5 and the r3 ruling ("Unroll the room starts at the selected Wall and reads clockwise from
  inside").
- [sp-plan-open-spaces.md](./sp-plan-open-spaces.md) §16: "Strip order is composer order starting at
  the selected Wall; virtual edges are the labelled gaps."
- [multilevel-foundation.md](./multilevel-foundation.md) §9: "It lands whenever ready, with no
  format change. The strip's vertical origin is each Wall's subject base (C1). It refuses
  wall-less Spaces with words."
- [creator-journeys.md](./creator-journeys.md) J6 step 4.
- Design: [design system](../../design-system.md) (temporary reading, Put back, Escape ladder,
  vellum sheet, Paper ink, gold selection). Domain: [layout.md](../../reference/layout.md).
  Camera: [camera.md](../../reference/camera.md) (one authority).

Precedents reused, not re-implemented: the Wall development map
(`packages/layout-core/src/wall/development.ts`), the Wall unfold session and pick
(`lib/layout/wall-unfold.ts`, `lib/layout/wall-unfold-pick.ts`,
`lib/authoring/layout/wall-unfold-store.svelte.ts`), the Stage sheet
(`StageWallDevelopment.svelte`), A6 Face (`wall-face-store.ts`) and the explicit `fit` viewing intent.

Labels: **Verified** (read in the code at this head), **Approved** (required by the documents
above), **Decided** (this plan's engineering choice), **Assumption** (reasoned, with how it is
validated).

## Goal and acceptance

**Approved.**

- A rectangular Room, an L-shaped Room, a Room with a curved Wall and an open Space each unroll to
  **one strip**.
- Virtual edges are **labelled gaps**.
- A shared Wall shows its **Room-side face**.
- Openings on the strip are the **as-built Openings**.
- The strip starts at the selected Wall, or at the first Wall of the boundary when the Room is
  selected.
- Session reading: never serialized, never in history, never in Preview, a snapshot or a release;
  Undo never changes it. **No format change.** One Camera authority. No second geometry authority.

**Decided here.** The strip also carries, because the journey is otherwise incomplete:

- a canonical **pick**: a press on a panel selects that Wall, and a press on an Opening void selects
  that Opening with its Wall;
- no camera intent of its own: entering and putting back leave the standpoint exactly where it
  is, and framing stays explicit — Face squares up to the selected developed panel while the
  strip is open, and manual navigation reaches it; the reading contributes no bounds to Fit;
- **Escape**, subject removal, a replaced document, a refused rebuild and a build that is no
  longer a strip end the reading;
- the reading survives a valid accepted edit by rebuilding from the accepted revision.

## Verified current behaviour

1. `prepareWallDevelopment({samples, closed, anchorStation, cutStation})` develops one Wall's
   centreline isometrically; at `u = 1` station `s` sits `s − anchorStation` along a straight line
   from the anchor point, in the anchor's own left-normal frame. `buildDevelopedWallMesh` returns
   vertices tagged `(station, lateral, height)` and triangles tagged `spanIndex` /
   `startKnotId` / `endKnotId`, with Opening voids cut as holes. `wall-unfold-pick.ts` already maps
   those vertices to world points and picks them barycentrically.
2. `composeSpaceBoundary(document, room)` returns the one mixed boundary in cycle order: `wall`
   edges in persisted boundary order (with `direction`) and `virtual` edges filling each gap, the
   gap after the last Wall reference wrapping to the first. It fails whole, with a code, when the
   boundary does not compose. `CompiledRoom.openSides` is the same information without the
   interleaving, so the strip reads the composer, never a second derivation.
3. Room boundaries run counter-clockwise with the interior on the left, so a forward reference
   faces the Room on the development's `+lateral` side (`wallUnfoldInsideSide`). A reverse
   reference faces it on `−lateral`. Reversing the compiled samples (point order, `distance →
   L − distance`, `tangent → −tangent`, `normal → −normal`) makes **every** traversal
   interior-on-the-left, which is what lets one strip use one lateral sign. Every other
   station-dependent value is mirrored with them: the Wall's `topProfile` (`distance → L −
   distance`, reversed) and each Opening's `profileShape.topBoundary` (`u → width − u`,
   reversed), so an asymmetric slope keeps its high end and an off-centre arch keeps its jamb.
4. `CompiledPhysicalWall` carries `height`, `topProfile`, `thickness`, `samples`, `openings`
   (`offset`, `width`, `sillHeight`, `height`, `kind`, `profileShape`) and
   `startJunctionId`/`endJunctionId`; a self-connected Wall is a closed Wall.
5. `wallBaseY({geometry, datumMeters}, wallId)` is the subject base every Wall-owned reading uses
   (ML6b). It is the strip's vertical origin per panel (multilevel §9).
6. `wallUnfoldShouldReturn({entryAdjusted, settled, current})` restores only when entry adjusted the
   view and the creator has not navigated since; the `fit` intent takes `{bounds, rect}` and the
   `set-view` intent restores a captured pose. That is the **Wall** sheet's rule; the Room reading
   adds no port and calls neither intent.
7. The Stage hides a Wall's canonical body by `hiddenWallIds` while its development is shown, and the
   `layout-readings` host owns the Wall's camera port and the Escape input list. The Room session is
   a strip and nothing else.
8. The Card's `•••` lists **Unroll the room** as a disabled placeholder for both the Wall and the Room
   (`EditorCard.svelte` `FUNCTIONS`). The Wall's own Unroll lives in the Card foot
   (`LayoutWallUnfold.svelte`).
9. `tools/metrics/budgets.json` allows files over 600 lines only with a recorded reason; new files
   stay under it.

## Decisions

### D1. Ownership

**Decided.** The strip is an **editor reading**, exactly like the Wall's:

| Concern | Owner |
| --- | --- |
| Wall geometry, development map, Opening voids | `@portfolio/layout-core` (unchanged) |
| Boundary composition and order | `@portfolio/layout-core/room` `composeSpaceBoundary` (unchanged) |
| Strip composition, frame, mesh mapping, pick | **new** `apps/editor/src/lib/layout/room-unroll.ts` |
| The one live session | **new** `apps/editor/src/lib/authoring/layout/room-unroll-store.svelte.ts` |
| The drawn strip | **new** `StageRoomUnroll.svelte` |
| Camera pose | none: the reading makes no intent and contributes no bounds to Fit; framing is the explicit Face action (the selected developed panel while the strip is open) or manual navigation, and nothing is stored in Layout |

No layout-core change, no codec change, no format bump. The strip is never authored data.

### D2. Strip model

**Decided.** One strip is a list of panels in composer order:

- a **wall panel** carries the traversal-oriented compiled Wall, its development (open development,
  anchor 0, no display cut), the developed mesh with its Opening voids, `stripStart`/`stripEnd`,
  its subject base and its peak height;
- a **gap panel** carries a virtual edge's two Junction points, its length and the same strip range;
  it draws no body, only a dashed frame and a label.

`stripStart` accumulates panel lengths. The strip frame is the **first panel's** first traversal
point and traversal tangent, with `lateral` its left normal, so the strip is one straight vertical
band that begins exactly where the first Wall begins and reads left to right along it. A closed Wall
(a rotunda) is one wall panel developed seam to seam; its lateral sign follows the same rule.

**Decided.** The lateral sign is always **Room side positive**. Every panel is traversal-oriented
before development, so the sheet's `+lateral` face is the Room-side face for the whole strip and one
sign names the inside for the pick, the label and the thickness offset.

**Decided.** A gap's label is its length to two decimals with the unit (`X.XX m open`). Gaps
carry no height, no thickness and no Opening, so they stay handles of the Space.

### D3. Order, cut and face

**Decided.** Order is composer order rotated to start at the selected Wall. A Wall panel starts at
its traversal start; a closed Wall panel starts at its canonical seam. The strip closes with the
last panel, so the first and last panel edges are adjacent in the cycle and the strip's two ends are
the same boundary point.

**Approved.** Reading clockwise from inside is the consequence of the composer's interior-on-the-left
traversal: the strip reads left to right with the Room side showing, and its order around the
boundary is the order the creator walks the inside of their own Room. No display cut moves a
Junction or a station; there is no seam on the strip to cut, because every panel is open.

### D4. Representation

**Decided.** The strip draws where the Room is, in the one Stage Canvas, in the Wall sheet's
language, reusing the same materials and marks:

- one vellum body per wall panel, unlit and double-sided, from that panel's developed mesh;
- the contour from the mesh's own displayed boundary, so Opening jambs, sills and heads are the
  as-built ones and never a second drawing;
- a quiet elevation grid and a station ruler in metres at the strip scale;
- the as-built centreline of each panel drawn as a subdued dashed reference, at each panel's base;
- a dashed frame and a mono length label for each gap;
- the strip's selected panel in the shell's selection gold, on its sheet tint and its contour.

No new panel, dock slot or second viewport. The strip is `3d` only; in Plan the reading persists but
draws nothing, as the Wall sheet does.

### D5. Picking and editing

**Decided.** A press casts the existing pointer ray through the accepted Camera evaluation into the
strip's own triangles. The nearest positive hit interpolates `(station, lateral, height)` from the
panel's own vertices, maps the station back to the canonical Wall (identity for a forward panel,
`L − station` for a reverse panel) and reports the Opening whose band contains it.

An Opening's void carries no triangles, so the ray is also intersected with each panel's own sheet
plane (`lateral = 0`), converted to `(station = along − stripStart, height = y − baseY)`, and asked
of `developmentOpeningIdentity` — the same displayed-profile authority the mesh cut the void from.
An Opening is selected only when that point is inside its displayed band; a point above an arch,
below a sill or beside a jamb is solid Wall. There is no width-derived centre-proximity
approximation, and the canonical Opening id comes from the band, not from a second guess.

Selection goes through the route's ordinary selection, so selecting in the strip selects the Wall
or Opening everywhere else. No adapter gesture starts from the strip: it is a reading, not an
editing surface. The press only exists while the strip **draws**: in Plan the reading persists but
`pressRoomUnroll` returns `false`, so an invisible band can never intercept a Plan press.

### D6. Camera

**Decided.** Entry makes **no camera intent**: the reading never fits, captures or restores a
standpoint, so entering and **Put back** leave the Camera exactly where the creator put it. While
the strip is open, A6 **Face this wall** squares up to the selected Wall's **developed panel** — its
displayed bounds, read from the Room side — through the same `face` intent and the same Put back as
any Wall; otherwise it frames the canonical Wall or sheet. The frame is the panel body's axis-aligned extent,
the same conservative footprint convention a Wall uses, so a long curved band frames its whole chord
box. **Fit** takes no bounds from the reading, so Fit itself does not frame the strip; manual
navigation reaches it too. No new intent, no second pose authority, no stored pose in Layout, and
nothing to restore, because the reading changed nothing.

### D7. Lifecycle

**Decided.** One reading. Entering either Unroll ends the other. It ends on Put back, Escape, the
Room disappearing, or a replaced document, and it survives a 2D/3D switch. An accepted edit rebuilds
the strip from the new revision and keeps the session. When the reading becomes invalid — its Room
gone, the document replaced, the boundary no longer composing, the layout unreadable, or the rebuilt
subject no longer a strip — the session **ends** through the same `exit()` path: the last accepted
strip is never left pickable after a revision invalidated its starting Wall or boundary. It is never
serialized, never in history, never dirty, never in Preview, a snapshot or a release, and Undo never
changes it.

### D8. Compatibility with unmerged work

**Decided.**

- **ML11a (base-class reader).** Every panel reads its vertical origin through the landed
  base-class reader the Wall sheet uses; the strip stores no base class or offset of its own, so a
  reader change moves both together.
- **ML11b (raised Walls).** Every panel reads its own subject base through the same `wallBaseY`
  reader the Wall sheet uses. A raised Wall's panel simply starts higher; no field and no assumption
  about `baseOffset` is added, so the reader can change under it.
- **SP3 (floor-backed Spaces).** A Space with no Wall cannot compose a boundary. It refuses with
  *"This Space has no Walls to unroll."* rather than inventing a strip, and the refusal is the same
  code path SP3 will keep.
- Virtual edges are read from the composed boundary, so an SP1/SP2 Space unrolls with its gaps today
  without depending on SP3.

## Tests

Deterministic, in the fast lane unless noted.

**Strip** (`apps/editor/tests/lib/layout/room-unroll.test.ts`):

1. A rectangular Room yields four wall panels in cycle order, total length = perimeter, contiguous
   strips, with the first panel starting at the selected Wall and the rotation keeping the cycle.
2. An L-shaped Room (six Walls) keeps the cycle's order and has one developed run per Wall.
3. A circular Room develops its one closed Wall seam to seam as a single panel whose developed length
   equals the compiled length.
4. The Room is on `+lateral` for every panel of a forward and of a reversed cycle, and for a reversed
   Wall reference: the traversal left normal lands inside the compiled Space polygon. A reversed
   panel's pick maps the sheet station back to the authored station. (This is the mechanism a shared
   Wall uses; the two-Room fixture is not needed to prove it.)
5. An open Space (one erased Wall) inserts exactly one gap panel at the gap's position in the cycle,
   with the gap's length equal to the Junction distance, its label `4.00 m open`, and no body; a gap
   at the wrap still lands last in cycle order.
6. A Space with no Walls refuses with words; an unknown Space and a Wall outside the Space refuse
   with their own codes.
7. Every Opening appears on the strip at its canonical station and width, with its sill and head, and
   the developed body has no triangle inside that void.
8. The strip is a pure function: the same document twice gives equal panels, the document is never
   mutated, and shuffled Junction/Wall arrays give the same strip.
9. Per-panel base: two Walls with different bases produce two different vertical origins.
10. A reversed cycle mirrors a station-dependent `topProfile` in the same step as its samples: an
    asymmetric slope low at the canonical start and high at its end develops high at the sheet's
    first edge and low at its last, and the panel's own vertices carry that rise.
11. A reversed Opening keeps its canonical jamb (`offset → L − offset − width`) and mirrors its
    `profileShape.topBoundary` in `u`, so an apex 0.3 m from the canonical start sits 0.7 m from
    the reversed start.

**Face frame** (`room-unroll.test.ts`, `room-unroll-card.test.ts`): the developed panel's frame
centres on its own band, read from the Room side, with `look` back toward the Room; a live session
gives that frame only in 3D for a panel on the strip, and Face keeps the canonical Wall in Plan and
with no strip. `layout-wall-face-adapter.test.ts` runs the shipped Card action through the real
adapter with the strip open: Face settles on the second panel's bounds and look, not its canonical
Wall, and Put back restores the entry standpoint.

**Pick** (same file): a panel hit resolves the canonical Wall, its station and the Room-side face for
forward and reverse panels; an Opening void hit resolves that Opening; a miss returns `null`. An
Opening is named through its displayed band: a ray 5 cm inside the jamb selects it (a width-derived
centre approximation misses that point on a 1.2 m Opening), and a ray above the displayed head is
solid Wall with no Opening id.

**Session and rebuild** (`apps/editor/tests/lib/authoring/layout/room-unroll-store.test.ts`): enter
holds the built strip and answers for its own Room only; a valid rebuild keeps the session and
replaces only the strip; another Room cannot hijack it; `exit` drops the state before it notifies,
and `clear` drops it silently. The pure `roomUnrollRebuild` ends the session on a removed Room
(before reading the layout), a throwing read and a real build refusal (an emptied boundary), and
syncs a valid strip; the tested `applyRoomUnrollRebuild` applies either decision, so no host branch
can drop the end. The store has no
camera port, no pose and no intent — the arch case below keeps it that way. Press
(`room-unroll-press.test.ts`): no strip passes through, and a live strip behind a Plan frame passes
through too. Entering a Wall Unroll ends the Room strip by construction (`enter` calls the Wall's
`exit`); the Wall-entry call sites know nothing about the Room reading.

**Card** (`apps/editor/tests/lib/authoring/adapters/room-unroll-card.test.ts`): the Wall's `•••`
offers it starting at that Wall through `roomBoundingWall`; an unreferenced Wall offers nothing; the
action's label and detail follow the live session (**Unroll the room** ↔ **Put back**). The four
Stage Card suites record its id in the Wall Card's action list.

**Architecture:** the reading is unreachable from `/p/[publicationId]` and visitor Preview
(the existing `test:arch` envelope). The new modules are under the 600-line ratchet and need no
budget entry. The ratchet drove three cohesive extractions rather than a raise: the readings' Escape
rungs now share `stage-reading-rungs.ts`, the strip's press lives in `room-unroll-press.ts` beside
the gestures, and `rayTriangle` lost a duplicated doc line. `createStageKeyboard` (354 → 347) and
`createStageUnfoldGestures` with its file (613/794 → 607/790) keep their lowered budgets.
`StageCanvas.svelte` is the one authorized raise (697 → 711): the composition root must mount the
strip and add the strip's Walls to the hidden set, both composition-root responsibilities, and no
cohesive move takes those lines elsewhere without changing `VisitorLayoutShell`'s contract or the
Plan reading, which is out of R's scope. The reason is recorded in `tools/metrics/budgets.json`.
The Arch case in `stage-shell-composition.arch.case.ts` pins the enduring contracts: the store has
no camera port and no viewing intent, the host ends the session on every invalid build, and the
press passes through in Plan.

## Browser evidence (WebGPU, primary backend)

Recorded on the live Stage over the isolated local stack (guest project, desktop width; presses were
synthetic pointer events on the Stage element, the same path ordinary picking uses; the canvas
answers `getContext('webgpu')`). Images live under [`evidence/`](./evidence).

1. **Entry** — a rectangular Room (four Walls, 23.9 m²); Wall `•••` → **Unroll the room** draws one
   band with four panels and its joins, starting at the selected Wall (`r-room-unroll-3d.png`).
   In Plan the reading keeps the session and draws nothing, as D4 says (`r-room-unroll-strip.png`
   shows the Plan lines and the selected Wall, not a band).
2. **3D reading** — the same strip with the boundary Walls gone from the shell. Entered through
   **Face this wall**, the selected Wall's panel carries the reading's tint and the Card names it:
   `r-room-unroll-3d-face.png` (after the ink moved onto the panel; `r-room-unroll-3d.png` is the
   earlier orbit view).
   Entry makes no camera intent, so the strip opens from whatever standpoint the creator already
   had; **Face this wall** is the explicit way to square up to it, before or after entering (this is
   the D6 contract, not a limitation).
3. **A panel press selects its Wall** — pressing the second panel moved the Card from Wall 1 to
   Wall 2: `r-room-unroll-panel-press.png`.
4. **Put back** — Escape closes the selection first (Card closes, strip stays); the next Escape folds
   the strip and the Walls return: `r-room-unroll-put-back.png`, `r-room-unroll-restored.png`.
5. **Console** — no errors from entry, press or Put back; the only entry is the browser refusing the
   `beforeunload` confirm on reload.
6. **Review round witness** — a rectangular Room (20.48 m²) on the live WebGPU stage: before entry
   (`r-room-unroll-entry-camera.png`) and after **Unroll the room** from the Room Card's `•••`
   (`r-room-unroll-strip-camera.png`). Pixel comparison of a 250 × 250 floor-grid crop away from
   the strip is byte-identical before and after entry (0 changed pixels), so the Camera did not fit,
   capture or move; **Put back** then changed **0** pixels across the whole stage crop, so the round
   trip leaves the standpoint exactly where it was. No console errors. The asymmetric-slope and
   Plan-press seams are proved by the deterministic regressions above; the earlier full browser
   campaign was not repeated.

Not exercised in this pass (covered by the deterministic suites, not by a browser run): the L-shaped
six-panel Room, a curved Wall, the erased-Wall gap label, an Opening press, a shared-Wall start, a
live edit while unrolled, an asymmetric-slope render, a Plan press with a live session, iPad width,
and the raised-datum fixture. The reading is a session value,
so a reload drops it by construction; the lifecycle clear is covered by `room-unroll-store.test.ts`
and `layout-readings-lifecycle`'s case.

## Stop conditions

Stop and report rather than work around:

1. A strip needs a layout-core type, codec or format change.
2. A panel cannot be developed without a second geometry map.
3. The strip cannot pick without a new pick authority or a second selection path.
4. Entering or leaving the reading cannot be kept camera-free — or framing the strip needs a new
   intent beyond the existing Face action and manual navigation.
5. A file or function would exceed the budgets with no cohesive split.
6. A Space with no Walls has to be given a synthetic boundary to draw something.

## Out of scope

Editing on the strip; a partial peel or scrub for the Room strip; a Room-side/Outside flip control
(the Room side is the reading); a printed or exported sheet; a scale ratio; reordering the strip by
drag; a separate strip-Face control (A6 Face already squares to a Wall, its sheet or its developed
panel); SP3; ML11b; any format bump; any refactor not listed here.

## Documents on landing

- `docs/plans/README.md`: T1's remaining scope loses `R`.
- `docs/plans/t1-spatial-world/README.md`: the readiness row and the execution sequence record `R`
  as landed; the remaining-slices line keeps only `SP3` and the multilevel slices.
- `docs/plans/t1-spatial-world/implementation-prs.md`: Lane D's `R` row and acceptance record the
  landing; the decision record keeps Q5 and the r3 ruling.
- `docs/plans/t1-spatial-world/creator-journeys.md`: J6 records that step 4's last clause passes.
- `docs/reference/layout.md`: the Room Unroll reading, its order and orientation rule, its gaps,
  its per-Wall base, its Openings and its refusals.
- `docs/design-system.md`: unchanged. The strip reuses the Wall sheet's existing reading language
  (vellum body, Paper ink, gold selection, one temporary reading, Put back), so there is no new
  design rule to record.
