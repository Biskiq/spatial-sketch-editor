# SL1–SL3 performance investigation — measurements and evidence

Measured from `898bbf464` (`origin/main`, includes PR #452); reconciled with the
adversarial review of PR #458 at `1303d35ed`. This is owner-initiated research
under the [measurement policy](../../../../docs/reference/rendering.md#measurement-policy),
not a gate. Nothing here is production code except the two modules #458 ships.
Run from the repository root:

```
npx vite-node -c apps/editor/perf/sl-family/vite.config.ts apps/editor/perf/sl-family/probe.ts
SL_FIXTURE=wide npx vite-node …                 # one fixture
SL_MODE=classify …                              # classifier only, interleaved A/B
SL_PROBE_LIB=1 [SL_SWEEP=1 | SL_BUCKETS=4] npx vite-node … apps/editor/perf/sl-family/variants/audit.ts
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
| `classify` rows — `classifySectionEdges` vs the frozen 898bbf464 classifier | **SL3 component, proxy invocation**: the probe rebuilds the evaluator's `visibilityInputs` by hand. Both sides consume the same edges and occluders, so the *ratio* is sound; the absolute number is not the evaluator's |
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

The reference is the pre-index classifier frozen at
`packages/layout-core/tests/__fixtures__/section-classify-898bbf464.ts`: verbatim
lines of the 898bbf464 `visibility.ts`, observer calls included, with only
imports and the export name changed. `probe.ts` runs both inside the same
`time()` block and compares them with `pieceMismatch`: every piece, in emission
order, `Object.is` on both coordinates, both endpoint depths and both `w`
values. **No rounding and no sorting** — a reordered emission is a failure, not a
tolerated difference. The permanent check is
`packages/layout-core/tests/layout-section-occluder-index-differential.test.ts`,
which holds the same exact parity in CI over 40 random convex-occluder seeds,
tiles whose shared seams sit on the 1e-9 merge tolerance, and degenerate BVH
inputs (identical boxes, one covering occluder, mixed huge/tiny). Loosening the
node prune margin fails two of its three cases.

Provenance: the table below was measured against an earlier hand copy that
omitted the `section:edge-visit` count and the `section:classify-overlap` span.
The review re-ran the classifier against the frozen copy: `wide` 3.38–3.63×,
the other fixtures 1.24–1.50×, inside the variance stated below.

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

**Measured end to end** (the review, real `evaluateLayoutSection`, before and
after in one process): `wide` 207–291 → 135–152 ms (≈1.5–1.9×); `common`,
`dense`, `curved` and `oblique` within noise. This supersedes the earlier
component-delta projection (`wide` 153 → 81 ms), which had the right direction
and no end-to-end standing. It is nowhere near the 10–19 ms the whole cold path
was once projected to reach.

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
   gone. The bound is **perspective-only**: under an orthographic projection the
   image speed has no `1/w` floor, and a displacement parallel to the view ray
   has zero image length, so the bound is false. When no bound exists — a
   non-perspective projection, a sheet point at or behind the eye, an eye in the
   sheet's plane, a non-finite focal length — the pick scans linearly, which is
   the pre-index algorithm, never a wider guess. Production presents a Section
   only in the 3D perspective reading, so the refusal costs nothing today; a
   future orthographic Section reading needs its own bound (`f · |n̂·v̂|`) or
   keeps the scan.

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
steep) plus two coarse-tolerance positions each, asserts the index is actually
used (radius < extent span) in all three, refuses an orthographic pose, and
walks the cache through x-ray changes on **one** evaluation (a test that built a
fresh evaluation per case passed with the cache's x-ray check deleted).

The review's independent differential against the pre-#458 `section-pick.ts`:
147 636 queries across perspective poses, 0 mismatches; the tightest measured
image length was 1.0017× the claimed floor, never below it. The speedup is
pose-dependent: when any sheet corner reaches the camera plane no bound exists
and the pick scans (`wide` after a 12 m dolly and 0.3 rad orbit: 1.1×).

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
review. The two variant predicates (sqrt + scratch, convex + seam union) were
removed from `audit.ts` after the #458 review; their measured source is pinned at
`1303d35ed:apps/editor/perf/sl-family/variants/audit.ts`. The remaining audit
reproduces the shipped rows (`wide`: raw 29.7, scan 7.0, predicate 10.8,
subtraction 1.5 ms).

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

## Direction (converged, and what falsified the alternatives)

The two indexes are exact constants and never regress: classifier 1.2–3.4×,
Section ≈1.5–1.9× on `wide` and noise elsewhere, pick 18–42× per pointer in
perspective. An order of magnitude has to come from **not re-deriving the slab
from semantic objects on every evaluation**: 31 walls cross the cut on `wide`,
122 sit in the slab, and only 15 % of 17 682 in-slab faces ever become occluders.

The decision record (formerly `briefs/05-converge.md`, at `5be7b70db`):

- **Plan A — chosen next:** per-object world-space shell plus intrinsic feature
  edges, cached per document revision; membership by a world BVH; clip only what
  the slab touches; keep the classify pipeline. Its load-bearing assumption is
  coplanar convex merging (≈145 → 10–20 faces per wall): ~8–15 ms at 4 m with
  it, ~18–25 ms without. **Open:** the first merge failure to test (non-convex
  joins, T-junctions, census churn) and the invariant to assert before touching
  production.
- **Plus a per-object depth-range reject.** The `outside` bucket costs 4–5 ms of
  clip and most of `suppress` at 1–2 m for faces that cannot appear.
- **Plan B — derived solid per object — falsified as a 4 m lever:** cut-plane
  slicing is 0.4–1.8 ms on every fixture, and visibility would still need the
  shell, so it adds a second representation for no measured gain.
- **Incremental visibility — shelved:** worth ≤4.5 ms at 1–4 m and loses where
  churn exceeds output (`oblique`).
- **Exact layered 2D coverage is not the shared representation:** it needs a
  global depth order sloped and faceted geometry lacks, and dissolves the
  open-interior seam rule. Keep the classifier view-specific; share per-object
  geometry across Level, Drawn and Section.
- **Target and falsifier:** ≤16 ms cold at ≤4 m depth, any orientation; 8–13 m
  may take 30–50 ms cold behind a worker; no incremental path. If 4 m cold
  Section is still >16 ms after shell caching while classify is <2 ms, the
  residue is clip + edges + suppress and the representation question reopens.
- **Corrections that bound later claims:** the convex clip is 2.1× with the seam
  union, not 20× (the 20× version failed parity); domination compaction is exact
  but worth ~12 of 178 ms at 13 m and ~0 at 1–2 m; the seam clamp flips the 8
  corner-bleed cases and is a semantic change for its own ticket, not a perf
  change.

## Limitations

- Synthetic proxy fixtures, and their depth is the whole building; absolute
  milliseconds are worst-case and vary ~3× between processes. Quote ratios with
  their run.
- The pick bound is perspective-only and pose-dependent (above).
- The convex + seam-union predicate (2.1×, 0/29 963 mismatches) is unreviewed,
  not shipped and no longer in the tree (pinned at `1303d35ed`).
- N13 certifies cut caps only; it says nothing about `projected`, `hidden`,
  occluders, classification or picking, and is not evidence for this work.
- SL2's drawn-cut session path is unmeasured.

## Retention

Kept: `fixtures.ts`, `probe.ts` (the A/B classifier and pick probe),
`variants/audit.ts` (shipped-classifier decomposition, `SL_SWEEP` depth sweep and
`SL_BUCKETS` four-bucket probe — the baselines for per-object caching and early
slab rejection), `vite.config.ts` and this file.

Removed after #458's review: `variants/baseline-classify.ts` (superseded by the
frozen layout-core fixture, which the probe now imports) and
`briefs/05-converge.md` (folded into "Direction"; both remain at `5be7b70db`), and
the unreviewed predicate variants in `audit.ts` (at `1303d35ed`).
Earlier: the four rejected prototypes (`fast-classify`, `indexed-classify`,
`bvh-classify`, `fast-pick`) and briefs 01–04, at `bb1a87ae0`, where every number
above that they produced was measured.
