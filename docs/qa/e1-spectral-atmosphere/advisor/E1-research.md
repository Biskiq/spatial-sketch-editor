# Directional multiple scattering for E1

**Build a nonlocal spherical transport solver that stores the directional source after scattering, with a separate, iterated Lambertian boundary.** A real spherical harmonic expansion through degree 12 is my recommended first prototype for the named recipes, but no tested representation qualifies the full editable range, and a change to multiple scattering alone cannot meet the literal specification.

Biskiq · Research note · 11 December 2026 · E1 revision `1cdce628d25d957d5199600646f6c4fd62a12d6f`

## 1. What the evidence changes

**The choice is consequential even when lux looks right.** With the haze recipe and 45° Sun, I found that making every atmospheric redistribution after the direct source isotropic changes diffuse horizontal illuminance by −1.1%. It changes the 15° sunward and opposite luminances by −21.0% and +22.9%. These are paired Monte Carlo differences with the same extinction, physical first source, nonlocal propagation and ground feedback. The opposing errors nearly cancel in the integral.

**The full-range claim has a counterexample independent of multiple scattering.** In the specified direct channel with AOD 2, α 3, 600 DU, aerosol height 8 km, site −400 m, observer on the ground and Sun +2°, the 12-band value is 0.919 µlx versus 1.684 µlx on a 1 nm basis (−45.5%). Both use the same accurate columns. This is physically tiny, consistent with the dossier's concern about fractional errors near zero. A literal 10% relative bound fails. Specify an absolute tolerance for negligible direct light or refine the spectrum. No directional closure changes Beer transmission.

**Do not drop deep twilight or AOD 2 on the present evidence.** Test both as qualification targets. Flag unqualified combinations explicitly. In particular, treat |g| near 0.95, thin dense boundary layers and high albedo as a separate validation problem. Keep Artistic on a declared stability contract until the owner chooses accuracy requirements. On the paired test, the high-AOD examples with g = 0.6 were easier angularly than some natural twilight views with a much smaller aerosol column.

**Evidence key.** [D] denotes dossier or committed results, [M] a new calculation in this investigation, [E] mathematics or a linked source, [P] a proposal or a cost estimate. All new runs used scratch files and Node v26.7.0. No project code, data policy or acceptance gate was changed. On the 20-observation screen the degree-12 angular model had a maximum diffuse difference of 0.75% and a median view Δu′v′ of 0.0020 against the committed reference. These estimates precede spatial discretization and delivery. The numerical appendix includes scripts, seed means, comparisons and reproduction instructions.

## 2. A controlled test of the diagnosis

[M] I used the qualification path tracer as an integration engine to estimate several alternative transport equations on the same paths. This isolates the angular operator before paying for a spatial solver. It shares reference code and is **not an independent validation** of that code. Section 4 addresses that separately.

A backward path scores the physical direct-source connection at every segment or ground vertex. Only the preceding atmospheric continuations in backward order change. They are the redistributions *after* direct illumination in forward order. Thus even the isotropic variant retains the physical phase for direct single scattering. Ground is Lambertian at its actual position throughout.

### Which species needs angular resolution?

[M] Change in **total** Y in percent relative to physical all-orders transport. D means diffuse horizontal, angles are view elevation / solar-relative azimuth. R keeps Rayleigh directional and isotropizes aerosol. A keeps aerosol directional and isotropizes Rayleigh. L12 keeps Rayleigh and replaces only the diffuse HG convolution by its degree-12 projection. The ± figures are paired, pointwise approximate 95% half-widths in percentage points. These rows use continuous wavelengths.

| Recipe and Sun | View | Both isotropic | R | A | L12 |
|---|---|---:|---:|---:|---:|
| Hazy 45° | D | −1.1 ± 0.5 | −1.1 | ≈0 | +0.02 ± 0.03 |
| Hazy 45° | 15°/0° | −21.0 ± 0.3 | −20.8 | −0.2 | ≈0 ± 0.02 |
| Hazy 45° | 15°/180° | +22.9 ± 1.2 | +23.2 | −0.6 | +0.03 ± 0.10 |
| Hazy −6° | 15°/0° | −36.6 ± 1.0 | −35.6 | −1.6 | +0.07 ± 0.07 |
| Dense 45° | D | −16.4 ± 1.0 | −16.4 | ≈0 | ≈0 ± 0.01 |
| Dense 0° | D | −32.3 ± 1.0 | −32.5 | +0.3 | −0.01 ± 0.02 |
| Dense −6° | D | −34.6 ± 3.4 | −34.7 | −0.2 | +0.04 ± 0.06 |
| Natural 45° | D | +0.5 ± 0.1 | +0.4 | ≈0 | ≈0 ± 0.03 |
| Natural −6° | 90°/0° | +8.3 ± 0.4 | +0.7 | +7.7 | −0.05 ± 0.04 |
| Natural −6° | 15°/180° | −12.7 ± 0.8 | +2.1 | −15.1 | −0.06 ± 0.06 |
| Natural −9° | 90°/0° | +24.2 ± 2.4 | +1.2 | +23.2 | −0.10 ± 0.31 |
| Natural −9° | 1°/180° | −12.0 ± 1.5 | +8.2 | −21.4 | +0.24 ± 0.24 |
| Natural −12° | 1°/180° | −14.9 ± 1.8 | +4.9 | −21.5 | +0.51 ± 0.26 |
| Aloft −6° | −5°/180° | −1.0 ± 0.8 | +7.0 | −8.3 | +0.34 ± 0.12 |

The aerosol term controls the day-haze split. In natural twilight the zenith and low antisolar errors have opposite signs even when there is no locality approximation. Rayleigh's quadrupole matters there. Retaining it alone can overshoot on the dark side, where even the small aerosol contribution matters. The two interventions interact through successive scattering, so do not sum their separate errors.

