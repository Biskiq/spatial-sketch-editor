# Architecture-Aware Light Transport for Biskiq
## Independent Technical Research Report

---

## Executive Summary & Core Thesis

Conventional real-time global illumination (GI) architectures in AAA game engines—exemplified by Unreal Engine 5’s **Lumen**, AMD’s **GI-1.0/1.1**, and **ReSTIR PT/GI**—are engineered for an adversarial operating regime that Biskiq does not inhabit: arbitrary unstructured triangle soups, continuously deforming characters, massive open worlds, single-frame convergence under relentless scene motion, and dedicated desktop/console hardware ray-tracing (RT) cores. Reproducing Lumen in a browser-based spatial authoring engine targeting WebGPU (with a WebGL2 fallback) is **economically and structurally the wrong objective**.

Three fundamental asymmetries govern Biskiq’s light transport problem:

1. **The Browser Hardware Asymmetry (Late 2026 Reality):** WebGPU now ships by default across Chrome, Edge, Safari 26, and Firefox (Windows and Apple Silicon), but **standardized hardware ray tracing remains absent** (blocked on core bindless resources, which is still in working-group proposal status). Every ray cast on the GPU in WebGPU executes software BVH or SDF traversal inside WGSL compute shaders under tight binding limits (`maxStorageBuffersPerShaderStage = 8` spec minimum, typically 10 in Chrome; `maxStorageBufferBindingSize = 128 MB` minimum) and without an API to query available VRAM. Per-pixel stochastic GI schemes that demand $1\text{–}2$ incoherent rays per screen pixel per frame ($2\text{–}4\text{M}$ rays/frame at 1080p) saturate software WGSL traversal on integrated GPUs while discarding accumulated work on every camera turn.
2. **The Canonical Architectural Surface Asymmetry:** Lumen devotes enormous complexity to offline-generating Mesh Signed Distance Fields (SDFs) and heuristic orthographic capture “Cards” (defaulting to 12 per mesh, yet still producing uncovered “pink gaps” on concave interiors) to parameterize arbitrary surfaces. By contrast, Biskiq’s architectural shell—straight and curved `Walls`, `Floors`, `Ceilings`, `Slabs`, `Roofs`, and `Openings`—already possesses **stable canonical surface identities**, **analytic, zero-distortion 2D parameterizations**, and explicit **Room/Level/Opening topology**. Analytically, a complete 6-room, $300\,\text{m}^2$-floor museum wing ($\approx 1{,}350\,\text{m}^2$ of architectural surface) contains only **$135{,}000$ active texels at $10\,\text{cm}$ resolution** ($540{,}000$ at $5\,\text{cm}$)—**$4\times\text{–}15\times$ fewer shading elements than a single 1080p framebuffer**, while remaining **100% view-independent**.
3. **The Transactional & Temporal Asymmetry:** Biskiq scenes are comparatively static, and its transactional edit architecture separates transient drag gestures from accepted commits, idle settled inspection, and published visitor delivery. Most frames are camera-only navigation (requiring **zero GI rays** once cached); material edits change reflectance $\rho(\mathbf{x})$ while preserving geometric visibility $V(\mathbf{x},\mathbf{y})$; continuous sunlight scrubbing changes direct irradiance while preserving *both* geometry and visibility.

### Primary Recommendation (**ARCH-GI**)

This report recommends **ARCH-GI**, a **four-regime, dual-scale, architecture-aware light transport architecture** built on a unified optical two-level BVH (covering both architectural and imported meshes):

* **Layer 1 — Coarse Architectural Transport Graph (CATG):** Sparse directional form-factor radiosity over canonical $0.5\text{–}1.0\,\text{m}$ architectural patches (plus bounding proxy clusters for large imported furniture), culled via the architectural Room-Portal visibility graph. Delivers **sub-millisecond, zero-noise, zero-lag multi-bounce GI** during continuous sunlight scrubbing and live material edits, and acts as an instant infinite-bounce radiance terminator for Layer 2.
* **Layer 2 — Paged Canonical Architectural Surface Cache + Room-Partitioned Visibility-Aware Probes:** A virtual tile-pooled $5\text{–}10\,\text{cm}$ directional irradiance cache (L1 Spherical Harmonics with **ZH3** quadratic zonal harmonic reconstruction) mapped analytically onto architectural surfaces, progressively refined in WebGPU compute using **zero-authoring Portal-Guided MIS** driven by Biskiq’s canonical `Openings`. Imported meshes and dynamic furniture sample a **Room-Partitioned Visibility-Aware Probe Field** (combining hard `roomId`/`levelId` leak barriers with intra-room Chebyshev depth visibility).
* **Layer 3 — View-Dependent & Micro-Scale Screen-Space Layer:** Visibility-bitmask screen-space AO (`GT-VBAO` / Three.js r187 `SSGINode` AO path) for crisp furniture contact occlusion, paired with a three-tier local reflection cascade: **Hi-Z SSR** $\rightarrow$ **Room-Aligned Parallax-Corrected Cubemaps (PCC)** $\rightarrow$ optional settled **Surface-Cache BVH Reflections**.
* **Prepared Visitor Delivery (WebGPU & WebGL2):** Converged directional surface-cache tiles, room-partitioned probes, and room-aligned PMREM cubemaps serialize cleanly to standard textures consumed natively by **both WebGPU and WebGL2** at 60+ fps with zero runtime compute overhead.

> **Epistemic Discipline Note:** Throughout this report, empirically reported figures are tagged **[Measured]** with citations, derivations from physics/complexity models are tagged **[Analytical]**, and hypotheses requiring prototyping on Biskiq scenes are tagged **[Speculative]**.

---

## 1. Browser, Three.js r187 & Licensing Boundary Conditions

Designing for the browser ceiling requires confronting the exact constraints of late-2026 WebGPU, WebAssembly, and Three.js r187 rather than extrapolating from native Vulkan/DX12 engines.

### 1.1 WebGPU Practical Ceiling (Late 2026)

* **Deployment Footprint [Measured]:** As of late 2025/2026, WebGPU ships by default in Chrome, Edge, Safari 26, and Firefox (Windows and Apple Silicon Macs), with Chrome 146 adding an opt-in `compatibility` mode targeting older OpenGL ES 3.1 / D3D11 hardware.
* **Missing Hardware Primitives [Measured]:** Standardized GPU ray tracing (`ray_query` / RT cores) and mesh shaders remain unstandardized in W3C WebGPU because both depend on **bindless resources**, which remains an active draft proposal. Consequently, GPU ray tracing in WebGPU requires **software BVH/SDF traversal in WGSL compute shaders** and manual texture atlasing or texture arrays rather than arbitrary per-material bindless descriptors.
* **Hardware-Independent Spec Limits [Measured]:** Guaranteed minimum WebGPU limits (MDN/W3C, November 2026) are stringent:
  * `maxStorageBuffersPerShaderStage = 8` (Chrome exposes 10 on many adapters; `webgiya` explicitly hit this 10-buffer ceiling in a single surfel integrator pass).
  * `maxStorageTexturesPerShaderStage = 4`.
  * `maxStorageBufferBindingSize = 128 MB` minimum (`maxBufferSize = 256 MB` minimum); discrete desktop GPUs often permit 1–4 GB when explicitly requested via `requiredLimits`, whereas mobile/integrated tiers remain near 128–256 MB.
  * `maxComputeWorkgroupStorageSize = 16 KB`; `maxComputeInvocationsPerWorkgroup = 256`.
  * `maxTextureDimension2D = 8192`; `maxTextureArrayLayers = 256`.
* **Platform Hazards [Measured]:**
  * **No VRAM Budget API:** Browsers expose no `getAvailableMemory()` interface; WebGPU shares memory with compositor tabs and may silently evict resources or fail `createBuffer()`. Explicit application-side memory budgeting and deterministic `GPUBuffer.destroy()` pooling are mandatory (unpooled `createBuffer` + `writeBuffer` adds $0.3\text{–}1.2\,\text{ms}$ per allocation).
  * **Robust Buffer Access Overhead:** WebGPU mandates out-of-bounds memory safety via driver robust access or injected WGSL bounds checks, penalizing pointer-heavy inner loops such as deep binary BVH traversal.
  * **GPU Watchdog / TDR Limits:** Long-running monolithic compute dispatches risk triggering OS Timeout Detection and Recovery (typically $\sim 2\,\text{s}$ on Windows) and freezing browser UI compositing. Progressive solvers *must* slice compute work into small bounded batches ($2\text{–}8\,\text{ms}$ per frame).
  * **Subgroups [Measured]:** WGSL subgroup operations (`subgroupAdd`, `subgroupBallot`, etc.) are shipping across modern adapters, providing substantial speedups for tile reductions, ray compaction, and workgroup-cooperative shading when feature-detected.

### 1.2 CPU WebWorkers & WebAssembly vs. WebGPU Compute

* **Where CPU Workers + WASM (SIMD128) Excel [Analytical]:** Irregular control-flow, tree-building, and topological tasks that execute asynchronously off the main thread:
  1. Constructing high-quality SAH/SBVH and **8-wide Compressed Wide BVHs (CWBVH)** per imported mesh (`tinybvh` in C++/WASM or `three-mesh-bvh` worker builders).
  2. Maintaining Biskiq’s architectural Room-Portal visibility graph, curved-wall polygon tessellation, and atlas tile packing.
  3. Publish-time UV parameterization (`watlas` / `xatlas-three`, MIT) for optional static imported furniture lightmaps.
  * *Caveat:* Multi-threaded WASM via `SharedArrayBuffer` requires Cross-Origin Isolation (`COOP`/`COEP` headers), which can complicate embedded browser deployments or third-party asset hosting. Single-worker or worker-pool message passing with transferable `ArrayBuffer`s avoids COOP/COEP lock-in.
* **Where WebGPU Compute Dominates [Measured/Analytical]:** Massive SIMD throughput for ray traversal, patch radiosity matrix-vector multiplication, hemisphere integration, texture-space bilateral denoising, and probe spherical-harmonic projection. CPU WASM cannot compete with GPU compute for interactive progressive tracing (typically $10\times\text{–}50\times$ lower ray throughput [Analytical]).

### 1.3 Three.js r187 Integration Realities

