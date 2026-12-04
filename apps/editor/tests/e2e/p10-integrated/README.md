# T2 P10 integrated acceptance evidence

Status is in progress. The acceptance target is the P8 merge on main,
`16d411444e68ea7f0dadce93ce615cfa39251cdb`, including ML8 and P9. The gallery specimens were
authored from New project in the signed-in World UI on the isolated local stack.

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
| QA1, QA2a, QA2b | **QA1 Pass** (`p10-repair-witnesses.json`, WebGPU + WebGL2): R2 cold byte-mismatch refusal/wrong-file refusal/exact restore, R1 live 503 Drawer (`Room 1 · Floor`, Room 2 excluded) + failed/clean Retry, live 410 wrong/exact Relink (clean Save), and `Use colour instead` + Undo after `finish-associations.ts` `MaterialResourceRecord` fix. QA2a/QA2b model UV/role repair browser matrix open | Focused P1 repair/card/align unit suites passed (`appearance-issues.test.ts` 26/26, `project-texture-scope.test.ts` 40/40) | [P1](https://github.com/Biskiq/spatial-sketch-editor/pull/461), Assets |
| QA3 | Partial pass / open (`p10-qa3-and-journey.json`): `Show files (4)` disclosed `P10_disp.png` (`Not used` / `refused`, `dispDisclosed: true`), clean 3-image separate registration (`registeredVisible: true`, `pinnedTextures: 3`). **DirectX (`nor_dx`) detection (`dxDetected: false`) requires reconciliation** | Packed collision and resolved 3-image import in Gallery A | P1/P2 |
| QA4a, QA4b, QA5 | Open (full changed/scrolled fields, World oracle, Light Card matrix) | — | [P2](https://github.com/Biskiq/spatial-sketch-editor/pull/464), Renderer |
| QA6 | Partial pass / open (first Save observed; failure/retry matrix open) | — | Cloud/P1 |
| QA7 | Retained criteria / open full private fallback sweep | — | P2 |
| QA8, QA9 | Pass (`p10-qa3-and-journey.json`): signed-in Import Accept, Shift-click Paint with Library open (`libraryStillOpen: true`), Undo, and Escape. Touch/stale target outcomes open | — | P2 |
| QA10 | Partial pass / open (`p10-integrated-fixtures.json`): Exhibition A off-lid refusal, Undo, repeat, Group Duplicate (`entitiesA: 4`), and Save to My Objects passed on WebGPU/WebGL2; **Project B saved-group reuse from My Objects and Preview (`previewBackend: null`) remain open** | P8 slice control `p8-stage/run.mjs` passed on WebGPU and WebGL2 (`p8-stage-results.json`) | [P8](https://github.com/Biskiq/spatial-sketch-editor/pull/534) |
| QA11, M7 | Partial pass / open (`p10-qa3-and-journey.json` & `#536`): `#536` cold-load Living Plan passed on WebGPU/WebGL2 × desktop/portrait-touch (`gallery-b-536-living-plan-observations.json`). **QA11 destination cold-open after `My library` deletion requires rendered-pixel verification (not just `survivingPins: 3`)** | — | [P3](https://github.com/Biskiq/spatial-sketch-editor/pull/465) |
| QA12 | **Pass** (`p10-matched-fidelity.json`, WebGPU + WebGL2): Matched View 1 camera/projection (`1440×900` canvas, Stage Look-through with Grid off vs Detached Preview vs Prepared Gallery with `artworkScope` + `physicalGroundDatum` + `VISITOR_CAMERA_PROJECTION`), canonical CIEDE2000 over linear-sRGB patch means, approved `≤ 2.0 ΔE00` threshold: `maxComparableDeltaE00: 0.3669` across 6 exhibit patches, `maxPreviewVsPreparedDeltaE00: 0`, `maxBackendDeltaE00: 0.0966` (within `0.551` Sky control) | — | Renderer |
| UX1, UX2 | Open (full paired U6 and earlier residuals) | — | P2 |
| UX3 | Open regression (`#374`): Gallery A responsive matrix captured at `1440×900`, `1024×768` Index, `820×1180` coarse (`p10-responsive-and-qa3.json`), plus `light-and-sky-ux` at all 3 sizes (`p10-u6-and-repair.json`). Studio Outline overlaps strip/dock at `800×600` ([#374](https://github.com/Biskiq/spatial-sketch-editor/issues/374)) | — | T5/P2 |
| UX4, UX5 | Partial pass / open (draft cancel, focus return, Undo observed; shared/just-this and full tool coverage open) | — | P2/Stage |
| UX6, UX7 | Known accepted boundary (resource reclamation) / open (safe removal & catalogue tooling) | — | Resources/Cloud, P2 |
| R1, R8 | Partial pass / open (Overcast/Dusk persistence and Sky keyboard time + Undo in Gallery A; full Sky matrix open) | P5 reflection control & prepared fixture passed on WebGPU/WebGL2 (`p5-webgpu-prepared.json`, `p5-webgl2-prepared.json`) | [P5](https://github.com/Biskiq/spatial-sketch-editor/pull/518), [P5b](https://github.com/Biskiq/spatial-sketch-editor/pull/523), #361 |
| R2, R3, R7 | Integrated cold byte-mismatch browser drawer unverified | P6 slice controls `p6-stage/run.mjs` (`p6-stage-results.json`) and `run-353a.mjs` (`p6-353a-results.json`, `orbitDelta: 0`) passed on WebGPU and WebGL2 | [P6](https://github.com/Biskiq/spatial-sketch-editor/pull/519), T1 |
| R4, R5, R6 | Partial pass (`p10-integrated-fixtures.json` on WebGPU/WebGL2); Street Lamp 02 deferred | P7 (`p7-stage-results.json`) and P8 (`p8-stage-results.json`) slice controls passed on WebGPU and WebGL2 | P7/P8 |
| R9 | Partial pass / open (`p10-qa3-and-journey.json`): Treatment switching (`Riso`/Previous/`Clay`/`Flat colour`/`Natural`) left server snapshot unchanged; **live accepted-state / clean-Save and rendered-treatment assertions remain open** | — | T2/P5 |
| M1, M2 | Pass (`p10-qa3-and-journey.json` & Gallery A): 3-image import and `nor_dx` registration | P7 slice control `p7-stage/run.mjs` (`p7-stage-results.json`) verified optical Glow/Cutout on WebGPU and WebGL2 | P1/P2/[P7](https://github.com/Biskiq/spatial-sketch-editor/pull/526) |
| M3 | Open regression (`#537`): Floor Align refused edit (`finish-card-align.ts` omits `capturedInputs`/`allocatedIds` behind `as never`, rejected by `validateAuthoringIntent`; [#537](https://github.com/Biskiq/spatial-sketch-editor/issues/537)) | — | [P4](https://github.com/Biskiq/spatial-sketch-editor/pull/514), T1 |
| M4, M5, M6 | Known accepted boundary / open (native Form face lineage, decals/graphs, delivery expansion) | — | T5, T1, Resources |
| A1, A3 | Pass (Gallery A): two hangings share one source, one trimmed/framed, ordinary Spot in detached Preview | P9 slice control `p9-artwork/run-independent.mjs` (`p9-artwork-results.json`) passed on WebGPU and WebGL2 | [P9](https://github.com/Biskiq/spatial-sketch-editor/pull/532) |
| A2, A5 | Integrated Gallery A direct click swept without centering Artwork (`artwork353b`) | P9 slice control `p9-artwork/run-independent.mjs` (`p9-artwork-results.json`) passed `#353-B` 10-witness hit ordering, transparency pass-through + Retry, and 40-image shelf on WebGPU and WebGL2 | P9 |
| A4 | Known accepted boundary / open (one-stop Guide observed; interpretation & prepared parity open) | — | T1/T3/T4 |
| C1–C12 | Partial pass / open (two-storey Gallery A Layout 13/Scene 16 + raised datum `raised-datum.json`; claim/cover, cuts, void open) | — | [T1 ML8](https://github.com/Biskiq/spatial-sketch-editor/pull/531), T2 |

U6 row coverage remains incomplete: 1 (Form Card observed), 2 (two Wall sides
observed), 3–4 (full mapping/field outcomes open), 5–8 (compare, relief, reset,
scroll open — `run-u6.mjs` scaffolded, pending execution), 9 (draft target/cancel/apply observed), 10–11 (floor Align blocked by #537, Wall Align check in `run-u6.mjs`),
12 (collision observed), 13 (expanded `Show files (4)` disclosure passed in `p10-qa3-and-journey.json`), 14 (resolved
registration observed), 15 (clean separate registration passed in `p10-qa3-and-journey.json`), **16–17 (live/cold browser repair drawer & card passed on WebGPU and WebGL2 in `p10-repair-witnesses.json`)**, 18 (model repair Card open), and Readiness (failed Retry verified in `p10-repair-witnesses.json`; independent stale/fallback matrix open).
All remaining rows require the prescribed paired states and device/input checks.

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

## WIP handoff

Keep PR #535 draft and #405 open. The project assets and accepted envelopes
must stay together for a repeat of Gallery B. The editor route stays
`/project/<id>/spatial`. Retain the two desktop renders and the touch/backend
records as the #536 regression evidence. The focused test failed against the
original scope because one verified count was published twice and passed on
the corrected scope.

Continue from the open rows above. Gallery A is the retained comparison
baseline (`gallery-a-final-observations.json`). Start any repair or destructive Library case in a separate owned
project. The existing P5 prepared control ran with a retained fixture; the
same-pose prepared gallery and calibrated patch comparison still need a
witness. The P6 (`p6-stage-results.json`), P6 `#353-A` (`p6-353a-results.json`),
P7 (`p7-stage-results.json`), P8 (`p8-stage-results.json`), and P9 (`p9-artwork-results.json`)
Stage controls all passed on both WebGPU and WebGL2 against the current build.
Continue P1 live/cold browser repair, remaining U6 and cross-track cases, and
final #353 dispositions before owner acceptance. Follow #537 for floor Align
and #374 for compact Studio Outline. Physical iPad hardware, battery, and full
device performance matrix remain unmeasured outside the gate. No further product
change is included in this checkpoint.

## Technical checks

Architecture passed 463 tests. API type checking and the DB-backed API suite
passed with 178 tests and zero skips. Lint exited successfully with 14 warnings.
The docs checker and git diff whitespace check exited successfully.
