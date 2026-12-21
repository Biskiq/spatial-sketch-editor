# G4 Stage 6b · WS2 navigation illumination

**Status: WS2 is implemented on branch `feat/g4-stage-6b-ws2-navigation-illumination`. It is not
merged and does not claim Stage 6b closure. WS1, WS4, WS5, WS6, WS7 and WS8 are not implemented
here.** This record contains **production-path worker-boundary evidence** and a **mounted WebGPU
Class P live-pixel proof**. It is not class D physical M2 evidence.

This record covers the WS2 scope in the [Stage 6b design](../../plans/t2-light-and-form/g4-stage-6b.md):
the raster world-surface caustic term (Q × local response once in the D1 display bank), valid
during camera motion, replaced by owned G3 pixels, and withdrawn on the first affected draw.

## Evidence class and boundary

| Item | Value |
| --- | --- |
| Classes | Production-path worker-boundary evidence (K/production path) **and** mounted WebGPU Class P live-pixel proof. Neither is class D physical M2 evidence. |
| Worker driver | `apps/editor/tests/e2e/g4-stage-6b/ws2-evidence.ts` via `apps/editor/tests/lib/render/g4/stage-6b-ws2-evidence.ts`. |
| Worker boundary | Real production G3 stage frame hook (`onCaustic`) → caustic controller request → production navigation controller → production optical client, coordinator, scene host and diffuse host → bounded worker payload codec (encode/decode per request and page) → production evaluator → receiver-bank install contract. |
| Worker fixture | `stage-6a-worker-harness` deterministic-materials scene (floor, mirror and diffuse wall), small budget 2 replicates × 128 roots, 0.25 m cells, synthetic two-chart LF layout (4×4 floor chart centered on the mirror axis, 4×2 wall chart, 24 samples), 3 active sites and 1 null site. |
| Mounted driver | `apps/editor/tests/e2e/g4-stage-6b/ws2-mounted-webgpu.mjs` (headless Chromium channel, Playwright, Metal WebGPU). |
| Mounted boundary | Real production `StageCanvas` + optical/G4/renderer chain on the compact `ws2` exhibition World (Stage surface only, `preview: false`); linear float captures of five floor/wall/bench receiver points, G3 pass readback and pixel-neighbour readback, raster navigation A/B toggles, G3-hidden moved pose and 45-frame orbit burst. |
| Mounted backend | `webgpu` observed `webgpu`, `WebGPURenderer`, `rendererBackendFlag: true`, `navigatorGpu: true`; headless Chromium 153.0.0.0 on darwin arm64, Node v26.7.0, Chromium args `--enable-unsafe-webgpu --enable-features=Metal --use-angle=metal`, viewport 1920×600. |
| Hardware qualification | **M2 not run.** WS6-measure holds exclusive M2 access; no frame-time, device-memory or M2 adoption claim is made. |
| Worker record | `docs/qa/g4-stage-6b/evidence/ws2-navigation-illumination.json` (generated `2026-12-21T02:22:44.239Z` from clean commit `a6ca7f9b51e39023a43d7385db6e8824f5f55275`, branch `feat/g4-stage-6b-ws2-navigation-illumination`; the worker generator requires a clean worktree before writing, but the record stores `sourceCommit` and `sourceBranch` rather than a `sourceClean` field). |
| Mounted records | `docs/qa/g4-stage-6b/evidence/ws2-mounted-webgpu.json` (generated `2026-12-21T02:28:50.656Z` from the same clean commit, `sourceClean: true`), plus `ws2-live-pixel-settled-on.png` and `ws2-live-pixel-moved-on.png`. |
| Focused tests | `apps/editor/tests/lib/render/g4/stage-6b-ws2-production.test.ts` (4 tests), `apps/editor/tests/lib/render/g4/stage-6b-ws2-review.test.ts` (6 tests) and `apps/editor/tests/lib/render/g4/stage-3b-q-receiver.test.ts` (8 tests). |

