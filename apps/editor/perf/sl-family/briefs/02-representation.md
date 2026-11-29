# Problem brief 2 — a shared derived representation for level cut, elevation and section

You have no access to the codebase; everything needed is below. Please answer
independently. **[measured]** numbers come from a five-fixture benchmark of the
current implementation.

## 1. The three consumers

One architectural document is read by three layout engines:

- **Level cut** ("plan"): a horizontal plane at height `z` cuts the building;
  output is plan vectors — wall poché, openings, slabs, with visible edges.
- **Elevation** ("drawn"): an orthographic projection of selected sources onto a
  vertical plane, with hidden-line treatment.
- **Section**: a vertical plane with a finite slab depth `D` behind it; output is
  cut poché plus visible and hidden feature edges, per source (brief 1 covers the
  visibility algorithm).

All three currently **derive** their geometry from the same compiled document:
walls are a spine polyline + thickness + height with rectangular openings
subtracted; slabs and roofs are planar polygons. Each engine re-derives faces,
clips them to its own plane/slab, builds its own edges, and computes its own
visibility. Nothing about the derived faces is shared.

## 2. Measured shape of the workload (largest fixture: 213 walls, 240 m long, 4 m slab)

| quantity | value |
| --- | --- |
| walls in the document | 213 |
| walls the vertical cut line actually crosses | 31 |
| walls inside the 4 m slab | 122 |
| in-slab faces after clipping | 17 682 |
| feature edges built | 18 851 |
| feature edges whose projection is a point (cannot contribute) | ≥ 8 734 (46 %) |
| classified pieces | 10 117 |
| pieces surviving same-source overlap subtraction | 5 170 |
| occluder polygons | 2 683 |
| distinct depth values among occluders | 93 |
| Section evaluation time | 613 ms (median; 316–852 ms across processes) |
| rendered-mesh section of the same faces | 70 ms |

Other fixtures: `dense` 180 walls / 140 ms; `curved` 71 walls / 220 ms with 604
distinct depth values; `oblique` 71 walls / 112 ms (20° grazing cut).

Two observations matter for the representation question:

1. **The cut is intrinsically cheap; the derived soup is not.** 31 walls cross
   the cut line, yet 17 682 faces are clipped and 18 851 edges built. Half the
   edges are geometrically incapable of contributing, and half the surviving
   pieces are duplicates discovered only after classification.
2. **A section is nearly a layered 2D problem.** The cut poché is coplanar at
   `w ≈ 0` and masks everything behind it; the remaining faces occupy 93 distinct
   depths. A representation that made that structure explicit would turn
   visibility into layered 2D coverage rather than 3D pairwise testing.

## 3. Current representation (derived, per engine, per evaluation)

- The compiled document stores semantic objects, not faces: wall strips (spine
  cells with vertical band tables), openings in wall-local station/height,
  slab/roof polygons with their planes.
- Each engine expands those into faces, clips, builds edges and occluders, and
  throws the result away. The only cache is a 4-entry FIFO memo keyed on the full
  cut parameters, so any drag motion is a full miss.
- Consequently a 5 mm drag step costs a full evaluation (Section 613 ms on the
  largest fixture; 545 ms per drag step measured end-to-end), and returning to
  the drag start re-evaluates from scratch once the base entry has been evicted.

## 4. Candidate direction (to be challenged, not assumed)

Introduce a **shared derived architectural solid** — a 2.5D primitive used by all
three engines:

```
Prism {
  plan:      simple polygon (footprint), possibly with holes
  zRange:    [z0, z1] (or a plane for sloped slabs)
  subtractions: opening prisms (plan rectangle × height interval)
  source:    PlanSourceRef, openSides mask
}
```

with two consequences:

- **Vertical cut** = intersect the cut line with each prism's plan footprint
  (a 1D clip → intervals on the line) × the prism's height interval. Cost is
  O(prisms the line crosses) = 31 here, not O(faces in the slab).
- **Horizontal cut** = for each prism whose `zRange` contains the level, the plan
  footprint; poché is the 2D boolean union/difference of footprints — no depth
  test at all.
- **Elevation** = the same prisms projected, with their front/back faces.

The risks are equally clear: non-vertical wall faces, tapered or sheared walls,
faceted curved walls, sloped slabs and roof pitches are not prisms; per-face
material layers (finish / insulation / core) break the single-solid assumption;
and the semantic authority must remain the document, with this as a derived
artifact that can be invalidated and rebuilt.

## 5. Questions

**Q1.** Is a "prism + subtractive opening + optional plane" primitive sufficient
for real architectural geometry, or is a different minimal superset better — for
example a general **extruded planar profile along an arbitrary axis** (as in IFC's
`IfcExtrudedAreaSolid`), a **swept profile along a spine** (for curved walls), or
a **half-space decomposition**? What is the smallest primitive set that keeps a
vertical cut O(crossed primitives) while still representing sloped slabs, roof
pitches and arc walls exactly?

**Q2.** What topology should the derived artifact own? Options: (a) a per-source
half-edge mesh of the clipped solid; (b) a global arrangement of the section
plane shared by all sources; (c) per-prism intervals only, with edges recovered
per view. Which gives per-source attribution and deterministic output without a
global rebuild on every drag step, and what are the invalidation granularities
(per object, per level, per spatial cell)?

**Q3.** Can the layered 2D coverage of brief 1 be *the* shared representation
(a stack of labelled 2D regions per depth band), with level cut and elevation as
projections of the same structure? Or does that couple the three engines too
tightly and lose exactness for sloped geometry?

**Q4.** Assuming a document of 10³–10⁴ objects, what rebuild/invalidation
strategy would you use so that a cut drag costs milliseconds: rebuild the derived
solid on document change only; rebuild the section's 2D structure on level change
only; update the coverage incrementally as the plane translates? What is a
realistic per-step bound?

**Q5.** Is there published prior art for a shared architectural solid serving
plan, elevation and section with per-object attribution and hidden-line output
(IFC-based BIM section engines, CGAL polygon-set/arrangement pipelines,
OpenCASCADE BRep section tools, academic 2.5D building models)? Point at the
specific papers or implementations worth reading, and at the failure modes they
report.

## 6. Invariants that must survive

- The document remains the semantic authority; the derived artifact is
  rebuildable and never edited directly.
- Every output fragment keeps source id, sub-ref and role; openings keep their
  host wall; measurements read from those.
- Deterministic output order; distances in metres; existing census expectations
  unchanged.
- Exactness for sloped and curved geometry stays a first-class path, not an
  approximation.
