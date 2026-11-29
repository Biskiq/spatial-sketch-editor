# Problem brief 1 — exact hidden-line classification for a finite-depth architectural section

You have no access to the codebase; everything needed is below. Please solve the
problem independently rather than assuming the current approach is right. Numbers
marked **[measured]** come from a five-fixture benchmark of the current
implementation; everything else is stated as an assumption.

## 1. What the product computes

A browser CAD tool for architects. The document is a set of semantic objects:
**Walls** (a spine polyline, thickness, height, with rectangular **Openings**
subtracted through the thickness), **Slabs** (plan polygons at a level, some
sloped), **Roofs**, and free-standing **Regions**. A user drags a vertical
**Section cut** (a line in plan, a finite depth `D` behind it) and sees, live:

1. **Poché** — the solid material the cut plane passes through, as filled
   polygons.
2. **Visible feature edges** of everything inside the slab, as selectable vector
   segments attributed to their source object.
3. **Hidden feature edges**, for an x-ray mode, also attributed and selectable.
4. Measurements (dimensions) driven by those fragments.

So the output is a *vector, per-source, per-segment* classification — not an
image. It must be deterministic, in metres, and stable while the cut is dragged.

## 2. Formulation

World is 3D with Y up. A cut is `(o, a, n, D, datum)` with `o ∈ R²` a plan point,
`a, n ∈ R²` orthonormal (plan `+u` and "into the removed side"), `D > 0` the slab
depth, and the section frame

```
u(p) = (p.xz − o)·a
v(p) = p.y − datum
w(p) = −(p.xz − o)·n          // 0 at the cut plane, D at the back of the slab
```

The **cut plane** is `w = ε` with `ε = 1e-4` m (a fixed contact offset so the cut
is in front of coincident geometry). The **slab** is `0 ≤ w ≤ D`, `|u| ≤ H`
(finite lateral crop).

