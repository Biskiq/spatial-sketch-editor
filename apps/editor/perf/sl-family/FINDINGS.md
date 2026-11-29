# SL1–SL3 performance investigation — measurements and evidence

Research worktree at `898bbf464` (`origin/main`, includes PR #452). Nothing here is
production code; the probe and variants live under `apps/editor/perf/sl-family/`
and are run with:

```
npx vite-node -c apps/editor/perf/sl-family/vite.config.ts apps/editor/perf/sl-family/probe.ts
SL_FIXTURE=wide SL_MODE=classify …   # classifier only, 30 back-to-back runs
```

Report JSON is written to `$TMPDIR/biskiq-sl-family/report.json`
(`SL_REPORT_DIR` overrides).

## Method and its limits

- Stage-separated spans come from the evaluator's own `WorkObserver`
  (`section:collect`, `:measure`, `:geometry`, `:visibility`, `:finalize`, and the
  nested `:clip`, `:edges`, `:occluders`, `:classify`), plus wall-clock around
  the whole call so unspanned work is visible.
- Five fixtures: `common` (courtyard block), `dense` (180 walls), `curved`
  (arc walls), `oblique` (20° rotated, grazing cuts), `wide` (213 walls,
  240 m long gallery, 4 m slab).
- Absolute milliseconds vary up to ~3× between processes on this machine
  (thermal/GC), and a CPU profile inflates the run ~2.5×. **Only ratios measured
  inside one process are trusted.** Tables below are medians of three runs; the
  census is from a single run.
- Medians of different stages come from different runs, so they are not exactly
  additive (e.g. `common` shows visibility 164 ms against Section 162 ms).

## Baseline (median of 3 runs, ms)

| fixture | walls | faces | edges | occluders | compile | Plan | **Section** | visibility | clip | feature edges | occluders | classify | mesh (SL2 class) | Plan paper | pick/pointer | drag step |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| common | 71 | 3 813 | 4 425 | 803 | 44 | 4.3 | 162 | 164 | 30 | 22 | 15 | 79 | 37 | 24 | 737 µs | 121 |
| dense | 180 | 5 316 | 5 994 | 895 | 75 | 5.1 | 140 | 140 | 32 | 23 | 11 | 51 | 27 | 43 | 648 µs | 134 |
| curved | 71 | 4 769 | 5 062 | 1 623 | 98 | 3.3 | 220 | 161 | 25 | 29 | 17 | 79 | 29 | 30 | 735 µs | 224 |
| oblique | 71 | 3 865 | 4 487 | 819 | 32 | 2.0 | 112 | 91 | 19 | 16 | 7 | 41 | 22 | 21 | 643 µs | 105 |
| wide | 213 | 17 682 | 18 851 | 2 683 | 130 | 7.4 | **613** | 567 | 87 | 72 | 41 | **313** | 70 | 90 | 2 942 µs | 545 |

Visibility is 82–93 % of Section; classification is 50–56 % of visibility;
slab clipping is the next largest. Section is 5–9× the cost of the rendered-mesh
section of the same faces (`mesh` column), so the analytic path is currently the
slow path, not the fast one.

## Census: what the numbers are made of (single run)

| fixture | walls crossed by the cut line | walls in slab | edges | ≥ degenerate edges | occluder polygons | distinct depth layers | pieces emitted | pieces after same-source subtraction |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| common | 10 | 35 | 4 425 | ≥ 1 859 | 803 | 63 | 2 566 | 1 433 |
| dense | 8 | 80 | 5 994 | ≥ 2 399 | 895 | 88 | 3 595 | 1 918 |
| curved | 10 | 36 | 5 062 | ≥ 1 311 | 1 623 | 604 | 3 751 | 2 125 |
| oblique | 10 | 35 | 4 487 | ≥ 1 926 | 819 | 78 | 2 561 | 1 443 |
| wide | 31 | 122 | 18 851 | ≥ 8 734 | 2 683 | 93 | 10 117 | 5 170 |

Three facts drive everything below.

1. **At least 46 % of edges cannot contribute.** Their projection onto the cut
   plane is a point (edges running through the slab depth), so the classifier
   discards them right after projecting both endpoints. They are still built,
   deduped, suppression-tested and sorted.
2. **Half of the emitted pieces are redundant.** 10 117 pieces are classified and
   then 5 170 survive `subtractOverlaps` inside their own source: adjacent faces
   of one wall/opening contribute overlapping collinear edges. The pipeline pays
   for classification before discovering this.
3. **Only 31 of 213 walls cross the cut line**, but 122 are in the slab and must
   be occlusion-tested. The cut stream is intrinsically output-sensitive
   (O(crossed walls)); the visibility stream is not, as implemented.

## Prototype A: indexed Section picking — accepted (20–40×)

`section-pick.ts` scans every fragment × segment per pointer move. A uniform
`(u, v)` grid over fragment boxes with a spill list answers the same query:

| fixture | shipped µs/pointer | indexed µs/pointer | ratio | parity |
| --- | --- | --- | --- | --- |
| common | 737 | 12 | 62× | identical hit/source/role on all 40 probes |
| dense | 648 | 23 | 28× | identical |
| curved | 735 | 13 | 59× | identical |
| oblique | 643 | 21 | 30× | identical |
| wide | 2 942 | 152 | 19× | identical |

Reproduced in five separate processes. This is real, and independent of the
geometry pipeline. `variants/fast-pick.ts`.

## Prototype B: allocation-free classifier — rejected

An allocation-free rewrite of the exact test (vertex scratch reuse, no closure
per pair, no array per interval) produced **parity but no speedup**: wide
185.8 vs 185.1 ms in one process, oblique 30.4 vs 21.6 ms (slower), and in later
runs 66 vs 60 ms. The classifier's exact predicates are not the cost: counters
show 100 218 polygon-vertex visits in total for wide — about 0.8 vertices per
occlusion test, because most occluders are 4–6-gon cut faces. Allocation was not
the bottleneck. `variants/fast-classify.ts`.

## Prototype C: occluder spatial index — superseded by the BVH below

Occluders are sorted by `wMin` and the scan breaks when `wMin >= wMax`. On a 4 m
slab that break almost never fires for edges deep in the slab, so each edge scans
all 2 683 occluders: ~27 M box rejections for 10 k live edges, of which 58 k
overlap. A uniform `(u, v)` grid over occluder boxes (spill list for polygons
spanning > 64 cells) with candidates re-sorted by `wMin` preserves the shipped
output exactly:

| fixture | shipped ms | indexed ms | ratio (same process) | candidates/edge |
| --- | --- | --- | --- | --- |
| common | 66 | 40–76 | 1.0–1.6× | 18 |
| dense | 54–290 | 82–143 | 0.4–1.0× | 27 |
| curved | 77–205 | 100–243 | 0.4–0.8× | 66 |
| oblique | 36–46 | 40–46 | 0.8–1.0× | 19 |
| wide | 316–324 | 82–192 | **1.7–3.9×** | 8 |

Parity holds on all five fixtures. The index only pays when occluders vastly
outnumber the occluders that actually overlap an edge (wide, deep slab); on the
smaller fixtures the grid build and candidate sort cost more than the linear scan
it replaces. **Conclusion: a BVH/grid is worth having, but it buys ~2–4× on the
worst workload, not 10×.** It also does nothing about facts 1–3 above.

## Negative result D: the Plan paper opening lookup is not hot

`buildPaperPlan` resolves each Opening fragment's host with
`compiled.walls.flatMap(…)` inside the fragment loop. Isolating that loop shows
0.1–1.0 ms on every fixture (wide: 0.9 ms of a 90 ms `Plan paper`), so the
suspected O(fragments × walls × openings) cost is immaterial at these counts.
`Plan paper` time is elsewhere (per-wall-band outline union), and it is a
presentation cost paid once per Plan build, not per Section frame.

## Invalidation

Every cut-drag step is a full Section evaluation (`drag step` ≈ Section cost).
The Section memo (`MAX_ENTRIES = 4`, FIFO `shift`) evicts the base result during
a drag, so returning to the drag start re-evaluates from scratch
(`return-to-start` ≈ 2.7–9.7 ms/eval for a 50-step walk on wide — cheap only
because it is amortised; the first return costs a full 0.6 s). Section has no
incremental path: the cut parameters are part of the key, so any motion is a
miss.

## Prototype E: flat 2.5D SAH-BVH classifier — accepted (1.25–4.7×, parity-exact)

The advisor's structure: a flat typed-array BVH over occluder `(u, v)` boxes with
a per-subtree `wMin`, 8-bin SAH on `(u, v, wMin)`, leaves of 6 sorted by depth,
nearer-child-first traversal, and an abort as soon as the edge's parameter range
is fully covered (exact, because interval union is order-independent).
`variants/bvh-classify.ts`.

| fixture | shipped ms | BVH ms | ratio | occluder visits |
| --- | --- | --- | --- | --- |
| common | 33.0 | 26.4 | 1.25× | 79 413 |
| dense | 40.7 | 30.0 | 1.35× | 65 710 |
| curved | 72.6 | 39.0 | 1.86× | 231 784 |
| oblique | 38.7 | 24.3 | 1.60× | 96 513 |
| wide | 320.3 | 68.0 | **4.71×** | 151 231 |

Exact parity on all five fixtures (every piece, coordinate and depth, rounded to
9 decimals). Unlike the grid, it never regresses: smaller fixtures drop 25–40 %.

What it proves and what it does not: occluder visits fall from ~27 M to 151 k on
`wide` (180×), yet the classifier only drops 4.7× — the remaining 68 ms is the
exact per-pair clip (~52 ms over 25 616 polygon tests) plus same-source overlap
subtraction (~16 ms). Subtracting the classifier delta from the Section span in
the same run takes Section on `wide` from ~246 ms to ~178 ms (1.4×), not to the
10–19 ms the advisor projected for the whole cold path.

## Prototype F: axis-aligned rectangle fast path — rejected

4.5 % of exact tests on `wide` (1 143 of 25 616) hit an axis-aligned-rectangle
occluder, not the 80–90 % assumed; the gain was ~5 % (68.0 → 64.5 ms). Worse, the
Liang–Barsky endpoint convention broke **exact piece parity on four of five
fixtures** (last-digit `t` differences and boundary-collinear cases), while the
BVH alone is parity-true everywhere. Rejected: no material benefit, real
semantic risk.

## Pre-classification overlap subtraction — rejected on semantics

`subtractOverlaps(hidden, projectedUnique)` implements invariant N12: a hidden
piece never coincides with the same source's *projected* piece. Subtraction is
therefore **label-dependent**, not merely geometric. Moving it before
classification would delete hidden pieces that the x-ray stream must keep. Only
exact same-depth duplicates are safe to merge early, and `featureEdges` already
dedupes those.

## Drag census: how much actually changes between two 5 mm cuts

Exact fragment-signature churn between the cut and the same cut moved 5 mm:

| fixture | sources entering | sources leaving | fragments changed | fragments total |
| --- | --- | --- | --- | --- |
| common | 11 | 5 | 217 | 1 433 |
| dense | 0 | 0 | 122 | 1 918 |
| curved | 6 | 3 | 459 | 2 125 |
| oblique | 11 | 5 | 2 493 | 1 443 |
| wide | 0 | 0 | 282 | 5 170 |

On `wide` (the expensive fixture) 94.5 % of output is unchanged per step and no
source enters or leaves the slab, so an incremental drag keyed on orientation is
credible there. On the grazing `oblique` cut the churn exceeds the output size:
every poché width and every visibility split moves, so incremental caching buys
little exactly where the cut is most oblique. The advisor's 2–5 ms incremental
step is plausible for `wide`/`dense`, not for `oblique`.

## Audit: harness or algorithm? (`variants/audit.ts`)

The classifier is timed inside `time()`, which installs a global work observer,
and it includes two `subtractOverlaps` passes that are not occlusion work. The
audit decomposes one evaluation instead of assuming the residue is irreducible.
Run with `SL_PROBE_LIB=1 SL_FIXTURE=wide npx vite-node … variants/audit.ts`.

`wide`, depth 13 m, 482 m wide, 18 851 edges, 2 683 occluders, 29 963 pairs:

| component | ms (range across two runs) | share |
| --- | --- | --- |
| classify, raw (no observer) | 26.6–35.4 | 100 % |
| classify, instrumented | 25.9–32.4 | observer is ≤ 10 %, not the cause |
| scan: projection + BVH + screening, predicate stubbed | 6.8–7.3 | ~24 % |
| exact predicate, shipped | 10.6–13.4 | ~37 % |
| exact predicate, sqrt + scratch | 9.8–12.7 | no gain (`Math.hypot` is not the cost) |
| exact predicate, convex + seam union | 5.0 | **2.1×**, 0/29 963 mismatches, max dt 8e-14 |
| `subtractOverlaps` ×2 | 1.7–2.1 | ~6 % |
| remainder: piece emission and allocation | ~9 | ~30 % |

Occluder sizes weighted by tests: 3-gon 2 045, 4-gon 27 084, 5-gon 523, 6-gon
311. 27 240 of 29 963 pairs are on polygons with interior seams, which is why a
plain convex clip is not enough: coverage on a seam extends past a polygon
corner (8 of 26 306 pairs on `curved` disagreed until the seam's own `t`-span
was unioned in). With that union the fast predicate is parity-exact everywhere.

### Fixture validity: the depth is the whole building

Every fixture sets `depthMeters = hypot(xMax, zMax) / 2 + cell`, i.e. half the
building diagonal behind the cut (13 m on `wide`, 24.5 m on `common`). A drawn
section is usually 1–2 m deep. Sweeping depth on the same 482 m-wide sheet:

| depth | Section | fragments | edges | occluders | pairs | classify |
| --- | --- | --- | --- | --- | --- | --- |
| 13 m (fixture) | 176 ms | 5 302 | 18 851 | 2 683 | 29 963 | 29.9 ms |
| 8 m | 89 ms | 2 949 | 10 531 | 1 432 | 8 530 | 10.1 ms |
| 4 m | 120 ms* | 2 762 | 6 130 | 1 299 | 1 003 | 4.8 ms |
| 2 m | 25 ms | 262 | 1 258 | 144 | 58 | 0.3 ms |
| 1 m | 29 ms | 194 | 536 | 88 | 10 | 0.1 ms |

*three-run median at 4 m is above 8 m: the Section timer is noisy at this scale.

Instrumented spans on the same sweep (top six, ms, one evaluation each):

| depth | total | visibility | clip | edges | suppress | classify | collect | measure | geometry |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 13 m | 177.6 | 125.9 | 32.4 | 24.1 | 16.0 | 36.6 | — | — | — |
| 8 m | 86.3 | 61.2 | 20.0 | 12.6 | 9.4 | 13.0 | — | 8.6 | — |
| 4 m | 53.8 | 35.0 | 14.5 | 7.3 | 5.5 | 4.0 | — | 7.8 | 4.0 |
| 2 m | 26.1 | 11.3 | 5.6 | — | 2.3 | 0.2 | 3.3 | 7.4 | 2.4 |
| 1 m | 22.7 | 9.5 | 4.8 | — | 2.1 | 0.1 | 6.6 | 5.0 | 3.0 |

At realistic depth the classifier is not the problem: a ~15 ms depth-independent
floor sits in source collection, membership measurement and source geometry, and
a further ~7 ms in clipping/suppression of the in-slab faces. That floor is
O(document), not O(slab), which is what a per-object cache would remove.

### Four-bucket decomposition (advisor's Plan-B ceiling test)

Each unclipped face bucketed by its `w` range against the slab: `cut` straddles
`w = 1e-4`, `far` straddles `w = D`, `interior` lies fully inside, `outside`
produces nothing. `clip cut` is the exact ceiling of what a derived solid could
replace; the Plan-A target is the interior work a cached shell removes.

At 4 m, ms, median of 5:

| fixture | faces | cut | far | interior | outside | clip cut | clip far | clip interior | clip outside | edges | suppress | occluders | classify |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| common | 1164 | 256 | 6 | 717 | 185 | 1.81 | 0.10 | 2.42 | 0.33 | 3.25 | 1.88 | 1.72 | 1.78 |
| dense | 1624 | 40 | 32 | 1012 | 540 | 0.42 | 1.00 | 3.30 | 0.69 | 3.97 | 2.28 | 1.16 | 1.65 |
| curved | 1434 | 210 | 2 | 824 | 398 | 0.77 | 0.03 | 1.90 | 0.48 | 1.80 | 1.20 | 1.45 | 1.17 |
| oblique | 1188 | 260 | 26 | 718 | 184 | 1.17 | 0.11 | 1.65 | 0.18 | 4.36 | 0.83 | 0.64 | 1.23 |
| wide | 8829 | 164 | 2251 | 3343 | 3071 | 0.61 | 4.16 | 7.02 | 4.09 | 12.18 | 8.45 | 4.99 | 4.32 |

`wide` at 1 m:

| faces | cut | far | interior | outside | clip cut | clip far | clip interior | clip outside | edges | suppress | occluders | classify |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 4242 | 164 | 0 | 372 | 3706 | 1.41 | 0.00 | 0.64 | 5.23 | 2.09 | 7.09 | 0.35 | 0.80 |

Consequences:

- Cut-plane slicing is 0.4–1.8 ms on every fixture at 4 m, far under the 4 ms
  gate: **Plan B is falsified as a 4 m Section lever**. The 4.8 ms `clip` at 1 m
  is 5.23 ms of clipping faces *outside* the slab, not cut slicing (1.41 ms).
- Plan A's interior target is 6.4–10.7 ms on `common/dense/curved/oblique`, so
  unmerged Plan A clears 4 m there. On `wide` it is 32.6 ms: edges 12.2,
  suppress 8.5, interior clip 7.0. Merging is load-bearing on `wide` exactly as
  the advisor predicted for fragmented/oblique geometry.
- Neither plan needs the `outside` bucket: 4–5 ms of clip plus most of `suppress`
  at shallow depth is spent on faces that cannot appear. A per-object depth
  range reject is the cheapest available win at 1–2 m.

So the *absolute* numbers in this report are a worst-case configuration, not a
typical section: at 1–2 m depth the same sheet classifies in 0.1–0.3 ms and the
whole Section is ~25 ms. The *ratios* (BVH 4.7×, predicate 2.1×) are unaffected.

## What this implies

The advisor's structural recommendation was right and is now measured: replacing
the linear occluder scan with a flat 2.5D SAH-BVH is exact, never regresses, and
buys 1.25–1.9× on four fixtures and 4.7× on `wide`. Its quantitative target was
not: after the scan is gone, 68 ms of exact clipping remains on `wide`, and the
rect fast path that was supposed to remove it applies to 4.5 % of tests and
breaks parity. Adding the indexed pick, the realistic same-architecture stack is
**~1.4–1.8× on Section plus 19–62× on picking** — useful, but not an order of
magnitude.

The measured shape of the problem says the order of magnitude has to come from
**not re-deriving the slab from semantic objects on every frame**:

- 31 walls cross the cut line, 122 are in the slab, 93 distinct depth layers,
  5 170 output pieces, and only 15 % of the 17 682 in-slab faces ever become
  occluders. Caching per-object derived faces, intrinsic feature edges and
  prisms once per document edit removes the clip/edge/occluder rebuild (200 ms
  of 613 on `wide`) for the ~91 in-slab walls that never cross the cut.
- On the expensive fixture, 94.5 % of the output is unchanged between two 5 mm
  cut positions and no source enters or leaves the slab. An incremental drag
  keyed on the cut orientation, updating only the crossing objects and the
  dirty sources, is the credible route to a 16 ms step there. It does not help
  the grazing `oblique` cut, where churn exceeds the output size.
- Exact layered 2D coverage is **not** the shared representation: the advisor
  and the measurements agree it needs a global depth order that sloped and
  faceted geometry does not have, and it dissolves the open-interior seam rule.
  Keep the visibility classifier view-specific and share the per-object geometry.

So the proposed direction is a three-phase one, in order: (0) ship the two
accepted prototypes (indexed pick, BVH classifier) as constants; (1) a cached
per-object derived solid shared by Level, Drawn and Section; (2) an incremental,
orientation-keyed drag path for Section. Phase 1 and 2 are representation changes
and need sign-off; the evidence and briefs are in this directory.

The briefs are in `briefs/`.
