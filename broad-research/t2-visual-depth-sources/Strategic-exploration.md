# Independent Technical Research Report: Exceptional Architectural Visual Fidelity in the Browser

**Target Platform:** Biskiq Spatial Creation & Interactive Experience Engine  
**Baseline Stack:** Three.js r187, TypeScript, WebGPU (`WebGPURenderer` / TSL) & WebGL2 fallback  
**Artistic North Star:** Romantic Artisan architectural interiors and museums (Chopin Museum; *Dishonored 2*–inspired painterly material richness, expressive silhouettes, historical architecture, restrained palette, atmospheric lighting)  
**Scope:** Research, perceptual analysis, algorithmic trade-offs, and experimental design only. No final production architecture is authorized here; repository-level assumptions are explicitly flagged for subsequent verification.

---

## Executive Summary & Central Thesis

**Core Finding:** Achieving genuinely convincing architectural interiors and museum exhibitions in a browser **does not require a comprehensive real-time global illumination (GI) system**—and chasing dynamic full-scene GI prematurely is frequently counterproductive. Real-time GI approximations (voxel cone tracing, screen-space GI, low-ray-count probe grids) introduce light leaking through thin architectural walls, temporal ghosting during camera pans, blotchy indirect noise, and heavy GPU budgets that crowd out far higher-leverage perceptual cues.

Psychophysical research and production rendering evidence point to a different hierarchy: the human visual system judges architectural believability first through **tone/dynamic-range reproduction**, **contact grounding ("visual glue")**, **room-consistent specular reflections**, **plausible emitter/penumbra light behavior**, and **material optical separation** (matte chalky plaster vs. lacquered mahogany vs. velvet vs. thin architectural glass). In Biskiq’s current baseline, the most severe visual defect typically attributed to "missing diffuse GI" is actually **unoccluded global sky/Studio environment leakage** combined with linear clipping, hard shadow-map detachment, and absent local reflections.

Crucially, Biskiq possesses two structural advantages that generic 3D engines lack:
1. **Explicit Architectural Semantics:** Its compiler already knows enclosed `Rooms`, open `Spaces`, `Walls`, `Openings`, `Floors`, `Ceilings`, `Slabs`, `Levels`, and `Fixture-to-Emitter` bindings.
2. **Temporal Scene Stability:** Architectural scenes remain comparatively static between creator edits, making **retained, asynchronously prepared, and progressively refined** rendering techniques disproportionately effective.

By combining a **Zero-GI Perceptual Composite** (filmic/neutral tone mapping, geometric specular antialiasing, multi-bounce GTAO with specular occlusion, short-range contact shadows, room-local parallax-corrected reflection probes, compiler-generated window-portal area lights, IES photometric fixtures, and Three.js r187’s optical material extensions) with an **asynchronously baked, room-bounded irradiance probe grid** (`LightProbeGrid` / `LightProbeGridWebGL`, shipped natively in Three.js r187), Biskiq can capture an estimated **85–90% of the perceptual fidelity of offline path tracing** at real-time frame rates across both WebGPU (~89–90% browser coverage as of late 2026) and WebGL2 fallbacks—without exposing specialist rendering settings to creators.

---

## 1. Perceptually Motivated Assessment of Architectural Visual Fidelity

### 1.1 What the Human Visual System Actually Reads in Architectural Spaces

Decades of perceptual graphics research show that pixel-accurate radiometric convergence is a poor predictor of perceived realism. Ramanarayanan, Ferwerda, Walter, and Bala (2007) formalized **Visual Equivalence**: two images with substantial pixel-level differences convey the same impressions of shape, material, and illumination when they preserve key higher-order perceptual cues. Vangorp et al. (2009) extended this to dynamic viewing, demonstrating that visual equivalence holds under camera motion provided **structured motion in reflection patterns** remains spatially coherent.

Translating visual perception science directly to museums, galleries, and historical interiors yields six primary perceptual drivers, ranked by perceptual return per unit cost:

1. **Tone Reproduction & Dynamic Range Compression (Highest Leverage):**  
   Real architectural interiors regularly span 10–14 stops of luminance between sunlit window reveals, incandescent sconces, and shaded timber corners. Without HDR tone mapping, linear values above $1.0$ hard-clip independently per RGB channel, causing fluorescent hue shifts, destroyed highlight roll-off on varnished wood and gilt, and an inability to balance bright daylight portals against moody interiors. Because tone mapping costs only a handful of fragment ALU instructions, its perceptual ROI is effectively infinite.

2. **Contact Grounding ("Visual Glue") & Multi-Scale Occlusion:**  
   Madison, Thompson, Kersten, Shirley, and Smits (2001) demonstrated psychophysically that cast shadow proximity, penumbra sharpness at contact, and local interreflection darkening act as the primary "visual glue" establishing whether objects truly rest on floors, plinths, and walls. Conventional shadow maps actively break this cue: depth bias causes *peter-panning* (detaching picture frames from walls and plinths from floors), while low texel density blurs contact corners. Multi-scale ambient occlusion (crevices and wall-floor junctions) paired with short-range screen-space contact shadows repairs grounding immediately.

3. **Room-Coherent Specular Context & Gloss Legibility:**  
   Fleming, Dror, and Adelson (2003) proved that humans infer surface reflectance properties (metal vs. lacquer vs. stone vs. plastic) by relying on the statistical structure of *real-world illumination* reflected in the surface. When an interior mahogany floor, brass sconce, or glass vitrine reflects an unoccluded exterior analytical sky or a generic Studio dome, the observer immediately detects a spatial contradiction—even without consciously identifying the wrong reflection. Conversely, parallax-corrected room-local reflections establish instant spatial belonging and material richness, even at modest cubemap resolutions.

4. **Directional Light Character & Penumbra Physics:**  
   Real fixtures do not emit uniform cosine cones from zero-radius points. Gallery track lights produce distinctive scalloped wall patterns (photometric IES distributions), and tall museum windows produce directional soft gradients whose penumbrae sharpen near the window mullion and soften across the room. Matching visible fixture geometry to physical beam shapes and area-light specular reflections bridges the gap between "3D engine lights" and "architectural fixtures."

5. **Optical Material Separation (Micro-Surface Diversity):**  
   A scene rendered solely with basic Lambert + isotropic GGX collapses plaster, velvet, waxed walnut, raw linen, and window glass into variations of "matte plastic" and "shiny plastic." Distinct micro-surface lobes—energy-preserving rough diffuse for stone/plaster/canvas, clearcoat for varnished oil paint and French-polished timber, sheen for velvet upholstery and dust, thin-walled Fresnel glass for vitrines, and diffuse transmission for lampshades and curtains—give an exhibition tactile credibility at modest per-material shader cost.

6. **Temporal & Spatial Shading Stability:**  
   Still screenshots conceal one of the most destructive defects in architectural viewers: **specular aliasing (shimmering/fireflies)** along curved gilded frames, chandeliers, brushed metal rails, and high-frequency normal maps during slow camera movement. Conversely, naive temporal antialiasing (TAA) cures shimmer in stills while smearing painterly brushstrokes and artwork typography during gallery walks.

### 1.2 Challenging the Diffuse GI Assumption

A pervasive assumption in real-time rendering is that architectural interiors cannot look convincing without real-time multi-bounce diffuse GI. Evaluating the **marginal contribution** of diffuse GI against its failure modes challenges this assumption:

* **What diffuse GI genuinely provides:** (i) smooth luminance falloff from sunlit openings into deep rooms, (ii) chromatic bounce (e.g., warm oak floors tinting white plaster ceilings), and (iii) directional ambient shading (upward-facing surfaces receiving cool skylight while downward-facing soffits receive warm bounce).
* **Why baseline interiors look "broken" without GI:** Most perceived "flatness" or "CG glow" in Biskiq’s baseline stems *not* from missing second-bounce color bleed, but from **infinite unoccluded sky/Studio IBL flooding every dark interior corner equally**. When sky occlusion is absent, shadow troughs turn bright cyan-gray and spatial depth collapses.
* **The Perceptual Risk of Flawed GI Approximations:** Křivánek, Ferwerda, and Bala (2010) showed in controlled psychophysical studies that common real-time GI approximations (e.g., clamped virtual point lights) introduce energy loss and glossy shading bias that visibly distort material appearance unless carefully compensated. In modern real-time engines, Screen-Space GI (`SSGI`) darkens walls whenever a sunlit window leaves the camera frustum; Voxel GI (`VXGI`) leaks outdoor sky through 15 cm interior museum walls; and under-sampled DDGI lags visibly when creators move lights.
* **Artistic Alignment with the Romantic Artisan Direction:** Clinical architectural visualization prizes bright, evenly bounced white rooms. By contrast, a *Dishonored 2*–inspired Romantic Artisan Chopin Museum relies on **chiaroscuro, controlled light pools, deep shadow structure, and atmospheric separation**. Overly aggressive diffuse bounce can *flatten* the deliberate value hierarchy that gives historical salons drama and intimacy.

**Conclusion of Section 1:** Replacing unoccluded global IBL with **room-scoped window portals + room-local reflection probes + multi-bounce GTAO with specular occlusion + contact shadows** solves ~70–80% of the perceptual problem cleanly and deterministically. Adding **retained, compiler-bounded room irradiance probes** (`LightProbeGrid`) captures most of the remaining diffuse bounce benefit without real-time GI instability.

### 1.3 Attractive Screenshots vs. Production Robustness

Any candidate technique must be evaluated against three real-world failure axes that curated screenshots hide:
* **Camera Motion & Disocclusion:** Screen-space passes (`GTAO`, `SSR`, `SSGI`, `SSS`) lose information at viewport borders and behind foreground occluders (e.g., walking past a marble column reveals glowing unoccluded halos behind it).
* **Viewing-Angle Extremes:** Grazing angles along long gallery floors expose lack of anisotropic filtering, broken box-projected cubemap seams, specular horizon leaks, and glass Fresnel errors.
* **Creator Edit Loops:** Moving a wall, resizing a window, or swapping a dark velvet tapestry for white plaster must update lighting predictably without freezing the editor, leaving stale ghost shadows, or silently drifting the scene’s exposure and artistic mood.

