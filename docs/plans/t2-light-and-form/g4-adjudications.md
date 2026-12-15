# G4 · Research reconciliation and adjudications

**Status:** planning, for review with [`g4-programme.md`](./g4-programme.md). No production code is
started by this document.

**Inputs reconciled.**

| Input | Revision |
| --- | --- |
| Approved G4 specification | [`directional-optics.md`](./directional-optics.md#g4--caustic-flux-on-actual-receivers) |
| Original G4 brief and decision register | [`g4-caustics.md`](./g4-caustics.md), [`g4-advisor-packets.md`](./g4-advisor-packets.md) |
| Three advisor responses (transport, spectral, density estimation with continuation) | supplied verbatim with the commission |
| Merged G1/G2/G3 implementation | `f7d5ac5d16` on `main` (PR #584), merge `0e4778b68f` |
| V1/D1/D2/D3 contracts and code | [`transport.md`](./transport.md), `apps/editor/src/lib/render/{optics,diffuse,transport}` |
| Browser and worker limits | [`rendering.md`](./rendering.md), [`instrument.md`](./instrument.md) |

**Method.** Each advisor claim was checked against the accepted code and, where a number decides an
architecture, against a disposable experiment. The experiments are standalone Node scripts outside
the repository; their results are quoted below and are not production measurements. A claim is
**accepted** when code and experiment agree, **corrected** when the mathematics survives but a
constant or normalisation does not, **open** when it needs a repository fixture, and **rejected** when
it contradicts a contract.

---

## 1. Deposit before lobe selection

**Advisor claim.** Score incident power at every eligible first-diffuse opportunity. Do not deposit
only when the stochastic sampler selects the diffuse lobe, and do not deposit the selected lobe's
throughput.

**Code.** D1 publishes reflected diffuse exitance `B`; [`engine.ts`](../../../apps/editor/src/lib/render/diffuse/engine.ts)
returns `B/π` from `closure().radiance`. [`opaqueVertex`](../../../apps/editor/src/lib/render/transport/vertex.ts)
adds `β · B/π · κ(wo)` when a continuation meets a diffuse surface, and D1's reflectance `ρ` is the
admitted Lambert share. A photon deposit must therefore be **incident irradiance**, not reflected
power: `B` already contains `ρ`.

**Experiment** (analytic, reproduced in the harness). A Lambertian receiver with `ρ = 0.4` under
100 W incident power has 40 W reflected. A stored 40 W field multiplied again by `ρ` gives 16 W.

**Verdict: accepted; supersedes the approved specification's "first selected diffuse lobe".** The
sampling selection is a property of the estimator, not of the physical path. The specification's
intent (deposit after the specular prefix, before the camera-side response) is unchanged.

**Consequence of error.** Uncompensated selection attenuates the field by `α_D(H)`, a
material-and-sampler dependent factor, and no photon count removes it. Depositing `f_D c_o / (q p_D)`
instead estimates reflected power and double-applies the receiver response.

---

## 2. Mixed surfaces: score diffuse, continue specular

**Advisor claim.** At a mixed surface, score the incident power and continue only the physical
specular branch. Both are distinct histories, not two estimates of one path.

**Code.** `opaqueVertex` evaluates the split `diffuse`/`specular` and samples one lobe.
`evaluateSurfaceSplit` already separates them. Continuing the diffuse branch as part of the source
prefix would create `L S⁺ D D …`, which the retained solve owns; continuing specular creates
`L S⁺ S D …`, which is still the caustic class.

**Verdict: accepted, with the split stated explicitly.** At an eligible hit:

1. If the surface has a qualified diffuse component, add `Φ` to the incident field and **end that
   scored history**. The field is an illumination measurement, not a power budget.
2. Independently continue the specular lobe as a **separate history** with a specular-only proposal
   `q_S` and weight `f_S c_o / q_S` (preferred), or with the existing mixture conditioned on `S` and
   weight `f_S c_o / (q p_S)`. Deterministic evaluation of the mixture with weight `f_S c_o / q` is
   the third valid option.

The score does not set `seenDiffuse` on the continued history: that branch did not take the diffuse
lobe, so a later diffuse hit is its own first-diffuse opportunity. A surface with no diffuse
component records nothing. Using the selected-lobe weight without this split would attach a mixture
weight that includes the diffuse lobe, and would let a later deposit inherit the scored event.

**Consequence of error.** Continuing both branches duplicates diffuse energy in the caustic channel;
continuing neither loses caustics after the first mixed surface.

---

## 3. Directional receiver response

**Advisor claim.** Directionless irradiance is sufficient only for Lambertian receivers. Coupled
dielectric diffuse and Charlie sheen need incident direction or a justified sufficient statistic.

**Code.** [`surface.ts`](../../../apps/editor/src/lib/render/transport/surface.ts) already models the
coupled dielectric diffuse with a directional exit factor `κ(wo) = (1−E(wo))/(1−E_avg)` applied to
`B/π`. That is an approximation that assumes the incident field is hemispherically uniform. A focused
caustic is not.

**Verdict: accepted, with a scoped first release.** The caustic channel claims qualified Lambertian
receivers only until P6. `κ(wo)` is not applied to the caustic field, because applying a directional
exit factor to a directionless incident estimate is exactly the unsupported case the advisor
identifies. Unsupported receivers keep the existing D1/G3 response and carry a label.

**Consequence of error.** Applying scalar `κ` to a caustic produces a 4.8× error in the advisor's
normal-versus-grazing example. Claiming coverage of sheen or dielectric diffuse without directional
records overstates the product.

---

## 4. Path language and ownership

**Advisor claim.** The retained closure represents `L S⁺ D⁺ S* E`, not the whole excluded class
`L S⁺ D X* E`. A state-gated eye continuation recovers the remaining suffixes without duplication.
Terminal closure alone is a bounded mode with an explicit coverage claim.

**Code.** G3 excludes, at emitter hits and next-event segments, any path whose light-side history has
at least one designated specular event before the first diffuse event (`causticPrefix`, set from
`seenDiffuse` in `vertex.ts`). `path.ts` refuses next-event segments that meet a dielectric
(`refracted-path-required`). So the excluded class is exactly `L S⁺ D … E`; G4 must produce it.

**Experiment** (enumeration of every `S`/`D` sequence of length ≤ 7, 254 sequences). 120 are caustic
class; the terminal rule `L S⁺ D⁺ S* E` misses **64 of the 120** (it covers only sequences with no `D`
after an `S` following the first `D`). Example miss: `L S D S D E`, the mirror-mediated diffuse
transfer. The state rule's "no claim" count is structural rather than measured, because every caustic
sequence has an eye-first diffuse vertex; P1 must test an independent implementation of the rule.

**Verdict: accepted; corrected claim.** Adopt the state-gated continuation as the production target.
The terminal closure remains the fallback, but its coverage is `LS⁺Q⁺S*E` and must be labelled.

**Consequence of error.** Terminal-only mode is a systematic deficit on any scene with a specular
event between two diffuse surfaces, and no amount of photon count recovers it.

---

## 5. Spectral reconstruction and the luminance vector

**Advisor claim.** Accumulate the continuous signed dual `w(λ)`, never clamp per photon; project once
after accumulation; use a basis-consistent luminance vector `y_j = ∫ȳ b_j / ∫ȳ`, which satisfies
`yᵀw(λ) = ȳ(λ)/∫ȳ ≥ 0`.

**Code.** [`transport/spectrum.ts`](../../../apps/editor/src/lib/render/transport/spectrum.ts) builds
`w = A⁻¹(M·cmf)` from the pinned CIE 1931 2° fit and the smooth partition of unity, and projects a
dispersive path once with `1/LAMBDA_PDF`. `transport/context.ts` evaluates luminance with
`(0.2126, 0.7152, 0.0722)`.

**Experiment** (0.5 nm quadrature over 380–780 nm, pinned basis and matrix).

| Quantity | Measured |
| --- | --- |
| Biorthogonality `∫b_j w_k` | max error `1.1e-15` |
| `∫w_k dλ` | `(1.0000000, 1.0000000, 1.0000000)` |
| Y row of the inverse matrix | `(0.212673, 0.715152, 0.072175)` |
| Advisor vector | `(0.017065, 1.000480, −0.017544)` |
| Advisor identity against the **green** target | max residual `3.5e-18` |
| `y·w(λ)` vs `ȳ/∫ȳ` with the matrix Y row | max error `0.00125` over the domain |
| Minimum `y·w(λ)`, values below zero | `1.1e-8`, `0` of 401 samples |
| Monochromatic weights outside Rec.709 | `401/401` |

**Verdict: corrected.** The identity is right but the vector is not the photometric one: the
advisor's `y` is the dual of the green target (`e_G`), because `Aᵀe_G/∫t_G` is what the integral
produces. The photometric luminance of linear Rec.709 is the Y row of the inverse matrix, and the
pinned `(0.2126, 0.7152, 0.0722)` matches it to `7.3e-5`. Use that vector. With it, `y·w(λ)` is
non-negative, integrates to 1, and reproduces `ȳ/∫ȳ` to the fit's accuracy, so the advisor's strong
"zero luminance bias at every N" property survives the correction.

**Consequence of error.** The advisor's vector puts weight 1.0005 on green and 0.0171 on red. Used as
luminance it reports a green-only scene at full brightness and a red one at 1.7 %, and its negative
blue weight can make a valid luminance negative.

---

## 6. Gamut projection

**Advisor claim.** Project after accumulation, along constant luminance, and describe the result as
bounded approximation outside Rec.709. Never clamp per photon.

**Experiment** (monochromatic weights normalized by the CIE ȳ integral, so luminance is relative;
401 samples).

| Property | Result |
| --- | --- |
| Out-of-gamut monochromatic samples | `401/401` |
| In-gamut identity | exact |
| Luminance preserved by the projection | exact by construction; zero negative weights |
| Component bound `E_k ≤ Y/y_k` | max ratio `0.9984` |
| Per-wavelength clamp, integrated luminance | `2.36×` the projected integral |
| Mixed 490 nm + 610 nm pair | sum in gamut; post-projection exact; pre-projection differs (R `+48 %`, B `−20 %`); clamp sum `+20.2 %` luminance |

**Verdict: accepted.** Project `E_c` together with non-negative direct irradiance before the D1 solve,
never per deposit. The bracket after projection is a documented saturation, not an error to hide.
All colour figures are in G3's relative normalization (`∫w_k dλ = 1`); they are ratios, not
photometric units.

**Consequence of error.** Per-photon or per-pass clamping converts variance into bias and, in the
measured case, adds more than a stop of luminance. The exact mixed pair shows that projection must
follow summation.

---

## 7. Conservative reconstruction

**Advisor claim.** Pointwise normalisation by the clipped kernel area does not conserve flux. A
doubly stochastic operator does, and a deferred publish removes stale early-pass bias.

**Experiment** (uniform disk `R = 1`, half-plane receiver, 260² quadrature of
`W(p) = ∫ k(|x−p|)/Z(x) dA`).

| Photon position | Gather flux weight | Error |
| --- | --- | --- |
| On the clipped edge | `0.6932` | `−30.7 %` |
| At distance `R` inside | `1.1219` | `+12.2 %` |
| Deep interior (`4R`) | `1.00006` | `+0.006 %` |

A conservative finite-volume step `(A + L/4)x = Ax₀` on a 64-cell chain reproduces a constant field
with **zero** deviation and conserves flux to **zero** in double precision. The operator's exact
properties are algebraic: `L·1 = 0` and `1ᵀL = 0`.

**Verdict: accepted.** Adopt conservative cell accumulation with deferred reconstruction. Neumann
diffusion is the primary operator; Sinkhorn-balanced compact kernels remain the comparison. The
advisor's `+93 %` adaptive-bandwidth overshoot is a synthetic figure and was not reproduced here; it
is a P2 falsifier.

**Consequence of error.** With pointwise normalisation, a caustic near a chart edge loses 30 % of its
flux and gains a 12 % ridge at radius `R`; no sample count fixes either.

---

## 8. Progressive schedule and normalisation

**Advisor claim.** Correct PPM's radius/support recurrence; normalise by cumulative root emissions;
handle empty batches; split oversized batches; do not mix per-batch normalisations.

**Experiment** (schedule `Z(E) = Z₀(1+E/E_ref)^{−1/3}`, unit irradiance).

| Check | Result |
| --- | --- |
| Recovered irradiance | `2.000000` for `φ = 2` |
| Merged versus split batches | relative difference `0` |
| Empty batch first | estimate `2.000000`, no NaN |
| Internal chunk cap `0.05` | relative difference `0` |
| Fitted radius exponent `d log R / d log E` | `−0.16643` (target `−1/6 = −0.16667`) |

**Verdict: accepted.** Replace the `τ` rescaling recurrence with direct density accumulation
`D += ΔΦ/Z(E)` and divide by cumulative roots. The advisor's criticism of `R²`-scaling is correct for
clipped and non-square supports; the accepted brief already used support area, and this makes it
explicit.

**Consequence of error.** Dividing by deposits or by the final budget conditions on reaching a
receiver and removes transport losses; batch-mean normalisation overshoots by the batch count.

---

## 9. Variance accounting

**Advisor claim.** Use zero-hit-aware per-stratum variance: `(N S₂ − S₁²)/(N−1)` with `N` emitted,
not the hit count; use replicate covariance for luminance; do not treat split children as
independent.

**Experiment** (20 roots, hit probability 0.05, binary deposits, 20 000 trials).

| Estimator | Mean | Bias against true sum variance `0.95` |
| --- | --- | --- |
| Zero-hit formula | `0.94754` | `−0.26 %` (Monte Carlo noise) |
| Hit-only variance with `n_hits − 1` | `0` | `−100 %` (only 26 % of trials have two hits) |

**Verdict: accepted.** Adopt the zero-hit formula for independent strata, Welford covariance for
replicates, and the coupled-bundle covariance on summed bundle deposits. The formula estimates the
variance of the **sum** when deposits already carry `1/N_s`; state that convention at every call
site.

**Consequence of error.** Understated variance hides under-sampled receivers and blocks the
z-score distinction between noise and genuine out-of-gamut colour.

---

## 10. Source sampling and gain edits

**Advisor claim.** Retained photons keep their original sampling compensation; a gain-only edit
scales the retained source channel by `g'/g` and must not recompute the selection probability.

**Experiment** (two 100 W sources, frozen `P = 0.5`, first raised to 300 W). Correct retained
channels are `(300, 100)`; applying `P/P' = (0.5/0.75, 0.5/0.25)` gives `(200, 200)`. Total power is
unchanged, so an energy-only check passes.

**Verdict: accepted.** Adopt source-separated, gain-free channels. The original brief's gain
derivation is rejected.

**Consequence of error.** The image relights with the wrong source distribution while every total
matches.

---

## 11. Sampling, splitting and guiding

**Advisor claims.** Owen-scrambled Sobol' across all primary dimensions; defensive portal mixtures;
pilot-trained guiding with bounded weights; bounded rough-interface splitting.

**Status: open.** None of the synthetic variance ratios (for example `8×` from smooth reconstruction
or `9–13×` from spectral stratification) has been reproduced on Biskiq geometry, and the commission
correctly treats them as references. P8 owns equal-work comparisons; P7 owns spectral bundles. Two
claims are adopted as *requirements* rather than results: power-of-two batches with stable
dimension indexing, and bounded weight ratios with a defensive mixture.

**Rejected as stated.** "Source-only stratification survives rough transmission" is false for the
frosted pane; the advisor says so, and the programme does not spend a part on it.

---

## 12. Thin sheets, matched-index boundaries and emissive meshes

**Code.** A thin sheet's straight-through transmission preserves the previous vertex's MIS
provenance and does not set `causticPrefix`; its reflection is a delta and does. A matched-index
dielectric is a delta transmission in `dielectric.ts`.

**Adjudication.**

- Straight-through sheet transmission is a **connector**, not a specular event. D1 already transmits
  `T_sheet` in shadow and sky segments. G4 must not deposit for a path whose only "interface" is a
  sheet, or it duplicates D1's direct term.
- A matched-index solid boundary is a **dielectric event** for classification, because it is an
  admitted solid interface that D1's segment queries refuse. It does not bend light, and the
  resulting deposit is transmitted direct light. This is deliberate: it recovers light D1 cannot see
  and keeps one owner. The alternative (connector) would leave that light to no producer.
- Emissive meshes stay withheld. Decor at the end of a specular prefix is still the withheld class;
  a recovery contract needs its own normalisation and is a P1 spike, not a silent addition.

**Consequence of error.** Counting sheets as specular produces a caustic on every lit pane and
double-counts transmitted direct light.

---

## 13. Corrections to the advisors' own numbers

| Claim | Correction |
| --- | --- |
| Spectral luminance vector `y_j = ∫ȳb_j/∫ȳ` | It is the dual of the green target, not of photometric Y. Use the Rec.709 Y row; measured distance `0.5706`. |
| "The simple closure represents `LS⁺D⁺S*E`" | Correct, but presented as if it were the target class. Measured: it covers 56 of 120 caustic sequences of length ≤ 7; the rest need the gated suffix. |
| Variance `(NS₂−S₁²)/(N−1)` | Correct only when each deposit already carries `1/N`; state the convention or the estimator is off by `N²`. |
| `+93 %` adaptive gather overshoot | Not reproduced; retained as a synthetic falsifier for P2, not as evidence. |
| QMC and spectral variance factors | Synthetic; no Biskiq measurement. P7/P8 own them. |
| EEW versus D65 white | Already resolved by the pinned dual: `(1,1,1)` round-trips exactly (`∫w_k = 1`); no D65 correction is needed. |
| Neumann diffusion "matches a Gaussian kernel" | It matches its second moment per step; the shape is approximate. Documented, not claimed exact. |

---

## 14. What this reconciliation changes in the programme

1. The deposit is incident power, scored before lobe selection; the specification sentence changes.
2. Spectrum is accumulated signed and projected once; the luminance vector is the pinned Y row.
3. Reconstruction is conservative and deferred; pointwise clipped KDE is rejected for production.
4. Path ownership is state-gated; terminal closure is a labelled fallback.
5. Source channels are gain-free and recombined before projection.
6. Directional receivers are a separate capability, not a claim of the first release.
7. Adaptive diffuse patch refinement is inside the programme, not deferred to I2.

The programme, its parts and its acceptance evidence are in [`g4-programme.md`](./g4-programme.md).
