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

## Checks

- `shapecast.ts` imports `biskiq-optics-bvh` only through
  `src/lib/render/bvh-adapter.ts`. It reproduces the pinned upstream
  `testRays`, `testGetVertex` and `testTriangleIndices`.
- `run.mjs` asserts exact values, not only result length: first/any hit,
  distance, exclusive endpoint (`maxDist` equal to the hit is a miss, beyond it
  hits), traversal constants, every readback vertex, index identity, and the
  indexed/unindexed boxes.
- `testIdentity` packs two occurrences that share index storage, one mirrored.
  The geometry has three material groups and a draw range that leaves a gap.
  It compares the GPU occurrence record, original triangle through the indirect
  permutation, material group, vertex indices, interpolated UV and UV1, and
  both packed word offsets with an independent CPU brute force. Gaps and
  triangles outside the draw range must miss. The interleaved layout is
  `position` 3 words, `uv` 2 and `uv1` 2, stride 7. The indirect packer has one
  root, so group identity is resolved from the original triangle index against
  the source groups.
- `testRefitRebuild` uses three meshes: two share index storage with nonuniform
  and mirrored transforms; one is non-indexed. It compares GPU first-hit
  distance, occurrence name, original triangle, vertex order and interpolated
  UV1 with an independent CPU Möller–Trumbore brute force. It then moves an
  instance and calls `updateTransforms()`, replaces topology and calls
  `update()`, and runs a controlled stale completion: the first update's BVH
  promise is held while the latest update installs. The held update resolves
  after release and must not replace storage. Disposal during a pending update
  records the released attributes and checks that the pending write did not
  replace storage.
- Negative controls inject a wrong index mapping, an incorrect endpoint
  decision, a wrong occurrence and a wrong original triangle; the same
  comparison reports each one.
- `getOpticalBvhRefusal` checks each packed buffer against the real
  `maxBufferSize` and `maxStorageBufferBindingSize`, then checks the primitive
  and node counts against a fixed qualification budget. The fixture proves the
  accepted layout passes and that an over-buffer, over-binding, over-primitive
  and over-node layout each returns a refusal message.
- `testFailurePaths` destroys a real `GPUDevice` after a completed dispatch and
  records `device.lost`. It then replaces a packed mesh with a 101-level skew
  BVH and calls `update()`; the upstream stack-depth guard throws before any
  new buffers are written. Both paths dispose every packed storage attribute
  (`geometry`, `nodes`, `objects`).
- `run-orbit.mjs` mounts the real `@threlte/extras` `OrbitControls` over a real
  Threlte Canvas and drives left-drag orbit, right-drag pan, wheel zoom and
  teardown in dev and built Preview.

## Measured result

Browser: headless Chromium on an Apple M2, Chromium WebGPU on Apple Metal.

| Check | Result |
| --- | --- |
| `testRays` | `[1, 1, 300, 0, 0, 1, 0, 0, 1, 3]` |
| `testGetVertex` | all 326 float values equal CPU |
| `testTriangleIndices` | `[4.5, 1, 0.5, 0.5, 4, 1, 1, 1]` |
| Identity fixture | zero mismatches; 2 occurrences, 5 active triangles, 0 excluded hits |
| Identity layout | position 0/3, uv 3/2, uv1 5/2, stride 7 |
| Identity records | `identity-a` 0, `identity-b` 1; both group 0, 5 primitives |
| Indirect triangle order | `[1, 3, 4, 6, 7]` |
| Refit / rebuild / latest | zero mismatches against CPU brute force |
| Controlled stale completion | latest installed; stale release left storage unchanged |
| Dispose during pending update | released geometry, nodes, objects; storage unchanged |
| Wrong index mapping | 4 mismatches detected |
| Wrong endpoint | 1 mismatch detected |
| Wrong occurrence | 1 mismatch detected |
| Wrong original triangle | 1 mismatch detected |
| Device limits | maxBufferSize 268,435,456; maxStorageBufferBindingSize 134,217,728 |
| Limit refusals | buffer, binding, primitive budget and node budget each refused |
| Packed fixture bytes | 2,784 geometry + 896 nodes + 432 objects |
| Attribute stride | 7 words |
| Device loss | `reason: destroyed`, `Device was destroyed.` |
| Device-loss scratch release | geometry, nodes, objects |
| Over-depth rebuild | `BVHComputeData: BVH depth overruns the compute stack depth.` |
| Over-depth scratch release | geometry, nodes, objects |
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
node tests/e2e/lf5-qualification/run.mjs /tmp/lf5-proof
LF5_PENETRATION=1 node tests/e2e/lf5-qualification/run.mjs /tmp/lf5-penetration
node tests/e2e/lf6-qualification/run.mjs /tmp/lf6-proof
```

Measured on the same head:

- Stage picking differential: 2 tests pass (400 samples per fixture).
- Visitor camera director: 12 tests pass.
- LF5: WebGPU and WebGL2 pass with an empty failure list; the continuous-surface
  adversary also passes on both backends with zero sealed median and p95.
- LF6: WebGPU passes every check and publishes the retained bounce; WebGL2
  withholds it and passes the PBR probe; both report an empty failure list and
  zero browser or GPU errors.

`npm run check` reports 0 errors. `npm run build` succeeds.
