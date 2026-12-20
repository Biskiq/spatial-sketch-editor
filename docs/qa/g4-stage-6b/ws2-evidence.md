# G4 Stage 6b · WS2 navigation illumination

**Status: WS2 is implemented on branch `feat/g4-stage-6b-ws2-navigation-illumination`. It is not
merged and does not claim Stage 6b closure. WS1, WS4, WS5, WS6, WS7 and WS8 are not implemented
here.** This record is **production-path worker-boundary evidence**, not class D physical M2
evidence and not a booted-browser class P run.

This record covers the WS2 scope in the [Stage 6b design](../../plans/t2-light-and-form/g4-stage-6b.md):
the raster world-surface caustic term (Q × local response once in the D1 display bank), valid
during camera motion, replaced by owned G3 pixels, and withdrawn on the first affected draw.

## Evidence class and boundary

| Item | Value |
| --- | --- |
| Class | Production-path worker-boundary evidence (K/production path), not class D (physical M2) and not a booted-browser class P run. |
| Driver | `apps/editor/tests/e2e/g4-stage-6b/ws2-evidence.ts` through `apps/editor/tests/lib/render/g4/stage-6b-ws2-evidence.ts`. |
| Boundary | Real production G3 stage frame hook (`onCaustic`) → caustic controller request → production navigation controller → production optical client, coordinator, scene host and diffuse host → bounded worker payload codec (encode/decode per request and page) → production evaluator → receiver-bank install contract. |
| Fixture | `stage-6a-worker-harness` two-surface scene (floor and mirror), small budget 2 replicates × 128 roots, 0.25 m cells, synthetic 4×4 LF floor chart centered on the mirror axis, 3 active sites and 1 null site. |
| Hardware qualification | **M2 not run.** WS6-measure holds exclusive M2 access; no concurrent hardware-sensitive run was started. No frame-time, device-memory or M2 adoption claim is made. |
| Record | `docs/qa/g4-stage-6b/evidence/ws2-navigation-illumination.json` (generated 2026-12-20T20:10:29.022Z from clean commit `546d3dbcf2d12680dc130f7cab6d3ba38ec0ac99`, branch `feat/g4-stage-6b-ws2-navigation-illumination`). |
| Focused tests | `apps/editor/tests/lib/render/g4/stage-6b-ws2-production.test.ts` (4 tests). |

The fixture is a diagnostic worker-path scene, not the exhibition World. Its synthetic chart and
sites exercise the LF chart/site layout contract against a real qualified resident generation
and real retained D1 display rays. It is not visual acceptance or M2 qualification evidence.

## WebGPU-exclusive scope and superseded WebGL2 obligations

The owner directive of 2026-12-20 makes **WebGPU the sole supported backend for G4 development,
optimization and qualification**. It supersedes all existing G4 requirements for dual-backend
implementation, measurement, performance calibration, mounted verification and acceptance.

Applied here:

- No WebGL2-specific WS2 investigation, debugging, optimization, parity work or qualification
  was performed.
- Existing historical WebGL2 evidence under `docs/qa/g4-stage-6b/evidence/` is preserved
  unchanged. Completed experiments were not rerun to remove WebGL2.
- No unrelated WebGL2 removal or renderer refactoring was undertaken; non-G4 compatibility is
  outside this directive.

**Superseded WebGL2 obligations (not failed, not deferred, not passed):**

1. Dual-backend implementation and parity for the WS2 raster navigation illumination term.
2. WebGL2 measurement, performance calibration, mounted verification and acceptance for WS2
   navigation continuity.
3. WebGL2 backend-specific qualification of navigation-bank persistence, camera-motion
   world-sampling targets and stale-field/wrong-epoch presentation targets.

## Implementation decisions

- **Two channels, multiplied once.**
  - Raw local incident Q irradiance (`E_c⁺` on surface charts; site-lattice integrated irradiance
    including already-reflected return on the site grid) is applied once through the material's
    direct diffuse response `(physical ? diffuseContribution : diffuseColor.rgb) × 1/π` into
    `reflectedLight.directDiffuse`.
  - Already-reflected patch return radiance `(B_c − b_c)/π` on surface charts is added directly to
    `reflectedLight.indirectDiffuse` with no second material multiply. The site lattice has no
    return bank.
