# G4 Stage 6b · WS5-inventory (§5.4 steps 1–2)

**Status: WS5-inventory (§5.4 steps 1–2) is implemented for the measured headless production
CPU receiver/candidate path on branch `feat/g4-stage-6b-ws5-inventory`; review pending. It
does not select the shared capacity budget, adaptive leaf ceiling, degradation ladder or
scheduling policy, and does not claim Stage 6b closure, full WS5 memory accounting or M2
browser/GPU qualification.** Baseline is `origin/main` at
`455bdc395e673424dc3431e59a703b44500628f5`, after WS3 (`#627`) and WS6-measure (`#628`)
landed. Baseline evidence therefore already includes worker-resident generation publication.

The workstream delivers a reproducible, production-grounded resource inventory for Cabinet,
Hall, Grand Hall and Exhibition World (full and `noDielectric`), corrects the receiver byte
accounting that understated retention by an order of magnitude and now accounts the geometry
wrapper separately, removes the proven receiver representation waste, and measures
before/after retained bytes, construction heap, build time, serialization, cloning, ledger
accuracy, repeated-build behaviour and numerical parity. This covers the headless CPU
receiver and G4 candidate paths only; GPU allocations, booted canvas memory and the physical
M2 browser envelope are not measured here.

## 1. Scope and architecture

### 1.1 What changed

| File | Change |
| --- | --- |
| `g4/contract.ts` | `freezeContract` builds clones with key-ordered object spread instead of dynamic property stores, so large contract records keep fast properties instead of V8 dictionary mode; validation, deep clone, freezing and symbol rejection are unchanged. New `freezeOwned` validates and freezes a graph created inside the boundary in place, preserves shared immutable subtrees and rejects symbols, accessors, borrowed buffers and mutable collections. Both boundaries inspect all own property names, so non-enumerable accessors are rejected; `freezeOwned` also recursively validates and freezes non-enumerable nested data. `freezeContract` and `freezeOwned` share the same builtin, circular, accessor and plain-object validator helpers while preserving their clone vs in-place semantics. |
| `g4/receiver-coverage.ts` | Shares chart objects, chart keys, canonical domain keys and empty child arrays across cells; interns `[u,v]` points through `PointPool`; stores full-cell coverage sources without duplicate per-cell runtime sources; builds `cellById` lazily; freezes owned mesh graphs in place and replaces frozen cells only when a value changed during refinement; uses exact singleton fragment arrays instead of push-grown intermediate arrays; adds calibrated `receiverMeshAccountedBytes` and the generic heap-shape walker `plainDataAccountedBytes`; uses the calibrated model for `mesh.estimatedBytes`; validates an optional supplied `chartKey` against the leaf chart identity through a signature cache (rejecting `chart-key-mismatch`); refines default full-cell meshes without mutating a prior frozen mesh. |
| `g4/receiver-v1-geometry.ts` | Hoists shared chart/domain/key objects; removes the per-cell `polygon` array and uses exact rectangle/subdivision area for full-chart cells; adds `subdivideRect` and full-child fast paths; freezes `patchBindings` with `freezeOwned`, `summaries` and `solids` with `freezeContract`, and `leafPatchKeys` with `Object.freeze`; deduplicates exact duplicate projected triangles and only takes the `subdivideRect` fast path when the summed area matches the bounds and the convex projected polygons have pairwise-disjoint interiors (proving full-rectangle coverage without fabricating leaves in empty quadrants); the same proof decides full-child leaves in `subdivideLeaf`, so overlapping pieces cannot hide gaps behind matching area sums (the mesh then refuses overlapping coverage polygons); uses a `Map` for base patch keys and one loop for `leafPatchKeys`; exposes accounted wrapper and total receiver bytes (`wrapperAccountedBytes`, `accountedBytes`); preserves canonical `linkId`, receiver identity and transport semantics. |
| `g4/caustic-producer.ts` | `CausticMemoryReport` reports accounted receiver `receiverMeshBytes`, `receiverWrapperBytes` and `receiverAccountedBytes`; no scoring, reconstruction or withholding policy changes. |
| `g4/receiver-progressive.ts` | Optional `wrapperBytes` is charged with the mesh in `estimateProgressiveSessionBytes` (`breakdown.wrapper`, metadata bytes) and in the progressive session capacity/ownership plan before allocation. |
| `g4/receiver-worker-delivery.ts` | `G4ReceiverWorkerHostOptions.sessionOptions` accepts `wrapperBytes`, so host-created progressive sessions can receive and charge the wrapper estimate. |
| `tests/lib/render/g4/receiver-compaction-invariants.test.ts` | New 8-test regression suite for in-place owned freezing/shared subtrees, shared validator rules, non-enumerable accessor rejection and non-enumerable nested data freezing, large-record contract cloning, shared charts/keys/points/empty child lists, calibrated shape accounting (including shared objects/strings/heap numbers), optional `chartKey` rejection and reuse, and repeated refinement without mutating frozen prior meshes. |
| `tests/lib/render/g4/stage-2b-qualification.test.ts`, `stage-2c-bridge-progressive.test.ts`, `stage-2c-codec-worker.test.ts`, `stage-6a-producer.test.ts` | Expected 1,600-cell receiver estimate updated from `811520` to `2975531` B; wrapper accounting assertions, progressive session wrapper-charge and session-ledger assertions, worker-host `sessionOptions.wrapperBytes` forwarding assertion, and producer memory-report receiver totals assertions added. |
| `tests/lib/render/g4/stage-2c-v1-geometry.test.ts` | Regression tests with two identical overlapping right triangles covering half a patch (three leaves, 0.5 m² covered; no leaf in the empty quadrant) and two non-identical overlapping triangles whose summed area equals a full child leaf (mesh refuses `overlapping-coverage-polygons` instead of accepting the gap). |
| `tests/e2e/g4-stage-6b-ws5-inventory/field-parity.ts` | New reproducible field-parity generator: `emit <snapshot>` writes production candidate fields and covered areas for Cabinet and Hall; `compare <baseline> <after> <out>` writes the parity summary with provenance. |
| `tests/e2e/g4-stage-6b-ws5-inventory/*`, `tests/lib/render/g4/ws5-inventory/*` | Inventory, heap attribution (now with commit/branch/cleanliness/command provenance) and field-parity runners; measurement helpers split into `measure-common.ts`, `receiver-measure.ts` and `production-measure.ts` (re-exported by `measure.ts`); mesh-only heap windows release wrapper locals before measurement. |

