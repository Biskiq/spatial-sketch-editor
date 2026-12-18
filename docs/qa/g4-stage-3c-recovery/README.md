# G4 Stage 3c mounted recovery · qualification evidence

**Status: implementation complete and witnessed on real mounted WebGPU (Metal) and forced WebGL2; owner acceptance pending.**
This package closes the production integration and mounted visual qualification obligations deferred from Stage 3c (PR #619). It does not reopen Stage 4c (PR #620) CPU visual qualification or accepted representation decisions, and does not expand into 5c, 6a or 6b.

## Files

| File | Contents |
| --- | --- |
| `webgpu-contact-sheet.png` | 11 mounted Cabinet frames rendered by the real production `<CanvasHost>` + `<WorldReflectionScope>` on WebGPU (Metal), `64×48` trace tile scaled via `LinearFilter` onto `640×480` canvas at shared exposure EV 0 (EV +4 display-only for remote D1 bounce). |
| `webgl2-contact-sheet.png` | Matched 11 mounted Cabinet frames on forced WebGL2 (`navigator.gpu` disabled; `WebGPURenderer` WebGL2 backend compiling GLSL). |
| `mounted.json` | Complete matched metrics, pixel deltas, additive attribution errors, fractional boundary counts, device sampler limits, live D1 memory and ordinary-closure checks, invalidation/refusal/dispose transitions, and zero console/shader errors for both backends. |

## Reproducible owner-facing command (repo root)

```sh
node apps/editor/tests/e2e/g4-stage-3c/mounted.mjs docs/qa/g4-stage-3c-recovery webgpu webgl2
```

Focused and architecture verification:

```sh
npx vitest run --mode fast apps/editor/tests/lib/render/g4/stage-3c-recovery.test.ts apps/editor/tests/lib/render/g4/stage-3c-composition-policy.test.ts apps/editor/tests/lib/render/g4/stage-3c-publication.test.ts apps/editor/tests/lib/render/g4/stage-3c-host-stage.test.ts apps/editor/tests/lib/render/g4/stage-3a-d1-coupling.test.ts apps/editor/tests/lib/render/g4/stage-3a-v1-pipeline.test.ts apps/editor/tests/lib/render/diffuse/d1-retention.test.ts
npx vitest run --mode arch apps/editor/tests/arch
```

## Production integration completed (implemented & witnessed)

1. **Live `DiffuseHost` + Stage 3a `DiffuseCausticRequest` (`diffuse/engine-types.ts`, `diffuse/engine.ts`, `diffuse/host.ts`):**
   - `DiffuseJob.caustic` forwards the Stage 3a Q-only caustic RHS to the single D1 engine.
   - Opt-in `retainOrdinaryClosure` (set by `DiffuseHost` when `job.caustic` is supplied) retains the ordinary-only solution `B_ordinary` alongside the combined solve `B_combined` on the same frozen operator.
   - `DiffuseHost.closure()` **always returns `B_ordinary / π`**, never `B_combined / π`, preventing caustic bounce double-counting in ordinary G3.
   - Caustic-only RHS edits reuse the cached ordinary solve (`ordinary.reused === true`) with zero extra ordinary solve; turning caustic off clears the cache and returns to ordinary bytes.
   - `ordinaryBaselineResult(publication)` materializes the matched ordinary baseline from a single `DiffuseHost.run()` call for `buildCausticWorldReadback`.
   - Retained ordinary closure bytes are charged honestly to `work.memory.retained`, `work.memory.peak` and `work.retainedBytes` (and excluded from `resultTransfers`). Standalone Stage 3a tests without `retainOrdinaryClosure` retain exact unchanged memory accounting.
2. **Refused GPU overlay retry-loop prevention (`g4/publication-binding.ts`, `transport/stage.ts`):**
   - A publication generation whose overlay bytes are refused (`allocation-refused`) records its `(version, width, height)` key and is not repeatedly re-installed on subsequent frames.
   - The key clears when the request becomes absent/invalid, dependencies change, the viewport resizes, or the binding is cleared/released.
   - `stage.ts` also calls `tile.clear()` when `reportOverlayBytes` returns `false`, guaranteeing zero retained GPU texture bytes.
3. **Boundary-aware fractional composition & foreground occlusion (`transport/host.ts`):**
   - When G4 is active, `findOwnedPixels` records per-probe hit metadata on boundary pixels and routes them through `filterFractionalComposition` (excluding foreground occluders and cross-surface boundaries without renormalizing alpha) and `tileReplacesRasterSuffix`.
   - `radiance` writes un-premultiplied RGB with unrenormalized coverage `alpha` so `overlay.ts` premultiplies once on half-float upload; `g4.channels` stores the exact premultiplied linear terms satisfying `ordinary + retainedQ + explicitU === combined` within `1e-12`.
   - Ordinary G3 (`job.caustic === undefined`) stays bit-identical with binary ownership and zero fractional overhead.
4. **Genuine mixed Q/U optical path witness (`stage-3c-recovery.test.ts`, `CabinetProbe.svelte`):**
   - Cabinet `box` uses `coupled-dielectric-diffuse` with a registered `UReceiverStore` bound to its V1 `s1-chart` leaves while `floor` stays `lambert-uncoupled` Q.
   - Both `retainedQ > 0` and `explicitU > 0` are composed in a single real publication and `createTraceHost` pass (and round-trip cleanly across `encodePackedPayload` / `decodePayload`).

## Mounted Cabinet results (`mounted.json`, exit code 0, `failures: []`)

Both backends executed on real headless Chromium with hardware WebGPU on Metal (25 features; `maxSampledTexturesPerShaderStage: 48`, `maxSamplersPerShaderStage: 16`, `maxTextureDimension2D: 8192`) and forced WebGL2 (`navigator.gpu` disabled). Console errors: **0** on both backends. Shader issues: **0** on both backends.

Live D1 on mounted Cabinet (both backends): 56 patches, `ordinaryStatus: converged`, `combinedStatus: converged`, `causticStatus: qualified`, `readbackOk: true`, `ordinaryMaxExitance: 0`, `combinedMaxExitance: 0.08`, `d1MemoryRetained: 126780 B`, `d1MemoryCaustic: 2712 B`, `d1MemoryPeak: 166152 B`.

### WebGPU (actual backend: `webgpu`)

| Witness | Owned px (off) | Qual / Owned | `cov.qualified` | Max add err | Frac px | FG / SB excl | `retainedQ` | `explicitU` | Δ vs OFF (max / mean) |
| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Primary (curved glass, EV 0) | 2069 (636) | 2060/2069 | `false` | 4.44e−16 | 102 | 0 / 42 | 64.128 | 0 | 180 / 36.61 |
| Diffuse floor (EV 0) | 3072 (0) | 3071/3072 | `false` | 2.22e−16 | 0 | 0 / 0 | 86.970 | 0 | 110 / 71.86 |
| Straight pane (EV 0) | 2923 | 2923/2923 | `true` | 4.44e−16 | 7 | 11 / 32 | 212.954 | 0 | — |
| Foreground slat (EV 0) | 2549 | 2549/2549 | `true` | 4.44e−16 | 29 | 45 / 22 | 206.636 | 0 | — |
| Mirror (EV 0) | 716 | 716/716 | `true` | 2.22e−16 | 91 | 0 / 62 | 23.405 | 0 | — |
| Indirect view (EV 0) | 1079 | 1077/1079 | `false` | 4.44e−16 | 67 | 0 / 47 | 29.887 | 0 | — |
| Remote D1 bounce (EV +4) | 3072 | 3068/3072 | `false` | 2.22e−16 | 0 | 0 / 0 | 16.722 | 0 | 206 / 6.97 |
| Mixed Q/U (box U + floor Q, EV 0) | 2483 | 2471/2483 | `false` | 4.44e−16 | 82 | 0 / 26 | 48.880 | 469.396 | — |

### Forced WebGL2 (actual backend: `webgl2`)

| Witness | Owned px (off) | Qual / Owned | `cov.qualified` | Max add err | Frac px | FG / SB excl | `retainedQ` | `explicitU` | Δ vs OFF (max / mean) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Primary (curved glass, EV 0) | 2069 (636) | 2059/2069 | `false` | 4.44e−16 | 102 | 0 / 42 | 64.028 | 0 | 137 / 37.59 |
| Diffuse floor (EV 0) | 3072 (0) | 3072/3072 | `true` | 2.22e−16 | 0 | 0 / 0 | 86.976 | 0 | 120 / 72.75 |
| Straight pane (EV 0) | 2923 | 2923/2923 | `true` | 4.44e−16 | 7 | 11 / 32 | 214.662 | 0 | — |
| Foreground slat (EV 0) | 2549 | 2549/2549 | `true` | 4.44e−16 | 29 | 45 / 22 | 206.666 | 0 | — |
| Mirror (EV 0) | 716 | 716/716 | `true` | 4.44e−16 | 91 | 0 / 62 | 23.816 | 0 | — |
| Indirect view (EV 0) | 1079 | 1073/1079 | `false` | 4.44e−16 | 67 | 0 / 47 | 29.359 | 0 | — |
| Remote D1 bounce (EV +4) | 3072 | 3069/3072 | `false` | 2.22e−16 | 0 | 0 / 0 | 16.715 | 0 | 206 / 6.95 |
| Mixed Q/U (box U + floor Q, EV 0) | 2483 | 2477/2483 | `false` | 4.44e−16 | 82 | 0 / 26 | 47.178 | 467.899 | — |

Remote bounce witness (`d1-fixture:1`, both backends): `localExitance = [0, 0, 0]`, `bounceExitance = [0.0056229, 0.0056229, 0.0056229]`, `radiance = [0.0017898, 0.0017898, 0.0017898]`.

### Lifecycle, refusal, fallback and isolation (identical on both backends)

- **Lens removal (`lens-removed`) & roughness edit (`roughness-changed`):** immediate `state: invalid`, `overlayVisible: false`, `textureBytes: 0`, `ghostFrames: 0`, `capacity.used: { gpu: 0, cpu: 0 }`, `leases: 0`.
- **No-D1 fallback:** `noD1: true`, `closureMiss: true`, `qualified: false`, explicit labels `no-d1`, `closure-miss`, `closure-unavailable`, `qualified-false`, `traced-indirect`.
- **Refused GPU overlay (`gpu: 64`):** `state: withheld`, `reason: allocation-refused`, `immediateOverlayVisible: false`, `immediateTextureBytes: 0`, `causticOverlayBytes: 0`, `installDelta: 1` (no retry loop across 6 extra frames), graceful ordinary-only fallback (`fallbackOrdinaryShown: true`, `fallbackHasG4: false`), `capacity.used: { gpu: 0, cpu: 0 }`.
- **Detached Preview isolation:** `<WorldReflectionScope>` mounts with `scopeCausticBound: false`, independent overlay UUID (`isolatedFromStage: true`), `overlayVisible: false`, `textureBytes: 0`, `capacity.used.gpu: 0`, Experience/style mark layer bit preserved (`16`).
- **Dispose / retirement:** `overlayVisible: false`, `textureBytes: 0`, `capacity.used: { gpu: 0, cpu: 0 }`, `leases: 0` on both Stage and Preview.

## Obligations & residual limitations

| Status | Scope |
| --- | --- |
| **Implemented** | Live `DiffuseHost` caustic request with ordinary-only `closure()` and reuse; refused-overlay retry suppression; runtime `filterFractionalComposition` & `tileReplacesRasterSuffix` in `transport/host.ts`; mounted Cabinet Stage/Preview qualification harness (`tests/e2e/g4-stage-3c/mounted.mjs`). |
| **Witnessed** | All 6 new `stage-3c-recovery.test.ts` checks; all existing Stage 3a/3c/D1 tests; real mounted WebGPU (Metal) and forced WebGL2 Cabinet contact sheets with zero console/shader errors, matched controls, remote bounce, foreground occlusion, mixed Q/U, invalidation, refusal, Preview isolation, marks preservation and teardown. |
| **Owner acceptance pending** | Visual/editorial acceptance of the mounted Cabinet renders and the Stage 4c U1/U3/U4 dispositions (unchanged by this PR). |

Residual limitations (explicitly recorded, not hidden):
1. Mounted trace tiles run at `64×48`, `2 spp` for fast deterministic interactive qualification; Monte Carlo noise is visible on sky-lit diffuse surfaces (this is not a final-convergence benchmark or Grand Hall acceptance render).
2. A small number of grazing curved-glass / secondary-bounce pixels (e.g., 1/3072 on WebGPU `diffuseFloor`, 9–10/2069 on `primary`, 6–12/2483 on `mixedQU`) hit the fail-closed `shading-leak` check and are honestly labelled `refused-path` (`coverage.qualified: false`) rather than silently qualified. Note WebGPU (`[0, 1]` clip depth) and WebGL2 (`[-1, 1]` clip depth) produce slightly different projection matrices and thus different per-pixel RNG seeds.
3. Because `provideG3Stage` sets `closure: false` for non-geographic punctual skies, the mounted harness exercises both the real `<WorldReflectionScope {caustic}>` prop binding AND the live `DiffuseHost` + ordinary-only `closure()` pipeline on the same mounted `<CanvasHost>` scene/camera/renderer/capacity ledger. Full production geographic-sky auto-wiring, adaptive exchange matrix and Grand Hall residency remain in Stages 5c / 6a / 6b.
4. G4 remains strictly opt-in; production defaults, `PRODUCTION_DIFFUSE_OPTIONS`, authored schemas and UI controls are unchanged.
