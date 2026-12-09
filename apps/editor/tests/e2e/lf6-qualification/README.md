# LF6 one diffuse bounce qualification

The matched specimen is a 5 × 3 × 4 m room built from 0.1 m boxes. It has two
roof skylights (west and east, either open or closed by a panel), a neutral grey
plinth whose north face looks at the north wall, and a north wall that takes
either the neutral grey or a vivid red Finish. It also has a remote blocker in
the open courtyard east of the room, a 60 cd shadow-casting practical at the
room centre, and a late-imported matte glTF occluder that can stand in the west
skylight's Sun beam or clear of every beam. Walls are single 0.1 m leaves that
run through the slabs and past each other. Eight white cards on layer 4 read irradiance: one exposed courtyard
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
| PBR capture lobe | on each backend, six physical finishes under one light at μ 0.1, 0.5 and 1 render within 0.005 of the display's flux-averaged diffuse share; sheen, iridescence and rough-diffuse variants are refused |
| Backends | WebGPU is the qualification backend (owner ruling, Constructive Optics) and runs every row above. WebGL2 withholds the bounce: in open, sealed and vivid states the display equals LF5's direct-sky field within 0.1% of exposed, with zero bounce faces; the PBR probe still runs. No browser or GPU validation errors on either |
| Idle | one idle second issues zero LF5, chart or bounce work |

## Measured result

Headless Chromium on an Apple M2 (16 GiB), 960 × 600, 21 participants, 120
settled sites, 86 charts with 5,064 samples (single-leaf walls). WebGPU passed
every check with zero browser or GPU errors; WebGL2 passed the withheld-bounce
checks and the PBR probe with zero errors. Evidence: [`evidence/`](./evidence/).

| Scenario (WebGPU) | Worst patch error | Worst interior patch |
| --- | ---: | ---: |
| West open | 1.48% (exposed) | 0.50% (plinth-face) |
| East open (moved) | 1.81% (east-wall) | 1.81% (east-wall) |
| Sealed | 1.48% (exposed) | 0.01% (floor-recess) |
| Vivid north wall | 1.53% (exposed) | 0.47% (back-wall) |
| Practical on at night | 2.86% of the brightest lamp patch (west-wall) | |
| Practical off at night | 0 lx everywhere | |
| Occluder clear | 1.53% (exposed) | 0.40% (back-wall) |
| Occluder in beam | 1.53% (exposed) | 1.23% (back-wall) |
| Occluder alpha decoded in place | 1.53% (exposed) | 0.73% (west-wall) |
| Remote blocker moved | 2.00% (exposed) | 0.67% (west-wall) |

The sealed room reads 0 lx at every interior patch's median and p95: no Sun
light reaches the bounce through 0.1 m single-leaf walls. The first delivery's
single-leaf run overestimated the plinth face about 18×.

- **Bleed.** The plinth face's r/g goes from 1.04 to 22.1. The reference goes
  from 1.04 to 23.4.
- **Occluder in the beam.** The plinth face drops from 1,023 to 278 lx; the
  reference drops from 1,004 to 303 lx. When its alpha decodes in place it
  recovers to 613 lx (reference 586 lx).
- **PBR probe.** On both backends the six finishes match the flux-averaged
  diffuse share within 10⁻⁶ at μ 0.1, 0.5 and 1 (satin 0.939 / 0.955 / 0.960;
  clearcoat 0.859 / 0.873 / 0.878; metal 0). Sheen, iridescence and
  rough-diffuse variants are refused.
- **Orbit and idle.** Orbit, idle and paused Preview issued zero LF5, chart and
  bounce faces.
- **Cancellation.** Undo during a bounce cancelled it (1 cancellation) with no
  stale install and exactly one publication.
- **Fresh Preview.** The fresh WebGPU Preview installed coarse, settled and
  bounce at 0.9 / 1.9 / 3.5 s.