No WS3 residency/publication interface, WS4a lifecycle/cache, reconstruction mathematics,
optical tolerance, transport contract or test gate was changed. The receiver estimator and
mesh representation remain owned by the existing receiver modules; there is no competing
residency, publication, cache or lifecycle mechanism.

### 1.2 Accounting model

`receiverMeshAccountedBytes(mesh)` delegates to `plainDataAccountedBytes` instead of the
former fixed 320 B/cell + 96 B/link guess. The generic walker applies a calibrated V8
heap-shape count to plain data: plain object header 24 B plus 8 B/slot; JS array 48 B
including backing header plus 8 B/element; latin1/UTF-16 string header 22 B plus character
bytes; non-Smi number 16 B HeapNumber; more than 1,024 keys adds a 40 B/key property
dictionary allowance. Each reachable object and each distinct string value is counted once,
so shared charts, keys, points, fragments and parent lists are charged once. The same model
accounts the geometry wrapper (`patchBindings`, `leafPatchKeys`, `summaries`, `solids`):
`buildV1ReceiverGeometry` returns `wrapperAccountedBytes` (incremental to the mesh) and
`accountedBytes` (mesh + wrapper), `CausticMemoryReport` reports `receiverMeshBytes`,
`receiverWrapperBytes` and `receiverAccountedBytes`, and
`estimateProgressiveSessionBytes`/session options accept `wrapperBytes` and charge it in
`breakdown.wrapper`. `mesh.estimatedBytes` remains mesh-only so that existing mesh
contracts are unchanged. The model excludes the V8 `WeakMap` refinement runtime,
allocator fragmentation and GC headroom; observed physical retention and total receiver
amplification are reported separately. The lazy `cellById` index is built only when
refinement or a by-id query needs it; its map entries (about 61 B per leaf when
materialized) are excluded from build-time `mesh.estimatedBytes`.

WS3 was already merged at baseline. The existing inline `CausticPublication` witness remains
for qualification paths; the production worker path uses a resident-generation descriptor
and `CausticTraceReference`. WS5 adds no second publication mechanism. The remaining finding
10/C7 work is therefore measurement and accounting: per-tile field/mesh/binding duplication
is already gone on the resident path, and this record quantifies the remaining descriptor,
reference and witness costs.

## 2. Method and host

- Host: Apple M2, arm64, 8 CPUs, 16 GiB physical memory, Node v26.7.0, macOS Darwin. Headless
  production CPU path (`buildV1ReceiverGeometry`, `produceCaustic`, D1 host, WS3
  `createCausticGenerationStore`), not a booted Stage/Preview canvas, not WebGPU/WebGL2 and
  not a physical M2 browser measurement.
- Fixtures and configs are in `tests/lib/render/g4/ws5-inventory/{fixtures,measure-common,receiver-measure,production-measure,measure}.ts`;
  runners are `tests/e2e/g4-stage-6b-ws5-inventory/{inventory,heap-attribution,field-parity}.ts`.
  Fixture material UUIDs are stabilised so bindings are deterministic.
- Retained bytes are forced-GC `heapUsed` deltas plus separately reported `arrayBuffers`.
  `retainedMeshOnlyBytes` is read after dropping the wrapper; `retainedAllBytes` includes the
  mesh and wrapper. `postBuildNoGcBytes` and `postRunNoGcHeapBytes` are deliberately
  uncollected-heap deltas immediately after synchronous work. They show transient allocation
  pressure and uncollected garbage; they are **not** retained memory and **not** peak memory.
- Each baseline/after inventory run uses `--cycles=5` and identical fixtures, configs and
  command. Timings are one diagnostic session per side, not paired statistical measurements;
  host load changed between runs (see §9).
- Heap attribution uses two V8 heap snapshots around a Cabinet 31.25 mm mesh-only build
  (wrapper dropped), with the raw snapshots removed after parsing. `heap-attribution-before.json`
  and `-after.json` carry commit, branch, `trackedSourceDirty` and command provenance.
- Field parity compares production candidate fields from separate baseline and after runs via
  `field-parity.ts emit` on each clean tree and `field-parity.ts compare`; `field-parity.json`
  records both emit provenances.

## 3. Receiver inventory: before and after

Baseline `origin/main` `455bdc395` vs clean WS5 source commit
`518a1b3a5abcf87ce38a58eeaf7923c6fd0846ad` (`trackedSourceDirty: false`). All rows use
`patchSizeM = 0.5`; budget configs use `maxLeaves = 8192`. "Retained" includes mesh and
wrapper; "Mesh" is mesh-only retained bytes; "Wrapper" is measured wrapper-only retained
bytes; "Wr. acc." and "Rec. acc." are `wrapperAccountedBytes` and
`receiverAccountedBytes` (mesh + wrapper accounted); "Est." is mesh-only
`mesh.estimatedBytes`; "Amp." is mesh-only retained/estimated; "Build" is the synchronous
receiver build. Budget configs that refuse with `receiver-leaf-budget-exceeded` on both sides
are omitted from the row list and noted below.

