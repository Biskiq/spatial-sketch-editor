# C1 · Fabrication-aware material coordinates and detail — qualification

`solid-wood/v1` across the CPU evaluator, the FP32 mip baker and the production `MaterialStore` TSL lowering on
WebGPU and WebGL2 (headless Chromium), plus a rendered production lifecycle witness. Thresholds are the
qualification's gates; findings are recorded results that are not gated.

## Reproduce

```bash
cd apps/editor
node tests/e2e/c1-qualification/run.mjs tests/e2e/c1-qualification/evidence
node tests/e2e/c1-qualification/lifecycle-run.mjs tests/e2e/c1-qualification/evidence
LF2_WITH_WOOD=1 node tests/e2e/lf2-reproduction/lit-run.mjs tests/e2e/c1-qualification/evidence/lf2-artwork
```

Each runner starts an isolated Vite server and exits non-zero on a failed gate or any page/console/HTTP error
(`C1_NO_ASSERT=1` records without asserting). Focused unit contracts:
`packages/project-model/tests/materials/solid-wood-{contract,evaluator}.test.ts` and
`apps/editor/tests/lib/render/materials/solid-wood-{render,journey,correspondence,math}.test.ts`.

## Method

- **Readback.** Linear quantities come from a `FloatType` render target with no tone mapping, MSAA off and an
  orientation probe (WebGL2 rows are flipped). The earlier 8-bit readback set a `0.5/255` floor that dominated
  every parity number; it is gone.
- **Parity (§1).** Seven cases render a 96×96 orthographic patch through `applySolidWoodChannelNodes` and compare
  per pixel with `evaluateSolidWoodPoint` on the frame and variation that the production plan derives
  (`resolveMaterialFrame`, `deriveSolidWoodVariation`). Reported: RMSE, max, p99.9 and the five worst pixels.
