# G4 Stage 6b · WS0 production qualification foundation

**Status: WS0 implemented on branch `feat/g4-stage-6b-ws0-qualification`. The M2 baseline
evidence bundle is recorded below. The baseline run keeps recorded production deficiencies as
failed gates. WS1–WS8 and final Stage 6b closure are not part of WS0.**

WS0 builds the production qualification route that later Stage 6b workstreams use. It mounts the
real Stage and detached Preview canvases on an ordinary F2 exhibition World, on WebGPU and forced
WebGL2. It adds DEV-only observation hooks, telemetry, linear readback, epoch checks, matched
controls, an executable M2 runbook and this evidence record. It adds no parallel renderer, no
test-only lighting path, no new mandatory CI lane and no fixed replacement memory ceiling. The
16 GB M2 floor and the approved responsiveness targets are unchanged.

## Delivered infrastructure

### Production instrumentation (DEV-only)

The production sources keep their behaviour. New observation seams are behind
`import.meta.env.DEV`; the one refusal detail change only adds diagnostic labels.

| Area | Files | What it provides |
| --- | --- | --- |
| Presentation epoch | `qualification/presentation-epoch.ts`, `optics/types.ts`, `transport/stage.ts` | One shared `createPresentationEpochProbe` and `epochKey`. G3 records presented frames, wrong-epoch presentations, shown epoch, last pass and fail-closed hide during an epoch change. |
| Optical event streams | `optics/capacity.ts`, `optics/coordinator.ts`, `g4/caustic-controller.ts` | `observe(callback)` on the live capacity ledger, coordinator and caustic controller. Events keep owner/request/used bytes, producer, purpose, work kind, epoch, start/withheld/published outcomes and refusal reasons. |
| G3 and G4 pass capture | `transport/world-g3.svelte.ts`, `transport/stage.ts`, `g4/caustic-producer.ts` | `onPassObserved` keeps the last G3 pass and its camera matrices. G3 stats expose the epoch probe. Forward caustic refusals add execution labels and the refusal reason as `detail`. |
| Renderer surface read | `renderer-context.ts`, `CanvasHost.svelte`, `CanvasQualification.svelte` | Presented-frame counter. DEV registries `__biskiqCanvasHosts` and `__biskiqCanvasQualification[surface].read()` report backend identity, observed backend, host phase and generation, canvas size, device indicators, WebGL/WebGPU limits, renderer memory, optical capacity and coordinator stats. |
| Capture and view control | `CanvasCapture.svelte` | DEV globals `__biskiqCanvasCapture`, `__biskiqCanvasView`, `__biskiqCanvasProject`. Graded capture, linear float capture with receiver-point samples, camera read/write, and evaluated projection read/write/copy. |
| World inspector | `world-reflection-context.svelte.ts` | DEV global `__biskiqWorldQualification[surface]` with `snapshot()`, `sampleIllumination()`, `setPassCapture()`, `setCausticEnabled()`, `startTelemetry()`, `stopTelemetry()`, `telemetry()` and `g3Readback()`. Telemetry attaches to all three event streams and reattaches the caustic observer when the controller arrives after the run starts. |

### Qualification harness

| File | Role |
| --- | --- |
| `apps/editor/tests/e2e/g4-stage-6b/exhibition.ts` | The ordinary F2 exhibition World and its `noDielectric` and sky-edit controls. |
| `apps/editor/tests/e2e/g4-stage-6b/exhibition.test.ts` | Admission, runtime, resource/lock, variant and deterministic checks (4 tests). |
| `apps/editor/tests/e2e/g4-stage-6b/MountedExhibition.svelte` | Side-by-side real `StageCanvas` and no-Experience `VisitorPreviewSurface`; accepted-source reload and pose exports. |
| `apps/editor/tests/e2e/g4-stage-6b/mounted.html`, `mounted.ts`, `vite.config.ts`, `mounted.mjs` | Mounted page, DEV globals and synthetic epoch control, isolated Vite server with HMR and file watching disabled, and the Playwright qualification runner. |
| `apps/editor/tests/e2e/g4-stage-6b/control.ts` | Harness-side helpers: slim state, `syncPreviewToStage`, `waitSettled`, `replaceAndMonitor`, `burst`, `toggleCausticAndObserve`. |
| `docs/qa/g4-stage-6b/run-m2.sh` | Executable M2 runbook. Checks the Apple M2 / 16 GB floor, writes `evidence/run-environment.txt`, runs both backends. |
| `docs/qa/g4-stage-6b/runbook.md` | Preconditions, commands, outputs, result reading and known baseline conditions. |

