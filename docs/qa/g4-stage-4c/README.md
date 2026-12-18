# G4 Stage 4c · visual qualification evidence

**Status: Stage 4c implementation complete; owner acceptance pending for U1, U3 and U4.**
This package is evidence and recommended dispositions for owner adjudication. It does not
claim owner acceptance and does not merge, enqueue, or expand into 3c mounted recovery, 5c
or 6a.

## Files

| File | Contents |
| --- | --- |
| `u1-contact-sheet.png` | 4 matched U1 scenes (neutral, coloured wall, prism on coloured wall, bounce) × 4 colour policies = 16 software-rendered 3D panels with matched physical Y (CIE 1931 observer and Rec.709), display luminance, saturation, attribution, eval/render timings and pixel delta versus the bounded-display baseline. |
| `u3-contact-sheet.png` | 3 software-rendered panels (full gated hybrid, full dispersive replay, labelled terminal fallback) plus matched missing energy, display luminance, CPU trace time, payload bytes, U-store bytes and labels. |
| `u4-contact-sheet.png` | 3 × 3 software-rendered panels on identical sphere geometry: Lambert RGB, Lambert crossed spectral, coupled dielectric dry, coupled crossed spectral, coupled wet porous, coupled wet nonporous, Charlie RGB, Charlie crossed spectral and dispersive replay; Three.js material parameters come from the real G4 descriptor shading parameters (`roughness`, `clearcoat`, `clearcoatRoughness`, `sheen`, `sheenRoughness`, wet `filmRoughness`); each with linear/display values, graded sRGB8, measured limits, alternatives and recommended disposition. |
| `visual-evidence.json` | Compact matched data: U1 scene/policy values, U3 missing/timing/memory fields, U4 family/field values and crossed-field gaps, all image metrics (including mean non-background linear luminance), pixel deltas, per-panel `displayScale` in `renders`, eval/render timings, all 22 evidence/render gates, status and recommendations (no embedded images). |

## Reproduction (repo root)

```sh
node apps/editor/tests/e2e/g4-stage-4c/visual.mjs docs/qa/g4-stage-4c
npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-4c/run.ts
npx vitest run --mode fast apps/editor/tests/lib/render/g4/stage-4c-qualification.test.ts
```

The visual driver runs the deterministic qualification harness in Node (37 guards), renders
28 real 3D panels in headless Chromium with SwiftShader software WebGL2, writes the three
contact sheets and the compact JSON, and exits non-zero if any harness guard, evidence gate
or render gate fails. The run recorded here passed 37/37 harness guards and 22/22 gates
(12 evidence gates + 10 render gates).

## Render path and limits

- Renderer: existing product factory `createProductRenderer(canvas, 'webgl2', 'preview')`
  with the existing product offscreen path `renderInspectionFrame` (grazing inspection
  lighting/geometry, sRGB 8-bit readback, 360 × 240 panels). This is not colour swatches and
  not a separate renderer.
- Environment: headless Chromium `153.0.8010.12` on ANGLE / SwiftShader software WebGL2
  (`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader
  driver)`), backend `webgl2`. It is not hardware-GPU or WebGPU qualification, and the
  panels are inspection scenes rather than Grand Hall acceptance images.
- **What the panels depict (honest framing):** the panels map single-sample G4 harness
  linear/display RGB outputs onto Three.js inspection props. They are material/colour
  inspection previews rendered through the product renderer, not raytraced G4 caustics or
  refracted dispersion frames; those remain Stage 6a work.
- All 9 U4 panels use the same `sphere` geometry so `Δpx vs Lambert` and visual inspection
  compare material/spectral response only. Material parameters come from each panel's real
  G4 descriptor shading parameters; no hardcoded sheen colour is used.
- HDR panels are normalized with one uniform per-panel `displayScale`
  (`1 / max(display channel)` when the maximum exceeds 1) before per-surface shading, so
  G/B are not clipped inconsistently across surfaces. `gated-hybrid` uses `displayScale`
  `0.5849` (max channel `1.7097`); all other panels use `1.0000`. Captions and
  `visual-evidence.json` (`renders.*.displayScale`) record it.
