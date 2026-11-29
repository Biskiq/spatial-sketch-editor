# Correction to the follow-up already sent

Three corrections. No new questions; the questions already sent stand, except Q1,
which is withdrawn.

**1. Q1 is withdrawn — we solved it before your answer arrived.** The exact O(V)
formulation for the segment-vs-convex-polygon inside interval is: clip the
segment parameter against the polygon's half-planes (a single interval, no
boundary-parameter array, no sort), then union in the `t`-span of any **interior
seam** the segment runs along. Measured on the pairs the classifier actually
reaches: **5.0 vs 10.7 ms** (2.1×) over 29 963 pairs, **0 mismatches, max Δt
8e-14**; 6.0 vs 12.4 ms on the faceted fixture, 0/26 306, max Δt 2.5e-15.

The union is the load-bearing part: a first version that only *validated* the
clip's midpoint disagreed on 8 of 26 306 pairs, every one a quad where seam
coverage extends past a polygon corner. So "the predicate is ~2 µs per test and
irreducible" was wrong — it is the boundary-parameter scan, not the semantics.
A view on whether "covered = strictly inside, or on a seam segment within 1e-9"
is the right contract is welcome, but the formulation itself is no longer open.

**2. The benchmark's section depth is the whole building, so the absolute figures
were a stress case.** Every fixture sets `depthMeters = hypot(xMax, zMax) / 2 +
cell`, i.e. half the building diagonal behind the cut — 13 m on the large
fixture, 24.5 m on the small one. Sweeping depth on the same 482 m wide sheet:

| depth | pairs | classifier | Section |
| --- | --- | --- | --- |
| 13 m (as benchmarked) | 29 963 | 29.9 ms | 176 ms |
| 8 m | 8 530 | 10.1 ms | 89 ms |
| 4 m | 1 003 | 4.8 ms | 120 ms* |
| 2 m | 58 | 0.3 ms | 25 ms |
| 1 m | 10 | 0.1 ms | 29 ms |

*three-run median, noisy. Your 4–7.5 ms classifier figure was not wrong about
the mechanism; it was being compared against an atypical deep-cut configuration.
At typical 1–2 m depths the classifier is already an order of magnitude below
it. The ratios in the previous follow-up stand (BVH 4.7× on the deep case,
predicate 2.1×).

**3. My instrumentation suspicion was wrong.** The work observer inside the
timed region costs ≤ 10 % (26.6 ms raw vs 25.9 ms instrumented), so it was not
distorting any comparison.

One consequence for the remaining answers: Q2 and Q3 (compaction, merge safety)
are now the only levers that address the 46 % projection-degenerate edges and the
49 % duplicate pieces, and Q4 (target setting) should be read with the depth
table above rather than the 13 m numbers.