The worker fixture is a diagnostic worker-path scene, not the exhibition World. Its synthetic
charts and sites exercise the LF chart/site layout contract against a real qualified resident
generation and real retained D1 display rays. The mounted proof uses the real exhibition World,
but it is a Class P live-pixel check with documented DEV scheduling controls, not visual
acceptance or M2 qualification evidence.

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
  accounts the new site texture and the whole five-bank chart values stack (three existing banks
  plus two extra chart banks). `install`, `installDisplay`, `detach`,
  `forget` and `dispose` clear the term. `environment-binding.ts` passes the caustic nodes only on
  the main material binding; capture and hit twins and the exterior ground pass `null`.
  Reflection-material and mirror-radiance environment overrides do not read the spatial skylight,
  so G2 secondary draws do not receive the term.
- **Layout changes without world sampling.** A new D1 publication changes `layoutKey`; the old
  navigation bank is withdrawn and a new one is evaluated from the retained display rays and the
  same resident generation. Camera motion does not change the display layout or the verified
  generation request, so the world-space navigation bank persists and launches no caustic, D1
  exchange or G3 trace request.
- **Readback roundoff tolerance.** Qualified readback differences subtract two solve terms
  (`total = combined − ordinary`, `bounce = total − firstResponse`). Their tolerance is
  `READBACK_ROUNDOFF × max(1, cancelling magnitude) + 2 × certified D1 bound`, where the
  per-channel magnitude is the larger ordinary/combined patch exitance for `total` and the larger
  exitance/total/firstResponse for `bounce`, and the certified bound comes from a `d1-physical`
  certificate. A fixed `1e-9` absolute tolerance rejected the mounted qualified fine readback,
  whose cancellation left small negative channels (worst `-0.40339` at exitance scale ~53,000,
  D1 residual 37.2, bound 72.5, contraction 0.354). The Q provider that decides G3 receiver
  ownership uses the same scaled-bound tolerance for qualified patch bounce and clamps an
  admitted negative to zero, so cancellation noise does not drop a floor patch from G3
  ownership; a genuinely negative term beyond the scaled bound is still rejected. Packed
  navigation values are also clamped to zero after validation.
- **Post-audit and post-review corrections.**
  - `skylight/participants.ts` skips `mesh.userData.g3Overlay === true`. The renderer-owned G3
    overlay is not scene radiance: admitting it changed capture/shading visibility and coverage
    and triggered D1/caustic replans. It is now excluded from participants and visibility/shading
    coverage.
  - The receiver accepts the worker's active-grid site bank as a prefix of its fixed `MAX_SITES`
    atlas (zero-filling the tail) instead of requiring equal lengths. This keeps the site and chart
    navigation channels live in normal production and fails closed only on oversize or non-finite
    exponent; a real `createSkylightReceiver` test checks flags, decodes, prefix/tail values, clear
    zeroing, oversize rejection and internal-retire notifications.
  - Receiver-side invalidation (new display/sky, detach, forget, dispose) notifies the navigation
    controller, which drops its stale installed identity and status identity fields and re-requests
    on the next observe. The navigation client seam now requires `residencyKey()`. Focused tests
    cover G3 overlay exclusion and scaled/bounded readback tolerance.
  - `q-receiver.ts` applies the same scaled cancellation tolerance and certified D1 bound to the
    patch bounce it returns for G3 ownership, clamping admissible negatives to zero; a focused
    Stage 3b test covers bounded acceptance and rejection beyond the scaled bound.
  - A transiently unavailable D1 display now answers `superseded` (bounded retry) instead of a
    permanent withheld state; deterministic worker errors stay withheld.
  - Site integration applies the same fog transmittance (`exp(-fogDepth(...))`) as the D1 display
    radiance, covered by a dense-fog parity assertion.
  - `world-skylight.svelte.ts` types the navigation client seam without casts, and the World
    qualification snapshot exposes `causticNavigation` status and caustic controller event
    telemetry.
