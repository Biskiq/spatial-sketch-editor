# T1 SL3c — Section reading browser QA

Branch `t1-sl3c-section-reading`, 2026-11-29. Live Stage at `http://localhost:5175` with the
worktree API. Desktop runs at 1440 × 900; the iPad run uses 1024 × 1366 with `hasTouch`.

## Desktop

| Shot | Flow |
| --- | --- |
| `01-starter.png` | The enclosed-room starter before the cut. |
| `02-drawn-cut-plan.png` | A **Drawn** cut made in Plan; **Flip**, **Face** and **Section** appear. |
| `03-section-extent.png` | **Section** mounts the sheet and Faces the cut. With nothing selected the sheet shows its 15 m extent. |
| `04-height-edit.png` | The cut Wall is picked through the Section; its Card edits Height 3 m → 4 m and the sheet's marks follow. Undo is enabled. |
| `05-undo.png` | Undo restores 3 m and keeps Section mounted; Redo remains available. |
| `07-drag-guard.png` | An armed **Measure** press-drag on the sheet changes no marks and writes no history. The status line reads “The Section is a reading. Edit in the Card, or press Section to put it away.” |
| `08-plan-no-sheet.png` | Plan reading while Section stays on: no sheet. |
| `09-3d-returns.png` | Back to 3D: the sheet returns. |
| `10-put-back.png` | **Put back** unmounts the sheet and ends the temporary reading. |
| `11-reload-drops.png` | A reload drops the Section; the source is unaffected. |
| `12-preview.png` | Preview after a captured View: the authoring Section is gone. The visitor canvas was still grey when captured, so this shot proves the drop, not the visitor render. |

The scripted desktop pass was 22/22: drawn affordances, extent, canonical pick, Card height edit,
Undo and Redo, the Measure drag refusal with no history, Plan/3D, Put back, reload, and Preview all
passed.

## iPad width with a coarse pointer

| Shot | Flow |
| --- | --- |
| `13-ipad-plan.png` | The Plan before the cut at 1024 × 1366. |
| `14-ipad-section.png` | A 9 m cut mounted as a Section with a 9 m extent. The **Section** control measures 64 × 44 CSS px. |
| `15-ipad-coarse-pick.png` | A touch 20 CSS px off the left cut bar selects Wall 4 and marks 0.2 m thickness and 3 m height — inside the coarse 44 px stroke tolerance. |

## Selected-but-excluded (`§G.8`)

Each run used the enclosed-room starter, a 6.138 m cut, depth 3.56 m and Section mounted. Selections
were made from the Index; the Index's own membership is Plan membership, so none of these walls had
a Reveal badge or eye. The Section's selection x-ray was the evidence.

| Shot | Selection | Result |
| --- | --- | --- |
| `16-short-crop-section.png` | — | The short 6.138 m sheet before selecting a source. |
| `17-outside-crop-selected.png` | Wall 4, outside the lateral crop | No dimensions on the sheet and no sheet ink. The wall remains drawn and gold in the world to the left of the sheet. |
| `18-beyond-depth-selected.png` | Wall 3, beyond the depth limit / removed side | Dimensions are absent. A dashed gold x-ray crosses the sheet at the wall's projection. |
| `19-front-wall-included.png` | Wall 1, included | Two dimensions (`3 m`, `3 m`) and a gold rectangle on the sheet. |

Wall 2 (also outside depth) and Wall 3 returned no dimensions; Wall 1 was the only included wall.
This matches the precedence in `§C`/`§D`: an `outside-depth` source is hidden-only and reveals as
x-ray; an `outside-crop` source emits no fragment; an included source keeps its cut ink.

## Geometry fixtures (`§G.1`–`§G.4`)

The starter has no openings, curves or gable tops. These cases were loaded from a Layout source JSON
through **Project → Open source JSON**, retargeted to the new project id. The fixtures are temporary
`/tmp` files, not repository files. In each run the cut was drawn in Plan, then Face, then Section.