## How WS1–WS8 consume it

- **WS1 (dielectric partition):** Run the same runner once the production caustic product is
  published. The conditional gates for `noDielectric` G4 labels, G4 ON/OFF scheduling and
  additive channels activate automatically when `g3Readback().g4` is present. Use
  `baselineCaustic` and `g3Readback()` to show each caster label and refusal.
- **WS3 (resident generation and publication):** Use `startTelemetry()` to read coordinator and
  caustic events with producer/purpose/work-kind/epoch attribution, `setPassCapture()` plus
  `g3Readback()` for publication labels and additive error, and `wrongEpochPresentations` for
  stale publication rejection.
- **WS4 (lifecycle and reuse):** Extend `replaceAndMonitor()` journeys and the shared epoch probe
  for the remaining accepted-source edits. The two current journeys prove hide, recovery and
  zero wrong-epoch presentation; the synthetic probe proves the check detects a stale frame.
- **WS5 (shared capacity and scheduling):** Use the capacity and coordinator event streams and
  `CanvasQualification.read()` device indicators for the §5.4 inventory. The event log records
  per-family owners, requests, measured usage, leases and `dropped` counters. Add phase-timeline
  events to the same observer seam without adding a second ledger.
- **WS6 (production-scale spatial accuracy):** Use `sampleIllumination()` for per-term D1 values,
  `__biskiqCanvasCapture` linear mode for float radiance and receiver samples, and
  `g3Readback()` for pass radiance and ownership. Add spatially resolved receivers to the same
  exhibition World.
- **WS7 (final qualification):** Reuse the runner, gates and evidence layout. Add the Hall and
  Grand Hall witnesses as separate scenes. Keep every baseline deficiency visible until its
  workstream removes it.
- **WS8 (accepted 4c policies):** Use `g3Readback()` channels (`retainedQ`, `explicitU`,
  `combined`), labels, linear captures and graded captures. Verify the production toggles return
  the expected pass and channel changes once G4 publishes.

Do not weaken a gate to make a baseline green. A gate may change only with a recorded reason and
new matched evidence.

## Exhibition World and harness boundary

`exhibition.ts` is ordinary F2 layout, scene and material-resource source:

- 14 m × 9 m footprint, 3.2 m walls, three rooms in a row (10 walls, 7 openings: five glazed
  windows and two doorways).
- 5 material resources with dependency locks: thin-pane glazing `pbr-thin-pane/v1`, clear and
  amber optical solids `optical-solid/v1`, polished mirror metal and polished brass PBR.
- Reflective exhibits: polished mirror sphere, polished wall mirror panel and brass cylinder.
- Refractive exhibits: clear optical glass sphere and amber glass block.
- Plinths, two benches, three warm point fixtures (intensity 160, range 10), floor finishes per
  room and a low-sun geographic sky (8.2 local hour). The sky-edit control uses 9.6 local hour.
- The `noDielectric` matched control removes the two optical-solid exhibits only.

The runner mounts two real production surfaces side by side:

- `StageCanvas.svelte` through its production `ViewportEvaluation` path
  (`inspectionPoseFromView` → `createViewportCameraState` → `evaluateViewport`), with bounds and
  the physical ground datum.
- `VisitorPreviewSurface.svelte` on the no-Experience public path (`program: null`,
  `mode: "preview"`, `startMode: "free"`, `active: true`), with no camera director.

