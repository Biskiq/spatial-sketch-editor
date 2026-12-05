# T1 R — Unroll the room (`layout.room-unroll`)

**Status:** implemented on branch `t1-r-room-unroll` (on `main`); the desktop WebGPU browser pass
is recorded below. One gate is open: `locality-budgets` still counts `StageCanvas.svelte` (697 → 711)
— see the architecture note. It is the last remaining T1 completeness slice that can land alone;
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
(`StageWallDevelopment.svelte`), A6 Face (`wall-face-store.ts`) and the `fit` viewing intent.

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
- one bounded **entry fit** on the strip bounds and an exact **Put back**, through the existing
  camera intents and the Wall's existing return rule;
- **Escape**, subject removal and a replaced document end the reading;
- the reading survives an accepted edit by rebuilding from the accepted revision.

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
   interior-on-the-left, which is what lets one strip use one lateral sign.
4. `CompiledPhysicalWall` carries `height`, `topProfile`, `thickness`, `samples`, `openings`
   (`offset`, `width`, `sillHeight`, `height`, `kind`, `profileShape`) and
   `startJunctionId`/`endJunctionId`; a self-connected Wall is a closed Wall.
5. `wallBaseY({geometry, datumMeters}, wallId)` is the subject base every Wall-owned reading uses
   (ML6b). It is the strip's vertical origin per panel (multilevel §9).
6. `wallUnfoldShouldReturn({entryAdjusted, settled, current})` restores only when entry adjusted the
   view and the creator has not navigated since; the `fit` intent takes `{bounds, rect}` and the
   `set-view` intent restores a captured pose.
7. The Stage hides a Wall's canonical body by `hiddenWallIds` while its development is shown, and the
   `layout-readings` host owns the readings' camera ports and the Escape input list.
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
| Camera pose | camera-core through the host's port; nothing stored in Layout |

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
`L − station` for a reverse panel) and reports the Opening whose band contains it. Selection goes
through the route's ordinary selection, so selecting in the strip selects the Wall or Opening
everywhere else. No adapter gesture starts from the strip: it is a reading, not an editing surface.

### D6. Camera

**Decided.** Entry asks the Camera for **one bounded `fit`** on the strip's bounds through the
existing `fit` viewing intent, because the strip is longer than the Room and otherwise opens out of
frame. The settled standpoint is recorded; **Put back** restores it exactly when the creator has not
navigated since, using `wallUnfoldShouldReturn` and the existing `set-view` intent. A creator who has
navigated keeps their view, exactly as the Wall's Put back does. No new intent, no second pose
authority, no stored pose in Layout.

### D7. Lifecycle

**Decided.** One reading. Entering either Unroll ends the other. It ends on Put back, Escape, the
Room disappearing, or a replaced document, and it survives a 2D/3D switch. An accepted edit rebuilds
the strip from the new revision; a boundary that no longer composes refuses with words and leaves the
reading intact on its last good strip. It is never serialized, never in history, never dirty, never
in Preview, a snapshot or a release, and Undo never changes it.

### D8. Compatibility with unmerged work

**Decided.**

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

**Pick** (same file): a panel hit resolves the canonical Wall, its station and the Room-side face for
forward and reverse panels; an Opening void hit resolves that Opening; a miss returns `null`.

**Session** (`apps/editor/tests/lib/authoring/layout/room-unroll-store.test.ts`): enter captures the
standpoint and submits one `fit` on the strip bounds; Put back restores exactly when not navigated
and leaves a navigated view alone; no restore when entry never adjusted the standpoint; a rebuilt
strip keeps the session and its entry; another Space cannot hijack it; the Room disappearing
invalidates. Entering a Wall Unroll ends the Room strip by construction (`enter` calls the Wall's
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
`createStageUnfoldGestures` with its file (613/794 → 607/790) had their budgets lowered accordingly.
The one file that cannot reach its recorded size is `StageCanvas.svelte` (697 → 711): the composition
root must mount the strip and add the strip's Walls to the hidden set, and no cohesive move takes
those lines elsewhere without changing `VisitorLayoutShell`'s contract or the Plan reading, which is
out of R's scope. This is recorded as the open blocker (stop condition 5) rather than forced.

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
   One entry note for the owner: the fit frames the strip's bounds from the current standpoint, so
   an entry that looks along the strip opens it edge-on until the creator squares up; **Face this
   wall** before **Unroll the room** is the readable route.
3. **A panel press selects its Wall** — pressing the second panel moved the Card from Wall 1 to
   Wall 2: `r-room-unroll-panel-press.png`.
4. **Put back** — Escape closes the selection first (Card closes, strip stays); the next Escape folds
   the strip and the Walls return: `r-room-unroll-put-back.png`, `r-room-unroll-restored.png`.
5. **Console** — no errors from entry, press or Put back; the only entry is the browser refusing the
   `beforeunload` confirm on reload.

Not exercised in this pass (covered by the deterministic suites, not by a browser run): the L-shaped
six-panel Room, a curved Wall, the erased-Wall gap label, an Opening press, a shared-Wall start, a
live edit while unrolled, iPad width, and the raised-datum fixture. The reading is a session value,
so a reload drops it by construction; the lifecycle clear is covered by `room-unroll-store.test.ts`
and `layout-readings-lifecycle`'s case.

## Stop conditions

Stop and report rather than work around:

1. A strip needs a layout-core type, codec or format change.
2. A panel cannot be developed without a second geometry map.
3. The strip cannot pick without a new pick authority or a second selection path.
4. The entry fit or Put back cannot go through the existing camera intents and the Wall's return
   rule.
5. A file or function would exceed the budgets with no cohesive split.
6. A Space with no Walls has to be given a synthetic boundary to draw something.

## Out of scope

Editing on the strip; a partial peel or scrub for the Room strip; a Room-side/Outside flip control
(the Room side is the reading); a printed or exported sheet; a scale ratio; reordering the strip by
drag; Face the strip as a separate control (A6 Face already squares to a Wall or its sheet); SP3;
ML11b; any format bump; any refactor not listed here.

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
