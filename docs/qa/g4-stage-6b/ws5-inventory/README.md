# G4 Stage 6b · WS5-inventory (§5.4 steps 1–2)

**Status: inventory and in-scope waste removal implemented on branch
`feat/g4-stage-6b-ws5-inventory`; review pending. It does not select the shared capacity
budget, adaptive leaf ceiling, degradation ladder or scheduling policy, and does not claim
Stage 6b closure or M2 browser qualification.** Baseline is `origin/main` at
`455bdc395e673424dc3431e59a703b44500628f5`, after WS3 (`#627`) and WS6-measure (`#628`)
landed. Baseline evidence therefore already includes worker-resident generation publication.

The workstream delivers a reproducible, production-grounded resource inventory for Cabinet,
Hall, Grand Hall and Exhibition World (full and `noDielectric`), corrects the receiver byte
accounting that understated retention by an order of magnitude, removes the proven receiver
representation waste, and measures before/after retained bytes, construction heap, build
time, serialization, cloning, ledger accuracy, repeated-build behaviour and numerical parity.

## 1. Scope and architecture

### 1.1 What changed

| File | Change |
| --- | --- |
| `g4/contract.ts` | `freezeContract` builds clones with key-ordered object spread instead of dynamic property stores, so large contract records keep fast properties instead of V8 dictionary mode; validation, deep clone, freezing and symbol rejection are unchanged. New `freezeOwned` validates and freezes a graph created inside the boundary in place, preserves shared immutable subtrees and rejects symbols, accessors, borrowed buffers and mutable collections. |
| `g4/receiver-coverage.ts` | Shares chart objects, chart keys, canonical domain keys and empty child arrays across cells; interns `[u,v]` points through `PointPool`; stores full-cell coverage sources without duplicate per-cell runtime sources; builds `cellById` lazily; freezes owned mesh graphs in place and replaces frozen cells only when a value changed during refinement; uses exact singleton fragment arrays instead of push-grown intermediate arrays; adds calibrated `receiverMeshAccountedBytes` (and generic `plainDataAccountedBytes`) and uses it for `mesh.estimatedBytes`; validates optional supplied `chartKey` against the leaf chart identity; refines default full-cell meshes without mutating a prior frozen mesh. |
| `g4/receiver-v1-geometry.ts` | Hoists shared chart/domain/key objects; removes the per-cell `polygon` array and uses exact rectangle/subdivision area for full-chart cells; adds `subdivideRect` and full-child fast paths; freezes owned `patchBindings`, `summaries` and `solids` with `freezeOwned`; uses a `Map` for base patch keys and one loop for `leafPatchKeys`; exposes accounted wrapper and total receiver bytes (`wrapperAccountedBytes`, `accountedBytes`); preserves canonical `linkId`, receiver identity and transport semantics. |
| `g4/caustic-producer.ts` | `CausticMemoryReport` reports accounted receiver `receiverMeshBytes`, `receiverWrapperBytes` and `receiverAccountedBytes`; no scoring, reconstruction or withholding policy changes. |
| `g4/receiver-progressive.ts` | Optional `wrapperBytes` is charged with the mesh in `estimateProgressiveSessionBytes` (`breakdown.wrapper`, metadata bytes) and in the progressive session capacity/ownership plan before allocation. |
| `g4/contract.ts` | `freezeContract` and `freezeOwned` share the same builtin, circular, accessor and plain-object validator helpers while preserving their clone vs in-place semantics. |
| `tests/lib/render/g4/receiver-compaction-invariants.test.ts` | New 7-test regression suite for in-place owned freezing/shared subtrees, shared validator rules, large-record contract cloning, shared charts/keys/points/empty child lists, calibrated shape accounting (including shared objects/strings/heap numbers), optional `chartKey` rejection, and repeated refinement without mutating frozen prior meshes. |
| `tests/lib/render/g4/stage-2b-qualification.test.ts` | Expected 1,600-cell receiver estimate updated from `811520` to `2975531` B for the calibrated model. |
| `tests/e2e/g4-stage-6b-ws5-inventory/*`, `tests/lib/render/g4/ws5-inventory/*` | Inventory, heap attribution and field-parity runners; measurement helpers split into `measure-common.ts`, `receiver-measure.ts` and `production-measure.ts` (re-exported by `measure.ts`). |