- Timings are in-process wall time: U1 policy evaluation averages ~7.0 µs per panel
  (evaluation math only, not full path trace); panel render averages ~170 ms under
  SwiftShader software WebGL2; U3 CPU trace is the median of 7 warmed in-process
  `traceEyePathSample` calls on the real V1 fixture (recorded here 0.185 ms full replay vs
  0.021 ms terminal). Values vary with the host and software renderer.
- Memory in the JSON is deterministic UTF-8 JSON payload bytes of the returned sample
  record and real V1 U store, not peak hardware memory or GPU residency.

## U1 matched results (from this recorded run)

Optical values are linear RGB / Y; `Δpx` is mean absolute sRGB channel difference versus the
labelled bounded-display baseline render (`0` means display-identical by E2 construction).
All harness parities match at `0` max abs: prism spectral-first vs harness suffix-eye-join,
prism RGB-boundary vs harness boundary, and bounce joint vs harness combined.

| Scene | Policy | Y observer | Y Rec.709 | Display Y | Sat | Δpx vs baseline |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Neutral | separate-rgb-projection | 0.4244 | 0.4234 | 0.4234 | 0.061 | 0.00 |
| Neutral | bounded-display-projection (baseline) | 0.4244 | 0.4234 | 0.4234 | 0.061 | baseline |
| Neutral | spectral-first | 0.4244 | 0.4234 | 0.4234 | 0.061 | 0.00 |
| Neutral | joint-composition | 0.8492 | 0.8560 | 0.8560 | 0.292 | 12.12 |
| Coloured wall | separate-rgb-projection | 0.0471 | 0.0343 | 0.0343 | 1.000 | 5.86 |
| Coloured wall | bounded-display-projection (baseline) | 0.0235 | 0.0191 | 0.0191 | 1.000 | baseline |
| Coloured wall | spectral-first | 0.0301 | 0.0191 | 0.0191 | 1.000 | 0.00 |
| Coloured wall | joint-composition | 0.4549 | 0.4517 | 0.4517 | 0.348 | 56.43 |
| Prism on coloured wall | separate-rgb-projection | 0.1524 | 0.1666 | 0.1666 | 1.000 | 2.45 |
| Prism on coloured wall | bounded-display-projection (baseline) | 0.1293 | 0.1392 | 0.1392 | 1.000 | baseline |
| Prism on coloured wall | spectral-first | 0.1286 | 0.1392 | 0.1392 | 1.000 | 0.00 |
| Prism on coloured wall | joint-composition | 0.4248 | 0.4326 | 0.4326 | 0.513 | 33.41 |
| Bounce (Q + U + spectral) | separate-rgb-projection | 0.0432 | 0.0517 | 0.0517 | 1.000 | 0.87 |
| Bounce (Q + U + spectral) | bounded-display-projection (baseline) | 0.0507 | 0.0548 | 0.0548 | 1.000 | baseline |
| Bounce (Q + U + spectral) | spectral-first | 0.0473 | 0.0548 | 0.0548 | 1.000 | 0.00 |
| Bounce (Q + U + spectral) | joint-composition | 0.4721 | 0.4874 | 0.4874 | 0.588 | 55.06 |

Key matched observations:

- Response order is visible: prism RGB-boundary vs spectral-first is `2.45` mean |ΔsRGB|
  (relative linear gap 0.2297); coloured wall is `5.86`. The separate RGB projection also
  flips physical observer Y relative to the bounded baseline (prism 0.1524 vs 0.1293;
  coloured wall 0.0471 vs 0.0235).
- The labelled bounded display baseline and spectral-first share the E2 display projection
  (`max` channel delta `0`), while signed linear spectral-first preserves negative lobes and
  changes physical Y (coloured wall linear `[0.1601, -0.0280, 0.0696]`, Y observer 0.0301 vs
  bounded 0.0235). The display trade-off and physical trade-off are therefore reported
  separately.
- Joint composition includes matched ordinary `[0.2, 0.18, 0.15]` + retained Q
  `[0.1216, 0.1098, 0.0968]` + explicit U `[-0.0103, 0.1986, -0.0092]` + the scene spectral
  term; bounce joint `[0.2674, 0.5780, 0.2379]` matches the harness combined exactly.
- Only `spectral-first` and `joint-composition` panels carry `linear-spectral-first`;
  `separate-rgb-projection` panels use `projectDisplayNonNegative` directly and never
  carry that label (enforced by the `u1-separate-rgb-labels-no-spectral-first` gate).

