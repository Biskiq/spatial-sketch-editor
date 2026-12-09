# LF6 one diffuse bounce qualification

The matched specimen is a 5 × 3 × 4 m room built from 0.1 m boxes. It has two
roof skylights (west and east, either open or closed by a panel), a neutral grey
plinth whose north face looks at the north wall, and a north wall that takes
either the neutral grey or a vivid red Finish. It also has a remote blocker in
the open courtyard east of the room, a 60 cd shadow-casting practical at the
room centre, and a late-imported matte glTF occluder that can stand in the west
skylight's Sun beam or clear of every beam. Walls run through the slabs and past
each other, and the Sun-side walls have a 0.1 m cavity behind them (see
Limits). Eight white cards on layer 4 read irradiance: one exposed courtyard
card, the ceiling, two floor points, the plinth face and three walls.

The production World optical scope registers the specimen. It obtains the
geographic field from WorldEnvironment's LF4 worker, publishes LF5, and then
publishes the LF6 display bank on the same receivers. The patch camera excludes
punctual lights, so a reading is environment light only: the LF5 direct-sky
field plus one diffuse bounce of Sun, practical and direct sky.

## Reproduce

```sh
cd apps/editor
npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
node tests/e2e/lf6-qualification/run.mjs /tmp/lf6-proof
```

The runner verifies the backend. It forces the fallback by removing WebGPU
availability in the WebGL2 context only. Patch reads are floating-point linear
output without fog, display exposure or output transfer. Mean, median and p95
cover 256 pixels each, and a white card's outgoing luminance converts to
incident lux with π.

## Independent reference

`reference.ts` traces the frozen box and card description analytically. It
shares no visibility capture, surface hierarchy, witness search or integrator
with LF5 or LF6. Each patch point integrates 4,096 cosine-weighted directions
over three rotated sequences. Escaping rays take the disc-free sky or ground
radiance of the same accepted LF4 product. A first hit takes Lambert radiance
`ρ/π · (E_sun + E_practical + E_sky,direct)`:

- `E_sun` and `E_practical` are traced with ray shadows and inverse-square
  falloff.
- `E_sky,direct` is a nested 32-direction cosine integral of escaping sky only.

The path depth is therefore exactly one diffuse reflection. The runner requires
each reference's repeat range to stay below 1% of the exposed reference.

## Checks

Every scenario is measured after the complete epoch settles and is compared
with its own matched reference. Magnitude errors are absolute lux differences,
as a share of the scenario's own exposed grey reference (or of the brightest lamp-lit patch at
night). The limit is 10%.

| Control | Requirement |
| --- | --- |
| Opening open, moved, closed | all patches within 10%; moving the opening changes each patch with the reference's sign; closed interior median and p95 ≤ 1% of the open exposed median |
| Vivid Finish | the plinth face's r/g rises more than 1.5× in both reading and reference; chroma within 10% of the reference |
| Practical at night | lamp-lit patches within 10% of the brightest reference patch; practical off ≤ 1% at median and p95 |
| Imported occluder | late import republishes with zero unsupported participants; moving it into the beam removes > 20% of the plinth face's light in both reading and reference; when its alpha decodes in place (same mesh, material and texture; new image and `source.version`) the bounce republishes and admits part of the beam back in both |
| Remote blocker | moving it republishes the bounce; readings match the new reference |
| Orbit | six camera steps issue zero faces and publications; readings identical |
| Cyclic Undo/Redo | returns the same products within 1% |
| Cancellation | an accepted edit detaches the display; Undo during the bounce cancels or supersedes it, never installs the stale result, and publishes exactly once |
| Detached Preview | pausing issues no work; resuming reproduces the product |
| Cold Save/Load | reloading the saved authored state reproduces the product |
| Fresh Preview | a separate Visitor Preview Canvas installs its own bounce |
| Backends | every scenario agrees across WebGPU and WebGL2 within 2% of exposed; no browser or GPU validation errors |
| Idle | one idle second issues zero LF5, chart or bounce work |

## Measured result

Headless Chromium on an Apple M2 (16 GiB), 960 × 600, 23 participants, 120
settled sites, 98 charts with 6,340 samples. Both backends passed every check
with zero browser or GPU errors. Evidence: [`evidence/`](./evidence/).

| Scenario | Worst patch error (WebGPU / WebGL2) |
| --- | ---: |
| West open | 0.64% / 0.64% |
| East open (moved) | 4.26% / 4.26% (east wall) |
| Sealed | 0.64% / 0.64%; worst interior p95 21.8 lx = 0.33% of 6,692 lx |
| Vivid north wall | 0.64% / 0.62% |
| Practical on at night | 0.55% / 0.78% of the brightest lamp patch |
| Practical off at night | 0 lx everywhere |
| Occluder clear | 0.64% / 0.62% |
| Occluder in beam | 1.98% / 1.98% |
| Occluder alpha decoded in place | 0.64% / 0.62% |
| Remote blocker moved | 0.54% / 0.53% |

- **Bleed.** The plinth face's r/g goes from 1.04 to 21.9. The reference goes
  from 1.04 to 23.4.