No WS3 residency/publication interface, WS4a lifecycle/cache, reconstruction mathematics,
optical tolerance, transport contract or test gate was changed. The receiver estimator and
mesh representation remain owned by the existing receiver modules; there is no competing
residency, publication, cache or lifecycle mechanism.

### 1.2 Accounting model

`receiverMeshAccountedBytes(mesh)` replaces the former fixed 320 B/cell + 96 B/link guess
with a calibrated V8 heap-shape count: plain object header 24 B plus 8 B/slot; JS array 48 B
including backing header plus 8 B/element; latin1/UTF-16 string header 22 B plus character
bytes; non-Smi number 16 B HeapNumber; more than 1,024 keys adds a 40 B/key property
dictionary allowance. Each reachable object and each distinct string value is counted once,
so shared charts, keys, points, fragments and parent lists are charged once. The same
`plainDataAccountedBytes` model accounts the geometry wrapper (`patchBindings`,
`leafPatchKeys`, `summaries`, `solids`): `buildV1ReceiverGeometry` returns
`wrapperAccountedBytes` (incremental to the mesh) and `accountedBytes` (mesh + wrapper),
`CausticMemoryReport` reports `receiverMeshBytes`, `receiverWrapperBytes` and
`receiverAccountedBytes`, and `estimateProgressiveSessionBytes`/session options accept
`wrapperBytes` and charge it in `breakdown.wrapper`. The model excludes the V8 `WeakMap`
refinement runtime, allocator fragmentation and GC headroom; observed physical
amplification is reported separately.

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
- Fixtures and configs are in `tests/lib/render/g4/ws5-inventory/{fixtures,measure}.ts`;
  runners are `tests/e2e/g4-stage-6b-ws5-inventory/{inventory,heap-attribution}.ts`. Fixture
  material UUIDs are stabilised so bindings are deterministic.
- Retained bytes are forced-GC `heapUsed` deltas plus separately reported `arrayBuffers`.
  `retainedMeshOnlyBytes` is read after dropping the wrapper; `retainedAllBytes` includes the
  mesh and wrapper. `postBuildNoGcBytes` and `postRunNoGcHeapBytes` are deliberately
  uncollected-heap deltas immediately after synchronous work. They show transient allocation
  pressure and uncollected garbage; they are **not** retained memory and **not** peak memory.
- Each baseline/after run uses `--cycles=5` and identical fixtures, configs and command.
  Timings are one diagnostic session per side, not paired statistical measurements.
- Heap attribution uses two V8 heap snapshots around a Cabinet 31.25 mm mesh-only build
  (wrapper dropped), with the raw snapshots removed after parsing.

## 3. Receiver inventory: before and after

Baseline `origin/main` `455bdc395` vs clean WS5 source commit `84232407b`
(`trackedSourceDirty: false`). All rows use `patchSizeM = 0.5`;
budget configs use `maxLeaves = 8192`. "Retained" includes mesh and wrapper; "Mesh" is
mesh-only retained bytes; "Est." is `mesh.estimatedBytes`; "Amp." is mesh-only
retained/estimated; "Build" is the synchronous receiver build. Budget configs that refuse
with `receiver-leaf-budget-exceeded` on both sides are omitted from the row list and noted
below.