Geometry inside the slab is a set of simple planar polygons
`P = { (polygon_i, plane_i, source_i, subref_i) }` where each plane is affine in
the section coordinates, `w = d_i(u, v) = α_i u + β_i v + γ_i` (a face's depth as
a function of position on the cut plane). Faces are the vertical sides of walls,
wall ends (unless the wall's `openSides` bit says the end is open), opening
reveals, slab and roof faces.

**Feature edges** `E = { e_j }` are 3D segments on those faces: face boundaries,
with two rules — an edge shared by two coplanar faces of the same source is
suppressed, and a seam between two faces whose dihedral angle is below a
smoothness threshold is merged. `|E| ≈ 18 851` on the largest fixture.

**Occlusion rule (current, exact):** a point `q` of edge `e_j` at depth `w_q`,
projected to `(u_q, v_q)`, is hidden iff there exists an occluder polygon `O` with
`(u_q, v_q)` inside `O` and

```
d_O(u_q, v_q) < w_q − 1e-6
```

(strict, with a 1e-6 m depth epsilon). Boundary points of `O` do not hide. A
source in **reveal** mode neither occludes nor is occluded. An occluder with an
**open side** does not hide through that side (the wall body ends there and the
cut must not show a phantom face).

**Output:** each edge is split into maximal `t`-intervals (parameter along the
edge) labelled `projected` or `hidden`, each with its `w` range. Afterwards,
pieces of the *same source* that coincide in `(u, v)` are subtracted, nearer
winning, and exact duplicates are removed.

## 3. Current algorithm and its measured cost

Per evaluation (one cut position):

1. Membership: for every source, decide in/out of the slab and crop.
2. Clip every candidate face to the slab with Sutherland–Hodgman, producing
   in-slab faces and the poché polygons.
3. Build `E` from in-slab face boundaries, dedupe by quantised endpoints.
4. Build occluders: one per in-slab face, with its 2D bbox and `wMin` = minimum
   depth over its polygon; sort by `wMin` ascending.
5. For each edge: project endpoints; skip if the projected length ≤ 1e-12; scan
   occluders in ascending `wMin` and **break** when `wMin ≥ wMax − 1e-6`; bbox
   test; then compute the sub-interval of the edge whose points lie inside the
   occluder (2D point-in-polygon and distance predicates at the interval ends),
   solve the linear inequality `d_O(u(t), v(t)) < w(t) − 1e-6` on that
   sub-interval, and record the covered interval. Union intervals, emit pieces.
6. Subtract same-source overlaps, dedupe, sort.

Measured on the largest fixture (213 walls, 17 682 in-slab faces, 240 m × 4 m
slab): **[measured]** Section 613 ms median (316–852 ms across processes);
visibility 567 ms of that; classification 313 ms; slab clipping 87 ms; feature
edges 72 ms; occluders 41 ms. A rendered-mesh section of the same canonical
faces via triangle-plane intersection takes 70 ms — the analytic path is 5–9×
slower than the mesh path.

**[measured]** Of 18 851 feature edges, at least 8 734 (46 %) project to a point
(edges running through the slab depth) and are discarded after projection.
10 117 pieces are classified; 5 170 survive the same-source subtraction — half
the classified work is redundant.

**[measured]** 31 of 213 walls cross the cut line; 122 are inside the slab. The
occluders span 93 distinct depth values. Only 58 152 of ~27 M edge × occluder
pairs pass the bbox test.

## 4. Approaches already tried, with measured outcomes

- **Allocation-free classifier** (scratch reuse, no per-pair closures or arrays):
  exact parity, **no speedup** (wide 185.8 vs 185.1 ms; oblique 30.4 vs 21.6 ms,
  i.e. slower). Counters show only 100 218 polygon-vertex visits in total across
  50 k tests: occluders are 4–6-gons, so per-pair vertex work is not the cost.
- **Uniform 2D grid over occluder bboxes** with spill list, candidates re-sorted
  by `wMin`: exact parity; wide 316 → 82 ms (3.9×) in the best process, but
  1.7–3.9× across processes, and **a loss** (0.4–1.0×) on the four smaller
  fixtures where the grid build and candidate sort exceed the linear scan.
- **Same-source overlap subtraction** already removes half the pieces, so the
  pipeline is generating redundant edges before classification.

## 5. What the literature says (for context, not as an answer)

- The plane–polyhedron section is O(n); the hidden-line classification is the
  Ω(n²) part (Dévai 1986; McKenna 1987). Intersection-sensitive sweeps are
  O((n + k) log² n) with k the number of edge-image intersections (Ottmann–
  Widmayer–Wood 1985; Nurmi 1985), which is quadratic on architecture because
  many edges are coincident/collinear.
- Output-sensitive HSR exists for *c*-oriented polyhedra — de Berg & Overmars,
  *Comput. Geom.* 1(5), 1992: O((n + k) log n); a dynamic version (1992) is
  O((k + 1) log³ n) per update, with no known implementation.
- The classic vector HLR family (Appel 1967; Galimberti–Montanari 1969;
  Loutrel 1970) produces per-edge visible/hidden intervals by propagating a
  coverage count between silhouette crossings, and is known to be unstable
  when one crossing is misclassified.
- OpenCASCADE's `HLRBRep_Algo` is the closest production analogue: pairwise
  edge-vs-face, no source attribution, documented as slow on large shapes.

## 6. Questions

Please answer these specifically; a sketch of an algorithm with its invariants is
more useful than a survey.

**Q1.** Is there a formulation that avoids per-edge × per-face testing *without*
building a full 2D arrangement? Consider this **layered-coverage** formulation:
sort faces into depth layers by `w`; for each layer compute the 2D union of the
layer's projected polygons; an edge at depth `w` is visible where it is not
covered by the union of all strictly nearer layers. Visibility then changes only
where the edge crosses a coverage boundary. What is the correct complexity, what
are the failure modes when layers are not exactly planar (sloped slabs, curved
walls) or when polygons within a layer intersect, and is there a published
algorithm that computes the *per-source labelled* pieces rather than an image?

**Q2.** Coincident and degenerate geometry is the norm here: coplanar faces of
two objects at identical depth (wall meets slab), layered wall construction, an
edge lying exactly in the cut plane, an occluder boundary touching the edge, and
a cut grazing a corner so the poché polygon is a sliver. What tie-breaking rule is
both deterministic and *stable under cut motion* (no visible flicker while
dragging), and is there a standard formulation — symbolic perturbation, SoS,
exact predicates on the arrangement, or an explicit "on the plane" classification
separate from front/behind?

**Q3.** For a *drag*, is there a dynamic formulation whose per-step cost is
bounded by the change rather than a full re-evaluation? Is de Berg's dynamic
c-oriented HSR applicable in practice, and what data structure would you use?
If it is not implementable, what is the best incremental decomposition of this
specific pipeline (clip, feature edges, occlusion) as the plane translates?

**Q4.** Given ~2.7 k occluder polygons, ~10 k live fragments, 93 depth layers and
a hard budget of ~16 ms per drag step, what query structure would you choose for
"segment vs polygons in a 2D projection with depth ordering"? We measured that a
uniform grid's candidate count, not its build cost, is the limit. Would you use
a BVH, an interval tree per depth band, a trapezoidal map of the coverage, or
something else — and what candidate count per fragment should we expect?

**Q5.** Is there a published, implementable algorithm for *per-source,
per-segment* visible/hidden classification with better practical behaviour than
Θ(n²) on c-oriented architectural geometry? We are not looking for a better
constant; we need to know whether the order-of-magnitude target is achievable at
all, or whether 3–5× is the realistic ceiling for this output contract.

## 7. Invariants that must survive

- Same input → identical output, including fragment order (deterministic).
- Every fragment keeps its source id, sub-ref and role; openings keep their
  `hostWallId`; measurements read from those.
- Revealed sources neither occlude nor are occluded; open wall ends do not occlude.
- Distances in metres, exact within the stated epsilons; no weakening of the
  existing census tests (dense fixture: 225 sources, 5 767 faces, 19 615 feature
  candidates).
- The section must remain correct for sloped slabs and faceted curved walls, not
  only for axis-aligned prisms.
