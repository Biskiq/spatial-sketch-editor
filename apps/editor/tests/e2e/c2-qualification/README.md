# C2 · Layered craft scattering — qualification

`craft-surface/v1` (timber, ceramic, brushed brass, woven textile) across the physical CPU BSDF, the production
`MaterialStore` raster material on WebGPU and WebGL2 (headless Chromium), and the LF6/D1 capture contracts.
Thresholds are gates; findings are recorded results without a gate.

## Reproduce

```bash
cd apps/editor
node tests/e2e/c2-qualification/run.mjs tests/e2e/c2-qualification/evidence
```

The runner starts an isolated Vite server and exits non-zero on a failed gate or any page, console or HTTP error
(`C2_NO_ASSERT=1` records without asserting). The CPU contracts are
`packages/project-model/tests/materials/craft-{bsdf,eval}.test.ts` and the editor planning and capture contract is
`apps/editor/tests/lib/render/materials/craft-surface-render.test.ts`.

## What runs where

- **Physical reference (CPU).** `craft-bsdf.ts` evaluates, samples and returns the PDF for the fixed family. The
  dielectric lobe uses exact Fresnel GGX with a coupled Lambert body; the conductor lobe uses Kulla–Conty
  compensation. The coat is one GGX interface at IOR 1.5, attenuating the base on entry and exit. Sheen is the
  physical Charlie lobe D·G₂/(4μᵢμₒ) with the Estevez–Kulla Λ, and the base is attenuated by
  `max(0, 1 − s·max(E(i), E(o)))`. Cloth is a warp, weft and gap mixture from the filtered weave. Sampling draws
  from VNDF spherical caps and the full mixture PDF.
- **Raster playback (GPU).** `craft-surface-tsl.ts` reuses r187's `MeshPhysicalNodeMaterial` lobes and changes two
  things. The anisotropy frame is the fabrication tangent from the C1 stock frame, never the UV tangent, with
  signed anisotropy selecting the widened axis. The direct multiscatter compensation reads Ess at the
  RMS-equivalent anisotropic width (see the first rejected hypothesis below).
- **Raster mirror (CPU, test only).** `raster-mirror.ts` reproduces r187's direct-light response term by term,
  including the shipped 16×16 half-float DFG table. It is fed by the same `evaluateCraftPoint` as the physical
  reference. It exists to show the GPU wiring is exact, separately from how the raster approximation differs from
  physics.

## Results

All 6 browser gates pass on both backends with 0 page errors. Values are WebGPU; WebGL2 agrees to the listed spread.

### 1. CPU physical BSDF (`craft-bsdf.test.ts`, `craft-eval.test.ts`)

| Property                                                                        | Measured                                     | Gate                     |
| ------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------ |
| White furnace, white ceramic over θ (incl. anisotropic)                         | 0.998 – 1.00037                              | 0.99 – 1.01              |
| White furnace, conductor (r 0.3, r 0.3 a 0.75, r 1)                             | min 0.9948                                   | 0.99 – 1.01              |
| Rough conductor single scatter / compensated (r = 1)                            | 0.318 / 0.998                                | < 0.9 / > 0.99           |
| Coat over ceramic                                                               | 0.914 – 0.968                                | 0.85 – 1.01              |
| Cloth with sheen                                                                | 0.906 – 0.997                                | 0.80 – 1.01              |
| Reciprocity f(i,o) − f(o,i)                                                     | ≈ 3e-15                                      | < 1e-9                   |
| Sampled estimator vs quadrature (θ = 0.2 / 1.0 / 1.4); pdf = `craftBsdfPdf`     | 0.00035 / 0.0008 / 0.0021                    | < 0.015; pdf rel < 1e-12 |
| Sampled direction histogram vs integrated PDF                                   | χ² 69.9 on 64 bins; mass 0.991 + 0.009 rej.  | χ² < 103; mass ±0.01     |
| Normal-incidence dielectric F0 (IOR 1.5)                                        | 0.04 analytic                                | exact                    |
| Schlick vs exact Fresnel, max over μ                                            | conductor 0.043, dielectric 0.0357           | < 0.08 / < 0.04          |
| Conductor diffuse                                                               | 0 (black)                                    | < 0.03 off-specular      |
| Anisotropic half-width along / across (px), mirrored under sign swap            | 1.2 / 0.123                                  | swap mirrors             |
| Brushed-brass highlight axis vs fibre + π/2 at frame rotation 0, 0.4, 1.1, 2.3  | 0, 0.401, 1.0996, 2.3038                     | within 0.03 rad          |
| Fibre head-on (end grain) anisotropy                                            | 0                                            | 0                        |
| Filtered weave vs 256² supersampled reference (60 cases)                        | max 0.0038                                   | < 0.01                   |
| Coat albedo: base / coated                                                      | 0.518 / 0.493                                | coat attenuates          |
| Sheen albedo: normal / grazing (μ = 1e-4)                                       | 0.0216 / 0.366                               | finite                   |
| Albedo-table cost: cold build / warm lookup                                     | 21 ms for 2 tables / 0.5 µs                  | recorded                 |