| Scene · config | Leaves | Retained MiB before → after | Reduction | Mesh MiB before → after | Wrapper MiB before → after | Wr. acc. MiB after | Rec. acc. MiB after | Est. MiB before → after | Mesh amp. before → after | Build ms before → after |
| --- | ---: | --- | --- | --- | --- | ---: | ---: | --- | --- | --- |
| Cabinet prod. 0.125 m | 2,112 | 11.85 → 4.30 | 2.76× (64%) | 11.67 → 4.20 | 0.18 → 0.10 | 0.22 | 3.55 | 1.02 → 3.32 | 11.46 → 1.26 | 212 → 106 |
| Cabinet WS6 0.03125 m | 33,792 | 172.76 → 56.17 | 3.08× (67%) | 171.32 → 54.59 | 1.44 → 1.58 | 1.67 | 55.98 | 16.45 → 54.30 | 10.42 → 1.01 | 3,101 → 1,433 |
| Hall prod. 0.25 m | 4,224 | 24.32 → 7.73 | 3.15× (68%) | 22.41 → 6.55 | 1.91 → 1.18 | 1.34 | 7.44 | 1.98 → 6.11 | 11.32 → 1.07 | 453 → 214 |
| Hall unconstr. 0.125 m | 16,224 | 85.24 → 26.51 | 3.21× (69%) | 83.25 → 25.25 | 1.99 → 1.26 | 1.89 | 26.07 | 7.76 → 24.19 | 10.73 → 1.04 | 1,523 → 726 |
| Grand Hall unconstr. 0.5 m | 23,881 | 199.90 → 70.75 | 2.83× (65%) | 161.36 → 43.23 | 38.53 → 27.52 | 27.76 | 65.52 | 11.24 → 37.77 | 14.35 → 1.14 | 7,266 → 2,026 |
| Grand Hall unconstr. 0.25 m | 76,862 | 495.90 → 158.54 | 3.13× (68%) | 458.75 → 130.63 | 37.15 → 27.91 | 30.18 | 154.30 | 36.86 → 124.12 | 12.45 → 1.05 | 15,163 → 4,453 |
| Exhibition full prod. 0.5 m | 6,619 | 56.38 → 20.04 | 2.81× (64%) | 46.75 → 12.87 | 9.64 → 7.18 | 7.28 | 17.88 | 3.06 → 10.60 | 15.28 → 1.21 | 2,981 → 1,066 |
| Exhibition full unconstr. 0.125 m | 62,931 | 371.26 → 118.76 | 3.13× (68%) | 361.16 → 111.55 | 10.10 → 7.21 | 9.86 | 115.25 | 30.21 → 105.39 | 11.96 → 1.06 | 10,750 → 3,756 |
| Exhibition `noDielectric` prod. 0.5 m | 6,619 | 56.56 → 20.09 | 2.82× (64%) | 46.92 → 12.91 | 9.64 → 7.18 | 7.28 | 17.88 | 3.06 → 10.60 | 15.34 → 1.22 | 3,092 → 1,015 |
| Exhibition `noDielectric` unconstr. 0.125 m | 62,931 | 371.35 → 118.73 | 3.13× (68%) | 361.25 → 111.56 | 10.09 → 7.18 | 9.86 | 115.25 | 30.21 → 105.39 | 11.96 → 1.06 | 10,409 → 4,030 |

Other measured receiver rows:

- **Budget refusals are unchanged:** Hall 0.125 m; Grand Hall 0.125/0.25/0.5 m; Exhibition
  full 0.125/0.25 m; Exhibition `noDielectric` 0.125/0.25 m all refuse with
  `receiver-leaf-budget-exceeded`. The budget is a leaf-count configuration in this harness,
  not the WS5 shared budget.
- **Bytes per leaf** fall to 1.7–3.1 KiB after starting at 5.2–8.8 KiB; the remaining cost is
  canonical `linkId` strings and the cell/link/neighbor object graph.
- **Wrapper accounting:** total receiver retained bytes are 1.00–1.21× the combined
  `receiverAccountedBytes` after the change. The accounted wrapper tracks large wrappers
  closely (Grand Hall 27.76/30.18 MiB accounted vs 27.52/27.91 MiB measured; Exhibition prod.
  7.28 vs 7.18 MiB), overstates the measured wrapper by up to 1.37× for Exhibition 0.125 m
  (9.86 vs 7.21 MiB) while the mesh estimate sits below mesh retention there (105.39 vs
  111.55 MiB), and is larger than the measured wrapper for the small Cabinet/Hall wrappers
  (0.22 vs 0.10 MiB Cabinet 0.125 m; 1.34 vs 1.18 MiB Hall 0.25 m). The combined receiver
  estimate stays within 1.00–1.21× observed total retention in every row.
- **Repeated build ×5** shows no cumulative retention trend beyond host noise. Cabinet prod.
  retained 11.21→11.16 MiB before (`retainedTrendBytes` −55,800) and 3.60→3.64 MiB after
  (+44,488); Hall prod. 24.22→24.32 before (+104,224) and 7.65→7.74 after (+95,328);
  Grand Hall 0.5 m 199.37→199.39 before (+17,616) and 70.28→70.30 after (+14,392);
  Exhibition full prod. 56.43→56.42 before (−8,248) and 19.95→19.95 after (+1,280);
  Exhibition `noDielectric` prod. 56.35→56.34 before (−6,800) and 19.95→19.94 after
  (−9,136). After the change, maximum post-release deltas stay below 0.1 MiB (0 B for
  Exhibition `noDielectric`, 672 B for Exhibition full, 98,976 B for Hall), compared with up
  to 0.15 MiB before (Cabinet 152,704 B and Hall 152,872 B); all five cycles per scene
  succeed with the same leaf count.
