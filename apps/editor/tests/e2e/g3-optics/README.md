# G3 · general specular chains and solid transmission

Qualification for G3 of `docs/plans/t2-light-and-form/directional-optics.md`.
Two layers are involved:

- **Witnesses (fast, node).** The production path integrator runs over the
  production V1 capture and `OpticalScene` admission, against independent
  double-precision references. See `tests/lib/render/transport/`.
- **Browser probe (this folder).** It exercises the production consumers on both
  product backends: the optical worker (`optics/scene.worker.ts`, bundled and
  served at the URL the client resolves), its protocol and transfers, the trace
  host, the shading adapter, `createG3Stage` and its overlay, drawn by
  `WebGPURenderer` on WebGPU and on forced WebGL2.

```bash
node tests/e2e/g3-optics/run.mjs tests/e2e/g3-optics/evidence/qualification.json
node tests/e2e/g3-optics/run.mjs tests/e2e/g3-optics/evidence/navigation.json
node tests/e2e/g3-optics/decode.mjs tests/e2e/g3-optics/evidence/gpu-decode.json
node tests/e2e/g3-optics/preview.mjs tests/e2e/g3-optics/evidence/live-preview.json
node tests/e2e/g3-optics/preview.mjs tests/e2e/g3-optics/evidence/navigation-preview.json
node tests/e2e/g3-optics/navigation-preview.mjs tests/e2e/g3-optics/evidence/navigation-gallery.json
```

## Ownership: one producer per pixel

| Contribution | Producer |
| --- | --- |
| Native 1:1 tile pixel whose 2×2 sub-pixel probe meets a qualified solid, a thin sheet, or a sharp metal (metalness ≥ 0.5, roughness ≤ 0.5), with all path samples qualified | G3 view tile: complete path radiance replaces raster + D1 + PMREM via premultiplied-alpha compositing |
| Mixed-resolution (`scale < 1`, viewport > 480 px) tile pixel | Conservative 5-point (`centre` + 4 quadrants) strict interior ownership (`5/5` owned), labelled `mixed-resolution-conservative-ownership`; boundary and thin-foreground pixels stay raster-owned (`alpha = 0`) so upsampling never bleeds over foreground occluders |
| Any pixel with an unresolved transport termination (`uncertain-paths`, `solid-stack-mismatch`, `stackOverflow`, `unshaded-material`, `non-finite-throughput`, i.e. `sample.qualified === false`, `invalidCount > 0`), or any refused solid | Withheld from tile replacement (`alpha = 0`, counted in `unresolved`); raster direct + D1 retained diffuse preserved unchanged, and refused solids fall back to safe opaque presentation |
| Diffuse continuation inside a G3 path | D1's settled radiance `B/π` scaled by directional coupling `κ(wo) = (1 − F_coat(wo)) · (1 − F_spec(wo)) · (1 − E_sheen(wo))` when D1's reflectance matches the tile's shading, while remaining specular/coat/sheen lobes continue independently (labelled `closure-directional-coupling` when layered/dielectric coupling is active); otherwise traced and labelled `closure-unavailable` / `closure-reflectance-mismatch` |
| Caustic paths (`L S+ D ... E`: light reaching a diffuse lobe via one or more physical specular lobes — dielectric R/T, thin-sheet reflection `R_sheet`, GGX dielectric/conductor specular, or C2 clearcoat) | G4. Classified by physical scattering lobe (`evaluateCraftBsdfSplit` / `evaluateSurfaceSplit` + stochastic lobe split, never by sampling proposal or material identity) and excluded from both per-lobe NEE and all emitter-hit terminations (`rectHit`, sky/sun `escape`, and emissive meshes `shading.emission`), counting omissions as `caustic-omitted`. Ordinary non-caustic paths (`L S+ E`, `L D ... E`, `L T_sheet D ... E`, `L D S+ D ... E`) are preserved |
| Thin pane on a straight segment | G2's `T_sheet`. G3 traverses a sheet as a sheet, not as a solid |
| Navigation (camera moving) | **G3 navigation follow-up** (`solid-navigation-*`): validated object-local exit table per captured mesh + sorted material indices + medium, shared across compatible occurrences; analytic ray-sphere path for qualified spheres; entry/exit Fresnel, TIR chain, Beer attenuation and local PMREM / screen-space / analytic reflection. The settled tile is hidden and its job aborted during motion; the tile returns as authority at rest |