### 2. GPU raster ↔ r187 mirror (gate: exact wiring)

Six cases render a 16×16 FP32 orthographic patch under one unit directional light, with no tone mapping or MSAA.
Each runs 69 light/view configurations, including exact and near-mirror directions, and every pixel is compared
with the mirror. The error is |GPU − mirror| / max(mirror RGB, 0.02).

| Case                                   | p50     | p99     | max     |
| -------------------------------------- | ------- | ------- | ------- |
| ceramic (coat 0.85, r 0.06)            | 9e-8    | 0.0040  | 0.0040  |
| ceramic, anisotropy 0.55               | 1e-7    | 1.3e-5  | 1.3e-5  |
| brushed brass (anisotropy −0.75)       | 5.8e-5  | 2.8e-4  | 2.8e-4  |
| brushed brass, frame rotated 0.7 rad   | 7.7e-5  | 2.8e-4  | 2.8e-4  |
| textile (filtered weave, sheen)        | 6.6e-6  | 2.5e-4  | 5.2e-4  |
| timber (C1 field, coat)                | 1.8e-6  | 9.6e-4  | 2.8e-3  |

Gates: uniform cases p50 < 0.002 and max < 0.005; procedural cases p99 < 0.01. The only residual above 3e-4 is
the ceramic coat peak, where radiance is ≈ 3000 at n·h → 1 and α = 0.0036. There ΔD/D ≈ 4ε/α², and the FP32
spacing just below 1 (6e-8) bounds this at 1.8 %. The observed 0.4 % is identical on both backends. The rotated
brass case shows that the highlight follows the fabrication frame on the GPU, not the UV tangent.

### 3. Raster ↔ physical approximation boundary (recorded)

Hemispherical albedo at view angle θ (green channel, 96×192 quadrature):

| Specimen                | θ = 0.1       | 0.7           | 1.2           | 1.45          |
| ----------------------- | ------------- | ------------- | ------------- | ------------- |
| ceramic + coat          | 0.695 / 0.649 | 0.694 / 0.648 | 0.701 / 0.592 | 0.521 / 0.369 |
| ceramic, anisotropic    | 0.689 / 0.692 | 0.691 / 0.694 | 0.749 / 0.716 | 0.873 / 0.752 |
| brushed brass           | 0.738 / 0.729 | 0.749 / 0.730 | 0.782 / 0.742 | 0.793 / 0.767 |
| textile                 | 0.100 / 0.098 | 0.123 / 0.117 | 0.221 / 0.198 | 0.358 / 0.314 |

Each cell is raster / physical. The gate `uncoatedAlbedoBoundary` requires uncoated lobes within 0.05 for θ ≤ 1.2.
At the patch centre, raster/physical directional ratios (p05 / median / p95) are: ceramic 0.94 / 1.04 / 1.31,
anisotropic ceramic 0.92 / 0.99 / 1.06, brass 0.03 / 0.39 / 1.25.

Matched spheres (`*-spheres-raster-physical-diff.png`: raster | physical | green difference, red = raster brighter)
put the grazing difference in view. Each pair is raster / physical, integrated:

| Specimen | centre (n·v ≥ 0.7) | rim (n·v < 0.3) |
| -------- | -----------------: | --------------: |
| timber   |               1.05 |            1.12 |
| brass    |               0.99 |            0.97 |
| ceramic  |               1.07 |            1.26 |
| textile  |               1.05 |            1.19 |

### 4. Capture (LF6 / D1) — qualified separately from playback

| Specimen | LF6 bounce                              | D1 reflectance                                   |
| -------- | --------------------------------------- | ------------------------------------------------ |
| ceramic  | admitted; GPU capture vs contract 1.2e-7 | admitted, ρ = (0.6185, 0.5841, 0.5154) = `reflectanceOf` |
| brass    | admitted as metallic (black diffuse)    | ρ = 0 (metallic)                                 |
| timber   | withheld (`procedural-reflectance`)     | withheld                                         |
| textile  | withheld (`procedural-reflectance`)     | withheld                                         |

The capture variant of the admitted ceramic is the existing uniform PBR contract: scalar colour, IOR and
clearcoat with no texture. The GPU probe matches its closed form. Timber and cloth vary albedo per point, and
cloth also carries sheen, which LF6 already refuses. No capture contract has been proven for them, so they are
withheld rather than approximated by a mean.

### 5. Shared lighting, Artwork, cost

- **Swatches.** `*-swatches.png` shows wood, brass, ceramic and textile with a calibrated Artwork plane under one
  RoomEnvironment PMREM (intensity 0.3) and one key light, ACES. `*-{brass,textile,timber}-close.png` show the
  brushed streak, the resolved weave and the coated grain. Both backends are visually identical.
- **Artwork.** The Artwork plane renders bit-identically (max Δ = 0) with and without the craft specimens in the
  scene.
