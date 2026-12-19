# G4 Stage 6b · M2 qualification runbook

This runbook runs the Stage 6b WS0 qualification runner on the floor tier: an Apple M2
MacBook with 16 GB of unified memory. It does not add a CI lane. Run it by hand on the
machine before a workstream claims a device result.

## What it measures

The runner boots the real production canvases on both backends in headless Chromium:

- `StageCanvas.svelte`, driven by its production `ViewportEvaluation` path
  (`inspectionPoseFromView` → `createViewportCameraState` → `evaluateViewport`), with
  `snapshotBounds/contentBounds` from `geometry.bounds` and the physical ground datum.
- `VisitorPreviewSurface.svelte` on the no-Experience path (`program: null`,
  `mode: "preview"`, `startMode: "free"`, `active: true`), with no camera director.

It mounts the ordinary F2 exhibition World (`exhibition.ts`) with three closed rooms,
doors and windows, thin-pane glazing, reflective metal exhibits, refractive
`optical-solid/v1` exhibits and warm fixtures. It then records:

- backend, adapter/device, renderer class, host generation and canvas size for each surface;
- elapsed presentation counts and G3 presentation/epoch statistics;
- per-term linear readback of the accepted D1 field at receiver points (sky, direct,
  first diffuse, higher diffuse) on CPU and optional diagnostic fields from the production
  readback;
- a raw linear float capture of the canvas plus receiver-point samples through the
  production `CanvasCapture` component;
- matched G3 final-pass readback (`state` / radiance labels, ownership, additive ledger when
  G4 is present) on both surfaces;
- capacity ledger, optical coordinator and caustic controller telemetry event logs;
- matched controls: full dielectric exhibition, `noDielectric` metal-only control and an
  accepted-sky edit (`localHour: 9.6`), each as an accepted-source replacement with a new
  epoch, plus a scripted 90-frame interaction burst with telemetry off and on;
- a synthetic wrong-epoch probe as a negative control for the shared G3 epoch probe.

## Floor-tier preconditions

- macOS on an Apple M2 MacBook (`hw.model` in the Mac14 M2 family).
- ≥ 16 GiB physical memory (`sysctl -n hw.memsize` ≥ `17179869184`).
- Node.js on `PATH` (this run used Node v26.7.0).
- Repository dependencies installed (`npm ci` at the repo root) and the Playwright
  Chromium build that the project pins.
- A quiet machine: close other GPU-heavy apps. Do not run other WebGPU/WebGL workloads
  while settling.

The script refuses a host below this floor instead of extrapolating its numbers.

## One-command run

From the repo root:

```sh
docs/qa/g4-stage-6b/run-m2.sh
```

The script checks the floor tier, writes `docs/qa/g4-stage-6b/evidence/run-environment.txt`,
then runs the runner for `webgpu` and `webgl2`. It takes 10–30 minutes: the first D1/G3
settle is the long wait on the M2, and each accepted-source change settles again.

To write to a scratch directory instead (for a trial run):

```sh
docs/qa/g4-stage-6b/run-m2.sh /tmp/g4-6b-run
```

## Manual runner invocation

```sh
# both backends, into the evidence directory
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs docs/qa/g4-stage-6b/evidence webgpu webgl2

# one backend, one surface sequence, with explicit timeouts (milliseconds)
G4_6B_SETTLE_MS=600000 G4_6B_BURST_FRAMES=90 \
  node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs /tmp/g4-6b-webgpu webgpu
```

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `G4_6B_SETTLE_MS` | `600000` | Upper bound for each D1/G3 settle wait and epoch recovery |
| `G4_6B_BURST_SETTLE_MS` | `min(G4_6B_SETTLE_MS, 120000)` | Upper bound for the settle wait after the interaction burst |
| `G4_6B_BURST_FRAMES` | `90` | Frames in each interaction burst (telemetry off and on) |

The backend forcing is explicit: for `webgl2`, the runner removes `navigator.gpu` before
the page loads, so the production renderer-factory path falls back to WebGL2. For `webgpu`
it launches Chromium with `--enable-unsafe-webgpu --enable-features=Metal --use-angle=metal`.
The page checks and records that forcing actually took effect.

## Evidence produced

`mounted.json` holds the full structured report, with all gates and failures. Each backend
also writes:

- `{backend}-contact-sheet.png` · selected live readbacks (graded, linear preview, G3 radiance
  and G4 channels where present) with captions;
- `{backend}-{full,noDielectric,skyEdit}-{stage,preview}-graded.png` · live graded canvas;
- `{backend}-{label}-{surface}-linear-preview.png` · p95-normalized linear float capture;
- `{backend}-{label}-{surface}-g3-radiance.png` and, when a G4 pass exists,
  `-g3-{retainedQ,explicitU,combined}.png`;
- `{backend}-telemetry-baseline-{stage,preview}.json` · full baseline event window (mount
  through sky edit);
- `{backend}-telemetry-{stage,preview}.json` · post-burst telemetry window (burst B).

`docs/qa/g4-stage-6b/evidence/` keeps the committed evidence bundle from the recorded M2
run. It includes the full JSON reports, telemetry logs and selected images; larger
scratch-run images can be left in the run directory.

## Reading the result

- `report.gates` lists every check with `ok`. `report.failures` lists the failed gates.
  A non-zero exit code means at least one gate failed; on the WS0 baseline that includes
  recorded production deficiencies, not only harness problems. Do not drop or relax a
  gate to make a run green.
- `backends[backend].baselineCaustic` records the caustic controller outcome for the full
  scene and the `noDielectric` control, including refusal labels.
- `backends[backend].interaction` records the burst frame intervals with telemetry off and
  on, presented frames, and whether a new final pass and overlay presentation arrived
  after the burst returned to the base pose.
- `backends[backend].initialSettle` and each `*Journey` record timing, overlay hide
  evidence, epoch-key changes and wrong-epoch presentation deltas.
- The synthetic epoch probe result is a negative control: the shared probe must accept
  matching frames, detect one stale presented frame, accept the recovered frame, ignore an
  unpresented stale frame and report `wrongEpochFrames: 1`, `frames: 4`,
  `presentedFrames: 3`.

## Reproducing the automated checks

```sh
npm run check
npm run check:docs
npx vitest run --mode arch apps/editor/tests/arch
cd apps/editor && npx vitest run tests/e2e/g4-stage-6b/exhibition.test.ts
```

## Known baseline conditions (WS0)

These are observed production behaviours that WS0 records rather than fixes:

- Dielectric optical solids withhold all G4 publication for the scene with
  `ordinary-partition-unqualified`.
- Metal-only casters reach forward transport and are refused there with
  `forward-commit-refused` (the scene reports `non-passive-transport`), so no G4 pass is
  published at baseline and the G4 ON/OFF gate cannot schedule a different pass.
- The physical World does not acquire `illuminationDemand`, so D1 illumination is read
  through the probe/capture path and is not a display contribution on this World.
- A scripted camera burst that returns to the exact base pose leaves the Stage G3 overlay
  hidden and does not schedule a replacement pass at baseline.

Each condition is recorded in `mounted.json`, `README.md` and the programme register.