The overlay is drawn last in the World pass, before tone mapping, and is gated
per draw to the main camera only, so G2's secondary views, LF3 capture and
shadow passes never see it.

## Witness set (`tests/lib/render/transport/`)

| Exit item | Test | Reference |
| --- | --- | --- |
| Slab at normal incidence (incoherent multi-bounce Fresnel + Beer); Snell lateral offset | `g3-witnesses` | closed-form slab, ray geometry |
| Critical angle / TIR | `g3-witnesses` | `asin(1/n)` |
| Two mirrors (off-camera chain) | `g3-witnesses` | `F0²·L` |
| Adaptive exit table on slab, stepped and concave solids | `solid-exit-table` | independent ray trace; bounded offset, distance, normal, direction and transmission; branch tags; explicit refusals |
| Analytic sphere table and trapped TIR | `solid-exit-table`, browser navigation witness | exact ray-sphere; trapped TIR must refuse |
| Stage cache, binding withdrawal and budget | `solid-navigation-stage` | fake optical client; shared table, immediate restore, refusal and budget labels |
| Equal front depth, two thicknesses (plate vs stepped slab) | `g3-media` absorption | `exp(−σa d)`, 1e-6 |
| Closed glass furnace, 3 views | `g3-media` | `L` (energy conservation) |
| Concave closed glass (torus, re-entry) | `g3-media` | `L` |
| Nested air pocket; water inside glass | `g3-media` | `L`, stack order |
| Rough glass | `g3-media` | `0.85 L < mean ≤ L` (single-scatter loss) |
| GGX rough-lobe integration | `g3-media` rough metal | 400×800 midpoint quadrature, 4σ |
| Prism dispersion order | `g3-media` | independent 2-D Snell, blue > 2·red at the blue strip and vice versa |
| Progressive spectral stratification | `g3-media` | every 2ᵏ prefix covers 2ᵏ bins |
| Unclosed import | `g3-media` | `solid-open` refusal; hit `uncertain` |
| Shadow segment through a solid | `g3-media` | `refracted-path-required` refusal |
| D1 closure exclusivity | `g3-media` | mirror → wall equals B exactly; zero traced indirect |
| Ownership mask, cumulative passes, determinism, cancel, supersede, obsolete epoch, closure labels | `g3-host` | exact |
| Camera-motion restart, stale tile after Undo, D1 serial change, no D1, dispose | `g3-host` (stage) | exact |
| Thin-sheet MIS provenance, rough-dielectric exit MIS, grazing NEE unbiasedness, D1 diffuse-only closure with glossy specular & grazing `κ(wo)` coupling, G3/G4 physical-lobe caustic exclusion (`L S+ D ... E` across C2 craft diffuse/coat, combined glossy+diffuse walls, thin-sheet reflection `R_sheet`, and emissive meshes `shading.emission`), qualified-sample withholding on unresolved paths, opaque dielectric & C2 clearcoat energy conservation, zero-transmittance Beer robustness, winding-number pocket containment, identical/touching solid refusal, stage pause/resume-after-settled (`endedFor`), material-edit/superseded/renderer-swap/refused-fallback/non-geo withholding | `g3-adversarial` | emissive controls, analytic, exact |

## Measured at the installed configuration

Packaged Playwright Chromium (HeadlessChrome 153) on this macOS laptop, with
8 logical cores. The worker is single-threaded. Evidence is in
`evidence/qualification.json`.

**Convergence (WebGPU page, production worker).** Furnace: a rotated box and a
dispersive torus (Cauchy A = 1.5, B = 0.008 µm²) in a uniform sky. 96×64 tile,
790 owned pixels (2×2 stratified probe). Error is relative to the exact L.

| spp | bias | RMSE | cumulative ms |
| ---: | ---: | ---: | ---: |
| 1 | +1.74 % | 1.47 | 65 |
| 4 | −0.63 % | 0.30 | 171 |
| 16 | −0.42 % | 0.099 | 437 |
| 64 | −0.15 % | 0.051 | 1306 |
| 256 | −0.19 % | 0.028 | 4837 |

