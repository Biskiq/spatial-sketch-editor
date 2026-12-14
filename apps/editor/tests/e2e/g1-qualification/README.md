# G1 · Shaped fixtures, contact and penumbrae — qualification

The G1 exit of [directional optics](../../../../../docs/plans/t2-light-and-form/directional-optics.md):
a one-sided rectangular Area light and a pinned Type C practical, whose finite size softens contact
shadows on real receivers. D1 owns their **settled** direct term and installs it on the Stage as a
correction to the raster preview (below). The shared finite-emitter contract that E3 and G4 consume is
`apps/editor/src/lib/render/emitters/`. Thresholds are gates; the numbers below were recorded on the
PR head (Apple M-series, headless Chromium for the browser witness).

## Reproduce

```bash
cd apps/editor
G1_EVIDENCE=1 npx vitest run tests/e2e/g1-qualification
node tests/e2e/g1-qualification/run.mjs tests/e2e/g1-qualification/evidence/browser
G1_DEBUG=1 npx vitest run tests/e2e/g1-qualification/direct.test.ts   # per-site numbers
```

The unit contracts are `tests/lib/render/emitters/{sampling,polygon}.test.ts`,
`tests/lib/render/lights/shaped-fixture-lights.test.ts`,
`packages/project-model/tests/{photometry,scene-shaped-fixtures}.test.ts`. The browser runner starts an
isolated Vite server and exits non-zero on a failed gate or any page, console or HTTP error
(`G1_NO_ASSERT=1` records without asserting).

## The shared emitter contract

`emitters/` has no Scene, renderer or D1 import; a consumer passes plain vectors.

