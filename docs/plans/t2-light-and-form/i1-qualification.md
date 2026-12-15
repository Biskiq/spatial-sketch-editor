# I1 · Bounded computation qualification and I2 handoff

**Status.** I1 is implemented and qualified on the reference Apple M2 with
headless Chromium on Metal. The production presentation stays at native
resolution. The sliced r187 reflection filter is opt-in on WebGPU capability;
the public monolithic filter remains the compatibility fallback. Commands,
measurements and raw reports are in the
[qualification harness](../../../apps/editor/tests/e2e/i1-qualification/README.md),
with raw runs in [`evidence/webgpu.json`](../../../apps/editor/tests/e2e/i1-qualification/evidence/webgpu.json),
[`evidence/webgpu-cold-sliced.json`](../../../apps/editor/tests/e2e/i1-qualification/evidence/webgpu-cold-sliced.json),
[`evidence/stage/`](../../../apps/editor/tests/e2e/i1-qualification/evidence/stage), and
[`evidence/preview/`](../../../apps/editor/tests/e2e/i1-qualification/evidence/preview).

## What shipped

- **Per-Canvas authority.** `apps/editor/src/lib/render/optics/coordinator.ts`
  is the optical scheduling authority installed by the world-reflection scope.
  Requests carry project, accepted epoch/F4 revision, dependency signature,
  producer version, coverage/resolution, purpose, cancellation token, device
  generation, and an optional view identity. Tokens are numeric and
  authoritative, so a matching descriptor cannot legalize a late ABA callback.
  Priority ties keep stable order. Coalescing replaces queued work with the
  latest request. One GPU submission group per Canvas is admitted at a time;
  the worker pool defaults to one slot, and a second slot needs an explicit
  measured-headroom predicate. Input and presentation timestamps throttle
  background work without a vsync polling loop. Hidden, suspended, disposed
  and renderer-generation changes cancel affected tokens; Escape drops
  speculative purposes while accepted leases stay installed.
- **Producer integration.** Local reflection capture/PMREM checks the accepted
  epoch, token, recipe and device generation before faces, filter slices and
  handover. The skylight producer passes visibility captures, surface work and
  atlas packing through coordinator units. The D1/G3/query client wraps its
  existing worker protocol with the coordinator, restarts a crashed worker
  once from fresh state, and keeps passive fallback on repeated failure until
  the accepted key changes or Retry is called.
- **Sliced reflection filter.** On WebGPU,
  `local-reflection-pmrem.ts` advances r187's stock filter arithmetic through
  one source conversion and six bounded mip slices into a staged target. State
  is saved and restored per step, guards run before every submission and
  immediately before the complete lease is swapped in, and cancelled targets
  go through the existing GPU retirement queue. The public monolithic filter
  stays the fallback. WebGL2 keeps the incumbent monolithic path.
- **Lifecycle fix.** `reflection-store.ts` now ignores a microtask schedule
  request when a realization is already running. This closes the reentrancy
  that could start overlapping local-capture realizations and falsely count a
  fallback during the Stage journey.
- **Bounded boundary helpers.** `bounded-protocol.ts` and
  `bounded-worker.ts` implement the four transferable families
  (InstallSnapshot, RequestProduct, Cancel, Release), snapshot/manifest
  acknowledgement, page/coarse headers, lease release and crash retirement.
  `cooperative.ts` holds the bounded batch and divergent-path comparison
  helpers. These are tested boundaries for I2; the existing D1/G3 worker keeps
  its legacy protocol behind the coordinator until a consumer adopts the new
  families.

## Qualification evidence

The real-WebGPU harness renders the production local capture and compares
sliced and monolithic r187 filtering over all six faces and mips 256² through
8².

- Differential: 524,160 texels compared; sliced versus monolithic maximum
  absolute difference `0`; cold/warm parity `0`. 42 linear-RGB samples against
  independent angular integration have worst relative error `0.078707` on both
  paths. The red-lobe width, seam scans and per-mip integrated energy are
  recorded in the raw report.
- Timing (CPU wall time on the reference machine; cold magnitudes are
  indicative across driver caches):

  | Path | Cold | Warm |
  | --- | ---: | ---: |
  | Monolithic filter (main page, first) | 40.8 ms | 16.2 ms |
  | Sliced filter (after monolithic) | 15.1 ms | 12.4 ms |
  | Sliced filter (fresh browser, first) | 32.9 ms | 12.2 ms |
  | Production capture handover | 7.4 ms | 2.2 ms |
  | Production capture GPU done | 32.3 ms | 16.5 ms |

  The sliced path uses 7 slices (one source conversion plus one per mip);
  per-slice CPU time is at most 5.1 ms in the first fresh-browser run and
  3.0 ms in the warmed main-page run. Production runs record 7 slices and zero
  monolithic fallback. Target/byte ledgers return to zero after disposal and
  the 400 ms idle window issues no work.
- Lifecycle witnesses pass: repaint between capture faces, Undo before the
  last slice, Undo after the final mip, device-generation loss mid-filter,
  rapid Undo/Redo reversal, and a concurrent producer holding the Canvas GPU
  group. No witness installs a superseded product; all tokens close and
  ledgers drain.
- LF3 Stage passes on WebGPU and WebGL2. WebGPU records 27 local captures, all
  27 sliced (0 fallback), 189 slices, peak local ledger 11,664,384 bytes over
  3 targets, and zero targets/bytes after teardown and renderer replacement.
  WebGL2 passes with the monolithic path.
