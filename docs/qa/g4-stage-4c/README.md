# G4 Stage 4c · visual qualification evidence

**Status: Stage 4c implementation complete; owner acceptance pending for U1, U3 and U4.**
This package is evidence and recommended dispositions for owner adjudication. It does not
claim owner acceptance and does not merge, enqueue, or expand into 3c mounted recovery, 5c
or 6a.

## Files

| File | Contents |
| --- | --- |
| `u1-contact-sheet.png` | 4 matched U1 scenes (neutral, coloured wall, prism on coloured wall, bounce) × 4 colour policies = 16 CPU-raytraced 240×160 optical frames with matched physical Y (CIE 1931 observer and Rec.709, printed to 4 decimals), display luminance, saturation, attribution, eval/raytrace timings and pixel delta versus the bounded-display baseline. |
| `u3-contact-sheet.png` | 3 CPU-raytraced 240×160 frames of the same V1 lens-and-room scene (48×32 sphere tessellation): full gated hybrid (1 sample/px), full dispersive replay (screen-independent 12-stratum wavelength integration), and labelled terminal fallback (`maxDepth: 1`, 12 strata); plus matched missing energy, display luminance, CPU trace time, payload bytes, U-store bytes, core/fringe/caustic/rim-miss pixel counts and separated caustic-hit vs grazing-rim labels. |
| `u4-contact-sheet.png` | 3 × 3 CPU-raytraced 240×160 frames on identical `[0, 0, 0]` sphere geometry: Lambert RGB, Lambert crossed spectral, coupled dielectric dry, coupled crossed spectral, coupled wet porous, coupled wet nonporous, Charlie RGB, Charlie crossed spectral and dispersive replay (Cauchy glass sphere); each with linear/display values, graded sRGB8, measured limits, alternatives and recommended disposition, plus a structured summary table of measured limits/alternatives (no raw JSON dump). |
| `visual-evidence.json` | Compact matched data: U1 scene/policy values, U3 missing/timing/memory fields and `u3Meta` (strata, core/fringe/caustic/rim-miss counts and separated label sets), U4 family/field values and crossed-field gaps, all image metrics (including mean non-background linear luminance), pixel deltas, per-panel `displayScale` in `renders` (all `1.0000`), eval/raytrace timings, all 28 evidence/render gates, status and recommendations (no embedded images). |

## Reproduction (repo root)

```sh
node apps/editor/tests/e2e/g4-stage-4c/visual.mjs docs/qa/g4-stage-4c
npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-4c/run.ts
npx vitest run --mode fast apps/editor/tests/lib/render/g4/stage-4c-qualification.test.ts
```

The visual driver runs the deterministic qualification harness in Node (37 guards), computes
28 CPU-raytraced 2D optical frames through the real G3/G4 evaluators in `optical-frames.ts`,
rasterizes the three contact sheets in headless Chromium (sheet layout only; no WebGL/GPU),
writes the compact JSON, and exits non-zero if any harness guard, evidence gate or render gate
fails. The run recorded here passed 37/37 harness guards and 28/28 gates (12 evidence gates
+ 16 render gates).

## Render path and limits

- Renderer: genuine CPU raytracing in `apps/editor/tests/e2e/g4-stage-4c/optical-frames.ts`
  at 240 × 160 per panel with one shared exposure EV 0.5, E2 `projectDisplayNonNegative`
  display projection and spatial-v1 shoulder/sRGB grading. Every panel is computed through
  the real evaluators: `traceEyePathSample`, `composeCausticSample`, `evaluateExactResponse`,
  `evaluateExactKernelRgb`, `resolveDiffuseKernel`, `wetFilmCraftBsdf`, Cauchy prism
  refraction and spectral-eye-suffix replay. There is no WebGL, no GPU path and no
  inspection-prop tinting; panels are not colour swatches.