Three.js r187 (released October 30, 2026) represents a major WebGPU/TSL milestone:
* **Native Capabilities Available in r187 [Measured]:** `WebGPURenderer` with automatic WebGL2 fallback; **TSL (Three Shading Language)** compiling single shader graphs to WGSL and GLSL; `RenderPipeline` (formerly `PostProcessing`); native `SSGINode` (implementing visibility-bitmask SSILVB), `DenoiseNode`, and `TRAA`; cube-render-target **PMREM** environment map preprocessing (rebuilt in r187, removing `CubeUVReflectionMapping`); the energy-conserving **EON** rough diffuse BRDF in `MeshPhysicalMaterial`; `lightMap.channel` supporting independent UV sets; and `LightProbeGrid` / `LightProbeGridWebGL` (3D grids of L2 SH irradiance probes, replacing deprecated `LightProbe`).
* **Critical Performance Watch-Out [Measured]:** A November 2026 real-scene benchmark of Three.js r187 (4,176 individual meshes) measured `WebGPURenderer` at **1.7× higher CPU frame time** than `WebGLRenderer` ($48\,\text{ms}$ vs. $28\,\text{ms}$, $\sim 3.0\,\mu\text{s}$ vs. $1.5\,\mu\text{s}$ per mesh) and $2.2\times$ slower cold first-frame pipeline compilation ($1.5\,\text{s}$ vs. $665\,\text{ms}$); however, adopting `BundleGroup` dropped CPU time to $8.0\,\text{ms}$, and `BundleGroup` + instancing dropped it to **$3.0\,\text{ms}$** (beating `WebGLRenderer`’s $7.9\,\text{ms}$). Biskiq’s lighting architecture must therefore avoid proliferating per-tile draw calls or per-room shader variants, and should pair static architectural shells with `BundleGroup`/batched rendering.
* **Three.js Indirect Lighting Gap [Measured]:** As documented in November 2026 Three.js lighting pipeline analyses, while diffuse indirect hooks (`lightMap`, `LightProbeGrid`, `builtinAOContext`) exist, Three.js still lacks a unified built-in pluggable indirect specular cascade (SSR $\rightarrow$ local PCC $\rightarrow$ fallback envMap) and DDGI visibility weighting in `LightProbeGrid` remains an experimental/draft effort. Custom TSL material hooks are therefore required for room-aware probes and local parallax-corrected reflections.

### 1.4 Dependency & License Compliance Register

Biskiq permits **MIT, BSD, ISC, Apache-2.0, and Zlib** dependencies.

| Project / Library | Role / Relevance | License | Status for Biskiq |
| :--- | :--- | :--- | :--- |
| **`three-mesh-bvh`** (Garrett Johnson) | JS/TS BVH, WebWorkers, BatchedMesh, WebGPU compute shaders | **MIT** | **Directly Usable** |
| **`three-gpu-pathtracer`** (Garrett Johnson) | Progressive path tracer on `three-mesh-bvh`, WebGPU path, reference harness | **MIT** | **Directly Usable** |
| **`tinybvh`** (Jacco Bikker) | Header-only C++ BVH + 8-wide **CWBVH**, TLAS/BLAS (WASM target) | **MIT** | **Directly Usable** |
| **`watlas`** (Brandon Jones) / **`xatlas-three`** | WASM ports of `xatlas` UV unwrapping/packing for static publish prep | **MIT** | **Directly Usable** |
| **`AMD Capsaicin` (GI-1.0 / GI-1.1 / GI-1.2)** | Reference HLSL/C++ two-level radiance caching & glossy reflection architecture | **MIT** | **Port/Study Allowed** |
| **`EmbarkStudios/kajiya`** | Reference Rust/Vulkan irradiance cache + ReSTIR GI + specular architecture | **MIT / Apache-2.0** | **Port/Study Allowed** |
| **`Bevy Solari`** | Reference world-space spatial hash cache + ReSTIR DI/GI/PT | **MIT / Apache-2.0** | **Port/Study Allowed** |
| **`three-gtvbao`** (norio) | TSL visibility-bitmask AO (`GT-VBAO`) verified on Three.js r187 WebGPU/WebGL2 | Check repo (TSL ref) | **Verify License / Study** |
| **`Open Image Denoise` (OIDN)** / **`pbrt-v4`** / **`Mitsuba 3`** | Offline ground-truth rendering & optional cloud/WASM reference denoising | **Apache-2.0 / BSD-3** | **Directly Usable (Tooling)** |
| **`jure/webgiya`** (Jure Triglav, 2026) | Inspectable Three.js + WebGPU compute surfel GI implementation | Verify repo license | **Study / Verify License** |
| **NVIDIA RTXGI / RTXDI / SHaRC / NRD** | Proprietary SDKs (NRD restrictive; RTX SDK custom license) | **Non-Permissive** | **Reference Ideas Only (Do Not Port)** |
| **Unreal Lumen / Geomerics Enlighten / Shapespark** | Commercial production precedents | **Proprietary** | **Architectural Reference Only** |

---

## 2. Comparative Analysis of Light Transport Algorithms

### 2.1 Overview Matrix

| Algorithm Family | Primary Production / Paper Precedent | Light Paths | Per-Frame GPU Cost (No HW RT) | Memory Scaling | Sun-Scrub / Albedo Agility | Leak Resistance Across Thin Walls | WebGL2 Visitor Consumption |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Cluster Radiosity / Precomputed Transport** | Enlighten (Martin & Einarsson 2010); Goral et al. 1984 | $LD^*E$ | **Very Low** ($<0.5\,\text{ms}$ SpMV) [Analytical] | $O(N_p \cdot k_{\text{vis}})$ (2–15 MB) [Analytical] | **Instantaneous** (0 lag, 0 noise) | **High** (face-separated patches) | **Native** (lightmaps/vertex) |
| **Local Probe Reconstruction (PLR)** | Silvennoinen & Lehtinen (SIGGRAPH Asia 2017) | $LD^*E$ (+ rough glossy) | **Low** (3.9 ms on 2017 GPU [Measured]) | $O(N_{\text{tex}} \cdot K + N_{\text{probe}})$ | **Instantaneous** (dynamic sun & albedo) | **Very High** (baked receiver visibility) | **Feasible** (fragment dot products) |
| **Uniform Irradiance Probes / DDGI** | Majercik et al. 2019/2021; Unity APV; Three.js `LightProbeGrid` | $LD^*E$ | **Low–Med** (amortized ray updates) | $O(V / h^3)$ (cubic explosion in 3D!) | **Sluggish** (hysteresis lag or flicker) | **Poor–Mod** (Chebyshev variance failure) | **Native** (`LightProbeGridWebGL`) |
| **Dynamic Surfel GI** | EA SEED GIBS (Halén et al. 2021); `webgiya` (2026) | $LD^*E$ | **Med–High** (hash rebuild + BVH rays) | $O(N_{\text{surfels}})$ (moderate, bounded pool) | **Moderate** (MSME lag on fast scrub) | **Moderate–High** (radial depth atlas) | **Poor** (view-driven compute pool) |
| **Two-Level Radiance Caching (Screen + Hash)** | Lumen; AMD GI-1.0/1.1; Kajiya; Bevy Solari | $LD^*E + L(D\vert G)SE$ | **High** (0.5–2M screen rays/frame) [Analytical] | $O(W \cdot H / 64 + N_{\text{hash}})$ | **Good** (fast convergence w/ HW RT; slow w/ SW BVH) | **High** (screen-aligned primary probes) | **Incompatible** (heavy compute) |
| **3D Split Radiance Cascades** | Sannikov (2023); Freeman et al. (arXiv:2607.20384, 2026) | $LD^*E$ | **High** ($\sim 17\,\text{ms}$ w/ HW RT on RTX 5070 laptop at 2spp [Measured]) | $O(N_{\text{vis\_probes}} \cdot N_{\text{dir}})$ (sparse hash fixes $O(N^3)$) | **Good** (single-frame possible w/ HW RT) | **Moderate** (ray splitting reduces self-occlusion; thin walls still challenging) | **Incompatible** |
| **Progressive Lightmapping / On-Surface Caches** | Shapespark; UberBake (Seyb et al. 2020); Weinrauch et al. (HPG 2026) | $LD^*E$ (directional SH/ZH3) | **Zero** on orbit; **Sliced** on refinement | $O(A_{\text{surface}} / \Delta x^2)$ (2–32 MB) [Analytical] | **Slow** unless paired w/ Layer 1 or basis relighting | **Exact** (isolated per-face UV charts) | **Native** (standard `lightMap`) |
| **Progressive Path Tracing (+ Residual PT)** | `three-gpu-pathtracer`; Xu et al. (EGSR 2024) | Full $L(D\vert S)^*E$ | **Very High** (noisy during camera motion) | $O(N_{\text{tris}} + W \cdot H)$ | **Reset / noisy** while scrubbing | **Exact** | **Incompatible** |
| **Screen-Space GI / Visibility-Bitmask AO** | GTAO (Jiménez 2016); SSILVB (Therrien 2022/2023); Three.js `SSGINode` | Short-range $LD E$ + AO | **Low** ($1\text{–}3\,\text{ms}$ @ half-res) [Analytical] | $O(W \cdot H)$ (G-buffer + history) | **Instantaneous** (view-local) | **Moderate** (thickness heuristic; fails off-screen) | **Native** (TSL $\rightarrow$ GLSL) |
| **Voxel Cone Tracing / SDFGI** | Crassin et al. 2011; Godot SDFGI; Lumen Mesh SDF | $LD^*E + LG E$ | **Med–High** (cone march + revoxelization) | $O(N^3 \cdot N_{\text{cascades}})$ (large VRAM) | **Moderate** (voxel re-injection latency) | **Poor** (voxel size $\ge$ thin wall thickness!) | **Incompatible** |

### 2.2 Deep Algorithmic Critique

#### 1. Radiosity, Sparse Form Factors & Precomputed Transport
The diffuse rendering equation (Kajiya 1986; Goral et al. 1984) reduces to the linear Fredholm system:
$$B_i = E_i + \rho_i \sum_{j=1}^{N} F_{ij} B_j, \qquad F_{ij} = \frac{1}{A_i} \int_{A_i}\int_{A_j} V(\mathbf{x},\mathbf{y}) \frac{\max(0, \mathbf{n}_x \cdot \hat{\mathbf{d}}_{xy}) \max(0, \mathbf{n}_y \cdot \hat{\mathbf{d}}_{yx})}{\pi \|\mathbf{x} - \mathbf{y}\|^2} \, dA_y \, dA_x$$
with reciprocity $A_i F_{ij} = A_j F_{ji}$ and energy conservation $\sum_j F_{ij} + F_{i,\text{sky}} = 1$. Because realistic architectural albedos satisfy $\max_i \rho_i \le 0.85 < 1$, the spectral radius of $\mathbf{P}\mathbf{F}$ is strictly less than 1, guaranteeing rapid geometric convergence of Jacobi/Gauss-Seidel iteration $\mathbf{B}^{(k+1)} = \mathbf{E}_{\text{dir}} + \mathbf{P}\mathbf{F}\mathbf{B}^{(k)}$.

