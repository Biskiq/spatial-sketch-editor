# E1 — spectral atmosphere and aerial perspective: qualification record

Governing section: [Observatory E1](../../plans/t2-light-and-form/observatory.md#e1--twilight-spectral-extinction-and-aerial-perspective).
Code: `apps/editor/src/lib/render/atmosphere/spectral/` (medium, basis, columns, transport, the
directional multiple-scattering solver `ms-*.ts`, field, sky, aerial, world, validity),
`apps/editor/src/lib/render/aerial-perspective.ts` (GPU nodes),
`apps/editor/src/lib/render/atmosphere-preparation.ts` (worker preparation) and
`apps/editor/src/lib/render/geographic-environment.ts` (the one product), Scene format 23.
Harnesses: [`https://github.com/Biskiq/spatial-sketch-editor/tree/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/e1-qualification`](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/e1-qualification/README.md)
(reference comparison, aerial envelope, stress grid, visible-output and orbit witness, time dial)
and the independent [reference](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/e1-qualification/reference/README.md).
The independent advisory report that set this continuation is retained in [`advisor/`](advisor/README.md).

## Verdict

- **Directly qualified: the directional transport** (`e1-ms/3`) for the six reference recipes —
  Natural, hazy (AOD 0.4), dense (AOD 2), a 3000 m site, no ozone and a 1 km observer, each with
  ground albedo 0.2 — at their predeclared Sun elevations (45°, 0°, −3°, −6°; Natural also 10°, −9°,
  −12°) and view directions. Against an independent spectral Monte Carlo reference (Sun only) over 367
  sky directions:
  - diffuse horizontal illuminance is within ±2.7 % in every case, except dense at Sun 45° (−3.5 %);
  - per-direction |ΔY| has a median of 0.47 %, p90 2.5 % and max 7.0 %;
  - Δu′v′ has a median of 0.0012 and p90 0.0043;
  - the twilight residual is at the reference noise (median |z| 0.82).

  The advisor's pass rule (≤ 10 % per case, median Δu′v′ ≤ 0.01) holds everywhere outside the ratified [negligible-illumination tolerance](#negligible-illumination-ratified-absolute-tolerance), and the one row under it has a bounded absolute error.
- **Interpolated, not directly qualified.** Other recipes inside `QUALIFIED_RECIPE_SPAN` (the box hull
  of the reference recipes), other ground albedos, and Sun elevations between the reference ones are
  inferred from the reference recipes around them. The hull and the stress grid do not establish
  accuracy at every parameter combination, albedo or solar elevation. Every product states whether
  it is physically based and, separately, its accuracy for its recipe **and its Sun elevation**:
  measured, interpolated, or extrapolated (no claim above Sun 45°, below the lowest reference
  elevation, or outside the hull); see [Validity](#what-landed).
- **Partial disc and two bodies** (Natural, [below](#partial-disc-and-simultaneous-bodies)): a Sun
  disc cut by the horizon is within 4.3 % in direct normal (−4.3 % at −0.2°, mostly the reference's
  own disc quadrature) and 1.2 % in sky luminance; a full Moon at 25° on a −12° Sun is within 2.7 % per direction and −1.7 % in diffuse. Moonlight is otherwise
  qualified by linearity (unit-tested) and the visible-output witness.
- **Labelled, never claimed physical:**
  - the isotropic Ψ preview, delivered at once while a recipe's directional table is prepared
    (|ΔY| median 7.1 %, p90 66 %, max 95 %);
  - Artistic recipes (scaled scattering or absorption, sky tint), which are held to the stability and energy contract of the [stress grid](#artistic-and-stress-grid);
  - physical recipes outside `QUALIFIED_RECIPE_SPAN`.
- **Aerial perspective qualified** for cameras from 0 to 2000 m in every reference recipe (table p95 ≤ 5.2 %), and for 2000–8000 m in Natural (p95 1.7 %). Hazy and dense air between 2000 and 8000 m is accepted by the owner as approximate (p95 7.9 % and 17.8 %), and `aerialHeightQualified` reports it so. Above 8000 m the table is clamped and reported unqualified.
- **Preserved and witnessed** on WebGPU and WebGL2:
  - the final canvas and graded snapshot in all 36 backend × response × case runs;
  - an 8-pose orbit per configuration with zero atmospheric work;
  - the time dial at 60 Hz with progressive coarse delivery.
- **Owner decisions** ([below](#owner-decisions-and-recorded-obligations)): progressive delivery and the
  ≈ 1.1 s full settle are accepted; amortized preparation is accepted provisionally (dense AOD 2:
  13.1 s in the browser pool, with per-step progress and immediate cancellation); the
  negligible-illumination thresholds are ratified with a bounded absolute-error assessment. Five
  refinements are deferred as recorded obligations, and LF4 and LF6 failures have their own.

## What landed

| Requirement | Realization |
| --- | --- |
| Versioned, bounded state | Scene format 23 `SceneGeographicAtmosphere`: AOD at 550 nm, Ångström α, aerosol single-scattering albedo and g, aerosol and molecular scale heights, ozone column. Natural = {0.0077, 0, 0.9, 0.8, 1200 m, 8000 m, 300 DU}; Artistic scattering/absorption multipliers [0, 8]. Other formats refuse with `unsupported_format_version`. The Sky panel Haze slider is a log view of AOD (`0.005·600^h`); no new control. |
| Pinned spectral data | `e1-spectral-data/1` in `spectral/data.ts`: Wyman–Sloan–Shirley CIE 1931 fit (formulas, no CIE table ships), the LF4 λ⁻⁴ Rayleigh law, the 48-knot ozone cross-section, a 5772 K Planck solar shape normalized to LF4's 127 500 lx, XYZ → linear Rec.709 once. The ozone knots are Bruneton's BSD-3 `demo.cc` values: means of the Serdyuchenko/Gorshelev **233 K** cross-sections over each 10 nm bin. All 48 match the pinned upstream commit. Provenance, licence text, checksums and citations: [`data-ozone-cross-section.md`](../../../apps/editor/assets-source/licenses/data-ozone-cross-section.md). |
| Spectral integration | 12 stratified bands 400–700 nm with the 360–400 and 700–830 nm tails folded into the edge bands; nonnegative per band until one XYZ → RGB conversion. Reference: 1 nm (Monte Carlo) and a 10 nm basis through the same transport. |
| Transport | Spherical Earth (ground = sea level + site elevation), horizon-aware column table, optical-depth-adaptive stepping capped at half a scale height radially (`e1-transport/2`), single scattering with planetary shadow and Earth intersection. |
| Multiple scattering | The directional solver (`e1-ms/3`). Grid: nonlocal (r, u = n·s, μ = n·w, φ), with 16 radii × 40 body cosines and Clenshaw–Curtis view groups (16 up, 8 sky-down, 8 ground, 16 azimuth intervals). Rayleigh and aerosol scattered fields are kept to spherical-harmonic degree 12. The first order uses long characteristics and higher orders short characteristics. The Lambertian ground is iterated with every order. A geometric tail is added once three successive order ratios agree within 0.2 % (`MS_RATIO_STABILITY`). The Moon uses the same response with its own flux and phase. |
| Preview | Hillaire's isotropic Ψ (32 × 32 radial table, 64 directions, the medium's phase) remains only as the labelled preview, shown while a recipe's directional table is prepared on the CPU. A recipe whose table is there builds none of it. |
| One World atmosphere | `buildWorldAtmosphere` yields direct body light, the disc-free Earth-intersected field `e1-horizon/1` (128 × 64), sky and ground irradiance, the open-ground radiance and the aerial table. Background, sprites, skylight (LF5/LF6), D1's sky escapes, reflections and the meter read it. |
| Aerial perspective | `L = T(0,d)·L_surface + S(0,d)` as `scene.fogNode`; sky misses draw the field through `backgroundNode` (no second atmosphere). The table (`e1-aerial/2`) is camera-independent: 12 height levels 0…8000 m × 16 azimuth × 32 elevation × 32 log-distance, evaluated per instant. A camera change therefore invalidates nothing. Azimuth column 0 is centred on the Sun (on the Moon when the Sun is below −10°), so the forward-scattering peak falls on a column centre. Single-scattering tiles are blended geometrically in height; transmittance and multiple scattering linearly. The GPU texture is 192 × 32 × 216 RGBA16F, every axis within the 256-texel floor. `aerialHeightQualified` reports cameras above the top level. `aerialSegment` is the exact per-ray segment contract for secondary rays and G3. |
| Tables at hand | Before its first picture a recipe's table is read from the app (default Sky) or the browser's cache, or solved on the GPU in 0.1–1 s ([WS9 evidence](../g4-stage-6b/ws9-evidence.md#a--sky-tables)). The next row applies only when none of these gives one. |
| Preparation apart from delivery | Directional tables are prepared per recipe in a worker pool: min(4, cores − 2) workers, 3-band blocks, transferred, latest recipe only. Preparation starts once a recipe's first preview is delivered; a request for another recipe abandons the running job at once. Workers are terminated when idle. A job fails rather than waits on an unpostable request, an unreadable reply or a block silent for 5 minutes. Each worker reports every first-order radius and scattering order, so the pool exposes blocks and steps done and the watchdog re-arms on progress. A table counts only when the evaluator realm acknowledges installing it: a lost post, a rejected table or a realm that has failed leaves the recipe a labelled preview, which is not retried. The evaluation worker client ends every request: a reply it cannot read (`messageerror` or a malformed message), an evaluation not answered within 120 s (`EVALUATION_REPLY_TIMEOUT_MS`) or an installation not acknowledged within 60 s (`INSTALL_ACK_TIMEOUT_MS`) abandons and terminates that realm. In-flight evaluations then run on the main thread as the labelled preview, installations settle `unreachable`, and the scheduler forgets the realm's tables and abandons preparation. A failed recipe is not retried until another is requested. Cancelling the scheduler, or switching to a recipe that is already installed, abandons the running job; a table that completes after cancellation never re-delivers. Instants never wait on preparation: the preview is delivered at once and re-evaluated when the table arrives. The scheduler mirrors the evaluator's two-table residency, so an evicted recipe is again a labelled preview that prepares. |
| Validity | `validity.ts`: three independent axes, never folded into one quality: transport `directional` or `preview`; resolution `full` or `coarse`; envelope `reference` (one of the six reference recipes), `interpolated` (inside their hull, or another ground albedo), `artistic` or `unqualified`. Two statements are derived and kept apart. `physicallyBased`: the directional transport on a non-artistic recipe, inside the hull or not. `accuracy`, from the recipe and the instant's effective Sun elevation: `measured` (a reference recipe within 0.05° of one of its reference elevations), `interpolated` (inside the hull, between −6° and 45°; Natural −12° to 45°), `extrapolated` (physically based, but outside the hull or those elevations, night included) or `unclaimed` (preview or artistic). The Sky panel's readout states both in words, e.g. "Atmosphere physical, accuracy interpolated between reference cases", "Atmosphere physical, Sun outside the reference elevations, accuracy not established" or "Atmosphere preview, not physically based"; there is no new control. |

`QUALIFIED_RECIPE_SPAN` is the hull of the [matched inputs](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/e1-qualification/reference/MATCHED-INPUTS.md):

| Parameter | Span |
| --- | --- |
| Site elevation | 0 to 3000 m |
| AOD | 0 to 2 |
| Ångström α | 0 to 1.3 |
| ω | 0.9 to 0.95 |
| g | 0.6 to 0.8 |
| Aerosol scale height | 1200 to 2000 m |
| Molecular scale height | 8000 m |
| Ozone | 0 to 300 DU |

The hull bounds which physical recipes are interpolated; it is not a qualification of every point in
it. Accuracy was measured only at the six reference recipes, all with ground albedo 0.2. The
[stress grid](#artistic-and-stress-grid) (including albedo 0.9) shows stability, nonnegativity and
energy bounds, not accuracy. `recipeEnvelope` therefore returns `reference` only for those six
recipes at albedo 0.2 and `interpolated` for every other recipe inside the hull, and
`atmosphereAccuracy` returns `measured` only for a reference recipe at one of its measured Sun
elevations.

## Accuracy against the independent reference

`compare.ts` evaluates production at the predeclared [matched inputs](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/e1-qualification/reference/MATCHED-INPUTS.md);
the output is `https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/e1-qualification/comparison.json`. The reference's 95 % half-width is 0.7–3 % (see `results.json`).

Diffuse horizontal illuminance, production (directional, 12 bands) vs reference:

| Atmosphere | Sun 45° | 10° | 0° | −3° | −6° | −9° | −12° |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Natural | +0.4 % | −1.1 % | +1.3 % | +2.0 % | +0.2 % | +1.7 % | −2.7 % |
| Site 3000 m | +0.6 % | | −0.1 % | +0.1 % | +0.5 % | | |
| No ozone | −0.6 % | | −0.4 % | −0.2 % | +0.1 % | | |
| Observer 1 km | +0.7 % | | +1.2 % | −0.4 % | +0.2 % | | |
| Hazy (AOD 0.4) | −0.1 % | | +0.5 % | +0.8 % | +1.2 % | | |
| Dense (AOD 2) | −3.5 % | | +0.2 % | −0.3 % | −1.2 % | | |

For comparison, the Ψ model this replaces was off by −20 to −31 % at −9° and −12°, −7 to −71 % at AOD ≥ 0.4, and −31 to −71 % in dense air.

- **Direct normal illuminance** is within 1 % wherever the Sun is above the horizon. The exceptions
  are the turbid horizon: hazy −7.0 % and dense −67 % at Sun 0°. Their absolute values (5 × 10⁻⁹
  and 10⁻⁵³ lx) fall under the [negligible tolerance](#negligible-illumination-ratified-absolute-tolerance), with absolute errors far below it.
- **Zenith luminance** is within 4 % in every case.
- **Chromaticity.** Median Δu′v′ over all sampled sky directions is 0.0012 (10 nm basis: 0.0011),
  p90 0.0043. Per case the median is ≤ 0.0039.
- **Twilight against the noise floor.** The median |z| of twilight directions is 0.82, and the p90
  excess beyond the reference's 95 % half-width is 0.5 % of Y. Ψ's residual was systematic (|z| 14.9).
- **The largest remaining bias is dense at Sun 45°** (−3.5 % diffuse, −3.5 % zenith). It is within the
  10 % pass rule; its cause is not yet attributed (recorded obligation 3).
- **Transmittance along known lengths** (7-band unfolded medium, no ground): maximum absolute error
  1.8 × 10⁻⁸ at 1 km horizontal, 1.1 × 10⁻⁵ at 10 km, 6.1 × 10⁻⁵ for 5 km at 30°.
- **Refinement vs model bias.** A 10 nm basis through the same transport scores |ΔY| median 0.49 %,
  p90 2.7 % against the reference (12 bands: 0.47 %, 2.5 %), so the remaining error is transport, not
  spectral sampling. The 12-band hypothesis is accepted; its spectral floor is ≈ 1 % in Y.
- **Colour matching and gamut.** The Wyman fit is shared by production and reference, so the
  comparison excludes its residual against the tabulated CIE observer, which is not measured here because no CIE table is admitted. Out-of-gamut working RGB is never clamped in transport; negative channels can only occur at presentation.
- **Independent historical checks** (unit tests): Toronto twilight lies within the Koomen/Rozenberg ranges. Paranal V-band is 0.24–0.38 mag above production at 7.5–13.5°. The reference also sits above production there, so the excess is climatology and band, not transport.

### Partial disc and simultaneous bodies

`reference/bodies.mjs` and `bodies.ts` ([harness](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/e1-qualification/README.md#partial-disc-and-simultaneous-bodies)) compare Natural only. Output:
`https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/e1-qualification/bodies-comparison.json`.

**Partial disc.** The reference averages the point-source Sun over a uniform disc of radius 0.2666°
cut by the horizon: direct normal with a 48-node chord-weighted rule, sky with a 3-node rule.
Production is shipped behaviour: the geometric visible fraction times transmittance averaged over
the visible part of the disc, and the disc-free sky from the centre point.

| Sun centre (visible) | Direct normal | Zenith | 5° toward | 5° away | Diffuse |
| --- | ---: | ---: | ---: | ---: | ---: |
| +0.2° (92.8 %) | +1.1 % | +0.7 % | +0.4 % | +0.0 % | +0.2 % |
| 0° (50 %) | +0.9 % | +1.1 % | +0.4 % | −0.1 % | +0.7 % |
| −0.2° (7.2 %) | −4.3 % | −0.3 % | −0.1 % | −0.6 % | +0.5 % |

The comparison found a defect, now fixed: direct light used the centre's transmittance times the
visible fraction. That gave −17.6 % at 0° and no light at −0.2°, where the centre is shadowed but the
upper limb is not. `directSpectral` now averages transmittance over the visible part of the disc for
every body with a radius: a 16-node Gauss–Legendre rule in the limb angle t over [0, t₀], with
cos t₀ = −centre / radius and chord weight sin² t. The rule spans only the visible interval, so a
crescent thinner than any fixed node spacing is still lit (centre −0.264°), and direct light is
continuous through both contacts. The fraction stays geometric.

The rule is converged; the reference's is not. Against a 4000-point integral of production's own
point-source transmittance over the visible disc, the 16-node rule is within +0.01 % at +0.2° and 0°,
−0.1 % at −0.2° and −0.6 % at −0.25°. The reference's 48-node full-disc rule, applied to the same
integrand, is −0.3 %, +0.0 %, +5.3 % and −3.0 %: its nodes straddle the horizon cut. So most of the
−4.3 % at −0.2° is the reference's quadrature; on a common rule the residual would be about +1 %. No
reference row is added for thinner crescents, which the reference rule cannot resolve. The sky needs no disc: centre-point sky luminance is within 1.2 %
of the disc average, which is at most 0.2 % beyond the reference's 95 % half-width.

**Simultaneous bodies.** Sun at −12° and a full Moon (0.27 lx above the atmosphere, solar spectral
shape) at 25°, 150° from the Sun; production carries both through one transport. The reference is
the committed Sun-only −12° run plus the Monte Carlo Moon at 25°, scaled, by linearity. Over the 13
predeclared directions (the Moon contributes 4–80 % of Y):
- |ΔY| median 0.73 %, max 2.7 % (5° toward the Sun);
- at most 0.3 % beyond the reference half-width;
- diffuse horizontal −1.65 % (field −1.66 %).

## Aerial-perspective envelope

`envelope.ts` compares the camera-independent table, as the GPU samples it, against the exact segment
`aerialSegment`. The run covers 51 192 rows: Natural, hazy and dense recipes; full and coarse; 12
off-node camera heights from 2 m to 10 km; 4 Sun and Moon instants; and a coloured-surface set.
Output: `https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/e1-qualification/envelope.json`. Values are table Y p95 (max):

| Camera height | Natural | Hazy | Dense |
| --- | ---: | ---: | ---: |
| 0–250 m | 0.54 % (9.4) | 1.17 % (6.7) | 1.32 % (7.2) |
| 251–1000 m | 0.69 % (8.9) | 2.49 % (7.1) | 3.92 % (10.6) |
| 1001–2000 m | 0.70 % (7.5) | 2.44 % (7.0) | 5.15 % (26.1) |
| 2001–8000 m | 1.67 % (11.6) | 7.86 % (22.7) | 17.76 % (41.3) |
| > 8000 m (clamped, unqualified) | 12.8 % | 49.2 % | 108 % |
| Coarse, ≤ 8000 m | 2.07 % | 5.64 % | 11.39 % |

- Table Δu′v′ p95 is ≤ 0.0035 everywhere at or below 8000 m.
- The maxima are grazing directions toward the Sun with near-zero transmittance. The worst rows are listed in `envelope.json`.
- **Coloured surfaces.** RGB-separable `T·L_surface` against per-band spectral transmittance times the surface spectrum: max 1.8 % Y, Δu′v′ ≤ 0.0026 in every recipe. The separable form is qualified.
- **Shown result** (half-float texture, GPU sampling and presentation together): ≤ 0.9 percentage points above the table error in every qualified band.

## Artistic and stress grid

`stress.ts` solves the directional table for 23 recipes beyond the reference. The record is
[`stress.json`](stress.json); runs are single-threaded on Node 26, Apple silicon.

| Recipe | Solve | Orders | Tail | G/bound |
| --- | ---: | ---: | ---: | ---: |
| Natural | 12.9 s | 8 | 0.1 % | 0.78 |
| Scattering ×8 | 19.3 s | 15 | 7.1 % | 0.70 |
| Absorption ×0 / ×8 | 13.0 / 13.2 s | 8 | 0.1 % | 0.79 / 0.73 |
| AOD 3 | 59.2 s | 17 | 0.9 % | 0.43 |
| AOD 3, ω 1, g 0.95, no ozone | 56.5 s | 18 | 8.4 % | 0.99 |
| AOD 3, ω 1, g −0.95 | 79.8 s | 51 | 0.2 % | 0.49 |
| AOD 2, ω 0 | 41.0 s | 7 | 0.0 % | 0.10 |
| AOD 0.4, g 0.95 / −0.95 / 0 | 23.4 / 23.2 / 18.2 s | 15 / 16 / 10 | ≤ 0.3 % | 0.81 / 0.66 / 0.66 |
| AOD 0.4, Hₐ 200 m / 8 km | 56.3 / 14.1 s | 11 | 0.6 % | 0.75 / 0.74 |
| H_R 6 km / 10 km | 13.0 / 12.9 s | 8 | 0.1 % | 0.78 |
| Site 8000 m; site −400 m with AOD 1 | 11.5 / 27.4 s | 7 / 12 | ≤ 0.7 % | 0.79 / 0.68 |
| α −0.5 / 3 with AOD 1 | 28.4 / 51.0 s | 12 / 16 | 0.8 % | 0.66 / 0.73 |
| Ozone 600 DU | 13.3 s | 8 | 0.1 % | 0.78 |
| Scattering ×8, AOD 3, ω 1, absorption ×0 | 294 s | 31 | 18.4 % | 0.05 |
| Ground albedo 0.9 | 15.2 s | 11 | 0.4 % | 0.11 |
| Ground albedo 0.9, AOD 3, ω 1, no ozone | 58.1 s | 16 | 32 % | 0.12 |

**Nonnegativity.** The delivered field is clamped at zero where the degree-12 harmonic expansion rings
negative. Measured before that clamp (`negativity` in `stress.json`, the most negative value as a
fraction of the band's peak aerosol field), the ringing is ≤ 0.1 % in every recipe with |g| ≤ 0.8. It
reaches 3.7–7.0 % only at |g| = 0.95: AOD 0.4 g 0.95 −4.5 %, g −0.95 −7.0 %; AOD 3 ω 1 g 0.95 −3.7 %,
g −0.95 −4.7 %. All of these are outside `QUALIFIED_RECIPE_SPAN`. The energy check below is measured
after the clamp, so it includes the energy that clamping adds. δ-M truncation or a positivity-preserving
step for strongly forward-peaked aerosol is recorded obligation 1.

Every recipe is finite and stops `converged` or `accelerated`, never at the order
cap. G/bound is the conservative energy check G = T·u + D ≤ u/(1 − ρ) at Sun 90°…2°. It holds
everywhere, with a maximum of 0.990.

The check is plane-parallel, so it is meaningful at high Sun only. This stress grid found the one
defect it exposed: the old 1 % ratio test added the tail at a transient peak (1.20 × the bound;
fixed, see [Rejected hypotheses](#rejected-hypotheses)). A large tail share means the slow geometric
remainder of a thick, conservative medium was summed analytically, as intended. Without the
acceleration, g 0.95 needs 60 orders and 84 s and reaches 0.991 of the bound.

## Negligible illumination: ratified absolute tolerance

**Ratified by the owner:** below **1 × 10⁻⁴ cd/m²** sky or surface radiance, or **1 × 10⁻³ lx**
illuminance, a row is assessed by its absolute error instead of its relative error. This is not an
exemption: the absolute error must itself stay under the same level.

These levels sit below LF4's π-lux meter floor, and below one 8-bit code at any admitted exposure gain
(the darkest witnessed scene, the quarter Moon at 0.025 lx, needs gain 1).

Bounded assessment of `comparison.json`:
- No sky-direction row falls below 10⁻⁴ cd/m².
- 16 illuminance rows fall below 10⁻³ lx; their largest absolute error is 3.6 × 10⁻¹⁰ lx.
- The only row outside the 10 % rule is the dense direct beam at Sun 0°: 3.5 × 10⁻⁵³ lx reference, |Δ| 2.3 × 10⁻⁵³ lx. The hazy beam at 0° (−7.0 %) is inside the rule.
- The advisor's 12-band versus 1 nm counterexample (0.919 versus 1.684 µlx at AOD 2, α 3, 600 DU, Sun +2°) has |Δ| 0.77 µlx, under 10⁻³ lx.

The aerial envelope records relative error only. None of its rows is exempted; its bands are
assessed by relative p95.

## Identities and invariants (unit tests)

`tests/lib/render/atmosphere/` and the render suites pin:
- solar normalization and per-band nonnegativity; normalized phase functions;
- reddening and blocking of the Sun at and below the horizon, and twilight sky lit from the sunlit upper atmosphere;
- open-ground radiance equal to ρ/π times the irradiance;
- disc-free field; linear Moon response; ozone Chappuis bluing; high-AOD finiteness; high-site zenith darkening;
- aerial d = 0 and vacuum identities, and T₀₂ = T₀₁T₁₂, S₀₂ = S₀₁ + T₀₁S₁₂;
- the camera-independent table within 5 % of the exact segment; the texture layout within the 256-texel axis limit with per-level wrap columns; the geometric height blend;
- the directional solver: grid, block assembly, refusal of an incomplete block set, and preview-then-directional labelling;
- a disc cut by the horizon lit by its visible part (the upper limb of a −0.2° Sun is not shadowed);
- preparation:
  - bounded workers, released after completion;
  - abandonment of an older recipe, and no retry after failure;
  - a job fails rather than waits when a request cannot be posted;
  - a plain, cloneable recipe from reactive sky state;
  - explicit preview without workers;
  - the scheduler's upgrade, and its mirroring of the evaluator's eviction;
  - a table counted only on the realm's acknowledgement; a rejected or unreachable install leaves a preview that is not retried (also through the real evaluator worker handler);
  - cancellation abandons the job, and a table finishing after it never re-delivers;
  - switching to an already-installed recipe abandons the obsolete job;
  - per-step progress inside a block, which keeps a long block alive past the watchdog;
- residency: at most the current and one retired aerial texture, the product cache bounded by count and bytes, at most two directional tables;
- validity: axes, labels, the six reference recipes as `reference`, mixed or other-albedo recipes inside the hull as `interpolated`; physically based versus accuracy, measured only at a reference recipe's reference elevations, interpolated between them, extrapolated above 45°, below the lowest reference elevation or outside the hull;
- one direct light in production: at real sunset instants with the Sun's centre 0.2° and 0.264° below the horizon, the full product, the body-only readings (panel, shadow key), the Sun light and the disc sprite carry the same nonzero visible-limb light;
- a crescent thinner than any fixed node spacing (centre −0.264°, radius 0.2666°) is lit, with its upper limb's transmittance, and direct light is continuous and monotonic through both disc contacts;
- the evaluation worker client: an unreadable (`messageerror`), malformed or missing reply to an evaluation or an installation ends the request, abandons and terminates the realm, recovers a labelled preview on the main thread and prepares nothing more; a superseded request whose reply never comes still delivers only the latest; a preparation reply that is not a response fails the job at once.

LF4 ephemeris, exposure independence (zero optical rebuilds for exposure edits), the scheduler (including progressive coarse delivery and strict latest-only after release or cancel), reflection lifecycle and Save/Load/Undo round-trips of format 23 keep their tests.

## Visible-output and orbit witness

`witness.mjs` drives the `lf-ground-qualification` page with `?directional=1` (the production preparation pool). It runs on observed WebGPU and forced WebGL2, in both Calibrated and Spatial responses, at nine cases:
- noon, horizon, Sun −3°, −6° and −12°;
- full Moon (phase 3.3°, altitude 33°) and quarter Moon (85°, 68.5°);
- a 3000 m site at −3°;
- a 300 m camera at −3°.

Every case waits for the directional product. Canvas sky pixels must equal `present(gain·field(ray))`, ground pixels must equal `present(gain·(T·L_g + S))`, and the graded snapshot must equal the canvas. At Sun −6° the camera then orbits through 8 poses, 45° apart from the Sun's azimuth, under the same tolerances. The orbit must cause no new evaluation, request or optical product.

**Result: 0 failures in 4 × 9 cases and 4 orbits.**
- Worst canvas error: 2 codes.
- Worst snapshot error: 1 code (Spatial), and 6 codes in dark Calibrated scenes. The latter is the existing linear-8 Calibrated snapshot quantization; compared in linear steps it stays within 1.5/255.
- Orbit worst: 1 code (Calibrated) and 2 codes (Spatial), with 0 evaluations.
- No console errors.

The meter reads:

| Case | Meter | Ψ era |
| --- | ---: | ---: |
| Noon | 8.11 × 10⁴ lx | |
| Horizon | 1026 lx | 1.0 × 10³ |
| Sun −3° | 141.8 lx | 137 |
| Sun −6° | 6.674 lx | 6.14 |
| Sun −12° | 0.0182 lx | 0.013 |
| Full Moon | 0.102 lx | |
| Quarter Moon | 0.0248 lx | |
| 3000 m site | 140.9 lx | |

The rise at −6° and −12° is the twilight multiple scattering Ψ lacked. The page evaluates instants on its main thread (1.2–3.8 s full); production evaluates them in a worker.

| | |
| --- | --- |
| ![WebGPU Spatial contact sheet](./contact-webgpu-spatial.png) | ![WebGL2 Calibrated contact sheet](./contact-webgl2-calibrated.png) |
| WebGPU Spatial, all nine cases | WebGL2 Calibrated, all nine cases |
| ![Sun −6° canvas](./webgpu-spatial-sun-6-canvas.png) | ![Sun −6° snapshot](./webgpu-spatial-sun-6-snapshot.png) |
| WebGPU Spatial Sun −6°, canvas | the same, graded snapshot |
| ![Orbit](./orbit-webgpu-spatial.png) | ![Full Moon](./webgl2-spatial-moon-full-canvas.png) |
| WebGPU Spatial orbit at Sun −6°: 0°, 90°, 180°, 270° from the Sun | WebGL2 Spatial full Moon, canvas |

## Time dial and preparation (browser)

These measurements predate the GPU solver and now describe machines without WebGPU; [WS9](../g4-stage-6b/ws9-evidence.md#a--sky-tables) has the present ones.
`dial.mjs` measured the production worker-backed scheduler and preparation pool in headless Chromium on 8 cores; the record is [`dial.json`](dial.json).

| Measure | During preparation (preview) | After upgrade (directional) |
| --- | ---: | ---: |
| 3 s dial drag: frames, p95, max | 181, 16.7 ms, 16.8 ms | 181, 16.7 ms, 16.8 ms |
| Long tasks | 0 | 0 |
| Coarse products delivered during the drag | 20 | 22 |
| Coarse latency p50 / p95 | 95 / 1142 ms | 142 / 148 ms |
| Settle after release (full) | 0.78 s | 1.17 s |

The p95 coarse latency during preparation includes the drag's first coarse product queued behind a
preview evaluation; frames stay at 60 Hz either way.

- First product (preview): 3.8 s after load.
- Preparation: 4 workers, 4.7 s. It starts when the first preview is delivered, so it never slows that
  preview. Starting it with the request was measured and rejected: the first preview took 6.2 s.
- Upgrade to directional: 9.8 s after load. A table counts only after the realm acknowledges it.
- **Recipe change.** A second recipe is requested only once the first one's job is running
  (`firstRunning`); the job is abandoned at once (abandoned 1) and the latest recipe is directional
  9.9 s later.
- **Dense preparation (AOD 2, Sun −6°).** The job starts 9.0 s after the request, once its preview
  is delivered. Steps (first-order radii and scattering orders, summed over 4 blocks) are sampled
  every 250 ms and rise at least once a second: 35 distinct values from 0 to 120 over 13.1 s.
  Cancelling after 12 steps abandons the job within the same tick (`releaseMs` 0), leaves no live
  worker, and no directional upgrade follows. A new request prepares again and is directional 15.6 s
  later (preparation 13.1 s).
- Idle: 0 live workers, and 2 directional recipes held, which mirrors the realm's two tables.
  3 products are resident (42.8 MB of the 48 MiB budget).
- Disposal leaves nothing running.
- No errors. `dial.mjs` fails on a missing upgrade, a recipe change that does not abandon, more than two
  directional recipes, a live worker, dense preparation that does not qualify, report at least five
  distinct progress values, or cancel cleanly, or any page error.

## Costs and residency

Node 26, Apple silicon. Browser figures are from the dial and witness pages.

| Work | Cost |
| --- | --- |
| Directional table, one thread (Natural / hazy / dense) | 12.9–15.8 s / 23 s / 56 s |
| Directional table, browser pool of 4 | 4.7 s Natural, 13.1 s dense AOD 2 (dial) |
| Instant, full (field 128 × 64, irradiance, 12-level aerial table) | 1.46 s median (Node); 1.1 s settle (browser worker) |
| Instant, coarse (dial drag) | 178 ms median (Node); 139 ms p50 (browser) |
| Aerial table, of the full instant | ≈ 0.4–0.5 s |
| Camera move, including a 300 m observer change and the 8-pose orbit | no evaluation |
| Exposure edit | uniforms only; the aerial texture is reused (≈ 60 ms CPU and a 10.6 MB upload per edit before the review fix) |
| Directional table residency | 18.4 MB each, at most 2 |
| Optical product | ≈ 14 MB full (12-level aerial table); cache bounded at 48 MiB |
| GPU aerial texture | 192 × 32 × 216 RGBA16F, 10.6 MB; current plus at most one retired |
| Witness settle after an instant change (includes LF5/LF6 publication; page-thread evaluation) | WebGPU 9–18 s, WebGL2 7–16 s |

## LF4–LF6 preservation

The witnesses were rerun on the final code. The same runners were also run on `origin/main` at
752699a91, in a temporary worktree, to attribute any failure:

| Witness | Branch | `origin/main` |
| --- | --- | --- |
| `lf-ground-qualification` | All four configurations pass; the ground expectation is `T·L_g + S`. | — |
| `lf4-qualification` | All checks pass on both backends except `sunDiscVisible`. `nonzeroStorageExponentPassed` passes: the background node decodes the storage scale itself. | `sunDiscVisible` fails too. **Pre-existing, not E1's**; recorded separately below. |
| `lf5-qualification` (sealed, cut-out, open) | Pass on WebGPU and WebGL2: no failures or console errors. | — |
| `lf6-qualification` | Fails. Step 7 (commit, then Undo during the bounce) waits 60 s for a bounce that never starts, and earlier steps report missing capture variants. | Fails at the same step with a superset of the branch's failures. **Pre-existing, not E1's**; recorded separately below. |
| D1 `visible.mjs` | 4 checked, 18 lifted, 0 failures on both backends, after the wall-strip control was re-frozen for E1 (below). | 0 failures |
| D1 `stage.mjs` | No failures on either backend. Neutral bleed 1.193, vivid 29.3 against depth-one 25.5; frame p95 16.7 ms during the solve. | — |

**D1 wall-strip control.** `visible.mjs` held the repaired LF5 wall strips to a frozen control measured
under the Ψ atmosphere: [41, 38, 34] withdrawn and [97, 80, 61] installed. The directional skylight is
bluer, so the branch read [43, 42, 42] and [97, 84, 68]. The control was measured again the D1 README's
way (`MAX_MESH_CHARTS` = 64 temporarily, every original strip admitted unjoined): [43, 43, 43] and
[97, 84, 69]. The repair stays within one level of its control, so the control was re-frozen. The
four-level tolerance is unchanged.

An E1 regression was found and fixed earlier: on a recipe swap the aerial texture was destroyed while
a recorded graph still referenced it (WebGPU "Destroyed texture used in a submit"). The previous
texture is now released one update later.

### Pre-existing failures outside E1: tracked repair obligations

- **LF4 `sunDiscVisible`** ([#573](https://github.com/Biskiq/spatial-sketch-editor/issues/573)) fails
  on `origin/main` (752699a91) in the same headless run, on both backends.
- **LF6** ([#574](https://github.com/Biskiq/spatial-sketch-editor/issues/574)) fails on `origin/main`
  (752699a91). It reports "every participant has a capture variant" in every phase, a WebGL2 "bounce
  withheld" display mismatch and a night-practical offset, then times out in step 7. LF6 passed on
  this branch before a merge of `origin/main` that brought several changes. That sequence does not
  attribute the failure to any one of them; #574 calls for a bisection before any repair.

## Reconciliation with the advisory report

| Advisor finding | Disposition |
| --- | --- |
| Isotropic redistribution hides ±20 % angular errors behind near-correct lux; build a nonlocal directional source with an iterated Lambertian ground (L ≤ 12 first) | Adopted: the directional solver above. Ψ is the labelled preview only. |
| Ψ is not converged in twilight; the successive-orders gain was understated | Accepted. The former record's "Ψ converged" and "insufficient successive orders" statements are withdrawn; the directional solver resolves both. |
| The blanket 0.3 % single-scattering claim does not reproduce (natural −12°: −13 % of single) | Reproduced. Cause: the radial step was unbounded on grazing rays. Fixed by capping it at half a scale height (`e1-transport/2`); single scattering now matches. |
| Long characteristics for the first order; geometric treatment across the terminator | Adopted: the long-characteristic first order, and a geometric blend in u (n·s). Short characteristics and a linear u blend were both measured worse ([Rejected hypotheses](#rejected-hypotheses)). |
| The 12-band spectral basis has a floor; specify an absolute tolerance for negligible light | Spectral floor ≈ 1 % in Y measured. The 0.919 µlx counterexample is reproduced in kind. [Tolerance ratified](#negligible-illumination-ratified-absolute-tolerance) with a bounded absolute-error assessment. |
| Field sampling loses the forward peak at large g (25 % at g 0.95, 128 × 64) | Confirmed in kind. g 0.95 is outside `QUALIFIED_RECIPE_SPAN` (g 0.6–0.8), so it is labelled unqualified; source-centred refinement is recorded obligation 1. |
| Do not drop deep twilight or AOD 2; flag unqualified combinations | Both qualified; out-of-span recipes carry the `unqualified` label. |
| Stress design (g ±0.95, ω 0–1, AOD 3, scale heights, Artistic ×0/×8, high albedo); energy and nonnegativity | Run; [stress grid](#artistic-and-stress-grid). It exposed and fixed the tail-acceleration defect. |
| Timing gate: ≤ 50 ms p95 drag, ≤ 500 ms p95 settle; no atmospheric job on motion | Frame p95 16.7 ms and coarse p95 148 ms, after the table exists. Zero work on camera motion. Full settle ≈ 1.2 s, accepted by the owner under progressive delivery. |
| Partial-disc, simultaneous-body and +90° comparisons | [Run](#partial-disc-and-simultaneous-bodies) for Natural: partial disc within 4.3 %, mostly reference quadrature (and a direct-light defect fixed); Sun + Moon within 2.7 % per direction. +90° (the zenith) is in every reference case. |
| Errors in the former record | Corrected: the aloft observer is **1 km** (not 2 km), and the ozone cross-section is the **233 K** set (not 293 K). |

## Owner decisions and recorded obligations

Decided:
1. **Progressive delivery is accepted**, including the ≈ 1.1 s full settle (coarse ≈ 140 ms during a
   drag). GPU acceleration is not required for E1.
2. **Amortized recipe preparation is accepted provisionally.** Dense AOD 2 was measured through the
   browser pool: 13.1 s, with progress at least once a second and immediate cancellation
   ([dial](#time-dial-and-preparation-browser)). The labelled preview shows meanwhile.
3. **Hazy and dense aerial perspective from 2 to 8 km is accepted as approximate** (p95 7.9 % and
   17.8 %), and is reported as such. Cameras above 8 km stay unqualified.
4. **Negligible-light thresholds ratified** at 10⁻⁴ cd/m² and 10⁻³ lx, with a
   [bounded absolute-error assessment](#negligible-illumination-ratified-absolute-tolerance).

Recorded obligations (deferred; none blocks E1):
1. **Extreme-g refinement.** Source-centred refinement of the field and aerial azimuth around both
   bodies for large |g|, and δ-M truncation or a positivity-preserving step for the ringing in the
   stress grid.
2. **Wider parameter qualification.** Targeted reference atmospheres to make more of the hull, or a
   wider one, directly qualified: e.g. g 0.9, ω 1, α 3, Hₐ 8 km, a −400 m site, H_R 6/10 km,
   600 DU, other ground albedos, mixed recipes inside the hull, and Sun elevations above 45°.
   `reference/run.mjs` is parameterized (≈ 1 h on 6 workers for the full set).
3. **Dense 45° bias** (−3.5 %): attribute it with a resolution and harmonic-degree ladder before any
   change.
4. **Shape-independent aerial graph.** The coarse table is smaller on every axis (7 levels,
   8 × 16 × 16), so the aerial node graph is rebuilt, and materials recompiled, when a drag starts
   and settles. The dial records no long task. Levels as uniforms would remove the recompile.
5. **Lunar reference rows** beyond the one simultaneous-body case.
6. **LF4** [#573](https://github.com/Biskiq/spatial-sketch-editor/issues/573) and **LF6**
   [#574](https://github.com/Biskiq/spatial-sketch-editor/issues/574), separately, as above.

## Rejected hypotheses

- **Hillaire's isotropic Ψ as the physical model:** up to −95 % against the reference in dense twilight. Kept only as the labelled preview.
- **Bounded successive orders with an approximate ground term:** improved the AOD 2 zenith from −24 % to −14 % at ≈ 35 s per table. Superseded by the directional solver with the iterated ground.
- **Short characteristics for the first order:** the direct source varies too fast along a chord near the terminator. The first order uses long characteristics.
- **Linear interpolation of the source in u (n·s):** the field varies geometrically across the terminator, so the blend in u is geometric.
- **A 1 % ratio-stability test for the geometric tail:** in thick, forward-scattering media the order ratio overshoots and then decays (peak 0.916 at order 7, asymptote 0.876). The 1 % test fired at the peak and overstated the tail: AOD 3, ω 1, g 0.95 reached 1.20 × the energy bound. The test is now 0.2 % over three successive differences (`e1-ms/3`), which costs Natural two more orders.
- **Uniform-μ tables:** these alias the horizon. Rows are quadratic in μ (`μ = s|s|`) with log-domain interpolation.
- **Scaling in-scattering by the visible disc fraction:** this double-counts horizon occlusion. Only direct light carries the fraction.
- **A 32 × 18 × 32 camera froxel volume:** rejected in favour of the camera-independent table, so a camera change never invalidates the World.
- **An aerial table topped at 2000 m:** clamped every higher camera (p95 28–100 %, max 500 %).
- **A linear height blend of every aerial tile:** overstated aerosol in-scattering between levels (hazy 2–8 km p95 11.5 %).
- **A geometric blend of every aerial tile:** regressed low cameras in dense haze (251–1000 m: 3.9 → 5.0 %).
- **Aerial azimuth columns fixed to north:** the forward peak fell between columns (hazy p95 5.9 % within 2 km).

## Limitations

- The solar spectrum is a Planck shape: no Fraunhofer lines, no measured UV/blue deficit.
- There is no night-sky emission (airglow, zodiacal light, starlight) after −18°, and no eclipse or opposition surge.
- The Prague fitted model is not admitted, so the "Prague within its range" comparison is not run; the independent Monte Carlo reference takes its place.
- Refraction, polarization and terrain are outside both codes, so both can disagree with the real sky in the same way.
- The witness pages evaluate on the main thread. Their settle times overstate production, which evaluates in a worker.
