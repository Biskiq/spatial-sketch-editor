# SL1–SL3 performance investigation — measurements and evidence

Research worktree at `898bbf464` (`origin/main`, includes PR #452). Nothing here is
production code except the two modules the PR ships; the probe and its baseline
live under `apps/editor/perf/sl-family/` and are run with:

```
npx vite-node -c apps/editor/perf/sl-family/vite.config.ts apps/editor/perf/sl-family/probe.ts
SL_FIXTURE=wide npx vite-node …                 # one fixture
SL_MODE=classify …                              # classifier only, interleaved A/B
```

Report JSON is written to `$TMPDIR/biskiq-sl-family/report.json`
(`SL_REPORT_DIR` overrides). `SL_PROBE_LIB=1` lets `variants/audit.ts` import the
fixture builder without running a measurement run.

## Method and its limits

- Stage-separated spans come from the evaluator's own `WorkObserver`
  (`section:collect`, `:measure`, `:geometry`, `:visibility`, `:finalize`, and the
  nested `:clip`, `:edges`, `:occluders`, `:classify`), plus wall-clock around
  the whole call so unspanned work is visible.
- Five fixtures: `common` (courtyard block), `dense` (180 walls), `curved`
  (arc walls), `oblique` (20° rotated, grazing cuts), `wide` (213 walls,
  240 m long gallery).
- Absolute milliseconds vary up to ~3× between processes on this machine
  (thermal/GC), and a CPU profile inflates the run ~2.5×. **Only ratios measured
  inside one process are trusted**, and every before/after table below is one
  interleaved run of both implementations.
- Medians of different stages come from different runs, so they are not exactly
  additive (e.g. `common` shows visibility 43.3 ms against Section 52.7 ms).
- The fixtures are synthetic documents. They are a proxy workload: correct code,
  not a real project. See "What each number is" below.

## What each number is — and is not

A frontier review should not have to guess which rows are product paths. In this
report:

| row | status |
| --- | --- |
| `Plan (level cut)` — `evaluateLayoutPlan` | **Actual SL1 production entry point**, on a synthetic document (the Plan cut at 1.2 m) |
| `mesh section` — `sectionMeshes` | **Actual SL1/SL2 cap algorithm**: the plan says SL1/SL2 caps *are* mesh sections (`slice/mesh-plane-section.ts`). The probe invokes it directly and rebuilds its input, so the algorithm is real and the invocation is a proxy |
| `Section total` and its spans — `evaluateLayoutSection` | **Actual SL3 production entry point**, on a synthetic document |
| `classify` rows — `classifySectionEdges` vs `variants/baseline-classify.ts` | **SL3 component, proxy invocation**: the probe rebuilds the evaluator's `visibilityInputs` by hand. Both sides consume the same edges and occluders, so the *ratio* is sound; the absolute number is not the evaluator's |
| `pick … per pointer` — `withSectionPick` vs `sectionPickCandidatesLinear` | **Actual SL3 input path**, and the *reference is the algorithm the index replaced* (the same function production falls back to), not a second product path |
| SL2's drawn-cut session path | **Not measured.** SL2's own arithmetic is the same cap builder plus `slice-cut` masking; this PR makes no SL2 claim |
| Fixtures | **Proxy workload** throughout. No real project is measured, and no user-perceived frame time is claimed |

The two accepted changes are SL3-only. Nothing in this PR changes SL1, SL2, the
merged-mesh cap builder, or the Plan cut.

## Baseline (one run, median of 7, ms)

| fixture | walls | faces | fragments | edges | compile | Plan (SL1) | **Section (SL3)** | visibility | clip | feature edges | occluders | classify | mesh (SL1/SL2 cap) | Plan paper | pick/pointer | drag step |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| common | 71 | 3 813 | 1 565 | 4 720 | 16.7 | 2.0 | 52.7 | 43.3 | 9.3 | 7.5 | 5.7 | 16.1 | 12.8 | 7.6 | 12.7 µs | 45.5 |
| dense | 180 | 5 316 | 1 952 | 6 420 | 32.4 | 1.9 | 57.2 | 44.5 | 11.6 | 7.8 | 4.2 | 15.7 | 14.0 | 15.8 | 9.5 µs | 53.1 |
| curved | 71 | 4 769 | 2 252 | 7 236 | 27.3 | 1.0 | 80.9 | 58.5 | 10.0 | 9.8 | 7.1 | 26.2 | 12.1 | 9.7 | 7.8 µs | 74.3 |
| oblique | 71 | 3 865 | 1 577 | 4 796 | 14.2 | 0.9 | 36.9 | 29.5 | 6.8 | 5.9 | 2.9 | 11.0 | 7.9 | 7.8 | 10.6 µs | 37.3 |
| wide | 213 | 17 682 | 5 302 | 19 810 | 52.5 | 3.1 | **153.2** | 127.1 | 38.6 | 26.3 | 13.3 | 35.2 | 27.5 | 37.1 | 70.4 µs | 148.6 |

Visibility is 79–86 % of Section; classification is 31–40 % of visibility;
slab clipping is the next largest. Section is 4–6× the cost of the merged-mesh
cap of the same faces (`mesh` column), so the analytic path is still the slow
path, not the fast one.

## Census: what the numbers are made of

On the same fixtures (`bb1a87ae0`, single instrumented run, unchanged since):
**at least 46 % of edges cannot contribute** — their projection onto the cut
plane is a point, because they run through the slab depth — yet they are built,
deduped, suppression-tested and sorted before the classifier discards them; and
**about half of the emitted pieces are redundant**, because adjacent faces of one
wall or opening contribute overlapping collinear edges, which `subtractOverlaps`
removes inside each source after classification. Only 31 of 213 walls cross the
cut line on `wide`, but 122 sit in the slab and must be occlusion-tested: the cut
stream is output-sensitive, the visibility stream is not.

## Accepted 1: the classifier's occluder index (2.5D SAH-BVH)

Occluders are sorted by `wMin` and the scan breaks when `wMin >= wMax`. On a 4 m
slab that break almost never fires for edges deep in the slab, so each edge scans
every occluder: ~27 M box rejections for 10 k live edges of `wide`, of which 58 k
overlap.

The shipped structure (`visibility-occluder-index.ts`) is a flat typed-array BVH
over occluder `(u, v)` boxes with a per-subtree `wMin`, 8-bin SAH on
`(u, v, wMin)`, leaves of 6 sorted by depth, nearer-child-first traversal, and an
abort as soon as the edge's parameter range is fully covered. Order never changes
the answer: interval union is commutative, the node tests are conservative, and a
stopped traversal only happens once every parameter is covered.

`variants/baseline-classify.ts` is the pre-optimization classifier **verbatim**
(same cascade, same sorted scan and early break, same merge, same two
`subtractOverlaps` passes, same work-observer reporting). `probe.ts` runs both
inside the same `time()` block and compares them with `pieceMismatch`: every
piece, in emission order, `Object.is` on both coordinates, both endpoint depths
and both `w` values. **No rounding and no sorting** — a reordered emission is a
failure, not a tolerated difference.

| fixture | baseline ms | shipped ms | ratio | parity |
| --- | --- | --- | --- | --- |
| common | 17.34 | 10.85 | 1.60× | exact |
| dense | 22.76 | 18.73 | 1.21× | exact |
| curved | 29.56 | 24.48 | 1.21× | exact |
| oblique | 14.24 | 9.34 | 1.52× | exact |
| wide | **102.22** | **30.34** | **3.37×** | exact |

One interleaved run, five fixtures, both implementations instrumented by the same
observer. The direction is robust; the multiple is not. Earlier runs of the same
two algorithms in a slower process gave 1.25–4.71×, so quote the ratio with its
run, never as a constant.

What it proves and what it does not: occluder visits fall by roughly two orders
of magnitude on `wide`, yet the classifier only drops ~3.4× there — the remaining
time is the exact per-pair clip plus same-source overlap subtraction.

Substituting that measured delta into the Section span of the same run gives
`wide` 153.2 → 81.3 ms (1.9×) and `common` 52.7 → 46.2 ms (1.14×). Those are
projections from one component's delta, not a second Section measurement: the
Section span also pays observer overhead the standalone classifier does not, so
the true end-to-end ratio sits between the projection and 1.0. It is nowhere
near the 10–19 ms the whole cold path was projected to reach.

## Accepted 2: the pick's fragment index

`section-pick.ts` used to scan every fragment × segment per pointer move. The
shipped version builds a uniform `(u, v)` grid over fragment boxes once per
evaluation (`section-pick-index.ts`), queries only the cells within the pick
radius, and keeps a spill list for fragments too large for the lattice.

Three properties are load-bearing, and each has a committed regression
(`apps/editor/tests/lib/authoring/stage/section/section-pick-index.test.ts`):

1. **The exact test exists once.** `pickOnFragment` is shared by the scan and the
   grid, and `rankOf` is the single rank (layer desc, distance asc, source id
   asc, emission order asc). The index therefore reproduces the shipped stable
   sort's tie-break instead of hoping its traversal order matches.
2. **Cell membership is closed on both ends**, padded by `1e-9 × extent`, so a
   box that ends on a cell boundary is in the cell above and a query that starts
   on one reads it.
3. **The radius is proven, not guessed.** `sectionPickRadiusMeters` derives a
   lower bound on CSS pixels per local metre from the evaluation's own matrices
   (see its docblock for the derivation: `f · h / (wMax · distMax)`, with `w` the
   clip `w` the projection divides by). The previous `1.5×` safety factor is
   gone. When no bound exists — a sheet point at or behind the eye, an eye in the
   sheet's plane, a non-finite focal length — the pick scans linearly, which is
   the pre-index algorithm, never a wider guess.

| fixture | scan µs/pointer | shipped µs/pointer | ratio | parity |
| --- | --- | --- | --- | --- |
| common | 281.1 | 12.7 | 22.2× | exact |
| dense | 284.1 | 9.5 | 29.9× | exact |
| curved | 328.0 | 7.8 | 41.9× | exact |
| oblique | 256.1 | 10.6 | 24.2× | exact |
| wide | **1 281.8** | **70.4** | **18.2×** | exact |

Parity is the full result, not the source id: fragment, layer, `distanceCss`
(bit-for-bit), local point and depth, on all 40 probe positions. The test suite
additionally sweeps 529 positions per pose in three poses (head-on, oblique,
steep) plus two coarse-tolerance positions each, and asserts the index is
actually used (radius < extent span) in all three.

## Negative results (kept because they bound the direction)

- **Allocation-free classifier — rejected.** A rewrite of the exact test (shared
  vertex scratch, no closure per pair, no array per interval) gave parity and no
  speedup: `wide` 185.8 vs 185.1 ms in one process. The counters showed ~0.8
  polygon vertices per occlusion test, so allocation was never the bottleneck.
- **Uniform-grid occluder classifier — rejected.** 0.4–1.6× on four fixtures and
  1.7–3.9× on `wide`; the grid build and candidate sort cost more than the scan
  they replace on smaller sheets. The BVH never regresses, which is why it won.
- **Axis-aligned rectangle fast path — rejected.** Only 4.5 % of exact tests on
  `wide` hit a rectangle occluder (1 143 of 25 616), for ~5 % gain, and the
  Liang–Barsky endpoint convention broke exact piece parity on four of five
  fixtures (last-digit `t` differences and boundary-collinear cases).
- **Pre-classification overlap subtraction — rejected on semantics.**
  `subtractOverlaps(hidden, projectedUnique)` is label-dependent (N12): moving it
  before classification would delete hidden pieces the x-ray stream must keep.
- **Incremental visibility — shelved.** Exact fragment-signature churn between two
  5 mm cuts: 94.5 % unchanged on `wide`, but on the grazing `oblique` cut the
  churn (2 493) exceeds the output size (1 443). Credible on `wide`/`dense`, not
  where the cut is most oblique.

Their code is not in this PR: it lives at commit `bb1a87ae0`, which is where these
numbers were measured, and the tables above carry the figures. Keeping four
rejected implementations under `perf/` would have made the review read 5 000
lines to check two.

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
corner (8 of 26 306 pairs on `curved` disagreed until the seam's own `t`-span was
unioned in). With that union the fast predicate is parity-exact everywhere. It is
not in this PR: it is a second change to the predicate, and it needs its own
review.

## Fixture validity: the depth is the whole building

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

At realistic depth the classifier is not the problem: a ~15 ms depth-independent
floor sits in source collection, membership measurement and source geometry, and
a further ~7 ms in clipping/suppression of the in-slab faces. That floor is
O(document), not O(slab), which is what a per-object cache would remove.

## Four-bucket decomposition (the Plan-B ceiling test)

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
whole Section is ~25 ms. The *ratios* (BVH ≈3.4× on `wide`, pick 18–42×) are
unaffected.

## What this implies

The structural recommendation was right and is now measured: replacing the linear
occluder scan with a flat 2.5D SAH-BVH is exact, never regresses, and buys
1.2–3.4× on the classifier across five fixtures. Its quantitative target was not:
after the scan is gone, the exact clipping dominates `wide`. With the indexed
pick, the realistic same-architecture stack is **~1.1–1.9× on Section plus
18–42× on picking** (the Section range is the component-delta projection, `wide`
at the top and `common` at the bottom) — useful, but not an order of magnitude.

The measured shape of the problem says the order of magnitude has to come from
**not re-deriving the slab from semantic objects on every frame**:

- 31 walls cross the cut line, 122 sit in the slab, 93 distinct depth layers,
  5 170 output pieces, and only 15 % of the 17 682 in-slab faces ever become
  occluders. Caching per-object derived faces, intrinsic feature edges and
  prisms once per document edit removes the clip/edge/occluder rebuild.
- On the expensive fixture, 94.5 % of the output is unchanged between two 5 mm
  cut positions and no source enters or leaves the slab. An incremental drag
  keyed on the cut orientation is the credible route to a 16 ms step there. It
  does not help the grazing `oblique` cut, where churn exceeds the output size.
- Exact layered 2D coverage is **not** the shared representation: it needs a
  global depth order that sloped and faceted geometry does not have, and it
  dissolves the open-interior seam rule. Keep the visibility classifier
  view-specific and share the per-object geometry.

The proposed direction is therefore three phases, in order: (0) ship the two
indexes as constants — this PR; (1) a cached per-object derived solid shared by
Level, Drawn and Section; (2) an incremental, orientation-keyed drag path for
Section. Phase 1 and 2 are representation changes and are deliberately not in
this PR.

## Retention

Kept: `fixtures.ts`, `probe.ts`, `variants/audit.ts`, `variants/baseline-classify.ts`,
this file, and `briefs/05-converge.md` (the converged direction and its
corrections — the decision record a future reader needs).

Dropped: the four rejected prototype implementations (`fast-classify`,
`indexed-classify`, `bvh-classify`, `fast-pick`) and briefs 01–04. They remain at
commit `bb1a87ae0` if anyone needs to re-run them, and every number they produced
is in this file. They were review noise, not evidence.