**Production Precedent — Enlighten (Martin & Einarsson, SIGGRAPH 2010):** Enlighten decouples visibility precomputation from runtime relighting by precomputing sparse cluster-to-receiver transport matrices on simplified proxy geometry and iterating single-bounce propagation with temporal feedback at runtime. Its historical Achilles’ heel—10–30 minute offline precomputes for AAA levels and fragile manual proxy/auto-UV authoring—was a consequence of arbitrary game geometry. On Biskiq’s canonical architectural shells, **patches are already defined analytically** and **room-portal culling shrinks the candidate visibility pairs from $O(N^2)$ to local room interiors**, collapsing transport-graph construction into sub-second incremental updates!

**Precomputed Local Reconstruction (Silvennoinen & Lehtinen, SIGGRAPH Asia 2017):** Rather than linking every fine texel to every global cluster, this method factorizes global transport into $\mathbf{T} = \mathbf{R}_{\text{local}}\mathbf{T}_{\text{probe}}$. A sparse set of radiance probes captures global illumination dynamically, while each surface texel stores visibility-aware reconstruction weights from only its $K \approx 4\text{–}8$ nearest probes—eliminating light leaking and scaling independently of total building size (running in $3.9\,\text{ms}$ on a 2017 GPU [Measured]). Its tradeoff is a regularized per-texel visibility solve after geometry edits, making it ideal as an optional **published relighting tier** (allowing visitors to scrub time-of-day dynamically even on WebGL2) rather than a transient drag-time solver. Similarly, **UberBake** (Seyb et al., SIGGRAPH 2020) and **Moving Basis Decomposition** (Silvennoinen & Sloan, EGSR 2021) show how static architectural lightmaps can be augmented with compact low-rank bases for toggleable lights, doors, and sun sweeps.

#### 2. Irradiance Probes, DDGI & Adaptive Probe Volumes
Volumetric probe grids (Greger et al. 1998; Three.js r187 `LightProbeGrid`) evaluate diffuse GI in $O(1)$ time and require zero UV unwrapping—making them indispensable for **imported complex furniture and moving objects**. However, uniform 3D grids fail catastrophically in interiors:
* **Cubic Memory Explosion [Analytical]:** Covering a $30\times 20\times 10\,\text{m}$ building at $0.5\,\text{m}$ spacing requires $48{,}000$ probes ($\sim 70.3\,\text{MB}$ at DDGI’s $1{,}536\,\text{B}$/probe: $8\times 8$ `RGBA16F` irradiance + $16\times 16$ `RG16F` depth moments), mostly wasted outside walls or inside solid floor slabs.
* **Chebyshev Variance Failure (DDGI, Majercik et al. 2019/2021):** DDGI weights probe visibility using Chebyshev’s one-sided inequality $w_{\text{vis}} = \frac{\sigma^2}{\sigma^2 + (d - \mu)^2}$ for $d > \mu$ using stored radial depth moments $(\mu, \mu_2)$. Whenever an octahedral texel subtends a depth discontinuity (e.g., a wall edge adjacent to a doorway, or an acute corner), $\sigma^2 = \mu_2 - \mu^2$ spikes, driving $w_{\text{vis}} \to 1$ and allowing bright light to leak directly through $10\text{–}15\,\text{cm}$ interior walls. Even Unity’s Adaptive Probe Volumes (APV) suffer leaking and require Virtual Offset baking and artist leak-reduction tuning.
* **Temporal Lag on Sun Scrubbing:** To mask noise at $64\text{–}128$ rays/probe, DDGI uses aggressive temporal hysteresis ($\alpha \approx 0.95\text{–}0.98$), yielding a $20\text{–}50$ frame lag during rapid sunlight manipulation.

#### 3. World-Space Surface Caches: Surfels, Spatial Hashes & On-Surface Caches
* **Surfel GI (EA SEED GIBS, Halén et al. SIGGRAPH 2021; `webgiya`, Triglav Jan 2026):** Dynamically spawns surface discs from the G-buffer, organizes them via a per-frame GPU spatial hash (clear, count, prefix-sum, scatter), integrates rays against a BVH with a $4\times 4$ radial depth atlas per surfel, and accumulates with a Multiscale Mean Estimator (MSME). **`webgiya` [Measured]** proves compute-driven surfel GI can execute in Three.js + WebGPU (`three-mesh-bvh`), *but exposes three critical limitations for Biskiq*: (1) the integrator pass hits WebGPU’s $8\text{–}10$ storage buffer limit; (2) screen-space spawning causes dark cold-start spots when orbiting into unvisited rooms unless backed by probes; and (3) surfel footprints blur crisp architectural wall/floor creases and remain view-driven rather than exportable to WebGL2.
* **Two-Level Radiance Caching (Lumen; AMD GI-1.0/1.1; Kajiya; Bevy Solari):** Combines screen-space probes (or per-pixel ReSTIR GI) with a world-space spatial hash cache (keyed on quantized `{pos, normal, LOD}`) or Mesh Cards. While state-of-the-art on DXR/Vulkan RT GPUs, tracing $16\text{–}64$ rays per $8\times 8$ screen probe at 1080p ($0.5\text{–}2.0\text{M}$ incoherent rays/frame) is prohibitive in software WGSL on integrated laptops, suffers bright-voxel outlier flickering when coupled with ReSTIR, and wastes compute re-solving static rooms on camera movement.
* **On-Surface Caches (Weinrauch, Tatzgern et al. 2023, 2024, HPG 2026):** Caches radiance directly in texture space on contiguous surface islands rather than screen probes or voxel grids, preserving geometric detail and sharing lighting across multiple viewers. For generic meshes, island charting is nontrivial; **for Biskiq’s canonical architectural elements, every wall face, floor, and ceiling already IS an ideal, undistorted On-Surface Cache island.**

#### 4. Radiance Cascades & 3D Split Radiance Cascades
Radiance Cascades (Sannikov 2023) exploits the *penumbra theorem*: near-field illumination requires high spatial resolution but low angular resolution, whereas far-field illumination requires high angular resolution but low spatial resolution, merging distance intervals $[t_{n-1}, t_n]$ via alpha-compositing $L_i(\mathbf{x}, \omega) = J_n + \beta_n L_{i,n+1}$.
* **Why Naive 3D RC Fails:** Dense 3D cascades explode cubically in VRAM ($O(N^3)$) and leak across thin walls when grid probes straddle surfaces.
* **3D Split Radiance Cascades (Freeman et al., arXiv:2607.20384, July/Oct 2026):** Solves the cubic memory explosion via sparse world-space hashing of visible-surface probes and *ray splitting* (tracing rays from G-buffer surfaces and depositing radiance/transmittance into cascade bins by hit distance).
* **Measured Performance Ceiling [Measured]:** A November 2026 Unreal Engine implementation of Split RC on San Miguel (RTX 5070 laptop GPU with hardware RT) measured **$\sim 2\,\text{ms}$ for cascade merging, $\sim 2\,\text{ms}$ for ray deposition, and $\sim 13\,\text{ms}$ for 2 spp ray tracing** ($\sim 17\,\text{ms}$ total). Without hardware RT in browser WebGPU, the 2 spp screen-ray tracing cost would multiply dramatically—making Split RC unviable as Biskiq’s primary interactive renderer today, though its interval-splitting math remains an intriguing candidate for future WebGPU hardware-RT generations.

#### 5. Progressive Path Tracing, Residual Path Integrals & Lightmapping
* **Progressive Screen-Space Path Tracing (`three-gpu-pathtracer`, MIT):** Unmatched ground-truth physical fidelity (full $L(D\vert S)^*E$, glass refraction, caustics, exact glossy reflections) when the camera is stationary, and invaluable in Biskiq as an **offline/still-shot render mode and validation oracle**. However, every orbit frame resets pixel accumulation (requiring SVGF denoising, which still smears fine interior textures at 1 spp in software WGSL), indoor scenes lit through small windows converge painfully slowly without portal guiding, and WebGL2 visitors cannot run it at interactive frame rates.
* **Residual Path Integrals for Re-Rendering (Xu, Li, Georgiev, Hedstrom, Ramamoorthi, EGSR 2024 Best Paper):** Formulates the image difference between two edited frames as a correlated integral focusing samples directly on moved/edited objects. While its full screen-space path-mapping machinery is complex for real-time camera motion, its **core theoretical insight—allocating progressive ray budgets strictly to residual-energy paths affected by an edit**—maps directly and cleanly onto Biskiq’s world-space surface-cache invalidation!
* **Progressive GPU Lightmapping (Shapespark, Three.js `LightMapper`):** Shapespark proved that path-traced lightmaps deliver photorealistic architectural walkthroughs in browsers—even on mobile WebGL—precisely because architectural illumination is largely view-independent. Its fatal limitation for Biskiq is that **Shapespark is strictly offline/static**: moving a chair, resizing a wall, or scrubbing sunlight breaks the bake.

#### 6. Screen-Space GI & Visibility-Bitmask AO (SSILVB / GT-VBAO)
Three.js r187 includes `SSGINode` based on **Screen-Space Indirect Lighting with Visibility Bitmask** (Therrien, Levesque, Gilet, *The Visual Computer* 2022 / arXiv:2301.11376), with Mirko Salm’s **GT-VBAO** corrections available for r187 WebGPU/WebGL2. Replacing GTAO’s two horizon angles with an $N$-bit visibility mask across hemisphere slices allows light to pass behind thin occluders (chair legs, railings) without black halos.
* **Role in Biskiq:** **Mandatory complement, completely inadequate standalone GI.** Screen-space GI cannot see bounce light from behind the camera, off-screen windows, ceilings outside the frustum, or adjacent rooms; camera rotation causes visible brightness shifts as bright sunlit floors enter/exit the viewport. Used strictly for **short-range contact AO ($0.2\text{–}0.8\,\text{m}$ radius) and transient-gesture micro-bounce**, it brilliantly fills the sub-texel detail gap under furniture legs and moldings at low cost ($1\text{–}3\,\text{ms}$ [Analytical]) on both WebGPU and WebGL2.

#### 7. Voxel & Signed Distance Field Representations (VXGI, SDFGI)
Voxel Cone Tracing (Crassin et al. 2011) and Godot’s SDFGI fail an architectural creation engine on three counts: (1) **thin-wall leaking**, because architectural partitions ($10\text{–}15\,\text{cm}$) are thinner than typical voxel cells ($15\text{–}40\,\text{cm}$ in large buildings); (2) **stair-stepping and missing sharp corners** on angled/curved walls; and (3) **high 3D texture memory and revoxelization cost** during edits.

