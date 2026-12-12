# G1 · Shaped fixtures, contact and penumbrae — qualification

The G1 exit of [directional optics](../../../../../docs/plans/t2-light-and-form/directional-optics.md):
a one-sided rectangular Area light and a pinned Type C practical, whose finite size softens contact
shadows on real receivers. The shared finite-emitter contract that E3 and G4 consume is
`apps/editor/src/lib/render/emitters/`. Thresholds are gates; the numbers below were recorded on the
PR head (Apple M-series, headless Chromium for the browser witness).

## Reproduce

```bash
cd apps/editor
G1_EVIDENCE=1 npx vitest run tests/e2e/g1-qualification
node tests/e2e/g1-qualification/run.mjs tests/e2e/g1-qualification/evidence/browser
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
  excluded from LF5 skylight participants, takes no shadow and is not pickable. Its colour reuses
  the approved linked-Glow mapping of the panel's peak candela L·A.
- **Raster.** r187's LTC `RectAreaLight` (the product renderer installs the LTC tables once,
  `installAreaLightTables`), unshadowed; the authored shadow request is carried to D1
  in `userData.castShadowRequest`. A profiled Point previews as the isotropic Point of equal flux;
  D1 reads the true profile from `userData.photometric`. Interaction keeps the LF direct path and
  per-light map conventions unchanged.
- **Settled transport (D1).** `binding.ts` turns a `RectAreaLight` into a `rect` source (the old
  `unsupported-area-source` label is gone). Each receiver traces `shadowRays` area samples as
  finite V1 segments; a patch traces its stratified sample. `castShadow: false` is labelled
  `artistic-shadow-off`; a proxy Point on a panel face is labelled `duplicate-proxy-energy`.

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

**Raster on both backends** (`browser.ts`, evidence in `evidence/browser/`):

| Check | Gate | WebGPU | WebGL2 |
| --- | --- | --- | --- |
| Lambert floor radiance vs ρ·L·F (exact form factor), 6 texels | ≤ 2 % | worst 0.79 % | worst 0.79 % |
| Luminous face one-sided (floor under it unoccluded from above) | ≤ 2 % | pass | pass |
| Luminous face shows its decorative emission (8-bit material colour) | ≤ 5e-3 | 0.701 (target 0.700) | 0.701 (target 0.700) |
| Profiled Point preview = equal-flux isotropic Point | ≤ 1 % | 5.7e-6 | 5.8e-6 |
| Frame cost, Area vs equal-flux Point (240×160 + readback) | recorded | 0.57 vs 0.75 ms | 16.7 vs 16.7 ms |

The 0.79 % is r187's LTC horizon-clip sphere approximation. r187 uses the constant +Z as the view
direction for an orthographic camera, so a view straight down a receiver's normal collapses the LTC
tangent frame (V ∥ N) and returns zero; the witness tilts its orthographic camera 20°. Stage lit
views are perspective.

## Accelerators

None introduced. The pilot-chosen plain/control estimator is the only variance tool. A light tree is
specified only for a Hall with many admitted finite emitters, and only if variance × work improves
after rebuilds; no such scene exists yet, so uniform selection stands.

## Remaining obligations

- **Area authoring Card.** Area lights are admitted, rendered and solved, but `create-light` still makes
  Point and Spot only, and the Light Card shows Area facts read-only. The creation and edit controls
  await an owner-approved design.
- **Luminous face brightness.** The face uses the approved linked-Glow mapping (capped at 0.7 linear),
  which reads dim against the floor it lights at physical exposure. A visual target is the owner's.
- **Raster area shadows and settled-direct installation (owner review).** Raster playback is
  unshadowed; finite shadows exist only in the settled D1 solve. The plan asks that settled per-source
  occluded direct replace the corresponding raster direct when installed, but D1's landed contract
  keeps direct light with the raster lights, and the exit reserves changes to approved shadow
  behaviour for the owning review. G1 does not install settled direct on the Stage; per-source
  replacement scoping and its installation belong to that review.
- **Group templates** refuse Area lights and profiled Points until they gain a member shape.
