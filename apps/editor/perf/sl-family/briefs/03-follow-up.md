# Follow-up — measured results from briefs 1 and 2

You have no repository access. Below are the measured outcomes of your two
answers, the numbers that disagree with your predictions, and three questions
that measurement cannot settle. Do not re-explain the parts already settled;
answer the questions at the end.

## What was built and measured

All figures are the same-process A/B on identical inputs; absolute milliseconds
vary up to ~3× between processes on this machine, so only ratios are trusted.

**Flat 2.5D SAH-BVH over occluders (your Q4), implemented exactly as described:**
flat `Float64Array`/`Int32Array`, 8-bin SAH over `(u, v, wMin)`, 6-occluder
leaves sorted by depth, subtree `wMin` prune, nearer-child-first, abort on full
coverage. 875 nodes for 2 683 occluders. Exact parity with the shipped output on
all five fixtures (every piece coordinate and depth at 1e-9).

| fixture | shipped | BVH | ratio | occluder visits |
| --- | --- | --- | --- | --- |
| common | 33.0 ms | 26.4 ms | 1.25× | 79 413 |
| dense | 40.7 | 30.0 | 1.35× | 65 710 |
| curved | 72.6 | 39.0 | 1.86× | 231 784 |
| oblique | 38.7 | 24.3 | 1.60× | 96 513 |
| wide | 320.3 | 68.0 | **4.71×** | 151 231 |

Visits fall from ~27 M to 151 k on the largest fixture. The classifier does not
fall to your 4–7.5 ms: the remaining 68 ms is 52 ms of exact per-pair clipping
over 25 616 polygon tests plus 16 ms of same-source overlap subtraction. Section
on that fixture goes ~246 ms → ~178 ms, not to 10–19 ms.

**Axis-aligned rectangle fast path: rejected.** Only 4.5 % of exact tests
(1 143 / 25 616) hit a rectangle, the gain was ~5 %, and the Liang–Barsky
endpoint convention broke exact piece parity on four of five fixtures while the
BVH alone was parity-true everywhere.

**Pre-classification overlap subtraction: rejected on semantics.** `subtractOverlaps(hidden, projected)`
implements "a hidden piece never coincides with the same source's projected
piece" (N12), so subtraction is label-dependent: hidden pieces that coincide
with other hidden pieces must survive for x-ray. Only exact same-depth duplicates
are safe early, and `featureEdges` already removes those.

**Layered 2D coverage as the shared representation: not pursued**, per your Q1/Q3
verdict; the data agrees (604 distinct depths on the faceted fixture, no global
order, and the open-interior seam rule dissolves under a union).

**New measurements you did not have:**

- 46 % of feature edges project to a point (they run through the slab depth) and
  are discarded after projection: ≥ 8 734 of 18 851 on the largest fixture.
- 10 117 pieces are classified and 5 170 survive same-source subtraction — half
  the classified work is removed as duplicate ink.
- Only 15 % of in-slab faces become occluders (2 683 of 17 682), but that is
  ~145 faces per in-slab wall, which suggests unmerged spine cells/bands rather
  than genuine surface complexity.
- Drag census: moving the cut 5 mm changes 282 of 5 170 fragments (5.5 %) on the
  large axis-aligned fixture, with no source entering or leaving, but 2 493 of
  1 443 fragments on the grazing 20° fixture — churn exceeds output there.

## Questions

**Q1. Exact interval labelling without per-pair boundary sorting.** For one
segment against one convex occluder polygon, the shipped test collects every
boundary crossing parameter, sorts and de-duplicates them, then classifies each
sub-interval's midpoint (open interior, boundary never hides). That array-plus-
sort is now the dominant cost: ~2 µs per 4–6-gon test. Is there an exact
O(V) formulation that produces the *same* interval endpoints with no allocation
and no sort — and is bit-identical endpoint reproduction achievable at all, or
should the contract be a stated tolerance (for example 1e-9 in `t`) rather than
exact equality? Our rectangle clip failed precisely on the endpoint convention,
so we need to know whether to keep chasing exactness or freeze the convention and
relax the test.

**Q2. Given the measured churn, which lever first?** After indexing, the three
candidates are (i) cached per-object derived geometry (faces, intrinsic feature
edges, prisms) rebuilt per document edit; (ii) incremental, orientation-keyed
visibility updating only dirty sources; (iii) the cheaper exact test of Q1. On
the expensive fixture (i) removes ~200 ms of rebuild, (ii) targets the 5.5 %
churn, (iii) targets 52 ms. Which order would you take, and what is the failure
mode of each at 10³–10⁴ objects? Note that (ii) helps least exactly where the cut
is most oblique.

**Q3. Coplanar merging before edge extraction.** With ~145 in-slab faces per
wall, merging coplanar faces that share source, sub-ref and role before building
feature edges would cut clipping and edge work several-fold. Is that safe under
the open-interior seam rule you identified, and what invariant keeps a poché seam
closed after merging? If it is not safe unconditionally, what is the precise
condition under which it is?