#### 8. Local Reflections: Filling the Specular Gap
Diffuse GI alone leaves museum floors, vitrines, metallic fixtures, and gallery glass looking synthetic. Four mechanisms complement each other cleanly:
1. **Hi-Z Screen-Space Reflections (SSR):** Pixel-accurate for on-screen objects and grazing reflections at $1\text{–}2\,\text{ms}$ [Analytical], but fails on off-screen geometry and backfaces.
2. **Room-Aligned Parallax-Corrected Cubemaps (PCC, Lagarde & Zanuttini, SIGGRAPH 2012):** Projects local environment cubemaps onto proxy room geometry to correct reflection parallax. In games, artists manually author proxy boxes per room. **Biskiq knows exact Room footprints, wall planes, and ceiling heights**, enabling **automatic, zero-authoring per-room PCCs** baked directly from the GI-lit scene (using Three.js r187’s cube-target `PMREM`) and smoothly blended across `Openings`. Runs natively on **both WebGPU and WebGL2**.
3. **Planar Reflections (Selective):** Exact mirror/water reflections for explicitly tagged architectural mirrors or planar hero surfaces where required.
4. **Surface-Cache BVH Reflections (WebGPU Settled/High Tier):** Inspired by Lumen Surface-Cache reflections and AMD GI-1.1: when SSR misses on glossy surfaces (roughness $< 0.35$)—such as curved walls or views looking through doorways into another room—trace 1 sparse reflection ray against the unified CWBVH and shade the hit directly from the already-lit Canonical Surface Cache (avoiding expensive secondary direct-shadow evaluation!). For very rough specular ($> 0.35$), **Spherical Harmonic Exponentials** (Silvennoinen et al., HPG 2025 Best Paper) or prefiltered room PCCs offer inexpensive directional glossy reconstruction.

---

## 3. Architectural Semantics: Concrete Leverage vs. Adversarial Failure Modes

### 3.1 Seven Mechanisms Where Architectural Semantics Create Structural Advantage

1. **Zero-Unwrap Canonical Parameterization & Adaptive Probe Placement:**
   * Straight `Walls` parameterize analytically as $(u, v) = (s_{\text{along}}, y_{\text{height}})$ with `Openings` masked via a 1-bit cutout flag; curved `Walls` parameterize isometrically by arc-length $(s_{\text{arc}}, y)$ with **zero distortion**; `Floors`, `Ceilings`, `Slabs`, and `Roofs` parameterize by local planar coordinates clipped to their canonical polygon. This completely eliminates `xatlas` UV unwrapping during authoring!
   * Irradiance probes are placed strictly inside valid `Room` interiors using eroded room polygons (guaranteed clearance $\ge 15\text{–}25\,\text{cm}$ from walls and slabs), eliminating blind relocation heuristics and reducing probe counts by **$\sim 8\times\text{–}12\times$** over uniform 3D bounding-box grids [Analytical].
2. **Zero-Authoring Portal Sampling & Hierarchical Visibility Acceleration:**
   * In architectural interiors lit by daylight through windows, naive cosine hemisphere sampling wastes $80\%\text{–}98\%$ of rays hitting dark interior walls instead of the sky. Production offline renderers force artists to place "Portal Lights" manually over every window (yielding up to $4\times$ ray reduction or much higher in deep rooms).
   * Because Biskiq knows every exterior `Opening` (windows, skylights, glass doors), the progressive solver automatically constructs **exact analytic portal samplers**:
     * **Analytic Sky/Sun Path:** Exact solid-angle **Spherical Rectangle Sampling** (Ureña et al., EGSR 2013) over each exterior `Opening` combined via Multiple Importance Sampling (MIS) with cosine hemisphere sampling and explicit analytic sun Next-Event Estimation (NEE)—requiring ~30 lines of WGSL and zero precomputation on sky updates.
     * **HDRI Environment Path:** **Portal-Masked Environment Map Sampling** (Bitterli, Novák, Jarosz, EGSR 2015), reparameterizing the environment map into a portal-rectified Summed-Area Table (SAT) for unbiased product importance sampling.
   * **Interior Room-to-Room Portal Guiding:** Interior `Openings` (doorways, archways, stairwells) connecting a darker Room $R_A$ to a brighter Room $R_B$ act as **secondary virtual portals** whose directional flux is already known from Layer 1’s Coarse Architectural Transport Graph—guiding progressive rays in deep multi-room corridors directly toward lit thresholds!
   * **Room-Portal PVS Culling (Teller & Séquin 1991; Luebke & Georges 1995):** Coarse radiosity form-factor computation only tests visibility between patches in the same Room or Rooms mutually reachable through unobstructed portal sightlines, avoiding $O(N^2)$ all-pairs visibility queries across isolated wings.
3. **Structural Elimination of Wall & Slab Light Leaking:**
   * Front and back faces of every `Wall`—and top/bottom faces of every `Slab`—map to **separate canonical surface charts** with explicit 1-texel gutter isolation in the tile atlas. Even a $2\,\text{cm}$ thick wall exhibits **strictly zero cross-wall lightmap bleeding**.
   * Every irradiance probe carries an immutable `(roomId, levelId)` tag. During probe lookup for imported furniture, probes outside the shading point’s `roomId` (and not shared across an active `Opening` transition zone) receive hard weight $w_{\text{semantic}} = 0$ *before* geometric depth weighting runs.
4. **Incremental Edit Invalidation & Albedo Demodulation:**
   * **Material Albedo Edit:** Because the Surface Cache stores **demodulated incident directional irradiance** $E(\mathbf{x})$ rather than baked outgoing radiance $\rho E$, changing wall paint or floor wood updates the edited surface’s appearance **instantly with zero invalidation of its own incoming irradiance**! Outgoing bounce color-bleed onto facing surfaces updates immediately via Layer 1’s Coarse Transport Graph ($<0.5\,\text{ms}$), while Layer 2 incrementally resets progressive sample weights *only* for rooms in the Room-Portal visibility cone of the edited `surfaceId`.
   * **Architectural Edit (Wall/Opening Commit):** A paged virtual tile allocator (fixed $16\times 16$ or $32\times 32$ texel tiles) reallocates tiles *only* for modified `surfaceId`s—never repacking unaffected rooms! Form-factor rows and progressive convergence counters invalidate *only* for the edited Room(s) and portal-adjacent Rooms.
   * **Imported Object Move:** Updates only a single $4\times 4$ TLAS instance matrix (zero BLAS rebuild) and invalidates Surface Cache tiles within the union of the object’s old and new **influence footprints** (its physical support surface—directly known from Biskiq’s support semantics!—plus its local shadow-volume projection and near-field proximity radius inside its Room).
5. **Temporal Convergence During Continuous Sunlight Scrubbing:**
   * During sun azimuth/elevation scrubbing, scene geometry and visibility $V(\mathbf{x},\mathbf{y})$ are **100% invariant**. Layer 1 evaluates direct patch irradiance via shadow maps (or $1\text{–}4$ coherent sun shadow rays per patch: $5{,}400\text{ patches} \times 4 = 21{,}600\text{ rays} < 0.3\,\text{ms}$ [Analytical]) and runs $2\text{–}4$ Jacobi bounces over the sparse form-factor matrix ($<0.2\,\text{ms}$ [Analytical]). Combined with per-texel high-frequency geometric AO/bent normals (also invariant under sun movement!), indirect bounce tracks the moving sunbeam at 60 fps with **zero noise and zero lag**, then seamlessly hands off to progressive Layer 2 refinement once the slider pauses ($>80\,\text{ms}$).
6. **GPU Memory Allocation, Cache Residency & Work Scheduling:**
   * Fixed-size virtual tile pool prevents VRAM fragmentation and stays inside explicit adapter memory tiers.
   * Rays are scheduled by **importance priority**: (1) tiles visible in the current camera frustum with high estimated Monte Carlo variance $\hat{\sigma}^2$ or recent dirty flags; (2) adjacent portal-visible room tiles; (3) off-screen tiles. Converged tiles ($\hat{\sigma}^2 < \epsilon$) drop to **0 rays/frame**, freeing GPU power and battery on laptops!
7. **Prepared Visitor Delivery (WebGPU & WebGL2 Parity):**
   * Because architectural illumination lives in canonical 2D directional lightmaps, room-partitioned probes, and room-aligned PCCs, publishing simply runs bounded convergence + texture-space denoising + GPU-friendly compression (KTX2/BC6H or RGBM/LogLuv/HDR PNG+scale for WebGL2 compatibility). WebGL2 visitors consume the *exact same converged lighting* at 60 fps without executing a single compute shader.

### 3.2 Adversarial Analysis: Where Semantic Boundaries Are Insufficient

Relying naively on `Room`/`Wall`/`Level` semantics will break on realistic architectural and exhibition scenes. Every boundary failure below **must** be handled structurally:

| Edge Case | Why Architectural Semantics Alone Fail | Mandatory Optical Mitigation |
| :--- | :--- | :--- |
| **Imported Furniture & Exhibition Dividers** | A tall freestanding museum partition, bookcase, stage backdrop, or sculptural wall imported as glTF sits *inside* a single canonical `Room`, creating a dark shadow boundary that `roomId` masking cannot detect. Also contributes strong secondary color bleed (e.g., red carpet, wood display case). | 1. **Unified Optical BVH:** All imported meshes reside in the TLAS/BLAS BVH; all visibility rays intersect both architectural and imported triangles.<br>2. **Intra-Room Geometric Visibility:** Retain DDGI Chebyshev depth moments *within* each room so probes do not leak across imported dividers.<br>3. **Large-Object Proxy Clusters:** Automatically generate coarse oriented proxy clusters (e.g., 6 OBB faces or k-means surfels) for imported meshes exceeding a surface-area threshold (e.g., $> 1.5\,\text{m}^2$) and inject them into Layer 1’s Coarse Transport Graph. |
| **Open Spaces & Unbounded Exteriors** | Courtyards, sculpture gardens, pavilions, and exterior facades lack closed `Room` polygons and discrete window `Openings`; exterior ground slabs have huge area. | 1. **Open-Space Sampling Mode:** Automatically switch from portal-only sky sampling to full hemisphere + environment-CDF MIS when `room.isEnclosed == false` or portal solid angle exceeds $2\pi \times 0.4$.<br>2. **Distance-Adaptive Tile Density:** Assign coarser canonical texel resolution ($20\text{–}50\,\text{cm}$) to large exterior ground slabs.<br>3. **Exterior Cascade Probes:** Fall back to camera-centered/bounds-adaptive cascaded probe volumes outside enclosed rooms. |
| **Thin Geometry & Transmissive Glass** | Curtain-wall mullions, stair railings, hanging gallery banners, glass vitrines, and $<5\,\text{cm}$ partitions cause ray self-intersection, DDGI Chebyshev variance blowups, and opaque shadow errors if glass is treated as diffuse. | 1. **Exact Ray-Origin Offsetting:** Apply Wächter & Binder (2019) floating-point geometric-normal offset to eliminate thin-surface self-intersection.<br>2. **Transparent/Transmissive Bypass:** Glass materials in the optical BVH apply Fresnel transmittance tint on shadow/GI rays rather than opaque occlusion, while keeping their specular reflection layer active.<br>3. **Visibility-Bitmask AO:** `GT-VBAO`/`SSILVB` handles thin screen-space geometry cleanly without dark halos. |
| **Curved Walls** | (a) A curved wall’s AABB overlaps adjacent rooms, breaking AABB room classification; (b) wide flat radiosity patches misrepresent curved normals; (c) box-projected PCCs distort reflections on curved glossy surfaces. | 1. **Exact 2D Floorplan Room-ID Lookup:** Rasterize a lightweight per-Level 2D `roomId` grid texture (e.g., $5\text{–}10\,\text{cm}$ resolution) from exact curved wall boundary polygons for $O(1)$ room containment queries.<br>2. **Curvature-Adaptive Patch Subdivision:** Subdivide curved walls in Layer 1 whenever arc normal turn exceeds $15^\circ\text{–}20^\circ$.<br>3. **Specular Fallback:** Use Hi-Z SSR + optional BVH Surface-Cache reflections on low-roughness curved surfaces rather than box PCC alone. |
| **Connected Rooms & Wide Openings** | Open archways, enfilade galleries, and glass partition walls connecting Room A and Room B will show a sharp brightness seam if hard `roomId` probe masking cuts right at the threshold plane. | **Bilateral Opening Transition Zones:** Probes within a margin $d_{\text{portal}} \approx 1.5 \times \text{probeSpacing}$ of an open `Opening` are cross-listed into both adjacent rooms’ candidate probe sets, gated by geometric line-of-sight (Chebyshev visibility + portal plane test). Reflection PCCs cross-fade smoothly over the opening depth. |
| **Indirect Transport Between Levels** | Double-height atriums, mezzanines, open staircases, and lightwells break horizontal per-Level slab isolation; bright skylight shafts from Level 3 must illuminate Level 1 walls without vertical seams. | **Vertical Portals & Multi-Level Optical Zones:** Treat slab cutouts, stairwells, and atrium voids as first-class **horizontal `Openings` (vertical portals)** in the Room-Portal Graph. Rooms connected by large vertical openings ($> 25\%$ of shared floor footprint) merge into a single **Multi-Level Optical Zone** for probe placement and reflection cubemap generation. |

### 3.3 Established Techniques vs. Genuine Research/Engineering Opportunities

To maintain intellectual honesty, we separate well-established building blocks from genuinely underexplored high-leverage opportunities specific to Biskiq:

* **Established Building Blocks:** Sparse cluster radiosity (Martin & Einarsson 2010), DDGI depth moments (Majercik et al. 2019/2021), Portal-masked environment sampling (Bitterli et al. 2015) and spherical rectangle sampling (Ureña et al. 2013), Parallax-Corrected Cubemaps (Lagarde & Zanuttini 2012), On-Surface Caches (Weinrauch et al. 2023–2026), ZH3 directional harmonics (Roughton et al. 2024), CWBVH traversal (Ylitie et al. 2017), and SSILVB (Therrien et al. 2022/2023).
* **Genuinely Original Engineering / Research Opportunities:**
  1. **Topology-Driven Virtual Canonical Surface Cache with Junction-Aware Denoising:** Maintaining a live, paged world-space directional irradiance atlas directly from parametric architectural elements (handling live wall drags, curved walls, and opening cutouts without UV repacking), with **cross-chart bilateral filtering constrained explicitly by Biskiq’s `Wall`-`Junction` adjacency graph** so wall corners stay razor-sharp while curved/coplanar seams stay artifact-free.
  2. **Unified Coarse-Graph / Fine-Cache Coupling:** Using a single Room-Portal-culled sparse radiosity graph simultaneously as (a) the sub-millisecond 60 fps sun-scrub/material-edit bounce solver, (b) the infinite-bounce ray-termination cache for progressive surface-cache tracing, and (c) the dynamic importance distribution driving **interior doorway/atrium portal guiding** (extending exterior window portal sampling recursively across connected rooms!).
  3. **Transactional Semantic-Residual Invalidation:** Mapping Biskiq’s physical support, enclosure, and transactional commit metadata directly onto minimal dirty tile sets and residual progressive sample-weight decay (translating the residual insight of Xu et al. 2024 into a practical world-space interactive authoring cache).

---

## 4. Multi-Regime Lighting vs. Conventional Single-Regime Computation

Game engines force a single 16 ms budget to solve every frame from scratch or via fixed exponential hysteresis. Biskiq’s transactional edit model enables a **four-regime light transport state machine** that invests GPU cycles proportionally to scene permanence:

| Regime | Trigger | Target Latency | Active Transport Computation | Visual Behavior |
| :--- | :--- | :--- | :--- | :--- |
| **A. Interactive Navigation & Transient Gestures** | Camera orbit/walk; dragging wall/object before commit | **$\le 16\,\text{ms}$** (60 fps) | **Orbit:** 0 GI rays (read converged Layer 2 tiles + probes + Layer 3 SSR/PCC/GT-VBAO).<br>**Gesture drag:** Shadow map update + TLAS matrix update + Layer 3 `GT-VBAO`/SSGI micro-bounce; freeze unaffected room tiles. | Crisp, noise-free, flicker-free navigation; immediate shadow + contact-AO response during drag without frame drops. |
| **B. Continuous Lighting & Material Scrubbing** | Sun azimuth/elevation drag; lamp dimming; material color/roughness slider | **$\le 16\text{–}33\,\text{ms}$** | Update shadow maps + **Layer 1 CATG** (direct patch light + 2–4 sparse Jacobi bounces, $<0.5\,\text{ms}$ [Analytical]) + probe update from CATG + demodulated material albedo. | Instantaneous, noise-free, zero-lag multi-bounce color bleed across all rooms; high-frequency corner AO preserved via invariant bent-normal/AO modulation. |
| **C. Accepted-Edit Update & Settled Refinement** | Commit wall/opening/furniture edit; idle $>80\,\text{ms}$ after scrub | **50–300 ms** local recovery; **1–4 s** full settled convergence | Rebuild dirty wall BLAS ($<1\,\text{ms}$) / update TLAS; re-evaluate dirty Room-Portal CATG form-factor rows; dispatch frame-sliced ($4\text{–}10\,\text{ms}$/frame) **Layer 2 Portal-Guided CWBVH tracer** prioritized by frustum visibility & variance; run chart-aware denoiser; refresh dirty Room PCCs. | Smooth progressive tightening of indirect penumbrae, furniture bounce shadows, and local reflections without ever blocking UI interaction. |
| **D. Prepared Visitor Delivery** | Author publishes exhibition / walkthrough | **Bounded prep** (e.g., 5–60 s in-browser WebGPU or worker) | Converge Layer 2 tiles ($256\text{–}1024\,\text{spp}$); optional `watlas` unwrap + bake for large static furniture; encode **SH-L1/ZH3** lightmaps + Room-Partitioned Probes + Room PCCs; optional multi-state relighting basis (UberBake / Silvennoinen-Lehtinen) for visitor time-of-day control. | **60+ fps on WebGPU & WebGL2** (including laptops/tablets), zero compute shaders required for visitor playback, compact download payload. |

---

## 5. Proposed Architecture (**ARCH-GI**), Alternatives & Falsification Criteria

### 5.1 ARCH-GI System Architecture

```text
+======================================================================================+
|                 BISKIQ CANONICAL SCENE + IMPORTED MESHES (TS / r187)                 |
|  Walls(straight/curved) · Slabs · Roofs · Openings · Rooms · Levels · Imported glTF  |
+==========================================+===========================================+
                                           |
             +-----------------------------+-----------------------------+
             v                                                           v
+-------------------------------+                       +--------------------------------+
|  UNIFIED OPTICAL BVH (WASM)   |                       |  ARCHITECTURAL TOPOLOGY GRAPH  |
|  - Per-Mesh BLAS (8-wide      |                       |  - Canonical Surface IDs       |
|    CWBVH via tinybvh/WASM)    |                       |  - Room-Portal Visibility Graph|
|  - Dynamic TLAS (CPU->GPU)    |                       |  - 2D Floorplan Room-ID Map    |
|  - Arch + Imported + Glass    |                       |  - Opening Analytic Portals    |
+--------------+----------------+                       +---------------+----------------+
               |                                                        |
               +---------------------------+----------------------------+
                                           v
+======================================================================================+
|                         WEBGPU COMPUTE LIGHT TRANSPORT CORE                          |
|                                                                                      |
|  [LAYER 1: COARSE ARCHITECTURAL TRANSPORT GRAPH (CATG)]   <-- 60fps Sun/Albedo Scrub |
|   - 0.5-1.0m arch patches + large-furniture proxy clusters                           |
|   - Sparse directional form factors F_ij (Room-Portal culled, incrementally updated) |
|   - Sub-ms SpMV Jacobi multi-bounce -> instant GI & Layer-2 bounce terminator        |
|                                                                                      |
|  [LAYER 2: PAGED CANONICAL SURFACE CACHE + ROOM PROBES]   <-- Progressive Settled    |
|   - Virtual Tile Pool (16x16 tiles, 5-10cm texels, SH-L1 + ZH3 directional encoding) |
|   - Portal-Guided MIS Tracer (Opening solid-angle + interior portal guiding -> CWBVH)|
|   - Variance-driven frustum scheduler + Junction-aware texture-space À-Trous denoiser|
|   - Room-Partitioned Probes (roomId mask + intra-room DDGI Chebyshev depth moments)  |
+==========================================+===========================================+
                                           |
                                           v
+======================================================================================+
|               THREE.JS r187 RENDER PIPELINE (WebGPURenderer + TSL / WebGL2)          |
|  - Direct Lighting: Dependency-invalidated shadow maps + analytic sky/sun            |
|  - Indirect Diffuse: Arch surfaces -> Tile Atlas (ZH3); Imported -> Room Probes (ZH3)|
|  - Layer 3 Micro-AO: GT-VBAO / SSGINode visibility-bitmask AO -> builtinAOContext    |
|  - Layer 3 Reflections: Hi-Z SSR -> Room-Aligned PMREM PCC -> [Opt: Settled BVH Hit] |
+======================================================================================+
```

### 5.2 Mathematical & Memory Engineering Specifications [Analytical]