- **Post-build heap without GC** (transient allocation pressure, not peak): Cabinet 31.25 mm
  456.74 → 245.43 MiB; Cabinet prod. 44.86 → 24.92 MiB; Hall prod. 68.85 → 47.29 MiB; Hall
  unconstrained 229.83 → 111.93 MiB; Grand Hall 0.5 m 441.45 → 208.76 MiB; Grand Hall 0.25 m
  1,157.54 → 306.75 MiB; Exhibition prod. 147.58 → 62.54 MiB; Exhibition unconstrained
  883.12 → 438.61 MiB; `noDielectric` prod. 133.50 → 75.43 MiB; unconstr. 907.09 →
  450.65 MiB. The synchronous construction burst is about 1.5–3.8× smaller, but an actual
  peak envelope is still a WS5/browser measurement.
- **Structured-clone and serialization volume:** receiver `structuredClone` time falls in nine
  of ten rows, for example 600 → 386 ms (Cabinet 0.03125 m), 1,307 → 837 ms (Grand Hall
  0.25 m), 1,151 → 759 ms (Exhibition 0.125 m) and 1,029 → 815 ms (`noDielectric` 0.125 m);
  Grand Hall 0.5 m reads 386 → 423 ms (+9.5%), treated as single-session noise. `v8.serialize(mesh)`
  volume falls by about 10–12%, for example 79.77 → 70.63 MiB (Cabinet 0.03125 m),
  183.64 → 163.61 MiB (Grand Hall 0.25 m) and 168.09 → 150.77 MiB (Exhibition 0.125 m). The
  removed waste is mostly V8 object metadata/property-array overhead that serialization does
  not encode; logical transport volume is nearly unchanged.

## 4. Heap attribution: where the waste was

`heap-attribution-before.json` / `-after.json` compare V8 self-size deltas for a Cabinet
31.25 mm mesh-only build (wrapper dropped). The snapshot delta falls from **172.768 MiB
(3,644,868 nodes) to 54.956 MiB (1,443,422 nodes)**, cross-checking the retained-window result
(171.32 → 54.59 MiB mesh only). Before/after snapshots were taken from clean tracked sources
at `455bdc395` and `518a1b3a5`.

| V8 node type | Before delta | After delta | Main cause removed |
| --- | ---: | ---: | --- |
| array | 86.27 MiB | 9.94 MiB | `array:(object properties)` 53.06 → 1.50 MiB and push-grown elements arrays 27.96 → 8.44 MiB. Dynamic property assignment inside `freezeContract` pushed large records into dictionary/out-of-object property arrays; per-cell pushing of points, fragments, neighbor lists and child arrays grew many small arrays. |
| object | 35.90 MiB | 25.90 MiB | Per-cell duplicate `polygon`, duplicated chart objects and duplicated coverage source records (and wrapper clones). After the change, `object:Object` is 19.25 MiB (from 13.09 MiB) because fast properties now live in-object instead of in property arrays, while total object bytes still fall by 10 MiB. |
| number | 23.49 MiB | 10.71 MiB | Boxed HeapNumbers for non-Smi coordinates/areas held in property/element arrays. Shared interned points and removed polygons eliminate most duplicates; remaining HeapNumbers are canonical cell/link numeric fields. |
| string | 18.76 MiB | 7.67 MiB | `linkId` long strings 15.65 → 6.63 MiB (134,212 → 67,017 strings) and per-cell `v1-domain` strings removed by sharing. Remaining cost is canonical `linkId` strings plus short field keys. |
| object shape / hidden | 2.34 MiB + 4.18 MiB | 0.03 MiB + 0.09 MiB | V8 map transitions and `PropertyArray` backing stores from out-of-object clone shapes and hidden property arrays. |
| concatenated string | 1.03 MiB | 0.0002 MiB | String concatenation during dynamic property insertion/link identity construction. |

The remaining 54.96 MiB mesh at 31.25 mm is dominated by the contract-required receiver
structure: plain cell/link/neighbor objects (about 19.25 MiB), boxed numeric values (about
10.71 MiB), array backing/element stores (8.44 MiB elements + 1.50 MiB properties), Array
objects (6.64 MiB), canonical link strings (6.63 MiB), and other strings/shapes/code (about
1.8 MiB). The calibrated mesh model accounts 54.30 MiB, matching observed mesh retention at
1.01×. The wrapper is separate: after the change it is 27.52–27.91 MiB for the
23,881–76,862 leaf Grand Hall meshes (38.53–37.15 MiB before) and 7.18–7.21 MiB for
Exhibition (10.10–9.64 MiB before) because of large `leafPatchKeys` and binding structures,
versus 0.10–1.58 MiB for Cabinet and 1.18–1.26 MiB for Hall. `mesh.estimatedBytes` stays
mesh-only; the geometry result, producer memory report and progressive session estimate now
expose and charge the accounted wrapper separately (see §1.2, §5.1 and the ledger table).
The contract-forced canonical `linkId` string identity was kept; replacing it with indexed
storage would change receiver identity contracts and is left to a coordinated WS5/WS4a
decision if the value curves justify it.

## 5. Production-path inventory per scene

The production harness runs D1, then the caustic producer with the production budget, then
(where G4 publishes) the WS3 resident decoding check. D1 is unchanged by this slice; its
ledger/physical mismatch is reported because WS5 capacity selection must not inherit it
silently. "Physical" is forced-GC heap + `arrayBuffers` retained by the D1 host or G4
candidate/runtime; measured release deltas are noisy under conservative stack scanning.

