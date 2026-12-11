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

The Stage now binds D1 in LF6's slot whenever the World optical client exists, which is always in production ([D1 qualification](../d1-qualification/README.md), `stage.mjs`). `run.mjs` records LF6's own binding as measured below; its Stage rows now run against D1 in `stage.mjs`, and LF6's one-bounce `reference.ts` remains D1's depth-one comparator.

The run used headless Chromium on an Apple M2 (16 GiB) at 960 × 600, with 21
participants, 120 settled sites, and 86 charts holding 5,064 samples
(single-leaf walls).
- **WebGPU** passed every check with zero browser or GPU errors. Every chart
  hit (1,588,671) was shaded at the hit; none fell back to a witness.
- **WebGL2** passed the withheld-bounce checks and the PBR probe with zero
  errors.

Evidence: [`evidence/`](./evidence/).

| Scenario (WebGPU) | Worst patch error | Worst interior patch |
| --- | ---: | ---: |
| West open | 1.47% (exposed) | 0.82% (back-wall) |
| East open (moved) | 2.10% (east-wall) | 2.10% (east-wall) |
| Sealed | 1.47% (exposed) | 0.01% (floor-recess) |
| Vivid north wall | 1.54% (exposed) | 0.28% (plinth-face) |
| Practical on at night | 0.86% of the brightest lamp patch (floor-recess) | |
| Practical off at night | 0 lx everywhere | |
| Occluder clear | 1.54% (exposed) | 0.24% (plinth-face) |
| Occluder in beam | 1.54% (exposed) | 0.95% (west-wall) |
| Occluder alpha decoded in place | 1.54% (exposed) | 1.22% (back-wall) |
| Remote blocker moved | 2.00% (exposed) | 1.16% (back-wall) |

Against the witness reconstruction (previous evidence), the practical at night
improved from 2.86% to 0.86%: lamp-lit hits no site saw are now shaded where
they land. Every patch stays well inside 10%. Some walls moved by up to 0.5
points in either direction. Their remaining error follows LF5's direct-bank
charts at the hits (see the contrast experiment).

The sealed room reads 0 lx at every interior patch's median and p95: no Sun
light reaches the bounce through 0.1 m single-leaf walls.

- **Bleed.** The plinth face's r/g goes from 1.04 to 21.8. The reference goes
  from 1.04 to 23.4.
- **Occluder in the beam.** The plinth face drops from 1,020 to 298 lx; the
  reference drops from 1,004 to 303 lx. When its alpha decodes in place it
  recovers to 620 lx (reference 586 lx).
- **PBR probe.** On both backends the six finishes match the flux-averaged
  diffuse share within 10⁻⁶ at μ 0.1, 0.5 and 1 (satin 0.939 / 0.955 / 0.960;
  clearcoat 0.859 / 0.873 / 0.878; metal 0). Sheen, iridescence and
  rough-diffuse variants are refused.
- **Orbit and idle.** Orbit, idle and paused Preview issued zero LF5, chart and
  bounce faces.
- **Cancellation.** Undo during a bounce cancelled it with no stale install and
  exactly one publication.
- **Fresh Preview.** The fresh WebGPU Preview installed coarse, settled and
  bounce at 1.7 / 3.8 / 6.9 s.

**Elapsed convergence** is measured from the accepted edit to the installed
bounce (WebGPU), separately from viewport responsiveness. Another process held
one core throughout this run: LF5's own coarse and settled installs in the fresh
Preview took 1.7 / 3.8 s, against 0.9 / 1.9 s in the previous evidence. Absolute
times below are therefore inflated, and the hit-pass breakdown is the
comparable part.

| | Previous (witness) | This run (hit shading) |
| --- | ---: | ---: |
| Cold load: accepted to installed bounce | 3.6 s | 5.1 s |
| Radiance-only edit (Undo/Redo of a Finish) | 2.2 s | 2.8–3.1 s |
| Geometry or coverage edit (occluder, alpha decode, blocker) | 3.5 s | 4.7–6.1 s |
| Bounce capture (720 faces) | 0.12–0.20 s | 0.21–0.40 s |
| Worker integration | 2.1–2.5 s | about 0.5 s |
| Hit pass: total | none | 1.9–2.6 s |
| Hit pass: plan / assembly / draw / readback | | 0.45–0.52 / 0.68–1.2 / 0.05–0.12 / 1.3–1.8 s |
| Hit pass: worst main-thread slice / unit draw | | 23 / 37 ms |
| Frame gaps during bounce work: mean / p95 / max | 16.5 / 16.8 / 16.8 ms | 16.5 / 16.7 / 16.8 ms |
| Frame gaps while orbiting: max | 16.8 ms | 16.8 ms |

