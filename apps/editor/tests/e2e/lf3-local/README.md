# LF3 · The Window in the Furniture

An automatic, receiver-selected local reflection for the qualified LF1 Study. Six 128²
scene-linear cube faces are captured inside the Room, filtered once through `PMREMGenerator`,
and sampled by an eligible receiver's reflected ray through the Room box. The captured radiance
belongs to the World, not the camera: orbiting, Preview, This World inspection and a replacement
renderer generation read the same accepted product; a source or topology change requests a new
one and keeps P5's analytic interior field until it installs.

The implementation lives under `apps/editor/src/lib/render/reflection/` and
`resources/local-reflection-*`; this directory holds the fixture, the browser witness and its
evidence. The fixture is test tooling, never product state.

## Reproduce

```bash
npm run dev:local
cd apps/editor
npx vite-node tests/e2e/lf1-study/seed.ts /tmp/lf3-seeds.json
node tests/e2e/lf3-local/run.mjs /tmp/lf3-seeds.json /tmp/lf3-evidence webgpu
node tests/e2e/lf3-local/run.mjs /tmp/lf3-seeds.json /tmp/lf3-evidence webgl2
npx vite-node tests/e2e/lf1-study/seed.ts /tmp/lf3-screen-seeds.json   # the screen fixture copies
node tests/e2e/lf3-local/screen.mjs /tmp/lf3-screen-seeds.json /tmp/lf3-evidence webgpu
node tests/e2e/lf3-local/screen.mjs /tmp/lf3-screen-seeds.json /tmp/lf3-evidence webgl2
npx vitest run tests/lib/render/local-reflection.test.ts tests/lib/render/resources/reflection-store.test.ts tests/lib/render/world-reflection.test.ts tests/lib/render/resources/material-store.test.ts
```

`webgl2` is forced by removing `navigator.gpu` in the browser context; the witness records the
actual backend from `[data-canvas-host][data-backend]` and fails if it is not the requested one.
Seed before every run: the witness edits and saves the Study.

## What the fixture adds

The LF3 screen variants are ordinary Study copies built by the same recipe. A 4 × 4 m opaque
plane (`lf3-screen`, `plaster-painted` or `masonry-brick-red`) sits at
`[2.5, 2.95, 3.2]`, rotated onto the ceiling plane above and behind the grazing View 2 camera. It
is out of that saved View but fills the reflected floor and cabinet background of the Room.
`variants.screenRed` and `variants.screenNeutral` are saved; `variants.drag` is the same Study with
no card. The screen is never saved into the as-built Study or any presentation.

## Architecture

| Owner | Responsibility |
| --- | --- |
| `reflection/local-reflection-geometry.ts` | Qualified closed rectangular Room prism, oriented axes, receiver extent, capture-origin clearance, selection by accepted receiver area, and the CPU exit/ray intersection that is the shader's independent twin. |
| `resources/reflection-material.ts` | Metal ≥ 0.5; opaque dielectric below 0.50 roughness; mapped roughness admitted because the sampled range can cross the interval; reversed smoothstep 0.40 → 0.50 applied after texture sampling. It also holds the analytic binder and the local `LocalEnvironmentNode`: radiance only (no second diffuse field), box projection to the nearest forward face, then a PMREM sample along origin → exit. While the binding carries the analytic fallback it samples raw reflection at P5's 0.45 metal weight, so nothing is projected before a local product exists. |
| `resources/local-reflection-capture.ts` | One face per idle chunk; face basis, renderer target/face/mip, tone mapping, exposure, clear, XR and auto-clear state live in `local-reflection-capture-basis.ts`; all scene lights tagged for the capture layer; analytic/local inputs and emission muted; one bounded filter unit; epoch and abort checks before every face and before/after filtering. |
| `resources/reflection-store.ts` | Three stable selections (interior, exterior, local) and one staging slot. Per-request abort, serialized builds, supersede on a selection that no longer names the build, one retirement per product. |
| `resources/material-store.ts` | The producer admits; the display recipe never does. A local binding becomes the local material variant only for admitted receivers; analytic metal keeps P5's material and 0.45. |
| `world-reflection-context.svelte.ts` | Registers accepted Layout/Scene roots, bumps the content epoch on Layout/Sky/Scene/texture/light arrival, scans accepted receivers, selects one Room, requests the analytic fallback first, then the capture; publishes the inspection transfer only on the Stage. |
| `materials/inspection-reflections.ts` | This World's own renderer generation reads the six completed faces, converts Float32 to filterable HalfFloat (`flipY = false`, cube upload order), builds one PMREM per accepted key, and keeps only the current key: a changed subject/content identity disposes the previous target. It never receives a cross-context texture. |
| `capture-scope.ts`, `render-layers.ts`, `renderer-context.ts` | A capture draw is distinguishable from a presented frame/due shadow pass; layer 1 is reserved for optical participants and never selected by a presenting camera; layer 3 stays lifted/sectioned content. |

