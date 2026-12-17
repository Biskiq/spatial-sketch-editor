# I1 bounded-computation qualification

This harness exercises the production optical coordinator and the production
local-reflection capture/filter code on the WebGPU backend. It runs real r187
PMREM filtering and GPU readbacks; it does not mock either the filter or the
coordinator. The same page also drives the executable four-family bounded
worker host through a real module Worker.

## Run

From `apps/editor`:

```sh
npx vite --config vite.lf3-qualification.config.ts --host 127.0.0.1 --port 5357 --strictPort
node tests/e2e/i1-qualification/run.mjs <evidence-directory>
```

The page builds a seven-panel HDR specimen around the capture origin. The same
specimen is evaluated analytically on the CPU for the independent reference:
GGX NDF importance sampling of the panel scene for the prefilter integral and
uniform spherical quadrature for source energy. The capture itself is rendered
by the production `captureLocalFaces`; the source cube's six face means are
recorded as a sanity check, but the reference never reads the GPU cube.

## What it measures

- **Stock differential**: monolithic and sliced (`lodsPerSlice: 1`) filters on
  the same 128² source cube, all 6 faces × all 6 mip levels (0..5), plus cold
  vs warm on both paths.
- **Timing**: submission wall time, queue wait to
  `queue.onSubmittedWorkDone()`, cold compile/first-run cost (monolithic in the
  main page; sliced in a fresh browser/GPU process) and warm repeat cost,
  per-slice CPU time, and production capture handover/GPU-done time. Production
  handover now includes the coordinator's completion-aware GPU admission wait.
- **Independent numerical checks**: linear RGB samples vs CPU angular
  integration at single-HDR-texel, seam, and rough-highlight directions; red
  lobe peak, FWHM and scan energy; seam continuity; integrated energy per mip.
- **Lifecycle witnesses**: repaint between capture faces 2/3, Undo before the
  final filter slice, stale verification after the final mip, device-generation
  loss mid-filter, unconfirmed and confirmed-device-loss GPU retirement blocking
  production capture until a replacement generation, rapid Undo/Redo reversal
  with only the final accepted product installing, and a second producer
  holding the Canvas GPU group while the production capture waits. Retirement
  witnesses fail closed before drawing any face, keep `activeGpuGroups: 1` and
  the block reason, and recover only after `setDeviceGeneration(2)` clears the
  gate and the next production capture completes. Generation-isolation
  witnesses prove delayed obsolete success/failure and obsolete run settlement
  do not probe the replacement renderer, close its admission or release its
  slot. Each witness records ledger drain and coordinator token closure.
- **Bounded worker boundary**: a real browser module Worker executes
  `bounded-worker-host.ts` through the four-family client. The probe checks
  acknowledgement-gated snapshot installation with realm/device-generation
  identity, header/page delivery with transferred bytes, consumer-owned lease
  release, cancellation before publication, and stale-realm isolation.
- **Scene worker cancellation witness** (`report.sceneCancellation`): a real
  browser module Worker (`scene-cancel.worker.ts`) serves the production scene
  host over the four bounded families and observes actual concurrent jobs and
  the ordering of settlement against the terminal cancelled reply (`cancel-ack`
  in the timeline). The early-dispatch baseline posts raw RequestProduct,
  Cancel and replacement RequestProduct and records the jobs overlapping
  (`maxActive: 2`); the production client/coordinator records `maxActive: 1`,
  the terminal reply only after the cancelled job settles, and replacement
  posting/execution only after that reply.
- **Production consumer replay**: `tests/lib/render/optics/i1-production-consumers.test.ts`
  drives the production client, coordinator and scene/diffuse/trace/query hosts
  over the real scene host in-process: one acknowledged snapshot staged in
  bounded batches, abandonment of a held install, latest-only coalescing,
  crash fallback, slot retention until the terminal cancelled reply, a thrown
  Cancel dispatch terminating the realm before the slot frees, crash while a
  cancellation is pending releasing the slot before a replacement worker
  completes, and normal/adversarial gestures. It logs the gesture metrics
  (`I1_PRODUCTION_GESTURE_REPLAY`) for the qualification record;
  `tests/lib/render/optics/i1-scene-host.test.ts` drives the scene host
  directly for bounded staging, manifest-version refusal, install abandonment
  between batches, payload decoding and the terminal reply after settlement.
- **Idle / bounds**: settled production capture issues no further work over a
  400 ms quiet window; target/byte ledgers return to zero after disposal; one
  GPU submission group and one worker slot are enforced.

The production capture runs use a resolved yield seam (`yieldUnit`) so the
recorded handover times measure compute rather than idle-callback scheduling
latency. The default idle yield remains the production behavior and is covered
by the unit/Stage journeys. Wall times in these runs are load-sensitive; raw
JSON is the authoritative record.

## Latest measured evidence