| Scene · config | Leaves | Retained MiB before → after | Reduction | Mesh MiB | Wrapper MiB | Est. MiB before → after | Mesh amp. before → after | Build ms before → after |
| --- | ---: | --- | --- | --- | --- | --- | --- | --- |
| Cabinet prod. 0.125 m | 2,112 | 11.85 → 4.33 | 2.74× (63%) | 11.67 → 4.19 | 0.18 → 0.14 | 1.02 → 3.32 | 11.46 → 1.26 | 212 → 93 |
| Cabinet WS6 0.03125 m | 33,792 | 172.76 → 56.19 | 3.07× (67%) | 171.32 → 54.59 | 1.44 → 1.61 | 16.45 → 54.30 | 10.42 → 1.01 | 3,101 → 1,193 |
| Hall prod. 0.25 m | 4,224 | 24.32 → 7.91 | 3.07× (67%) | 22.41 → 6.56 | 1.91 → 1.35 | 1.98 → 6.11 | 11.32 → 1.07 | 453 → 186 |
| Hall unconstr. 0.125 m | 16,224 | 85.24 → 26.70 | 3.19× (69%) | 83.25 → 25.26 | 1.99 → 1.44 | 7.76 → 24.19 | 10.73 → 1.04 | 1,523 → 618 |
| Grand Hall unconstr. 0.5 m | 23,881 | 199.90 → 73.37 | 2.72× (63%) | 161.36 → 43.36 | 38.53 → 30.02 | 11.24 → 37.77 | 14.35 → 1.15 | 7,266 → 1,543 |
| Grand Hall unconstr. 0.25 m | 76,862 | 495.90 → 161.18 | 3.08× (67%) | 458.75 → 130.77 | 37.15 → 30.41 | 36.86 → 124.12 | 12.45 → 1.05 | 15,163 → 3,783 |
| Exhibition full prod. 0.5 m | 6,619 | 56.38 → 20.47 | 2.75× (64%) | 46.75 → 12.86 | 9.64 → 7.62 | 3.06 → 10.60 | 15.28 → 1.21 | 2,981 → 940 |
| Exhibition full unconstr. 0.125 m | 62,931 | 371.26 → 119.19 | 3.11× (68%) | 361.16 → 111.57 | 10.10 → 7.62 | 30.21 → 105.39 | 11.96 → 1.06 | 10,750 → 3,212 |
| Exhibition `noDielectric` prod. 0.5 m | 6,619 | 56.56 → 20.53 | 2.75× (64%) | 46.92 → 12.91 | 9.64 → 7.62 | 3.06 → 10.60 | 15.34 → 1.22 | 3,092 → 918 |
| Exhibition `noDielectric` unconstr. 0.125 m | 62,931 | 371.35 → 119.20 | 3.12× (68%) | 361.25 → 111.55 | 10.09 → 7.65 | 30.21 → 105.39 | 11.96 → 1.06 | 10,409 → 3,326 |

Other measured receiver rows:

- **Budget refusals are unchanged:** Hall 0.125 m; Grand Hall 0.125/0.25/0.5 m; Exhibition
  full 0.125/0.25 m; Exhibition `noDielectric` 0.125/0.25 m all refuse with
  `receiver-leaf-budget-exceeded`. The budget is a leaf-count configuration in this harness,
  not the WS5 shared budget.
- **Bytes per leaf** fall to 2–3 KiB after starting at 5–9 KiB (2 KiB for every row except
  the 3 KiB Grand Hall 0.5 m and Exhibition 0.5 m rows); the remaining cost is canonical
  `linkId` strings and the cell/link/neighbor object graph.
- **Repeated build ×5** shows no cumulative retention trend beyond host noise. Cabinet prod.
  retained 11.76→11.70 MiB before (`retainedTrendBytes` -55,800) and 3.62→3.65 MiB after
  (+32,800); Hall prod. 24.22→24.32 before (+104,224) and 7.83→7.92 after (+95,208);
  Grand Hall 0.5 m 199.38→199.39 before (+17,616) and 72.90→72.91 after (+7,664);
  Exhibition prod. 56.43→56.42 before (-8,248) and 20.43→20.42 after (-1,600);
  Exhibition `noDielectric` prod. 56.34→56.34 before (-6,800) and 20.42→20.42 after
  (-5,904). After the change, maximum post-release deltas stay below 0.1 MiB (0 for Grand
  Hall and Exhibition `noDielectric`, 2,032 B for Exhibition full), compared with up to
  0.15 MiB before (Cabinet 152,704 B and Hall 152,872 B), and all five cycles per scene
  succeed with the same leaf count.
- **Post-build heap without GC** (transient allocation pressure, not peak): Cabinet 31.25 mm
  456.74 → 210.07 MiB; Cabinet prod. 44.86 → 38.79 MiB; Hall prod. 68.85 → 24.93 MiB; Hall
  unconstrained 229.83 → 103.27 MiB; Grand Hall 0.5 m 441.45 → 185.04 MiB; Grand Hall 0.25 m
  1,157.54 → 409.87 MiB; Exhibition prod. 147.58 → 77.59 MiB; Exhibition unconstrained
  883.12 → 311.17 MiB; `noDielectric` prod. 133.50 → 87.15 MiB; unconstr. 907.09 →
  342.32 MiB. The synchronous construction burst is roughly 1.2–2.8× smaller, but an
  actual peak envelope is still a WS5/browser measurement.