### How much is locality, and how much is ground?

[M, D] The next comparison uses 12 bands. Each numerical column is a percentage error in total Y. The shipped and scratch successive-order (SO) columns are against the dossier reference. The three path estimates are paired against their own physical 12-band control. Compare large effects across columns. Small differences include reference noise, grid and integration errors. For natural 45° the SO comparison used the dossier’s 256-direction baseline. The SO rows retain the dossier's approximate boundary and tail.

| Case | Shipped | Scratch SO | Nonlocal, isotropic, direct ground only | Nonlocal, isotropic, full ground | Directional L12, full ground |
|---|---:|---:|---:|---:|---:|
| Natural 45° · D | −1.4 | +6.5 | −1.5 | +0.4 | ≈0 |
| Hazy 45° · D | −6.6 | +1.5 | −6.7 | −1.5 | ≈0 |
| Hazy 45° · 15°/0° | −24.0 | −19.0 | −24.3 | −21.2 | +0.01 |
| Hazy 45° · 15°/180° | +9.0 | +31.0 | +8.8 | +23.5 | +0.03 |
| Hazy 0° · D | −19.9 | −11.3 | −17.0 | −12.3 | +0.01 |
| Dense 45° · D | −31.3 | −16.2 | −25.5 | −16.9 | ≈0 |
| Dense 0° · D | −63.1 | −33.0 | −40.1 | −33.3 | +0.01 |
| Dense −6° · D | −71.4 | −40.2 | −40.2 | −33.3 | −0.01 |

In the direct-ground-only column a path may end with a direct-source connection at the first ground hit. It cannot scatter again after leaving that ground in the backward walk. This reproduces the ground policy inside the local sky source for sky-only rays. The next column restores all ground paths at fixed isotropic redistribution. Their difference isolates that boundary effect. Shipped to the first path column changes locality **and** discretization. To isolate locality alone, use the same discretized operator in §8.

For dense −6° diffuse, nonlocal propagation with direct ground recovers roughly 31 percentage points compared with shipped, and full ground adds another 6.9 points. The remaining 33.3% deficit is present even with exact ground feedback and nonlocal paths when redistribution is isotropic. For hazy 45° diffuse, the shipped result already resembles the direct-ground nonlocal result. Ground feedback recovers about 5.2 points. Calling both cases a failure of locality alone would lead to the wrong fix. In natural daylight, the +6.5% scratch overshoot falls to +0.42% in the clean isotropic control. The boundary, tail and discretization remain confounded in that difference.

[M] Under physical phases, suppressing all ground returns except directly illuminated ground removes 18.6% of total light at dense 45°, view 1°/0°, and 11.3% at hazy 45°, 15°/180°. At aloft −6°, −5°/180°, paths touching ground carry about half the signal. That share measures sensitivity. The committed error there is −20.6%. For −5°/0° the committed error is −43.0%, and my 12-band nonlocal isotropic result is −31.4 ± 0.6% with full ground feedback. Use both views. Reusing a stale D table can hide the benefit of changing the air solver.

### How many orders and modes?

[M] Dense −6° diffuse loses **68.2%, 30.4% and 4.6%** if the physical series is stopped after 3, 6 and 12 interactions, counting ground as an interaction. Retaining full directionality for the first three interactions and isotropizing subsequent atmospheric bounces, while still transporting them, gives −14.9 ± 5.1%. That same hybrid gives −8.2 ± 0.8% at dense 45°, 1°/0°. A fixed order-3 switch is a risky optimization. In natural −12°, 1°/180°, the degree-4, 8, 12 and 16 angular changes were +8.2%, +1.8%, +0.51% and +0.19%. Angular and order convergence require separate controls.

### The 12-band screen against the committed continuous reference

[M] I also ran the alternative equations using production wavelengths, integrated XYZ weights and solar normalization. After removing duplicate seeds and excluding the four changed-g stress probes, the test includes **seven diffuse estimates and thirteen directions**. The numerical appendix identifies each. Errors below compare independent seed sets from the same path tracer. Colour is computed from the mean XYZ of each view.

| Diffuse redistribution | Worst absolute diffuse error | Median view Δu′v′ | Largest paired Y change vs 12-band physical | Largest absolute combined t vs stored Y |
|---|---:|---:|---:|---:|
| Physical, untruncated | 0.74% | 0.00216 | 0 | 2.15 |
| Isotropic | 33.77% | 0.00389 | 37.82% | 80.77 |
| L8 | 0.86% | 0.00152 | 2.00% | 2.98 |
| L12 | 0.75% | 0.00200 | 1.07% | 2.28 |
| L16 | 0.75% | 0.00212 | 0.39% | 2.19 |

L12 leaves useful headroom on the named cases at 91 coefficients versus 153 for L16. L8 is worth a cost trial. Its smaller median colour distance is insufficient evidence of superiority given the uncertainty and cancellation. The largest absolute L12 paired change is +1.07 ± 0.12 points in the −5° sunward ground view at aloft −6°. At natural −9° the L12 zenith Δu′v′ is 0.0141 and the 1° antisolar Y residual is +4.06% (2.28 combined SE). The paired angular changes there are only −0.10% and +0.18%. Recheck spectral integration and seed variance there first. These are estimates of a candidate's accuracy on selected observations, insufficient for a noise-floor pass.

The L12 experiment estimates the ideal projected angular operator with continuous space and paths. It omits angular quadrature aliasing, grid interpolation, finite iteration, precision, field reconstruction and time limits. Some paired biases are detectable even when smaller than the existing reference uncertainty. Do not infer zero error from a small percentage.

