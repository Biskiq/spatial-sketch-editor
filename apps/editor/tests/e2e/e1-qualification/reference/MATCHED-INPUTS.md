# E1 matched physical inputs (predeclared)

This file fixes the physical atmosphere that both the production E1 evaluator and the independent
reference integrate. It is written before either comparison is run. The reference implementation
in this directory must not import anything from `apps/editor/src`; it re-implements these inputs
from this text.

## Units

Lengths in metres, wavelengths in nanometres, angles in degrees unless stated. Spectral quantities
are per nanometre. Photometric results use `Y = 683 ∫ S(λ) ȳ(λ) dλ`, so radiance is cd/m² and
irradiance is lux. Spectral integration domain: 360–830 nm.

## Planet and observer

- Sea-level radius `R_sea = 6 360 000`. Top of atmosphere `R_top = 6 460 000` (100 km above sea level).
- Site elevation `e` (metres above sea level). The Lambertian ground is the sphere `R_g = R_sea + e`.
- Observer at radius `R_g + h_o`, with `h_o ≥ 0` the observer height above the local ground.
- Altitude above sea level `z = r − R_sea`; height above local ground `z' = r − R_g`.

## Constituents (all coefficients m⁻¹)

1. **Molecular (Rayleigh)**, pure scatterer.
   `σ_R(λ, z) = 1.24062e-6 · (λ/1000)^-4 · (8000 / H_R) · exp(−z / H_R)`.
   The surface-pressure column is fixed: a different scale height redistributes the same column.
   Phase `p_R(ν) = 3 (1 + ν²) / (16 π)`.
2. **Aerosol**, height above local ground.
   `σ_ext,a(λ, z') = τ_a · (λ/550)^-α · exp(−z' / H_a) / (H_a · (1 − exp(−(R_top − R_g) / H_a)))`,
   so the vertical column above the site at 550 nm is exactly `τ_a`.
   Scattering `ω · σ_ext,a`, absorption `(1 − ω) · σ_ext,a`.
   Henyey–Greenstein phase `p_HG(ν) = (1 − g²) / (4 π (1 + g² − 2 g ν)^1.5)`.
3. **Ozone**, pure absorber, altitude above sea level.
   Number density `n(z) = n_peak · max(0, 1 − |z − 25 000| / 15 000)` with
   `n_peak = D · 2.6867e20 / 15 000` molecules/m³ for an ozone column of `D` Dobson units.
   `σ_O3(λ, z) = n(z) · C(λ)` with cross-section `C` (m²/molecule), linear interpolation of the
   10 nm knots 360…830 nm:

   ```
   1.18e-27 2.182e-28 2.818e-28 6.636e-28 1.527e-27 2.763e-27 5.52e-27 8.451e-27
   1.582e-26 2.316e-26 3.669e-26 4.924e-26 7.752e-26 9.016e-26 1.48e-25 1.602e-25
   2.139e-25 2.755e-25 3.091e-25 3.5e-25 4.266e-25 4.672e-25 4.398e-25 4.701e-25
   5.019e-25 4.305e-25 3.74e-25 3.215e-25 2.662e-25 2.238e-25 1.852e-25 1.473e-25
   1.209e-25 9.423e-26 7.455e-26 6.566e-26 5.105e-26 4.15e-26 4.228e-26 3.237e-26
   2.451e-26 2.801e-26 2.534e-26 1.624e-26 1.465e-26 2.078e-26 1.383e-26 7.105e-27
   ```

`ν` is the cosine between the view direction (from the observer outward) and the direction toward
the light source; `ν = 1` is forward scattering toward the observer.

## Ground

Lambertian sphere `R_g`, spectrally flat albedo `ρ`. A ray that reaches it terminates there.

## Sources

The Sun is a directional source at infinity (point source; the finite disc is not part of the
disc-free field). Top-of-atmosphere spectral irradiance on a surface normal to the Sun:
`E☉(λ) = k · B(λ, 5772 K)` (Planck spectral radiance shape), with `k` such that
`683 ∫ E☉(λ) ȳ(λ) dλ = 127 500` lux over 360–830 nm. The Sun direction is given by its geometric
elevation above the observer's local horizontal (the plane normal to the observer's radial) and an
azimuth. The Moon is the same spectral shape scaled by its own photometric flux, so its transport is
the solar response scaled linearly; the reference reports the Sun only.

## Colour matching

CIE 1931 2° approximated by the Wyman–Sloan–Shirley (2013) multi-lobe fit, with
`g(λ; μ, σ₁, σ₂) = exp(−½ ((λ − μ)/σ)²)`, `σ = σ₁` for `λ < μ` else `σ₂`:

```
x̄ = 1.056 g(599.8, 37.9, 31.0) + 0.362 g(442.0, 16.0, 26.7) − 0.065 g(501.1, 20.4, 26.2)
ȳ = 0.821 g(568.8, 46.9, 40.5) + 0.286 g(530.9, 16.3, 31.1)
z̄ = 1.217 g(437.0, 11.8, 36.0) + 0.681 g(459.0, 26.0, 13.8)
```

Chromaticity `u′ = 4X / (X + 15Y + 3Z)`, `v′ = 9Y / (X + 15Y + 3Z)`.

## Predeclared atmospheres

| Id | e (m) | h_o (m) | τ_a | α | ω | g | H_a (m) | H_R (m) | D (DU) | ρ |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `natural` | 0 | 0 | 0.0077 | 0 | 0.9 | 0.8 | 1200 | 8000 | 300 | 0.2 |
| `hazy` | 0 | 0 | 0.4 | 1.3 | 0.93 | 0.7 | 1500 | 8000 | 300 | 0.2 |
| `dense` | 0 | 0 | 2.0 | 0.5 | 0.95 | 0.6 | 2000 | 8000 | 300 | 0.2 |
| `highsite` | 3000 | 0 | 0.0077 | 0 | 0.9 | 0.8 | 1200 | 8000 | 300 | 0.2 |
| `noozone` | 0 | 0 | 0.0077 | 0 | 0.9 | 0.8 | 1200 | 8000 | 0 | 0.2 |
| `aloft` | 0 | 1000 | 0.0077 | 0 | 0.9 | 0.8 | 1200 | 8000 | 300 | 0.2 |

`natural` is LF4's pinned Hillaire/Bruneton Earth table at its default haze (`1.45 ×` the table's
Mie column of 0.005328).

## Predeclared Sun elevations and directions

- Sun elevations: `natural`: 45, 10, 0, −3, −6, −9, −12. Every other atmosphere: 45, 0, −3, −6.
  Sun azimuth 0.
- View directions (elevation, azimuth relative to the Sun): elevation 90 (zenith), and elevations
  45, 15, 5, 1 at relative azimuths 0, 90, 180. `aloft` adds elevations −5 and −30 at azimuths 0
  and 180 (ground-intersecting rays through the atmosphere).
- Horizontal diffuse illuminance: an upward-facing horizontal receiver at the observer, sky only,
  excluding the direct solar beam.
- Direct normal illuminance at the observer.
- Known-length transmittance at the observer height: horizontal 1 km and 10 km, and a path of 5 km
  at 30° elevation; per wavelength at 400, 450, 500, 550, 600, 650, 700 nm.

## Reference precision

Monte Carlo estimates use at least four independent seeds; the reported value is the seed mean and
the uncertainty is the 95 % half-width from the seed spread. The deterministic parts (transmittance,
direct normal, single scattering) are converged by refinement to below 0.1 % relative.