- **Structured-clone and serialization volume:** receiver `structuredClone` time falls from
  600 → 368 ms (Cabinet 0.03125 m), 386 → 260 ms (Grand Hall 0.5 m), 1,307 → 880 ms (Grand
  Hall 0.25 m), 1,151 → 739 ms (Exhibition 0.125 m) and 1,029 → 721 ms (`noDielectric`
  0.125 m). `v8.serialize(mesh)` volume falls much less, for example 79.77 → 70.63 MiB
  (Cabinet 0.03125 m), 183.64 → 163.61 MiB (Grand Hall 0.25 m) and 168.09 → 150.77 MiB
  (Exhibition 0.125 m). The removed waste is mostly V8 object metadata/property-array
  overhead that serialization does not encode; logical transport volume is nearly unchanged.

## 4. Heap attribution: where the waste was

`heap-attribution-before.json` / `-after.json` compare V8 self-size deltas for a Cabinet
31.25 mm mesh-only build (wrapper dropped). The snapshot delta falls from **171.799 MiB
(3,633,263 nodes) to 54.95 MiB (1,443,656 nodes)**, cross-checking the retained-window result
(171.32 → 54.59 MiB mesh only).

| V8 node type | Before delta | After delta | Main cause removed |
| --- | ---: | ---: | --- |
| array | 86.24 MiB | 9.94 MiB | `array:(object properties)` 53.06 → 1.50 MiB and push-grown elements arrays 27.96 → 8.44 MiB. Dynamic property assignment inside `freezeContract` pushed large records into dictionary/out-of-object property arrays; per-cell pushing of points, fragments, neighbor lists and child arrays grew many small arrays. |
| object | 35.90 MiB | 25.90 MiB | Per-cell duplicate `polygon`, duplicated chart objects and duplicated coverage source records (and wrapper clones). After the change, `object:Object` is 19.25 MiB (from 13.09 MiB) because fast properties now live in-object instead of in property arrays, while total object bytes still fall by 10 MiB. |
| number | 23.49 MiB | 10.71 MiB | Boxed HeapNumbers for non-Smi coordinates/areas held in property/element arrays. Shared interned points and removed polygons eliminate most duplicates; remaining HeapNumbers are canonical cell/link numeric fields. |
| string | 18.72 MiB | 7.68 MiB | `linkId` long strings 15.65 → 6.63 MiB and per-cell `v1-domain` strings 2.00 MiB + 0.06 MiB removed by sharing. Remaining cost is canonical `linkId` strings (about 67,018 strings / 6.63 MiB) plus short field keys. |
| object shape / hidden | 2.33 MiB + 4.17 MiB | 0.02 MiB + 0.09 MiB | V8 map transitions and `PropertyArray` backing stores from 33,970 out-of-object clone shapes and 67,155 hidden property arrays. |
| concatenated string | 1.03 MiB | 0.0002 MiB | String concatenation during dynamic property insertion/link identity construction. |

The remaining 54.95 MiB mesh at 31.25 mm is dominated by the contract-required receiver
structure: plain cell/link/neighbor objects (about 19 MiB), boxed numeric values (about
10.7 MiB), array backing/element stores (about 9.9 MiB) and Array objects (about 6.6 MiB),
canonical link strings (about 6.6 MiB), and other strings/shapes (about 1.2 MiB). The
calibrated mesh model accounts 54.30 MiB, matching observed mesh retention at 1.01×. The wrapper is separate: after the change it is 30.0–30.4 MiB for the 23,881–76,862
leaf Grand Hall meshes (37.2–38.5 MiB before) and 7.6 MiB for Exhibition (9.6–10.1 MiB
before) because of large `leafPatchKeys` and binding structures, versus 0.14–1.61 MiB for
Cabinet and 1.35–1.44 MiB for Hall. `mesh.estimatedBytes` stays mesh-only; the geometry
result, producer memory report and progressive session estimate now expose and charge the
accounted wrapper separately (see §1.2 and §5.1).
The contract-forced canonical `linkId` string identity was kept; replacing it with indexed
storage would change receiver identity contracts and is left to a coordinated WS5/WS4a
decision if the value curves justify it.

## 5. Production-path inventory per scene

