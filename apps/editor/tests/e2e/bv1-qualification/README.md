# BV1 optical BVH qualification

The fixture qualifies the pinned `biskiq-optics-bvh` alias (`three-mesh-bvh`
0.10.1) through the isolated adapter. It does not route production V1 queries.

## Reproduce

```sh
cd apps/editor
npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5356 --strictPort
node tests/e2e/bv1-qualification/run.mjs /tmp/bv1-proof
node tests/e2e/bv1-qualification/run-orbit.mjs /tmp/bv1-orbit-dev
```

Built Preview:

```sh
npx vite build --config tests/e2e/bv1-qualification/vite.orbit.config.ts
npx vite preview --config tests/e2e/bv1-qualification/vite.orbit.config.ts --port 5357 --strictPort
ORBIT_URL=http://localhost:5357/tests/e2e/bv1-qualification/orbit.html \
  node tests/e2e/bv1-qualification/run-orbit.mjs /tmp/bv1-orbit-preview
```

## Adapter

`src/lib/render/bvh-adapter.ts` is the only module that imports
`biskiq-optics-bvh`; `tests/lib/render/optics-bvh-boundary.arch.case.ts` holds
that in `npm run test:arch`. It exports `buildOpticalMeshBVH` (indirect,
`targetLeafSize`, optional `maxDepth`), the lazy WebGPU loader,
`createOpticalBvhComputeData` and one admission path,
`installOpticalBvhComputeData`. That function packs the snapshot, measures the
packed `geometry`/`nodes`/`objects` byte lengths, primitive and node counts
(`measureOpticalBvhLayout`) and returns:

- `installed` when the layout fits the device limits and generation budget;
- `refused` when the build overruns the 60-entry traversal stack or a buffer,
  binding, primitive or node limit; the compute data is disposed;
- `superseded` when a later install or `dispose()` replaced the call; it wrote
  nothing.

`BVHComputeData` disposes its previous storage before its own depth check, so
an in-place rebuild cannot keep the previous product. A new optical generation
is a new compute data; a refused candidate leaves the previous one untouched.

## Checks

- `optics-bvh-migration.test.ts`: the alias reports `REVISION` 0.10.1; the
  `three-mesh-bvh` resolved from `@threlte/extras` is 0.9.x and still exports
  `MeshBVHHelper`; the worker build is indirect; the covered hit; a
  non-identity permutation keeps original triangle indices and a second
  `resolveTriangleIndex` corrupts them.
- `shapecast.ts` reaches the library only through the adapter, and every
  compute data is admitted through `installOpticalBvhComputeData` against the
  real device limits. It reproduces the pinned upstream `testRays`,
  `testGetVertex` and `testTriangleIndices`; `run.mjs` asserts exact values.
- `testIdentity`: the source geometry is one `InterleavedBuffer`, stride 8,
  laid out `[uv1.xy, sentinel, position.xyz, uv.xy]`, so the source order,
  offsets and stride all differ from the packed `position`/`uv`/`uv1` layout
  (stride 7). Every one of the 27 packed vertices is read back on the GPU and
  must equal the source word for word, and the sentinel must never appear. Two
  occurrences share the geometry, one mirrored; three material groups and a
  draw range leave gaps. The GPU occurrence record, original triangle through
  the indirect permutation, material group, vertex indices, interpolated UV and
  UV1 and both packed word offsets must equal a CPU brute force. Gaps and
  triangles outside the draw range must miss.
- `testRefitRebuild`: two meshes share index storage with nonuniform and
  mirrored transforms; a third is non-indexed. GPU first hit, occurrence,
  original triangle, vertex order and UV1 equal a CPU Möller–Trumbore brute
  force at first install, after `updateTransforms()` and after a topology
  rebuild. A held first install lets the latest install complete; the stale
  one reports `superseded` and leaves storage unchanged. Negative controls
  (wrong index mapping, wrong endpoint, wrong occurrence, wrong original
  triangle) each fail the same comparison.
- Packed-byte accounting: the measured geometry bytes equal an independent
  count (index words plus vertices × stride per unique geometry), object bytes
  equal one record per occurrence, primitives equal the source triangles, and
  node bytes are whole 64-byte nodes.
- Refusals start from the measured layout and raise one field at a time:
  geometry over the binding limit, nodes over `maxBufferSize`, objects over the
  binding limit, a missing byte count, primitives and nodes over budget. A real
  over-budget install is refused and the adapter releases what it packed.
  Dispose during a pending install reports `superseded`, releases every
  buffer and drops the write.