- **Mounted DEV scheduling controls (Class P runner only).** `world-skylight.svelte.ts` exposes
  DEV-only controls: `globalThis.__biskiqHoldG3` makes the G3 stage's `settled()` return `null`
  while D1/caustic still advance; `globalThis.__biskiqCausticBudget` sets a bounded qualification
  caustic budget; and `globalThis.__biskiqCausticProgressive = false` runs one settled caustic
  pass instead of merged WS5 progressive first-valid stages. The mounted runner uses budget
  `{ replicates: 2, rootsPerReplicate: 256, cellSizeM: 0.25 }` and `causticProgressive = false`.
  Progressive stages re-key the bounded run. In local qualification logs the merged sampler
  rejected a 128-root pass as `zero-caustic-rhs`; the recorded 256-root run publishes nonzero raw
  and return banks in one pass (the 128-root rejection is not serialized in the evidence record).
  The runner releases the G3 hold once fine D1 is converged and qualified and a published caustic
  generation has been stable for two polls. This matters because a caustic pass can legitimately
  answer `absent` (`zero-caustic-rhs`) or supersede a published generation; without the hold the
  G3 trace could finish before the fine caustic/D1 state and leave a stale epoch or trigger a
  stale pass. The local run log records hold release at 10.15 s (the evidence record serializes
  the release state, not its timestamp); a later caustic pass superseded generation `/1` with
  `/2`, the navigation bank replanned to `/2`, and G3 traced again before the final pass was
  shown at 307.1 s (G3 requested 3, published 2, finals 2). A 1e-6 m rAF
  camera jitter keeps the G3 rest timer from firing across the ~455 ms capture pair, preserving
  the hidden overlay and unchanged G3 finals across the settled and moved A/B pairs; it is a
  qualification control, not production behavior. The runner also sets `__biskiqG3Passes = [1]`,
  retunes the qualification caster to IOR 6.5, enables pass capture, uses
  `__biskiqCanvasCapture('stage', { mode: 'linear' })` and `g3Readback` raw pass pixels, and moves
  the evaluated lens through `g4Exhibition.setPose` (the production `StageCamera` re-realizes the
  evaluated lens each frame, so the raw capture lens setter alone does not hold a pose). These are
  qualification controls, not production defaults.

## Measured results

### Publication and bank parity (production worker boundary)

| Measurement | Value |
| --- | --- |
| Installation | 1 navigation request, 1 install, state `installed`, generation `g4g/7e2d0d2c/world:1:0:0:0/1`, epoch `world:1:0:0:0`, layout `coarse\|1`. |
| Bank coverage | 3 active sites (1 null), 1,152 site rays, 506 hitting rays; 24 chart samples (16 floor + 8 wall), 24 mapped, 0 unmapped. |
| Bank values | `rawPeak = 17.7068`, `returnPeak = 0.0307665`, `rawExponent = 8`, `returnDecode = 3.8147e-6`, `zero = false`; labels `already-reflected-return`, `caustic-navigation-raster`, `g4-caustic-navigation`, `qualified`, `raw-local-irradiance`. |
| Bank bytes | 11,648 bytes: site irradiance 8,192 + chart raw 1,728 + chart return 1,728. |
| Transfer (`g4-caustic-navigation`) | 1 request: 8 binary + 956 DEV schema = 964 bytes. 1 response page: 11,648 binary + 1,337 DEV schema = 12,985 bytes. |
| Resident generation | `g4g/7e2d0d2c/world:1:0:0:0/1`, resident estimate 1,619,181 bytes; 1 worker generation installed, 1 runtime build. |
| Chart parity vs decoded generation payload | 648 raw texels and 648 return texels checked (24 samples × 9 normals × 3 channels). Raw max abs error 0.003676, max relative 2.08e-4; return max abs error 1.09e-5, max relative 7.27e-4. Production return is nonzero: 72 positive channel values (48 on the floor chart, 24 on the wall chart), and 72 channel values distinguish the single material multiply from a double multiply. |
| Composition parity | Production `raster = raw·ρ/π + return` matches `(ρ·raw + bounce)/π` over all 24 mapped samples (max abs error 5.85e-4, max relative 7.27e-4). |
| Site lattice check | 576 values (3 sites × 64 directions × 3 channels) finite and nonnegative, peak decoded 0.76416. |

