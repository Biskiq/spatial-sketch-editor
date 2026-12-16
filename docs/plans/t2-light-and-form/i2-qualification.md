# I2 · Bounded residency, prepared reading and Grand Hall qualification

**Status.** Implemented for independent acceptance review on the reference
Apple M2, headless Chromium with WebGPU on Metal and the WebGL2 fallback. Only
the Apple M2 was available; wall times are load-sensitive (the machine shared
8 cores with other applications, load average 6–15) and the raw JSON is the
authoritative record. Commands, harness files and raw runs are in the
[I2 qualification harness](../../../apps/editor/tests/e2e/i2-qualification/README.md),
with node evidence in [`evidence/node.json`](../../../apps/editor/tests/e2e/i2-qualification/evidence/node.json)
and mounted runs in [`evidence/webgpu/`](../../../apps/editor/tests/e2e/i2-qualification/evidence/webgpu)
and [`evidence/webgl2/`](../../../apps/editor/tests/e2e/i2-qualification/evidence/webgl2).
The specification is [I2 in the instrument plan](./instrument.md#i2--bounded-residency-prepared-reading-and-grand-hall-acceptance);
the handoff it consumes is [I1's](./i1-qualification.md#i2-handoff).

## What shipped

- **Bounded four-family protocol in production.** The optical scene worker
  (D1, G3, queries, solid tables) serves I1's InstallSnapshot / RequestProduct /
  Cancel / Release families. Captured V1 geometry installs as one acknowledged
  snapshot whose mesh bytes transfer zero-copy and integrate in bounded batches;
  an install is abandonable until commit. Products reply as packed payload pages
  within the 8 MiB page bound. Cancel is answered with a terminal reply only
  after the job settles, so the coordinator slot is held until settlement. The
  legacy protocol, handler and witness are deleted; shared validation lives in
  `optics/bounded-validation.ts`.
- **One optical capacity ledger per Canvas.** `optics/capacity.ts` holds the
  trial budget (64 MiB optical GPU, 128 MiB incremental worker/CPU); `setLimits`
  can only lower it, and no production caller derives lower byte caps yet. The
  device's largest 2D texture side is admitted like bytes: a surface field whose
  stacked banks would be taller is refused and the ladder sheds it. Optional
  state `reserve`s before dispatch and is refused without charge; required state
  (`require`) is always charged and records an overrun when it does not fit.
  LF's surface field and D1's retained transport are the two owners; G4 photons
  and LF3 reflections are expected to reserve through the same ledger rather
  than hold a second allowance. Every lease returns its bytes on release,
  cancellation or replacement. The V1 scene BVH and mesh bytes, the lattice
  atlas, the visibility capture targets and G3 state are not metered yet (see
  Limitations), so the optical figures below are lower bounds.
- **Complete coarse field and fine pages.** LF's surface directory
  (`skylight/surface-layout.ts`) no longer omits occurrences when samples run
  short: every count-admitted receiver keeps a complete coarse chart, coarsened
  by uniform spacing doubling (levels 0–4), and large planes add 16×16 fine
  pages at LF5 spacing in up to 256 fixed slots. Pages are packed ahead of their
  parent so evicting a page reveals its valid parent.
- **View-driven residency.** `skylight/surface-residency.ts` plans pages by
  projected need, accepted edit footprint (changed triangles meeting a page in
  either revision), age and a remote quota for off-camera work; it pins
  in-flight and visible pages and evicts least-recently-used unleased pages.
  Slot generations refuse stale products. The camera chooses residency and
  priority only: the traced triangle set, every emitter and blocker and the D1
  problem are identical for every view (witnessed in node and mounted runs).
- **Surface epoch with admission and the pressure ladder.**
  `skylight/surface-epoch.ts` reserves staging before the trace is dispatched,
  installs atomically, keeps at most one prior field and rolls back every
  reservation and slot on cancellation. A refused reservation or a retained
  overrun halves optional fine slots, then falls back to a coarser complete
  field, then (at the coarsest level with no slots) records a required overrun;
  it never removes a receiver. The next accepted epoch retries the full budget.
  A build cancelled or failed mid-trace prepares again on the next request, so
  the field is never left absent (found by the mounted Hall; see corrections).
- **D1 metered as required state.** `skylight/bounce-d1.ts` charges the worker's
  measured D1 memory to `d1-transport`. A transient build/swap peak is charged
  and recorded as an overrun; only retained state over the limit asks LF to shed
  optional detail, because shedding cannot undo a peak that has passed and would
  start another rebuild. Physical transport is never refused or truncated.
- **Lossless D1 compaction (owner decision: compact D1, keep 128 MiB).** Every
  step is bit-identical to the incumbent on the D1 qualification scenes and the
  node Hall (hash of solution, display values and direct surface values):
  copy-on-write exchange and shadow rows across epochs, with the ledger deduping
  shared allocations; a proposal change takes over the previous epoch's arrays;
  `ShadowRow.end` is null for point and distant sources and derived on read;
  the unread `pdf` and `portal` fields are removed; shadow values are scalar
  with RGB promotion on first coloured sample; bitwise-equal shadow start
  arrays are shared across lights; display rays share one Uint16 hemisphere
  index array and use Int16 targets while patches ≤ 32,767 (Int32 above),
  refreshed copy-on-write.
- **D1 reads pages from their parent.** D1 displays the complete coarse field;
  fine pages are resampled bilinearly from their coarse parent in pack order
  (`diffuse/display-pages.ts`). This keeps D1's display cost bounded by the
  coarse field instead of the resident page count.
- **Over-cut receivers stay in the field.** A receiver crossed by more blockers
  than a chart carries (16 cuts) keeps the 16 longest of the cuts its blocker
  visit finds (the visit stops at 64) instead of being omitted
  (`skylight/surface-cuts.ts`, reported as `trimmed`). Every blocker still
  occludes the traced samples; only bilinear interpolation may run across the
  dropped short cuts.
- **Internal prepared working-light fixture.** Test-only
  (`tests/e2e/i2-qualification/prepared.ts`, format
  `biskiq.i2.prepared-working-light` v1): a header naming the immutable source
  closure, geometry/evaluator/material/sky/light signatures, path classes, units
  and exponent, recipe, precision (`cpu-f32-to-f16` and `gpu-f16` hash
  distinctly), coverage, endian, declared lengths and payload SHA-256, with
  occurrence-relative chart and page keys. Caps, offsets, bounds and integrity
  are checked before allocation; any mismatch refuses that derivative and falls
  back to current-source realization. No publishing reader, release API or T4
  dependency.
- **Sampler budget on both backends.** `renderer-backend.ts` requests the
  adapter's sampled texture limit (48 on the reference) for WebGPU. WebGL2
  admits 16 fragment samplers, and the World's receiver material bound 17 on
  the Hall (LF meta, cuts and three banks; lattice fields; shadow maps; the 3D
  lattice), so its programs failed to link. LF's receiver now binds two: the
  three banks stack in one texture addressed by a per-bank row offset, and each
  chart's cuts follow its frame in one row (`skylight/surface-receiver.ts`,
  `surface-taps.ts`). Values and reads are unchanged.

## Grand Hall

`tests/e2e/i2-qualification/hall.ts` authors the Hall only through T1's
accepted Layout planners: two Levels, a floor slab with two voids leaving a
bridge (the open atrium), an upper balcony lit by a glazed south clerestory, an
offset doorway chain and a glazed corridor downstairs, a dark lower alcove
behind one narrow door, six repeated native columns under the bridge and
balcony and a large imported glTF screen. Both Levels appear in one Camera
pose. The edits are the specification's: move an opening upstairs, change the
ground floor's Finish, turn off a fixture out of view.

### Node (production surface epoch, `hall.test.ts`)

| Witness | Result |
| --- | --- |
| Cold open | 21 receiving meshes, 388 charts, 7,888 samples at coarse level 2, 0 omitted, 0 pages, GPU peak within 64 MiB |
| Both Levels in one pose | 64 pages: 25 lower, 39 upper; traced triangle set and charts unchanged |
| Against the V1 quadrature (relative error) | view fine median 0.13 %, p95 1.19 %, max 2.16 % (n 32); view coarse median 0.16 %, p95 1.69 %, max 2.00 %; seams median 0.09 %, max 1.43 % (n 11); off-camera median 0.03 %, p95 12.6 %, max 19.4 % (n 97) |
| Orbit to the lower hall | 37 pages evicted and 37 admitted; all 37 evicted points read their coarse parent exactly |
| Pressure | one halving to 32 slots, 0 omitted, 30 pages that left read the coarse parent exactly, 0 traced (all reused) |
| Finite idle | rested view, nothing to change: no trace request |
| Off-camera upstairs edit | 16 pages on the east upper wall from the edit footprint, full 64 slots recovered |
| Prepared fixture | two cold preparations byte-identical (SHA-256 `1d37389c…bda8`, 1,493,389 bytes, 452 charts, 64 pages); read-back equals live; every mismatch refused before allocation |

The largest off-camera errors sit on the top faces of ground-floor walls at the
slab junction (4.2 m), where the coarse chart spans a sharp occlusion
transition; the fine page there reads within the view-patch figures.

### Mounted (production World components, `mounted.mjs`)

The journey runs in a Stage host (the Stage Canvas's clip wired into the
render resources, as `StageCanvas` does, with its Lift and cutaway readings
through `VisitorLayoutShell`); the final cold open is a detached Preview host
(`CanvasHost surface="preview"` with the visitor shell and entities, without
`VisitorPreviewSurface`'s display response, exposure hold and overlay).
The camera holds both Levels and the imported GLB screen. Both backends pass
every gate with no page errors. WebGPU and WebGL2 settle to the same field, budget and
memory figures; pixel figures are 8-bit channel differences.

| Step | WebGPU | WebGL2 |
| --- | --- | --- |
| Cold open (Stage) | 117 s; 494 charts, coarse level 3, 64 fine slots, 0 omitted, 1 trimmed | 118 s; identical field |
| Finite idle, 4 s rendering every frame | producer counters unchanged | unchanged |
| Lift roof, cut gallery walls, Slice below roof | no producer work (counters unchanged); view changed (mean 35.1) | same |
| Reset of the reading | pixels identical to the opened view (max 0) | max 0 |
| Move an upper opening, orbiting during recovery | 54 s; 0 aborts, 0 stale refusals; 64 slots | 72 s |
| Change a lower Finish; fixture off out of view | 10.8 s, 8.8 s; 64 slots, no halving | 11.9 s, 8.8 s |
| Undo the three edits (gated ≤ 8) | pixels vs opened max 1, mean 0.0001 | max 7, mean 0.004 |
| Allocation pressure (next geometric epoch has room for 55 % of the LF field) | 4 halvings to 4 slots, coarse level 3 kept, 434 charts, 0 omitted, no overrun; pixels vs opened max 28, 1.06 % over 8 | same |
| Recovery on the next accepted geometry | 64 slots, level 3 | same |
| Cold open of the edited source in the detached Preview host vs live Stage (gated ≤ 8) | 103 s; same field and budget; pixels max 6, mean 0.006 | 105 s; max 6, mean 0.006 |

Every step outside pressure keeps 64 fine slots. A view replan at rest reserves
only its traced samples beside the installed field (it rewrites the installed
banks in place), so it no longer sheds slots; the edited view at 64 slots
differs from the live edited view by max 6, mean 0.004 (WebGL2 max 8, mean
0.013). Pressure is applied where a new field is admitted, at the next
geometric epoch, and recovery is the epoch after it.

## Memory accounting

Optical GPU and CPU limits are the trial budget; existing draw resources are
excluded from the caps and reported separately (`memory.geometries/textures`).

| Quantity (mounted Hall, both backends) | Bytes |
| --- | --- |
| Optical GPU peak, whole journey | 9,160,704 (8.7 MiB of 64 MiB) |
| Optical CPU settled, cold open | 128,243,460 (122.3 MiB of 128 MiB) |
| Optical CPU settled, after recovery | 128,221,572 (122.3 MiB) |
| Optical CPU settled, cold open of the edited source | 125,521,364 (119.7 MiB) |
| Optical CPU peak, cold open | 134,948,976 (128.7 MiB, 1 overrun) |
| Optical CPU peak, whole journey | 149,749,988 (142.8 MiB); live Stage ledger overruns 19 (WebGL2 21), fresh Preview ledger 0 |

The node Hall peaks at 15.5 MiB GPU and 22.7 MiB CPU; it runs the surface
epoch under the control sky only, with no D1 transport, so `lf-surface` is its
only ledger owner. Draw resources sit outside the optical caps: 43
geometries and 39–41 textures at each cold open. Textures stay flat across the
journey. Geometries grow by 9 per accepted source in visitor Preview (43 → 107)
because `RoomPortal` door frames re-create their `T.BoxGeometry` and leave the old ones undisposed;
this predates I2 (unchanged since #469), the Stage does not draw door frames,
and it is outside the optical ledger.

**D1 retained transport, node Hall, LF charts at level 3, old → new (MB).** D1
outputs were bit-identical to the incumbent on these steps in a differential
run that is not retained in the tree. Every stored value is lossless except a
distant source's shadow-segment end, which is now derived in float64 from the
Float32 start instead of stored as Float32; it can differ from the old stored
end by about one Float32 step at 10 km (under 1 mm), which can reach fog
transmittance and edit invalidation but not the shadow value.

| Step | Retained | Peak |
| --- | --- | --- |
| cold coarse | 96.3 → 91.7 | 101.3 → 96.6 |
| cold fine | 134.2 → 110.8 | 139.5 → 116.1 |
| opening coarse | 134.8 → 111.4 | 159.6 → 130.3 |
| opening fine | 134.2 → 110.8 | 165.6 → 120.3 |
| sun coarse | 134.2 → 110.8 | 155.2 → 125.2 |
| idle coarse | 134.2 → 110.8 | 146.1 → 116.1 |

Display bytes after compaction: 5.07 MB coarse, 19.1 MB fine. Earlier steps
(shared shadow starts, scalar values, null ends, removed fields) brought the
two-light node Hall from its pre-I2 figure to 87 MB retained / 106 MB peak
before LF charts were displayed. JS object overhead in the D1 ledger is
estimated (`POINT_OVERHEAD`, per-row constants), not measured.

## Achieved approximation

- The coarse field is complete in every recorded state, including under
  pressure and after cancellation (`omitted` 0 throughout node and mounted).
- Fine detail is view-resident: 64 slots on the trial budget, halved under
  pressure (mounted pressure step down to 4 slots), recovered on the next epoch.
- D1 bounce and area-light correction on fine pages are read at coarse-parent
  resolution (bilinear), as on `main`, where D1 never read LF pages.
- One mounted receiver (the upper slab underside, crossed by lower walls and
  three columns) keeps 16 of its cuts (`trimmed` 1).

## Corrections found by the Hall

- A surface build cancelled mid-trace was never retried, leaving the field
  absent (0 charts). Fixed with a `redo` flag; two epoch witnesses fail without it.
- A receiver with more than 16 blocker cuts was omitted, which kept the
  skylight provisional forever and broke the complete-field guarantee.
- A transient D1 peak shed LF detail after the peak had passed and forced
  repeated D1 rebuilds; the cold open coarsened and halved itself. Pressure now
  follows retained state only.
- The WebGL2 fallback failed to link the receiver program on the Hall (17
  fragment samplers over WebGL2's 16), so WebGL2 showed nothing lit by LF.
  Fixed by packing LF's receiver textures; the mounted WebGL2 run is error-free.
- Found by acceptance review:
  - A camera that settled while the settled field was tracing lost its replan
    until an unrelated request. The settle now queues one rerun behind the build
    in flight, and the mounted gates treat a pending plan as unsettled.
  - A view replan at rest staged a whole second field beside the installed one.
    On the Hall that refused 64 and 32 slots and left the epoch at 16. A
    same-capacity replan writes the installed banks in place, so it now reserves
    only its traced samples (`surfaceFieldBytes(…, sharedBanks)`); a witness
    fails without it.
  - Pressure counters were cumulative across epochs, and a floor field reached
    after refusals but within the limit was reported as a required overrun. Both
    are now per epoch and per lease.
  - The stacked bank texture was not checked against the device's largest
    texture side (WebGL2 can be 4,096 rows). It is now admitted like bytes.
  - The mounted pressure gate read cumulative counters, Undo and the cold
    Preview open were recorded without gates, and the summary reported only the
    fresh Preview ledger's overruns. All are now gated or reported per ledger.
- The edit footprint is geometric (changed triangles meeting a page) rather than
  key identity; residency ties keep directory order so two preparations agree;
  a replan after halving installs the halved field; keeping a field now also
  requires the same coarse level.

## Rejected alternatives

- **Raising the CPU ceiling or metering D1 outside the cap.** Declined by the
  owner in favour of lossless compaction under 128 MiB.
- **D1 display rays over every resident page.** Millions of rays per build and
  display memory growing with the resident set; the bilinear parent read keeps
  D1 bounded by the coarse field.
- **Dropping the retained coarse display between edits.** Saves about 5 MB but
  adds 7–9 s to every edit.
- **Upstream skyline packer.** Kept only as a comparator: stable receiver slots
  with generations are cheaper to evict and refill than repacking a
  heterogeneous atlas.
- **New accelerators.** I2 promotes none. The qualified D2 guarded compression,
  D3 aperture guidance (`portals: 'auto'`) and D4 shared assembly run as landed
  and close the Hall; compaction changed their storage, not their arithmetic.
- **Physical gutters and partial layer updates (`addLayerUpdate`).** Receiver
  reads clamp to the chart's own sample rectangle, so a page never filters
  across a neighbour and gutters buy nothing; pages are rewritten per slot range,
  leaving partial layer updates without a consumer.

## Limitations

- **Transient edit peaks exceed 128 MiB.** The mounted cold open peaks at
  128.7 MiB and the journey at 142.8 MiB, while D1 holds its previous
  transport during the rebuild. They are charged as required state and recorded as overruns, never refused; the settled state
  fits. Removing them needs a D1 rebuild that does not hold the previous
  transport while the replacement is built, which would give up cancellation
  rollback.
- **D1 is charged after dispatch, not reserved before it.** The meter charges
  D1's measured retained and peak bytes as required state once a level solves;
  only optional LF detail is shed in response. A pre-dispatch D1 reservation
  needs a size estimate before the solve and is left for owner disposition with
  the transient peaks above.
- **Unmetered optical consumers.** The V1 scene BVH and mesh bytes, the lattice
  atlas, the visibility capture targets and G3 state sit outside the ledger;
  the LF lease commits its estimated bytes, not a measured allocation.
- **Product-record approximation metadata is a placeholder.** Payload pages carry
  constant `resolution`/`achievedError`/`achievedSupport`/sample and variance
  counts; the prepared header records directions, samples and coarse level only.
- **Prepared-versus-live is node-only sky visibility.** The comparison has no D1
  or punctual lights and is not part of the mounted journey; `gpu-f16` labels the
  CPU-encoded data rather than a GPU read-back.
- **Tie order under pressure follows page keys that contain object ids,** so two
  sessions under the same pressure could keep different pages when use counts
  tie. Unpressured preparations are byte-identical.
- A coarse field still over `COARSE_CAPACITY` at level 4 is kept whole as
  required coverage; only its texture side is admitted against the device.
- Fine pages read D1 at coarse-parent resolution (as on `main`).
- JS object overhead in the D1 ledger is an estimate.
- Only the Apple M2 was available; no slower comparison device.
- Lift, cutaway and Level Slice run through the production shell props and the
  Stage clip in a Stage-shaped host, not through the full editor route with its
  API and selection. The Section sheet is editor ink outside the optical
  scene and is not exercised.
- Visitor Preview leaks door-frame geometries per accepted source (above);
  pre-existing and outside I2.