- Environment: deterministic pure-CPU computation in Node/Vite SSR and the browser page;
  headless Chromium is used only to lay out and screenshot the sheets. This is not
  hardware-GPU or WebGPU qualification, and the panels are deterministic CPU qualification
  renders, not Grand Hall acceptance images.
- **What the panels depict (honest framing):**
  - U1 neutral & coloured-wall: analytic room geometry (`roomHit`) + exact G4 response
    kernels (`resolveDiffuseKernel`, `evaluateRgbKernel`, `exactSpectralScalar`), with
    analytic Gaussian `causticBounceField` terms in `joint-composition`. (No V1
    `opticalWorld` or `traceEyePathSample` is used on those two columns.)
  - U1 prism on coloured wall: Cauchy Snell forward splat onto a 160×110 wall grid + exact
    G4 Lambert kernel + analytic prism glass & `prismCausticTerms` in `joint-composition`,
    showing the dispersed red-to-violet band versus the RGB-boundary control. (No V1
    `opticalWorld` or `traceEyePathSample` is used on the prism column.)
  - U1 bounce: real V1 floor/box `opticalWorld` with separate retained-Q and explicit-U
    receiver grids traced through `traceEyePathSample` and composed with
    `composeCausticSample` (analytic `bouncePrimaryHit` for the ordinary room shading).
  - U3: real V1 lens-and-room `opticalWorld` (floor + 48×32 glass lens sphere) traced
    through `traceEyePathSample` + `composeCausticSample` on lens pixels (analytic
    `u3LensOrdinary`/`u3Shade` for the ordinary background). `gated-hybrid` uses the
    constant-IOR 1.55 lens (1 sample/px) and state-gated retained-Q caustic;
    `dispersive-replay` uses the Cauchy lens (`a = 1.5, b = 0.02`) with screen-independent
    12-stratum spectral-eye-suffix quadrature replay per lens pixel (`u_k = (k + 0.5) / 12`
    on the wavelength draw and `0.5` on subsequent Fresnel/continuation draws via
    `wavelengthSampler`, matching `gated-hybrid`, averaging linear channels across strata);
    `terminal-fallback` uses the same 12 strata on the Cauchy world with `maxDepth: 1` and
    the labelled `terminal-depth-cap` omission. The localized caustic integrates cleanly
    inside the full-spectrum core with natural chromatic dispersion fringes at the caustic
    boundary where Cauchy-refracted wavelengths cross `U3_CAUSTIC_RADIUS`, and disappears in
    the terminal panel while the ordinary room, lens and shadow stay identical. Card labels
    separate qualified caustic hits from grazing-rim / off-grid exits.
  - U4: all 9 panels ray-traced on identical `[0, 0, 0]` analytic sphere geometry. The 8
    BSDF spheres evaluate exact G4 kernels (`resolveDiffuseKernel`, `evaluateRgbKernel`,
    `exactSpectralScalar`, `wetFilmCraftBsdf`) for Lambert, coupled dielectric (dry, wet
    porous, wet nonporous), Charlie sheen and crossed 450/520/620 nm spectral fields; the
    dispersive glass sphere traces Cauchy Snell refraction/TIR + `fresnelDielectric` +
    `projection(λ)` over 400–700 nm (while its matched numeric row comes from the harness
    `spectral-eye-suffix` replay), so `Δpx vs Lambert` and visual inspection compare
    material/spectral response only.
- All panels use the shared exposure EV 0.5 and `displayScale` `1.0000`; captions and
  `visual-evidence.json` (`renders.*.displayScale`) record it.
- Timings are in-process wall time: U1 policy evaluation averages ~7 µs per panel
  (evaluation math only, not full path trace); CPU raytrace frame times are recorded per
  panel in the JSON (U1 ~0.1–1.2 s per frame, U3 ~111–112 ms pixel-buffer pass with the
  12-stratum `traceEyePathSample` loop accounting for ~50 s total, U4 61–573 ms per frame;
  host-dependent). U3 CPU trace is the median of 7 warmed in-process `traceEyePathSample`
  calls on the real V1 fixture (recorded here 0.163 ms full replay vs 0.021 ms terminal;
  short CPU wall-time medians vary per run).
  Values vary with the host.