The local slot always holds P5's interior field while a capture is pending. A capture spanning an
epoch is aborted; an aborted or failed build never becomes a ready product, and a failed key is
not retried until a dependency arrival or request change.

## Evidence

`evidence/results-{webgpu,webgl2}.json` are the full witness records;
`evidence/screen-*.json` are the screen comparisons; `evidence/png/` holds the review frames.
Frames are the top 1400 × 720 px of the Preview canvas; luma is Rec. 709 of sRGB-coded pixels.

### Photometric and geometric reference

| Measurement | WebGPU | WebGL2 |
| --- | --- | --- |
| View 1 local vs analytic: mean abs / max luma | 0.8544 / 21.30 | 0.8540 / 21.44 |
| View 1 changed pixels | 98,187 (9.74%) | 98,235 (9.75%) |
| View 2 local vs analytic: mean abs / max | 1.9755 / 34.26 | 1.9782 / 35.19 |
| View 2 changed pixels | 134,885 (13.38%) | 134,887 (13.38%) |
| View 3 local vs analytic | 0 / 0 | 0 / 0 |
| Local − analytic mean on changed View 2 pixels | −14.76 luma | −14.78 luma |
| Parallax A/B View 2 (same cube, projection off): changed / max | 120,175 / 16.12 | 120,133 / 16.12 |
| Parallax A/B View 1: changed / max | 55,774 / 12.58 | 55,936 / 12.37 |
| Captured face max / mean (six faces) | 0.65–5.17 / 0.107–0.417 | 0.65–5.73 / 0.107–0.417 |

The analytic fallback is P5's own accepted field at the same Sky, Display response and camera. The
local field is darker on the changed floor/cabinet area because it contains the finite Room rather
than the analytic environment. View 3 is exactly unchanged: its Artwork and linen are not admitted,
and the practical's metal is outside the qualifying receiver set in that composition. This is the
matte/Artwork control, but it is an image-equality control, not a ΔE00 measurement.

The shader's box projection is independently checked against a CPU slab intersection for a planar
wall marker from two translated poses (`local-reflection.test.ts`), and a CPU twin of the shader's
room-local-origin formula is compared with that intersection for both poses. The browser A/B above
is the integrated check that the same installed cube moves when only projection changes: View 2
changes over a broad receiver band, View 1 over a narrower wall/floor region, so this is not a
fixed screen-space shift.

### Inspection, lifecycle and bounds

| Measurement | WebGPU | WebGL2 |
| --- | --- | --- |
| Stage installs / captures at first settle | 1 / 1 | 1 / 1 |
| Filter time, first capture | 7.5 ms | 12.9 ms |
| Live local bytes / targets | 4,979,712 / 2 | 4,979,712 / 2 |
| This World local builds / cache reuse | 1 / 1 | 1 / 1 |
| This World PMREM build | 112.4 ms | 134.2 ms |
| Preview orbit: installs / builds before → after | 2 → 2 / 5 → 5, key unchanged | 2 → 2 / 5 → 5, key unchanged |
| Churn: cancelled faces / stale captures / superseded builds | 5 / 0 / 6 | 5 / 0 / 6 |
| Churn: builds / stale results | 6 / 0 | 6 / 0 |
| Churn: installs / live targets / peak ready | 3 / 2 / 2 | 3 / 2 / 2 |
| Accepted edit → Undo → Redo installs | 1 → 3 → 5 → 7, same Room | 1 → 3 → 5 → 7, same Room |
| Cold Canvas generation | 1 install, local | 1 install, local |
| Escape from Preview: live local products | 1 (Stage only, down from 2) | 1 |
| Page/console errors | none | none |