---

## 2. Comparative Technical Analysis of Rendering Capabilities

### 2.1 Ambient Occlusion, Contact Shadows & Geometry-Aware Sky Occlusion

#### Mathematical Formulations

1. **Ground-Truth Ambient Occlusion (GTAO) & Multi-Bounce Approximation** (Jiménez, Wu, Pesce & Jarabo, 2016):  
   Instead of hemispherical point-sampling (classic SSAO), GTAO integrates analytically over horizon angles $h_1(\phi), h_2(\phi)$ found via depth-buffer marching along screen-space slice directions $\phi$:
   $$A(\mathbf{x}) = \frac{1}{\pi} \int_0^\pi \int_{h_1(\phi)}^{h_2(\phi)} \cos(\theta - n_\phi)\,|\sin\theta|\,d\theta\,d\phi$$
   Pure single-bounce AO over-darkens bright plaster corners into muddy charcoal. Jiménez et al. restore approximate infinite-bounce diffuse interreflection ($A_\infty \approx \frac{A}{1 - \rho(1-A)}$) via a fitted cubic polynomial using surface diffuse albedo $\rho$:
   $$A_{\text{mb}}(\rho, A) = A\Big(c + A(b + Aa)\Big)$$
   where $a = 2.0404\rho - 0.3324$, $b = -4.7951\rho + 0.6417$, and $c = 2.7552\rho + 0.6903$.

2. **Bent Normals & Specular Occlusion:**  
   GTAO simultaneously estimates the mean unoccluded direction—the **bent normal** $\mathbf{b}$—by integrating the cosine-weighted unoccluded arc. Evaluating diffuse irradiance at $\mathbf{b}$ shifts shadow-corner fill toward open light directions. Equally crucial for interiors is **Specular Occlusion**, preventing glossy moldings and polished floor corners from reflecting bright environment lobes where geometry blocks them. Lagarde and de Rousiers (2014) provide an economical analytical approximation:
   $$\text{SO}(\mathbf{N}\cdot\mathbf{V}, A, \alpha) = \text{saturate}\!\left((\mathbf{N}\cdot\mathbf{V} + A)^{\exp(-16\alpha - 1)} - 1 + A\right)$$
   where $\alpha = \text{roughness}^2$. Jiménez et al. (2016) refine this via **GTSO** (cone-cone intersection between the visibility cone around $\mathbf{b}$ and the GGX specular lobe).

3. **Critical Architectural Integration Rule:**  
   AO must modulate **indirect diffuse and indirect specular lighting only**—never direct sunlight, gallery spotlights, or emissives. In Three.js r187’s `RenderPipeline`, `GTAONode` can be injected directly into material indirect lighting via `builtinAOContext` rather than post-multiplying the final frame. Post-multiplying darkens sunlit window sills and creates dirty gray halos around bright picture frames.

#### Comparison of Occlusion & Contact Shadow Techniques

| Technique | Three.js r187 Availability | Typical GPU Cost (1080p Ref.) | WebGL2 Parity | Primary Architectural Strengths | Known Visual Failure Cases |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`SSAONode`** (Vogel disk + bilateral blur) | Native TSL addon | Low (~0.4–0.9 ms) | Full via TSL | No temporal lag; crisp edges with depth-aware blur; works cleanly during edits | Less radiometrically accurate than GTAO; under-occludes concave wall/ceiling corners |
| **`GTAONode`** (Horizon integral) | Native TSL addon | Moderate (~0.6–1.5 ms discrete; ~2.4 ms iGPU based on XeGTAO ref.; +25% with bent normals) | Full via TSL | Matches ray-traced ground-truth AO; supports multi-bounce & bent normals | Thin foreground objects cause dark halos on distant walls (requires thickness/falloff tuning); noisy without `DenoiseNode` or `TRAANode` |
| **`SSSNode`** (Screen-Space Contact Shadows) | Native TSL addon | Very low (~0.2–0.5 ms) | Full via TSL | Eliminates shadow-map peter-panning at plinths, frames, mullions, chair legs | Fails beyond ~10–20 cm or when caster leaves screen; currently keyed to directional light in stock node (extendable to primary gallery spot) |
| **Compiler Sky Occlusion + Window Portals** | Custom Biskiq synthesis | Negligible (per-room) | Full | Eliminates interior sky leaks 100%; physically modulates interior sky falloff from `Openings` | Needs fallback visibility for interior partitions blocking a window portal |
| **Baked Geometry AO / Bent Normal** | Custom / `LightMapper` | 0 ms runtime (texture fetch) | Full (prepared data) | Zero view-dependent halos; stable under all angles; works on mobile | Requires UV2 charts (`xatlas-web`); only covers static architectural shell (must compose with screen-space AO for movable props) |

**Assessment:** Combining **multi-bounce `GTAONode` (indirect-only via `builtinAOContext`) + Lagarde Specular Occlusion + short-range `SSSNode` contact shadows + compiler-derived room sky isolation** yields dramatic grounding improvements with zero baking latency.

---

### 2.2 Soft Shadows, Area Lighting & Realistic Fixture Illumination

#### Area Lighting via Linearly Transformed Cosines (LTC)
Heitz, Dupuy, Hill, and Neubelt (2016) introduced **Linearly Transformed Cosines (LTC)**, enabling analytic integration of GGX specular and diffuse BRDFs over arbitrary convex polygonal lights in constant time. A clamped cosine distribution $D_o(\omega_o) = \frac{1}{\pi}\max(0, \cos\theta_o)$ transformed by a $3\times 3$ matrix $M(\alpha, \theta_v)$ stored in compact $64\times 64$ lookup tables produces:
$$D(\omega) = D_o\!\left(\frac{M^{-1}\omega}{\|M^{-1}\omega\|}\right)\frac{\|M^{-1}\omega\|^{-3}}{|\det M|}$$
Integrating over polygonal light $P$ maps to integrating $D_o$ over the horizon-clipped transformed polygon $P_o = M^{-1}P$ via closed-form edge summation (Baum et al., 1989):
$$E(P_o) = \frac{1}{2\pi} \sum_{i=1}^{N} \arccos(\mathbf{v}_i \cdot \mathbf{v}_{i+1}) \frac{(\mathbf{v}_i \times \mathbf{v}_{i+1}) \cdot \mathbf{n}}{\|\mathbf{v}_i \times \mathbf{v}_{i+1}\|}$$

Three.js r187 supports LTC natively via `RectAreaLight` (`RectAreaLightTexturesLib` on WebGPU and `RectAreaLightUniformsLib` on WebGL2). **Critical Limitation:** Three.js `RectAreaLight` has **no shadow support**. In multi-room architecture, unshadowed area lights bleed directly through interior walls and underneath pedestals.

* **Economical Mitigation (Compiler Room-Scoping):** Biskiq’s compiler knows which `Room` owns each window `Opening` or cove fixture. Restricting LTC evaluation per room (or per room cluster via `ClusteredLighting`) immediately prevents cross-wall light leakage.
* **Long-Term Ceiling (Analytic LTC + Stochastic Visibility Ratio):** Heitz, Hill, and McGuire (2018) proved that exact shadowed area lighting decomposes cleanly into a **ratio estimator**:
  $$L_o(\mathbf{x}, \omega_o) = \underbrace{I_{\text{LTC}}(\mathbf{x}, \omega_o)}_{\text{analytic, noise-free}} \cdot \underbrace{\frac{\int_{\Omega_L} V(\mathbf{x}, \omega_i) L_i f_r \cos\theta_i\,d\omega_i}{\int_{\Omega_L} L_i f_r \cos\theta_i\,d\omega_i}}_{\hat{R}(\mathbf{x}) \text{ (raytraced visibility ratio)}}$$
  Because stochastic noise is quarantined solely inside $\hat{R}$, aggressive spatial/temporal denoising blurs only shadow penumbrae while preserving razor-sharp textures, normal maps, and specular highlights. On WebGPU, $\hat{R}$ can trace 1–2 rays/pixel against a `three-mesh-bvh` scene BVH in a compute pass (feasible for high-tier desktop WebGPU or idle refinement).