- Memory in the JSON is deterministic UTF-8 JSON payload bytes of the returned sample
  record and real V1 U store, not peak hardware memory or GPU residency.
- `analyzePixels` accumulates linear luminance only over object pixels
  (`distance > 18` from the raytracer background `BACKGROUND_RGB`).

## U1 matched results (from this recorded run)

Optical values are linear RGB / Y; `Yobs` and `Y709` are printed to 4 decimals so small
physical gaps stay visible; `Δpx` is mean absolute sRGB channel difference versus the
labelled bounded-display baseline raytraced frame (`0` means display-identical by E2
construction). All harness parities match at `0` max abs: prism spectral-first vs harness
suffix-eye-join, prism RGB-boundary vs harness boundary, and bounce joint vs harness
combined.

| Scene | Policy | Y observer | Y Rec.709 | Display Y | Sat | Δpx vs baseline |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Neutral | separate-rgb-projection | 0.4244 | 0.4234 | 0.4234 | 0.061 | 0.00 |
| Neutral | bounded-display-projection (baseline) | 0.4244 | 0.4234 | 0.4234 | 0.061 | baseline |
| Neutral | spectral-first | 0.4244 | 0.4234 | 0.4234 | 0.061 | 0.00 |
| Neutral | joint-composition | 0.8492 | 0.8560 | 0.8560 | 0.292 | 34.52 |
| Coloured wall | separate-rgb-projection | 0.0471 | 0.0343 | 0.0343 | 1.000 | 12.39 |
| Coloured wall | bounded-display-projection (baseline) | 0.0235 | 0.0191 | 0.0191 | 1.000 | baseline |
| Coloured wall | spectral-first | 0.0301 | 0.0191 | 0.0191 | 1.000 | 0.00 |
| Coloured wall | joint-composition | 0.4549 | 0.4517 | 0.4517 | 0.348 | 47.00 |
| Prism on coloured wall | separate-rgb-projection | 0.1524 | 0.1666 | 0.1666 | 1.000 | 0.46 |
| Prism on coloured wall | bounded-display-projection (baseline) | 0.1293 | 0.1392 | 0.1392 | 1.000 | baseline |
| Prism on coloured wall | spectral-first | 0.1286 | 0.1392 | 0.1392 | 1.000 | 0.00 |
| Prism on coloured wall | joint-composition | 0.4248 | 0.4326 | 0.4326 | 0.513 | 44.91 |
| Bounce (Q + U + spectral) | separate-rgb-projection | 0.0432 | 0.0517 | 0.0517 | 1.000 | 2.91 |
| Bounce (Q + U + spectral) | bounded-display-projection (baseline) | 0.0507 | 0.0548 | 0.0548 | 1.000 | baseline |
| Bounce (Q + U + spectral) | spectral-first | 0.0473 | 0.0548 | 0.0548 | 1.000 | 0.00 |
| Bounce (Q + U + spectral) | joint-composition | 0.4721 | 0.4874 | 0.4874 | 0.588 | 36.42 |

Key matched observations:

- Response order is visible: prism RGB-boundary vs spectral-first is `4.087` mean |ΔsRGB|
  inside the projected prism band ROI (full-frame 0.463; relative linear gap 0.2297);
  coloured wall is `12.386`. The separate RGB projection also flips physical observer Y
  relative to the bounded baseline (prism 0.1524 vs 0.1293; coloured wall 0.0471 vs 0.0235).
- Prism spatial dispersion is visible in the spectral-first raytraced frame: the projected
  band ROI `[183, 48]–[228, 139]` has red `2036` px, green `428` px and blue/violet `1231`
  px with ordered x-centroids (blue → green → red, min gap `6.5` px, chromatic bounds `11.0%`
  of the frame).