- **Occluder in the beam.** The plinth face drops from 1,027 to 281 lx; the
  reference drops from 1,004 to 303 lx. When its alpha decodes in place it
  recovers to 617 lx (reference 586 lx).
- **Backend parity.** WebGPU and WebGL2 differ by at most 0.02% of the exposed
  reference in any scenario.
- **Orbit and idle.** Orbit, idle and paused Preview issued zero LF5, chart and
  bounce faces.
- **Cancellation.** Undo during a bounce cancelled it (1 cancellation) with no
  stale install and exactly one publication.
- **Fresh Preview.** The fresh Preview installed coarse, settled and bounce at
  1.1 / 2.2 / 3.5 s on WebGPU and 1.1 / 4.2 / 6.3 s on WebGL2.

**Elapsed convergence** is measured from the accepted edit to the installed
bounce. It is reported separately from viewport responsiveness.

| | WebGPU | WebGL2 |
| --- | ---: | ---: |
| Cold load: accepted to installed bounce | 5.6 s | 8.2 s |
| Bounce capture (720 faces) / worker integration | 0.18 / 3.83 s | 2.08 / 3.48 s |
| Summed / worst face CPU submission | 81 / 25.5 ms | 337 / 43.4 ms |
| Radiance-only edit (Undo/Redo of a Finish) | 3.7–4.0 s | 5.9–6.2 s |
| Geometry or coverage edit (occluder, alpha decode, blocker) | 5.2–5.4 s | 8.1–8.3 s |
| Frame gaps during bounce work: mean / p95 / max | 16.5 / 16.8 / 16.8 ms | 16.5 / 16.7 / 16.8 ms |
| Frame gaps while orbiting: max | 16.8 ms | 16.8 ms |