[M] At g = −0.95, otherwise hazy, 45° Sun and 45°/0° view, isotropy loses **96.1%** of total 12-band luminance. Two backscatters can point forward. At +0.95 the 40°/0° loss is 20.6%. High-degree signed reweighting at these extremes produced very large uncertainty, especially off axis. I reject those signed estimates for model selection. This variance is a property of the probe and does not measure deterministic solver error.

## 3. An independent audit of the production error budget

[M] I called the checkout's `integrateRay` in single-only mode without a diffuse ground table, with the same observer positions and directly lit terminal ground as `reference/results.json`. For all 367 views I divided the signed single difference by reference **total** Y to avoid exploding percentages on a vanishing single term. The table gives absolute error statistics in percent.

| Single-scatter evaluation | Median | 90th percentile | Maximum | Views above 0.3% |
|---|---:|---:|---:|---:|
| 12 bands, shipped step and column settings | 0.089 | 0.749 | 10.756 | 101 |
| 12 bands, minimum 16 steps per piece | 0.061 | 0.496 | 0.704 | 81 |
| Same, columns 1024 × 256 | 0.056 | 0.521 | 0.719 | 83 |
| Same refined march and columns, 1 nm strata | 0.002 | 0.011 | 0.115 | 0 |

**The blanket 0.3% assertion does not reproduce.** In natural −12°, 5°/0°, single Y is 0.18104 versus deterministic 0.20805 cd/m² (−12.98% of single). The committed total is 0.20531 versus 0.25104 cd/m². The single discrepancy alone accounts for about 59% of that total gap. A 16-step minimum yields 0.20928 cd/m² with the original columns. At 1°/0° the shipped single error has the opposite sign (+5.21% of total). The reference's internal single-scatter self-test and agreement of two production spectral bases do not test the same claim. Recompute MS shares as (production total − production single)/(reference total − deterministic single), propagating uncertainty when the denominator is small.

**The optical-step ceiling is conditional.** [M] For a horizontal ground ray, AOD 3, α 3, Hₐ 200 m, ω = 1, the first 50 m rise takes 25.22 km. The 512-step cap binds. Initial 412.5 nm step depth is about 1.75 in Natural and 14.0 at scattering ×8. An analytic exponential handles a constant source, but cannot bound its variation or detect a shadow crossing. Split the view at each body's *actual* cylindrical shadow entry and exit on the nightside, at closest approach and at shell kinks. Adapt to source/transmission change with a one-step versus two-half-step test using an absolute and relative budget. Use stable expm1 or a series, record cap hits and bound the extinguished remainder using a source bound. Pay this cost in the recipe or on flagged rays.

**Columns, sampling and clamps.** [M] Refining columns alone after refining steps had little effect on the maximum above. This does not clear very thin layers or every grazing ray. The maximum observed shipped f was 0.39106 natural, 0.61821 hazy, 0.86478 dense. None touched 0.999. [E] At fixed radius and wavelength f has no source dependence. It is the row sum of the atmospheric mean-return operator applied to a constant field. It omits boundary feedback. Including another scalar ground fraction still cannot represent illumination imported from a brighter region.

[P] Repeat at the surface limit, +0.01, +0.1 and +1 m with incoming and outgoing hemispheres separated. At the stress point above, a metre is about 0.036 optical depth vertically in blue, and 0.285 at ×8. The 1 m displacement also moves the geometric horizon by about 0.032°. Test the first and last rows separately. Log interpolation preserves positivity for positive samples and exactly fits log-affine variation. It biases mixed bright/dark corners toward the dark relative to linear interpolation. Never log signed moments. Compare off-grid reconstructed sources to direct evaluation near shadow, ground and forward lobes. The dossier's 256-direction plateau is local evidence for its scalar integral, not convergence of higher harmonics.

**The delivered field is another test.** [M] Committed field vs ray diffuse differs by at most 0.043% on these cases. In the 45° haze case, I sampled the single-only Y field at the source direction, with a 16-step minimum, the production row centres and bilinear sampler, and azimuth zero between columns. The 128 × 64 loss is 0.90% at g = 0.7 and 25.33% at g = 0.95. The latter reaches 59.69% at 48 × 24. This test excludes the disc, RGB gamut clamp and MS. Preserve phase-free single amplitudes through final sampling or add source-centred refinement for both bodies. Check the directional MS lobe separately. A split at zero elevation also misses the geometric limb aloft. At 1 km the limb is near −1.016°, leaving a strip of space-reaching rays below horizontal.

**Spectral scope.** [M] I screened 1,536 direct configurations using common high-accuracy columns and production 12 versus 1 nm weights. For reference values ≥0.1 lx, the largest sampled difference was 2.95% or less. The floor is illustrative. The screen varied AOD, α, ozone, site, aerosol height and Sun elevation, with Hᵣ fixed at 8 km. [E] Strong attenuation selects within-band wavelengths nonlinearly. Folding red tails into 687.5 nm cannot reproduce that selection. Qualify transport against a matched 12-band reference and separately test the complete product against continuous λ. Retain an absolute near-zero test for sky colour denominators as well. XYZ agreement cannot certify spectral radiance, so record per-band errors against monochromatic runs.

## 4. How far to trust the reference

### External spherical benchmark completed