The production harness runs D1, then the caustic producer with the production budget, then
(where G4 publishes) the WS3 resident decoding check. D1 is unchanged by this slice; its
ledger/physical mismatch is reported because WS5 capacity selection must not inherit it
silently. "Physical" is forced-GC heap + `arrayBuffers` retained by the D1 host or G4
candidate/runtime; measured release deltas are noisy under conservative stack scanning.

| Scene | D1 ledger MiB | D1 physical MiB | Physical/ledger | G4 outcome (baseline → after) | Receiver demand notes |
| --- | ---: | ---: | ---: | --- | --- |
| Cabinet | 0.52 | 1.72 | 3.30× | `published` @ 0.125 m, 2,112 leaves, 32,768 roots | Production budget fits; WS6 0.03125 m is 33,792 leaves / 56.19 MiB retained after. |
| Hall | 4.71 | 8.45 | 1.79× | `published` @ 0.25 m, 4,224 leaves, 32,768 roots | Producer coarsens from requested 0.125 m; 0.125 m needs 16,224 leaves / 26.70 MiB after. |
| Grand Hall | 80.08 | 133.54 | 1.67× | `absent` / `no-caustic-caster` | Headless fixture has no caustic caster. All budget sizes ≤0.5 m refuse; unconstrained demand is 23,881 leaves / 73.37 MiB at 0.5 m and 76,862 leaves / 161.18 MiB at 0.25 m after. |
| Exhibition full | 17.27 | 29.27 | 1.70× | `withheld` / `ordinary-partition-unqualified` | Production uses 0.5 m coarsened 6,619 leaves / 20.47 MiB after. 0.125 m needs 62,931 leaves / 119.19 MiB after; 0.25 m also exceeds the 8,192-leaf budget. |
| Exhibition `noDielectric` | 17.28 | 29.10 | 1.68× | `withheld` / `forward-commit-refused` | Same receiver sizes as full; D1 published. Forward refuses before commit (`released` reports store released, ledger holdings 0). |

D1 physical stays the same before and after within forced-GC noise (Cabinet 1.72 → 1.72 MiB,
Hall 8.45 → 8.45 MiB, Grand Hall 133.52 → 133.54 MiB, Exhibition full 29.78 → 29.27 MiB,
`noDielectric` 29.57 → 29.10 MiB), confirming no D1 ownership change. The
D1 modeled ledger consistently understates observed host retention by 1.67–3.30× across
scenes; this is a WS5 accounting item, not corrected here because D1 storage is outside this
slice's ownership. G4 D1 retention reported in the G4 ledger (`d1RetainedBytes`) is similarly
a modeled number.

### 5.1 G4 published production paths (Cabinet and Hall)

| Measure | Cabinet before | Cabinet after | Hall before | Hall after |
| --- | ---: | ---: | ---: | ---: |
| G4 endpoint time | 4,166 ms | 4,033 ms | 8,196 ms | 7,213 ms |
| Receiver phase | 253 ms | 117 ms | 558 ms | 255 ms |
| Forward phase | 3,176 ms | 3,290 ms | 5,172 ms | 5,138 ms |
| Reconstruction phase | 387 ms | 377 ms | 977 ms | 973 ms |
| Ledger peak live CPU | 21.52 MiB | 21.52 MiB | 25.27 MiB | 25.27 MiB |
| Caustic retained physical (heap + AB) | 13.32 MiB | 3.48 MiB | 27.27 MiB | 11.57 MiB |
| WS3 descriptor modeled resident | 11.12 MiB | 10.24 MiB | 24.25 MiB | 22.46 MiB |
| WS3 descriptor JSON / serialized | 4,548 / 4,001 B | 4,548 / 4,001 B | 8,943 / 7,871 B | 8,943 / 7,871 B |
| WS3 reference JSON / serialized | 3,677 / 3,259 B | 3,677 / 3,259 B | 8,033 / 7,115 B | 8,033 / 7,115 B |
| Reference clone (median) | 0.0067 ms | 0.0065 ms | 0.0061 ms | 0.0059 ms |
| Inline witness serialized | 5.86 MiB | 5.27 MiB | 12.91 MiB | 11.64 MiB |
| Inline witness clone | 38.8 ms | 30.6 ms | 86.5 ms | 70.7 ms |
| Inline witness trace JSON / typed bytes | 6.28 MB / 35,904 B | 6.28 MB / 35,904 B | 13.32 MB / 310,080 B | 13.31 MB / 310,080 B |
| Post-run no-GC heap (uncollected, not peak) | 865.7 MiB | 1,062.0 MiB | 2,769.7 MiB | 2,842.4 MiB |

