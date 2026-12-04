# ARCH-GI: Independent Adversarial Technical Review & Refined Architecture

---

## Executive Verdict

The original *Architecture-Aware Light Transport for Biskiq* report correctly diagnoses the browser operating regime—no standardized WebGPU hardware ray tracing, tight binding/memory ceilings, view-independent architectural dominance, and transactional authoring workflows—and rightly rejects cloning AAA screen-space/hardware-RT pipelines (Lumen, GI-1.0, ReSTIR PT).

However, rigorous mathematical, algorithmic, and empirical auditing reveals that **several core mechanisms of ARCH-GI are mathematically incorrect, severely under-budgeted, or structurally over-complicated**:

1. **Transactional optical invalidation is non-conservative:** Bounding invalidation by room adjacency and direct Room-Portal sightlines fails across multi-room chains. In an exact 3D 4-room Z-gallery with **strictly zero direct sightline** between Room 0 and Rooms 2–3, darkening Room 0’s floor ($\rho: 0.65 \to 0.10$) reduces mean radiosity in Room 2 and Room 3 by **$-82.9\%$**.
2. **Albedo demodulation does not prevent self-invalidation:** Changing a flat floor’s albedo ($\rho: 0.15 \to 0.75$) in a realistic white gallery ($8 \times 6 \times 3.5\,\text{m}$) increases the floor’s *own* indirect irradiance by **$+327.0\%$** ($+90.6\%$ under diffuse sky) and total incident irradiance by **$+57.1\%$** via multi-bounce return feedback ($S \to \bar{S} \to S$).
3. **2–4 Jacobi bounces fail badly in bright architectural interiors:** In a white museum gallery ($\rho(\mathbf{P}\mathbf{F}) \approx 0.79$), 4 Jacobi iterations leave **19.6% global error**, **87.0% error in Room 2**, and **97.8% error in Room 3**.
4. **Memory budgets were understated by $6\times\text{–}13\times$:** Flat $0.5\,\text{m}$ CATG matrices explode as $O(N_{\text{room}}^2)$ inside rooms (**$138.8\,\text{MB}$** vs. claimed $10.6\,\text{MB}$ on the 20-room benchmark). Full authoring surface-cache memory with true FP32 accumulation, denoiser scratch, and tile gutters is **$120\,\text{B/texel}$** (**$95.3\,\text{MB}$ @ $10\,\text{cm}$**, **$381.0\,\text{MB}$ @ $5\,\text{cm}$**), not $16\,\text{B/texel}$.
5. **Directional encoding (ZH3) was misstated:** Hallucinated ZH3 requires full RGB L1 SH (**12 floats = $24\,\text{B/texel}$ FP16**), and Stored ZH3 requires **15 floats ($30\text{–}32\,\text{B/texel}$)**—neither fits in $16\,\text{B/texel}$ (which fits only MonoSH/AHD, introducing either chromatic loss or nonlinear filtering overshoot).
6. **Multiple citations, software-BVH extrapolations, and WebGPU/Three.js claims contain factual errors** (including a non-existent HPG 2026 paper, omitted Three.js r187 `LightMapper`, overstated WebGPU `subgroups` and Chrome 146 compatibility-mode support, and December 2026 browser benchmarks where `three-mesh-bvh` outperformed `tinybvh` on Bistro Interior).

**Bottom Line:** Architectural semantics, retained geometry, and transactional editing *do* confer an order-of-magnitude computational advantage over geometry-agnostic GI—**provided the architecture is rebuilt around exact residual linear algebra, a unified multiresolution tile-mip hierarchy (`H-ARCH`), Two-Level Room-Galerkin Preconditioned CG, zero-separate-pass form-factor harvesting, and bounded active-tile memory**.

---

## 1. Findings Against Original ARCH-GI, Ranked by Consequence

