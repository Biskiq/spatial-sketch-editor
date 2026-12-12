# E1 independent numerical reference

Independent spectral radiative-transfer reference for the predeclared E1 cases. It was written
only from [MATCHED-INPUTS.md](./MATCHED-INPUTS.md): nothing under `apps/editor/src` (or any other
atmosphere code in the repository) was read, searched or imported. Plain Node ESM, no
dependencies.

## Files

| File | Content |
| --- | --- |
| `physics.mjs` | Medium (Rayleigh, normalized aerosol, ozone tent and cross-sections), phase functions and their samplers, robust ray–sphere geometry (ground `R_g`, top `R_top`), Gauss–Legendre column integrals between shell crossings, Wyman–Sloan–Shirley CMF, Planck 5772 K solar spectrum and its constant `k`. |
| `deterministic.mjs` | Converged transmittance, direct normal illuminance and single-scattering radiance (with planetary shadow and the directly lit Lambertian ground at the ray end). |
| `montecarlo.mjs` | Spectral Monte Carlo of all scattering orders, PRNG, seed statistics, `worker_threads` pool. |
| `run.mjs` | Runs every predeclared case and writes `results.json`. |
| `selftest.mjs` | Analytic, conservation and cross-estimator checks; writes `selftest.json`. |
| `bodies.mjs` | Focused partial-disc (Sun centre +0.2°, 0°, −0.2°) and simultaneous Sun −12° + Moon 25° references for the natural atmosphere; writes `bodies.json`. |

## Deterministic integrals

Every optical depth is `cR(λ)·I_R + cA(λ)·I_A + cO(λ)·I_O`, with wavelength-free column integrals
of the unit density profiles. Columns are integrated with 6-point Gauss–Legendre between the
breakpoints of the ray: crossings of shells every 1 km above the ground to 16 km, every 4 km of
sea-level altitude to 100 km, the ozone tent kinks (10, 25, 40 km), the closest approach and (for
single scattering) the planetary-shadow boundary. Each piece is subdivided 1, 2, 4, … times until
XYZ changes by less than 1e-4 (transmittance columns: 1e-7). Spectral integration is a 1 nm
trapezoid on 360–830 nm; `k` uses the same rule.

## Monte Carlo estimator

* One wavelength per path, `λ ~ U(360, 830)` stratified over the paths of a seed; contributions
  `683 · 470 nm · L(λ) · cmf(λ)`.
* Backward paths from the observer. Distances by exact inversion of the numerically integrated
  scattering optical depth (Newton inside a Gauss–Legendre piece); ozone and aerosol absorption are
  continuous attenuation of the path weight.
* Next-event estimation toward the Sun (transmittance to the top, zero when the Sun ray enters the
  ground sphere) at every ground vertex and once per path segment, at a point drawn from the
  free-flight distribution conditioned on the sunlit part of the segment ("segment NEE"). Classic
  NEE at the scattering vertex (`neeMode: 'vertex'`) is kept and cross-checked in `selftest.mjs`.
  Segment NEE is what makes twilight affordable: with vertex NEE a zenith path at Sun −6° almost
  never scatters in sunlit air.
* Continuation by exact Rayleigh / Henyey–Greenstein sampling (mixture by scattering coefficient)
  and by cosine sampling at the ground (weight ρ). Russian roulette from the fourth vertex.
* For the Sun below the horizon a defensive mixture draws the collision distance uniformly on the
  segment with probability 0.2 (weight `T σ_s / q`, bounded by 1.25). This helps paths reach the
  high, sunlit air.
* `mcSingle` = first-segment Sun contribution plus the directly lit terminal ground. It is the same
  quantity as `singleDeterministic`.
* Diffuse horizontal illuminance: cosine-weighted first direction, `E = π·L`. Sky only (the point
  Sun is never hit by a sampled direction), including ground-reflected light scattered back down.
* xoshiro128** seeded by cyrb128 of `e1ref/v1/<atm>/<sun>/<mode>/<elev>/<az>/b<k>`. Each seed is an
  equal-size batch of 25 000 paths. The reported values are the seed mean and the Student-t 95 %
  half-width with `seeds − 1` degrees of freedom. A pilot of 8 seeds is followed by adaptive extra
  seeds within the wall budget.

## Running

```
node selftest.mjs            # ~13 min on 6 workers (--quick: ~45 s); writes selftest.json
node run.mjs                 # full run -> results.json (≈ 80 min budget on 6 workers)
node run.mjs --quick         # smoke -> results.quick.json (~10 s)
node run.mjs --only=natural  # one atmosphere -> results.natural.json
node run.mjs --resummarize   # recompute meta.singleScatterAgreement of results.json
```

Options: `--budget-min=<minutes>`, `--workers=<n>`, `--out=<file>`.

## Results

`results.json` (stage `final`, spec `MATCHED-INPUTS.md` sha256 `ef54257e…`) holds 394 estimates
over six atmospheres. Every estimate meets its precision target (95 % half-width ≤ 2 % with the Sun
at or above the horizon, ≤ 5 % in twilight). Wall time 4 017 s on 6 workers (24 055 core-seconds).
`selftest.json`: 28/28 checks pass (analytic slabs, energy conservation, vertex vs segment NEE,
deterministic vs Monte Carlo single scattering). Monte Carlo single scattering agrees with the
deterministic integral at |z| < 2 in 93.5 % of 367 directions; the remainder are directions whose
half-width is far below 0.1 %.

The production comparison is `../compare.ts`; its output and the accuracy discussion are in
[`docs/qa/e1-spectral-atmosphere`](../../../../../../docs/qa/e1-spectral-atmosphere/README.md).