#### Photometric IES Profiles & Fixture-Emitter Coupling
Real architectural luminaires (ERCO gallery track spots, wall washers, shaded sconces, recessed downlights) owe their visual signature to optical reflectors and baffles encoded in **IESNA LM-63 photometric profiles** (Lagarde & de Rousiers, 2014).
* **Three.js r187 Advantage:** Three.js ships native `IESLoader` and `IESSpotLight` (`IESSpotLightNode`), updated in r187 (#34626) to support both symmetric 1D and asymmetric 2D IES profiles. **Caveat:** `IESSpotLight` requires `WebGPURenderer` (running via TSL on both WebGPU and its automatic WebGL2 fallback, but incompatible with legacy `WebGLRenderer`).
* **Biskiq Fixture-to-Emitter Integration:** Because Biskiq explicitly binds fixtures to emitters, the engine can automatically: (1) assign curated CC0/procedural IES distributions by fixture category (framing spot, wall washer, sconce, pendant), (2) synchronize physical luminous flux ($\text{lm}$) to the diffuser’s emissive radiance so lamps look visibly lit without manual balancing, and (3) exclude the fixture housing/bulb mesh from self-shadowing its own emitter while retaining outer housing shadows.
* **Scaling to Real Galleries:** Galleries frequently require 15–60 spotlights. Three.js r187’s `ClusteredLighting` addon—upgraded in r187 (#34978) with spot light support and WebGL2 fallback—culls lights into 3D frustum clusters, avoiding shader recompilation and $O(N_{\text{lights}})$ per-pixel shading loops.

#### Soft Shadows in Three.js r187
A critical baseline update: **Three.js r186 removed `PCFSoftShadowMap`** (legacy calls silently fall back to `PCFShadowMap`). Evaluating remaining and custom options:

| Shadow Method | Contact Hardening? | Architectural Failure Modes | Cost / Suitability |
| :--- | :--- | :--- | :--- |
| **`PCFShadowMap` + `shadow.radius`** (r187 default) | No (constant screen/texel blur) | Uniformly soft at contact (floaty) or too hard across wide rooms; bias-sensitive | Fast; acceptable only when paired with `SSSNode` contact shadows and tight room frusta |
| **`VSMShadowMap`** (Variance Shadow Map) | No (fixed separable blur) | **Severe light bleeding** behind overlapping pillars/frames; forces *all* shadow receivers to cast shadows | **Not recommended** as default for dense architectural interiors |
| **Custom TSL PCSS** (Fernando, 2005) | Yes: $w_{\text{pen}} = \frac{d_r - d_b}{d_b} w_{\text{light}}$ | Blocker-search aliasing on low-res maps; higher fragment tap count (16–32 Vogel-disk taps + interleaved gradient noise) | **High-value Tier 2 upgrade** for primary sunlight and hero gallery fixtures; works on both WebGPU & WebGL2 via TSL |
| **CSM (`CSMShadowNode`)** | Depends on filter | Cascade seam transitions unless blended | Essential for sunlit multi-room buildings or exterior-to-interior observatories |
| **Retained Jittered Soft Shadow Accumulation** (Biskiq-specific) | **Exact physical penumbra** | Only valid for static lights/geometry between edits; requires cache invalidation on move | **Exceptional exploit of Biskiq’s stable-scene dependency graph:** over 8–16 idle frames, jitter static light position across its physical aperture and accumulate visibility into a cached shadow atlas/buffer for near-zero per-frame cost |

---

### 2.3 Reflections: Local Probes, Parallax Correction, SSR & Planar Hybrids

Three.js r187 rebuilt **`PMREMGenerator` on native cube render targets** and removed `CubeUVReflectionMapping`, delivering sharper GGX pre-filtered mip chains and cleaner seam filtering across both WebGPU and WebGL2. However, **native multi-probe reflection volumes are not yet built into Three.js r187** (tracked as open suggestion #34846 on the r187 milestone), making Biskiq’s architectural integration a major differentiator.

#### Room-Local Box-Projected Cubemaps (BPCEM)
Lagarde and Zanuttini (2012) solved the "infinite cubemap sliding" defect indoors by intersecting the reflection ray $\mathbf{p} + t\mathbf{r}$ against the room’s proxy volume $[\mathbf{b}_{\min}, \mathbf{b}_{\max}]$ (transformed into the room’s oriented bounding box frame for non-axis-aligned walls):
$$\mathbf{t}_1 = (\mathbf{b}_{\max} - \mathbf{p}) \oslash \mathbf{r}, \quad \mathbf{t}_2 = (\mathbf{b}_{\min} - \mathbf{p}) \oslash \mathbf{r}, \quad t = \min_{\text{xyz}}\!\big(\max(\mathbf{t}_1, \mathbf{t}_2)\big)$$
$$\mathbf{r}_{\text{corr}} = (\mathbf{p} + t\mathbf{r}) - \mathbf{c}_{\text{probe}}$$
Three.js r187 exposes `getParallaxCorrectNormal(normal, cubeSize, cubePos)` directly in TSL (hardened in r187 #35049 against axis-aligned division singularities).

* **Biskiq Compiler Synthesis:** Every `Room` already defines exact floor/ceiling slabs and wall bounds. Biskiq can automatically capture one HDR cubemap per room (e.g., $128^2$ or $256^2$ per face, converted via cube PMREM), re-capturing only dirty rooms asynchronously after edits. At doorway `Openings`, smoothly blend the two adjacent room probes over a short transition band (~1–2 m) weighted by signed distance to the doorway plane.
* **Failure Case — Curved & Irregular Rooms:** A rectangular BPCEM proxy distorts reflections noticeably inside circular rotundas or curved exhibitions (Biskiq Demo 4) and L-shaped galleries. **Mitigations:** (1) support a **cylindrical/spherical proxy** (`r_corr` via ray-cylinder + floor/ceiling slab intersection) automatically selected by the compiler when a room’s boundary eccentricity/polygon fit indicates curvature, and (2) decompose L-shaped or multi-bay spaces into convex sub-probes blended by room-partition masks.

#### Screen-Space Reflections (`SSRNode`) & Planar Mirrors
* **Three.js r187 `SSRNode` + `RecurrentDenoiseNode`:** Improved in r187 (`webgpu_postprocessing_ssr_denoise`) with temporal multi-bounce history feedback (`setHistory(history, velocity)`).
  * *Strengths:* Ground-truth contact reflections on polished herringbone floors, brass pedestals, display cases, and ceramic glazes—accurately reflecting movable imported objects and curved walls where BPCEM proxies warp.
  * *Failure Cases:* Missing off-screen reflections (especially ceilings/chandeliers when looking downward at a floor), thickness artifacts behind thin furniture legs, inability to reflect or appear correctly on transparent/glass layers, and high bandwidth cost on mobile/WebGL2 GPUs.
* **The Proven Hybrid Stack:** Run roughness-gated `SSRNode` (skipping rays for $\text{roughness} > 0.55$, where PMREM cubemaps are already visually equivalent), fade smoothly near screen borders and camera-facing rays, and **composite seamlessly over the Room-Local Parallax-Corrected PMREM Probe**, multiplying indirect specular by **Lagarde/GTSO Specular Occlusion**.
* **Planar Reflections (`Reflector`):** Reserve strictly for explicit flat mirror surfaces (or optionally a single hero gallery floor on high-tier hardware). A planar pass re-renders the visible room from a mirrored camera; keeping it opt-in by material tag avoids $O(N_{\text{mirrors}})$ scene traversal explosions.

---

### 2.4 Architectural Glass, Specular Transmission, Rough Glass & Diffuse Translucency

Treating all transparent architectural materials with one shader is a major source of both visual artifacts and frame-time regressions. Biskiq should distinguish **four optical families**:

| Material Class | Real Architectural Examples | Recommended Optical Model | Three.js r187 Implementation | Key Trade-offs & Failure Cases |
| :--- | :--- | :--- | :--- | :--- |
| **1. Thin-Walled Architectural Glass** | Windows, museum vitrines, framed artwork glazing, glass balustrades | Two-interface thin slab Fresnel ($R_{\text{slab}} = \frac{2F}{1+F}$, $T_{\text{slab}} = \frac{1-F}{1+F} \cdot \text{tint}$); premultiplied alpha preserves full unattenuated specular reflection over transmitted background | **Custom TSL `ThinGlass` mode** on `MeshPhysicalNodeMaterial` (no opaque copy pass!) | **Avoids `transmission` single-pass bug:** vitrine in front of window renders cleanly! Zero refractive distortion on flat panes. Supports anti-reflective museum glass ($F_0 \approx 0.005\text{–}0.015$). Cannot refract thick curved solids. |
| **2. Thick Refractive Glass** | Crystal decanters, solid glass sculptures, prisms, glass blocks | Volumetric Beer-Lambert absorption $T(d) = e^{-\sigma_a d}$, screen-space refractive offset via `ior` & `thickness`, optional spectral `dispersion` | Native `MeshPhysicalNodeMaterial` (`transmission`, `thickness`, `attenuationColor`, `attenuationDistance`, `dispersion`) | Triggers a full extra opaque render pass (mitigate via `transmissionResolutionScale = 0.5–0.75`). **Severe failure case:** other transmissive/transparent objects behind thick glass disappear in single-pass rasterization. |
| **3. Frosted / Rough / Ribbed Glass** | Etched transom panes, privacy dividers, alabaster panels | Roughness-driven mipmapped background blur + directional normal perturbation + Fresnel reflection | Native `transmission` (isolated panels) OR custom blurred scene-copy pass for room dividers | Depth-bleed halos when sharp foreground objects sit in front of blurred background unless depth-rejected during mip generation. |
| **4. Diffuse Transmission / Thin Translucency** | Linen curtains, silk lampshades, parchment, backlit leaves, wax candles | **`KHR_materials_diffuse_transmission`** (glTF 2.0 RC 2025): blends diffuse BRDF with diffuse BTDF illuminated from the *back* hemisphere ($-\mathbf{N}$) | **Not yet native in Three.js r187 `MeshPhysicalMaterial`** (r187 has experimental `MeshSSSNodeMaterial`). Implement directly in **TSL (~25 lines)**: evaluate flipped-normal direct lights (with shadow bias offset) + flipped-normal room probe irradiance. | Essential for Romantic Artisan interiors! Without it, sunlit curtains and silk lampshades look like opaque cardboard or plastic. Must remain energy-conserving: diffuse reflection + diffuse transmission $\le 1$. |

---

### 2.5 Layered & Artisan Optical Material Families

Three.js r187’s `MeshPhysicalNodeMaterial` provides a remarkably complete, opt-in glTF/OpenPBR-aligned material stack where inactive lobes incur zero shader overhead:

1. **EON Rough Diffuse BRDF (`diffuseRoughness`, NEW in Three.js r187!)**  
   Portsmouth, Kutz, and Hill (JCGT 2025) introduced the **Energy-Preserving Oren–Nayar (EON)** model, shipped in Three.js r187 across both WebGPU and WebGL2. Unlike classical qualitative Oren–Nayar (which loses energy at high roughness), EON adds closed-form multiple-scattering compensation:
   $$f_{\text{EON}}(\omega_i, \omega_o) = f_{\text{ss}}(\omega_i, \omega_o) + \frac{\rho^2}{\pi} \frac{\langle \hat{E}_F \rangle}{1 - \rho(1 - \langle \hat{E}_F \rangle)} \frac{\big(1 - \hat{E}_F(\omega_i)\big)\big(1 - \hat{E}_F(\omega_o)\big)}{1 - \langle \hat{E}_F \rangle}$$
   **Impact for Biskiq:** Lime plaster, sandstone, frescoed walls, raw terracotta, linen canvas, and matte wood lose the "CG Lambertian plastic sheen" and acquire authentic chalky flattening and gentle retro-reflection at negligible GPU cost.

2. **Clearcoat (`clearcoat`, `clearcoatRoughness`, `clearcoatNormalMap`):**  
   Adds an independent dielectric GGX lobe ($F_0 \approx 0.04$, $\text{IOR}=1.5$) above the base material with physically consistent base-layer Fresnel attenuation. Vital for **French-polished mahogany and ebony (e.g., Chopin’s Pleyel piano)**, **varnished oil paintings** (allowing fine impasto brush normal maps on the varnish distinct from canvas weave), **glazed museum ceramics**, and **waxed parquet**.

3. **Fabric Sheen & Velvet (`sheen`, `sheenRoughness`, `sheenColor`):**  
   Three.js implements the **Charlie sheen BRDF** (Estevez & Kulla, 2017): $D_{\text{Charlie}}(\mathbf{h}) = \frac{(2 + 1/\alpha)\sin(\theta_h)^{1/\alpha}}{2\pi}$, producing grazing-angle micro-fiber glow for velvet gallery ropes, period upholstery, tapestries, and drapes.  
   *Comparative Upgrade Path:* Zeltner, Burley, and Chiang (SIGGRAPH 2022) introduced **LTC Multiple-Scattering Volumetric Sheen** (adopted by OpenPBR and Blender 4.x), which captures backward scattering and thin **dust layers** on antique furniture far more convincingly than Charlie sheen using a compact precomputed LUT. Worth evaluating as a TSL lighting-model refinement for hero historical props.

4. **Anisotropy, Iridescence & Multi-Scattering Metals:**  
   * `anisotropy` / `anisotropyRotation` (`KHR_materials_anisotropy`) reproduces directional brushed brass plaques, spun bronze chandeliers, and silk weave highlights.
   * `iridescence` (`iridescenceIOR`, `iridescenceThicknessMinimum/Maximum`—note r187 deprecated `iridescenceThicknessRange`) models Belcour & Barla (2017) thin-film interference for mother-of-pearl inlay, antique tarnished copper, and lustreware.
   * Verify that Three.js r187’s multi-scattering GGX energy compensation (Kulla & Conty, 2017) operates identically on both WebGPU and WebGL2 backends so rough antique bronze and gilt do not darken unnaturally at $\text{roughness} \in [0.4, 0.8]$.

---

### 2.6 HDR Lighting, Tone Mapping, Exposure & Colour Grading

Tone mapping choice in an architectural *and museum* engine involves a genuine domain tension between **cinematic atmosphere** and **curatorial pigment accuracy**:

| Operator (Three.js r187) | Highlight Roll-Off | Hue & Pigment Fidelity | Atmospheric Contrast | Best Biskiq Use Case | Primary Failure Case |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`NoToneMapping`** (Baseline) | Hard clip at $1.0$ | Broken in HDR (channel skew) | Flat / harsh | Never for lit PBR | Destroys sunlit windows, lamps, and specular glints |
| **`ACESFilmicToneMapping`** | Strong S-curve | **Poor:** shifts reds $\to$ orange, blues $\to$ purple; desaturates midtones | Punchy, high contrast | Dramatic exterior/VFX | **Fails Artwork Galleries:** visibly alters oil painting hues and brand/swatch colors |
| **`AgXToneMapping`** (Blender 4.0+ default) | Smooth natural desaturation to white (inset/outset matrix) | Good overall; mild warm/filmic shift at high exposure | Rich, painterly, cohesive shadows | **Recommended default for Romantic Artisan interiors / Chopin Museum** | Slight contrast/hue compression on sRGB-calibrated product swatches or strict curatorial color inspection |
| **`NeutralToneMapping`** (Khronos PBR Neutral, Lalish 2024) | 1:1 identity below $\sim 0.76$; zero-hue-shift highlight compression above | **Exact** sRGB pigment preservation under neutral light (13 lines of shader math) | Clean, faithful, lower drama | **Recommended default for Artwork Galleries, Material Cabinets & color-critical exhibitions** | Glossy specular contrast can feel slightly flatter than AgX under dramatic chiaroscuro |

* **Exposure Automation Without Fighting Artistic Intent:** Moving between a sunlit conservatory (EV 11–13) and a dim Chopin salon (EV 4–6) requires **clamped histogram auto-exposure** (implemented in WebGPU compute via luminance histogram reduction, or mipmap log-average luminance on WebGL2). Crucially, auto-exposure must clamp within an **atmospheric EV window** (e.g., $\pm 2.5\text{ EV}$ around the room’s target luminance) with smooth eye adaptation ($\tau \approx 1.2\text{ s}$) so dark, intimate rooms remain genuinely moody rather than automatically lifted to washed-out middle gray.
* **Energy-Conserving HDR Bloom & Subtle Grading:** Use `BloomNode` configured strictly above threshold $> 1.0\text{–}1.2$ with wide multi-mip Kawase/dual filtering (Jiménez, 2014) so *only* physical over-bright light sources, window rims, and bright metallic glints bloom softly. Pair with optional curated 3D LUTs (`Lut3DNode`) operating as lightweight look presets rather than intrusive sliders.

---

### 2.7 Texture Filtering, Compression, Antialiasing & Shading Stability

1. **Geometric Specular Antialiasing (Mandatory Tier-1 Invariant):**  
   Standard MSAA does not filter specular BRDF lobes inside a triangle, causing sparkling HDR fireflies on curved moldings, gilded picture frames, and metallic trim. Three.js does *not* include geometric specular AA in stock materials. Adopting **Tokuyoshi & Kaplanyan (2019 I3D / 2021 JCGT)** (used in Google Filament and Unity HDRP) requires ~5 lines of TSL:
   $$\sigma^2 = \kappa \cdot \left(\left\|\frac{\partial \mathbf{n}}{\partial x}\right\|^2 + \left\|\frac{\partial \mathbf{n}}{\partial y}\right\|^2\right), \quad \alpha_{\text{eff}}^2 = \text{clamp}\!\left(\alpha^2 + \min(2\sigma^2, \tau^2),\; 0,\; 1\right)$$
   with $\kappa \approx 0.15\text{–}0.25$ and $\tau \approx 0.10\text{–}0.15$. Because this widens GGX roughness strictly where sub-pixel normal curvature exceeds pixel footprint, flat surfaces stay untouched while curved gilt frames stop flickering before Bloom and TAA even run.

2. **Normal-Map Mip Filtering (Toksvig Baking) & Anisotropic Filtering:**  
   Linear box-filter mipmapping of normal maps shortens averaged normals and causes surfaces to appear unnaturally glossy and sparkly at distance. At texture ingest/preparation time, compute **Toksvig (2005)** variance into the roughness mipmaps ($\alpha_{\text{mip}}^2 = \alpha^2 + \frac{1 - \|\bar{\mathbf{n}}\|}{\|\bar{\mathbf{n}}\|}$). Set `texture.anisotropy = Math.min(8, maxAnisotropy)` across all architectural tiling surfaces; without anisotropic filtering, herringbone floors and wainscot walls viewed along hallways blur into grey gradients within 3 meters.

3. **GPU Texture Compression (KTX2 + Basis Universal):**  
   Basis Universal (Apache-2.0) via `KTX2Loader` (improved in r187 to parse embedded KTX2 without Blob overhead) reduces VRAM footprint by 4–6×, critical for browser tab stability on Safari/iOS and integrated GPUs:
   * **UASTC** (~8 bpp $\to$ BC7/ASTC): mandatory for **normal maps, roughness/metallic maps, and framed museum artwork** (prevents block artifacts on fine brushstrokes).
   * **ETC1S** (~4 bpp $\to$ BC1/ETC2): suitable for broad tiling architectural plaster, stone, and distant materials.

4. **Antialiasing Strategy Across Backends:**
   * **`TRAANode` / `TAAUNode`** (r187): Best geometric/sub-pixel stability and essential when using temporal `GTAONode` or `SSRNode`. **Museum Risk:** smears fine framed artwork text and brushwork during lateral pans, and ghosts during editor object drags. Mitigate via YCoCg variance clipping, luminance-weighted Karis resolve (`karisTemporalBlend` in TSL), mild post-sharpening (`SharpenNode`), and **mandatory history reset during active editor transforms**.
   * **`SMAANode`** (Jiménez et al., 2012): Zero ghosting, preserves crisp painting detail, ideal for WebGL2 fallback and low-power mobile devices.
   * **Hardware MSAA (4×):** Strong crispness for pure forward rendering without deferred MRT post-passes, but requires tone-mapped HDR resolve awareness and adds significant bandwidth when combined with `RenderPipeline` MRTs.

---

### 2.8 Stylized "Romantic Artisan" Rendering (*Dishonored 2* Lessons) Without Sacrificing PBR Richness

Examining Arkane Lyon’s art and rendering approach in *Dishonored 2* (Art Director Sébastien Mitton and the Void Engine environment team) reveals a vital principle: **painterly richness and PBR lighting are allies, not opposites**. *Dishonored 2* did not rely on toon outlines or stepped cel-shading; instead, it retained physically-based lighting, specular gradients, subsurface scattering, and atmospheric volumetrics while enforcing disciplined painterly authoring:

1. **Frequency-Disciplined Painterly Surfaces + High Roughness Contrast:**  
   Replace noisy high-frequency photo-scan grit with broad, intentional brushwork in albedo and normal maps, while letting **material contrast** carry the realism—chalky EON lime plaster beside waxed walnut (`clearcoat`), brushed antique brass (`anisotropy`), and velvet drapes (`sheen`).
2. **Expressive Value Hierarchy Over Uniform Bounce:**  
   Allow architectural light pools (tall sunlit windows, warm 2400K–2700K IES sconces) to stand out against cool, atmospheric shadow troughs. Resist the urge to push ambient fill or GI intensity so high that every corner reads equally bright.
3. **Atmospheric Depth & Architectural Light Shafts:**  
   Subtle interior aerial perspective (`exponentialHeightFogFactor` in TSL) and delicate sunlit dust shafts from exterior `Openings` (`GodraysNode` or lightweight analytical raymarched sunbeam cones placed automatically at sunlit windows) separate layered columns, arches, and display pedestals by depth without touching material color fidelity.
4. **Curvature-Modulated Edge Patina (Non-Destructive Material Detail):**  
   Subtle ambient-occlusion/curvature tinting or roughness modulation along cornices, moldings, and timber edges gives architectural silhouettes tactile artisan wear while keeping neutral PBR shading intact for visitor-imported fine art.
5. **Strict Separation of Room Look vs. Artwork Integrity:**  
   Never apply global painterly screen-space filters (e.g., Kuwahara or canvas overlays) across the viewport—they ruin legibility of framed oil paintings, historical manuscripts, and educational exhibition plaques.

---

## 3. Marginal Value of Diffuse GI vs. Economical Non-GI & Retained Combinations

The table below evaluates candidate lighting architectures along the full spectrum from Biskiq’s current baseline to the browser rendering ceiling, factoring in **Three.js r187 native capabilities**, **WebGL2 parity**, and **edit-loop responsiveness**.

| Tier / Architecture | Core Mechanisms | Perceptual Delta Over Baseline | Interactive Edit Responsiveness | Desktop WebGPU Cost | WebGL2 Fallback Support | Architectural Failure Cases |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Baseline (Current Biskiq)** | Analytical sky/Studio IBL, PCF shadows, basic PBR, no tone mapping | 0% (ref) | Instant | Very low | Native | Severe sky leak indoors, blown highlights, floating objects, flat plastic surfaces |
| **Tier A: Zero-GI Perceptual Composite** | AgX/Neutral + Specular AA + EON/Clearcoat/Sheen/ThinGlass/DiffTrans + Multi-bounce `GTAONode` + Specular Occlusion + `SSSNode` + IES + Room-Scoped Window LTC Portals + Room BPCEM Probes | **+70–80%** of path-traced look | **Instant** (probe re-capture <30 ms/room on settle) | Low–Mod (~2.5–4.5 ms) | **Full** via `WebGPURenderer` TSL fallback | Missing subtle secondary sun-patch floor-to-ceiling color bleed in deeply indirect rooms |
| **Tier B: Retained Room Irradiance (`LightProbeGrid`)** | Tier A + Compiler-bounded **3D L2 SH `LightProbeGrid`** per Room (r187 GPU-resident multi-bounce cubemap baker, zero CPU readback) | **+85–90%** | **Fast async** (~150–400 ms GPU bake per dirty room via r187 `ArrayCamera` batching) | **+0.2–0.4 ms** runtime (single 3D texture fetch) | **Full** via r187 `LightProbeGridWebGL` or loaded prepared SH atlas | Coarse spatial resolution (~0.5–1.5 m) cannot capture sharp bounce crevices (solved by GTAO); requires careful room-boundary inset to avoid wall leaking |
| **Tier C: Hybrid Baked Lightmaps + Probes** | Tier B + Static architectural shell lightmaps via r187 **`LightMapper`** or background **WebGPU BVH path-traced lightmap baker** (`three-mesh-bvh` + `xatlas-web` + `oidn-webgpu`) + `SSRNode` | **+92–96%** | Progressive (seconds in background worker after edit settle; Tier A/B live during drag) | **+0.1–0.3 ms** (lightmap fetch) + ~1–2 ms SSR | **Full consumption** of prepared lightmaps (baked on WebGPU/cloud, displayed identically on WebGL2) | Requires clean UV2 unwrapping (`xatlas-web`); only bakes static shell (dynamic props use `LightProbeGrid`); lightmap VRAM scales with building size |
| **Tier D1: Real-Time `SSGINode`** (r187) | Screen-space raymarched indirect bounce | Unstable (+40% stills, worse in motion) | Instant | Mod–High (~2–4 ms) | TSL fallback (heavy) | **Severe indoor defect:** bounce vanishes whenever sunlit floor/window leaves viewport; known r187 `builtinGIContext` WebGPU validation bug |
| **Tier D2: Real-Time `VXGINode`** (r187) | Voxel cone tracing | Moderate (+75%) | Near-instant | High (~3–6 ms + high VRAM) | Poor / impractical | **Severe architectural defect:** voxel discretization leaks bright exterior light through thin interior walls |
| **Tier D3: Real-Time WebGPU DDGI** (Majercik et al., 2019; e.g. `@pmndrs/gi` prototype) | Compute BVH raytraced irradiance + Chebyshev visibility moments | High (+88–92%) | Real-time with ~0.5–1 s temporal hysteresis | High (~2–5 ms discrete; heavy on mobile/iGPU) | **None** (WebGPU compute only; can export static bake to `LightProbeGrid`) | Probe grid placement still requires room care; temporal lag on rapid light flips; immature browser ecosystem |
| **Tier D4: 3D Split Radiance Cascades** (Sannikov; Freeman et al., 2026) | Spatial-angular cascaded radiance probes | Very high (research) | Zero temporal lag | High / experimental | **None** | Active research frontier (3D sparse hashmaps only published July 2026); ringing & light-leak fixes still evolving |
| **Tier E: Progressive WebGPU Path Tracing** (`three-gpu-pathtracer` + `oidn-webgpu`) | Unbiased Monte Carlo BVH path tracing + AI denoising | **100% (Ground Truth)** | Progressive (seconds per converged frame; Nov 2026 test: 256 spp @ 640×480 in ~3.4 s on RTX 5070 Ti with `asyncCompile`) | Non-real-time for walkthroughs (ideal for idle refinement / still export) | WebGL2 fallback exists in library but ~10–20× slower | Unsuitable for 60 FPS navigation; WebGPU path currently marked unstable by maintainer; sync compile stalls >1.6 s unless `asyncCompile` is enabled |

### Key Strategic Takeaway on GI
Notice the **non-linear payoff curve**:
* Jumping from **Baseline $\to$ Tier A (Zero GI)** delivers the single largest visual transformation in the entire stack with instant interactivity and universal WebGL2 compatibility.
* Jumping from **Tier A $\to$ Tier B (Compiler-Bounded Room `LightProbeGrid`)** is remarkably cheap in Three.js r187—GPU-resident baking takes fractions of a second per room with `ArrayCamera` batching, runtime sampling is a single 3D texture lookup, and Three.js ships a dedicated `LightProbeGridWebGL` counterpart.
* By contrast, jumping straight to real-time `SSGI`, `VXGI`, or dynamic raytraced GI incurs massive complexity and failure modes for marginal perceptual gain over Tier B + Tier C.

---

## 4. Proposed Hierarchy of Improvements (Cost vs. Perceptual ROI)

Ranked strictly by **perceptual improvement per unit of computational and implementation cost**:

### Phase 1: Foundational Invariants (Lowest Cost, Transformative Baseline Lift)
1. **HDR Tone Mapping & Calibration:** Switch from `NoToneMapping` to **`AgXToneMapping`** (Romantic Artisan / architectural default) and **`NeutralToneMapping`** (Artwork Gallery / color-critical mode). Verify linear-sRGB workflow and physical light attenuation (`decay = 2`). Add thresholded HDR `BloomNode` ($>1.1$).
2. **Shading Stability & Texture Quality:** Inject 5-line **Tokuyoshi–Kaplanyan Geometric Specular AA** into TSL `roughnessNode`; enable **8× Anisotropic Filtering** globally; adopt **KTX2/Basis Universal** (UASTC for normals/roughness/artwork, ETC1S for tiling stone/plaster) with **Toksvig normal-to-roughness mip baking** at asset ingest.
3. **Optical Material Expansion:** Enable Three.js r187 `MeshPhysicalNodeMaterial` lobes (**EON `diffuseRoughness`**, `clearcoat`, `sheen`, `anisotropy`, `iridescence`); author two compact dual-backend TSL extensions: **Thin-Walled Architectural Glass** and **`KHR_materials_diffuse_transmission`** (thin translucency for curtains/lampshades/parchment).
4. **Sky-Leak Isolation & Window Portals:** Use Biskiq’s room topology to suppress unoccluded exterior sky IBL inside enclosed rooms, replacing it with **compiler-generated, room-scoped `RectAreaLight` sky portals** at exterior `Openings` (tinted from the sky dome along the opening normal).

### Phase 2: Grounding, Room Reflections & Architectural Fixtures (High ROI, Moderate Cost)
5. **Indirect Occlusion & Contact Glue:** Integrate multi-bounce **`GTAONode`** via `builtinAOContext` (indirect-only!) + **Lagarde Specular Occlusion** + short-range **`SSSNode`** contact shadows.
6. **Automatic Room-Local Reflection Probes:** Compiler-placed HDR cubemaps per `Room` $\to$ r187 cube `PMREMGenerator` $\to$ **`getParallaxCorrectNormal`** (OBB + cylindrical/curved-room proxy) with doorway-plane blending.
7. **Photometric Fixtures & Soft Shadows:** Couple Biskiq fixtures to **`IESLoader` + `IESSpotLight`**, synchronized emissive bulbs, self-shadow exclusion, and **`ClusteredLighting`**. Tighten directional shadow frusta to visible rooms; add **custom TSL PCSS** (or dependency-driven **jittered soft-shadow accumulation** for static fixtures).
8. **Atmospheric Craft:** Add room-aware subtle height fog (`exponentialHeightFogFactor`), sunlit window light shafts (`GodraysNode` or analytical volume cones), and curated non-destructive 3D look LUTs (`Lut3DNode`).

### Phase 3: Retained Room GI & Contact Specular Polish
9. **Compiler-Bounded Room `LightProbeGrid`:** Automatically fit one L2 SH `LightProbeGrid` (WebGPU) / `LightProbeGridWebGL` (WebGL2) per Room (half-cell inset inside walls), baked asynchronously on GPU after structural/lighting edits settle.
10. **Hybrid Denoised `SSRNode` + Robust `TRAANode`:** Enable roughness-gated `SSRNode` with `RecurrentDenoiseNode` falling back to Room BPCEM probes; pair with variance-clipped `TRAANode` (auto-reset on edit; `SMAANode` on lower tiers).
11. **Clamped Auto-Exposure:** Smooth histogram/log-luminance eye adaptation bounded to an atmospheric EV range for sunlit-to-dim room transitions.

### Phase 4: Long-Term Rendering Ceiling (WebGPU Compute & Prepared Data)
12. **Progressive Background WebGPU Lightmap & Bent-Normal Baker:** Async worker UV2 packing (`xatlas-web`) for static architectural shells + WebGPU compute BVH path-traced irradiance / `LightMapper` + `oidn-webgpu` denoising, saved as compact prepared maps consumable at 60 FPS on both WebGPU and WebGL2 visitors.
13. **Ratio-Estimator Raytraced Area Shadows:** Heitz et al. (2018) decoupled visibility tracing over `three-mesh-bvh` for true soft shadows from windows and linear fixtures.
14. **Idle Progressive Path-Traced Refinement / Still Export:** Optional `WebGPUPathTracer` (`three-gpu-pathtracer`) + `oidn-webgpu` mode when camera rests or when curators export publication stills.

---

## 5. Intelligent Defaults: Exploiting Biskiq’s Architectural Compiler

To preserve Biskiq’s priority of **intuitive creation without specialist rendering configuration**, rendering intelligence should derive automatically from architectural semantics—while obeying a strict **Non-Interference Contract** (never silently mutating creator-authored colors, textures, or deliberate lighting moods).

### 5.1 Compiler-Driven Lighting & Probe Automation

| Architectural Signal Known to Compiler | Automated Engine Decision (Zero Creator Config) | Override / Escape Hatch |
| :--- | :--- | :--- |
| **`Room` enclosed shell (Walls, Floor, Ceiling)** | Suppress global sky IBL; instantiate 1 OBB (or cylindrical if curved) Reflection Probe + 1 half-cell-inset `LightProbeGrid`; compute tight shadow bounds | Optional creator "Room Mood" preset (e.g., *Daylit*, *Intimate Salon*, *Neutral Gallery*) |
| **Exterior `Opening` (Window / Skylight)** | Spawn room-scoped LTC sky-portal emitter matching opening geometry and exterior sky luminance; optionally spawn subtle sunbeam volume when sun ray penetrates opening | Toggleable sunlight/weather time-of-day |
| **Interior `Opening` (Doorway / Archway)** | Create portal transition zone blending adjacent room reflection probes and probe grids cleanly across the threshold | Automatic; no UI required |
| **Glazing mesh inside an `Opening` or Vitrine** | Route to **Thin-Walled Architectural Glass** shader (preserves nested glass + crisp room reflections; zero extra render pass) | Switchable to *Frosted* or *Solid Crystal* in material library |
| **Explicit `Fixture` $\leftrightarrow$ `Emitter` link** | Select IES archetype by fixture class; sync diffuser emissive intensity to luminous flux; disable self-shadowing on bulb/diffuser mesh; cache static shadow map | Creator picks intuitive fixture warmth (K) and brightness (lm) |
| **Material Archetype (Plaster, Wood, Velvet, Oil Painting, Metal)** | Enable EON `diffuseRoughness` on matte mineral/canvas classes; `clearcoat` on varnished/lacquered classes; `sheen` on textiles; `diffuseTransmission` on drapes/shades; apply Specular AA + 8× AF universally | Creators pick physical finish labels (*Matte Plaster*, *French Polish*, *Museum Glass*), never shader math parameters |

### 5.2 Hardware Tiering & WebGPU / WebGL2 Degradation Matrix

As of late 2026, WebGPU reaches ~89–90% of global web users (Chrome, Edge, Safari 26 across macOS/iOS/visionOS, Firefox 141+ Windows / 145+ macOS), leaving ~10% of visitors (Linux desktops, Windows on ARM, older Android GPUs, Firefox Linux/Android) dependent on WebGL2. Feature detection must verify both `navigator.gpu` and a non-null `requestAdapter()` / `requestDevice()`.

| Capability | Tier 3: Desktop Discrete WebGPU | Tier 2: Laptop / Apple Silicon / Mobile WebGPU | Tier 1: WebGL2 Fallback (`WebGPURenderer` WebGLBackend) | Editor Live-Drag Behavior (All Tiers) |
| :--- | :--- | :--- | :--- | :--- |
| **Shaders & Tone Mapping** | Full TSL (`AgX` / `Neutral`, EON, Specular AA, Thin Glass, DiffTrans) | Identical TSL | Identical TSL (compiled to GLSL) | Identical (zero WYSIWYG break) |
| **AO & Contact** | Full-res Multi-bounce `GTAONode` + Bent Normals + `SSSNode` | Half-res `GTAONode` + `SSSNode` | `SSAONode` (depth-aware blur) + `SSSNode` | Active |
| **Reflections** | `SSRNode` + `RecurrentDenoiseNode` $\to$ Room BPCEM Probe | Room BPCEM Probe (optional rough-gated SSR) | Room BPCEM Probe | Active (re-capture 300 ms post-edit) |
| **Diffuse GI** | Room `LightProbeGrid` / Prepared Baked Lightmaps | Room `LightProbeGrid` / Prepared Baked Lightmaps | `LightProbeGridWebGL` / Prepared Baked Lightmaps | Keep previous bake during drag; async re-bake post-settle |
| **Shadows & Fixtures** | `ClusteredLighting` + IES + PCSS / Jittered Static Cache | `ClusteredLighting` + IES + PCF+radius + Static Cache | `ClusteredLighting` + PCF+radius + Static Cache | Dynamic light switches to fast PCF during drag; refines on release |
| **Antialiasing** | `TRAANode` (variance clipped + CAS) | `TRAANode` or `SMAANode` | `SMAANode` | Reset temporal history during transform |

---

## 6. Controlled Experiments, Benchmark Suite & Minimal Demo vs. Ceiling

Because this commission has no repository access, this section specifies **falsifiable, reproducible controlled experimental protocols** designed so that Biskiq’s four introductory demonstrations double as permanent **regression and perceptual engineering benchmarks**.

### 6.1 Offline Ground-Truth Reference & Measurement Harness

* **Ground-Truth Reference Generation:** Build a deterministic scene exporter (glTF 2.0 + camera/light/exposure JSON manifest) targeting **Blender Cycles 4.x+** (using identical `AgX` and `Khronos PBR Neutral` OCIO view transforms, 2048+ spp) and/or **Mitsuba 3**, complemented by in-browser **`WebGPUPathTracer`** reference captures.
* **Quantitative Metrics:**
  1. **$\text{FLIP}$ (Andersson et al., 2020):** Perceptual error map approximating human judgments when alternating between candidate render and Cycles ground truth (report mean and 95th-percentile FLIP).
  2. **HDR-VDP-3 (Mantiuk et al.) / PU21-SSIM (Azimi et al., 2021):** Quantifies visible differences across both deep shadows and HDR window highlights.
  3. **$\Delta E_{00}$ (CIEDE2000) Pigment Error:** Measured over Macbeth ColorChecker swatches and framed artwork regions under neutral daylight and 3000K gallery spots to audit tone-mapper pigment fidelity.
  4. **Temporal Flicker Index:** Frame-to-frame luminance standard deviation over high-curvature metallic/gilded ROIs along a deterministic slow-orbit camera path (evaluating Specular AA and `TRAANode`).
  5. **Hardware Telemetry:** WebGPU `timestamp-query` GPU pass timings (ms), peak VRAM allocation, shader compile stalls, and edit-to-bake convergence latency across three reference devices (desktop discrete GPU, integrated laptop / Apple Silicon, mobile/WebGL2 fallback).

### 6.2 Four Controlled Experiments / Dual-Purpose Benchmark Scenes

#### Experiment 1: Sunlit Observatory (*Dynamic Range, Sky Occlusion, Penumbrae & Window Glass*)
* **Composition:** Vaulted stone-and-timber room with tall mullioned windows, deep masonry reveals, sunlit oak floor, shaded reading alcove, and a central brass orrery on a stone plinth.
* **Controlled Ablations:**
  1. Baseline (`NoToneMapping`, unoccluded sky IBL, stock PCF) vs. `AgXToneMapping` + clamped auto-exposure.
  2. Unoccluded sky IBL vs. Room Sky Isolation + Compiler Window-Portal `RectAreaLight`.
  3. `PCFShadowMap` vs. TSL PCSS vs. Jittered Static Accumulation + `SSSNode` contact shadows (measuring plinth/mullion grounding).
  4. Tier A (Zero GI) vs. Tier B (`LightProbeGrid`) vs. Cycles reference (quantifying marginal FLIP reduction of diffuse bounce inside the shaded alcove).
* **Stress Tests:** 12-stop sun-to-alcove contrast; moving sun elevation interactively; inspecting mullion double-glazing reflections at 75° grazing angles.

#### Experiment 2: Material Cabinet (*Optical Material Families, Specular AA & Local Reflections*)
* **Composition:** Artisan walnut-and-mahogany curiosity cabinet in a lit room containing: French-polished lacquer (`clearcoat`), crimson velvet lining (`sheen`), brushed brass clasps (`anisotropy`), thin glass cabinet doors over a thick faceted crystal decanter (`ThinGlass` vs. thick `transmission` + `dispersion`), glazed porcelain vase, backlit parchment scroll (`diffuseTransmission`), unpolished limestone bust (`EON diffuseRoughness`), and tarnished copper plate (`iridescence`).
* **Controlled Ablations:**
  1. Lambertian diffuse vs. r187 EON `diffuseRoughness` on stone, plaster, and parchment (compared to Cycles).
  2. Global Studio dome vs. Room BPCEM vs. Room BPCEM + `SSRNode` + Lagarde Specular Occlusion (inspecting dark cabinet corners for false bright reflections).
  3. Specular AA Off vs. Tokuyoshi–Kaplanyan On during slow 360° orbit (measuring Temporal Flicker Index on brass clasps and crystal edges).
  4. Nested glass validation: `MeshPhysicalMaterial.transmission` door in front of crystal decanter (expected failure: decanter vanishes) vs. `ThinGlass` door in front of crystal decanter (expected pass).

#### Experiment 3: Artwork Gallery (*Pigment Fidelity, IES Fixtures, Grounding & TAA Behavior*)
* **Composition:** Restrained plaster gallery room with framed oil paintings (varnished clearcoat brushwork + carved gilded frames + optional anti-reflective museum glass), marble sculpture pedestals, 8 ceiling track lights (4 wall-washers, 4 framing spots), and an open doorway into a sunlit adjacent vestibule.
* **Controlled Ablations:**
  1. `ACESFilmic` vs. `AgX` vs. `NeutralToneMapping` — measure $\Delta E_{00}$ over calibrated oil-painting pigments and Macbeth chart.
  2. Standard Three.js `SpotLight` vs. `IESSpotLight` (photometric wall scalloping & frame wash comparison against Cycles IES).
  3. Post-process multiply `GTAO` vs. `builtinAOContext` indirect-only `GTAO` (verifying direct spotlights on paintings are not wrongly darkened near frames).
  4. `MSAA` vs. `SMAA` vs. `TRAANode` along a lateral gallery walk (evaluating brushwork smearing, text legibility on museum plaques, and editor drag ghosting).
* **Stress Tests:** Doorway reflection probe blend continuity; frame-to-wall `SSSNode` contact shadow; glare control on angled museum glass.

#### Experiment 4: Curved Architectural Exhibition (*Non-Box Probes, Curved Geometry & Romantic Artisan Direction*)
* **Composition:** Precursor to the Chopin Museum—curved limestone-and-oak rotunda with arched alcoves, curved baseboards, herringbone parquet floor, tall arched windows with atmospheric light shafts, warm brass sconces, and a central period grand piano (ebony clearcoat + ivory + brass pedals).
* **Controlled Ablations:**
  1. Rectangular BPCEM proxy vs. Cylindrical proxy vs. Cylindrical proxy + denoised `SSRNode` on curved floor/walls.
  2. Tier A vs. Tier B (`LightProbeGrid`) vs. Tier C (`LightMapper` / path-traced lightmap) for multi-bounce warm parquet bounce onto the curved plaster dome.
  3. Neutral Archviz look vs. Romantic Artisan look (AgX + EON + height fog + sunlit window shafts + warm/cool lighting contrast).
* **Stress Tests:** Reflection seam artifacts on curved surfaces; shadow terminator artifacts on curved stone niches; frame-time scaling with 12+ clustered IES sconces on integrated/mobile GPUs.

### 6.3 Minimal One-Room Technical Demonstration vs. Long-Term Rendering Ceiling

To showcase Biskiq credibly *early* (e.g., via the **Sunlit Observatory** or **Artwork Gallery**) without waiting for the full Chopin Museum, compare the minimal demonstration baseline against the full ceiling:

| Dimension | Minimal One-Room Demo Capability Set | Long-Term Chopin Museum Rendering Ceiling |
| :--- | :--- | :--- |
| **Color & Tone** | `AgXToneMapping` + `NeutralToneMapping` toggle, physical light units, soft HDR `BloomNode` | Clamped histogram auto-exposure + curated per-exhibition 3D Look LUTs (`Lut3DNode`) |
| **Materials** | r187 `MeshPhysicalNodeMaterial` (EON, clearcoat, sheen, anisotropy), **Thin Glass** TSL, **Diffuse Transmission** TSL, **Geometric Specular AA**, 8× AF, KTX2/UASTC | Full Toksvig normal-roughness ingestion, optional LTC Volumetric Sheen (dust/velvet), layered patina/curvature masks |
| **Occlusion & Contact** | Multi-bounce `GTAONode` (indirect-only) + Lagarde Specular Occlusion + `SSSNode` contact shadows | Bent-normal directional occlusion + GTSO specular cone occlusion + baked architectural crevice AO |
| **Lighting & Shadows** | Room-scoped Window-Portal LTC `RectAreaLight` + `IESSpotLight` + tight room shadow frustum + TSL PCSS (or static jittered cache) | `ClusteredLighting` (50+ fixtures) + **Heitz et al. (2018) Ratio-Estimator Raytraced Area Shadows** + CSM exterior-interior transitions |
| **Reflections** | Single Room-Local Parallax-Corrected Cube PMREM Probe (OBB or cylindrical) | Multi-room doorway-blended probes + roughness-gated **Denoised `SSRNode`** + opt-in planar mirrors |
| **Diffuse GI** | **None required for Demo 1/3** (or single-room r187 `LightProbeGrid` if budget permits) | Progressive background **WebGPU BVH Lightmap Baker** (`xatlas-web` + `oidn-webgpu`) for static shells + multi-room `LightProbeGrid` for movable props |
| **Atmosphere & Export** | Subtle height fog + analytical window sunbeam | Volumetric window shafts + **Idle Progressive `WebGPUPathTracer`** refinement & publication-grade still export |
| **Antialiasing** | `SMAANode` (zero-ghosting baseline) or tuned `TRAANode` | Adaptive `TRAANode` (reactive artwork/UI mask + edit reset + CAS sharpening); `SMAANode` on WebGL2 |

---

## 7. Architectural Consequences, Integration Risks, Licensing & Open Questions

### 7.1 Architectural Consequences for Biskiq

1. **Single-Source TSL + `RenderPipeline` Architecture:**  
   Three.js r187’s `WebGPURenderer` compiles TSL node graphs cleanly to both WGSL (WebGPU) and GLSL (WebGL2 fallback), while r183+ `RenderPipeline` unifies MRT post-processing (`GTAONode`, `SSSNode`, `SSRNode`, `BloomNode`, `TRAANode`). Critically, legacy `ShaderMaterial`, `RawShaderMaterial`, and `onBeforeCompile` hooks **do not execute on `WebGPURenderer`**. Any Biskiq custom shader extensions (Thin Glass, Diffuse Transmission, Specular AA, Room BPCEM blending) should target TSL rather than GLSL patching to preserve single-codepath editor/visitor and WebGPU/WebGL2 parity.
2. **Extended Dependency-Invalidation Graph:**  
   Biskiq’s existing dependency-driven shadow map invalidation naturally generalizes into a **spatial lighting dependency graph** tracking dirty flags at `Room` granularity:
   * *Geometry/material change in Room $i$* $\to$ invalidate Room $i$ Reflection Probe, Room $i$ `LightProbeGrid`/lightmap, and affected static shadow maps; reset `TRAANode` history.
   * *Opening/Sky change* $\to$ update exterior window LTC portals, sun shadow frustum, and exterior-adjacent Room probes.
3. **Prepared-Data Sidecar Pipeline for WebGL2 & Mobile Visitors:**  
   Retained lighting assets baked in a creator’s WebGPU editor (or optional headless baking step)—per-room prefiltered cubemaps, L2 SH `LightProbeGrid` textures, and static shell lightmaps—should serialize as compact, optional KTX2/half-float payloads. Visitors on WebGL2 or mobile devices can then **consume WebGPU-quality prepared lighting at zero baking cost**.

### 7.2 Specific Integration Risks & Three.js r187 Watch-Outs

* **Known Three.js r187 `SSGINode` WebGPU Validation Bug:** Wiring `SSGINode` into `builtinAOContext`/`builtinGIContext` currently triggers a WebGPU texture-usage conflict because `SSGINode`’s internal scene pass inherits the active scene AO/GI context (unlike `VXGINode`, which isolates it). Avoid `SSGINode` in r187 unless patched, and even then avoid it for interiors due to off-screen window failure.
* **r186/r187 Breaking Changes Affecting Baselines:** `PCFSoftShadowMap` was removed in r186; `CubeUVReflectionMapping` was removed in r187; `PMREMGenerator` was rebuilt on native cube render targets (alters specular roughness response slightly—existing visual snapshots must be re-baselined); `iridescenceThicknessRange` is deprecated in favor of `iridescenceThicknessMinimum/Maximum`.
* **Native Multi-Probe Blending Gap:** Three.js r187 lacks built-in multi-probe reflection volume blending (Issue #34846). Doorway probe transitions require custom TSL lookup/blending logic (passing up to 2 active room cubemap samplers + blend weight per mesh/room).
* **Transparent Surfaces & MRT Buffer Mismatch:** `GTAONode`, `SSRNode`, `SSSNode`, and `TRAANode` motion vectors rely on opaque depth/normal/velocity MRT buffers. Glass vitrines, curtains, and translucent lampshades must execute in a clean forward transparent pass *after* opaque lighting/SSR resolution, sampling room probes directly.
* **`three-gpu-pathtracer` WebGPU Maturity:** Its WebGPU backend is actively evolving and marked unstable by its maintainer; it requires strict `three-mesh-bvh` version alignment and mandatory `asyncCompile` (synchronous WebGPU shader compilation can block the main thread for >1.6 s). Treat it strictly as a Phase 4 optional idle/export enhancement, never a core interactive dependency.
* **UV2 Unwrapping Bottleneck for Arbitrary Imported Props:** Running `xatlas-web` WASM on dense unoptimized user-imported sculptures/furniture can stall browsers. **Architectural Rule:** apply lightmap UV2 unwrapping *exclusively* to clean compiler-generated native architectural geometry (`Walls`, `Floors`, `Ceilings`, `Slabs`), shading imported props via `LightProbeGrid` + `GTAO` + `SSSNode`.

### 7.3 Dependency Licensing Audit

Biskiq permits **MIT, BSD, ISC, Apache-2.0, and Zlib** dependencies by default. All primary runtime libraries examined comply:

| Package / Reference | Role | License | Compliance Status |
| :--- | :--- | :--- | :--- |
| `three` (r187) & addons (`TSL`, `LightProbeGrid`, `LightMapper`, `IESLoader`) | Core engine, TSL post-processing & baking | **MIT** | Permitted |
| `three-mesh-bvh` | Fast BVH raytracing & collision | **MIT** | Permitted |
| `three-gpu-pathtracer` | Optional idle/export WebGPU path tracer | **MIT** | Permitted |
| `xatlas` / `xatlas-web` | WASM UV2 lightmap unwrapping | **MIT** | Permitted |
| `oidn-webgpu` + Intel OIDN weights | Browser WebGPU AI lightmap/path-trace denoiser | **MIT** (wrapper) / **Apache-2.0** (OIDN) | Permitted |
| `basis_universal` (KTX2) | UASTC / ETC1S GPU texture compression | **Apache-2.0** | Permitted |
| `meshoptimizer` / `@gltf-transform/*` | Asset optimization & KTX2 pipeline | **MIT** | Permitted |
| LTC Reference Code (Heitz et al.) | Area light LUTs (already bundled in Three.js) | **BSD-3-Clause** | Permitted |
| Intel `XeGTAO` (reference algorithm) | Horizon AO reference | **MIT** | Permitted |
| Khronos PBR Neutral specification | Color-accurate tone mapping (in Three.js) | **Apache-2.0** | Permitted |
| *Blender Cycles* (offline test harness ONLY) | External ground-truth benchmark reference | **GPL-3.0** | **Offline QA only — never bundle in runtime** |
| *Third-party IES luminaire files* | Photometric light distributions | **Varies by manufacturer** | **Requires audit:** author procedural/CC0 IES presets or verify commercial redistribution rights |

### 7.4 Baseline Assumptions Requiring Repository Verification

Because repository access was not provided, the following working assumptions should be verified immediately before planning any prototype:
1. **Renderer Topology:** Does Biskiq already run exclusively on Three.js r187 `WebGPURenderer` (using its internal WebGL2 backend for fallback), or does it currently maintain separate `WebGPURenderer` and `WebGLRenderer` codepaths? (The latter would block `IESSpotLight`, TSL material extensions, and unified `RenderPipeline`.)
2. **Existing Shader Customizations:** Does Biskiq currently rely on `onBeforeCompile`, `ShaderMaterial`, or custom chunks for its physical texture scaling, assignment-local alignment, or emissive glow? If so, those must be audited for TSL migration.
3. **Radiometric Hygiene:** Are lights already configured with physical decay (`decay = 2`), real-world candela/lumen scales, linear-sRGB working space, and `SRGBColorSpace` output?
4. **Architectural Compiler Fidelity:** Does the compiler produce watertight Room volumes (closed wall-floor-ceiling shells with accurate interior normal orientation) and distinguish *exterior* vs. *interior* `Openings`? Does it tag architectural shell meshes separately from imported props?
5. **Editor vs. Visitor Resource Sharing:** How does the shared material/geometry/light store handle per-room uniform overrides (e.g., assigning distinct room reflection probes to meshes sharing a single architectural plaster material across multiple rooms)?

### 7.5 Unresolved Questions Requiring Focused Prototype Investigation

1. **Per-Room Material Instancing vs. Spatial Probe Lookup:** Because Biskiq uses a *shared material store*, a single "Lime Plaster" material may span 10 rooms. Should room reflection probes be sampled via a world-space 3D probe-index volume / texture array (zero material cloning, seamless doorway blending) rather than per-mesh probe uniforms?
2. **Mixed-Intent Tone Mapping for Framed Artwork in Stylized Rooms:** When a visitor stands in an `AgX`-graded Romantic Artisan Chopin salon looking at a color-critical framed oil painting, how visually jarring—or harmonious—is using a calibrated `AgX` look versus offering a curatorial `NeutralToneMapping` inspection toggle? Controlled viewer testing on Experiment 3 is needed.
3. **Curved Room Reflection Proxies:** In Experiment 4 (Curved Architectural Exhibition), at what floor/wall roughness threshold does a cylindrical reflection proxy + `SSRNode` become visually indistinguishable from ground-truth raytraced reflections?
4. **Mobile & Safari 26 WebGPU Performance Ceiling:** Empirical `timestamp-query` profiling is needed on Safari 26 (iOS/Apple Silicon) to measure whether `GTAONode` + `SSRNode` + `LightProbeGrid` + `TRAANode` fits comfortably within a 16.6 ms budget at Retina DPR, or whether dynamic resolution scaling / half-res post-passes must be enforced automatically.
5. **Area-Light Shadow Visibility on WebGL2 Fallback:** When desktop WebGPU eventually uses Heitz et al. ratio-estimator BVH shadows for window portals, what is the cleanest visually-consistent WebGL2 fallback—baked static window visibility maps, proxy shadow-casting spot lights, or analytical horizon approximation?

---

## Primary References

1. Andersson, P., Nilsson, J., Akenine-Möller, T., Oskarsson, M., Åström, K., & Fairchild, M. D. (2020). *FLIP: A Difference Evaluator for Alternating Images.* Proceedings of the ACM on Computer Graphics and Interactive Techniques (HPG 2020), 3(2).
2. Belcour, L., & Barla, P. (2017). *A Practical Extension to Microfacet Theory for the Modeling of Varying Iridescence.* ACM Transactions on Graphics (SIGGRAPH 2017), 36(4).
3. Estevez, A. C., & Kulla, C. (2017). *Production Friendly Microfacet Sheen BRDF.* SIGGRAPH 2017 Physically Based Shading Course.
4. Fernando, R. (2005). *Percentage-Closer Soft Shadows.* SIGGRAPH 2005 Sketches.
5. Fleming, R. W., Dror, R. O., & Adelson, E. H. (2003). *Real-World Illumination and the Perception of Surface Reflectance Properties.* Journal of Vision, 3(5), 347–368.
6. Heitz, E., Dupuy, J., Hill, S., & Neubelt, D. (2016). *Real-Time Polygonal-Light Shading with Linearly Transformed Cosines.* ACM Transactions on Graphics (SIGGRAPH 2016), 35(4).
7. Heitz, E., Hill, S., & McGuire, M. (2018). *Combining Analytic Direct Illumination and Stochastic Shadows.* ACM SIGGRAPH Symposium on Interactive 3D Graphics and Games (I3D 2018).
8. Jiménez, J. (2014). *Next Generation Post Processing in Call of Duty: Advanced Warfare.* SIGGRAPH 2014 Advances in Real-Time Rendering Course.
9. Jiménez, J., Echevarria, J. I., Sousa, T., & Gutierrez, D. (2012). *SMAA: Enhanced Subpixel Morphological Antialiasing.* Computer Graphics Forum (Eurographics 2012), 31(2).
10. Jiménez, J., Wu, X., Pesce, A., & Jarabo, A. (2016). *Practical Real-Time Strategies for Accurate Indirect Occlusion (GTAO).* SIGGRAPH 2016 Physically Based Shading Course (Activision Technical Report ATVI-TR-16-01).
11. Khronos Group (2024–2025). *Khronos PBR Neutral Tone Mapper Specification* (E. Lalish) & *glTF 2.0 `KHR_materials_diffuse_transmission` Extension Specification*.
12. Křivánek, J., Ferwerda, J. A., & Bala, K. (2010). *Effects of Global Illumination Approximations on Material Appearance.* ACM Transactions on Graphics (SIGGRAPH 2010), 29(4).
13. Kulla, C., & Conty, A. (2017). *Revisiting Physically Based Shading at Imageworks.* SIGGRAPH 2017 Physically Based Shading Course.
14. Lagarde, S., & de Rousiers, C. (2014). *Moving Frostbite to Physically Based Rendering 3.0.* SIGGRAPH 2014 Physically Based Shading Course.
15. Lagarde, S., & Zanuttini, A. (2012). *Local Image-Based Lighting with Parallax-Corrected Cubemaps.* SIGGRAPH 2012 Talks.
16. Madison, C., Thompson, W., Kersten, D., Shirley, P., & Smits, B. (2001). *Use of Interreflection and Shadow for Surface Contact.* Perception & Psychophysics, 63(2), 187–194.
17. Majercik, Z., Guertin, J.-P., Nowrouzezahrai, D., & McGuire, M. (2019). *Dynamic Diffuse Global Illumination with Ray-Traced Irradiance Fields.* Journal of Computer Graphics Techniques (JCGT), 8(2).
18. Portsmouth, J., Kutz, P., & Hill, S. (2025). *EON: A Practical Energy-Preserving Rough Diffuse BRDF.* Journal of Computer Graphics Techniques (JCGT), 14(1).
19. Ramanarayanan, G., Ferwerda, J., Walter, B., & Bala, K. (2007). *Visual Equivalence: Towards a New Standard for Image Fidelity.* ACM Transactions on Graphics (SIGGRAPH 2007), 26(3).
20. Three.js Project (2026). *Three.js r186–r187 Releases, TSL Post-Processing (`GTAONode`, `SSSNode`, `SSRNode`, `TRAANode`), `LightProbeGrid`, `LightMapper`, `ClusteredLighting`, `IESLoader`, `EON` Diffuse & Cube `PMREMGenerator` Documentation and Source.*
21. Toksvig, M. (2005). *Mipmapping Normal Maps.* Journal of Graphics Tools, 10(3), 65–71.
22. Tokuyoshi, Y., & Kaplanyan, A. (2019 / 2021). *Improved Geometric Specular Antialiasing.* ACM SIGGRAPH I3D 2019 / Journal of Computer Graphics Techniques (JCGT), 10(2).
23. Vangorp, P., Dutré, P., & Ferwerda, J. (2009). *Visual Equivalence in Dynamic Scenes.* ACM Transactions on Graphics (SIGGRAPH 2009).
24. Zeltner, T., Burley, B., & Chiang, M. J.-Y. (2022). *Practical Multiple-Scattering Sheen Using Linearly Transformed Cosines.* SIGGRAPH 2022 Talks.