#### Directional Representation: SH-L1 + ZH3 Hallucination
Storing full L2 SH ($9 \times 3 = 27$ floats) per surface-cache texel inflates memory bandwidth by $2.25\times$ over L1 SH. Conversely, scalar irradiance loses normal-map shading response. Following **Roughton et al. (I3D 2024)**, ARCH-GI stores **L1 SH** (or luminance-chrominance directional encoding: $L_0$ RGB + dominant direction $\mathbf{L}_1$, packing into **2 `RGBA16F` textures = 16 bytes/texel** for compact AHD/ZH3, or **3 `RGBA16F` = 24 bytes/texel** for full RGB L1 SH) and reconstructs the quadratic zonal harmonic ($l=2, m=0$) term analytically along the L1 axis $\hat{\mathbf{z}} = \mathbf{L}_1 / \|\mathbf{L}_1\|$ at shader evaluation time (~10 ALU ops in TSL, identical on WebGPU and WebGL2).

#### Analytical Memory & Compute Scaling Across Representative Scenes
Using exact arithmetic over canonical surface areas (assuming 25% tile-gutter packing overhead):

| Metric [Analytical] | Small Gallery (1 Room, $48\,\text{m}^2$ floor, $194\,\text{m}^2$ arch, 52k tris) | Mid Museum Wing (6 Rooms, $300\,\text{m}^2$ floor, $1{,}350\,\text{m}^2$ arch, 315k tris) | Large Multi-Level Exhibition (20 Rooms, 3 Levels, $1{,}200\,\text{m}^2$ floor, $5{,}400\,\text{m}^2$ arch, 1.26M tris) |
| :--- | :--- | :--- | :--- |
| **Canonical Tiles @ 10 cm** | $19.4\text{k}$ texels $\rightarrow$ $256^2$ (**1.0 MB** ZH3) | $135\text{k}$ texels $\rightarrow$ $512^2$ (**4.0 MB** ZH3) | $540\text{k}$ texels $\rightarrow$ $1024^2$ (**16.0 MB** ZH3) |
| **Canonical Tiles @ 5 cm** | $77.6\text{k}$ texels $\rightarrow$ $512^2$ (**4.0 MB** ZH3) | $540\text{k}$ texels $\rightarrow$ $1024^2$ (**16.0 MB** ZH3) | $2.16\text{M}$ texels $\rightarrow$ $2048^2$ (**64.0 MB** ZH3) |
| **CATG Matrix (0.5 m / 1.0 m)** | $776$ patches $\rightarrow$ **0.38 MB** (0.6 MFLOPs/bounce) | $5{,}400$ patches $\rightarrow$ **2.64 MB** (4.2 MFLOPs/bounce) | $21.6\text{k}$ patches (0.5m) **10.6 MB** / $5.4\text{k}$ (1.0m) **1.3 MB** |
| **Room Probes (1.0 m inside rooms)** | $\sim 170$ probes (**0.25 MB** DDGI / **11 KB** SH) | $\sim 1{,}050$ probes (**1.5 MB** DDGI / **67 KB** SH) | $\sim 4{,}200$ probes (**6.2 MB** DDGI / **263 KB** SH) |
| **Unified BVH + Geometry** | Binary: **5.6 MB** / CWBVH: **2.8 MB** | Binary: **33.6 MB** / CWBVH: **16.8 MB** | Binary: **134.6 MB** (>128 MB min!) / CWBVH: **67.3 MB** |
| **Total GI + BVH Footprint (10 cm / CWBVH)** | **$\sim 4.5\,\text{MB}$** | **$\sim 25\,\text{MB}$** | **$\sim 100\,\text{MB}$** (fits under 128 MB buffer ceiling!) |

*Key Analytical Finding:* On a 1.26M-triangle multi-level building, an uncompressed binary BVH + vertex/index buffer ($\sim 135\,\text{MB}$) **breaches WebGPU’s guaranteed `maxStorageBufferBindingSize = 128 MB` minimum**, whereas an **8-wide CWBVH** (Ylitie et al., HPG 2017: $35\text{–}60\%$ of uncompressed BVH memory and $1.9\text{–}2.1\times$ faster incoherent ray traversal [Measured]) cuts BVH+geometry to $\sim 67\,\text{MB}$ and accelerates software ray queries across every GPU tier.

#### WebGPU Storage-Buffer Packing Plan ($\le 8$ Bindings Per Compute Pass)
To avoid the storage-buffer binding ceiling encountered by `webgiya` and guarantee execution on every compliant WebGPU adapter (`maxStorageBuffersPerShaderStage = 8`), the Layer 2 Progressive Tracer compute pass consolidates buffers strictly into **7 storage buffers + 1 uniform buffer + 2 sampled textures**:
1. `bvhNodes` (read-only): Packed TLAS + all CWBVH BLAS nodes (indexed via base offset).
2. `triGeometry` (read-only): Packed quantized triangle positions, normals, surface/material IDs, and canonical tile UVs.
3. `materialAndLightTable` (read-only): Material albedos/emissives/transmittance, analytic lights, and `Opening` portal quads.
4. `catgRadiance` (read-only): Layer 1 coarse patch outgoing radiance (infinite-bounce ray terminator) + tile-to-surface dispatch table.
5. `activeTileQueue` (read-only): Variance-prioritized work queue of active tiles scheduled for the current frame slice.
6. `tileAccumBuffer` (read-write): Running directional irradiance moments (SH-L1 + sample count + variance estimate).
7. `probeOrRayAux` (read-write): Optional auxiliary probe updates / guiding statistics (or bound in a separate lightweight pass to keep the core tracer at 6 storage buffers!).
*(Textures: environment map / portal SAT + shadow map depth texture for direct NEE.)*

### 5.3 Credible Alternatives

1. **Alternative A — Progressive Architectural Lightmapper + Room-Partitioned DDGI (No Layer 1 CATG):**
   * *Design:* Drops Layer 1’s sparse form-factor matrix. Relies solely on Layer 2’s progressive portal-guided canonical surface cache + room-partitioned DDGI probes + Layer 3.
   * *Tradeoffs:* Significantly lower engineering complexity (no form-factor builder, no coarse-to-fine handoff). **Failure mode:** Continuous sun-angle scrubbing either lags behind the sunbeam or displays visible Monte Carlo noise until the user stops dragging. *Best choice if user telemetry shows sun scrubbing is rare or discrete-preset-driven.*
2. **Alternative B — Pure Geometry-Agnostic Surfel / World-Space Spatial Hash Cache (GIBS / GI-1.0 / Solari Style):**
   * *Design:* Discards canonical architectural surface parameterization; dynamically spawns surfels or spatial-hash cells across all geometry (walls and furniture uniformly) and integrates via software CWBVH.
   * *Tradeoffs:* Treats architectural geometry and arbitrary imported meshes identically; zero special-case code for curved walls, junctions, or tile allocation. **Failure modes:** Higher per-frame GPU overhead (hash table rebuild + screen spawning), blurred wall/floor corners, cold-start artifacts on room entry, storage-buffer pressure, and no direct lightmap export path for WebGL2 visitors. *Becomes superior if typical Biskiq scenes are dominated by dense imported sculptures/props rather than architectural shells.*
3. **Alternative C — Hybrid Bake + Silvennoinen-Lehtinen Precomputed Local Reconstruction (PLR):**
   * *Design:* Uses Layer 2 progressive tracing for authoring, then runs an asynchronous per-texel local probe reconstruction solve upon settled idle or publish.
   * *Tradeoffs:* Higher settle-time compute cost (requires solving a regularized least-squares weight vector per canonical texel against its $K=4\text{–}8$ nearest probes), **but delivers near-path-traced crisp indirect shadows during real-time 60 fps sun scrubbing—even for WebGL2 visitors**. *Best treated as a Phase 4 optional upgrade for interactive relightable published exhibitions rather than a baseline authoring requirement.*

### 5.4 Falsification Criteria: Evidence That Would Invalidate ARCH-GI

ARCH-GI’s recommendation should be **rejected or pivoted** if empirical investigation demonstrates any of the following:

1. **Low Canonical Surface Area Ratio:** Repository/content inspection reveals that in typical Biskiq scenes, $< 40\%$ of screen-visible opaque surface area belongs to canonical architectural primitives (i.e., scenes are overwhelmingly imported CAD/glTF meshes with minimal native walls/slabs). *Pivot to:* Alternative B (world-space hash/surfel cache + `watlas` publish baking).
2. **Insufficient Software Ray Throughput:** Benchmarked WGSL CWBVH throughput on median target laptops (e.g., Apple M1/M2, Intel Iris Xe / Arc integrated) falls below **$\sim 15\text{–}20\,\text{M}$ incoherent rays/s** at realistic triangle counts ($300\text{k}\text{–}1\text{M}$ tris), making $10\,\text{cm}$ progressive refinement take $> 10\,\text{s}$ per room despite portal guiding. *Pivot to:* Coarser canonical resolution ($20\,\text{cm}$) + stronger Layer 1 CATG reliance + server/cloud-assisted publish baking.
3. **Unacceptable Coarse-to-Fine Transition Artifacts:** During sun scrubbing, blending between Layer 1 CATG ($\times$ invariant geometric AO) and Layer 2 progressive tiles exhibits distracting indirect-shadow popping or ghosting that cannot be hidden within a $150\,\text{ms}$ cross-fade. *Pivot to:* Either Alternative C (Silvennoinen-Lehtinen local probe weights for exact scrub continuity) or Alternative A (fast low-spp progressive trace with aggressive temporal/bilateral denoising).
4. **Canonical Parameterization Fragility:** Biskiq’s actual wall/junction/opening boolean geometry (e.g., mitered multi-wall intersections, arbitrary curved boolean cutouts, complex sloped roof intersections) lacks stable 2D UV correspondence across edits, making tile invalidation brittle. *Pivot to:* World-space hash-indexed surface patches or surfels keyed on `(surfaceId, quantizedLocalPos)`.
5. **Rapid WebGPU Hardware RT Standardization:** If W3C WebGPU ships cross-browser bindless + hardware ray queries sooner than expected across Chrome, Safari, and Firefox on target hardware, per-pixel ReSTIR GI + World Hash Cache (Bevy Solari / AMD GI-1.2) becomes far more attractive for authoring (though canonical baked lightmaps remain superior for WebGL2/mobile visitor delivery).

---

## 6. Discriminating Experimental Program

Before committing to full production architecture, six targeted experiments should be run against an **unbiased offline path-traced reference** (rendered in Mitsuba 3, `pbrt-v4`, or converged `three-gpu-pathtracer` at $\ge 4096\,\text{spp}$ with matched Three.js r187 `EON` / GGX material response and linear sRGB exposure).

### 6.1 Benchmark Scene Suite (5 Adversarial Architectural Scenes)