- The labelled bounded display baseline and spectral-first share the E2 display projection
  (`max` channel delta `0`), while signed linear spectral-first preserves negative lobes and
  changes physical Y (coloured wall linear `[0.1601, -0.0280, 0.0696]`, Y observer 0.0301 vs
  bounded 0.0235). The display trade-off and physical trade-off are therefore reported
  separately.
- Joint composition includes matched ordinary `[0.2, 0.18, 0.15]` + retained Q
  `[0.1216, 0.1098, 0.0968]` + explicit U `[-0.0103, 0.1986, -0.0092]` + the scene spectral
  term; bounce joint `[0.2674, 0.5780, 0.2379]` matches the harness combined exactly, and the
  raytraced joint panel differs from the bounded baseline by mean |ΔsRGB| `36.423`.
- Only `spectral-first` and `joint-composition` panels carry `linear-spectral-first`;
  `separate-rgb-projection` panels use `projectDisplayNonNegative` directly and never
  carry that label (enforced by the `u1-separate-rgb-labels-no-spectral-first` gate).
- `u1-yobs-four-decimals` checks that all 16 captions print `Yobs`/`Y709` to 4 decimals and
  that the bottom bar shows prism spectral-first vs bounded `Yobs` `0.1286` vs `0.1293`.

**Recommended U1 disposition for owner adjudication (owner acceptance pending):** keep
spectral-first linear composition with a separate labelled E2 non-negative display
projection; retain the separate RGB-boundary control only as a comparison baseline; do not
promote RGB projection before response. The harness selects no winner.

## U3 matched results (from this recorded run)

Fixed ordinary control `[0.2000, 0.1800, 0.1500]` is held equal in every panel.

| Panel / metric | Value |
| --- | --- |
| Full gated-hybrid linear / display | `[0.7411, 1.2304, 1.7097]` / `[0.7411, 1.2304, 1.7097]`, display Y 1.1610, payload 1757 B; labels `test`, `lambert`, `local-q-exact`, `patch-constant-bounce`, `stage-3a-caustic-bounce`, `diffuse-continuation`; `terms.explicitU` is `[0, 0, 0]` and this panel emits no `explicit-u-fallback`/`explicit-u-only` label; shared exposure EV 0.5, `displayScale` 1.0000, mean non-bg linear luminance 0.232, 1 sample/px, caustic pixels 5563 (core 5563, fringe 0), rim/miss 1836 (off-grid 831) |
| Full dispersive replay linear / display | `[0.2953, 0.2231, 0.1473]` / `[0.2953, 0.2231, 0.1473]`, display Y 0.2330, `displayScale` 1.0000, mean non-bg linear luminance 0.187, 12 strata/px (screen-independent), caustic pixels 5601 (core 5223, fringe 421), rim/miss 2176 (off-grid 1222), labels include `dispersive-eye-suffix-replayed`, `single-dual-projection`, `wavelength-continuous-suffix` |
| Labelled terminal fallback linear / display | `[0.2000, 0.1800, 0.1500]` / `[0.2000, 0.1800, 0.1500]`, display Y 0.1821, `displayScale` 1.0000, mean non-bg linear luminance 0.168, 12 strata/px, caustic pixels 0 (core 0, fringe 0), rim/miss 7399 (off-grid 0), payload 799 B, labels `explicit-u-store-absent`, `spectral-wavelength-sampled`, `delta-event`, `terminal-depth-cap`, `qualified: false` |
| Missing linear (full replay − terminal) | `[0.0953, 0.0431, -0.0027]` |
| Omitted-mass bound | 0.4061 |
| Display luminance gap | 0.2330 vs 0.1821 → 21.84% relative gap |
| Rendered difference | mean \|ΔsRGB\| 4.475, max 42, 14.5% of pixels differ by >8 levels; terminal mean non-bg linear luminance 0.168 < replay 0.187 |
| Localized caustic loss | ROI 5519 px (ΔsRGB > 8; 17.9% of frame bounds), mean linear luminance drops 0.136 (0.352 → 0.216), outside-ROI mean \|ΔsRGB\| 0.008; gated-hybrid vs replay mean \|ΔsRGB\| 7.863 (max 92) |
| CPU trace median (7 warmed calls) | 0.163 ms full replay vs 0.021 ms terminal (real V1 fixture; CPU wall time, varies per run) |
| Payload bytes | 2079 B full replay sample vs 799 B terminal sample; real V1 U store 1706 B (gated hybrid) |