### Lifecycle and fail-closed results

| Scenario | Result |
| --- | --- |
| Camera motion (12 frames, moving camera) | Navigation requests +0, D1 diffuse requests +0, G4 caustic requests +0, G3 trace calls +0, controller published +0, installs +0; installed bank unchanged; state `installed`. |
| Display layout change (`coarse\|2`) | Old term withdrawn synchronously in the observe frame, state `pending`, then installed for `coarse\|2` from the same generation; 1 new navigation request, 0 D1 requests, 2 total installs. |
| Layout mismatch (`fine\|3`, no retained fine display rays) | Withdrawn synchronously; worker-level withheld `stale-layout`, 0 bytes installed, install count unchanged. |
| Worker-boundary identity checks | Unknown generation → withheld `generation-not-resident`; stale epoch → withheld `obsolete-generation-epoch`; matching request for retained coarse layout → published `coarse\|3`. |
| Non-caster edit (`mirror roughness = 0.6`) | Term withdrawn on the first affected frame (receiver clears +1, status `absent`, binding `absent`); controller became `absent`; 1 release request, 1 logical release, 1 acknowledged release, 0 pending; worker generation released (`resident = 0`, `residentBytes = 0`); late request for the old generation withheld `generation-not-resident`. |
| Restore caster | New publication and generation `g4g/7e2d0d2c/world:1:0:0:0/2` installed; the worker record stores the second generation ID, but post-restore runtime-build totals are not serialized. |
| Worker realm loss | On the crash frame: term withdrawn (receiver clears +1, status `absent`, controller `generationId = null`). |
| Stale/wrong-identity controller checks (focused test) | Layout A reply resolving after layout B observed is discarded and never installed; wrong-identity published reply (mismatched generation) is rejected `stale-layout`; withheld `q-readback-unqualified` clears and stays withheld for that key; transient `superseded` clears and schedules retry; receiver-side invalidation clears stale installed identity and re-requests; unqualified/provisional/blocked-domain requests produce no navigation source; `observe(null)` withdraws at once. |
| Receiver bank acceptance (focused test) | A worker-shaped 8,192-byte active-grid site prefix installs live in the fixed 65,536-half atlas with a zero tail; chart raw/return banks, decodes and flags match; public clear disables both caustic reads and resets their decodes silently without zeroing or uploading either bank (`surfaceVersion` unchanged); oversize site payload fails closed; internal display retirement clears and notifies; a dense-fog synthetic evaluation matches `exp(-0.7)` site attenuation. |

### Mounted WebGPU Class P live-pixel proof

Setup on the mounted `ws2` exhibition World:

- D1 converged, qualified, level `fine`; G3 stage requested 3, published 2, final 2, shown true for
  epoch `world:1:11:0:11`; final pass at 307,083.9 ms. Navigation state `installed`, layout `fine|4`,
  generation `g4g/7f0a0ba9/world:1:11:0:11/2`, 2 requests, 2 installs, 546,288 bank bytes,
  withheld 0, superseded 0, rejected 0.
- Navigation bank stats: `fine|4`, 48 sites, 73,728 site rays, 19,646 hit rays, 2,332 chart
  samples, 2,332 mapped, 0 unmapped; `rawPeak = 228,513.2`, `returnPeak = 481.312`,
  `rawExponent = -5`, `returnDecode = 0.0625`, `zero = false`.
- Receiver inspection: `rawEnabled: true`, `returnEnabled: true`, `siteAllocated: true`,
  site nonzero 8,976 (peak 4,244), raw bank nonzero 162 (peak 228,480), return bank nonzero 44,172
  (peak 481.25), `surfaceVersion: 13`.
- Caustic event timeline: `start` → `published` (generation `/1`) → `released` (`superseded`) →
  `start` → `published` (generation `/2`). The G3 hold was released at 10.15 s after fine D1 was
  qualified and published generation `/1` stayed stable for two polls; a later caustic pass
  superseded `/1` with `/2` and the navigation bank replanned to `/2` (2 requests, 2 installs).
  G3 traced twice (requested 3, published 2, finals 2); the final pass was shown at 307.1 s after
  the earlier `/1` pass was superseded.