**Elapsed convergence** is measured from the accepted edit to the installed
bounce (WebGPU). It is reported separately from viewport responsiveness.

| | WebGPU |
| --- | ---: |
| Cold load: accepted to installed bounce | 3.6 s |
| Bounce capture (720 faces) / worker integration | 0.17–0.20 / 2.1–2.5 s |
| Summed / worst face CPU submission | 79 / 25.6 ms |
| Radiance-only edit (Undo/Redo of a Finish) | 2.2 s |
| Geometry or coverage edit (occluder, alpha decode, blocker) | 3.5 s |
| Frame gaps during bounce work: mean / p95 / max | 16.5 / 16.8 / 16.8 ms |
| Frame gaps while orbiting: max | 16.8 ms |

Capture and integration run in cancellable steps and a worker. The frame-gap
probe, which spans the vivid edit's bounce, saw no missed 60 Hz frame. Single
face submissions outside it reached 25.6 ms on WebGPU, which can cost a frame. Worker integration is the measured bottleneck: 1.59 M
chart hits, of which 33% are filled (201 of 5,064 samples had no witness at all
and take their chart's mean). Making the witness search allocation-free and
precomputing per-chart cosine weights cut it from 8.4 s to 4.5 s in the first
delivery; with single-leaf walls this run measured 2.1–2.5 s.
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
  12,092,985 bytes here. It lives with LF5's surface epoch. LF5's own
  `surface.retainedBytes` still counts only the escape bits.
- **Worst case.** At the 8,192-sample chart cap, with about 768 hemisphere
  directions per sample all blocked, retained hits and normals reach about
  44 MB (7 bytes each), plus 1.5 MB of escape bits. The bounce's worker clone
  doubles that transiently, and the surface worker's growing hit buffer and
  final copy can briefly hold about as much again: on the order of 100 MB at
  the cap. This room is well under it.
- **CPU, transient.** 2,211,840 bytes of site hit radiance per epoch. The
  worker receives a structured clone of the visibility, so one bounce peaks at
  14,734,969 transient bytes (`peakTransientBytes`), not counting the worker's
  copy of the site radiance and hit offsets.

## Architecture

LF6 runs after the settled LF5 publication, in the same cancellable producer job,
over the same sparse sites:

1. **Capture.** Capture variants render every site's 6 × 16² faces into one
   reused 16² target. Each MaterialStore material (shared by content key) gets
   one cached variant cloned from it. The clone keeps the same maps, remapped
   albedo and coverage, but uses a view-independent Lambert lobe (PBR: see
   below). Every light participates, with its own shadow map. Capture casters
   draw both faces, because three.js's default casts only back faces and so
   leaves a single-leaf wall's Sun-side face out of the map. A capture-only
   0.02 m normal bias (the Stage Sun's own) keeps lit faces from shadowing
   themselves; the display redraws its own maps after every capture unit. The variants read the LF5 **direct** bank only. Glossy lobes, linked Glow,
   ambient, hemisphere and probe light, fog and any earlier LF6 result are
   excluded by construction, so nothing can recurse. Uncertain participants
   render black and are counted as unsupported.
2. **Integrate.** A worker integrates `E = Σ [escape ? L_sky : L_hit] cos ΔΩ` with
   the same LF4 quadrature as LF5:
   - **Sites.** Each site's own captures give its irradiance tile.
   - **Charts.** Every chart sample reuses LF5's escape bitset. Its retained
     closest-hit distance, side and plane normal locate the hit point. A nearby
     site **witnesses** a direction from its capture's four bilinear taps. Each
     tap must show the same face, its own world point must lie on the hit's plane
     (0.005 m + 0.2% of range) and within 0.02 m + 25% of range of the hit point.
     Rejected taps drop out; at least half the bilinear weight must survive.
     Depth and facing alone are not identity: a tap on a coplanar neighbouring
     Finish, or past a split in the lighting, used to pass.
   - **Fill.** An unwitnessed direction takes, in order, the inverse-distance
     mean of witnessed directions on the same plane within three rings on its
     cube face, then the mean of the sample's witnessed directions on that plane
     (planes binned by exact facing and 1 cm offset), then the sample's
     witnessed mean. A sample with no witness takes its chart's mean.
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

## PBR capture

three.js weights a physical hit's diffuse by what its specular interface lets
through toward the viewer. For a light at μ_l = n·l the direct weight is
1 − F_Schlick(f0, f90, v·h); indirect light uses 1 − (F_ss E_ss + F_ms E_ms)
from its DFG table at n·v; a clearcoat multiplies by 1 − c F_cc(n·v). The bounce
needs one view-independent radiance per point, so the capture uses each weight
averaged over the outgoing flux, (1/π)∫ g(v) cos θ_v dω_v. That average is
what the display's diffuse term emits in total, so the bounce receives the
display's diffuse exitance exactly, not a value at one view:

- **Direct.** 1 − [f0 + (f90 − f0) S(μ_l)], where S(μ) = (1/π)∫(1 − v·h)^5 cos θ_v dω_v
  ≈ 0.028 (1 − μ)^2.5 within 6·10⁻⁴.
- **Indirect.** Four-point Gauss–Legendre of 1 − (F_ss E_ss + F_ms E_ms) against
  2μ dμ, read from the display's own table and roughness.
- **Clearcoat.** 1 − c (0.04 + 0.96/21).

`skylight-bounce-fresnel.test.ts` rebuilds the display factors from three.js's
formulas and its shipped table on matte, satin and gloss dielectrics, an
ior 1.8 lacquer, tinted specular and zero specular: direct is within 10⁻³ at
every light elevation and indirect within 3·10⁻³. The earlier Lambert-only
capture overstated a dielectric's direct diffuse by 4–12% and its indirect by
2–13% (matte 2.2%, gloss 9.4%, ior 1.8 lacquer 12.7%). The browser probe renders the same
finishes plus half and full metalness on both backends. Pure metals have no
diffuse and capture black, as the plan requires. Glossy and specular lobes stay
out of the bounce by design (§LF6), as do display-only view effects.

Sheen, iridescence, retroreflection and rough-diffuse (Oren–Nayar) change the
diffuse lobe itself, not only its weight. Their materials are unqualified: they
capture black and are counted as unsupported participants. Lambert Finishes keep
an unweighted lobe, as the display does.

## Reconstruction contrast experiment

`tests/lib/render/skylight-bounce-contrast.heavy.test.ts` runs the production
surface acquisition and `integrateBounce` over the specimen's boxes against
two adversarial radiance oracles: a 1.2 m sunlit floor patch beside shade, and
coplanar Finish splits (each wall half red and half cyan, the floor split
across). The oracle supplies exact hit radiance; the test compares the
production half-float charts with the same integral over oracle truth. Samples
buried under the plinth are excluded. The errors are shares of the brightest
sample in the room.

| Coplanar colour split | First witness | Plane witness + fill |
| --- | ---: | ---: |
| Magnitude p95 / max | 7.96% / 32.4% | 1.08% / 15.1% |
| Relative error, lit samples p95 / max | 14.5% / 57% | 1.9% / 26% |
| Chromaticity p95 / max | 10.4% / 65% | 7.0% / 68% |
| Mean bias | +1.55% | +0.34% |

The sunlit patch moved less (relative p95 16.6% → 14.7%, magnitude max 16%
both). 31% of all chart hits are now filled. The first witness accepted taps
on the other half of a coplanar split and taps across a patch boundary, which
carried the wrong colour into the receiver; the plane rule removes that. The
remaining tails are representation limits:

- **Site texel footprint.** A 16² face spans 5.6° per texel, about 0.2 m at
  2 m. At a patch or Finish edge a whole texel can straddle it (a ceiling
  sample near (2.65, 3, 0.13) reads the patch edge).
- **Unseen surfaces.** No site sees the plinth's north face across its 1 m gap
  to the north wall. Floor samples at x 0.8–1.1 m beside it take the sample's
  mean, which reads 53% too red when the north wall is red.

Two further fallbacks did not help: deferring to a chart-wide plane mean, and
a spatial inverse-distance fill over other samples' witnessed hits within
0.05–0.2 m. Both reduced little and moved bias. Removing the tail needs hit
radiance at points no site sees, which is either a denser or adaptive site
set or albedo × irradiance at the hit (multi-bounce transport, D1). Neither is
in LF6's scope; see the specialist question on the PR.

## Limits and deviations

- **WebGL2 withholds LF6.** With the plane witness, WebGL2 lit the sealed
  room's floor and walls (floor-east 317 lx where WebGPU and the reference read
  0): some WebGL2 site captures show light on interior planes that WebGPU
  captures dark. The plane, reach and fill rules are backend-independent and
  pass the CPU contrast oracle; restoring the earlier whole-footprint depth
  witness hides the symptom but doubles to quadruples the colour-split error
  (p95 1.1% → 2.2–4.0% of brightest). Under the owner's WebGPU-primary ruling
  the WebGL2 capture defect is not pursued. WebGL2 keeps LF5 diffuse sky and
  shows no bounce, so it degrades to a darker but correct-in-kind interior
  rather than one-bounce light with a leak (`bounce.withheld` in the stats).
- **Thin walls.** The capture casts both faces with a 0.02 m normal bias, so
  walls at least 0.02 m thick are opaque to the bounce. The display's own Sun
  shadow is unchanged: its seam lines inside the bias band of thin Sun-side
  walls stay visible in the beauty render. That belongs to the Stage shadow
  settings, not LF6.
- **LF5 harness read.** The LF5 specimen's shell casts no Sun shadow, so its
  rendered interior is sunlit. The bounce faithfully reflects that light, which
  is unphysical for LF5's sky-only reference. The LF5 harness now detaches the
  display bank before reading, so it measures the same direct-sky field as
  before. Its thresholds are unchanged.
- **Witness fill.** About a third of chart hits are filled (see the contrast
  experiment). Rooms whose reflectors are far from every site rely more on the
  fill, and a surface no site sees takes its neighbours' colour. The sparse
  lattice density, not the integral, limits this.
- **Convergence time.** About 3.5–3.8 s of worker integration per epoch exceeds the
  plan's "seconds" design target in spirit. It is measured, bounded and off the
  viewport, but not yet optimized beyond allocation removal.
- **Shadow refresh during capture.** Capture maps hold two-faced casters, so
  every shadow-casting light redraws its display map on the frame after each
  bounce unit (~360 per bounce). The frame-gap evidence spans this.
- **Undecoded images.** The alpha-decode control swaps one decoded image for
  another. An image with no dimensions yet (read as no coverage) is not
  witnessed separately. Bounce abort accounting (`takeAborted`) is covered by
  the browser cancellation step only.
- **PBR capture lobe.** The flux average is exact in exitance, not per view.
  The display's diffuse toward one receiver differs from the captured value by
  the Fresnel variation with view, most at grazing views of smooth finishes. The specimen's Finishes are Lambert, so the room
  evidence does not exercise PBR; the probe does.
- **Chart budget.** Charts are capped at 48 per mesh, 512 in all and 8,192
  samples (this room uses 6,340). A mesh whose sides exceed the cap loses all
  of its charts and falls back to the sparse lattice, as in LF5. Horizontal
  charts only take leftover budget, but larger Worlds will reach the cap sooner
  than LF5 alone did.
- **Scope.** One bounce only; diffuse response only (metals reflect nothing
  diffusely). Animated, deforming or uncertain participants are black in
  captures and counted. The qualified scope is this specimen and its states.
