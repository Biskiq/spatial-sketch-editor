# Implementation harvest · Codevember 2026

**Status:** research input for the next frontier specialist and owner. This companion records implementation mechanisms inspected in two external creative-computing repositories. It adds no dependency, product capability, architecture decision, acceptance threshold or implementation authorization. The consolidated [programme reference](./README.md) owns the synthesis; this file supplies concrete mechanisms, source locations, limits and dispositions.

**Why it exists.** The mathematical companions answer *what light transport, atmosphere and display should do*. This file answers *how two working r187 codebases actually built bounded, retained, browser-native versions*, including the failure modes their authors documented. It is deliberately selective: only mechanisms that add implementation knowledge beyond [light transport](./light-transport.md), [celestial environments](./celestial-environments.md) and [visual fidelity](./visual-fidelity.md) are recorded.

## Reading map and evidence

| Need | Read |
| --- | --- |
| Frame graph, pass targets, shader warm-up, disposal, retention, snapshots | [§3](#3-renderer-frame-graph-and-retained-work) |
| Caustics, thick glass, dispersion, planar and screen-space reflection | [§4](#4-optics-and-secondary-rendering) |
| Cloud slab, fog banks, half-resolution volumetrics, exposure metering | [§5](#5-atmosphere-sky-and-exposure) |
| Celestial positioning and artistic light | [§6](#6-celestial-and-creative-interactions) |
| Geometry, materials and Factory-facing mechanisms | [§7](#7-geometry-and-material-mechanisms-with-factory-relevance) |
| What to reuse, adapt, defer or reject | [§8](#8-disposition-summary) |
| Bounded questions before any admission | [§9](#9-qualification-questions) |

**Evidence labels.** **[X]** external source inspected at the pinned revision, not compiled or run here. **[A]** established technique the source implements. **[R]** author claim, README statement or un reproduced measurement. **[E]** arithmetic estimate from stated dimensions. A source file is not runtime evidence, backend-parity evidence or licence clearance for embedded assets. No GPU experiment was run for this companion.

| Repository | Pinned revision | Stack at that revision | Code licence |
| --- | --- | --- | --- |
| [`acher249/codevember-2026`](https://github.com/acher249/codevember-2026) (Adam Chernick) | `3607d4d82bc9835a6d5fd9616033255b2b324c56`, 2026-12-01 | Three `^0.187.0`, R3F 9, Next 16, TSL/WebGPU with WebGL fallback | MIT |
| [`ttillberg/codevember-2026`](https://github.com/ttillberg/codevember-2026) (Theo Tillberg) | `79ab44508379b6e50f9f3679b4d8a0e844a1c23b`, 2026-12-04 | Three `^0.187.0`; mostly `WebGLRenderer` + GLSL, with TSL in `07`/`25` and raw WGSL in `19`/`30` | MIT |

Repository-level MIT does not cover embedded models, photographs, scans, fonts, maps or audio. Specific caveats are in [§10](#10-provenance-and-reuse-caveats).

**Identity corrections.** These matter for citation integrity:

- Theo's day `19` is **physical voxel erosion** with water and support collapse, not mathematical morphology. The erode/dilate-by-structuring-element experiment is Adam's `19-erosion`. Do not merge the findings.
- Adam's `01-fold` is a CPU paper-fold rig with no render-target capture. The dual-pass HalfFloat capture belongs to Theo's `01-fold`.
- Only Theo's `07-hollow` and `25-veil` import `three/webgpu`/`three/tsl`; `19` and `30` are raw WebGPU. Theo's repository is **not** a broad r187 TSL reference. Adam's is consistently TSL.
- Nested `bird/loft.ts`, `origamiHouseNet.ts` and similar paths named in earlier notes exist in Theo's tree, not Adam's. Adam's equivalents are flat files (`12-feather/feather.ts`, `01-fold/forms.ts`).

## 1. What this adds beyond the existing companions

| Topic | Already covered | Added here |
| --- | --- | --- |
| Caustics | Light-transport families, photon/GI alternatives | A retained vertex-shader caustic mesh using triangle area ratio, its receiver assumptions and clamps [X] |
| Thick glass | Optical material families and thin-pane gating | Exact near/far sun-view map packing and a three-band dispersion recipe, with failure cases [X] |
| Post chain | Requirements, not an implementation | r187 `RenderPipeline` shape, conditional MRT, AO/GI split, disposal leak, compile-bound-target hazard [X] |
| Retained resources | Ownership and validity requirements | Shared PMREM target, equirectangular sky cache, 128² stir field, prewarmed readback [X] |
| Atmosphere | Hillaire-class foundations and LUT graph | A single-scattering cloud slab and two fog marches with exact step counts, density fields and phase terms [X] |
| Exposure | HDR, tone and artwork constraints | A concrete nine-ray meter with highlight cap and asymmetric adaptation; confirmation that Adam has **no** auto-exposure [X] |
| Reflections | Local probes, SSR, planar alternatives | Layer-masked planar reflector with resolution scale and painted-sky fallback; previous-frame SSR [X] |
| Geometry | T5/Factory families | Surface-following ornament frames, depth-preserving smoothing, scored offline bake, deforming sweep [X] |

## 2. How to read the dispositions

- **Immediately reusable pattern** — the scheduling, ownership or invalidation idea transfers without the code. It still needs implementation in the owning system.
- **Adaptable reference** — a concrete algorithm that fits a named Biskiq seam but needs re-derivation, a fallback and qualification.
- **Reference only** — useful for reasoning or comparison; not proposed for admission.
- **Deferred** — belongs to a later capability (often T5 or a Factory instrument) and must not expand current scope.
- **Rejected** — contradicted by existing evidence or unsuitable as a product mechanism.

A standalone demo is not a production-qualified capability. Every performance number below is author-reported unless marked otherwise, and none was reproduced.

## 3. Renderer, frame graph and retained work

### 3.1 One explicit pass graph, tiered by consumers

Adam's `shared/engine/Post.tsx` builds one `THREE.RenderPipeline`, sets `outputColorTransform = false` (`:233-234`), and composes the scene pass manually. MRT extras are allocated only when a consumer exists (`:246-256`): normal and diffuse are `UnsignedByteType`; the author's comment estimates the unused full-screen set at about **60 MB on a Retina screen** [E/R]. High tier runs SSGI + haze + bloom + TRAA; medium runs GTAO + haze + bloom + TRAA; low runs bloom + FXAA. Any non-WebGPU backend is forced to `low` (`:231-232`), so the WebGL path is **not** visual parity.

Two transferable details:

- r187 `SSGINode` exposes occlusion and bounce separately. The source reads `getAONode().r` and `getGINode().rgb`, then forms `beauty * AO + diffuse * GI` (`:281-285`). Treating SSGI as one combined texture loses the direct/indirect split an Artwork or indirect-light policy needs.
- GTAO is faded with view distance before multiplication (`:289-299`), avoiding far-field dot noise. That is a better default than a global AO strength.

Theo's equivalent is a short explicit chain of `ShaderMaterial` passes and `WebGLRenderTarget`s (`27/src/post.ts`, `13/src/post.ts`, `05/src/render.ts`) rather than a generic composer. The code keeps pass order, formats, sample counts and disposal visible. Biskiq's frame authority can still be a single pipeline; this is evidence that the implementation does not need a framework to be legible.

### 3.2 Display transform once, at the end

Adam's final node is one `renderOutput(color, toneMapping, SRGBColorSpace)` (`Post.tsx:451`); bloom is added before it, grain and vignette after (`:452-455`). Exposure is an authored `gl.toneMappingExposure` (`:470`), typically 0.85–1.6. There is **no** histogram, EV100, eye adaptation or temporal exposure anywhere in that repository. Do not attribute the celestial report's adaptation proposal to this implementation.

Theo's `05-moss` is the clearest precedent for a selective transform: tone mapping is applied **inside the moss shaders only**, so the white rock, ground and page keep exact colours (`05/src/shaders.ts:120-130`; `05/README.md`). It demonstrates that a per-material transform is possible, and that it creates a compositing boundary the rest of the scene does not share. It is a precedent for an Artwork lane, not a qualified lane.

Theo's `27-burrow` sets renderer-level ACES (`27/src/ui.ts:313`), which conflicts with Gate A's measured Artwork failures. It must not become a default.

### 3.3 Compile the graph the first real frame will use

Adam's warm-up is the most consequential engineering and the most version-brittle:

- `SceneWarmup` patches the private `_pipelines.updateForRender` to count pending pipelines (`Stage.tsx:70-96`), makes hidden objects visible, calls `compileAsync(scene, camera)` raced against 15 s, then hides them (`:158-171`).
- `HubStage.tsx:100-112` compiles through the **actual scene pass** (`pass.compileAsync(gl)`), because a shader built for the bare screen is a different pipeline and the first real frame would rebuild every shader.
- It waits for `device.queue.onSubmittedWorkDone()`, zero pending pipelines and 150 ms without a new pipeline, giving up after 12 s (`:205-232`).
- A 1200 ms / 48 fps probe steps the Auto tier down up to two times **behind the loader**, because a visible tier change restarts temporal passes (`:108-110`, `:220-243`).

The transferable invariant is: **compile the graph the first real frame uses, including hidden variants, and do not judge cost until compile work has drained.** The implementation is not portable: private fields, scene-graph visibility mutation, a continuous-frame FPS assumption and r187-specific APIs. A production path needs progress, cancellation and a visible failure state.

**Advantage.** The existing companions state warm-up as a requirement; this source supplies a concrete r187 graph-compilation sequence and the reasons a bare-scene compile is insufficient.

### 3.4 Disposal is an ownership graph, not a scene teardown

`RenderPipeline.dispose()` frees only its last quad; passes own their render targets. Adam walks the output node and disposes every pass/RTT node before the stack (`Post.tsx:493-501`), after observing **30–60 MB leaked per scene/tier move on a phone** [R]. It also guards against a compile leaving a pass target bound: the frame is drawn to the screen and the previous target/MRT restored (`:503-517`).

`useDispose` (`dispose.ts:8-29`) defers disposal by a tick so React StrictMode's mount/unmount/mount does not free buffers a live mesh is still using. `30-dissolve/calendar/build.ts:357-361` disposes every geometry, material and texture it created, next to the construction code.

For Biskiq, the relevant rule is that a Canvas/device generation owns a complete resource graph with an explicit release path; a scene teardown is not proof that pass targets, PMREM targets and captured textures were released.

**Advantage.** The existing ownership requirements do not name these two concrete failures. Leaked pass targets and a compile-bound target are implementation-level hazards that can survive an apparently correct scene teardown and produce either steady memory growth or a black frame.

### 3.5 Retained environments and sky radiance

Adam keeps one `PMREMGenerator` and one target per renderer in a `WeakMap` (`studio.tsx:33-68`). Changing the studio rewrites the target instead of allocating a new generator/texture. The comment records the cost: a new generator recompiles shaders and a new texture makes every lit material rebuild its lighting, “a fifth of a second or more” [R]. This directly supports the existing reflection-store direction and names the invalidation boundary: environment **content** changes, not camera motion.

`20-cocoon/emerge/sky.tsx:22-75` bakes a camera-independent procedural sky into a 1024×512 RGBA16F equirect with mips, redrawn only when a state string of colours, light and blobs changes. Lookup selects a mip as an approximate blur; lightning is added at read time so it does not force a rebuild. This is a strong pattern for a stylised Sky, with two limits: 1024×512 is low for a sharp sun or high-frequency cloud, and mip selection is not a GGX prefilter. Sharp specular IBL still needs PMREM or a proper prefilter.

### 3.6 On-demand work, tiers and bounded preparation

Adam separates three states: `postBypass` draws the scene directly to the screen; `postRest` skips rendering entirely; `postSharp` mixes out DOF/FXAA for pixel-exact page content (`Post.tsx:42-56`). `unfold.tsx:563-589` uses bypass at rest and rest after an awake deadline. This is closer to Biskiq's on-demand model than a continuous FPS controller, but the deadline is an interaction heuristic, not a scheduler.

Theo's `27-burrow` averages 30 frames, scales resolution between 0.5 and 1.0, probes upward by 1.08 with exponential backoff, and exposes independent feature switches (`27/src/main.ts:584-611, 779-810`). It measures `performance.now()` around the frame, not GPU timestamps, and assumes continuous frames. Neither repository demonstrates work-per-frame budgeting, which is what an on-demand editor needs.

`09-membrane/tiles.tsx:490-521` is the best bounded-preparation example: every form × 46 flake sizes is laid out once in 12 ms slices behind the loader; buffers are sized for the smallest flake once (`:543-574`); geometry is shared by resolution; only touched rows are uploaded with `addUpdateRange` (`:626-630`, `:757-765`). The general rule: **separate capacity from current count, precompute a bounded variant space, share geometry by resolution, upload only changed ranges**.

`24-nest/warm/index.tsx:436-467` drives snow, frost, wetness and snowfall from one eased `heat` scalar through shared uniforms, with no geometry rebuild or shader recompile. That is a good environment-control pattern and an explicit warning that the mapping is art-directed, not physical.

### 3.7 Captures, snapshots and readback

- **Camera-matched reprojection** (`26-anamorph/chalk/index.tsx:351-397`): a HalfFloat target sized to the destination view plus margin is rendered from a fixed eye through the exact view matrix, with unrelated content masked; the picture is then projected back onto the destination. This is a precise pattern for a reference/QA view or an anamorphic installation preview, not a general probe.
- **Non-blocking 2048² export** (`18-pendulum/save.ts`): prewarm the whole path including `readRenderTargetPixelsAsync`; convert half-float bits through a 65,536-entry sRGB LUT; process 128 rows per frame; encode PNG with `toBlob`. The limits are real: 2048² RGBA16F is 32 MB per readback [E], and there is no cancellation or revision check.
- **Depth-aware DOF alternative** (`27/src/post.ts:15-42`): CoC in dioptres, `min(max, |1/focus − 1/z|·amount)`, 30 golden-angle taps, each tap taking only what its own CoC could spread; the half-res path outputs blurred colour plus coverage and composites over the sharp full-res frame. This is better reasoned than a generic bokeh pass and directly relevant to a future preview DOF. The renderer-level ACES assignment (`27/src/ui.ts:313`) is not.

## 4. Optics and secondary rendering

### 4.1 A retained vertex-shader caustic mesh

Adam's `10-caustic` does not use a photon map or screen-space effect. A grid of quads is laid square to the Sun; every vertex is one ray traced in the vertex shader through the glass to a horizontal receiver. Each triangle is drawn additively into a top-down orthographic map of the floor. Brightness is the ratio of the triangle's area before and after tracing:

```text
bright    = min(areaBefore / max(areaAfter, 1e-9), limit)
areaBefore= |dFdx(uv·span) × dFdy(uv·span)|
areaAfter = |dFdx(landed.xz) × dFdy(landed.xz)|
```

(`10-caustic/light.tsx:182-199`). This is the discrete Jacobian of the light-transport map; `limit` (default 60) clamps perfect focus and therefore loses energy at a cusp. Landing positions are clamped to ±40 world units so a stray ray cannot stretch a triangle across the scene (`:112-115`).

The map is `HalfFloatType`, no depth, 768/1280/2048 by tier, softened by two separable 13-tap Gaussians whose radius is specified in metres and divided by field size (`:41-65`). Each piece owns a small grid around itself (`glass.tsx:565-585`), so detail is not spread over the whole table. All pieces render into one caustic scene before the main frame (`:237-274`). Consumption is `causticLight(albedo, at)` sampled at `positionWorld.xz`, faded at field edge, multiplied by albedo, Sun colour, Sun power and `1/π`, assigned to the floor's emissive (`light.tsx:75-95`; `set.tsx:26-36`).

**Limits.** It is an emissive approximation of irradiance on a **horizontal** receiver. There is no normal dependence, no occlusion of caustic light by other objects, no second bounce and no general receiver query. Vertex sampling aliases sharp cusps. The clamp and the finite field are visible failure modes. It is not a qualified caustic solver; it is a bounded, art-directable effect for a floor under glass.

**Dispersion.** `spectrum(3, 0.012)` returns three bands with IOR offsets −0.0096/0/+0.012 and pure R/G/B weights (`light.tsx:126-142`); each band is a separate mesh and trace, summing to white. This is a three-sample approximation that produces coloured fringes, not spectral rendering or wavelength-dependent absorption. Cost is three times the caustic geometry and tracing.

**Advantage.** No other inspected source in this corpus provides a working retained caustic implementation. The transport companion treats caustics as one family among several; this supplies a bounded estimator, a receiver contract and the specific places where it loses energy.

**Retention.** A module-level stillness counter counts frames without motion; `stir()` resets it and dirties kept shadow maps. The caustic pass skips after three still frames (`light.tsx:29-36`, `:247`); the table sleeps after 0.75 s without a piece moving more than 1 mm (`glass.tsx:528-545`). Colourway changes update uniforms and call `stir()` without rebuilding shaders. Inactive studies are warmed for 40 frames behind the loader, then idle (`:214`, `:436-447`). This is a directly reusable **invalidations, not frames** pattern for retained lighting.

### 4.2 Thick glass: recipe and image-space tracing

The authoring recipe is `MeshPhysicalNodeMaterial` with `transmission: 1`, `ior: 1.52`, `thickness` = twice the piece size parameter (a radius for balls and columns, a side length for blocks), `attenuationColor` = tint, `attenuationDistance` 0.7–2, `roughness: 0.02`, `dispersion: 1.2`, `shadowSide: DoubleSide` (`10-caustic/set.tsx:46-59`). This uses three's scene-copy transmission path: cost scales with scene complexity, and nested/overlapping transmissive pieces, sorting and shadow transmission remain unsolved. It is a useful recipe for thick coloured glass, not a new material family.

For an imported mesh without an analytic tracer, `10-caustic/mesh.tsx` renders the glass from the Sun into two `RGBA16F` targets: front faces give entry normal and depth along the Sun; back faces give exit normal and depth (`:80-118`). The normal is packed `*0.5+0.5` in RGB; alpha stores `dot(positionWorld, sun.dir) + 8`, positive-only because negative values do not survive the target (`:97-107`). A ray reconstructs entry from the near map, refracts, walks the far map twice to refine exit distance, then refracts out (`:192-216`). Map size 512/1024, fixed view 3.4, depth 8 (`:80-85`).

This is a Wyman-style approximation [A] with a single crossing. It fails for concave, layered or overlapping glass, thin grazing regions and pieces outside the fixed view volume. It is a deferred reference, not a candidate for admission without a correctness argument and a map budget.

**Advantage.** The existing material discussion is family-level. This supplies a concrete target packing, a two-step far-map walk and a precise failure envelope for imported forms that have no analytic tracer.

### 4.3 Economical reflections

- **Planar reflector** (`07-hollow/ocean.ts:349-369`): a reflector at reduced resolution with `bounces:false`, its target rotated to the water plane; reflection UVs are offset by wave slope; reflection is mixed with a painted sky using a sentinel-colour test, and opacity rises with Fresnel and distance. The colour test is fragile if the background colour can legitimately appear in the reflection. Prefer an explicit stencil/layer/depth mask.
- **Layer-masked mirror** (`02-shatter/index.tsx:255-274`): the reflection camera renders only `DEER_LAYER`; lights enable that layer once per second. This is a direct precedent for capture masks and is stronger than a colour sentinel.
- **Previous-frame painterly SSR** (`29/src/stroke.vert.glsl:107-140`): reflect the eye ray, project ten steps into last frame's colour/depth, accept the first non-water hit, fall back to the stroke colour. It is explicitly “a trick of the screen, not a mirror”; off-screen information is absent and self-intersection is possible. It cannot be the sole reflection source.
- **Pre-baked caustic texture** (`30/src/render.wgsl:1243-1272`): a world-space caustic field sampled with one bilinear fetch and masked by submersion, Sun-in-tub, depth and foam. It is stable and cheap, and static under moving occluders. A candidate for architectural water/glass only with explicit invalidation on source or geometry change.

### 4.4 A precision lesson for retained state

`07-hollow` keeps wet paint in two ping-ponged `FloatType` MRTs (`07/src/paint.ts:88-105`). The source comment records that half-float truncated sub-ulp changes and made the slow drying/melting simulation run about three times too fast, losing pigment; float fixed it (`:98-105`). By arithmetic an RGBA32F 2048×1024 target is ~33.6 MB, so the pair is ~67 MB [E]; the comment's “64 MB a target” is approximate. The transferable rule is: **a retained simulation whose per-step change is smaller than the storage ulp will drift or stall**. This applies to any future paint/wetness/weathering state, including offline Factory texture synthesis.

## 5. Atmosphere, sky and exposure

### 5.1 Feather: a single-scattering cloud slab

`12-feather/sky.tsx` bakes a 64³ RGBA8 tiling noise once (`:162-247`): red is `fbm*0.55 + billows*0.45 + fbm*billows` (four octaves of tileable value noise; Worley at 4/8/16 cells weighted 0.625/0.25/0.125); green is finer Worley at 8/16/32 cells. Both channels are stretched between the 2nd and 98th percentiles so a coverage threshold has stable meaning (`:232-239`). Cost: 1 MiB [E].

Weather presets define a slab from −600 m to 400 m, coverage 0.46, density 0.3, noise repeat 600×420×600 m, detail 0.35 and haze 5000 m (`:72-153`). March (`:333-389`):

```text
s  = (i + jitter)/steps
t  = enter + span·s²
dt = span·(s₁² − s²)
```

Steps are 36/60/84 by tier, **fixed to the highest tier seen this visit**, so an Auto step-down does not recompile mid-session (`:252-259`). That is a production-relevant rule: tier changes must not force a visible shader rebuild.

Density (`:324-331`):

```text
h       = clamp((p.y − bottom)/(top − bottom), 0, 1)
profile = smoothstep(0, softBottom, h)·smoothstep(1, softTop, h)
base    = noise.r·profile
shape   = clamp((base − (1 − coverage))/coverage, 0, 1)
fine    = noise.g at 6.1×
eroded  = shape − (1 − fine)·detail·(0.7(1 − shape) + 0.3)
dense   = smoothstep(0, 0.18, eroded)·density
```

Two-tap sun transmittance (`:376-380`):

```text
τ      = 24·shape(p + 24·sun) + 66·shape(p + 90·sun), all × density
sunlit = exp(−1.1τ) + 0.25·exp(−0.25τ)
```

Phase is two Henyey–Greenstein lobes, `mix(HG(−0.2,c), HG(0.75,c), 0.6)·4π`; powder is `1 − 0.5·exp(−90·dense)`; lit cloud adds `sunColour·sunlit·phase·powder·sunPower·0.07` plus a height-weighted ambient (`:350-383`). Haze fades distant cloud into the horizon (`:385`), and front-to-back compositing uses `fade = exp(−dense·dt)`, `light += seen·through·(1−fade)`, early exit below 0.02 (`:386-388`).

Clouds render at half resolution into ping-pong RGBA16F targets, reproject by camera rotation through the previous view-projection, blend 0.14, and jitter steps with IGN plus the golden ratio (`:290`, `:341-347`, `:394-405`, `:447-467`). This is a static-sky temporal denoiser, not scene TAA: it assumes a sky at infinity, has no disocclusion test beyond projected bounds, and smears on fast rotation or resize.

**What it is not:** a physical atmosphere. There is no aerial perspective on scene geometry, no cloud shadow, no multiple scattering, no spectral model and no calibrated units. Do not present it as a Hillaire substitute. The useful parts are the noise construction, coverage remap, erosion term, two-tap transmittance, two-lobe phase, half-res temporal layer and tier-stable step count.

### 5.2 Veil: a fog bank with analytic beams and a retained stir field

Adam's `25-veil/fog/fog.tsx` builds a 64³ RGBA8 tiling texture: red is fbm pushed through `f*f*(3−2f)` for rounded billows; green is finer fbm for edges; both stretched to 2nd–98th percentile (`:77-139`). Density per metre (`:186-203`):

```text
big   = noise.r at p·(0.011, 0.020, 0.011)
fine  = noise.g at p·(0.045, 0.070, 0.045)
swell = noise.g at (p.x·0.004, 0.37, p.z·0.004)
top   = 22 + (swell−0.5)·16
height= 1 − smoothstep(top−10, top+2, p.y + (fine−0.5)·6)
body  = smoothstep(0.25, 0.8, 0.7·big + 0.3·fine)
low   = exp(−0.12·max(p.y,0))·0.6 + 0.4
bank  = (0.85·body + 0.15)·height·low·0.034
haze  = (1 − smoothstep(30,110,p.y))·(0.6·big+0.4)·0.0035
σ     = (bank + haze)·kept·amount
```

This is extinction per metre: a bank up to ~0.034 m⁻¹ and a high haze ~0.0035 m⁻¹. Rays stop at scene depth or 900 m; steps are 32/48/64 with quadratic distribution and IGN jitter (`:144`, `:222-257`). Output is `vec4(light, 1−through)` so the post stack composites an alpha veil (`:272`).

Lighting is a moon term, a lamp halo `4/(1+0.01·distance²)`, and two analytic lighthouse beams: a Gaussian cross-section `exp(−across²/radius²)` with radius `1.1 + 0.05·forward`, exponential extinction, and an HG phase (`:239-270`). The beams are **not** shadowed volumetrics; a partition or rock in the beam would not block it. They are acceptable only for a hero light in a simple volume.

`makeStir()` (`25-veil/fog/stir.ts:20-114`) is a 128×128 CPU Float32 fog/velocity field uploaded as RGBA8. `sweep()` removes fog with a Gaussian and injects velocity; `step()` semi-Lagrangian advects, damps velocity by `exp(−0.7dt)` and refills fog by `1−exp(−0.035dt)`. It is updated every live frame, so a Biskiq version needs an explicit dirty/visibility policy. The pattern — a small retained field representing a local artistic modification over a high-resolution shader — is more valuable than the fog itself.

### 5.3 Burrow: a practical half-resolution interior march

`27/src/fog.ts:1-230` marches 20 front-loaded steps from eye to depth at half resolution, then upsamples and composites. Density is base fog × 3D noise billows × a height term × an interior mask. Up to 12 analytic dust puffs are injected as Gaussian densities without a fluid sim. The torch term uses the same cookie and shadow map as direct light; the mouth contributes a hand-shaped HG day shaft. Transmittance uses `tau += dens·60·dt`, output `(scattered, exp(−tau))`; a 5×5 Gaussian blurs the half-res result before compositing, and the composite clamps negatives so a stain does not smear through bloom (`:126-146`).

The upsample is not depth-aware, so geometry edges bleed. The march is capped at 7 m; puffs do not collide; there is no multiple scattering or temporal reprojection. It is a strong reference for interior haze and window shafts once a frame pipeline is admitted, provided it is keyed to the optical scene and does not double-count direct/sky terms.

### 5.4 Exposure: what exists and what does not

- Adam: authored scalar exposure, `NeutralToneMapping` or `NoToneMapping`, bloom before the transform, grain/vignette after. **No adaptation.**
- Theo's `27-burrow`: a concrete CPU meter (`27/src/main.ts:541-581`). Nine rays in a 3×3 center-weighted (3:1) pattern sample first hit or sky; luminance is square-rooted; `target = clamp(0.3 / mean(sqrt(lum))², 0.12, 90)`, then capped so the torch hotspot cannot burn out: `target = min(target, 1 / (I·1.16·0.04 / (hotspotDist² + 0.012)))`. Adaptation is asymmetric: `tau = 0.22` darkening, `0.85` brightening, with a 0.4 s initial snap. View exposure is separate from scene light.
- Theo's `06-orrery`: one point light with `decay = 1`, no ambient and no environment, explicitly because physical decay 2 left the outer rings black (`06/README.md`; `06/src/Sun.tsx:12-30`).

**Advantage.** The celestial companion discusses adaptation as a requirement; this is the only inspected implementation with a concrete meter, and the other repository explicitly has none. That contrast is useful evidence in itself.

The meter is cheap and explicable, but nine rays miss small bright sources and can pop on thin geometry; the constants are scene-specific; there is no histogram or temporal reprojection. It is a candidate for a later “metered” creative view, not a qualified algorithm, and it must be evaluated against the existing `NoToneMapping` Artwork oracle. The Orrery decay is a good precedent for making non-physical light an explicit artistic choice.

### 5.5 What remains missing

Neither repository implements a physical atmosphere: no transmittance LUT, multiple-scattering LUT, aerial-perspective volume, spectral model or calibrated solar radiance. The [celestial companion](./celestial-environments.md) remains the authority on those candidates and their dependencies. This harvest supplies bounded artistic alternatives, not a replacement.

## 6. Celestial and creative interactions

The two Orrery experiments separate **astronomical position** from **artistic readability**, but by different means:

- **Theo's ephemeris [X/R].** JPL approximate Keplerian elements (1800–2050) with per-century rates; Kepler's equation solved by Newton; rotation into the ecliptic and then Three's y-up frame (`06/README.md`; `06/src/kepler.ts`, `planets.ts`). Four scale modes — `true`, `sizes`, `sqrt` default and a hand-picked `orrery` mode — are documented in `06/README.md` and selected in the UI; `06/src/scale.ts` implements the monotone log-distance mapping that preserves each orbit's shape.
- **Adam's clockwork [X/R].** A 26-gear train in 13 meshed pairs sets every planet's speed from real tooth counts; planets open at J2000 mean longitudes; gears use true involute flanks, spoke windows and lathe-turned collars (`06-orrery/README.md`; `train.ts:43-107`; `gears.ts:28`). The train's speed graph is `ω_b = −ω_a z_a / z_b`, with phase alignment and a `Part` abstraction coupling mesh, pose and collider (`train.ts:140-152`; `parts.ts:14-30`).
- **Artistic light.** Theo's bulb uses `decay = 1`, no ambient and no environment, because physical decay 2 left the outer rings black (`06/README.md`; `Sun.tsx:12-30`). Adam's marble glass uses low thickness and emissive vanes so the far side does not go black. Both are explicit readability choices, not physical light.
- **Display trap.** Theo's README records that a composer's filmic curve tone-maps the clear colour, so a white page goes grey. That is directly relevant to global display transforms and background/Artwork handling.

These are precedents for “physically meaningful, artistically legible” controls, not an ephemeris or a shared implementation. Neither repository implements topocentric parallax, refraction, time zones or lunar photometry.

**T3 boundary.** Celestial Dial controls, ephemeris UI, authored time semantics and visitor-facing interpretation remain T3/#361. This harvest supplies geometry and photometry references only and does not expand T3's approved scope.

## 7. Geometry and material mechanisms with Factory relevance

The full Factory mapping, including WP and craft-instrument ownership, is in the companion planning record in the Biskiq/3d-asset-factory repository. This section keeps only what changes a Biskiq rendering decision.

| Mechanism | Source | Biskiq relevance | Disposition |
| --- | --- | --- | --- |
| Depth-derived front with Taubin smoothing constrained to camera rays and depth continuity, shorter-diagonal triangulation, offline back mesh | Adam `25-veil/photo/build.ts:49-159` | Future reference-guided T5 relief/patch; preserves silhouette and folds, cannot produce undercuts or watertightness | Deferred T5 reference |
| SDF shell, front-only cutout, rounded subtraction, surface nets with two Newton steps, shared cloth colliders | Adam `25-veil/hood/shape.ts:74-215` | Compact reference for bounded local SDF work; does not replace Blender OpenVDB | Deferred WP-1 reference |
| Surface-conforming repeated ornament: analytic host frame, circumference-aware row counts, per-motif reach, seam harmonics, deterministic seed | Adam `20-cocoon/nacre/shape.ts:40-124` | Directly addresses the Factory's curved-surface ornament gap; small WP-3 improvement, no Biskiq scope | Factory candidate |
| Deforming swept tube with arc-length/radius scale coordinates, Catmull–Rom radius, locked neck ring, interpolated per-ring AO | Theo `24/src/body.ts:75-320` | Parameterisation for future T5 sweeps/lofts and Factory hoses/cables; not a watertight solid | Deferred reference |
| Offline PBD settle, scored candidate search, quantized tracks plus clearance | Theo `24/src/bake.ts:278-348`; `bake/run.ts:55-70` | Precedent for prepared derivatives with a task-specific score; not a rigid-joint certification | Factory candidate |
| Structure-tensor stroke direction/coherence bake | Theo `29/tools/bake.py:1-80` | Offline guide for painterly Finish; delivered material contract unchanged | Factory reference |
| Separate smoothed growth normal + area × fertility scattering + baked cavity | Theo `05/src/rock.ts:148-266` | Surface-detail rule; subdivision/fairing already surpassed by Factory | Reference only |
| Bit-packed voxel morphology (Adam) vs physical voxel erosion (Theo) | Adam `19-erosion/grid.ts:49-72`; Theo `19/src/world.ts:1-18` | Weathering masks, not a modeling representation; keep the two distinct | Deferred/out of current scope |
| Opaque instanced stroke quads with region/front-to-back order, 12/4/2-segment LOD and year palette | Theo `29/src/strokes.ts:22-115` | Strong painterly appearance reference; not a Biskiq product feature | Factory reference |
| Parametric vane/leaf sheet with one shader-driven material | Adam `12-feather/feather.ts:59-186` | Single-sided illusion; parameter vocabulary only, not a solid ornament | Reference only |

**Do not mistake a shader illusion for geometry.** Feather barbs, nacre peel, metal bow-tie anisotropy and fabric sheen are view-dependent effects. Factory masters need closed solids, UVs, material slots and measured clearance.

## 8. Disposition summary

**Immediately reusable patterns** (ideas, not code): invalidate on dependency change rather than every frame; compile the actual pass graph behind a cover; own and dispose the full pass/resource graph; retain one PMREM generator/target per device generation; cache a camera-independent sky as an equirect keyed by state; separate capacity from current count and upload only changed ranges; fix shader step counts to the highest tier for the visit.

**Adaptable references:** retained vertex-shader caustics for a horizontal receiver; three-band dispersion; image-space near/far glass for imported meshes; half-res cloud slab and fog marches with depth-aware upsample added; nine-ray metered exposure; layer-masked planar reflection; pre-baked caustic texture; half-res DOF with a sharp-layer composite.

**Reference only:** SDF/surface-nets construction; depth-derived figure; deforming sweep; structure-tensor stroke guide; painterly stroke quads; procedural TSL surface families.

**Deferred:** caustics as a product capability, near/far glass on concave/layered forms, physical cloud/atmosphere replacement, native cloth, native voxel weathering, any T5 geometry expansion.

**Rejected as product mechanisms:** raw 3D fluid at interactive rates; GPU cloth as a native Biskiq capability; voxel erosion as a modeling representation; screen-space-only reflections; global ACES as the default display transform; three-band dispersion described as spectral rendering; FPS-window adaptation as a general on-demand budget; copying whole experimental engines.

Findings without a separate advantage claim — retained PMREM/sky targets, sliced readback export, half-res DOF and planar reflection — are retained for their mechanisms and limits, not asserted to beat a technique already documented in the companions.

## 9. Qualification questions

These are for the specialist and owner; they commission nothing.

1. Does a retained caustic mesh beat a pre-baked or probe-based alternative at equal quality on a real glass/floor witness, including a moving Sun and a quality-tier change?
2. Can an Artwork lane use a per-material transform without a visible compositing boundary, and does it survive both backends and the existing ΔE00 oracle?
3. Does a depth-aware upsample make half-res cloud/fog acceptable at architectural edges, or does it need a full-resolution resolve?
4. Is a nine-ray meter stable across interior/exterior transitions and authored Artwork, or does it pump on small bright sources?
5. What is the actual compile and disposal cost of a pass graph on the supported devices, and can a warm-up be bounded without mutating application-visible scene state?
6. Do the retention keys (environment content, sky state, light/geometry revision) cover every dependency that changes the retained result, including async arrivals and device loss?

No answer here authorizes a dependency or a GPU experiment. Measurements must follow the repository's [measurement policy](../../reference/rendering.md#measurement-policy).

## 10. Provenance and reuse caveats

- Adam's repository is MIT © 2026 Adam Chernick. Embedded provenance includes Blender's Suzanne via three.js examples, Poly Haven CC0 scans, ambientCG assets with their own terms, d3-celestial BSD-3-Clause, and Ultra Water MIT (full licence in `07-hollow/ultra-water-LICENSE.txt`). MoGe-3 code is MIT but model weights and the StockCake photograph need their own review.
- Theo's repository is MIT © 2026 Theo Tillberg. It has **no** comprehensive asset inventory. Day 29 includes CC0 painting reproductions, an OpenStreetMap-derived plan (ODbL), and a Salamander Grand Piano sample set under CC BY 3.0; day 05 bundles a Helvetiker font with no stated terms in-repo. Day 24's snake heads are generated by a local Blender script.
- Technique citations (Wallace for caustics, Wyman 2005 for image-space refraction, Meier 1996 for painterly strokes, Matheron/Serra for morphology) are papers, not code licences.
- No asset, model, texture, font or dataset from either repository should be copied into Biskiq or the Factory without its own provenance record. Extract mechanisms, not files.
- Neither repository is a maintained engine or a library. Its modules carry scene-specific constants and assumptions; copying a module would import both.

## 11. Relationship to the Factory planning record

The Factory-side consolidation uses the same pinned revisions and distinguishes the same mechanisms. It owns the WP-1–WP-7 mapping, craft-instrument reuse, post-resume qualification and retention location. This companion owns the Biskiq rendering relevance. Where a mechanism is primarily a Factory instrument (surface-following ornament, offline candidate search, deforming sweep), the Factory record is authoritative and this file only states the Biskiq-facing disposition.
