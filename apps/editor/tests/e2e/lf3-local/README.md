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
| View 1 local vs analytic: mean abs / max luma | 3.7032 / 45.51 | 3.7019 / 45.51 |
| View 1 changed pixels | 254,507 (25.25%) | 254,512 (25.25%) |
| View 2 local vs analytic: mean abs / max | 7.3275 / 103.34 | 7.3352 / 103.34 |
| View 2 changed pixels | 267,417 (26.53%) | 267,428 (26.53%) |
| View 3 local vs analytic (lamp only; Artwork/linen 0) | 0.3215 / 78.52 (18,409 px) | 0.3223 / 79.24 (18,375 px) |
| Local − analytic mean on changed View 2 pixels | −3.73 luma | −3.72 luma |
| Parallax A/B View 2 (same cube, projection off): changed / max | 94,992 / 57.62 | 95,116 / 57.76 |
| Captured face max / mean (six faces) | 0.65–5.17 / 0.107–0.417 | 0.65–5.73 / 0.107–0.417 |

The analytic fallback is P5's own accepted field at the same Sky, Display response and camera. View 3's Artwork and linen remain unchanged (the 18,409 changed pixels are on the hanging lamp). Matte and Artwork ΔE00 are separately measured in `lf3-qualification`.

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
| Filter time, first capture | 8.2 ms | 47.9 ms |
| Live ledger bytes / targets (settled) | 11,664,384 / 3 | 11,664,384 / 3 |
| This World local builds / cache reuse | 1 / 0 | 1 / 0 |
| This World PMREM build | 137.3 ms | 143.0 ms |
| Churn: cancelled faces / stale captures / superseded builds | 5 / 0 / 12 | 4 / 0 / 6 |
| Churn: builds / stale results | 10 / 0 | 6 / 0 |
| Churn: installs / active targets / peak ready | 3 / 2 / 2 | 4 / 2 / 2 |
| Cold Canvas generation | 1 install, local | 1 install, local |
| Escape from Preview: live local products | 1 (Stage only, down from 2) | 1 |
| Page/console errors | none | none |

Every capture installs exactly one product; `staleCaptures` stays zero through the churn, so an
aborted build never installs. The store peaks at two ready products in this fixture (Stage and
Preview generations are independent scopes); the local slot adds the third allowed selection.

### Off-camera screen

The red/neutral card lies on the ceiling above and behind the grazing camera, so its own pixels
are not in the saved View. Under the corrected `CubeCamera` (`fov = -90`) convention, it reflects
exclusively in the cabinet's brass pull (`x ≈ 639–746, y ≈ 477–487`), with zero spill onto the floor:

| Comparison | WebGPU | WebGL2 |
| --- | --- | --- |
| Red vs neutral: changed pixels / max luma | 271 / 9.00 | 274 / 9.00 |
| Red vs neutral bbox | x 639, y 478, 107 × 9 | x 639, y 477, 107 × 10 |
| Neutral vs no card: changed pixels / max | 246 / 7.57 | 241 / 7.57 |
| Neutral vs no card bbox | x 639, y 478, 107 × 5 | x 639, y 478, 106 × 5 |

Both comparisons assert at least 100 changed pixels inside the brass-pull bounding box
(`x ≥ 600, x + width ≤ 800, y ≥ 460, y + height ≤ 510`); a run whose card is unseen or reflected
outside the pull fails. The same numbers reproduce on both backends with no console or page errors.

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

The current `measure-lf3.json` records steel/brass separation `0.1709` on both WebGPU and WebGL2;
matte and Artwork ΔE00 are `0.000`. Teardown has `51` captures, `51` installs, `51` filters, `6`
cancelled faces, `0` stale captures, and `0` bytes or targets of any ledger kind: active, staging,
pooled, pending-retirement and scratch all reach zero after the capture owner is disposed and its
submitted queue settles (including a unit witness that disposes while a face realization or a
`LocalProduct` read lease is in flight, and a delayed-`onSubmittedWorkDone` churn test proving
retirement backpressure keeps `peakStagingTargets <= 2` and `peakTotalTargets <= 4`). Live peak in
qualification is `17,037,312` bytes (`5` peak targets, `2` peak staging targets) on both backends.