| Shot | Fixture and cut | Result |
| --- | --- | --- |
| `20-l-apex-closed.png` | Two 6 m walls meeting at 90°; oblique cut through the apex. | The fill is one closed bar and Wall 1 is selected with `0.283 m` (oblique cut width) × `3 m`. Wall 2's apex face is not a separate pick on this exact shared station. |
| `21-l-offset-two-walls.png` | Same L; oblique cut through both legs but offset from the apex. | Two closed cut bars. The left bar selects Wall 1 (`0.227 m` × `3 m`); the right bar selects Wall 2 (`0.221 m` × `3 m`). |
| `22-t-junction.png` | Left and right walls plus an up branch, all at one junction; oblique cut through the junction. | Closed fill. Wall 1 and Wall 2 are separately pickable (`0.142 m`/`0.141 m` × `3 m`). Wall 3 is not separately pickable at the shared station. |
| `23-x-junction.png` | Four arms at one junction; oblique cut through the junction. | Closed fill. Wall 4 and Wall 1 are separately pickable (`0.141 m`/`0.142 m` × `3 m`). Walls 2 and 3 are not separately pickable at the shared station. |
| `24-y-junction.png` | Three arms at ~120°; oblique cut through the keel. | Closed fill. Wall 3 and Wall 2 are pickable (`0.08 m`/`0.06 m` wide at this oblique angle × `3 m`). The remaining arm is not separately pickable. |
| `25-curved-twice.png` | One bowed cubic Wall crossed twice by a straight cut; Wall 1 selected. | Two gold cut bars for the same Wall, no seam lines between them, and the back half is drawn as a dashed gold x-ray across the sheet. |
| `26-door-window.png` | One 12 m Wall with a 1 m door and a 1.5 m window; cut parallel to and inside the Wall. | The whole elevation is poché with the door void full height and the window void between its sill and head. The mark read `0.25 m` before the dimension rewrite; the square-on Opening case is now `31`/`32`. |
| `27-gable-arch.png` | Gable-topped Wall with a rounded (arched) Opening; cut parallel to the Wall. | The top polyline has the apex vertex, and the opening head follows the arch. |

The exact-junction shots are honest about the live pick surface: the display fill is closed in every
case, but at a shared cut station some wall faces coincide. The Section pick returns one owning Wall
for that shared ink. An offset cut (`21`) proves the per-source ownership where the pieces are
distinct. The per-source L/T/X/Y pieces and patch bands are also covered by the SL3b fixtures (F9,
F10) and N13, which is where their geometry contract is asserted.

## Bounded re-review closure (`§G`)

This pass used the same live Stage. Regions were made from **Form → Terrace / Roof → Box**; Spaces
and Openings from the starter, the Room's subject actions and **Build → Opening**. Dimensions were
read from `[data-section-dimensions]` (mark count) and its rendered labels. A label missing from a
shot is the sheet's deterministic collision culling, not a missing mark: the count is quoted so the
underlying measurement stays auditable.

| Shot | Flow | Result |
| --- | --- | --- |
| `28-g-regions-section.png` | A 0.4 m / 0.3 m Terrace and a Flat Roof crossed by one cut, nothing selected. | Both Region bars are in the sheet. The Index lists the Roof as Region 1 and the Terrace as Region 2 even though the Terrace was created first; the Card confirms each identity. |
| `29-g-flat-overhead.png` | Region 1, the Flat Roof at world 1.2 m. | 3 marks: underside `1.2 m`, thickness `0.1 m`; the top `1.3 m` label is collision-culled. |
| `30-g-floor-region.png` | Region 2, the Terrace at authored elevation 0.4 m and thickness 0.3 m. | 3 marks: underside `0.1 m`, thickness `0.3 m`; the top `0.4 m` label is collision-culled. The thickness is measured at the interval's station, not inferred from the Card. |
| `31-g-opening-door-square-on.png` | One 12 m Wall with a 1 m door and a 1.5 m window, cut parallel to and inside the Wall. The Door is selected. | 2 marks: head `2.1 m` and width `1 m`, equal to the authored 1.0 m width. The door void is full height. |
| `32-g-opening-window-square-on.png` | Same cut, Window selected. | 3 marks: sill `0.9 m`, head `2.1 m`; the third (width) mark's label is collision-culled. The 1.5 m width equality is therefore not claimed from this shot; `31` carries the square-on width equality. |
| `33-g-space-closed.png` | Closed starter Room, vertical cut, Room selected. | 1 mark: clear height `3 m`. |
| `34-g-space-open-sky.png` | Room → subject actions → **Open to sky**. | 1 mark: floor level `±0.00 m`; the lid is gone and no clear-height mark remains. |
| `35-g-space-open-side.png` | South boundary Wall erased (second press confirms), then the same cut and Room selection. | Relations read `Bounds 3 Walls · 1 open side`, `Overhead Closed`. The sheet keeps `3 m` clear height and draws the dashed open-side seam at the missing boundary. |
| `36-g-shed-overhead.png` | Shed Roof, eave 3 m, thickness 0.2 m, rise 0.8 m, cut along the slope. Region selected. | 5 marks: endpoint underside elevations `3 m` and `3.8 m`, thickness `0.2 m`. The 0.8 m vertical bounding range is not reported as thickness. |
| `37-g-gable-overhead.png` | Same Roof switched to **Gable**. | 3 marks: ridge underside `4.415 m`, thickness `0.2 m`; the eave/top labels are culled. The form change rebuilt the sheet without ending Section. |
| `38-g-flip-before.png` / `39-g-flip-after.png` | Shed Roof Section with the Region selected, before and after **Flip**. | The same five marks survive with the same values (`3 m`, `3.8 m`, `0.2 m`); only their placement/order swaps as the slope mirrors. Flip does not mutate the authored geometry. |
| `41-g-entry-standpoint.png` / `42-g-return-standpoint.png` | Plan entry, cut, Face, Section, Flip, Put back, then the same Room selection and pointer placement. | The two 1440 × 900 frames differ by **0 pixels** (canvas comparison, threshold 2/255), so the standpoint and camera are restored exactly, not approximately. |
| `43-g-visitor-preview.png` | Experience lens → **Capture** (one View) → **Preview**. | The visitor canvas renders the room, with no alerts, console errors or authoring UI; the presentation bar and Exit preview are present. |

