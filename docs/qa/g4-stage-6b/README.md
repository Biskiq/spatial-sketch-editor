# G4 Stage 6b · WS0 production qualification foundation

**Status: WS0 implemented on branch `feat/g4-stage-6b-ws0-qualification`. The WS0 PR review
blockers B1–B6 and the DEV isolation issues are fixed in commits `2d85f6923` and `c6c1015ec`.
The M2 floor-tier baseline evidence bundle was regenerated from clean source commit
`c6c1015ecf555d7d3b31b7d53a21c5892042e9c4` and is recorded below: 248/252 gates pass, with only
the four recorded pre-existing burst-recovery failures. WS1–WS8 and final Stage 6b closure are
not part of WS0.**

**WebGPU-only amendment (owner decision, effective immediately).** G4 development, calibration,
mounted testing and acceptance use observed WebGPU only; the WebGL2 arm of every active
workstream and runner is superseded, and a non-`webgpu` request refuses with `webgpu-required`.
The WebGL2 numbers, images and reports below are retained as historical evidence and are not
rerun. No G4 qualification is claimed on WebGL2. Non-G4 compatibility keeps the existing renderer
fallback. See the [rendering policy](../../reference/rendering.md#one-renderer-one-generation)
and [Stage 6b brief §1](../../plans/t2-light-and-form/g4-stage-6b.md#1-product-policy-for-stage-6b).

WS3 resident generation and publication evidence is recorded in [`ws3-evidence.md`](ws3-evidence.md)
and `evidence/ws3-production-path.json`; it does not claim M2 hardware qualification or Stage 6b
closure.

WS2 navigation illumination evidence is recorded in [`ws2-evidence.md`](ws2-evidence.md) and
`evidence/ws2-navigation-illumination.json`. It adds the raster world-surface caustic term over
the WS3 resident generation and retained D1 display bank. Under the owner directive of
2026-12-20, G4 development and qualification are WebGPU-exclusive; the superseded WebGL2
obligations are identified in that record rather than reported as failed, deferred or passed.
WS2 does not claim M2 hardware qualification or Stage 6b closure.

WS5-inventory evidence (§5.4 steps 1–2: truthful resource accounting and proven receiver waste
removal) is recorded in [`ws5-inventory/README.md`](ws5-inventory/README.md). It does not select
the shared capacity budget, adaptive leaf ceiling, degradation ladder or scheduling policy, and
does not claim M2 hardware qualification or Stage 6b closure.

WS4a lifecycle and dependency-keyed reuse evidence is recorded in [`ws4a-evidence.md`](ws4a-evidence.md)
and `evidence/ws4a/`; it adds explicit dependency proofs, retained product/outcome reuse across D1
transitions and camera rest, receiver geometry reuse per geometry epoch, an explicit studio/no-D1
route and the G3 post-interaction `endedFor` fix, layered on WS3 resident generations. The WS4a
M2 run passes 340/340 gates on both backends (historical dual-backend run; WebGL2 arm
superseded). It does not resolve G3 withholding/visual
convergence or claim Stage 6b closure.

WS1 dielectric partition evidence is recorded in [`ws1-evidence.md`](ws1-evidence.md) and
`evidence/ws1/`. The implementation is on PR #632 and its focused QEI lanes are accepted (99/99) at
`a06a81c3c`. The earlier full run at `03fb21623` passed 222/249 gates; its remaining gates belong
to WS4-WS8, and WS1 does not claim Stage 6b closure. Focused W5a, W5b and W6a independent-reference witnesses pass.

WS4b relightable retention and source recombination evidence is recorded in
[`ws4b-evidence.md`](ws4b-evidence.md) and `evidence/ws4b/ws4b-qualification.json` (on top of
`2a13dbac3`). It retains per-source unprojected linear top-K channels plus one residual bucket
and moment summaries keyed from `admitForwardSources` output, recombines gain-only edits with
zero forwarded roots, verifies exact frozen-field arithmetic and statistical compatibility
against independent cold traces, integrates exact inclusion-exclusion shared-byte accounting
with WS5 capacity, eviction/refusal/fallback and WS3 resident-generation lifecycle, and adds
measured source-count, top-K, capacity-ladder and paired worker latency curves. It does not
measure booted-canvas WebGPU publication, physical M2 footprint, WS6 spatial accuracy or claim
Stage 6b closure.

WS0 builds the production qualification route that later Stage 6b workstreams use. It mounts the
real Stage and detached Preview canvases on an ordinary F2 exhibition World, on observed WebGPU.
The committed WS0 baseline bundle also retains the superseded forced-WebGL2 arm as historical
evidence. It adds DEV-only observation hooks, telemetry, linear readback, epoch checks, matched
controls, an executable M2 runbook and this evidence record. It adds no parallel renderer, no
test-only lighting path, no new mandatory CI lane and no fixed replacement memory ceiling. The
16 GB M2 floor and the approved responsiveness targets are unchanged.

## Delivered infrastructure

### Production instrumentation (DEV-only)

The production sources keep their behaviour. New observation seams, the draw-path epoch probe,
fault-injection hooks, world telemetry callbacks and `CanvasHost` presented-frame counters are
behind `import.meta.env.DEV`; the one refusal detail change only adds diagnostic labels.

| Area | Files | What it provides |
| --- | --- | --- |
| Presentation epoch | `qualification/presentation-epoch.ts`, `optics/types.ts`, `transport/overlay.ts`, `transport/stage.ts` | One shared `createPresentationEpochProbe` and `epochKey`. The probe runs from the overlay mesh's real `onBeforeRender` draw path with actual mesh visibility and the bound tile-texture epoch (not from a post-hide frame check and not AND-ed with `shown !== null`). A stale binding is suppressed on the first affected draw and hidden fail-closed. DEV-only mounted fault injection arms one stale draw and restores the probe wrong-epoch record after the result is recorded. |
| Optical event streams | `optics/capacity.ts`, `optics/coordinator.ts`, `g4/caustic-controller.ts` | `observe(callback)` on the live capacity ledger, coordinator and caustic controller. Events keep owner/request/used bytes, producer, purpose, work kind, epoch, start/withheld/published outcomes and refusal reasons. |
| G3 and G4 pass capture | `transport/world-g3.svelte.ts`, `transport/stage.ts`, `g4/caustic-producer.ts` | `onPassObserved` keeps the last G3 pass and its camera matrices. G3 stats expose the draw-path epoch probe, including the last injected/observed wrong-epoch pair. Forward caustic refusals add execution labels and the refusal reason as `detail`. |
| Renderer surface read | `renderer-context.ts`, `CanvasHost.svelte`, `CanvasQualification.svelte` | DEV-only presented-frame counter. DEV registries `__biskiqCanvasHosts` and `__biskiqCanvasQualification[surface].read()` report backend identity, observed backend, host phase and generation, canvas size, device indicators, WebGL/WebGPU limits, renderer memory, optical capacity and coordinator stats. |
| Capture and view control | `CanvasCapture.svelte` | DEV globals `__biskiqCanvasCapture`, `__biskiqCanvasView`, `__biskiqCanvasProject`. Graded capture, linear float capture with receiver-point samples, camera read/write, and evaluated projection read/write/copy. `projectWith` requires `eye[2] < 0 && clip[3] > 0` for `inFront`, and `inside` includes `inFront`. |
| World inspector | `world-reflection-context.svelte.ts` | DEV global `__biskiqWorldQualification[surface]` with `snapshot()`, `sampleIllumination()`, `setPassCapture()`, `setCausticEnabled()`, `faultInjectStaleDraw()`, `clearInjectedStaleDrawRecord()`, `startTelemetry()`, `stopTelemetry()`, `telemetry()` and `g3Readback()`. Telemetry callbacks attach only in DEV and reattach the caustic observer when the controller arrives after the run starts. `projectForPass` requires `eye[2] < 0 && clip[3] > 0`. `g3Readback` computes p95 luminance and `previewGain` over owned (non-zero) pixels only. |

### Qualification harness

| File | Role |
| --- | --- |
| `apps/editor/tests/e2e/g4-stage-6b/exhibition.ts` | The ordinary F2 exhibition World and its `noDielectric` and sky-edit controls. |
| `apps/editor/tests/e2e/g4-stage-6b/exhibition.test.ts` | Admission, runtime, resource/lock, variant and deterministic checks (4 tests). |
| `apps/editor/tests/e2e/g4-stage-6b/MountedExhibition.svelte` | Side-by-side real `StageCanvas` and no-Experience `VisitorPreviewSurface`; accepted-source reload and pose exports. |
| `apps/editor/tests/e2e/g4-stage-6b/mounted.html`, `mounted.ts`, `vite.config.ts`, `mounted.mjs` | Mounted page, DEV globals, isolated Vite server with HMR and file watching disabled, and the Playwright qualification runner. The runner includes mounted draw-path epoch fault injection, behind-camera projection probes, Preview isolation gates, hardware-tier and clean-source provenance gates, warning phase/stack diagnostics, and `unresolved`/`withheldRatio` readback reporting. |
| `apps/editor/tests/e2e/g4-stage-6b/control.ts` | Harness-side helpers: slim state, `syncPreviewToStage`, `waitSettled`, Stage-only `waitStageSettled`, `replaceAndMonitor`, `burst`, `toggleCausticAndObserve`. G4 toggles wait only for Stage and assert Preview pass state stays unchanged; `previewCaustic` reads Preview state. |
| `docs/qa/g4-stage-6b/run-m2.sh` | Executable M2 runbook. Restricts floor certification to base Apple M2 (`Mac14,2`, `Mac14,7` or `Mac14,15`), chip exactly `Apple M2` and memory exactly `17179869184` bytes; classifies above-floor hosts and refuses them unconditionally. Writes `evidence/run-environment.txt` with hardware tier, git commit/branch, worktree dirty and tracked-source dirty flags, then runs observed WebGPU only and rejects non-`webgpu` arguments with `webgpu-required`. The manual `mounted.mjs` runner also refuses non-floor hosts unless `G4_6B_ALLOW_ABOVE_FLOOR=1` is set; that mode is diagnostic only, is tagged `above-floor-or-unsupported` and fails the floor hardware-tier gate. |
| `docs/qa/g4-stage-6b/runbook.md` | Preconditions, commands, outputs, result reading and known baseline conditions. |

## How WS1–WS8 consume it

- **WS1 (dielectric partition):** Implemented and integrated on PR #632; see
  [`ws1-evidence.md`](ws1-evidence.md). The G4 product now publishes on the full scene with
  per-caster admission (7 dielectric + 2 specular casters), 6 sources including sky and
  196,608 roots, and the conditional `noDielectric` G4, G4 ON/OFF and additive-channel gates are
  active. The clean mounted WebGPU run passes 222/249 gates; WS8 production receiver
  families/U-store, the 0.125 m cell gate (0.5 m coarsened), G4 presentation/lifecycle and
  post-burst gates remain failed. Do not fake Q/U or claim WS1 closure until those gates pass;
  graded-frame visual convergence remains open for WS4c/WS7.
- **WS2 (navigation illumination):** Implemented in the worker navigation recipe and diffuse
  host, the main navigation controller wired through the G3 stage frame hook, the five-bank
  surface receiver and the skylight material binding; see [`ws2-evidence.md`](ws2-evidence.md).
  Use the controller status (`state`, `requests`, `installs`, `clears`, `superseded`, `rejected`,
  `withheld`, `bytes`, `lastStats`), receiver bank clears and the `g4-caustic-navigation` transfer
  counters. The term reads a qualified resident generation through the WS3 generation ID and the
  installed D1 display layout; it launches no world sampling on camera motion and withdraws
  synchronously on invalidation, release or layout change. M2 hardware qualification is deferred
  (WS6-measure holds access); WebGL2 WS2 obligations are superseded by the WebGPU-exclusive
  owner directive.
- **WS3 (resident generation and publication):** Implemented in the scene host, controller,
  publication binding, trace host and shared shading memo; see [`ws3-evidence.md`](ws3-evidence.md).
  Use `startTelemetry()` to read coordinator and caustic events (controller `published`/`released`
  events carry `generationId`/`residentBytes`), the optical snapshot's `transfers` counters
  (`requestBytes`/`responseBytes` plus DEV-only `requestSchemaBytes`/`responseSchemaBytes`),
  `causticStats` (`generationId`, `residentBytes`, logical `releasedGenerations`,
  `acknowledgedReleases`, `releaseFailures`, `pendingReleases`, `releaseRequests`,
  `releaseAttempts`, `shadingMemo`), `g3Stats().shadingMemo`, and
  `publicationBuilds`/`publicationReuses` on binding status. Use `setPassCapture()` plus
  `g3Readback()` for publication labels and additive error, and `wrongEpochPresentations` for
  stale publication rejection.
- **WS4 (lifecycle and reuse):** WS4a is implemented in the controller, producer, receiver
  geometry cache, shared non-geo lighting and studio readback on the WS3 resident-generation
  contract; see [`ws4a-evidence.md`](ws4a-evidence.md). WS0 `lifecycleObservations` record G3
  owned/unresolved/`withheldRatio`/epoch/labels and caustic controller state at initial,
  `noDielectric`, `skyEdit`, interaction-hidden and interaction-settled; gates check finite
  ratios, current epoch, explicit labels, post-burst recovery, 0 burst caustic starts and one
  dependency-keyed G4 update per accepted source change. WS4a fixes the `endedFor` post-burst
  defect.   WS4b relightable retention and source recombination is implemented in `relightable-store.ts`
  with the caustic producer, scene host and resident-generation integration; see
  [`ws4b-evidence.md`](ws4b-evidence.md). WS4c G3 withholding/visual-convergence work stays open
  with WS1/WS5/WS7.
- **WS5 (shared capacity and scheduling):** Use the capacity and coordinator event streams and
  `CanvasQualification.read()` device indicators for the §5.4 inventory. The event log records
  per-family owners, requests, measured usage, leases and `dropped` counters. Add phase-timeline
  events to the same observer seam without adding a second ledger.
- **WS6 (production-scale spatial accuracy):** Use `sampleIllumination()` for per-term D1 values,
  `__biskiqCanvasCapture` linear mode for float radiance and receiver samples, and
  `g3Readback()` for pass radiance and ownership. Add spatially resolved receivers to the same
  exhibition World.
- **WS8 (accepted 4c policies):** Follow the [WS8 integration checklist](../../plans/t2-light-and-form/g4-transport-handoff.md#ws8-integration)
  after WS6 lands. Use `g3Readback()` channels (`retainedQ`, `explicitU`, `combined`), labels,
  linear captures and graded captures. Verify the production toggles return the expected pass
  and channel changes once G4 publishes. Keep the joint exhibition witnesses distinct from
  the spectral witnesses and link both sets of evidence for WS7.
- **WS7 (final qualification):** Follow the [integrated audit](../../plans/t2-light-and-form/g4-transport-handoff.md#ws7-integrated-audit).
  Reuse the runner, gates and evidence layout. Add the Hall and
  Grand Hall witnesses as separate scenes. Keep every baseline deficiency visible until its
  workstream removes it. Add graded-frame visual-convergence acceptance and G3 pixel-withholding
  gates; do not accept computationally settled frames with severe speckle or highlight clipping.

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

## M2 baseline run (historical dual-backend baseline)

### Host and session

- **Hardware tier:** `floor-m2-16gb` — base Apple M2 (`Mac14,2`), chip exactly `Apple M2`,
  arm64, physical memory exactly `17,179,869,184` bytes (16 GiB), macOS 15.8.2 (24H232),
  Darwin 24.6.0, Node v26.7.0. The runner refused to run without this exact floor tier for
  floor certification.
- **Provenance:** source commit `c6c1015ecf555d7d3b31b7d53a21c5892042e9c4`, branch
  `feat/g4-stage-6b-ws0-qualification`. `contract.provenance.git.start` records
  `trackedSourceDirty: false` (only untracked `?? .codex/` is present); `git.end` records the
  same commit, `trackedSourceDirty: false`, and 24 modified evidence outputs (the regenerated
  bundle itself). The two hardware-tier and clean-tracked-source gates pass on both backends.
- **Measurement status:** this is one baseline diagnostic session, not a paired or quiet-session
  responsiveness claim for WS5/WS7.
- **Backend identity:** both surfaces report the requested backend, the observed backend
  matches the reported backend, host phase is `ready`, both drawing buffers are 960x600,
  both renderer generations are 0 and both host generations are 0.
- **Camera agreement:** Stage and Preview both report FOV 50 at the gallery pose (the pose
  asks 58; the production Stage lens keeps 50), position `[7.90, 1.65, 7.80]`, matching
  direction and evaluated projection difference 0 on both backends. Added projection gates
  pass: behind-camera points report `inFront: false, inside: false`, and front points report
  `inFront: true, inside: true`, on both surfaces and backends.

| Item | WebGPU | Forced WebGL2 |
| --- | --- | --- |
| Reported / observed backend (Stage, Preview) | webgpu / webgpu both | webgl2 / webgl2 both |
| Renderer class / backend class | `WebGPURenderer` / `WebGPUBackend` | `WebGPURenderer` / `WebGLBackend` |
| Renderer backend flag (`isWebGPUBackend`) | true | null (not a WebGPU backend) |
| `navigator.gpu` after forcing | true | false |
| Device renderer | Apple WebGPU adapter, vendor `apple`, architecture `metal-3`, max texture 16384, max storage buffer 4294967292 | ANGLE Metal Renderer: Apple M2 (WebGL 2.0, GLSL ES 3.00) |
| JS heap used / total / limit at read | 131 MB / 167 MB / 3760 MB | 131 MB / 188 MB / 3760 MB |
| `hardwareConcurrency` / `deviceMemory` | 8 / 16 | 8 / 16 |

### Settles and epoch journeys

| Measure | WebGPU | Forced WebGL2 |
| --- | --- | --- |
| Startup ready | 3,055 ms | 1,645 ms |
| Initial D1/G3 settle (Stage / Preview) | 97,239 ms (96,737 / 97,239 ms) | 102,745 ms (102,745 / 101,992 ms) |
| Full epoch (Stage / Preview) | `world:1:11:11:22` / `world:2:11:11:22` | `world:1:11:11:22` / `world:2:11:11:22` |
| `noDielectric` replacement journey | 50,574 ms; Stage 50,574 ms, Preview 50,574 ms; epoch changed on both; hide seen on both; after `world:1:16:11:27` | 54,132 ms; Stage 52,318 ms, Preview 54,132 ms; epoch changed on both; hide seen on both; after `world:1:16:11:27` |
| Sky-edit journey (`localHour: 9.6`) | 53,420 ms; Stage 53,268 ms, Preview 53,420 ms; epoch changed on both; hide seen on both; after `world:1:22:19:41` | 53,609 ms; Stage 53,609 ms, Preview 52,852 ms; epoch changed on both; hide seen on both; after `world:1:22:19:41` |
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
| Stage owned / unresolved pixels (withheld ratio) | 1213 / 7325 (85.8%) | 1193 / 7345 (86.0%) |
| Stage radiance mean / max | 0.04565 / 68.73 | 0.04234 / 75.36 |
| Stage p95 luminance (owned) / previewGain | 15.71 / 0.0637 | 14.50 / 0.0690 |
| Preview owned / unresolved pixels (withheld ratio) | 1189 / 7349 (86.1%) | 1201 / 7337 (85.9%) |
| Preview radiance mean / max | 0.04290 / 72.43 | 0.04137 / 57.67 |
| Preview p95 luminance (owned) / previewGain | 15.42 / 0.0649 | 14.43 / 0.0693 |
| `noDielectric` Stage owned / unresolved / max | 289 / 6181 (95.5%) / 32.81 | 305 / 6165 (95.3%) / 35.50 |
| Sky-edit Stage owned / unresolved / max | 1316 / 7222 (84.6%) / 118.29 | 1307 / 7231 (84.7%) / 40.63 |
| Stage pass size / spp / bytes | 480x300 / 64 / 6,961,152 | 480x300 / 64 / 6,961,152 |
| Stage pass labels | 7: `caustic-omitted`, `closure-diffuse-only`, `closure-directional-coupling`, `mixed-resolution-conservative-ownership`, `shading-normal-leak`, `tile-resolution-capped`, `uncertain-paths` | 8: the same 7 plus `path-truncated` |

All G3 passes are final, in the current epoch, finite and own non-zero pixels. Preview and
`noDielectric` have the 7 common labels; the WebGL2 full Stage and sky-edit Stage passes add
`path-truncated`. The owned-pixel p95 and `previewGain` replace the earlier all-pixel p95
calculation that reported p95 = 0 and gain = 1,000,000.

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
scheduled (`changed: false`), and the wait ends after about 8.66 s on both backends. The
toggles are Stage-only, and Preview isolation passes on both backends: Preview requested,
published, lastPass and caustic state are unchanged. The `noDielectric` G4 toggle gates are
skipped because no G4 pass exists. On the `noDielectric` control the recorded refusal detail is
`invalid-root-history: Root at index 94 failed closure validation.` on WebGPU and
`invalid-root-history: Root at index 125 failed closure validation.` on WebGL2; it is a root
history closure refusal, not a `non-passive-transport` refusal.

### Interaction bursts and telemetry

Each backend runs two 90-frame pose bursts (telemetry off, then on), each returning to the base
pose, then waits up to 120 s for a new final G3 pass.

| Measure | WebGPU | Forced WebGL2 |
| --- | --- | --- |
| rAF interval mean off / on | 16.614 / 16.511 ms | 17.667 / 17.626 ms |
| rAF median / p95 off | 16.7 / 17.4 ms (max 18.7) | 18.0 / 19.9 ms (max 20.6) |
| rAF median / p95 on | 16.7 / 17.2 ms (max 17.5) | 18.1 / 20.6 ms (max 23.2) |
| Frames over 33.4 ms off / on | 0 / 0 | 0 / 0 |
| Presented frames off (Stage / Preview) | 91 / 91 | 91 / 91 |
| Presented frames on (Stage / Preview) | 91 / 92 | 91 / 91 |
| Burst settle | timed out after 120,150 ms; no new pass | timed out after 120,162 ms; no new pass |
| Final state | Stage and Preview overlays hidden; Stage last pass 5.3 s and last presentation 3.0 s before burst end | Stage and Preview overlays hidden; Stage last pass 5.4 s and last presentation 3.3 s before burst end |
| Deltas after burst (presentation frames / finals / requested / cancelled / superseded) | 0 / 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 |

These are diagnostic baseline values from one session, not the WS5/WS7 matched responsiveness
result. The missing post-burst pass and hidden overlay do not depend on timing: no pass is
requested after the burst. The pre-existing `transport/stage.ts` defect records `endedFor`
when the initial pass finishes, hides the overlay during camera motion without clearing
`endedFor`, and then returns early forever when the pose returns to the exact base inputs.
**WS4a fixed this defect:** see `evidence/ws4a/` and [`ws4a-evidence.md`](ws4a-evidence.md).

| Telemetry window | WebGPU Stage | WebGPU Preview | WebGL2 Stage | WebGL2 Preview |
| --- | --- | --- | --- | --- |
| Baseline capacity events | 30 | 30 | 30 | 30 |
| Baseline coordinator events | 9,977 | 9,977 | 9,924 | 9,923 |
| Baseline caustic events | 6 (3 start, 3 withheld) | 6 | 6 (3 start, 3 withheld) | 6 |
| Post-burst capacity / coordinator / caustic | 2 / 3 / 0 | 2 / 3 / 0 | 2 / 3 / 0 | 2 / 3 / 0 |
| Dropped events (all streams, both windows) | 0 | 0 | 0 | 0 |

Baseline coordinator event kinds: WebGPU 3325 submitted, 3325 started, 3324 completed,
2 cancelled, 1 superseded; WebGL2 3307 submitted, 3307 started, 3306 completed, 3 cancelled,
1 superseded. Events carry producer, purpose, work kind and epoch attribution.

The mounted draw-path fault injection ran after the full capture while both overlays were
visible. On Stage and Preview and on both backends: the injection armed on the visible overlay
(`armed: true`), reached exactly one real overlay draw (`presentedFrames` delta 1), the
draw-path probe recorded exactly one wrong-epoch presentation (delta 1) with the injected stale
epoch against the current epoch, and the stale tile was suppressed with the overlay hidden
fail-closed (`shown: false`, `shownEpoch: null`). The DEV probe record was then restored to its
pre-injection value (`cleared: true`, wrong-epoch count 1 → 0) so later journeys and burst gates
measure production-path counts; those later gates remain at zero wrong-epoch presentations.

### Gates

| Backend | Gates | Passed | Failed |
| --- | ---: | ---: | ---: |
| WebGPU | 126 | 124 | 2 |
| Forced WebGL2 | 126 | 124 | 2 |
| **Total** | **252** | **248** | **4** |

The same two gates fail on each backend: `a new final G3 pass settled after the burst` and
`Stage overlay is shown after the interaction settle`. All other gates pass. They cover backend
identity, host readiness, drawing-buffer size, device indicators, camera and projection match
(including behind-camera rejection), generation consistency, G3 final/current/finite readback,
linear readback, D1 terms, epoch journeys, wrong-epoch counts, mounted draw-path fault
injection, Preview isolation for G4 toggles, telemetry, capacity/coordinator attribution,
floor hardware tier, clean tracked-source provenance and the G4 gate setting. The noDielectric
G4 gates are skipped while G4 is withheld.

### Visual witness

The contact sheets show the live production readbacks. The full scene shows the sunlit wall
patch, wood and stone floors, doorway, wall mirror, mirror sphere, clear glass orb, amber glass
block, brass cylinder and plinths. The `noDielectric` control removes the clear orb and amber
block. The sky edit at 9.6 local hour makes the rooms brighter and warmer. Fixed grading keeps
the interior dark relative to the sun patch. Preview graded captures show the door casing; the
Stage graded capture does not show it.

The full-scene graded frames also show coarse black-and-bright speckle in the clear glass orb.
The cause is recorded, not fixed in WS0: G3 rejects the whole pixel if any of its 64 samples is
not qualified (`uncertain-paths` or `shading-normal-leak`), so 7,325 of 8,538 (85.8%) WebGPU and
7,345 of 8,538 (86.0%) WebGL2 primary specular/dielectric pixels are withheld (unresolved).
Surviving high-radiance pixels alternate with alpha-0 holes over the dark raster. The G3
radiance diagnostic now normalizes on owned-pixel p95 (15.71 WebGPU / 14.50 WebGL2) instead of
the earlier all-pixel p95 = 0, so its distribution is meaningful; the graded speckle itself
remains a downstream visual-convergence defect. The sunlit west wall also clips heavily
(linear mean luminance about 4,384, peak above 20,900) against a dark interior. No WS0 denoiser
was added. The Stage 6b plan adds a G3 pixel-withholding/visual-convergence investigation and
gate to WS1/WS4 and graded-frame visual acceptance to WS7.

## Recorded baseline deficiencies and limits

**Historical WS0 note.** These are WS0 baseline conditions. WS1 now publishes the full G4
product and admitted casters (see [`ws1-evidence.md`](ws1-evidence.md)); items 1, 2 and 5 below
are retained as the WS0 baseline record. Strict WS1 mounted gates still fail for the WS8
receiver-family/U-store gap, receiver resolution and lifecycle/presentation defects.

1. **Dielectric scene withholds all G4.** The full exhibition reports caustic `withheld` with
   reason `ordinary-partition-unqualified` and labels `dielectric-caster-conditional`,
   `ordinary-partition-unqualified`. No G4 pass is published. This is the Stage 6a policy and a
   WS1 item.
2. **Metal-only control is refused in forward transport.** The `noDielectric` control reaches
   forward transport with two casters, four sources and zero roots, then reports `withheld` with
   reason `forward-commit-refused`. Labels include `forward-commit-refused`, `reach-cutoff`,
   `receiver-coarsened`, `relative-rgb-ledger`, `shadow-disabled`,
   `source-withheld:duplicate-source-id` and `untransported-sky`. The recorded refusal detail is
   `invalid-root-history: Root at index 94 failed closure validation.` on WebGPU and
   `invalid-root-history: Root at index 125 failed closure validation.` on WebGL2 (root-history
   closure validation in `measure-stage.ts`, not `non-passive-transport`).
   `source-withheld:duplicate-source-id` is also a pre-existing production defect: unnamed Sun
   and Moon directional lights share the key `DirectionalLight` in `diffuse/binding.ts`.
   Both remain recorded WS1/WS3 items.
3. **Return-to-base interaction burst leaves the overlay hidden.** After a 90-frame pose burst
   returns to the exact base pose, the runner observes no new final G3 pass within
   `G4_6B_BURST_SETTLE_MS` (120 s), no new requested/cancelled/superseded pass, and
   `shown: false` on Stage and Preview. The pre-existing production cause is in
   `transport/stage.ts`: `endedFor` is recorded when the initial pass finishes, `hide()` during
   camera motion does not clear `endedFor`, and returning to the exact base pose matches
   `inputs === endedFor` forever. Two gates fail on each backend: `a new final G3 pass settled
   after the burst` and `Stage overlay is shown after the interaction settle`. This is a recorded
   production deficiency for WS2/WS4/WS5 responsiveness work, not a WS0 harness fix.
   **Fixed by WS4a:** `endedFor` now clears on view changes and invalid-shown hides; the WS4a M2
   bundle (`evidence/ws4a/mounted.json`) schedules and settles a new final pass after the burst
   and passes 340/340 gates. The WS0 baseline report and evidence above remain unchanged.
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
   and finite, non-zero captures, but Chromium reports 516 console warnings: 2 WebGPU-unavailable
   fallback warnings at `load`, and 514
   `GL_INVALID_OPERATION: glCopyTexSubImage2D: Invalid copy texture format combination` warnings
   during `initial-settle`. A `WebGL2RenderingContext.prototype.copyTexSubImage2D` diagnostic
   recorded 4,182 calls over the run (first 40 sampled, all in `initial-settle`; none in the
   `collect-*` capture phases). The stack is `WebGLTextureUtils.copyFramebufferToTexture` →
   `WebGLBackend.copyFramebufferToTexture` → `WebGPURenderer.copyFramebufferToTexture` →
   `ViewportTextureNode.updateBefore` → `NodeFrame.updateBeforeNode`. This is Three.js
   transmission viewport-texture copying during production rendering, not the
   `CanvasCapture.svelte` FloatType linear capture target. It is handed to WS6/WS7. WebGPU
   reports two zero-index-count draw warnings at `load`, zero copy calls and no page errors.
8. **Visual baseline is judged on fixed grading, with a recorded G3 withholding defect.** The
   interior rooms remain dark relative to the sun patch in the fixed-exposure baseline captures.
   The full-scene graded glass orb shows coarse speckle at the 85.8%–86.0% G3 primary-pixel
   withholding rate; the radiance diagnostic p95 now uses owned pixels only. No WS0 denoiser is
   added. The withholding/visual-convergence investigation is handed to WS1/WS4 and graded-frame
   visual acceptance to WS7; owner visual acceptance remains WS7.
9. **Manual device qualification only.** There is no new mandatory external CI lane. The M2
   runbook is run by hand. Floor certification requires base Apple M2 (`Mac14,2`, `Mac14,7` or
   `Mac14,15`), chip exactly `Apple M2`, memory exactly `17179869184` bytes. `run-m2.sh`
   refuses above-floor hosts unconditionally; the manual `mounted.mjs` runner refuses them too,
   unless `G4_6B_ALLOW_ABOVE_FLOOR=1` marks a diagnostic run that is tagged
   `above-floor-or-unsupported` and fails the floor hardware-tier gate.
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
- **Draw-path epoch probe and mounted fault injection.** The shared probe now runs inside the
  overlay's real `onBeforeRender` with actual mesh visibility and bound texture epoch. The
  disconnected synthetic probe was removed. The replacement mounted fault injection arms one
  stale bound epoch while both full-scene overlays are visible, proves exactly one wrong draw is
  caught and hidden, then restores the probe wrong-epoch record so later production-path
  counters start from the pre-injection baseline.
- **G4 toggles are Stage-only with Preview isolation.** `toggleCausticAndObserve()` waits only
  for Stage to settle once G4 publishes and checks Preview pass state is unchanged;
  `previewCaustic` reads Preview state instead of Stage state.
- **Projection in-front test.** `CanvasCapture.projectWith` and `projectForPass` use
  `eye[2] < 0 && clip[3] > 0` for `inFront`, and `inside` includes `inFront`.
- **Honest G3 readback fields.** `g3Summary` reports `unresolved` and `withheldRatio` instead of
  the inverted `resolved` field, and p95 luminance / `previewGain` use owned pixels only.
- **DEV isolation.** The epoch probe, envelope fault hooks, world telemetry callbacks and
  `CanvasHost` presented-frame counters are behind `import.meta.env.DEV`; `notePresentation()`
  remains the production presentation signal.
- **Exact floor tier and provenance.** `run-m2.sh` and the runner classify `floor-m2-16gb` only
  for base Apple M2 with exactly 16 GiB, record hardware tier and git start/end provenance, and
  gate on clean tracked source (only evidence outputs may be dirty).
- **Runbook attribution corrected.** `noDielectric` `forward-commit-refused` is attributed to
  `invalid-root-history` closure validation, not `non-passive-transport`. WebGL2 copy warnings
  are attributed to production Three transmission viewport copies, not WS0 linear capture.

## WS2 navigation illumination evidence (2026-12-20)

WS2 ran through the production G3 stage frame hook, caustic controller, navigation controller,
optical client/coordinator/scene host/diffuse host, worker payload codec and receiver-bank install
contract on the worker-boundary fixture. The record is in `evidence/ws2-navigation-illumination.json`
and [`ws2-evidence.md`](ws2-evidence.md). Key results:

- Bank `g4g/a8ebf434/world:1:0:0:0/1` at `coarse|1` (10,496 bytes): 3 active sites, 16/16 mapped
  chart samples, 432 raw and return texels checked; the recorded stochastic fixture had zero
  mapped chart raw and zero production return (site lattice nonzero, `rawPeak = 0.73998`); a
  synthetic nonzero raw/return evaluation of the same qualified payload distinguished once from
  double multiplication on 48 channel values.
- Camera motion over 12 frames added 0 navigation, D1, G4 caustic or G3 trace requests and kept
  the installed bank unchanged. Display layout changes withdrew the old bank synchronously and
  installed the new layout from the same generation; a layout with no retained display rays
  withheld `stale-layout` with 0 bytes.
- Unknown generation, stale epoch and released generation withheld fail-closed. A non-caster
  edit withdrew the term on the first affected frame with 0 pending releases, and worker realm
  loss withdrew it on the crash frame.
- Focused tests: `stage-6b-ws2-production.test.ts` (4 tests); combined focused run 6 files / 48
  tests, architecture 281 tests, `npm run check` (0 errors), `npm run build` pass.
- **Limitations:** M2 hardware qualification did not run (WS6-measure holds exclusive access);
  booted-canvas live pixels remain WS1/WS7; WebGL2 obligations are superseded by the owner
  directive (not failed, deferred or passed); historical WebGL2 evidence is unchanged.

## WS4a lifecycle and reuse evidence (2026-12-19)

WS4a ran against clean tracked source commit `0bd11bca6` (reconciled on top of merged WS3
`455bdc395`) on the same floor M2 host. The bundle is in `evidence/ws4a/`; the detailed record,
dependency model, decisions, WS3 integration record and limitations are in
[`ws4a-evidence.md`](ws4a-evidence.md). Key results:

- **340/340 gates pass, 0 failures** on WebGPU and forced WebGL2. Both former baseline failures
  (`a new final G3 pass settled after the burst`, `Stage overlay is shown after the interaction
  settle`) pass: post-burst Stage final pass/overlay arrive 24,919/24,920 ms (WebGPU) and
  24,884/24,886 ms (WebGL2) after burst end, with 1 requested, 1 final and 0 cancelled/superseded.
- **G3 lifecycle observations:** all initial, `noDielectric`, sky-edit, interaction-hidden and
  interaction-settled Stage/Preview observations are final, epoch-current and explicitly labelled.
  Stage withheld ratios are 85.79% / 95.53% / 84.59% / 84.59% / 84.59% (WebGPU) and 86.03% /
  95.29% / 84.69% / 84.69% / 84.69% (WebGL2). **G3 withholding and graded-frame speckle remain
  open for WS1/WS7; WS4a does not claim their resolution.**
- **G4 caustic lifecycle in the browser:** starts 1 → 2 → 3 for initial → `noDielectric` → sky
  edit (one update per accepted source change), 0 starts during the interaction burst (3 → 3),
  0 published and 3 withheld outcomes (`ordinary-partition-unqualified`, `forward-commit-refused`,
  `ordinary-partition-unqualified`); observations report route `d1-coupled` and verified reusable
  refusal proofs. Final wrong-epoch presentations are 0/0 on both backends;
  mounted fault injection catches one stale draw and hides fail-closed. Booted-canvas G4
  publication is still withheld by the pre-existing dielectric/noDielectric refusals.
- **Production worker-path qualification:** `ws4a-qualification.json` records verified D1-transition
  reuse (starts/worker requests delta 0, presentation restored in 0.969 ms), receiver geometry
  reuse (8 reuses from 1 build) and eviction (2 builds, 1 invalidation, 1 release), studio/no-D1
  qualified readback with `explicit-no-d1` certificate, a real fog-only studio edit that
  invalidates `sources` through the shared resolver while reusing geometry, weather/remote-blocker/
  alpha arrival invalidation, repeated-frame/accepted-state-restore/scrub controller journeys,
  constrained-budget refusal reuse (`outcomeReused: 1`) with a verified reusable proof, cold
  replay bit parity in the focused fresh-module test and two-source gain invalidation. The UI
  Save/Escape/Undo/Redo actions are not mounted in this harness; the journeys model those states
  through repeated frames, capture loss/re-accept and source edits.
- **Review-blocker fixes in the M2 bundle:** the sky-edit and interaction caches show
  `builds 1, reuses 0, invalidations 1, releases 1`, `residentBytesModeled: 0` and
  `residentKey: null` on both backends. Coarsened receiver geometry uses the requested budget as
  its key and reuses across shading/source edits; `failed` and worker-side `cancelled` outcomes
  clear the key and wait on `retryAfter` instead of becoming retained refusals.
- **Pinned baseline comparison (`0d4d41312` vs `0bd11bca6`, three alternating probe runs):**
  D1 transition time-to-valid median 324.2 ms → 0.304 ms (−99.91%, starts/published/requests
  +1 → 0); eight shading edits receiver timings 531.1 ms → 53.96 ms (−89.84%; 8 → 1 geometry
  builds, 8 reuses); total shading latency 2,474 ms → 1,869 ms (−24.45%). Single-session
  diagnostic, not a paired WS5/WS7 responsiveness claim.

## WS1 dielectric partition evidence (2026-12-21)

WS1 ran on the floor M2 host at clean source commit `03fb21623` on branch
`feat/g4-stage-6b-ws1-dielectric-partition`. The bundle is in `evidence/ws1/`; the full
record, gate list, reference numbers and remaining limitations are in
[`ws1-evidence.md`](ws1-evidence.md). Key results:

- **Gates:** 222/249 pass, 27 fail, exit 1. No gate was weakened.
- **Full scene:** G4 status `published` (route `d1-coupled`, 9 admitted casters, 6 sources,
  196,608 roots, 48,960 slices, 0.5 m coarsened receiver cells, total 530,485.8 ms, ledger
  peak CPU 181.1 MB under the 320 MiB ceiling). G3 Stage 621,241.8 ms / Preview 629,972.4 ms,
  143,988 owned / 0 unresolved at 64 spp.
- **G4 qualification:** Stage 744 qualified / 143,244 refused; Preview 780 qualified /
  143,208 refused; `retainedQ` and `explicitU` both zero; additive error 0. Labels include
  `explicit-u-store-absent`, `missing-response:u-response-unavailable` and
  `missing-response:unsupported-response-family`.
- **Controls and journeys:** G4 OFF/ON both schedule and settle, but matched G4 ON Stage linear
  mean luminance is 157.89 vs 4,428.21 OFF, so the positive-radiance gate fails. Sky edit
  publishes a first-valid 24,576-root update; sky-gain starts two updates and is superseded;
  weather/fog starts none and times out. The interaction burst leaves the overlay hidden with
  no new final pass and empty post-burst telemetry.
- **Independent references:** W5a NRMS 0.968%, p95 1.658%, flux 0.810%; W5b sealed ratio 0
  (≤1%); W6a production rough-sheet NRMS 2.50%, p95 5.72%, flux 0.04%, total flux 0.40%; solid
  slab NRMS 2.49%, p95 5.20%, flux 0.03%. The historical straight comparator fails at NRMS
  29.80%, p95 67.52%.
- **WS5 policy unchanged:** `OPTICAL_FLOOR_POLICY` remains `provisional-pre-measurement`; the
  16 ms raw-field watchdog exception passed to WS6-correct, which
  [closed it](./ws6-correct/README.md#browser-qualification-2026-12-22). Integrated verification is
  in WS7.

## Evidence bundle

`docs/qa/g4-stage-6b/evidence/` contains the recorded WS0 baseline M2 run (the WS4a bundle is in
`evidence/ws4a/` and the WS1 bundle is in `evidence/ws1/`):

- `run-environment.txt` — host model, chip, physical memory, `hardware_tier`,
  `floor_memory_requirement_bytes`, OS, kernel, Node version, git commit and branch,
  `worktree_dirty` and `tracked_source_dirty`.
- `mounted.json` — structured report: contract with exact hardware classification and git
  start/end provenance, backend rows, all gates and failures, startup, initial settle,
  full/noDielectric/skyEdit readbacks and journeys (including `unresolved` and `withheldRatio`),
  owned-pixel p95 and `previewGain`, camera projection probes, mounted draw-path epoch fault
  injection, matched controls with Preview isolation, interaction bursts, telemetry summaries,
  device indicators, baseline caustic outcomes and refusal details, `warningDiagnostics` by
  phase and `webglCopyDiagnostics` stack samples.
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

The committed `evidence/` directory is the historical WS0 bundle. Pass a new output directory
(such as `/tmp/g4-6b-webgpu`) to `run-m2.sh` so historical evidence is not overwritten.

## Reproduction

Run the full floor-tier evidence pass from the repo root (about 10–30 minutes while G4 is
withheld; the WS1 G4 composition run took about 2 h 05 min with the default 20-minute settle
timeout). Commit source changes first: the runner gates on clean tracked source, so only
evidence outputs may be dirty at the end of the run.

```sh
docs/qa/g4-stage-6b/run-m2.sh
```

Run WebGPU into a scratch directory:

```sh
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs /tmp/g4-6b-webgpu webgpu
G4_6B_SETTLE_MS=1200000 G4_6B_BURST_FRAMES=90 \
  node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs /tmp/g4-6b-webgpu webgpu
```

A non-`webgpu` argument exits with status 2 and reason `webgpu-required`. The historical
WebGL2 evidence bundle stays committed and is not regenerated.

Run the automated checks:

```sh
npm run check
npm run check:docs
npx vitest run --mode arch apps/editor/tests/arch
cd apps/editor && npx vitest run tests/e2e/g4-stage-6b/exhibition.test.ts
```

See [`runbook.md`](runbook.md) for the full procedure and result interpretation.
