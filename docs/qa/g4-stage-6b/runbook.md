# G4 Stage 6b · M2 qualification runbook

This runbook runs the Stage 6b WS0 qualification runner on the floor tier: a base Apple M2
MacBook (`Mac14,2`, `Mac14,7` or `Mac14,15`), chip exactly `Apple M2`, with exactly
`17179869184` bytes (16 GiB) of unified memory. It does not add a CI lane. Run it by hand on
the machine before a workstream claims a device result.

## What it measures

The runner boots the real production canvases on observed WebGPU in headless Chromium:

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
- mounted draw-path epoch fault injection as a negative control for the shared G3 epoch probe:
  inject a stale bound epoch into the next real overlay draw while both full-scene overlays are
  visible, check the probe catches exactly one affected draw and hides fail-closed, then restore
  the probe wrong-epoch record;
- behind-camera projection probes and per-surface warning phase diagnostics (the retained WebGL
  copy-call counter is expected to be 0 on WebGPU).

## Floor-tier preconditions

- macOS on a base Apple M2 MacBook: `hw.model` is `Mac14,2`, `Mac14,7` or `Mac14,15`.
- Chip string `machdep.cpu.brand_string` is exactly `Apple M2` (not M2 Pro, Max or Ultra).
- Physical memory `sysctl -n hw.memsize` is exactly `17179869184` bytes (16 GiB).
- Node.js on `PATH` (this run used Node v26.7.0).
- Repository dependencies installed (`npm ci` at the repo root) and the Playwright
  Chromium build that the project pins.
- A clean tracked source tree before the run. The runner records git start/end provenance and
  gates on `trackedSourceDirty: false`; only evidence outputs may become dirty during the run.
  Commit source changes before collecting certification evidence.
- A quiet machine: close other GPU-heavy apps. Do not run other WebGPU workloads while
  settling; baseline timings are diagnostic, not paired WS5/WS7 responsiveness claims.

`run-m2.sh` refuses any host that is not on this exact floor tier, including M2 Pro/Max models
and 24/32/64 GiB hosts. The manual `mounted.mjs` runner also refuses non-floor hosts unless
`G4_6B_ALLOW_ABOVE_FLOOR=1` is set. That override is for a diagnostic run only: its report is
tagged `above-floor-or-unsupported` and cannot pass the floor hardware-tier gate.

## Focused runs

To run one witness or a workstream lane, or to reuse unchanged evidence, see
[qualification execution](../qei/README.md). The one-command run below is the full journey.

## One-command run

From the repo root:

```sh
docs/qa/g4-stage-6b/run-m2.sh
```

The script checks and classifies the exact floor tier, writes
`docs/qa/g4-stage-6b/evidence/run-environment.txt` (host model, chip, memory,
`hardware_tier`, `floor_memory_requirement_bytes`, git commit/branch, `worktree_dirty` and
`tracked_source_dirty`), then runs the runner for `webgpu` only. A non-`webgpu` argument is
refused with reason `webgpu-required` and exit status 2; WebGL2 qualification is no longer
launched. It takes about 10–30 minutes while G4 is withheld: the first D1/G3 settle is the
long wait on the M2, and each accepted-source change settles again. With WS1 G4 composition
published, the clean floor run took about 2 h 05 min using the default 20-minute settle
timeout (see [`ws1-evidence.md`](ws1-evidence.md)).

To write to a scratch directory instead (for a trial run):

```sh
docs/qa/g4-stage-6b/run-m2.sh /tmp/g4-6b-run
```

## Manual runner invocation

```sh
# WebGPU only, into the evidence directory
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs docs/qa/g4-stage-6b/evidence webgpu

# one surface sequence, with explicit timeouts (milliseconds)
G4_6B_SETTLE_MS=1200000 G4_6B_BURST_FRAMES=90 \
  node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs /tmp/g4-6b-webgpu webgpu
```

