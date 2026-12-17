# I1 · Bounded computation qualification and I2 handoff

**Status.** I1 is implemented and qualified on the reference Apple M2 with
headless Chromium 153.0.8010.12 on Metal. The final independent-review corrections
reconcile current main (including D4 shared assembly and G3 solid navigation/exit
tables), close the GPU retirement-failure and legacy worker cancellation findings,
and bind GPU generation outcomes and cancellation dispatch failure at their owning
authorities. The
production presentation stays at native resolution. The sliced r187 reflection
filter is opt-in on WebGPU capability; the public monolithic filter remains the
compatibility fallback. Only the Apple M2 was available: a slower/reference
comparison device was not available for this pass, so replay and timing evidence
is recorded on the reference machine only. Commands, measurements and raw reports are in the
[qualification harness](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/i1-qualification/README.md),
with raw runs in [`evidence/webgpu.json`](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/i1-qualification/evidence/webgpu.json),
[`evidence/webgpu-cold-sliced.json`](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/i1-qualification/evidence/webgpu-cold-sliced.json),
[`evidence/stage/`](https://github.com/Biskiq/spatial-sketch-editor/tree/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/i1-qualification/evidence/stage), and
[`evidence/preview/`](https://github.com/Biskiq/spatial-sketch-editor/tree/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/i1-qualification/evidence/preview).

## What shipped

- **Per-Canvas authority.** `apps/editor/src/lib/render/optics/coordinator.ts`
  is the optical scheduling authority installed by the world-reflection scope.
  Requests carry project, accepted epoch/F4 revision, dependency signature,
  producer version, coverage/resolution, purpose, cancellation token, device
  generation, and an optional view identity. Tokens are numeric and
  authoritative, and retirement requires both the exact token and its
  descriptor, so a matching descriptor cannot legalize a late ABA callback.
  Token records live only in the active map; terminal reasons are held in a
  `WeakMap`, and completed, cancelled, coalesced and closed records retire.
  Priority ties keep stable order. Coalescing replaces queued work with the
  latest request for an explicit coalesce key.
- **Completion-aware GPU admission.** The single global optical GPU submission
  group per Canvas stays occupied until the backend reports submitted work
  retired. `gpu-completion.ts` distinguishes confirmed retirement, confirmed
device/context loss and unconfirmed completion failure: WebGPU awaits
  `queue.onSubmittedWorkDone` with `device.lost`; WebGL2 uses an asynchronous,
  non-blocking `clientWaitSync(..., 0)` poll. Missing APIs, failed fence
  creation, `WAIT_FAILED` without context loss, unexpected status, timeout or a
  callback rejection/invalid result are `unconfirmed`, never retirement.
  The coordinator keeps the GPU slot and closes admission for that device
  generation on unconfirmed or lost retirement, fails active/queued GPU work
  explicitly and rejects new GPU submissions until `setDeviceGeneration` opens
  a replacement generation; worker work and existing fallbacks continue.
  GPU slot ownership and retirement outcomes are bound to the internal
  generation identity. A delayed success or failure from an obsolete renderer
  cannot close admission, probe the replacement renderer, abort newer queues,
  or release a replacement generation's slot.
  `gpuCompletions`, `gpuCompletionWaitMs`, `gpuConfirmedRetirements`,
  `gpuUnconfirmedRetirements`, `gpuDeviceLosses`, `gpuAdmissionBlocked` and
  `gpuAdmissionBlockReason` expose the path. One worker slot is admitted by
  default; a second requires an explicit measured-headroom predicate.
- **Input/presentation throttle without polling.** `notePresentation` consumes
  the pending input timestamp once and computes the input-to-presentation
  delay; it never re-measures a stale input. A delay above the interaction
  target throttles background purposes only. While throttled, one event-driven
  `idleResumeMs` timer (80 ms in the production scope) resumes the queue from
  its checkpoint after a slow final gesture or inactivity; pointer/keyboard
  input pushes the deadline out, and time presentations clear it and drain.
  `CanvasHost` observes pointerdown/move, wheel, keydown and presented frames.
  `setHidden(false)` calls `resumeBackground('explicit')` directly. There is no
  vsync or polling loop.
- **Producer integration.** Local reflection capture/PMREM checks the accepted
  epoch, token, recipe and device generation before faces, filter slices and
  handover. The skylight producer passes visibility captures, surface work and
  atlas packing through coordinator units. The D1/G3/query client wraps its
  existing worker protocol with the coordinator, splits captured geometry into
  bounded `upload-meshes` batches (8 MiB / 16 meshes per message through
  `upload-batches.ts`), stages meshes in the worker (`OpticalScene.stageMeshes`)
  and commits them through `stagedMeshKeys` on install; cancellation discards
  staging. Diffuse and trace requests coalesce latest-only by their actual
  input keys, and the skylight job queue reports its coalescing statistics.
  The G3 pixel-ownership scan and path loop time-slice and yield between
  bounded chunks (32–256 paths, 4 ms budget); the default diffuse worker slice
  is 4 ms. The legacy worker client does not release its admitted scheduling
  slot on abort: it ignores normal replies while cancelling and holds the slot
  until the worker sends `cancel-ack` after the cancelled job promise has
  actually settled (or until the worker is dropped/terminated). A thrown
  cancel dispatch is treated as undelivered: the request stays pending and the
  slot remains protected until the worker's terminal reply or confirmed
  termination (fail closed if neither arrives). A crashed
  worker restarts once from fresh state, and repeated failure keeps passive
  fallback until the accepted key changes or Retry is called.
- **Sliced reflection filter.** On WebGPU,
  `local-reflection-pmrem.ts` advances r187's stock filter arithmetic through
  one source conversion and six bounded mip slices into a staged target. State
  is saved and restored per step, guards run before every submission and
  immediately before the complete lease is swapped in, and cancelled targets
  go through the existing GPU retirement queue. The public monolithic filter
  stays the fallback. WebGL2 keeps the incumbent monolithic path, exposed
  through the same one-step bounded job interface and no longer counted as a
  sliced run.
- **Lifecycle fix.** `reflection-store.ts` ignores a microtask schedule
  request when a realization is already running. This closes the reentrancy
  that could start overlapping local-capture realizations and falsely count a
  fallback during the Stage journey.
- **Bounded worker boundary.** `bounded-protocol.ts`, `bounded-worker.ts` and
  `bounded-worker-host.ts` implement the four transferable families
  (InstallSnapshot, RequestProduct, Cancel, Release). Snapshot authority is
  acknowledged only after geometry, coverage and textures join one manifest,
  with complete epoch, accepted revision, dependency signature, snapshot,
  realm and device-generation identity. Stale-realm replies are isolated.
  Handles are realm/device/snapshot-scoped, carry consumer ownership counts,
  are retired after the last consumer's Release, and a worker crash retires
  that realm's handles and restores the manifest once. A real browser Worker
  (`https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/i1-qualification/bounded-host.worker.ts`) executes this boundary
  and is asserted by the I1 harness. **Limit carried into I2:** the production
  D1/G3 worker still uses its legacy protocol behind the coordinator while
  production uploads, cancellation, coalescing and passive fallback are
  bounded in that path. Legacy cancellation concurrency is bounded by the
  worker `cancel-ack` settlement handshake; the full I2 protocol migration
  remains deferred. The four-family host/client is executable and tested
  but is not yet the production worker protocol; I2 must migrate consumers to
  it. *(Closed by I2: the scene worker now serves the four families; the
  legacy protocol and handler are deleted. See
  [i2-qualification.md](./i2-qualification.md).)*
- **Hidden-state recovery.** Hiding cancels coordinator tokens, clears the
  local capture request gate and stops fallback timers. Returning visible calls
  the skylight `resume()` path, explicitly resumes throttled background work,
  and retries an interrupted local capture once through the store's explicit
  wake retry without clearing unrelated failed keys.

## Production consumer audit

| Consumer | Cooperative work and bounds | Latest-only / priority | Cancellation | Uploads |
| --- | --- | --- | --- | --- |
| LF3 local reflection capture and PMREM | Six guarded faces plus seven bounded PMREM slices; idle yield between slices; one Canvas GPU slot held until completion | Coordinated as `coarse`; input/preview work takes priority in the shared queues | Token checked before every face, slice and lease swap; cancelled targets retire through the GPU queue; hidden clears and wake retries the request | No worker uploads; cube/PMREM targets are tracked by the reflection ledger (peak 11.66 MB in Stage) |
| Spatial skylight atlas/surface/bounce workers (LF5/LF6) | One short-lived Worker per atomic request, terminated after reply or abort; producer tier captures and worker calls run as coordinator GPU/worker units | Job queue coalesces queued requests latest-only, aborts the running job on change, and reports `coalesced`/`aborts` counters | Abort terminates the per-request Worker; coordinator cancels queued/running units on hidden, suspended, Escape preview purposes or generation change | Requests transfer typed arrays once; no incremental upload staging in this path |
| D1 diffuse worker | Default 4 ms time slice with task yield between slices; one worker slot on ordinary devices | Latest-only coalescing by the actual diffuse key; background work throttled on slow input-to-presentation | Cancel/interrupt stops at the next slice boundary; the client holds the admitted worker slot until `cancel-ack` after settlement; install interrupts stale diffuse and trace jobs | Geometry arrives through bounded 8 MiB / 16-mesh upload batches staged in `OpticalScene` before atomic install |
| G3 trace/path host | Pixel ownership scan yields every 16 rows or 4 ms; path loop yields every 32–256 paths or 4 ms | Latest-only coalescing by the actual trace key; preview/background purposes share the coordinator | Stop checks between ownership rows and path chunks; cancel and supersede publish nothing further; replacement waits for the worker `cancel-ack` | Uses the same staged bounded geometry upload as diffuse; publishes typed-array passes |
| Optical query worker | Cooperative 32–128 query batches with a 4 ms CPU ceiling and event-loop yield | One worker slot; queued query work is cancelled by epoch invalidation | Stop token checked between batches and between queries; scene epoch checked on completion; replacement waits for the worker `cancel-ack` | Same staged upload batches; query replies pack result arrays |

Atomic skylight workers rely on per-request Worker termination for cancellation
rather than inner cooperative checkpoints. That is recorded here as the
consumer decision for the current bounded tier requests; adding inner batches
would be an I2 worker migration concern alongside the four-family protocol.
The legacy scene-worker handler tracks each async job and sends `cancel-ack`
only in the job's `finally` settlement (or immediately when idle). The client
ignores normal replies while cancelling and releases the admitted slot only on
that acknowledgement, so worker crash/termination remains the only immediate
release. This preserves the coordinator's concurrency bound across
cancellation and replacement without absorbing the I2 protocol migration.

## Qualification evidence

The real-WebGPU harness renders the production local capture and compares
sliced and monolithic r187 filtering over all six faces and mips 256² through
8².

- Differential: 524,160 texels compared; sliced versus monolithic maximum
  absolute difference `0`; cold/warm parity `0`. 42 linear-RGB samples against
  independent angular integration have worst relative error `0.078707` on both
  paths. The red-lobe width, seam scans and per-mip integrated energy are
  recorded in the raw report. The sliced path is therefore compared with the
  incumbent monolithic path at equal physical output.
- Timing (CPU wall time on the reference machine; cold magnitudes are
  indicative across driver caches):

  | Path | Cold | Warm |
  | --- | ---: | ---: |
  | Monolithic filter (main page, first) | 48.8 ms | 14.8 ms |
  | Sliced filter (after monolithic) | 18.5 ms | 11.5 ms |
  | Sliced filter (fresh browser, first) | 44.0 ms | 25.0 ms |
  | Production capture handover | 51.7 ms | 35.8 ms |
  | Production capture GPU done | 51.9 ms | 35.9 ms |

  Production handover now includes real GPU retirement admission rather than
  submission alone: the fresh cold capture records 13 GPU groups/completions
  with `gpuCompletionWaitMs` 32.2 ms, and the warm capture records 26
  groups/completions with 61.7 ms wait; all are confirmed retirements with
  zero unconfirmed/lost classifications and `gpuAdmissionBlocked: false`.
  The increase over older submission-only handover figures is the cost of
  waiting for submitted GPU work to retire. The sliced path uses 7 slices (one
  source conversion plus one per mip); per-slice CPU time is at most 5.0 ms in
  the main-page cold run, 11.0 ms in the first fresh-browser slice and 1.3 ms
  warm. Production runs record 7 slices per capture and zero monolithic fallback.
  Target/byte ledgers return to zero after disposal and the 400 ms idle window
  issues no work.
- Lifecycle witnesses pass: repaint between capture faces, Undo before the
  last slice, Undo after the final mip, device-generation loss mid-filter,
  unconfirmed and confirmed-device-loss retirement blocking production capture
  until a replacement generation, rapid Undo/Redo reversal, and a concurrent
  producer holding the Canvas GPU group. Generation-isolation witnesses also
  prove that delayed obsolete success, delayed obsolete failure and delayed
  obsolete run settlement do not probe the replacement renderer, close its
  admission or release its slot. The retirement witnesses fail closed
  before drawing any face, keep `activeGpuGroups: 1` and the block reason, and
  recover only after `setDeviceGeneration(2)` clears the gate and the next
  production capture completes. No witness publishes or installs a superseded
  product; all tokens close and ledgers drain. The concurrent-producer probe
  records `peakActiveGpuGroups: 1`, zero capture faces while the other producer
  holds the group, and a completed `concurrent-producer` product after release.
- **Bounded worker browser proof.** The harness runs a real module Worker
  through `createBoundedWorkerClient` and the executable host. The snapshot
  acknowledgement reports `ok: true`, realm `1`, device generation `1`; header
  and page arrive with page bytes `1..8`; two live leases belong to the product
  consumer and release to zero after the last consumer; a delayed request
  cancelled before publication emits zero pages and rejects with `cancelled`;
  statistics record `cancelled: 1`, `releasedLeases: 2`, `retiredHandles: 2`,
  `liveHandles: 0`, and no browser errors.
- **Legacy worker cancellation witness.** A real browser module Worker
  (`legacy-cancel.worker.ts`) wraps the production scene handler with job
  start/settle hooks. The baseline early-dispatch probe posts a 4,096-query
  job, then cancel and immediate replacement: the worker records `maxActive: 2`,
  replacement start before the cancelled job settled, and replacement posted
  before `cancel-ack`. The production client/coordinator probe records
  `maxActive: 1`, cancel active until settle, `cancel-ack` strictly after
  settle, replacement execution after `cancel-ack`, replacement posted only
  after the client received `cancel-ack`, and `peakActiveWorkers: 1` with
  `activeWorkers: 0` at idle. The cancelled query resolves `uncertain`
  (cancelled), and the replacement query resolves `clear`.
- **Production consumer integration and gesture replay.**
  `tests/lib/render/optics/i1-production-consumers.test.ts` exercises the
  production client, coordinator and scene/diffuse/trace/query hosts behind an
  instrumented fake worker; the production scene-worker handler itself is
  directly covered by `i1-scene-handler.test.ts` for staged upload retention,
  matching-cancel discard and delayed `cancel-ack` until async settlement.
  This verifies real captured-mesh upload
  planning, staged upload cancellation with no install message, latest-only
  coalescing for diffuse and trace, crash restart and passive fallback, slot
  retention until `cancel-ack`, a thrown cancel dispatch holding the slot until
  terminal settlement or confirmed termination, crash while a cancellation is
  pending releasing the slot before a replacement worker completes, and
  replays normal, reversal, edit/asset, Escape, Undo/Redo, hidden,
  device-replacement and slow-final gestures. Normal preview returns in one
  pass and the final trace passes;
  rapid reversals cancel two submitted jobs with `wastedWork: 2`,
  `workerWork: 11`, `wastedBytes: 245760` of `workerBytes: 749120`; uploads use
  2 batches / 3,648 bytes / peak batch 1,824 bytes; hidden recovery records
  `backgroundResumes: 1` and active work zero; the slow final gesture records
  `idleRecoveries: 1`, `retiredTokens: 9`, `staleInstalls: 5` (all prevented),
  `peakActiveWorkers: 1`, `peakQueued: 1` and `settledIdle: true`. Escape cancels
  a preview-purpose request on the accepted identity while the accepted install
  remains installed; I1 adopts no anticipation/temporal producer, so the
  production UI has no other speculative optical producer to cancel. Replay
  wall times are CPU unit-test measurements with a fake worker (observed
  roughly 18–39 ms to normal preview and 28–65 ms to final across isolated
  runs) and are not device GPU timings. This is the incumbent no-predictor
  path at equal physical output; no predictor is enabled.
- **LF3 Stage, fresh rerun on the final review tree.** WebGPU passes with 27
  local captures, all 27 sliced (0 fallback), 167 faces drawn, 189 slices, peak
  local ledger 11,664,384 bytes over 3 targets, and zero targets/bytes after
  teardown and renderer replacement. It records 357 GPU groups/completions
  (1,018.6 ms completion wait), 357 confirmed retirements, zero unconfirmed/lost, one peak active
  GPU group, 30 retired tokens, phases `local`/`fallback` and
  `rendererChanged: true`. WebGL2 passes with the monolithic compatibility
  path: 27 captures, 168 faces, 27 one-step filter runs, 0 sliced, 0 fallback, peak
  11,664,384 bytes over 3 targets, zero after teardown and renderer
  replacement, 195 GPU completions (42.3 ms wait), 195 confirmed retirements,
  zero unconfirmed/lost and `rendererChanged: true`. Both backends
  keep the same parallax and shadow measurements as before (parallax separation
  0.364417, shadow delta 0.00266).
- **LF5 detached Preview, fresh rerun on the final review tree.** Both
  WebGPU and WebGL2 pass with zero failures and zero browser/GPU errors, with
  every scenario installed settled and all existing accuracy thresholds
  unchanged. Preview markers record skylight coarse/settled at 13.14 / 17.18 s
  (WebGPU) and 14.49 / 21.01 s (WebGL2); bounce `settledMs` records
  sealed/cutout/open/relit/resealed at 0.62 / 5.02 / 4.21 / 2.71 / 3.95 s
  (WebGPU) and 0.38 / 5.28 / 5.35 / 2.60 / 5.32 s (WebGL2); fenced draw
  cost medians are 5.4 ms and 0.9 ms. The raw JSON files under
  `evidence/preview/` are the authoritative record for this run.
- **Cold LF5 timeout investigation.** Earlier fresh-Vite runs established that
  cold Vite transforms, worker startup, shader compilation and the D1 fine
  solve can extend launch-to-settle well beyond warm timings; it was not a
  product hang or stale install. The LF5 runner keeps a 120 s default settle
  timeout with unchanged pass conditions; a loaded host can raise only the
  wait through `LF5_SETTLE_TIMEOUT_MS`. An earlier loaded run used 300 s for
  that wait; the final closeout rerun passed with the default, and the
  per-scenario accuracy and settled-state assertions were unchanged.

## Research dispositions

The donor measurements in [transfer-evidence.md](./transfer-evidence.md) are
resolved as follows.

| Candidate | Disposition and reason |
| --- | --- |
| Sliced r187 PMREM filter | **Adopted on WebGPU.** Same stock arithmetic, exact sliced/monolithic parity on 524,160 texels, bounded 7-slice submission and complete fallback through the public monolithic filter. WebGL2 remains monolithic. |
| Fast 64-sample filter recipe | **Rejected, not implemented.** The harvest measured mip-1 maximum absolute difference 0.0209961 and RMS 0.001269 from stock, with changed highlight width and peak. It was not shown to improve a required consumer or to pass the independent angular reference, and stock slicing already splits the filter unit without changing its recipe. |
| Anticipation | **Not adopted.** No armed parameter consumer was measured to show saved delay greater than false-intent cost with equivalent accuracy. The conditional prototype was removed from the production diff; revisit only with a paired consumer comparison under [the Laboratory contract](./laboratory.md). |
| Temporal reconstruction | **Not adopted.** I1's measured GPU budget did not require a lower-resolution World draw, and no paired orbit comparison showed preserved P7 colour, print/X1 registration and unjittered picking. The conditional prototype was removed; native raster remains the only presentation path. |
| Four-family worker protocol and cooperative helpers | **Retained as an executable I2 boundary.** The real Worker probe in the I1 harness proves snapshot acknowledgement, ownership, release, cancellation and stale-realm isolation. Production uploads are batched and coalesced behind the coordinator and legacy cancellation is bounded by the `cancel-ack` settlement handshake; the existing D1/G3 worker still uses its legacy protocol and must migrate in I2. The second worker slot stays disabled unless a measured headroom check opts in. |

## I2 handoff

**Reuse the authority and protocol.** Install one `OpticalCoordinator` per
Canvas in the same scope as I2 residency. Open requests with the full accepted
identity and current device generation; publish pages only through a live
token and `assertCurrent`/`isCurrent` immediately before binding replacement.
Keep the coordinator's one GPU group limit, priority bands, completion wait,
hiding, suspension and generation invalidation; do not add a vsync idle loop.
Pass a `gpuCompletion` callback backed by `waitForGpuSubmission(renderer)` when
GPU producers submit through the coordinator. Drive throttling from input and
presentation events (`noteInput`/`notePresentation`) and resume from
`resumeBackground` on explicit visibility return or idle; do not poll. Use
`planMeshUploads` for any new worker upload path. Use
`bounded-protocol.ts`, `bounded-worker.ts` and `bounded-worker-host.ts` for new
paged optical workers and migrate the existing D1/G3 production worker to that
boundary: InstallSnapshot acknowledgement must join geometry, coverage and
textures under one manifest; RequestProduct produces a complete coarse header
or bounded pages with achieved support/error, sample/variance counts, byte
lengths and allocator leases; Cancel returns unused leases; Release follows
the last consumer. A crash retires its handles, restarts once from fresh
immutable buffers, and stays passive until a changed key or Retry.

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
  unjittered picking, capture cameras, ink and Artwork. Until such a producer
  exists, Escape cancellation applies only to preview/background purposes.
- The cold LF5 measurement shows why qualification budgets must include Vite
  and worker startup on development servers. Keep product targets separate
  from qualification timeouts; preview wall times are load-sensitive.
- Only the reference Apple M2 was available in this pass. Repeat the Stage,
  Preview and production gesture replay on a slower device and the reference
  device together when both are available, recording device and code identity.
- The production D1/G3 worker still carries jobs over its legacy protocol
  behind the coordinator. Legacy cancellation now holds the admitted worker
  slot until the worker's `cancel-ack` confirms job settlement, but the full
  protocol shape remains legacy. I2 must adopt the executable four-family
  client/host boundary for production workers and verify acknowledgement,
  consumer release, cancellation and crash retirement there.