- **Worker recipe (`g4-caustic-navigation`).** Evaluates both channels from the retained D1
  display state (`Engine.displayRetained(level)`, display points and patch set) and the resident
  caustic generation payload resolved by generation ID. It launches no solve, no new V1 rays and
  no world sampling. It validates the qualified/measured/world readback and the retained display
  layout (all active site keys and chart sample points), maps chart texels through the existing V1
  binding/receiver-cell lookup, and packs half-float banks with an exponent chosen from the peak.
- **Main-side controller (`createCausticNavigationStage`).** Mirrors the verified caustic request
  observed by the G3 stage frame body (`onCaustic`) and the installed D1 display layout
  (`D1DisplayLayout` from `bounce-d1.ts`, unique `layoutKey` per publication). It clears the
  receiver bank synchronously when the generation, invalidation, withholding, release or layout
  key changes, aborts superseded requests, discards late replies by token and residency key, and
  installs only when generation, epoch, level, layout key and qualified generation identity still
  match. Withheld outcomes fail closed for that generation/layout key; transient cancellation
  schedules a bounded retry.
- **Receiver and material binding.** `surface-receiver.ts` stacks five chart banks (direct,
  display, correction, caustic raw, caustic return) in the one values texture;
  `receiver.ts` adds the caustic site field texture, decode/enable uniforms, `causticRaw` and
  `causticReturn` reads, and `installCausticNavigation`/`clearCausticNavigation`; `displayBytes()`
  accounts the new site texture and four extra chart banks. `install`, `installDisplay`, `detach`,
  `forget` and `dispose` clear the term. `environment-binding.ts` passes the caustic nodes only on
  the main material binding; capture and hit twins and the exterior ground pass `null`.
  Reflection-material and mirror-radiance environment overrides do not read the spatial skylight,
  so G2 secondary draws do not receive the term.
- **Layout changes without world sampling.** A new D1 publication changes `layoutKey`; the old
  navigation bank is withdrawn and a new one is evaluated from the retained display rays and the
  same resident generation. Camera motion does not change the display layout or the verified
  generation request, so the world-space navigation bank persists and launches no caustic, D1
  exchange or G3 trace request.
- **Readback roundoff tolerance.** Qualified readback's `total − firstResponse` for patches with
  no return can be a few ulps negative. The evaluator admits non-finite/negative only beyond a
  `1e-9` absolute roundoff tolerance and clamps the packed value to zero, matching the
  zero-return physical meaning without masking genuinely negative radiance.
- **Post-audit corrections (commit `546d3dbcf`).**
  - The receiver accepts the worker's active-grid site bank as a prefix of its fixed
    `MAX_SITES` atlas (zero-filling the tail) instead of requiring equal lengths. This keeps the
    site and chart navigation channels live in normal production and fails closed only on
    oversize or non-finite exponent; a real `createSkylightReceiver` test checks flags, decodes,
    prefix/tail values, clear zeroing, oversize rejection and internal-retire notifications.
  - Receiver-side invalidation (new display/sky, detach, forget, dispose) notifies the navigation
    controller, which drops its stale installed identity and re-requests on the next observe.
  - A transiently unavailable D1 display now answers `superseded` (bounded retry) instead of a
    permanent withheld state; deterministic worker errors stay withheld.
  - Site integration applies the same fog transmittance (`exp(-fogDepth(...))`) as the D1 display
    radiance, covered by a dense-fog parity assertion.
  - `world-skylight.svelte.ts` types the navigation client seam without casts, and the World
    qualification snapshot exposes `causticNavigation` status.

## Measured results

### Publication and bank parity (production worker boundary)