Evidence files in `evidence/` were produced with real WebGPU (Metal Chromium,
`--enable-unsafe-webgpu --enable-features=Metal --use-angle=metal`) and fresh
production LF3 Stage / LF5 Preview journeys on the final review tree. Only the
reference Apple M2 was available.

- `webgpu.json` / `webgpu-cold-sliced.json`: 524,160 texels compared, sliced vs
  monolithic max abs 0; cold/warm parity 0. 42 linear-RGB samples worst relative
  error 0.078707 on both paths. Direct filter total 48.8 ms cold / 14.8 ms warm
  monolithic vs 18.5 ms cold (after monolithic) / 11.5 ms warm sliced; sliced
  first in a fresh browser 44.0 ms cold / 25.0 ms warm. Sliced uses 7 slices,
  per-slice CPU max 5.0 ms after monolithic (11.0 ms first fresh-browser slice)
  and 1.3 ms warm; zero monolithic fallback. Production capture handover is
  51.7 ms cold / 35.8 ms warm (51.9 / 35.9 ms to GPU done), with 13 cold GPU
  completions (32.2 ms completion wait) and 26 warm (61.7 ms wait); all
  confirmed retirements with zero unconfirmed/lost classifications. Target/byte
  ledgers return to zero and the idle window is quiet.
- **Bounded worker browser proof** in `webgpu.json`: acknowledgement
  `{ok:true, realm:1, deviceGeneration:1}`, page bytes `1..8`, live leases 2
  after product and 0 after last-consumer release, delayed cancelled request
  emits 0 pages and rejects `cancelled`; statistics `cancelled:1`,
  `releasedLeases:2`, `retiredHandles:2`, `liveHandles:0`; zero browser errors.
- **Scene cancellation browser proof** in `webgpu.json`: baseline early
  dispatch records `maxActive: 2`, replacement start before cancelled-job
  settlement and replacement posted before `cancel-ack`; production client and
  coordinator record `maxActive: 1`, `cancelledBeforeSettled: true`,
  `settledBeforeCancelAck: true`, `replacementAfterCancelAck: true`,
  `replacementPostedAfterCancelAckReceived: true`, `cancelPostedBeforeReplacement: true`,
  `peakActiveWorkers: 1`, `activeWorkers: 0`, with cancelled query `uncertain`
  and replacement query `clear`.
- **Production consumer replay** (`I1_PRODUCTION_GESTURE_REPLAY`): normal
  gesture preview in one pass and final pass; rapid reversals cancel two
  submitted jobs; 11 worker work units, 2 wasted units, 749,120 worker bytes
  with 245,760 wasted bytes; bounded uploads 2 batches / 3,648 bytes / peak
  1,824 bytes; hidden recovery resumes once with zero active work; slow final
  gesture records one idle recovery, 9 retired tokens, 5 prevented stale
  installs, peak active worker 1 and settled idle; Escape cancels preview-purpose
  work while keeping the accepted install. Full metrics are printed by the
  test.
- `evidence/stage/`: fresh LF3 production Stage on WebGPU and WebGL2. WebGPU:
  27 local captures, all 27 sliced (0 fallback), 167 faces, 189 slices, peak 11,664,384
  bytes over 3 targets, zero targets/bytes after teardown and renderer
  replacement, 357 GPU completions (1,018.6 ms wait), 357 confirmed retirements,
  zero unconfirmed/lost, peak active GPU group 1, phases local/fallback,
  renderer changed. WebGL2: 27 captures, 168 faces, 27 one-step monolithic
  compatibility filters (0 sliced, 0 fallback), same peak ledger, zero after
  teardown and renderer replacement, 195 GPU completions (42.3 ms wait), 195
  confirmed retirements, zero unconfirmed/lost, phases local/fallback. Both
  keep parallax 0.364417 and shadow 0.00266.
- `evidence/preview/`: fresh LF5 detached Preview on WebGPU and WebGL2, zero
  failures and zero browser/GPU errors, existing accuracy thresholds unchanged,
  default 120 s settle timeout. Preview markers record skylight coarse/settled
  at 13.14 / 17.18 s (WebGPU) and 14.49 / 21.01 s (WebGL2); bounce `settledMs`
  records sealed/cutout/open/relit/resealed at 0.62 / 5.02 / 4.21 / 2.71 /
  3.95 s (WebGPU) and 0.38 / 5.28 / 5.35 / 2.60 / 5.32 s (WebGL2); fenced
  draw cost medians are 5.4 / 0.9 ms.

Raw output is written to `<evidence-directory>/webgpu.json`; the runner also
launches a second fresh browser to run `?mode=cold-sliced` and writes the
unbiased cold sliced timing to `<evidence-directory>/webgpu-cold-sliced.json`
and under `isolatedColdSliced` in the main report. Stage and detached Preview
journeys are recorded separately by the existing LF3 and LF5 qualification
runners (see `../lf3-qualification` and `../lf5-qualification`).
