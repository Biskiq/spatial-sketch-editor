# C1 · Fabrication-Aware Material Coordinates and Detail — Qualification

Visual and numerical qualification for `solid-wood/v1` across CPU evaluation, FP32 mip baking, WebGPU, and WebGL2 in headless Chromium.

## Reproduce

```bash
cd apps/editor
node tests/e2e/c1-qualification/run.mjs tests/e2e/c1-qualification/evidence
```

The harness starts an isolated Vite MPA server, runs both `webgpu` and `webgl2` backends against the production `createMaterialStore()`, `buildSolidWoodMaterialPlan()`, `evaluateSolidWoodPoint()`, `bakeSolidWoodMipChain()`, `applySolidWoodChannelNodes()`, and `compareVertexLayouts()`, writes rendered PNGs and `summary.json` into `evidence/`, and asserts all numerical gates.

## Numerical Results

All 7 automated checks passed on both `webgpu` and `webgl2` with `0` console/page errors.

### 1. CPU vs Baked vs WebGPU vs WebGL2 Linear Parity (`96×96` orthographic patch)

| Channel | CPU vs WebGPU RMSE | CPU vs WebGPU Max | CPU vs WebGL2 RMSE | CPU vs WebGL2 Max | CPU vs Baked Mip-0 RMSE | CPU vs Baked Mip-0 Max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `unlit-color` (linear) | `0.001073` | `0.001961` | `0.001073` | `0.001961` | `4.95e-9` | `1.49e-8` |
| `roughness` | `0.001294` | `0.001960` | `0.001294` | `0.001960` | — | — |
| `normal` (`N*0.5+0.5`) | `0.001246` | `0.001961` | `0.001246` | `0.001961` | — | — |

GPU readback error matches the exact 8-bit quantization floor (`<= 0.5 / 255 = 0.001961`), and WebGPU and WebGL2 agree identically to 6 significant figures.

### 2. Shared Stock Seam Continuity vs Per-Member Variation

- **Shared stock (`sharedStockId: 'bench-top'`)**: max phase slip across a `0.8 mm` gap (`x = ±0.0004 m`) is `0.04476` ring cycles (`<= 1` texel), keeping grain continuous across the seam (`webgpu-stock-and-variation.png`, `webgl2-stock-and-variation.png`).
- **Independent members (`perMember: true`, `seed: 104729`)**: max phase difference across the same seam is `0.54927` ring cycles (`webgpu-stock-and-variation.png`), confirming member-keyed variation without accidental state sharing.

### 3. Footprint-Aware Filtering & Oblique Grazing Orbit (`3` poses vs 8× SSAA reference)

| Pose | WebGPU Filtered RMSE | WebGPU Unfiltered RMSE | WebGL2 Filtered RMSE | WebGL2 Unfiltered RMSE |
| --- | ---: | ---: | ---: | ---: |
| Grazing 1 (`[0.0, 0.22, 1.5]`) | `0.04641` | `0.05041` | `0.04641` | `0.05041` |
| Grazing 2 (`[0.35, 0.26, 1.7]`) | `0.04221` | `0.04757` | `0.04220` | `0.04756` |
| Grazing 3 (`[0.70, 0.30, 1.9]`) | `0.03608` | `0.04258` | `0.03608` | `0.04257` |
| **Mean across orbit** | **`0.04157`** | `0.04685` | **`0.04156`** | `0.04685` |

Analytic box-filtered ring pulses, Nyquist octave attenuation, and slope-covariance roughness AA reduce error against the 8× supersampled reference at every oblique pose while eliminating far-field Moiré (`webgpu-grazing-filtered.png` vs `webgpu-grazing-unfiltered.png`).

### 4. Vertex Layout Precision Comparison (`compareVertexLayouts()`)

| Swatch | `float16` Max UV Error | `oct16` Max Normal Error (°) | `oct16` Max Tangent Error (°) | Decision |
| --- | ---: | ---: | ---: | --- |
| `mirrored-seam` | `0.00000` | `0.4548°` | `0.0000°` | Retain FP32 |
| `long-board` | `0.00000` | `0.0000°` | `0.0000°` | Retain FP32 |
| `grazing-minification` | `0.06095` | `0.4438°` | `2.1103°` | Retain FP32 |

**Precision decision:** Retaining FP32 across local positions, stock coordinates, transformed UVs, normals, and tangents avoids `0.061` UV quantization drift on non-dyadic high-repeat boards and `2.11°` tangent angular error at grazing angles; `oct16`/`float16` compression is not admitted without tighter measured error bounds.

## Visual Inspection vs Numerical Correctness

Numerical parity measures linear shader agreement (`colorLinear`, `roughness`, `normal`, `tangentValidity`) and phase/filtering error independently of aesthetic lighting choices. Visual inspection of the rendered PNGs in `evidence/` confirms:

- **Three-plane stock cuts (`webgpu-cuts-and-bevel.png`, `webgl2-cuts-and-bevel.png`):** End-grain rings on top, cathedral bands on the tangential face, and straight longitudinal grain on the radial face wrap coherently across orthogonal cuts of the same virtual stock, with identical appearance on WebGPU and WebGL2.
- **Shared stock vs per-member variation (`webgpu-stock-and-variation.png`, `webgl2-stock-and-variation.png`):** Bottom planks sharing `sharedStockId` exhibit continuous diagonal grain across the gap; top planks with `perMember: true` exhibit clearly distinct grain phases.
- **Transforms, absent UVs & polar end-grain (`webgpu-transforms-and-poles.png`, `webgl2-transforms-and-poles.png`):** Rotated, mirrored (`transformParity: -1`), non-uniformly scaled, and absent-UV (`deleteAttribute('uv')`) cylindrical specimens render cleanly without UV seams or polar pinching; end-grain approaches the smooth isotropic limit.
- **Grazing filtering (`webgpu-grazing-filtered.png` vs `webgpu-grazing-unfiltered.png`):** Filtered output band-limits high-frequency rings in the far oblique zone into a stable warm tone without the Moiré rings visible in unfiltered output.

## Engineering Decisions, Limitations & Deviations

- **Format versions:** Bumped `SCENE_UNIT_FORMAT_VERSION` (`21 -> 22`) and `RESOURCE_UNIT_FORMAT_VERSION` (`8 -> 9`) with strict `unsupported_format_version` refusal, adding optional `materialFrame` on entities and `SceneSurfaceFinish`.
- **S1 correspondence boundary:** Construction-axis frames consume S1 `SurfaceAnswer` hints (`defined`, `extrusionAxis`, `referenceAxis`, `segmentAxis`, `chainageAxis`, `heightAxis`) via `constructionFrameHintsFromSurfaceAnswer`; revision-local reveals and imported meshes explicitly report `'undefined-orientation'` rather than guessing axes from positions.
- **Limitations & scope boundaries:** Revolved/repeated S2 surfaces, C2 clearcoat/sheen layering, V1 optical-query acceleration, and the planned comprehensive material authoring UI remain at their respective roadmap checkpoints. Bevel highlight in `evaluateSolidWoodPoint` is a bounded metric edge normal perturbation; true silhouette bevels remain owned by evaluated geometry.