Capture and integration run in cancellable steps and a worker. The frame-gap
probe, which spans the vivid edit's bounce, saw no missed 60 Hz frame. Single
face submissions outside it reached 25.5 ms on WebGPU and 59.4 ms on WebGL2,
which can each cost a frame. Worker integration is the measured bottleneck: 2.4 M
chart hits, of which 49% are filled from the sample mean (266 of 6,340
samples had no witness at all and take their chart's mean). Making the witness
search allocation-free and precomputing per-chart cosine weights cut it from
8.4 s to 4.5 s with identical readings; the final run measured 3.5–3.8 s.
LF5's surface acquisition also traces LF6's nearest hits. A binned
surface-area BVH (replacing the median split) and a front-to-back, allocation-free
traversal cut a synthetic 5,616-triangle nearest-hit benchmark from 3.85 s to
about 1.0 s (any-hit: 1.4 s to 0.58 s). That benchmark was a development
measurement and is not committed; the LF5 evidence carries the browser result.
Past depth 40 the tree falls back to median splits, bounding its depth. Resources added by LF6:

- **GPU.** 720,896 bytes of display banks, plus LF6's own 30,720-byte 16²
  capture target (separate from LF5's).
- **CPU, retained.** The chart visibility the bounce reads (escape bits, hit
  distances and the snorm8 hit-plane normals LF6 adds, 3 bytes per hit) is
  18,084,018 bytes here. It lives with LF5's surface epoch. LF5's own
  `surface.retainedBytes` still counts only the escape bits.
- **Worst case.** At the 8,192-sample chart cap, with about 768 hemisphere
  directions per sample all blocked, retained hits and normals reach about
  44 MB (7 bytes each), plus 1.5 MB of escape bits. The bounce's worker clone
  doubles that transiently, and the surface worker's growing hit buffer and
  final copy can briefly hold about as much again: on the order of 100 MB at
  the cap. This room is well under it.
- **CPU, transient.** 2,211,840 bytes of site hit radiance per epoch. The
  worker receives a structured clone of the visibility, so one bounce peaks at
  20,817,874 transient bytes (`peakTransientBytes`), not counting the worker's
  copy of the site radiance and hit offsets.

## Architecture

LF6 runs after the settled LF5 publication, in the same cancellable producer job,
over the same sparse sites:

1. **Capture.** Capture variants render every site's 6 × 16² faces into one
   reused 16² target. Each MaterialStore material (shared by content key) gets
   one cached variant cloned from it. The clone keeps the same maps, remapped
   albedo and coverage, but uses a Lambert lighting model. For PBR it uses the
   `diffuseContribution` lobe without the display's (1 − F) Fresnel weight,
   which slightly overstates dielectric hit radiance (a limit, below). Every light participates, with its own shadow
   map. The variants read the LF5 **direct** bank only. Glossy lobes, linked Glow,
   ambient, hemisphere and probe light, fog and any earlier LF6 result are
   excluded by construction, so nothing can recurse. Uncertain participants
   render black and are counted as unsupported.
2. **Integrate.** A worker integrates `E = Σ [escape ? L_sky : L_hit] cos ΔΩ` with
   the same LF4 quadrature as LF5:
   - **Sites.** Each site's own captures give its irradiance tile.
   - **Charts.** Every chart sample reuses LF5's escape bitset. Its retained
     closest-hit distance, side and plane normal locate the hit point. A nearby
     site is admitted as a **witness** only when all four bilinear taps show
     the same face at the hit depth, and the site lies on the receiver's side of
     the hit plane (thin-wall test). Unwitnessed directions take the sample's
     mean witnessed radiance.
3. **Install.** The result goes to a second **display** bank on both receivers.
   Display materials read it, and capture variants never do. Until the bounce
   installs, the display shows a copy of LF5, so a stale bounce is never shown.
   LF3 specular captures wait for the bounce: the one arrow runs from diffuse to
   specular.

**Invalidation.** A radiance edit (Finish, light, Sun, practical) keeps the LF5
visibility, detaches the display at once and re-bounces. A geometry or coverage
edit follows LF5's retirement and invalidates everything. The bounce is keyed by
the LF5 epoch, the World revision and a radiance key over materials and lights,
so a superseded result is dropped, never installed.

**Horizontal charts.** LF6 also charts horizontal static receivers, but only
from the chart budget that sides leave. Sides are admitted first under LF5's
whole-mesh rule, so a horizontal chart never displaces a qualified side.
Under one bounce nearly all of a ceiling's light is reflected. In a development
run (not committed evidence) the 2 m lattice alone read the open-west ceiling
at 38.5 lx against its 258 lx reference, and charting it read 299.9 lx. The
committed evidence uses a 4096-sample reference. Floor patches also
moved within the reference tolerance. On the LF5 qualification room this raised
charts from 52 to 81, samples from 3,960 to 6,796 and retained chart masks from
760,320 to 1,304,832 bytes. With nearest-hit tracing, surface acquisition went
from 0.78 s to 1.37 s and WebGPU open settled install from 1.0 s to 1.6 s
(WebGL2 2.6 s, unchanged). The fixed GPU allocation is unchanged, and LF5's
gate and its continuous-slab adversary pass unchanged on both backends. This
reverses LF5's recorded "retain the hybrid" sample economy and needs owner
acknowledgement. Horizontal receivers keep the
sparse field until their chart installs, so coarse recovery is unchanged.

## Limits and deviations

- **Sun contact band.** The Stage Sun uses a 2048² map with a 0.02 m normal bias,
  and the specimen's walls are 0.1 m boxes. On a single-leaf Sun-side wall,
  interior points within the bias band of the sunlit exterior face read as lit.
  This produces bright seam lines in the beauty render. The bounce captures
  those surfaces as emitters, which overestimated the plinth face by about 18×.
  The specimen therefore gives its Sun-side walls a cavity. The limit belongs to
  the existing Sun shadow settings, not to LF6, and it remains visible in the
  beauty render of thin single-leaf walls.
- **LF5 harness read.** The LF5 specimen's shell casts no Sun shadow, so its
  rendered interior is sunlit. The bounce faithfully reflects that light, which
  is unphysical for LF5's sky-only reference. The LF5 harness now detaches the
  display bank before reading, so it measures the same direct-sky field as
  before. Its thresholds are unchanged.
- **Witness fill.** About half of the blocked chart directions have no same-face
  witness among the 64 surrounding sites and take the sample's mean witnessed
  radiance. A sample with no witness at all takes its chart's mean, so no
  receiver loses its bounce. The reference agrees within the stated errors here; rooms whose
  reflectors are far from every site rely more on that fill. The sparse lattice
  density, not the integral, limits this.
- **Convergence time.** About 3.5–3.8 s of worker integration per epoch exceeds the
  plan's "seconds" design target in spirit. It is measured, bounded and off the
  viewport, but not yet optimized beyond allocation removal.
- **Shadow refresh during capture.** When a bounce unit reveals a
  presentation-hidden wall or draws a black stand-in, every shadow-casting
  light redraws its map on the next display frame. With such participants this
  can repeat for most of the ~360 units of a bounce. The specimen has neither,
  so the frame-gap evidence does not cover that cost.
- **Undecoded images.** The alpha-decode control swaps one decoded image for
  another. An image with no dimensions yet (read as no coverage) is not
  witnessed separately. Bounce abort accounting (`takeAborted`) is covered by
  the browser cancellation step only.
- **PBR capture lobe.** Capture variants omit the (1 − F) Fresnel weight that
  the display applies to the diffuse lobe. For dielectric F0 0.04 at normal
  incidence this overstates hit radiance by about 4%, more at grazing view. The
  specimen's Finishes are Lambert, so the evidence does not exercise this.
- **Chart budget.** Charts are capped at 48 per mesh, 512 in all and 8,192
  samples (this room uses 6,340). A mesh whose sides exceed the cap loses all
  of its charts and falls back to the sparse lattice, as in LF5. Horizontal
  charts only take leftover budget, but larger Worlds will reach the cap sooner
  than LF5 alone did.
- **Scope.** One bounce only; diffuse response only (metals reflect nothing
  diffusely). Animated, deforming or uncertain participants are black in
  captures and counted. The qualified scope is this specimen and its states.