The hit pass removes most of the integration cost but adds about 2 s of its own.
Readback dominates, and each unit's readback overlaps the next unit's assembly
and draw.
- **Frame cost.** The frame-gap probe spans the vivid edit's bounce and saw no
  missed 60 Hz frame. Single slices or unit draws outside it reached 23–37 ms,
  usually a unit's first pipeline use, which can cost a frame. Capture face
  submissions reached 41 ms (132 ms once, on the late glTF import) under this
  load.
- **Surface acquisition.** LF5's surface acquisition also traces LF6's nearest
  hits. A binned surface-area BVH and a front-to-back, allocation-free traversal
  cut a synthetic 5,616-triangle nearest-hit benchmark from 3.85 s to about
  1.0 s; the LF5 evidence carries the browser result. Past depth 40 the tree
  falls back to median splits, bounding its depth.

Resources added by LF6:

- **GPU.** 720,896 bytes of display banks, LF6's own 30,720-byte 16² capture
  target, and two 2,097,152-byte float hit units (`scratchBytes` 4,225,024).
- **CPU, retained.** The chart visibility the bounce reads is 18,447,669 bytes
  here: escape bits, hit distances, 3-byte snorm8 hit-plane normals and 4-byte
  hit triangle indices. It lives with LF5's surface epoch, which also keeps the
  traced triangles and their source table. LF5's own `surface.retainedBytes`
  still counts only the escape bits.
- **CPU, transient.** 2,211,840 bytes of site hit radiance per epoch. The hit
  plan peaks at 50,716,024 bytes: per hit, 6 bytes of half radiance plus
  direction, sample, group and order indices, plus two units of point attributes
  and both targets. One bounce peaks at 71,805,677 transient bytes
  (`peakTransientBytes`), not counting the worker's clone of the visibility.
- **Worst case.** At the 8,192-sample chart cap, with about 768 hemisphere
  directions per sample all blocked (about 6.3 M hits), the retained visibility
  reaches about 70 MB (11 bytes per hit) plus 1.5 MB of escape bits. The hit plan
  adds about 20 bytes per hit (about 125 MB). The worker clones the visibility
  and the 6-byte hit radiance, about 110 MB. In all, a few hundred MB transient
  at the cap. This room is well under it.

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
2. **Shade hits.** LF5's nearest-hit trace also retains each hit's triangle
   index (4 bytes per hit), and the surface epoch keeps the traced triangles with
   their mesh, material slot and vertex indices. Every chart hit becomes one
   point on that triangle. Barycentrics come from the ray and the world triangle,
   and position, shading normal, tangent, UVs and vertex colour are interpolated
   from the mesh in world space ([`bounce-hit-plan.ts`](../../../src/lib/render/skylight/bounce-hit-plan.ts)).
   Points are grouped by material slot and drawn by each material's **hit
   variant** into 512 × 256 float units, one texel per hit
   ([`bounce-hits.ts`](../../../src/lib/render/skylight/bounce-hits.ts)).
   The hit variant is the capture variant with an overridden projection.
   It applies the same lobe, Fresnel weight, LF5 direct read and shadowed lights,
   inside the same capture scope and shadow state, so `L_hit` is the capture
   shader's value at the hit itself. The points carry their arrival-side
   geometric normal and their mesh's chart range, because a point has no
   derivatives and no per-object uniform.
   - **Sidedness.** A hit is shaded only on a face its material renders, the
     same rule LF5 charts use: FrontSide front arrivals, BackSide back
     arrivals, DoubleSide both. Any other arrival is black; for a one-sided
     surface it lies inside a solid.
   - **Black and fallback.** Uncertain stand-ins are black, as in captures.
     Instance-coloured meshes are left to the witness path.
   - **Range.** Radiance is stored as halves at a running power-of-two scale.
     Before any value would pass 16,384, the scale drops and every half already
     stored is rescaled exactly. The shaded peak joins the integrator's output
     scale, so a bright surface no site sees cannot saturate either stage. A
     non-finite texel falls back to the witness path.
   - **Scheduling.** Assembly runs in yielded 8,192-point slices, and each
     unit's readback overlaps the next unit's assembly and draw.
3. **Integrate.** A worker integrates `E = Σ [escape ? L_sky : L_hit] cos ΔΩ` with
   the same LF4 quadrature as LF5:
   - **Sites.** Each site's own captures give its irradiance tile.
   - **Charts.** Every chart sample reuses LF5's escape bitset and takes each
     blocked direction's shaded `L_hit`.
   - **Fallback.** A hit left unshaded uses the earlier reconstruction. A nearby
     site **witnesses** it from its capture's four bilinear taps, which must show
     the same face on the hit's plane (0.005 m + 0.2% of range) within 0.02 m +
     25% of range of the hit point. Otherwise it is filled from witnessed
     directions on the same plane, then from the sample's mean, then from the
     chart's mean.
4. **Install.** The result goes to a second **display** bank on both receivers.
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
three adversarial radiance oracles:

