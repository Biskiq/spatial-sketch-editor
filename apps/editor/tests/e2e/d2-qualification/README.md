# D2 architectural multigrid qualification

D2 ([transport.md](../../../../../docs/plans/t2-light-and-form/transport.md#d2--architectural-multigrid-as-a-guarded-acceleration))
adds a bounded aggregation hierarchy, a guarded coarse correction and a bounded
transfer-row compression to D1's frozen fine operator. It does not change the
published product: every accepted correction is checked on the original reciprocal
operator, a refusal costs one plain D1 sweep, and the default remains the
conventional producer because no measured regime won on this programme.

## What landed

- `hierarchy.ts` — four connected aggregation arms at matched dimension:
  `geometric` (normal, contiguity and strong edges of S), `graph` (greedy exchange
  normalized by area, ID ties), `room` (Room/alcove container seeds) and
  `constructive` (surface-role and Room/alcove seeds, split at weak measured
  exchange and at a resolvable signed residual dipole). No label joins across
  unverified geometry, and no aggregate contains two opposite sides.
- **Coarse operator.** `A_c = R A P` with piecewise constants, `R = Pᵀ diag(area)`
  and `A = I − diag(ρ)F`, assembled from the current per-patch albedo and the
  frozen fine edges per channel. The directed blocks stay directed: with unequal
  albedo `(J,K)` and `(K,J)` are different transfers and are never merged. Coupling
  inside an aggregate is kept and subtracted from that aggregate's diagonal, so the
  bottom system is `(I − M)u = R r / m` with
  `M_JK = Σ_{i∈J,j∈K} a_i ρ_i F_ij / m_J`. The bottom is solved by pivoted dense LU;
  a poor pivot or a non-finite entry refuses the correction.
- **Factorization identity.** A factor is cached only under the operator prefix,
  the **final** refined basis (count and pool, so a residual dipole split changes
  the key) and the exact albedo bits.
- `multigrid.ts` — one cycle = one D1 sweep, restricted residual, coarse solve,
  prolongation `d`, a guarded step `α = clamp(〈r,v〉_area/〈v,v〉_area, 0, 1)` from
  `v = A d` on the frozen fine operator, and one post-sweep. The correction is
  accepted on **its own** exact residual `r − α v`; the post-sweep cannot make it
  look good. A zero denominator, non-finite or ineffective step, a rounding-floor
  residual, a non-reduction, a negative or non-finite published value, or a
  residual increase restores a coherent state and spends one plain sweep. All fine
  sweeps (pre, post and fallback), all rejected corrections by reason, and every
  actual factorization are counted.
- `compress.ts` — the donor's adaptive tree cut with area-weighted child means,
  `W·TV(p,a)` node bounds, exact leaves for short rows, `Σ|ΔW|·max|B|` weight
  quantization, and one `O(P+K)` tree-mean matvec. It is a **diagnostic only**: the
  cut estimates `α` and the accepted step always uses the exact fine matvec, so a
  cut error cannot change the published solution.
- `DiffuseOptions.multigrid`, `mgTarget`, `mgBudget`; `work.hierarchy`,
  `solve.multigrid`, `memory.multigrid`; a `'hierarchy'` work phase. No new label
  or quality path exists: a refused cycle never makes a product provisional.

## Numerical discriminators

`coarse.test.ts` independently assembles the dense Galerkin reference
`(R A P)/m` from the frozen fine system on ten unequal patches (0.25–3 m²), with
heterogeneous per-channel albedo (0.04–0.99) and strong exchange inside aggregates.
Every channel entry of the production dense matrix and of the published CSR +
diagonal matches that reference to 1e-12. The test also proves the directed blocks
are nonsymmetric, that the diagonal equals `1 − internal/m` for groups that
recirculate, that a matrix with diagonal one fails by more than 1e-3, and that a
non-finite albedo refuses the factor.

`guard.test.ts` limits a solve to exactly one cycle. It reproduces the pre-sweep
and the coarse direction independently, computes `‖r − α v‖/‖r‖`, and checks that
the cycle's `accepted`, `reduction` and `worstIncrease` agree; the published `x`
is exactly the pre-sweep + `αd` + the post-sweep. A solved system at the rounding
floor refuses, spends one fallback sweep and leaves a coherent state.

`factor.test.ts` reuses a factor for the exact basis and albedo, misses after one
albedo bit changes, and proves a residual dipole split changes the key and the
operator (so a stale hit would solve the wrong system). A `solve`-level case with
equal albedo and different residual partitions misses, and repeating the same
partition hits.

`hierarchy.test.ts` checks matched dimension, verified connectivity, opposite
sides, the semantic divider, the room container, determinism and multi-level
termination. `compress.test.ts` replays the recorded three-patch tree cut — the
zero-mass sibling, exact constant exitance, the `¼ = W·TV` spike bound, short
rows, quantization — and a corrupted cut cannot change the published solve
bit-for-bit.

## Hall measurements

Four-room staggered-door chain, 1,484 patches, 64 rays, balance projection, CPU
optical worker, Apple M-series. `d2-hall.heavy.test.ts` writes
[`evidence/d2-hall.json`](./evidence/d2-hall.json). Cold solves at tolerance 1e-6
after one unmeasured warmup; median (min–max) of three paired runs. Timings on this
machine vary by several milliseconds between runs, so only differences outside the
ranges are meaningful.

| Arm | Coarse | Fine sweeps | Cycles | Solve ms (min–max) | NRMSE vs D1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| off | — | 17 | — | 24.6 (23.9–25.7) | — |
| geometric | 74 | 16 | 8 | 27.8 (25.2–36.7) | 2.2e-7 |
| graph | 113 | 16 | 8 | 25.0 (24.7–31.1) | 2.2e-7 |
| room | 64 | 16 | 8 | 24.2 (23.7–25.3) | 2.3e-7 |
| constructive | 105 | 16 | 8 | 34.9 (28.6–41.1) | 2.0e-7 |

All arms converge at D1's status and quality. The corrected coarse correction is
much weaker than the previously recorded one: an accepted cycle removes only
0.6% of the area-weighted residual (`reduction` 0.9935–0.9938), so the two fine
sweeps in every cycle do almost all the work while the cycle also pays a fine
matvec, the coarse solve and the construction. Room's median is 0.4 ms below
D1's and graph's 0.4 ms above, both inside D1's range; geometric and constructive
ran slower at the median. No arm shows a net benefit outside the timing range.

At the requested target of 64 the achieved dimensions are geometric 74, graph 113,
room 64 and constructive 105. At the graph arm's connected-component floor of 113
every arm lands on 113. The target lane is reported for dimension, not for
ranking: its single-run times are noisier than the paired Hall lane.

## Bright sealed-room discriminator

The original high-coupling discriminator, rerun on the corrected operator: a
4 × 3 × 5 sealed room (376 patches) at ρ = 0.95, one point light, patch 0.5, 64
rays, target 32 and tolerance 1e-9. The conventional arm is the matched control on
the same scene, sources and stopping rule; the median of two runs is reported.

| Arm | Coarse | Fine sweeps | Cycles | Reduction | Solve ms | Relative to off |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| off | — | 209 | — | — | 58.5 | 0 |
| geometric | 32 | 20 | 10 | 0.806 | 15.6 | 4.1e-10 |
| graph | 32 | 20 | 10 | 0.878 | 15.4 | 4.1e-10 |
| room | 32 | 20 | 10 | 0.863 | 15.6 | 4.1e-10 |
| constructive | 34 | 20 | 10 | 0.848 | 26.5 | 4.1e-10 |

All corrections were accepted (`attempted: 10`, `accepted: 10`,
`rejectedSweeps: 0`) and no accepted step increased the fine residual. This lane
is positive; it does not by itself establish a net benefit at Hall scale, where
the same arms show no net benefit outside the timing range.

## High-contrast warm repaint

Room 1 is bright (ρ ≈ 0.95) and rooms 2–4 are dark (ρ ≈ 0.07); the repaint turns
room 1 dark through a stale warm start. Both arms keep the same patch set, operator
and receiver rows, and cast **0 exchange rays**. Four rounds; in each round both
engines are cold-solved against the same world, then the warm repaints are timed in
alternating order on that same cold state. The table reports the median of the
paired rounds; the paired deltas are `geometric − off`. Tolerance 1e-7.

| Arm | Warm sweeps | Cycles | Attempted | Accepted | Refused | Warm solve ms | End-to-end ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| off | 4 | — | — | — | — | 17.5 | 39.4 |
| geometric | 4 | 2 | 2 | 0 | 2 | 17.7 | 47.9 |

Median paired deltas: warm solve −0.1 ms (equal), end-to-end +7.0 ms. The geometric
hierarchy is reused (`built: false`) and the factorization is recomputed for the
new albedo. Both corrections were refused as an inadmissible/ineffective step
(`refusedStep: 2`), so the cycle fell back to D1 sweeps and then stopped; the work
counters report `attempted: 2`, `acceptedSweeps: 0`, `rejectedSweeps: 4`, which
reconciles with `fineSweeps: 4`. Receiver luminance agrees with the conventional
warm repaint to 2.8e-10 NRMS. This is the expected honest outcome of the corrected
operator: on a nearly settled repaint the coarse direction is not worth its cost,
and the guard refuses it instead of publishing it.

## Compression diagnostic

Budget 1, 4 and 16 packed entries per row on the geometric arm at 1e-6:

| Budget | Entries | Leaf visits | Construction ms | Cut ms | α error | Identical solve |
| ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 756 | 1.35 M | 159.3 | 2.39 | 0.3925 | yes |
| 4 | 3,024 | 2.71 M | 171.4 | 0.74 | 0.3925 | yes |
| 16 | 12,096 | 10.75 M | 325.8 | 1.02 | 0.3925 | yes |

The cut never forms an accepted proposal: `mode: 'diagnostic'`, `proposal: false`.
The `α` estimate differs from the exact one by up to 0.3925, so it cannot replace
the guard's exact fine matvec; the published solutions are bit-for-bit identical
to the flat solve and the sweep count and residual are unchanged. Construction
dominates. This lane establishes the construction cost and approximation error of
the diagnostic cut. It is not a general negative result for compressed
acceleration: no compressed proposal was qualified, accepted or timed end to end.
Compression stays a Laboratory diagnostic, not an accelerator.

## Retention

The hierarchy is retained with the engine state and rebuilt only when the operator
generation or the target changes; a repaint reuses it (`built: false`). The
hierarchy and factor cache are in the retained byte ledger; the transient cut plan
is reported in `solve.multigrid.compression.bytes`. The Hall retained
7.99 MB with the geometric hierarchy against 7.61 MB for D1 (+5%); peak 8.39 MB
against 8.02 MB. The high-contrast repaint peaks at 16.4 MB because the previous
epoch's retained state coexists with the next one. A bottom above 128 unknowns is
refused without allocating its dense LU.

## Adversarial qualification

| Case | Where | Result |
| --- | --- | --- |
| coarse operator entries | `coarse.test.ts` | every entry matches an independent dense `R A P` on unequal areas, heterogeneous albedo and internal exchange; directed blocks and the internal diagonal are checked separately |
| stale bright-to-dark repaint | `engine.test.ts`, high-contrast lane | 0 exchange rays, hierarchy reused, settles to the cold answer within 2e-4 relative; no accepted step increased the fine residual |
| hidden windows / remote coupling | Hall chain, staggered doors | arms match D1's remote luminance to 2.9e-7 NRMS; no accelerator bypasses measured exchange |
| unequal areas and albedo | `engine.test.ts` | 96 patches with 0.25 m and 2 m cards, ρ 0.04–0.98; matched to 1e-4 and total injected area linear |
| sealed components | `discriminator.test.ts`, D1 solver suite | disconnected components never share an aggregate; lossless withholding is unchanged |
| bright sliver | `engine.test.ts` | 0.25 m, ρ 0.98 card; finite, nonnegative, matched |
| incorrect coarse operator | `discriminator.test.ts` | stale, crossed and NaN coarse directions never increase the measured residual |
| noisy fine samples | `discriminator.test.ts`, `engine.test.ts` | 8% perturbation and 16-ray samples: no increase; refusals fall back to D1 |
| factor reuse across equal albedo | `engine.test.ts`, `factor.test.ts` | a repeat hits; a repaint misses; a dipole split changes the key |
| digest collision | `factor.test.ts` | two distinct 12-patch, four-aggregate partitions with the same digest and albedo factor separately; each returned matrix matches its own uncached `R A P` |
| refused-cycle work | `guard.test.ts`, heavy evidence | `attempted` counts formed corrections; `acceptedSweeps + rejectedSweeps = fineSweeps`; a rounding refusal reports 2 rejected sweeps and 0 attempts |
| refused-cycle timing | `guard.test.ts` | `cycleMs` spans the whole attempted cycle, including the pre-sweep, coarse work and guard; a refused cycle is not timed as its fallback sweep alone |
| warm-repaint timing | heavy lane | both arms cold-solved and timed in alternating order per round; paired solve and end-to-end deltas reported |
| bright sealed room | heavy lane | 376 patches, ρ 0.95, 1e-9: every arm 2.2–3.8× faster than the matched conventional control at 4.1e-10 relative |
| unstructured Hall | Hall chain | 1,484 patches, all arms converged and matched |

## Limitations

- One machine, one Hall chain, one repaint fixture and one bright sealed room. The
  timings vary by several milliseconds; the negative Hall/repaint result is "no net
  benefit outside the ranges", not a precise ranking. The bright-room positive comes
  from a different fixture; neither result alone is a general acceleration claim.
- The coarse correction is weak on this Hall with the true Galerkin operator. That
  is a measured property of piecewise-constant aggregation here, not a proof that
  no other hierarchy could help.
- The dipole split runs once per solve on the bottom level, using the warm-start
  residual; it is not re-run per cycle. It is demonstrated on the six-room
  counterexample shape and in `factor.test.ts`, not on an authored alcove in the
  Hall fixture.
- The `room` arm uses containers the role table provides. Production roles name a
  room for floor/lid/soffit faces and a wall by its own id, so the arm is a
  coarse-container grouping, not a guaranteed one aggregate per room.
- Compression is a diagnostic only; its construction cost and `α` error are
  measured, and it has no accepted production use. That is not a general negative
  result for compressed acceleration: no compressed proposal was qualified,
  accepted or timed end to end. FP16 packing is not used (weights stay FP32).
- WebGPU projection and iteration remain D1's deferred obligation; D2 runs on the
  CPU worker on both backends.
- G3 and E3 optical interfaces are unchanged. D3 sampling, D4 assembly response and
  I1 scheduling are untouched.

```sh
cd apps/editor
npx vitest run --config vitest.fast.config.ts tests/e2e/d1-qualification tests/e2e/d2-qualification
npx vitest run --config vitest.heavy.config.ts tests/lib/render/diffuse/d2-hall.heavy.test.ts
```