Observations:

- The receiver phase drops by more than half (Cabinet 253 → 117 ms, Hall 558 → 255 ms),
  and the physical G4 scalar window falls from 13.32 to 3.48 MiB (Cabinet) and 27.27 to
  11.57 MiB (Hall). The Cabinet scalar window is noisy and can read below its receiver mesh
  size (see §9); only the Hall reduction is treated as a stable quantitative ratio. Total G4
  time in this single session is 4,166 → 4,033 ms (Cabinet) and 8,196 → 7,213 ms (Hall), but
  forward/reconstruction variation dominates and is not claimed as a paired improvement.
- **WS3 finding 10 / adjudication C7 status:** production publication uses the resident descriptor and
  `CausticTraceReference`: descriptor and reference transfer only a few KiB of JSON/V8 bytes
  per publication/tile request, the worker keeps the candidate, and the store reports one
  resident generation on install and zero after dispose. The inline witness still clones the
  whole trace (5.27 MiB / 30.6 ms Cabinet; 11.64 MiB / 70.7 ms Hall), but it is not the
  production worker path. The WS5 receiver compaction reduces the witness and candidate
  sizes; it does not add another transfer path.
- **Remaining modeling gap:** the WS3 descriptor charge (10.24 MiB Cabinet, 22.46 MiB Hall)
  is above the observed physical G4 scalar window: 1.94× for the stable Hall reading
  (22.46 vs 11.57 MiB); for Cabinet it is 2.94× in the clean run (10.24 vs 3.48 MiB), and a
  prior complete run of the same code measured 6.66 MiB (1.54×), so the Cabinet scalar
  window has GC/baseline noise of several MiB. The descriptor charge is therefore a
  conservative upper estimate rather than a measured phase-timeline cost. WS5 must reconcile
  the capacity charge and descriptor estimate with measured physical storage and add the
  `WeakMap` runtime, shared ledger accounting and GC headroom; this is not selected here.
- **Transient garbage:** `postRunNoGcHeapBytes` is large (about 0.8–1.0 GiB Cabinet, 2.7–2.8
  GiB Hall). These numbers are uncollected heaps after work, not live memory and not peak
  memory; they show that construction garbage can be much larger than retained storage and
  that a real peak envelope needs browser/GC tracing in WS5. They are not reported as
  savings.
- D1 and G4 phase times, physical G4 windows and post-build transient measures vary between
  single runs; receiver topology, identities, digests and `mesh.estimatedBytes` are
  deterministic forced-GC quantities (receiver retained windows repeat within about 1%,
  except the noisier Hall 0.125 m row at 26.70 vs 23.41 MiB in a prior run).

### 5.2 Grand Hall and Exhibition outcomes

These are existing production outcomes, not regressions or fixes in this slice:

- **Grand Hall:** the headless fixture has no caustic caster, so G4 endpoint is `absent`
  with `no-caustic-caster`; production receiver demand is still measured. At 0.125 m the
  budget refuses; at 0.5 m unconstrained demand is 23,881 leaves (73.37 MiB retained after,
  vs 199.90 MiB before), and at 0.25 m it is 76,862 leaves (161.18 MiB after, vs 495.90 MiB
  before). The 8,192-leaf ceiling cannot admit 0.5 m Grand Hall even after compaction. A
  mirror/lens caster witness is required in WS7; WS5/WS6-correct must not assume Grand Hall
  G4 publishes at the current uniform grid.
- **Exhibition full:** G4 is withheld with `ordinary-partition-unqualified` (existing WS1
  dielectric partition policy); the receiver builder still constructs the coarsened 0.5 m
  mesh (6,619 leaves, 20.47 MiB after) and D1 publishes. At 0.125 m unconstrained demand is
  62,931 leaves / 119.19 MiB after; 0.25 m and 0.125 m exceed the 8,192-leaf ceiling.
- **Exhibition `noDielectric`:** D1 publishes (29.10 MiB physical vs 17.28 MiB ledger); G4
  reaches forward transport and is withheld with `forward-commit-refused` after 3,587 ms
  before / 1,629 ms after; receiver construction is 3,494 → 1,538 ms and no candidate is
  retained. Labels are `forward-commit-refused`, `receiver-coarsened`, `relative-rgb-ledger`.
  The reconciled response stays within the existing contract; this slice does not change
  forward admission.