The re-review code points behind these shots:

- **Contextual dimensions.** `verticalExtentAt` / `unionExtentAt` read corresponding underside and
top points at the same `u`, so a sloped Region reports its endpoint elevations and its real
thickness instead of its bounding range; interval endpoints, hosted Opening sills/heads (through
`SectionFragment.hostWallId`) and projected Wall tops are all measured from the evaluated geometry.
The six-label cap and deterministic collision ordering are unchanged; the culled labels above are
that rule in the browser.
- **Press ownership.** The guard reuses the front-side ray (`sectionLocalHitAtCssOf`) and the pick
winner's ray depth. A back-facing sheet and nearer world content do not claim an editing press;
blank vellum still blocks content behind it but defers to a pick the arbitration places at/before
the sheet (plus 1 mm). The mounted Section's no-authoring/no-history refusal is unchanged, and the
coarse-pointer route is asserted through `sectionPressClaimForEvent` in `section-reading.test.ts`.
- **Rebuild scheduling.** `sectionXrayIds` is a camera-independent derived set, and
`StageSectionSheet` splits its scene into a base (vellum + Paper ink) keyed by evaluation identity,
x-ray set and CSS size, and a mark scene replaced by `replaceMarks` for selection/hover only. A
camera-only orbit or projection change keeps the base; hover and selection do not reconstruct the
ink. Reveal is normalised to ids whose membership can actually change, so selecting included ink
reuses the base evaluation object. The mount keeps the single `presented` prop.
- **N13.** The differential now uses the certified test oracle described below; it is no longer a
5 mm sampled bound. The guarantees and their exact limits are stated in the next section.
- **Junction selection.** At an exact shared station the visible fill is coincident ink and the pick
returns one deterministic owning Wall. Re-running the live fixtures at this head reaches Wall 1 for
L, Walls 1/2 for T, Walls 4/1 for X and Walls 3/1/2 for Y. Where the arms have distinct pieces, the
live offset L cut (`21`) selects each owning Wall; the per-source L/T/X/Y pieces and patch bands are
asserted geometrically by F9/F10 and N13, not by a live pick of every arm. There is no separate
piece to pick for the arms whose faces coincide at the exact station. The square-on Opening case is
now `31`: the measured width equals the authored 1.0 m.

## Deep engineering pass — certified geometry, dimensions, scalability

### N13 is certified, not sampled

`tests/lib/authoring/stage/section/n13-geometry.ts` is a test-only oracle. It changes no production
mesh, cap, mesh-section or Section code.

