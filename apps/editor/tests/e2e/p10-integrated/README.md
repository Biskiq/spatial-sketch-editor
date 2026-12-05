# T2 P10 integrated acceptance evidence

Status: **integrated acceptance ready for owner adjudication** (PR #535 remains draft/unmerged; #405 remains open). The baseline target is the P8 merge on `main` (`16d411444e68ea7f0dadce93ce615cfa39251cdb`), reconciled with `origin/main` through `178b323de` (including T1 `ML0–ML9` and P9). The gallery specimens were authored from New project in the signed-in World UI on the isolated local stack.

## Reproduce the creator witnesses

1. Gallery A. In Plan → Build → Walls → Box, draw the ground enclosure. Draw and
   finish a snapping Line between its opposite walls. Index lists two rooms
   (20.9 and 13.2 m²). The divider Card names Room 1 and Room 2 separately. Add a
   level above from the Level menu. The upper box encloses 16.5 m² on Level 1
   at 3.00 m. Save to Cloud, then rename. Rename and Delete appeared after
   the initial Save acknowledgment.
2. In 3D, select Overcast → Dusk → Overcast. Apply Riso and use Previous to
   return to Overcast. Select Clay → Flat colour → Natural. Save and reload.
   Both levels and Overcast survived. Inspect at 1440 × 900, 1024 × 768 with
   Index and 820 × 1180. The built-in browser's portrait check was size-only.
3. Generate the asymmetric inputs with the command below. Import colour,
   OpenGL normal, ARM and a separate roughness. The
   import blocked on two competing roughness sources and offered ARM G and
   separate R. Pick ARM G and register as P10 Asymmetric Glaze. In Living Plan,
   arm it from Library, paint Room 1's floor, and save to My library. The project
   Card reported three image files and the private shelf showed one saved item.
4. Gallery B. Draw and save an independent 35 m² room. Open the private Finish
   Detail → Customise, click the floor to retarget, then cancel. Save stays
   acknowledged and focus returns to Library. Reopen the draft, select Painted,
   target the floor and apply once. Screen capture shows a tiled grey pattern.
   Undo clears it and changes the captured PNG from 68,225 to 61,831 bytes.
   Redo and Save preserve the accepted floor.
5. From New object, draw a Box on the Studio mat. Use its Card’s subject menu to
   Save to My Objects. In Gallery B, insert the saved Form through that shelf.
   Deselect it, arm the private Finish using Paint → Browse all → My library.
   A first Stage click on Shape replaces its plaster with the coloured mapped
   Finish. Use Larger pattern on Shape. Its accepted mapping override is
   `[2, 2]` metres. The independently applied floor and the source Library
   card still report 1 m. Gallery B saves distinct Finish instance ids.
6. In Gallery A, use Import artwork with the same 128 × 128 source image. Plan
   refused placement with “Switch to 3D to place Artwork.” Hang in 3D, then pick
   the image from Project artwork and hang a second instance. Apply Gallery
   frame and Walnut, then change the right crop edge twice with ArrowLeft and
   Apply. Light it creates an ordinary Spot with Shadow off. Save, capture a
   View in Experience and Add to Guide. Save and take the one-stop guided tour.
   The detached scene shows both images, the framed spotlight and the painted
   floor without Stage selection marks. Accepted source holds the same artwork
   asset id and 1 m width on both, with Trim only on the framed instance.

## Repeat the browser instrumentation

Use the isolated local developer stack, with the existing automatically signed-in
developer account. Run from the repository root with the observed local port.
The script is read-only against authored source. It checks the app's initialized
renderer, accepted document digest, browser touch properties, and a trusted tap
with Index-open outcome. It uses P8's Chromium Metal flags and navigator GPU
override for the fallback. It writes the accepted envelope and screenshot evidence
to the requested directory. The two project IDs below are from the original run.
Preview mode accepts a newly authored Gallery A ID. The cold regression mode requires the
preserved Gallery B envelope and its three project asset contents on the stack.

```sh
node apps/editor/tests/e2e/p10-integrated/make-inputs.mjs /tmp/biskiq-p10-inputs
node apps/editor/tests/e2e/p10-integrated/inspect-stage.mjs http://localhost:5175 project:f59cec66-deba-4d06-a970-de0ebaa440fa /tmp/biskiq-p10-gallery-a preview
node apps/editor/tests/e2e/p10-integrated/inspect-stage.mjs http://localhost:5175 project:a1eb217c-88c5-4d3c-9c24-bd82fa1f9223 /tmp/biskiq-p10-gallery-b block-library
```

## Inventory checkpoint

Rows below with outstanding work remain open in the gate ledger. A local pass
applies only to the named witness. Physical iPad, battery, and full device
performance matrix are unmeasured outside the gate. Prior reports retain their
original scope and build. No product defect disposition is inferred from missing
current-head evidence.

| Inventory | Integrated §7 status | Individual slice control (distinct) | Owning authority |
| --- | --- | --- | --- |
| QA1, QA2a, QA2b | **QA1 Pass** (`p10-repair-witnesses.json`, WebGPU + WebGL2): cold boot refusal names the missing image and blocks the Stage; wrong bytes are a **real server `422 image_mismatch`** (no `/repair` interception is installed for the cold scenario); the exact original restores to 200; live 503 Drawer (`Room 1 · Floor`, Room 2 excluded) with failed Retry; live Relink wrong bytes → real 422, exact bytes → clean Save; `Replace` and `Use colour` visibly change the render (ΔE00 `21.3` / `38.6`, not asserted equal to the healthy chart); the measured restoration is Retry/Relink (ΔE00 `4.2`, ink `0.429` vs baseline `0.434`); healthy rows answer `200 {replaced:false}`. Fault provenance records 0 intercepted contract responses; only the transient outage is injected (503 at the asset GET). `finish-associations.ts` now reads the typed `materialDefinition` and `materialImageIndex` instead of a synthetic `def.maps`. QA2a/QA2b model UV/role browser matrix open | Focused P1 repair/card/align unit suites passed (`appearance-issues.test.ts` 26/26, `project-texture-scope.test.ts` 40/40) | [P1](https://github.com/Biskiq/spatial-sketch-editor/pull/461), Assets |
| QA3 | Pass (`p10-qa3-and-journey.json`): `Show files (4)` disclosed `P10_disp.png` (`Not used` / `refused`), OpenGL normal registered `+Y`, clean 3-image separate registration (`pinnedTextures: 3`), and the `nor_dx` path independently **detected** `DirectX (−Y)` from the file name and persisted convention `-Y` (`acceptedNormalImage: sha256-72aa…`, material `sha256-3620…`) | Packed collision and resolved 3-image import in Gallery A | P1/P2 |
| QA4a, QA4b, QA5 | Open (full changed/scrolled fields, World oracle, Light Card matrix) | — | [P2](https://github.com/Biskiq/spatial-sketch-editor/pull/464), Renderer |
| QA6 | Partial pass / open (first Save observed; failure/retry matrix open) | — | Cloud/P1 |
| QA7 | Retained criteria / open full private fallback sweep | — | P2 |
| QA8, QA9 | **QA9 Pass** (`p10-qa3-and-journey.json`): signed-in Import Accept and Shift-pick keep the Library open with `data-library-intent="paint"`; with the shelf open a Stage press at `(1380,763)` authors a Finish on the visible right-hand Wall side (`shelfOpenAtPress:true`, press label `Save changes`), and a single Undo returns `Saved`. QA8 touch/stale-target outcomes retain their earlier scope | — | P2 |
| QA10 | **Pass** (`p10-integrated-fixtures.json`, WebGPU + WebGL2): Exhibition A off-lid refusal, Undo, repeat, Group Duplicate (`entitiesA: 4`), Save to My Objects, Project B reinsert from My Objects, A/B independence (A digest unchanged), in-session Preview and post-insert Preview identity, and cold reopen all pass on both backends (cold-reopen Preview reports the requested backend and zero Stage marks) | P8 slice control `p8-stage/run.mjs` passed on WebGPU and WebGL2 (`p8-stage-results.json`) | [P8](https://github.com/Biskiq/spatial-sketch-editor/pull/534) |
| QA11, M7 | **Pass** (`p10-qa3-and-journey.json` & `#536`): `#536` cold-load Living Plan passed on WebGPU/WebGL2 × desktop/portrait-touch. QA11 now compares a **cold-reopen baseline with the post-deletion cold reopen at the same camera**: restored chroma `0.2075` equals the cold baseline on both backends (`deltaE00: 0`), the destination still reads all 6 project assets, and the reopened page's Library GET is intercepted and fulfilled as 503 (1 requested / 1 blocked) | — | [P3](https://github.com/Biskiq/spatial-sketch-editor/pull/465) |
| QA12 | **Pass across all 4 representative presets (`overcast`, `daylight`, `dusk`, `studio`) + E7 oracle** (`p10-matched-fidelity.json`, `p10-e7-world-oracle.json`, WebGPU + WebGL2, **zero** Dusk exclusions and **zero** `/project-assets/` 404s). All four Sky presets are compared across Stage, Detached Preview, and Prepared Gallery at matched View 1 pose (`1440×900`, pose error `0 m`, forward dot `1`, projection screen-term delta `0`, `preparedEnvironmentGlobal: false`, zero build failures/stale results). Overcast: `maxComparableDeltaE00: 0.3669`, `maxBackendDeltaE00: 0.0966` (within `0.551` Sky control; floor patches `0.1343` / `0.1936`). Daylight: `maxComparableDeltaE00: 0.6141`, `maxBackendDeltaE00: 0.6141` (passes `≤ 2.0 ΔE00`; `0.0631` above `0.551` historical Sky control; floor patches `0.0366` / `0.0539`). Dusk: `maxComparableDeltaE00: 0.0238` (`paintedFloorChart: 0`, `room2UnpaintedFloor: 0.0234` WebGPU / `0.0238` WebGL2, resolved via `StageMatGround.svelte` depth layering; `Preview vs Prepared: 0` across all 8 patches). Studio (canonical 3D Studio/Paper neutral-light reference): `maxComparableDeltaE00: 0.0158`, `Preview vs Prepared: 0`. E7 World-vs-Stage (`daylight`, `overcast`, `dusk`, `studio`, `accepted`, `preview-before-acceptance` × `interior`, `exterior`, `ambiguous`) and neutral metals (`finish`, `imported-standard`, `imported-physical`) pass with `0` violations (`deltaE00 <= 2.0`, `0` changed neutral pixels) on both backends | — | Renderer |
| UX1, UX2 | Open (full paired U6 and earlier residuals) | — | P2 |
| UX3 | Open regression (`#374`): this head captures the editor matrix at `1440×900`, `1024×768` with Index and `820×1180` coarse (`p10-u6-witnesses.json`, with 37/38 controls ≥44 px and no horizontal overflow) plus the `light-and-sky-ux` and `appearance-ux` prototypes; `p10-responsive-and-qa3.json` retains its original scope. Studio Outline overlaps strip/dock at `800×600` ([#374](https://github.com/Biskiq/spatial-sketch-editor/issues/374)) | — | T5/P2 |
| UX4, UX5 | Partial pass / open (draft cancel, focus return, Undo observed; shared/just-this and full tool coverage open) | — | P2/Stage |
| UX6, UX7 | Known accepted boundary (resource reclamation) / open (safe removal & catalogue tooling) | — | Resources/Cloud, P2 |
| Renderer inventory R1, R8 | **Pass** (`p10-e7-world-oracle.json` + `p10-p5-reflection-current.json`, WebGPU primary + WebGL2 fallback, `violations: []`): E7 World-vs-Stage + neutral metals, Overcast/Daylight/Dusk/Studio persistence and Sky keyboard time + Undo in Gallery A, plus recovered `industrial_wall_sconce/probe-stripped.glb` (`97ee7ada…`, `2,384,916 B`) P5 reflection probes (`chart.ts`, `inspection-parity.ts`, `mounted.ts`) | Historical `p5-webgpu-prepared.json`, `p5-webgl2-prepared.json` retained | [P5](https://github.com/Biskiq/spatial-sketch-editor/pull/518), [P5b](https://github.com/Biskiq/spatial-sketch-editor/pull/523), #361 |
| Repair-state R2, Download R3, R7 | **Pass for the cold byte-mismatch drawer**: real `422 image_mismatch`, named refusal, exact-byte restore, blocked Stage (`p10-repair-witnesses.json`, both backends). R3 download matrix and R7 full sweep remain open | P6 slice controls `p6-stage/run.mjs` (`p6-stage-results.json`) and `run-353a.mjs` (`p6-353a-results.json`, `orbitDelta: 0`) passed on WebGPU and WebGL2 | [P6](https://github.com/Biskiq/spatial-sketch-editor/pull/519), T1 |
| R4, R5, R6 | **Pass** (`p10-integrated-fixtures.json`, WebGPU + WebGL2); Street Lamp 02 deferred | P7 (`p7-stage-results.json`) and P8 (`p8-stage-results.json`) slice controls passed on WebGPU and WebGL2 | P7/P8 |
| R9 | **Pass** (`p10-qa3-and-journey.json`): all non-canvas DOM is hidden and the full Stage drawing canvas is captured on the painted Wall face, so the measured patch is Finish pixels, not tray chrome. Natural chroma `0.166`; Clay ΔE00 `28.43`, Flat colour ΔE00 `34.05` with pattern fully flattened (`naturalStdLuma 0.0342 → 0`, edge energy `0.009 → 0`), Riso ΔE00 `52.22`, Previous restores the accepted natural state at the same camera (ΔE00 `0`, captured before Save), and Finish source/resource bytes are unchanged (`noSourceRewrite: true`) | — | T2/P5 |
| M1, M2 | Pass — **same record as QA3**, not a second witness: 3-image import and `nor_dx` registration are the `p10-qa3-and-journey.json` QA3/QA3-DirectX entries | P7 slice control `p7-stage/run.mjs` (`p7-stage-results.json`) verified optical Glow/Cutout on WebGPU and WebGL2 | P1/P2/[P7](https://github.com/Biskiq/spatial-sketch-editor/pull/526) |
| M3 | **Pass** (`#537`, `finish-align.test.ts` + `p10-u6-witnesses.json`): the Align intent now declares typed `capturedInputs: []` and `allocatedIds: []`, so Floor Align commits. U6 Row 11 previews `0.04 → 0.05`, keeps the accepted alignment after keyup and Save (`offsetMeters: [-0.01, 0]`), states no refusal, and Escape closes the overlay | — | [P4](https://github.com/Biskiq/spatial-sketch-editor/pull/514), T1 |
| M4, M5, M6 | Known accepted boundary / open (native Form face lineage, decals/graphs, delivery expansion) | — | T5, T1, Resources |
| A1, A3 | Pass (Gallery A): two hangings share one source, one trimmed/framed, ordinary Spot in detached Preview | P9 slice control `p9-artwork/run-independent.mjs` (`p9-artwork-results.json`) passed on WebGPU and WebGL2 | [P9](https://github.com/Biskiq/spatial-sketch-editor/pull/532) |
| A2, A5 | Integrated Gallery A direct click swept without centering Artwork (`artwork353b`) | P9 slice control `p9-artwork/run-independent.mjs` (`p9-artwork-results.json`) passed `#353-B` 10-witness hit ordering, transparency pass-through + Retry, and 40-image shelf on WebGPU and WebGL2 | P9 |
| A4 | Known accepted boundary / open (one-stop Guide observed; interpretation & prepared parity open) | — | T1/T3/T4 |
| C1–C12 | Partial pass / open (two-storey Gallery A Layout 13/Scene 16 + raised datum `raised-datum.json`; claim/cover, cuts, void open) | — | [T1 ML8](https://github.com/Biskiq/spatial-sketch-editor/pull/531), T2 |

U6 row coverage (`p10-u6-witnesses.json`, WebGPU, `failures: []`): **Rows 1, 2, 5, 7, 8,
10 and 11 pass; Row 3 is not applicable, and Rows 4 and 6 pass only their stated
note/relief checks.**
Row 1: the Form Card names `Painted Plaster`, renders its tile,
carries Favourite/Save/Edit/More, a keyboard walk reaches its own rows, Swap changes it to
`Oak Veneer` with one changed affordance, and one Undo restores `Painted Plaster` and
`Saved`. Row 2: a standalone open Line Wall is painted on its Left side (`P10 U6 Glaze`),
the Card lists both sides, opens the bare Right side (`Right side No Finish here yet. Paint
a material first.`), and a Library Swap offers 20 candidates and applies `Oak Veneer` to the
painted side as one authored change. (The closed Box rooms correctly refuse one-run Align;
the open Line Wall is the admitted Wall surface.) Row 10: the open Line Wall's Align opens with its grid and both handles, keyboard nudge
moves the readout `0.25 → 0.26`, the arrow keyup commits and marks the project dirty, Save accepts the alignment,
Escape closes the overlay, and one Undo returns the pre-Align accepted alignment (document
values: before `null`, after `offsetMeters: [-0.01, 0]`, after Undo `null`). Rows 3–8: Compare off/on by keyboard doubles
the split (`33.31`), grazing and three map rows render, Reset all returns `Same as the
original material` with `Saved`, and the editor scrolls without horizontal overflow; Row 3's
model-mapping refusal is not applicable because this specimen has no imported model, Row 4
records its light-note string, and Row 6 records the Relief row. Row 11: Floor Align keeps focus through its preview
(`0.04 → 0.05`), keyup commits, Save persists `offsetMeters: [-0.01, 0]`, no refusal is
stated, and Escape closes. The product fixes are the typed Align intent (#537) and the
align-session adoption of an accepted commit. Responsive captures cover 1440×900,
1024×768 with Index and 820×1180 coarse pointer (Material Editor: 28/37 controls ≥44 px,
no horizontal overflow), with the paired `light-and-sky-ux` and `appearance-ux` prototypes.
Rows 12–15 and the repair rows retain their earlier witness status below.

Keep #405 open. The historical #453 evidence, accepted designs, and owner sign-off on both #353 dispositions (`p6-353a-results.json` for #353-A and `p9-artwork-results.json` for #353-B) are required for retirement. T4 activation remains bounded by
`prepared-reader-required`. Both the P5 prepared fixture (`p5-webgpu-prepared.json`, `p5-webgl2-prepared.json`) and the matched Gallery A Prepared vs Detached Preview comparison (`p10-matched-fidelity.json`) passed on WebGPU and WebGL2 with zero build failures and zero stale results.

## Gallery B cold colour-map regression and correction

Gallery B uses the Studio-authored Shape, a native Form. In Living Plan, the
first stroke directly from My library turns Shape from plaster to the
asymmetric colour chart. Larger pattern changes the effective scale from
1 m to 2 m and the chart remains visible in that session. Save and full
reload. In Living Plan, the floor still shows its edited greyscale pattern,
but Shape is solid grey. Its Card still names the second Finish, reports
three image files, and shows 2 m. Smaller pattern after reopen changes the
visible Card reading to 1 m while Shape stays grey. A new first stroke from
the same saved item immediately displays the colour chart again. A following
Larger pattern operation still displays it. These last control edits were
left unsaved to preserve the failing revision.

The accepted Scene binds Shape to its own imported Finish instance and
contains the 2 m override. The Resources unit retains a colour-map role
and a destination texture record pinned to the same source hash as Gallery A.
WebGPU and forced WebGL2 cold Stage captures show the grey Form. An ordinary
built-in browser reload without request interception also reproduced it.
This was the baseline cold-load failure reported to P3 and the shared Finish renderer.

The destination’s three accepted project asset content URLs all returned
HTTP 200 with exact byte counts and SHA-256 values in fresh WebGPU desktop
and portrait contexts while Library reads were denied. A browser request
after capture proved the denial was active. The failure also reproduced
with normal Library access in the built-in browser. This separates the
observed missing colour from a missing project asset response. The accepted source was preserved throughout diagnosis and correction.

The initial Gallery A WebGL2 wait expired during capture setup, but a fresh
run confirmed WebGL2 on both Stage and guided Preview at desktop and portrait.
The desktop WebGPU and WebGL2 observations have the same accepted source
digest. Both desktop Preview screenshots visibly show the two images, frame,
light pool and ground finish. This is a visual witness with no calibrated
patch oracle or prepared-reader result.

Trace comparison kept the correct Finish recipe, 2 m override and three pinned
sources through `materialRuntimeIndexOf`, `sceneFinishFor` and
`describeSceneRender`. The first divergence was during `acquireFinishViews`.
Successful warm decodes had already settled the carrier count. On cold reopen,
each new colour texture decode published the same count again, incremented
Stage's texture revision and superseded the still-pending entity material load.
The trace logged 484 cancelled acquisitions and no material installation or
binding exception. Project assets returned HTTP 200.

Project texture scope now publishes a carrier count when it first learns it
or the count changes, including after Retry clears the stored fact, via a
module-level `publishProbe` helper that preserves the 344-line locality budget. A cancelled
display decode does not publish. The fixed cold trace completed all three view
leases and installed the material. The exact saved envelope cold-reopened on
both renderers at desktop and portrait touch, with two or three colour asset
reads per context, and passed the repeated original **Living Plan** cold-reopen
reproduction across all four cells (`webgpu`/`webgl2` × desktop 1440×900 and
coarse-touch portrait 820×1180) with Library GETs blocked (`libraryReadsBlocked: 1`)
and `colourReads: 2`. The chart is visibly restored without interaction before
the capture. Captures use both the initial 3D reading and Living Plan. The portrait record proves
a coarse pointer, one touch point and a trusted tap that opened Index. Browser
Library GETs were blocked throughout and a post-capture probe verified the
interception. See [WebGPU 3D](evidence/gallery-b-536-webgpu.png),
[WebGL2 3D](evidence/gallery-b-536-webgl2.png),
[WebGPU Living Plan](evidence/gallery-b-536-living-plan-webgpu.png),
[WebGL2 Living Plan](evidence/gallery-b-536-living-plan-webgl2.png),
[the four-cell 3D record](evidence/gallery-b-536-observations.json) and
[the four-cell Living Plan record](evidence/gallery-b-536-living-plan-observations.json).
Issue [#536](https://github.com/Biskiq/spatial-sketch-editor/issues/536) tracks
the correction.

## Raised datum specimen

World → Plan → Build → Walls → Box created a 26.31 m² enclosure. Room Card →
Slab thickness 0.50 m → Add a floor above created a copied upper enclosure,
a floor slab and Level 1 at 3.50 m. The lower room was below Plan depth.
In 3D, hang the project image on a wall of each enclosure. In each Artwork
Card, enter 150 cm above floor, press Enter, and Save changes. After cold
reopen the upper Artwork Card still reports 150 cm. The accepted source
records world Y = 1.50 m on Floor and 5.00 m on Level 1. See
`evidence/raised-datum.json` for Layout and Scene correspondence.

## Current handoff and record corrections

Keep PR #535 draft and #405 open for owner adjudication. The project assets and accepted envelopes must stay together for a repeat of Gallery B. The editor route stays `/project/<id>/spatial`. Retain the two desktop renders and the touch/backend records as the `#536` regression evidence.

### Current-head qualification summary

- **Closed on this head**:
  - **Production fixes**:
    - `scene-surface-materials.ts`: retry timer & attempt cancellation across `reconcile`/`reloadTextures`/`dispose`, two-argument `.then(onFulfilled, onRejected)` separation so post-installation listener exceptions cannot schedule retries, and safe release of any prior `views` lease (`scene-surface-materials.test.ts` 6/6).
    - `align-session.svelte.ts` / `finish-align.svelte.ts`: single-authority accepted Align state derived live from `surfaceFinishFor(scene, active.target.surface)?.alignment ?? null` (`acceptAlignment` removed; `align-session.test.ts` 1/1).
    - `StageMatGround.svelte`: moved `polygonOffset` (`+1/+1`) onto the opaque `litPlate` `MeshBasicMaterial` and removed negative `polygonOffset` (`-1/-1`) from `ShadowMaterial` so Stage's exterior ground shadow catcher never pulls ahead of `y = 0` interior room floors (`stage-paper-appearance.test.ts` 11/11; `world-environment.ts` untouched).
    - `VisitorLayoutShell.svelte` & `texture-store.ts`: propagated initial `treatment`, `scene`, and `textureScope` via `untrack` before the first `update(geometry)` (and ordered `setTreatment`/`setScene` effects before `update(geometry)`), and added a typed `ImageLoadFailure` guard in `texture-store.ts` (`1195` lines, matching `tools/metrics/budgets.json`) so unscoped `/project-assets/` URIs never fall through to `loadViaTextureLoader` (`texture-store.test.ts` 18/18, `layout-shell-retry.test.ts` 2/2).
    - `#537` typed Floor Align intent in `finish-card-align.ts` (`finish-card.test.ts` 29/29); `#536` carrier verification deduplication in `project-texture-scope.ts` (`project-texture-scope.test.ts` 40/40); canonical material resource lookup in `finish-associations.ts` (`appearance-issues.test.ts` 26/26).
  - **Current-head browser witnesses**:
    - **QA12** (`p10-matched-fidelity.json`, WebGPU + WebGL2): `overcast`, `daylight`, `dusk`, `studio` (3D Studio/Paper neutral-light reference) across Stage, Detached Preview, and Prepared Gallery (`Gallery A` server envelope digest unchanged before/after), with **zero** Dusk floor exclusions (`paintedFloorChart: 3.0512 → 0`, `room2UnpaintedFloor: 4.9437 → 0.0234` WebGPU / `0.0238` WebGL2) and **zero** `/project-assets/` 404s (`run-fidelity.mjs` 404 exception removed).
    - **E7 oracle & P5 reflection** (`p10-e7-world-oracle.json`, `p10-p5-reflection-current.json`, WebGPU primary + WebGL2 fallback): `daylight`, `overcast`, `dusk`, `studio`, `accepted`, `preview-before-acceptance` × `interior`, `exterior`, `ambiguous`, neutral metals, and recovered `industrial_wall_sconce/probe-stripped.glb` (`97ee7ada…`, `2,384,916 B`) `chart.ts` / `inspection-parity.ts` / `mounted.ts` probes (`0` violations).
    - **U6** (`p10-u6-witnesses.json`, WebGPU): Rows 1, 2, 5, 7, 8, 10, 11 (including live in-session Align Undo/Redo), responsive matrix (`1440×900`, `1024×768` Index, `820×1180` coarse touch).
    - **QA3, QA3-DirectX, QA9, QA11, R9** (`p10-qa3-and-journey.json`): QA3/QA9/R9 on WebGPU; QA11 on WebGPU + WebGL2 (`deltaE00: 0`).
    - **QA1 repair** (`p10-repair-witnesses.json`, WebGPU + WebGL2): cold & live `422 image_mismatch`, exact-byte restore, live 503 Retry/Relink/Replace/Use colour + Undo, `interceptedContractResponses: 0`.
    - **QA10** (`p10-integrated-fixtures.json`, WebGPU + WebGL2): Exhibition A/B group copy, independence, cold reopen, and group member drill.
    - **P6, P6 `#353-A`, P7, P8, P9 slice controls**: all passed on WebGPU and WebGL2 (`p6-stage-results.json`, `p6-353a-results.json`, `p7-stage-results.json`, `p8-stage-results.json`, `p9-artwork-results.json`).

### Record corrections, backend policy, and final dispositions

- **Standing backend policy ruling** (recorded in [rendering contract](../../../../../docs/reference/rendering.md) and [verification contract](../../README.md)): **WebGPU** is the primary and required acceptance backend for the remainder of the current implementation programme; **WebGL2** is a supported transitional fallback intended for eventual retirement. Existing fallback compatibility and inexpensive automated coverage are preserved, known fallback defects are addressed proportionately, exhaustive dual-backend browser journeys/visual matrices/numerical fidelity qualification are no longer required, and all previously collected WebGL2 evidence is retained.
- **Commit `e55755089` message correction**: That commit message stated U6/QA9/R9 were recorded "on both render backends"; U6 and QA9/R9 are **WebGPU-only** witnesses, while QA1, QA10, QA11, QA12, E7 oracle, P5 reflection, and P6–P9 slice controls have two-backend records. Pushed history was not rewritten.
- **Documentation retirement**: Retired `docs/plans/t2-look-atmosphere/` and its active router entry in `docs/plans/README.md`, with historical references pinned to `e41b80c30`.
- **Cross-track & approved dispositions for owner adjudication**:
  - **T1**: `ML0–ML9` merged and included; subsequent `ML10–ML12` compatibility stays with T1. Cutaway cap diagnostics (`slice: cap group … did not balance` from `apps/editor/src/lib/authoring/stage/slice/slice-diagnostics.ts` / `wall-cutaway-seams.ts`) are confirmed T1 / shared cutaway geometry authority, not T2.
  - **T4**: `prepared-reader-required` publication activation boundary remains with T4.
  - **T5 / `#374`**: 800×600 Studio Outline overlap (`p10-responsive-and-qa3.json`) is T5 responsibility.
  - **`#353`**: `#353-A` (`p6-353a-results.json`) and `#353-B` (`p9-artwork-results.json`) existing qualified witnesses accepted.
  - **Industrial Wall Sconce**: catalogue exclusion is a retained intentional content boundary (recovered `probe-stripped.glb` in external `D8C_RETENTION` is for renderer qualification only).
  - **Previously approved capability exclusions & unmeasured rows**: unchanged; physical iPad hardware, battery, and full device performance matrix remain unmeasured outside the gate, and QA8 touch/stale-target & U6 Rows 12–15 retain their earlier slice scope.

## Technical checks

Architecture passed 463/463 tests across 17 files (`npm run test:arch`). `npm run check` (0 errors, 9 warnings), `npm run check:api` (0 errors), `npm run check:docs` (0 errors), `npm run lint:ci` (0 errors), `npm run build`, and `git diff --check` all passed. Focused Vitest across 11 touched suites (`texture-store.test.ts` 18/18, `layout-shell-retry.test.ts` 2/2, `stage-paper-appearance.test.ts` 11/11, `scene-surface-materials.test.ts` 6/6, `finish-align.test.ts`, `align-session.test.ts` 1/1, `finish-card.test.ts` 29/29, `project-texture-scope.test.ts` 40/40, `appearance-issues.test.ts` 26/26, `world-environment.test.ts`, `scene-light-description.test.ts`) passed **154/154 tests**. The DB-backed API repair suite cited by `serverContractAuthority`
ran against a test database (`14/14` tests) in the P10 API check; `npm run test:api` runs zero-skip in CI.
(`apps/api/tests/asset-repair.test.mjs`) was not re-run in this checkpoint; its
`422 image_mismatch` case is the contract the live witness observes directly.