**Harness boundary.** `StageCanvas` is mounted without `StageViewportRegion`; the editor pointer
and keyboard input facade is not mounted. The Preview no-Experience path has no camera director.
`syncPreviewToStage()` sets the Preview camera to the Stage camera position, direction and
evaluated projection through the DEV view hook. The interaction burst drives the Stage
`ViewportEvaluation` pose and the Preview DEV view control directly. Pointer, selection and tool
interactions are not exercised.

The Stage camera uses its evaluated projection (camera `.fov` remains 50 even when the pose
requests 58); the runner copies that matrix to Preview and checks both projections match. The
generation check accepts generation 0 as the valid first generation when the host and top-level
generation agree.

## M2 baseline run

### Host and session

- Host: Apple M2 (`Mac14,2`), arm64, 16 GiB unified memory, macOS 15.8.2 (24H232), Darwin
  24.6.0, Node v26.7.0, branch `feat/g4-stage-6b-ws0-qualification`, git base `398202d2c`
  (changes uncommitted during the run).
- **Host load:** other processes on the host raised the 1-minute load average to 8–23 during
  the run. Settle, burst and G3 times below are the values measured on that loaded session.
  They are WS0 baseline diagnostics, not the WS5/WS7 matched responsiveness result.
- **Backend identity:** both surfaces report the requested backend, the observed backend
  matches the reported backend, host phase is `ready`, both drawing buffers are 960x600,
  both renderer generations are 0 and both host generations are 0.
- **Camera agreement:** Stage and Preview both report FOV 50 at the gallery pose (the pose
  asks 58; the production Stage lens keeps 50), position `[7.90, 1.65, 7.80]`, matching
  direction and evaluated projection difference 0 on both backends.

| Item | WebGPU | Forced WebGL2 |
| --- | --- | --- |
| Reported / observed backend (Stage, Preview) | webgpu / webgpu both | webgl2 / webgl2 both |
| Renderer class / backend class | `WebGPURenderer` / `WebGPUBackend` | `WebGPURenderer` / `WebGLBackend` |
| Renderer backend flag (`isWebGPUBackend`) | true | null (not a WebGPU backend) |
| `navigator.gpu` after forcing | true | false |
| Device renderer | Apple WebGPU adapter, vendor `apple`, architecture `metal-3`, max texture 16384, max storage buffer 4294967292 | ANGLE Metal Renderer: Apple M2 (WebGL 2.0, GLSL ES 3.00) |
| JS heap used / total / limit at read | 92 MB / 188 MB / 3760 MB | 148 MB / 188 MB / 3760 MB |
| `hardwareConcurrency` / `deviceMemory` | 8 / 16 | 8 / 16 |

### Settles and epoch journeys

| Measure | WebGPU | Forced WebGL2 |
| --- | --- | --- |
| Startup ready | 12,832 ms | 7,117 ms |
| Initial D1/G3 settle (Stage / Preview) | 260,715 ms (259,962 / 260,715 ms) | 446,430 ms (446,430 / 440,141 ms) |
| Full epoch (Stage / Preview) | `world:1:11:11:22` / `world:2:11:11:22` | `world:1:11:11:22` / `world:2:11:11:22` |
| `noDielectric` replacement journey | 158,668 ms; Stage 157,607 ms, Preview 158,668 ms; epoch changed on both; hide seen on both; after `world:1:16:11:27` | 140,557 ms; Stage 140,557 ms, Preview 139,648 ms; epoch changed on both; hide seen on both; after `world:1:16:11:27` |
| Sky-edit journey (`localHour: 9.6`) | 232,239 ms; Stage 232,239 ms, Preview 231,481 ms; epoch changed on both; hide seen on both; after `world:1:22:19:41` | 204,993 ms; Stage 204,993 ms, Preview 203,932 ms; epoch changed on both; hide seen on both; after `world:1:22:19:41` |
| Stale overlay shown samples / wrong-epoch delta | 0 / 0 on both journeys | 0 / 0 on both journeys |
| Wrong-epoch presentations (all runs, both surfaces) | 0 | 0 |