- **Filled membership is even-odd across all cap rings**, so an Opening's cap hole is a hole, not
material. `intervalsAt` pairs crossings from all rings together for the same reason.
- **Boundary comparison is certified by adaptive subdivision.** Distance to a closed set is
1-Lipschitz, so a subsegment of length `L` whose endpoints are within `d` certifies the whole
subsegment within `d + L/2`. Subdivision stops only inside `2τ = 1e-4 m`. Segments are first split at
boundary crossings; inside stretches certify at distance zero. A `BoundaryGrid` keeps point queries
local; the comparison is run in both directions.
- **Symmetric-difference area is integrated exactly on vertical slabs.** Slab breaks are every
vertex and every proper cross-set edge intersection; inside a slab the interval endpoints are
affine, so the midpoint rule is exact. The bound is `2τ · perimeter`.
- **Topology:** every analytic and cap ring must be simple; signed cap area must equal the analytic
area within the same bound. The ownership partition separately requires
`Σ analytic area − union area ≤ 1e-6 m²`, so two sources cannot double-cover one cut piece.

There are 17 differential fixtures: straight Wall, rectangular door/window, pointed arch, gable
apex, L/T/X/Y Junctions, exact shared station, a curved Wall crossed twice, a curved Wall hosting an
Opening, a rigid rotation offset 250 m, a cut 0.05 mm inside a face, just-outside (no material), and
a concave Region. Five oracle self-tests in `n13-geometry.test.ts` prove the checker can fail: a
contained ring is a hole, a 0.5 mm square offset fails, a sub-millimetre spike fails, a self-crossing
ring is rejected, and the symmetric-difference area is exact for offset squares and for a ring with
a hole.

**Per-source Junction verification is not possible with the production meshes as they are.** A
per-Wall mesh suppresses its end at a Junction, so its cut is open there. The three-way test now
asserts this directly (`unmatchedVertices > 0`) rather than assuming it. What is established without
changing production meshes is: the assembly cap matches the analytic union, and the ownership
partition proves no per-source double cover. A per-Wall cap comparison would require a different
production mesh contract; it is not proposed here.

**Limits.** The oracle compares simple polygonal rings; a genus change that preserves area and
boundary distance would not be named separately. Cuts closer than the 0.05 mm weld tolerance are not
admitted; the 0.05 mm inside-face case is the strongest near-coincident case tested. Curved Walls are
compared as their compiled chordal bodies, not analytic curves. Symmetric-difference integration is
pairwise over cross-set edges and is test-only (the two 250 m/rotation and near-coincident cases take
2–3 s each under load; both have an explicit 20 s test budget so a full-suite run does not turn that
cost into a timeout).

### Dimensions

- `wallMarks` merges cut polygons into disconnected `u` runs before measuring. A bowed Wall crossed
twice reports two widths and two tops; the empty space between the crossings is never labelled. The
curved-Wall regression covers this.
- An Opening reads its own `void` polygon's `v` bounds: sill and crown. A pointed arch cut square-on
reports its arch crown (`2 m`) and width at the sill (`1.4 m`), not an authored head box.
- A gable-topped Wall crossed at the apex station reports its true apex top (`3.5 m` label). The
evaluated plane sits the contact offset before the exact apex, so the sampled point is 0.075 mm low;
the label and the contract tolerance are unaffected.
- A gable Region reports thickness `0.2 m` at the ridge, never the `1.2 m` gable rise. A concave U
Region crossed through its open court reports two separate arms, each with its own underside, top and
`0.2 m` thickness; no horizontal mark spans the court.

### Section marks and occlusion

Section marks now opt into `depthTest: true` on the default layer, so foreground Scene content
occludes them like the sheet's own ink. Paper's selection/hover marks keep their depth-free overlay
behaviour; the Section's own marks are the ones that must respect world occlusion. `replaceMarks`
removes and disposes only the previous mark scene, never the vellum or Paper base.

### Measured scalability

The Section-specific investigation used a 9 × 9 grid: 144 Walls, 60 Openings, 21 Regions, 225
compiled sources. A full-width cut crosses 76 Walls and produces 5,767 clipped faces and 2,019
fragments; a 1 m narrow cut rejects all but 13 candidates and produces 73 fragments.