- LF5 detached Preview passes on WebGPU and WebGL2 with zero failures or
  browser/GPU errors and the existing accuracy thresholds unchanged. Its
  passing fresh Preview evidence records skylight coarse/settled at about
  7.1 / 10.0 s (WebGPU) and 6.8 / 10.2 s (WebGL2).
- **Cold LF5 timeout investigation.** A fresh Vite process and fresh browser
  on WebGPU reached page-ready at 0.7–2.2 s, skylight settled at about 9.7 s,
  its D1 coarse install after a further 6.3 s and the D1 fine install at
  25.3 s, for about 39.7 s from launch to the settle gate. The passing Preview
  evidence records `bounce.settledMs` of 25.8 s (WebGPU) and 32.8 s (WebGL2).
  The old 60 s wait left little headroom when Vite transforms, worker startup
  and shader compilation were cold; it was not a product hang or a stale
  install. The LF5 runner's settle timeout is now 120 s with the same pass
  conditions.

## Research dispositions

The donor measurements in [transfer-evidence.md](./transfer-evidence.md) are
resolved as follows.

| Candidate | Disposition and reason |
| --- | --- |
| Sliced r187 PMREM filter | **Adopted on WebGPU.** Same stock arithmetic, exact sliced/monolithic parity on 524,160 texels, bounded 7-slice submission and complete fallback through the public monolithic filter. WebGL2 remains monolithic. |
| Fast 64-sample filter recipe | **Rejected, not implemented.** The harvest measured mip-1 maximum absolute difference 0.0209961 and RMS 0.001269 from stock, with changed highlight width and peak. It was not shown to improve a required consumer or to pass the independent angular reference, and stock slicing already splits the filter unit without changing its recipe. |
| Anticipation | **Not adopted.** No armed parameter consumer was measured to show saved delay greater than false-intent cost with equivalent accuracy. The conditional prototype was removed from the production diff; revisit only with a paired consumer comparison under [the Laboratory contract](./laboratory.md). |
| Temporal reconstruction | **Not adopted.** I1's measured GPU budget did not require a lower-resolution World draw, and no paired orbit comparison showed preserved P7 colour, print/X1 registration and unjittered picking. The conditional prototype was removed; native raster remains the only presentation path. |
| Four-family worker protocol and cooperative helpers | **Retained as tested I2 boundaries.** The existing D1/G3 worker remains on its legacy protocol behind the coordinator. The second worker slot stays disabled unless a measured headroom check opts in. |

## I2 handoff

**Reuse the authority and protocol.** Install one `OpticalCoordinator` per
Canvas in the same scope as I2 residency. Open requests with the full accepted
identity and current device generation; publish pages only through a live
token and `assertCurrent`/`isCurrent` immediately before binding replacement.
Keep the coordinator's one GPU group limit, priority bands, hiding,
suspension and generation invalidation; do not add a vsync idle loop. Use
`bounded-protocol.ts` and `bounded-worker.ts` for new paged optical workers:
InstallSnapshot acknowledgement must join geometry, coverage and textures under
one manifest; RequestProduct produces a complete coarse header or bounded pages
with achieved support/error, sample/variance counts, byte lengths and allocator
leases; Cancel returns unused leases; Release follows the last consumer. A
crash retires its handles, restarts once from fresh immutable buffers, and
stays passive until a changed key or Retry.

**Residency contracts.** Follow [the I2 specification](./instrument.md) without
weakening these invariants:

- Keep a logical chart-tile directory keyed by occurrence, role, side and patch
  extent, with a sparse physical GPU atlas using slot generations and compatible
  same-chart gutters.
- Keep one complete coarse representation for the occupied Hall before higher
  resolution pages. Allocate higher-resolution pages by projected need,
  accepted edit footprint, radiometric variance and age; pin in-flight and
  visible resources and reserve a remote sample quota. LRU eviction applies
  only to unleased, recomputable pages.
- Evicting a local fine page must reveal its valid parent. Off-camera geometry
  stays in V1 even when its fine receiver pages are absent. An unresolved
  emission or blocking pin makes affected results provisional. Coarse exchange
  edges must cover the full connected problem; a view may choose residency and
  priority, never physical visibility.
- Trial extra budget on the reference Hall: 64 MiB for optical GPU textures and
  128 MiB incremental worker/CPU optical data. Exclude existing draw resources
  from those caps, report them in total peak, and derive smaller-device caps
  from actual format/size support, allocation success and available headroom.
- Publish only complete coarse products or pages whose compatible coarse
  neighbours are installed. Carry coverage, achieved support/error, sample and
  variance counts, bytes, fallback labels and allocator leases in the product
  record. Never alter source authority, Camera ownership, calibrated Artwork or
  editor ink.

**Open carry-forward checks for I2.**

- The sliced filter uses r187's private filter arithmetic at the existing
  per-Canvas filter boundary. A Three upgrade must rerun the stock differential
  and both production journeys before enabling it on the new version.
- Anticipation and temporal reconstruction have no production path. Do not
  enable either without a paired measured consumer comparison; temporal
  history, if later qualified, must reject on World epoch, Undo, view cuts,
  resize/DPR, device loss and lighting-product changes and must preserve
  unjittered picking, capture cameras, ink and Artwork.
- The cold LF5 measurement shows why qualification budgets must include Vite
  and worker startup on development servers. Keep product targets separate
  from qualification timeouts.
