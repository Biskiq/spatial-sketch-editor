# WS6-correct · Reconstruction and bandwidth

This is the numerical contract for the reconstruction slice. It resolves [B8](./g4-stage-6b-adjudication.md#packet-b--production-scale-reconstruction)
under the later [WS6 candidate decision](./g4-stage-6b.md#6-workstreams) and
[revised measurements §8](../../qa/g4-stage-6b/ws6-measure/README.md#8-engineering-implications-for-ws6-correct--ws5-dependencies).
Keep spatially varying Neumann diffusion. Use a deterministic bandwidth that **decays
to zero**. Retire production selection by patch disagreement. Neither smoother agreement
nor a pilot risk estimate certifies the continuous field.

## Frozen operator

In `apps/editor/src/lib/render/g4/receiver-bandwidth.ts` add a separate production recipe
`ws6-neumann-1`. Preserve the Stage 2b and WS6-measure comparators including their floor.
No per-gain or presentation input. Key the numerical operator by recipe, full topology
and metric/barrier revision, projected radii and count below, solver settings, lane ordering
and arithmetic version. Keep source IDs and committed ranges in the enclosing field identity.

1. For each measured leaf i take actual area Aᵢ in m², nominal world side hᵢ in m and
   sᵢ = min(hᵢ, √Aᵢ). All must be finite and positive. A covered sliver retains its true area
   in the mass matrix. Do not turn the nominal tile into its integration support.
2. On the permeable face graph take bᵢ = minⱼ 2^dist(i,j) sⱼ with unweighted hop distance,
   including i itself. Multi-source Dijkstra starts at keys (sᵢ, canonical index) in an indexed
   min-heap. Pop i and decrease every neighbour j to min(bⱼ, 2 bᵢ). This gives the largest
   minorant satisfying the factor-two neighbour bound, without inflating any sliver. Precompute
   once per topology. Cost O((L+F) log L) for L leaves and F subfaces, b in Float64[L] and
   heap and inverse positions in Int32[L] each. Use a negative position for finalized cells.
3. At each complete publication milestone take N, the **minimum cumulative committed production
   root count** over the source strata of the frozen measurement plan, summing R replicates within
   each stratum. Count misses. Include residual contributors before bucketing and retain membership
   even when a gain becomes zero. Structural zeros outside the plan do not contribute. A required
   stratum with no committed roots blocks reconstruction. N must be a positive safe integer.
   Never use successful hits, pilot counts, future budgets or counts per replicate.
4. Set rᵢ = bᵢ (1 + N/1000)^(-1/6) metres, nominal disk area πrᵢ², nominal per-axis variance rᵢ²/4.
   This uses the merged scale, removes the 0.5h floor and takes a conservative common count to
   share the operator across strata including low-count ones. It is a regularization schedule.
   The sixth-root law follows by balancing smooth-interior squared bias proportional to r⁴
   against variance proportional to 1/(Nr²). Neither that continuum approximation nor the
   disk variance describes a clipped boundary exactly. At fixed finite mesh the conductances
   decay as N^(-1/3), so the operator tends to identity as all source counts increase.
   Projection error remains. More roots on only one source need not change r.
5. In `receiver-reconstruction.ts`, use one cooperative FV graph in canonical leaf order and
   reuse its PCG workspace sequentially. Explicitly permute by ID once if mesh ordering differs.
   Take M = diag(A), Lg the positive graph Laplacian. For each permeable subface ab add
   g = ((rₐ² + rᵦ²)/16) × length/(dₐ+dᵦ) to its pair, in m², using actual common intrinsic
   length and positive centroid-to-face distances in metres, diffusivity one. Barriers and
   exterior have zero conductance. Reject invalid geometry or nonpositive/nonfinite computed
   permeable weights. Sum repeated subfaces. Four times solve
   (M + Lg/4) x_next = M x using the previous x as initial guess. Start from complete
   historical extensive sums divided once by count and area at base gain. Apply independently
   to each compatible lane and to statistical replicates with the **same pooled** operator.
   Never smooth an earlier reconstructed field again or sum smoothed milestones.

The matrix is symmetric positive definite by the positive diagonal mass and nonnegative
edge energy. Its inverse preserves nonnegativity by the minimum principle. Multiplication by
one on the right and by the all-ones row on the left gives constant reproduction and
component area conservation, respectively. This applies to the mathematical solve. For
finite precision take the four steps on each connected component at once, as
(I+D)⁻⁴ = Σ C(k+3,3) Bᵏ/(1+τ)^(k+4) with D = M⁻¹Lg/4, τ = max Dᵢᵢ and B = τI − D ≥ 0, cut where
the proven rest leaves a residual below 1e−15. No term is negative, so nonnegative light stays
nonnegative. Recompute the residual of the four steps explicitly for every lane and accept it at
≤1e−12 times RHS infinity. Where that fails or the series needs more than 64 terms, solve each
step with Jacobi PCG, relative infinity tolerance 1e−12, absolute 1e−15,
iteration cap max(100,min(2000,4L)) per step and explicit recomputed residual infinity
≤1e−8 times RHS infinity per step. Normalize each nonzero RHS and equivalent initial
guess by RHS infinity for the solve and undo the scaling before the next step. All-zero
RHS gives zero. Require finite iterates and component absolute mass drift ≤1e−8 times
max(1e−30,Σ Aᵢ |x_initial,i|), using compensated sums. For nonnegative lanes retain
the merged negative-roundoff test at −1e−9 max(1,‖x_final‖∞). Record the minimum and
drift, never rectify signed lanes or clamp failures. A negative physical total, even inside this diagnostic band, must be re-solved to nonnegative precision or withheld before publication. Refuse on breakdown, cap exhaustion,
non-finite scaling or failed checks. Cancelled or failed work cannot replace a coherent
generation. An identity control is for qualification only. A gain edit recombines the
same stored lane values. A fresh PCG run on a combined RHS need only agree within measured
solver error.

```text
freezeGraph(topology, N)
for each base source i, lane k and pooled or replicate scope t:
    x = F[i,k,t] / (A * committedRoots[i,t])     # elementwise
    for each connected component C:
        for step in 1..4:
            rhs = M_C * x[C]
            scale = max(abs(rhs))
            if scale == 0: require all x[C] == 0, then break
            z = PCG(M_C + Lg_C/4, rhs/scale, initial=x[C]/scale)
            require success and recomputed residual within guard
            x[C] = scale * z
        check finite, mass and applicable positivity before consuming C
    stream x to retained field or replicate functional, then recycle scratch
```

The residual bucket can combine normalized raw densities only under this same
frozen operator. Follow the retention slice's fixed ordering for roundoff parity.
Never give the combined bucket a synthetic count or sum variances across its cells.

In `caustic-producer.ts` delete the dual reconstruction, `patchRelativeL1` selection and
identity fallback on solve failure. Replace the selected/bound report with operator key,
N, min/max r, mass and solver diagnostics and resolution/convergence status. Keep 0.08 as
the physical L1 gate in qualification. Update `stage-6a-producer.test.ts`, the 6a report,
WS4b fixtures and the historical WS6-measure report reader together. Preserve the legacy
comparison as test code and its pinned baseline evidence. Use the shared WS5 clock for graph
passes, heap operations, PCG reductions and checks. Checkpoint within long rows and across
lanes. Store a single radius vector and one graph per simultaneous operator. Matrix-vector
work is O(L+F) per iteration per lane. Do not materialize a dense kernel or covariance.

## Replicate-SURE derivation

Condition on frozen geometry, proposals and allocations. Let Y be the mean of R equal
independent pilot blocks totalling P IID roots, μ its expectation and Σ a single-root
covariance. Estimate Σ by C = (P/R) times the unbiased sample covariance of **block
means**. For a fixed linear smoother S, D = S−I and diagonal covered-area metric W,
an unbiased estimate of the expected integrated squared error against μ for a fresh
N-root mean under that same law is

```text
risk(S) = ‖D Y‖²_W − tr(W D C Dᵀ)/P + tr(W S C Sᵀ)/N.
```

Indeed the first term contains the squared smoothing bias plus tr(W D Σ Dᵀ)/P.
For P = N the correction becomes (2 tr(W S C) − tr(W C))/N. This identity needs
finite second moments, with no Gaussian or homoscedastic assumption. A region mask
can zero rows of W but S must still act through its whole graph. Compute either trace
by applying D or S to every centered replicate vector and summing weighted squared
norms times (P/R)/(R−1). This includes splitting and between-cell correlations.
Independent source strata require separate covariance terms with their own P and N
and squared gains. Training that changed the proposal cannot double as this pilot.

Minimizing the estimate on the pilots biases the reported minimum downward. Independent
production removes selection on production noise but still inherits random smoothing
bias. A fitted S needs fresh verification, and at fixed P the estimated squared bias
may even be negative as N increases. Local fits also change neighbours through the
inverse. Independent per-region minima need not minimize the resulting joint risk.
An externally imposed envelope shrinking to zero cures the asymptote but cannot turn
an L2 criterion on cell averages into a peak, width or continuous L1 guarantee.

## Discriminator and decision

Run `node reconstruction.mjs > reconstruction.json` in
[the experiment directory](../../qa/g4-stage-6b/ws6-correct/).
The [instrument](../../qa/g4-stage-6b/ws6-correct/reconstruction.mjs) and
[results](../../qa/g4-stage-6b/ws6-correct/reconstruction.json) use no production
imports. A unit-flux 2 cm σ Gaussian and an 8 cm hard square occupy separate 32×32
grids of 5 mm cells. The Gaussian is normalized on the finite domain. Nine diagonal
alignments shift both coordinates by k/16 cells, k = 0…8. Each has twelve trials
with independent pilot and evaluation counters and a shared prefix across N.
Each root deposits into one cell according to mass p. Thus Σ in flux coordinates
equals diag(p)−ppᵀ. The experiment targets reconstruction after useful hits. It
does not model the time to obtain them.

For each target N, fit on 8×1,024 fresh pilot roots drawn from the same law as the
evaluation roots. The cheaper deterministic comparators receive the same N evaluation
roots. Pilot expense is extra for SURE. Treat each fixture as a single region.
Use the orthonormal cell-centred cosine basis U, where the exact Neumann eigenvalue
on mode (u,v) is

```text
s = [1 + (r/h)² (4 − 2 cos(πu/32) − 2 cos(πv/32))/32]^(-4).
```

Estimate diag(U C Uᵀ) from transformed pilot replicates, which includes every spatial
covariance term. Search r/h on [0,2] with grid step 1/32 then 22 ternary contractions
around the best grid point, keeping the lowest score visited. This is a numerical
minimization with no global optimum claim. For each chosen S the conditional normalized
risk against exact cell means equals
(‖Dp‖² + Σₖ sₖ² (UΣUᵀ)ₖₖ/N)/‖p‖². The result file gives these bias and variance
terms separately from the estimated risk. The `diagonal` comparator drops the spatial
off-diagonals. It gives similar results on these multinomials. This does not make
the shortcut general. For a two-cell equal split with random common magnitude and
unit variance on each cell, Σ is all ones. Exact output variance summed over cells
is 2 for any symmetric constant-preserving two-cell smoother. The diagonal shortcut
gives 1 + s_contrast², strictly smaller under nonzero smoothing.

Continuous L1 uses exact overlap on the square and 12² midpoint samples per cell
on the Gaussian with 64-point per-axis midpoint masses. Doubling the L1 quadrature
on the first trial of every phase changed it by at most 0.016 percentage points.
This is a sensitivity check. The independently generated qualification references
and their uncertainty still apply. Values below are **means over trials and phases**
in percent. They distinguish choices, without certifying any gate.

| Fixture | Evaluation roots | Identity | Merged schedule | Unfloored, selected | Pilot SURE | SURE capped¹ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Gaussian | 32,768 | 11.63 | 10.76 | 10.76 | 9.12 | 9.89 |
| Gaussian | 262,144 | 8.25 | 8.13 | 8.17 | 8.13 | 8.08 |
| Gaussian | 2,097,152 | 7.70 | 7.69 | 7.69 | 7.83 | 7.69 |
| Square | 32,768 | 14.20 | 14.15 | 14.15 | 14.34 | 14.31 |
| Square | 262,144 | 10.20 | 10.67 | 10.47 | 10.38 | 10.38 |
| Square | 2,097,152 | 8.76 | 9.52 | 8.96 | 8.80 | 8.80 |

¹ Clip the fitted r/h to (1+N/32768)^(-1/6). The file also compares that envelope
alone (`decay`) and its square (`fast`). At 32,768 the former improves Gaussian L1 to
9.89% but worsens square L1 to 14.60%. At 262,144 the square reaches 11.27% under
that envelope. The faster schedule changes late results little and sacrifices
the smooth-interior decay law.

The fitted smoother reduces early Gaussian variance. At 2,097,152 the Gaussian
mean fitted radius is still 0.741h with a maximum of 1.83h. Its average estimated
minimum risk is −0.000140 versus actual 0.000242. The selected schedule gives
0.0000895 (squared bias 0.000000719, variance 0.0000887), and mean noise-free
peak loss including projection of 1.18% versus 2.30% for SURE. On the hard square
SURE wins a small late advantage over the selected schedule. Even identity has
13.11% worst-phase mean L1. Resolving that edge requires smaller leaves.

Keep the deterministic sixth-root schedule because it retains the merged
first-update behaviour, reduces persistent leakage relative to the merged floor,
and avoids extra fitted-operator solves and selection noise. The capped comparator
buys little settled improvement on these examples. This decision leaves open
the empirical possibility that much larger pilots could make SURE competitive.
Reopen only on evidence of an unmet settled gate specifically attributable to
kernel bias or variance, or an independently verified reduction in cost to the
same worst-phase gates including pilot, memory and repeatability costs.

## Acceptance for this slice

- K after geometry and replay contracts land. Check constants, signed component mass,
  positivity, disconnected barriers, slivers and hanging subfaces, invalid areas,
  iteration exhaustion, mid-row cancellation, and exact cached replay under the same
  frozen source order. On the regular grid compare unit impulses at centre and boundary
  with the cosine formula at all three budgets. Require maximum absolute difference
  ≤1e−8 of input infinity norm. Include the same tolerance against dense FP64 direct
  solves for small irregular meshes. Measure actual impulse displacement and second
  moments from normalized output flux. Mark the formula r²/4 as nominal near seams.
- S on the integrated path. Reuse the WS6-measure five signed terms and continuous
  metric on identical clipped supports and count-specific operators for all arms.
  Repeat the Gaussian phase and shifted-edge controls and compare against identity,
  including the worst alignment. Decreasing patch disagreement must never release a
  failed spatial gate. Require the full qualification matrix including lens and
  independent references before any settled accuracy claim.
- P and D after producer integration. Trace one graph construction per operator
  generation, no identity shadow field, no changed operator reused after a milestone,
  no selection on output samples. Faulting one source or statistical lane aborts the
  whole pending generation. Existing WS3 publication and WS5 clocks own all transitions.