**Recommended U1 disposition for owner adjudication (owner acceptance pending):** keep
spectral-first linear composition with a separate labelled E2 non-negative display
projection; retain the separate RGB-boundary control only as a comparison baseline; do not
promote RGB projection before response. The harness selects no winner.

## U3 matched results (from this recorded run)

Fixed ordinary control `[0.2000, 0.1800, 0.1500]` is held equal in every panel.

| Panel / metric | Value |
| --- | --- |
| Full gated-hybrid linear / display | `[0.7411, 1.2304, 1.7097]` / `[0.7411, 1.2304, 1.7097]`, display Y 1.1610, payload 1757 B; labels `test`, `lambert`, `local-q-exact`, `patch-constant-bounce`, `stage-3a-caustic-bounce`, `diffuse-continuation`; `terms.explicitU` is `[0, 0, 0]` and this panel emits no `explicit-u-fallback`/`explicit-u-only` label; rendered with uniform `displayScale` 0.5849, mean non-bg linear luminance 0.1721 |
| Full dispersive replay linear / display | `[0.2953, 0.2231, 0.1473]` / `[0.2953, 0.2231, 0.1473]`, display Y 0.2330, `displayScale` 1.0000, mean non-bg linear luminance 0.0623, labels include `dispersive-eye-suffix-replayed`, `single-dual-projection`, `wavelength-continuous-suffix` |
| Labelled terminal fallback linear / display | `[0.2000, 0.1800, 0.1500]` / `[0.2000, 0.1800, 0.1500]`, display Y 0.1821, `displayScale` 1.0000, mean non-bg linear luminance 0.0374, payload 799 B, labels `explicit-u-store-absent`, `spectral-wavelength-sampled`, `delta-event`, `terminal-depth-cap`, `qualified: false` |
| Missing linear (full replay − terminal) | `[0.0953, 0.0431, -0.0027]` |
| Omitted-mass bound | 0.4061 |
| Display luminance gap | 0.2330 vs 0.1821 → 21.84% relative gap |
| Rendered difference | mean \|ΔsRGB\| 6.34, max 20, 86.0% of pixels differ by >8 levels; terminal mean non-bg linear luminance 0.0374 < replay 0.0623 |
| CPU trace median (7 warmed calls) | 0.185 ms full replay vs 0.021 ms terminal (real V1 fixture; CPU wall time) |
| Payload bytes | 2079 B full replay sample vs 799 B terminal sample; real V1 U store 1706 B (gated hybrid) |

U3 `terms` are additive on every panel: `ordinary + retainedQ + explicitU + spectral = combined`
with `terms.spectral = [0, 0, 0]` (the retained-Q term already holds the replay radiance).
`gated-hybrid` scores the retained-Q path and explicitly records `terms.explicitU = [0, 0, 0]`.

**Recommended U3 disposition for owner adjudication (owner acceptance pending):** retain full
state-gated coverage (state-gated retained-Q path and dispersive suffix replay; explicit U
is scored in the separate harness `full-explicit` qualification) as the qualified default;
keep the terminal-depth-cap fallback clearly labelled and fail closed, never implicit. Owner
decides any default that sacrifices coverage.

## U4 matched results (from this recorded run)