U3 `terms` are additive on every panel: `ordinary + retainedQ + explicitU + spectral = combined`
with `terms.spectral = [0, 0, 0]` (the retained-Q term already holds the replay radiance).
`gated-hybrid` scores the retained-Q path and explicitly records `terms.explicitU = [0, 0, 0]`.
The `u3-render-localized-caustic-loss` gate requires the ROI luminance drop, outside-ROI
mean |ΔsRGB| < 1, and caustic pixels > 0 for hybrid/replay but 0 for terminal.

**Recommended U3 disposition for owner adjudication (owner acceptance pending):** retain full
state-gated coverage (state-gated retained-Q path and dispersive suffix replay; explicit U
is scored in the separate harness `full-explicit` qualification) as the qualified default;
keep the terminal-depth-cap fallback clearly labelled and fail closed, never implicit. Owner
decides any default that sacrifices coverage.

## U4 matched results (from this recorded run)

| Panel | Family | Field / policy | Linear combined | Display linear | Graded sRGB8 | Display Y | Gap vs matched RGB field | Δpx vs Lambert |
| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: |
| `lambert` | Lambert | RGB / explicit-U rank-1 | 0.2764, 0.2516, 0.2073 | 0.2764, 0.2516, 0.2073 | 143, 137, 126 | 0.254 | — | — |
| `lambertSpectral` | Lambert | crossed 450/520/620 nm | 0.4335, 0.3146, 0.3230 | 0.4335, 0.3146, 0.3230 | 176, 152, 154 | 0.341 | 36.8% | 19.38 |
| `coupledDry` | Coupled dielectric | RGB / dry coated | 0.2718, 0.2485, 0.2087 | 0.2718, 0.2485, 0.2087 | 142, 137, 126 | 0.251 | — | 3.56 |
| `coupledSpectral` | Coupled dielectric | crossed 450/520/620 nm | 0.4084, 0.3065, 0.3262 | 0.4084, 0.3065, 0.3262 | 171, 150, 155 | 0.330 | 32.3% | 22.20 |
| `coupledWetPorous` | Coupled dielectric | RGB / wet porous | 0.2496, 0.2235, 0.1846 | 0.2496, 0.2235, 0.1846 | 137, 130, 119 | 0.226 | — | 14.29 |
| `coupledWetNonporous` | Coupled dielectric | RGB / wet nonporous | 0.2670, 0.2440, 0.2048 | 0.2670, 0.2440, 0.2048 | 141, 135, 125 | 0.246 | — | 6.59 |
| `charlie` | Charlie sheen | RGB / field-matched lowrank-24 | 0.2469, 0.2303, 0.2003 | 0.2469, 0.2303, 0.2003 | 136, 132, 124 | 0.232 | — | 9.03 |
| `charlieSpectral` | Charlie sheen | crossed 450/520/620 nm | 0.3272, 0.2712, 0.2992 | 0.3272, 0.2712, 0.2992 | 155, 142, 149 | 0.285 | 25.2% | 24.15 |
| `dispersive` | Dispersive eye suffix | real V1 spectral replay | 0.2953, 0.2231, 0.1473 | 0.2953, 0.2231, 0.1473 | 148, 130, 107 | 0.233 | — | 24.00 |