Any non-`webgpu` argument exits with status 2 and reason `webgpu-required`.

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `G4_6B_SETTLE_MS` | `1200000` | Upper bound for each D1/G3 settle wait and epoch recovery |
| `G4_6B_BURST_SETTLE_MS` | `G4_6B_SETTLE_MS` (default `1200000`) | Upper bound for the settle wait after the interaction burst |
| `G4_6B_BURST_FRAMES` | `90` | Frames in each interaction burst (telemetry off and on) |
| `G4_6B_ALLOW_ABOVE_FLOOR` | unset | Manual `mounted.mjs` runs only. Set to `1` only for a diagnostic run on a host that is not the exact floor tier; the report is tagged `above-floor-or-unsupported`, floor-tier gates still fail and the run is not floor evidence. `run-m2.sh` always refuses above-floor hosts. |

WebGPU is required. The runner launches Chromium with
`--enable-unsafe-webgpu --enable-features=Metal --use-angle=metal` and gates that the reported
and observed backend is WebGPU on both surfaces. It rejects non-`webgpu` arguments with
`webgpu-required`; there is no WebGL2 forcing path.

## Evidence produced

`mounted.json` holds the full structured report, with all gates and failures, exact hardware
classification (`contract.hardware`), git start/end provenance (`contract.provenance.git`),
backend rows with `unresolved`/`withheldRatio`, owned-pixel p95/`previewGain`, camera
projection probes, `mountedEpochFault`, `warningDiagnostics` and the retained
`webglCopyDiagnostics` counter (0 on WebGPU). Since
WS4a each backend row also has `lifecycleObservations` (G3 owned/unresolved/withheldRatio,
epoch, finality, labels and caustic controller state at `initial`, `noDielectric`, `skyEdit`,
`interactionHidden`, `interactionSettled`) and `interaction.causticLifecycle` (burst deltas for
caustic starts, reused outcomes, publications, withdrawals and receiver geometry cache). Each
backend also writes:

- `{backend}-contact-sheet.png` · selected live readbacks (graded, linear preview, G3 radiance
  and G4 channels where present) with captions;
- `{backend}-{full,noDielectric,skyEdit}-{stage,preview}-graded.png` · live graded canvas;
- `{backend}-{label}-{surface}-linear-preview.png` · p95-normalized linear float capture;
- `{backend}-{label}-{surface}-g3-radiance.png` and, when a G4 pass exists,
  `-g3-{retainedQ,explicitU,combined}.png`;
- `{backend}-telemetry-baseline-{stage,preview}.json` · full baseline event window (mount
  through sky edit);
- `{backend}-telemetry-{stage,preview}.json` · post-burst telemetry window (burst B).

`docs/qa/g4-stage-6b/evidence/` keeps the committed WS0 baseline evidence bundle from the
recorded M2 run. It includes the full JSON reports, telemetry logs and selected images; larger
scratch-run images can be left in the run directory. `docs/qa/g4-stage-6b/evidence/ws4a/` keeps
the WS4a M2 bundle (same layout), plus `ws4a-qualification.json`, `baseline-comparison.json`,
the raw probe runs and `mounted-lifecycle-summary.json`. `docs/qa/g4-stage-6b/evidence/ws1/`
keeps the clean WS1 WebGPU run (`mounted.json`, contact sheet, per-scene collect JSON, graded,
linear, G3 and G4 channel PNGs, telemetry JSON) plus the focused W5a/W5b/W6a logs and
historical branch diagnostics; read [`ws1-evidence.md`](ws1-evidence.md) for the gate result
(222/249 pass, 27 fail) and remaining limits.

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
- `backends[backend].lifecycleObservations.*.g3` records Stage and Preview owned/unresolved
  counts, `withheldRatio` (derived as unresolved / (owned + unresolved)), epoch currency,
  finality, shown state and explicit labels at each lifecycle point. `.caustic` records the
  Stage/Preview controller starts, publications, withheld outcomes, `reused`/`outcomeReused`,
  retained outcome/product, route and dependency proof. WS4a gates require available finite
  observations in the current epoch with labels, a final current post-burst observation, one
  new dependency-keyed G4 update per accepted source change, and 0 G4 starts across the
  interaction burst. These observations are evidence for WS1/WS7; they do not remove G3
  withholding.
- `backends[backend].initialSettle` and each `*Journey` record timing, overlay hide
  evidence, epoch-key changes and wrong-epoch presentation deltas.