| Panel | Family | Field / policy | Linear combined | Display linear | Graded sRGB8 | Display Y | Gap vs matched RGB field | Δpx vs Lambert |
| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: |
| `lambert` | Lambert | RGB / explicit-U rank-1 | 0.2764, 0.2516, 0.2073 | 0.2764, 0.2516, 0.2073 | 143, 137, 126 | 0.254 | — | — |
| `lambertSpectral` | Lambert | crossed 450/520/620 nm | 0.4335, 0.3146, 0.3230 | 0.4335, 0.3146, 0.3230 | 176, 152, 154 | 0.341 | 36.8% | 5.70 |
| `coupledDry` | Coupled dielectric | RGB / dry coated | 0.2718, 0.2485, 0.2087 | 0.2718, 0.2485, 0.2087 | 142, 137, 126 | 0.251 | — | 2.04 |
| `coupledSpectral` | Coupled dielectric | crossed 450/520/620 nm | 0.4084, 0.3065, 0.3262 | 0.4084, 0.3065, 0.3262 | 171, 150, 155 | 0.330 | 32.3% | 4.51 |
| `coupledWetPorous` | Coupled dielectric | RGB / wet porous | 0.2496, 0.2235, 0.1846 | 0.2496, 0.2235, 0.1846 | 137, 130, 119 | 0.226 | — | 2.89 |
| `coupledWetNonporous` | Coupled dielectric | RGB / wet nonporous | 0.2670, 0.2440, 0.2048 | 0.2670, 0.2440, 0.2048 | 141, 135, 125 | 0.246 | — | 2.88 |
| `charlie` | Charlie sheen | RGB / field-matched lowrank-24 | 0.2469, 0.2303, 0.2003 | 0.2469, 0.2303, 0.2003 | 136, 132, 124 | 0.232 | — | 4.03 |
| `charlieSpectral` | Charlie sheen | crossed 450/520/620 nm | 0.3272, 0.2712, 0.2992 | 0.3272, 0.2712, 0.2992 | 155, 142, 149 | 0.285 | 25.2% | 5.96 |
| `dispersive` | Dispersive eye suffix | real V1 spectral replay | 0.2953, 0.2231, 0.1473 | 0.2953, 0.2231, 0.1473 | 148, 130, 107 | 0.233 | — | 2.26 |

All 9 panels are qualified, additive attribution is exact within 1e-12
(`ordinary + retainedQ + explicitU + spectral = combined`, with `terms.spectral = [0, 0, 0]`
on every U4 panel), crossed-field samples use the real V1 U-store spectral events, and all
9 panels render the same sphere geometry with Three.js material parameters driven by the
real G4 descriptor shading parameters (Lambert diffuse; coupled roughness/clearcoat with wet
film roughness/coat mapping; Charlie sheen colour/roughness from descriptor `sheen`;
dispersive same sphere with descriptor material). All 9 panels are non-uniform and differ
from Lambert by mean |ΔsRGB| 2.04–5.96 (material/spectral response only, no silhouette change).

Measured limits and alternatives (full values in `visual-evidence.json` under `f8`, `f13`,
`wetAdmission`):

- **Lambert:** separable exact rank-1; relight matches exact 2.17e−19 plus linear gain.
- **Coupled dielectric diffuse:** dry/coated/anisotropic qualified; normal/grazing ratio
  1.45, frame rotation 2.19e−3; wet porous/nonporous kernel-vs-exact 1.39e−17 and
  moment-vs-exact 2.17e−19 / 1.08e−19; porous-vs-dry gap 0.1961; partial coverage, invalid
  porosity, wrong family and dry coat/sheen/anisotropy fail closed. Partial coverage stays on
  the Stage 4b bridge.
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

22/22 gates passed in the recorded run: 12 matched evidence gates (U1 scene/policy count,
report parity, display projection feasibility, prism response-order gap, signed wall lobe,
U3 state-gated qualification, U3 missing energy/resources, U4 nine qualified panels, U4
crossed spectral fields, no `linear-spectral-first` on separate RGB projection panels,
additive attribution parity on every U1/U3/U4 panel, and U4 descriptor material parameters)
and 10 render gates (software WebGL2 backend, non-uniform U1 panels, visible U1
response-order difference, U1 bounded/spectral display match honesty, visible U1 joint
composition, visible U3 missing-energy difference, non-background luminance sanity in
`[0, 1]` and within 0.05 of linearized mean sRGB on all 28 panels, U3 terminal mean non-bg
linear luminance 0.0374 < dispersive replay 0.0623, non-uniform U4 panels, U4 family
separation on identical sphere geometry). `analyzePixels` now accumulates linear luminance
only over object pixels (`distance > 18`). The driver exits non-zero on any failed gate, any
failed harness guard, or any page error.

## Recommended dispositions — owner acceptance pending

Implementation is complete for Stage 4c code, matched harness and this software-rendered
visual evidence. Owner acceptance remains pending for U1 visible colour policy, U3 state-gated
default coverage and U4 material/receiver claims. No production auto-activation, worker/options
wiring, UI, schema, mounted-recovery (3c), adaptive sampling (5c) or Stage 6a work is included.