All 9 panels are qualified, additive attribution is exact within 1e-12
(`ordinary + retainedQ + explicitU + spectral = combined`, with `terms.spectral = [0, 0, 0]`
on every U4 panel), crossed-field samples use the real V1 U-store spectral events, and all
9 panels are CPU-raytraced on identical `[0, 0, 0]` sphere geometry (the 8 BSDF spheres
evaluate exact G4 kernels and `wetFilmCraftBsdf`; the dispersive panel traces a Cauchy Snell
glass sphere over 400–700 nm while its matched numeric row comes from the harness
`spectral-eye-suffix` replay). All 9 panels are non-uniform and differ from Lambert by mean
|ΔsRGB| 3.56–24.15 (material/spectral response only, no silhouette change). The dispersive
frame has `4203` saturated pixels across all `12` hue buckets (blue/violet `409` px) versus
Lambert `8` buckets (blue/violet `0` px), making the chromatic dispersion visible; the
`u4-render-dispersive-chromatic-visible` gate checks this. The U4 sheet renders a structured
summary table of limits/alternatives; the `u4-no-raw-json-dump` gate rejects raw JSON text.

Measured limits and alternatives (full values in `visual-evidence.json` under `f8`, `f13`,
`wetAdmission`):

- **Lambert:** separable exact rank-1; relight matches exact 2.17e−19 plus linear gain
  `[1.75, 1.75, 1.75]`; crossed spectral gap 36.8%.
- **Coupled dielectric diffuse:** dry/coated/anisotropic qualified; normal/grazing ratio
  1.45, frame rotation 2.19e−3; wet porous/nonporous kernel-vs-exact 1.39e−17 and
  moment-vs-exact 2.17e−19 / 1.08e−19; wet/dry relative gaps 0.227 porous / 0.120
  nonporous (F13); wet admission dry refused `dry-descriptor-not-wet`, porous/nonporous
  admitted; partial coverage, invalid porosity, wrong family and dry coat/sheen/anisotropy
  fail closed. Partial coverage stays on the Stage 4b bridge.
- **Charlie sheen:** non-separable moments fail closed (`non-separable-response`);
  field-matched policy selects `lowrank-24` (`low-rank-joint`, RMS 4.92e−3) on RGB and
  `bins-40x20` (RMS 1.75e−2) on narrowband/monochromatic; wrong basis/family/bound fail
  closed. Alternatives retained in f8.
- **Dispersive eye suffix:** common-node spectral replay qualifies (1 dual projection);
  RGB-boundary control fails closed and projects twice. A 4096-draw deterministic
  64-stratum check is reported honestly as stratified quadrature parity: it matches join to
  8.37e−15 relative error (0.185 from boundary) because `beta[0] = 1` averages identical
  copies of `eyeJoin.rgb`, not independent samples. A genuine unstratified pseudo-random MC
  check (4096 draws, seed `0x4d`) gives relative error 0.0593 to join, relative standard
  error 0.0399 and z-score 1.74 (0.233 from boundary); zero-radiance receiver hits score
  `[0, 0, 0]` with no replay labels, and replay is consumed at most once per eye path
  (multi-contribution reuse fails closed with `dispersive-eye-suffix-replay-reuse` and
  `qualified: false`).

**Recommended U4 dispositions for owner adjudication (owner acceptance pending):**

- **Lambert:** accept separable exact rank-1; crossed spectral field qualified.
- **Coupled dielectric diffuse:** accept coupled dry/coated/anisotropic plus wet
  porous/nonporous admission; keep partial-coverage wet exclusion on the Stage 4b bridge and
  keep the measured limit envelope visible.
- **Charlie sheen:** accept independently with the field-matched representation policy
  (lowrank-24 on RGB, bins-40x20 on narrowband/monochromatic); keep non-separable cases
  fail-closed.
- **Dispersive eye suffix:** accept single-dual-projection spectral replay and fail-closed
  RGB-boundary control.

## Gates

