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
  unverified geometry, and no aggregate contains two opposite sides. The coarse
  operator is `A_c = R A P` from the current `ρ` and the frozen fine edges, per
  channel; rows are normalized by aggregate mass; the bottom is pivoted dense LU.
  A poor pivot refuses the correction, and a factorization is cached only under an
  exact operator, basis and albedo identity.
- `multigrid.ts` — one cycle = one D1 sweep, restricted residual, coarse solve,
  prolongation `d`, a guarded weighted step `α` from `v = A d` on the frozen fine
  operator, and one post-sweep. A zero denominator, non-finite direction,
  ineffective step, negative published total, or residual increase reverts to the
  pre-cycle state and one plain sweep; three refusals disable the accelerator.
- `compress.ts` — the donor's adaptive tree cut with area-weighted child means,
  `W·TV(p,a)` node bounds, exact leaves for short rows, `Σ|ΔW|·max|B|` weight
  quantization, and one `O(P+K)` tree-mean matvec. Compression only proposes a
  step; the exact fine operator verifies and settles it.
- `DiffuseOptions.multigrid`, `mgTarget`, `mgBudget`; `work.hierarchy`,
  `solve.multigrid`, `memory.multigrid`; a `'hierarchy'` work phase. No new label
  or quality path exists: a refused cycle never makes a product provisional.

## Numerical discriminators

`discriminator.test.ts` replays the approved four-patch edit
([`edit-correction.py`](../../../../../broad-research/constructive-optics-experiments/edit-correction.py)):
areas 1, 1.4, 1, 0.6; old ρ 0.98; new ρ 0.22, 0.5, 0.92, 0.35. The warm-start
identity `exact = prior + A⁻¹r` holds to 1e-12. The current coarse operator reduces
the frozen fine residual; the stale coarse operator, the unrelated crossed
partition and an all-NaN direction never increase it. A synthetic noisy operator
(8% relative perturbation, 12 patches) is also non-increasing. `hierarchy.test.ts`
checks matched dimension, verified connectivity, opposite sides, the semantic
divider, the room container, determinism and multi-level termination.
`compress.test.ts` replays the recorded three-patch tree cut: a zero-mass sibling
is dropped, constant exitance is exact, the `(0,1,0)` spike attains the `¼ = W·TV`
bound, short rows are exact, a coarse quantizer increases the reported bound, and
the settled cut row (0, ½, ½) differs from the fine (0, ¾, ¼) — compression cannot
replace the reciprocal operator.

## Hall measurements

Four-room staggered-door chain, 1,484 patches, 64 rays, balance projection, CPU
optical worker, Apple M-series. `d2-hall.heavy.test.ts` writes
[`evidence/d2-hall.json`](./evidence/d2-hall.json). Times are the best of three
paired runs at tolerance 1e-6; a single run per arm for the other lanes.

| Arm | Coarse | Fine sweeps | Cycles | Solve ms | vs D1 |
| --- | ---: | ---: | ---: | ---: | --- |
| off | — | 17 | — | 24.0 | — |
| geometric | 74 | 16 | 8 | 30.4 | +27% |
| graph | 113 | 16 | 8 | 34.4 | +43% |
| room | 64 | 16 | 8 | 34.9 | +45% |
| constructive | 105 | 18 | 9 | 34.4 | +43% |

Matched coarse dimension (all four arms at 113 unknowns) does not change the
ranking: geometric 34.5 ms, graph 35.2 ms, room 33.3 ms, constructive 37.7 ms
(18 sweeps), against D1's 24.0 ms. Receiver luminance agrees with D1 to 2.0–2.9e-7
NRMS; every arm converged with the same status and quality.

At the loose tolerance 1e-4 D1 uses 11 sweeps and the arms 12, with solve times
inside run-to-run noise (23–33 ms for the arms, 27–38 ms for D1): no benefit
either way. The high-coupling regime (376 patches, ρ = 0.95,
tolerance 1e-9) is the promotion candidate and still loses: D1 209 sweeps in
72.5 ms, geometric 196 sweeps in 91.1 ms, graph 196 in 95.1 ms, room 202 in 102.9 ms,
constructive 200 in 107.1 ms. A cycle reduces the area-weighted residual to 0.19
of its value in the open Hall and to 0.81 in the bright room; the coarse correction
works, but two fine sweeps per cycle plus an extra fine matvec and the construction
cost more than the sweeps they replace at this scale.