Every capture installs exactly one product; `staleCaptures` stays zero through the churn, so an
aborted build never installs. The store peaks at two ready products in this fixture (Stage and
Preview generations are independent scopes); the local slot adds the third allowed selection.

### Off-camera screen

The red/neutral card lies on the ceiling above and behind the grazing camera, so its own pixels
are not in the saved View. It is nevertheless the dominant reflected source over the floor and
cabinet band at the bottom of the frame:

| Comparison | WebGPU | WebGL2 |
| --- | --- | --- |
| Red vs neutral: changed pixels / max luma | 11,448 / 36.58 | 11,378 / 36.66 |
| Red vs neutral bbox | x 981, y 599, 203 × 121 | x 980, y 599, 208 × 121 |
| Neutral vs no card: changed pixels / max | 11,301 / 28.52 | 11,267 / 27.73 |
| Neutral vs no card bbox | x 981, y 599, 202 × 121 | x 980, y 599, 203 × 121 |

Both comparisons assert more than 1,000 (red) and 500 (neutral removal) changed pixels, and require
the change box to start at x ≥ 900, y ≥ 550 with width ≤ 600 — the predicted cabinet side; a run
whose card is unseen or reflected elsewhere fails. The change is one compact rectangle at the cabinet side (x ≈ 980–1188,
y ≈ 599–720), where the grazing View 2 reflects the ceiling card; it appears as a red tint and
disappears when replaced by the neutral plaster card. The same numbers reproduce on both backends
with no console or page errors.

## Qualification addendum · 7 December 2026

The follow-up browser qualification in `tests/e2e/lf3-qualification/` measures the
LF3 exits from its own evidence rather than from a screenshot estimate.
`node tests/e2e/lf3-qualification/measure-lf3.mjs tests/e2e/lf3-qualification/evidence`
reads the two backend records, verifies the CIEDE2000 implementation against the
published Sharma pairs, writes `measure-lf3.json`, and exits nonzero when a
declared threshold fails. The regenerated records are the committed
`evidence/webgpu.json` and `evidence/webgl2.json`; both report no page or console
errors.

**Covered by a reproducible measurement (all instrumented gates pass at this head)**

- P5's controlled metal contrast from the sampled local steel and brass patches
  against the `>= 0.03` threshold.
- Matte and Artwork local-vs-fallback colour difference through full sRGB decode,
  D65 XYZ, Lab and CIEDE2000 against the `<= 2` threshold.
- The resource ledger's complete lifecycle: active, staging, pooled,
  pending-retirement and scratch allocations, with peak total bytes, completed
  captures versus installs and filters, cancelled faces, stale captures/results
  and final live bytes/targets/products.
- The two translated camera poses. Raw and box-projected readings are compared
  with their own expected faces; a changed sample is reported as a box
  correction instead of being treated as a pass.
- Capture ownership: the unit witness saves and restores renderer exposure,
  target, face, tone mapping, auto-clear, XR, material env/emission, light,
  shadow-camera and capture-scope state before every interleaved yield, and an
  accepted exposure/material edit made in that gap survives the next face.
- Inspection transfer: exact product key and content identity are checked before
  and after every asynchronous read, a newer active transfer or a cancelled
  request is rejected before the inspection PMREM is constructed, and a
  generation change rejects the reply at every boundary.
- The matched-patch oracle: the Stage and This World bindings are sampled on the
  same steel and dielectric patches at the same anchor frame.

