# G4 · Technical advisor packets

**Status:** retained as the packet record. Packet 1's normalized basis-consistent CIE Y vector is
confirmed in [`g4-adjudications.md`](./g4-adjudications.md#5-spectral-reconstruction-and-photometric-vectors)
as `(0.279445447, 0.664464840, 0.056089712)`; existing Rec.709 display/G3 luminance keeps
`(0.2126, 0.7152, 0.0722)` and radiometric power is separate. Its product policy remains U1 in
[`g4-programme.md`](./g4-programme.md#8-remaining-material-uncertainties): qualify both bounded
spectral projection and spectral first-bounce material response, including joint-field composition.
Packet 2's budget question is resolved architecturally by the adaptive receiver field and the
allocation part; the measured comparison remains open as U5.

Two self-contained packets for decisions that could not be settled by derivation, measurement or an
existing contract. Each packet gives the system, the notation, the estimator as specified, the
question, the candidate answers with equations, the counterexamples and the acceptance criteria.

Neither packet needs access to the codebase. All numbers quoted are from disposable experiments
recorded in [`g4-caustics.md`](./g4-caustics.md#11-disposable-experiments-measured-not-retained).

---

## Packet 1 — Spectral caustic irradiance in a three-primary pipeline

### 1.1 Context

A renderer estimates **caustic irradiance** on diffuse surfaces by forward photon transport. Each
photon carries a power `φ` and, when the scene contains a dispersive dielectric, a wavelength `λ`,
because a prism or a dispersive lens sends different wavelengths to different places.

The irradiance estimate on a receiver is a surface density:

```text
E(x) = Σ_{p ∈ kernel(x)} φ_p / A_support          [W/m²]
```

`φ_p` is the photon's power, already normalised by the total emission count, and `A_support` is the
clipped kernel area. This estimate is unbiased and non-negative **as a spectral quantity**.

The renderer's downstream pipeline is three-channel. Two consumers read `E`:

1. **A diffuse light-transport solve.** It solves `(I − diag(ρ)F) B = diag(ρ) H₀` where `ρ` is an RGB
   reflectance, `B` an RGB exitance and `H₀` an RGB incident irradiance. Light is added, reflected
   and re-added. A negative channel in `H₀` propagates and can make `B` negative, which the solver
   refuses as an invalid result. A negative incident irradiance is also physically meaningless.
2. **A display.** The receiver's reflected radiance `ρ·E/π` is composited with the rest of the World
   before a display transform. A negative channel here is a rendering error.

The working colour space is linear Rec.709 with a D65 white point. The observer is CIE 1931 2°
(any standard implementation; the renderer uses the Wyman–Sloan–Shirley multi-lobe fit). The
conversion from XYZ is

```text
R     3.2404542  -1.5371385  -0.4985314     X
G  = -0.969266    1.8760108   0.041556   ·  Y
B     0.0556434  -0.2040259   1.0572252     Z
```

The source itself is described in RGB. A spectral product must therefore satisfy the **flat-white
identity**: a source with RGB power `(1, 1, 1)` must reconstruct to `(1, 1, 1)` in every receiver's
estimate, exactly in expectation, not approximately.

### 1.2 The current estimator, and the measured problem

The renderer has a partition-of-unity basis for converting an RGB quantity into a spectrum:

```text
b_R(λ) = smoothstep(570, 600, λ)
b_B(λ) = 1 − smoothstep(480, 510, λ)
b_G(λ) = 1 − b_R(λ) − b_B(λ)
```

so an RGB value `a` becomes the spectrum `a_R b_R + a_G b_G + a_B b_B`, and every channel stays
bounded when `a` does. The matching **dual weights** `w(λ)` are defined by
`∫ b_j(λ) w_k(λ) dλ = δ_jk`; with `t(λ)` the sRGB image of the CMFs,

```text
w_c(λ) = Σ_k t_k(λ) · (G⁻¹)_{kc},     G_jk = ∫ b_j(λ) t_k(λ) dλ.
```

A spectral photon is projected by

```text
E_RGB = (1/A) Σ_p φ_p w(λ_p).
```

This is unbiased and reproduces the flat-white identity exactly (`∫ w dλ = (1, 1, 1)` to 4 decimals).
The **measured dual weights are small and change sign**:

| λ | `w_R` | `w_G` | `w_B` |
| ---: | ---: | ---: | ---: |
| 420 nm | 0.001 | −0.001 | 0.007 |
| 450 nm | 0.001 | −0.002 | 0.018 |
| 480 nm | −0.002 | 0.002 | 0.008 |
| 520 nm | −0.006 | 0.013 | 0.000 |
| 550 nm | −0.000 | 0.014 | −0.001 |
| 610 nm | 0.018 | −0.001 | 0.000 |

The negativity is **not** an artefact of this basis. The physical sRGB coordinates of one watt of
monochromatic light are outside the gamut for most of the spectrum:

| λ | sRGB of 1 W (per nm of band) |
| ---: | --- |
| 450 nm | (0.175, −0.197, 1.896) |
| 550 nm | (−0.126, 1.445, −0.169) |
| 650 nm | (0.753, −0.069, −0.007) |

And any narrow spectral bin has negative entries when expressed in Rec.709. Measured for flat bins:

```text
380–500 nm  → (−4.30,   0.48,  107.77)
500–600 nm  → ( 29.10, 105.59,  −9.17)
600–780 nm  → (103.56,  −4.53,  −1.54)
```

So a **narrow-band caustic cannot be represented by a non-negative RGB triple without changing its
colour**. That is a property of three primaries, not of the estimator.

Two distinct problems follow, and they must be answered separately:

- **P1: sampling.** With few photons per cell, the per-cell estimate `Σ φ w(λ)/A` is noisy in
  *chromaticity*, and a cell that receives a handful of blue photons gets a slightly negative green
  even when the true spectrum is in gamut. What is the minimum-variance estimator of the RGB
  irradiance, given a fixed photon budget and a wavelength sampled per photon?
- **P2: projection.** When the true spectral irradiance lies outside Rec.709, what RGB value should
  (a) the diffuse solve and (b) the display receive, such that the solve stays non-negative and
  energy-consistent, the display keeps the prism's chromatic order, and the receiver's total power
  is preserved?

### 1.3 Constraints

1. Unbiased or explicitly bounded. No per-photon clamping: clamping `w` per photon biases any mixed
   spectrum, and the bias depends on the spectrum, not on the sample count.
2. Non-negative for the solve. Zero or positive incident irradiance per channel, in every cell, at
   every published pass, including the first pass with one batch.
3. Flat-white identity: RGB `(1,1,1)` in, `(1,1,1)` out, in expectation.
4. Chromatic order: a prism must show blue on the blue side and red on the red side; a dispersive
   lens's focal shift with wavelength must survive.
5. Total power: `Σ E_c·A_c` must equal the deposited spectral power within the Monte Carlo interval,
   before any gamut projection; the projection's discarded or redistributed energy must be stated.
6. Cost: the gather runs per receiver cell and per display texel. A per-photon 3-channel projection
   is acceptable; a per-photon spectral fit is not.
7. Determinism: the same photon ordinal must give the same wavelength in any run, chunking or
   resumed batch.

### 1.4 Candidate schemes

**A. Per-photon dual weights (current).** `E = Σ φ w(λ)/A`, one 3-vector per photon. Unbiased,
exact white, cheapest. Fails constraint 2 at low counts and for out-of-gamut spectra.

**B. Non-negative bins plus one fixed matrix.** Partition 380–780 nm into `K` bins. Each deposit adds
its scalar `φ` to its bin (never signed). At gather, `E_RGB = M · (E_1 … E_K)` with
`M_{c,k} = ∫_{bin k} t_c(λ) dλ`. Non-negative *storage*, exact white if `Σ_k M_{c,k}` is normalised
per bin width. But `M` has negative entries for every realistic bin (see the 3-bin matrix above), so
the reconstructed `E_RGB` can still be negative. `K` and the bin edges control both the variance and
how often the result leaves the gamut; `K = 3` is too coarse to show prism order, and `K = 8` is
measurably unbalanced (the 480–530 nm bin has `R = −33.7`).

**C. Stratified bands (hero wavelengths).** Give each photon a deterministic band index
`k = ordinal mod K` and sample `λ` uniformly inside band `k`. Then every cell's estimate is a
stratified sum over bands, which sharply reduces chromatic noise at low counts while remaining a
special case of B. The cost is that `λ` is no longer i.i.d., so any variance estimate must be
per-band.

**D. Gamut projection at publish.** After A, B or C, map an out-of-gamut `E_RGB` into the non-negative
octant. Options: (i) clamp each channel at zero (changes power and hue, cheap, discontinuities);
(ii) scale toward the achromatic axis until the minimum channel is zero (preserves hue and
chromaticity direction, reduces power predictably); (iii) nearest point in a perceptual space with a
luminance-preserving correction (best appearance, most expensive, needs a colour appearance model).

**E. Per-cell spectral smoothing.** Widen the kernel where the per-cell count is small
(`R ∝ N_eff^{-1/6}` already does this), which trades spatial sharpness for chromatic stability. This
interacts with the radius policy of the second packet and is not free.

### 1.5 The question

1. Which combination of A–E is recommended for the two consumers, and why? State the estimator for
   the solve and the estimator for the display separately if they differ, and say how the two stay
   consistent (the solve's incident field is what the display's bounce carries).
2. If B or C is recommended, give `K`, the bin edges and the normalisation, and justify them against
   (a) the flat-white identity, (b) a prism's chromatic order, (c) the frequency with which a
   realistic dispersive caustic leaves the Rec.709 gamut. A table of the resulting per-bin sRGB
   vectors is enough.
3. For an out-of-gamut cell, which projection (D-i, D-ii, D-iii) should feed the **solve**? The
   solve is linear and its result is later multiplied by a reflectance and re-added at other
   surfaces, so a projection that depends on the cell's neighbourhood is not allowed. Is there a
   projection that preserves total power exactly and has a bounded hue error?
4. What is the correct variance estimate per cell when `λ` is stratified (C)? Give the estimator and
   say whether it can be computed from per-bin sums alone.
5. Is there a scheme that satisfies constraints 1–7 without a per-cell projection step, i.e. that is
   non-negative by construction? If yes, state its bias.

### 1.6 Counterexamples that any answer must handle

1. **Prism, two cells.** A dispersive prism sends 450 nm to cell A and 650 nm to cell B. Cell A's
   true sRGB is `(0.175, −0.197, 1.896)·P`; cell B's is `(0.753, −0.069, −0.007)·P`. A scheme that
   clamps per photon gives cell A `(0.175, 0, 1.896)` and cell B `(0.753, 0, 0)`; the sum over both
   cells no longer equals the source's white power. A scheme that clamps at publish at least keeps
   the *sum* of the unclamped fields correct before projection, but the per-cell error is the same.
2. **One photon in a cell.** A single 450 nm photon with power `φ`. A's estimate is
   `φ(0.001, −0.002, 0.018)/A`: negative green with a magnitude of 2/18 of the blue. B with `K = 3`
   gives the same sign pattern. The first published pass must not be refused by the solve.
3. **Mixed spectrum.** A caustic through a slightly dispersive glass spreads 480–650 nm over one
   cell: the true colour is near white and in gamut, but with 20 photons the dual-weight estimate has
   a green channel that is negative about as often as positive. Clamping biases the mean; widening
   the kernel biases the shape.
4. **A bouncing caustic.** The out-of-gamut spot lights a nearby wall. If the solve received a
   clamped value, the wall's bounce is too dim by the clamped amount. If the display received a
   scaled value and the solve the unclamped one, the wall and the spot disagree.

### 1.7 Acceptance criteria for an answer

- A stated estimator for the solve and for the display, with equations, that satisfies constraints
  1–7, or a stated, bounded violation with its magnitude.
- A reproducibility recipe for the counterexamples above, ideally with the numbers.
- An explicit statement of what would falsify the recommendation (for example: "if a dispersive
  caustic's per-cell count is below 30 at the published pass, scheme X's hue error exceeds 0.02 in
  u′v′").
- No dependence on any particular renderer's internals.

---

## Packet 2 — One photon budget across concentrated and broad transmission

### 2.1 Context

The same forward estimator must serve two regimes that look nothing alike:

- **Concentrated.** A curved glass object or a prism focuses a source into a spot of a few
  millimetres to a few centimetres. Peak irradiance can be 100× the surrounding diffuse level. The
  visible feature is the spot's shape, centroid and width.
- **Broad.** A thick rough (frosted) dielectric pane transmits the sky or a lamp into a room with a
  wide lobe. There is no feature: the whole room's illumination arrives through one interface, at
  roughly the ambient level, and the visible requirement is smoothness, not sharpness.

The estimator is the same in both cases:

```text
E_c = Σ_{p ∈ kernel(c)} φ_p / A_support(c)
```

with a per-cell radius `R_c`, an effective count `N_c`, `R_c ∝ N_c^{-1/6}` for the specified
`α = 2/3`, and `A_support` the clipped surface area of the disk. The budget is `N` photons in total
(typically 10⁵–10⁶ for a browser worker). Two consumers read the field:

1. **A diffuse solve** on patches of 0.5 m. It needs the *patch mean* of `E`, and its output is a
   smooth low-frequency exitance.
2. **A display bank** on chart texels of about 0.1 m, plus a view path that samples the field at an
   arbitrary point. It needs the *local* value, because the drawn spot's sharpness is exactly this
   resolution.

### 2.2 The measured behaviour

With a 4 cm Gaussian spot and a 0.1 m initial radius, the estimator's integrated flux is correct at
40 k–640 k photons (1.03–1.05 of the truth) but the peak reaches only 0.71–0.80 of the truth,
because the kernel is 2.5× the feature and `R` only falls to 0.041 m at 640 k. With `R₀ = 0.02 m`
the peak reaches 0.96 at 160 k. So the concentrated regime wants **small** `R`.

In the broad regime, the same small `R` gives a per-texel relative error of about
`1/√(photons in kernel)`. For a room of 50 m² of receiver, 1 M photons, and a kernel of radius
0.1 m (`πR² ≈ 0.031 m²`), a kernel holds about `1e6·0.031/50 ≈ 630` photons, so about 4 % relative
noise per texel and per channel. That noise is spatially white, so it reads as mottling on an
otherwise smooth wall, and it grows after any per-cell projection that is not linear. Reducing `R`
to chase sharpness makes the mottling worse; increasing it to smooth the wall destroys the spot.

The two consumers disagree about which error matters: the solve averages about 25 texels, so its
noise is about 5× lower, while the display shows the raw texel.

### 2.3 Constraints

1. Total power is preserved in both regimes: `Σ_c E_c A_c` must equal the deposited power within the
   Monte Carlo interval, at every published pass.
2. The solve's incident field and the display's incident field must be the **same field**, or their
   difference must be accounted exactly, because the display also shows the solve's bounce of that
   field. A display that shows a sharper spot than the solve propagated creates a mismatch between
   the spot and the light it casts.
3. No discontinuity at a patch or chart boundary: a spot that straddles two patches must not show a
   step.
4. A published pass is never invalid: non-finite or negative values are refused, not clamped
   silently.
5. The estimator must remain progressive: the same photon count in two batch sizes gives the same
   deposit set, and a resumed run continues rather than restarts.
6. Cost: a per-cell operation at every batch, and a per-query operation at every display texel and
   every view sample. No global solve per batch.
7. Memory: the deposit layer is bounded (about 20 B/photon); the cell layer must stay in the
   megabytes.

### 2.4 Candidate approaches

**A. One kernel, one radius, no smoothing.** Simple, unbiased for the density, and the current
specification. Fails the broad regime's smoothness at a practical budget, and its peak bias is set
by `R₀`.

**B. Two radii per cell (a local and a broad estimate), combined.** Compute `E_loc` at a small `R`
and `E_broad` at a large `R_b`, then publish `E = E_broad + (E_loc − E_broad)`? That is just
`E_loc`. A control-variate form is `E = E_broad + λ·(E_loc − E_broad)` with `λ ∈ [0,1]`; unbiased for
any fixed `λ` only if both are unbiased for the same quantity, which they are not (different bias).
Any `λ < 1` trades spot amplitude for smoothness, and the bias is `(1−λ)(E_loc − E_broad)`.

**C. Variance-guided blend with the patch mean.** Publish `E = (1−β)E_patch + βE_loc`, where
`β = β(variance)` per cell. Biased, but the bias is confined to where the count is low, which is
where the eye cannot resolve the difference. Needs a proof that the total power is preserved; a
naive blend is not.

**D. Two published fields with two owners.** The solve reads the patch mean of the full field. The
display reads the local field, but its *bounce* comes from the solve. To keep the spot and its
bounce consistent, the display's direct-response bank carries the local field and the solve's bank
carries the patch-mean field, so the sum of the two banks is **not** the same field. This is the
current architecture's split (a direct-response bank and an indirect-response bank) and the
mismatch is exactly the "spot brighter than the light it casts" failure.

**E. Deterministic stratification in the emission domain.** Allocate photons so that each receiver
cell and each source-position stratum gets a controlled share, rather than i.i.d. sampling. For a
broad transmitter this can cut the texel noise by a large factor without any smoothing, because the
variance being removed is the *source* variance, not the receiver variance. Requires a mapping from
the source's sampling domain to receiver cells, which is exactly the quantity that is unknown (it is
what the estimator computes).

**F. A smooth-field estimator with a residual.** Fit a low-order smooth field `S` (for example per
chart face, or a coarse spatial grid) from the same deposits, publish `E_patch = S` to the solve, and
publish `E_loc = S + (E_raw − S)` to the display. If `S` is fitted from the same samples, the
residual is correlated with `S` and the sum is not unbiased unless the split is exact. A
leave-one-out or per-batch alternating fit can make it exact in expectation, at the cost of
correlation between passes.

### 2.5 The question

1. Which approach (or combination) is recommended, and what are its bias and variance bounds as a
   function of `N`, `R`, the feature width `w`, and the receiver area `A`? Give the equations, not
   only a qualitative answer.
2. If smoothing is used, how is total power preserved exactly? Give the estimator and the
   normalisation, and say whether the correction can be computed per cell from the current batch.
3. How should the display and the solve stay consistent when they read the field at different
   resolutions? Is a two-bank split acceptable if the two banks carry fields at different effective
   resolutions, or must the solve read the same local field (and pay the cost)?
4. What is the recommendable `R₀` policy when the caustic scale is unknown before the first batch?
   Is a two-phase schedule (a short coarse probe, then a reset to a smaller `R₀`) admissible under
   the progressive recursion, and what does it do to the first published pass?
5. Is approach E viable for a rough transmitter whose lobe is wide, and what would it cost in
   bookkeeping?

### 2.6 Counterexamples that any answer must handle

1. **Frosted pane, full room.** One interface, 50 m² of receiver, 1 M photons, a 0.1 m kernel. A
   per-texel estimate of a smooth field with 4 % white noise mottles the wall; a 0.5 m kernel fixes it
   but turns the pane's edge into a 0.5 m gradient.
2. **Spot on a gradient.** A 3 cm spot sits on a slowly varying background from the same source.
   Smoothing the background must not move the spot's centroid or change its integrated flux. A
   global normalisation of a smoothed field changes the background's power and therefore the
   spot-to-background ratio.
3. **Spot straddling a patch boundary.** The solve's patch mean changes abruptly at the boundary if
   the spot is inside one patch and not its neighbour. The display, at 0.1 m, does not. The step is
   visible in the bounce of the spot.
4. **One batch, first pass.** With one batch and small `R`, most cells have zero photons and a few
   have one. The published field must be valid, not refused, and its total power must already be
   right in expectation.
5. **A roughened lens.** The same object goes from smooth (spot 2 cm) to rough (spot 1 m). The policy
   chosen for the smooth case must not make the rough case speckled, and the transition must not
   change the total transmitted power.

### 2.7 Acceptance criteria for an answer

- Estimators with equations for both consumers, and a proof or a stated bound for total power.
- A bias/variance statement as a function of `N`, `R`, `w` and `A`, with the regime boundaries.
- The `R₀` policy, including what happens at the first published pass.
- An explicit falsifier for the recommendation.
- No dependence on any particular renderer's internals.
