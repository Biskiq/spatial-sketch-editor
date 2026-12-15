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
  gate and the next production capture completes. Each witness records ledger
  drain and coordinator token closure.
- **Bounded worker boundary**: a real browser module Worker executes
  `bounded-worker-host.ts` through the four-family client. The probe checks
  acknowledgement-gated snapshot installation with realm/device-generation
  identity, header/page delivery with transferred bytes, consumer-owned lease
  release, cancellation before publication, and stale-realm isolation.
- **Legacy worker cancellation witness**: a real browser module Worker
  (`legacy-cancel.worker.ts`) wraps the production scene handler to observe
  actual concurrent jobs and the settlement/ack ordering. The early-dispatch
  baseline records cancelled and replacement jobs overlapping (`maxActive: 2`);
  the production client/coordinator records `maxActive: 1`, `cancel-ack` only
  after the cancelled job settles, and replacement posting/execution only
  after that acknowledgement.
- **Production consumer replay**: `tests/lib/render/optics/i1-production-consumers.test.ts`
  drives the production client, coordinator and scene/diffuse/trace/query hosts
  through bounded upload batches, staged-upload cancellation, latest-only
  coalescing, crash fallback, slot retention until `cancel-ack`, crash while a
  cancellation is pending releasing the slot before a replacement worker
  completes, and normal/adversarial gestures. It logs the
  gesture metrics (`I1_PRODUCTION_GESTURE_REPLAY`) for the qualification
  record; `tests/lib/render/optics/i1-scene-handler.test.ts` runs the same
  production scene-worker handler directly for staged-upload retention on
  unrelated cancellations, discard on a matching upload cancellation and
  delayed `cancel-ack` until async settlement.
- **Idle / bounds**: settled production capture issues no further work over a
  400 ms quiet window; target/byte ledgers return to zero after disposal; one
  GPU submission group and one worker slot are enforced.

The production capture runs use a resolved yield seam (`yieldUnit`) so the
recorded handover times measure compute rather than idle-callback scheduling
latency. The default idle yield remains the production behavior and is covered
by the unit/Stage journeys. Wall times in these runs are load-sensitive; raw
JSON is the authoritative record.

## Latest measured evidence

Evidence files in `evidence/` were produced on 2026-12-15 with real WebGPU
(Metal Chromium, `--enable-unsafe-webgpu --enable-features=Metal
--use-angle=metal`) and fresh production LF3 Stage / LF5 Preview journeys on
the final closeout tree. Only the reference Apple M2 was available.

- `webgpu.json` / `webgpu-cold-sliced.json`: 524,160 texels compared, sliced vs
  monolithic max abs 0; cold/warm parity 0. 42 linear-RGB samples worst relative
  error 0.078707 on both paths. Direct filter total 45.4 ms cold / 14.7 ms warm
  monolithic vs 19.5 ms cold (after monolithic) / 14.3 ms warm sliced; sliced
  first in a fresh browser 56.9 ms cold / 18.6 ms warm. Sliced uses 7 slices,
  per-slice CPU max 4.7 ms after monolithic (12.7 ms first fresh-browser slice)
  and 1.4 ms warm; zero monolithic fallback. Production capture handover is
  54.1 ms cold / 36.1 ms warm (54.1 / 36.2 ms to GPU done), with 13 cold GPU
  completions (36.2 ms completion wait) and 26 warm (66.4 ms wait); all
  confirmed retirements with zero unconfirmed/lost classifications. Target/byte
  ledgers return to zero and the idle window is quiet.
- **Bounded worker browser proof** in `webgpu.json`: acknowledgement
  `{ok:true, realm:1, deviceGeneration:1}`, page bytes `1..8`, live leases 2
  after product and 0 after last-consumer release, delayed cancelled request
  emits 0 pages and rejects `cancelled`; statistics `cancelled:1`,
  `releasedLeases:2`, `retiredHandles:2`, `liveHandles:0`; zero browser errors.
- **Legacy cancellation browser proof** in `webgpu.json`: baseline early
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
  replacement, 356 GPU completions (974.6 ms wait), 356 confirmed retirements,
  zero unconfirmed/lost, peak active GPU group 1, phases local/fallback,
  renderer changed. WebGL2: 27 captures, 168 faces, 27 one-step monolithic
  compatibility filters (0 sliced, 0 fallback), same peak ledger, zero after
  teardown and renderer replacement, 195 GPU completions (17.8 ms wait), 195
  confirmed retirements, zero unconfirmed/lost, phases local/fallback. Both
  keep parallax 0.364417 and shadow 0.00266.
- `evidence/preview/`: fresh LF5 detached Preview on WebGPU and WebGL2, zero
  failures and zero browser/GPU errors, existing accuracy thresholds unchanged,
  default 120 s settle timeout. Preview markers record skylight coarse/settled
  at 6.04 / 7.85 s (WebGPU) and 6.63 / 13.15 s (WebGL2); bounce `settledMs`
  records sealed/cutout/open/relit/resealed at 33.58 / 7.38 / 7.74 / 6.20 /
  8.02 s (WebGPU) and 43.53 / 28.96 / 15.82 / 8.93 / 11.50 s (WebGL2); fenced
  draw cost medians are 5.1 / 0.7 ms.

Raw output is written to `<evidence-directory>/webgpu.json`; the runner also
launches a second fresh browser to run `?mode=cold-sliced` and writes the
unbiased cold sliced timing to `<evidence-directory>/webgpu-cold-sliced.json`
and under `isolatedColdSliced` in the main report. Stage and detached Preview
journeys are recorded separately by the existing LF3 and LF5 qualification
runners (see `../lf3-qualification` and `../lf5-qualification`).