| Measurement | Value |
| --- | --- |
| Installation | 1 navigation request, 1 install, state `installed`, generation `g4g/a8ebf434/world:1:0:0:0/1`, epoch `world:1:0:0:0`, layout `coarse|1`. |
| Bank coverage | 3 active sites (1 null), 1,152 site rays, 411 hitting rays; 16 chart samples, 16 mapped, 0 unmapped. |
| Bank values | `rawPeak = 0.73998`, `returnPeak = 0`, `rawExponent = 13`, `zero = false`; labels `already-reflected-return`, `caustic-navigation-raster`, `g4-caustic-navigation`, `qualified`, `raw-local-irradiance`. |
| Bank bytes | 10,496 bytes: site irradiance 8,192 + chart raw 1,152 + chart return 1,152. |
| Transfer (`g4-caustic-navigation`) | 1 request: 8 binary + 749 DEV schema = 757 bytes. 1 response page: 10,496 binary + 1,287 DEV schema = 11,783 bytes. |
| Resident generation | `g4g/a8ebf434/world:1:0:0:0/1`, resident estimate 2,690,876 bytes; 1 worker generation installed, 1 runtime build. |
| Chart parity vs decoded generation payload | 432 raw texels and 432 return texels checked (16 samples × 9 normals × 3 channels). In this recorded stochastic-fixture run the mapped chart cells were zero, so raw max error 0; return max abs error 1.41e-16 (production return is zero). The site lattice is nonzero (`rawPeak = 0.73998`). |
| Composition parity | Production `raster = raw·ρ/π + return` matches `(ρ·raw + bounce)/π` over all 16 mapped samples (max abs 1.41e-16). The production return is zero up to readback roundoff. |
| Nonzero raw/return channel check | The qualified payload was reused with nonzero field cells and positive patch bounce through the same production evaluator: 16 samples, `returnPeak = 0.127324`, 48 channel values distinguish once from a double multiply, max return decode error 1.22053e-4, max composition abs error 1.22053e-4. |
| Site lattice check | 576 values (3 sites × 64 directions × 3 channels) finite and nonnegative, peak decoded 0.739746. |

### Lifecycle and fail-closed results

| Scenario | Result |
| --- | --- |
| Camera motion (12 frames, moving camera) | Navigation requests +0, D1 diffuse requests +0, G4 caustic requests +0, G3 trace calls +0, controller published +0, installs +0; installed bank unchanged; state `installed`. |
| Display layout change (`coarse|2`) | Old term withdrawn synchronously in the observe frame, state `pending`, then installed for `coarse|2` from the same generation; 1 new navigation request, 0 D1 requests, 2 total installs. |
| Layout mismatch (`fine|3`, no retained fine display rays) | Withdrawn synchronously; worker-level withheld `stale-layout`, 0 bytes installed, install count unchanged. |
| Worker-boundary identity checks | Unknown generation → withheld `generation-not-resident`; stale epoch → withheld `obsolete-generation-epoch`; matching request for retained coarse layout → published `coarse|3`. |
| Non-caster edit (`mirror roughness = 0.6`) | Term withdrawn on the first affected frame (receiver clears +1, status `absent`, binding `absent`); controller became `absent`; 1 release request, 1 logical release, 1 acknowledged release, 0 pending; worker generation released (`resident = 0`, `residentBytes = 0`); late request for the old generation withheld `generation-not-resident`. |
| Restore caster | New publication and generation `g4g/2e0cfc71/world:1:0:0:0/2` installed at `coarse|5`; still 1 runtime build. |
| Worker realm loss | On the crash frame: term withdrawn (receiver clears +1, status `absent`, controller `generationId = null`). |
| Stale/wrong-identity controller checks (focused test) | Layout A reply resolving after layout B observed is discarded and never installed; wrong-identity published reply (mismatched generation) is rejected `stale-layout`; withheld `q-readback-unqualified` clears and stays withheld for that key; transient `superseded` clears and schedules retry; receiver-side invalidation clears stale installed identity and re-requests; unqualified/provisional/blocked-domain requests produce no navigation source; `observe(null)` withdraws at once. |
| Receiver bank acceptance (focused test) | A worker-shaped 8,192-byte active-grid site prefix installs live in the fixed 65,536-half atlas with a zero tail; chart raw/return banks, decodes and flags match; public clear zeroes every bank silently; oversize site payload fails closed; internal display retirement clears and notifies; a dense-fog synthetic evaluation matches `exp(-0.7)` site attenuation. |

### §5.3 responsiveness and continuity targets (measured scope)

These are the continuity rows WS2 owns. They are measured on the production worker-boundary
fixture, not on the M2 hardware tier; the M2 responsiveness rows (frame-time p95, cancellation p95,
longest non-yielding worker unit) are not WS2 hardware evidence here.

| Target | Threshold | Measured on this fixture | Evidence |
| --- | --- | --- | --- |
| Navigation-induced caustic disappearance | Zero | **Zero**: bank stayed installed and unchanged across 12 camera-motion frames. | `cameraMotion` |
| Camera-motion-triggered world sampling | Zero | **Zero**: no navigation, D1 exchange, G4 caustic or G3 trace request during camera motion. | `cameraMotion` |
| Stale-field or wrong-epoch presentation | Zero | **Zero**: layout-mismatch, unknown-generation, stale-epoch and released-generation requests withheld; late/wrong-identity replies rejected; affected-frame withdrawal synchronous. | `layoutMismatch`, `workerFailClosed`, `invalidation`, focused test |