| Scene | D1 ledger MiB | D1 physical MiB before → after | Physical/ledger | G4 outcome (baseline → after) | Receiver demand notes |
| --- | ---: | --- | ---: | --- | --- |
| Cabinet | 0.52 | 1.72 → 1.73 | 3.31× | `published` @ 0.125 m, 2,112 leaves, 32,768 roots | Production budget fits; WS6 0.03125 m is 33,792 leaves / 56.17 MiB retained after. |
| Hall | 4.71 | 8.45 → 8.45 | 1.79× | `published` @ 0.25 m, 4,224 leaves, 32,768 roots | Producer coarsens from requested 0.125 m; 0.125 m needs 16,224 leaves / 26.51 MiB after. |
| Grand Hall | 80.08 | 133.52 → 133.54 | 1.67× | `absent` / `no-caustic-caster` | Headless fixture has no caustic caster. All budget sizes ≤0.5 m refuse; unconstrained demand is 23,881 leaves / 70.75 MiB at 0.5 m and 76,862 leaves / 158.54 MiB at 0.25 m after. |
| Exhibition full | 17.27 | 29.78 → 29.79 | 1.73× | `withheld` / `ordinary-partition-unqualified` | Production uses 0.5 m coarsened 6,619 leaves / 20.04 MiB after. 0.125 m needs 62,931 leaves / 118.76 MiB after; 0.25 m also exceeds the 8,192-leaf budget. |
| Exhibition `noDielectric` | 17.28 | 29.57 → 29.54 | 1.71× | `withheld` / `forward-commit-refused` | Same receiver sizes as full (20.09 MiB / 118.73 MiB after); D1 published. Forward refuses before commit (`released` reports store released, ledger holdings 0). |

D1 physical stays the same before and after within forced-GC noise (Cabinet 1.72 → 1.73 MiB,
Hall 8.45 → 8.45 MiB, Grand Hall 133.52 → 133.54 MiB, Exhibition full 29.78 → 29.79 MiB,
`noDielectric` 29.57 → 29.54 MiB), confirming no D1 ownership change. The D1 modeled ledger
consistently understates observed host retention by 1.67–3.31× across scenes; this is a WS5
accounting item, not corrected here because D1 storage is outside this slice's ownership. G4
D1 retention reported in the G4 ledger (`d1RetainedBytes`) is similarly a modeled number.

### 5.1 G4 published production paths (Cabinet and Hall)

| Measure | Cabinet before | Cabinet after | Hall before | Hall after |
| --- | ---: | ---: | ---: | ---: |
| G4 endpoint time | 4,166 ms | 4,656 ms | 8,196 ms | 7,753 ms |
| Receiver phase | 253 ms | 142 ms | 558 ms | 288 ms |
| Forward phase | 3,176 ms | 3,698 ms | 5,172 ms | 5,434 ms |
| Reconstruction phase | 387 ms | 491 ms | 977 ms | 1,156 ms |
| Ledger peak live CPU | 21.51 MiB | 21.51 MiB | 25.27 MiB | 25.27 MiB |
| Caustic retained physical (heap + AB) | 13.32 MiB | 3.49 MiB | 27.27 MiB | 11.60 MiB |
| Caustic retained heap / arrayBuffers | 13.28 / 0.04 MiB | 3.45 / 0.04 MiB | 26.90 / 0.38 MiB | 11.22 / 0.38 MiB |
| WS3 descriptor modeled resident | 11.12 MiB | 10.24 MiB | 24.25 MiB | 22.46 MiB |
| WS3 descriptor JSON / serialized | 4,548 / 4,001 B | 4,548 / 4,001 B | 8,943 / 7,871 B | 8,943 / 7,871 B |
| WS3 reference JSON / serialized | 3,677 / 3,259 B | 3,677 / 3,259 B | 8,033 / 7,115 B | 8,033 / 7,115 B |
| Reference clone (median) | 0.0067 ms | 0.0072 ms | 0.0061 ms | 0.0067 ms |
| Inline witness serialized | 5.86 MiB | 5.27 MiB | 12.91 MiB | 11.64 MiB |
| Inline witness clone | 38.8 ms | 31.7 ms | 86.5 ms | 69.2 ms |
| Inline witness trace JSON / typed bytes | 6.28 MB / 35,904 B | 6.28 MB / 35,904 B | 13.32 MB / 310,080 B | 13.31 MB / 310,080 B |
| Post-run no-GC heap (uncollected, not peak) | 865.7 MiB | 600.5 MiB | 2,769.7 MiB | 2,703.4 MiB |

**Modeled component ledger reported by the production G4 memory report.** These are the
reported modeled components after the change, including the new wrapper charge; peak live
is the ledger maximum, not the sum of resident components.

| Report component | Cabinet after (MiB) | Hall after (MiB) |
| --- | ---: | ---: |
| Receiver mesh (`receiverMeshBytes`) | 3.33 | 6.11 |
| Receiver wrapper (`receiverWrapperBytes`) | 0.22 | 1.34 |
| Receiver accounted (`receiverAccountedBytes`) | 3.55 | 7.44 |
| Store moment | 0.77 | 1.55 |
| Graph adjacency | 0.19 | 0.34 |
| CG temporary | 0.18 | 0.35 |
| Field | 0.29 | 0.58 |
| RHS resident | 0.02 | 0.17 |
| D1 retained (modeled) | 0.53 | 4.79 |
| D1 peak (modeled) | 0.57 | 5.16 |
| Transfer bytes modeled | 6.02 | 12.98 |
| Ledger peak live CPU | 21.51 | 25.27 |
| Capacity ceiling | 128.00 | 128.00 |

Observations:

- The receiver phase is smaller after the change (Cabinet 253 → 142 ms, Hall 558 → 288 ms),
  while G4 endpoint time varies with host load (Cabinet 4,166 → 4,656 ms, Hall 8,196 →
  7,753 ms; forward/reconstruction phase changes dominate) and is not claimed as a paired
  improvement. Receiver build times in §3 are the direct same-harness measurement.
