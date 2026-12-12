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
`packages/project-model/tests/materials/craft-{bsdf,eval,transport}.test.ts` and the editor planning and capture
contract is `apps/editor/tests/lib/render/materials/craft-surface-render.test.ts`.

## What runs where

- **Physical reference (CPU).** `craft-bsdf.ts` evaluates, samples and returns the PDF for the fixed family. The
  dielectric lobe uses exact Fresnel GGX with a coupled Lambert body; the conductor lobe uses Kulla–Conty
  compensation. The coat is one GGX interface at IOR 1.5, attenuating the base on entry and exit. Sheen is the
  physical Charlie lobe D·G₂/(4μᵢμₒ) with the exact Smith Λ of the Charlie distribution (tabulated from
  μ(1 + Λ) = ∫D⟨ω·m⟩₊ dm with a closed-form azimuth), and the base is attenuated by
  `max(0, 1 − s·max(E(i), E(o)))`. Cloth is a warp, weft and gap mixture from the filtered weave. Sampling draws
  from VNDF spherical caps and the full mixture PDF, whose probabilities are clamped nonnegative.
- **Geometric and shading normals (CPU).** `craft-transport.ts` is the world-space contract every scattering
  reader uses. `CraftEvalResult` carries both normals (they differ for timber's grain and bevel). Light with
  ωi·n_g ≤ 0 contributes zero, and sampling keeps the mixture pdf without renormalising, so MIS uses the sampler's
  own pdf. A view above the geometric surface but below the shading normal bends the shading normal toward n_g
  until ωo·n_s′ ≥ 10⁻³. Light below the corrected shading normal is zero (no leak). The cosine is ⟨ωi·n_s′⟩. The
  swatch spheres and albedo rows read the physical side through this contract.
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
| Sampled estimator vs quadrature (θ = 0.2 / 1.0 / 1.4), worst of coated ceramic, brass (swap), textile (cloth + sheen), coated metal | ≤ 0.0008 / ≤ 0.0008 / ≤ 0.0030 | < 0.015 |
| Sampled direction histogram vs integrated PDF, same four at θ = 0.3 and 1.25    | χ² 56.5 – 82.1 on 64 bins; upper + rejected mass within 0.01 | χ² < 103; mass ±0.01     |
| Envelope edges: albedo tables vs VNDF integration (r 0.045 – 0.3 incl. mid-bin 0.047, a 0 – 0.9 incl. mid-bin 0.031 and 0.3, η white/1.3/2.0, μ 1e-4 – 0.6, φ to π/2) | max 0.0059 | < 0.01 |
| Kulla–Conty furnace, deterministic, white metal near the floor between lattice nodes (r 0.045 – 0.058, a 0.01 – 0.7, μ 1e-3 – 0.15); review witnesses r 0.045 a 0.031 μ 0.01 and r 0.047 a 0.031 μ 0.02 | 0.9918 – 1.0062; witnesses 0.9973 / 0.9997 | 0.98 – 1.01 |
| Envelope edges: Monte Carlo furnace (metal/ceramic at the floor, a 0.9, η 1.3/2.0, coated, sheen r 0.1) | max 1.0033; 0 negative pdfs | ≤ 1.01 + 4σ; none |
| Charlie Λ vs exact projected-area Λ (r 0.1 – 1)                                 | relative 4.7e-5                              | < 2e-3                   |
| Sheen albedo at r 0.1 (μ 1e-3 – 0.6) / its table                                | ≤ 0.965 / within 0.002                       | ≤ 1.01 / < 0.01          |
| Shading ≠ geometric normal (0.45 rad tilt): sampled and MIS estimates vs quadrature | within 4σ; 6 – 24 % rejected mass         | within 4σ                |
| Normal-incidence dielectric F0 (IOR 1.5)                                        | 0.04 analytic                                | exact                    |
| Schlick vs exact Fresnel, max over μ                                            | conductor 0.043, dielectric 0.0357           | < 0.08 / < 0.04          |
| Conductor diffuse                                                               | 0 (black)                                    | < 0.03 off-specular      |
| Anisotropic half-width along / across (px), mirrored under sign swap            | 1.2 / 0.123                                  | swap mirrors             |
| Brushed-brass highlight axis vs fibre + π/2 at frame rotation 0, 0.4, 1.1, 2.3  | 0, 0.401, 1.0996, 2.3038                     | within 0.03 rad          |
| Fibre head-on (end grain) anisotropy                                            | 0                                            | 0                        |
| Filtered weave vs 256² supersampled reference (60 cases)                        | max 0.0038                                   | < 0.01                   |
| Coat albedo: base / coated                                                      | 0.518 / 0.493                                | coat attenuates          |
| Sheen albedo: normal / grazing (μ = 1e-4)                                       | 0.0237 / 0.412                               | finite                   |
| Albedo-table cost: cold build / warm lookup (r 0.32, a 0.75)                    | 130 ms for 4 tables (≈ 32 ms each) / 1.1 µs  | ≤ 4 tables               |

The sampler's reported pdf also equals `craftBsdfPdf` to < 1e-12 per sample. That is a consistency check of the
sampler's bookkeeping, not independent evidence: the quadrature albedo and the histogram are the references.

### 2. GPU raster ↔ r187 mirror (gate: exact wiring)

Seven cases render a 16×16 FP32 orthographic patch under one unit directional light, with no tone mapping or MSAA.
Each runs 69 light/view configurations, including exact and near-mirror directions, and every pixel is compared
with the mirror. The error is |GPU − mirror| / max(mirror RGB, 0.02).

| Case                                   | p50     | p99     | max     |
| -------------------------------------- | ------- | ------- | ------- |
| ceramic (coat 0.85, r 0.06)            | 9e-8    | 0.0040  | 0.0040  |
| ceramic, anisotropy 0.55               | 1e-7    | 1.3e-5  | 1.3e-5  |
| brushed brass (anisotropy −0.75)       | 5.8e-5  | 2.8e-4  | 2.8e-4  |
| brushed brass, frame rotated 0.7 rad   | 7.7e-5  | 2.8e-4  | 2.8e-4  |
| textile (filtered weave, sheen)        | 5.9e-6  | 2.6e-4  | 5.0e-4  |
| textile at distance (12.5 mm pixels)   | 1.5e-6  | 9.6e-5  | 4.2e-4  |
| timber (C1 field, coat)                | 1.8e-6  | 9.6e-4  | 2.8e-3  |

Gates: uniform cases p50 < 0.002 and max < 0.005; procedural cases p99 < 0.01. The only residual above 3e-4 is
the ceramic coat peak, where radiance is ≈ 3000 at n·h → 1 and α = 0.0036. There ΔD/D ≈ 4ε/α², and the FP32
spacing just below 1 (6e-8) bounds this at 1.8 %. The observed 0.4 % is identical on both backends. The rotated
brass case shows that the highlight follows the fabrication frame on the GPU, not the UV tangent.

### 3. Raster ↔ physical approximation boundary (recorded)

Hemispherical albedo at view angle θ (green channel, 96×192 quadrature):

| Specimen                | θ = 0.1       | 0.7           | 1.2           | 1.45          |
| ----------------------- | ------------- | ------------- | ------------- | ------------- |
| ceramic + coat          | 0.695 / 0.648 | 0.694 / 0.646 | 0.701 / 0.592 | 0.521 / 0.369 |
| ceramic, anisotropic    | 0.689 / 0.692 | 0.691 / 0.694 | 0.749 / 0.716 | 0.873 / 0.754 |
| brushed brass           | 0.738 / 0.729 | 0.749 / 0.730 | 0.782 / 0.742 | 0.793 / 0.766 |
| textile                 | 0.100 / 0.098 | 0.123 / 0.119 | 0.214 / 0.199 | 0.334 / 0.312 |
| textile at distance     | 0.120 / 0.118 | 0.143 / 0.139 | 0.236 / 0.220 | 0.360 / 0.335 |

Each cell is raster / physical. "At distance" filters the weave over 12.5 mm pixels against the 1.6 mm pitch, where
the raster carries one cloth lobe. The gate `uncoatedAlbedoBoundary` requires the uncoated lobes (anisotropic
ceramic, brass, rotated brass) and the distant textile within 0.05 for θ ≤ 1.2. At the patch centre,
raster/physical directional ratios (p05 / median / p95) are: ceramic 0.94 / 1.04 / 1.31, anisotropic ceramic
0.92 / 0.99 / 1.06, brass 0.03 / 0.40 / 1.25, distant textile 0.86 / 1.00 / 1.13.

Matched spheres (`*-spheres-raster-physical-diff.png`: raster | physical | green difference, red = raster brighter)
put the grazing difference in view. Each pair is raster / physical, integrated:

| Specimen | centre (n·v ≥ 0.7) | rim (n·v < 0.3) |
| -------- | -----------------: | --------------: |
| timber   |               1.06 |            1.12 |
| brass    |               0.99 |            0.97 |
| ceramic  |               1.07 |            1.26 |
| textile  |               1.02 |            1.14 |

### 4. Capture (LF6 / D1) — qualified separately from playback

| Specimen | LF6 bounce                              | D1 reflectance                                   |
| -------- | --------------------------------------- | ------------------------------------------------ |
| ceramic  | admitted; GPU capture vs contract ≤ 1.8e-7 (site and hit) | admitted, ρ = (0.6185, 0.5841, 0.5154) = `reflectanceOf` |
| ceramic, anisotropy 0.55 | admitted; ≤ 1.3e-7 (site and hit)  | admitted through the same reading                |
| ceramic, ior 2.0, anisotropy −0.9, r 1, coated | admitted; ≤ 1.3e-7 (site and hit) | admitted through the same reading      |
| brass    | admitted as metallic (black diffuse)    | ρ = 0 (metallic)                                 |
| timber   | withheld (`procedural-reflectance`)     | withheld                                         |
| textile  | withheld (`procedural-reflectance`)     | withheld                                         |

The capture variant of the admitted ceramic is the existing uniform PBR contract: scalar colour, IOR and
clearcoat with no texture. The GPU probe matches its closed form on both LF6 paths: the site variant on a plane,
and the hit variant (`createCaptureVariant(…, hit = true)`) as one Points draw positioned by `lf6HitClip`, which
must write exactly one texel. The clones keep `anisotropyNode` and `craftTangentView`; the anisotropic and
ior 2.0 cases show they do not disturb the diffuse capture. Timber and cloth vary albedo per point, and cloth also
carries sheen, which LF6 already refuses. No capture contract has been proven for them, so they are withheld
rather than approximated by a mean.

Two declared losses, measured in `craft-surface-render.test.ts`:

- **D1's single ρ.** D1 serves every incident direction with the flux-mean interface factor, where LF6 applies
  1 − F̄(μ_l) per light. Over r187's roughness range and μ_l ∈ (0, 1], D1/LF6 − 1 spans −4.8 % to +3.4 % at
  ior 1.3, −4.8 % to +4.8 % at ior 1.5 and −4.8 % to +9.2 % at ior 2.0. The maximum is at r = 1 and μ_l = 0.01.
- **Capture is r187 playback, not the physical layering.** The capture lobe keeps
  `(1 − F̄(μ_l))(1 − c·F̄_coat)` of the body. The physical coated BSDF attenuates the body by both interfaces' exact
  directional albedos on entry and exit. For the coated ceramic specimen the capture's diffuse flux is +3.5 % at
  normal incidence, +12 % at μ = 0.5 and rises steeply toward grazing incidence (+165 % at μ = 0.1), where little
  irradiance arrives. Under uniform radiance it is +12.2 %.

### 5. Shared lighting, Artwork, cost

- **Swatches.** `*-swatches.png` shows wood, brass, ceramic and textile with a calibrated Artwork plane under one
  RoomEnvironment PMREM (intensity 0.3) and one key light, ACES. `*-{brass,textile,timber}-close.png` show the
  brushed streak, the resolved weave and the coated grain. Both backends are visually identical.
- **Artwork.** The production path is pinned by `apps/editor/tests/lib/render/materials/craft-preservation.test.ts`.
  Every catalogue Finish (image-mapped Artwork-class surfaces, cutout, Glow, solid wood) resolves through
  `sceneFinishFor` across two geometries and three treatments, and all 126 material keys are byte-identical to a
  snapshot taken on main before C2. The same test shows that a craft surface carries a linked Glow emission; it
  found, and now guards, a bug where a new craft surface with linked Glow started dark. The browser
  `artworkUnchanged` gate stays as a smoke check that the plane renders bit-identically (max Δ = 0) beside the craft
  specimens.
- **Cost.** 256 instances of a sphere at 512², 20 frames, with compile measured by `compileAsync`:

| Material          | WebGPU compile / frame | WebGL2 compile / frame |
| ----------------- | ---------------------: | ---------------------: |
| standard baseline |      12.6 ms / 3.39 ms |      15.6 ms / 16.7 ms |
| ceramic           |      12.5 ms / 3.92 ms |      27.9 ms / 16.7 ms |
| brass             |      17.4 ms / 3.75 ms |      26.9 ms / 16.7 ms |
| textile           |      15.3 ms / 3.74 ms |      27.6 ms / 16.7 ms |
| timber            |      35.3 ms / 4.27 ms |      58.3 ms / 16.8 ms |

WebGL2 frames are vsync-bound in headless Chromium, so they show no measurable difference. On an edit (new
anisotropy), plan, key and construct take 0.2 ms, the first compile 7.6 ms (WebGL2 27 ms), and re-acquiring the
same descriptor returns the same material. Isotropic craft surfaces (ceramic) no longer set an anisotropy node, so
they compile r187's isotropic path. Compile times vary by run: across three runs WebGPU ceramic was 12.5–14.1 ms
and textile 14.2–17.4 ms, and one cold run outside that set measured 211 / 265 ms. WebGL2 was stable within 1 ms.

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
   1.025, so it is not energy-bounded. The physical reference uses Charlie D with height-correlated G₂ from the
   exact Charlie Λ (hypothesis 8). Neubelt remains only in the raster mirror, because r187 uses it.
3. **Uniform μ spacing in the albedo tables.** A uniform grid dipped the furnace near grazing. μ = s² spacing,
   with the exact-roughness key for sheen, removed the dips. It was later replaced by log spacing (hypothesis 9).
4. **Unclamped sheen base attenuation.** At μ = 1e-4 the factor went negative and produced −215. It is now
   clamped at 0.
5. **A sharp test coat and a coarse quadrature** produced a histogram χ² of 2016. This was a measurement artefact,
   not a sampler defect: an angle-uniform grid and coat roughness 0.25 give χ² 69.9. The same artefact recurred for
   the coated metal (coat roughness 0.1) at θ = 1.25: χ² 813 with a 48² per-bin pdf quadrature, 60.8 with 160² on
   the same samples (60.4 at 200²). That case now integrates its bins at 160².
6. **The coat on the macro normal.** r187 puts the clearcoat on the unperturbed normal, while the CPU uses one
   shading frame per point. With C1 grain relief the timber coat peak moved by up to 130× radiance between the
   two. The raster now gives the coat the craft shading normal, matching the reference.
7. **Cloth raster as one lobe at the base width.** The first raster mapping set the single lobe's signed anisotropy
   to the warp/weft balance at the yarn roughness. Once the weave is filtered at distance the balance tends to 0, and
   that lobe collapsed to an isotropic lobe at the yarn roughness, narrower than the physical two-lobe mixture. Distant
   textile albedo was 0.125 / 0.148 / 0.247 / 0.383 against physical 0.119 / 0.138 / 0.213 / 0.318 (θ = 0.1, 0.7,
   1.2, 1.45). The adopted lobe takes the share-weighted slope second moments of the two yarn lobes per axis,
   which gives 0.120 / 0.143 / 0.236 / 0.360. Both rows are kept in the evidence (`textile-distant`,
   `textile-distant-single-lobe`). The physical row is now 0.118 / 0.139 / 0.220 / 0.335, after the exact
   Charlie Λ (hypothesis 8).
8. **Estevez–Kulla's fitted Charlie Λ.** The fit underestimates masking below α ≈ 0.09 (r ≈ 0.3): Λ 164 against
   an exact 401 at r = 0.1 and μ = 0.01. Sheen albedo reached 2.10 at r = 0.1. With the unclamped mixture weight
   `1 − sheenPart`, a cloth at the admitted minimum sheen roughness drew 445 of 20 000 samples with a negative pdf
   and a furnace of 1.75. The exact Λ is tabulated per roughness (relative error 4.7e-5), the mixture probabilities
   are clamped and the sheen lobe returns zero where the half vector is undefined (antiparallel grazing), which used
   to throw.
9. **A uniform azimuth and an r-from-zero lattice in the GGX tables.** At the floor with anisotropy 0.9
   (α_y = 0.002, α_x ≈ 0.81), E changes within ~α_y/α_x of the narrow axis. Six uniform φ nodes, μ = s² spacing
   and a lattice that put r = 0.045 between nodes under-estimated E by up to 0.22, and the coupling created that
   much energy: furnace 1.1975 ± 0.0013 for white metal at μ = 0.005, φ = 1.54, and 1.026 – 1.030 for isotropic
   white ceramic at the floor. The tables now use the log projected width ψ = ln(α_φ/α_y)/ln(α_x/α_y) as their
   azimuth axis (12 nodes), log-spaced μ from 1e-5 (48 nodes) and a √-clustered lattice that starts at the floor.
   The worst table error is 0.0056 against VNDF integration over the envelope edges.
10. **A lattice uniform in anisotropy near the floor.** E follows the log aspect ln(α_x/α_y), which at α_y = 0.002
    reaches 1.5 by a = 0.031, inside the first of 16 uniform anisotropy bins. Between nodes the tables
    under-estimated E by up to 0.024, and the Kulla–Conty lobe returned it: a deterministic furnace (single scatter
    by VNDF quadrature, the compensation inflow by log-μ quadrature, because 1 − E_avg ≈ 3e-5 there and Monte Carlo
    cannot resolve 1 % at μ = 0.01) gave 1.0126 at r 0.045, a 0.031, μ 0.01 and 1.0119 at r 0.047, μ 0.02, and up
    to 1.0139 over a mid-bin sweep. The independent review measured 1.0243 and 1.0172 at the same points. Each
    roughness node now spaces anisotropy uniformly in its normalised log aspect,
    t = ln(1 + a²(1/α − 1)) / ln(1/α), which tends to a² as α → 1. Over 22 080 views between nodes (r 0.045 – 1,
    a 0 – 0.9, μ 1e-4 – 1, φ 0 – π/2) the furnace is 0.9911 – 1.0062 (was 0.9820 – 1.0139). Table count, size and
    per-table cost are unchanged; the cost row's probe anisotropy, a node before, now falls between two.

## Approximation limits

- **Coat (raster).** Only Fcc(n·v) on exit attenuates the base. There is no entry attenuation and no internal
  reflection. Coated ceramic is +7 % bright at normal incidence and +41 % at θ = 1.45 (sphere rim +26 %).
- **Multiscatter distribution.** Turquin scales the single-scatter peak while Kulla–Conty spreads energy into the
  tails. On brass at normal view the raster/physical peak is 1.25 / 1.04 and the across-brush tail is
  0.056 / 0.088. Albedo agrees, but the lobe shape does not: directional p05 is 0.03.
- **Sheen.** r187's exponential albedo fit and Neubelt visibility make textile 2–8 % bright in albedo toward
  grazing (sphere rim +14 %).
- **Cloth raster.** This is one specular lobe whose two widths are the share-weighted slope second moments of the
  warp and weft yarn lobes, with gap-suppressed specular intensity. The CPU uses the two yarn lobes. Parity with the mirror
  is exact at close and distant filtering; the physical difference is inside the textile rows above, and is gated
  for the distant case. The textile specimen widens its highlight across the yarn (anisotropy −0.6).
- **Coat leveling.** The coat follows the grain relief rather than levelling it. This is one frame per point on
  both readers.
- **IBL.** Prefiltered environment specular stays isotropic, with r187's bent normal. Only direct-light energy is
  compensated for anisotropy.
- **Precision.** Coat peaks at α ≤ 0.004 carry FP32 half-vector error of up to ~2 % at n·h → 1.

## Outstanding obligations

These are accepted deferrals, not C2 scope. E2 and G3 build on the CPU evaluate/sample/pdf here; neither is
implemented.

- **Albedo and Λ table residency (E2/G3).** `craft-albedo.ts` and the Charlie Λ tables are lazily built and never
  evicted. They are keyed by the exact (unquantised) IOR and sheen roughness, so a reader that varies either
  continuously grows the cache without bound. Measured cold costs: a GGX table about 32 ms (up to four per lobe
  lookup), a sheen table about 80 ms plus 9 ms for its Λ table. Today only the CPU reference and its tests build
  them. Before E2 or G3 consumes the CPU evaluator: bound the residency, quantise or pre-bake the tables, share them
  between readers and prepare them off the interactive thread.
- **Procedural diffuse capture.** The LF6/D1 capture contract for procedural albedo (timber, cloth) and for sheen
  is still unproven, so both stay withheld.
- **Raster layering.** Raster coat entry attenuation, anisotropic IBL and alignment with the physical layered
  transport are approximations that a later playback revision could close (see Approximation limits and the
  declared capture losses).
- **Adjoint shading normals.** The shading-normal contract is the one-sided treatment for unidirectional transport
  (`craft-transport.ts`). Bidirectional transport needs a symmetric or adjoint treatment first.
- **Image-based material signals.** Realistic image-based signals feeding the qualified scattering families, read
  the same way by playback and optical transport.
- No authoring UI creates a craft Finish. It arrives through Resources (v10) or the Library. The Collector's Cabinet
  composition stays gated behind S2, G1 and G2.