[M, E] I used the table values in [Korkin et al., Tables 3(b) and 4(b)](https://ntrs.nasa.gov/api/citations/20205003719/downloads/20205003719%20Korkin%2C%20S%20article.pdf) as independent comparison points. The paper's multiple-scattering **mode includes single**. Compare to total, or subtract the matched single on both sides. For overhead illumination use π incident normal irradiance. An independent normalization check at nadir is single = 3(1 − exp(−2τ))/16. The [Adams and Kattawar test family](https://ntrs.nasa.gov/api/citations/19770026499/downloads/19770026499.pdf) uses a homogeneous conservative shell.

I adapted only the geometry constants and medium inputs in scratch. Ground 6371 km, top 6471 km, constant Rayleigh, no aerosols or ozone, black surface, observer at top looking inward, vertical Sun, no refraction or polarization. I called the reference tracePath with segment estimation and no uniform mixture. Each row uses 40 × 50,000 paths. VZA is measured from inward nadir. The 85° rays miss the surface.

| Vertical τ | VZA | Published MYSTIC total | New reference total ± 95% | Difference |
|---|---:|---:|---:|---:|
| 0.25 | 70° | 0.14869 | 0.148673 ± 0.000124 | −0.012% |
| 1 | 0° | 0.30752 | 0.307408 ± 0.000371 | −0.037% |
| 0.25 | 85° | 0.25168 | 0.251595 ± 0.000157 | −0.034% |
| 1 | 85° | 0.39747 | 0.397453 ± 0.000357 | −0.004% |

This checks curvature, repeated angular redistribution and normalization at these geometries. It leaves twilight, the exponential profiles, aerosol mixture, reflective coupling and spectral weights open. I compared four published scalars in this research only. No external table, code or coefficients entered the product or became a test dependency.

### Twilight and uncertainty

[E] For a lit interval [a,b], scattering optical depth τₛ gives probability exp(−τₛ(a)) − exp(−τₛ(b)). Choose a lit interval proportional to that mass, invert the conditional exponential, then multiply the score by the **sum** of the masses and apply absorption once. The examined reference does this. Its continuation mixture has both a continuous density and an atom at escape. The 1/(1−u) weight on the non-uniform escape branch is present. At u = 0.2 the bound 1.25 is for one such factor, not a bound on a path with roulette, phases and multiple collisions.

[M] The continuous-wavelength full control at natural −9° zenith was 2.72 combined standard errors above the committed value. I reran the unmodified reference using different seeds and vertex next-event estimation instead of segment estimation, and separately changed the mixture. The standard errors below use the actual Student multiplier of each run.

| Natural case | Method and uniform fraction | New Y ± 95% (cd/m²) | Stored Y | Combined residual |
|---|---|---:|---:|---:|
| −9° · 90°/0° | vertex, 0.35 | 0.02703 ± 0.00192 | 0.02707 | −0.05 |
| −6° · 15°/180° | vertex, 0.20 | 1.13599 ± 0.05430 | 1.16775 | −1.00 |
| −12° · 5°/0° | vertex, 0.35 | 0.25786 ± 0.00411 | 0.25104 | +1.86 |
| −9° · 90°/0° | segment, 0.40 | 0.02685 ± 0.00101 | 0.02707 | −0.36 |

These checks make a large common estimator bias less plausible. They leave rare-path variance and shared geometry errors possible. The low, antisolar −12° case particularly needs a separate solver. A 95% interval from an adaptive pilot can under-cover. Freeze fresh holdout batch counts, retain XYZ **covariance** and order/ground contributions, inspect the largest seed shares and stability on doubling. Validate the zero-single region with finite absolute tolerances. Use the deterministic single as a control variate by subtracting the sampled first score and adding the deterministic value in exactly the same spectral convention.

[P] Next compare a matched scalar, full-spherical MYSTIC or [Eradiate spherical-shell](https://gmd.copernicus.org/articles/19/4289/2026/#section8.1.3) run at 450, 550 and 650 nm, including dark-side ground observations and AOD 2. Supply E1's profiles as layers, refine layer thickness and match phase, Sun, albedo and normalization. Confirm the chosen build actually supports below-horizon illumination and the required sensor before using it. Use [Zawada et al.'s multi-model limb study](https://amt.copernicus.org/articles/14/3953/2021/) as an additional geometry check. Use scalar DISORT with the curvature removed for an independent daylight slab check. A spherical direct beam feeding plane-parallel diffuse transport cannot establish the twilight result. Polarized tables require a matching vector solver or a specifically scalar column.

## 5. The representation and boundary to implement

### Four variables, two spatial table axes

[E] Fix one wavelength and a unit source direction s. With radial n, outward look w, define μ = n·w, u = n·s and ν = w·s. Rotations and reflection in the solar meridian reduce both radiance and the general scattering source to **(r, u, μ, φ)** with φ in [0,π]. Equivalently use ν = μu + √((1−μ²)(1−u²)) cos φ. The admissible interval depends on μ and u. A rectangular ν grid wastes samples and can interpolate impossible directions. At the poles drop azimuth. A Sun-axis zonal series alone conflates rays with equal ν and different ground visibility. A local isotropic source has only two coordinates, even though integrating it can still produce an anisotropic radiance.

At distance t, rₜ² = r² + 2rμt + t², μₜ = (rμ+t)/rₜ, uₜ = (ru+tν)/rₜ and ν stays fixed. Use these to evaluate the **local** angular basis, including the change of meridian. A local harmonic coefficient cannot simply be pulled outside a segment integral. Use stable height differences near Earth and avoid subtracting nearly equal planet-scale FP32 radii at metre-scale offsets.

### Count each reflection once

[E, P] In the following recurrence the coefficients β include local densities and scaling, P is convolution by a phase normalized over the sphere, C integrates an atmospheric source to the next boundary with transmittance, and B transports a boundary radiance only on ground hits. H integrates the upward-looking hemisphere at ground with weight μ dΩ. Count each atmospheric event and each Lambertian reflection as one interaction. All quantities are per unit incident normal spectral irradiance.

```
q₁ = V T_s (β_R p_R(ν) + β_A p_HG(ν))
b₁ = ρ T_s max(u,0) / π                 at the ground, with visibility
I₁ = C q₁ + B b₁
qₙ₊₁ = (β_R P_R + β_A P_HG) Iₙ
bₙ₊₁ = ρ H Iₙ / π
Iₙ₊₁ = C qₙ₊₁ + B bₙ₊₁
Q = sum of qₙ from n = 2 onward
D = sum of H Iₙ from n = 1 onward
```

This convention agrees with the order accounting in [Bruneton's scattering-density source](https://ebruneton.github.io/precomputed_atmospheric_scattering/atmosphere/functions.glsl#L600). For the next scattering density the incident order n has a ground component from irradiance at order n−1. Use the solar angle at the actual hit. A surface radiance b has no remaining cosine factor on propagation. A spherical-albedo scalar cannot replace the spatially varying ground operator. In particular, 2G includes the lower hemisphere and lacks the incidence cosine. Its sign of error is not fixed for arbitrary sky distributions.

A sky ray uses C(q₁ + Q) plus the transmitted terminal ρ(T_s u⁺ + D)/π when applicable. A finite unobstructed segment uses only the truncated C and T. Clip at first ground and assign boundary ownership once. Check S₀₂ = S₀₁ + T₀₁ S₁₂ and T₀₂ = T₀₁ T₁₂ per band. If a cumulative radiance table is used, I(x,w) − T(x,y) I(y,w) works only for the same continuation and boundary convention. For short segments integrate Q directly to avoid cancellation. Spectral T times a coloured surface must be evaluated before XYZ projection for exact colour. RGB transmittance normalized to the solar spectrum is a separate approximation.

### Project the source, retain nonlocal streaming

[E] In an orthonormal real spherical harmonic basis tied to the local meridian, reflection removes sine terms. There are (L+1)(L+2)/2 cosine coefficients through degree L. The addition theorem diagonalizes each rotationally invariant phase convolution. For incident radiance moments aₗₘ the output moments are

```
qₗₘ = [β_R (1[l=0] + 0.1·1[l=2]) + β_A gˡ] aₗₘ .
```

Rayleigh follows from 4πp = 1 + ½P₂. Its **output** takes exactly four independent coefficients here, one monopole and three quadrupole terms. This holds for arbitrary incident light under the symmetry, including a narrow twilight source. Accurate incident moments still require resolving that source. HG has infinitely many moments. For g = 0 only its monopole survives. Keep q₁ and b₁ analytic. For higher orders, store the combined Q coefficients, or a mean plus scaled signed anisotropic terms. Scale by a positive per-cell magnitude with a true zero state, and interpolate linearly for the convergence baseline. Do not silently clip negative reconstructions. Record both negative energy and peak negativity and refine or switch representation.

[P] Use [Evans's SHDOM method](https://nit.coloradolinux.com/~evans/shdom.html) as the algorithmic precedent. Stream along actual spherical characteristics, transform arriving radiances to moments, apply the phase multipliers and iterate the boundary in the same sweep. SHDOM's published geometry and defaults do not establish E1 accuracy. Start with long characteristics as a check, separate angular quadrature from storage degree and split at the local ground tangent. Use reflected azimuth pairs, extra nodes at ±s, and refinement where the illuminated layer is visible. Check phase mass, first and second moments and convergence under shifted quadratures. For speed, test short characteristics with interpolation against the long-ray result, especially across the terminator. A sweep in (r,u) alone is insufficient unless it transports the changing directions too.

[P] Test L = 4, 8, 12, 16. Start with L12 for the six recipes. Use a 64 × 64 (r,u) baseline with a real surface node, optical-depth-aware radial knots and more u nodes around the height-dependent shadow curve u = −√(1−(R_g/r)²) and the indirect twilight region. A ground solar depression of 9° requires about 79 km for direct illumination overhead, and 12° requires about 142 km, beyond model top. Light there arrives laterally. An artificial boundary at −12° local Sun can lose returning light. Cover the full u range.

Accumulate orders until the **remaining effect on the requested observables** is small, verified by extra sweeps, not a global sum ratio. For a nonnegative discretized map K with a certified weighted norm q < 1, the residual bound is ‖residual‖/(1−q) in that norm. Verify it in consistent units, including the boundary. Signed truncation, interpolation or conservative rows may defeat this bound. Otherwise use independent order doubling, a transport residual and view/flux convergence checks, marking nonconvergence. Test accelerated source iteration with a residual safeguard in thick conservative cases. Preserve an unaccelerated control.

### What to do at large |g|

[E] In a homogeneous angular-only two-event test, HG convolved with itself is HG(g²), including for negative g. At exact alignment the fraction retained through degree L is Σ (2l+1)g^(2l) for l = 0…L, multiplied by (1−g²)²/(1+g²). This is a diagnostic of angular bandwidth, not a bound on a spherical sky.

| Absolute g | L4 | L8 | L12 | L16 | L64 |
|---|---:|---:|---:|---:|---:|
| 0.60 | 96.6% | 99.9% | >99.99% | >99.99% | >99.99% |
| 0.70 | 87.5% | 98.8% | 99.91% | 99.99% | >99.99% |
| 0.80 | 65.7% | 91.1% | 97.97% | 99.57% | >99.99% |
| 0.95 | 9.4% | 23.6% | 38.5% | 52.1% | 99.0% |

[P] The fallback is a positive, adaptively sampled **four-dimensional source**. Use cells in local zenith and relative azimuth, with subcells near the direct and reverse axes, limb and sharp illumination transitions. Integrate the physical phase over angular cells, conserving the monopole, and refine until phase moments and output agree. Resolve higher orders too. Compress to harmonics where angular checks pass, with a sampled residual patch where they fail. Test on held-out angles and rotate the source through cell boundaries. A full high-resolution tensor may only be practical as a lab control. If the fallback misses the budget, label those combinations unqualified. The compression error must be measured.

**Sun, Moon and further media.** Superposition is exact for the stated elastic, fixed linear medium. Query the same unit kernel at each body's own direction, multiply by its spectrum and sum. A photometric scalar is sufficient only for proportional spectral shapes. Keep the agreed disc policy separate. The committed comparison passes visible fraction 1 to directSpectral, so add a matched partial-disc test, including the case of a centre below the horizon with a visible limb. A centred, blocked ray times a fraction cannot model that crescent. For E2 expose incident diffuse **radiance or moments** and H, not just Q. Cloud phase and extinction differ from clear air. Re-convolve incident light with the new phase, attenuate the clear source through the combined segment and avoid adding the same clear-air paths twice. Local clouds break the global symmetry.

## 6. Choices and their actual cost drivers

[P] The numbers below are arithmetic estimates, with 12 wavelengths and 4,096 spatial cells unless specified. One scalar per cell per band costs 0.1875 MiB at FP32. Let N be angular quadrature directions, K sweeps, S mean steps per ray, C stored angular coefficients, M steps over one instant for one body. A ray count below is a vector of 12 bands. Each option can be prepared per recipe and stay camera independent. None of these new options was timed in a browser.

| Representation | Example storage | Preparation | Per instant and expected limits |
|---|---|---|---|
| Local isotropic | 0.188 MiB | Two ray integrals per cell and direction, one reusable by radius | One scalar field per band per step. Fast preview in qualified regimes. Misses transport across gradients and angular structure. The clamp is no convergence test. |
| Nonlocal isotropic with H | 0.188 MiB per field | K × 4096 × N rays plus boundary reduction | Same sampling cost. Correct if diffuse phases are isotropic at convergence. Measured failures in haze and twilight. A useful control. |
| Solar zonal, degree 12 | 2.44 MiB | Directional sweeps with 13 projections | 13 terms. Useful for a residual centred on a body. Cannot encode a zenith-versus-horizon difference at equal ν in the source. |
| Meridian cosine harmonics | L4 2.81, L8 8.44, L12 17.06, L16 28.69 MiB | K × 4096 × N rays. Direct harmonic synthesis in every march step scales as 12 × K × 4096 × N × S × C. Projection once per ray costs another 12 × K × 4096 × N × C | 12MC coefficient evaluations before acceleration. Best evidence for named cases. Signed ringing at high absolute g, large iteration counts near conservative conditions. |
| Four-dimensional source or accumulated radiance | 64 × 64 × 64 × 16 × 12 FP16 = 96 MiB. 32 × 64 × 32 × 16 × 12 FP16 = 24 MiB | Stream every angle and apply angular integral. Direct N-by-N scattering costs O(12 × K × 4096 × N²). Use transforms, azimuth Fourier blocks or sparse refinement | Source takes a 4-D interpolation per step. Accumulated radiance takes one endpoint lookup for sky and two per segment, subject to cancellation. Most general control. Thin layers, limb and ±g lobes need nonuniform resolution. |
| Directional 2–3, scalar tail | Early directional working set plus 0.188 MiB per scalar field | Two directional updates, then scalar sweeps. Must propagate ground at every order | Keep early summed directional terms. No instant saving unless compressed. Measured failure in dense twilight. Try reducing degree gradually with an error check. |
| δ-M or δ-M+ with correction | Same as selected low-degree solver plus correction table | Transform coefficients, solve diffuse field and restore resolved low orders consistently | Helps forward-peaked media. No general negative-g remedy. May bias aureole, shadow and near-field segments. Cost depends on angular correction. |
| Two-stream or multistream | Two scalars 0.375 MiB. 32 zenith nodes × 9 cosine modes 54 MiB FP32 | Column flux solves are cheap. Full spherical discrete ordinates need spatial sweeps and angular scattering like the 4-D case | Two fluxes do not identify radiance. Use for a preconditioner or E2 flux estimate. Full spherical ordinates with source integration are a viable high-fidelity solver. |
| Fitted correction | Example rank 8 spatial factors 1.50 MiB plus angular functions, spectra or network weights | Training set size times reference cost, then fit and validate. Even 3 levels on 10 inputs gives 59,049 recipes | Cheap if a fit predicts a source or moments, with explicit ground and out-of-domain handling. No evidence of uniform extrapolation, especially Artistic. A single observer sky fit cannot give general segments. |

For standard forward δ scaling with removed scattering mass f, use βₜ′ = βₜ − fβₛ, βₛ′ = (1−f)βₛ and phase moments (pₗ−f)/(1−f) on the affected component. Keep physical extinction for direct light and physical single scattering. Define the diffuse forcing consistently, for example by injecting the angular integral of physical I₁ and transforming only the diffuse-to-diffuse equation. If using a transformed total solution, remove the matching transformed low orders before restoring physical ones. Do not add the unmodified first order twice. A backward delta maps w to −w and couples two directions. It does not cancel local extinction like a forward delta.

**Literature that changes the decision.** [Hillaire, §6 and Fig. 12](https://sebh.github.io/publications/egsr2020.pdf) already documents degradation with larger g and colour drift in dense media. The comparison uses black terrain, and the below-horizon image is not a calibrated −12° test. [Bruneton's implementation](https://ebruneton.github.io/precomputed_atmospheric_scattering/atmosphere/functions.glsl) is useful specifically for ground accounting and light-path subtraction. [Evans's source iteration](https://nit.coloradolinux.com/~evans/shdom.html) explains why the smoother source is worth compressing. [Lin et al., δ-M+](https://pubmed.ncbi.nlm.nih.gov/33867576/) address forward phase truncation for radiances. None demonstrates the complete E1 accuracy and timing envelope. No measured solar spectrum, Mie tables or Prague coefficients are needed here. External fit parameters, new optical data, or a versioned offline training corpus require owner admission before use.

## 7. Browser implementation and budgets

**Preparation.** [P] N = 512 and K = 24 give 50.3 million vector rays, about 384 times the shipped Ψ ray count before additional arithmetic. At S = 32 this is 1.61 billion vector steps. L12 synthesis in the inner loop would require roughly 1.76 trillion coefficient-band products. The 512 directions and 24 sweeps are sizing examples, not convergence claims. Directly multiplying the JS timings by those factors would be unreliable. Use a small, accurate control to select the representation first.

Cache geometry independent of source and band where practical. In a local zenith quadrature the distances, densities, μₜ and attenuation depend on radius and zenith, while uₜ changes with source and azimuth. Reuse by **ring**. For example 64 radii × 32 zenith nodes × 32 steps × 12 × 4 bytes is 3 MiB for one optical factor. Do not materialize all paths for every solar angle. Use separable azimuth transforms or pre-synthesize directional samples once per sweep, then interpolate during streaming. Benchmark cost including that interpolation error. Use independently converged band blocks. Three L12 FP32 fields consume 51.2 MiB before geometry and scratch. Four-band blocks reduce those three to 17.1 MiB. Keep the final 17.1 MiB source in worker memory if only the realized sky and segment products need GPU residency.

**Instant.** [P] 8,192 sky + 4,096 aerial rays at an illustrative 32 steps gives 393,216 sample positions per body. A direct L12 read would require 429 million coefficient-band products and roughly 6.87 GB of logical FP32 reads for four spatial corners before cache reuse. This is an important cost risk. First test the worker source as a slow accuracy oracle. In parallel with recipe preparation, compile its sum into a lookup table of accumulated MS radiance, or a sampled source with a small high-frequency patch. Use the same uncompressed solver to validate this separate approximation. For the 24 MiB option, a sky lookup and two endpoints for 131,072 distance records cost at most 270,336 four-dimensional lookups per body before reusing starting endpoints. Short segments still need a stable local integral. Neither size nor timing is guaranteed by the estimate.

**Consumers.** Accumulate directional MS along every camera-independent aerial ray into the existing additive in-scatter channel, after applying the local direction. Preserve phase-free single terms. Increase or adapt the 16 azimuth views if they smear MS, and keep separate ground-hit branches across heights. Use the same recipe generation for sky, D, aerial, reflection and export. A fixed 1.6 m sky cannot be the exact sky at every camera height. If needed precompute height slices and interpolate at draw time. No atmospheric job on motion. A stale preview should be labelled and replaced atomically. Avoid blending different physical instants.

**Backend contract.** Start with a canonical CPU worker or WASM producer of identical, serialized tables and fixed rounding for WebGPU and WebGL2. All candidates in §6 can use this path. Precompute-only GPU variants suit independent cell/ray tasks, especially angular transforms, with one reduction per cell and a separate boundary pass. WebGL2 could use tiled fragment passes, but independent float reductions do not guarantee identical bytes. Enable the accelerated path only after cross-running it on the parity corpus. Use identical quantization, addressing, manual interpolation order where needed, and check both texture bytes and rendered pixels. Use FP32 or scaled tiles for dim values and signed moments. Include a full-moon-only and twilight underflow test. If parity is literal and fails, retain the common producer and debug the consumer. Key caches by geometry, optics, albedo, spectral basis, solver version, resolution, tolerance and quality level.

**Timing gate.** Record cold and warm p50/p95, peak temporary and retained bytes, worker and upload time, queue staleness, and release-to-visible latency with both bodies. Compare to the reported 80–100 ms drag and 350–500 ms settle. Those measurements already exceed a 60 Hz frame. As a proposed screen use ≤50 ms p95 drag and ≤500 ms p95 settle, also report 16.7 and 100 ms counts. A true one-frame requirement needs a separate 16.7 ms gate at 60 Hz. Test sustained scrub, cancellation, 100 camera moves with zero rebuilds, and a recipe edit during drag on the slowest target device. No browser timing result is claimed here.

## 8. Smallest next experiment and decision rule

**First reject a bad approximation cheaply.** The paired experiment already rules out a general isotropic closure. The next unknown is whether the *implemented* angular quadrature, storage and runtime preserve the promising angular result. Freeze the input and compare on identical observations.

| Recipe | Sun | Minimum observables |
|---|---|---|
| Natural | +45° | D and zenith, ground-bias control |
| Hazy | +45° | D, 15°/0°, 15°/180° and 45°/0° |
| Dense | −6° | D, zenith and 1°/0° |
| Natural | −9° | D, zenith and 1°/180° |
| Natural | −12° | 5°/0° and 1°/180° to split march and diffuse errors |
| Aloft 1 km | −6° | −5°/0°, −5°/180° and −30°/0° |

These 17 observations use three air recipes, with natural reused aloft. Keep dense 45° D and 1°/0° as the first two add-ons for a daylight order check. Before running the full predeclared sweep, do the following.

1. **Locality.** Set ρ = 0 for the first pair. With identical nodes, q₁, march and interpolation, form the isotropic transport matrix implicitly. Compare its true application Kx with diag(K1)x, using the same initial forcing. The latter sums to the local geometric series without the clamp when convergent. For direct-lit ground only, keep b₁ fixed and set later b to zero. This also works for ρ = 0.2. Verify that a constant input gives the same row sums. Compare to the shipped code and the dossier SO separately.
2. **Ground.** Hold nonlocal streaming fixed. Toggle direct-ground only, full H and the scratch 2G rule at ρ = 0.2. Rebuild the terminal ground consistently for each. Swap in stale D once to isolate that defect. Use black and optionally 0.8 grey to check sensitivity. A black-ground pair with otherwise unchanged physics is also available in the path data.
3. **Species and representation.** Toggle exact Rayleigh and HG independently after I₁. Repeat L4/8/12/16 with converged angular integration and full H. Compare to a positive angular control or the matched path probe. Increase quadrature independently, e.g. 32 × 16 then 64 × 32 mirrored polar/azimuth cells with local splits, changing node offsets. Refine spatial 32² → 64² → targeted 128², steps and orders one at a time. Vary the tail independently of the ground. Check signed sources before any clamping.
4. **Transport versus delivery.** For the same states capture exact rays, stored sky, realized aerial tables and final backend pixels separately. Compare T and S at 20 m, 1, 20 and 200 km or the first boundary, plus random splits. Use observer heights 0, 1.6, 1000 and 2000 m and elevations bracketing the local limb by 0.02°, with azimuths 0°, 90°, 180°. For independent MC segment S, truncate only the *initial* ray's score and first collision distance to the segment, without a boundary emission. Subsequent paths are unbounded up to physical boundaries. Use the actual surface term in a separate test. Rotate source azimuth by half a texel and a half-sector, compare angles 0°, 1°, 3°, 5°, 10° from both ±s where visible. Include exact ground irradiance and open-ground radiance.

**Qualification after screening.** Run all 394 stored observations (367 directions and 27 diffuse values) plus direct, monochromatic T, spectra and new segment cases. Include +90°, partial disc contacts, the two product lunar fluxes and simultaneous bodies. Verify flux linearity and no duplication. For stress, first change only g to 0 and ±0.95 at AOD 0.4, and set AOD 0 with 0 and 300 DU to isolate molecules. Then cross AOD 3 with Hₐ 0.2 and 8 km, ω 0, 0.95 and 1, g ±0.95, α −0.5 and 3. Sample the other axes by a pinned pairwise design over Hᵣ 6/8/10 km, D 0/300/600, site −0.4/0/8 km and ρ 0/0.2/0.8, plus held-out interior recipes. Run +45°, 0°, −6°, −12° first. Include high-albedo conservative cases. Artistic checks use (scatter,absorb) = (0,0), (0,8), (8,0), (8,8). Require nonnegative finite outputs, T in [0,1], passive energy consistency, linearity in flux and nonincreasing T as extinction increases. Sky radiance need not be monotone in scattering.

**Pass rule.** Keep direct and diffuse within 10% per case, with a predeclared absolute near-zero tolerance requiring owner agreement. Propagate reference uncertainty through the ratio and flag intervals crossing a limit. Compute median Δu′v′ on the frozen view set and report per-state median, p90 and worst directions too. Use batch bootstrap with joint XYZ and require a median ≤0.01. Report near-black exclusions, per-band errors, and directional Y even where no numerical Y gate exists. Do not let a global median conceal a reflection failure.

For twilight, recover SE = half95/t₀.₉₇₅,ₙ₋₁ rather than always dividing by 1.96 as in compare.ts. Use paired differences when paths are shared and combined variances when independent. Predefine the comparison family. For a deterministic candidate, simulate the null distribution of median |t|, maximum |t| and signed forward/antisolar contrasts by centred batch resampling, preserving dependencies. Apply simultaneous intervals or Holm-adjusted tests to the planned contrasts. Under independent Gaussian errors at large n, median |z| is about 0.674. One outlier among hundreds is expected. A persistent directional pattern is not. Require both compatibility with the noise model and enough precision to rule out a material bias. Demonstrate that discretization and spectral differences are smaller than the frozen reference uncertainty. No fixed discretization stays below a noise floor driven arbitrarily close to zero.

## 9. Reproducibility and unresolved questions

**How the paired test works.** Choose physical or isotropic angular continuation once per path with equal probability. At each prefix let F be the product of 4π times the local physical mixture density over previous atmospheric continuations. For target kernel h let A be the corresponding product with h. Multiply the ordinary direct score by 2A/(1+F). This is a balance weight relative to the common isotropic base. Free flight, absorption, roulette and ground sampling are unchanged. The joint proposal bounds the endpoint weights for the physical and isotropic models by 2. Other targets can have large signed weights. For the order-3 switch, keep physical factors for only the two continuations nearest the direct score, counting an intervening reflection as an interaction. The angular truncation uses Σ(2l+1)gˡPₗ for 4π times the diffuse HG kernel. Ground-hit tagging separates black and direct-only counterfactuals without changing extinction.

Each seed averages 25,000 paths. The continuous run stratifies λ uniformly. The matched-band run stratifies over the discrete CDF proportional to Eᵢ[Yᵢ + 0.2(Xᵢ+Zᵢ)] with exact inverse probability weighting and production integrated matching weights. The paired interval for ratio r = mean(A)/mean(F) uses the batch variability of (A−rF)/mean(F), here A and F denoting batch scores. These are exploratory delta-method intervals. The archive records all signed results including failures. Never treat the two runs of the same seed with extra ground diagnostics as independent.

**Unresolved.** No finite-grid browser implementation of the proposed solver was built or timed here. The independent external test is restricted to four conservative Rayleigh geometries. Extreme-g signed estimates are too noisy to select a degree. Atmospheric physics shared by both codes can still disagree with the real sky through polarization, refraction, spectral shape, aerosol phase or terrain. The owner must determine the dim-light tolerance and the public status of unqualified recipes. Until then, the defensible decision is to prototype the coupled directional source, retain the local solution as a clearly identified preview, and withhold an all-envelope accuracy claim.
