# I2 · Bounded residency, prepared reading and Grand Hall qualification

**Status.** Implemented for independent acceptance review on the reference
Apple M2, headless Chromium with WebGPU on Metal and the historical WebGL2 fallback arm. Only
the Apple M2 was available; wall times are load-sensitive (the machine shared
8 cores with other applications, load average 5–70) and the raw JSON is the
authoritative record. Commands, harness files and raw runs are in the
[I2 qualification harness](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/i2-qualification/README.md),
with node evidence in [`evidence/node.json`](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/i2-qualification/evidence/node.json)
and mounted runs in [`evidence/webgpu/`](https://github.com/Biskiq/spatial-sketch-editor/tree/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/i2-qualification/evidence/webgpu)
and [`evidence/webgl2/`](https://github.com/Biskiq/spatial-sketch-editor/tree/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/i2-qualification/evidence/webgl2).
The specification is [I2 in the instrument plan](./instrument.md#i2--bounded-residency-prepared-reading-and-grand-hall-acceptance);
the handoff it consumes is [I1's](./i1-qualification.md#i2-handoff).

**WebGPU-only amendment (owner decision, effective immediately).** New G4/I2 qualification runs
use observed WebGPU only; the WebGL2 arm and runner option are superseded and refuse with
`webgpu-required`. The measured WebGPU and WebGL2 figures below remain historical evidence and
are not rerun or extrapolated. See the [rendering policy](../../reference/rendering.md#one-renderer-one-generation)
and [Stage 6b brief §1](./g4-stage-6b.md#1-product-policy-for-stage-6b).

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
  in-flight and desired pages and evicts undesired off-view pages
  least-recently-used first, then the lowest-ranked visible ones. The footprint's
  priority ends once its pages are installed, so a rested view converges on a
  cold open's pages.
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
| Off-camera upstairs edit | 16 pages on the east upper wall from the edit footprint in the first field; once installed they give their slots back and the rested view holds exactly a cold open's 64 pages |
| Prepared fixture | two cold preparations byte-identical (SHA-256 `02580c93…fea2`, 1,493,389 bytes, 452 charts, 64 pages); read-back equals live; every mismatch refused before allocation |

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
| Cold open (Stage) | 111 s to D1 settled, one D1 solve; 494 charts, coarse level 3, 64 fine slots, 0 omitted, 1 trimmed | 412 s (machine under load, average 5–70); identical field, one D1 solve |
| Finite idle, 4 s rendering every frame | producer counters unchanged | unchanged |
| Lift roof, cut gallery walls, Slice below roof | no producer work (counters unchanged); view changed (mean 30.3) | same |
| Reset of the reading | pixels identical to the opened view (max 0) | max 0 |
| Interior exposure +4 EV, then back to metered | counters, field identity and capacity unchanged; pixels return exactly (max 0) | same |
| Move an upper opening, orbiting during recovery | 70 s; 0 stale refusals; 64 slots | 197 s |
| Change a lower Finish (marble to walnut); fixture off out of view | 14.9 s, 63.5 s; 64 slots, no halving | 32.5 s, 146.8 s |
| Undo the three edits (gated ≤ 8, metered and +4 EV) | pixels vs opened max 1 / max 3 | max 1 / max 1 |
| Allocation pressure (next geometric epoch has room for 55 % of the LF field) | 4 halvings to 4 slots, coarse level 3 kept, 434 charts, 0 omitted, no overrun; pixels vs opened max 41, 4.8 % over 8 | same |
| Recovery on the next accepted geometry | 64 slots, level 3 | same |
| Cold open of the edited source in the detached Preview host vs live Stage (gated ≤ 8, metered and +4 EV) | 169 s, one D1 solve; same field and budget; max 1 / max 3 | 289 s; max 1 / max 3 |
| Sunlit witness, cold open at 07:30, +2 EV | settled; D1 direct reaches the sunlit floors (table above) | same |
| Negative controls, skylight producer off (gated > 8 on > 5 % of pixels) | vs sunlit +2 EV: max 211, 98.2 %; vs noon +4 EV: max 232, 95.2 %; vs noon metered: max 90, 94.5 % | 211, 98.2 %; 228, 95.2 %; 89, 94.6 % |

Every step outside pressure keeps 64 fine slots. The negative controls draw the
World's fallback lighting (no sky visibility and no D1; the realtime Sun and
the fallback ambient remain), which is brighter and bluer than the qualified
field rather than darker; the gate therefore shows the qualification
distinguishes the qualified indirect light from its absence, not two dark
frames. A view replan at rest reserves only its traced samples beside the
installed field (it rewrites the installed banks in place), so it does not shed
slots. Both backends' records come from one run on the final head (merged with
`main`, including #597); every capture except the contact sheets is
byte-identical to the previous revision's run. Pressure is applied where a new field is admitted, at the next
geometric epoch, and recovery is the epoch after it.

## Hall readability and the darkness investigation

The committed noon frames looked like black rooms. The investigation read the
installed illumination at eight representative receivers (`HALL_RECEIVERS`;
`i2Illumination` in `HallProbe.svelte` reads the X1 `IlluminationField` the
Stage installs, per term, with the object, material and screen pixel). Noon,
WebGPU, illuminance in lux (luminance of the RGB terms; WebGL2 reads the same
field):

| Receiver | Total | Sky | Direct (D1) | First bounce | Further bounces |
| --- | --- | --- | --- | --- | --- |
| Gallery floor by the south clerestory | 2,390 | 522 | 0 | 429 | 1,439 |
| Gallery bridge between the voids | 1,527 | 311 | 0 | 211 | 1,005 |
| Gallery floor by the east window | 1,933 | 451 | 0 | 276 | 1,206 |
| Marble under the west void | 553 | 15 | 0 | 98 | 440 |
| Marble under the bridge | 542 | 31 | 0 | 93 | 419 |
| Corridor floor by the north windows | 2,578 | 796 | 0 | 891 | 892 |
| Lower alcove floor | 9 | 0 | 0 | 0 | 8 |
| Gallery west wall | 2,031 | 561 | 0 | 323 | 1,147 |

The metered exposure is π / E_outdoor (E ≈ 103.8 klx, `toneMappingExposure`
3.03 × 10⁻⁵), so these interiors sit at daylight factors of about 0.5–2.5 %:
physical for a roofed, deep plan lit by side windows and a clerestory.
A Lambertian reading of the field alone (ρ 0.80 · E · gain / π ≈ 0.004 linear,
sRGB ≈ 14 on the marble, linear tone mapping) is darker than the captured
marble pixels (sRGB 36–37); the remainder is the layers the field reading
excludes (the floor's specular response and the realtime Sun), not separated
here. The metered frame is dark because the interior is dark relative to the
sky, not because transport is missing. D1 direct is 0 at noon because no D1 sample
sits in the narrow sun patches; the rendered patches are the realtime Sun's
shadow-mapped direct. At 07:30 the low sun reaches D1 samples (corridor
floor 11,574 lux direct, gallery floor by the east window 3,625 lux).

Two defects were found and are resolved or disposed:

- **D1 component order (I2 defect, fixed).** D1's per-term components were
  stored in trace order (coarse charts only), while the field reads them in
  pack order, which includes pages resampled from their parent. With resident
  pages, `IlluminationField.sample` read another chart's terms. Owner: D1
  display (`diffuse/display.ts`, `display-pages.ts`), introduced by I2's
  page-parent display. Components now follow pack order and pages carry their
  parent's resampled terms; `i2-display-components.test.ts` fails without it.
  The metered D1 ledger counts no component arrays, so the fix moves no
  metered bytes. Review then found that the page resampler clamped every
  channel at zero, including the signed direct corrections (settled minus
  raster direct, `direct` and component slots 9..11); only irradiance channels
  clamp now, and `i2-display-pages.test.ts` resamples negative corrections.
- **Redundant first D1 solve (I2 defect, fixed).** When the settled field asked
  for a re-plan (the epoch's first variance, or a serviced edit footprint), the
  build still solved D1 on the pages about to be replaced, then solved it again.
  Owner: the skylight producer. The build now returns once the re-plan is
  queued, so D1 solves once on the converged pages: cold, cold-edited and
  sunlit opens report one fine D1 solve, and live Stage overruns fell from 30
  to 20.
- **Room default floor (pre-existing Layout presentation, owner follow-up).**
  A Room without a floor Finish draws the unlit default floor
  (`MeshBasicMaterial` `#e5e8e1`, `toneMapped: false`). r187's WebGPURenderer
  ignores `toneMapped: false` (see `docs/qa/lf-ground-rendering/`), so under the
  metered daylight gain that floor renders black and never shows the
  illumination field. Every visible Hall floor was such a floor, and the
  fixture's marble Finish sat on the Region top that the Room floors cover, so
  the "change a lower Finish" edit was visually vacuous. The fixture now
  finishes its Room floors (ground marble, upper travertine) and the edit
  changes them to walnut. Changing the product default floor is a UX decision
  outside I2 and is left to the owner.

**Witnesses of the same physical state.** The mounted run adds an interior
exposure (+4 EV display response over the metered gain) of the opened, undone,
live-edited and cold-edited states; it gates that the exposure change leaves the
producer counters, the installed field identity and the capacity ledger
unchanged and that returning to the metered response restores the pixels.
A complementary sunlit witness opens the same Hall cold at 07:30 (low sun
through the east window) at a fixed +2 EV. Negative controls open the Hall cold
with the skylight producer off (no sky visibility, no D1: realtime direct only)
at the same pose and exposure: each control must differ from its lit
counterpart on more than 5 % of pixels by more than 8. The contact sheets
(`evidence/<backend>/<backend>-contact-sheet.png`) label each cell.

## Memory accounting

Optical GPU and CPU limits are the trial budget; existing draw resources are
excluded from the caps and reported separately (`memory.geometries/textures`).

| Quantity (mounted Hall, both backends) | Bytes |
| --- | --- |
| Optical GPU peak, whole journey | 9,160,704 (8.7 MiB of 64 MiB) |
| Optical CPU settled, cold open | 128,236,068 (122.3 MiB of 128 MiB) |
| Optical CPU settled, after recovery | 128,253,780 (122.3 MiB) |
| Optical CPU settled, cold open of the edited source | 125,513,972 (119.7 MiB) |
| Optical CPU peak, cold open | 135,359,760 (129.1 MiB, 1 overrun) |
| Optical CPU peak, opening edit | 149,592,964 (142.7 MiB) |
| Optical CPU peak, whole journey | 182,204,456 (173.8 MiB), at the fixture-off epoch and its Undo; live Stage ledger overruns 20 (both backends), fresh Preview ledger 0 |

The node Hall peaks at 12.1 MiB GPU and 19.0 MiB CPU; it runs the surface
epoch under the control sky only, with no D1 transport, so `lf-surface` is its
only ledger owner. Draw resources sit outside the optical caps: 41
geometries and 40–41 textures at each cold open. With #597 merged, geometries
stay flat at 41–42 across the journey (before it, `RoomPortal` door frames
leaked 9 per accepted source, 42 → 114) and textures stay within 40–43.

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
- Found by follow-up review, each with a witness that fails without the fix:
  - A view replan after the field settled re-ran and re-published the coarse
    tier, briefly downgrading the installed level. A settled field now skips
    the coarse tier.
  - A cancel racing natural completion dropped the leases of non-final replies
    still in flight; they are now registered and released on refusal.
  - A scene-host product whose payload could not be emitted kept its slot; it
    now fails with an error reply.
  - A D1 retained overrun during the coarse level shed detail and still ran the
    fine level, which shed a second time; the fine solve of the replaced layout
    is now skipped.
  - Halving broke equal-recency ties by page key, which contains object ids; it
    now keeps slot order, so two sessions under the same pressure agree.
- Found once the Hall floors were lit (the dark default floors had hidden it):
  residency was history-dependent. After any edit, the remote quota kept the
  edit footprint and variance-ranked pages for the rest of the epoch, so a
  view with edit history drew up to 16 visible surfaces at coarse resolution
  where a cold open drew pages; Undo and the cold-versus-live comparison differed
  by up to 29 (metered) and 91 (+4 EV) at wall–floor contact shading. Now a
  serviced edit footprint gives its slots back, the epoch's first variance
  measurement re-plans once (as a cold open's would), the producer queues the
  re-plan the epoch asks for, and eviction under a full slot set prefers
  undesired off-view pages, then the lowest-ranked visible ones. A rested view
  holds a cold open's page set whatever its history (`i2-residency.test.ts` and
  the Hall edit witness fail without it); mounted Undo and cold-versus-live are
  back to max 1.
- The edit footprint is geometric (changed triangles meeting a page) rather than
  key identity; residency ties keep slot order so two preparations agree;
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

- **Transient edit peaks exceed 128 MiB (accepted for I2 by the owner).** The
  mounted cold open peaks at 129.1 MiB and the opening edit at 142.7 MiB, while
  D1 holds its previous transport during the rebuild; the settled state fits
  (122.3 MiB). The journey peak rose from 142.8 MiB to 173.8 MiB in this
  revision, only at the punctual-source epochs (fixture off and its Undo). It is
  accounting, not new
  residency: `diffuse/memory.ts` now ledgers each light's `DirectRow` under its
  own key, so a light-only edit, which shares `rays.target` copy-on-write,
  honestly counts the old and new `rays.direct` rows while both are held (the
  previous ledger folded them into the shared ray record and charged them once).
  Accepted under the existing I2 transient-peak disposition. Keeping copy-on-write rollback on D1 cancellation is the
  accepted trade: the peaks are charged as required state, metered and recorded
  as overruns, never refused.
- **D1 is charged after dispatch, not reserved before it (accepted for I2 by the
  owner).** The meter charges D1's measured retained and peak bytes as required
  state once a level solves; only optional LF detail is shed in response, and a
  coarse level that sheds it skips that layout's fine solve. Pre-dispatch D1
  size estimation is deferred to a follow-up ledger pass together with the
  unmetered consumers below.
- **Unmetered optical consumers (follow-up ledger pass).** The V1 scene BVH and
  mesh bytes, the lattice atlas, the visibility capture targets and G3 state sit
  outside the ledger;
  the LF lease commits its estimated bytes, not a measured allocation.
- **Product-record approximation metadata is a placeholder.** Payload pages carry
  constant `resolution`/`achievedError`/`achievedSupport`/sample and variance
  counts; the prepared header records directions, samples and coarse level only.
- **Prepared-versus-live is node-only sky visibility.** The comparison has no D1
  or punctual lights and is not part of the mounted journey; `gpu-f16` labels the
  CPU-encoded data rather than a GPU read-back.
- A coarse field still over `COARSE_CAPACITY` at level 4 is kept whole as
  required coverage, charged even over the byte limit. If it also exceeds the
  device's texture side, no field is staged and the refusal is counted.
- Fine pages read D1 at coarse-parent resolution (as on `main`).
- JS object overhead in the D1 ledger is an estimate.
- Only the Apple M2 was available; no slower comparison device.
- Lift, cutaway and Level Slice run through the production shell props and the
  Stage clip in a Stage-shaped host, not through the full editor route with its
  API and selection. The Section sheet is editor ink outside the optical
  scene and is not exercised.
- A Room floor without a Finish draws the unlit default floor, which renders
  black under metered daylight on WebGPU (pre-existing Layout presentation;
  owner decision, see the darkness investigation).
- The sunlit witness and the negative controls are captured and gated against
  each other, not against an independent reference.