The first pass arrives at about 147 ms. RMSE falls as about 1/√spp. The large
per-sample spread at low spp comes from the dispersive pixels: one sampled
wavelength projects to signed RGB.

**Composite & desktop occlusion (both backends, `evidence/qualification.json`).**
192×128 native tile (`64 spp`, `3042` owned pixels) with real D1 worker solve +
G3 closure, plus a desktop `640×420` (capped to `480×315`, conservative 5-point
ownership) optical glass block occluded by a thin opaque foreground bar.

| | WebGPU | WebGL2 |
| --- | ---: | ---: |
| Tile ownership vs raster silhouette (1-px 2×2 boundary band) | 100 / 3042 | 100 / 3042 |
| Owned pixel vs tile radiance (max rel.) | 9.6e-4 (half float) | 9.7e-4 |
| Unowned pixel vs raster-only (max abs.) | 0 | 0 |
| Real D1 closure hits in worker | 129 914 | 130 144 |
| Secondary camera (capture) isolation error | 0 | 0 |
| Desktop `640×420` → `480×315` thin foreground bar preservation (84 px, max err) | 0 | 0 |
| Desktop `640×420` interior glass furnace mean (target `1.500`) | 1.4996 | 1.4998 |
| Desktop `640×420` silhouette max halo dip vs `min(raster, interior)` (bound `< 0.075`) | 0.0113 | 0.0105 |
| Tile settle (worker ms) | ≈4.2 s | ≈4.6 s |
| Frame (CPU submit, ms) without / with overlay | 0.13 / 0.10 | 0.42 / 0.54 |
| Overlay texture | 196 608 B | 196 608 B |
| Worker tile buffer | 1 228 800 B | 1 228 800 B |
| Motion hides + aborts; restarts at rest; Undo hides; recovers; no D1 → no tile | ✓ | ✓ |

**Live Preview (`VisitorPreviewSurface`, both backends, `evidence/live-preview.json`).**
Mounts the production `VisitorPreviewSurface` with the compiled geographic-sky
court and a closed `optical-solid/v1` glass box (`640×420` → `480×315`, `64 spp`).

| | WebGPU | WebGL2 |
| --- | ---: | ---: |
| D1 fine published (`skylight:bounce`) | ✓ (`12765.05`) | ✓ (`12765.05`) |
| G3 final tile published (`g3:pass`, `closure: "d1"`) | ✓ (`8277` owned, `0` unresolved) | ✓ (`8277` owned, `0` unresolved) |
| Real D1 closure hits | 314 586 | 313 683 |
| Labels | `caustic-omitted`, `closure-diffuse-only`, `closure-directional-coupling`, `mixed-resolution-conservative-ownership`, `tile-resolution-capped` | same |
| Page errors | 0 | 0 |

**G2 WebGPU intermittent failure isolation.**
In a 10×10 interleaved paired A/B experiment (`20` fresh Chromium runs alternating
`origin/main` `0dd136037` and G3 on every round under identical conditions),
`g2-optics/run.mjs` (which does not import or activate G3 `transport/`) yielded
identical pass rates on both arms: **9/10 WebGPU** (1 failure on `origin/main`
round 8, 1 failure on G3 round 9) and **10/10 WebGL2**, with
`rasterDirectShadowed` passing 10/10 on both arms. This establishes experimental
independence from G3; the intermittent WebGPU failure is tracked separately as a
pre-existing G2 WebGPU timing sensitivity.

The probe determines the row order of the scene-linear half-float target and
the 8-bit canvas independently, using an asymmetric top-left-quadrant witness.
At the installed configuration the half-float target is top-down on WebGPU and
bottom-up on WebGL2, while the presented canvas is top-down on both. The
witness also verifies that applying the opposite row order vertically inverts
the quadrant, so an accidental shared or inverted mapping fails the gate.

## G3 navigation follow-up

Recorded during G3 acceptance in PR #584: a settled G3 tile is the reference
authority, but it takes seconds to converge and is hidden while the camera
moves. The deferred capability is a responsive, physically grounded solid
transmission presentation during continuous navigation, not a generic
reflection capture or screen-space distortion.