- **Filtering (§2).** 400×260, ten poses of a slow grazing orbit, the `dense` recipe. The reference is a 64-spp
  (8×8 stratified sub-pixel `setViewOffset`) unfiltered render. It is integrated in **linear** space and
  display-encoded only afterwards. Convergence is measured by splitting the samples into two independent 32-spp
  halves (noise = RMS(A−B)/2). An independent coverage pass (white unlit, lights off) masks interior pixels
  (coverage = 1) from edge pixels, so geometric AA is not credited to material filtering. Spatial and temporal
  (frame-to-frame change against the reference's change) errors are reported in linear, display and on the
  highlight subset.
- **Bevel (§3).** Production `solidWoodContextForEntity` box and cylinder at bevel radius 0 versus 0.02 through
  `MaterialStore`. Coverage comes from alpha (silhouette), depth-independent face-centre deltas and the changed
  fraction of shaded pixels; RGB alone is not a silhouette witness. Walls resolve without a bevel shape.
- **Lifecycle (`lifecycle.ts`).** A project is built and edited through the production F4 coordinator (Finish and
  Scene planners). Each state is rendered through `prepareUnitRuntime` → `describeSceneRender` →
  `createSceneEntityRepresentation` + `MaterialStore`, as the Stage does, with Walls via
  `resolveSceneSurfaceLook` on the `layoutWallChart` mesh. Per-subject flat-ID masks bound every comparison, and
  both the linear float target and the presented ACES/sRGB canvas are diffed. No UI entry point creates a
  solid-wood Finish yet (it arrives through Resources or the Library), so the witness drives the planners rather
  than a signed-in UI journey.

## Results (WebGPU; WebGL2 agrees to within the listed spread)

All 26 gates pass on both backends with 0 errors; all 16 lifecycle claims pass on both backends with 0 errors.

### 1. CPU ↔ GPU parity (FP32)

| Case                           | Colour RMSE / max | Roughness RMSE | Normal RMSE / max | Gate                |
| ------------------------------ | ----------------- | -------------- | ----------------- | ------------------- |
| standard                       | 2.3e-6 / 1.5e-5   | 2.5e-6         | 1.7e-7 / 2.5e-6   | 0.025 / 0.02 / 0.04 |
| nonorthogonal circumferential  | 6.2e-7 / 6.5e-6   | 6.8e-7         | 7.5e-8            | 0.03 / 0.045        |
| end-grain pole                 | 5.3e-7 / 4.8e-6   | 5.8e-7         | 6.1e-8            | 0.025 / 0.04        |
| mirrored + non-uniform scale   | 2.2e-6 / 1.5e-5   | 2.5e-6         | 1.7e-7            | 0.025 / 0.04        |
| shared stock, world-rotated    | 6.9e-5 / 3.0e-4   | 7.6e-5         | 5.2e-6 / 4.1e-5   | 0.025 / 0.04        |
| bevel face (normal only)       | —                 | —              | 3.4e-8            | 0.04                |
| overrides (colour + roughness) | 1.4e-6 / 8.8e-6   | 2.5e-6         | —                 | 0.025 / 0.02        |

CPU versus baked mip 0: colour RMSE 4.9e-9. The previously reported normal outlier (max 0.00196 → 0.0519) came
from the 8-bit readback combined with the retired relief model. With the metric relief rewrite and float readback,
the worst normal pixel is 4.1e-5 (shared-world case, where world-space translation costs FP32 phase precision;
see the precision envelope below).

### 2. Shared stock seam and per-member variation

Shared `sharedStockId`: maximum phase slip across a 0.8 mm seam is **0.0448** ring cycles (gate < 0.08, ≤ 1 texel).
Per-member variation: phase distance **0.480** (gate > 0.15). Evidence: `*-stock-and-variation.png`.

### 3. Filtering against a converged 64-spp reference

Interior ≈ 40,968 px per pose; edges ≈ 750 px are reported separately.

| Mean over 10 poses                   | Filtered | Unfiltered |
| ------------------------------------ | -------: | ---------: |
| Spatial RMSE, linear (gate)          |    2.084 |      4.345 |
| Spatial RMSE, display (finding)      |   0.0373 |     0.0777 |
| Temporal error, linear (finding)     |     3.04 |       6.21 |
| Temporal error, display (finding)    |   0.0456 |     0.1052 |
| Temporal error, highlights (finding) |     5.44 |      11.10 |

Reference noise is 0.230 linear, under one third of the filtered error (`referenceConverged` gate). Linear values
include HDR specular highlights, so linear RMSE exceeds 1. Per-pose display ratios run 0.035–0.043 filtered
versus 0.074–0.082 unfiltered. Filtering roughly halves both spatial and temporal error at every pose. This is
not a claim of reference equivalence: filtered error remains about 9× the reference noise. Evidence:
`*-grazing-{filtered,unfiltered,reference-64spp,coverage-mask}.png`.

### 4. Bevel: shading only, never silhouette

| Specimen | Coverage diff |      Face-centre max Δ |      Shading changed | Shading RMSE |
| -------- | ------------: | ---------------------: | -------------------: | -----------: |
| box      |          0 px |                      0 |               30.6 % |       0.0281 |
| cylinder |          0 px | 1.7e-6 (WebGL2 4.4e-6) |               15.9 % |       0.0245 |
| Wall     |          0 px |                      0 | 0 % (no bevel shape) |            0 |

The material has no `positionNode`. Silhouette bevels stay owned by evaluated geometry and V1's geometry key.

### 5. Production lifecycle (`*-lifecycle.json`, `*-lifecycle-*.png`)

Subjects: an extruded Form plank, a box primitive with a shared-stock rigid frame, a rotated Layout Wall
(chainage frame) and a PBR plaster control. Visible pixels: 7,141 / 3,620 / 105,374 / 4,704.

| Claim                                                                              | Result |
| ---------------------------------------------------------------------------------- | ------ |
| Assigning frames moves Form, Block and Wall (linear and presented)                 | pass   |
| Frame change moves only the Block (Form 0 px changed)                              | pass   |
| Overrides (palette colour, roughness 0.24) move every user; plaster 0 px           | pass   |
| Unsupported override (metalness) is refused; pixels identical                      | pass   |
| Preview moves only the Form; Cancel restores bit-exact, unit bytes unchanged       | pass   |
| Geometry revision (`set-form-size`) moves the Form; Undo restores bit-exact        | pass   |
| Cold reopen (JSON → `validateProjectEnvelope` → admission → new host) is bit-exact | pass   |
| Detached Preview (`composeColdReleaseBundle`) equals the live render, bit-exact    | pass   |
| Library transfer into a new project renders bit-exact to the source                | pass   |
| PBR plaster unchanged across all nine states                                       | pass   |
| Serialized source carries no derived state                                         | pass   |

The detached step uses the releasable project without the Form, because `composeColdReleaseBundle` refuses native
Forms for publication (existing product policy).

**Defect found and fixed by this witness.** Runtime Scene preparation (`cloneSceneEntity`, shared by editor
admission and visitor preparation) dropped `materialFrame` from primitive, Form and model entities. As a result,
the Stage and the detached Preview rendered the family default instead of the assigned frame. The Wall was
unaffected because its frame travels on `surfaceFinishes`. The clone now carries the binding. A unit regression in
`solid-wood-contract.test.ts` fails without the fix, and the journey test now reads `prepareUnitRuntime`.

### 6. Presented colour, graded snapshot and Artwork (`lf2-artwork/`)

The LF2 lit reproduction with a solid-wood panel (`LF2_WITH_WOOD=1`) renders Stage, Preview and the graded snapshot
through production presentation on both backends. Calibrated Artwork is unchanged: worst ΔE00 **0.215**, equal
to its baseline without wood. The neutral chart is unchanged (worst 1.07, as baseline). Artwork behaviour was not
modified.

### 7. Vertex layout

| Swatch               | float16 max UV error | oct16 normal | oct16 tangent | Decision |
| -------------------- | -------------------: | -----------: | ------------: | -------- |
| mirrored seam        |                    0 |       0.455° |            0° | FP32     |
| long board           |                    0 |           0° |            0° | FP32     |
| grazing minification |                0.061 |       0.444° |         2.11° | FP32     |

## Review findings reconciliation

| Finding            | Resolution                                                                                                                                                                                                                                                                                                                                                         | Witness                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| F1 S1 integration  | The Form adapter scans S1 persistent answers once per immutable mesh: extrusion and reference axes must agree across caps, and segment axes need a keyed straight segment (never triangle order). Walls read S1 chainage/height on straight and curved Walls; rigid stock stays Euclidean; unsupported axes and revolved Forms refuse; ambiguous roll is reported. | `solid-wood-correspondence.test.ts`, `*-s1-constructions.png`, lifecycle revision |
| F2 overrides       | Palette colour and roughness reach Form, primitive and Wall; unsupported channels refuse with pixels unchanged; parity under overrides.                                                                                                                                                                                                                            | §1 overrides, §5                                                                  |
| F3 filtering       | Linear integration before display; converged and split-half reference; coverage-masked interior; float readback; outlier explained; seven parity cases.                                                                                                                                                                                                            | §1, §3                                                                            |
| F4 bake key        | `solidWoodBakeKey` = evaluator version, footprint policy, `SOLID_WOOD_MIP_POLICY` and canonical JSON of the effective recipe (overrides), resolved frame, seed identity, patch origin/axes/normal, resolution and parity; eleven single-input variations give eleven keys and an equal re-bake agrees.                                                             | `solid-wood-evaluator.test.ts`                                                    |
| F5 bevel           | Coverage and face-centre witnesses; no `positionNode`.                                                                                                                                                                                                                                                                                                             | §4                                                                                |
| R1 imported models | Solid wood on an imported model is refused (`unsupported-representation`) and draws the representative uniform appearance.                                                                                                                                                                                                                                         | `solid-wood-contract.test.ts`                                                     |
| R2 lazy scans      | Form and Wall scans run only for solid wood, once per immutable geometry (`countWork`).                                                                                                                                                                                                                                                                            | `solid-wood-correspondence.test.ts` (R2)                                          |
| R3 Artwork oracle  | Production LF2 path; Artwork ΔE equal to baseline.                                                                                                                                                                                                                                                                                                                 | §6                                                                                |
| R4 mathematics     | Euler XYZ equals Three; roll; circumferential tangent equals the finite difference; continuous end-grain limit; equivariance; mip covariance closed form; precision envelope.                                                                                                                                                                                      | `solid-wood-math.test.ts`                                                         |
| Lifecycle          | Assignment, frame change, overrides, Preview/Cancel, revision/Undo, cold reopen, Library transfer, detached Preview, presented sRGB on both backends.                                                                                                                                                                                                              | §5, §6                                                                            |

**Precision envelope.** FP32 ring phase stays within 1e-3 cycles within 100 m of the stock origin and within
1e-2 at 1 km (`solid-wood-math.test.ts`).

## Optical compatibility (LF6 / V1)

- **LF6 bounce.** `diffuseQualified` returns false for materials carrying `solidWoodProfile`: solid wood has no
  LF6 hit/site evaluator, so its bounce capture is black, as LF6 already does for sheen and iridescence. Its
  diffuse share joins D1 only once a capture variant matches the display's integrated flux. D1 is not expanded
  here.
- **V1 reflection.** `runtimeLocalSurface` reports solid wood as `roughnessMapped`. A procedural roughness field
  never qualifies as a uniform mirror surface, and existing admission applies.

Both behaviours are covered in `solid-wood-render.test.ts`.

## Limitations

- Revolved and repeated S2 surfaces, C2 layering, D1 diffuse capture and a material authoring UI remain at their
  own checkpoints.
- Imported models refuse solid wood.
- Publication refuses native Forms, so detached Preview of a wood Form is not witnessed.
- Filtering halves the error but is not reference-equivalent (§3).