- a 1.2 m sunlit floor patch beside shade;
- coplanar Finish splits, with each wall half red and half cyan and the floor
  split across;
- a hidden face: a red north wall facing a blue plinth north face across the
  1 m gap no site sees.

The oracle supplies exact hit radiance, and the test compares the production
half-float charts with the same integral over oracle truth. Samples buried under
the plinth are excluded. Errors are shares of the brightest sample in the room;
relative and chromaticity errors cover lit samples.

**Oracle substitution.** Truth was substituted into each stage of the previous
reconstruction in turn (a development experiment, not committed):

| Max error (% of brightest) | Witness + fill | Oracle fills | Oracle witnesses | Both |
| --- | ---: | ---: | ---: | ---: |
| Sun patch | 16.4 | 16.4 | 3.2 | 0.1 |
| Hidden face | 15.1 | 3.7 | 15.1 | 0.1 |

The two stages fail on different tails, and neither fix alone closes both:

- At a patch edge an accepted witness is wrong, because a 16² site texel spans
  the edge.
- Behind the plinth the fills are wrong, because no site sees the face.

31% of hits were filled. Any witness rule still reads radiance a site captured
near the hit. Retaining the hit primitive and evaluating the capture lobe at the
hit removes both stages, so LF6 now shades every chart hit directly.

| p95 / max | Witness + fill (fallback) | Shaded at each hit |
| --- | ---: | ---: |
| Sun patch: magnitude | 3.50% / 16.4% | 0.015% / 0.06% |
| Sun patch: relative | 14.7% / 40.9% | 0.07% / 0.09% |
| Coplanar split: magnitude | 1.08% / 15.1% | 0.03% / 0.05% |
| Coplanar split: chromaticity | 7.0% / 68% | 0.06% / 0.09% |
| Hidden face: magnitude | 1.68% / 10.3% | 0.04% / 0.05% |
| Hidden face: chromaticity | 3.3% / 50% | 0.05% / 0.09% |
| Mean bias (worst oracle) | +0.34% | −0.04% |

The shaded column uses the production hit planner and point reconstruction, with
the oracle evaluated at the reconstructed point and facing. Its remaining error
is half-float storage and the quadrature itself. The fallback column keeps
covering the witness path, which still serves instance-coloured meshes.

**Footprint-aware witnesses and adaptive sites.** The specialist proposed both
to shrink the witness tails. Neither is needed for chart hits once those hits are
shaded where they land. Sites remain only for the sparse lattice's own tiles,
whose interpolation LF5 already qualifies. The fallback keeps the plane rule
unchanged.

**GPU against reference at hits.** A development probe compared the GPU-shaded
`L_hit` with the reference's own `L_hit` at 11,142 sampled open-west hits:

- Hits lit in both agree to −2.7%.
- The residual follows LF5's direct-bank chart reconstruction, which the hit
  variant reads for Sun and sky (it was qualified for receivers):
  - its bilinear charts soften Sun-patch edges (16 hits lit only on the GPU);
  - its cut taps miss on narrow slivers at junctions, which read 0
    (78 hits lit only in the reference).
- Shade hits read 21% low but carry about 4% of the hit energy.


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
- **Hit shading reads LF5 at the hit.** The hit variant takes Sun and sky from
  LF5's direct bank. That bank's chart reconstruction blurs Sun-patch edges and
  can miss on narrow cut slivers at junctions, where a hit then reads only its
  punctual lights (see the probe above). Textures are read at their base level,
  because a point has no derivatives. The chart quadrature averages many hits,
  but a high-frequency texture is not prefiltered per hit.
- **Back-face normal mapping.** A back arrival on a BackSide or DoubleSide
  material flips the normal and the tangent frame's handedness. This is not
  exercised by the specimen.
- **Range far below the peak.** With one scale per bounce, a hit 10⁸ or more
  below the brightest hit keeps only its order of magnitude, and output
  irradiance shares that limit. Its contribution is negligible next to the peak.
- **Witness fallback.** Instance-coloured meshes (no per-instance colour at a
  point) keep the site witness and fill, with the tails measured above. The
  specimen has none (`hitShading.unshaded` = 0).
- **Convergence time and frame cost.** Hit shading trades about 2 s of
  main-thread-sliced GPU work for about 2 s of worker integration. Settled
  bounce time did not improve, and under this run's load edits settled 0.6–2.6 s
  later than the previous evidence. Readback is the largest step. A unit's first
  draw or a slice can reach 23–37 ms. Faster planning, fewer readbacks
  (packed half output) and pre-compiled hit pipelines are the next levers. None
  is required for correctness.
- **Memory at the chart cap.** Retaining the hit triangle adds 4 bytes per hit.
  The hit plan needs about 20 more bytes per hit transiently, so a World at the
  8,192-sample cap can briefly hold a few hundred MB.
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