## 6. Numerical parity and compatibility

- **Topology/identity parity:** across all 10 successful receiver configs on all five
  fixtures, leaf/cell/link/fragment/component/neighbor/binding counts and the SHA-256 digests
  of `topologyIdentity`, `cellIdentity`, face links, neighbors, bindings and
  `leafPatchKeys` are byte-for-byte equal before and after. `cellIdentity` equality includes
  receiver identity and canonical `linkId`s; material UUIDs were stabilised so bindings are
  deterministic. Production D1 status and G4 outcome/reason/residency counts are unchanged.
- **Geometry area parity:** Cabinet and Hall total covered areas are unchanged. Grand Hall
  and Exhibition total covered area differs by at most 6.32e-7 m² (relative 1.61e-10) and
  4.48e-7 m² (relative 5.49e-10) respectively, because full-chart cells now use the exact
  rectangle area instead of clip-polygon rounding. Cabinet production has 26 of 2,112 cells
  differing by at most 8.33e-17 m²; Hall production has 416 of 4,224 differing by at most
  7.11e-15 m².
- **Field parity (production published paths):** compared candidate fields from identical
  runs (`field-parity.json`). Cabinet: 104 of 35,923 numeric values differ, maximum absolute
  difference 1.94e-16, maximum relative difference 5.37e-15; mean flux is identical
  (`6.175624567439154`). Hall: 1,664 of 71,827 numeric values differ, maximum absolute
  difference 1.25e-14, maximum relative difference 2.85e-13; mean flux is identical
  (`18.67884563758984`). Field object structure, byte length, cell IDs, method and sources
  are identical. `fieldDigest` values differ only through the tiny covered-area rounding in
  per-cell values; no precision or reconstruction contract was changed.
- **Downstream tests:** existing focused Stage 2b/3c/publication/coverage/reconstruction and
  WS3 resident/production suites pass; see §8.

## 7. Implications and remaining bottlenecks

This record completes §5.4 steps 1–2 only. It does not select the final shared budget,
adaptive leaf ceiling, degradation ladder or scheduling policy.

- **WS5 shared capacity and scheduling:** use the calibrated mesh estimate plus an explicit
  wrapper charge, and replace the still-modeled D1 ledger (1.67–3.30× under observed) and
  WS3 descriptor charge (about 1.5–2.9× over the observed G4 scalar window, with noisy
  Cabinet scalar readings) with phase-timeline/measured accounting in step 4. The baseline
  inventory is ready: receivers are now 2.7–3.2× smaller in retained bytes, 2.3–4.7× faster
  to build, and 1.2–2.8× smaller in post-build heap. Remaining WS5 work is the physical M2
  envelope and browser peak measurement, budget/budget-envelope selection, eviction, slicing
  and GC/headroom policy; uncollected construction heaps of about 1.0 GiB (Cabinet) and 2.8
  GiB (Hall) need explicit transient treatment. The Grand Hall leaf-budget refusal and
  Exhibition 0.125 m demand (62,931 leaves / 119 MiB after) are the binding capacity cases.
- **WS4b relightable retention:** size the per-source retention allocation against the
  corrected published-candidate baseline (about 3.5–6.7 MiB physical / 10.2 MiB modeled for
  Cabinet and 11.6 MiB physical / 22.5 MiB modeled for Hall, plus the per-source field and
  statistics), not the former inflated/understated mesh numbers. It must share the WS5
  capacity ledger; no relightable retention was added here.