1. **`S1_NarrowGallery`:** Single $8\times 6\times 3.5\,\text{m}$ sunlit museum room with one narrow vertical window ($0.8\times 2.4\,\text{m}$) and a brightly colored floor rug. *Tests:* Monte Carlo portal variance, multi-bounce color bleed, and sun-scrubbing temporal response.
2. **`S2_ThinWallEnfilade`:** Three adjacent rooms separated by $10\,\text{cm}$ walls; Room 1 is intensely sunlit, Room 2 is completely sealed (zero openings — ground-truth indirect irradiance $= 0$), Room 3 connects to Room 1 via an open doorway. *Tests:* **Light-Leak Index** in Room 2 and doorway threshold continuity between Rooms 1 & 3.
3. **`S3_ClutteredExhibition`:** $20\times 15\,\text{m}$ gallery packed with 300k–500k triangles of imported glTF furniture, freestanding opaque exhibition dividers, thin wire sculptures, and glass display vitrines. *Tests:* Breakdown of pure room semantics, intra-room probe visibility, contact AO, and CWBVH throughput under high geometric complexity.
4. **`S4_CurvedPavilion`:** Curved architectural walls (concrete & glossy travertine) opening onto an unbounded exterior courtyard. *Tests:* Arc-length parameterization, 2D floorplan room-ID lookup, open-space sampling fallback, and curved glossy reflections (PCC failure vs. SSR/BVH).
5. **`S5_MultiLevelAtrium`:** 3-level building ($1{,}000\,\text{m}^2$ floor) with a central skylight atrium, open mezzanine, and staircase linking all levels. *Tests:* Multi-level vertical portal transport, VRAM scaling, incremental invalidation locality, and WebGL2 visitor delivery size/FPS.

### 6.2 Quantitative Error & Cost Metrics

* **Perceptual & Radiometric Error:** **FLIP** mean/95th-percentile error (Andersson et al. 2020) and **log-RMSE / SMAPE** against the converged reference (log-space prevents sunlit direct patches from masking dark-interior GI errors).
* **Light-Leak Index (LLI):** Mean irradiance inside the sealed dark room of `S2_ThinWallEnfilade` divided by the adjacent sunlit room’s mean irradiance (target: $\text{LLI} < 10^{-4}$).
* **Temporal Scrub Lag & Flicker:** During a standardized $90^\circ$ sun-azimuth sweep over $3\,\text{s}$ at 60 fps, measure per-frame FLIP error against reference frames rendered at exact timestamps $t_k$, plus temporal flicker (RMS of frame-to-frame luminance residuals after subtracting ground-truth motion).
* **Cost & Scalability Metrics:** Frame time p50/p95/p99 (ms); GPU compute pass times via `timestamp-query` (ms); **Time-to-Convergence (TTC)** to reach $\text{FLIP} < 0.05$ after a cold load or commit; **Incremental Edit Recovery Time** (ms after moving 1 wall or 1 furniture piece); peak tracked GPU memory (MB); active storage buffer count per compute shader; and WebGL2 fallback FPS + download payload (MB).

### 6.3 Six Discriminating Experiments

| Exp | Hypothesis Tested | A vs. B Comparison | Hardware Targets | Decision Outcome |
| :--- | :--- | :--- | :--- | :--- |
| **E1** | Software WGSL BVH throughput & memory scaling | `three-mesh-bvh` (binary BVH) vs. `tinybvh` WASM $\rightarrow$ WGSL **8-wide CWBVH** on `S3` & `S5` (incoherent hemisphere rays) | Apple M1/M2 (Safari/Chrome), Intel Iris Xe (Windows Chrome), discrete mid-range GPU | Quantifies real browser MRays/s; validates whether CWBVH justifies WASM build complexity (threshold: $\ge 1.5\times$ speedup or avoiding 128 MB cap). |
| **E2** | Zero-authoring portal guiding speedup | Cosine hemisphere sampling vs. **Ureña Spherical Rectangle Opening Sampling + MIS** vs. **Bitterli SAT** on `S1` & `S5` | Same | Measures equal-time variance reduction & TTC; confirms whether Ureña+MIS suffices for analytic skies without SAT overhead. |
| **E3** | Semantic + Geometric leak prevention | Uniform `LightProbeGrid` vs. Uniform DDGI vs. **Room-Partitioned Probes + Intra-Room DDGI** on `S2` & `S3` | Same | Verifies $\text{LLI} < 10^{-4}$ across $10\,\text{cm}$ walls in `S2` while preventing leaks across imported freestanding dividers in `S3`. |
| **E4** | Canonical Surface Cache vs. Dynamic Surfels | **Paged Canonical Surface Cache (10 cm ZH3)** vs. **`webgiya`-style Dynamic Surfels** on `S1`, `S3`, `S4` | Same | Compares FLIP accuracy in architectural corners, camera-orbit cost, cold-room entry artifacts, storage buffer count, and WebGL2 exportability. |
| **E5** | Sun-scrubbing continuity & Layer 1 value | **Layer 1 CATG ($\times$ invariant AO) $\rightarrow$ Layer 2 handoff** vs. **Layer 2 Progressive Only (Alternative A)** vs. **PLR weights (Alternative C)** during $3\,\text{s}$ sun sweep on `S1` & `S2` | Same | Measures scrub lag, flicker, and pop severity on handoff; directly decides whether Layer 1 CATG (and later PLR) earns its engineering cost. |
| **E6** | Reflection cascade fidelity | Analytic sky envMap only vs. **Hi-Z SSR + Room-Aligned PCC** vs. **+ Settled Surface-Cache BVH Reflections** on `S3` & `S4` | WebGPU + WebGL2 fallback | Evaluates specular error on flat floors, doorways, and curved glossy walls; validates WebGL2 visual parity using Room-Aligned PCC. |

---

## 7. Conditional Incremental Path Toward Production

Rather than attempting a monolithic rewrite, Biskiq should follow a **gated, value-first incremental path** where every phase delivers immediate visual uplift across both WebGPU and WebGL2 and validates the assumptions of the next phase.

### Phase 0: Measurement Harness & Reference Infrastructure (Low Risk, Prerequisite)
* Stand up the 5 benchmark scenes (`S1`–`S5`) and automated offline reference renders (Mitsuba 3 / `three-gpu-pathtracer`).
* Implement GPU timestamp telemetry (when `timestamp-query` is supported), explicit VRAM allocation tracking, and FLIP/LLI automated evaluation.
* Execute **Experiment E1** (binary BVH vs. CWBVH in WGSL) and audit canonical architectural surface area ratios across real Biskiq user scenes.
* **Gate 0 $\rightarrow$ 1:** Confirm `BundleGroup`/batched draw overhead on Three.js r187 and verify WebGPU binding/memory limits across Chrome, Safari 26, and Firefox.

### Phase 1: Inexpensive High-ROI Baseline — Zero Ray Tracing Required (Immediate Production Value)
* **Visibility-Bitmask Contact AO:** Integrate `GT-VBAO` / Three.js r187 `SSGINode` (AO mode) into `builtinAOContext` (works on WebGPU and WebGL2 via TSL). Immediately grounds furniture, wall creases, and exhibitions.
* **Room-Aligned Parallax-Corrected Cubemaps (PCC):** Automatically generate per-Room proxy cubemaps from Biskiq’s canonical Room polygons + ceiling heights using r187’s cube-target `PMREM`, with smooth `Opening` blending and Hi-Z SSR on WebGPU. Immediately delivers genuine local scene reflections on **both WebGPU and WebGL2**!
* **Architectural Room-ID Masking Foundation:** Rasterize the per-Level 2D floorplan `roomId` lookup map (handling curved walls cleanly) and deploy lightweight room-bounded indirect ambient/hemisphere probes as a transitional upgrade over global hemisphere light.
* **Value Delivered:** Major perceptual leap (contact grounding + real local reflections + zero-leak room ambient variation) at low engineering cost, zero software BVH complexity, and full WebGL2 parity.

### Phase 2: Unified Optical BVH & Paged Canonical Surface Cache (Qualified Diffuse GI)
* *Conditional on Gate 0 (canonical surface ratio $\ge 40\%$ & WGSL BVH $\ge 15\,\text{M}$ rays/s).*
* Build the WebWorker/WASM TLAS/BLAS optical BVH (selecting CWBVH vs. `three-mesh-bvh` based on **E1**) indexing both architectural elements and imported glTF meshes, with explicit transmissive glass handling.
* Implement the **Paged Canonical Surface Cache** ($10\,\text{cm}$ default, $5\,\text{cm}$ high tier; SH-L1 + **ZH3** reconstruction) and **Zero-Authoring Opening Portal-Guided Progressive Tracer** (validated by **E2**), plus Junction-aware texture-space bilateral denoising.
* Deploy **Room-Partitioned Visibility-Aware Probes** (semantic `roomId` + intra-room DDGI depth moments + bilateral `Opening` transitions, validated by **E3**) for imported meshes and moving objects.
* Re-bake Room-Aligned PCCs from the GI-lit scene so reflections match indirect lighting seamlessly.
* **Gate 2 $\rightarrow$ 3:** Evaluate **E4** and **E5** (especially user tolerance of progressive-only sun scrubbing vs. CATG).

### Phase 3: Coarse Architectural Transport Graph (CATG) & Transactional Incremental Invalidation
* *Conditional on Gate 2 showing that continuous sun scrubbing / live material editing benefits materially from zero-lag multi-bounce response.*
* Implement Layer 1 **CATG** ($0.5\text{–}1.0\,\text{m}$ canonical patches + large-furniture proxy clusters, culled via the Room-Portal Visibility Graph) for sub-millisecond 60 fps sun/light/albedo scrubbing and instant infinite-bounce termination for Layer 2.
* Wire Biskiq’s transactional edit stream directly into **Semantic-Residual Invalidation**: demodulated albedo edits (zero self-invalidation), furniture support/shadow footprint dirtying, and per-Room tile/form-factor surgical invalidation.
* Add **Interior Portal Guiding** (feeding Layer 1 doorway/atrium radiance flux into Layer 2’s progressive importance sampler).

### Phase 4: Long-Term Ceiling — Prepared Visitor Delivery & Hero Specular
* **Prepared Visitor Pipeline:** Bounded publish-time convergence ($256\text{–}1024\,\text{spp}$), optional asynchronous `watlas` lightmap baking for large static imported exhibition structures, compressed directional lightmap + probe + PCC asset bundling for 60 fps **WebGPU and WebGL2** visitor playback.
* **Optional Relightable Visitor Tier:** If visitor interactive time-of-day scrubbing is a product differentiator, evaluate **Silvennoinen-Lehtinen Local Probe Reconstruction (PLR)** or **UberBake / MBD** solar basis compression at publish time.
* **Settled Glossy Surface-Cache Reflections (WebGPU High Tier):** Add 1-ray CWBVH reflection fallback on SSR misses hitting the Canonical Surface Cache (solving curved glossy walls and doorway reflections where box PCCs distort, validated by **E6**).

