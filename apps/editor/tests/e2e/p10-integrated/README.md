# T2 P10 integrated acceptance evidence

Status is in progress. The acceptance target is the P8 merge on main,
`16d411444e68ea7f0dadce93ce615cfa39251cdb`, including ML8 and P9. Both specimens were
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
Substitute the corresponding IDs after authoring the specimens in another stack.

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

| Inventory | Current evidence or remaining witness | Owning authority |
| --- | --- | --- |
| QA1, QA2a, QA2b | Live and cold repair, UV matrix and sparse-role repair pending | [P1](https://github.com/Biskiq/spatial-sketch-editor/pull/461), Assets |
| QA3 | Packed collision and resolved three-image import observed. Clean separate import, opposing normal and unsupported-file disclosure pending | P1/P2 |
| QA4a, QA4b, QA5 | Changed/scrolled fields, matched World numeric oracle and Light Card matrix pending | [P2](https://github.com/Biskiq/spatial-sketch-editor/pull/464), Renderer |
| QA6 | First Save and action unlock observed. Failure, cancellation, readiness and retry pending | Cloud/P1 |
| QA7 | Approved tile criteria retained. Full private fallback and readability sweep pending | P2 |
| QA8, QA9 | Signed-in import Accept and first Stage entity stroke observed. Stale target, shelf-open stroke and touch outcomes pending | P2 |
| QA10 | Real Studio Form saved and inserted in B. Integrated fixture/group parity pending | [P8](https://github.com/Biskiq/spatial-sketch-editor/pull/534) |
| QA11, M7 | Saved Apply/Undo, first-stroke entity Paint, independent copy edit observed. Cold-load colour-map regression below. Source/item removal pending | [P3](https://github.com/Biskiq/spatial-sketch-editor/pull/465) |
| QA12 | Stage backend and portrait Index controls observed. Numeric parity and resource counters pending | Renderer |
| UX1, UX2 | Full paired U6 and earlier residuals pending | P2 |
| UX3 | Studio action works in ordinary desktop. 800 × 600 #374 and full size matrix pending | T5/P2 |
| UX4, UX5 | Draft cancellation, focus return and Undo observed. Shared/just-this, cancellation variants, group/member and broader tool coverage pending | P2/Stage |
| UX6, UX7 | Resource reclamation is a known accepted boundary. Safe removal and catalogue tooling reconciliation pending | Resources/Cloud, P2 |
| R1, R8 | Overcast/Dusk selection and persistence observed. Time control and reflection control cases pending | [P5](https://github.com/Biskiq/spatial-sketch-editor/pull/518), [P5b](https://github.com/Biskiq/spatial-sketch-editor/pull/523), #361 |
| R2, R3, R7 | Shadow roles and counts, #353 A, environment/resource budget rerun pending | [P6](https://github.com/Biskiq/spatial-sketch-editor/pull/519), T1 |
| R4, R5, R6 | Ordinary Picture spot and shadow-off observed. Exact qualification and group witnesses pending. Street Lamp 02 remains deferred | P7/P8 |
| R9 | Riso Previous and Natural restoration observed. Palette and no-source-rewrite checks pending | T2/P5 |
| M1, M2 | Three-image import observed. Channel fidelity and optical families pending | P1/P2/[P7](https://github.com/Biskiq/spatial-sketch-editor/pull/526) |
| M3 | Per-use Align and split/Undo pending | [P4](https://github.com/Biskiq/spatial-sketch-editor/pull/514), T1 |
| M4, M5, M6 | Known accepted boundaries include native Form face lineage, decals/graphs and delivery expansion. Existing pin and failure witnesses pending | T5, T1, Resources |
| A1, A3 | Two hangings share one source and only one is trimmed/framed; ordinary Spot seen in detached Preview. Correspondence and frame/resource invariants pending | [P9](https://github.com/Biskiq/spatial-sketch-editor/pull/532) |
| A2, A5 | Exact Stage ordering/#353 B, alpha variants and forty-image counts pending | P9 |
| A4 | Hosting and new source formats are known accepted boundaries. One-stop Guide observed, interpretation and prepared parity pending | T1/T3/T4 |
| C1–C12 | Standard two-storey specimen and saved Layout 13/Scene 16 observed. Raised-datum, claim/cover, cuts, void, and exact correspondence ledger pending | [T1 ML8](https://github.com/Biskiq/spatial-sketch-editor/pull/531), T2 |

U6 row coverage remains incomplete: 1 (Form Card observed), 2 (two Wall sides
observed), 3–4 (full mapping/field outcomes pending), 5–8 (compare, relief, reset,
scroll pending), 9 (draft target/cancel/apply observed), 10–11 (Align pending),
12 (collision observed), 13 (expanded disclosure pending), 14 (resolved
registration observed), 15 (clean separate registration pending), 16–18 (fault and
repair pending), and Readiness (independent stale/retry/fallback matrix pending).
All require the prescribed paired states and device/input checks.

Keep #405 open. The historical #453 evidence, accepted designs, and both #353
dispositions are required for retirement. T4 activation remains bounded by
`prepared-reader-required`. The supported prepared-fixture comparison still
needs a recorded run.

## Open regression · native Form loses the saved Finish’s colour map on cold load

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
The cold-load outcome keeps QA11/M7 open. Route initial triage to P3 and the
shared Finish renderer, with P1/Assets joining if the bound digest cannot be
resolved on the cold product path. This evidence does not establish the
specific failing layer.

The destination’s three accepted project asset content URLs all returned
HTTP 200 with exact byte counts and SHA-256 values in fresh WebGPU desktop
and portrait contexts while Library reads were denied. A browser request
after capture proved the denial was active. The failure also reproduced
with normal Library access in the built-in browser. This separates the
observed missing colour from a missing project asset response. No code or
authored source was changed to diagnose it.

The initial Gallery A WebGL2 wait expired during capture setup, but a fresh
run confirmed WebGL2 on both Stage and guided Preview at desktop and portrait.
The desktop WebGPU and WebGL2 observations have the same accepted source
digest. Both desktop Preview screenshots visibly show the two images, frame,
light pool and ground finish. This is a visual witness with no calibrated
patch oracle or prepared-reader result.

Owner handoff is [#536](https://github.com/Biskiq/spatial-sketch-editor/issues/536).

## Technical checks

Architecture passed 463 tests. API type checking and the DB-backed API suite
passed with 178 tests and zero skips. Lint exited successfully with 14 warnings.
The docs checker and git diff whitespace check exited successfully.
