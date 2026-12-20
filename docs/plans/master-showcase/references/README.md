# Curated Visual Reference Library

[Definitive art direction](../art-direction.md) · [Builder guide](../builder-guide.md) · [Programme](../README.md) · [Plate review](../plate-review.md) · [M1 brief](../first.md) · [Roadmap](../roadmap.md) · [Assets](../assets.md) · [Materials](../materials.md)

This directory holds the curated, reconciled visual reference library for *The Absent Hand*: **30 visual files** (`23` JPEGs + `5` architectural SVGs + `2` deterministic 3D blockout PNGs) plus the reproducible 3D blockout reference script (`blockout-generator.py`, reference-only) covering the complete musician-artist house — the authoritative whole-house cutaway pair (`master-house-axonometric.jpg` + `master-house-ground-cutaway.jpg`), their exact deterministic geometric blockout renders (`master-house-blockout-full.png` + `master-house-blockout-ground.png`), two dimensioned tectonic detail schematics (`architectural-details-shell.svg`, `architectural-details-elements.svg`, NTS), principal milestone targets (`A–J`), complementary room perspectives (`K–O`), furnished plan and interior wall elevations, dimensioned native hero orthographics, and three non-mandatory design vocabulary boards (`vocab-*.jpg`). A plate is never a Biskiq render, proof of physics, confirmation of asset custody or calibrated material data. Every plate maps cleanly onto the [three-tier commitment model](../art-direction.md#three-tier-commitment-model-committed-preferred-dressing--open-creative-opportunities): **Committed** (milestone-blocking), **Preferred dressing** (substitutable, non-blocking) and **Open creative opportunities / Non-mandatory vocabulary**.

**Provenance & sizing.** Initial 14 plates were established at art cut `79e5a226c` (2026-12-19). Seven plates were corrected and `house-plan-section.svg` was added under `AD-8` (`01e333af1`, 2026-12-20). The musician-artist pre-production design package (`AD-9`, `8d85ab3b5`, 2026-12-20) added `house-furnished-plan.svg`, `house-interior-elevations.svg`, five complementary room perspectives (`comp-*.jpg`, Views K–O) and three non-mandatory design vocabulary boards (`vocab-*.jpg`). Whole-house visual reconciliation (`AD-10`, `e5745f705`, 2026-12-20) replaced `master-house-axonometric.jpg`, added `master-house-ground-cutaway.jpg` and reconciled `m9-view-j-winter-garden.jpg`. Construction-ready detailing & polish (`AD-11`, `b8c5b52a2`, 2026-12-20) added [blockout-generator.py](blockout-generator.py), `architectural-details-shell.svg` and `architectural-details-elements.svg`, and refined the whole-house pair. Consistency & geometric audit (`AD-12`, 2026-12-20) reconciled Print Loft G's sawtooth roof to true north-facing `2 × 3.00 m` N–S bays (ridges running E–W), reconciled View F's `320 mm` slit to the exact stair well gap (`x = 12.80…13.12`) with a solid `east 10.4` wall, clarified Packing Room's soffit under the `+3.40 m` east stair-return landing, marked both detail SVGs explicitly as dimensioned schematics (`NTS`), corrected canonical drop fall (`800 mm`), SW gate placement (`x = −6.0, y = 0.22…1.62`) and stair goings (`9 × 0.28 + 1.50 = 4.02 m`), retained the deterministic blockout renders (`master-house-blockout-full.png`, `master-house-blockout-ground.png`), and regenerated the whole-house cutaway JPEGs with strictly one flat submerged west cistern step and continuous E–W sawtooth bays. All 30 visual files (`23` JPEGs + `5` SVGs + `2` PNGs) total `3.49 MiB` (`3,660,120` bytes). External real-world visual precedents remain linked separately in [Real-world visual precedents](#real-world-visual-precedents-tier-6-reference-only) and are never copied into this directory.

## Before / after correction index (2026-12-20)

| File | Status | Chosen correction / disposition | Remaining incidental drift or open engineering reconciliation |
| --- | --- | --- | --- |
| [m1-view-b-sunlit-bay.jpg](m1-view-b-sunlit-bay.jpg) | **Corrected** | Registered to E as one room: `Ø400 × 450 H` round dark walnut stool at `(2.55, 3.97)`, `1100 mm` loose key-action trestle at `(1.25, 2.65)`, sun wedge `(1.90, 3.42)` cleanly between them, visible `220 mm` stone sill, `90 mm` border + `4 mm` walnut fillet, plain ivory plaster above sage dado, bare ground court. | Reconcile exact sun-cone penumbra and near-foot crop against compiled braced gate at P3; deliberate move of stool to `(3.05, 4.30)` recorded for M3/M10 piano arrival. |
| [m1-view-e-court-reverse.jpg](m1-view-e-court-reverse.jpg) | **Corrected** | Registered to B as one room: same round turned walnut stool left-of-centre, same sun wedge in middle, credible finished back of `1100 mm` loose key-action trestle on right (extra chair removed), visible `220 mm` sill, plain upper ivory plaster (upper mouldings removed), bare dry court. | Confirm exact sill clearance (`+130 mm` to mark) and near pier crop at P3 on compiled opening. |
| [m1-lighting-alternatives.jpg](m1-lighting-alternatives.jpg) | **Replaced** | Rebuilt directly from corrected View B: holds identical room, `220 mm` sill, bare ground court (balcony and elevated Paris skyline removed), round turned stool and `1100 mm` loose key-action trestle (upright cased piano removed) across clear sun, opaque physical shutter and overcast states at held exposure. | Vertical 1:3 panel aspect crops the dark doorway jamb and stool slightly closer to the left frame edge than the 16:9 View B still; framing follows 16:9 View B. |
| [m2-metre-under-hand.jpg](m2-metre-under-hand.jpg) | **Corrected** | Replaced pear-fruit silhouette with **three tapering pointed pear leaves only** (`28 mm` scale), stopped cleanly before the plain dark walnut upright return; kept luminous slim satin-brass sight edge, matte wine velvet tray, `90 mm` border and `4 mm` walnut fillet. | Verify `≥6 mm` retained solid web and cut shadow depth at `0.3 m` in native Studio repeat. |
| [m3-view-a-interval.jpg](m3-view-a-interval.jpg) | **Corrected** | Carried exact M2 tray vocabulary (slim brass edge, wine velvet, three-leaf pierced rail) quietly into A; resolved genuinely open raised mahogany piano lid with prop stick, same round turned walnut stool (square bench removed), open unmullioned afternoon arch (glazed grid removed), small Corot in narrow dark frame. | Generated top shows a thin clear glass vitrine return (Study 3 optional enclosure test); primary View A keeps the tray open-backed with zero glass crossing fingertips. Final bronze cast (WP-0a) and open Pleyel (WP-6) remain target subjects pending Factory custody. |
| [m4-view-e-rainy-dusk.jpg](m4-view-e-rainy-dusk.jpg) | **Corrected** | Registered to dry E: visible `220 mm` sill, plain ivory plaster above sage dado, same round turned walnut stool, recessed single unmullioned clear lower glass sheet + fitted side cheeks + horizontal transom (`2.65 m`) + fitted upper semicircular lunette, short west canopy return at upper left sheltering crisp dry foreground strip + drip edge, single opal pendant clear of open lid, broken amber wet reflection. | Reconcile exact `3.071 m` chord at `2.65 m` (`35.4 mm` per side at `3.00 m` pane) and short west canopy return soffit (`≤2.65 m`) against SW sun beam and `J_high` sightline at P3. Brass stem vs. shipped dark metal stem declared in [assets.md](../assets.md#the-arrival-in-a). |
| [hero-assets-orthographic.jpg](hero-assets-orthographic.jpg) | **Replaced** | Replaced with one readable, mathematically exact dimensioned construction sheet (`1600 × 1000`, mm): paired elevations + decisive section for all four native subjects, pivot (`+`), bearing planes, collar clearance (`16.4 mm` / `164 mm` clear), action lift-off, `28 mm` 3-leaf webs (`≥6 mm`) + brass lip + removable tray, and M7 true negative with two **projecting `+R8 mm` positive bosses**, knuckles `K1–K3` and rake direction. | Trial mm dimensions confirmed against [construction.md](../construction.md#fit-the-four-native-studies); verify live Studio tessellation and `0.3 m` silhouette deviation (`≤0.5 px`). |
| [house-plan-section.svg](house-plan-section.svg) | **Added** | Joined `36.4 × 14.4 m` plan and aligned stepped longitudinal section keyed to `master-house-axonometric.jpg`, `m5`, `m8` and `m9`; resolves straight dogleg (`4.02 × 3.12 m`), `+3.40` bridge clear of `4.20` salon lid, `7.20` hall + clerestory, F `320 mm` slit to single chair stack, G over H, chosen E canopy, wash roof + `5 × 2 m` cistern and greenhouse + high J return. | Flags two measured sightline constraints for P3 layout verification: (1) `J_high` vs. E canopy return (`≤2.65 m` soffit + `J_high` at `(−19.5, 8.2, 5.8)`), (2) F `320 mm` stair well slit stringer clearance. |
| [m3-view-c-reading-glass.jpg](m3-view-c-reading-glass.jpg) | **Unchanged** | Retained intact; record clarified to distinguish displaced ink, travelling rim glint and stationary stone sunlight patch across the walnut-to-limestone inset seam during orbit. | Clear afternoon has no window frame bar at upper left; physical refraction/caustic verified only by G4 controls. |
| [materials-palette-board.jpg](materials-palette-board.jpg) | **Unchanged** | Retained intact; record and [materials.md](../materials.md#observable-visual-order-under-held-light) now declare the observable visual order of wax, cut grain, brass, bronze, velvet nap, paper, chalk and wet flags under held light plus tolerable variation. | Never sample RGB or roughness constants from this JPEG. |
| [m6-m7-view-g-h-print-mould.jpg](m6-m7-view-g-h-print-mould.jpg) | **Unchanged** | Retained paired white-on-white study; explicit callout added rejecting the recessed socket-like circles in H and referencing Panel 4 of `hero-assets-orthographic.jpg` for the true projecting `+R8 mm` positive registration bosses. | Native signed relief replaces illustrative palm creases; zero scan derivation. |
| [master-house-axonometric.jpg](master-house-axonometric.jpg) | **Audited & refined (AD-12)** | Regenerated 1-to-1 from [master-house-blockout-full.png](master-house-blockout-full.png): locks true continuous east–west north-facing sawtooth Print Loft bays (zero descending E–W terraces), shallow `160 mm` dark-slate cistern with strictly one flat submerged west edge/step (zero multiple descending steps), crisp straight dogleg stair (`9 × 0.28 + 1.50 m`) + `320 mm` well gap, solid `east 10.4` wall, and SW braced gate on west boundary `x = −6.0`. | Tier 1 drawings + deterministic blockout PNGs retain exact geometric authority; Preferred dressing remains substitutable. |
| [master-house-ground-cutaway.jpg](master-house-ground-cutaway.jpg) | **Audited & refined (AD-12)** | Regenerated 1-to-1 from [master-house-blockout-ground.png](master-house-blockout-ground.png) (`+2.55 m` slice): locks strictly ONE flat submerged west step + flat `160 mm` dark water floor in the `5.0 × 2.0 m` cistern, SW braced gate at `x = −6.0`, solid `east 10.4` wall, and crisp straight dogleg stair (`320 mm` well gap, zero winders). | Pairs with `master-house-axonometric.jpg` and deterministic blockout PNGs for owner QA and engineering orientation. |
| [master-house-blockout-full.png](master-house-blockout-full.png), [master-house-blockout-ground.png](master-house-blockout-ground.png) | **Added (AD-12)** | Deterministic orthographic 3D cutaway renders generated directly by [blockout-generator.py](blockout-generator.py) from canonical coordinates (`controls.mjs`, `construction.md`, `house-plan-section.svg`); hallucination-free geometric truth beside the artistic plates. | Reference geometry only (never a second canonical World); re-run `python3 blockout-generator.py --out-dir .` if Tier 1 coordinates ever change. |
| [architectural-details-shell.svg](architectural-details-shell.svg), [architectural-details-elements.svg](architectural-details-elements.svg) | **Corrected (AD-12)** | Relabelled explicitly as dimensioned construction schematics (**NTS — Not to Scale; exact build dimensions in mm**); updated Panel 4B to a true north–south 2-bay sawtooth section (`2 × 3000 mm`), corrected copper spout drop fall to canonical `800 mm` (`0.404 s`), SW gate to `x = −6.0 (y = 0.22…1.62)`, View F `320 mm` slit to the stair well gap (`x = 12.80…13.12`), and cistern to strictly one submerged west step. | Dimensioned schematics only (read mm numbers, never measure printed scale); paired with [builder-guide.md](../builder-guide.md). |
| [m9-view-j-winter-garden.jpg](m9-view-j-winter-garden.jpg) | **Replaced (AD-10)** | Reconciled to canonical courtyard orientation: austere dark-iron-and-glass gable on whitewashed brick plinth, horizontal espalier pear + crisp red linen graft tie, bare adjacent bay with terracotta pot, and **one** single `5 × 2 m` east-west cistern running perpendicular away from the greenhouse toward the house with short dull-zinc wash roof on its east lip and dry south stone walk leading straight to the warm salon arch (eliminating the contradictory parallel canal and continuous glazed gallery walls). | Modest 2-storey neighbouring Parisian roofline visible beyond the far garden wall is distant urban context only (non-committed). |
| [m5-view-d-f-stair-bridge.jpg](m5-view-d-f-stair-bridge.jpg), [m8-view-i-water-table.jpg](m8-view-i-water-table.jpg) | **Preserved (AD-10 audit)** | Audited and retained unchanged as Tier 2 mood studies geometrically governed by [house-plan-section.svg](house-plan-section.svg) (excluding lancet motifs, ivy walls and multi-storey apartment blocks). All other AD-8/AD-9 plates (`m1-*` through `m4-*`, `m6-m7`, `comp-*`, `vocab-*`) audited and preserved intact; slight trestle-angle perspective drift in `m1-view-e-court-reverse.jpg` documented as acceptable artistic perspective variance. | Anchored to accepted Biskiq captures as M1–M8 close per cumulative visual continuation. |

## Index of retained plates and companion drawings

| File | Tier | Milestone(s) | World location / View | Size | Primary role |
| --- | --- | --- | --- | --- | --- |
| [house-plan-section.svg](house-plan-section.svg) | Tier 1/2 (Scaled companion) | M1–M11 | Whole plot (`36.4 × 14.4 m`) | `19.8 KB` | Joined scaled plan and aligned stepped section keyed to master, M5, M8 and M9; sightline clearances |
| [architectural-details-shell.svg](architectural-details-shell.svg) | Tier 1/2 (Schematic · NTS) | M1–M11 | Piers, Salon, Arch, Roofs | `15.4 KB` | Dimensioned NTS schematics (mm): piers, dado/cornice/fillet, M4 glazing/shutter, N–S sawtooth & `800 mm` copper spout |
| [architectural-details-elements.svg](architectural-details-elements.svg) | Tier 1/2 (Schematic · NTS) | M1–M11 | Gate, Bridge, Stair, Cistern | `15.1 KB` | Dimensioned NTS schematics (mm): `x=−6.0` gate, `95 mm` bridge guard, dogleg stair + `320 mm` well gap, single-step cistern & junctions |
| [master-house-blockout-full.png](master-house-blockout-full.png) | Tier 1/2 (Deterministic 3D) | M1–M11 | Whole plot (`36.4 × 14.4 m`) | `29.8 KB` | Deterministic full cutaway blockout from `blockout-generator.py` (`AD-12` hallucination-free geometric reference) |
| [master-house-blockout-ground.png](master-house-blockout-ground.png) | Tier 1/2 (Deterministic 3D) | M1–M11 | Whole plot (`+2.55 m` slice) | `22.3 KB` | Deterministic ground-floor cutaway blockout from `blockout-generator.py` (`AD-12` geometric reference) |
| [master-house-axonometric.jpg](master-house-axonometric.jpg) | Tier 2 (Authoritative overview) | M1–M11 | Whole plot (`36.4 × 14.4 m`) | `142.9 KB` | Reconciled whole-house cutaway axonometric locked 1-to-1 to `master-house-blockout-full.png` (`AD-12`) |
| [master-house-ground-cutaway.jpg](master-house-ground-cutaway.jpg) | Tier 2 (Authoritative overview) | M1–M11 | Whole plot (`+2.55 m` slice) | `112.4 KB` | Companion ground-floor plan cutaway locked 1-to-1 to `master-house-blockout-ground.png` (`AD-12`) |
| [m1-view-b-sunlit-bay.jpg](m1-view-b-sunlit-bay.jpg) | Tier 2 (Execution-grade) | M1 | Salon from north threshold · **View B** | `115.9 KB` | Registered M1 primary target: stool, sun wedge, loose key-action trestle, `220 mm` sill |
| [m1-view-e-court-reverse.jpg](m1-view-e-court-reverse.jpg) | Tier 2 (Execution-grade) | M1 | Dry pear court looking east · **View E** | `152.1 KB` | Registered M1 reverse target: same stool, wedge, finished trestle back, bare court |
| [m1-lighting-alternatives.jpg](m1-lighting-alternatives.jpg) | Tier 2 (Execution-grade) | M1 | Salon west bay · **View B** | `128.2 KB` | Held-framing, held-exposure triptych (clear sun / physical shutter / overcast) |
| [m2-metre-under-hand.jpg](m2-metre-under-hand.jpg) | Tier 2 (Execution-grade) | M2 | Salon northeast corner (`0.3 m`) | `184.8 KB` | `28 mm` three-leaf pierced rail, stopped corner, luminous brass lip, matte wine velvet |
| [m3-view-a-interval.jpg](m3-view-a-interval.jpg) | Tier 2 (Approved target) | M3, M10 | Entry gallery → Salon · **View A** | `135.9 KB` | Hero opening target: bronze fingertips, dark interval, open mahogany lid, round stool, open arch |
| [m3-view-c-reading-glass.jpg](m3-view-c-reading-glass.jpg) | Tier 2 (Approved target) | M3, M10 | West window ledge · **View C** | `146.0 KB` | Displaced ink, travelling highlight and stationary stone patch across inset seam |
| [m4-view-e-rainy-dusk.jpg](m4-view-e-rainy-dusk.jpg) | Tier 2 (Approved target) | M4, M10 | Court canopy → Salon in rain · **View E** | `146.6 KB` | Registered rainy dusk target: single lower pane + cheeks + transom, short canopy, broken reflection |
| [m5-view-d-f-stair-bridge.jpg](m5-view-d-f-stair-bridge.jpg) | Tier 2 (Concept mood) | M5 | East hall & stair slit · **Views D, F** | `107.5 KB` | Vertical compression/release, `+3.40 m` bridge underside, stair slit mood (keyed to plan/section) |
| [m6-m7-view-g-h-print-mould.jpg](m6-m7-view-g-h-print-mould.jpg) | Tier 2 (Concept target) | M6, M7 | Upper print loft & lower shop · **Views G, H** | `103.6 KB` | Paired white-on-white convex paper vs. concave chalk under same-side rake (bosses corrected on hero sheet) |
| [m8-view-i-water-table.jpg](m8-view-i-water-table.jpg) | Tier 2 (Concept mood) | M8 | Water court coping · **View I** | `177.6 KB` | Broken roof-rib reflection on single ripple, copper lip, enamel jug (keyed to plan/section) |
| [m9-view-j-winter-garden.jpg](m9-view-j-winter-garden.jpg) | Tier 2 (Reconciled target) | M9 | West propagation house · **View J** | `209.5 KB` | Espalier pear with red graft tie, bare bay, single east-west `5 × 2 m` cistern, wash roof & dry walk to salon |
| [materials-palette-board.jpg](materials-palette-board.jpg) | Tier 3 (Material standard) | M1–M11 | Whole house | `152.1 KB` | Shared material family and controlled artistic comparison order under held light |
| [hero-assets-orthographic.jpg](hero-assets-orthographic.jpg) | Tier 4 (Construction sheet) | M1, M2, M6–M7 | Salon, loft, casting shop | `356.5 KB` | Dimensioned (mm) elevations, decisive sections, pivots, grain and `300 mm` inspection callouts |
| [house-furnished-plan.svg](house-furnished-plan.svg) | Tier 1/2 (Furnished plan) | M1–M11 | Whole plot (`36.4 × 14.4 m`) | `13.1 KB` | Committed anchors, Protected Sightline Corridors, Flexible Dressing Pockets (`P1–P8`) & Views `A–O` |
| [house-interior-elevations.svg](house-interior-elevations.svg) | Tier 2 (Wall elevations) | M5–M10 | Salon, Entry, East Hall, Loft | `9.0 KB` | Unfolded wall datums, artwork hang rhythm, calm resting walls & dressing pockets |
| [comp-entry-gallery.jpg](comp-entry-gallery.jpg) | Tier 2 (Preferred dressing) | M5, M10 | Entry gallery → Salon · **View K** | `119.2 KB` | Compressed collector threshold: asymmetric oil studies, slim bench, coat/umbrella |
| [comp-salon-reading-corner.jpg](comp-salon-reading-corner.jpg) | Tier 2 (Preferred dressing) | M10 | Salon SE corner → Hall · **View L** | `125.3 KB` | Listening/reading corner: cognac armchair, side table, unfinished glass, scores, stoneware |
| [comp-print-loft-atelier.jpg](comp-print-loft-atelier.jpg) | Tier 2 (Preferred dressing) | M6, M10 | Print loft (`+3.40 m`) · **View M** | `121.7 KB` | Ascetic north print bed opposite lived-in south repair bench (relocated M1 action, toolbox, rag, canvas) |
| [comp-casting-shop-shelf.jpg](comp-casting-shop-shelf.jpg) | Tier 2 (Preferred dressing) | M7, M10 | Casting shop (`0.00 m`) · **View N** | `163.2 KB` | Grounded stone bench, chalk mould in cradle, pine utility shelf, test blocks & stoneware jug |
| [comp-arcade-garden-return.jpg](comp-arcade-garden-return.jpg) | Tier 2 (Preferred dressing) | M8–M10 | North arcade → Garden · **View O** | `206.9 KB` | Dry limestone arcade with folded chair looking past `5 × 2 m` cistern to working potting bench |
| [vocab-furniture-objects.jpg](vocab-furniture-objects.jpg) | Tier 3/4 (Non-mandatory vocab) | M5–M10 | Whole house | `73.7 KB` | **Vocabulary of possibilities (not a checklist):** furniture silhouettes, toolbox, brass tools, ceramics, art, glass |
| [vocab-room-palettes.jpg](vocab-room-palettes.jpg) | Tier 3 (Non-mandatory vocab) | M1–M11 | 4 house zones | `92.8 KB` | **Vocabulary of possibilities:** room-specific textiles, glazes & expressive colour accents |
| [vocab-traces-of-life.jpg](vocab-traces-of-life.jpg) | Tier 3/4 (Non-mandatory vocab) | M5–M10 | 4 vignettes (`0.5–1.0 m`) | `175.5 KB` | **Vocabulary of possibilities:** unfinished drink & score, toolbox & rag, entry coat & canvas, potting edge |

## Joined plan and stepped section companion

### `house-plan-section.svg` — Whole-house spatial and sightline reconciliation

![Joined plan and stepped section companion](house-plan-section.svg)

- **Purpose & keyed plates:** Authoritative joined plan and aligned stepped longitudinal section (`36.4 × 14.4 m`, east `−20…+16.4`, north `0…+14.4`) keyed directly to `master-house-axonometric.jpg`, `m5-view-d-f-stair-bridge.jpg`, `m8-view-i-water-table.jpg` and `m9-view-j-winter-garden.jpg`.
- **Resolved architecture:**
  - **Concealed straight dogleg stair (M5):** `4.02 × 3.12 m` envelope inside east stair house (`east 10.4…16.4, north 0…8.4`), starting at `north 6.20`, turning at half-landing (`+1.70 m`, `north 2.18…3.68`, optional non-structural curved apron at turn in side light), returning to `+3.40 m` east landing (`20 × 0.17 m` rises, `w = 1.40 m`, `g = 0.28 m`, `gap = 0.32 m`, `≥2.10 m` clear headroom, zero winders).
  - **Bridge & east hall (M5):** `+3.40 m` flat floor Region across `east 6.4…10.4, north 6.25…7.85`, landing west over the gallery clear of the `4.20 m` salon lid; `7.20 m` east hall with high east clerestory above the `5.20 m` stair-house roof; `95 mm` three-leaf pierced guards.
  - **North range (M6–M7):** Two storeys only — print loft G (`+3.40 m`, north sawtooth light) aligned directly over casting shop H (`0.00 m`).
  - **Courts, cistern & greenhouse (M4, M8, M9):** Gallery arcade (`north 6.0…8.4`), chosen E short west canopy return (`x = −6…−4, north = 2.40…6.00`, soffit `≤2.65 m`, slim pier at `(−3.90, 3.26)`), short wash roof overhanging the east lip of the single `5 × 2 m` shallow stone cistern (`0.16 m` deep, dark overflow slot, submerged west step, dry south walking strip), and western gabled greenhouse (`east −20…−14`, ridge `4.40 m`, close espalier pear graft + high J return).
- **Flagged sightline conflicts & measured preferred corrections:**
  1. **`J_high` vs. E canopy return:** A `3.20 m` canopy roof over `x = −6…−4` clips the high oblique `J_high → salon arch` sightline (`y = 2.66 m` at `x = −4`). **Preferred correction:** cap the E canopy return soffit at `≤2.65 m` (`north 2.40…6.00`, slim pier at `(−3.90, 3.26)`) and raise `J_high` to `(−19.5, 8.2, 5.8)`, yielding `+0.13…0.20 m` clearance while keeping the southwest sun beam (`north 1.27` at `x = −4`) unobstructed.
  2. **F `320 mm` stair well slit:** From the half-landing eye (`+3.15 m`, `north 2.90`), the sightline passes cleanly under the `+3.16 m` upper landing soffit to a single ground chair stack at `(13.40, 7.60)`. **Preferred correction if stringers encroach:** if compiled stair stringers narrow the clear slit below `260 mm`, shift the chair stack north to `north 7.90` or widen the well gap to `360 mm` before detailing.
- **Explicit exclusions:** No invented Paris skyline, no second canal/fountain, no third middle workshop storey and no curved stair winders.

### `master-house-axonometric.jpg` & `master-house-ground-cutaway.jpg` — Authoritative whole-house visual overview pair + deterministic blockouts (Tier 2, AD-12)

![Authoritative master house cutaway axonometric](master-house-axonometric.jpg)

![Authoritative master house ground-level plan cutaway](master-house-ground-cutaway.jpg)

- **Purpose & authority (AD-10 / AD-12):** Elevated from Tier 5 to **Tier 2 authoritative whole-house visual overview** for owner QA and engineering orientation across all eleven milestones, paired directly with the hallucination-free deterministic orthographic renders [master-house-blockout-full.png](master-house-blockout-full.png) and [master-house-blockout-ground.png](master-house-blockout-ground.png) generated by [blockout-generator.py](blockout-generator.py) from canonical coordinates (`controls.mjs`, `construction.md`, `house-plan-section.svg`, `house-furnished-plan.svg`). Tier 1 drawings and the deterministic blockouts retain exact geometric authority; AD-9's 3-tier commitment model remains intact (Preferred dressing stays substitutable and non-blocking).
- **Reconciled whole-house geometry & interiors (AD-12):**
  - **Two-storey north range (`0.00 m` / `+3.40 m`):** Lower Casting Shop H (honed stone bench + chalk mould cradle + pine utility shelf) directly beneath upper Print Loft G (`x = −6.0…+10.4, y = 8.4…14.4`) under **two parallel north-facing sawtooth bays** (`2 × 3.00 m` N–S; eave `5.65 m`, ridge `6.75 m`; continuous E–W ridges and vertical `1.10 m` north glazing framed by `~2.8 m` E–W structural bays) — zero descending E–W terraces and zero extra middle floor.
  - **Straight dogleg stair, tall East Hall & Packing Room:** `4.02 × 3.12 m` straight dogleg stair (`9 × 0.28 m` goings + `1.50 m` half-landing, `320 mm` well gap at `x = 12.80…13.12`, zero curved winders) behind a solid `east 10.4` wall, opening onto the `+3.40 m` bridge across the `7.20 m` clerestory-lit East Hall; Packing Room (`x = 10.4…16.4, y = 8.4…14.4`) sits beneath the `+3.40 m` upper east stair-return / store landing under the `5.20 m` east zinc roof.
  - **Warm salon & entry threshold:** Entry Gallery (P1 slim bench, small oil studies) opening into the sunlit Salon with open-lid mahogany grand piano, round turned walnut stool, bronze hand console, and SE cognac armchair + side table (P2) — zero fireplace, sofa or coffee table.
  - **Courts, cistern & winter garden:** North arcade (P7), short west E canopy return (`≤2.65 m` soffit), Pear Court with southwest braced service gate on the **west boundary `x = −6.0` (`y = 0.22…1.62`)**, single `5.0 × 2.0 × 0.16 m` (`2.5:1`) east-west dark-slate cistern with **strictly one flat submerged west step** (`60 mm` below surface; zero multiple descending steps) and `800 mm` copper discharge drop (`flight = 0.404 s`), dry south stone walk, and western gabled iron-and-glass winter garden (P8 potting bench + espalier pear + bare adjacent bay).
- **Reproducible 3D blockout reference:** [blockout-generator.py](blockout-generator.py) deterministically generates [master-house-blockout-full.png](master-house-blockout-full.png) and [master-house-blockout-ground.png](master-house-blockout-ground.png) for spatial reconnaissance and geometric QA; it is a reference tool only and never a second canonical World.

## M1 execution-grade references

**Registered M1 room blocking (adopted across B, E and lighting triptych):**
- **B eye:** `(3.26, 6.54, 1.46)`, `~14°` downward pitch, `48°` vertical FOV (compare stepped-back gallery position at P3).
- **E eye:** `(−4.72, 2.48, 1.22)`, `~45°` FOV (paired camera preserved identically into M4).
- **M1 turned dark walnut stool:** `Ø400 × 450 H`, centred at `(2.55, 3.97)`, skewed `~8°` toward the loose action (`B` signed ratio `−0.276`).
- **M1 floor sun mark:** `(1.90, 3.42)` (`B` signed ratio `−0.436`), sitting cleanly **between** stool and loose action in B and reversing cleanly in E.
- **M1 loose key-action trestle:** `1100 × 400 × 690 H` dark walnut trestle (naturals at `750 mm`), centred at `(1.25, 2.65)` east–west (`B` signed ratio `−0.517`), finished all four sides for E reverse.
- **Explicit later move (M3/M10):** Nothing moves between B and E in M1. When the full mahogany grand piano arrives at `(3.05, 3.65)` (keys north), the loose key-action lifts off to the M6 loft repair bench and the same round walnut stool moves deliberately to `(3.05, 4.30)` (`0.65 m` back from keys, skewed `8°`).

### `m1-view-b-sunlit-bay.jpg` — View B: The last wedge of sun

![M1 View B sunlit bay](m1-view-b-sunlit-bay.jpg)

- **Purpose, milestone & location:** Execution-grade primary target for M1 · Salon seen from shaded north gallery threshold (`3.26, 6.54, 1.46`).
- **Protected artistic qualities:** Narrow dark doorway jamb biting the left edge; calm matte warm ivory lime plaster above flat-panelled satin sage dado (zero upper mouldings); deep splayed pale-limestone open unmullioned west arch on the right with clearly visible `220 mm` stone sill opening onto bare ground-level court and low wall; honey-oak herringbone terminating in a `90 mm` straight oak border and `4 mm` dark walnut fillet; heavy turned dark walnut stool (`Ø400 × 450 H`, collars, stretchers, worn lip) left of centre; `1100 mm` dark walnut trestle carrying only the exposed loose key-action to the right; sharp narrow sun wedge landing cleanly between them.
- **Incidental / excluded generated elements:** Confirm **no** cased piano, **no** bronze hand, **no** chandelier, **no** drapes, **no** wall painting, **no** mullions and **no** extra furniture.
- **Verification required:** E3 inverse-sunlight reachability and full finite penumbra against braced service gate (`calculations.md`); LF5/D1 incident and indirect bounce readings; open → shutter → reopen → repaint → Undo sequence (`first.md`).

### `m1-view-e-court-reverse.jpg` — View E: Reverse from bare court

![M1 View E court reverse](m1-view-e-court-reverse.jpg)

- **Purpose, milestone & location:** Execution-grade reverse target for M1 · Bare dry pear court looking east into the exact same sunlit salon (`−4.72, 2.48, 1.22`).
- **Protected artistic qualities:** Broad cool shadowed pale-limestone pier filling the left third; dry uneven blue-grey flagstones in foreground; bare court; wide open unmullioned stone arch with clearly visible `220 mm` raised limestone sill step; plain warm ivory plaster above restrained flat satin sage dado inside (zero upper wall mouldings); same round turned dark walnut stool left-of-centre; same narrow triangular sun wedge in the middle; credible finished back of the `1100 mm` loose key-action trestle on the right.
- **Incidental / excluded generated elements:** Zero extra chair, zero cased piano, zero upper wall mouldings, zero bushes or drapes.
- **Verification required:** Reverse sightline clearance over `220 mm` sill (`+130 mm` to mark); matched exposure comparison with View B; uncoached recognition of the same stool and trestle.

### `m1-lighting-alternatives.jpg` — View B three-state lighting triptych

![M1 lighting alternatives triptych](m1-lighting-alternatives.jpg)

- **Purpose, milestone & location:** Execution-grade lighting behaviour target for M1 · Salon west bay holding identical B camera, subjects, bare ground-level court, `220 mm` sill and exposure across (L) clear late-afternoon sun, (C) opaque dark timber physical shutter closed flush across arch, and (R) overcast diffuse Parisian sky.
- **Protected artistic qualities:** Distinct, physically grounded tonal and colour-temperature shifts at held exposure — warm golden floor wedge and ceiling bounce in clear sun; deep, calm shadow with cool indirect fill when shuttered (no glowing bevels or orange wash); even cool-neutral diffuse daylight under overcast sky.
- **Residual generated drift (explicitly recorded):** Because each panel uses a narrower vertical 1:3 aspect ratio inside the 16:9 triptych, the dark doorway jamb and turned stool sit slightly tighter to the left panel edge than in the full 16:9 `m1-view-b-sunlit-bay.jpg`. Full-frame B composition follows `m1-view-b-sunlit-bay.jpg`; this triptych governs tonal and colour-temperature progression only.
- **Verification required:** Matched linear irradiance and indirect bounce checks across open, shuttered and overcast states (`first.md`, `qualification.md#studies`).

## M2–M4 salon and court references

### `m2-metre-under-hand.jpg` — M2: The metre under the hand

![M2 metre under the hand craftsmanship detail](m2-metre-under-hand.jpg)

- **Purpose, milestone & location:** Execution-grade close-inspection craftsmanship target for M2 · Salon northeast display case corner at `0.3 m` viewing distance (`(5.05, 5.15)`).
- **Protected artistic qualities:** Crisp dark walnut joinery with real wood grain; luminous slim satin-brass sight edge catching a clean grazing highlight; deep matte wine velvet tray (empty in M2); pierced through-cutouts strictly as **three tapering pointed pear leaves (`28 mm` scale, zero fruit body, zero Gothic arch)** stopping deliberately before the plain dark walnut corner upright to leave a calm uncarved end margin; honey-oak herringbone terminating cleanly into the `90 mm` straight oak border and `4 mm` dark walnut fillet against the satin sage skirting.
- **Asset & material dependencies:** Native Studio parametric repeat (`construction.md#fit-the-four-native-studies`); `wood-walnut-veneer` / directional stock, `metal-brass-satin`, matte wine velvet / restrained WP-2 velour, `wood-herringbone-parquet`.
- **Verification required:** Study 2 (`qualification.md#studies`) — `0.3 m` silhouette deviation `≤0.5 px`, `≥6 mm` retained solid web, end-grain continuity across recut/suppression and detached library copy survival.

### `m3-view-a-interval.jpg` — View A: The interval (replaces `hand.png`)

![M3 View A the interval hero reference](m3-view-a-interval.jpg)

- **Purpose, milestone & location:** Authoritative hero opening still target (`3:2`) for M3 (provisional staging) and M10 (final assets) · Entry gallery looking southwest into salon (`5.38, 5.68, 0.98`, `~34°` vertical FOV).
- **Protected artistic qualities:** Slim dark walnut vitrine carrying the exact M2 vocabulary (luminous satin-brass sight edge, matte wine velvet tray, quiet glimpse of the three-leaf pierced rail below) in the lower-left foreground; dark patinated bronze cast of the left hand resting on velvet with fingertips pointing right; crisp unobstructed dark interval (~1/10 of frame width) separating fingertips from ivory keys; restrained 1840s mahogany grand piano with **genuinely raised open lid and slim prop stick** and clean tapered legs; **same round turned dark walnut stool** from M1 (not a square bench); **completely open unmullioned afternoon arch** at right edge (not a glazed French-door grid); calm ivory plaster above flat sage dado with small Corot landscape in a narrow matte dark ebonized frame.
- **Residual generated drift & custody:** The generated upper frame shows a thin clear glass vitrine return (matching Study 3's separate full-enclosure optical test); primary View A keeps the tray open-backed with zero glass crossing the fingertips. Final bronze cast (`WP-0a`) and open-lid Pleyel (`WP-6`) are **targets** blocked on Factory suspension; M3 stages declared provisional stand-ins under [custody.md](../custody.md#asset-handoff) and [assets.md](../assets.md#the-arrival-in-a).
- **Declared brass treatment (AD-3):** The shipped CC0 opal pendant (`fixture-modern-ceiling-lamp-01`, hash `38f2fd32`, `5,602` tri) has a **dark spun-metal stem**. A **native editable satin-brass stem + opal globe alternative** at the identical mount and single P8 physical point emitter may carry the AD-3 satin-brass intent without modifying any pinned catalogue asset.

### `m3-view-c-reading-glass.jpg` — View C: The reading glass (unchanged)

![M3 View C reading glass optical study](m3-view-c-reading-glass.jpg)

- **Purpose, milestone & location:** Authoritative optical beauty target (`3:2`) for M3 and M10 · Window writing ledge near `(0.95, 2.1, 0.80)` (`1.68, 1.22, 1.13`, `~25°` FOV).
- **Three phenomena separated during an orbit:** During an 8–12 s slow arc around the writing ledge (and a `120 mm` slide), three distinct optical effects must separate visibly without captions:
  1. **Displaced ink line** refracted and broken inside the solid clear optical-glass dome (`~80 mm` across).
  2. **Travelling specular highlight** gliding smoothly across the curved glass rim strictly with camera motion.
  3. **Stationary concentrated sunlight patch** landing on the matte surface **beyond** the paper edge (holding fixed on the stone during an orbit, sliding with the glass during the `120 mm` translation, broadening when roughened and vanishing for the opaque twin).
- **Decisive receiver joint:** Frame the **walnut-to-limestone inset seam** and the **overhanging east paper edge** directly in shot so the stationary concentrated sunlight patch reads unmistakably on the pale matte limestone receiver rather than merging into the white rag paper or being confused with the rim glint.
- **Incidental / excluded generated elements:** Exclude any metal window frame bar at upper left during the clear-afternoon sitting (central arch is completely open). No extra inkwells, pens or bottles.
- **Independent verification required:** **Generated refraction/caustic is NOT physical evidence.** Must pass G4 forward caustic flux (`±10%`), centroid, opaque-twin negative control, `120 mm` slide, roughening and orbit separation (`qualification.md#studies`).

### `m4-view-e-rainy-dusk.jpg` — View E: The last window, rainy dusk (replaces `court.png`)

![M4 View E rainy dusk hero reference](m4-view-e-rainy-dusk.jpg)

- **Purpose, milestone & location:** Authoritative hero closing still target (`16:9`) for M4 and M10 (default visitor edition) · Same paired E camera (`−4.72, 2.48, 1.22`, `~45°` FOV) looking east into the lit salon.
- **Protected artistic qualities:** Registered tightly against dry M1 View E: broad cool shadowed limestone pier at left third; cropped dark underside of the **chosen short west canopy return** (`x = −6…−4, north = 2.40…6.00`, soffit `≤2.65 m`, slim pier at `(−3.90, 3.26)`) sheltering a crisp **dry blue-grey flagstone strip** in the left foreground with a visible drip line transitioning cleanly to rain-darkened uneven wet flagstones under light visible rain; wide limestone arch (`3.20 m` span, `220 mm` sill, `3.80 m` crown, `3.071 m` chord at `2.65 m`) fitted with a **recessed single unmullioned clear lower glass sheet (`~3.00 m`)**, **fitted pale side cheeks**, **clean horizontal transom bar at `2.65 m`** and **fitted glazed upper semicircular segment** (zero vertical mullions, zero drapes); plain ivory plaster above flat sage dado inside; single restrained frosted-opal globe pendant hanging well clear of the raised open mahogany piano lid; **same round turned dark walnut stool** skewed beside the keyboard; tall **broken** amber reflection interrupted cleanly by real stone joints and dry mortar; sparse dark pear branch at upper left and single fallen leaf.
- **Relationship to approach & light:** Preserves the exact paired E eye without shifting north (which would hide the furnished stool behind the jamb) while keeping the southwest sun beam (`north 1.27` at `x = −4`), pear crown and high J return clear (`house-plan-section.svg`). The sheltered visitor approach remains its own Cut.
- **Independent verification required:** Study 4 (`qualification.md#studies`) — shelter query with dry flags beneath glass, independent precipitation-to-zero and lamp-off isolation controls, broken non-mirror wet reflection, and audible zinc/court rain contrast (`sound.md`).

## M5–M9 evolving house mood studies

*Note: Plates `m5-*` through `m9-*` are retained Tier 2 mood studies geometrically governed by [house-plan-section.svg](house-plan-section.svg). Per [Cumulative visual continuation](../art-direction.md#cumulative-visual-continuation), their exact final compositions will be anchored to accepted Biskiq screenshots as earlier milestones close.*

### `m5-view-d-f-stair-bridge.jpg` — Views D & F: East hall, bridge and stair seam (unchanged)

![M5 Views D and F stair and bridge reference](m5-view-d-f-stair-bridge.jpg)

- **Purpose, milestone & location:** Mood study for M5 · East hall (`4 × 8.4 × 7.2 m`, View D at `7.8, 1.24, 1.48`) looking across the compressed shadowed recess toward the `+3.40 m` bridge and east stair house.
- **Protected artistic qualities:** Soane-inspired contrast between compressed shadowed lower recess and clerestory-lit upper void; dark structural underside of the `+3.40 m` bridge; bright slim satin-brass handrail over dark walnut guard.
- **Reconciled geometry (governed by `house-plan-section.svg`):** Replace the generated lancet-like openings with the **`95 mm` tapering three-leaf pear incision** stopped before plain end posts; deliver View F as a dedicated second Cut from the `+1.70 m` half-landing looking north through the **`320 mm` stair well slit** to a single stack of chairs against cool plaster; optional non-structural curved apron may soften the half-landing turn in side light.

### `m6-m7-view-g-h-print-mould.jpg` — Views G & H: White-on-white print and chalk negative (unchanged, boss callout added)

![M6 and M7 paired print and chalk mould diptych](m6-m7-view-g-h-print-mould.jpg)

- **Purpose, milestone & location:** Paired concept target for M6 (upper north print loft at `+3.40 m`, View G) and M7 (lower casting shop directly below at `0.00 m`, View H).
- **Protected artistic qualities:** Exact matched apparent hand size and orientation across both frames; extreme white-on-white tonal restraint on pin-hung cotton rag paper with curled corner and small brass lever stop (G) paired against thick matte chalk in raw pine cradle on lead-grey stone (H); raking light from the **same side** turning a convex embossed ridge (G) into a concave hollow (H).
- **Explicit registration-boss correction:** The two round dimples on the chalk face in this generated plate read as **recessed sockets** and are **explicitly rejected**. Authoritative H geometry is defined in Panel 4 of [hero-assets-orthographic.jpg](hero-assets-orthographic.jpg) and [construction.md](../construction.md#fit-the-four-native-studies): a flat `15 mm` parting flange carrying **two projecting `+R8 mm` positive registration bosses** outside the concave hand hollow, paired with three corresponding knuckles (`K1–K3`) using the independent native signed-relief generator (zero scan derivation).

### `m8-view-i-water-table.jpg` — View I: The missing rib (unchanged)

![M8 View I water table reference](m8-view-i-water-table.jpg)

- **Purpose, milestone & location:** Mood study for M8 · Water court (`east −14 to −6, north 6 to 14.4`) seen from coping height looking east along the single `5 × 2 m` shallow stone cistern (`0.16 m` deep).
- **Protected artistic qualities:** Meditative stillness (zero fountain spectacle); broad pale limestone coping framing dark water; weathered dull-zinc short wash roof with copper lip releasing a single drop; one concentric ripple momentarily breaking a reflected straight roof rib while its real masonry stays still; submerged west step; plain off-white enamel jug; dry south walk back to the salon arch.
- **Reconciled geometry (governed by `house-plan-section.svg`):** **Exclude** tall ivy walls, deep arcade and multi-storey Paris apartment windows; keep the short wash canopy, dark overflow slot and low boundary wall. **Generated ripples and reflections are NOT physical evidence** — must pass finite-depth dispersion, shelf discriminator and drop-to-ring-to-sound proofs (`dynamics.md`, `site.md`).

### `m9-view-j-winter-garden.jpg` — View J: The winter garden and espalier pear (reconciled, AD-10)

![M9 View J winter garden reference](m9-view-j-winter-garden.jpg)

- **Purpose, milestone & location:** Reconciled Tier 2 target for M9 · Western gabled propagation house (`east −20 to −14, north 6 to 14.4`) connecting the close espalier pear graft directly across the water court to the warm salon arch.
- **Protected artistic qualities:** Austere dark-iron-and-glass gable on whitewashed brick plinth; horizontal espalier pear with one crisp small red linen graft tie holding a pale-underside leaf against glass; one deliberately bare adjacent bay with a single plain terracotta pot; **one** single `5 × 2 m` east-west stone cistern running perpendicular away from the greenhouse toward the house with a short dull-zinc wash roof overhanging its east lip; dry south stone walk leading straight back to the warm lit salon arch (matching `master-house-axonometric.jpg`, `house-plan-section.svg` and `comp-arcade-garden-return.jpg`).
- **Incidental / non-committed details:** A modest 2-storey neighbouring Parisian roofline visible beyond the far garden wall is distant urban context only (non-committed). High oblique return `J_high` at `(−19.5, 8.2, 5.8)` remains governed by `house-plan-section.svg` (clearing the capped `≤2.65 m` E canopy soffit).

## Material and hero asset construction references

### `materials-palette-board.jpg` — Shared material standard (unchanged, visual order specified)

![Shared material palette board](materials-palette-board.jpg)

- **Purpose & scope:** Tier 3 whole-house material harmony board (M1–M11). Shows **artistic target relationships only**; never sample RGB or roughness constants from this JPEG (calibrated data lives in [materials.md](../materials.md) and `packages/project-model/src/materials/catalogue.ts`).
- **Observable visual order under held light (sharpest specular catch → deepest matte absorption):**
  1. **Satin brass** (vitrine lip, bridge rail, brass lever) — brightest, tightest warm metallic highlight; flips cleanly from dark to bright across an orbit.
  2. **Dark patinated bronze** (hand cast) — deeper base value than brass with warm, tighter directional sheen strictly along worn ridges and knuckles.
  3. **Rubbed waxed wood edge** (stool pulled lip, loft repair bench echo) — slightly tighter, warmer specular ribbon than the adjacent untouched satin walnut/mahogany face; **cut end-grain** reads visibly darker and more absorbent than long-grain on the same piece.
  4. **Wet blue-grey flagstones** — sharply darkened diffuse value with directional sky/lamp sheen cleanly interrupted by matte dry mortar joints (never a uniform mirror sheet).
  5. **Satin sage enamel** (salon dado) — soft, broad controlled sheen picking up subtle floor bounce without specular glare.
  6. **Dry flagstones & carved limestone** — cool-to-warm mineral mid-matte with crisp reveal shadow edges.
  7. **Warm ivory lime plaster** — quiet, broad matte resting field with subtle trowel variation (never noisy or glossy).
  8. **Heavy ivory cotton rag paper** (G) — brighter, cooler-warm fibrous matte showing relief solely via raking shadow.
  9. **Matte off-white chalk** (H) — deepest mineral matte, slightly cooler/duller than rag paper so embossed paper and chalk negative remain distinct.
  10. **Deep matte wine velvet nap** (vitrine tray) — darkest core value with soft, broad grazing lift that never competes with the bronze silhouette.
- **Tolerable variation:** Minor batch shifts in timber warmth, plaster trowel softness or stone mottling are acceptable provided the **strict ordinal separation** between adjacent rungs above holds in sun, shade and grazing reflection.

### `hero-assets-orthographic.jpg` — Dimensioned native hero construction sheet (replaced)

![Dimensioned native hero asset construction sheet](hero-assets-orthographic.jpg)

- **Purpose & scope:** Tier 4 mathematically exact construction sheet (`1600 × 1000`, all dimensions in `mm`) giving paired elevations, decisive sections, pivot markers (`+`), bearing planes, grain orientation, adjustable parameters and `300 mm` close-inspection criteria for all four native Biskiq subjects:
  1. **M1 round dark walnut stool:** `Ø400 × 450 H`, `36 mm` top, floor-centre pivot, legs at `(±110, ±110)`, `R28` collar (`16.4 mm` radial margin outside collar, `164 mm` clear between parallel collars), constant-radius stretchers, 4 foot planes `≤1 mm` coplanar, grain parallel to single rubbed worn lip.
  2. **M1 loose key-action trestle:** `1100 × 400 × 690 H` dark walnut trestle (`32 mm` solid top with end-grain, `120 mm` inset legs, low longitudinal stretcher between mating shoulders, credible finished back for E), carrying detachable `42`-natural key action (`23.5 mm` pitch = `987 mm` run, naturals at `750 mm`) registered to top-front centre for clean lift-off to the M6 loft repair bench.
  3. **M2 pierced three-leaf vitrine rail & removable tray:** `28 mm` tapering three-leaf pear negative only (zero fruit, zero Gothic arch), `≥6 mm` retained solid walnut web, full blank stopped end margin before plain corner upright, seated slim satin-brass sight lip, solid walnut tray support ledge, removable matte wine-velvet lined tray, open back for View A.
  4. **M7 open-face chalk negative mould in pine cradle:** `300 × 200 × 45 mm` chalk blank on flat datum, `15 mm` clear parting flange with **two projecting `+R8 mm` positive registration bosses** (explicitly correcting the recessed socket-like circles in `m6-m7-view-g-h-print-mould.jpg`), concave hand hollow with three corresponding knuckles (`K1–K3`) paired to G under same-side raking light, inside separate finger-jointed raw pine cradle with open working side.
- **Production route:** All four are **native editable Biskiq constructions** (Studio Forms / parametric repeats / signed relief) — zero external mesh import or Factory dependency required.

## Complete musician-artist house package (AD-9: Preferred dressing & vocabulary)

*All drawings and plates below conclude substantial artistic pre-production (`AD-9`). Architectural datums remain governed by Tier 1 (`estate.svg`, `house.svg`, `house-plan-section.svg`). Furnishings, artwork and tabletop vignettes shown here are **Preferred dressing** or **Non-mandatory vocabulary** — substitutable, deferrable or expandable throughout construction via the [4-point fit guidance](../art-direction.md#three-tier-commitment-model-committed-preferred-dressing--open-creative-opportunities) without blocking milestones or requiring formal amendments.*

### Furnished plan & interior wall elevations (`house-furnished-plan.svg`, `house-interior-elevations.svg`)

![Furnished plan and flexible dressing pockets](house-furnished-plan.svg)

![Interior wall elevations and artwork rhythm](house-interior-elevations.svg)

- **Role:** Maps **Committed** architecture and Class 1 heroes (solid dark ink) alongside **Protected Sightline Corridors** and **Flexible Dressing Pockets (`P1–P8`, dashed ochre)** across every room, plus four unfolded wall elevations (Salon South/East, Entry Gallery, East Hall & `+3.40 m` Bridge, Print Loft South Work Wall) establishing hang heights, dado proportions and calm resting walls.

### Complementary room perspectives (`comp-*.jpg`, Views K–O · Preferred dressing)

- **`comp-entry-gallery.jpg` (View K · Entry gallery threshold, `P1`):** Compressed shaded threshold looking west-southwest into the sunlit salon — asymmetric small personal oil studies (rich Prussian blue and warm ochre), slim dark walnut bench, folded charcoal wool coat and leaned umbrella. *Incidental drift:* none blocking; salon doorway trim and proportions follow compiled `house.svg`.
- **`comp-salon-reading-corner.jpg` (View L · Salon SE reading/listening corner, `P2`):** Tucked cleanly outside Views B and E looking east-southeast toward the East Hall threshold — vintage cognac-leather armchair, small round walnut side table with unfinished amber glass and stacked scores, leaning unframed oil study and smoked blue-grey stoneware vessel.
- **`comp-print-loft-atelier.jpg` (View M · Print loft working atelier, `P5`):** Pairs the pristine north sawtooth print bed (left) with the lived-in south repair bench (right) carrying the relocated M1 loose key-action, open dovetailed wooden toolbox, dark ink jars, indigo wiping cloth and unfinished canvas turned half-to-the-wall. *Incidental drift:* exclude the small Paris window roofline at the far gable end (actual loft west gable faces the house's own water court/roofs).
- **`comp-casting-shop-shelf.jpg` (View N · Lower casting shop & shelf, `P6`):** Dim, grounded `0.00 m` shop directly under G — honed lead-grey stone bench with chalk mould in its raw pine cradle, linen cord and wooden calipers, backed by an oiled pine utility shelf holding stacked plaster blocks, stoneware jug and brass tools. *Note:* M7 registration bosses follow Panel 4 of `hero-assets-orthographic.jpg` (`+R8 mm` projecting bosses).
- **`comp-arcade-garden-return.jpg` (View O · North arcade & winter garden return, `P7–P8`):** Looking west along the dry limestone arcade past a folded wooden garden chair toward the single `5 × 2 m` east-west stone cistern, short zinc wash roof and winter-garden potting bench (terracotta pots, red linen twine, watering can) beside a deliberately bare adjacent bay. *Incidental drift:* exclude the upper background building windows above the garden wall.

### Design vocabulary boards (`vocab-*.jpg` · Non-mandatory vocabulary of possibilities)

*Explicitly non-mandatory: these three boards illustrate compatible silhouettes, material accents and lived-in density so construction and sourcing know what belongs in the house — zero obligation to produce every depicted item.*

- **`vocab-furniture-objects.jpg`:** Compatible silhouettes for lounge armchairs (worn cognac leather / charcoal linen), turned walnut side table, slim gallery bench, dovetailed wooden joiner's toolbox, small brass calipers & tuning fork, hand-thrown stoneware vessels, framed/unframed oil studies and hand-blown glassware. Verified sourcing leads live in [assets.md](../assets.md#commitment-tiers-and-practical-sourcing-scan-ad-9).
- **`vocab-room-palettes.jpg`:** Expanded 4-strip room colour, textile and glaze vocabulary showing how the low-chroma mineral/timber shell welcomes localized expressive accents (Prussian blue, warm ochre, cognac leather, wine velvet, charcoal wool, indigo wiping linen, oxidized copper, terracotta and red linen graft twine).
- **`vocab-traces-of-life.jpg`:** Four `0.5–1.0 m` lived-in vignette studies — (TL) Salon side table with unfinished amber glass & annotated score, (TR) Loft bench with wooden toolbox, brass calipers, ink jars & indigo rag, (BL) Entry bench with folded coat, umbrella & leaning oil study, (BR) Winter garden potting edge with shears, red linen twine & terracotta pot.

## Superseded exploratory plates and real-world precedents

### Superseded exploratory plates (retained for history only)

| File | Status | Retain | Reject / superseded by |
| --- | --- | --- | --- |
| [../hand.png](../hand.png) | **Superseded exploratory concept (Tier 5)** | Low eye height, bronze-to-keys interval intuition, warm late-afternoon grazing mood. | Reject Corinthian pilaster capital, baroque gilt painting frame, carved baroque piano legs, and glass wall cutting across fingers. **Superseded by `m3-view-a-interval.jpg`.** |
| [../court.png](../court.png) | **Superseded exploratory concept (Tier 5)** | Cool-left-third arcade pier, warm-interior-in-cool-dusk reversal, broken amber wet reflection. | Reject triple vertical window mullions, crimson tasselled opera drapes, 3-globe baroque chandelier and wall-base bushes. **Superseded by `m4-view-e-rainy-dusk.jpg`.** |

### Real-world visual precedents (Tier 6, reference only)

External links below are studied for real-world proportion, anatomy, craftsmanship and lighting only. No image bytes are copied into this repository, and no tracing, mesh derivation or historical claim is authorized.

| Precedent | Source & rights status | Artistic lesson for *The Absent Hand* |
| --- | --- | --- |
| Clésinger plaster cast of Chopin's left hand (`D 89.178`) | [Paris Musées / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Moulage_original_de_la_main_gauche_de_Chopin,_D_89.178.jpg) (reference only; no derivation rights) | Wrist cut plane, individual fingertip weight and negative space between fingers in View A. |
| Bertrand Benoit, *Baron Haussmann* | [Bertrand Benoit](https://bertrand-benoit.com/blog/baron-haussmann/) (copyrighted editorial reference; link only) | Hierarchy of quiet painted moulding, broad resting fields and single-edge specular reads in B and C. |
| Sir John Soane's Museum, Breakfast Room | [Soane Museum Conservation Trail](https://www.soane.org/sites/default/files/downloads/conservation-trail-soane-museum.pdf#page=5) (reference only; link only) | Threshold compression opening into overhead clerestory brightness in View D and reversal at View E. |
| Jean-Baptiste-Camille Corot, *Ville-d'Avray* (ca. 1870) | [The Metropolitan Museum of Art](https://www.metmuseum.org/art/collection/search/435988) (Open Access Public Domain lead; unverified intake) | Tonal restraint and atmospheric pond/sky/branch harmony for the single framed salon landscape (P9 Artwork). |
| 1842 Pleyel Grand Piano | [Philharmonie de Paris](https://deneb.philharmoniedeparis.fr/uploads/documents/NPA-06-03-20h-Salon-Chopin.pdf#page=8) (reference only; link only) | Restraint of mid-19th-century Parisian mahogany casework, tapered legs and open-lid proportions. |