The initial settle has `hideSeen: false` because no earlier overlay exists at mount. Both accepted-source
journeys hide the stale overlay before the new epoch presents.

### Per-term D1 illumination

The deterministic CPU probe returns the same totals on both backends and both surfaces
(summed over the seven receiver probes):

| Scene | Sky | Direct | First diffuse | Higher diffuse | `illuminationDemand` |
| --- | ---: | ---: | ---: | ---: | ---: |
| Full | 0 | 146.128 | 319.285 | 272.770 | 0 |
| `noDielectric` | 0 | 146.128 | 319.574 | 289.495 | 0 |
| Sky edit | 0 | 146.128 | 477.120 | 232.077 | 0 |

The field reports generation 2, source `lf6-d1-display`, `qualified: false` and key prefix
`lf6-d1|lf5-sparse/v1|e1-transport/2|`. The sampled sky term is 0. The World does not request
D1 as a display contribution (`illuminationDemand = 0`).

### G3 pass readback and linear capture

| G3 full pass | WebGPU | Forced WebGL2 |
| --- | --- | --- |
| Stage owned pixels / resolved pixels | 1213 / 7325 | 1193 / 7345 |
| Stage radiance mean / max | 0.04565 / 68.73 | 0.04234 / 75.36 |
| Preview owned pixels / radiance mean / max | 1189 / 0.04290 / 72.43 | 1201 / 0.04137 / 57.67 |
| `noDielectric` Stage owned pixels / max | 289 / 32.81 | 305 / 35.50 |
| Sky-edit Stage owned pixels / max | 1316 / 118.29 | 1307 / 40.63 |
| Stage pass size / spp / bytes | 480x300 / 64 / 6,961,152 | 480x300 / 64 / 6,961,152 |
| Stage pass process time (loaded host) | 79,477 ms | 127,581 ms |
| Stage pass labels | 7: `caustic-omitted`, `closure-diffuse-only`, `closure-directional-coupling`, `mixed-resolution-conservative-ownership`, `shading-normal-leak`, `tile-resolution-capped`, `uncertain-paths` | 8: the same 7 plus `path-truncated` |

All G3 passes are final, in the current epoch, finite and own non-zero pixels. Preview and
`noDielectric` have the 7 common labels; only the WebGL2 full Stage pass adds `path-truncated`.

| Linear float capture | WebGPU | Forced WebGL2 |
| --- | --- | --- |
| Full Stage mean / min / max luminance | 4384.28 / 0.0828 / 21588.08 | 4383.74 / 0.0700 / 20936.77 |
| Full Preview mean luminance | 4392.17 | 4391.98 |
| `noDielectric` Stage mean luminance | 4433.21 | 4432.75 |
| Sky-edit Stage mean luminance | 6160.70 | 6160.85 |

The full, `noDielectric` and sky-edit captures are finite and non-zero at all 576,000 pixels on
both surfaces and both backends. Four of the seven receiver points lie inside the gallery
view: north-window floor `[19.53, 13.75, 8.83]`, mirror-sphere floor `[6.20, 4.50, 3.64]`,
glass-orb floor `[1.23, 0.81, 0.98]` and west wall `[26288, 18751, 10490]`. The three east-side
receivers are outside the view and are reported as `inside: false`. Preview and Stage agree on
those visible point samples. The sky edit shifts the floor samples to about `[4.88, 4.48, 5.31]`,
`[4.23, 3.51, 3.87]` and `[1.47, 1.02, 1.35]`.

### Caustic baseline and matched controls

Both backends and both surfaces report the same controlled outcomes:

