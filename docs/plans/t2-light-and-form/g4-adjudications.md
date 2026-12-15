# G4 · Research reconciliation and adjudications

**Status:** planning, for review with [`g4-programme.md`](./g4-programme.md). No production code is
started by this document. This revision corrects the contract inconsistencies named at the planning
acceptance gate.

**Inputs reconciled.**

| Input | Revision |
| --- | --- |
| Approved G4 specification | [`directional-optics.md`](./directional-optics.md#g4--caustic-flux-on-actual-receivers) |
| Original G4 brief and decision register | [`g4-caustics.md`](./g4-caustics.md), [`g4-advisor-packets.md`](./g4-advisor-packets.md) |
| Three advisor responses (transport, spectral, density estimation with continuation) | supplied verbatim with the commission |
| Merged G1/G2/G3 implementation | `f7d5ac5d16` on `main` (PR #584), merge `0e4778b68f` |
| V1/D1/D2/D3 contracts and code | [`transport.md`](./transport.md), `apps/editor/src/lib/render/{optics,diffuse,transport}` |
| Browser and worker limits | [`rendering.md`](./rendering.md), [`instrument.md`](./instrument.md) |

**Method.** Each advisor claim was checked against the accepted code and against reproducible
fixtures. The retained fixture is
[`fixtures/g4-contract-fixtures.mjs`](./fixtures/g4-contract-fixtures.mjs); run
`node docs/plans/t2-light-and-form/fixtures/g4-contract-fixtures.mjs` from the repository root. It
uses the pinned G3 spectral model and exact small-model algebra; it is planning evidence, not
production code. A claim is **accepted** when code and fixture agree, **corrected** when the
mathematics survives but a constant, normalisation or ownership statement does not, **open** when it
needs a repository implementation fixture, and **rejected** when it contradicts a contract.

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

**Fixture** (`depositAndInterface`, analytic). A Lambertian receiver with `ρ = 0.4` under 100 W
incident power has 40 W reflected. A stored 40 W field multiplied again by `ρ` gives 16 W. At an
air→glass boundary `1/η′² = 1/1.5² = 0.4444`; importance mode leaves the power factor at 1.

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

**Verdict: accepted, with the owner's U4 target.** P6 targets **Lambertian, coupled dielectric
diffuse and Charlie sheen**, and qualifies each independently. The caustic channel claims qualified
Lambertian receivers first; `κ(wo)` is not applied to the caustic field for a directionless incident
estimate. Each non-Lambertian model is added only after its own falsifiers pass; an unsupported model
keeps the existing D1/G3 response with a label and a recorded evidence-backed disposition. The
owner direction does not permit dropping dielectric diffuse or sheen from the programme without that
evidence.

**Consequence of error.** Applying scalar `κ` to a caustic produces a 4.8× error in the advisor's
normal-versus-grazing example. Claiming coverage of sheen or dielectric diffuse without directional
records overstates the product.

---

## 4. Path ownership, closure scoring and energy accounting

### 4.1 What G3 excludes and what its closure actually covers

**Code.** G3 excludes, at emitter hits and next-event segments, any path whose light-side history has
at least one designated specular event before the first diffuse event (`causticPrefix`, set from
`seenDiffuse` in `vertex.ts`). `path.ts` refuses next-event segments that meet a dielectric
(`refracted-path-required`). So the excluded class is exactly `L S⁺ D … E`; G4 must produce it.

The actual G3 tracer, however, does **not** implement a simple `L S⁺ D⁺ S* E` closure pattern:

- `tracePathSample` starts with `continuation = false`. Closure is evaluated only when
  `p.continuation && hasDiffuse` in `opaqueVertex`.
- A closure adds `β · B/π · κ(wo)` with the incoming camera throughput `β`, before multiplying by any
  BSDF at that vertex. It sets `diffuseClosed`, removes the diffuse lobe from `lobes()`, keeps any
  specular/coat/sheen lobe sampleable, and returns `false` when no remaining lobe exists.
- Therefore the first camera hit is **not** closed: a directly visible receiver is supplied by D1's
  display response bank (P4), not by G3's continuation closure.
- A continuation closure is reached after at least one camera-side event. If the camera's first hit
  is diffuse (continuation false), it samples the diffuse lobe, then may traverse specular
  vertices and reach a closure vertex; the light-to-eye suffix after that closure vertex is then
  `S* D E`. If the camera's first hit is specular, the suffix is `S⁺ E`. With a total closure field
  `H_total = H_ord + H_c`, the continuation closure covers sequences matching
  `L S⁺ D⁺ (S⁺ | S* D)` with a non-empty eye-side suffix.

**Fixture** (`closure`, every `S`/`D` sequence of length ≤ 7: 254 sequences; 120 are caustic class):

| Coverage rule | Covered | Misses | Note |
| --- | ---: | ---: | --- |
| Actual G3 continuation closure with total field (`L S⁺ D⁺ (S⁺ or S* D)`, non-empty suffix) | `70/120` | `50` | Includes `L S D S D E` (`SDSD`) |
| Direct-view primary receiver (single diffuse group `L S⁺ D`, no continuation closure) | `6/120` | — | P4 display response bank |
| Structural suffix patterns left for state-gated continuation | — | `44` | Examples: `SDSDS`, `SDSDD`, `SDSDDD`, `SDDSDD`, `SDSSDD` |
| Previous simplified pattern `L S⁺ D⁺ S* E` | `56/120` | `64` | Did not describe the actual G3 tracer |

The previous adjudication's example miss `L S D S D E` used the simplified pattern. The actual G3
continuation closure covers `L S D S D E`: the camera first hit is the eye-side diffuse `D2`, which
samples diffuse, then specular `S`, then closure at `D1` supplies `L S D1`. The previous “56 of 120
covered, 64 missed” claim is withdrawn and replaced by the measured table above.

**Verdict: accepted; corrected claim; U3 direction fixed.** The state-gated continuation remains the
**target capability** and the P5 investigation is not replaceable by terminal closure. Terminal
closure is a labelled fallback only. The state rule (walking eye to light) is:

1. At a qualified diffuse vertex while the caustic eligibility state `allowCausticClosure` is true,
   add `H_c` with the incoming throughput and set the state false after traversing that vertex.
2. Set it true again after a designated specular event.
3. Preserve it through connectors (straight-through sheet transmission, duplicate crossing).
4. Never score `H_ord` and never set the ordinary state from the caustic state.

Sequences such as `L S D S D S E`, `L S D S D D E` and `L S D S D S D E` require this continuation;
P5 must qualify them against the tagged reference. `L D S D E` stays ordinary and must not be
claimed by the caustic channel.

### 4.2 G3 implementation audit: throughput, NEE, emitters and ordinary termination

The audit was made against `f7d5ac5d16` (`transport/vertex.ts`, `surface.ts`, `path.ts`,
`context.ts`):

| Site | Actual G3 behaviour | P5 contract |
| --- | --- | --- |
| Closure throughput | Adds `β · closure · κ(wo)` (then `band.add`) with `β` from the camera side; it does **not** multiply by the closure vertex's BSDF | Add `H_c` with the same incoming `β`; closure already contains the receiver's diffuse response. When continuing through a diffuse vertex for a later closure, multiply `β` by that vertex's diffuse BSDF weight before moving on |
| Closure eligibility | Runs when `p.continuation && hasDiffuse`; starts false at the camera hit; after closure `diffuseClosed` removes the diffuse lobe | Keep separate ordinary and caustic eligibility. A combined `H_total` must not be scored at every gated closure vertex. The gated branch may sample the diffuse lobe for its own continuation only |
| NEE at opaque closure | Runs after closure with `lobes(shading, woL, diffuseClosed)`; `evaluateSurfaceSplit` then has zero diffuse. When `p.seenDiffuse` is true the specular NEE weight is zeroed. A next-event segment through a dielectric is refused and counted as caustic class | Do not re-enable diffuse NEE at a closure vertex; do not re-enable specular NEE after `seenDiffuse`; keep the dielectric NEE refusal and its count |
| Emitter, sky and rect hits | Rect, sky/Sun disc and decorative emissive mesh contributions are dropped when `p.causticPrefix` is true; emissive mesh hits are counted | Preserve `causticPrefix` across the gated continuation; do not add emitter/sky/rect/emissive contributions from a caustic-scored prefix |
| `seenDiffuse` / `causticPrefix` | Set by the sampled physical lobe; thin-sheet straight transmission preserves MIS provenance and leaves the flags; sheet reflection and admitted dielectric crossings set the specular state | Preserve both flags through connectors; the gated diffuse continuation must not reset them or turn an ordinary path into a caustic path |
| Ordinary termination | If closure scored and no specular/coat/sheen lobe remains, `opaqueVertex` returns false | With no caustic product, or with gated mode off, G3's termination is unchanged. With gated mode on, ordinary accounting must keep its own termination decision; only the caustic branch may continue diffusely. Never use the gated branch to rescue or terminate ordinary paths |
| Primary receiver view | First camera hit has `continuation = false`; G3 closure does not run there | P4's D1 direct-response display bank owns the directly visible caustic; P5 owns camera-side suffixes |

### 4.3 Separate closure scoring: no `B₀` in `H_c`

The earlier `H_c = B₀/π + (ρ E_c + B_c − b_c)/π` mixes the ordinary closure term with the caustic
term. If that combined value is scored at each diffuse vertex visited by the state-gated continuation,
`B₀` is scored again for every extra closure vertex; ordinary D1 energy is then counted repeatedly.
Define instead (with area restriction `P_patch`, not a gamut projection):

```text
H_ord(x, j) = B₀[j] / π                                      ordinary closure only
L_c(x)      = ρ_j E_c⁺(x)                                    baseline local reflected caustic exitance
b_c[j]      = P_patch(L_c)[j]                                patch restriction of L_c
A B_c       = b_c,   A = I − diag(ρ) F                        same frozen operator as B₀
H_c(x, j)   = (L_c(x) + B_c[j] − b_c[j]) / π                 caustic closure only, no B₀
H_total     = H_ord + H_c
```

`H_c` is the **caustic** outgoing diffuse radiance. Its patch mean is `B_c[j]/π`; the patch mean of
`H_total` is `(B₀[j] + B_c[j])/π`. For patch-constant `ρ` and baseline `L_c = ρ E_c⁺`, it reduces to
`H_c = (ρ E_c⁺ + B_c − b_c)/π = (B_c + ρ(E_c⁺ − P_patch E_c⁺))/π`. `B₀` is not part of `H_c` and is
never added by the caustic state-gated continuation. The ordinary term `H_ord` is scored by the
ordinary G3 closure rule exactly where G3 scores it today; at the first shared closure vertex the sum
of the separately scored `H_ord` and `H_c` is the total.

**Fixture** (`closureScoring`): with `B₀/π = 0.5` and a caustic term `0.1` at two gated closure
vertices, a combined formula scores `2 × 0.6 = 1.2`; split scoring gives `0.5 + 2 × 0.1 = 0.7` and
scores the ordinary component exactly once, not twice.

### 4.4 Incident deposit measurements versus exclusive reflected-power accounting

An incident deposit is a sensor measurement of arriving irradiance. It is **not** a partition of
launched power. A photon may be measured at receiver A and its specular branch may then be measured
at receiver B; summing both incident deposits exceeds the launched power. The brief's §6.4 identity
(`Φ_i = Σ receiver deposits + absorption + ...`) is therefore wrong when deposits are incident
measurements and the specular branch continues.

**Fixture** (`accounting`): 100 W arrives at A with `ρ = 0.4`, specular reflectance `0.5`, absorption
`0.1`. A's diffuse reflected power is 40 W; its specular branch carries 50 W to B; absorption at A is
10 W. At B (`ρ = 0.2`, absorption `0.8`) the incident measurement is 50 W, reflected diffuse power is
10 W and absorption is 40 W.

| Ledger | Sum | Meaning |
| --- | ---: | --- |
| Incident deposits A + B | `100 + 50 = 150 W` | Not a power partition; the same 50 W is measured at A (specular) and at B (incident) |
| Exclusive reflected-power ledger | `40 + 10 + 10 + 40 = 100 W` | A diffuse 40, A absorption 10, B diffuse 10, B absorption 40; equals emitted 100 W |

P3 must keep two ledgers: the **incident measurement ledger** for `E_c` and the **mutually exclusive
power ledger** for energy conservation (specular continuation, diffuse-reflected `ρ E_c`, absorption,
escape, opaque/emitter termination, uncertainty). Reflected diffuse power at receivers is computed
from `E_c` with `ρ` (and the spectral material response where qualified), not from the deposit sum.

---

## 5. Spectral reconstruction and photometric vectors

**Advisor claim.** Accumulate the continuous signed dual `w(λ)`, never clamp per photon; project once
after accumulation; use a basis-consistent luminance vector `y_j = ∫ȳ b_j / ∫ȳ`, which satisfies
`yᵀw(λ) = ȳ(λ)/∫ȳ ≥ 0`.

**Code.** [`transport/spectrum.ts`](../../../apps/editor/src/lib/render/transport/spectrum.ts) builds
`w = (M·cmf)·G⁻¹` from the pinned CIE 1931 2° fit and the smooth partition of unity, and projects a
dispersive path once with `1/LAMBDA_PDF`. `transport/context.ts` and `transport/surface.ts` evaluate
display/importance luminance with the pinned Rec.709 row `(0.2126, 0.7152, 0.0722)`.

**Correction of the previous adjudication.** The previous report rejected the advisor's vector using
the green component of the XYZ→RGB target `(M·cmf)_G`. That was not the advisor's formula. Integrating
the pinned CIE `ȳ(λ)` itself at 0.5 nm over 380–780 nm gives:

| Quantity | Measured |
| --- | --- |
| Biorthogonality `∫b_j w_k` | max error `1.1e-15` |
| `∫w_k dλ` | `(1.0000000, 1.0000000, 1.0000000)` |
| `∫ȳ dλ` | `106.919735` |
| Basis-consistent normalized photometric vector `y = ∫ȳ b / ∫ȳ` | `(0.279445447, 0.664464840, 0.056089712)` |
| Sum of `y` | `1.000000000` |
| `y·w(λ)` versus `ȳ(λ)/∫ȳ` | max residual `5.2e-18` (floating-point precision) |
| Green-target integral `∫(M·cmf)_G b / ∫(M·cmf)_G` | `(0.017064749, 1.000479500, −0.017544249)` |
| That vector against the **green** target | max residual `3.5e-18` |

The previous `(0.017065, 1.000480, −0.017544)` result is the dual of the **green RGB output target**,
not a photometric vector. It is not used for physical photometric accounting. The advisor's vector is
confirmed.

**Three distinct quantities, not interchangeable:**

1. **Physical photometric accounting (CIE 1931 ȳ).** For an RGB triple `E` that represents basis
   coefficients of a projected spectrum, `y·E` is physical luminous response up to the scale
   `∫ȳ dλ ≈ 106.92`: for a projected spectral radiance `L`, `y·E = (∫Lȳ dλ)/(∫ȳ dλ)`. Use `y` for
   physical photometric comparisons and energy/colour accounting.
2. **Existing Rec.709 display luminance.** Linear Rec.709 display uses the pinned row
   `Y₇₀₉ = (0.2126, 0.7152, 0.0722)`. The Y row of the inverse matrix is
   `(0.212672846, 0.715152167, 0.072174999)`, differing by at most `7.3e-5`. This row is the display
   and existing G3 importance discriminator. **Do not silently change incumbent G3 behaviour**:
   G3's `projection()`, `luminance()` and its display/importance decisions remain as accepted.
3. **Radiometric power.** Unweighted channel sum/integral; `∫w dλ = (1,1,1)` and the fourth
   radiometric channel in P7. Gamut projection does not preserve this sum.

**Verdict: corrected and withdrawn.** The advisor's formula is right; the previous rejection is
withdrawn. Use `y = (0.279445447, 0.664464840, 0.056089712)` for physical photometric accounting,
keep the Rec.709 row for display and incumbent G3 decisions, and keep radiometric power separate. The
three cannot be substituted for one another: in this partition-of-unity basis, `y` is not the Rec.709
Y row and preserving one under projection does not preserve the others (see §6).

---

## 6. Gamut projection and colour policy

**Advisor claim.** Project after accumulation, before the solve, and describe the result as bounded
approximation outside Rec.709. Never clamp per photon.

**Fixture** (`gamut`, 0.5 nm midpoint over 380–780 nm, 800 monochromatic samples; `mixedPair`).

| Property | Measured |
| --- | --- |
| Out-of-gamut monochromatic samples | `800/800` |
| In-gamut identity | exact (`0` error) |
| Projection preserves Rec.709 display luminance | exact by construction |
| Component bound `E_k ≤ Y/y_k` under Rec.709 projection | max ratio `0.999879` |
| Per-wavelength clamp, integrated Rec.709 luminance versus projected | `2.398×` |
| Per-wavelength clamp, integrated physical CIE Y versus projected | `2.282×` |
| Rec.709-luminance-preserving projection: change in physical CIE Y | max relative change `1.009` (mean `0.132`) |
| Physical-CIE-Y-preserving projection: change in Rec.709 display luminance | max relative change `0.646` (mean `0.118`) |
| Mixed 490 nm + 610 nm pair | in gamut; projection identity error `0` |
| Per-wavelength clamp before summation on that pair | Rec.709 luminance `+21.7 %`; physical CIE Y `+26.4 %` |

The two candidate constant-luminance projections are different operations:

- `Proj₇₀₉`: hold the pinned Rec.709 display luminance and zero the minimum channel; it preserves
  the existing display metric and changes physical CIE Y (in the measured monochromatic set, by up to
  `100.9 %`, mean `13.2 %`).
- `Proj_Y`: hold physical CIE Y with `y` and zero the minimum channel; it preserves physical
  photometric accounting and changes display luminance (up to `64.6 %`, mean `11.8 %`).

Neither projection preserves radiometric channel sum. The earlier `2.36×` and `+20.2 %` numbers used
a different normalization; the retained fixture's values above replace them.

**Verdict: accepted with a corrected colour-policy scope.** Accumulate signed, never clamp per photon,
and project once after summation. The production **baseline** uses `Proj₇₀₉` on the separate caustic
channel because it matches the existing display convention and keeps incumbent G3 unchanged, and
carries a bounded-saturation label. **U1** is not closed by that baseline: P7 must investigate and
qualify both bounded spectral projection (including which metric is held and where it is applied) and
spectral first-bounce material response, then use the measured evidence to choose their production
composition (see §15). A projection labelled “constant luminance” must state whether it holds Rec.709
display luminance or physical CIE Y.

**Consequence of error.** Per-photon or per-pass clamping converts variance into bias and, in the
measured pair, adds more than a fifth of a stop of luminance. Choosing the wrong constant-luminance
metric silently changes either the displayed colour or the physical photometric accounting.

---

## 7. Production estimator: deferred conservative reconstruction

**Advisor claim.** Pointwise normalisation by the clipped kernel area does not conserve flux. A
doubly stochastic operator does, and a deferred publish removes stale early-pass bias.

**Fixture** (`clippedKernel`, uniform disk `R = 1`, half-plane receiver, 260² quadrature of
`W(p) = ∫ k(|x−p|)/Z(x) dA`):

| Photon position | Gather flux weight | Error |
| --- | --- | --- |
| On the clipped edge | `0.6932` | `−30.7 %` |
| At distance `R` inside | `1.1219` | `+12.2 %` |
| Deep interior (`4R`) | `1.00006` | `+0.006 %` |

A conservative finite-volume step `(A + L/4)x = Ax₀` on a 64-cell chain (`reconstruction`) reproduces
a constant field with **zero** deviation and conserves flux to **zero** in double precision. The
operator's exact properties are algebraic: `L·1 = 0` and `1ᵀL = 0`.

**Production representation (one unambiguous choice).** Raw deposits accumulate **unsmoothed cell
flux** per source stratum and cell:

```text
F_i(C)    = Σ_{p ∈ C} Φ_i,p          [W]          no division by bandwidth Z
q_i(C)    = F_i(C) / A_C             [W/m²]       raw cell density, diagnostic
N_i       = cumulative roots of source stratum i
E_i(C)    = Recon_{Z(N_i)}(q_i)(C)  [W/m²]       deferred conservative publish
```

`Recon` is the selected conservative, non-negative, flux-preserving reconstruction (primary candidate:
implicit conservative Neumann diffusion on the 2:1 leaf graph with harmonic-mean edge conductances;
comparison: symmetric Sinkhorn-balanced compact kernel). The bandwidth/support `Z(N_i)` is evaluated
from the **current cumulative root count** at publish time and applied to retained raw cell flux; the
published field is recomputed from the retained raw flux, not accumulated in bandwidth-weighted form.
Deposits never divide by a historical `Z`. Empty batches leave raw flux unchanged. This yields batch
invariance for the same deposit set, removes stale early-bandwidth bias, and keeps one production
representation.

**Progressive KDE is a comparison, not production.** The advisor's progressive density recurrence
with per-batch bandwidths (`D += ΔΦ/Z(E_at_batch)`) remains a meaningful bounded comparison in P2/P4.
The retained fixture (`progressive`) now evaluates the actual historical-bandwidth recurrence on the
schedule `Z(E) = Z₀(1+E/E_ref)^{−1/3}` (`Z₀ = 0.09 m²`, `E_ref = 1000`, `N = 4000`), using the true
field's flux inside each kernel disk rather than cancelling `Z` algebraically. A uniform field
(`φ = 2`) stays exact (`2.000000`; merged/split/cap differences `0`). A localized Gaussian spot
(`σ = 0.02 m`, total flux `1`) exposes the stale-bandwidth bias: the historical-bandwidth peak is
`16.2677` against `18.9997` for reconstruction of all raw flux at the final bandwidth, a relative
bias of `−14.38 %`; merged versus split batches differ by `0.0763 %` and an internal chunk cap of
`0.05` changes the result by `2.53 %`. The radius slope is `−0.16643` (target `−1/6 ≈ −0.16667`).
It is recorded as a test/reference only; it is not mixed with the deferred conservative
representation and must not appear in the production accumulation path.

**Verdict: accepted; corrected representation.** Adopt conservative cell flux with deferred
reconstruction. Retire pointwise clipped KDE from production. Retain progressive KDE only as a
bounded comparison with its measured schedule results. The advisor's `+93 %` adaptive-bandwidth
overshoot was not reproduced; it remains a P2 falsifier.

**Consequence of error.** With pointwise normalisation, a caustic near a chart edge loses 30 % of its
flux and gains a 12 % ridge at radius `R`; no sample count fixes either. Mixing deferred
reconstruction with historical-bandwidth accumulation reintroduces stale-bandwidth bias and breaks
batch invariance.

---

## 8. Progressive schedule and normalisation (comparison result)

**Advisor claim.** Correct PPM's radius/support recurrence; normalise by cumulative root emissions;
handle empty batches; split oversized batches; do not mix per-batch normalisations.

**Fixture** (`progressive`, schedule `Z(E) = Z₀(1+E/E_ref)^{−1/3}`, `Z₀ = 0.09 m²`, `E_ref = 1000`,
`N = 4000`; comparison estimator only):

| Check | Result |
| --- | --- |
| Uniform field `φ = 2`: merged, split, empty-first and cap `0.05` estimates | `2.000000` each; relative differences `0` |
| Localized Gaussian spot (`σ = 0.02 m`, total flux `1`): historical-bandwidth peak | `16.2677` |
| Same spot: final-bandwidth raw-flux reference | `18.9997` |
| Historical-bandwidth bias against that reference | `−14.38 %` |
| Same spot: merged versus split batches | relative difference `0.0763 %` |
| Same spot: empty batch first | same estimate as merged, no NaN |
| Same spot: internal chunk cap `0.05` | estimate `15.8560`, relative difference `2.53 %` |
| Fitted radius exponent `d log R / d log E` | `−0.16643` (target `−1/6 = −0.16667`) |

**Verdict: accepted as comparison evidence; production representation unchanged.** The schedule's
cumulative-root normalization is sound for the uniform-field comparison KDE, but historical
bandwidths leave stale early-pass smoothing on a sharp feature and make the result depend on batch
and chunk boundaries. The production estimator (§7) therefore retains raw cell flux and reapplies
the current-cumulative-root schedule at publish; denominator conventions are fixed by §10. Dividing
by deposits or by the final budget conditions on reaching a receiver and removes transport losses;
batch-mean normalisation overshoots by the batch count.

---

## 9. Variance accounting

**Advisor claim.** Use zero-hit-aware per-stratum variance: `(N S₂ − S₁²)/(N−1)` with `N` emitted,
not the hit count; use replicate covariance for luminance; do not treat split children as
independent.

**Fixture** (`variance`, 20 roots, hit probability 0.05, binary deposits, 20 000 trials):

| Estimator | Mean | Bias against true sum variance `0.95` |
| --- | --- | --- |
| Zero-hit formula | `0.94754` | `−0.26 %` (Monte Carlo noise) |
| Hit-only variance with `n_hits − 1` | `0` | `−100 %` (only `26.4 %` of trials have two hits) |

**Verdict: accepted.** Adopt the zero-hit formula for independent strata, Welford covariance for
replicates, and the coupled-bundle covariance on summed bundle deposits. The formula estimates the
variance of the **sum** when deposits already carry `1/N_s`; state that convention at every call
site.

**Consequence of error.** Understated variance hides under-sampled receivers and blocks the
z-score distinction between noise and genuine out-of-gamut colour.

---

## 10. Photon normalisation, source strata and gain edits

**Advisor claim.** Retained photons keep their original sampling compensation; a gain-only edit
scales the retained source channel by `g'/g` and must not recompute the selection probability.

**There are two complete normalization conventions, and they must not be mixed:**

| Convention | Emission/proposal | Weight per root | Denominator | Channel estimate |
| --- | --- | --- | --- | --- |
| Global mixture | Root chooses source `i` with frozen probability `P_i` | Includes `1/P_i` (original source-selection PDF compensation) | Global cumulative root count `N` | `(1/N) Σ_{all roots in i} Φ_p` |
| Separate source strata (production) | Pre-allocated roots per source `i`, conditional proposal | Conditional sampling only; no `1/P_i` | Per-source cumulative root count `N_i` | `(1/N_i) Σ_{p in stratum i} Φ_p` |

**Do not combine them.** Mixing conditional weights with the global denominator scales every channel
by `N_i/N`; mixing mixture weights with the per-source denominator scales by `1/P_i`. Fixture
(`normalization`, two equal 100 W sources, `P = 0.5`, `N = 200`, `N₁ = N₂ = 100`):

| Convention | Channel 1 | Channel 2 | Total | Result |
| --- | ---: | ---: | ---: | --- |
| Global mixture (with `1/P`, global `N`) | 100 | 100 | 200 | correct |
| Separate strata (conditional, `N_i`) | 100 | 100 | 200 | correct |
| Invalid: conditional weight + global denominator | 50 | 50 | 100 | half |
| Invalid: mixture weight + stratum denominator | 200 | 200 | 400 | double |

**Production convention: separate source strata with conditional weights and per-source root
denominators `N_i`.** Each source's channel is an independently attributable stratum. A
gain-only edit does not change a source's conditional proposal; it changes the source's emitted
power. A global-mixture implementation would remain a complete alternative only with its original
`P_i` compensation and global denominator; it is not the production choice, because a source that
has never been positive has no retained roots, and changing the mixture mid-epoch would bias
retained strata. Record the convention in every estimator call.

**Gain-free channels and gain-basis metadata.** Every retained source channel carries:

```text
PhotonChannel {
  sourceKey, roots N_i, conditionalWeights: true,
  weightBasis: 'unit-gain' | 'gain-weighted', baseGain,
  rawFlux per cell
}
```

- **Genuinely unit-gain** means the raw flux was produced at gain 1 or exactly divided by a nonzero
  known `baseGain`; only such a channel may be used as the unit-gain kernel `K_i`.
- **Previously gain-weighted** means raw flux already includes a known `baseGain > 0`; it may be
  rescaled by `g'/baseGain` only while that metadata is kept. It must not be relabelled `unit-gain`
  without exact division, or a later gain edit applies the gain twice.
- **Gain edit `g → g'` (`g > 0`)**: scale the existing channel from its current gain by `g'/g` (or
  evaluate stored `K_i^{base}` with `s_i(g') = g'/baseGain_i`). Keep the original conditional
  proposal and root denominator; never recompute source-selection probabilities or conditional
  densities.
- **Zero-to-positive `0 → g'`**: distinguish two cases. If the source was never positive and has no
  retained channel (`0` has no inverse to scale), emit a new stratum for that source before
  publishing its contribution; the other strata stay unchanged. A zero channel with the new gain
  applied is still zero and is not a valid relight. If the source was previously positive and its
  channel is retained hidden after a positive-to-zero edit, re-enable that retained channel and
  apply its `baseGain`/unit-gain scale rule; no retrace is needed while geometry and proposal are
  unchanged.
- **Positive-to-zero**: the channel contributes zero; its retained roots, proposal and gain-basis
  metadata stay hidden so a later positive edit can re-enable it without retracing.

**Fixture** (`normalization`): two 100 W sources at `P = 0.5`; raising source 1 to 300 W gives
correct retained channels `(300, 100)`. Recomputing `P' = (0.75, 0.25)` and applying `P/P'` to the
correct channels gives `(200, 200)`: the total is right, the distribution is wrong. A unit-gain
kernel of 100 stored at gain 3 is 300; editing to gain 2 must give `300 × 2/3 = 200`; treating 300 as
unit-gain and applying gain 2 gives 600 (a 3× error). A never-positive source edited `0 → g'` has no
channel to scale and emits a new stratum; a previously positive hidden channel of `100` re-enabled
at gain `2` gives `200` without retracing. Applying `0 × ratio` returns zero in either case and is
not a valid relight.

**Verdict: accepted; corrected normalization contract.** Production uses source strata with
conditional root denominators and gain-free/unit-gain metadata. The brief's §5.6 normaliser derivation
is rejected. The previously quoted `(300, 100)` gain fixture stands; the mixed-convention and
gain-basis fixtures are added.

**Consequence of error.** Mixing conventions biases the field by `N_i/N` or `1/P_i`; recomputing `P`
relights with the wrong distribution; treating a gain-weighted channel as unit-gain double-applies
gain; a zero-to-positive edit loses a never-positive source or fails to re-enable a hidden channel.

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
| Spectral luminance vector `y_j = ∫ȳb_j/∫ȳ` | **Confirmed, not corrected.** It is `(0.279445447, 0.664464840, 0.056089712)`. The earlier adjudication's `(0.017065, 1.000480, −0.017544)` was the green-target dual and is withdrawn. Keep the Rec.709 row for existing display/importance decisions. |
| "The simple closure represents `LS⁺D⁺S*E`" | Correct only as a simplified pattern, not as the actual G3 tracer. Actual continuation closure covers `70/120` caustic sequences of length ≤ 7; 6 single-diffuse primary sequences are D1 display-bank cases; 44 structural suffix sequences need state-gated continuation. |
| Variance `(NS₂−S₁²)/(N−1)` | Correct only when each deposit already carries `1/N`; state the convention or the estimator is off by `N²`. |
| `+93 %` adaptive gather overshoot | Not reproduced; retained as a synthetic falsifier for P2, not as evidence. |
| QMC and spectral variance factors | Synthetic; no Biskiq measurement. P7/P8 own them. |
| EEW versus D65 white | Already resolved by the pinned dual: `(1,1,1)` round-trips exactly (`∫w_k = 1`); no D65 correction is needed. |
| Neumann diffusion "matches a Gaussian kernel" | It matches its second moment per step; the shape is approximate. Documented, not claimed exact. |
| Global PPM `D += ΔΦ/Z` | Valid as a comparison only; the fixture shows stale historical-bandwidth bias (`−14.38 %` at a sharp spot) and schedule dependence. Production uses deferred conservative reconstruction from raw cell flux. |

---

## 14. What this reconciliation changes in the programme

1. The deposit is incident power, scored before lobe selection; the specification sentence changes.
2. Spectrum is accumulated signed and projected once; physical CIE Y uses the basis-consistent
   normalized vector `(0.279445447, 0.664464840, 0.056089712)`, existing Rec.709 display/G3 behavior
   keeps `(0.2126, 0.7152, 0.0722)`, and radiometric power is a third accounting quantity.
3. `H_c` excludes `B₀`; ordinary and caustic closure scoring, accumulation and continuation
   eligibility are separate. Incident deposit measurements and exclusive reflected-power accounting
   are separate ledgers.
4. Path ownership is state-gated; actual G3 terminal continuation coverage is `70/120` (plus 6
   primary-direct cases), not `56/120`; terminal closure is a labelled fallback under U3.
5. Source channels are gain-free or gain-weighted with explicit metadata; production uses source
   strata with conditional weights and per-source denominators; zero-to-positive emits a new
   stratum when no retained channel exists and otherwise re-enables the retained hidden channel
   without retracing. The brief's recomputed normalizer is rejected.
6. Reconstruction is conservative and deferred from raw cell flux; progressive KDE is a comparison
   only. The production representation is unambiguous.
7. The caustic channel is an independently attributable baseline preserving ordinary D1 behavior;
   joint-field nonlinear projection and spectral first-bounce material response are U1
   investigations, not assumed to distribute across solved channels.
8. `B₀` byte-identity is scoped to unchanged ordinary operators and representations; P9 adaptive
   refinement has a physical-field error and ownership contract.
9. Directional receivers target Lambertian, coupled dielectric diffuse and Charlie sheen,
   independently qualified. Adaptive diffuse patch refinement stays in scope (P9).

The programme, its parts and its acceptance evidence are in [`g4-programme.md`](./g4-programme.md).

---

## 15. Separate caustic-channel ownership and joint-field gamut projection

**Question.** Can a nonlinear gamut projection be applied independently to ordinary and caustic
channels and still equal a joint projection of the total field? No. Projection is nonlinear; linear
diffuse exchange and nonlinear projection do not commute, and `Proj(a + b) ≠ Proj(a) + Proj(b)` in
general.

**Baseline (independently attributable).** Keep the ordinary D1 solve byte-identical under its
scope. Define the caustic channel with its own non-negative solve input:

```text
s_i(g_i)    = g_i / baseGain_i                  baseGain_i = 1 for unit-gain, > 0 for gain-weighted
E_c⁺        = Proj(Σ_i s_i(g_i) K_i^{base})     project once after source summation (baseline Proj₇₀₉)
L_c         = ρ_j E_c⁺                          local reflected caustic exitance
b_c         = P_patch(L_c)                      patch restriction
A B_c       = b_c                               retained operator; B₀ untouched
H_c(x, j)   = (L_c(x) + B_c[j] − b_c[j]) / π    caustic closure, no B₀
```

`K_i^{base}` is the stored raw kernel at `baseGain_i`; each channel uses exactly one scale rule.
Never multiply a gain-weighted channel by `g_i` as if it were unit-gain.

This baseline is independently attributable: `B_c` is zero when `E_c` is zero, and `B₀` does not
depend on the caustic solve. It is a defined approximation for out-of-gamut colour: it assumes the
projection applies to the caustic channel before ordinary and caustic light are summed. Label it.

**Joint-field reconstruction (U1 candidate).** Let `E_ord⁺(x)` be the projected ordinary incident
field used by ordinary D1 (`H₀` before caustic) and project the total incident field once:

```text
E_total⁺(x)      = Proj(H₀(x) + E_c(x))          total incident field projected jointly
B_total          = A⁻¹ diag(ρ) P_patch(E_total⁺)
E_c^{diff,+}(x)  = E_total⁺(x) − E_ord⁺(x)       signed difference of projected incident fields
L_c^{diff}(x)    = ρ_j E_c^{diff,+}(x)           signed local difference exitance
b_c^{diff}[j]    = P_patch(L_c^{diff})[j]
B_c^{diff}       = B_total − B₀ = A⁻¹ b_c^{diff}  signed caustic-attributable difference
H_c^{diff}(x, j) = (L_c^{diff}(x) + B_c^{diff}[j] − b_c^{diff}[j]) / π
H_total(x, j)    = H_ord(x, j) + H_c^{diff}(x, j) local total field; patch mean B_total/π
```

`H_c^{diff}` and `B_c^{diff}` can have negative channels where the joint projection redistributes
ordinary light (fixture below). They are not independent non-negative caustic channels; they must
be labelled as a difference/correction or published with the total field. `B₀` remains available as
the untouched ordinary baseline for attribution, but the displayed total is the joint result, not
`B₀ + B_c^{sep}`.

**Fixture** (`composition`, `twoPatch`, `projectionCommutation`):

| Case | Measured result |
| --- | --- |
| Single patch, `H₀ = (0.4, 0.4, 0.4)`, coloured receiver `ρ = (0.9, 0.2, 0.1)`, caustic mixed 450+650 nm `E_c = (0.0034837, −0.0012115, 0.0089509)` | `E_c` out of gamut; separate projection clamps to `(0.0014109, 0, 0.0030539)`; `H₀ + Proj(E_c)` differs from `Proj(H₀ + E_c)` by `0.005897` max channel; Rec.709 display Y equal (`0.400520`); physical CIE Y differs (`0.400566` versus `0.400671`) |
| Spectral first-bounce material response versus RGB first-bounce on the same caustic | Spectral first-bounce reflected exitance `(0.0012296, 0, 0.0005540)` versus RGB-first `(0.0023549, 0, 0.0007930)`; max channel difference `0.001125`; Rec.709 display Y `0.0003014` versus `0.0005579`; physical Y `0.0003747` versus `0.0007026` |
| Two-patch exchange, `F = [[0.4,0.3],[0.3,0.4]]`, `ρ = (0.8,0.5,0.2)`, caustic on patch 1 | Separate vs joint solve max channel difference `0.0027855`; `B_joint − B₀` has a negative green channel `−0.0007848`; display Y differs by `0.0001239` at patch 1 |
| Caustic-only, projection before vs after the linear solve | Before `[[0.0018961, 0, 0.0006667],[0.0006692, 0, 0.0000435]]`; after `[[0.0023120, 0, 0.0011584],[0.0011415, 0, 0.0001742]]`; max channel difference `0.0004917`; the unprojected solve has negative channels |

**Verdict: baseline separate channel accepted; joint reconstruction and spectral first-bounce are
U1 investigations.** Do not assume nonlinear projection distributes across solved channels. P7
qualifies (a) separate-channel bounded spectral projection (`Proj₇₀₉` and physical-Y `Proj_Y`), (b)
joint-field projection before the solve with labelled difference, and (c) spectral first-bounce
material response, including (c) combined with (a)/(b). The production composition is chosen from
measured colour, attribution, non-negativity, memory and cost at P7; the baseline remains independently
attributable and preserves ordinary D1 behavior throughout the investigation. Spectral first-bounce
material response and gamut projection are not mutually exclusive: the response can be evaluated
spectrally and then still require a bounded projection for out-of-gamut output. For the baseline,
spectral first-bounce reflected exitance is `L_c^{spec}(x) = Proj(∫ρ(λ) E_c(λ) w(λ) dλ)` (with
signed spectral accumulation before the single projection); the general `H_c` form uses
`b_c = P_patch(L_c^{local})` and `H_c = (L_c^{local} + B_c − b_c)/π` unchanged.

---

## 16. `B₀` byte-identity scope and P9 adaptive field ownership

**Scope of byte-identity.** `B₀` is byte-identical only when all of the following are unchanged:
ordinary geometry/alignment, reflectance, sources/sky/fog, seed/rays/max rays/offset, patch set and
D1 patch lattice, operator generation and sparse representation/order, solve options, and withheld
mask. Adding a caustic-only RHS column, solving `B_c`, rebuilding the caustic channel after a
gain-only edit, or publishing a new display bank does not change `B₀` bytes. A change to the
operator generation, patch partition, ordinary reflectance, display/representation layout or solve
options creates a new representation and is **outside** byte-identity. It must not be misreported as
a regression or silently equated to the old `B₀`.

**P9 adaptive patch subdivision contract.** P9 refines secondary diffuse propagation where a caustic
would otherwise be smeared across D1's 0.5 m patches. It must establish:

- **Ownership.** P9 extends D2's hierarchy/operator or clearly retires overlapping acceleration; no
  parallel solver authority. The fine-level operator and patch partition are P9's representation;
  D1's ordinary coarse `B₀` stays untouched at its own partition unless P9 explicitly publishes a
  new ordinary representation generation. Coarse radiance is never added as an extra bounce
  (`transport.md` guard).
- **Physical-field error, not byte identity.** When P9 changes the partition or operator, compare
  the fine-level field against a fine uniform reference: relative L1/L2 and peak error with Monte
  Carlo confidence intervals, near-field centroid/width, flux conservation, constant-field
  preservation, non-negativity, conditioning/convergence, and reciprocity where claimed. Reduce
  to the coarse D1 patches by area/reflectance restriction and preserve coarse aggregates and total
  flux (C10). Report errors separately from sampling variance.
- **Attribution.** Publish the fine-level correction together with its coarse owner; when P9's field
  is active, the caustic contribution is attributed to the fine partition and any coarse `B₀`
  contribution is labelled/deduplicated. A byte-identity test still runs for the **unchanged**
  partition and operator; it is not used to validate a changed P9 partition.

**Verdict: accepted; D5's `B₀` statement is scoped.** P4's test is ordinary-input/operator/partition
equality; P9's evidence is physical-field error, conservation and ownership.

---

## 17. Programme interfaces, thresholds, memory and retained fixtures

### 17.1 P2/P3 interface dependency

P2 and P3 can run largely in parallel, but the earlier dependency text contradicted itself: P2 said
“parallel with P3” while P3 said “Depends P1, P2 (sink interface)”. The resolution:

- P2 exports a small frozen **cell/sink interface contract at its first milestone**: cell key and
  chart/site mapping, covered area, 2:1 hierarchy hooks, conservative deposit sink, deferred-publish
  handoff, and `P_patch` restriction interface. This contract does not need P2's final reconstruction
  operator, P3's photon records or D1's live solve.
- P3 starts after P1 and the P2 interface milestone, not after P2's full implementation. P2 continues
  reconstruction/publication development and operator selection in parallel.
- P3 owns V1/G3 transport, emission strata, normalization and its deposit stream; P2 owns cell
  geometry, reconstruction and publication. Neither duplicates the other's mapping or normalization.
- P10 integrates P6 directional gather and P8 sampling outcomes after their qualification. P10's
  completion depends on P4, P5, P6, P7, P8 and P9 (or a recorded qualified disposition/rejection for
  a P6/P8 capability); it is not complete on P4/P5/P7/P9 alone.

### 17.2 Energy, uncertainty and bias thresholds

Deterministic bias and Monte Carlo confidence must be reported separately:

| Quantity | Deterministic/fixture criterion | Production statistical criterion |
| --- | --- | --- |
| Algebraic conservation/constant field | `≤ 1e-9` relative in double-precision fixtures (measured zero for the 64-cell Neumann fixture) | Report flux residual against the declared support and include it in the systematic bias budget; accept only if the bias bound meets the stated target |
| Incident/reflected energy ledger | Exact ledger partition against analytic fixture (`40+10+10+40 = 100 W`) | Z-score / confidence interval over independent replicates; no fixed single-run percentage threshold |
| Spot peak/FWHM/shape | Finite-radius kernel bias measured against a finer-bandwidth or analytic reference, with convergence trend; report bias separately; spot peak `≤ 5 %` and FWHM/shape `≤ 8 %` target only with systematic bound stated | Use independent replicates `R ≥ 8`; image comparison accepted only within combined confidence interval and with systematic error bound stated |
| Broad receiver noise | — | Relative standard error `≤ 3 %` display field, `≤ 1 %` patches, from measured variance at production counts |
| Neutral luminance | Exact neutral round trip in algebraic fixture | Report mean and CI; `< 0.5 %` is a qualification target, not a substitute for CI |
| Negative values | Zero in all deterministic and published results | — |
| Memory | Category ceilings in §12 of the programme | Measured ledger, coexistence peak, no silent eviction |

“Passed” means the deterministic bias bound and the statistical confidence interval both meet the
criterion; a bias identified by refinement is never explained away as sampling noise. Conversely, a
single-run difference within noise is not a bias claim.

### 17.3 Complete memory accounting

All G4 incremental worker memory is charged, with explicit ceilings that sum to the existing 128 MiB
increment:

| Category | Unit / ceiling | Default / notes |
| --- | ---: | --- |
| Raw photon deposits | `20 B/root` planning bound; `4 Mi` roots (`2²²`) = `80 MiB` | Default `1 Mi` roots (`2²⁰`) = `20 MiB`; compact encoding fixed in P2/P3; if a record exceeds 20 B/root, lower the root cap so this category stays `≤ 80 MiB` |
| Field cell pool | `≤ 8 MiB` | Base `CausticCell` 32 B/leaf (key/index 4, level/flags 2, area 4, flux 12, roots 4, bandwidth 2, hierarchy link 4); optional spectral payload 16+4 B/leaf and hierarchy metadata inside this pool cap |
| Per-source channel tables | `≤ 4 MiB` | 3(+1) floats per patch/cell per retained source; channel merge labelled at cap |
| Directional record slice (P6) | `24 B/record`, `≤ 8 MiB` | Packed: position 3×FP32 12 B, octahedral direction 2×16-bit 4 B, FP16 power 2 B, uint16 source 2 B, uint32 surface-key/side 4 B; bounded slice |
| Scratch/staging batch | `≤ 8 MiB` | Temporary deposit batch and working arrays |
| Reconstruction graph/hierarchy/factors | `≤ 8 MiB` | Neumann/Sinkhorn operator and retained factor cache |
| Published result/display bank/transfer | `≤ 4 MiB` | Immutable result plus pending transfer buffers |
| Prior-epoch coexistence reserve | `≤ 8 MiB` | Old non-display data released after withhold before new raw allocation |
| **Total** | **`128 MiB`** | Admission rule: live categories + reserve `≤ 128 MiB`; measure at P10 |

Any category at its ceiling stops allocation and labels the product (`caustic-photon-cap`,
`caustic-channel-merge`, `caustic-directional-cap`, etc.); it never evicts old data silently. The
targets become measured values at the checkpoints.

### 17.4 Retained fixtures

[`fixtures/g4-contract-fixtures.mjs`](./fixtures/g4-contract-fixtures.mjs) is the retained,
reproducible planning fixture for decisions that govern production architecture: spectral vectors
and gamut projections, separate versus joint composition, spectral first-bounce response, two-patch
projection/solve non-commutation, normalization conventions and gain-basis edits, terminal closure
coverage, closure double-score, incident/reflected ledgers, conservative diffusion, clipped gather,
historical-bandwidth progressive comparison and bias, variance, memory ceiling sum and
interface/precondition notes. P1 promotes
the relevant assertions into repository witnesses; the fixture itself remains planning evidence.