| Proof | Measured result |
| --- | --- |
| (a) Nonzero raster caustic contribution during navigation, G3 overlay hidden | Moved pose eye `[2.55, 1.72, 5.5]` toward the hero target; overlay hidden within 2 guard frames (`postMoveShown: false`), G3 finals unchanged at 2 before, during and after. With navigation enabled vs disabled (`setCausticNavigationPresentation`), all five receiver points show positive raster caustic contribution: floor below mirror 9.07813, floor in front of mirror 0.399414, floor near bench 123.763, north diffuse wall 9.91577, diffuse bench top 77.9619. Pose change against the settled capture is 2,649–9,469 per channel, confirming the moved frame is the new view. Navigation stayed `installed` with the same generation `g4g/7f0a0ba9/world:1:11:0:11/2` and layout `fine\|4`; receiver inspection remained enabled and nonzero. |
| (b) Clean premultiplied G3 replacement, no double count on settled owned pixels | Settled frame: all five receiver points have interpolated G3 alpha 1.0 and are owned and ownership-counted; G3 pass reports `additiveOk: true`, `recomputedMaxAdditiveError: 0`, `ownedPixels = 118,227` (118,213 refused-path pixels, 14 qualified pixels; the pass labels include `qualified-false` and refusal paths, so this proves ownership/replacement rather than qualified G4 closure). Linear ON capture equals the bilinear premultiplied G3 pass plus hidden-overlay underlay `(1 − alpha)`: max absolute residual 9.818 on 18,640 peak magnitude, max relative residual 7.96e-4, all within half-float / filter rounding. Raster navigation A/B delta is 0 at every owned sample. Adding the underlay again would err by 5,621–18,644 per sample (`maxAbsDoubleCountError = 18,643.6`), so the owned G3 value replaces rather than adds to raster illumination. No requests occurred across the capture pair, pass readback or neighbour readback (deltas all 0). |
| (c) Zero new world/transport/navigation requests during active camera motion | 45-frame orbit burst over 716.3 ms, view sweep max 0.168322 m from the moved pose; G3 stayed hidden, navigation stayed `installed` at the same generation and layout, and receiver inspection stayed nonzero (raw nonzero 162 before and after). Motion deltas: navigation requests/installs 0, caustic starts/published/withheld 0, G3 requested/published/finals 0, coordinator requested/started/completed 0, all worker transfer counters 0 (total 0). Moved capture-pair deltas were also all 0. |
| Acceptance | `nonZeroRasterCausticContributionDuringNavigation: true`, `cleanG3ReplacementNoDoubleCountOnSettledOwnedPixels: true`, `zeroNewRequestsDuringActiveCameraMotion: true`, `allGatesPass: true`; 13/13 gates pass, `failures: []`. |

The mounted PNGs are the linear-pixel page captures for the settled (overlay shown) and moved
(overlay hidden, raster navigation visible) frames.

### §5.3 responsiveness and continuity targets (measured scope)

These are the continuity rows WS2 owns. They are measured on the production worker-boundary
fixture and the mounted WebGPU Class P run, not on the M2 hardware tier; the M2 responsiveness
rows (frame-time p95, cancellation p95, longest non-yielding worker unit) are not WS2 hardware
evidence here.

| Target | Threshold | Measured on this fixture | Evidence |
| --- | --- | --- | --- |
| Navigation-induced caustic disappearance | Zero | **Zero**: bank stayed installed and unchanged across 12 worker-fixture camera-motion frames and the mounted moved pose and 45-frame orbit burst. | `cameraMotion`, mounted `moved` |
| Camera-motion-triggered world sampling | Zero | **Zero**: no navigation, D1 exchange, G4 caustic or G3 trace request during camera motion in the worker fixture or the mounted orbit. | `cameraMotion`, mounted `moved.deltas` |
| Stale-field or wrong-epoch presentation | Zero | **Zero**: layout-mismatch, unknown-generation, stale-epoch and released-generation requests withheld; late/wrong-identity replies rejected; affected-frame withdrawal synchronous; the mounted hold prevents a stale G3 trace before fine caustic publication. | `layoutMismatch`, `workerFailClosed`, `invalidation`, focused test, mounted hold timeline |

