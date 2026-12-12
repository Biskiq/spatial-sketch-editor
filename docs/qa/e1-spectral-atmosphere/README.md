# E1 — spectral atmosphere and aerial perspective: qualification record

Governing section: [Observatory E1](../../plans/t2-light-and-form/observatory.md#e1--twilight-spectral-extinction-and-aerial-perspective).
Code: `apps/editor/src/lib/render/atmosphere/spectral/` (medium, basis, columns, transport, multiple
scattering, field, sky, aerial, world), `apps/editor/src/lib/render/aerial-perspective.ts` (GPU nodes),
`apps/editor/src/lib/render/geographic-environment.ts` (the one product), Scene format 23.
Harnesses: [`tests/e2e/e1-qualification`](../../../apps/editor/tests/e2e/e1-qualification/README.md)
(numerical comparison and visible-output witness) and the independent
[reference](../../../apps/editor/tests/e2e/e1-qualification/reference/README.md).

## Verdict

- **Qualified** for the Natural Earth recipe and moderately turbid variants (site 3000 m, no ozone,
  observer 2 km aloft) from noon to Sun −6°, and for both lunar cases: direct illuminance within 1 %,
  diffuse horizontal illuminance within 8 %, median Δu′v′ 0.0034 against an independent spectral
  Monte Carlo reference. Known-length transmittance, the aerial identities, planetary shadow, Earth
  intersection and the visible witness pass on WebGPU and WebGL2.
- **Not qualified, escalated as physical validity:** Hillaire's isotropic multiple-scattering source
  under-predicts diffuse light for high aerosol optical depth (AOD 0.4: −7 % at 45°, −20 % at the
  horizon; AOD 2: −31 to −71 %), for deep twilight (−9°: −20 %, −12°: −31 %), and for the low
  anti-solar twilight sky (−32 to −38 % at −6°). Single scattering, the Ψ table and the spectral basis
  are converged; the deficit is the model. See [Escalations](#escalations).

## What landed

| Requirement | Realization |
| --- | --- |
| Versioned, bounded state | Scene format 23 `SceneGeographicAtmosphere`: AOD at 550 nm, Ångström α, aerosol single-scattering albedo and g, aerosol and molecular scale heights, ozone column. Natural = {0.0077, 0, 0.9, 0.8, 1200 m, 8000 m, 300 DU}; Artistic scattering/absorption multipliers [0, 8]. Other formats refuse with `unsupported_format_version`. The Sky panel Haze slider is a log view of AOD (`0.005·600^h`); no new control. |
| Pinned spectral data | `e1-spectral-data/1` in `spectral/data.ts`: Wyman–Sloan–Shirley CIE 1931 fit (formulas, no CIE table ships), the LF4 λ⁻⁴ Rayleigh law, the 48-knot ozone cross-section from the same Bruneton BSD-3 / Serdyuchenko source as LF4's three admitted knots, a 5772 K Planck solar shape normalized to LF4's 127 500 lx, XYZ → linear Rec.709 once. |
| Spectral integration | 12 stratified bands 400–700 nm with the 360–400 and 700–830 nm tails folded into the edge bands; nonnegative per band until one XYZ → RGB conversion. Reference: 1 nm (Monte Carlo) and a 10 nm basis through the same transport. |
| Transport | Spherical Earth (ground = sea level + site elevation), horizon-aware column table, optical-depth-adaptive stepping, single scattering with planetary shadow and Earth intersection, Hillaire Ψ = L₂/(1−f) on a 32 × 32 radial table with 64 directions and the medium's phase, a ground-diffuse table for the lit Lambertian ground. The Moon uses the same response with its own flux and phase. |
| One World atmosphere | `buildWorldAtmosphere` yields direct body light, the disc-free Earth-intersected field `e1-horizon/1` (128 × 64), sky and ground irradiance, the open-ground radiance and the aerial table. Background, sprites, skylight (LF5/LF6), D1's sky escapes, reflections and the meter read it; the LF4 interim lower hemisphere and the RGB twilight fill are removed. |
| Aerial perspective | `L = T(0,d)·L_surface + S(0,d)` as `scene.fogNode`; sky misses draw the field through `backgroundNode` (no second atmosphere). A camera-independent table (levels 0…2000 m × 16 azimuth × 32 elevation × 32 log-distance) is evaluated per instant, so a camera change invalidates nothing. `aerialSegment` is the exact per-ray segment contract for secondary rays and G3. |
| Retained computation | Recipe tables (columns, Ψ, ground diffuse) are cached by recipe; instant work (field, irradiance, aerial table) reruns per instant. The LF4 scheduler keeps one evaluation in flight, latest-only, with coarse (48 × 24, reduced tables) during a dial drag and full on release. |

## Accuracy against the independent reference

`compare.ts` evaluates production at the predeclared [matched inputs](../../../apps/editor/tests/e2e/e1-qualification/reference/MATCHED-INPUTS.md);
the output is `apps/editor/tests/e2e/e1-qualification/comparison.json`. Reference ±: 95 % half-width.

Diffuse horizontal illuminance, production vs reference (direct normal illuminance ≤ 1 % wherever the
Sun is above the horizon, except AOD ≥ 0.4 at 0°):

| Atmosphere | Sun 45° | 10° | 0° | −3° | −6° | −9° | −12° |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Natural | −1.4 ± 0.7 % | −3.3 ± 1.1 % | −1.2 ± 0.9 % | −1.3 ± 2.2 % | −7.9 ± 2.7 % | −20.3 ± 2.2 % | −30.6 ± 2.7 % |
| Site 3000 m | −0.3 ± 1.0 % | | −1.7 ± 0.8 % | −2.3 ± 2.2 % | −6.0 ± 2.5 % | | |
| No ozone | −2.3 ± 1.0 % | | −2.8 ± 0.9 % | −3.4 ± 2.2 % | −7.5 ± 2.3 % | | |
| Observer 2 km | −1.4 ± 0.8 % | | −0.6 ± 1.1 % | −3.0 ± 1.4 % | −7.0 ± 2.3 % | | |
| AOD 0.4 | −6.6 ± 0.9 % | | −19.9 ± 0.8 % | −20.0 ± 2.3 % | −26.2 ± 2.3 % | | |
| AOD 2 | −31.3 ± 0.9 % | | −63.1 ± 0.9 % | −62.5 ± 3.0 % | −71.4 ± 2.6 % | | |

- **Chromaticity.** Median Δu′v′ over all sampled sky directions is 0.0059 (10 nm basis: 0.0057),
  p90 0.025. In the qualified envelope it is 0.0034, and the per-direction |ΔY| median is 4.2 % (p95 32 %, the anti-solar twilight sky).
- **Twilight against the noise floor.** The median |z| of twilight directions is 14.9 over all
  atmospheres: the residual is systematic model bias, not reference noise.
- **Transmittance along known lengths** (7-band unfolded medium, no ground): maximum absolute error
  1.8 × 10⁻⁸ at 1 km horizontal, 1.1 × 10⁻⁵ at 10 km, 6.1 × 10⁻⁵ for 5 km at 30°.
- **Refinement vs model bias.** The 12-band basis vs a 10 nm basis through the same transport:
  Δu′v′ median 4 × 10⁻⁴, max 2.3 × 10⁻³; |ΔY| median 0.4 %, max 1.7 %; illuminance ≤ 1.5 %. The
  12-band hypothesis is accepted. Production single scattering matches the reference within 0.3 %.
  Doubling the Ψ directions (256), 64 × 64 tables or 8 segment steps each change results < 1.5 %.
  The field (128 × 64) reproduces the per-ray irradiance within 0.01 %.
- **Colour-matching and gamut.** The Wyman fit is shared by production and reference, so the
  comparison excludes its residual against the tabulated CIE observer; that residual is not measured
  here because no CIE table is admitted. Out-of-gamut working RGB is never clamped in transport; negative channels can only
  occur at presentation.
- **Independent historical checks** (unit tests): Toronto twilight within the Koomen/Rozenberg
  ranges. Paranal V-band is 0.24–0.38 mag above production at 7.5–13.5°. The reference also sits
  above production there, so the Paranal excess is climatology and band, not the transport.

## Identities and invariants (unit tests)

`tests/lib/render/atmosphere/spectral-atmosphere.test.ts` and the ported render suites pin:
- solar normalization and per-band nonnegativity; normalized phase functions;
- reddening and blocking of the Sun at and below the horizon, and twilight sky lit from the sunlit upper atmosphere;
- open-ground radiance equal to ρ/π times the irradiance;
- disc-free field; linear Moon response; ozone Chappuis bluing; high-AOD finiteness; high-site zenith darkening;
- aerial d = 0 and vacuum identities, and T₀₂ = T₀₁T₁₂, S₀₂ = S₀₁ + T₀₁S₁₂;
- the camera-independent table within 5 % of the exact segment;
- the Earth-intersected background below the horizon.

LF4 ephemeris, exposure independence (zero optical rebuilds for exposure edits), the scheduler, reflection lifecycle and Save/Load/Undo round-trips of format 23 keep their existing tests.

## Visible-output witness (final sRGB canvas and graded snapshot)

`witness.mjs` drives the `lf-ground-qualification` page on observed WebGPU and forced WebGL2, in
both Calibrated and Spatial responses, at nine cases:
- noon, horizon, Sun −3°, −6° and −12°;
- full Moon (phase 3.3°, altitude 33°) and quarter Moon (85°, 68.5°);
- a 3000 m site at −3°;
- a 300 m camera at −3°.

Canvas sky pixels must equal `present(gain·field(ray))`, and ground pixels `present(gain·(T·L_g + S))`. The graded snapshot must equal the canvas.

**Result: 0 failures in 4 × 9 cases.** Worst canvas error: 2 codes (Calibrated) and 3 codes (Spatial). Worst snapshot error: 1 code (Spatial) and 6 codes in dark Calibrated scenes. The latter is the existing linear-8 Calibrated snapshot quantization; compared in linear steps, it stays within 1.5/255. No console errors.

The meter reads 8.1 × 10⁴ lx (noon), 1.0 × 10³ (horizon), 137 (−3°), 6.14 (−6°), 0.013 (−12°), 0.101 (full Moon) and 0.0248 (quarter Moon). The quarter Moon is near-black under LF4's π-lux meter floor by design.

| | |
| --- | --- |
| ![WebGPU Spatial contact sheet](./contact-webgpu-spatial.png) | ![WebGL2 Calibrated contact sheet](./contact-webgl2-calibrated.png) |
| WebGPU Spatial, all nine cases | WebGL2 Calibrated, all nine cases |
| ![Sun −6° canvas](./webgpu-spatial-sun-6-canvas.png) | ![Sun −6° snapshot](./webgpu-spatial-sun-6-snapshot.png) |
| WebGPU Spatial Sun −6°, canvas | the same, graded snapshot |
| ![Full Moon](./webgl2-spatial-moon-full-canvas.png) | |
| WebGL2 Spatial full Moon, canvas | |

## LF4–LF6 preservation

The witnesses were rerun on this branch against the same Natural recipe that replaces the interim haze 0.15:

| Witness | Result |
| --- | --- |
| `lf-ground-qualification` | All four configurations pass. The ground expectation is now `T·L_g + S`. |
| `lf4-qualification` | All checks pass except `sunDiscVisible`. That check also fails on `main` at 22ea52fce in the same headless run (peak 11 902 vs 12 119 here), so it is pre-existing and not E1's. `nonzeroStorageExponentPassed` was adapted: the background node now decodes the storage scale itself, so `backgroundIntensity` stays 1. The rendered sky matches the field within 0.66 % at storage exponent −5. |
| `lf5-qualification` (sealed, cut-out, open; plus penetration) | Pass on WebGPU and WebGL2 with no failures or console errors. |
| `lf6-qualification` | Passes on WebGPU and WebGL2. Neutral bleed is 1.197 against a reference of 1.198; vivid bleed is 23.7 against 25.5. Viewport p95 is 16.8 ms. |
| D1 (landed on main during E1; merged here) | D1 reads the same Earth-intersected field in every direction: H0 sky escapes and receivers. The interim flat ground below the horizon is gone. All of these pass:
- the `d1-qualification` unit suite (42 tests);
- the heavy chain, depth-one, incremental and witness lanes;
- `visible.mjs` on both backends: 4 checked, 12 lifted, 0 failures;
- `stage.mjs` on both backends: no failures. Neutral bleed is 1.193 and vivid 29.4, against the depth-one 25.5. |

An E1 regression was found and fixed here. On a recipe swap the aerial texture was destroyed while a recorded graph still referenced it, causing WebGPU "Destroyed texture used in a submit" errors and a non-monotonic card. The previous table is now released one update later.

## Costs

Node 26, Apple silicon, single thread; browser figures are the editor main thread.

| Work | Cost |
| --- | --- |
| Recipe tables (columns, Ψ, ground diffuse), full | 1.5–2.3 s (node), ≈ 1.8 s (browser site change) |
| Recipe tables, coarse | ≈ 1.0 s |
| Instant (field 128 × 64, irradiance, aerial table), full | 0.7–0.9 s (node), 350–500 ms (browser) |
| Instant, coarse (dial drag) | 80–100 ms |
| Camera move, including 300 m observer change | no evaluation |
| GPU aerial table | 192 × 256 × 18 RGBA16F, 7.1 MB |
| Settle after an instant change (witness) | WebGPU 3.5–8.2 s, including LF5/LF6 publication; WebGL2 0.6–2.1 s |

## Rejected hypotheses

- **Uniform-μ tables:** these alias the horizon. Rows are quadratic in μ (`μ = s|s|`) with log-domain interpolation.
- **sin²θ ground rings:** these under-sample grazing ground. The ground-diffuse table uses 96 μ × 12 rings × 24 sectors.
- **Scaling in-scattering by the visible disc fraction:** this double-counts horizon occlusion. Only direct light carries the fraction.
- **Isotropic L′ in Ψ:** worse than the medium phase (AOD 0.4 zenith: +4 % vs −0.1 %; AOD 2: −34 % vs −24 %).
- **Five-level aerial table:** too coarse for low cameras. Eight levels are used.
- **A 32 × 18 × 32 camera froxel volume:** rejected in favour of the camera-independent table, so a camera change never invalidates the World. The table's cost is per instant, not per frame.
- **Bounded successive orders as the high-AOD remedy:** an experiment with an approximate ground term improved the AOD 2 zenith from −24 % to −14 %, but at ≈ 35 s per table. Insufficient and too costly for the runtime.

## Limitations

- The Hillaire validity envelope is in the Verdict.
- The solar spectrum is a Planck shape: no Fraunhofer lines, no measured UV/blue deficit.
- There is no night-sky emission (airglow, zodiacal light, starlight) after −18°, and no eclipse or opposition surge.
- The Prague fitted model is not admitted, so the "Prague within its range" comparison is not run; the independent Monte Carlo reference takes its place.
- Horizon DNI in turbid air (AOD ≥ 0.4, Sun 0°) differs by −7 % and −67 %. The absolute values are 5 × 10⁻⁹ lx and 10⁻⁵³ lx: the grazing column extinguishes the beam, and the relative error measures nothing visible.
- Orbit-stable silhouettes rest on the aerial table being camera-independent. No separate orbit recording was made.

## Escalations

1. **Physical validity of the multiple-scattering model** beyond the Natural / Sun ≥ −6° envelope.
   The commission's remedies, refined quadrature and bounded successive orders, were tested and are insufficient at runtime cost. Remaining options are owner decisions:
   - (a) accept the envelope and refuse or flag high-AOD and deep-twilight states;
   - (b) admit a higher-dimensional multiple-scattering table (r, μ, μs, ν) precomputed per recipe;
   - (c) admit an offline-fitted correction from the reference.
2. **Data admission confirmation.** E1 ships the full 48-knot ozone cross-section from the same BSD-3
   Bruneton source whose three knots LF4 admitted. No other external table ships.