- The physical G4 scalar window falls from 13.32 to 3.49 MiB (Cabinet) and 27.27 to 11.60 MiB
  (Hall). The Cabinet scalar window is noisy: two clean runs read 3.48 and 3.49 MiB, and an
  earlier complete run of the same code read 6.66 MiB; Hall read 11.55–11.60 MiB across those
  runs. Only the Hall reduction is treated as a stable quantitative ratio.
- **WS3 finding 10 / adjudication C7 status:** production publication uses the resident
  descriptor and `CausticTraceReference`: descriptor and reference transfer only a few KiB of
  JSON/V8 bytes per publication/tile request, the worker keeps the candidate, and the store
  reports one resident generation on install and zero after dispose. The inline witness
  still clones the whole trace (5.27 MiB / 31.7 ms Cabinet; 11.64 MiB / 69.2 ms Hall after),
  but it is not the production worker path. The WS5 receiver compaction reduces the witness
  and candidate sizes; it does not add another transfer path.
- **Remaining modeling gap:** the WS3 descriptor charge (10.24 MiB Cabinet, 22.46 MiB Hall)
  is above the observed physical G4 scalar window: 1.94× for the stable Hall reading (22.46
  vs 11.60 MiB); for Cabinet it is 2.93× in this clean run (10.24 vs 3.49 MiB), and 1.54×
  against the earlier 6.66 MiB reading, so the Cabinet scalar window has GC/baseline noise of
  several MiB. The descriptor charge is therefore a conservative upper estimate rather than
  a measured phase-timeline cost. WS5 must reconcile the capacity charge and descriptor
  estimate with measured physical storage and add the `WeakMap` runtime, shared ledger
  accounting and GC headroom; this is not selected here.
- **Transient garbage:** `postRunNoGcHeapBytes` is large (about 0.6–0.9 GiB Cabinet, 2.7
  GiB Hall across runs). These numbers are uncollected heaps after work, not live memory and
  not peak memory; they show that construction garbage can be much larger than retained
  storage and that a real peak envelope needs browser/GC tracing in WS5. They are not
  reported as savings.
- D1 and G4 phase times, physical G4 windows and post-build transient measures vary between
  single runs; receiver topology, identities, digests and `mesh.estimatedBytes` are
  deterministic forced-GC quantities. Retained receiver windows repeat within about 1%,
  except the noisy Hall unconstrained 0.125 m row (26.51 MiB in this run vs 23.39 MiB in an
  earlier clean run of the same commit).

### 5.2 Grand Hall and Exhibition outcomes

These are existing production outcomes, not regressions or fixes in this slice:

- **Grand Hall:** the headless fixture has no caustic caster, so G4 endpoint is `absent`
  with `no-caustic-caster`; production receiver demand is still measured. At 0.125 m the
  budget refuses; at 0.5 m unconstrained demand is 23,881 leaves (70.75 MiB retained after,
  vs 199.90 MiB before), and at 0.25 m it is 76,862 leaves (158.54 MiB after, vs 495.90 MiB
  before). The 8,192-leaf ceiling cannot admit 0.5 m Grand Hall even after compaction. A
  mirror/lens caster witness is required in WS7; WS5/WS6-correct must not assume Grand Hall
  G4 publishes at the current uniform grid.
- **Exhibition full:** G4 is withheld with `ordinary-partition-unqualified` (existing WS1
  dielectric partition policy); the receiver builder still constructs the coarsened 0.5 m
  mesh (6,619 leaves, 20.04 MiB after) and D1 publishes. At 0.125 m unconstrained demand is
  62,931 leaves / 118.76 MiB after; 0.25 m and 0.125 m exceed the 8,192-leaf ceiling.
- **Exhibition `noDielectric`:** D1 publishes (29.54 MiB physical vs 17.28 MiB ledger); G4
  reaches forward transport and is withheld with `forward-commit-refused` after 3,587 ms
  before / 1,777 ms after; receiver phase is 3,494 → 1,674 ms and no candidate is retained.
  Labels are `forward-commit-refused`, `receiver-coarsened`, `relative-rgb-ledger`. The
  reconciled response stays within the existing contract; this slice does not change forward
  admission.

## 6. Numerical parity and compatibility

- **Topology/identity parity:** across all 10 successful receiver configs on all five
  fixtures, leaf/cell/link/fragment/component/neighbor/binding counts and the SHA-256 digests
  of `topologyIdentity`, `cellIdentity`, face links, neighbors, bindings and
  `leafPatchKeys` are byte-for-byte equal before and after. `cellIdentity` equality includes
  receiver identity and canonical `linkId`s; material UUIDs were stabilised so bindings are
  deterministic. Production D1 status and G4 outcome/reason/residency counts are unchanged.
- **Geometry area parity:** Cabinet and Hall total covered areas are unchanged. Grand Hall
  and Exhibition total covered area differs by at most 6.31e-7 m² (relative 1.61e-10) and
  4.47e-7 m² (relative 5.49e-10) respectively, because full-chart cells now use the exact
  rectangle area instead of clip-polygon rounding. Cabinet production has 26 of 2,112 cells
  differing by at most 8.33e-17 m²; Hall production has 416 of 4,224 differing by at most
  7.11e-15 m².
- **Field parity (production published paths):** compared candidate fields from clean
  baseline and after runs (`field-parity.json`; baseline `455bdc395`, after `518a1b3a5`).
  Cabinet: 104 of 35,923 numeric values differ, maximum absolute difference 1.94e-16,
  maximum relative difference 5.37e-15; mean flux is identical (`6.175624567439154`). Hall:
  1,664 of 71,827 numeric values differ, maximum absolute difference 1.25e-14, maximum
  relative difference 2.85e-13; mean flux is identical (`18.67884563758984`). Field object
  structure, cell IDs, method and sources are identical; serialized field bytes change
  919,583 → 919,282 (Cabinet) and 1,677,833 → 1,675,111 (Hall) only through the tiny
  covered-area rounding in per-cell values; no precision or reconstruction contract was
  changed.