### Adopted mechanism

- **Object-local exit geometry.** `OpticalScene.solidExitTable()` (worker
  protocol `solid-table`) builds a table from the captured qualified V1
  admission mesh. The key is `solidTableKey(mesh, mediumKey, materialIndices)`
  = captured local mesh + sorted material indices + medium. It is independent
  of world placement, so geometry preparation is shared by every compatible
  occurrence and survives rigid motion, replacement and install epochs.
- **Cache and binding authority are separate.** The table cache is immutable
  geometry. A mesh draws navigation material only while the **current**
  accepted optical install still qualifies that occurrence. Missing,
  superseded, refused, deforming, nested, multi-component, non-uniformly
  scaled or unqualified occurrences restore their original material in the
  same frame. Cached tables stay available for later reuse; stale pending work
  is aborted and can never bind under a newer install.
- **Direction set and lookup.** Six cube faces, each with a 6×6 grid of
  direction nodes (216 nodes per table) and 5×5 interpolation intervals (150
  per face). Axis-aligned directions lie at interval centres; octahedral
  encoding is used only for stored directions and normals. The runtime lookup
  is an 8×8 grid per face (384 patch identifiers, 0–383) stored as one R32F
  value per cell, with an exact −1 refusal sentinel. A lookup cell with no
  surface sample is refused; a neighbouring patch is never borrowed without
  coverage.
- **Adaptive, validated table.** The entry quadtree starts at 4×4 per face and
  splits to 8×8 when probes disagree in branch/exit face, exit orientation,
  offset or path length beyond tolerance. The representative entry is the
  actual surface sample nearest the area-weighted centroid, so it never leaves
  the surface. Every published direction node is validated against every
  surface sample in its patch. Interpolation is allowed only when all four
  nodes are valid, share TIR count and smooth branch, and the interval's
  support flag passed validation; otherwise the query is refused explicitly.
  Support is one R8 texel per (patch, face, direction interval). Labels include
  `solid-navigation-table`, `solid-navigation-adaptive`,
  `solid-navigation-cube-directions`, `solid-navigation-validated`,
  `solid-navigation-subdivided` when a cell splits,
  `solid-navigation-refused-cells` when lookup cells are refused, and
  `solid-navigation-cell-fallback` when interpolation intervals are refused.
- **Exit paths.** Each entry ray is cast into the object from the camera side
  against the admission BVH. The nearest exit face gives the outgoing
  direction by G3's own `sampleDielectric` exit refraction (inside-to-outside,
  `eta = 1 / ior`), TIR chaining when the exit is above critical, the exit normal,
  lateral offset and internal path length. The path length includes the entry
  epsilon so Beer attenuation matches the G3 slab convention. TIR chains are
  represented up to four internal bounces; a cell that needs more is refused.
- **Bounds and packing.** Validation tolerances are 0.03 of the local bounding
  diagonal for offset and distance, 0.995 dot product for normal and direction,
  and 0.015 absolute for exit transmission. One table is capped at 12 million
  validation casts; the builder is a cooperative generator that yields at
  bounded cast counts for worker cancellation. Each (patch, direction node)
  record uses five RGBA32F texels: offset + distance; outward normal + final
  internal exit direction; offset gradients; normal tangent gradients; flags
  (validity + TIR count) and branch tag. The texture is
  `(patchCount × 5) × (directionCount + 1)`; the last row stores each patch's
  representative entry position. Outgoing direction and exit Fresnel are
  derived analytically in the shader. The affine entry model uses the **entry
  face plane**, not the direction cube face.
- **Analytic sphere.** A closed mesh whose vertices lie on a sphere within 1 %,
  whose outward normals are radial within 0.995, and whose probe casts agree
  with the analytic sphere within half the validation tolerances is published
  as `solid-navigation-analytic-sphere` + `solid-navigation-validated` with
  `patchCount = 0` and `bytes = 0`. The CPU sampler and shader use the exact
  ray-sphere intersection and the same exit optics. Trapped TIR is refused
  (`valid: false`) instead of being approximated. Probe casts start inside the
  polyhedron so a tessellated sphere cannot be mistaken for a near chord.