Both backends read A raw as `nx` and A projected as `pz` (`0.018184` luma box correction), and B
raw/projected as `px`. At two translated camera poses, the reflected planar wall marker matches the
independent virtual-image / `localReflectionExit` intersection within `1.896 px` (Pose A, tol
`13.393 px`, `3667` px) and `0.669 px` (Pose B, tol `13.254 px`, `3275` px) with `284.621 px`
pose shift and `0.0151 m` exit correspondence. A lifted/sectioned layer-3 panel changes the local
face means (`+0.0084` on face 4). An authored local receiver, a smaller loaded GLB and an oversized
loaded GLB resolve as `local/local/analytic`; the loaded bounds come from the actual compressed GLB
(`[-0.2748, -1.3554, -0.2748]` to `[0.2748, 0, 0.2748]`). The late arrival is the same loader
resolving after the initial capture, and its face mean changes by `-0.00434` WebGPU / `-0.00433`
WebGL2 while exactly one product remains live. Real `<CanvasHost>` generation recovery remounts onto
a second renderer instance (`rendererChanged = true`), drains Gen 1 to `0` targets/bytes, and
rebuilds `2` active targets (`1` install) on Gen 2. Moving the highlight changes the patches by
`0.00565` without a capture or key change, and moving the mapped sources changes them by `0.4814`
without an install. The cross-renderer matched-patch oracle runs on a second independent
`WebGPURenderer` at `(0, 0, 0)` against two distinct anchors (`anchorSeparationDeltaE00 = 35.7573`)
and reports `ΔE00 = 0.000` for steel, polished dielectric, and anchor 2, with `1` local build, `1`
cache hit, `0` stale replies, and `0` inspection targets at teardown. Both backends record zero
console or page errors.

**Exit reconciliation (demonstrated vs deferred):**

- **Demonstrated:** qualified rectangular Room box, 5-candidate origin clearance (`content` bounds only),
  `fov = -90` 6-face HDR capture + PMREM filter, box-parallax projection at two translated poses,
  dielectric 0.40–0.50 roughness taper, zero-irradiance `LocalEnvironmentNode`, cross-renderer
  two-anchor inspection transfer (`anchor`-relative `placementAt`), bounded GPU residency under
  delayed GPU completion, read-lease and `<CanvasHost>` generation teardown/recovery, off-camera
  Study screen reflection in the cabinet brass pull, and all unit/arch/build/CI gates.
- **Explicitly deferred (out of LF3 scope, no weakened contract):**
  - *Interactive Stage Lift/Section UI plane vs uncut Preview:* layer-3 capture participation is
    proven (`+0.0084` face delta), while driving the editor's interactive Section/Lift UI control
    in `lf3-local` is deferred.
  - *Browser-built two-storey / portal-spanning / multi-room project:* refused and unit-tested in
    `local-reflection.test.ts` and runtime-verified via `stage.at()` in `qualification.ts`; no
    separate multi-storey browser project was seeded.
  - *Temporal normal-map shimmer variance metric:* mapped normal/roughness responsiveness without
    capture rebuild is proven (`0.4814`); a continuous frame-to-frame temporal shimmer variance metric
    is deferred.

## Limitations and deviations

These describe the canonical `lf3-local` witness. Where they conflict with the 7 December addendum
and Exit reconciliation above, the addendum and `lf3-qualification/evidence/measure-lf3.json` are
authoritative.

- **Inspection sampling:** `inspection-reflections.ts` recomputes anchor-relative `placementAt(anchor, entry)`
  on every request (including cache hits) and shades the swatch through `prepareLocalReflectionMaterial`,
  verified across two independent renderers and two anchors in `lf3-qualification`.
- **Superseded vocabulary:** `store.superseded` counts aborted builds, not installed products;
  the required "zero superseded installs" is evidenced by `staleCaptures: 0` and one install per
  completed capture.

Nothing here changes the thin-pane refusal, introduces a global scene environment, or lets the
display reproduction recipe select a reflection producer.