- **Downstream tests:** existing focused Stage 2b/3c/publication/coverage/reconstruction,
  progressive bridge and Stage 6a producer suites pass; see §8.

## 7. Implications and remaining bottlenecks

This record completes §5.4 steps 1–2 only. It does not select the final shared budget,
adaptive leaf ceiling, degradation ladder or scheduling policy.

- **WS5 shared capacity and scheduling:** use the calibrated mesh estimate plus the explicit
  wrapper charge; the combined receiver estimate is 1.00–1.21× observed total retention.
  Replace the still-modeled D1 ledger (1.67–3.31× under observed) and WS3 descriptor charge
  (about 1.5–2.9× over the observed G4 scalar window, with noisy Cabinet scalar readings; 1.54–2.93× Cabinet, 1.94× Hall)
  with phase-timeline/measured accounting in step 4. The baseline inventory is ready:
  receivers are now 2.76–3.21× smaller in retained bytes, 2.0–3.6× faster to build in this
  session, and 1.5–3.8× smaller in post-build heap. Remaining WS5 work is the physical M2
  envelope and browser peak measurement, budget/budget-envelope selection, eviction, slicing
  and GC/headroom policy; uncollected construction heaps of about 0.6–0.9 GiB (Cabinet) and
  2.7 GiB (Hall) need explicit transient treatment. The Grand Hall leaf-budget refusal and
  Exhibition 0.125 m demand (62,931 leaves / 118.76 MiB after) are the binding capacity cases.
- **WS4b relightable retention:** size the per-source retention allocation against the
  corrected published-candidate baseline (about 3.5–6.7 MiB physical across clean and noisy
  Cabinet readings / 10.24 MiB modeled, and 11.6 MiB physical / 22.46 MiB modeled for Hall,
  plus the per-source field and statistics), not the former
  inflated/understated mesh numbers. It must share the WS5 capacity ledger; no relightable
  retention was added here.
- **WS6-correct adaptive allocation:** uniform 0.125 m demand is 33,792 leaves for Cabinet
  (56.17 MiB after), 16,224 for Hall (26.51 MiB), 76,862 for Grand Hall 0.25 m (158.54 MiB)
  and 62,931 for Exhibition 0.125 m (118.76 MiB). The corrected representation remains too
  large for the 8,192-leaf budget in Grand Hall and Exhibition, so adaptive 2:1 leaf
  allocation and value curves are still required; the compacted baseline lowers the cost per
  leaf but does not choose the spatial configuration.
- **WS7 production qualification:** booted Stage/Preview measurements on WebGPU and forced
  WebGL2 remain outstanding. They must add GPU allocations, render textures/buffers, browser
  peak memory and real Grade/withholding outcomes. Resolution witnesses and Grand Hall
  mirror/lens caster admission remain Stage 6b open items. No hardware/GPU improvement is
  claimed here.

### 7.1 Remaining expensive representations

- **Canonical `linkId` strings** (about 6.6 MiB at Cabinet 31.25 mm) and per-link/cell
  objects remain contract-forced for receiver identity and adjacency; indexing them would
  change a public receiver contract and needs WS5/WS4a coordination.
- **Wrapper structures** (`leafPatchKeys`, `patchBindings`, summaries/solids) reach
  27.5–27.9 MiB measured (27.76–30.18 MiB accounted) for Grand Hall and 7.2 MiB measured
  (7.28–9.86 MiB accounted) for Exhibition, and 0.10–1.58 MiB for Cabinet and 1.18–1.26 MiB
  for Hall; `leafPatchKeys` repeats a key for every leaf. The wrapper is now accounted,
  reported and charged separately from `mesh.estimatedBytes`; a future leaf→base-cell mapping
  could remove some duplication only with contract review.
- **D1 storage and GPU/G3 allocations** are outside this headless inventory; WS0 mounted
  evidence records G3 pass buffers (6.96 MB per pass) and device indicators. D1 ledger
  inaccuracy stays a documented WS5/coupled-D1 accounting dependency.
- **Transient rebuild memory** (post-build no-GC, repeated rebuild cache/pressure and
  uncollected heaps) is quantifiable but not peak-bounded on this path; it remains WS5
  scheduling/GC and WS7 hardware evidence work.

## 8. Verification

Run from the worktree after the final source changes (commands and results are recorded in
the PR):

```sh
npm run check
npm run check:docs
npm run test:arch
(cd apps/editor && npx vitest run tests/lib/render/g4/receiver-compaction-invariants.test.ts \
  tests/lib/render/g4/stage-2c-v1-geometry.test.ts \
  tests/lib/render/g4/stage-2b-qualification.test.ts \
  tests/lib/render/g4/stage-3c-publication.test.ts \
  tests/lib/render/g4/stage-6b-ws3-resident-generation.test.ts \
  tests/lib/render/g4/stage-6b-ws3-production.test.ts \
  tests/lib/render/g4/receiver-coverage-and-pilots.test.ts \
  tests/lib/render/g4/receiver-rebin-and-integration.test.ts \
  tests/lib/render/g4/receiver-reconstruction.test.ts \
  tests/lib/render/g4/domain-and-primitives.test.ts \
  tests/lib/render/g4/stage-2c-bridge-progressive.test.ts \
  tests/lib/render/g4/stage-2c-codec-worker.test.ts \
  tests/lib/render/g4/stage-6a-producer.test.ts)
```