| Scene | Status / reason | Forward inputs | G4 pass | Labels |
| --- | --- | --- | --- | --- |
| Full | `withheld` / `ordinary-partition-unqualified` | no forward | absent | `dielectric-caster-conditional`, `ordinary-partition-unqualified` |
| `noDielectric` | `withheld` / `forward-commit-refused` | 2 casters, 4 sources, 0 roots | absent | `forward-commit-refused`, `reach-cutoff`, `receiver-coarsened`, `relative-rgb-ledger`, `shadow-disabled`, `source-withheld:duplicate-source-id`, `untransported-sky` |

On the full scene, the G4 gate toggles OFF and back ON: the setting changes, no new G3 pass is
scheduled (`changed: false`), and the wait ends after about 8.65 s on both backends. The
`noDielectric` G4 toggle gates are skipped because no G4 pass exists.

### Interaction bursts and telemetry

Each backend runs two 90-frame pose bursts (telemetry off, then on), each returning to the base
pose, then waits up to 120 s for a new final G3 pass.

| Measure | WebGPU | Forced WebGL2 |
| --- | --- | --- |
| rAF interval mean off / on | 23.050 / 25.118 ms | 50.172 / 63.464 ms |
| rAF median / p95 off | 22.7 / 30.1 ms (max 98.2) | 50.7 / 65.1 ms (max 97.1) |
| rAF median / p95 on | 25.4 / 33.3 ms (max 43.0) | 63.2 / 101.6 ms (max 104.7) |
| Frames over 33.4 ms off / on | 2 / 4 | 86 / 86 |
| Presented frames off (Stage / Preview) | 91 / 93 | 91 / 91 |
| Presented frames on (Stage / Preview) | 91 / 92 | 91 / 91 |
| Burst settle | timed out after 120,145 ms; no new pass | timed out after 120,125 ms; no new pass |
| Final state | Stage and Preview overlays hidden; last pass 11.9 s before burst end | Stage and Preview overlays hidden; last pass 15.9 s before burst end |
| Deltas after burst (presentation frames / finals / requested / cancelled / superseded) | 0 / 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 |

The burst cadence is measured under the host load described above. The missing post-burst pass
and hidden overlay do not depend on timing: no pass is requested after the burst.

| Telemetry window | WebGPU Stage | WebGPU Preview | WebGL2 Stage | WebGL2 Preview |
| --- | --- | --- | --- | --- |
| Baseline capacity events | 30 | 30 | 30 | 30 |
| Baseline coordinator events | 9,977 | 9,977 | 9,924 | 9,923 |
| Baseline caustic events | 6 (3 start, 3 withheld) | 6 | 6 (3 start, 3 withheld) | 6 |
| Post-burst capacity / coordinator / caustic | 2 / 3 / 0 | 2 / 3 / 0 | 4 / 6 / 0 | 4 / 6 / 0 |
| Dropped events (all streams, both windows) | 0 | 0 | 0 | 0 |

Baseline coordinator event kinds: WebGPU 3325 submitted, 3325 started, 3324 completed,
2 cancelled, 1 superseded; WebGL2 3307 submitted, 3307 started, 3306 completed, 3 cancelled,
1 superseded. Events carry producer, purpose, work kind and epoch attribution. Every synthetic
epoch probe run on both backends returns: matching frame accepted (`false`), stale frame
detected (`true`), recovered frame accepted (`false`), unpresented stale frame ignored
(`false`), stats `frames: 4`, `presentedFrames: 3`, `wrongEpochFrames: 1`.

### Gates

| Backend | Gates | Passed | Failed |
| --- | ---: | ---: | ---: |
| WebGPU | 114 | 112 | 2 |
| Forced WebGL2 | 114 | 112 | 2 |
| **Total** | **228** | **224** | **4** |

The same two gates fail on each backend: `a new final G3 pass settled after the burst` and
`Stage overlay is shown after the interaction settle`. All other gates pass. They cover backend
identity, host readiness, drawing-buffer size, device indicators, camera and projection match,
generation consistency, G3 final/current/finite readback, linear readback, D1 terms, epoch
journeys, wrong-epoch counts, telemetry, capacity/coordinator attribution, the synthetic probe
and the G4 gate setting. The noDielectric G4 gates are skipped while G4 is withheld.