- **Production material.** `createSolidNavigationMaterial` replaces the
  admitted mesh material only while the table is ready. It is a
  `MeshBasicNodeMaterial` in the transparent pass, `DoubleSide`, with the
  five-texel table decode, entry/exit Fresnel, the stored TIR chain, Beer
  attenuation, a local PMREM box projection bound per occurrence, and
  screen-space / analytic fallbacks when no local reflection is bound. It is
  tagged `biskiqCaptureQuiet` so capture/skylight passes never see it, labelled
  `solid-navigation-raster` and `solid-navigation-transparent-pass`.
- **Stage ownership.** `createSolidNavigationStage` is created by the shared
  `provideWorldReflections` context, so **both** the Stage and the detached
  Preview use the same production path. It admits only qualified
  `optical-solid/v1` solids, shares table textures per table key, restores the
  original material immediately on refusal/disposal, and aborts pending table
  work on disposal or install change. Tables are owned and disposed by the
  stage. The stage accepts rigid, mirrored or uniformly scaled occurrences
  (equal-length orthogonal axes); non-uniform scale or shear is refused because
  the local isotropic table cannot represent an anisotropic world metric.
- **Residency accounting.** Each cached table keeps its CPU arrays (used for
  WebGL upload and diagnostics) and its GPU textures. The stage counts both
  against a **32 MiB combined CPU + GPU budget per Canvas** and evicts only
  unreferenced tables by least-recent use. Worker scratch and transfer bytes
  are reported separately and are never folded into that budget; peak resident
  and peak accounted bytes are reported. A single worst-case table is
  13 450 752 B (384 patches), so at most two worst-case tables fit at once.
- **Recovery.** Nested solids (AABB containment), deforming/capture-uncertain
  meshes, multi-component meshes, non-uniformly scaled occurrences,
  unqualified/refused solids, table refusals/errors and over-budget tables
  keep the original r187 physical-transmission material
  (`solid-navigation-approximate`) and record a specific refusal label
  (`solid-navigation-nested-refused`, `solid-navigation-deforming-refused`,
  `solid-navigation-components-refused`, `solid-navigation-scaled-refused`,
  `solid-navigation-budget`, `solid-navigation-table-refused`,
  `solid-navigation-table-error`). Before a table is ready the original
  material is also retained. The settled G3 tile remains the reference
  authority and replaces the raster when it arrives at rest.

### Rejected alternatives

- **Generic reflection capture / screen-space distortion:** does not preserve
  internal travel, interface orientation or branch validity; explicitly
  excluded by the brief.
- **Analytic slab/ellipsoid only:** cheap but cannot represent arbitrary
  captured meshes, concave exits or per-face orientation; the tabulated
  object-local exit map covers the admitted mesh family and reuses the G3
  `sampleDielectric` exit authority. A qualified sphere is the one exact
  analytic special case, not a general curved-surface substitute.
- **Finer direction grid or per-occurrence tables:** a larger grid raises
  build time, memory and GPU texture cost for diminishing visible benefit;
  per-occurrence tables duplicate geometry preparation for identical
  occurrences. The 216-node / 150-interval cube set is exact on axis-aligned
  paths and is shared by mesh + sorted material indices + medium key.
- **Per-pixel path tracing in the navigation shader:** not compatible with the
  ordinary-device frame budget and duplicates the settled G3 integrator;
  navigation uses the precomputed exit map and keeps G3 for rest.
- **Showing the G3 tile while moving:** the tile is not converged and is
  aborted on motion; the accepted ownership rule hides it, so navigation is
  the only non-fallback transmission producer during motion.
- **Accepting non-uniform scale:** the table is isotropic in local space.
  Transforming it through a non-uniform world scale would change Snell angles
  and normals incorrectly, so the stage refuses the occurrence instead of
  publishing a plausible but wrong result.

### Approximation boundaries and limitations

- The table is prepared for a captured local mesh in its local frame. It is
  reused across rigid, mirrored or uniformly scaled occurrences of that mesh
  and material range, but **not** for deforming meshes, nested solids,
  multi-component meshes, non-uniformly scaled occurrences, or admissions
  that were not qualified / capture-stable; those fall back to
  `solid-navigation-approximate`.