| Module | Contract |
| --- | --- |
| `sampling.ts` | Pure, renderer-free emitters: one-sided `rect` (`rectFromFrame` from a light's local frame, face `normalize(u × v)` stated once; a reversed winding flips the face and is tested), one-sided `disc`, distant `cone` (Sun/Moon cap) and delta `point`. `sampleEmitter` draws uniformly by area (pA = 1/area, pω = pA·d²/|n_L·−ω|) or in solid angle for a cone; `intersectEmitter` and `emitterPdf` give the reverse light-hit density of the same pair, so BSDF-sampled hits and next-event estimation share one density. `selectEmitter` / `selectionProbability` put the discrete source-choice probability into both MIS densities (`powerHeuristic`); a delta source has discrete mass and full next-event weight. The caller supplies its own uniforms. |
| `polygon.ts` | `polygonFormFactor`: exact unblocked form factor F of a one-sided Lambert polygon, horizon-clipped to the receiver hemisphere, so E_open = πLF. Receivers in the emitter plane take the in-plane limit. |
| `estimator.ts` | `estimateDirect`: area samples traced as V1 shadow segments, both endpoints offset first and the direction and finite length recomputed (`traceSample`). The **plain** branch averages L cosθ cosθ′/d² · T/p; the **control** branch is E_open − ⟨L cosθ cosθ′/d² · (1 − T)/p⟩, with E_open = πLF exact (`openIrradiance`), unbiased for any visibility. `auto` runs an independent pilot and picks the lower variance. A point or profiled point is one exact segment. `castShadow: false` (T ≡ 1) and an artistic Reach taper are tagged `quality: 'artistic'`, never physical. |
| `profile.ts` | `typeCProfile(table, peak, axes)`: the Type C angular factor h(ω)/h_peak in the fixture's photometric frame. |
| `energy.ts` | `duplicatedProxies`: a punctual source on an emitting face (within 5 cm of the plane, 10 cm of its edges) is a proxy that would count the panel's flux twice. |

## Authored state and playback

- **Scene format 25.** `light:'area'` `{color, width, height, flux, castShadow}`, emitting along local
  −Z, no `intensity`, `range`, cone or entity `scale`; `flux` in lm or `relative` with
  `lumensPerUnit`; Lᵥ = Φᵥ/(π·w·h) is derived. A Point may pin `profile {table}`: IES LM-63 Type C,
  `TILT=NONE`, declared symmetry, positive multiplier, licence. `intensity` remains candela along the
  table peak; admission preserves absolute candela and only a flux edit renormalizes
  (`profiledIntensityForFlux`). Unsupported tilt, non-monotone angles, unsupported symmetry or a
  missing licence refuse with their own codes. See [scene.md](../../../../../docs/reference/scene.md#transforms-and-validation).
- **One source id.** The light store realizes the Area's `RectAreaLight`; its luminous face is a
  world surface drawn by `area-light-faces.ts` with a MaterialStore lease, parented to that light,
  so both carry the entity's `userData.sourceId`. The face is decorative: it emits nothing, is
  excluded from LF5 skylight participants, takes no shadow and is not pickable. It shows the panel's
  own **scene-linear radiance** Lᵥ × colour in nits, carried as a Basic material `linear` colour
  (`material-descriptor.ts` → `finish-sampling.ts`), so no 8-bit sRGB value clips or dims it.
- **Raster.** r187's LTC `RectAreaLight` (the product renderer installs the LTC tables once,
  `installAreaLightTables`), unshadowed; the authored shadow request is carried to D1
  in `userData.castShadowRequest`. A profiled Point keeps its authored peak candela and carries
  the Type C factor `h(ω)/h_peak` in a TSL `light.colorNode`; `AnalyticLightNode` multiplies that
  colour by the shadow node afterwards, so the distribution is **upstream of visibility** and the
  raster shadow map scales the whole directional term. The table also stays on
  `userData.photometric` for D1's settled source. The authored Point `castShadow` switch sets both
  the raster shadow map and the D1 source's `shadow` flag. Interaction keeps the LF direct path
  and per-light map conventions unchanged.
- **Settled transport (D1).** `binding.ts` turns a `RectAreaLight` into a `rect` source (the old
  `unsupported-area-source` label is gone). Each receiver traces `shadowRays` area samples as
  finite V1 segments; a patch traces its stratified sample. `castShadow: false` is labelled
  `artistic-shadow-off`; a proxy Point on a panel face is labelled `duplicate-proxy-energy`.

## Settled direct installation

D1 publishes the settled direct term for a rectangular Area whose raster preview it can correct, and
the raster light stays on. The two add, they never overlap: in clear air the raster supplies the
**open** preview and D1 supplies the signed occlusion difference; in dense fog D1 replaces the whole
preview because the raster has no transmittance node. A profiled Point is not corrected: its colour
node and shadow map already carry the complete directional term.

| Guarantee | How |
| --- | --- |
| One receiver, two banks | The correction is packed beside the display bank (`diffuse/display-pack.ts`: `packDirectBank`, its own signed half-float tiles and exponent) and installed through the existing display receiver (`receiver.ts`: `correctionField`). A `SpatialEnvironmentNode` adds it to `reflectedLight.directDiffuse`; the environment bank is unchanged. No new pass or material class is needed. |
| No double counting | The correction is the control estimator's signed occlusion term, `mean g·(T − 1)` over `shadowRays` area samples, which is exactly 0 where the receiver is open (`directAt` is bitwise `[0,0,0]` there; the diagnostic display bank is `[0,0,0]` under a blocker while the direct bank carries the occlusion). |
| Direct response | The direct bank is shaded with the material's diffuse BRDF (`ρ_d/π`) and never through the environment's indirect response; see *Shading response*. |
| Provisional raster during interaction | When the display bank is detached or withheld (LF5 fallback), or the direct bank is retired (`installDisplay(null)`), only the raster preview shows. Raster playback keeps its LTC and map conventions; nothing waits on D1. |
| Scoped to what needs it | Shadowed Rects in clear air, and every Rect in dense fog where the preview must be replaced. A profiled Point gets no correction: its profile and shadow map are already one raster term. Ordinary Points, Spots, cones and the distant Sun/Moon likewise get no correction. |
| Authored shadow policy | In clear air a rectangle with `castShadow: false` is out of scope: its raster open term is the whole term, so no correction may darken it (`settledDirect`). In fog it is in scope because the preview has no medium term; the correction replaces it with the finite V1 result. Toggling shadow off then on recasts the term and equals a cold solve exactly (`direct.test.ts`). |
| Retention | Direct samples survive a solve. The row's `frame` is the emitter frame (centre, u, v): a move, turn or resize recasts every sample; a radiometric edit (colour, flux, intensity, table) keeps every sample, because radiance and the profile factor are applied when the correction is summed. A blocker edit recasts only crossing rays, and every path equals a cold rebuild within 1e-9. |
| Invalidation | `bounce-key.ts` folds `userData.castShadowRequest` and the photometric `{digest, candela, integral}` into the radiance key, so toggling an Area's shadow request or editing a profile detaches and reruns the producer instead of reusing a bank built for the old source. |
| Finite celestial sources | Sun and Moon stay `distant` delta sources in D1: E1's field is disc-free and the raster shadow map owns their visibility, so sampling their disc here would count it twice. The `cone` sampler remains the one implementation of finite angular extent for E3/G4; the half-covered-disc contract is qualified in `estimator.test.ts`. |

## Shading response

The display bank carries **irradiance**, not radiance. Its route is the environment term
(`context.irradiance` for Lambert, `context.iblIrradiance` for a `MeshStandardNodeMaterial`,
which the C2 craft surface is), and three's physical model applies the indirect response to it:
`(1 − ss − ms)` on diffuse plus the specular multiscatter that `iblIrradiance` also feeds.
That is correct for sky and bounce, but it is **not** the response a raster direct light gets.

The correction therefore has its own **direct-response channel**: a second, signed half-float
bank per receiver, added to `reflectedLight.directDiffuse` with the material's own diffuse
BRDF — `diffuseContribution/π` on a physical receiver (C2 included), `diffuseColor.rgb/π` on
Lambert. The correction never enters `indirectDiffuse`, specular multiscattering, sheen or
clearcoat. LF6 capture and hit variants never read the correction, or the bounce would count
D1's direct light a second time.

GPU probe on the production binding (`responseProbe` in `browser.ts`, both backends,
`evidence/browser/{webgpu,webgl2}.json`): a constant `E = 4` in the display bank and
`D = 1.5` in the direct bank, `ρ = 0.5`.

| Term | Lambert | matte physical | C2 dielectric (roughness 0.6) |
| --- | --- | --- | --- |
| Environment bank / directional light of the same `E` | 1.000000 | 1.000000 | — |
| Environment bank / analytical `E·ρ/π` | 1.000000 | 1.000000 | 0.967581 |
| Direct bank / analytical `D·ρ/π` | 1.000000 | 1.000000 | 1.000000 |
| Both banks, measured / each one's own law | — | — | 0.854714 / 0.854714 (2e-8) |

The C2 environment factor is three's own indirect response, including the specular
multiscatter of `iblIrradiance`. Carrying the correction there would have shaded it by
0.967581; the direct channel shades it by exactly 1.000000. The raster Area's LTC diffuse
(`directRectArea`) also applies no Fresnel to diffuse, so preview + correction is one direct
term on every material class for the Area fixture.

A raster **Point** applies `(1 − F(θ_h))` to its diffuse. That is the raster's own direct-model
difference (G3 owns the specular/direct model), not an environment-response error, and it is
orthogonal to the profile factor, which is applied before visibility. The raster Point witnesses
below cover Lambert and a C2 dielectric, with the shadow map on and off.

## Mathematical qualification (`estimator.test.ts`)

Independent fixtures (`world.ts`, `reference.ts`), not the Stage scene, with a dense-quadrature
reference.

| Check | Gate | Recorded |
| --- | --- | --- |
| Penumbra 10–90 % width, blocker 0.5 m / 1 m above, emitter 0.1 / 0.2 m | monotone in separation and size; profile within MC band of quadrature | geometric → measured: 0.0667 → 0.0539, 0.200 → 0.1615, 0.133 → 0.1074 |
| Contact umbra at the foot of a resting box | lit = 0 under the box, no self-shadow, no leak | 0 |
| Imported slat clipping the far emitter edge | within MC band of quadrature | x = −0.3: 0.896 vs 0.901; x = 0: 0.708 vs 0.727 |
| Disc behind a straight edge through its centre | 0.5 | 0.50001 |
| Flush-mounted emitter on its own ceiling | not blocked by its ceiling; blocked by anything off-plane | pass |
| Offset-then-recompute segment | length and direction from offset endpoints | pass |
| Open receiver, control branch | equals E_open exactly; plain agrees | control 0.080768 = open; plain 0.080763 (σ 1.7e-4); auto → control |
| Shadowed receiver | auto picks plain; control unbiased | ref 0.0047151, plain 0.0047235, control 0.0047159 |
| Cosine law and inverse square | exact | pass |
| Profiled Point flux and peak | ∫I dω = table flux; peak where the table peaks | 5313.80 vs 5313.50 lm (5.5e-5); peak γ 39.94°, C 89° (table 40°, 90°) |
| Half-covered solar disc (E3 consumer shape) | 0.5 | 0.50097 |

## Production witnesses

**D1 through the production light path** (`d1-integration.test.ts`): Scene entities →
`describeSceneLights` → light store → representation → `punctualSources` → `DiffuseEngine`
(`shadowRays: 4096`), against `estimateDirect` (16 384 plain samples) on an independent capture of
the same world.

| Receiver | D1 | Independent estimator | Exact open | σ |
| --- | --- | --- | --- | --- |
| open, below the panel | 45.788 | 45.783 | 42.818 (panel only) | 0.112 |
| beside the box (contact) | 78.414 | 78.415 | 72.982 | 0.076 |
| below the profiled pendant | 67.761 | 67.759 | 5.248 (isotropic preview) | 0.014 |

All agree within 1σ. Duplicate-proxy and artistic-shadow-off labels are asserted. The three solves run
in 0.64 s in total.

**Settled direct on display receivers** (`direct.test.ts`, 512 display rays per site against the
16 384-sample plain estimator on an independent capture; `evidence/direct-install*.json`):

| Site | Open preview | Correction | Installed | Estimator | Difference |
| --- | --- | --- | --- | --- | --- |
| open `(3.6, 0.02, 1.8)` | — | exactly 0 | = preview | — | 0 (no double count) |
| under the slat `(0.8, 0.02, 0.2)` | 50.514 | −50.510 | 0.0037 | 0 | 0.007 % of open |
| slat edge `(2.3, 0.02, 0.2)` | 11.542 | −6.858 | 4.684 | 4.677 | 0.02 σ (σ = 0.352) |

`settledDirect` now scopes the display correction to shadowed Rect Areas. A profiled Point has no
correction entry: its Type C factor is in the raster colour node upstream of the shadow map, so
with or without a shadow map the raster term is the whole term. `direct.test.ts` asserts that
scope, and the C2/Lambert raster gates below qualify the profile under both shadow states.

The packed half-float texel in the **direct** bank is −50.50 against a −50.510 component
(quantization only); the diagnostic display bank stays `[0,0,0]` under the slat, so the two banks
never mix. The completed system adds 32 rays per site: 4 704 display rays and 58 464 retained
engine bytes against 4 608 and 55 296 for the raster-only fill (+2.1 %, +5.7 %), with 3 168 bytes
of retained direct samples. On the GPU the direct bank is the same size as the display bank
(131 072 bytes at 256 sites, 49 152 at 81).

**Stage-mounted display witness** (`stageWitness` in `browser.ts`: the production receiver binding
`bindSkylightMaterial`, the path MaterialStore uses, on a Stage-style floor with the production
raster light and a real D1 solve; `evidence/browser/*.json`):

| Check | Gate | WebGPU | WebGL2 |
| --- | --- | --- | --- |
| Open site: installed / withdrawn raster preview | ≤ 2 % | 1.0272 / 1.0256 (+0.16 %) | 1.0272 / 1.0256 |
| Contact under the slat: installed / withdrawn | < 15 % | 0 / 17.596 | 0 / 17.596 |
| Slat edge: installed / withdrawn | 5–90 % | 1.7988 / 5.1002 (35.3 %) | 1.8032 / 5.1002 (35.4 %) |
| Provisional `installDisplay(null)` restores the preview; reinstall restores the bank | exact | pass | pass |
| Frame cost, 256-site floor (30 frames + readback) | recorded | 0.807 installed, 0.730 display fallback, 0.570 receiver detached ms | 16.72 / 16.65 / 16.62 ms (readback-bound) |

The witness mounts the production display receiver and light path, not the editor's CanvasHost
shell. The open site is farther from the panel than the penumbra site, so the absolute values are
not monotone; each gate compares that site's installed/withdrawn ratio. The installed display bank
costs ≈ +0.24 ms over the detached receiver on this small WebGPU scene (run-to-run spread ≈ 0.1 ms);
WebGL2 is readback-bound at this size. `direct.test.ts` also witnesses the host transfer of both
signed-bank arrays and the chart-pack branch at the corrector's own scale; the Stage witness uses
lattice sites only.

**Raster on both backends** (`browser.ts`, evidence in `evidence/browser/`):

| Check | Gate | WebGPU | WebGL2 |
| --- | --- | --- | --- |
| Lambert floor radiance vs ρ·L·F (exact form factor), 6 texels | ≤ 2 % | worst 0.788 % | worst 0.788 % |
| Luminous face one-sided (floor under it unoccluded from above) | ≤ 2 % | pass | pass |
| Luminous face shows its panel radiance (scene-linear, nits) | ≤ 1e-3 | 2.8e-8 (884.194 nits) | 2.8e-8 (884.194 nits) |
| Profiled Point / plain Point, map off: worst relative over 3 sites, Lambert and C2 | ≤ 2 % | 0.446 % | 0.446 % |
| Profiled Point, map on: two blocked sites / open site, Lambert and C2 | < 2 % of open / ≤ 3 % | 0 / 0.440674 vs 0.438717 (0.446 %) | 0 / same |
| Frame cost, Area vs equal-flux Point (240×160 + readback) | recorded | 0.61 vs 0.63 ms | 16.77 vs 16.73 ms |

The 0.79 % is r187's LTC horizon-clip sphere approximation. r187 uses the constant +Z as the view
direction for an orthographic camera, so a view straight down a receiver's normal collapses the LTC
tangent frame (V ∥ N) and returns zero; the witness tilts its orthographic camera 20°. Stage lit
views are perspective.

## Profile before visibility

`pointProfileWitness` (`browser.ts`) compares one profiled Point with one plain Point of the same
authored peak candela on the same receiver. Their ratio is the table's `h(ω)/h_peak`; the
receiver's diffuse response divides out. The table is asymmetric across C and the Point is yawed
about its photometric axis, so a C-axis swap cannot pass: the three sites' expected ratios are
0.988982, 0.668977 and 0.438717. With a shadow map on, the same two lights are measured under a
thin slab and beside it: both blocked sites must collapse on both lights, while the open site
keeps the profile ratio. The caster is a thin box, not a single-sided plane: r187 renders a
`FrontSide` caster with `BackSide` for shadow depth, so a plane writes no raster depth. That is a
raster shadow-side property, not a profile property; the estimator owns the product's single-sided
contact shadows.

| Receiver | Map off, worst relative (3 sites) | Map on, blocked (2 sites) | Map on, open ratio / expected |
| --- | --- | --- | --- |
| Lambert | 0.446 % | 0 / 0 | 0.440674 / 0.438717 (0.446 %) |
| C2 dielectric (roughness 0.6) | 0.446 % | 0 / 0 | 0.440674 / 0.438717 (0.446 %) |

Both backends record the same ratios (`evidence/browser/{webgpu,webgl2}.json`). The witness also
records the state: with `castShadow: true`, `renderer.shadowMap.enabled` is true, the realized
light reports `castShadow` and a 512×512 shadow map, the floor receives and the slab casts; with
`castShadow: false`, the map is absent and both blocked sites are lit; the slab is mounted in both
states, so only the authored switch differs. This is the directional
factor **upstream of shadow evaluation**, not a correction: `AnalyticLightNode` multiplies the
colour node by the shadow node, so visibility scales the whole Type C term.

The D1 path follows the same authored switch (`direct.test.ts`, *follows the authored shadow
switch for a Point in D1*): a shadowed Point's blocked site is under 1 % of its open site, the
same Point with `shadow: false` is more than 1.5× the open site, and a warm toggle equals a cold
solve exactly. No profile correction or withhold label remains in `settledDirect`.

**E2 composition.** `createLightStore(bindLocal?)` calls the hook once per realized Point/Spot,
after `apply` and before the profile wrap. The profile multiplies any `colorNode` the hook set; it
never replaces it, so E2's punctual-light medium transmittance and the photometric factor compose
in one light node. The unit contract is
*composes the profile with the local light hook instead of replacing its node* in
`shaped-fixture-lights.test.ts`. E2's `weather/punctual.ts` composes through the same hook; this
branch adds no second modulation path.

A finite Area is **not** replaced by a punctual proxy in the medium. `weather/media.ts`
`incidentSource` draws `areaSamples` uniform points from the shared G1 `sampleEmitter` (default 8),
traces one finite V1 segment per sample, applies that segment's medium transmittance and divides the
per-sample weight by the sample count. The grid is a complete divisor pair (8 → 2 × 4), so every
emitter cell is sampled. The rectangle's size, orientation and distance set the weight; the
independent reference is direct quadrature of the same integral with 256² area samples.
`tests/lib/render/weather/area-medium.test.ts` gates the two overlapping banks at < 3 %, the default
8-sample grid around a blocker over the corner a 3 × 3 grid missed at < 15 %, the authored shadow
policy around a finite blocker at < 6 % (open < 3 %), and the profiled Point Type C factor in the
same medium path at 1e-12. This is the combined E2/G1 path; no Area face, proxy or second fog
modulation is introduced.

**Area in fog.** The raster Area preview has no source-transmittance node. In dense fog D1 therefore
replaces the **whole** preview term. Each display row chooses its estimator from an independent
32-sample pilot with the combined transmittance `T_combined = T_medium · T_V1`, using G1's `auto`
rule:

- `plain`: `correction = mean(g·T_combined) − E_open_polygon`, which replaces the preview;
- `control`: `correction = mean(g·(T_combined − 1))`, which corrects it.

The pilot picks the lower sample variance. `plain` is exact under a full blocker (`T = 0`);
`control` is exactly zero on a clear-path receiver (`T_combined = 1`), so an open receiver keeps the
raster preview untouched. The measured batch never selects its own branch, and the pilot is not
retained. Any blocker edit re-runs the pilot for every retained shadowed row on the same stream, so
the branch never outlives the geometry and a warm partial move matches a cold solve; the edit costs
32 draws per row and retains nothing. This also covers an Area authored with `castShadow: false`:
fog is the physical term, not an occlusion policy. Clear air keeps the accepted control rule.

**Production budget.** The display runs at D1's production `shadowRays = 32` plus the 32-sample
pilot: 64 V1 rays per site for a shadowed Area. At 256 sites that is 16,384 V1 rays and 270,336
retained direct bytes. The 4096-sample run is a **reference**, not production evidence: 1,056,768
V1 rays and 34,603,008 retained bytes. The pilot adds 8,192 sample draws and no retained memory.

The CPU contract (`direct.test.ts`, analytic medium, independent 4096 reference) at production 32:
open 0.46 %, under the slat 9.7e-7 absolute (plain, exact to float), slat edge 1.76 % against the
2.5 % gate. The pilot's 2x V1 cost is justified by the measured baseline: at the slat edge plain
gave 6.24 % RMS / 8.53 % worst over 30 stream rotations (7.62 % at the test's seed 12), control gave
2.39 % / 4.85 %, and the pilot-selected auto matched control at 2.39 %.

The browser witness extends the same scene with a profiled Point and compares the **rendered**
surface, which is the observable contract. A separate clear-path scene adds a second Area outside
both fog volumes: its receiver-to-panel segment is clear, so `control` is selected and the correction
is exactly zero at both budgets. That scene runs the same 32 + 32 budget: 16,384 V1 rays and 270,336
retained bytes.

| Fog check | Gate | WebGPU | WebGL2 |
| --- | --- | --- | --- |
| Rendered surface, shadow on, production 32 (worst of 3 sites) | ≤ 10 % | 8.20 % | 7.38 % |
| Rendered surface, shadow off, production 32 (worst of 3 sites) | ≤ 10 % | 6.25 % | 5.96 % |
| Rendered surface, shadow on, reference 4096 | recorded | 7.46 % | 7.46 % |
| Rendered surface, shadow off, reference 4096 | recorded | 6.08 % | 6.08 % |
| Component vs CPU reference, production 32, shadow (worst of 3 sites) | recorded | 16.29 % | 15.43 % |
| Component vs CPU reference, production 32, open (worst of 3 sites) | recorded | 19.87 % | 17.42 % |
| Component vs CPU reference, reference 4096, shadow (worst of 3 sites) | recorded | 18.11 % | 18.10 % |
| Component vs CPU reference, reference 4096, open (worst of 3 sites) | recorded | 18.13 % | 18.13 % |
| Isolated Point term, profile × medium (worst of 3 sites) | < 5 % | 0.33 % | 0.33 % |
| Area shadow policy: shadowed / open settled term at site 1 | shadowed < 0.9 × open | 24.48 / 51.89 | 25.16 / 52.21 |
| Point profile factor at the 3 sites | at least one ≠ 1 | 0.445, 0.865, 0.358 | same |
| Unaffected receiver: correction, path T, path S | exactly 0, 1, 0 | 0, 1, 0 | 0, 1, 0 |
| Unaffected receiver: rendered surface vs open preview | ≤ 10 % | 0.089 % | 0.089 % |

At the grazing site `(1.75, 1.75)` the shadow component is 16.29 % (WebGPU, production) and
15.43 % (WebGL2) against 18.11 % / 18.10 % at the 4096 reference; the open component is 19.87 % /
17.42 % against 18.13 %. The production budget differs by at most 2.7 component points. The
rendered pixel there is 5.85 % / 6.69 % (shadow), inside the 10 % gate; the component is diagnostic.
Elsewhere the shadow component is 6.6–9.1 % (the open run is 3.8–9.4 %). The worst production pixel
is 8.20 % (WebGPU, one shadow site), below the 10 % gate. Production agrees with the reference within
0.8 rendered points. The `evidence/browser/*.json`
files record the per-site split, the branch counts and both budgets; `evidence/direct-fog-production.json`
records the CPU production rows.

## Accelerators

None introduced. The pilot-chosen plain/control estimator is the only variance tool. A light tree is
specified only for a Hall with many admitted finite emitters, and only if variance × work improves
after rebuilds; no such scene exists yet, so uniform selection stands.

## Remaining obligations

- **Profiled Point Fresnel residual (bounded).** On a physical receiver the raster Point shades
  diffuse by `(1 − F(θ_h))`; that is the raster's own direct-model difference (G3 owns it), not an
  environment-bank error. It is orthogonal to the profile factor, which is upstream of the shadow
  map, and it remains a raster-model deferral rather than a D1 correction residual.
- **Finite celestial production sampling (unresolved).** D1 keeps Sun and Moon as `distant` delta
  sources; the shared `cone` sampler is complete and qualified for E3/G4 (the half-covered-disc
  contract), but no production path samples a celestial disc.
- **Area authoring Card.** Area lights are admitted, rendered and solved, but `create-light` still makes
  Point and Spot only, and the Light Card shows Area facts read-only. The creation and edit controls
  await an owner-approved design.
- **Group templates** refuse Area lights and profiled Points until they gain a member shape.
- **Specular and per-pixel softness.** The raster's LTC specular preview stays provisional (G3 owns
  shadowed specular), and penumbra detail follows the LF site/texel resolution rather than the pixel.