Result: `npm run check` reports 0 errors (17 pre-existing warnings), `npm run check:docs`
passes and `npm run test:arch` passes 298 tests in 12 files. The listed focused suites pass 136
tests in 13 files (including the 8 compaction invariant tests and the 8 geometry tests); the
merged WS4a suites (`stage-6b-ws4a-lifecycle`, `stage-6b-ws4a-dependencies`,
`stage-6a-integration`) pass 38 tests in 3 files. The focused suites cover corrected
accounting, shared-subtree freezing/immutability, non-enumerable property validation, wrapper
charge and worker-host forwarding, refinement lifecycle, overlap-safe full-rect and full-child
subdivision and numerical/qualification compatibility. No timing improvement is claimed from
the single-session measurements except the observed receiver build and clone timings above;
they are diagnostic, not a paired performance verdict.

## 9. Limitations and reproduction

Limitations: headless Node CPU receiver and G4 candidate path only; no booted Stage/Preview
canvas, GPU/WebGPU/WebGL2 or M2 browser peak/RSS measurement; forced-GC retained windows
include host compilation and conservative stack-scanning noise (several MiB for scalar
process windows; release deltas ±1–8 MiB), so physical G4 scalar retention is approximate
(Cabinet read 3.48/3.49 MiB in two clean runs and 6.66 MiB in an earlier complete run; Hall
read 11.55–11.60 MiB); receiver retained windows repeat within about 1% except Hall
unconstrained 0.125 m (26.51 vs 23.39 MiB across two runs of the same commit); `postRunNoGc`
measures uncollected garbage, not peak; single session timings are not statistical and run
under varying host load (load average about 5 during the recorded after run); the headless
Grand Hall has no caster and Exhibition G4 outcomes are existing withholding/refusal states.
Baseline evidence was recorded at `455bdc395` (`trackedSourceDirty: false`); after evidence
was recorded from clean tracked source at WS5 commit
`518a1b3a5abcf87ce38a58eeaf7923c6fd0846ad` (`trackedSourceDirty: false`). Later review
follow-up changes (`receiver-worker-delivery.ts` host option type, non-enumerable freeze
validation in `contract.ts`, the `fullRectBounds`/full-child duplicate-triangle and overlap
guard in `receiver-v1-geometry.ts`, tests and docs) and the merge of current main `33f5a908f`
(WS4a #629) do not alter receiver digests/areas, candidate fields or production outcomes on
the measured fixtures: a fresh merged-tree 1-cycle inventory matched all 18 receiver rows,
field parity changed 0 values, and production statuses are unchanged. The recorded
heap/physical/timing figures remain tied to `518a1b3a5`. The M2 browser qualification
window is reserved for WS5/WS7; this is not hardware-qualified evidence.

Reproduce from the repo root at the after commit. The runners and fixtures are new files in
this branch and do not exist at baseline `455bdc395`; for the baseline run, copy
`apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/` and
`apps/editor/tests/lib/render/g4/ws5-inventory/` from the after commit into a detached
`455bdc395` worktree (with `node_modules` linked and `apps/editor/.svelte-kit` copied as
needed; untracked copies do not change the tracked-source cleanliness check). `WS5_GIT_BRANCH`
is only a provenance label for detached worktrees (`baseline-origin/main` or
`feat/g4-stage-6b-ws5-inventory`), not real git state. Baseline and after commands are then
identical:

```sh
NODE_OPTIONS="--expose-gc --max-old-space-size=6144" \
  npx vite-node --config apps/editor/vitest.config.ts \
  apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/inventory.ts \
  docs/qa/g4-stage-6b/ws5-inventory/inventory-after.json --cycles=5
NODE_OPTIONS="--expose-gc --max-old-space-size=6144" \
  npx vite-node --config apps/editor/vitest.config.ts \
  apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/heap-attribution.ts \
  docs/qa/g4-stage-6b/ws5-inventory/heap-attribution-after.json
NODE_OPTIONS="--expose-gc --max-old-space-size=6144" \
  npx vite-node --config apps/editor/vitest.config.ts \
  apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/field-parity.ts emit /tmp/ws5-field-after.json
NODE_OPTIONS="--expose-gc --max-old-space-size=6144" \
  npx vite-node --config apps/editor/vitest.config.ts \
  apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/field-parity.ts \
  compare /tmp/ws5-field-before.json /tmp/ws5-field-after.json \
  docs/qa/g4-stage-6b/ws5-inventory/field-parity.json
```

Evidence files:

- [`inventory-before.json`](inventory-before.json) — baseline `455bdc395` per-scene receiver
  and production inventory (forced GC, 5 cycles); provenance `trackedSourceDirty: false`.
- [`inventory-after.json`](inventory-after.json) — clean WS5 source commit `518a1b3a5`
  per-scene inventory with identical configs, digests and production runs; provenance
  `trackedSourceDirty: false`.
- [`heap-attribution-before.json`](heap-attribution-before.json) /
  [`heap-attribution-after.json`](heap-attribution-after.json) — V8 heap-snapshot attribution
  for the Cabinet 31.25 mm mesh-only build, baseline `455bdc395` vs after `518a1b3a5`, both
  clean, including provenance.
- [`field-parity.json`](field-parity.json) — Cabinet and Hall production field parity
  summary generated by `field-parity.ts compare`, including both emit provenances
  (`455bdc395` clean baseline vs `518a1b3a5` clean after).

**Readiness statement for WS5 capacity selection:** §5.4 steps 1–2 are complete for the
measured headless production CPU receiver and G4 candidate path: the inventory is
reproducible with clean provenance, the order-of-magnitude receiver accounting discrepancy
is corrected and independently cross-checked with V8 heap snapshots, the geometry wrapper is
accounted, reported and charged separately from the mesh estimate, and proven in-scope
receiver waste is removed with measured savings and preserved topology, identity and
numerical precision. The baseline is ready for WS5 steps 3–7. The shared capacity budget,
value curves, physical device envelope, adaptive leaf ceiling, degradation ladder and
scheduling policy remain intentionally unselected, and GPU/browser/peak memory and D1 or
descriptor phase-timeline accounting remain open WS5/WS7 work.