- **WS6-correct adaptive allocation:** uniform 0.125 m demand is 33,792 leaves for Cabinet
  (56 MiB after), 16,224 for Hall (27 MiB), 76,862 for Grand Hall 0.25 m (161 MiB) and 62,931
  for Exhibition 0.125 m (119 MiB). The corrected representation remains too large for the
  8,192-leaf budget in Grand Hall and Exhibition, so adaptive 2:1 leaf allocation and value
  curves are still required; the compacted baseline lowers the cost per leaf but does not
  choose the spatial configuration.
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
  30–30.4 MiB for Grand Hall and 7.6 MiB for Exhibition; `leafPatchKeys` repeats a key for
  every leaf. This is counted in physical retention but not in `mesh.estimatedBytes`; WS5
  must charge it, and a future leaf→base-cell mapping could remove some duplication only with
  contract review.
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
npx vitest run --mode arch apps/editor/tests/arch
(cd apps/editor && npx vitest run tests/lib/render/g4/receiver-compaction-invariants.test.ts \
  tests/lib/render/g4/stage-2b-qualification.test.ts \
  tests/lib/render/g4/stage-3c-publication.test.ts \
  tests/lib/render/g4/stage-6b-ws3-resident-generation.test.ts \
  tests/lib/render/g4/stage-6b-ws3-production.test.ts \
  tests/lib/render/g4/receiver-coverage-and-pilots.test.ts \
  tests/lib/render/g4/receiver-rebin-and-integration.test.ts \
  tests/lib/render/g4/receiver-reconstruction.test.ts \
  tests/lib/render/g4/domain-and-primitives.test.ts)
```

Result: `npm run check` reports 0 errors (17 pre-existing warnings), `npm run check:docs`
passes and architecture mode passes 281 tests in 10 files. The listed focused suites pass 97
tests in 9 files (including the 5 new compaction invariant tests). The focused suites cover
corrected accounting, shared-subtree freezing/immutability, refinement lifecycle and
numerical/qualification compatibility. No timing improvement is claimed from
the single-session measurements except the observed receiver build and clone timings above;
they are diagnostic, not a paired performance verdict.

## 9. Limitations and reproduction

Limitations: headless Node CPU path only; no booted Stage/Preview canvas, GPU/WebGPU/WebGL2
or M2 browser peak/RSS measurement; forced-GC retained windows include host compilation and
conservative stack-scanning noise (several MiB for scalar process windows; release deltas
±1–8 MiB), so physical G4 scalar retention is approximate (Cabinet read 3.48 MiB in the
clean run and 6.66 MiB in an earlier complete run; Hall was stable at 11.57/11.55 MiB);
receiver retained windows repeat within about 1% except Hall 0.125 m (26.70 vs 23.41 MiB);
`postRunNoGc` measures uncollected garbage, not peak; single session timings are not
statistical; the headless Grand Hall has no caster and Exhibition G4 outcomes are existing
withholding/refusal states. Baseline evidence was recorded at `455bdc395`
(`trackedSourceDirty: false`); after evidence was recorded from clean tracked source at
WS5 commit `84232407b` (`trackedSourceDirty: false`). The M2 browser qualification window is
reserved for WS5/WS7 as this is not hardware-qualified evidence.

Reproduce from the repo root (baseline and after commands are identical; baseline was a
detached worktree at `455bdc395`):

```sh
NODE_OPTIONS="--expose-gc --max-old-space-size=6144" \
  npx vite-node --config apps/editor/vitest.config.ts \
  apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/inventory.ts \
  docs/qa/g4-stage-6b/ws5-inventory/inventory-after.json --cycles=5
NODE_OPTIONS="--expose-gc --max-old-space-size=6144" \
  npx vite-node --config apps/editor/vitest.config.ts \
  apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/heap-attribution.ts \
  docs/qa/g4-stage-6b/ws5-inventory/heap-attribution-after.json
```

Evidence files:

- [`inventory-before.json`](inventory-before.json) — baseline `455bdc395` per-scene receiver
  and production inventory (forced GC, 5 cycles).
- [`inventory-after.json`](inventory-after.json) — clean WS5 source commit `84232407b`
  per-scene inventory with identical configs, digests and production runs.
- [`heap-attribution-before.json`](heap-attribution-before.json) /
  [`heap-attribution-after.json`](heap-attribution-after.json) — V8 heap-snapshot attribution
  for the Cabinet 31.25 mm mesh-only build.
- [`field-parity.json`](field-parity.json) — Cabinet and Hall production field parity
  summary.

**Readiness statement for WS5 capacity selection:** §5.4 steps 1–2 are complete for the
production CPU path: the inventory is reproducible, the order-of-magnitude receiver
accounting discrepancy is corrected and independently cross-checked with V8 heap snapshots,
and proven in-scope receiver waste is removed with measured savings and preserved topology,
identity and numerical precision. The baseline is ready for WS5 steps 3–7. The shared
capacity budget, value curves, physical device envelope, adaptive leaf ceiling, degradation
ladder and scheduling policy remain intentionally unselected.