- Direction resolution is 216 nodes / 150 intervals over the cube faces with
  an 8×8 lookup grid per face; adaptive subdivision stops at 8×8. High-frequency
  exit geometry, thin features and grazing angles can therefore differ from
  the settled G3 path. The strict validator refuses under-resolved cells and
  intervals rather than publishing an unresolved maximum-depth approximation;
  measured adaptive coverage is therefore low on the stepped and concave
  witnesses (see below).
- The table stores one exit-refraction direction, a TIR chain of up to four
  internal bounces and the exit path length. Rough dielectrics use the
  approximate label; dispersion is metadata/Cauchy approximate and is not a
  per-wavelength transport in navigation. Multi-bounce internal reflection
  beyond the stored chain is not simulated in the navigation material.
- Reflection during navigation is a local PMREM box projection when the
  reflection scope provides one, with screen-space and analytic fallbacks
  otherwise. It is not a G3/G4 path; off-screen or missing reflection and
  caustic light are not recovered. The navigation material does not absorb I1
  temporal reconstruction or I2 glossy directional-cache work.
- Table preparation is asynchronous on the optical worker; first frames after
  admission use the original material until the table arrives. The combined
  CPU + GPU cache is capped at 32 MiB per Canvas; LRU eviction can cause a
  rebuild if many distinct meshes are visited. A worst-case 384-patch table
  uses 13 450 752 B, so two such tables nearly fill the budget.
- At rest the settled G3 tile still owns qualified pixels. The navigation probe
  compares the navigation raster against the settled tile in **three distinct
  diagnostic cases**: synthetic local PMREM (90° azimuth wall quadrant: wall
  0.75, sky 1.5), scene-matched wall PMREM (equirectangular PMREM mapped to the
  actual wall plane at z = −2.4, wall 0.75, sky 1.5), and uniform sky (1.5 in
  both the scene and the local PMREM, no wall). These are approximate raster
  comparisons, not claims of exact G3 equality under the Preview's real
  reflection environment and not bounded accuracy metrics; the independent
  witness below measures the bounded metrics.
- **Authoritative radiometry vs presentation.** The authoritative comparison is
  the scene-linear half-float target readback, with each readback's row order
  determined independently by the asymmetric witness. The clipped 8-bit canvas
  comparison is retained only as a separately labelled presentation metric:
  clipping compresses values above 1.0, so it hides overbright differences and
  can understate or distort the scene-linear error (for example, uniform-sky
  scene error is about 10% half-float but 34% on the clipped canvas).
- **Silhouette disagreement is reported separately.** The tile owns 3042
  pixels; 2942 match the raster silhouette and form the interior radiometric
  comparison. The remaining 100 tile-only edge pixels (3.29% of tile-owned; 0
  raster-only) are reported as a distinct silhouette-disagreement set with
  their own radiometry rather than hidden inside the interior mean or removed
  from the evidence. The tile-owned-all comparison is also retained.
- **What the controls isolate, and what they do not.** Moving from the synthetic
  local PMREM to the scene-matched wall PMREM reduces the authoritative interior
  error from 34–37% to 24–26% on both backends, experimentally showing that
  environment representation contributes materially to the synthetic-case
  discrepancy. The uniform-sky control removes wall/environment directional
  variation and leaves about 10% interior error; this isolates a residual
  discrepancy that is not explained by environment geometry mismatch alone,
  but it does **not** decompose that residual into omitted internal Fresnel
  reflections, PMREM sampling, table interpolation, or other approximations.
  Known model limitations (single exit-refraction direction with a TIR chain
  up to four bounces, PMREM box projection, 8×8 adaptive-table resolution) are
  recorded separately from these isolated experimental causes.
- **Potential future improvement opportunities (not obligations):** additional
  internal Fresnel contributions beyond the stored chain, a more faithful
  environment representation for navigation reflection, and higher or more
  flexible adaptive-table coverage. These are recorded as opportunities, not
  required changes to the settled G3 authority, exit-table architecture,
  analytic sphere specialization or conservative refusals.
- The analytic sphere path applies only to a qualified closed sphere. A
  tessellated sphere that fails the vertex, normal or probe-cast checks stays
  on the adaptive table. Trapped TIR on the analytic path is refused, not
  approximated.
