# WS6-correct · Qualification of a settled adaptive result

This is the Class S procedure for [Stage 6b §5.5](./g4-stage-6b.md#55-statistical-protocol),
[Packet B](./g4-stage-6b-adjudication.md) and [ADR §6](./g4-architecture.md).
Keep run selection, measurement, calibration and audit distinguishable in the evidence.
Production has no reference, no right to issue an equivalence verdict and no licence to
inspect successive confidence intervals until one passes.

## Independence and units of analysis

1. Freeze a machine-readable manifest before opening the audit streams. Include configuration
   (scene, carrier, source families and gains, support and path partition, solver, estimator,
   allocation and stopping policy, tier and clamps), estimator and reference digests, fixtures,
   phase list, strata, functionals, units, dark scales, tolerances, candidate budget, seed
   namespaces, bootstrap draws and one final analysis. Select a **single candidate** on
   development data. A phase is a physical shift in the fixture. A change in method, budget,
   support class, material family, pilot policy, source regime or sampling law needs new
   calibration. Reorderings with bitwise parity can share evidence.
2. For each independent run, execute the design pilot, production, solve,
   recombination and publication from cold. Use disjoint, domain-separated streams for each
   purpose, source, replicate and run, including fresh pilots at each decision. Audit seeds
   come from an independent reviewer after freeze. Keep the executed seed table for replay.
   When two arms intentionally share randomness, preserve their run pairing in every reduction.
   No reference or audit samples may train guides, set budgets or choose the best candidate.
3. Conditional on the pilot history, each source uses equal counts in each of **R = 8**
   independent streams. All streams follow the same frozen schedule. Score the complete
   root including correlated descendants and zeros. Within each replicate divide extensive
   sums by launched source counts and covered area, apply the same linear operator, combine
   gains, then evaluate each *linear* functional. For values `x_r`, use
   `SE² = Σ(x_r − mean)²/[R(R−1)]`. Retain the corresponding outer products for vectors.
   This is conditional sampling uncertainty. Preserve covariance across cells, sources,
   wavelengths, regions and coupled terms by using the joint replicate or exact replay.
   Do not substitute the store's root SE for a nonlinear output interval. The measured
   R16 benefit was 7.9% on populated flux at fixed roots, with twice the replicate planes
   and half the cell hits. Retain R8 unless a new value curve and calibration qualify R16.
4. Measure **one complete published total** per run, including any nonlinear projection of
   the pooled field. The estimand for peak is the expected peak of this actual finite-budget
   publication. Record its distribution and the single-run prediction check below too.
   A maximum over the grand average of 32 publications hides noisy peaks. A mean of eight
   small-replicate maxima inflates them. The same distinction applies to width, normalized
   shape, centroid distance, clipped colour, p95, dark maxima and all other nonlinear metrics.
5. A pilot-selected count can be random. The decision must be independent of all estimation
   draws carried into that result. For every fixed selected design the linear input has its
   prescribed expectation. Conditioning first on that design preserves this fact, even
   when different pilots stop on different rungs. The design-dependent spatial operator
   can still be biased. Varying the pilots across independent end-to-end runs includes that
   variation. Record all withdrawals, unqualified ceilings and incomplete runs. Any required
   unavailable endpoint prevents qualification. Never condition on successful runs.
6. A provisional base may be committed and presented before the fine plan is complete. Freeze
   its source census, sampling laws, support, partition, random addresses and combination rules
   before drawing its estimation samples. Select subsequent populations exclusively from
   independent pilots, frozen budgets and design inputs. Append complete turns equally across
   all eight replicates of each source. Pool roots by launched count only where the frozen
   proposal proportions, balance denominators, support and estimand remain compatible. Preserve
   complete root evidence, including zeros. Base support establishes the collapse screen only.
   Qualification retains one final look at the complete committed result. Record incomplete and
   withdrawn runs.

## Calibration and a single final look

**B15.** Run M = 200 independent updates per production configuration. At each draw choose
a phase uniformly with replacement from the frozen list, or the sole fixture for an unshifted
case. Report counts and results by phase. Include a fixed physical footprint, lit and adjacent
dark D1 patches, lit and dark cell probes at fixed world addresses, the field peak, width,
centroid and L1. Compare a probe on a variable cell to the independent integral on that exact
support. Include a fixed physical footprint alongside it so the measurement cannot follow
the mesh. For the stochastic-only check push the independent raw truth through the frozen
linear operator, separately from the comparison to physical truth. Report the difference
as deterministic bias. Never centre on the sample mean.

Reuse [WS6-measure statistics](../../../apps/editor/tests/lib/render/g4/ws6-measure/stats.ts)
for exact t quantiles, Welch, coverage with Wilson intervals, cross-run SD/RMS SE, signed
bias, tails and Anderson–Darling against the specified t₇. Apply the t₇ diagnostic to the
linear pivots only, also logging the physical residuals. An uncertain reference produces
a range of residuals. Count coverage only if the whole reference interval lies inside,
and report ambiguous cases separately. Treat zero SE, missing hits and undefined pivots
as unsupported unless an analytic deterministic equality proves the result. Never drop
nonfinite pivots silently. A rejection at 5%, a 95% Wilson upper endpoint below 95%,
or unresolved reference dependence invalidates a nominal t₇ interpretation. Even a clean
diagnostic cannot establish equivalence. No t₇ claim for selected peaks or nonlinear
outputs. Keep raw t₇ results as diagnostics in all cases.

**One-update calibration (B15).** Use the same procedure for biased,
non-Gaussian and regular endpoints. For each of the 200 independent runs compute the
maximum absolute error divided by the owning tolerance over all required spatial endpoints
in that run, taking the worst reference within its enclosure. For nonnegative loss use
loss/tolerance. For diagnostic-only strata report separate absolute-unit ranks. Count
missing results as infinite and also enforce the availability rule above. Sort ascending.
Use rank 193 (one-based) as the default prediction radius. A new exchangeable score
has rank uniform on 1…201, breaking ties randomly. Using closed endpoints gives at least
193/201 marginal coverage. Allowing 0.01 probability of a missed joint reference enclosure
leaves at least 95% coverage under the stated reference assumptions. Report this radius
even if it exceeds the spatial tolerance. Also report rank 196 as a reliability diagnostic.
For a continuous score CDF F,

```text
Pr{F(score[196]) < 0.95} = Pr{Binomial(200, 0.95) ≥ 196}
                         = I_0.95(196, 5) = 0.0264468.
```

Rank 196 ≤ 1 supports the additional engineering claim that at least 95% of updates
meet the spatial band, with risk ≤ 0.026447 + 0.01. If wider, withhold that claim.
The programme imposes no pass-frequency threshold. Both ranks already include physical
bias. Neither enters B4. This is an offline prediction for the declared configuration
and phase distribution. It supplies neither a per-phase coverage guarantee nor a
runtime interval for an arbitrary scene. For any shift introducing a different
configuration (including entry into a different support or sampling regime), stratify
before the audit and recalibrate on that configuration. If detected only during audit,
mark the affected result inconclusive. An invalid nominal t₇ interval stays invalid.
The predeclared rank interval remains available for nonlinear or biased runs if the
independence, exchangeability, reference and completeness checks hold. Failed
calibration of any relied-on interval invokes B18. Verify each phase separately next.

**Worst phase.** Use a fresh 32 full runs per phase for the B4 decision. Deterministic
analytic checks require no fake randomization. Preserve both signed deviations and
absolute errors. For a physical scalar use the signed mean difference, for L1 use
the integral of absolute differences over actual support divided by fixed reference
flux, for centroid use Euclidean distance to reference in metres. For a relative gate
use a positive lower confidence bound on the reference magnitude to convert to an
absolute tolerance. Never divide by a dark or unresolved denominator. For broad SE
use the larger of cross-run SD and RMS conditional SE divided by that lower magnitude,
with an upper paired bootstrap limit. Include pilot variation and report both estimates.

```text
d = mean(full_run_metric) − reference_metric
u = sd(full_run_metric) / sqrt(32)
v = independent reference SE
df = (u²+v²)² / (u⁴/31 + v⁴/(n_ref−1))       # omit a zero component
H95 = t(df, .975) hypot(u,v)                   # zero only if proved deterministic
B4 = |d| + H95 + delta_ref
```

For broad SE, apply the SE limit to the upper confidence bound on the SE itself.
For scalar differences use `evaluateScalarGate` with all six B18 conditions. For a loss
against a numerical field evaluate on the fixed central reference, set the loss target
to zero and enclose the reference effect separately as below. For nonregular reference
metrics with no valid linear SE, carry their **entire** stochastic enclosure instead of
assuming precision. Use `v = 0` only in the conditional B4 computation at that fixed
grid and require the enlarged bound as well. A nominal B4 pass alone has no standing.
Keep the reference uncertainty test ≤ tolerance/3. For each derived endpoint bootstrap
whole runs 19,999 times with replacement, preserving all pairings within a run.
Use the nearest-rank 0.99 quantile of absolute centred bootstrap mean differences
(or recomputed SE-statistic differences for broad transmission). For a scalar mean
use the larger of this and `t(31,.99) u` as Hprod. For a broad SE use the bootstrap
width. Require the following conservative check too.

```text
strongBound = |d| + Hprod + Href + delta_ref
scalar pass only if max(B4, strongBound) ≤ tolerance and all required checks hold
```

Href is the stochastic reference radius including denominator effects when applicable.
Apply fixed systematic radii once per bound. For a loss already evaluated as a supremum
over reference values omit the covered terms. Never shrink a half-width by counting a
shared reference 32 times. Use separate error budgets for solved support, actual kernel
and projection in the five-term diagnostic, without charging observed errors twice.
A lower bound `|d| − Hprod − Href − delta_ref > tolerance` with valid inputs demonstrates
failure. Overlap without containment is inconclusive. So are under-resolution or saturation,
unconverged reference, calibration failure, unisolated systematics or target mismatch.
The widened interval gives headroom for finite-run skew and reference error. Student and
bootstrap inference here are approximate, unlike the exchangeable rank calculation.

Every required endpoint and every phase must pass. This is one predeclared
intersection–union decision. If any component is truly outside tolerance, passing all
implies passing that false component. No per-row simultaneous CI claim follows. For separately advertised
simultaneous intervals divide each tail probability by the number of rows and increase
the bootstrap size to at least 200 samples per adjusted tail. No repeated attempts with
new seeds to rescue an inconclusive result. Corrections require a new frozen candidate
and independent affected audit streams. Report prior results and all changes.

## Reference and tail contract

- Reuse [references.ts](../../../apps/editor/tests/lib/render/g4/ws6-measure/references.ts)
  only for its supported paths. Its exact sphere is two-interface transmission with
  exact-normal solar calibration. For ADR `L = E/Ω` use reference
  `sunIrradiance = E (1 + cos α)/2` for a finite disc. A mesh, internal reflections,
  roughness, different support or spectral response requires a correspondingly matched
  independent integrator. Compare the ideal control separately. A forward/reverse
  difference consistent with zero alone cannot validate either.
- Tier 1 analytic integrals have zero stochastic radius. For Tier 2 keep independent
  unsmoothed forward replicate grids and reverse sentinels. Allocate 0.01 total error
  probability over the distinct reference quantities, phases and looks for a configuration
  by Bonferroni. Use fixed independent batches of 32 × 250,000 launched forward and
  32 × 100,000 reverse per sentinel initially. Double per-replicate counts up to eight times
  on **reference-only** precision checks, spending 1/9 per look. Reuse prefixes.
  Test flux, footprint integrals and linear sentinels with t intervals on independent
  batches if well populated and calibrated. Require the matched forward/reverse difference
  plus its uncertainty to fit within tolerance/3 in the same units. Insufficient
  precision at the ceiling means inconclusive. Cache the actual arrays and stop record.
- For grid extrema use simultaneous linear cell bounds. For IID nonnegative per-root
  score in [0,B] use radius
  `sqrt(2 s² log(4/a)/N) + 7 B log(4/a)/(3(N−1))` with sample variance and the allocated
  two-sided probability a. B must follow from the integrator, e.g. total incident aperture
  power divided by cell area for the ideal first transmitted landing. Intersect with
  physical bounds. For exact rotational symmetry pool into annuli using true area,
  bounding radial discretization separately. Never impose symmetry on a tessellation.
  Peak lies between the two envelope maxima. Enumerate all possible maximizing cells
  (upper ≥ largest lower), bracket half-height by half those maxima, propagate both
  extreme thresholds through each profile using the same crossing convention, taking
  the outermost possible and innermost guaranteed connected widths. An ambiguous or
  missing crossing is inconclusive. For centroid propagate intervals on the two first
  moments and total flux through division. For L1 add the integrated absolute reference
  error radius to the numerator and lower the denominator. A cheaper valid bound for
  an IID grid of K bins with nonnegative root vector of total mass ≤ Q is
  `Q (sqrt(K) + sqrt(2 log(1/a))) / sqrt(N)` in integrated units. Cauchy–Schwarz and
  summed variances bound the expected L1, and one changed root changes L1 by ≤ 2Q/N.
  This avoids summing K separate worst-case bands. Use a predeclared bound per metric.
- Stochastic precision alone cannot turn a fine-cell mean into a continuous maximum.
  Include the remaining discretization and support radius in delta_ref. Use exact
  integration where possible or a separate Tier 3 triplet with the theoretical-order
  check in `evaluateRichardsonTriplet`. Require the signs, ordering and asymptotic
  tests to hold over the uncertainty ranges. Use the largest accepted absolute GCI
  as an engineering allowance, explicitly model-dependent. An unbounded remainder,
  unstable order or unknown singular profile blocks a claim.
- Register path strata from independent physics before sampling, including rare branches,
  occlusion changes and unrestricted complement. Audit disjoint source, caster, path
  and receiving-region totals, occupancy by replicate, largest root, ESS, signed
  roulette residual, support and work truncations. Unseen required paths, unbounded
  weights, an unaccounted tail or disagreement with independent stratum energy
  prevent a pass. For sparse bounded strata propagate the bounded-score radius above
  on their **linear** mass, separately per frozen proposal and source, and propagate to
  every affected endpoint by its response to that mass (positive redistribution at
  worst divided by minimum covered area for peak, or interval profiles for width).
  Include the resulting uncertainty in the enlarged gate in place of any smaller
  stochastic allowance on that stratum. Split 0.01 equally among all possible
  bounded-score checks on production data in the frozen manifest before testing sparsity.
  Use the joint enclosure for every affected sparse component or mark it inconclusive.
  Use sparse treatment when any replicate has fewer than 32 positive roots or one root
  exceeds 1% of absolute total on a required stratum. These flags are conservative
  screens, never proof that unseen contributions vanish. No clipping or post-hoc
  removal of failed runs.

## Goal support in one solve

A solve tells a goal `met` when its largest standard error is within target and every
source that lights it is supported. A source supports a goal when every replicate counted
at least one root on every cell of it that the source lit. A cell lit in some replicates
and not in others, or light that the pilots saw and no root reached, leaves the goal
`unsupported` (`unproven`). Over target stays `missed`. No target moves.

This detects collapse only. It is not a certificate of convergence, and it does not
replace the sparse screens above, which keep the 32-root flag for required strata and for
cause diagnostics.

**Empirical validity (CP3, 2026-12-30, one Apple M2).** Eight salts on the Gallery and
Hall with the Recovery CP3 estimator (about 5.7M and 6.6M roots per solve), judged against
the pooled 63-df standard error. Share of goals told `met` among the pooled failures:

| Subset | Gallery | Hall |
| --- | ---: | ---: |
| Severe (`SE_pool > 2T`) or collapsed | 0.44% of 19,533 | 0.23% of 69,808 |
| Collapsed (no light seen) | 0% of 317 | 0.85% of 1,770 |
| Severe with light, some support under 32 roots | 0.44% of 19,137 | 0.21% of 68,024 |
| Boundary `1 < SE_pool/T <= 1.5` (reported, no gate) | 1.67% of 13,808 | 0.98% of 28,720 |

Per solve, Gallery told 613–944 `met`, 4,403–4,716 `missed`, 132,706–133,339
`unsupported` and 57–66 `limited` of 138,432; Hall told 2,359–2,907, 12,226–12,771,
259,862–260,743 and 87–99 of 275,421.

**Limitations.** Under 1% of goals can be told `met`: at receiver resolution some source
lights most cells with so few roots that a replicate misses them, so `unsupported` mostly
means "not shown", not "wrong". The rates hold for these Worlds, budgets and estimator;
requalify when any of them changes. What support a single solve would need to certify a
goal is open and belongs to the next architecture synthesis.

## Discriminating evidence and limits

Run `node docs/qa/g4-stage-6b/ws6-correct/statistics.mjs` with Node 26. The
[script](../../qa/g4-stage-6b/ws6-correct/statistics.mjs) reuses WS6-measure functions.
[Seeded results](../../qa/g4-stage-6b/ws6-correct/statistics.json) cover three additional
synthetic stress tests. They do not qualify a renderer.

- Adversarial pilot stopping at seven accumulating Gaussian looks gave 11.931% boundary
  passes when reused. A fresh sample at that same selected budget gave 2.527% with
  94.933% coverage over 100,000 trials.
- Two tied cells put the expected full publication peak exactly at +5%. Small-replicate
  maxima averaged +7.919%, versus +5.001% from full publications. Across 30,000 trials
  of 32 publications the t-only boundary rate was 2.87%, falling to 1.093% with the
  wider production t check. These values motivate the additional width check.
- A 0.5% rare branch moved the mean to the tolerance. A 32-run t gate falsely accepted
  85.225% of trials. Rank 193 covered 95.905% against 96.020% predicted. Rank 196
  covered 97.525%. Its rank mass fell
  below 95% in 2.655% of experiments against the exact 2.645%. Good predictive coverage
  alone cannot protect a mean or prove path discovery. Missing rare-mode evidence
  remains a hard stop even with narrow observed intervals.
