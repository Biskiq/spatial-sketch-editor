# I1 bounded-computation qualification

This harness exercises the production optical coordinator and the production
local-reflection capture/filter code on the WebGPU backend. It runs real r187
PMREM filtering and GPU readbacks; it does not mock either the filter or the
coordinator.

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
  per-slice CPU time, and production capture handover/GPU-done time.
- **Independent numerical checks**: linear RGB samples vs CPU angular
  integration at single-HDR-texel, seam, and rough-highlight directions; red
  lobe peak, FWHM and scan energy; seam continuity; integrated energy per mip.
- **Lifecycle witnesses**: repaint between capture faces 2/3, Undo before the
  final filter slice, stale verification after the final mip, device-generation
  loss mid-filter, rapid Undo/Redo reversal with only the final accepted product
  installing, and a second producer holding the Canvas GPU group while the
  production capture waits. Each witness records ledger drain and coordinator
  token closure.
- **Idle / bounds**: settled production capture issues no further work over a
  400 ms quiet window; target/byte ledgers return to zero after disposal.

The test uses a resolved yield seam (`yieldUnit`) for the production capture
runs so the recorded handover times measure compute rather than idle-callback
scheduling latency. The default idle yield remains the production behavior and
is covered by the unit/Stage journeys.

## Latest measured evidence

Evidence files in `evidence/` were produced on 2026-12-15 with real WebGPU
(Metal Chromium, `--enable-unsafe-webgpu --enable-features=Metal
--use-angle=metal`) and the production LF3 Stage / LF5 Preview journeys:

- `webgpu.json` / `webgpu-cold-sliced.json`: 524,160 texels compared, sliced vs
  monolithic max abs 0; cold and warm parity 0. Direct filter total 40.8 ms
  cold / 16.2 ms warm monolithic vs 15.1 ms cold (after monolithic) / 12.4 ms
  warm sliced; sliced first in a fresh browser 32.9 ms cold / 12.2 ms warm.
  Production capture handover 7.4 ms cold / 2.2 ms warm (resolved yield seam),
  7 slices, zero monolithic fallback; 42 numerical samples worst relative error
  0.078707 for both paths.
- `evidence/stage/`: LF3 production Stage on WebGPU and WebGL2, with all 27
  WebGPU local captures using sliced filtering (0 fallback), peak 11.66 MB
  local ledger and zero targets after teardown/reset.
- `evidence/preview/`: LF5 detached Preview on WebGPU and WebGL2, zero failures;
  bounded worker scheduling preserved the existing Stage/Preview accuracy
  thresholds.

Raw output is written to `<evidence-directory>/webgpu.json`; the runner also
launches a second fresh browser to run `?mode=cold-sliced` and writes the
unbiased cold sliced timing to `<evidence-directory>/webgpu-cold-sliced.json`
and under `isolatedColdSliced` in the main report. Stage and detached Preview
journeys are recorded separately by the existing LF3 and LF5 qualification
runners (see `../lf3-qualification` and `../lf5-qualification`).