---

## 8. Assumptions Requiring Later Code Inspection

Because this research was conducted without repository access, the following concrete items must be verified in Biskiq’s codebase before Phase 1–2 engineering begins:

1. **Three.js r187 Rendering Path & TSL Depth:** Does Biskiq already run on Three.js r187 `WebGPURenderer` with TSL node materials and `RenderPipeline`, or does it still maintain legacy GLSL `ShaderMaterial` / `onBeforeCompile` hooks on `WebGLRenderer`? How are shared material stores structured for injecting custom indirect diffuse/specular TSL nodes?
2. **Low-Level WebGPU Compute Access:** Does Biskiq allow custom WGSL compute shaders (`ComputeNode` or raw `GPUDevice` interop with Three.js internal buffers), or is all GPU logic constrained to TSL `Fn()` compute expressions? (Raw WGSL or verified TSL compute compilation is critical for CWBVH inner-loop register efficiency.)
3. **Canonical Architectural Geometry Generation:** Do straight/curved `Walls`, `Slabs`, `Ceilings`, and `Roofs` expose deterministic, stable `(surfaceId, faceSide)` identifiers and undistorted 2D parametric coordinates across live edits, mitered `Junctions`, and `Opening` boolean cutouts? How are multi-level stairwells and atrium floor voids represented in the Room/Level topology?
4. **Scene Draw-Call Batching:** Are architectural faces rendered as hundreds/thousands of separate `THREE.Mesh` objects, or merged/instanced/`BundleGroup`-batched? (Critical given Three.js r187 `WebGPURenderer`’s measured $1.7\times$ unbatched per-mesh CPU overhead.)
5. **Shadow Map Architecture:** How are Biskiq’s dependency-driven shadow maps structured (cascaded directional maps, punctual shadow atlases)? Can Layer 1 CATG and Layer 2 NEE sample existing shadow textures directly, or is ray-traced direct NEE cleaner and faster?
6. **Transactional State & Undo/Redo Granularity:** Does the transactional edit system emit fine-grained semantic diffs (`wallMoved(wallId, oldPoly, newPoly)`, `materialChanged(matId, surfaceIds)`, `objectMoved(objId, oldSupport, newSupport)`) that can drive surgical tile/Room invalidation?
7. **Scene Composition Telemetry:** What is the empirical ratio of canonical architectural surface area vs. imported glTF triangle count and surface area across representative Biskiq user projects? (Directly governs Falsification Criterion #1.)
8. **Deployment Headers & WebGL2 Target Tier:** Does Biskiq’s hosting/embed environment permit `COOP`/`COEP` headers (affecting multi-threaded WASM `SharedArrayBuffer`), and what exact WebGL2 GPU tiers / mobile memory limits must published visitor experiences support?

---

## 9. Primary Papers, Production Precedents & Inspectable Implementations

### Foundational & Recent Academic Papers
* **Kajiya, J. T. (1986).** *The Rendering Equation.* SIGGRAPH ’86.
* **Goral, C. M., Torrance, K. E., Greenberg, D. P., & Battaile, B. (1984).** *Modeling the Interaction of Light Between Diffuse Surfaces.* SIGGRAPH ’84.
* **Teller, S. J., & Séquin, C. H. (1991).** *Visibility Preprocessing for Interactive Walkthroughs.* SIGGRAPH ’91. *(Architectural cell-and-portal visibility.)*
* **Greger, G., Shirley, P., Hubbard, P. M., & Greenberg, D. P. (1998).** *The Irradiance Volume.* IEEE CG&A.
* **Crassin, C., Neyret, F., Sainz, M., Green, S., & Eisemann, E. (2011).** *Interactive Indirect Illumination Using Voxel Cone Tracing.* Pacific Graphics 2011.
* **Lagarde, S., & Zanuttini, A. (2012).** *Local Image-based Lighting With Parallax-corrected Cubemap.* SIGGRAPH 2012 Talks.
* **Ureña, C., Fajardo, M., & King, A. (2013).** *An Area-Preserving Parametrization for Spherical Rectangles.* EGSR 2013. *(Exact solid-angle opening/portal sampling.)*
* **Bitterli, B., Novák, J., & Jarosz, W. (2015).** *Portal-Masked Environment Map Sampling.* EGSR 2015.
* **Jiménez, J., Wu, X., Pesce, A., & Jarabo, A. (2016).** *Practical Real-Time Strategies for Accurate Indirect Occlusion (GTAO).* SIGGRAPH 2016 Course.
* **Ylitie, H., Karras, T., & Laine, S. (2017).** *Efficient Incoherent Ray Traversal on GPUs Through Compressed Wide BVHs (CWBVH).* HPG 2017.
* **Silvennoinen, A., & Lehtinen, J. (2017).** *Real-Time Global Illumination by Precomputed Local Reconstruction from Sparse Radiance Probes.* SIGGRAPH Asia 2017.
* **Wächter, C., & Binder, N. (2019).** *A Fast and Robust Method for Avoiding Self-Intersection.* Ray Tracing Gems, Ch. 6.
* **Majercik, Z., Guertin, J.-P., Nowrouzezahrai, D., & McGuire, M. (2019/2021).** *Dynamic Diffuse Global Illumination with Ray-Traced Irradiance Fields* (JCGT 2019) & *Scaling Probe-Based Real-Time Dynamic Global Illumination for Production* (JCGT 2021).
* **Bitterli, B., Wyman, C., Pharr, M., Shirley, P., Lefohn, A., & Jarosz, W. (2020).** *Spatiotemporal Reservoir Resampling for Real-Time Ray Tracing with Dynamic Direct Lighting (ReSTIR).* SIGGRAPH 2020.
* **Andersson, P., Nilsson, J., Akenine-Möller, T., Oskarsson, M., Åström, K., & Fairchild, M. D. (2020).** *FLIP: A Difference Evaluator for Alternating Images.* HPG 2020.
* **Seyb, D., Sloan, P.-P., Silvennoinen, A., Iwanicki, M., & Jarosz, W. (2020).** *The Design and Evolution of the UberBake Light Baking System.* SIGGRAPH 2020.
* **Silvennoinen, A., & Sloan, P.-P. (2021).** *Moving Basis Decomposition for Precomputed Light Transport.* EGSR 2021.
* **Ouyang, Y., Liu, S., Kettunen, M., Pharr, M., & Pantaleoni, J. (2021).** *ReSTIR GI: Path Resampling for Real-Time Path Tracing.* HPG 2021.
* **Lin, D., Kettunen, M., Bitterli, B., Pantaleoni, J., Yuksel, C., & Wyman, C. (2022).** *Generalized Resampled Importance Sampling: Foundations of ReSTIR.* SIGGRAPH 2022.
* **Therrien, O., Levesque, Y., & Gilet, G. (2022/2023).** *Screen Space Indirect Lighting with Visibility Bitmask (SSILVB).* The Visual Computer / arXiv:2301.11376.
* **Weinrauch, A., Tatzgern, M., et al. (2023–2026).** *On-Surface Caches* (CGF / Eurographics / HPG 2026).
* **Roughton, T., Sloan, P.-P., Silvennoinen, A., & Iwanicki, M. (2024).** *ZH3: Quadratic Zonal Harmonics.* I3D 2024.
* **Xu, Z., Li, T.-M., Georgiev, I., Hedstrom, M., & Ramamoorthi, R. (2024).** *Residual Path Integrals for Re-Rendering.* EGSR 2024 (Best Paper).
* **Silvennoinen, A., Sloan, P.-P., et al. (2025).** *Spherical Harmonic Exponentials for Specular Global Illumination.* HPG 2025 (Best Paper).
* **Freeman, A., et al. (2026).** *3D Split Radiance Cascades.* arXiv:2607.20384 (July/Oct 2026).

### Production Engine Precedents
* **Geomerics Enlighten:** Martin, S., & Einarsson, P. (2010), *A Real-Time Radiosity Architecture for Video Games* (SIGGRAPH 2010 Course). *(Cluster radiosity + temporal bounce propagation.)*
* **Unreal Engine 5 Lumen:** Wright, D., Narkowicz, K., & Kelly, P. (2022), *Lumen: Real-Time Global Illumination in Unreal Engine 5* (SIGGRAPH 2022 Advances in Real-Time Rendering). *(Mesh Cards Surface Cache + two-level screen/world probe tracing.)*
* **EA SEED GIBS:** Halén, H., et al. (2021), *Global Illumination Based on Surfels* (SIGGRAPH 2021).
* **AMD GI-1.0 / GI-1.1 / GI-1.2:** Boissé, G., et al. (2022–2024), *GI-1.0: A Fast Scalable Two-Level Radiance Caching Scheme* (GPUOpen / Capsaicin, MIT).
* **Shapespark:** Browser-based WebGL architectural walkthrough engine proving progressive/path-traced directional lightmap viability across consumer browsers.
* **Unity Adaptive Probe Volumes (APV) & Godot 4 LightmapGI / SDFGI:** Instructive precedents for probe leak failures, virtual offsets, and voxel/SDF interior artifacts.

### Inspectable Open-Source Implementations
* **`gkjohnson/three-mesh-bvh`** (MIT) & **`gkjohnson/three-gpu-pathtracer`** (MIT) — Three.js BVH + WebGPU compute tracing and progressive path-tracing reference.
* **`jbikker/tinybvh`** (MIT) — Header-only C++ SAH/CWBVH/TLAS builder ideal for WASM compilation.
* **`GPUOpen-LibrariesAndSDKs/Capsaicin`** (MIT) — AMD GI-1.0/1.1/1.2 reference shaders.
* **`EmbarkStudios/kajiya`** (MIT / Apache-2.0) — Production-grade world-space irradiance cache + ReSTIR GI + reflection pipeline.
* **`bevyengine/bevy` (`bevy_solari`)** (MIT / Apache-2.0) — Modern Rust/WGPU world-space spatial hash cache + ReSTIR implementation (using WGSL!).
* **`jure/webgiya`** (Jan 2026) — Inspectable Three.js + WebGPU compute surfel GI experiment exposing exact WebGPU storage-buffer and BVH constraints.
* **`toji/watlas`** (MIT) — WebAssembly `xatlas` UV unwrapper for optional publish-time static mesh lightmapping.
* **`mrdoob/three.js` (r187)** (MIT) — Native `WebGPURenderer`, TSL, `SSGINode`, `LightProbeGrid`, `PMREMGenerator` cube targets, and `BundleGroup`.