- `testFailurePaths`: a generation installs and dispatches, then its real
  `GPUDevice` is destroyed. `BVHComputeData` holds no device reference, so the
  owner disposes it on loss; a pending install at that moment is `superseded`
  and every buffer is released. An over-depth candidate generation (200
  skewed triangles, `maxDepth` 200) is refused before packing any storage while
  the previous generation is not released and still dispatches the correct
  value. The same over-depth rebuild in place is refused and released.
- `run-orbit.mjs` mounts the real `@threlte/extras` `OrbitControls` over a real
  Threlte Canvas and drives left-drag orbit, right-drag pan, wheel zoom and
  teardown in dev and built Preview.

## Measured result

Browser: headless Chromium on an Apple M2, Chromium WebGPU on Apple Metal.

| Check | Result |
| --- | --- |
| `testRays` | `[1, 1, 300, 0, 0, 1, 0]` |
| `testGetVertex` | all 326 float values equal CPU |
| `testTriangleIndices` | `[4.5, 1, 0.5, 0.5, 4, 1, 1, 1]` |
| Interleaved source | position 3/3, uv 6/2, uv1 0/2, one buffer, stride 8 |
| Interleaved readback | 27 vertices × 7 words equal the source; 0 sentinel reads |
| Identity fixture | 0 mismatches; 2 occurrences, 5 active triangles, 0 excluded hits |
| Packed layout | position 0/3, uv 3/2, uv1 5/2, stride 7 |
| Indirect triangle order | `[1, 3, 4, 6, 7]` |
| Refit / rebuild / after stale | 0 mismatches against CPU brute force |
| Stale completion | latest `installed`, stale `superseded`, storage unchanged |
| Negative controls | wrong mapping 4, wrong endpoint 1, wrong occurrence 1, wrong triangle 1 mismatches |
| Measured layout (3 occurrences) | 2,784 geometry + 1,280 nodes (20) + 432 objects bytes; 36 primitives; all equal the independent count |
| Device limits | maxBufferSize 268,435,456; maxStorageBufferBindingSize 134,217,728 |
| Refusals | geometry binding, nodes buffer, objects binding, unmeasured, primitive and node budget each refused; measured layout admitted |
| Over-budget install | `refused` at 12 > 11 primitives; geometry, nodes, objects released |
| Dispose during install | `superseded`; geometry, nodes, objects released; storage unchanged |
| Device loss | `destroyed`, `Device was destroyed.`; read 0.5 before loss; pending `superseded`; all released |
| Over-depth new generation | `refused` (compute stack depth); no candidate storage; previous generation unreleased, reads 0.5 |
| Over-depth in place | `refused`; geometry, nodes, objects released |
| Browser / GPU errors | 0 |

`npm ls three three-mesh-bvh biskiq-optics-bvh @threlte/extras` resolves
`biskiq-optics-bvh` 0.10.1 and Extras' `three-mesh-bvh` 0.9.10 against one
Three 0.187.0.

The production client build (`npm run build`) contains no
`biskiq-optics-bvh`, `three-mesh-bvh` or `BVHComputeData` text, so the alias and
the WebGPU subpath stay out of ordinary startup. Both are reached only from the
qualification fixture until V1 adapts them. The client output is 52 MB, the same
as before this change because no application module imports the adapter.

## Regression journeys

Run from `apps/editor`:

```sh
npx vitest run tests/lib/authoring/stage/stage-pick-differential.test.ts \
  tests/lib/visitor/visitor-camera-director.test.ts \
  tests/lib/render/optics-bvh-migration.test.ts
LF5_PORT=5356 node tests/e2e/lf5-qualification/run.mjs /tmp/lf5-proof
LF5_PORT=5356 LF5_PENETRATION=1 node tests/e2e/lf5-qualification/run.mjs /tmp/lf5-penetration
LF6_PORT=5356 node tests/e2e/lf6-qualification/run.mjs /tmp/lf6-proof
```

Measured on the same head:

- Stage picking differential: 2 tests pass (400 samples per fixture).
- Visitor camera director: 12 tests pass.
- LF5: WebGPU and WebGL2 pass with an empty failure list; the continuous-surface
  adversary also passes on both backends with zero sealed median and p95.
- LF6: WebGPU passes every check and publishes the retained bounce; WebGL2
  withholds it and passes the PBR probe; both report an empty failure list and
  zero browser or GPU errors.

`npm run test:arch` passes, including the optics BVH import boundary.
`npm run check` reports 0 errors. `npm run build` succeeds.
