# What determines the cost of keeping an editable World lit?

**Independent research notes · evidence boundary `5851c117d`.** No engineering authority or acceptance criteria. Read the [roadmap] for work ownership, the [synthesis] for the comparison design and the [ledger] for historical decisions. This note makes no assumption that a particular method will survive G4. All proposed studies below are for **after G4**, conditional on evidence. Nothing here requires access to active CP05 runs or holdouts.

[Questions and priorities](#questions-and-priorities) · [Optical events](#1-integrate-the-moving-boundary) · [Edit repair](#2-predict-the-cost-of-a-correction) · [Authored information](#3-price-what-the-author-already-knows) · [Allocation](#4-value-retained-information-jointly) · [Feedback](#5-measure-the-error-in-the-change) · [Evidence audit](#what-can-actually-be-recovered) · [Synthesis](#after-g4)

## Questions and priorities

**Thesis.** At fixed physical fidelity the useful unit of analysis is a *sequence* of accepted Worlds and requested readings. The cost of an edit may depend more on how much optical work must be proved valid again, and where that work affects readings, than on either polygon count or distance moved. Small physical changes can require expensive proofs. A global brightness change can require no new rays. These are distinct predictions about maintenance, estimation and delivery.

For request $t$, let $W_t$ be the evaluated physical input, $H_t$ the available authoring information, $D_t$ the requested readings and $S_{t-1}$ the retained state. A causal policy sees no future edits. Compare policies with the same initial conditions, required global coverage and drain, on a frozen trace distribution. For each hardware envelope $B$ and vector of error tolerances $\epsilon$, ask for the attainable frontier of

- input delay and time to independently accurate current readings, including tail events,
- cumulative CPU and device service through drain, transfers and peak simultaneous memory,
- failure, withdrawal and unresolved exposure through interruption and reversal.

A restricted complexity question is the infimum of expected total service among policies satisfying specified latency, reliability, memory and accuracy constraints. Count cold construction once, validation on every use, invalidation, discarded work and final drain. Report resources separately unless exchange rates are specified. Concurrent service times do not add to wall time. A curve from a few implementations is an upper bound on attainable cost only where feasibility is demonstrated. There is no general sublinear update claim. Even writing $m$ distinct changed outputs takes $\Omega(m)$ writes in an explicit representation.

Use the [ADR] throughout. A reading is a functional on identified physical support with units, source, term and spectral convention fixed. The World stores incident extensive light. [Gain reuse][gain] depends on retained source channels and compatible proposals. [Cut reuse][cut] depends on surviving geometry and contacts. [D1][solver] checks the residual on its own discrete rows. Ordinary and focused transport, the admissible diffuse run (Q), explicit directional response (U) and eye suffix must still compose once. D1 is the discrete diffuse exchange solve. An algebraic bound there cannot certify path coverage, discretization, spectral projection, reconstruction or display. Treat linear readings separately from peaks and graded images.

| Priority for investigation | Mathematical question and product consequence | Evidence likely at close | Extra cost |
| --- | --- | --- | --- |
| 1 · §§1–2 | Can conditioning change the order of edit variance? Can we predict when repair beats replay? Directly affects moving shadows and indirect recovery. | Strong mechanism comparisons, weak small-step and scaling evidence | Low for reanalysis, medium for paired numerical work |
| 2 · §3 | What does authoring information save after competitive rediscovery and correlated error? Strongest candidate for a distinctive architectural result. | Useful fixtures and a repeated-assembly counterexample, no channel attribution | High for fair controls |
| 3 · §5 | Does an earlier base reduce time spent with the wrong change? High product value, measurable without a new perceptual model. | Good clocks, potentially sparse matched truth | Low for milestone analysis, high for new temporal truth |
| 4 · §4 | Can joint retention and allocation beat separate policies under pressure? Valuable if a recurring bottleneck survives. | Hardware and policy contrasts, incomplete counterfactual costs | Medium to high |

These priorities concern information gain per follow-up. Start with cheap falsifiers across all four rows. The identities below follow from conditioning, linear algebra or optimization. The proposed contributions are testable combinations and possible regimes of validity. This focused literature review cannot establish novelty.

## 1. Integrate the moving boundary

**Prediction.** On bounded planar aperture families away from tangencies, integrating the coordinate swept by an edge can reduce the variance of a coupled change from order $|h|$ to $O(h^2)$ for parameter step $h$. A second, independent prediction is that the improvement repays classification and maintenance on repeated clear edits at matched protected error. Either can fail in practice.

For a disjoint family write the integral in outer coordinates $u$ (e.g. direction, wavelength, lobe order) and inner $v$ (e.g. launch position). Include visibility, Jacobians, response and footprint in $f$. Freeze a proxy $g$ on independent design data. With $G(u)=\int g(u,v)\,dv$, draw $u\sim p$, $v\sim q(\cdot|u)$ and score

$$
Y=\frac{G(u)+(f(u,v)-g(u,v))/q(v|u)}{p(u)}.
$$

Conditioning on $u$ gives the desired marginal divided by $p$ if $p$ covers the outer support, $q$ covers the nonzero residual, the integral and subtraction use exactly the same proxy, and the integrals exist. Cover the union of old and new supports for a difference. Handle atoms on their own measure. Finite variance additionally requires a square-integrable weighted score. Exact conditioning removes the mean conditional variance of the original score. A proxy can increase it. Include covariance with the complement, especially when a single root contributes on both sides. A cheap proposal may beat both.

**A separating calculation.** Let $U,V$ be independent uniform variables on $[0,1]$, and let a slit grow from $U<a$ to $U<a+h(1/2+V)$ without clipping. For positive $h$ the coupled difference of indicators is Bernoulli with mean $h$ and variance $h(1-h)$. Integrate $U$ first and the difference becomes $h(1/2+V)$ with variance $h^2/12$. At $h=1/64$ these are $63/4096$ and $1/49152$. Both give the same expected difference quotient. The pointwise derivative of the indicator is zero almost everywhere. Even a perfect event list for changes of polygon connectivity misses this moving-boundary term.

More generally, a jump whose magnitude stays between two positive constants over a swept probability mass $\Theta(|h|)$ with uniformly smooth change elsewhere gives the linear variance order. For the conditioned score, fixed outer sampling and an $L^2$ envelope on its parameter derivative give the quadratic upper bound by integrating the derivative and applying Cauchy–Schwarz. This requires absolute continuity along the step. A sampled shadow correction may put the linear term straight back. The argument concerns one paired draw. Randomized nets need their own convergence analysis.

**Where could this hold?** For a fixed direction through a homogeneous planar sequence, parallel rays give a clipped footprint. Integrate constant or tractable weights only on proved pieces. Intersect successive apertures on the *same* ray. Keep the finite disc, rough scattering orders and unproved exits in the remaining integral. A signed predicate with margin $m$ after numerical uncertainty and verified variation bound $L|h|$ retains its sign for $L|h|<m$. Intersect such intervals only over an exhaustive set including potential entrants, old misses, side and ordering tests, Snell discriminants and support boundaries. Local branch continuation also needs a nonsingular constraint Jacobian. A new blocker outside the list voids the proof. Material changes can be smooth within a branch while a lobe switch or proposal cutoff breaks sample correspondence without changing geometry. A fold like $x^2=\theta$ creates two branches with divergent sensitivity. Grazing, total internal reflection, contact, nonuniform absorption, moving highlights and sliver cancellation all defeat naive extrapolation. An unchanged branch count guarantees neither visibility nor bounded derivatives.

Lischinski, Tampieri & Greenberg (1992, *Discontinuity Meshing for Accurate Radiosity*) already partition surfaces at shadow boundaries. Bitterli et al. (2015, [portal-masked environment sampling][portal]) restrict proposals in rectified coordinates. [Crespo, Jarabo & Muñoz (2021)][cv] integrate low-dimensional polynomials and sample the residual. [Fan et al. (2025)][bern] bound caustic position and irradiance to sample triangle tuples, with limitations on chain length and visibility. [Li et al. (2018)][edge] and [Mitsuba's projective estimator][prb] separate visibility derivatives from smooth terms. The open combination is to use *the same conservative partition across edits* to certify ownership and improve change estimates. A proposal, a bound on contribution and a proof of physical exclusion give different guarantees.

**Falsify after G4.** If clear cases survive, first compare paired point, aperture proposal only and conditioned differences on the same frozen supports and source law. Halve steps within independently checked intervals, then cross a first opening and a fold as negative cases. Compare variance ratios against 2 and 4 for a halving under leading linear and nonzero quadratic terms, with uncertainty across independent runs. A persistent linear term on the claimed smooth conditioned domain contradicts the model or its implementation. Audit missed support before interpreting small variance. Separately compare total cost including discovery, projected edges, clipping fan-out, precision fallback and invalidation. For constant saving $s$ per use after per-use maintenance, build cost $F$ breaks even only for $ns>F$. Include failed attempts and unprofitable lifetimes. Slat count alone predicts neither $s$ nor $n$.

## 2. Predict the cost of a correction

**Prediction.** At fixed design, a model using the invalidated dependency set, affected exchange components and required output work predicts held-out repair savings better than edit extent, total World size or root hit fraction alone. Compare paired repair and fresh service, then input-to-accurate-draw latency. Fit simple cost models on development traces, compare absolute prediction errors and wrong choices of the faster arm on whole held-out Worlds or edit families. Require positive net savings over always fresh on the declared local-edit class. No improvement over the simpler predictors, or a global scan dominating despite sparse changes, defeats the practical claim.

Separate four objects. An edit changes parameters or geometry. Proof invalidation includes possible entrants and old misses. Physical response is the change of the independently evaluated solution on common support. Compressibility asks how many degrees of freedom approximate that change at protected error. Recomputed roots measure none of the last two directly. Use time split by stage to distinguish trace savings from transfers, balance, reconstruction and draw costs. Cache residency, different launch counts and a faster cold solver are rival explanations.

**Defect transport.** For one compatible D1 system let $A_i=I-K_i$, $A_i x_i=b_i$. Use the actual ordinary or Q restriction separately. Map a previous approximation $\hat x_0$ into the new basis by $P$ with explicit treatment of new area. Write $r_0=b_0-A_0\hat x_0$. Then

$$
r_1=b_1-A_1P\hat x_0=(b_1-Pb_0)+(K_1P-PK_0)\hat x_0+Pr_0,
\qquad x_1-P\hat x_0=A_1^{-1}r_1 .
$$

The last term in the defect survives an arbitrarily small edit. The identity holds for any fixed linear seed map. Interpreting the correction as physical change additionally needs valid correspondence, area and frame conventions. For fixed support, differences in the reading weights themselves contribute $(c_1-c_0)^T x_0$. A split, removed surface or renamed child need not have any pointwise predecessor.

With $K_1\ge0$, $w>0$, $K_1w\le q w$, $q<1$, the Neumann series gives $\lVert A_1^{-1}r\rVert_w\le\lVert r\rVert_w/(1-q)$ in the max norm scaled by $w$. For an approximate adjoint $z$ and $e=A_1^{-1}r$,

$$
|c^Te-z^Tr|\le \left(\sum_i w_i |(c-A_1^Tz)_i|\right)\lVert r\rVert_w/(1-q).
$$

This follows by inserting $A_1e=r$. It can screen a reading only with verified residual and contraction bounds, including packing and roundoff. Keep the global solve obligation. Near lossless rooms amplify defects. A sampled operator shared across replicates can add common error and inverse bias. Conditional solver accuracy does not cover it.

**Counterexample and opportunity.** For $K=.99\,\mathbf1\mathbf1^T/100$ on 100 cells, a unit defect on one cell gives 1.99 there and 0.99 everywhere else. The dense correction is simple. Conversely a tiny aperture can cast complex moving shadows. For fixed support and $b$, if $K_1-K_0=UV^T$ has rank $k$, then $x_1-x_0=A_1^{-1}U(V^Tx_0)$ lies in the span of the $k$ columns of $A_1^{-1}U$. This says nothing about the cost of obtaining those columns, changes to $b$ or rank after reciprocal balance. Estimate numerical rank across related edits in a physical norm only if common fields can later be regenerated. Test protected peaks separately.

[Constructive transport] already discusses changing domains and failed coarse spaces. Chen (1990, *Incremental Radiosity*) updates a progressive solution after edits. [Hierarchical radiosity][rad] compresses interactions. [Xu et al. (2024)][xu] map residual paths including newly visible transport. [Nicolet et al. (2023)][nicolet] carry a weighted old estimate with a correlated two-state difference. [Shi et al. (2026)][restcv] reuse reservoir estimates for pixel differences. The question here is the cost of retaining *certifiable World readings* through plan changes and return coupling.

Differentiating along a parameter in §1 gives $A x'=b'+K'x$ on a fixed, differentiable, invertible branch. Thus even smooth aperture flux need not give cheap prediction when the inverse is large. Compare the linear prediction to a full solve only after checking branch validity and derivative error. A fold or a new support calls for a different model.

For a stochastic chain $\hat I_T=\hat I_0+\sum_t\hat\Delta_t$, uncertainty is $\mathbf1^T\Sigma\mathbf1$ over the initial estimate and all corrections. Shared samples can help or hurt. Matched addresses require matching laws or a justified transformation with support and Jacobians. With one common random function evaluated exactly at every state, successive sample differences telescope, even on reversal. Independent noisy increments accumulate variance on a closed loop despite zero net change. Exact-key Undo can instead restore the same noisy answer. Distinguish all three by comparing loop closure **and** absolute error to fresh independent truth. Existing exact repair is no experiment on stochastic differencing.

## 3. Price what the author already knows

**Prediction.** Stable correspondence plus construction dependencies reduce validation and replay service on repeated, constrained edits even against a competent geometry-based recognizer. Classification alone may add little once native constraints are known. A benefit confined to uncharged preparation, easier physics, a weak recognizer or duplicate identifiers fails this test.

[OpenUSD change notices][usd] already distinguish structural resync from changed information. [CGAL shape detection][cgal] offers region growing and efficient RANSAC. A fitted plane is a candidate for verification. [Constructive knowledge] separates semantic identity from geometric survival and optical validity. Native Forms or future Object Studio constraints might certify planarity, a rigid family or a parameter interval cheaply. No new representation or authoring contract follows. A stable wall ID does not prove unchanged illumination behind a newly opened door.

Let $C(S)$ be expected cost of a frozen feasible policy given channel set $S$. Measure $C(S)-C(S\cup\{i\})$ and differences of these contrasts across contexts. For an optimal policy with optional free information, extra information cannot hurt because it can be ignored. If a channel can be recovered exactly from common inputs at cost $d$, a geometry-only policy can simulate that informed policy for at most $d$ extra cost, including upkeep. This separates a computational shortcut from inaccessible history. Neither bound guarantees a practical advantage.

**Deferred comparison.** Reuse [Gallery], [Hall], the connected and isolated [gallery witnesses][wings] where available, and the pinned [D4] assemblies. Freeze identical evaluated surfaces, analytic intersections, precision, transforms, optical materials, source laws, camera, edits, demands, tolerances and independent references. Keep the same solver, eligibility verifier, fallback, budgets and hardware. Give the geometry arm successive physical snapshots and legitimate acceleration, correspondence recovery, planarity detection, instancing and caching. Charge discovery and updates to that arm and semantic extraction, verification and maintenance to the other. Report cold and amortized costs separately.

Hide future edits from both. Keep scoring identities in a blinded evaluator. Audit traversal order, names, stable indices, cache keys and sample addressing for leaked provenance. Do not tessellate an exact sphere only in the control. Test the following channels separately where identifiable.

- architectural labels and relationships, such as Opening in Wall,
- exact constraints and parameter maps beyond the common physical primitives,
- stable occurrence identity, construction dependencies and explicit edit descriptions.

Start with full information versus rediscovery. Only on a material gap remove individual channels, then cross the two most confounded ones. Keep ambiguous splits, merges and genuinely new supports visible. If two channels cannot be separated without changing the physical input, report their joint effect. Neutral versus dependency ordering at CP11 tests scheduling within an informed system. It cannot establish the value of semantic authoring.

**A constraint on reuse.** [D4] already shares rigid internal exchange rows with per-occurrence exterior work. The paired-panel study reports similar individual errors (0.1205 shared, 0.1194 off) and larger aggregate error (0.1028 vs 0.0638). Convex single-member controls saved no internal rays. [Production defaults][diffuse] keep assemblies off.

For a scalar linearized reading, let $s_i$ be sensitivity to an internal row error at occurrence $i$. Assign occurrences to $k$ independent prototype estimates with $n$ rays each, variance $\sigma^2/n$ per estimate. The shared contribution has variance

$$
\frac{\sigma^2}{n}\sum_{j=1}^k\left(\sum_{i\in G_j}s_i\right)^2 .
$$

At fixed internal ray budget $N=kn$ the lower bound by Cauchy–Schwarz is $\sigma^2(\sum_i s_i)^2/N$. **Balanced group sums attain it for any $k$.** In this model cloning more independent tables alone cannot improve an equally weighted mean over balanced groups at fixed work. One shared table can cancel error in contrasts while reinforcing it in totals. Per-occurrence precision changes too. Unequal variances, exterior coupling, nonlinear balancing and solve bias limit the model. If repeated exchange matters after G4, test totals, contrasts and worst occurrence at equal *total* cost before attributing a speedup to semantics. This is a link between information reuse and experimental design, independent of any new solver.

## 4. Value retained information jointly

**Prediction.** On recurrent traces under memory pressure, selecting compatible groups of retained records and scheduling their missing prerequisites together lowers time to protected readings over independent hit-rate or per-byte ranking at equal design and capacity. Test against the strongest existing policy, including misses and evictions. If apparent gains vanish after accounting for queue interference, policy overhead or full drain, or occur only with changed accuracy, reject this explanation.

For a feasible retained set $S$, let $J(S)$ be expected remaining cost to the same endpoint under a specified continuation policy. The marginal value of record $i$ is $J(S)-J(S\cup\{i\})$ less any incremental upkeep outside $J$. Count shared backing once, peak coexistence, invalidation, transfers and leases. Two interchangeable caches can each appear to save the same solve. A path note and its matching contribution may save nothing separately and everything together. Thus neither additive savings nor diminishing returns are general laws. An upstream saving outside the critical path may free capacity yet leave latency unchanged.

A useful relaxation for independent unbiased strata with per-draw variance $v_i$, cost $a_i>0$ and linear influence $s_i$ minimizes $\sum_i s_i^2v_i/n_i$ at fixed $\sum_i a_i n_i$. Differentiation gives $n_i\propto |s_i|\sqrt{v_i/a_i}$ for positive interior allocations. This is cost-adjusted Neyman allocation. Its inverse-count variance model need not hold for randomized prefixes. For shared samples use $s^T\Sigma(n)s$, including signed cross terms. For multiple protected goals consider the worst normalized error with mandatory coverage, legal block counts and systematic floors. Keep planning independent of scored outcomes. Forward columns suit few sources, adjoints few linear goals. Their build, refresh and verification costs can exceed the savings.

[Fan et al. (2024)][mixture] show why sampling for derivatives depends on prior path vertices. [Manifold path guiding][mpg] learns specular chains. Neither supplies a price for obsolete training after an edit. Cao & Irani (1997, *Cost-Aware WWW Proxy Caching Algorithms*) introduced GreedyDual-Size. The [capacity manager][capacity] already discounts recomputation cost per byte by age among unpinned entries. [G4 compute][compute] treats regeneration as an alternative to storage. Revisit persistent learning only if the *same* costly residual recurs across edits after existing allocation, with independent training, broad support and refresh charged. Historical [CP2] selection bias and grazing low-rank failures argue against assuming this.

Use restricted versus elastic results at the same design on the physical 16 GB M2 and stronger hardware separately. Distinguish pressure simulation from a device result and increased residency from increased sample count. A scheduling replay can expose impossible wins or duplicate savings. It cannot observe the contention of a schedule never run. Commission a paired policy comparison only if a frequent avoidable stall remains. Do not infer an optimum from a single capacity curve.

## 5. Measure the error in the change

**Prediction.** On matched interrupted journeys a retained complete base shortens time to sustained trustworthy readings without increasing reversals of the apparent change or error after promotion. Compare the frequency of wrong-sign changes, withdrawals and input stalls over the same requests, including failures. A shorter publication time alone cannot support the prediction. Isolate the wait with the common-plan comparison before interpreting a changed estimator.

For a fixed scene-linear probe let $Y_j$ be the delivered value at an observed current draw and $R_j$ independent truth at the corresponding World, view and support. Set $e_j=Y_j-R_j$. The error in the apparent change is

$$
(Y_j-Y_{j-1})-(R_j-R_{j-1})=e_j-e_{j-1}.
$$

Positive error covariance can make an inaccurate sequence look stable. For fixed truth, the mean squared change error is the sum of the two error mean squares minus twice their cross moment. With noisy references propagate their joint uncertainty too. A shared reference error can cancel in differences while contaminating absolute errors. Report both. Compare sign only when the reference change clears its uncertainty and dark scale. Break correspondence at disocclusion unless an independently matched target exists. Separate lag behind input from error at the displayed pose.

At predeclared draws compare the worst protected absolute error normalized by its own tolerance, including uncertainty. Distinguish first pass from the first pass sustained through the remaining observed milestones. Keep later regressions, withdrawals, missing draws and timeouts. Over a common horizon compare time above tolerance only when observation coverage permits, otherwise report milestone results and unknown intervals. Supersession is a competing outcome, often related to latency. Restricting to completed journeys biases the comparison. Polls cannot establish frame deadlines. A first useful draw, a qualified World and a user's decision to trust a shadow are different endpoints.

[ReSTCV][restcv] addresses temporal estimator noise. [ColorVideoVDP][video] models spatial and temporal visibility under display conditions. Neither measures authoring success. Fixed-grade images and locked takes may later test visibility predictions. Claims about confidence, distraction or better decisions require a separate controlled user study. Static base comparisons cannot qualify live motion.

## What can actually be recovered?

The repository snapshot includes the #647 merge and subsequent qualification infrastructure. Older draft language and donor SHAs in the plans describe their own comparisons. The [execution switch][mode] defaults to resident-integrated on this snapshot. Presence on main establishes neither adoption nor a pass. The [Stage 6b classes][classes] separate contract, statistical, pipeline, physical-device and simulated-pressure evidence.

### Reusable observations and limits

| Record | Reuse directly within the original scope | What would be lost by overinterpreting it |
| --- | --- | --- |
| [Recovered scripts][toy] and [Constructive transport] | Reproduce the coarse-space counterexamples. In the mismatched toy, relaxation 0.5 diverges (radius 1.321), 0.25 contracts (0.415). [Dynamic study][dynamic] reports 0.387% worst indirect error on small lamp steps but 30.9% on a jump after two corrections. | A single unstable setting does not rule out all damping. Kernel timings omit World preparation and presentation. |
| [Brief A][field], [Brief B][flux], [C2 reverse results][reverse] | A found 0/400 repair mismatches in its prototype but 84.6% coverage on the rare-path interval experiment. B's isolated block and mirror gains shrank to about 2× in production comparisons. East distant C2 owned 34/1,035 cells, rejected 967 for no sheet in reach and 34 for an unclear beam. Median queries fell 10,977 → 6,610 while reported time rose 177.71 → 186.02 ms. | The 65.245× variance–time ratio uses just 27 owned cells lit in either arm across the samples. It does not estimate whole-World speedup. The [ledger] records just 345/44,799 Gallery and 68/65,913 Hall sun cells owned in the mounted census. D/E supplied simplified models. See the [synthesis] for differing roughness laws and omitted costs. |
| [Advisor][advisor], [peak replay][peak], [CP2] | Run the peak script with no arguments on its adjacent archive. It reproduces 449 contributing rows in the selected supports and 33/39 missed objectives. CP2 found bias from production-prefix training. Keep the failed controls. | Query cohorts or post-exclusion counters cannot identify ordered photon events. Replacing fluctuations with their observed means diagnoses sensitivity only. Some advisor experiments lack raw data or scripts. |
| [Recovery CP3][cp3] and [ledger] | Group `finalTiming` by World, arm and salt. Eight cold rows per arm give Gallery 25.20 → 30.27 s and Hall 49.72 → 54.92 s to historical lit. B reduced pooled misses but failed timing, move and protected gather peaks. | The summaries cannot recover joint per-goal draws. The roadmap records about 7 GB of local captures and hashes for external D/E material. Verify custody before relying on either. |
| [CP3C rounds][rounds] and [reader][arms] | Of 231 step rows, pair `repair` / `move` by round and salt, `kept` minus `traced`. Eight pairs match fixture, harness, source fingerprints, flux, field noise and terminal summaries. Mean lit difference −2.9425 s, retraced roots 67,217–67,992. | No matched traced Undo or glass move in that subset. Aggregate equality cannot establish support or pixel equality. Historical publication and lit clocks lack independent useful-light truth. Keep the [study exclusions][audit]. |
| [D4], [WS6 statistics][ws6] and [QEI study][qei] | Reuse D4 as a covariance warning and the WS6 rare-event and repeated-look failures as test designs. QEI demonstrated mean/SE replay on 1,071 historical strata and refusal for missing covariance. | Stored-statistic replay has no demonstrated full CP05 judge equivalence. The [store] checks stochastic replicate and seed identity. It cannot restore omitted joint observations. No CP05 verdict inferred. |

### What the remaining checkpoints can decide

Read across the [roadmap] within its existing assignments. Evidence below is prospective where the comparison has yet to run. Reuse only successful independent reference strata that match the exact question. A withheld endpoint remains unknown.

| Question | Natural evidence, including negative cases | Remaining gap and least expensive next test after G4 |
| --- | --- | --- |
| §1 · families and events | 04–05 support, linear reads and independent sensors. 07 ordered paths and per-goal roots. 12 ownership, complements and misses. 13–14 crossed budgets, moving edges, pane, contact, grazing and folds. 15 residual covariance after exclusions. | Compare coverage, cost and error by eligible family including refusals. These sparse cases cannot identify validity intervals or a step-size exponent. Only then consider a local parameter experiment. |
| §2 · maintenance | 07 compatible gains, 08 packed vs FP64 and components, 10 fixed-count repair/fresh, eviction, miss births and Undo, 11 remote dependencies, 16 repaired move, 17 integration. | Join work to independently matched readings only where available. No inference of exact changed area from invalidation. If prediction works, regenerate a narrow chain with truth before trying differential sampling or a correction basis. |
| §3 · provenance | 10 reuse and counterexamples, 11 neutral/proximity/dependency at identical samples, 12 certified domains, 17 isolated versus connected scaling. | Reuse fixtures, evaluators, working solver and readers. Identify which channels actually reach a decision. Matched rediscovery and ablations require new arms even if every engineering comparison passes. |
| §4 · allocation | 06 queue and waste, 08 coexistence, 10 replay and scans, 11 progress and pressure, 15–16 joint residuals, pilot costs, scramble and prefix controls, 17 hardware at fixed design. | Bound achievable saving by exposed delay. A missing counterfactual policy or a new trained guide requires future execution. Skip if the opportunity is small. |
| §5 · delivery | 04 clocks, 06 interruptions, 09 delayed fine work and delayed required source, two looks and full only, 10–11 recovery and demand, 17 and C3 presentation. CP4 locked motion and WS7 final evidence only if authorized and available. | Analyse observed matched milestones first. Missing simultaneous truth cannot be filled from the final image. Reserve dense trajectories, new interruption traces and perception work for separate studies. |

### Three small preservation choices

| Owner and marginal cost | Why preserve it at the point of comparison? |
| --- | --- |
| 09 · copy existing scalars or reference an existing record | [Draw identity][clocks] includes the pass because a version can survive refinement. [Timeline][timeline] records clocks and optional pictures, [picture scoring][pictures] compares graded output to itself. Where the same linear probes are already read at base and final, their values tied to the actual draw reveal overshoot and sign changes that a pass flag or elapsed time loses. No new probe, readback or requirement on quick runs. |
| 10 · two sums of existing durations per matched edit | [Resident repair][resident] already sorts per-source observations and retains edit-level root, page and byte deltas. Both reported times select only sources with a repair hit. All-source sums on matching IDs expose selection and fallback cost without new timers. These elapsed times include mirroring and exclude session setup. They are neither device service nor journey latency. [Gather][gather] already reports its own edit pair. |
| 12 · carry existing grouped counts | [Reverse dispatch][dispatch] counts exclusions by source and reason. The [east probe][probe] preserves them, but its table cannot explain a later shared dispatch. Keep available categories with the comparison and counting unit so a policy exclusion cannot look like failed geometric proof. No per-cell history or new rejection classifier. |

No additions for the other checkpoints. The common scorecard already covers manifests, failed runs, cold/warm state and clock provenance. Rows 12–17 already ask for cost, covariance, attempted and rejected domains and declared amortization. [WS6 statistics][ws6] already requires joint replicates or exact replay. Keep numerical evidence distinct from [small witnesses][witnesses]. For example, W08 exercises production balance but its dense inverse is an oracle, and W09 covers cut and overlap reuse only. Recipe replay cannot reproduce a queue interleaving. Losing a small observation may foreclose an analysis, which is preferable to introducing bulk capture.

## After G4

1. **Freeze the evidence inventory before selecting successes.** Recover the exact tree, generator, reader, manifests, environment, storage and exclusions from each owning PR. Reconcile intended versus observed arms by World, ordered edit and prior state, run, physical support, term, units and reference. Preserve births, deaths, refusals and unavailable values explicitly. Separate independent reference, diagnostic, mounted and simulated claims. Keep historical results at their original heads.
2. **Reduce existing pairs first.** Check actual executed work, coverage and comparable draws. Use complete randomized runs or paired journey rounds as independent units, keeping order, common seeds and interruptions together. Aggregate descendants and zeros by root and combine correlated terms within each of eight independent replicates before linear SE. R8 is one solve. Vary pilots and stochastic exchange across runs for unconditional error. Use whole publications for nonlinear quantities. Rare strata, common references, conflicting support and failed calibration can leave a result unresolved.
3. **Distinguish prediction from intervention.** Report effect sizes, uncertainty, worst losses and missingness by scene and device. Treat the one-hit check as a collapse screen only. Apply WS6 sparse rules (including fewer than 32 positive roots or a root exceeding 1% of absolute total) and carry systematic allowances. A historical association suggests a mechanism. A valid isolated paired intervention supports a claim only on its tested domain. Do not pool unmatched heads, fit a selector to audit outcomes, stop at first passing noise estimate or treat many sensors as independent trials.
4. **Commission only a decisive missing contrast.** Freeze the smallest eligible family, material effect, protected endpoints, multiplicity treatment and stopping rule on development evidence. Use a common pinned implementation with equivalent physical inputs, independent truth, paired randomized order and disjoint held-out sequences for new comparative claims. Count setup and failures. An upper bound below the predicted improvement refutes it on that domain. An interval straddling the threshold is inconclusive. A single false exclusion defeats a universal certificate. Archive negative findings and stop where no material opportunity survives.

[roadmap]: ../../docs/plans/t2-light-and-form/g4-roadmap.md
[synthesis]: ../../docs/plans/t2-light-and-form/g4-synthesis.md
[ledger]: ../../docs/plans/t2-light-and-form/g4-ledger.md
[gain]: ../../apps/editor/src/lib/render/g4/relightable-store.ts
[cut]: ../../apps/editor/src/lib/render/g4/kept-cuts.ts
[solver]: ../../apps/editor/src/lib/render/diffuse/solve.ts
[ADR]: ../../docs/plans/t2-light-and-form/g4-architecture.md
[portal]: https://github.com/mmp/pbrt-v4/blob/b606ad9939ba076952c99e3a1a3e0a5d10f37fd9/src/pbrt/lights.cpp#L1227-L1268
[cv]: https://github.com/mcrescas/mcrescas.github.io/blob/eb36a1cba5539249a1056393ab8b07464bc9180d/publications/primary-space-cv/data/crespo2021primary.pdf
[bern]: https://github.com/mollnn/mollnn.github.io/blob/1d729fd3b6acf365fa0738705e718d121611b9d2/paper/bound_caustics_preprint.pdf
[edge]: https://github.com/BachiLi/redner/blob/f355e8c445b2cba1dd7d75b8e137d736c7270520/README.md
[prb]: https://github.com/mitsuba-renderer/mitsuba3/blob/a000d03bd0a5c2efb0faf085b784ffc5cc488b98/src/python/python/ad/integrators/prb_projective.py
[Constructive transport]: ./constructive-transport.md
[rad]: https://graphics.stanford.edu/papers/rad/
[xu]: https://doi.org/10.1111/cgf.15152
[nicolet]: https://github.com/rgl-epfl/recursive_control_variates/blob/be19f1be3f054f9497eeff97530e1827ad0d8d56/plugins/cv_integrator.py#L58-L78
[restcv]: https://github.com/hercier/restcv/blob/2fa972eca7cf3c02a0e61291daf623e3278e9170/README.md
[usd]: https://github.com/PixarAnimationStudios/OpenUSD/blob/c90657089762f2031ee24a0f253b545c18c53840/pxr/usd/usd/notice.h
[cgal]: https://github.com/CGAL/cgal/blob/207bb5a9dab286ab600d383eec40528d3a8c54b7/Shape_detection/doc/Shape_detection/Shape_detection.txt
[Constructive knowledge]: ./constructive-knowledge.md
[Gallery]: ../../apps/editor/tests/e2e/g4-stage-6b/exhibition.ts
[Hall]: ../../apps/editor/tests/e2e/g4-stage-6b/hall-exhibition.ts
[wings]: ../../docs/plans/t2-light-and-form/g4-synthesis.md#gallery-witnesses
[D4]: https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/d4-qualification/README.md
[diffuse]: ../../apps/editor/src/lib/render/diffuse/types.ts
[mixture]: https://github.com/mollnn/mollnn.github.io/blob/1d729fd3b6acf365fa0738705e718d121611b9d2/paper/conditional_mixture_preprint.pdf
[mpg]: https://github.com/mollnn/mollnn.github.io/blob/1d729fd3b6acf365fa0738705e718d121611b9d2/paper/ManifoldPG_Sept28.pdf
[capacity]: ../../apps/editor/src/lib/render/optics/capacity.ts
[compute]: ../../docs/plans/t2-light-and-form/g4-compute-architecture.md
[CP2]: ./g4-transport-experiments/estimator/README.md
[video]: https://github.com/gfxdisp/ColorVideoVDP/blob/7a5617462c210b9504478e02edd08a46410ebf18/README.md
[mode]: ../../apps/editor/src/lib/render/g4/execution-mode.ts
[classes]: ../../docs/plans/t2-light-and-form/g4-stage-6b.md#51-proofs-and-evidence-classes
[toy]: ../constructive-optics-experiments/README.md
[dynamic]: ./g4-transport-experiments/dynamic/README.md
[field]: ./g4-transport-experiments/light-field/README.md
[flux]: ./g4-transport-experiments/flux/README.md
[reverse]: ./g4-transport-experiments/synthesis/c2-reverse-result.json
[advisor]: ./g4-transport-advisory.md
[peak]: ./g4-transport-experiments/synthesis/score.py
[cp3]: ./g4-transport-experiments/estimator/cp3-runs.json
[rounds]: ./g4-transport-experiments/live-timeline/cp3c-arms.json
[arms]: ./g4-transport-experiments/live-timeline/arms-study.py
[audit]: ../../docs/plans/t2-light-and-form/g4-ledger.md#study-audit
[ws6]: ../../docs/plans/t2-light-and-form/ws6-statistics.md
[qei]: ../../docs/qa/qei/experimental-efficiency.md
[store]: ../../tools/qualification/evidence-store.mjs
[clocks]: ./g4-transport-experiments/live-timeline/timeline-clocks.mjs
[timeline]: ./g4-transport-experiments/live-timeline/live-timeline.mjs
[pictures]: ./g4-transport-experiments/live-timeline/timeline-pictures.py
[resident]: ../../apps/editor/tests/e2e/g4-stage-6b/gpu-photons/resident.ts
[gather]: ../../apps/editor/tests/e2e/g4-stage-6b/gpu-photons/kept-gather.ts
[dispatch]: ../../apps/editor/src/lib/render/g4/reverse-gather-dispatch.ts
[probe]: ./g4-transport-experiments/synthesis/c2-reverse.ts
[witnesses]: ../../tools/qualification/witnesses/physics-witnesses.mjs
