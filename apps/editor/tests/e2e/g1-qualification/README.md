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

- **Scene format 24.** `light:'area'` `{color, width, height, flux, castShadow}`, emitting along local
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
  in `userData.castShadowRequest`. A profiled Point previews as the isotropic Point of equal flux;
  D1 reads the true profile from `userData.photometric`. Interaction keeps the LF direct path and
  per-light map conventions unchanged.
- **Settled transport (D1).** `binding.ts` turns a `RectAreaLight` into a `rect` source (the old
  `unsupported-area-source` label is gone). Each receiver traces `shadowRays` area samples as
  finite V1 segments; a patch traces its stratified sample. `castShadow: false` is labelled
  `artistic-shadow-off`; a proxy Point on a panel face is labelled `duplicate-proxy-energy`.

## Settled direct installation

D1 publishes the settled direct term for the sources whose raster preview it can replace, and the
raster light stays on. The two add, they never overlap: the raster supplies the **open** preview, D1
supplies the difference from it.

| Guarantee | How |
| --- | --- |
| No new receiver path | The correction is appended to the LF direct display bank (`diffuse/display.ts`, `components.direct`). The Stage's existing display install carries it: no new texture, no receiver or shader change, the same half-float bank. |
| No double counting | The correction is the control estimator's signed occlusion term, `mean g·(T − 1)` over `shadowRays` area samples, which is exactly 0 where the receiver is open (`directAt` is bitwise `[0,0,0]` there). For an unshadowed profiled Point it is the analytic redistribution `preview·(4π·h(ω)/∫h dω − 1)` of the equal-flux preview, so preview + correction is the profiled irradiance. |
| Provisional raster during interaction | When the display bank is detached or withheld (LF5 fallback), only the raster preview shows. Raster playback keeps its LTC and map conventions; nothing waits on D1. |
| Scoped to what needs it | Rects whose `castShadow` is requested, and profiled Points whose `castShadow` is false. A profiled Point with a raster shadow map is withheld with the label `settled-direct-withheld:raster-shadow`; ordinary Points, Spots, cones and the distant Sun/Moon get no correction because their raster term is already physical. |
| Authored shadow policy | A rectangle with `castShadow: false` is out of scope: its raster open term is the whole term, so no correction may darken it (`settledDirect`). Toggling off then on recasts the term and equals a cold solve exactly (`direct.test.ts`). |
| Retention | Direct samples survive a solve. The row keys on the emitter **frame** (centre, u, v): a move, turn or resize recasts every sample; a radiometric edit (colour, flux, intensity, table) keeps every sample, because radiance and the profile factor are applied when the correction is summed. A blocker edit recasts only crossing rays, and every path equals a cold rebuild within 1e-9. |
| Invalidation | `bounce-key.ts` folds `userData.castShadowRequest` and the photometric `{digest, candela, integral}` into the radiance key, so toggling an Area's shadow request or editing a profile detaches and reruns the producer instead of reusing a bank built for the old source. |
| Finite celestial sources | Sun and Moon stay `distant` delta sources in D1: E1's field is disc-free and the raster shadow map owns their visibility, so sampling their disc here would count it twice. The `cone` sampler remains the one implementation of finite angular extent for E3/G4; the half-covered-disc contract is qualified in `estimator.test.ts`. |

## Shading response

The bank carries **irradiance**, not radiance. Three's indirect path multiplies it by the
receiver's diffuse BRDF:

- a **Lambert** receiver (`MeshLambertNodeMaterial`) adds it to `context.irradiance`, and the
  Lambert model emits `ρ/π · E`. A raster direct light emits the same `ρ/π · E`, so the
  installed term is **exact** on Lambert.
- a **`MeshPhysicalNodeMaterial`** receiver — the C2 craft surface — gets the bank in
  `iblIrradiance`, and `PhysicalLightingModel.indirectDiffuse` emits `ρ/π · E · (1 − ss − ms)`,
  the dielectric single- and multi-scattering albedos. A raster direct light emits
  `ρ/π · E · (1 − F(θ_h))` instead. At normal incidence both are ≈ 0.96 for F0 = 0.04; at
  grazing views the direct Fresnel rises while the compensation does not, so the installed
  shadow differs from a shadowed raster direct by `(F − ss − ms)` of the correction.

