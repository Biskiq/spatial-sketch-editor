# V1 optical geometry qualification

Run the mathematical and lifecycle cases from the repository root.

```sh
V1_TLAS_EVIDENCE=1 npm run test:fast -- apps/editor/tests/e2e/v1-qualification
```

Run the raster and dedicated-worker cases from `apps/editor`. Start the standalone
Vite fixture, then use the second command in another shell. The runner uses a task-owned
Chromium and closes it. The fixture asserts the initialized backend and fails on page
errors, refused controls or missing depth samples.

```sh
npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5358 --strictPort
node tests/e2e/v1-qualification/run.mjs /tmp/v1-browser.json
```

## Geometric and runtime witnesses

- The independent plane/area reference reads the emitted draw buffers. It compares original
  face, draw group, sidedness, world metres and barycentric order on scaled and mirrored copies
  of an interleaved mesh. The deliberately swapped weights produce a different UV1.
- L0 Study and sealed-room rays use its production Layout representation. The bounded void case
  uses a planned, rotated opening through the upper carrier and checks a clear centre, the
  visible top, underside and the attributed void edge. The S1 Stele uses the native evaluator
  and render builder, then moves and changes its extrusion extent.
- A 2 mm opening and 5 μm shutter exercise remote occlusion, release, finite exclusive endpoints
  and a one-occurrence refit among 51 occurrences. The large-coordinate case checks self-hit,
  a near-parallel ray and a 2 μm separation after a bounded restart. The transparent controls
  exercise equal-distance groups, base and data-map alpha, unavailable coverage, sheet
  attenuation and homogeneous extinction.
- The browser uses both initialized product backends. It compares covered and rejected
  interior pixel centres in actual colour draws, and checks radial metres and sidedness in the
  LF capture at the corresponding cubemap centres. Two LF centre rays escape on each backend.
  The six depth hits per backend agree within 21.2 μm at a 5 m far plane. The comparison tolerance
  is 50 μm for raster depth. The exhaustive test allows 0.1 μm for Layout metric distance and
  independently checks the exact original triangle on the controlled mesh and Region.
- The imported glTF MASK fixture distinguishes vertex alpha from decoded base alpha and
  exercises the declared UV1 transform. The strict opacity controls test below, equal and
  above cutoff. Swapping red and green in a separate data map changes four actual raster
  readings per backend. Both product backends use Three r187's node opacity path, which
  reads red when the texture sample is converted to a scalar. The V1 plan assumed the legacy
  green-channel shader. This correction follows the measured World without changing LF rendering.
- The browser cancels a 4,096-ray packet across a source edit, restores the occurrence under
  a distinct asset generation, and measures a remote ray changing from 1 to 2 m. The refit
  visits three of five TLAS nodes, sends one occurrence and zero mesh or pixel bytes, and
  builds no BLAS. The mounted World control queries the LF3 registration and verifies that an
  accepted move invalidates the reading and unmount retires the lease.

## TLAS decision

The 192-occurrence slat set uses 512 finite rays in each of eight alternating paired runs.
Each variant must agree with exhaustive occurrence bounds. ObjectBVH uses snapshot-only
proxies and its shapecast callback. Its Float32 proxy bounds need conservative padding,
including after refit. The unpadded variant missed five grazing bounds candidates.

| Measured quantity | Binned SAH | ObjectBVH |
| --- | ---: | ---: |
| Nodes refit after one rigid move | 9 | 383 |
| Bounds tests over 512 rays | 20,298 | 19,904 |
| Candidate occurrences after broad phase | 523 | 523 |
| Median cold build | 0.91 ms | 4.50 ms |
| Median rigid refit | 0.011 ms | 0.216 ms |
| Median traversal of 512 rays | 1.11 ms | 2.08 ms |
| Median topology rebuild | 0.90 ms | 3.56 ms |

The binned SAH keeps the same leaf candidates with about 2% more bounds tests and limits a
rigid update to the moved leaf and its ancestors. Rebuild on membership or mesh topology change
and when refit doubles the tree's original estimated cost. The cost regression moves retained
geometry across the tree and verifies a rebuild with zero BLAS builds. The raw timing pairs are
local comparative observations. The paired median saving for one refit plus 512 casts
was 0.54 ms with a 95% paired bootstrap interval of 0.28–1.17 ms (4,096 resamples,
seed 20261210). TLAS numeric bytes omit JavaScript object overhead, while the
upstream ObjectBVH estimate includes its proxies. [Paired timing and work](./evidence/tlas.json).

The browser fixture ran on macOS 15.8.2 arm64 with Chromium 153.0.8010.12. Its initial
snapshot uses two BLAS ranges across three occurrences and retains 400 geometry bytes,
72 acceleration bytes and eight coverage bytes. [Browser readback, work and cancellation](./evidence/browser.json).

## Query boundary

The worker owns transferred copies of active geometry, with one indirect BLAS per active
range and a content-keyed lease shared by equal meshes. Raster draws keep their own buffers.
V1 uses level-zero coverage and does not interpret arbitrary nodes, mip-dependent silhouettes,
refraction or deformed vertices. After an unqualified intersection it reports uncertainty.
Unknown geometry without qualified conservative bounds makes the acceptance uncertain.
Only admitted thin-sheet coefficients and homogeneous extinction are evaluated in straight
segments. Product thick or otherwise unsupported transmission returns uncertainty.

The build retains the BV1 WebGPU packing boundary. V1 runs the dedicated worker on either
renderer backend and does not install an optical GPU traversal. Worker batches check
cancellation between 32-ray chunks. A single synchronous BLAS build can finish after
supersession, and its acknowledgement is drained before the next delta. Publication and reply
checks refuse the obsolete generation.