| Rank | Severity | Area | Original ARCH-GI Claim | Adversarial Finding |
| :---: | :---: | :--- | :--- | :--- |
| **F1** | **Critical** | **CATG Scaling & Memory** | $0.5\,\text{m}$ CATG uses $2.64\,\text{MB}$ (Mid Wing) / $10.6\,\text{MB}$ (Large Exh) and $<0.2\,\text{ms}$ per bounce. | **Underestimated by $11\times\text{–}13\times$.** Intra-room patch visibility is dense ($\sim 70\text{–}80\%$ of $N_{\text{room}}$). $21{,}600$ patches ($\sim 1{,}080$/room) yield $\sim 18.2\text{M}$ nonzeros = **$138.8\,\text{MB}$ (8B CSR)**, alone exceeding WebGPU’s `128 MB` minimum binding limit and requiring $5.5\text{M}\text{–}18.2\text{M}$ rays to construct. Claimed numbers implicitly capped rows at $\sim 64$ entries, dropping $>90\%$ of intra-room energy. |
| **F2** | **Critical** | **Authoring Cache VRAM & Gutters** | Surface cache is $16\,\text{MB}$ @ $10\,\text{cm}$ / $64\,\text{MB}$ @ $5\,\text{cm}$ ($16\,\text{B/texel}$, $+25\%$ overhead, 1-texel gutter). | **Underestimated by $\sim 6\times$.** Progressive tracing requires FP32 accumulation ($48\,\text{B}$ SH-L1 + $16\,\text{B}$ variance/spp) because FP16 stalls by $\sim 256\,\text{spp}$ [Measured: Three.js r187 `LightMapper`]. Including FP16 display ($24\,\text{B}$), denoiser scratch ($24\,\text{B}$), AO/metadata ($8\,\text{B}$), and true $16\times 16$ gutter+boundary overhead ($+54\%$, or worse with 2–3 texel gutters needed for bilinear/denoiser bleed), authoring cache hits **$95.3\,\text{MB}$ (@$10\,\text{cm}$) / $381.0\,\text{MB}$ (@$5\,\text{cm}$)**. |
| **F3** | **Critical** | **Transactional Invalidation** | Invalidate only edited Room + portal-adjacent Rooms / Room-Portal visibility cone (§3.1 #4). | **Mathematically non-conservative.** Direct PVS does not bound multi-bounce transport. In an exact 4-room Z-gallery with **zero direct sightlines** between Room 0 and Rooms 2–3, editing Room 0’s floor albedo changes Room 2 and Room 3 radiance by **$-82.9\%$** ($>2.5$ stops under eye adaptation). |
| **F4** | **High** | **Radiosity Convergence** | Spectral radius $<1$ guarantees rapid convergence in 2–4 Jacobi iterations. | **Fails in bright architectural interiors.** White galleries ($\rho = 0.80\text{–}0.88$) yield $\rho(\mathbf{P}\mathbf{F}) \approx 0.78\text{–}0.85$. At 4 Jacobi bounces, global error is **20.1%**, Room 2 is **87.0%**, and Room 3 is **97.8%**. Reaching $<2\%$ error requires $17\text{–}25+$ Jacobi iterations. |
| **F5** | **High** | **Coarse-to-Fine Coupling** | Layer 1 CATG serves directly as ray-termination cache for Layer 2; scrub blends CATG $\to$ Layer 2. | **Unspecified radiometry causes bias, double counting, and energy holes:** (a) reading total coarse radiosity smears direct sunlight and incurs **$-41.3\%$ albedo-irradiance correlation bias** ($\overline{\rho E} \ne \bar{\rho}\bar{E}$); (b) evaluating direct light at hit $\mathbf{y}$ while reading full CATG $B_j$ double-counts bounce 1; (c) termination for small unpatched furniture ($<1.5\,\text{m}^2$) is completely undefined. |
| **F6** | **High** | **Albedo Demodulation** | Changing wall/floor paint updates appearance with *"zero invalidation of its own incoming irradiance."* | **False via multi-bounce self-feedback.** In an exact $8\times 6\times 3.5\,\text{m}$ gallery, raising floor albedo ($0.15 \to 0.75$) raises the floor’s *own* indirect irradiance by **$+327.0\%$** and total irradiance by **$+57.1\%$** (return gain $w_S = 0.6061$). Concave curved walls self-couple on bounce 1. |
| **F7** | **High** | **Software BVH Throughput & Memory** | CWBVH halves total BVH+geometry memory ($134.6 \to 67.3\,\text{MB}$) and delivers $1.9\text{–}2.1\times$ speedup; iGPU TTC $1\text{–}4\,\text{s}$. | **Category error & optimistic iGPU projection.** Ylitie et al.’s $35\text{–}60\%$ reduction applies to *BVH nodes only*, not vertices/attributes (real total indexed cut $\approx 31\%$; unindexed TinyBVH CWBVH is actually **$114.2\,\text{MB}$** on 1.26M tris!). In cooled Dec 2026 WebGPU benchmarks (`pmndrs/gi`), `three-mesh-bvh` beat `tinybvh` on Bistro Interior ($82$ vs. $60\,\text{MRays/s}$). Accounting for $2.5$ rays/sample + shading + raster bandwidth contention, Intel Iris Xe 64-spp TTC on Mid Wing @$10\,\text{cm}$ is **$6.7\text{–}13.4\,\text{s}$** ($49\text{–}99\,\text{s}$ on Large Exh), not $1\text{–}4\,\text{s}$. |
| **F8** | **Med–High** | **Directional Encoding (ZH3)** | Packs "ZH3" into 2 `RGBA16F` ($16\,\text{B/texel}$); omits hemispherical basis issues. | **Misreads Roughton et al. (I3D 2024).** Stored ZH3 needs **15 floats** ($30\text{–}32\,\text{B}$ FP16); Hallucinated ZH3 needs **12 floats** (full RGB L1 SH = **$24\,\text{B}$** in 3 `RGBA16F`). $16\,\text{B/texel}$ holds only MonoSH (loses colored directional contrast) or AHD (causes nonlinear bilinear overshoot per Roughton et al. ATVI-TR-24-01). |
| **F9** | **Medium** | **Citation, API & Platform Inaccuracies** | Claims HPG 2026 OSC paper, universal WebGPU subgroups, D3D11 Chrome 146 compat mode; misses r187 `LightMapper` and classical incremental radiosity prior art. | **Verified errors (Section 5):** No HPG 2026 OSC paper (actual: Tatzgern et al. HPG 2024); `subgroups` is Chrome/Edge-only (not Safari/Firefox); Chrome 146 compat mode launched for Android GLES 3.1 (D3D11 exploratory); `three-gtvbao` & `webgiya` are verified **MIT**; `bevy_solari` requires native HW RT, not browser WebGPU. |

---

## 2. Corrected Mathematical and Computational Models

### 2.1 Transactional Optical Invalidation as Exact Residual Transport

Let a discrete diffuse transport system (at patch or tile resolution) satisfy the steady-state radiosity equation:
$$(\mathbf{I} - \mathbf{T})\mathbf{B} = \mathbf{E}_0, \qquad \mathbf{T} = \mathbf{P}\mathbf{F}$$
where $\mathbf{P} = \operatorname{diag}(\rho_1, \dots, \rho_N)$ with $0 \le \rho_i \le \rho_{\max} < 1$, $\mathbf{F}$ is the geometric form-factor matrix satisfying reciprocity $A_i F_{ij} = A_j F_{ji}$ and sub-stochasticity $\sum_j F_{ij} \le 1$, and $\mathbf{E}_0 = \mathbf{E}_{\text{emit}} + \mathbf{P}\mathbf{E}_{\text{dir}}$ is direct outgoing radiosity.

#### Counterexample Refuting Room-Adjacency & Direct-PVS Invalidation [Analytical — Verified Numerically]
Construct an exact 3D **4-room Z-gallery** ($R_0, R_1, R_2, R_3$, each $8 \times 6 \times 3.5\,\text{m}$, $N = 196$ patches, exact reciprocity $\|\mathbf{D}_A\mathbf{F} - (\mathbf{D}_A\mathbf{F})^T\|_\infty < 10^{-15}$) with staggered $2 \times 3.5\,\text{m}$ doorways ($R_0 \leftrightarrow R_1$ at $x=8, y\in[0,2]$; $R_1 \leftrightarrow R_2$ at $y=6, x\in[8,10]$; $R_2 \leftrightarrow R_3$ at $x=16, y\in[10,12]$) and white museum finishes ($\rho_{\text{wall}}=0.82$, $\rho_{\text{ceil}}=0.88$, $\rho_{\text{floor}}=0.65$). Direct geometric visibility counts between rooms are:
$$\text{nnz}(\mathbf{F}_{R_0, R_1}) = 540, \qquad \mathbf{nnz}(\mathbf{F}_{R_0, R_2}) = \mathbf{0}, \qquad \mathbf{nnz}(\mathbf{F}_{R_0, R_3}) = \mathbf{0}.$$
Thus $R_2$ and $R_3$ lie **strictly outside** both the room-adjacency neighborhood and the Room-Portal PVS cone of $R_0$. Now commit a single material edit inside $R_0$—darkening only $R_0$’s floor from pale stone ($\rho = 0.65$) to charcoal ($\rho = 0.10$):

| Room | Topological Hop Distance | Direct PVS Pairs with $R_0$ | Mean Outgoing Radiosity $B_{\text{old}} \to B_{\text{new}}$ | Relative Error if Not Invalidated |
| :--- | :---: | :---: | :---: | :---: |
| **$R_0$** (edited) | 0 | 2,032 | $15.052 \to 2.178$ | **$-85.5\%$** |
| **$R_1$** (adjacent) | 1 | 540 | $0.9997 \to 0.1715$ | **$-82.8\%$** |
| **$R_2$** (non-adjacent) | 2 | **0** | $0.0840 \to 0.0144$ | **$-82.9\%$** ($5.8\times$ too bright!) |
| **$R_3$** (3 hops away) | 3 | **0** | $0.0070 \to 0.0012$ | **$-82.9\%$** ($5.9\times$ too bright!) |

Because human vision and auto-exposure operate logarithmically (Weber contrast), entering $R_2$ or $R_3$ after editing $R_0$ exposes a $>2.5$-stop radiometric error. Any invalidation strategy truncated by room-hop count or direct-sightline PVS is therefore **unboundedly wrong** in relative luminance whenever an upstream room is the dominant light source for a downstream chain.

#### Exact Residual Transport Equation & Conservative Error Bounds [Analytical]
Suppose a transaction perturbs direct light $\mathbf{E}_0' = \mathbf{E}_0 + \Delta\mathbf{E}_0$, reflectance $\mathbf{P}' = \mathbf{P} + \Delta\mathbf{P}$, and/or geometry/visibility $\mathbf{F}' = \mathbf{F} + \Delta\mathbf{F}$, giving $\mathbf{T}' = \mathbf{P}'\mathbf{F}' = \mathbf{T} + \Delta\mathbf{T}$ where $\Delta\mathbf{T} = \Delta\mathbf{P}\,\mathbf{F} + \mathbf{P}'\,\Delta\mathbf{F}$. Let $\mathbf{B}' = \mathbf{B} + \Delta\mathbf{B}$. Subtracting $(\mathbf{I}-\mathbf{T})\mathbf{B} = \mathbf{E}_0$ from $(\mathbf{I}-\mathbf{T}')(\mathbf{B}+\Delta\mathbf{B}) = \mathbf{E}_0'$ yields the **Exact Residual Transport Equation**:
$$(\mathbf{I} - \mathbf{T}')\,\Delta\mathbf{B} = \mathbf{r}_0, \qquad \mathbf{r}_0 \triangleq \Delta\mathbf{E}_0 + \Delta\mathbf{P}\,(\mathbf{F}\mathbf{B}) + \mathbf{P}'\,(\Delta\mathbf{F}\,\mathbf{B}).$$
Crucially:
1. **Strict Sparsity of the Initial Residual $\mathbf{r}_0$:**
   - Under a **direct light edit** ($\Delta\mathbf{P} = \Delta\mathbf{F} = \mathbf{0}$): $\operatorname{supp}(\mathbf{r}_0) = \operatorname{supp}(\Delta\mathbf{E}_0)$.
   - Under a **material albedo edit** ($\Delta\mathbf{F} = \mathbf{0}$): $\operatorname{supp}(\mathbf{r}_0) \subseteq \mathcal{S}_{\text{mat}}$ (strictly the edited patches—e.g., 12 of 196 patches in the Z-gallery!).
   - Under a **localized occluder move** (from volume $\mathcal{V}_{\text{old}}$ to $\mathcal{V}_{\text{new}}$): $\Delta F_{ij} \ne 0$ *only* for patch pairs $(i,j)$ whose connecting shaft intersects $\mathcal{V}_{\text{old}} \cup \mathcal{V}_{\text{new}}$.
2. **Exact *A Posteriori* Stopping Guarantee:** Because $\|\mathbf{T}'\|_\infty = \max_i \rho'_i \sum_j F'_{ij} \le \rho_{\max} < 1$, for any approximate residual iterate $\Delta\mathbf{B}^{(k)}$ with algebraic defect $\mathbf{r}^{(k)} = \mathbf{r}_0 - (\mathbf{I}-\mathbf{T}')\Delta\mathbf{B}^{(k)}$, the Neumann series $(\mathbf{I}-\mathbf{T}')^{-1} = \sum_{m=0}^\infty (\mathbf{T}')^m$ proves:
   $$\|\Delta\mathbf{B} - \Delta\mathbf{B}^{(k)}\|_\infty = \|(\mathbf{I}-\mathbf{T}')^{-1}\mathbf{r}^{(k)}\|_\infty \le \frac{\|\mathbf{r}^{(k)}\|_\infty}{1 - \rho_{\max}}.$$
   Even tighter **per-room / per-node stopping** is achieved via **signed residual shooting (prioritized Southwell relaxation)**: maintain a priority queue of coarse nodes with $|\Delta\Phi_i| = A_i |r_i| > \epsilon$, shooting signed energy (positive or negative) along outgoing sparse links $F'_{ji}$ until the remaining unshot energy bound satisfies $\frac{\max_i |r_i^{(k)}|}{1-\rho_{\max}} < \epsilon_{\text{abs}}$ *and* the relative room bound satisfies $\frac{|r_i^{(k)}|}{(1-\rho_{\max})\max(B_i, \epsilon_{\text{vis}})} < \tau_{\text{rel}}$.
3. **Error-Bounded Fine-Tile Invalidation Rule:** Because the coarse solver propagates $\Delta\mathbf{B}^{\text{coarse}}$ across arbitrarily many hops in $<0.5\,\text{ms}$, fine progressive surface-cache tiles $I$ are flagged for re-tracing **if and only if** either:
   - **Direct/Visibility Change:** $I$ lies in $\operatorname{supp}(\Delta\mathbf{E}_0) \cup \operatorname{supp}(\Delta\mathbf{F})$, **or**
   - **Perceptual Multi-Bounce Threshold:** The converged coarse incident irradiance change violates Weber contrast:
     $$\frac{|\Delta E_{\text{ind}, I}^{\text{coarse}}|}{\max\!\big(E_{\text{dir}, I} + E_{\text{ind}, I},\; \epsilon_{\text{eye}}\big)} > \tau_{\text{weber}} \qquad (\text{e.g., } \tau_{\text{weber}} = 0.02).$$
   This rule is **globally conservative across arbitrary room chains** while leaving unaffected wings (where $|\Delta E|/E \le \tau_{\text{weber}}$) completely untouched at zero fine-tracing cost.

---

### 2.2 Albedo Demodulation: Exact Self-Feedback & What Is Truly Invariant

Expressing the radiosity system directly in **total incident irradiance** $\mathbf{E} = \mathbf{E}_{\text{dir}} + \mathbf{F}\mathbf{B}$ (with $\mathbf{B} = \mathbf{P}\mathbf{E}$ for non-emissive opaque surfaces) yields:
$$(\mathbf{I} - \mathbf{F}\mathbf{P})\,\mathbf{E} = \mathbf{E}_{\text{dir}}.$$
Now perturb the albedo of a single canonical surface $S$ by $\Delta\rho_S$, i.e., $\mathbf{P}' = \mathbf{P} + \Delta\rho_S \mathbf{e}_S \mathbf{e}_S^T$ (rank-1 update for a uniform patch/face). By the **Sherman-Morrison formula** (verified numerically to $3.55 \times 10^{-15}$):
$$\mathbf{E}' = \mathbf{E} + \frac{\Delta\rho_S\, E_S}{1 - \Delta\rho_S\, w_S}\,\mathbf{w}, \qquad \mathbf{w} = (\mathbf{I} - \mathbf{F}\mathbf{P})^{-1}\mathbf{F}\mathbf{e}_S.$$
Evaluating the $S$-th component gives the exact relative change in **$S$’s own incident irradiance**:
$$\frac{E'_S - E_S}{E_S} = \frac{\Delta\rho_S\, w_S}{1 - \Delta\rho_S\, w_S}, \qquad w_S = \big[(\mathbf{I}-\mathbf{F}\mathbf{P})^{-1}\mathbf{F}\big]_{SS} = \underbrace{F_{SS}}_{\text{1-bounce (curved)}} + \underbrace{\sum_{j \ne S} F_{Sj}\rho_j F_{jS}}_{\text{2-bounce return}} + O(\rho^2).$$

#### Quantitative Counterexample [Analytical — Exact Box Form Factors]
For an $8 \times 6 \times 3.5\,\text{m}$ gallery (exact Nusselt/analytic rectangular form factors, walls $\rho=0.80$, ceiling $\rho=0.85$, $5\,\text{m}^2$ west window, sunlit floor $E_{\text{dir},0}=10.0$):
- The flat floor has $F_{00} = 0$, yet its multi-bounce return gain is **$w_0 = 0.6061$**.
- Changing *only* the floor’s albedo from dark wood ($\rho_0 = 0.15$) to pale stone ($\rho_0' = 0.75$, $\Delta\rho_0 = +0.60$) multiplies the floor’s own incident irradiance by $(1 - 0.60 \times 0.6061)^{-1} = \mathbf{1.5715\times}$:
  - Floor’s **own indirect irradiance** jumps from $2.118 \to 9.043$ (**$+327.0\%$**; **$+90.6\%$** even under uniform diffuse sky!).
  - Floor’s **own total irradiance** jumps from $12.118 \to 19.043$ (**$+57.1\%$**).

#### Strict Partition of Invariance Under Material Albedo Edits
| Strictly Invariant (100% Reusable) | **NOT** Invariant (Must Update) |
| :--- | :--- |
| Geometric visibility $V(\mathbf{x},\mathbf{y})$ and optical BVH | Incident indirect irradiance $E_{\text{ind}}(\mathbf{x})$ on facing surfaces **AND on the edited surface itself** |
| Form-factor operator $\mathbf{F}$ and harvested ray-hit transport links | Outgoing radiosity $\mathbf{B} = \mathbf{P}\mathbf{E}$ everywhere reachable above $\tau_{\text{weber}}$ |
| Direct incident irradiance $\mathbf{E}_{\text{dir}}(\mathbf{x})$ and direct shadow maps | Interior doorway/portal guiding flux weights (depend on adjacent room radiance) |
| Geometric AO, bent normals, and exterior sky portal solid angles | Room-aligned PCC reflection maps (capture outgoing $\rho E$ of walls/floors) |

*Design implication:* Storing demodulated irradiance $E_{\text{ind}}$ in the surface cache **is still valuable** because (1) fine texture-detail albedo edits ($\rho(\mathbf{x})$ within a material texture) immediately reflect high-frequency reflectance changes without re-baking texture resolution, and (2) during live slider dragging, the exact multi-bounce feedback $\Delta\mathbf{E}$ is solved instantly on the **completely unchanged** operator $\mathbf{F}$!

---

### 2.3 Coarse-to-Fine Coupling Without Bias, Energy Loss, or Double Counting

Let a fine surface-cache texel $\mathbf{x}$ gather incoming radiance along ray $\omega \in \Omega^+(\mathbf{x})$ hitting surface point $\mathbf{y} = \mathcal{R}(\mathbf{x}, \omega)$. The exact diffuse rendering equation decomposes cleanly into direct and indirect components at the hit point:
$$L_i(\mathbf{x}, \omega) = L_e(\mathbf{y}, -\omega) + \underbrace{\frac{\rho(\mathbf{y})}{\pi}\,E_{\text{dir}}(\mathbf{y})}_{\text{Exact Bounce-1 Direct}} + \underbrace{\frac{\rho(\mathbf{y})}{\pi}\,E_{\text{ind}}(\mathbf{y})}_{\text{Bounce } \ge 2 \text{ Indirect}}.$$

#### Three Radiometric Bugs in Original ARCH-GI
1. **Albedo-Irradiance Correlation Bias:** If a coarse patch $J$ stores patch-averaged $\bar{\rho}_J$ and $\bar{E}_{\text{dir}, J}$ separately and computes $B_J = \bar{\rho}_J \bar{E}_{\text{dir}, J}$, then any patch spanning a shadow boundary or material seam (e.g., half sunlit pale stone $\rho=0.80, E=20$; half shadowed dark rug $\rho=0.10, E=1$) computes $\bar{\rho}\bar{E} = 0.45 \times 10.5 = 4.725$ instead of true $\overline{\rho E} = 8.050$ — a **$-41.3\%$ energy error**!
   - *Fix:* Coarse direct exitance MUST be computed as the area average of the fine product $E_{0, J} = \frac{1}{A_J}\sum_{q \in J} A_q\,\rho_q\,E_{\text{dir}, q}$ (or stratified Monte Carlo samples multiplying $\rho(\mathbf{y}) E_{\text{dir}}(\mathbf{y})$ *before* averaging).
2. **Direct Smearing & Double Counting:** Reading total CATG outgoing radiosity $B_J^{\text{CATG}}/\pi$ at hit $\mathbf{y}$ smears sharp sunlight patches across $0.5\text{–}1.0\,\text{m}$ and double-counts bounce 1 if direct NEE is also evaluated at $\mathbf{y}$.
   - *Fix:* Strict separation of stored radiometric quantities:
     - **Coarse nodes** store **indirect-only incident irradiance** $E_{\text{ind}, J}^{\text{coarse}} = (\mathbf{F}\mathbf{B}^{\text{coarse}})_J$ (demodulated, units $\text{W}\cdot\text{m}^{-2}$ / lux) *separately* from direct exitance $E_{0,J}$.
     - **Fine gather rays** hitting $\mathbf{y}$ ALWAYS evaluate exact emission $L_e(\mathbf{y})$ and exact fine direct lighting $\frac{\rho(\mathbf{y})}{\pi}E_{\text{dir}}(\mathbf{y})$ (via shadow ray or shadow map) using exact hit albedo $\rho(\mathbf{y})$, then add $\frac{\rho(\mathbf{y})}{\pi}E_{\text{ind}}^{\text{term}}(\mathbf{y})$.
3. **Undefined Furniture Termination Contract:** Original ARCH-GI gave small imported meshes ($<1.5\,\text{m}^2$) neither canonical surface tiles nor CATG patches. Dropping $E_{\text{ind}}^{\text{term}}$ on furniture hits systematically darkens interiors containing furniture.
   - *Fix — Unified Termination Hierarchy:* At any hit $\mathbf{y}$:
     $$E_{\text{ind}}^{\text{term}}(\mathbf{y}) = \begin{cases} E_{\text{ind}}^{\text{fine}}(\mathbf{y}, \mathbf{n}_y) & \text{if } \mathbf{y} \text{ has a charted surface tile with } N_{\text{spp}} \ge N_{\text{valid}}, \\ E_{\text{ind}, J}^{\text{coarse}} & \text{if } \mathbf{y} \text{ has a charted tile that is cold/dirty (parent mip } J\text{)}, \\ E_{\text{ind}}^{\text{probe}}(\mathbf{y}, \mathbf{n}_y) & \text{if } \mathbf{y} \text{ hits an unchartable/small imported mesh.} \end{cases}$$

#### Eliminating Coarse-to-Fine Bias Asymptotically (Progressive Feedback + Control-Variate Scrubbing)
Once fine tiles accumulate $\ge N_{\text{valid}}$ samples (e.g., $16\,\text{spp}$), terminating rays on the **fine cache’s own previous converged indirect irradiance** $E_{\text{ind}}^{\text{fine}}(\mathbf{y})$ implements progressive multi-bounce radiosity-assisted final gather—so **all coarse spatial approximation bias vanishes** at settled equilibrium!
During **continuous sun/albedo scrubbing** starting from a settled state $\mathbf{E}_{\text{ind}}^{\text{settled}}$, avoid popping by applying the coarse solver strictly as a **residual control variate** over fine tiles $p \in I$:
$$E_{\text{ind}}^{\text{scrub}}(p) = \operatorname{lerp}\!\Big(\max\big(0,\, E_{\text{ind}}^{\text{settled}}(p) + \text{AO}_{\text{geo}}(p)\,\Delta E_{\text{ind}, I}^{\text{coarse}}\big),\; \text{AO}_{\text{geo}}(p)\,E_{\text{ind}, I}^{\text{coarse, new}},\; \gamma_I\Big)$$
where $\gamma_I = \operatorname{smoothstep}\!\big(0.3,\, 1.5,\, |\Delta E_{\text{ind}, I}^{\text{coarse}}| / \max(E_{\text{ind}, I}^{\text{coarse, old}}, \epsilon)\big)$ keeps exact fine indirect shadows intact for small-to-moderate scrub shifts while preventing stale shadow ghosts under large lighting shifts (e.g., $90^\circ$ sun rotation). When scrubbing pauses ($>80\,\text{ms}$), the fine tracer smoothly blends from $E_{\text{ind}}^{\text{scrub}}(p)$ to newly gathered fine samples without a single-frame pop.

---

### 2.4 Radiosity Convergence & Two-Level Room-Galerkin PCG

#### Why 2–4 Jacobi Iterations Fail [Analytical — Exact Verification]
For an interior room of average albedo $\bar{\rho}$ and sky-escape fraction $f_{\text{open}}$, the dominant eigenvalue of $\mathbf{T} = \mathbf{P}\mathbf{F}$ satisfies $\lambda_1 \approx \bar{\rho}(1 - f_{\text{open}})$. In white museum/gallery architecture ($\bar{\rho} \approx 0.80\text{–}0.85$, $f_{\text{open}} \approx 0.03\text{–}0.08$), $\lambda_1 \in [0.75, 0.83]$. Starting from direct light ($\mathbf{B}^{(0)} = \mathbf{E}_0$), $k$ Jacobi iterations leave relative tail error $\approx \lambda_1^{k+1}$:
- At $\lambda_1 = 0.80$: $k=2 \implies \mathbf{51.2\%}$ missing energy; $k=4 \implies \mathbf{32.8\%}$ missing energy; $<2\%$ requires $k \ge 17$.
- Across a multi-room chain of $m$ rooms, $k < m$ Jacobi iterations **physically cannot transmit bounce light to room $m$**.

#### Symmetrized SPD Formulation & Architectural Two-Level Galerkin Preconditioning [Original Synthesis]
Restrict to opaque patches ($\rho_i > 0$; fixed emissive/window patches are folded into $\mathbf{E}_{\text{rhs}}$). Exploiting physical reciprocity $\mathbf{S} = \mathbf{D}_A \mathbf{F} = \mathbf{S}^T$, substitute $\mathbf{x} = \mathbf{D}_{\sqrt{A/\rho}}\mathbf{B}$ to obtain the **strictly Symmetric Positive Definite (SPD)** linear system:
$$\mathbf{M}\mathbf{x} = \mathbf{b}, \qquad \mathbf{M} = \mathbf{I} - \mathbf{K}, \qquad \mathbf{K} = \mathbf{D}_{\sqrt{\rho/A}}\,\mathbf{S}\,\mathbf{D}_{\sqrt{\rho/A}} = \mathbf{K}^T, \qquad \mathbf{b} = \mathbf{D}_{\sqrt{A/\rho}}\,\mathbf{E}_{\text{rhs}}.$$
Because $\mathbf{K}$ is symmetric and similar to $\mathbf{P}\mathbf{F}$, $\|\mathbf{K}\|_2 = \rho(\mathbf{P}\mathbf{F}) \le \rho_{\max} < 1$, proving $\lambda(\mathbf{M}) \subset [1-\rho_{\max},\, 1+\rho_{\max}]$ and $\mathbf{M} \succ 0$.

Now exploit **Biskiq’s architectural topology as the physically optimal Algebraic Multigrid (AMG) aggregation**:
- Because intra-room coupling is strong and cross-portal coupling is weak, the slow near-nullspace eigenvectors of $\mathbf{M}$ ($\lambda \approx 1-\rho_{\max}$) are **piecewise-constant per `Room`** (or per canonical `Surface`).
- Construct the orthonormal prolongation matrix $\mathbf{P}_c \in \mathbb{R}^{N \times R}$ (where $R$ is the number of Rooms, e.g., $R = 4\text{–}20$; or canonical Surfaces, $R_s \approx 6R$) with column $r$ supported on room $r$ and entries proportional to $\sqrt{A_i \rho_i}$, and form the tiny dense Galerkin coarse operator:
  $$\mathbf{M}_c = \mathbf{P}_c^T \mathbf{M} \mathbf{P}_c \in \mathbb{R}^{R \times R} \quad (\text{exact Cholesky solve in } <5\,\mu\text{s}!).$$
- Apply **Preconditioned Conjugate Gradient (PCG)** with the strictly SPD orthogonal two-level preconditioner (costing **1 SpMV/iteration**, identical to Jacobi!):
  $$\mathbf{Z} = (\mathbf{I} - \mathbf{P}_c\mathbf{P}_c^T) + \mathbf{P}_c\mathbf{M}_c^{-1}\mathbf{P}_c^T.$$

#### Exact Numerical Verification on the 4-Room Z-Gallery ($\rho(\mathbf{P}\mathbf{F}) = 0.7853$) [Analytical]
| Iteration ($k$ SpMVs) | Jacobi (Global / R2 / R3) | Gauss-Seidel (Global / R2 / R3) | Unprecond. CG (Global / R2 / R3) | **Orth. Room-Galerkin PCG** ($4\times 4$ coarse) | **Orth. Surface-Galerkin PCG** ($24\times 24$ coarse) |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **1** | 48.92% / 99.43% / 100.0% | 40.56% / 87.62% / 76.89%\* | 36.48% / 95.55% / 78.97%\* | 20.88% / 66.64% / 157.7% | 18.99% / 66.37% / 147.3% |
| **2** | 36.32% / 97.38% / 99.86% | 22.61% / 72.59% / 64.40%\* | 12.02% / 87.15% / 67.02%\* | 6.28% / 26.78% / 50.64% | 3.89% / 31.49% / 68.57% |
| **4** | 20.09% / 86.99% / 97.77% | 7.19% / 42.79% / 41.51%\* | 2.05% / 59.44% / 52.36%\* | **0.21% / 4.77% / 18.13%** | **0.13% / 1.58% / 7.71%** |
| **6** | 11.24% / 71.82% / 91.50% | 2.36% / 22.13% / 24.30%\* | 0.35% / 22.92% / 31.16%\* | **0.01% / 0.59% / 2.23%** | **0.01% / 0.19% / 0.47%** |
| **10** | 3.59% / 41.74% / 69.15% | 0.27% / 4.75% / 6.72%\* | 0.01% / 0.47% / 5.13%\* | **0.00% / 0.00% / 0.02%** | **0.00% / 0.00% / 0.00%** |

*(\*GS and unpreconditioned CG columns are from the aligned-doorway enfilade, which is strictly easier than the staggered Z-gallery; all other columns are the harder staggered Z-gallery.)*

**Key numerical results:**
- Orthogonal Surface-Galerkin PCG reduces $\kappa(\mathbf{M})$ from $6.39 \to 2.53$ and achieves **$155\times$ lower global error at 4 iterations** (**0.13%** vs. **20.09%**) and **$<0.5\%$ error across every room at 6 iterations** (including a $2{,}000\times$-dimmer Room 3!).
- **When 2–4 iterations ARE sufficient:** Warm-started continuous scrubbing (where $\mathbf{x}^{(0)} = \mathbf{x}_{t-\Delta t}$ already sits within $2\text{–}5\%$ of $\mathbf{x}_t$) converges to $<0.1\%$ in **1–2 Surface-Galerkin PCG iterations**. Cold starts or discrete switches (lamp toggle, material jump) require **4–6 PCG iterations**—still $<0.4\,\text{ms}$ on the unified parent-tile graph!

---

### 2.5 Semantic Visibility: Conservative vs. Non-Conservative Restrictions

| Visibility Restriction | Conservative? | Mathematical Condition / Failure Mode | Required Remediation |
| :--- | :---: | :--- | :--- |
| **Cell-and-portal stabbing PVS for *direct* form-factor pairs $F_{ij}$** | **Yes** *(conditional)* | Strictly conservative **iff** separating boundaries are watertight opaque AND portal polygons enclose the full geometric opening aperture (including recessed jambs). | Never apply PVS to partial-height walls, floating soffits, or rooms with unsealed mesh gaps; validate watertightness during topology build. |
| **Direct PVS visibility cone for *multi-bounce* invalidation** | **No** *(False exclusion)* | Drops paths $R_0 \to R_1 \to R_2$ where direct stabbing line $R_0 \to R_2$ is blocked (proven $-82.9\%$ error in §2.1). | Replace with exact coarse residual propagation + Weber-contrast threshold. |
| **Treating exterior `Openings` purely as independent sky sinks** | **No** *(False exclusion)* | Excludes **courtyard/lightwell re-entry**: light leaving Room A’s window bounces off an exterior facade (or passes across an L-shaped courtyard) into Room B’s window. | Model the unbounded exterior/courtyard as an explicit `OpticalZone` node in the Zone-Portal graph; allow exterior wall charts to couple across exterior portals. |
| **Hard `roomId` barrier between disconnected watertight rooms** | **Yes** *(conditional)* | Strictly conservative **iff** zero interior/exterior openings link the rooms and separating walls/slabs are opaque (not glazed). | Treat glass walls/partitions/skylights as transmissive `Openings` (with Fresnel transmittance $T(\theta)$), never as opaque barriers. |
| **Hard `roomId` probe exclusion near wide openings / glass curtain walls** | **No** *(False exclusion / seam)* | Even ARCH-GI’s $1.5\times\text{probeSpacing}$ transition margin fails when a shading point $2\text{–}3\times$ spacing inside a dark room faces a floor-to-ceiling sunlit glass wall or wide gallery arch. | Use **visibility-gated portal probe cross-listing** extending to the angular influence of wide openings, OR evaluate smooth direct-through-portal lighting separately from room-interior bounce probes. |
| **2D floorplan `roomId` classification on mezzanines / half-walls / sloped roofs** | **No** *(False exclusion)* | 2D floorplan grids fail when two rooms overlap vertically (double-height atrium + cantilevered mezzanine) or share air space over a half-wall. | Classify via **3D Optical Zones** (merging rooms separated by partial-height walls or large floor voids $>20\%$ footprint) indexed by $(x,y,\text{levelBand})$. |

---

### 2.6 Directional Irradiance Encoding: Reconciling ZH3, SH-L1, and Hemispherical Models

Reconciling ARCH-GI against **Roughton, Sloan, Silvennoinen, Iwanicki, & Shirley (I3D 2024, *ZH3: Quadratic Zonal Harmonics*)** and **Roughton, Sloan, Silvennoinen, & Shirley (ATVI-TR-24-01 / SIGGRAPH 2024 Course, *Hemispherical Lighting Insights*)**:

| Representation | Coefficients / Sample | FP16 Runtime Texture Layout | FP32 Accum Layout (Authoring) | Hardware Bilinear Safe? | Chromatic Directionality? | Best Role in Biskiq |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Scalar Irradiance** | 3 | 1× `RGBA16F` (**8 B**) | 16 B (+var/spp) | Yes | No (no normal maps) | Fallback / ultra-low WebGL2 |
| **AHD** (Ambient + Highlight + Dir) | 8 (RGB+RGB+dir) | 2× `RGBA16F` (**16 B**) | Nonlinear (cannot accum directly!) | **No** (overshoot/brightening) | Partial (single lobe) | **Do Not Use** |
| **MonoSH** ($L_0$ RGB + lum $\mathbf{L}_1$) | 6 | 2× `RGBA16F` (**16 B**) | 32–40 B | Yes | **No** (single achromatic axis) | Not true ZH3; drops colored warm/cool bounce contrast |
| **IrradZ HHD** (Roughton et al. 2024) | 6–8 (exact $E(\mathbf{n}_g)$ + hemisp. highlight/dir) | 2× `RGBA16F` (**16 B**) | Accumulate in RGB SH-L1 (**64 B**), project on resolve! | **Yes** (exact `IrradZ` preservation) | Partial (exact at $\mathbf{n}_g$) | **Published Visitor Surface Cache (WebGPU & WebGL2)** |
| **SH-L1 + Hallucinated ZH3** (Roughton et al. I3D 2024) | **12** (4×3 RGB) | **3× `RGBA16F` (24 B)** | **64 B** (48 B SH + 16 B var/spp) | **Yes** (strictly linear!) | **Yes** (full RGB L1) | **Authoring Surface Cache & Runtime Volumetric Probes** |
| **Stored ZH3** (Roughton et al. I3D 2024) | **15** (5×3 RGB) | **4× `RGBA16F` (32 B)** (30 B packed) | 76–80 B | **Yes** (if shared luminance axis $\hat{\mathbf{z}}$ interpolated carefully) | **Yes** (exact axial L2) | Optional High-Tier Volumetric Probes |
| **Full SH-L2** (Three.js `LightProbeGrid`) | **27** (9×3 RGB) | 7× `RGBA16F` (**56 B**) | 124 B | Yes | Yes | Three.js `LightProbeGrid` compatibility export |

#### Exact Reconstruction Equations (Hallucinated ZH3 vs. Hemispherical Surface Cache)
1. **Why ARCH-GI’s `16 B/texel` ZH3 Claim Breaks:** In Roughton et al. (I3D 2024), *Hallucinated ZH3* takes full RGB linear SH $(L_{0,c}, \mathbf{L}_{1,c})$ ($c \in \{R,G,B\}$ — **12 floats = 24 bytes in FP16**!), derives the shared luminance zonal axis $\hat{\mathbf{z}} = \frac{\mathbf{L}_{1,\text{lum}}}{\|\mathbf{L}_{1,\text{lum}}\|}$ (which eliminates chromatic false-color shifting), computes the per-channel directional concentration ratio $p_c = \operatorname{clamp}\!\big(\frac{\mathbf{L}_{1,c} \cdot \hat{\mathbf{z}}}{L_{0,c}}, 0, 1\big)$ (or $\|\mathbf{L}_{1,c}\|/L_{0,c}$), hallucinates the quadratic zonal coefficient via Roughton et al.’s fitted quadratic $L_{2,c}^0 = L_{0,c}\,(a\,p_c^2 + b\,p_c)$ (e.g., matching spherical-cap/point-light second moments), and evaluates cosine-convolved irradiance at shading normal $\mathbf{n}$:
   $$E_c(\mathbf{n}) = c_0 L_{0,c} + c_1 (\mathbf{L}_{1,c} \cdot \mathbf{n}) + c_2 L_{2,c}^0\,\Big(\frac{3(\mathbf{n}\cdot\hat{\mathbf{z}})^2 - 1}{2}\Big)$$
   where $(c_0, c_1, c_2)$ are the Ramamoorthi-Hanrahan irradiance convolution constants. You **cannot** evaluate RGB Hallucinated ZH3 from 2 `RGBA16F` textures (16 B) without discarding two channels of $\mathbf{L}_1$ (collapsing to achromatic MonoSH).
2. **Hemispherical Optimization for Surface Caches:** Surface-cache texels live on opaque surfaces whose incident radiance is identically zero on the lower hemisphere $\Omega^-(\mathbf{n}_g)$. As Roughton et al. (ATVI-TR-24-01, May 2024) demonstrated, projecting a strictly hemispherical signal into spherical SH-L1 wastes basis energy fitting the zero lower hemisphere, causing error even along the unperturbed geometric normal $\mathbf{n}_g$. Therefore:
   - **Authoring:** Accumulate in **FP32 RGB SH-L1** ($64\,\text{B/texel}$ inside a bounded Active Refinement Ring) for linear, unbiased progressive averaging, and resolve either to **3× `RGBA16F` ($24\,\text{B}$)** using Hallucinated ZH3 (with hemispherical least-squares projection preserving exact `IrradZ`) or to **2× `RGBA16F` ($16\,\text{B}$) IrradZ HHD** for compact delivery!
   - **Volumetric Probes:** Use **Hallucinated ZH3 (24 B)** (or Stored ZH3, 30 B) + **Roughton et al.’s fast hemisphere/cone occlusion multiply** to apply runtime `GT-VBAO` without back-hemisphere light leaks on normal-mapped furniture!

---

## 3. Newly Discovered Stronger Mechanisms

The following six concrete mathematical mechanisms are directly transferable to Biskiq and solve the core flaws exposed in Sections 1–2:

### 3.1 Zero-Separate-Pass Monte Carlo Form-Factor Harvesting + Symmetric Sinkhorn Projection
**Mechanism:** Every cosine-weighted gather ray cast by the fine surface-cache tracer from a fine texel $\mathbf{x}_k \in I$ (parent coarse tile $I$) hitting surface point $\mathbf{y}_k \in J$ (parent coarse tile $J$) is *already* an exact unbiased sample of the geometric form factor:
$$F_{IJ} = \frac{1}{A_I}\int_{A_I}\int_{\Omega^+(\mathbf{x})} \mathbf{1}[\mathcal{R}(\mathbf{x},\omega)\in J]\,\frac{\cos\theta}{\pi}\,d\omega\,dA_x \implies \hat{F}_{IJ} = \frac{1}{N_I}\sum_{k=1}^{N_I} \frac{\cos\theta_k / \pi}{p(\omega_k)}\,\mathbf{1}[\mathcal{R}(\mathbf{x}_k,\omega_k)\in J].$$
- **Consequence:** At $14\times 14 = 196$ active fine texels per $16\times 16$ tile, just **$4\,\text{spp}$** of fine tracing harvests **$784$ unbiased form-factor samples per coarse node** ($16\,\text{spp} \implies 3{,}136$ samples)—automatically incorporating every curved wall, opening jamb, glass transmittance, and imported furniture occluder **with zero separate CATG geometry/OBB proxy builder and zero separate form-factor ray pass**!
- **Reciprocity & Energy-Conservation Projection (Critical Numerical Detail):** Raw Monte Carlo $\hat{F}_{IJ}$ violates exact reciprocity $A_i F_{ij} = A_j F_{ji}$ and can have random rows with $\sum_j \hat{F}_{ij} > 1$. Global rescaling ($\mathbf{F} / \max_i \sum_j F_{ij}$) is catastrophic—our Z-gallery simulation showed a 1.205 max row sum caused a **$-43\%$ compound downward bias** in Room 3! Instead, form $\tilde{\mathbf{S}} = \frac{1}{2}\big(\mathbf{D}_A\hat{\mathbf{F}} + (\mathbf{D}_A\hat{\mathbf{F}})^T\big)$ and run 10–15 iterations of **asymmetric-clamped symmetric Sinkhorn projection** (scaling *only* rows where $\sum_j \tilde{S}_{ij}/A_i > 1$ by $\sqrt{A_i / \sum_j \tilde{S}_{ij}}$). Verified across 20 Monte Carlo trials on the 4-room Z-gallery: **global radiosity error drops to $2.87\%$ at $4\,\text{spp}$ and $1.48\%$ at $16\,\text{spp}$** ($3.87\%$ in R1, $5.42\%$ in R2).
- **Cold-Start Burst:** On cold load (before fine tracing runs), a single burst of $64$ rays/coarse tile ($52\text{k}$ rays on Mid Wing, $208\text{k}$ on Large Exh $\approx 1\text{–}6\,\text{ms}$) initializes $\hat{\mathbf{F}}$ immediately ($9.1\%$ global error, improving continuously as fine rays accumulate).

### 3.2 Two-Level Room/Surface-Galerkin PCG & Low-Rank Material-Edit Impulse Response
- **Two-Level Architectural AMG (§2.4):** Uses Biskiq’s `Room` or `Surface` IDs directly as the Galerkin coarse aggregation $\mathbf{P}_c$, reducing PCG to **4–6 iterations** on cold jumps and **1–2 iterations** on warm-started sun scrubbing ($<0.3\,\text{ms}$ on parent-tile CSR!).
- **Material-Slider Drag Acceleration:** When a user begins dragging a single material slider affecting a uniform-irradiance surface $S$, computing the single impulse response $\mathbf{w}_S = (\mathbf{I}-\mathbf{F}\mathbf{P})^{-1}\mathbf{F}\mathbf{e}_S$ once at pointer-down turns every subsequent drag frame into a **single $O(N)$ vector SAXPY** ($\mathbf{E}' = \mathbf{E} + \frac{\Delta\rho_S E_S}{1-\Delta\rho_S w_S}\mathbf{w}_S$) with **exact infinite bounces and zero SpMVs per frame**! For multi-surface materials with varying irradiance across $k$ patches, 1–2 warm-started Surface-Galerkin PCG iterations remain $<0.15\,\text{ms}$.

### 3.3 Hierarchical $\mathcal{H}$-Matrix Admissibility Clustering for Large Atriums
Using 1 coarse node per $16\times 16$ tile ($\sim 1.4 \times 1.4\,\text{m}$ usable @ $10\,\text{cm}$) collapses CSR memory on typical rooms ($117\text{–}163$ nodes/room) by **$40\times\text{–}90\times$** compared to $0.5\,\text{m}$ CATG ($0.33\,\text{MB}$ on Mid Wing, $1.56\,\text{MB}$ on Large Exh in 4B `u16+f16` CSR). However, a single giant hall or double-height atrium ($30 \times 30 \times 12\,\text{m} \approx 3{,}240\,\text{m}^2$) would still have $\sim 1{,}650$ tiles in one room ($1{,}650^2 \times 0.75 \approx 2\,\text{M}$ nonzeros).
- **Transferable FEM / Fast-Multipole Mechanism (Hanrahan et al. 1991; Hackbusch 1999):** Organize coarse tiles within any room exceeding $N_{\text{thresh}} \approx 256$ tiles into a shallow quadtree per surface (`tile` $\to$ `2x2` $\to$ `4x4`). Link two clusters $(C_i, C_j)$ at the coarsest tree level satisfying the standard **$\mathcal{H}$-matrix admissibility condition**:
  $$\frac{\operatorname{diam}(C_i) + \operatorname{diam}(C_j)}{\operatorname{dist}(C_i, C_j)} \le \eta \qquad (\eta \approx 0.7\text{–}1.0).$$
  This bounds nonzeros per room at $O(N_{\text{room}} \log N_{\text{room}})$ rather than $O(N_{\text{room}}^2)$, preventing memory spikes even in convention-hall-scale rooms while keeping SpMV exact via standard push/pull tree traversal.

### 3.4 Unified `LightableSurfaceChart` Abstraction & Stable Parametric Tile Correspondence
Original ARCH-GI coupled the lighting engine directly to Biskiq’s specific architectural element classes (`StraightWall`, `CurvedWall`, `Slab`, `Roof`, `Opening`).
- **Decoupled Interface (`LightableSurfaceChart`):** The light transport engine consumes **only** charts defined by `(chartId, zoneId, surfaceId, worldBounds, uvToWorldMap, cutoutMask, areaTexelSize)`:
  - Canonical straight/curved walls, slabs, ceilings, and roofs emit analytic zero-unwrap charts (zero overhead).
  - **Procedural assemblies** (stairs, cabinetry, plinths, exhibition walls) emit charts through the *exact same interface*.
  - **Large static imported glTF meshes** (above area threshold $A_{\text{chart}}$, e.g., $> 2\,\text{m}^2$) optionally enter the *exact same tile cache* via asynchronous `watlas` (MIT) or On-Surface-Cache triangle islands (Tatzgern et al. 2024)—eliminating the awkward "OBB furniture proxy" hack and removing the sharp quality discontinuity between walls and large imported display structures!
- **Stable Parametric Correspondence Across Wall/Opening Revisions:** Instead of normalizing wall UVs to $[0, 1] \times [0, 1]$ (which stretches and invalidates *every* texel whenever a wall grows from $6\,\text{m}$ to $7\,\text{m}$!), anchor tile coordinates to **signed metric arc-length $(s, y) \in \mathbb{R}^2$ from an invariant anchor end** (tile index $(t_u, t_v) = (\lfloor s / L_{\text{tile}}\rfloor, \lfloor y / L_{\text{tile}}\rfloor)$). Extending a wall by $1\,\text{m}$ allocates only the new boundary column of tiles while **preserving 100% pixel-exact historical convergence** on the unchanged $6\,\text{m}$ portion! Cutting a new window toggles cutout mask bits on overlapped tiles and triggers residual invalidation without repacking any other surface.

### 3.5 Unified Probe-to-Coarse-Tile Transport Matrix ($\mathbf{W}$)
In original ARCH-GI, Room Probes ran a separate DDGI ray-update loop with $20\text{–}50$ frames of hysteresis lag during sun scrubbing—causing imported furniture to lag visibly behind Layer 1’s instant wall bounce!
- **Transferable Mechanism (Sparse Local Probe Transfer, inspired by Silvennoinen & Lehtinen 2017):** When each Room Probe $v$ traces its visibility/irradiance initialization rays (recording DDGI Chebyshev depth moments for intra-room leak resistance), it simultaneously harvests a sparse list of top-$K$ ($K \le 32$) visible coarse parent tiles with directional SH-L1 transfer weights $W_{vJ}^{(l,m)}$ ($32 \times 12\,\text{B} = 384\,\text{B/probe}$, only **$0.38\,\text{MB}$ on Mid Wing / $1.54\,\text{MB}$ on Large Exh**!).
- **Consequence:** During continuous sun scrubbing or material edits, **all volumetric probes update in 1 single SpMV** $\mathbf{L}^{\text{probe}} = \mathbf{W}\mathbf{B}^{\text{coarse}} + \mathbf{L}_{\text{sky}}^{\text{probe}}$ ($<0.1\,\text{ms}$, **zero rays, zero lag, 100% synchronized with walls!**). Dynamic/moving furniture occluders still trigger localized DDGI probe ray refreshes only for probes whose radial depth sphere intersects the moved bounds.

### 3.6 Bounded Active Refinement Ring Buffer
To prevent the $381\,\text{MB}$ authoring memory blowup at $5\,\text{cm}$ resolution (Finding F2), decouple **resident display tiles** from **active progressive accumulation buffers**:
- All allocated charts permanently hold their compact **display tile** ($24\,\text{B/texel}$ SH-L1 or $16\,\text{B/texel}$ IrradZ HHD) + $8\,\text{B/texel}$ geometric AO/metadata.
- Only the **currently active working set** (bounded ring buffer of $M_{\text{active}} = 1{,}024$ tiles $\approx 262\text{k}$ texels, prioritized by frustum visibility, dirty flag, and variance) checks out an **$88\,\text{B/texel}$** FP32 accumulation + denoiser scratch slot (**strict $22.0\,\text{MB}$ cap independent of total building size!**).
- Once a tile’s Monte Carlo variance drops below threshold $\epsilon_{\text{conv}}$, its resolved FP16 display tile is committed and its $88\,\text{B/texel}$ scratch slot is recycled to the next dirty/off-screen tile.

---

## 4. Reconstructed Performance, Memory, and Bandwidth Model

All figures below strictly distinguish **[Measured]** external benchmarks, **[Derived]** exact arithmetic/physical models, and **[Unverified Projection]** assumptions requiring prototyping.

### 4.1 Reconstructed GPU Memory Budget (Original Claimed vs. True Authoring vs. Unified `H-ARCH`)

Assumptions **[Derived]**:
- Tile size $16\times 16$ with 1-texel gutter ($14\times 14 = 196$ usable texels, $+30.6\%$ gutter) + $18\%$ boundary partial-tile waste $= \mathbf{+54\%}$ pool overhead. *(Note: if 2-texel gutters are needed to eliminate bilinear+denoiser bleed as noted by Three.js r187 `LightMapper`, use $32\times 32$ tiles with 2-texel gutters $\to 28\times 28$ usable $= +30.6\%$ gutter overhead rather than $16\times 16$ with $12\times 12 = +78\%$!)*
- **BVH + Geometry separation [Derived]:** Binary BVH nodes $\approx 50\,\text{B/tri}$; 8-wide CWBVH nodes $\approx 23\,\text{B/tri}$ ($\sim 46\%$ of binary, within Ylitie et al.’s $35\text{–}60\%$); indexed geometry+shading attributes (pos+norm+uv+idx+mat/surfID) $\approx 36\,\text{B/tri}$; TinyBVH default unindexed CWBVH fast-intersect tris + shading attrs $\approx 72\,\text{B/tri}$.
- **Fixed Raster Pipeline @ 1080p [Derived]:** G-buffer + depth + shadows + SSR + GT-VBAO + TRAA history $\approx 35\,\text{MB}$. Room PCCs: $128^2 \times 6 \times 8\,\text{B} \times 1.33 \approx 1.0\,\text{MB/room}$.

| Memory Component (MB) **[Derived]** | Small Gallery (1 Rm, $194\,\text{m}^2$, 52k tris) | Mid Museum Wing (6 Rm, $1{,}350\,\text{m}^2$, 315k tris) | Large Exhibition (20 Rm, $5{,}400\,\text{m}^2$, 1.26M tris) | Notes / Audit Finding |
| :--- | :---: | :---: | :---: | :--- |
| **Orig. ARCH-GI Claimed Total (@10 cm, CWBVH)** | **4.5 MB** | **25.0 MB** | **100.0 MB** | Omitted FP32 accum, denoiser, raster, PCCs; undercounted CATG $13\times$ & BVH geom |
| **True Orig. ARCH-GI (@10 cm, 0.5m CATG, CWBVH+Idx)** | **45.9 MB** | **113.0 MB** | **367.5 MB** | Breaches 128 MB buffer cap (0.5m CATG alone = 138.8 MB!) & iGPU budgets |
| **True Orig. ARCH-GI (@5 cm, 0.5m CATG, CWBVH+Idx)** | **56.2 MB** | **184.5 MB** | **653.2 MB** | Completely unviable on integrated/mobile laptops |
| **`H-ARCH` Display Cache (@10 cm, RGB SH-L1 24B)** | 0.7 MB | 4.8 MB | 19.1 MB | True Hallucinated ZH3 (3× `RGBA16F`) |
| **`H-ARCH` Bounded Active Ring (max 1,024 tiles) + AO** | 2.7 MB | 19.1 MB | 28.4 MB | Capped working set ($88\,\text{B/tx}$ active + $8\,\text{B/tx}$ global AO/meta) |
| **`H-ARCH` Unified Parent-Tile Coarse Graph (4B CSR)** | 0.04 MB | 0.33 MB | 1.56 MB | **$89\times$ smaller than 0.5m CATG**; fits inside GPU L2 cache! |
| **`H-ARCH` Room Probes (DDGI + Probe-Tile $\mathbf{W}$)** | 0.3 MB | 1.9 MB | 7.7 MB | Includes instant-scrub sparse probe transfer matrix $\mathbf{W}$ |
| **`H-ARCH` Room-Aligned PMREM PCCs ($128^2$/room)** | 1.0 MB | 6.0 MB | 20.0 MB | Evict/downsample off-wing rooms to $64^2$ if $>12$ rooms |
| **`H-ARCH` Unified BVH + Indexed Geometry (CWBVH / Bin)** | 2.9 / 4.3 MB | 17.7 / 25.8 MB | 70.9 / 103.3 MB | **Indexed tris required** (unindexed TinyBVH CWBVH = 114.2 MB!) |
| **Fixed 1080p Raster + G-Buffer + Shadow + SSR/VBAO** | 35.0 MB | 35.0 MB | 35.0 MB | Contends directly for unified iGPU memory bandwidth |
| **`H-ARCH` Total Authoring Footprint (@10 cm, CWBVH)** | **42.7 MB** | **84.8 MB** | **182.5 MB** | Every individual buffer strictly $< 75\,\text{MB}$ (safe under 128 MB min!) |
| **`H-ARCH` Visitor Runtime VRAM (WebGL2/WebGPU, HHD)** | **1.0 MB** | **6.2 MB** | **23.0 MB** | Zero BVH, zero accum buffers, zero compute shaders! |

### 4.2 Effective Ray Throughput, Integrated GPU Contention & Time-to-Convergence

#### Measured External Anchor [Measured — Dec 1, 2026]
Cooled, non-throttled Chrome 157 WebGPU benchmarks from `pmndrs/gi` (`PROGRESS.md`, Dec 1, 2026) on an **RTX 3060 Laptop** ($336\,\text{GB/s}$ memory bandwidth):
- **Sponza ($\sim 262\text{k}$ tris):** `tinybvh` = **$130\,\text{MRays/s}$** closest-hit / **$228\,\text{MRays/s}$** any-hit; `three-mesh-bvh` = **$123$** / **$194\,\text{MRays/s}$**.
- **Bistro Interior ($\sim 1\text{M}+$ tris):** `tinybvh` = **$60$** / **$75\,\text{MRays/s}$**; `three-mesh-bvh` = **$82$** / **$119\,\text{MRays/s}$**.
- **Integrated GPU Reality:** On Intel UHD Gen-12LP, `pmndrs/gi` logged both severe throughput drop ($\sim 10\text{–}15\times$ slower than RTX 3060 Laptop on GPU compute/RT workloads) and `DXGI_ERROR_DEVICE_HUNG` TDR crashes under multi-page GPU batches (`pmndrs/gi` issue `#7`).

#### Derating Raw MRays/s to Effective Shaded Samples/s [Derived]
Each diffuse surface-cache sample requires **1 divergent closest-hit gather ray + $\sim 1.5$ any-hit NEE shadow rays** (sun + portal/local light), plus material fetch, portal MIS PDF math, SH-L1 accumulation, WGSL bounds checks, and L2/DRAM contention with 60 fps rasterization. Applying a realistic **$0.50\text{–}0.55\times$ shading/contention derating factor** and a **$4\,\text{ms/frame}$** interactive budget ($24\%$ GPU duty at 60 fps) or **$8\,\text{ms/frame}$** settled idle budget ($48\%$ duty):

| Hardware Tier (Est. Mem BW) | Effective Peak Shaded Samples/s (315k / 1.26M tris) | 1 Room @$10\,\text{cm}$ (22.5k tx) — 64 spp TTC (@4ms / @8ms) | Mid Wing @$10\,\text{cm}$ (135k tx) — 64 spp TTC (@4ms / @8ms) | Large Exh @$10\,\text{cm}$ (540k tx) — 64 spp TTC (@4ms / @8ms) | Publish Prep (256 spp @85% GPU): Mid Wing / Large Exh |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **RTX 3060 Laptop** (~336 GB/s) **[Measured anchor + Derived]** | 35.5 / 19.4 MSamp/s | **0.17 s** / 0.08 s | **1.01 s** / 0.51 s | **7.42 s** / 3.71 s | **1.1 s** / **8.4 s** |
| **Apple M1/M2 iGPU** (~68 GB/s) **[Unverified Proj., ~3.5× below]** | 10.2 / 5.5 MSamp/s | **0.59 s** / 0.30 s | **3.54 s** / 1.77 s | **26.0 s** / 13.0 s | **4.0 s** / **29.4 s** |
| **Intel Iris Xe / UHD** (~45 GB/s) **[Unverified Proj., ~12× below]** | 2.7 / 1.5 MSamp/s | **2.23 s** / 1.12 s | **13.4 s** / 6.70 s | **98.5 s** / 49.3 s | **15.1 s** / **111 s** |

#### Integrated GPU Bandwidth Contention & Regime-by-Regime Cost Breakdown [Derived]
- **Bandwidth Cliff on Integrated GPUs:** At 60 fps, Intel Iris Xe ($\sim 45\,\text{GB/s}$ shared RAM) provides $\sim 768\,\text{MB/frame}$ raw ($\sim 538\,\text{MB/frame}$ effective usable). A 1080p deferred/prepass + shadows + PBR + `GT-VBAO` + Hi-Z SSR + TRAA pipeline alone consumes **$\sim 300\text{–}400\,\text{MB/frame}$ (55–75% of effective bandwidth!)**.
  - Running original ARCH-GI’s $0.5\,\text{m}$ CATG ($28.9\,\text{MB}$ CSR on Mid Wing $\times 6$ bounces = **$173\,\text{MB/frame}$**) would **completely saturate iGPU bandwidth by itself**!
  - By contrast, `H-ARCH`’s unified parent-tile CSR ($0.33\,\text{MB}$ Mid Wing / $1.56\,\text{MB}$ Large Exh $\times 5$ PCG iters = **$1.6\text{–}7.8\,\text{MB/frame}$**) fits cleanly in L2 cache ($<1.5\%$ of iGPU bandwidth!).
- **Regime Costs [Derived / Unverified Projection]:**
  1. **Cold Start:** WASM BVH build (`tinybvh` or `three-mesh-bvh` worker: $\sim 80\text{–}400\,\text{ms}$ for 315k tris [Measured anchor: `pmndrs/gi` $82\,\text{ms}$ GPU / $2{,}818\,\text{ms}$ JS on Sponza]) + 64-ray/coarse-tile burst ($52\text{k}\text{–}208\text{k}$ rays: $1.5\text{–}40\,\text{ms}$ sliced over 1–5 frames) + 6-iter Surface-Galerkin PCG ($<0.5\,\text{ms}$) $\implies$ **first full multi-bounce GI image in $<0.5\text{–}1.5\,\text{s}$**!
  2. **Transient Gestures (Orbit / Drag):** Orbit = **0 GI rays, 0 compute ms**. Object/wall drag = shadow map + TLAS matrix upload ($<0.1\,\text{ms}$) + `GT-VBAO` ($1\text{–}2.5\,\text{ms}$); freeze fine tiles until commit.
  3. **Continuous Sun / Albedo Scrub:** Shadow map / coarse direct exitance ($0.3\text{–}1.0\,\text{ms}$) + 1–2 warm-started Surface-Galerkin PCG iters ($<0.2\,\text{ms}$) + Probe $\mathbf{W}\mathbf{B}$ SpMV ($<0.1\,\text{ms}$) + control-variate display update ($<0.2\,\text{ms}$) = **$<1.5\,\text{ms}$ total** (60 fps even on Intel iGPU!).
  4. **Accepted Edit & Settled Refinement:** Local BVH/TLAS update + residual coarse solve ($<0.5\,\text{ms}$) $\to$ Weber-contrast selective dirty queue $\to$ frustum-prioritized $2\text{–}4\,\text{ms}$ compute slices (capped to prevent Intel UHD TDR hangs!) converging the visible room in **$0.2\text{–}2.2\,\text{s}$** (RTX 3060 to Intel iGPU) at $10\,\text{cm}$. **Note:** $5\,\text{cm}$ authoring resolution is **not** viable interactively on integrated GPUs ($4\times$ higher TTC: $53\text{–}394\,\text{s}$); reserve $5\,\text{cm}$ strictly for discrete desktop GPUs or publish-time baking!
  5. **Publish Prep:** 256 spp @ 85% GPU duty with denoiser: **$1\text{–}15\,\text{s}$** (Mid Wing) / **$8\text{–}111\,\text{s}$** (Large Exh); on low-end laptops, large exhibitions require either $15\,\text{cm}$ publish density on secondary rooms or optional cloud/worker baking.

---

## 5. Challenging the Architecture Itself: `H-ARCH` vs. Alternatives

### Architectural Tradeoff Matrix

| Architecture | Data Structures | Continuous Sun/Albedo Scrub | Multi-Room Edit Invalidation | Imported Furniture Parity | Authoring VRAM (20 Rm, 10 cm) | Implementation Complexity | WebGL2 Visitor Parity |
| :--- | :---: | :--- | :--- | :--- | :---: | :---: | :---: |
| **Orig. ARCH-GI** (5-layer split) | 5 separate (0.5m CATG + OBB proxies + Arch Tiles + DDGI + PCC) | Instant walls, **laggy DDGI furniture**, scrub pop | **Broken** (room-adj fails multi-bounce) | Sharp seam between arch & furniture | **367.5 MB** (unviable) | **Very High** (dual geometry + handoff) | Good (Arch) / Fair (Furn) |
| **Proposed `H-ARCH`** (Unified Tile-Mip Hierarchy) | **3 unified** (`LightableSurfaceChart` Tile-Mip + Harvested CSR + Room Probes w/ $\mathbf{W}$ + PCC) | **Instant walls AND probes** ($<1.5\,\text{ms}$, zero lag, control-variate scrub) | **Exact** (Residual PCG + Weber threshold) | **Unified** (procedural & large glTF enter same tile cache!) | **182.5 MB** (all buffers $<75\,\text{MB}$) | **Moderate–High** (eliminates separate CATG builder & OBB proxies) | **Excellent** (IrradZ HHD + SH Probes + PCC) |
| **Alt A: `No-Coarse-Solver`** (Progressive Tiles + Room DDGI) | 2 (Tile Cache + DDGI Probes + PCC) | **Noisy / lagging** ($1\text{–}6\,\text{s}$ settle) | Dirty heuristic or global reset | Same as `H-ARCH` if using `LightableSurfaceChart` | **180.9 MB** | **Low–Moderate** (no CSR/PCG) | **Excellent** |
| **Alt B: Geometry-Agnostic Hash/Surfel Cache** (`webgiya`/`pmndrs/gi` style) | 1 (World Spatial Hash / Surfels) + `watlas` publish bake | **Laggy** (MSME/EMA hysteresis) + view-dependent cold spots | Automatic (local temporal decay) | **100% Uniform** | **~130–180 MB** | **Moderate** (high runtime GPU cost on orbit) | **Requires separate publish baker** |

### Why `H-ARCH` Simplifies While Strengthening Original ARCH-GI
Original ARCH-GI built **two redundant geometric pipelines** (CATG patches + OBB clusters *plus* Canonical Architectural Tiles) and suffered from both VRAM explosion and inconsistent handoffs. **`H-ARCH` collapses them into a single multiresolution transport structure**:
1. **Fine tiles ($16\times 16$ or $32\times 32$ @ $10\,\text{cm}$) and coarse radiosity nodes ARE parent-child mip levels of the exact same `LightableSurfaceChart` tile pool.**
2. **Coarse form factors $\hat{F}_{IJ}$ are harvested directly from fine gather rays**—zero separate form-factor tracer, zero separate architectural patch tessellator, and zero OBB furniture proxy heuristics.
3. **Volumetric probes share the exact same coarse radiosity state via $\mathbf{W}\mathbf{B}^{\text{coarse}}$**—eliminating wall-vs-furniture scrub desynchronization.
4. **Architectural semantics become clean optional accelerators, not hard-coded geometry switches:**
   - Zero-unwrap charts for canonical primitives (vs. procedural/`watlas` charts for assemblies and large static imports);
   - `Zone`/`Surface` IDs for Two-Level Galerkin PCG preconditioning and hard probe-leak barriers;
   - `Opening` quads for zero-authoring Ureña spherical-rectangle portal sampling and interior doorway guiding.

**When to choose an alternative instead:**
- Choose **Alt A (`No-Coarse-Solver`)** if product telemetry shows users change sun/materials via discrete presets rather than continuous 60 fps scrubbing (saves ~30% solver complexity; coarse harvesting can still be added later without changing tile layout!).
- Choose **Alt B (World Hash Cache + `watlas` Publish Bake)** if repository inspection shows canonical + procedurally chartable surfaces represent **$<40\%$** of visible opaque scene area (e.g., unstructured imported 3D scans/sculptures dominate).

---

## 6. Verification of Research Citations, Platform Claims & Licenses

Every consequential claim from the original ARCH-GI report was verified against primary papers, official specifications, and source repositories as of **December 2026**:

### 6.1 Inaccurate Citations & Literature Omissions

| Original Report Citation / Claim | Verification Result | Corrected Primary Reference |
| :--- | :--- | :--- |
| **`Weinrauch, A., Tatzgern, M., et al. (2023–2026)` — "HPG 2026"** | **Incorrect author initial & non-existent venue/year.** | First author is **Wolfgang Tatzgern** (not M.). Actual papers: Weinrauch, Tatzgern et al. (SIGGRAPH 2023 / TOG 42(4)); **Tatzgern, Weinrauch et al. (HPG 2024 / PACMCGIT 7(3), Aug 2024)**, *Radiance Caching with On-Surface Caches for Real-Time Global Illumination*; Tatzgern et al. (SIGGRAPH Asia 2025), *Sparse Cache Updates for Scalable Distributed Effect-Based Rendering*. |
| **`Freeman, A., et al. (2026)` — arXiv:2607.20384** | **Wrong initial & omitted co-author.** Confirmed Tollenaar Nov 2026 UE5 RTX 5070 San Miguel timing ($\sim 2\,\text{ms}$ RC + $\sim 13\,\text{ms}$ 2 spp RT + $\sim 2\,\text{ms}$ deposit). | **Rouli Freeman & Alexander Sannikov** (v1 Jul 22, 2026; v2 Oct 11, 2026), *Split Radiance Cascades: Real-Time Global Illumination via Sparse Radiance Probes*, arXiv:2607.20384. |
| **`Roughton, T., Sloan, P.-P., Silvennoinen, A., & Iwanicki, M. (2024)` (ZH3)** | **Omitted 5th author; misstated storage ($16\,\text{B}$ vs. $24/30\,\text{B}$); missed companion hemispherical paper.** | **Thomas Roughton, Peter-Pike Sloan, Ari Silvennoinen, Michał Iwanicki, & Peter Shirley** (I3D 2024 / PACMCGIT 7(1), Best Paper Runner-Up). Companion work: Roughton, Sloan, Silvennoinen, & Shirley (May 2024, **ATVI-TR-24-01** / SIGGRAPH 2024 Course), *Hemispherical Lighting Insights* (`IrradZ` HHD & nonlinear AHD overshoot). |
| **`Silvennoinen, A., Sloan, P.-P., et al. (2025)` — "...for Specular Global Illumination"** | **Inaccurate title.** | **Ari Silvennoinen, Peter-Pike Sloan, Michał Iwanicki, & Derek Nowrouzezahrai** (HPG 2025 Best Paper, CGF 44(8)), ***Spherical Harmonic Exponentials for Efficient Glossy Reflections***. |
| **Claimed "original research opportunities" (§3.3)** | **Substantial overlooked prior art across all three claims.** | (1) *Incremental/residual radiosity*: **Chen (SIGGRAPH 1990)**, **George, Sillion & Greenberg (IEEE CG&A 1990)**, **Forsyth et al. (EGWR 1994)**, **Drettakis & Sillion (SIGGRAPH 1997)**, **Bala, Dorsey & Teller (EGWR 1999)**. (2) *Radiosity-guided lightmap/final-gather sampling*: **Silvennoinen & Sloan (SIGGRAPH Asia 2019)**, *Ray Guiding for Production Lightmap Baking*. (3) *Cross-chart seam filtering*: `seamoptimizer`, Seyb et al. (UberBake 2020). *What IS genuinely novel/high-leverage in `H-ARCH` is combining zero-separate-pass tile-mip form-factor harvesting + Architectural Room-Galerkin AMG PCG + control-variate scrubbing in a single WebGPU pipeline.* |

### 6.2 WebGPU, Three.js r187 & WebGL2 Platform Fact-Check

- **WebGPU Limits & Availability [Verified]:** Default limits (`maxStorageBuffersPerShaderStage = 8`, `maxStorageBufferBindingSize = 128 MB`, `maxBufferSize = 256 MB`, `maxComputeWorkgroupStorageSize = 16 KB`) are confirmed (MDN Nov 2026). Global support is $\sim 89\%$ (Chrome/Edge, Safari 26, Firefox Win & Apple Silicon; gaps on Linux Firefox, Android Firefox, Intel Mac Firefox, Win ARM64). `jure/webgiya` confirmed hitting Chrome’s 10-storage-buffer cap in its integrator pass.
- **WebGPU Corrections Caught:**
  - **`subgroups` is NOT cross-browser:** Ships **only in Chrome/Edge 144+** ($\sim 70\%$ global share); **unsupported in Safari (through 27.x/TP) and Firefox (through 163)**. Mandatory workgroup-shared-memory fallback required!
  - **Chrome 146 Compatibility Mode:** Shipped for **Android OpenGL ES 3.1** (Windows D3D11 and ChromeOS remain exploratory) and may expose **0 storage buffers in vertex shaders**.
  - **Bindless preview:** Chrome 155–156 (Oct 2026) added early experimental bindless for sampled textures on Android/Linux/Windows (not macOS/Safari); standardized hardware ray tracing remains absent.
- **Three.js r187 Verification & Critical Omissions:**
  - **Confirmed:** Released Oct 30, 2026; cube-target `PMREMGenerator` removing `CubeUVReflectionMapping`; `EON` rough diffuse BRDF in `MeshPhysicalMaterial`; `BundleGroup` 4,176-mesh benchmark ($1.7\times$ CPU overhead $\to 3.0\,\text{ms}$ with `BundleGroup`+instancing); Ben Houston’s Nov 8–10, 2026 pluggable indirect lighting gap analysis.
  - **Corrections/Omissions:** (1) `LightProbe` still exists in Core alongside `LightProbeGrid` (Addons); (2) ARCH-GI **completely missed** r187’s built-in **`LightMapper`** addon (`three/addons/lighting/LightMapper.js`, progressive TSL lightmap baker confirming $\le 256\,\text{spp}$ FP16 cap and $\ge 3$-texel padding!) and **`VXGINode`/`VXGIVolume`**; (3) missed **`pmndrs/gi`** (active late-2026 WebGPU DDGI/Split-RC platform with r187 adapter and measured benchmarks).
- **WebGL2 Compatibility Constraints:** `norio/three-gtvbao` requires `WebGPURenderer`’s WebGL2 backend (legacy `WebGLRenderer` is unsupported) **and** `EXT_color_buffer_float`. On WebGL2 visitors, HDR `RGBA16F` render targets and linear float filtering (`OES_texture_float_linear` / `EXT_color_buffer_half_float`) are not universally guaranteed across older/mobile contexts—so published WebGL2 lightmaps must either feature-detect half-float linear filtering or provide an `RGBM` / `RGB9E5` fallback decode path in TSL.

### 6.3 Verified Dependency License & Technical Status Register

| Project | Verified License | Technical Correction / Status |
| :--- | :---: | :--- |
| **`norio/three-gtvbao`** | **MIT** | Verified (original report left unverified). Requires `WebGPURenderer` (WebGPU or WebGL2 + `EXT_color_buffer_float`). |
| **`jure/webgiya`** | **MIT** | Verified (original report left unverified). Static-geometry diffuse surfel GI reference. |
| **`three-mesh-bvh`** / **`three-gpu-pathtracer`** | **MIT** | Verified. `three-mesh-bvh` v0.9.15 beat `tinybvh` on Bistro Interior in WebGPU (`82` vs. `60 MRays/s`). |
| **`jbikker/tinybvh`** (v1.9.0) | **MIT** | Verified. Supports WASM/Emscripten, TLAS/BLAS, CWBVH; default CWBVH uses unindexed tris—must evaluate indexed-tri tradeoff for memory! |
| **`toji/watlas`** / **`repalash/xatlas-three`** | **MIT** | Verified. Directly usable in WebWorker for large static imported glTF charting. |
| **`GPUOpen-LibrariesAndSDKs/Capsaicin`** | **MIT** | Verified. HLSL/D3D12 reference only. |
| **`EmbarkStudios/kajiya`** | **MIT OR Apache-2.0** | Verified. Vulkan RT reference only. |
| **`bevyengine/bevy` (`bevy_solari`)** | **MIT OR Apache-2.0** | Verified, **BUT caveat:** requires native `wgpu` HW ray-tracing (`ray_query`), NOT browser WebGPU; relies on DLSS-RR (no built-in macOS denoiser). |
| **`pmndrs/gi`** & **`pmndrs/denoiser`** | **MIT** (`denoiser`; check `gi` upon public release) | Crucial newly identified browser-WebGPU reference (r187 adapter, `tinybvh` + `three-mesh-bvh` WGSL benches). |

---

## 7. Revised Architecture Recommendation (`H-ARCH`)

**Recommendation:** Replace original ARCH-GI’s 5-layer decoupled architecture with **`H-ARCH` (Hierarchical Architecture-Aware Residual Light Transport)**—retain ARCH-GI’s core thesis (canonical view-independent surface caching + portal guiding + multi-regime execution + WebGL2 delivery parity), but **unify coarse and fine transport into one `LightableSurfaceChart` tile-mip hierarchy** and ground every dynamic update in exact residual linear algebra.

```text
+======================================================================================+
|      SCENE PRODUCERS (Canonical Arch · Procedural Assemblies · Large Static glTF)    |
|   Emit decoupled LightableSurfaceChart (metric-anchored UV, zoneId, surfaceId)       |
|   + Optional Semantic Hints: OpticalZone/Portal Graph · Transmissive Opening Quads   |
+==========================================+===========================================+
                                           |
                                           v
+======================================================================================+
|                    UNIFIED WEBGPU COMPUTE CORE (<= 7 Storage Buffers)                |
|                                                                                      |
|  1. UNIFIED OPTICAL BVH (TLAS/BLAS over ALL opaque + transmissive scene triangles)   |
|     - Layout selected by Exp I1 (Indexed three-mesh-bvh vs. Indexed CWBVH)           |
|                                                                                      |
|  2. BOUNDED ACTIVE REFINEMENT RING (<= 1,024 tiles x 88 B/tx FP32 accum+scratch)     |
|     - Portal-Guided MIS Fine Gather (Urena exterior + flux-weighted interior doors)  |
|     - Exact direct NEE at hit y; indirect term from Fine -> Parent Coarse -> Probe   |
|     - Harvests unbiased coarse form factors F_IJ FOR FREE as a ray-hit byproduct!    |
|                                                                                      |
|  3. PARENT-TILE COARSE SOLVER (1 node per 16x16/32x32 tile; H-matrix in giant halls) |
|     - Symmetric Sinkhorn reciprocity clamp -> strictly SPD (I - K)x = b              |
|     - Two-Level Zone/Surface-Galerkin PCG (1-2 iters scrub / 4-6 iters step, <0.5ms) |
|     - Residual Eq. -> exact Weber-contrast selective fine-tile dirtying across rooms |
|     - Drives Control-Variate fine scrub display (zero pop!) & Probe SpMV (W @ B)     |
+==========================================+===========================================+
                                           |
                                           v
+======================================================================================+
|             THREE.JS r187 RENDER PIPELINE (WebGPURenderer + TSL / WebGL2)            |
|  - Charted Surfaces: Display Tile Pool (24 B RGB SH-L1/HallucZH3 or 16 B IrradZ HHD) |
|  - Dynamic/Small Imports: Zone-Partitioned Probes (SH-L1/ZH3 + DDGI depth + W @ B)   |
|  - Micro-AO & Occlusion: GT-VBAO (MIT) + Roughton-2024 SH cone occlusion multiply    |
|  - Reflections: Hi-Z SSR -> Zone-Aligned PMREM PCC (r187 cube targets) -> [Opt BVH]  |
+======================================================================================+
```

### Key Guardrails of `H-ARCH`
1. **Strict Buffer & TDR Hygiene:** $\le 7$ storage buffers per compute pass; every single allocation $<75\,\text{MB}$ (safe under `128 MB` minimum); workgroup-shared-memory paths with zero hard dependence on `subgroups`; bounded $2\text{–}4\,\text{ms}$ frame slices on integrated GPUs to prevent Intel UHD `DXGI_ERROR_DEVICE_HUNG` TDR faults.
2. **Adaptive Resolution Policy:** $10\,\text{cm}$ authoring default (with $32\times 32$ tiles + 2-texel gutters if Experiment I3 shows bilinear/denoiser bleed across 1-texel gutters); $5\,\text{cm}$ strictly gated to discrete desktop GPUs or publish-time baking.
3. **Conditional Coarse Solver Rollout:** Because fine tiles and parent-tile coarse nodes share the exact same `LightableSurfaceChart` pool, **Phase 1–2 can ship without the PCG matrix** (Alt A), and Phase 3 turns on zero-separate-pass form-factor harvesting + Two-Level Room-Galerkin PCG purely additively!

---

## 8. Prioritized Discriminating Experimental Programme

To resolve all consequential uncertainties at minimal engineering cost, run **five targeted experiments**, strictly partitioned into **Independent** (executable immediately in a standalone Three.js r187 + WebGPU harness without Biskiq code) and **Repository-Dependent**.

### Part A — Independent Experiments (No Biskiq Repository Access Needed)

#### Experiment I1: Browser WGSL Indexed BVH Throughput & Memory Scaling
- **Hypothesis:** An indexed-triangle 8-wide CWBVH (`tinybvh` WASM $\to$ WGSL) beats `three-mesh-bvh/webgpu` by $\ge 1.5\times$ on incoherent hemisphere rays while keeping a 1.26M-triangle interior below `128 MB` total BVH+geometry.
- **Competing Approaches:** (A) `three-mesh-bvh` v0.9.15 binary BVH in WGSL vs. (B) `tinybvh` CWBVH with *indexed* triangles in WGSL vs. (C) `tinybvh` default *unindexed* CWBVH.
- **Minimal Prototype:** Standalone compute-only harness dispatching $1\text{M}$ incoherent cosine-hemisphere closest-hit + $1.5\text{M}$ any-hit rays on Sponza (262k tris) and an interior 1.2M-tri multi-room glTF (cooled runs across RTX 3060/mid discrete, Apple M1/M2 Safari 26 & Chrome, Intel Iris Xe/UHD Chrome).
- **Ground-Truth Reference:** CPU `tinybvh` watertight ray-hit distance agreement (100% parity within $10^{-4}$).
- **Measurements:** Effective MRays/s (isolated *and* concurrent with 1080p raster pass), peak single-buffer MB, total BVH+geom MB, WASM build ms, TDR stability over 10-minute run on Intel iGPU.
- **Failure Conditions:** CWBVH speedup $< 1.25\times$ over `three-mesh-bvh` on integrated GPUs, OR total indexed CWBVH+geom exceeds `128 MB` on 1.26M tris, OR effective shaded throughput $< 2\,\text{MSamp/s}$ on Intel iGPU / $< 8\,\text{MSamp/s}$ on M1.
- **Architectural Decision Informed:** Selects BVH backend (`three-mesh-bvh` vs. WASM CWBVH) and determines maximum viable interactive texel density ($10\,\text{cm}$ vs. $15\text{–}20\,\text{cm}$) per GPU tier.

#### Experiment I2: Incremental Optical Invalidation vs. Full Recomputation *(Mandatory Core Validation)*
- **Hypothesis:** `H-ARCH`’s exact Residual Two-Level Surface-Galerkin PCG + Weber-contrast selective tile invalidation matches full global recomputation within $\text{FLIP} < 0.02$ across multi-room chains while re-tracing $<30\%$ of building tiles on localized edits—whereas room-adjacency/PVS invalidation fails catastrophically.
- **Competing Approaches:** (A) Full global recomputation (baseline); (B) Original ARCH-GI room-adjacency/direct-PVS invalidation; (C) `H-ARCH` Residual PCG + Weber-contrast ($\tau_{\text{weber}} = 0.02$) selective tile invalidation + Probe $\mathbf{W}\mathbf{B}$ update.
- **Minimal Prototype:** Procedural 4-room Z-gallery + 2-level skylight atrium benchmark (with 50k-tri furniture occluders) exercising **four transactional edit classes**:
  1. *Multi-room material change:* Room 0 floor $\rho: 0.65 \to 0.10$ (and Room 0 wall red $\to$ white);
  2. *Moving occluder:* Sliding a $2 \times 2.5\,\text{m}$ opaque exhibition divider across Room 1’s doorway beam;
  3. *Topology change:* Cutting a new $1.5 \times 2.5\,\text{m}$ doorway between Room 1 and Room 3 (and extending a wall by $2\,\text{m}$ with metric-anchored tile keys);
  4. *Sun azimuth sweep:* Continuous $90^\circ$ rotation over $3\,\text{s}$ at 60 fps.
- **Ground-Truth Reference:** Converged `three-gpu-pathtracer` / Mitsuba 3 reference ($\ge 4096\,\text{spp}$, matched linear sRGB & EON/Lambertian BRDF) rendered for every post-edit state and 180 scrub timestamps.
- **Measurements:** Per-room mean/p95 FLIP and log-RMSE (specifically tracking non-adjacent Rooms 2 & 3!); fraction of tiles invalidated & re-traced; recovery time to $\text{FLIP} < 0.03$; scrub lag/flicker RMS; max coarse-to-fine handoff pop ($\Delta\text{FLIP}$ across settle boundary).
- **Failure Conditions:** (a) `H-ARCH` exceeds $\text{FLIP} > 0.03$ in any un-invalidated room after any of the 4 edits; (b) `H-ARCH` invalidates $>80\%$ of tiles on localized Room-1 divider moves (no locality win); (c) control-variate scrub handoff produces visible pop ($\Delta\text{FLIP} > 0.03$ over $150\,\text{ms}$).
- **Architectural Decision Informed:** Directly validates or falsifies the residual invalidation math, determines optimal $\tau_{\text{weber}}$, and decides between **`H-ARCH`** vs. **Alt A (`No-Coarse-Solver`)**.

#### Experiment I3: Zero-Separate-Pass Form-Factor Harvesting, Directional Basis & Gutter Bleed
- **Hypothesis:** Harvesting $\hat{F}_{IJ}$ from fine gather rays (+ Sinkhorn reciprocity clamp) matches exact geometric form factors within $<3\%$ radiosity error by $16\,\text{spp}$; RGB SH-L1 + Hallucinated ZH3 (24 B) and IrradZ HHD (16 B) avoid MonoSH chromatic errors and AHD bilinear overshoot; $32\times 32$ tiles with 2-texel gutters eliminate seam artifacts during À-Trous denoising.
- **Competing Approaches:** (A) Harvested $\hat{F}_{IJ}$ (naive cosine vs. portal-stratified) vs. dedicated explicit form-factor ray pass; (B) MonoSH (16 B) vs. AHD (16 B) vs. IrradZ HHD (16 B) vs. RGB SH-L1 + Hallucinated ZH3 (24 B) on normal-mapped walls lit by warm floor + cool sky; (C) $16\times 16$ (1-texel gutter) vs. $32\times 32$ (2-texel gutter) under 3-pass bilateral denoising.
- **Minimal Prototype:** Single sunlit gallery + 2-room doorway scene with bumpy plaster/wood normal maps, warm rug, and cool sky window.
- **Ground-Truth Reference:** Offline path-traced normal-mapped reference ($\ge 4096\,\text{spp}$) + exact analytical/high-spp form-factor solve.
- **Measurements:** Radiosity relative error at 64-ray cold burst, 4 spp, and 16 spp; normal-mapped FLIP and chromatic error; seam energy discontinuity across chart junctions; WebGL2 `RGBA16F` vs. `RGBM` decode parity.
- **Failure Conditions:** Portal-stratified harvesting retains $>8\%$ error in adjacent rooms at $16\,\text{spp}$ (requiring a dedicated explicit portal form-factor pass); 1-texel gutters leak visibly across denoiser passes (mandating $32\times 32$ / 2-texel gutters).
- **Architectural Decision Informed:** Locks tile dimensions, gutter width, authoring vs. published directional format, and form-factor build pipeline.

#### Experiment I4: Optical Zone Probes vs. Imported Dividers & Specular Reflection Cascade
- **Hypothesis:** Combining hard `zoneId` barriers with intra-room DDGI Chebyshev moments + Probe-to-Tile $\mathbf{W}\mathbf{B}$ keeps Light-Leak Index $< 10^{-4}$ across $10\,\text{cm}$ walls AND prevents leakage across freestanding interior exhibition dividers while tracking sun scrubbing with zero lag; Hi-Z SSR + Zone-Aligned PMREM PCC achieves acceptable reflection parity on WebGL2, with 1-ray BVH cache fallback needed only on curved glossy walls.
- **Competing Approaches:** (A) Uniform Three.js `LightProbeGrid` vs. (B) Uniform DDGI (`pmndrs/gi`) vs. (C) `H-ARCH` Zone-Partitioned Probes + intra-room DDGI + $\mathbf{W}\mathbf{B}$; (D) Sky envMap vs. SSR + Zone PCC vs. + 1-ray BVH Surface-Cache hit on curved travertine pavilion.
- **Minimal Prototype:** Thin-wall sealed-dark-room + cluttered exhibition divider scene + curved glossy pavilion.
- **Ground-Truth Reference:** Offline path-traced reference ($\ge 4096\,\text{spp}$).
- **Measurements:** Light-Leak Index in sealed dark room and behind freestanding divider; scrub lag (ms) on imported furniture vs. walls; specular FLIP on flat floors, doorway views, and curved walls; WebGL2 FPS.
- **Failure Conditions:** Intra-room DDGI still leaks visibly behind thin ($5\,\text{cm}$) exhibition panels (requiring higher-res depth octahedra or chart promotion for large dividers); Zone PCC distortion on curved walls exceeds acceptable visual threshold without BVH fallback.
- **Architectural Decision Informed:** Finalizes probe format, large-divider promotion threshold ($A_{\text{chart}}$), and whether Phase 4 BVH glossy reflections are required.

---

### Part B — Repository-Dependent Experiments (Requires Biskiq Codebase Access)

#### Experiment R1: Scene Telemetry Audit & Parametric Chart Stability Probe
- **Hypothesis:** Across real Biskiq authoring projects, canonical architectural + procedural elements comprise $\ge 40\%$ of visible opaque surface area, emit stable metric-anchored `LightableSurfaceChart` coordinates across live mitered-junction/opening edits, and render without Three.js r187 per-mesh CPU bottlenecks.
- **Competing Approaches:** `H-ARCH` (`LightableSurfaceChart` tile cache) vs. Alt B (geometry-agnostic world-space spatial hash cache + publish `watlas` bake).
- **Minimal Prototype:** Instrumentation script over 10–20 representative Biskiq scenes measuring area ratios, draw-call structure, live edit UV invariance under wall drags/boolean cuts, and r187 `WebGPURenderer` CPU/GPU frame breakdown with/without `BundleGroup`.
- **Ground-Truth Reference:** Existing Biskiq authoring sessions and real user edit traces.
- **Measurements:** Canonical vs. procedural vs. imported surface area ratio; UV stability rate across 50 representative parametric edit transactions; CPU submission ms; active shader/material variant count.
- **Failure Conditions:** Canonical + procedural area $< 40\%$ across median scenes (triggers pivot to Alt B); parametric boolean/miter edits break metric-anchored UV stability on $>20\%$ of transactions (triggers pivot to `(surfaceId, quantizedWorldPos)` spatial-hash tiles).
- **Architectural Decision Informed:** Final Go/No-Go gate committing to `H-ARCH` vs. geometry-agnostic world hash caching before Phase 2 implementation.

---

## 9. Unresolved Research Questions

1. **Coarse-to-Fine Scrub Transition Under Moving Sharp Sunbeams:** Control-variate residual modulation works cleanly for smooth diffuse bounce shifts, but when a sharp direct sunbeam sweeps rapidly across a dark floor rug onto a white wall, indirect bounce shifts spatially within a single $1.4\,\text{m}$ parent tile. Does blending with $\gamma_I$ eliminate double-shadow ghosting, or do $2\times 2$ sub-tile coarse nodes ($0.7\,\text{m}$) or Silvennoinen-Lehtinen local probe weights become necessary for cinema-grade scrub transitions?
2. **Efficient Dynamic Occluder Invalidation of Harvested $\hat{\mathbf{F}}$:** When a freestanding partition moves from $\mathcal{V}_{\text{old}}$ to $\mathcal{V}_{\text{new}}$, identifying which rows/columns of $\hat{F}_{IJ}$ had rays intersecting $\mathcal{V}_{\text{old}} \cup \mathcal{V}_{\text{new}}$ without storing ray-segment trees (Bala et al. 1999) requires a lightweight conservative test (e.g., coarse shaft-AABB overlap inside the affected `Zone` + portal-connected pairs). How tight is Zone-local shaft testing in cluttered galleries?
3. **Sub-Pixel / Grazing Architectural Specular Without Hardware RT:** On glossy curved walls and multi-room doorway views (where both Hi-Z SSR and box-projected Zone PCC fail), can 1-ray BVH surface-cache reflection tracing combined with **Spherical Harmonic Exponentials** (Silvennoinen et al., HPG 2025) for mid-roughness ($0.3\text{–}0.7$) stay under $2\,\text{ms}$ on Apple M1/M2 without temporal smearing?
4. **Adaptive Publish-Time Relighting Within WebGL2 Download Budgets:** If published visitors require interactive time-of-day control on WebGL2 without compute shaders, what is the compact Pareto frontier between **Silvennoinen-Lehtinen Local Probe Reconstruction** vs. **Moving Basis Decomposition** (Silvennoinen & Sloan, EGSR 2021) for 20-room exhibitions under a $10\text{–}20\,\text{MB}$ asset payload?

---

## 10. Concrete Assumptions Requiring Later Repository Inspection

Because this review was conducted without access to Biskiq’s repository, **none of the following are treated as existing contracts**; each must be verified directly in code before implementation:

1. **Renderer & Material Stack:** Verify whether Biskiq currently runs Three.js r187 `WebGPURenderer` + TSL node materials + `RenderPipeline`, or legacy `WebGLRenderer` + GLSL `ShaderMaterial`/`onBeforeCompile`. Verify whether raw WGSL compute pipelines (`ComputeNode` / `GPUDevice` interop) are accessible alongside Three.js scene buffers.
2. **Geometry & Parametric Topology Contracts:** Inspect how straight/curved walls, mitered junctions, sloped roofs, slab cutouts, stairs, and openings generate `BufferGeometry` and whether stable `(surfaceId, faceSide)` identifiers and metric-anchored $(s, y)$ coordinates can be emitted without refactoring the core geometry kernel.
3. **Room / Level / Zone Representation:** Check whether Biskiq maintains watertight 3D room enclosures, explicit interior/exterior opening classification, partial-height partition metadata, and vertical atrium/stairwell connectivity—or only 2D floorplan polygons.
4. **Transactional Edit Event Schema:** Verify whether Biskiq’s state/command store emits granular diffs distinguishing transient drags from accepted commits, single-material reflectance edits, rigid transform deltas `(oldBounds, newBounds)`, and topological edits.
5. **Draw-Call Structure & Shadow Pipeline:** Check whether architectural surfaces are batched/instanced/`BundleGroup`-eligible (critical for r187 `WebGPURenderer` CPU overhead) and how direct shadow maps are managed (whether direct NEE should sample existing shadow maps or trace any-hit rays).
6. **Scene Composition & Hardware Targets:** Measure actual canonical-vs-imported triangle and surface-area distributions on real Biskiq projects, confirm whether cross-origin isolation (`COOP`/`COEP`) is permissible for multi-threaded WASM workers, and confirm minimum target integrated-GPU and WebGL2 visitor hardware tiers (including `EXT_color_buffer_float` / half-float linear filtering support).

---

### Epistemic Classification Summary
- **Established Techniques:** Residual/incremental radiosity, $\mathcal{H}$-matrix hierarchical radiosity, Two-Level Galerkin AMG/PCG, Ureña spherical rectangle sampling, Bitterli portal SAT, Roughton et al. ZH3 & IrradZ HHD, DDGI depth visibility, `GT-VBAO`, Room PCC, CWBVH, On-Surface Caches, Silvennoinen-Lehtinen local probe transfer.
- **Potentially Original Systems Synthesis:** Unifying fine surface-cache tiles and coarse radiosity nodes via zero-separate-pass Monte Carlo form-factor harvesting (+ asymmetric-clamped symmetric Sinkhorn reciprocity projection), coupled with Architectural Room/Surface-Galerkin PCG, Weber-contrast residual tile invalidation, control-variate scrubbing, and synchronized Probe-to-Tile $\mathbf{W}\mathbf{B}$ updates.
- **Speculative Hypotheses (Gated by Experiments I1–I4 & R1):** Apple M1/Intel iGPU effective shaded sample rates under concurrent 1080p rasterization; visual pop-freeness of control-variate coarse-to-fine sun-scrubbing under sharp moving sunbeams; $\ge 40\%$ canonical+procedural surface area ratio in real Biskiq user projects.