### Visual witness

The contact sheets show the live production readbacks. The full scene shows the sunlit wall
patch, wood and stone floors, doorway, wall mirror, mirror sphere, clear glass orb, amber glass
block, brass cylinder and plinths. The `noDielectric` control removes the clear orb and amber
block. The sky edit at 9.6 local hour makes the rooms brighter and warmer. Fixed grading keeps
the interior dark relative to the sun patch. Preview graded captures show the door casing; the
Stage graded capture does not show it.

## Recorded baseline deficiencies and limits

1. **Dielectric scene withholds all G4.** The full exhibition reports caustic `withheld` with
   reason `ordinary-partition-unqualified` and labels `dielectric-caster-conditional`,
   `ordinary-partition-unqualified`. No G4 pass is published. This is the Stage 6a policy and a
   WS1 item.
2. **Metal-only control is refused in forward transport.** The `noDielectric` control reaches
   forward transport with two casters, four sources and zero roots, then reports `withheld` with
   reason `forward-commit-refused`. Labels include `forward-commit-refused`, `reach-cutoff`,
   `receiver-coarsened`, `relative-rgb-ledger`, `shadow-disabled`,
   `source-withheld:duplicate-source-id` and `untransported-sky`. This remains a recorded WS1/WS3
   item.
3. **Return-to-base interaction burst leaves the overlay hidden.** After a 90-frame pose burst
   returns to the exact base pose, the runner observes no new final G3 pass within
   `G4_6B_BURST_SETTLE_MS` (120 s), no new requested/cancelled/superseded pass, and
   `shown: false` on Stage and Preview. Two gates fail on each backend: `a new final G3 pass
   settled after the burst` and `Stage overlay is shown after the interaction settle`. This is a
   recorded production deficiency, not a harness fix.
4. **D1 is not a display contribution on this World.** The physical World reports
   `illuminationDemand = 0` on both surfaces. The D1 field is present and sampled through the
   qualification probe/capture path (`lf6-d1-display`, generation 2, `qualified: false`), with
   direct 146.13, first diffuse 319.29 and higher diffuse 272.77 summed across the seven receiver
   probes. The sampled sky term is 0. This is unchanged from Stage 6a.
5. **G4 publication, channels and ON/OFF scheduling are not exercised at baseline.** Both
   scenes withhold G4, so the conditional noDielectric G4 gates are skipped and the G4 gate
   toggles change `causticQualificationEnabled` without scheduling a new pass. WS1, WS3 and WS7
   must verify the publication, additive ledger and channel paths once G4 publishes.
6. **Preview and Stage captures differ slightly.** On the same pose and projection the G3 owned
   pixel count, radiance extremes, linear means and labels differ (Preview shows a door casing
   that Stage capture does not show; the WebGL2 full Stage pass adds `path-truncated`). Both
   surfaces are live readbacks from the same production sources; this difference is recorded,
   not fixed in WS0.
7. **WebGL2 console warnings during the session.** The WebGL2 run ends with zero page errors
   and finite, non-zero captures, but Chromium reports repeated
   `GL_INVALID_OPERATION: glCopyTexSubImage2D: Invalid copy texture format combination`
   warnings. WebGPU reports two zero-index-count draw warnings and no page errors. The WebGL2
   warning cause is not investigated in WS0.
8. **Visual baseline is judged on fixed grading.** The interior rooms remain dark relative to the
   sun patch in the fixed-exposure baseline captures. The `noDielectric` control removes the
   clear glass orb, and the sky edit makes the rooms brighter and warmer. Contact sheets record
   the witness; owner visual acceptance remains WS7.
9. **Manual device qualification only.** There is no new mandatory external CI lane. The M2
   runbook is run by hand and refuses non-M2 hosts rather than extrapolating evidence.