The difference is zero on Lambert and a few percent at most on a C2 dielectric at normal
views; it is not zero at grazing views. An exact fix puts the correction in its own
**direct-response channel** (a second bank added to `reflectedLight.directDiffuse` with
`ρ/π`, never through the environment compensation). That channel is not implemented, so
this is recorded as an obligation, not claimed as equivalence.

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
| profiled Point, no map | 15.144 (equal flux) | +46.939 | 62.083 | 62.083 | 9.8e-7 |

The packed half-float texel the Stage reads is −50.50 against a −50.510 component (quantization only).
The completed system adds 32 rays per site: 4 704 display rays and 58 464 bank bytes against 4 608 and
55 296 for the raster-only fill (+2.1 %, +5.7 %), with 3 168 bytes of retained direct samples.

**Raster on both backends** (`browser.ts`, evidence in `evidence/browser/`):

| Check | Gate | WebGPU | WebGL2 |
| --- | --- | --- | --- |
| Lambert floor radiance vs ρ·L·F (exact form factor), 6 texels | ≤ 2 % | worst 0.788 % | worst 0.788 % |
| Luminous face one-sided (floor under it unoccluded from above) | ≤ 2 % | pass | pass |
| Luminous face shows its panel radiance (scene-linear, nits) | ≤ 1e-3 | 2.8e-8 (884.194 nits) | 2.8e-8 (884.194 nits) |
| Profiled Point preview = equal-flux isotropic Point | ≤ 1 % | 5.7e-6 | 5.8e-6 |
| Frame cost, Area vs equal-flux Point (240×160 + readback) | recorded | 0.76 vs 0.89 ms | 16.7 vs 16.7 ms |

The 0.79 % is r187's LTC horizon-clip sphere approximation. r187 uses the constant +Z as the view
direction for an orthographic camera, so a view straight down a receiver's normal collapses the LTC
tangent frame (V ∥ N) and returns zero; the witness tilts its orthographic camera 20°. Stage lit
views are perspective.

## Accelerators

None introduced. The pilot-chosen plain/control estimator is the only variance tool. A light tree is
specified only for a Hall with many admitted finite emitters, and only if variance × work improves
after rebuilds; no such scene exists yet, so uniform selection stands.

## Remaining obligations

- **Shading equivalence on C2 dielectrics (unresolved integration).** Exact on Lambert; on
  `MeshPhysicalNodeMaterial` the indirect response applies `(1 − ss − ms)` where raster direct
  applies `(1 − F)`. See *Shading response*. The fix is a direct-response channel; it is not
  implemented, and no equivalence is claimed at grazing views.
- **Mounted Stage settled witnesses.** The correction is qualified through the engine, the packed
  bank and the production light path, and the raster is witnessed on both backends. Browser
  witnesses for contact shadows, penumbrae, photometric redistribution and the
  provisional/settled transition on a mounted Stage are **not recorded**, and the
  installed-system frame cost is **not measured** on the Stage.
- **Shadowed profiled Points (bounded deferral).** The preview's visibility lives in the raster
  shadow map, which D1 cannot read, so a correction cannot subtract it exactly. The source is
  withheld (`settled-direct-withheld:raster-shadow`), and the displayed residual is bounded by
  `|4π·h(ω)/∫h dω − 1| × E_preview` at each receiver (0.4 × the preview at the witness point).
  The isotropic preview is shown at its own visibility; the table's directional shape reaches
  bounce only. Resolution needs the raster's shadowed direct published as a term, not a
  correction.
- **Finite celestial production sampling (unresolved).** D1 keeps Sun and Moon as `distant` delta
  sources; the shared `cone` sampler is complete and qualified for E3/G4 (the half-covered-disc
  contract), but no production path samples a celestial disc.
- **Area authoring Card.** Area lights are admitted, rendered and solved, but `create-light` still makes
  Point and Spot only, and the Light Card shows Area facts read-only. The creation and edit controls
  await an owner-approved design.
- **Group templates** refuse Area lights and profiled Points until they gain a member shape.
- **Specular and per-pixel softness.** The raster's LTC specular preview stays provisional (G3 owns
  shadowed specular), and penumbra detail follows the LF site/texel resolution rather than the pixel.