- The Preview and gallery fixtures use cube dimensions for their glass blocks
  because the production primitive is a unit box scaled by authored
  dimensions, and the stage refuses non-uniform scale. The screenshots show
  cubes, not the earlier rectangular blocks.

### Measured navigation evidence

- **Unit witnesses:** `solid-exit-table.test.ts` (8 pass),
  `solid-navigation-stage.test.ts` (3 pass), `g3-media.test.ts` (14 pass,
  including the scene table witness). `npm run check`: 0 errors, 12 existing
  warnings.
- **Browser GPU decode (`evidence/gpu-decode.json`, both backends):** 82 944
  queries = 384 lookup cells × 216 direction nodes. Every pixel is compared
  against the CPU canonical row; boundary patch identifiers 254, 255, 256 and
  383 are verified (4/4); decode mismatches are `[0, 0, 0, 0]`; maximum errors
  are `[0.000031, 0.000479, 0.000488, 0.000488]`; `invalidCpu` is 0. Readback
  is top-down on WebGPU and bottom-up on WebGL2; the probe derives the row
  order from the expected row identifiers. Both backends pass.
- **Stage probe (`evidence/navigation.json`, both backends):** navigation
  stage bound with 2 tables / 2 bindings (the probe's two control media),
  17 936 384 B combined (8 968 192 CPU + 8 968 192 GPU), 512 patches, 0
  refusals, 0 pending; labels include `solid-navigation-table`,
  `solid-navigation-adaptive`, `solid-navigation-cube-directions`,
  `solid-navigation-raster`, `solid-navigation-tir-chain`,
  `solid-navigation-transparent-pass`, `solid-navigation-validated`.
  The probe waits for both expected bindings before it reads the raster.
  Readback witness: the scene-linear half-float target is top-down on WebGPU
  and bottom-up on WebGL2, the 8-bit canvas is top-down on both, and each
  convention is detected independently; the asymmetric inversion witness
  passes. All stage gates pass.
  Authoritative scene-linear half-float interior comparison (2942 matched
  interior pixels; the 100 tile-owned / 0 raster-only silhouette-disagreement
  edge pixels, 3.29% of tile-owned, are reported separately with their own
  error):
  - **Synthetic local PMREM:** 34.15% WebGPU / 36.31% WebGL2 mean relative
    error (signed +5.33% / +5.06%; clipped-canvas presentation 22.86% /
    24.65%).
  - **Scene-matched wall PMREM:** 24.88% / 25.50% (signed −24.36% / −25.24%;
    presentation 24.97% / 25.56%).
  - **Uniform sky:** 10.15% / 10.04% (signed −9.72% / −9.49%; presentation
    33.77% / 33.60%).
  - PMREM sanity probes read 1.125 (synthetic), 0.75 (scene-matched wall) and
    1.5 (uniform sky) on both backends. Tile-owned including silhouette
    disagreement: 36.32% / 38.40% synthetic, 27.35% / 27.95% wall, 10.07% /
    9.99% uniform. Silhouette-disagreement boundary error: 100% (navigation
    raster 0 on the 100 tile-only edge pixels) for synthetic and wall;
    7.70% / 8.72% for uniform sky.
  These comparisons are approximate and are not the bounded accuracy claim.
  The committed evidence is one capture; fresh runs vary slightly because the
  settled tile is a Monte Carlo solve, while the control ordering and all gates
  remain stable.
- **Independent navigation witness (same `navigation.json`, both backends):**
  production `buildSolidExitTable` plus an independent ray trace for slab,
  stepped and concave solids; production worker table plus an independent
  analytic sphere for the sphere. All gates pass, with zero unexpected valid
  samples and zero branch mismatches.
  - Slab: 384 patches, 96 reference-valid queries, 32 both-valid, coverage
    0.33333, refusal rate 0.66667; maximum offset 0, distance 0, normal dot 1,
    direction dot 1, transmission 0, attenuation 0.
  - Stepped: 352 patches, 160 reference-valid queries, 43 both-valid, coverage
    0.26875, refusal rate 0.73125; maximum offset 0, distance 0.016157, normal
    dot 1, direction dot 0.999838, transmission 0.000246, attenuation
    0.008956.
  - Concave torus: 112 patches, 252 reference-valid queries, 8 both-valid,
    coverage 0.03175, refusal rate 0.96825; maximum offset 0.012722, distance
    0.012675, normal dot 0.998509, direction dot 0.99954, transmission
    0.000552, attenuation 0.011639.
  - Analytic sphere: 0 patches, 0 bytes; 528 valid queries (tilts 0°, 20°,
    35°) and 48 trapped TIR queries at 50°. CPU coverage 1, trapped TIR
    refused 48/48, all CPU errors 0. GPU coverage 1, valid 528, trapped 48,
    CPU mismatches 0, maximum offset 0.001198, maximum distance 0.000376,
    minimum normal dot 0.998574, minimum direction dot 0.998574, maximum
    transmission 0.000288. Tolerance: offset/distance 0.03 × diagonal
    (2.59808), normal/direction dot 0.995, transmission 0.015. All sphere
    gates pass on both backends.
- **Preview (`evidence/navigation-preview.json`, both backends):** production
  `VisitorPreviewSurface` with a closed `optical-solid/v1` glass cube; one
  table / one binding, 13 450 752 B, 384 patches, 0 refusals;
  `navigationBound`, `navigationTable`, `navigationLabels`,
  `navigationMovingBound`, `navigationTileHiddenOnMotion` and
  `zeroPageErrors` all pass. The settled G3 final tile is still published at
  rest (7579 owned, 0 unresolved).
- **Preview gallery (`evidence/navigation-gallery.json`, both backends):**
  `?nav=1` mounts two identical glass cubes sharing one captured mesh and
  medium. One table / two bindings confirms reuse; both bindings stay active
  during the continuous drag while the tile is hidden; zero page errors. The
  settled G3 final tile is published at rest (19 932 owned, 0 unresolved).
  Captured frames: `navigation-gallery-{webgpu,webgl2}-{rest,moving}.png`.
  This run used `G3_PREVIEW_TIMEOUT=420000` because the default 120 s page
  timeout expired under host load; the evidence itself passed both backends.
- **Screenshots from the single-block Preview run:**
  `navigation-preview-{webgpu,webgl2}-{rest,moving}.png`.

## Labelled, not qualified

- `solid-navigation-approximate`: original r187 physical transmission is kept
  for nested, deforming, multi-component, non-uniformly scaled,
  unqualified/refused, table-error/refused, over-budget and not-yet-ready
  solids. It is the explicit recovery path, not the qualified navigation
  approximation.
- `solid-navigation-rough-approximate` and
  `solid-navigation-dispersion-approximate`: navigation table/material
  limitations described above.
- `caustic-omitted`: G4's `L S+ D ... E` class (excluded by physical scattering
  lobe from both NEE and all emitter hits).
