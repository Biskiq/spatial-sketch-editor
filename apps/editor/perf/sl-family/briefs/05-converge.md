# Converging on one direction

Three rounds of measurement since your last reply. We are not asking for another
survey; we need you to confirm or falsify one plan. If you think a number below
is wrong, say which measurement would settle it.

## Fixed numbers (one process, instrumented)

| depth | Section | visibility | clip | edges | suppress | classify | collect | measure | geometry |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 13 m | 177.6 | 125.9 | 32.4 | 24.1 | 16.0 | 36.6 | — | — | — |
| 8 m | 86.3 | 61.2 | 20.0 | 12.6 | 9.4 | 13.0 | — | 8.6 | — |
| 4 m | 53.8 | 35.0 | 14.5 | 7.3 | 5.5 | 4.0 | — | 7.8 | 4.0 |
| 2 m | 26.1 | 11.3 | 5.6 | — | 2.3 | 0.2 | 3.3 | 7.4 | 2.4 |
| 1 m | 22.7 | 9.5 | 4.8 | — | 2.1 | 0.1 | 6.6 | 5.0 | 3.0 |

At 1–2 m the classifier is finished; 15 ms of O(document) source collection,
membership measurement and source geometry remain, plus ~7 ms of clipping and
suppression. The floor does not shrink with the slab.

## Four corrections to your last reply

1. **The convex clip is 2.1×, not 20×.** Your 52 → 1.5–3 ms figure came from the
   version without the seam union — the version that failed parity on 8 / 26 306
   pairs. With the union: 10.7 → 5.0 ms over 29 963 pairs, exact. At realistic
   depth that is 37 % of a 0.1–4.8 ms cost, so it cannot be the first lever.
2. **Domination compaction is exact but not next.** It is worth ~12 ms of 178 at
   13 m and ~0 at 1–2 m. Elegant, deferrable.
3. **The seam clamp is a semantic change, not an optimisation.** It deliberately
   flips the 8 corner-bleed cases where shipped output (and our union) covers
   past the polygon corner. That belongs in its own correctness ticket with its
   own parity expectations; do not bundle it into a perf change.
4. **We measure 54 ms at 4 m, not 60–120 ms,** and 23 ms at 1 m.

## The fork

Two candidate directions. Both of us should stop hedging between them.

**Plan A — per-object world-space shell + intrinsic feature edges, cached per
document revision.** Membership by a world BVH; clip only the objects the slab
touches; keep the current classify pipeline.
- removes the 15 ms O(document) floor outright;
- ~31 cut-crossing objects still clip;
- orientation-independent, shared with Level and Drawn;
- the load-bearing assumption is coplanar convex merging (145 → 10–20 faces per
  wall): without it Plan A lands ~18–25 ms at 4 m, with it ~8–15 ms.

**Plan B — derived solid per object (your `ClippedVerticalPrism`).** The cut
becomes O(crossed prisms) and poché is trivial.
- but visibility still needs the shell, so Plan B is Plan A plus a second
  representation and a second consistency surface;
- it only pays if deep cuts must reach 16 ms, which no plan achieves cold
  without incremental.

**Our call: Plan A now. Plan B only if a measured Plan A misses the budget at
≤4 m. Incremental visibility is shelved** — your data and ours agree it is worth
≤4.5 ms at 1–4 m and loses on oblique cuts. The target we will hold ourselves
to, so the direction is falsifiable: **≤16 ms cold at ≤4 m depth, any
orientation; 8–13 m allowed 30–50 ms cold behind a worker; no incremental path.**

## Two things we need from you

**Q1.** Is the 145 → 10–20 face merge the load-bearing assumption we think it is?
If merging fails (non-convex joins, T-junctions, census churn), Plan A's 4 m
number is ~20–25 ms and we are back to a representation question. What is the
first failure you would test for, and what invariant would you assert before
touching production?

**Q2.** What single measurement would falsify Plan A? We propose: after shell
caching, if 4 m cold Section is still >16 ms while classify is <2 ms, the residue
is clip + edges + suppress and that is the signal to move to Plan B. Do you
accept that criterion, or is there a cheaper decisive test?