- **Cost.** 256 instances of a sphere at 512², 20 frames, with compile measured by `compileAsync`:

| Material          | WebGPU compile / frame | WebGL2 compile / frame |
| ----------------- | ---------------------: | ---------------------: |
| standard baseline |      18.7 ms / 3.46 ms |      16.7 ms / 16.7 ms |
| ceramic           |      14.5 ms / 4.29 ms |      28.3 ms / 16.7 ms |
| brass             |      11.6 ms / 3.64 ms |      26.7 ms / 16.7 ms |
| textile           |      16.3 ms / 3.81 ms |      27.3 ms / 16.8 ms |
| timber            |      30.9 ms / 4.27 ms |      58.4 ms / 16.8 ms |

WebGL2 frames are vsync-bound in headless Chromium, so they show no measurable difference. On an edit (new
anisotropy), plan, key and construct take 0.1 ms, the first compile 7.3 ms (WebGL2 27 ms), and re-acquiring the
same descriptor returns the same material.

## Rejected hypotheses

1. **"Keep r187's DFG response" for anisotropic metal.** The plan permits compensation only on a demonstrated
   rough-metal energy error, and this case has one. r187 looks Ess up at the isotropic roughness, so brushed brass
   (α 0.10 widened to 0.61) is compensated as if E_ss = 0.99 when its anisotropic single-scatter albedo is 0.75.
   Raster albedo was 0.59 against a physical 0.73. Candidate equivalent widths were tested against the anisotropic
   E_ss at four (r, a) pairs and three angles:

   | Width            | Result                                 |
   | ---------------- | -------------------------------------- |
   | √(αx·αy)         | +0.17 error                            |
   | mean             | +0.08 error                            |
   | RMS √((αx²+αy²)/2) | within 0.02 at normal, 0.05 at grazing |

   RMS was adopted, and raster albedo is now 0.738 against 0.729. Isotropic lobes are untouched. The substitution
   happens in `direct`, because r187's `PhysicalLightingModel.start` evaluates every punctual light before it
   returns. A first attempt that overrode `start` was measured to have no effect: the GPU still equalled the
   uncompensated mirror.
2. **Neubelt visibility in the physical sheen.** The donor's Charlie·Neubelt sheen reached a white furnace of
   1.025, so it is not energy-bounded. The physical reference uses Charlie D with the height-correlated Λ fit
   (G₂). Neubelt remains only in the raster mirror, because r187 uses it.
3. **Uniform μ spacing in the albedo tables.** A uniform grid dipped the furnace near grazing. μ = s² spacing,
   with the exact-roughness key for sheen, removed the dips.
4. **Unclamped sheen base attenuation.** At μ = 1e-4 the factor went negative and produced −215. It is now
   clamped at 0.
5. **A sharp test coat and a coarse quadrature** produced a histogram χ² of 2016. This was a measurement artefact,
   not a sampler defect: an angle-uniform grid and coat roughness 0.25 give χ² 69.9.
6. **The coat on the macro normal.** r187 puts the clearcoat on the unperturbed normal, while the CPU uses one
   shading frame per point. With C1 grain relief the timber coat peak moved by up to 130× radiance between the
   two. The raster now gives the coat the craft shading normal, matching the reference.

## Approximation limits

- **Coat (raster).** Only Fcc(n·v) on exit attenuates the base. There is no entry attenuation and no internal
  reflection. Coated ceramic is +7 % bright at normal incidence and +41 % at θ = 1.45 (sphere rim +26 %).
- **Multiscatter distribution.** Turquin scales the single-scatter peak while Kulla–Conty spreads energy into the
  tails. On brass at normal view the raster/physical peak is 1.25 / 1.04 and the across-brush tail is
  0.056 / 0.088. Albedo agrees, but the lobe shape does not: directional p05 is 0.03.
- **Sheen.** r187's exponential albedo fit and Neubelt visibility make textile 2–14 % bright toward grazing.
- **Cloth raster.** This is one specular lobe with signed anisotropy (warp − weft)/(warp + weft) and gap-suppressed
  specular intensity. The CPU uses two yarn lobes. Parity with the mirror is exact; the physical difference is
  inside the textile figures above.
- **Coat leveling.** The coat follows the grain relief rather than levelling it. This is one frame per point on
  both readers.
- **IBL.** Prefiltered environment specular stays isotropic, with r187's bent normal. Only direct-light energy is
  compensated for anisotropy.
- **Precision.** Coat peaks at α ≤ 0.004 carry FP32 half-vector error of up to ~2 % at n·h → 1.

## Outstanding obligations

- The LF6/D1 capture contract for procedural albedo (timber, cloth) and for sheen is still unproven, so both stay
  withheld.
- Raster coat entry attenuation and IBL anisotropy are approximations that a later playback revision could close.
  E2 and G3 build on the CPU evaluate/sample/pdf here; neither is implemented.
- No authoring UI creates a craft Finish. It arrives through Resources (v10) or the Library. The Collector's Cabinet
  composition stays gated behind S2, G1 and G2.