**Negative crossover.** D2 is not promoted. The default stays `off`; the arms are
an explicit accelerator. The constructive grouping did not produce a net Hall
benefit, and at target 64 it did not reach the requested dimension (105 unknowns);
only geometric and room reached their target. At the graph arm's connected-component
floor of 113 the comparison is dimension-matched, as above.

## Adversarial qualification

| Case | Where | Result |
| --- | --- | --- |
| stale bright-to-dark repaint | `engine.test.ts` | 0 exchange rays, hierarchy reused, settles to the cold answer within 2e-4 relative; no accepted step increased the fine residual |
| hidden windows / remote coupling | Hall chain, staggered doors | arms match D1's remote luminance to 2.9e-7 NRMS; no accelerator bypasses measured exchange |
| unequal areas and albedo | `engine.test.ts` | 96 patches with 0.25 m and 2 m cards, ρ 0.04–0.98; matched to 1e-4 and total injected area linear |
| sealed components | `discriminator.test.ts`, D1 solver suite | disconnected components never share an aggregate; lossless withholding is unchanged |
| bright sliver | `engine.test.ts` | 0.25 m, ρ 0.98 card; finite, nonnegative, matched |
| incorrect coarse operator | `discriminator.test.ts` | stale, crossed and NaN coarse directions never increase the measured residual |
| noisy fine samples | `discriminator.test.ts`, `engine.test.ts` | 8% perturbation and 16-ray samples: no increase; refusals fall back to D1 |
| unstructured Hall | Hall chain | 1,484 patches, all arms converged and matched |

## Compression

Budget 1, 4 and 16 packed entries per row on the geometric arm: 15.1, 60.5 and
241.9 KiB of cuts; 1.35, 2.71 and 10.75 million leaf visits; 178, 198 and 321 ms of
construction. The estimated α differs from the exact α by up to 0.633 because the
cut is a proposal, so the exact fine matvec is still required and the estimate
cannot replace the guard. Fine sweeps, fine residual and settlement are unchanged
(12 sweeps, 1.341e-3); solve time is 29.7 / 29.0 / 24.5 ms against 29.5 ms flat, so
the best case is inside the run-to-run noise and construction dominates. The
compression is retained as a measured negative, not as a default path.

## Retention

The hierarchy is retained with the engine state and rebuilt only when the operator
generation or the target changes; a repaint reuses it (`built: false`). The
hierarchy, cut plan and factor cache are in the byte ledger. The Hall retained
7.98 MB with the geometric hierarchy against 7.61 MB for D1 (+5%); peak 8.39 MB
against 8.02 MB. The hierarchy itself costs 95–160 KiB at 1,484 patches; a bottom
above 128 unknowns is refused without allocating its dense LU.

## Limitations

- One machine, one Hall chain and one bright-room fixture. The crossover is
  measured at 376 and 1,484 patches; it does not establish behaviour on a much
  larger Hall or on a GPU.
- The dipole split runs once per solve on the bottom level, using the warm-start
  residual; it is not re-run per cycle. It is demonstrated on the six-room
  counterexample shape, not on an authored alcove in the Hall fixture.
- The `room` arm uses containers the role table provides. Production roles name a
  room for floor/lid/soffit faces and a wall by its own id, so the arm is a
  coarse-container grouping, not a guaranteed one aggregate per room.
- Compression is checked against the exact operator; its bound is reported but it
  has no accepted production use. FP16 packing is not used (weights stay FP32).
- WebGPU projection and iteration remain D1's deferred obligation; D2 runs on the
  CPU worker on both backends.
- G3 and E3 optical interfaces are unchanged. D3 sampling, D4 assembly response and
  I1 scheduling are untouched.

```sh
cd apps/editor
npx vitest run --config vitest.fast.config.ts tests/e2e/d2-qualification
npx vitest run --config vitest.heavy.config.ts tests/lib/render/diffuse/d2-hall.heavy.test.ts
```