- `backends[backend].mountedEpochFault` is the negative control. On both Stage and Preview it
  must arm on the visible overlay, reach exactly one real overlay draw (`presentedFrames`
  delta 1), record exactly one wrong-epoch presentation (`wrongEpochDelta: 1`) with the
  injected stale epoch against the current epoch, and leave the overlay hidden fail-closed.
  The DEV probe record is then restored (`clear.cleared: true`, wrong-epoch count back to its
  pre-injection value) so later production-path gates stay at zero.
- `backends[backend].cameraProjection` records the behind-camera and front-camera probes:
  behind must be `inFront: false, inside: false`, front must be `inFront: true, inside: true`.
- `g3Readback` fields `unresolved` and `withheldRatio` report withheld primary pixels honestly;
  `radianceStats.p95Luminance` and `previewGain` use owned pixels only.
- `warningDiagnostics.byPhase` attributes console warnings to phases; `webglCopyDiagnostics`
  is retained and reports 0 copy calls on WebGPU.

## Reproducing the automated checks

```sh
npm run check
npm run check:docs
npx vitest run --mode arch apps/editor/tests/arch
cd apps/editor && npx vitest run tests/e2e/g4-stage-6b/exhibition.test.ts
cd apps/editor && npx vitest run --mode fast \
  tests/lib/render/g4/stage-6b-ws1.test.ts \
  tests/lib/render/g4/stage-6b-ws1-w6a.test.ts
```

## WS4a lifecycle and reuse checks

The WS4a evidence bundle is a historical dual-backend run; the WebGL2 arm is superseded and new
runs use WebGPU only. For a fresh reproduction, write to a scratch directory rather than
overwriting historical evidence. Run the production worker-path qualification and the WS0 runner
from clean tracked source:

```sh
npx vite-node --config apps/editor/vitest.config.ts \
  apps/editor/tests/e2e/g4-stage-6b/ws4a-run.ts docs/qa/g4-stage-6b/evidence/ws4a
npx vite-node --config apps/editor/vitest.config.ts \
  apps/editor/tests/e2e/g4-stage-6b/ws4a-baseline-probe.ts /tmp/ws4a-candidate-probe.json candidate
docs/qa/g4-stage-6b/run-m2.sh /tmp/g4-6b-ws4a-webgpu
npx vitest run --mode fast \
  apps/editor/tests/lib/render/g4/stage-6b-ws4a-dependencies.test.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws4a-lifecycle.test.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws3-production.test.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws3-resident-generation.test.ts
```