28/28 gates passed in the recorded run: 12 matched evidence gates (U1 scene/policy count,
report parity, display projection feasibility, prism response-order gap, signed wall lobe,
U3 state-gated qualification, U3 missing energy/resources, U4 nine qualified panels, U4
crossed spectral fields, no `linear-spectral-first` on separate RGB projection panels,
additive attribution parity on every U1/U3/U4 panel, and U4 descriptor material parameters)
and 16 render gates:

1. `render-path-cpu-raytrace` — backend `cpu-raytrace`, shared exposure EV 0.5, 240×160
   frames through the real G3/G4 evaluators, no WebGL/GPU.
2. `render-no-near-black-panels` — all 28 panels have mean non-bg linear luminance > 0.015
   and mean non-bg sRGB sum > 60.
3. `u1-yobs-four-decimals` — all 16 U1 captions print Yobs/Y709 to 4 decimals; prism
   spectral-first vs bounded Yobs `0.1286` vs `0.1293`.
4. `u1-render-panels-nonuniform` — 16 U1 raytraced panels non-uniform.
5. `u1-render-response-order-visible` — prism spectral-first vs RGB-boundary mean |ΔsRGB|
   4.087 in band ROI (full-frame 0.463); coloured wall 12.386.
6. `u1-prism-spatial-dispersion-visible` — prism band ROI hue zones red 2036 px, green
   428 px, blue/violet 1231 px, ordered x-centroids (min gap 6.5 px), chromatic bounds 11.0%
   of frame.
7. `u1-render-joint-visible` — bounce joint vs bounded baseline mean |ΔsRGB| 36.423.
8. `u3-render-missing-energy-visible` — terminal vs replay mean |ΔsRGB| 4.475 (max 42,
   >8 14.5%).
9. `u3-render-localized-caustic-loss` — ROI 5519 px (17.9% bounds), linear luminance drop
   0.136 (0.352 → 0.216), outside-ROI mean |ΔsRGB| 0.008, caustic pixels hybrid 5563 /
   replay 5601 / terminal 0.
10. `u3-dispersive-multiwavelength-integration` — replay/terminal 12 strata/px
    (screen-independent `u_k = (k + 0.5) / 12`), full-spectrum core 5223 px, dispersion
    fringe 421 px, caustic 5601 px, rim/miss 2176 px (off-grid 1222 px).
11. `render-nonbackground-luminance-sanity` — finite mean non-bg linear luminance in (0,1]
    satisfying Jensen convexity (`>= linearized mean sRGB - 1e-3`, max shortfall `0.00e+0`),
    saturation in [0,1], non-background fraction in (0,1] on all 28 panels.
12. `u3-render-terminal-darker-than-replay` — terminal mean non-bg linear luminance 0.168 <
    dispersive replay 0.187; replay saturated pixels 74 across 3 hue buckets.
13. `u4-render-panels-nonuniform` — 9 U4 raytraced panels non-uniform.
14. `u4-render-family-separation-visible` — U4 vs Lambert mean |ΔsRGB| range 3.564–24.147.
15. `u4-render-dispersive-chromatic-visible` — dispersive sphere 4203 saturated pixels across
    12 hue buckets (blue/violet 409 px) vs Lambert 8 buckets (blue/violet 0 px).
16. `u4-no-raw-json-dump` — U4 sheet has a structured summary table with all four families
    and no raw JSON text.

The driver exits non-zero on any failed gate, any failed harness guard, or any page error.

## Recommended dispositions — owner acceptance pending

Implementation is complete for Stage 4c code, matched harness and this software-rendered
visual evidence (deterministic CPU-raytraced 2D optical frames). Owner acceptance remains
pending for U1 visible colour policy, U3 state-gated default coverage and U4 material/receiver
claims. No production auto-activation, worker/options wiring, UI, schema, mounted-recovery
(3c), adaptive sampling (5c) or Stage 6a work is included.