- `closure-directional-coupling`: D1's isotropic `B/π` scaled by directional
  coupling `κ(wo)` on dielectric/layered surfaces.
- `mixed-resolution-conservative-ownership`: strict 5-point interior ownership
  when `scale < 1`, leaving partial boundary pixels to raster fallback.
- `shading-normal-leak`: a smooth-shaded vertex whose shading normal faces away
  from the arrival side. It is counted, and the furnace gate keeps it below 0.5 %
  of paths.
- **Deliberately bounded path truncation** (`path-truncated`: `MAX_DEPTH = 48`
  or `PATH_TRIANGLE_BUDGET = 4e6` triangle tests): truncates the remaining
  bounces, labels the tile `path-truncated`, and retains the accumulated finite
  sample radiance as qualified. This is a labelled biased approximation: it
  discards the truncated tail instead of continuing it, so it is not Russian
  roulette, which keeps the mean unbiased by dividing the surviving throughput
  by the survival probability.
- **Unresolved transport termination** (`uncertain-paths`, `solid-stack-mismatch`,
  `stackOverflow`, `unshaded-material`, `non-finite-throughput`): marks
  `sample.qualified = false` (`invalidCount > 0`), withholds tile replacement
  for the affected pixel (`alpha = 0`, counted in `unresolved`), and preserves
  raster fallback.