## Isolation and excluded paths

- Capture twins and LF6 hit variants are constructed with `capture = true` and `null` caustic
  nodes; exterior ground is bound without caustic nodes. The reflection-material and mirror-radiance
  environment overrides do not call the spatial skylight receiver.
- Owned G3 pixels replace the raster contribution through the existing Stage 3c ownership
  composite; WS2 does not change that compositor. The renderer-owned `g3Overlay` mesh is excluded
  from skylight participants so it cannot affect coverage, shading or navigation requests.
- Editor marks, shadows, measurements and calibrated inspection use their own material paths
  outside the skylight receiver binding.
- A11 labelled approximate transmission remains the only interim fallback for casters without a
  current G4 result; WS2 only installs a bank from a qualified, measured resident generation.
- The site lattice is used for non-chart poses; chart texels drive the surface charts. The return
  bank is chart-only and is gated off for lattice fallback.

## Checks and reproduction

Focused checks run on the branch:

```sh
cd apps/editor
npx vitest run tests/lib/render/g4/stage-6b-ws2-production.test.ts \
  tests/lib/render/g4/stage-6b-ws2-review.test.ts \
  tests/lib/render/g4/stage-3b-q-receiver.test.ts
# 3 files, 18 tests passed

cd ../../..
npx biome check .
npm run check
# svelte-check: 0 errors, 17 pre-existing warnings (11 files)
npm run check:docs
npm run build
```

Evidence regeneration from a clean worktree at the branch head (both records capture the same
clean source commit):

```sh
# Production worker-boundary record (requires a clean tree):
npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b/ws2-evidence.ts

# Mounted WebGPU Class P live-pixel record and PNGs (ignores evidence/ edits in provenance):
node apps/editor/tests/e2e/g4-stage-6b/ws2-mounted-webgpu.mjs
```

## Limitations and handoff

- **M2 hardware qualification is deferred, not run:** WS6-measure holds exclusive M2 access. The
  continuity targets above are production-path worker-boundary and Class P live-pixel results, not
  a class D M2 responsiveness or memory claim. WS5/WS7 must run the WS0 runbook with G4 publishing
  live on WebGPU and record device memory, frame time, transfer timing and adoption under §5.4.
- **WebGL2 obligations are superseded** by the owner directive as listed above; they are not
  reported as failed, deferred or passed.
- **Mounted Class P scope:** the mounted run covers the production Stage surface of the compact
  exhibition World on one headless Chromium/Metal WebGPU machine. It uses DEV scheduling controls
  (G3 hold until fine caustic publication, single G3 pass capture, qualification caster IOR 6.5,
  bounded single-pass caustic budget of 2 replicates × 256 roots with
  `__biskiqCausticProgressive = false`). The settled G3 pass is owned and additive-clean but carries
  `qualified-false` refusal-path labels, so the proof covers premultiplied replacement/no double
  count, not qualified G4 closure. Full editor shell, Preview surface, WS1/WS7 visual acceptance and
  cross-device behavior are not covered.
- **Synthetic LF layout in the worker fixture.** The worker evidence uses a 4×4 floor chart and a
  4×2 wall chart with 3 active sites; production exhibition charts and pages are exercised in the
  mounted run but display-page eviction/cooldown policy remains WS5.
- **No cross-fade.** The atomic generation switch is implemented; a dual-slot 120 ms same-epoch
  cross-fade was not proposed (it needs an ADR amendment).
- **WS8 handoff.** Spectral-first/U-store receiver extensions must continue to consume the
  resident generation by ID and publish through the same navigation channels; U is not evaluated
  in this WS2 term.
- **No campaign/policy work.** Scheduling, cooldown policy, eviction, upload pacing and budget
  selection remain WS5; WS2's navigation term requires no camera cooldown because it launches no
  world sampling during camera input.