## Isolation and excluded paths

- Capture twins and LF6 hit variants are constructed with `capture = true` and `null` caustic
  nodes; exterior ground is bound without caustic nodes. The reflection-material and mirror-radiance
  environment overrides do not call the spatial skylight receiver.
- Owned G3 pixels replace the raster contribution through the existing Stage 3c ownership
  composite; WS2 does not change that compositor. Editor marks, shadows, measurements and
  calibrated inspection use their own material paths outside the skylight receiver binding.
- A11 labelled approximate transmission remains the only interim fallback for casters without a
  current G4 result; WS2 only installs a bank from a qualified, measured resident generation.
- The site lattice is used for non-chart poses; chart texels drive the surface charts. The return
  bank is chart-only and is gated off for lattice fallback.

## Checks and reproduction

Focused checks run on the branch (excluding the clean-tree evidence runner, which requires a
committed source state):

```sh
cd apps/editor
npx vitest run tests/lib/render/g4/stage-6b-ws2-production.test.ts \
  tests/lib/render/g4/stage-6b-ws3-resident-generation.test.ts \
  tests/lib/render/g4/stage-6b-ws3-production.test.ts \
  tests/lib/render/g4/stage-6a-integration.test.ts \
  tests/lib/render/skylight-surface.test.ts \
  tests/lib/render/skylight-bounce.test.ts
# 6 files, 48 tests passed

cd ../../..
npx vitest run --mode arch apps/editor/tests/arch
# 10 files, 281 tests passed
npm run check
# svelte-check: 0 errors, 17 pre-existing warnings (11 files)
npm run check:docs
npm run build
# built successfully
npx biome check apps/editor/src/lib/render/skylight/receiver.ts \
  apps/editor/src/lib/render/skylight/surface-receiver.ts \
  apps/editor/src/lib/render/g4/navigation-controller.ts \
  apps/editor/src/lib/render/g4/navigation-display.ts \
  apps/editor/src/lib/render/diffuse/host.ts \
  apps/editor/src/lib/render/diffuse/display.ts \
  apps/editor/src/lib/render/skylight/world-skylight.svelte.ts \
  apps/editor/src/lib/render/world-reflection-context.svelte.ts
# clean
```

Evidence regeneration from a clean worktree at the branch head (writes the JSON record):

```sh
npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b/ws2-evidence.ts
```

## Limitations and handoff

- **M2 hardware qualification is deferred, not run:** WS6-measure holds exclusive M2 access. The
  continuity targets above are production-path worker-boundary results, not a class D M2
  responsiveness or memory claim. WS5/WS7 must run the WS0 runbook with G4 publishing live on
  WebGPU and record device memory, frame time, transfer timing and adoption under §5.4.
- **WebGL2 obligations are superseded** by the owner directive as listed above; they are not
  reported as failed, deferred or passed.
- **Booted-canvas live presentation is not covered.** WS2 runs through the production worker
  boundary and the production material/receiver contract, not a booted Stage/Preview WebGPU
  canvas. Live-pixel replacement and visual acceptance remain WS1/WS7. The fixture's caustic
  return is numerically zero; the nonzero return channel is exercised by reusing the qualified
  production payload with a positive patch bounce in the same evaluator, and the material
  binding's arithmetic is covered by code/unit construction rather than a GPU pixel readback.
- **Synthetic LF layout.** The evidence fixture uses a 4×4 floor chart centered on the mirror axis
  and 3 active sites; production exhibition charts and pages are not exercised. Display-layout
  changes withdraw the old bank and re-evaluate from retained rays and the same generation;
  layout-keyed caching and display-page eviction policy remain WS5.
- **No cross-fade.** The atomic generation switch is implemented; a dual-slot 120 ms same-epoch
  cross-fade was not proposed (it needs an ADR amendment).
- **WS8 handoff.** Spectral-first/U-store receiver extensions must continue to consume the
  resident generation by ID and publish through the same navigation channels; U is not evaluated
  in this WS2 term.
- **No campaign/policy work.** Scheduling, cooldown policy, eviction, upload pacing and budget
  selection remain WS5; WS2's navigation term requires no camera cooldown because it launches no
  world sampling during camera input.
