# G4 Stage 3c mounted recovery · qualification evidence

**Status: implementation complete, bounded review corrections applied, and witnessed on real mounted WebGPU (Metal) and forced WebGL2; owner visual acceptance pending.**
This package closes the production integration, fail-closed `reflectanceMatches` guard, and mounted visual qualification obligations deferred from Stage 3c (PR #619). It does not reopen Stage 4c (PR #620) CPU visual qualification or accepted representation decisions, and does not expand into 5c, 6a or 6b.

## Files

| File | Contents |
| --- | --- |
| `webgpu-contact-sheet.png` | 16 mounted Cabinet frames on real WebGPU (Metal) across 4 sections: 2×2 Primary caustic convergence (`64×48 @ 2`, `64×48 @ 32`, `256×192 @ 32` ON/OFF), linear `ON − OFF` delta + overhead floor + Mirror ON/OFF, Straight-pane blue transmission ON/OFF + foreground slat + indirect oblique, and Remote D1 bounce (+4 EV ON/OFF) + Mixed Q/U + G4-enabled detached Preview. |
| `webgl2-contact-sheet.png` | Matched 16 mounted Cabinet frames on forced WebGL2 (`navigator.gpu` disabled; `WebGPURenderer` WebGL2 backend compiling GLSL; Primary high-res parity at `128×96 @ 16 spp`). |
| `mounted.json` | Complete live D1 reflectance/closure/bounce attribution, real `<WorldReflectionScope {caustic}>` seam telemetry, 2×2 Primary convergence & independent CPU Snell/Fresnel reference comparison, matched ON/OFF deltas, additive attribution errors, fractional boundary counts, device sampler limits, invalidation/fallback/refusal/Preview-isolation/Preview-G4-enabled/dispose results, and zero console/shader errors for both backends. |

## Reproducible owner-facing command (repo root)

```sh
node apps/editor/tests/e2e/g4-stage-3c/mounted.mjs docs/qa/g4-stage-3c-recovery webgpu webgl2
```

Focused and architecture verification:

```sh
npx vitest run --mode fast apps/editor/tests/lib/render/g4/stage-3c-recovery.test.ts apps/editor/tests/lib/render/g4/stage-3c-composition-policy.test.ts apps/editor/tests/lib/render/g4/stage-3c-publication.test.ts apps/editor/tests/lib/render/g4/stage-3c-host-stage.test.ts apps/editor/tests/lib/render/g4/stage-3a-d1-coupling.test.ts apps/editor/tests/lib/render/g4/stage-3a-v1-pipeline.test.ts apps/editor/tests/lib/render/diffuse/d1-retention.test.ts apps/editor/tests/lib/render/transport/
npx vitest run --mode arch apps/editor/tests/arch
```

## Production & harness changes in this bounded correction

1. **Fail-closed `reflectanceMatches` (`transport/host.ts`, `stage-3c-recovery.test.ts`):**
   - Any active diffuse shading entry (`rho` non-zero) absent from D1's published reflectance table now returns `false` and triggers `closure-reflectance-mismatch` rather than silently accepting a zero-exitance closure. Zero-rho entries (occluders, mirrors, dielectric solids, thin panes) remain permitted when omitted.
   - Focused regression test verifies both the mismatch refusal and the matched active-diffuse-only pass.
2. **Indexed immutable Q lookup (`g4/q-receiver.ts`):**
   - `createCausticQProvider` validates the header once at construction (while still re-checking `config.isLive()` per hit) and indexes bindings by `(instancePath, side)`, cached drawable UUID, and leaf cells by chart group key with bounds pre-check so `256×192 @ 32 spp` runs without per-hit JSON parsing or linear cell scans. `queryCausticQAtHit` remains unchanged.
3. **Actual Cabinet live D1 reflectance, closure, and bounce (`tests/e2e/g4-stage-3c/CabinetProbe.svelte`):**
   - Fixed the `ordinaryMaxExitance === 0` bug by passing the actual Cabinet material reflectance table keyed by `material.uuid` to `DiffuseHost` (and `OpticalMaterial.id` to `buildCausticPublication` / `createCausticQProvider`).
   - D1 runs on the diffuse/occluder/mirror/pane subset (excluding the dielectric sphere, because D1's diffuse-only `incident` query returns `uncertain-rays` on dielectric solids), yielding **`combinedQuality: 'qualified'`, `combinedLabels: []`**, `readbackQualified: true`, `ordinaryMaxExitance: 1.96082`, `ordinarySumExitance: 60.6669`, `combinedSumExitance: 60.9528`, `maxPatchIncrease: 0.120425`, and `maxBounceExitance: 0.00103835`.
   - The live `DiffuseHost` readback (`ordinaryBaselineResult` + `buildCausticWorldReadback`) is wired directly into the mounted `activeRequest` (never discarded).
4. **Real `<WorldReflectionScope {caustic}>` binding seam (`mounted.ts`, `MountedCabinet.svelte`, `CabinetProbe.svelte`):**
   - Replaced the dummy `read: () => null` source with a live reactive `CausticStageSource` controller passed into `<WorldReflectionScope {caustic}>`.
   - `runScopeSeamTest()` unpauses the scope's production `provideG3Stage` (with `CabinetProbe`'s local stage hidden) and verifies `caustic.read()` polling (`1223 / 1197` non-null reads), real `g4-caustic-publication:*` CPU lease admission (`1,364,182 B`) on `owner.opticalCapacity`, and synchronous release on `lens-removed` / clear.
   - Controlled `DiffuseHost`-closed captures (`closure: true`, custom resolution/spp) run with `previewing={true}` on the scope so the two stages never fight or double-draw.
5. **Real Snell/Fresnel curved-sphere & blue straight-pane caustic field (`cabinet-caustics.ts`):**
   - Replaced the synthetic 8-point `stage-3a-v1-harness` floor field with real 3D Snell + exact unpolarized Fresnel ray tracing through the Cabinet's actual curved glass sphere (`r = 0.42 m`, `IOR = 1.5`, `roughness = 0.04`) and incoherent two-interface Fresnel transmission through the blue straight thin pane (`#6aa9ff`), accumulated onto refined V1 floor sub-cells (`0.10 m` under sphere caustic, `0.25 m` under straight pane) and conservatively restricted onto D1's `patch: 1` exchange patches.
   - Shared directional key light (`CABINET_SUN_DIR = normalize([0.38, 0.87, -0.31])`, `irradiance = [3.6, 3.4, 3.05]`) and dim uniform sky fill (`0.05`) match across raster, D1, G3, G4, and the independent CPU Snell/Fresnel reference.

## Mounted Cabinet results (`mounted.json`, exit code 0, `failures: []`)

Both backends executed on real headless Chromium with hardware WebGPU on Metal (25 features; `maxSampledTexturesPerShaderStage: 48`, `maxSamplersPerShaderStage: 16`, `maxTextureDimension2D: 8192`) and forced WebGL2 (`navigator.gpu` disabled). Console errors: **0** on both backends. Shader issues: **0** on both backends.

### Live D1 & real `<WorldReflectionScope {caustic}>` seam (both backends)

- **Live D1:** 60 patches, `ordinaryStatus: converged`, `combinedStatus: converged`, **`combinedQuality: qualified`**, `combinedLabels: []`, `readbackOk: true`, `readbackQualified: true`, `ordinaryMaxExitance: 1.96082`, `ordinarySumExitance: 60.6669`, `combinedSumExitance: 60.9528`, `maxPatchIncrease: 0.120425`, `maxBounceExitance: 0.00103835`, `d1MemoryRetained: 263781 B`, `d1MemoryCaustic: 2904 B`, `d1MemoryPeak: 287578 B`.
- **Real `<WorldReflectionScope {caustic}>` seam:** `readsDelta / nonNullReadsDelta`: `1223 / 1223` (WebGPU) and `1197 / 1197` (WebGL2); `sawG4CapacityOwner: true` (`g4-caustic-publication:*`, `peakCpuWhileActive: 1364182 B`); `afterInvalidateHasG4Owner: false`; `afterClearCapacityUsed: { gpu: 0, cpu: 0 }`.

### 2×2 Primary caustic convergence & independent CPU Snell/Fresnel reference (EV 0, `spatial-v1`)

| Run | Owned (OFF) | Qual / Owned | `retainedQ` | Max add err | Δ vs OFF (max / mean) | Lin Δ max / mean |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WebGPU `64×48 @ 2 spp` ON | 2502 | — | 173.576 | 8.88e−16 | — | — |
| WebGPU `64×48 @ 32 spp` ON | 2502 | — | 170.262 | 5.33e−15 | — | — |
| WebGPU `256×192 @ 32 spp` ON vs OFF | 39463 (10648) | 38887/39463 | 2838.99 | 7.11e−15 | 168 / 16.23 | 10.14 / 0.1961 |
| WebGL2 `64×48 @ 2 spp` ON | 2502 | — | 158.061 | 1.78e−15 | — | — |
| WebGL2 `64×48 @ 32 spp` ON | 2502 | — | 175.676 | 2.66e−15 | — | — |
| WebGL2 `128×96 @ 16 spp` ON vs OFF | 9913 (2703) | 9808/9913 | 721.75 | 2.66e−15 | 188 / 16.72 | 9.985 / 0.1958 |

Independent CPU Snell/Fresnel reference (`180×180 = 32,400` offset-stratified rays, `24,398` hits, centroid `[1.1646, 1.1995]`, RMS radius `0.0910 m`, FWHM radius `0.0565 m`, integrated flux luminance `1.5473`):

| Backend | Mounted centroid | Centroid err | Mounted RMS r | Mounted FWHM r | Mounted visible flux | Flux rel err |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| WebGPU (`256×192 @ 32`) | `[1.1524, 1.2408]` | **0.0431 m** | **0.0893 m** (1.9%) | 0.0880 m | 0.9299 | 39.9% (sphere occlusion) |
| WebGL2 (`128×96 @ 16`) | `[1.1517, 1.2412]` | **0.0436 m** | **0.0894 m** (1.8%) | 0.0792 m | 0.9405 | 39.2% (sphere occlusion) |

The ~39% lower integrated flux relative to the full analytic floor flux is geometric: from the Primary camera's oblique view, the glass sphere itself occludes the rear portion of the floor caustic spot (visible directly in the `Primary linear (ON − OFF) × 0.25` panel). FWHM is slightly widened by the `0.10 m` floor sub-cell bin size.

### Other mounted optical witnesses (`webgpu` / `webgl2`)

| Witness | Res @ spp | Owned (OFF) | Qual / Owned | Frac / FG / SB | `retainedQ` | `explicitU` | Δ vs OFF (max / mean) |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: |
| Diffuse floor overhead | `128×96 @ 16` | 12288 | 12045 / 12014 | 0 / 0 / 0 | 4206.6 / 4231.2 | 0 | — |
| Mirror reflection | `160×120 @ 16` | 8699 (5971) | 8585 / 8579 | 278 / 0 / 181 | 18.63 / 19.12 | 0 | 159/3.33 · 152/3.38 |
| Straight-pane blue | `128×96 @ 16` | 11965 (11971) | 11965 / 11965 | 6 / 10 / 8 | 1332.5 / 1330.2 | 0 | 113/9.85 · 113/9.81 |
| Foreground slat | `128×96 @ 16` | 10137 | 10137 / 10137 | 39 / 49 / 50 | 1450.2 / 1448.5 | 0 | — |
| Indirect oblique | `128×96 @ 16` | 7518 (2720) | 7426 / 7442 | 170 / 0 / 67 | 786.71 / 786.83 | 0 | — |
| Remote D1 bounce (+4 EV) | `128×96 @ 16` | 10810 | 10772 / 10769 | 54 / 0 / 70 | 36.08 / 36.67 | 0 | 215/35.73 · 215/35.73 |
| Mixed Q/U (`declared-stage-3c-fixture`) | `128×96 @ 16` | 10056 (3335) | 9950 / 9950 | 200 / 0 / 90 | 917.26 / 914.90 | 900.31 / 901.35 | — |

- **Remote bounce witness (`d1-fixture:1` shadowed `+Z` face, `L·n = −0.31 < 0`, both backends):** `localExitance = [0, 0, 0]`, `bounceExitance = [0.00078673, 0.00091641, 0.0010383]`, `radiance = [0.00025042, 0.0002917, 0.00033052]`.
- **Mixed Q/U U-event source:** **Declared Stage 3c U-receiver fixture** (`uEventSource: 'declared-stage-3c-fixture'`) on the Cabinet box (`coupled-dielectric-diffuse`, warm amber `[1.0, 0.56, 0.16]`), paired with the real Snell/Fresnel sphere caustic Q field on the Lambert floor. The U events are explicitly NOT claimed to originate from the sphere caustic light path.

### Lifecycle, refusal, fallback, Preview isolation & G4-enabled Preview (identical on both backends)

- **Lens removal & roughness edits:** immediate `state: invalid`, `overlayVisible: false`, `textureBytes: 0`, `ghostFrames: 0`, `capacity.used: { gpu: 0, cpu: 0 }`, `leases: 0`.
- **No-D1 fallback:** `noD1: true`, `closureMiss: true`, `qualified: false`.
- **Refused GPU overlay (`gpu: 64`):** `state: withheld`, `reason: allocation-refused`, `immediateOverlayVisible: false`, `immediateTextureBytes: 0`, `causticOverlayBytes: 0`, `installDelta: 1` (zero retry loop), `fallbackHasG4: false`, `capacity.used: { gpu: 0, cpu: 0 }`.
- **Detached Preview (isolated, no `caustic` prop):** `scopeCausticBound: false`, `overlayVisible: false`, `textureBytes: 0`, `capacityUsed: { gpu: 0, cpu: 0 }`, `markLayerBit: 16`, `isolatedFromStage: true`.
- **Detached Preview (G4 enabled, opt-in):** `scopeCausticBound: true`, `96×72 @ 8 spp`, `retainedQ: 389.543` (WebGPU) / `383.15` (WebGL2), `maxAdditiveError: 1.78e−15`, invalidates on `lens-removed` (`textureBytes: 0, ghostFrames: 0`), disposes cleanly (`overlayVisible: false, textureBytes: 0, capacityUsed: { gpu: 0, cpu: 0 }, leases: 0`).
- **Stage & isolated Preview dispose:** `overlayVisible: false`, `textureBytes: 0`, `capacityUsed: { gpu: 0, cpu: 0 }`, `leases: 0`.

## Obligations & residual limitations

| Status | Scope |
| --- | --- |
| **Implemented** | Fail-closed `reflectanceMatches` guard; indexed immutable Q lookup in `createCausticQProvider`; live `DiffuseHost` caustic request with ordinary-only `closure()` and reuse; refused-overlay retry suppression; runtime `filterFractionalComposition` & `tileReplacesRasterSuffix`; mounted Cabinet Stage/Preview harness with real `<WorldReflectionScope {caustic}>` seam, Snell/Fresnel caustic field, 2×2 Primary convergence, and independent CPU reference. |
| **Witnessed** | Unit, focused Stage 3c/3a/D1/transport, arch, and real mounted WebGPU (Metal) + forced WebGL2 Cabinet contact sheets with zero console/shader errors. |
| **Owner acceptance pending** | Visual/editorial acceptance of the regenerated mounted Cabinet contact sheets before merging PR #621. |

Residual limitations (explicitly recorded):
1. D1 runs on the diffuse/occluder/mirror/pane subset of the Cabinet (excluding the dielectric sphere) because D1's diffuse-only `incident` query returns `uncertain-rays` on dielectric solids; G3/G4 transport includes the full Cabinet with the sphere.
2. `provideG3Stage` sets `closure: false` for non-geographic punctual skies (`sky === null`), so the real `<WorldReflectionScope {caustic}>` seam witness verifies polling, capacity lease admission, invalidation, and retirement directly while controlled `DiffuseHost`-closed (`closure: true`) captures run via `CabinetProbe`'s local `createG3Stage` with `previewing={true}` on the scope so the two stages never overlap.
3. On `remote-bounce` (+4 EV), G4 OFF leaves the diffuse `+Z` box face to the raster (flat grey matching `AmbientLight`), whereas G4 ON owns the face with G3 + D1 closure + remote bounce (`localExitance: 0`, `bounceExitance > 0`, warm bounce + MC noise).
4. Mixed Q/U's amber box U events come from a declared Stage 3c U-receiver fixture (`uEventSource: 'declared-stage-3c-fixture'`), not a shared sphere caustic path.
5. Small counts of grazing curved-glass / secondary-bounce pixels hit the fail-closed `shading-leak` check and remain honestly labelled `refused-path` (`coverage.qualified: false`).
6. WebGPU runs `256×192 @ 32 spp` for the Primary high-res witness; forced WebGL2 runs `128×96 @ 16 spp` for parity (`centroidErrorM: 0.0431 m` vs `0.0436 m`, `rmsRadiusM: 0.0893 m` vs `0.0894 m`).
7. G4 remains strictly opt-in; production defaults, `PRODUCTION_DIFFUSE_OPTIONS`, authored schemas, and UI controls are unchanged.