A controlled same-process A/B on 400 clipped faces, 8,784 suppressed segments and 304 feature edges
measured the old global suppression scan at **51.5 ms** and the per-source scan at **2.4 ms** (last
of four warm runs), with identical output. The old scan could compare up to 12.9 M
candidate × suppressed pairs; the new one compares 990,255 on the full dense cut. Counts are
deterministic (`section:suppression-compare`, `section:feature-candidate`,
`section:suppression-segment`) and are guarded by `layout-section-dense.heavy.test.ts`.

Phase observation on the dense fixture (one warm pass; wall-clock varied 0.25–0.64 s under host
load): `collect` 2–3 ms, `measure` 46 ms, `geometry` 9 ms, `visibility` 210 ms of which
`featureEdges` 42 ms and `classifySectionEdges` 127 ms, `finalize` 2.6 ms. A 13 × 13 grid (312 Walls,
490 sources) took 414 ms median for an 8,528-face full cut and 27.8 ms for a narrow cut. Every source
body is still constructed before membership: on the narrow 13 × 13 cut that is 490 bodies and
6.8 ms of 27.8 ms. Lazy body construction would therefore remove a small, bounded cost; it is not
implemented because the evidence does not justify the extra state.

The pick now computes the pointer's sheet ray/plane hit once per event instead of twice. Segment
projection for visible spans remains proportional to the visible fragment count; no measurement
showed it as a dominant cost. Camera-only changes do not call the evaluator: the memo is keyed by
geometry identity, compile generation and value-equal parameters, and `sectionXrayIds` reads no
Camera value.

### Remaining risks and unmeasured cases

- Component-level scheduling is asserted by the base-identity/`replaceMarks` test and by code
  structure, not by an instrumented production counter. Paper construction's absolute cost is not
  separately benchmarked; the test proves the base is not reconstructed, not how long its first
  build takes.
- Per-source Junction caps remain unprovable without a production mesh change; ownership and the
  assembly differential are the available guarantees.
- The N13 oracle does not classify genus beyond simple rings and the symmetric-difference bound.
- Grazing cuts at or below the weld/contact tolerances are excluded from the admitted domain.
- The mature dense projection/occlusion pass remains the dominant full-cut cost; no approximate
  culling or spatial index was added because the exact pass is bounded and the narrow interaction
  path is fast.

## Stack overflow after Section

`StageSelectionLayer.svelte` built its selection ink by spreading rendered geometry into
`positions.push(...)`. Both spread sites predate SL3c: `git blame` puts them in `727a596011`
(2026-11-02) and `79ce57e08d` (2026-11-10); SL3c's first commit is 2026-11-28. A large enough
selection buffer therefore hits the engine's argument-count limit independently of Section.

The spread sites now use `appendNumbers()` from `stage-outline.ts`, and
`stage-outline.test.ts` appends 200,000 values and asserts the component source no longer contains
`positions.push(...`. The focused test file passes 17/17.

The original live path was retried at this head: a fresh 3D Wall draw after Section, a Wall draw in
Plan, and an armed Wall tool pressed on the sheet all completed without `RangeError` (the sheet press
was refused and wrote no history). The current head does not reproduce the reported overflow, so the
fix is a bounded hardening plus regression rather than a demonstrated Section-specific cure.

## Automated coverage vs. this pass

Already green at this head: `section-reading.test.ts` (34), `section-n13.test.ts` (17),
`n13-geometry.test.ts` (5), `paper-marks.test.ts` (23), `layout-section-representation.test.ts` (74),
`layout-section-dense.heavy.test.ts` (2), the mounted press-drag guard, the A-S1 rendered fixture,
`test:arch`, `check` and Biome. The `appendNumbers` regression is in `stage-outline.test.ts`
(17/17). The re-review's 16–27 evidence remains valid.

The §G 41/42 frames differ by 0 px, but the structural proof of Camera restoration is the mounted
`expect(facade().camera.state()).toEqual(entry)` in the Face → Put back and Escape journeys. The
pixel comparison is consistent visual evidence, not the only evidence.

This browser pass now also covers floor and overhead Regions, flat/shed/gable forms, closed,
open-to-sky and open-sided Spaces, square-on Opening sill/head/width, Flip with a selected sloped
Region, exact standpoint restoration (0 px) and a fully rendered Visitor Preview. The exact-station
junction remains one deterministic owning Wall on coincident ink; offset cuts and the per-source
fixtures carry the per-arm ownership evidence. The dimension shots always quote the mark count, so
a collision-culled label is not mistaken for an absent measurement.