The pinned baseline probe also runs from a baseline `0d4d41312` worktree with the same probe
file; keep runs alternating and record the medians in `baseline-comparison.json`. The
qualification includes the explicit studio/no-D1 route, a real fog-only studio edit through the
shared resolver (the shared key includes `fog=...`), studio transport rejection/crash holding
fail-closed until a key change or capture re-acceptance, and repeated-frame/accepted-state
restore/scrub journeys. The UI Save, Escape, Undo and Redo actions are not mounted in this
harness; those journeys model the controller states through repeated frames, capture loss and
re-accept, and source edits. The combined run covers WS3's merged resident generations as well
as WS4a (PR #629 is reconciled on top of WS3 merge `455bdc395`). See
[`ws4a-evidence.md`](ws4a-evidence.md) for the dependency model, measured results, WS3
integration record and limitations.

## WS4b relightable retention checks

The WS4b evidence record is produced by the production worker-path qualification runner (no
browser launch, about 28 s including eight cold reference traces). Write to a scratch directory to keep the committed record:

```sh
npx vite-node --config apps/editor/vitest.config.ts \
  apps/editor/tests/e2e/g4-stage-6b/ws4b-run.ts docs/qa/g4-stage-6b/evidence/ws4b
npx vitest run --mode fast \
  apps/editor/tests/lib/render/g4/stage-6b-ws4b-relightable.test.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws4b-production.test.ts
```

The runner covers exact frozen-field arithmetic verification and a two-sided 95% Welch
Student-t statistical compatibility check (not a proven equivalence bound) against eight
independent cold full traces, source-count and top-K retention value curves, the capacity
ladder with simulated pressure and production refusal/recovery, a WS5 progressive stage
journey, a D1-coupled journey, paired worker full-recompute vs gain-relight latency, and
chromaticity/source-set/shading replay fallbacks. It writes `ws4b-qualification.json` with
production report rows, byte accounting, phase timings and worker statistics. Booted-canvas
WebGPU presentation, WS6 spatial accuracy and physical M2 footprint remain unexecuted
obligations. See [`ws4b-evidence.md`](ws4b-evidence.md).

## Known baseline conditions (WS0)

**Historical evidence note.** The WS0 and WS4a dual-backend figures in this section are retained
as measured historical evidence. The WebGL2 arm is superseded; new runs use WebGPU only.

WS4a fixes the `endedFor` post-burst defect: on the WS4a M2 evidence bundle
(`evidence/ws4a/mounted.json`) 340/340 gates pass, the post-burst final pass and overlay
presentation arrive on both backends, and G4 starts stay 0 across the interaction burst.

**Current WS1 status (2026-12-21).** WS1 publishes the full G4 product and admitted dielectric
casters on WebGPU, so the WS0 dielectric/noDielectric withholding conditions below no longer
describe the current product. The clean WS1 mounted run at `03fb21623` passes 222/249 gates
and fails 27; the strict full-scene G4 product, receiver resolution, presentation/lifecycle,
post-burst and telemetry gates remain open. Read [`ws1-evidence.md`](ws1-evidence.md) before
using the WS0 conditions below. In particular, WS1 now reports 143,988 owned / 0 unresolved
G3 pixels under G4 composition, but the G4 product is unqualified and refuses 143,244 pixels;
no qualified visual acceptance is claimed until WS8/WS6-correct/WS7 close their gates.

These are observed production behaviours that WS0 records rather than fixes:

- Dielectric optical solids withhold all G4 publication for the scene with
  `ordinary-partition-unqualified`.
- Metal-only casters reach forward transport with 2 casters, 4 sources and 0 roots, then are
  refused there with `forward-commit-refused`. The refusal detail is `invalid-root-history: Root
  at index N failed closure validation.` (recorded index 94 WebGPU / 125 WebGL2 in the final
  run), a root-history closure refusal in `measure-stage.ts`, not `non-passive-transport`.
  `source-withheld:duplicate-source-id` is also recorded because unnamed Sun and Moon lights
  share the key `DirectionalLight` in `diffuse/binding.ts`. No G4 pass is published at
  baseline and the G4 ON/OFF gate cannot schedule a different pass.
- The physical World does not acquire `illuminationDemand`, so D1 illumination is read
  through the probe/capture path and is not a display contribution on this World.
- A scripted camera burst that returns to the exact base pose leaves the Stage G3 overlay
  hidden and does not schedule a replacement pass at baseline. The pre-existing production
  cause is `endedFor` in `transport/stage.ts`: hiding during motion does not clear it, so
  returning to the exact base inputs matches `endedFor` forever.
- Full-scene G3 withholds 85.8% (WebGPU) / 86.0% (WebGL2) of primary specular/dielectric pixels
  (`unresolved`), producing coarse speckle in the graded glass orb. This is a downstream
  WS1/WS4 withholding investigation and WS7 graded-frame visual-convergence gate; WS0 adds no
  denoiser. The G3 radiance diagnostic uses owned-pixel p95 so it no longer clips all owned
  pixels by construction.
- WebGL2 `GL_INVALID_OPERATION: glCopyTexSubImage2D: Invalid copy texture format combination`
  warnings (514 in `initial-settle`; 2 additional fallback warnings at `load`) come from Three
  transmission viewport copying (`ViewportTextureNode.updateBefore` →
  `WebGPURenderer.copyFramebufferToTexture` → WebGL `copyFramebufferToTexture`), not the
  `CanvasCapture` linear FloatType target. WebGPU emits two zero-index-count draw warnings at
  `load`. Handed to WS6/WS7.

Each condition is recorded in `mounted.json`, `README.md` and the programme register.
