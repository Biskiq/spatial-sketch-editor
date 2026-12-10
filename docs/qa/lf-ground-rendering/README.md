# LF Foundation — ground rendering investigation

Investigation of the black ground in the LF World environment after LF1–LF6 and S1 (#565), on
`main` at `bb2522940`. This is a diagnosis and repair proposal only: no production code or roadmap
contract changes. Temporary instrumentation used to gather the evidence was removed before commit.

## Verdict

The black ground has **five independent defects**. Two of them make every daylight Stage view
black; three make the Visitor Preview ground wrong (white, black, or a black ring).

| # | Surface | Defect | Status |
| --- | --- | --- | --- |
| A | Stage ground disc and workspace plate | Exposure applied twice: values pre-multiplied by the metered gain, then graded again by the presenter | **Confirmed** (runtime, WebGPU + WebGL2) |
| B | Stage workspace plate | Plate colour is read from a non-reactive cache, so it is `null` after each geographic edit and the opaque Paper mat is drawn and graded instead | **Confirmed** (runtime) |
| C | Visitor lit ground disc | Outgoing radiance (cd/m²) used as Lambert reflectance | **Confirmed** (runtime) |
| D | Visitor lit ground disc | Receives no sky irradiance once LF5 spatial skylight is on | **Confirmed** (runtime); fallback gap confirmed by inspection |
| E | Sky background (both surfaces) | Lower hemisphere of the background is near zero below −2° elevation, so everything beyond the 400 m disc is black | **Confirmed** (unit probe of the field + zoomed-out Stage capture) |

The three preliminary leads:

1. **Double exposure** — confirmed, and it is the main cause on the Stage. It affects the workspace
   plate as well as the exterior disc. It does not affect the Visitor disc, which is lit, not
   pre-scaled.
2. **Radiance versus reflectance** — confirmed for the Visitor lit ground (defect C). With the
   double exposure removed, it is the only remaining Visitor daylight error.
3. **Reactive sync** — confirmed (defect B). It is the reason the very first paint after a
   geographic edit shows the opaque mat rather than the plate. On its own it would not make the
   ground black; combined with A, every path is black.

## Ownership model the repair must restore

| Quantity | Owner | Unit | Where it is today |
| --- | --- | --- | --- |
| Ground reflectance (albedo) | Atmospheric source state (`sky.ground.albedo`) | 0–1 | Correct in the source; lost in the lit disc, which is given radiance instead |
| Outgoing ground radiance `L_g = ρ/π·(E_sky + E_sun·cosθ + E_moon·cosθ)` | Geographic optical product (`geographic-environment.ts:438`) | cd/m² | Correct in the product; reflection, LF5 bounce/producer and LF5/LF6 references use it as lower-hemisphere radiance |
| Sky radiance field | Geographic optical product (`field`) | cd/m² | Correct above the horizon; zero below −2° (defect E) |
| Presentation exposure (metered gain or held baseline) | Frame presenter (`setViewGain`) | scalar | Applied by the presenter **and** pre-applied by `WorldEnvironment`/`worldEnvironmentPlate` (defect A) |

Rule: scene inputs are scene-linear and un-graded; reflectance stays reflectance; exposure is applied
once, in presentation. No component may pre-grade a colour on the assumption that
`toneMapped: false` will exempt it: three.js `WebGPURenderer` node materials ignore that flag, on
both the WebGPU and the WebGL2 backends.

## Evidence

Setup: product route, new project, Daylight preset → Place and instant, Toronto 43.6532 / −79.3832,
UTC −4, albedo 0.2, haze 0.15. Headless Chromium against the local stack, WebGPU and forced WebGL2,
1440×900. Pixel values are final sRGB bytes read from the canvas; "disc" values are columns sampled
in the exterior ground band outside the workspace plate.

### Stage (Calibrated and Spatial)

| Case | Metered gain | Plate (sRGB) | Disc (sRGB) | `litPlate` |
| --- | --- | --- | --- | --- |
| Stylized Daylight, Calibrated (control) | — | 215, 219, 202 | 232, 235, 222 | `#e0e4d3` |
| Stylized Daylight, Spatial (control) | — | 214, 218, 202 | 230, 232, 220 | `#e0e4d3` |
| Geographic noon, Calibrated, first paint after edit | 3.05e-5 | 12, 14, 12 | 13, 15, 12 | **null** (opaque mat drawn) |
| Geographic noon, Calibrated, plate re-evaluated | 3.05e-5 | 12, 14, 12 | 9–15 | `#857a72` |
| **Experiment: remove component pre-gain** | 3.05e-5 | **121, 111, 104** | **87–106** | `#857a72` |
| Geographic golden hour, Calibrated | 6.8e-4 | 74, 57, 25 | 63–77, 48–59, 20–26 | `#957566` |
| Geographic civil dusk (sun −4.1°), Calibrated | 6.9e-2 | 175, 79, 36 | up to 221, 99, 34 | `#9c6e84` |
| Geographic noon, Calibrated, held baseline | 3.05e-5 | 12, 14, 12 | 9–15 | `#857a72` |
| Geographic (sun 26.6°), Spatial | 6.9e-5 | — | 17–26 | `#88796d` |
| **Experiment: remove component pre-gain**, Spatial | 6.9e-5 | — | **113–121** | `#88796d` |

WebGPU and WebGL2 agree to within a few sRGB levels in every Stage case above. The experiment
(dividing the disc vertex colours and the plate colour by the gain, leaving the presenter alone)
restores a grey ground whose value matches albedo 0.2 under the presenter's grade. In an earlier
WebGPU Spatial run, sampled on the plate itself, the plate moved from (31, 32, 28) to (136, 124, 113), the sRGB encoding of linear
(0.242, 0.191, 0.159) that the albedo predicts.

Unit measurement of the product at the same site: intended graded ground `L_g × gain` is 0.200 at
every daylight instant (as it should be for albedo 0.2 under a meter that reads the same ground).
With the double gain it is 6.1e-6 at noon, 1.4e-4 at golden hour and 7e-3 at civil dusk — black
until the sun is below the horizon, which matches the captures.

![Stage, WebGPU, noon, first paint](stage-webgpu-noon-calibrated-first-paint.png)
![Stage, WebGPU, noon, current](stage-webgpu-noon-calibrated-current.png)
![Stage, WebGPU, noon, single-grade experiment](stage-webgpu-noon-calibrated-single-grade-experiment.png)
![Stage, WebGL2, Spatial, current](stage-webgl2-noon-spatial-current.png)
![Stage, WebGL2, Spatial, single-grade experiment](stage-webgl2-noon-spatial-single-grade-experiment.png)

Presenter state during the geographic Calibrated runs: `toneMapping = LinearToneMapping`,
`toneMappingExposure = gain`, path `calibrated`; Spatial runs took the `spatial-mixed` path. Both
grade the whole frame, so the `toneMapped: false` on `FLAT_GROUND` and on the plate's
`MeshBasicMaterial` is inert.

### Visitor Preview (spatial-plain, LF5 skylight on)

| Case | Ground (sRGB) | Disc material |
| --- | --- | --- |
| Geographic noon, current | 235 (white, shoulder-clipped) | plain `MeshLambertMaterial`, not skylight-bound |
| **Experiment: albedo 0.2 as diffuse** | **114, 112, 102** | same |
| Geographic civil dusk (sun −4.1°), current | **0, 0, 0** | same |
| Geographic civil dusk, albedo 0.2 as diffuse | **0, 0, 0** | same |

The noon experiment lands at about 0.84 × the albedo-predicted value: the direct-sun share only.
The missing 16 % is the sky irradiance, which the disc never receives (defect D). At civil dusk all
ground light is sky light, so the ground is black with either colour. WebGL2 matched the noon rows
(238 current, 111 with albedo); its dusk step did not reach civil dusk in that run and is not
reported.

![Preview, WebGPU, noon, current](preview-webgpu-noon-current.png)
![Preview, WebGPU, noon, albedo experiment](preview-webgpu-noon-albedo-experiment.png)
![Preview, WebGPU, civil dusk, albedo experiment](preview-webgpu-civil-dusk-albedo-experiment.png)

### Background below the horizon

Product field radiance (green channel, cd/m²) along the view azimuth at noon: +10° 3.19e3,
0° 2.63e3, −0.5° 1.70e3, −2° and below ≈ 1e-10. `L_g` is 6.55e3. The background samples the field
for every direction (`sky-background.ts:73`), so every pixel below about −2° that the 400 m disc does
not cover is black on both surfaces. Elevated or zoomed-out views show the disc surrounded by black.

### Committed evidence already showed it

`apps/editor/tests/e2e/lf4-qualification/evidence/journey-{webgpu,webgl2}-saved-stage.png` (first
committed in `33925d10e`) has a (0, 0, 0) Stage ground, `webgpu-noon.png` has a white lit disc
beyond the plate, and the LF5 `webgpu-preview.png` ground is black. The LF6 white/black frames are
linear patch reads, not visible-output evidence, which is how the regression passed qualification.

## Regression boundary

- `da6c8609a` (LF4 land): the product already pre-scaled `groundRadiance` by the gain and
  `decorateGeographicLook` scaled again, but there was no presenter gain yet and the lights were
  scaled too, so the double scaling was masked.
- `33925d10e` ("separate optical identity from exposure"): moved the gain into the presenter
  (`setViewGain`, LinearToneMapping in Calibrated). `groundScale` and the plate's pre-gain were kept,
  relying on `toneMapped: false`. **This is where the Stage ground turned black** (A).
- `60957afeb` (LF5 spatial skylight): dropped the `HemisphereLight` for geographic skies; skylight
  binding is gated by `clipsWithStore`, which excludes `clip: false` descriptors, so the ground disc
  lost all sky light (D). C (radiance as albedo) predates both.

## Code locations

| Defect | Location |
| --- | --- |
| A | `apps/editor/src/lib/render/WorldEnvironment.svelte:140` (`groundScale`), `:45` (`FLAT_GROUND`, `toneMapped: false`); `world-environment.ts:383` (`worldEnvironmentPlate`, `groundRadiance × gain`); `StageMatGround.svelte:83` |
| B | `StageCanvas.svelte:472` calls `worldEnvironmentPlate(sky, exposureHold)`, which reads `cachedGeographicOpticalProduct` (not reactive) and returns `null` while the worker product is pending; `StageMatGround.svelte:80` then draws the opaque mat |
| C | `WorldEnvironment.svelte:53` (`LIT_GROUND`, vertex colours = `look.ground` = `groundRadiance`); `world-environment.ts:166` |
| D | `WorldEnvironment.svelte:322` (hemisphere only without spatial skylight); `material-store.ts:509` (`bindSkylight` gated by `clipsWithStore`); `skylight/receiver.ts:267` returns zero irradiance outside the site lattice, so binding alone is not enough for a 400 m disc |
| E | `sky-background.ts:73` |

## Adjacent defects (inspection, not reproduced)

- `StageSnapshotRenderer.svelte:188` sets `toneMappingExposure = displayGain(response)` without the
  view gain, and the Calibrated snapshot renders into a non-output target (no tone mapping), so
  geographic snapshots are unmetered.
- `colorHex` on radiance-derived colours clamps at the sRGB byte; the plate cannot carry values
  above 1 even once the double gain is removed. Use linear `setRGB`.
- The Spatial-mixed World target is half-float and receives raw radiance (up to about 1e4 cd/m² at
  noon, within half-float range). `storageExponent` only protects texture storage, not this target.
  No overflow was observed; keep it in mind for the sun disc.
- Hypothesis, not verified: a warm noon ground tint (R/B ≈ 1.5 in `L_g`).

## Repair proposal (smallest coherent scope)

One PR, render layer only; no format or schema change.

1. **Single grade for the Stage ground** (A).
   - `WorldEnvironment.svelte`: delete `groundScale`; the flat disc's vertex colours are the
     scene-linear, un-graded `groundRadiance` lerped to the horizon radiance. Drop `toneMapped: false`
     from `FLAT_GROUND`.
   - `StageMatGround.svelte`: the plate colour is a linear `Color` (`setRGB(..., LinearSRGBColorSpace)`)
     of `groundRadiance`, no hex, no gain, no `toneMapped: false`.
   - Delete the gain branch of `worldEnvironmentPlate`. Stylized skies are unchanged (gain 1).
2. **Reactive plate** (B). Source the plate from the same `look` that `WorldEnvironment` derives
   (shared context or a reactive product signal from `onGeographicProductInstalled`), and keep the
   last product while the next one is pending, as the look already does when previewing, instead of
   returning `null`.
3. **Reflectance for the lit disc** (C, D).
   - `LIT_GROUND` diffuse = `sky.ground.albedo`, no radiance vertex colours.
   - Direct sun and moon come from the shared lights, with shadows.
   - Sky light comes from the LF5 receiver. Separate the skylight predicate from the clip
     exemption (`receivesSkylight` beside `clipsWithStore`) so the `clip: false` disc can be bound.
   - Give the receiver an open-sky fallback outside the site lattice: the product's horizontal sky
     irradiance `E_sky` (the same term `L_g` is built from), not an artificial ambient.
   - Result: away from occluders the lit ground reproduces `L_g` exactly, and it darkens only in
     resolved shadow.
4. **Lower hemisphere of the background** (E). Below the horizon the background returns
   `groundRadiance`, blended across the horizon band, which is the rule `world-reflection.ts`, LF5
   bounce/producer and the LF5/LF6 references already follow. Treat this as interim: E1 replaces it
   (below).
5. **Snapshot exposure** (adjacent). Apply the view gain in `StageSnapshotRenderer`, on both
   Calibrated and Spatial paths.

### Regression coverage

- Unit: disc vertex colours and plate colour are independent of `meteredGain` and of the hold
  baseline (exposure-independence); stylized looks are unchanged.
- Unit: a `clip: false` Lambert descriptor is skylight-bound when spatial skylight is on.
- Unit: background lower-hemisphere texels equal `groundRadiance` (within storage tolerance) and are
  never zero in daylight.
- Unit: the receiver returns the open-sky irradiance outside the lattice.
- Browser qualification, extending the LF4 harness: sample final sRGB of the Stage plate and disc and
  the Preview ground at noon, golden hour and civil dusk; Calibrated and Spatial; metered and held;
  WebGPU and WebGL2. Expected: the albedo-derived graded value within tolerance (for albedo 0.2 at
  daylight about 0.2 linear before the response), Preview ground equal to the Stage disc in open sky
  and non-zero at civil dusk, no black pixels below the horizon. These checks read the canvas, not
  linear patch values, which is the gap that let this regression through LF4–LF6.

## Implications for E1

- [E1](../../plans/t2-light-and-form/observatory.md#e1--twilight-spectral-extinction-and-aerial-perspective) already owns Earth intersection and ground albedo in the field ("Include ground irradiance/albedo
  and Earth intersection"; "Background, skylight quadrature, reflections and reference export all
  read the effective state"). Step 4 above is the interim rule; E1's field should supersede it so
  background, reflections and skylight read one lower hemisphere.
- E1's exit should include the visible-output ground check above, not only linear references, and its
  "frustum-ground silhouettes remain stable on an orbit" criterion depends on E being resolved.
- Reflectance stays in the atmospheric source state and grading stays in presentation; E1 must not
  reintroduce gain into scene inputs.
