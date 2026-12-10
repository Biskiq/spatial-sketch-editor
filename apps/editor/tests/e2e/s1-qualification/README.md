# S1 · surface correspondence qualification

Contract: [S1 · Surface correspondence at the first shared consumers](../../../../../docs/plans/t2-light-and-form/surfaces-and-craft.md#s1--surface-correspondence-at-the-first-shared-consumers).

S1 answers “which points and frames survived?” between two accepted geometry
revisions. It never reconstructs identity from positions: every role comes from
its owner (Form kernel provenance, Layout pick ranges and lineage, import pins),
and every map comes from a witnessed relation.

## Where it lives

| Owner | Module | What it answers |
| --- | --- | --- |
| Native Form | [`surface-chart.ts`](../../../../../packages/geometry-core/src/surface-chart.ts), [`surface-transition.ts`](../../../../../packages/geometry-core/src/surface-transition.ts) | Cap points in the profile plane through the inverse authored scale; side points as (segment key, source curve parameter, authored height). Source-parameter endpoints come from the very subdivision that generated the vertex (`EvaluatedProfile.pointEdgeParams`, `FormMesh.segmentParams`, `FormMesh.vertexPoint`). Revolved bodies are refused (S2). |
| Shared chart math | [`chart-geometry.ts`](../../../../../packages/geometry-core/src/chart-geometry.ts), [`chart-validity.ts`](../../../../../packages/geometry-core/src/chart-validity.ts), [`chart-transition.ts`](../../../../../packages/geometry-core/src/chart-transition.ts) | Conservative overlap of trimmed chart domains, per-pair first fundamental form (isometry vs deformation, `METRIC_TOLERANCE` 1e-7), births, deaths, dormant successors. A domain carries a map only when it is finite, non-collapsed, non-degenerate on the surface, unfolded and singly covered (`CHART_DEGENERATE_RELATIVE` 1e-12, `CHART_OVERLAP_RELATIVE` 1e-9); shared triangle edges are compatible boundaries. Reversed, unwitnessed, defective, nonfinite-metric, conflicting-source and conflicting-successor pieces are ambiguous with no map. Each piece declares `mapEligible`/`inverseEligible`, which `toOld`/`toNew` obey. Physical change is separate from surviving correspondence ([`chart-placement.ts`](../../../../../packages/geometry-core/src/chart-placement.ts)): each piece reports `worstDisplacement` (exact, at the vertices of each overlapping chart piece) and `physicallyUnchanged` (isometry, no displacement within `PLACEMENT_TOLERANCE` 1e-9, unchanged coverage within `COVERAGE_TOLERANCE` 1e-9). `touchedRoleKeys` and the transition bounds cover every role that is not physically unchanged, so a rigid move or an equal-area domain change is map-eligible *and* touched. A successor whose chart orientation is flipped against its predecessor is `reversed-orientation` (no map); a rigid world rotation keeps the chart orientation and survives. Transitions carry previous/next identities. Barycentrics outside [0,1] ± 1e-6 are refused. |
| Layout | [`layout-correspondence.ts`](../../../src/lib/render/correspondence/layout-correspondence.ts) | Wall sides charted by the builder's exact development attribution (centre-line chainage, base-relative height); persistent `wall-side` roles from the builder's pick ranges (`paintSide`); reveals/bridges/tops revision-local. Room floors/lids in world X/−Z; a dormant lid is a present identity with zero area. Relations only from accepted `LayoutSurfaceLineage`. [`layout-surface-answers.ts`](../../../src/lib/render/correspondence/layout-surface-answers.ts) answers traced Wall and Region triangles from the existing physical builders: Region top (parity +1) and underside (parity −1) are persistent X/−Z charts keyed by the builder's precedence `surfaceRefs`; Region edges, Wall reveals, bridges and tops are revision-local with an evaluable triangle-local chart and Void/carrier provenance. |
| Occurrence boundary | [`occurrence-transition.ts`](../../../src/lib/render/correspondence/occurrence-transition.ts) | Composes an owner's local transition with the previous and next occurrence transforms: unchanged placement keeps the local touched roles; a rigid translation or proper rotation keeps every map and touches every covered role; a handedness change refuses all correspondence. World bounds from the transformed local boxes. Scene placement stays outside `geometry-core`. |
| Imports | [`import-correspondence.ts`](../../../src/lib/render/correspondence/import-correspondence.ts) | Source address (pin, mesh, primitive, triangle, barycentrics, material group); connected oriented islands; identical pin + rigid motion = isometry, non-rigid = deformation, handedness change refused; a replaced/re-exported pin has no point map. |
| Trace bridge | [`trace-primitive.ts`](../../../src/lib/render/correspondence/trace-primitive.ts), [`trace-correspondence.ts`](../../../src/lib/render/correspondence/trace-correspondence.ts), [`trace-participants.ts`](../../../src/lib/render/correspondence/trace-participants.ts), [`bvh-adapter.ts`](../../../src/lib/render/bvh-adapter.ts) `opticalBvhSlotOrder` | Active ranges are the LF6 draw policy's intersections of drawRange and material groups (gaps skipped, overlaps drawn once per group, unaligned ranges refused). The owned primitive keeps each entry's source triangle and material; source draw indices stay untouched. Packed hit (`objectIndex`, slot = `indices.w`, barycentrics in index order) → owned triangle resolved exactly once through the build's slot order → source triangle, material and the owner's `SurfaceAnswer` (owner, role, chart kind, oriented side, intrinsic point, chart parity, construction hints, evaluator and revision). World position, normal (signed cofactor), derivatives, occurrence-transform parity and full world-chart parity. Invalid slot orders, singular/non-affine/nonfinite transforms (`TRANSFORM_DETERMINANT_FLOOR` 1e-12 relative) and invalid hits are refused. Interned records and packed arrays keep material, barycentrics, derivatives and both parities. |

## Qualification

| Exit case | Test |
| --- | --- |
| Native Form extent increase, scale, moved smooth control, moved/added hole, plane change, closing-edge phase, corrupted provenance, digest invariance | [`packages/geometry-core/tests/surface-correspondence.test.ts`](../../../../../packages/geometry-core/tests/surface-correspondence.test.ts) |
| Conservative negatives: shared edge vs multiple cover, fold, collapsed chart, degenerate surface, nonfinite input and metric, extrapolated barycentrics, conflicting sources vs seam join, conflicting successors, identities/touched roles/bounds | [`packages/geometry-core/tests/chart-transition-conservative.test.ts`](../../../../../packages/geometry-core/tests/chart-transition-conservative.test.ts) |
| Physical change and cross-revision orientation: unchanged control, rigid translation, rigid rotation and turn-over, equal-area domain change, every winding reversed (same coverage and metric) with its control; Form hole moved at equal area, extrusion height moving the top cap, Form with every winding reversed | [`packages/geometry-core/tests/chart-transition-placement.test.ts`](../../../../../packages/geometry-core/tests/chart-transition-placement.test.ts) |
| Real Wall rigid plan displacement and Level elevation change, unchanged Wall control; occurrence unchanged, translated, rotated and mirrored; top-cap move under a fixed placement in world bounds | [`tests/lib/render/correspondence/s1-placement-correspondence.test.ts`](../../lib/render/correspondence/s1-placement-correspondence.test.ts) |
| Arc Wall split at a known chainage (with and without the witness), Opening move, compatible join, incompatible (reversed) merge, dormant lid open/close, revision-local reveals with evaluable charts, Region Void move (top/underside in place, nothing into either hole), Region face parity | [`tests/lib/render/correspondence/s1-layout-correspondence.test.ts`](../../lib/render/correspondence/s1-layout-correspondence.test.ts) |
| Real active-range bridge: drawRange ∩ groups with gap and overlap, unaligned/empty refusal, exactly-once resolution, invalid hit/slot order/transform refusals, non-indexed primitive, transform vs chart mirror, packing | [`tests/lib/render/correspondence/s1-trace-bridge.test.ts`](../../lib/render/correspondence/s1-trace-bridge.test.ts) |
| Real participants (Form with hole, Layout Wall with Opening, Layout Region with Void, import with material runs) under a rotated placement: every drawn triangle probed by a ray, position vs hit, normal vs rendered winding, tangency, chart parity and finite-difference derivatives | [`tests/lib/render/correspondence/s1-trace-participants.test.ts`](../../lib/render/correspondence/s1-trace-participants.test.ts) |
| Imports: islands, rigid/non-rigid/mirrored motion, replaced source, pins/touched roles/bounds, barycentric and transform refusal, shared answer | [`tests/lib/render/correspondence/s1-trace-import-correspondence.test.ts`](../../lib/render/correspondence/s1-trace-import-correspondence.test.ts) |
| Study reader: Window +0.5 m and Stele extent/scale on the unmodified LF1 recipe; recipe save bytes unchanged | [`chart-reader.test.ts`](./chart-reader.test.ts) |

Refresh the committed evidence:

```bash
S1_WRITE_EVIDENCE=1 npx vitest run tests/e2e/s1-qualification/chart-reader.test.ts
```

Evidence (`./evidence`):

- `study-window-remap-trace.json` — the S1 remap trace for the Study Window move:
  matched area, born area, false matches (0), births, refused old samples (and
  how many sit in the moved Window's authored hole core), work, initial error
  (worst world distance of a mapped sample), final error (chart round trip) and
  `missingInverse` (mapped samples whose inverse refused, counted separately).
  Per piece: class, worst metric error and map/inverse eligibility.
  `meshReconstruction` rebuilds every rendered vertex of both revisions from its
  owner's chart. `rayWitness` casts a ray at the previous rendered Wall for up to
  4000 mapped samples, resolves the hit through the BV1 side table and compares
  role, chart phase, position, normal and derivatives with the claim.
- `study-window-chart-overlay.svg` — chart-space overlay of both Wall sides:
  old domain (grey), new domain (blue), born samples (orange), refused old
  samples (red), any false match (magenta; none).
- `study-stele-remap-trace.json` — the Stele lengthened ×1.5 and stretched ×1.2
  in X: every role a deformation, new band births, exact round trip, no missing
  inverse. `authoredMapResidual` locates each claimed old point on the previous
  evaluated mesh and compares the authored edit applied to it with the new point.
  `metricRatios` gives per-role derivative stretch ranges; `meshReconstruction`
  rebuilds the rendered Form mesh from the chart.

The reader is dev/test only and does not modify the shared LF1 fixture. L0 owns
the Laboratory runner that will consume this trace.