The current `measure-lf3.json` records steel/brass separation `0.1815` on
WebGPU and `0.1814` on WebGL2; matte and Artwork ΔE00 are `0.000`. Teardown has
`47` captures, `47` installs, `47` filters, `6` cancelled faces, `0` stale
captures and `0` bytes or targets of any ledger kind: active, staging, pooled,
pending-retirement and scratch all reach zero after the capture owner is
disposed and its submitted queue settles, including a unit witness that disposes
while a face realization is still in flight. The peak is `17,823,744` WebGPU /
`16,381,952` WebGL2 bytes. During churn the pool is bounded at two targets and
is never bound to a product while idle.

Both backends read A raw as `nx` and A projected as `pz` (a `0.01634` luma box
correction), and B raw/projected as `px`, with every reading matching its own
expected face. The planar GPU marker reads back `1.124 px` on WebGPU and `0.656 px`
on WebGL2 against a `2.56 px` tolerance. A lifted/sectioned layer-3 panel changes
the local face means (`0.0084`). An authored local receiver, a smaller loaded GLB
and an oversized loaded GLB resolve as `local/local/analytic`; the loaded bounds
come from the actual compressed GLB (`[-0.2748, -1.3554, -0.2748]` to
`[0.2748, 0, 0.2748]`). The late arrival is the same loader resolving after the
initial capture, and its face mean changes by `-0.00434` while exactly one
product remains live. Generation recovery releases every active target before the analytic
fallback, then installs two active targets and one product on re-enable. Moving
the highlight changes the steel patch by `0.00643` WebGPU / `0.00627` WebGL2
without a capture or key change, and moving the mapped sources changes it by
`0.4202` without an install. The matched-patch oracle reports ΔE00 `0.000` for
steel, polished dielectric at the first anchor, and steel at a second anchor in
the same Room; the second anchor is a recorded cache hit that recomputes its
placement, with exactly one local build, one hit and zero stale inspection replies. The same run records zero
`Destroyed texture "PMREM"` WebGPU validation errors and zero console errors.

**Exit closure:** the five review items above are closed at this head. The
remaining limits below concern fixture breadth and the deliberately different
swatch sampling, not an unmeasured exit.

## Limitations and deviations

These describe the canonical `lf3-local` witness. Where they conflict with the
7 December addendum above, the numeric addendum evidence is authoritative.

- **Fallback fixtures:** open/non-rectangular/stacked Rooms and a receiver spanning the box are
  refused by unit tests, and the runtime fallback path is exercised by disabling the producer
  (the same binding installs P5's analytic field, with the restored local product on re-enable).
  A browser-built two-storey building and a portal-spanning receiver were not constructed; their
  runtime fallback is therefore unmeasured.
- **Asset arrival and Escape counters:** the qualification records a late-asset capture change
  and a generation-recovery counter trace. Escape itself records the teardown product count, not
  a separate per-phase face/filter/lease trace.
- **Material fidelity:** the numeric metal contrast and matte/Artwork ΔE00 are in the addendum.
  Normal-map shimmer/mip variance and shell-shadow eligibility still have no dedicated numeric
  record.
- **Multi-room selection:** `forSurface` and `at` carry only the selected Room, but the browser
  fixture contains one qualified Room. A two-qualified-room project is not witnessed; the guard is
  covered by reading the owner against `selection.room`.
- **Inspection sampling:** the swatch is not a World receiver at the captured anchor; it receives
  the room's prefiltered radiance without a second parallax projection. The in-place Stage frame
  carries the full projection. This is deliberate and is why the transfer identifies the accepted
  capture rather than pretending the swatch is inside the box. The matched-patch oracle compares
  the bound swatch with the Stage patch at two anchor frames, not at arbitrary camera poses.
- **Superseded vocabulary:** `store.superseded` counts aborted builds, not installed products;
  the required "zero superseded installs" is evidenced by `staleCaptures: 0` and one install per
  completed capture.

Nothing here changes the thin-pane refusal, introduces a global scene environment, or lets the
display reproduction recipe select a reflection producer.
