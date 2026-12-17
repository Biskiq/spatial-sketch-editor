# LF Foundation — ground rendering investigation and repair

Investigation of the black ground in the LF World environment after LF1–LF6 and S1 (#565), on
`main` at `bb2522940`, and its repair in the same PR. The investigation sections below are kept as
the diagnosis record; [Repair](#repair) states what landed and the measured before/after.

## Repair

Render layer only; no project-format change. Each quantity has one owner, end to end:

| Quantity | Owner | Consumers after the repair |
| --- | --- | --- |
| Reflectance | `sky.ground.albedo` (source) | Lit (Visitor) ground vertex colours |
| Irradiance | Optical product `skyIrradiance` (lux), bodies' direct illuminance | Receiver open-sky term; Sun/Moon lights |
| Outgoing radiance | Optical product `groundRadiance` (cd/m²) | Stage ground disc and workspace plate (unlit), background below the horizon |
| Presentation exposure | Frame presenter (`setViewGain`) | Canvas and graded snapshot; nothing else multiplies by the gain |

What changed:

1. **A — single grade.** `groundScale`, the plate pre-gain, the hex plate and `toneMapped: false`
   are gone. The Stage disc and plate carry scene-linear `groundRadiance` (plate via linear
   `setRGB`), graded once by the presenter. The flat disc no longer fades toward horizon *sky*
   radiance, which under a low Sun is several times the ground's and saturated the rim once graded
   once; it stays at open-ground radiance, as the background's lower hemisphere does.
2. **B — one resolved environment.** `createResolvedWorldEnvironment`
   (`resolved-world-environment.svelte.ts`) is the shared reactive authority. It retains the
   accepted product while the next evaluates, and derives ground, plate, background, lights and
   gain from that one product, so a pending geographic edit never mixes generations. `StageCanvas`
   passes it to `WorldEnvironment` and the plate; no consumer polls the optical cache.
   **Publication gate.** A delivered product is shown only once the World's LF5/LF6 publication
   admits it (`skylight/publication.svelte.ts`): its lattice is installed for that product, the
   World is confirmed empty for it (a valid no-lattice publication, below), or the skylight will
   not build for it (inactive, preview-suspended, animating, or its build failed and the read is
   detached). The skylight keeps its installed lattice until the replacement installs, so World
   (ground, plate, background, bodies, gain) and receivers are always one generation.
   **Empty World (F5).** Confirmed empty geometry has no LF5 tiers. The producer then installs the
   `'empty'` outcome for the product's key, publishes it, and the receiver forgets its extent
   (`receiver.forget()`: no lattice and no obsolete `latticeKnown` extent left to zero the ground),
   so the ground reads open sky everywhere. Unresolved work stays pending and a failed build stays
   failed: empty is a third, settled outcome, never either of those.
   **Preview authorization (F6).** The gate admits only the **accepted** Sky's product, and only
   once LF5 presents it (`skylightAdmit`). Source inequality at the gate is not authorization: a
   delivered-but-superseded accepted product (B, while C is requested and LF5 still presents A) is
   never admitted. A live preview is authorized by the resolved environment's own `previewing`
   signal (the Stage's shown Sky differs from its accepted Sky during a scrub or drag), which shows
   the preview product at once, as before. The first product shows at once. Latest-only
   cancellation is unchanged.
3. **C, D — reflectance lit by irradiance.** The lit ground is `albedo`, lit by the shared Sun/Moon
   and the LF5 receiver through a new `skylight: 'exterior-ground'` role
   (`material-descriptor.ts`). Its open-sky term `skyIrradiance` is scoped in the shader
   (`receiver.ts`, `exteriorGroundRead`): inside an installed lattice's plan extent the ground reads
   the receiver exactly as any surface (enclosure, occlusion, LF6 bounce; zero support stays zero);
   open sky applies only outside both that extent and the World's footprint. A detached, unresolved
   or rejected read is never taken as open sky, and the term replaces, never adds to, the receiver.
   The exterior ground has no LF6 capture or hit variant, so LF6 keeps reading the open ground as
   the product's analytic `groundRadiance` and nothing is counted twice.
4. **E — background below the horizon** shows `groundRadiance` (blended across the horizon band),
   the rule reflections and the LF5/LF6 references already follow. Interim until E1.
5. **Snapshot exposure.** The graded snapshot renders through `setOutputRenderTarget`, so three's
   output pass applies tone mapping × the presenter's `presentationOutputState(response, viewGain)`
   before the 8-bit read, on Calibrated and Spatial.

Two further defects surfaced only once the canvas was qualified:

- **Stale receiver uniforms (three r187).** `NodeMaterialObserver` refreshes a draw's per-object
  uniforms and texture bindings only when its material has a node-valued property, or its lights
  or own properties change. The skylight enters through `setupEnvironment`, which that check cannot
  see, so receiver publications reached the canvas only when the Sun happened to move. At civil
  dusk (and any held instant) the lattice read stayed at the zero left by the rebuild's detach:
  every LF5 receiver inside the lattice was black on canvas while the snapshot (a new output target
  forces a full refresh) was correct. This was also the black WebGPU Visitor dusk below. Every
  receiving material and LF6 variant now carries a node-valued marker (`refreshEveryDraw`).
- **Warm Sun clipped.** The body light colour was normalized by luminance, pushing a warm Sun's red
  channel above 1 where the hex clipped it. The colour is now normalized by its peak channel and
  the peak is the intensity, so colour × intensity reproduces the direct illuminance per channel.

### After: final-canvas qualification

[`lf-ground-qualification`](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/lf-ground-qualification/README.md),
production Stage canvas with an open courtyard (the exterior lattice boundary) and a sealed room.
Final sRGB, WebGPU and WebGL2 × Calibrated and Spatial, all four pass:

| Instant | Sun alt | Gain | Expected `srgb(L_g·gain)` | Open ground | Snapshot | Courtyard (WebGPU / WebGL2) |
| --- | --- | --- | --- | --- | --- | --- |
| Noon | 44.1° | 3.98e-5 | 134, 121, 112 | 134, 122, 112 | 134, 122, 112 | 142, 128, 118 / 133, 120, 110 |
| Golden hour | 10.0° | 2.15e-4 | 143, 119, 101 | 143, 119, 101 | 143, 119, 101 | 74, 69, 69 / 35, 43, 54 (wall shade) |
| Civil dusk | −2.6° | 1.71e-2 | 154, 112, 126 | 154, 112, 126 | 154, 112, 126 | 132, 94, 106 / 112, 80, 93 |

The courtyard never exceeds open ground except by LF6's one bounce off the white walls on WebGPU
(≤ 6 % in code value at noon). The check allows 10 % (+3 levels) on WebGPU and none on WebGL2, in
8-bit code value. A stacked open-sky term would double scene-linear illumination, but the sRGB
OETF (and, on Spatial, the shoulder above the 0.75 knee) compresses that: doubling the measured
open ground lands at **1.37–1.38×** its code value at all three instants (noon 134 → 184, golden
143 → 196, dusk 154 → 210 in red), not 2×. A negative control at every instant passes that
doubled value through the presenter's transfer and asserts the courtyard check refuses it, so the
allowance stays below what double counting produces. The sealed room stays (0, 0, 0) at civil dusk.
An exposure-only edit runs zero optical builds and zero skylight work. The stylized Daylight control
presents at unit gain (225, 226, 197). LF5 and LF6 qualifications pass unchanged on both backends.

**Deterministic pending.** The harness owns the evaluation gate (`lfg.hold()` / `lfg.release()`, a
held scheduler `evaluate`), so a geographic edit is genuinely pending rather than racing the worker.
While held, on all four runs: `resolved.pending` is true; the shown product, gain and presenter
exposure are the accepted ones; the skylight's installed key is still the accepted product's; and
every sampled point (open ground ×3, courtyard ×3, outside ×3, roof) is within 2 levels of the
accepted frame. After release and settle the final frame is one generation: the installed lattice
key carries the shown product's optical key, open ground equals `srgb(groundRadiance × gain)` of the
new product within 4 levels, and the courtyard sits within the allowance of that open ground.

**Held-exposure civil-dusk witness.** Exposure held at the noon baseline (`log2` of noon's metered
gain), then a held edit to civil dusk: pending retains the noon frame (open ground 134, 122, 112);
after release the gain is still noon's and open ground is **1, 1, 1**, equal to the expected
`srgb(groundRadiance_dusk × gain_noon)` and checked in linear (presenter inverted) within two
code steps, with an explicit near-black bound (luma ≤ 12). WebGPU and WebGL2, both responses.

**Snapshot lifecycle.** The harness mounts the Stage's `StageSnapshotRenderer`, keyed as
`StageCanvas` keys it (Sky content, response, view gain, reflection revision), and reads the
Experience snapshot service (`requestStageSnapshot`: cache, invalidation, host) before the edit,
while held and after publication. Under the unchanged held exposure each served image matches the
canvas for the product shown at that moment within 6 levels (dusk witness: 134, 122, 112 before and
during; 1, 1, 1 after), so no image cached during pending is reused after publication. No
freshness defect was found; no fix was made. The Stage plate reads the same
`resolvedEnvironment.look` as the disc (`worldEnvironmentPlateRadiance`), so it shares the gate.

**Empty World (F5).** The harness removes every body (the World's bounds become null, as the
Visitor's do), so LF5 publishes `'empty'` and no obsolete extent remains. On all four runs: civil
dusk empty, every point (open ×2, the former courtyard ×3, outside) is **156, 111, 130**, equal to
`srgb(groundRadiance × gain)`; an edit to golden hour + 20 min publishes a new `'empty'` key and
every point is **147, 118, 100** (expected); restoring the bodies publishes a settled lattice and
the courtyard returns within the allowance (WebGPU 83, 76, 77; WebGL2 46, 53, 63 under open
147, 118, 100). Negative controls: with the producer's previous return-without-publication the
empty wait never publishes (the gate stays blocked, the F5 defect); with `forget()` leaving
`latticeKnown` set the former courtyard reads 0, 0, 0 (the obsolete extent).

**Superseded products (F6).** Focused witnesses in `resolved-world-environment.test.ts`: rapid
accepted edits A → B → C, with B delivered while C is requested and LF5 still presenting A, keep A
shown and never admit B; C shows once LF5 presents it. A live preview shows its product at once
and an accepted edit after it is gated again. `skylightAdmit` admits only the accepted Sky's
product, once presented. With the previous gate (`!own || presents`) the first and third fail and
the preview witness still passes, so responsiveness is unchanged.

### After: product route

Same setup as the investigation (new project, Toronto, UTC −4, 21 June, albedo 0.2, 1440×900,
headless Chromium against the local stack). Final sRGB bytes. WebGPU and WebGL2 agree to the byte
in every row (an empty project has no LF6 bounce).

| Case | Before (investigation) | After |
| --- | --- | --- |
| Stage stylized Daylight, Calibrated / Spatial (control) | plate 215, 219, 202 / 214, 218, 202 | plate 226, 230, 214 / 225, 229, 213 (control; sampled nearer the disc) |
| Stage geographic noon, Calibrated, plate / disc | 12, 14, 12 / 13, 15, 12 | 131, 120, 112 / 131, 120, 112 |
| Stage geographic golden hour, Calibrated | 74, 57, 25 | 160, 125, 103 / 159, 124, 102 |
| Stage geographic civil dusk, Calibrated | 175, 79, 36 | 219, 128, 130 / 212, 126, 131 (fog toward the rim) |
| Stage geographic noon, held | 12, 14, 12 | 131, 120, 112; civil dusk under the noon hold 1, 0, 0 (held exposure, as intended) |
| Stage geographic noon / golden / dusk, Spatial | 17–26 (noon) | equal to Calibrated within 1 level (below the shoulder knee) |
| Visitor Preview ground, noon | 235–238 (white) | 125, 115, 106 |
| Visitor Preview ground, golden hour | — | 140, 110, 96 |
| Visitor Preview ground, civil dusk, WebGPU | **0, 0, 0** | 147, 103, 124 |
| Visitor Preview ground, civil dusk, **WebGL2** | not reached | 147, 103, 124 |

Plate, disc and background now read one value at each instant. The Visitor's lit ground
(albedo × irradiance) lands within about 5 % of the Stage's unlit open-ground radiance at every
instant, and is non-black at civil dusk on both backends.

![Stage, WebGPU, noon, after](after-stage-webgpu-noon-calibrated.png)
![Stage, WebGL2, golden hour, after](after-stage-webgl2-golden-calibrated.png)
![Preview, WebGPU, noon, after](after-preview-webgpu-noon.png)
![Preview, WebGPU, civil dusk, after](after-preview-webgpu-civil-dusk.png)
![Preview, WebGL2, civil dusk, after](after-preview-webgl2-civil-dusk.png)
![Qualification, WebGPU, civil dusk: lit courtyard, exterior lattice boundary](after-qualification-webgpu-civil-dusk.png)
![Qualification, WebGL2, noon](after-qualification-webgl2-noon.png)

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

### After: product route, empty World journey (F5/F6)

New project, no geometry, geographic Toronto, UTC −4, 21 June, 1440×900, against the local stack,
WebGPU and WebGL2 (WebGL backend confirmed). Noon (12:20) → golden (20:30) → civil dusk (21:25) →
golden, place a 1 m Box from the Library, dusk, delete the Box, noon. Every edit published
(`resolved.pending` false; skylight `installed` was `'empty'` while empty and `'settled'` with
the Box) and never stuck behind the gate. Plate, disc at ±8.5 m and the far disc at 25 m, both
backends, final sRGB:

| Step | Skylight | Expected `srgb(L_g·gain)` | Plate / disc / far disc |
| --- | --- | --- | --- |
| Empty, noon | empty | 133, 122, 114 | 133, 122, 114 (all) |
| Empty, golden | empty | 149, 117, 102 | 149, 117, 102 (far 150, 117, 102) |
| Empty, dusk | empty | 156, 110, 132 | 156, 110, 132 (all) |
| Box, golden | settled | 149, 117, 102 | 149, 117, 102 (far 150, 117, 102) |
| Box, dusk | settled | 156, 110, 132 | 156, 110, 132 (all) |
| Box deleted, dusk | empty | 156, 110, 132 | 156, 110, 132 (all) |
| Box deleted, noon | empty | 133, 122, 114 | 133, 122, 114 (all) |

The shown frame matches the table on the plate and the near disc at every step, on both backends.
The far-disc column is read with the grid overlay hidden; that authoring layer predates this PR,
which leaves it unchanged (next section). The plate's shadow catcher is mounted exactly while a
shadow-casting Sun or Moon exists (one catcher at noon and golden, none at dusk). The Box's
golden-hour shadow still lands on the plate.

**Plate shadow catcher (fixed here).** The journey found a pre-existing seam. `StageMatGround`'s
plate catcher (`ShadowMaterial`, opacity 0.2) reads every fragment as shadowed when no
shadow-casting light exists. At civil dusk, with the Sun and Moon below the horizon, the shown
plate was 141, 99, 119 against the disc's 156, 110, 132 on WebGPU and WebGL2, and hiding the
catcher restored 156, 110, 132. The plate now catches shadows only while the shown look mounts a
shadow-casting Sun or Moon (`worldEnvironmentPlate` / `worldEnvironmentCastsShadow`, from the same
resolved look and frame as the lights). Unit witnesses in `ground-rendering.test.ts` cover noon and
stylized Daylight (catches) and civil dusk (no Sun; catches nothing).

## Adjacent defects (inspection, not reproduced)

- **Grid overlay outside the workspace (pre-existing, authoring ink).** The Stage grid overlay
  (`STAGE_OVERLAY_LAYER`) tints the plate beyond the workspace rectangle (far plate 135, 104, 91
  against 149, 117, 102 at golden with the Box); hidden, it reads 150, 117, 102.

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

E1 has landed ([QA record](../e1-spectral-atmosphere/README.md)). The Earth-intersected field replaces the interim lower hemisphere. Open-ground radiance is ρ/π times the same sky and body irradiance that lights the ground. The final-canvas witness now expects the viewed ground `T·L_g + S`.

- [E1](../../plans/t2-light-and-form/observatory.md#e1--twilight-spectral-extinction-and-aerial-perspective) already owns Earth intersection and ground albedo in the field ("Include ground irradiance/albedo
  and Earth intersection"; "Background, skylight quadrature, reflections and reference export all
  read the effective state"). Step 4 above is the interim rule; E1's field should supersede it so
  background, reflections and skylight read one lower hemisphere.
- E1's exit should include the visible-output ground check above, not only linear references, and its
  "frustum-ground silhouettes remain stable on an orbit" criterion depends on E being resolved.
- Reflectance stays in the atmospheric source state and grading stays in presentation; E1 must not
  reintroduce gain into scene inputs.
