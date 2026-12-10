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
| Shared chart math | [`chart-geometry.ts`](../../../../../packages/geometry-core/src/chart-geometry.ts), [`chart-transition.ts`](../../../../../packages/geometry-core/src/chart-transition.ts) | Conservative overlap of trimmed chart domains, per-pair first fundamental form (isometry vs deformation), births, deaths, dormant successors, reversed or unwitnessed sources (ambiguous, no map), seam refusal of the inverse. |
| Layout | [`layout-correspondence.ts`](../../../src/lib/render/correspondence/layout-correspondence.ts) | Wall sides charted by the builder's exact development attribution (centre-line chainage, base-relative height); persistent `wall-side` roles from the builder's pick ranges (`paintSide`); reveals/bridges/tops revision-local. Room floors/lids in world X/−Z; a dormant lid is a present identity with zero area. Relations only from accepted `LayoutSurfaceLineage`. |
| Imports | [`import-correspondence.ts`](../../../src/lib/render/correspondence/import-correspondence.ts) | Source address (pin, mesh, primitive, triangle, barycentrics, material group); connected oriented islands; identical pin + rigid motion = isometry, non-rigid = deformation, handedness change refused; a replaced/re-exported pin has no point map. |
| Trace bridge | [`trace-correspondence.ts`](../../../src/lib/render/correspondence/trace-correspondence.ts), [`bvh-adapter.ts`](../../../src/lib/render/bvh-adapter.ts) `opticalBvhSlotOrder` | Packed hit (`objectIndex`, slot = `indices.w`, barycentrics in index order) → original triangle resolved exactly once through the build's slot order, material group and role from the side table, world position/normal (inverse transpose)/derivatives and parity. Owned per-active-range primitive; source draw indices untouched. Interned records and packed arrays for bulk use. |

## Qualification

| Exit case | Test |
| --- | --- |
| Native Form extent increase, scale, moved smooth control, moved/added hole, plane change, closing-edge phase, corrupted provenance, digest invariance | [`packages/geometry-core/tests/surface-correspondence.test.ts`](../../../../../packages/geometry-core/tests/surface-correspondence.test.ts) |
| Arc Wall split at a known chainage (with and without the witness), Opening move, compatible join, incompatible (reversed) merge, dormant lid open/close, revision-local reveals | [`tests/lib/render/correspondence/s1-layout-correspondence.test.ts`](../../lib/render/correspondence/s1-layout-correspondence.test.ts) |
| BV1 probes: non-identity order (double resolution would fail), one-hot and interior barycentrics, two occurrences, shared index with different groups, mirrored winding, draw-range gap; import islands, rigid/non-rigid/mirrored motion, replaced source | [`tests/lib/render/correspondence/s1-trace-import-correspondence.test.ts`](../../lib/render/correspondence/s1-trace-import-correspondence.test.ts) |
| Study reader: Window +0.5 m and Stele extent/scale on the unmodified LF1 recipe; recipe save bytes unchanged | [`chart-reader.test.ts`](./chart-reader.test.ts) |

Refresh the committed evidence:

```bash
S1_WRITE_EVIDENCE=1 npx vitest run tests/e2e/s1-qualification/chart-reader.test.ts
```

Evidence (`./evidence`):

- `study-window-remap-trace.json` — the S1 remap trace for the Study Window move:
  matched area, born area, false matches (0), births, refused old samples (and
  how many sit in the moved Window's authored hole core), work, initial error
  (worst world distance of a mapped sample) and final error (chart round trip).
- `study-window-chart-overlay.svg` — chart-space overlay of both Wall sides:
  old domain (grey), new domain (blue), born samples (orange), refused old
  samples (red), any false match (magenta; none).
- `study-stele-remap-trace.json` — the Stele lengthened ×1.5 and stretched ×1.2
  in X: every role a deformation, new band births, exact round trip.

The reader is dev/test only and does not modify the shared LF1 fixture. L0 owns
the Laboratory runner that will consume this trace.