10. **Harness input boundary.** The pointer/keyboard input facade and Preview camera director are
    not mounted; see the harness boundary above.

## Decisions and deviations

- **Preview uses the Stage evaluated projection.** Pose `.fov` alone was not enough because the
  production Stage lens keeps camera FOV 50 while the evaluation pose asks 58. `CanvasCapture`
  now exposes the evaluated projection, accepts a projection on view set, and the runner checks
  the element-wise difference.
- **Generation 0 is valid.** The runner checks consistency between host and top-level generation
  rather than requiring generation ≥ 1.
- **Exhibition materials.** Mirror and brass use darkened passive-F0 base colours (`#9a9894`,
  `#a37f3d`) while keeping their metallic roughness and metalness. Fixtures use intensity 160
  and range 10. The purpose is to exercise forward admission on reflective solids. The
  noDielectric scene still refuses in forward transport; the result is recorded.
- **Forward refusal diagnostics.** `caustic-producer.ts` adds execution labels and the refusal
  reason as `detail` to a non-committed forward refusal. No refusal condition or gate is
  weakened.
- **Caustic telemetry attaches late.** `world-reflection-context.svelte.ts` reattaches the
  caustic observer when the controller is created after `startTelemetry()`, so the baseline
  window records caustic start/withheld events instead of an empty stream.
- **Baseline telemetry is saved before burst resets.** The runner records the mount-through-sky-
  edit telemetry window before stopping and restarting telemetry for the burst A/B comparison.
- **Qualification server disables HMR and file watching.** Another workspace process can
  regenerate `.svelte-kit` files while a long settle runs. The runner Vite server uses
  `hmr: false` and `watch: null` so no page reload can destroy an in-flight settle.
- **Strict baseline gates stay strict.** The baseline run exits non-zero and records its
  failures; no baseline deficiency was converted into a pass.

## Evidence bundle

`docs/qa/g4-stage-6b/evidence/` contains the recorded M2 run:

- `run-environment.txt` — host model, memory, OS, kernel, Node version, git base and branch.
- `mounted.json` — structured report: contract, backend rows, all gates and failures, startup,
  initial settle, full/noDielectric/skyEdit readbacks and journeys, matched controls, interaction
  bursts, telemetry summaries, device indicators, baseline caustic outcomes and synthetic epoch
  probe.
- `webgpu-contact-sheet.png`, `webgl2-contact-sheet.png` — selected live readbacks (graded
  Stage/Preview, linear preview, G3 radiance) with captions.
- Per backend and scene (`full`, `noDielectric`, `skyEdit`):
  `{backend}-{scene}-{stage,preview}-graded.png`,
  `{backend}-{scene}-{stage,preview}-linear-preview.png` and
  `{backend}-{scene}-{stage,preview}-g3-radiance.png`. No G4 channel images exist because no G4
  pass is published at baseline.
- `{backend}-telemetry-baseline-{stage,preview}.json` — full baseline event window (mount
  through sky edit) with capacity, coordinator and caustic events.
- `{backend}-telemetry-{stage,preview}.json` — post-burst telemetry window (telemetry-on burst).

`run-m2.sh` rewrites the evidence directory by default. Use a scratch output directory for trial
runs.

## Reproduction

Run the full floor-tier evidence pass from the repo root (10–30 minutes):

```sh
docs/qa/g4-stage-6b/run-m2.sh
```

Run one backend into a scratch directory:

```sh
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs /tmp/g4-6b-webgpu webgpu
G4_6B_SETTLE_MS=600000 G4_6B_BURST_FRAMES=90 \
  node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs /tmp/g4-6b-webgl2 webgl2
```

Run the automated checks:

```sh
npm run check
npm run check:docs
npx vitest run --mode arch apps/editor/tests/arch
cd apps/editor && npx vitest run tests/e2e/g4-stage-6b/exhibition.test.ts
```

See [`runbook.md`](runbook.md) for the full procedure and result interpretation.
