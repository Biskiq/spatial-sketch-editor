# Derivation and implementation contract

[Decision and budgets](README.md) · [Measurements](experiments.md)

## 1. Keep the path measure. Change the integration order.

For source $s$, finite footprint $A$ and observer channel $c$, the linear reading is

$$
Y_{sAc}=\sum_h \sum_{k=0}^{799}0.5\,w_c(\lambda_k)
\int_{\Omega_h} L_s(\lambda_k)\,T_h(\xi,\lambda_k)\,
R_A(\xi,\lambda_k)\,d\mu_h(\xi).
$$

$h$ specifies the source, ordered events **and lobe labels**, side, media, addressed supports, exchange breaks and score owner. $T$ includes geometry, scattering, transmission and visibility. $R$ is the requested response and footprint, including the eye if present. For incident power use the footprint indicator, for density divide by its true covered area, for a display read integrate the product with the actual response. Keep a separate power channel without the signed observer weights. Use the appropriate source units. The half is the quadrature spacing in nm. A continuous eye law needs its own matched quadrature or density.

The underlying projected ray measure in a uniform medium is $dA\,d^2p=n^2|\cos\theta|dA\,d\omega$ for tangential optical momentum $p=n\omega_\parallel$. This explains both the projected-area construction and why copying radiance through refraction with an extra cosine or index factor is risky. Use the landed importance/radiance transport modes, normal adjoint and Fresnel/Beer terms exactly once. Separate delta atoms from continuous densities. This is geometrical optics with the project's spectral and material model. No claim about diffraction, true measured spectra or the accuracy of a missing texture follows.

For each history choose outer variates $z$ (direction, lobe uniforms, wavelength when needed) and inner coordinates $u$ (aperture, destination, or both). Let $f_h$ include the appropriate Jacobian. For a frozen approximation $c_h$ with known **matching** inner integral $C_h(z)$ use

$$
\widehat Y_h=\frac{1}{q_h(z)}
\left[C_h(z)+\frac1m\sum_j
\frac{f_h(z,u_j)-c_h(z,u_j)}{p_h(u_j\mid z)}\right].
$$

Include all discrete choices in the probabilities unless explicitly enumerated. The bracket's expectation at fixed $z$ is the true inner integral. Thus a coarse, even imperfect, geometry model is safe as a control **only if the subtraction evaluates the very same model and the residual has support on both differences**. Sample the union including false positives and missed slivers. If $c=f$ by construction the inner work vanishes. If there is no reliable model set $c=0$. Writing $I(z)=\int f_h(z,u)\,du$, independent inner draws give
$$
\mathrm{Var}(\widehat Y_h)=\mathrm{Var}_{q_h}\left[I(z)/q_h(z)\right]+
E_{q_h}\left[\frac{\mathrm{Var}_{p_h}((f_h-c_h)/p_h\mid z)}{m q_h(z)^2}\right].
$$
 This selects where integration buys the most. The strategy extends [polygon beam tracing](https://my.eng.utah.edu/~cs6958/papers/p119-heckbert.pdf) with stochastic outer scattering and a signed correction, using the [path measure and multiple importance sampling of Veach](https://graphics.stanford.edu/papers/veach_thesis/).

### One owner per score

Keep the WS8 physical partition. In forward order G4 owns $L\,S^+(Q|U)\ldots E$, including the qualified rough-pane event. Smooth straight attenuation has its existing exchange-gap meaning. $LQSQE$ stays ordinary. At a mixed vertex score incident light for the rightful diffuse response **and** continue the specular branch for later destinations. These are separate integrals. Classify using actual history, never a proposal name or a visibility guess.

| History up to this deposit | Estimator | What is excluded |
|---|---|---|
| Gather-eligible distant source, optional allowed straight sheets, one rough pane, uninterrupted to receiver | Retained projected contribution on admitted pieces, existing receiver gather on complement | Same local photon deposit and that part of the old gather |
| Same prefix followed by a chosen broad floor S and a straight segment to an eligible wall | Finite connection from lit floor to wall | Only this longer deposit from forward scatter |
| Block entry/exit or a further sheet, sphere, mirror, narrow focus, unknown topology | Full spectral walk until an exact replacement is certified, with guided launch | No automatic class subtraction just because a previous vertex used a beam |
| Broad eye link to a retained row | One endpoint mixture with the true row evaluated in the exit direction | A duplicate connection score on continuation |
| Ordinary and remaining suffix terms | Existing eligible estimators, optionally controlled by the same residual identity | No newly opened ordinary refracted direct path |

Use a total disjoint selector on *source, event sequence, occurrence, side, support, destination and term*. If a tile uses a control instead of replacement, retain both signed pieces inside its single owner. For an ambiguous support use the original complete class for that domain. Never discard a scored sample after looking at its magnitude. Preserve shadow-off suppression, visibility uncertainty, omitted-tail accounting and all refusal paths. Test mixed U/S, an empty Q set, a gap between two Q runs, TIR, smooth-only glass, ordinary-only and disabled G4. Preserve ordinary sample identities and independent filter groups, including bitwise parity with G4 off.

## 2. A continuous world-space receiver for sharp light

Take the actual solar cone draw $s$ pointing toward the source and the actual sampled sheet microfacets and branch choices. At a homogeneous plane, uniform material, constant normal and fixed $\lambda$, every surviving aperture point has the same outgoing direction $-d$. Between planes, intersection translates point $x$ by $v(a-n\cdot x)/(n\cdot v)$, an affine map. Each ordered face, aperture, reveal and finite blocker clips the common two-dimensional domain. Split overlaps into disjoint pieces, retaining nearer-first ordering. This applies to a series of flat interfaces **after** fixing the normals and branches. Sampling different directions independently per receiver destroys this cheap shared domain.

For a receiver area element the parallel beam subtends equal projected areas, so
$dA_p/dA_r=|n_r\cdot d|/|n_p\cdot d|$.
Multiply by entry cosine $|n_p\cdot s|$ and the source and branch weight. For a covered support $A_i$ the extensive sample is

$$
P_i=W(z)\,|n_p\cdot s|\frac{|n_r\cdot d|}{|n_p\cdot d|}
\int_{A_i\cap D(z)} a(x,z)\,dA_r.
$$

$D$ is the projected visible union. $W$ includes inverse outer probabilities, $a$ contains remaining attenuation. This is the same Jacobian as `receiver-gather.ts#gatherFromSource`. For constant $a$ accumulate clipped area. For each affine aperture-to-receiver piece $x=M u+b$ one can instead integrate in $u$ using incident projected area directly. Prefer that coordinate at grazing incidence. Neither formulation divides by an arbitrarily clamped determinant. Sum preimages where folds overlap. Flat parallel glass is a special case. A thick solid must respect actual internal displacement and branch order. The production rough sheet has its own thin-sheet semantics.

**Store the boundary where the light is.** Bin polygon IDs per addressed receiver tile. For uniform interiors store a moment. At cut cells keep clipped primitives or a sparse subcell integral plus an explicitly corrected residual. Both the D1 right-hand side and the eye read integrate this same representation. A local hit can evaluate the primitive, and a projected pixel footprint integrates intersection with that primitive. For foreshortening use the camera's real differential or unbiased subpixel samples and the actual primary visibility. A hit through a sharp reflection also sees this field. This avoids a screen-only sun overlay and preserves light during motion. Use half-open edge tests with a robust precision path for ties. Never use a centre test as an area integral.

For a box behind the pane, fix the wavelength, face sequence and sampled local scatter. Clip by ordered intersections in entry coordinates. Thickness on an affine interval makes Beer attenuation exponential in an affine function. Integrate over a triangle using stable exponential divided differences with the equal-node limit, or use a constant proxy and sample the remainder with the same entry point. With varying normals, media boundaries, texture, nonplanar supports, weather, clouds or varying visibility, certify only the pieces that still qualify. For a lens or a cylinder, subdivide the entrance chart where Jacobian sign, hit identity or footprint changes. Linearized images near folds are controls. A blind triangle splat cannot certify their peak. Use exact shape queries in the residual and integrate finite preimages. Keep independent full-support rays for unclassified light.

For broad sky keep the near-pane solid-angle proposal and the corrected angular means. Apply the same scheme to smooth angular cells or the solar halo only when beneficial. A linear angular expansion can be integrated against a tabulated material moment. Correct the difference to the true angular evaluation before claiming physical equivalence. A global area sampler near a reveal and unconstrained sky candidate resampling already failed here.

## 3. Integrate the rare return in the useful direction

Let $x$ be a point on the illuminated floor and $y$ on wall patch $B$. Evaluate the **specular** lobe $S_x$ using the pane's incident direction. Before wall response the patch-mean contribution is

$$
\frac1{|B|}\int_B\int_D E_z(x) S_x(d,\omega_{xy}) V(x,y)
\frac{\cos_x^+\cos_y^+}{\|x-y\|^2}\,dA_x\,dA_y .
$$

$E_z$ here is the irradiance contribution of one incoming angular draw. Include transmittance and shading-normal correction as appropriate. The floor's U moment already lost directional information needed by $S_x$. Retain the incoming primitive until this link has been evaluated. Evaluating both lobes against it avoids sending diffuse floor light back through the specular response. The direct floor U row and reflected wall row have different owners.

In the probe draw $z_f$ uniformly across a one-metre floor strip, then $x_f$ uniformly along its lit length $\ell(z_f)$, and $y$ uniformly on $B$. Write $Z$ for the integrand times the strip width and lit length after cancelling the uniform wall density. A competing ordinary forward continuation has likelihood ratio relative to the uniform wall sample
$p=|B|\,q_\omega(\omega)\,p_S(\omega)\cos_y^+/r^2$.
Here $p_S=Y(S)/(Y(S)+Y(D))$ for the actual label-after-direction law. The forward sample returns $Z/p$ on a hit and zero elsewhere. Therefore its hit probability is $E[pV]$ and its second moment is $E[Z^2/p]$ with $Z=0$ when blocked. This estimates the rare-event moment without waiting millions of throws. $p$ is a density ratio and can exceed one in general. This comparison holds the floor sampler fixed. It says nothing about the cost of illuminating every wall.

**Amortize the connection.** For each lit primitive cluster select receiver clusters by projected solid angle times a conservative lobe bound. For a distant smooth pair, a constant geometry/BRDF times exact source area and target area gives $C$. A first-order spatial polynomial uses area and first moments. Evaluate the signed residual on actual connected points, charging the cluster selection PDF. Split near-field, partially blocked or narrow-lobe pairs. Directly sample an aimable broad return, leave sharp chains in the forward sampler. On remaining mixed surfaces compare the landed `full-mixture` and `s-only-proposal` against label-after-direction for the **continuation only**. Given direction, integrating the label removes conditional variance $S^2(1/p_S-1)/q_\omega^2$ in a scalar channel, with cosines absorbed in $S$. It can increase continuation count. Select by error per time. No continuation choice can undo a direct deposit.

## 4. Eliminate broad work, then correct it

On the retained Lambert subset use exactly the assembled, masked exchange $K=\mathrm{diag}(\rho)F$ with the accepted sheet policy. Let $b_c$ be the **already reflected** patch projection of the high-resolution local G4 exitance $d_c$. Solve $(I-K)x_c=b_c$ and read $[d_c(x)+ (Kx_c)_i]/\pi$ in radiance for the patch-constant exchange model. Equivalently add $d_c-b_c$ to $x_c$. Do not reflect twice. Combined minus ordinary solves give the same answer only with identical $K$, restrictions and rounding accounted for. Certify the true residual $r=b_c+Kx_c-x_c$. If $Kw\le q w$ for $w>0,q<1$, then $|e_i|\le w_i\max_j|r_j/w_j|/(1-q)$ by a geometric series. Keep the owning failure state when the contraction proof fails. This bound covers iteration only.

For general transport write $F=b+TF$ on states that include the reverse cut, wavelength, side and event eligibility. $F$ here denotes radiance, distinct from the exchange matrix above. $b$ collects eligible local readings and $T$ transports to the next eligible state with the true lobe and visibility. For a pilot-frozen broad approximation $B$,

$$
F=B+(I-T)^{-1}\underbrace{(b+TB-B)}_{r_B}.
$$

This follows by subtraction. For bounded depth use the corresponding finite telescoping series with its terminal remainder. For an infinite walk require integrability and correct survival weights. If grouping bare physical states into Q and remaining R, eliminating Q gives $T'_{RR}=T_{RR}+T_{RQ}(I-T_{QQ})^{-1}T_{QR}$ and $b'_R=b_R+T_{RQ}(I-T_{QQ})^{-1}b_Q$. This is the reason to do broad work once. The landed Q read has **already** eliminated its contiguous run. Do not apply a second elimination to the gated walk. Use the actual discrete solve as a control for a finer physical model only if the difference is sampled or bounded.

**Practical first implementation.** At a broad eligible eye vertex split off just the next local U or allowed Q contribution. Let $J_x$ be the linear integral of that one link. Use $C_x+\widehat{J_x-C_x}$ with $C_x$ computed from the very same coarse link kernel as in the point subtraction. A usable kernel is piecewise constant on source polygons with representative outgoing response and the centre geometry factor. Integrate by multiplying by covered area. If a centre approximation assumes visible while the point is occluded, the negative proxy **must still be returned** on that sampled target. For this control use an explicit area proposal with support for the entire proxy, including invisible and backfacing parts. A cosine ray alone cannot sample those. Alternatively set $C=0$ and use the tested defensive mixture below. Retain the incumbent continuation for all **deeper** terms, with exactly the extracted next read masked once. Never mask physical traversal. Reuse its hit as one of the endpoint samples only with the true path density, including branch probabilities. Preserve the original direct/continuation MIS pair elsewhere.

For a unit Lambert test let $p_0=\cos_x^+/\pi$ and $P_j$ be a frozen probability over proposed visible-side endpoint polygons. Pick $j$ then draw uniformly on its covered area. On the common visible path,
$$
q=.25 p_0+.75 P_j\,r^2/(A_j\cos_j^+),\qquad
Z=L_j(-\omega)\,p_0/q .
$$
A proposed blocked target scores zero, even if a different bright row is nearer. A cosine hit receives the guide density **only** where the hit lies in the guide polygon. Sum all matching proposal preimages when supports overlap. The tested single segment assumes disjoint, planar endpoint supports, no intermediate events, no singular lobes. For real mixed materials replace the numerator by the true signed response times geometry and use the actual base law. Keep delta and through-sheet connections on their existing support. A zero-weight guide falls back to the full incumbent. A radiance magnitude is useful for proposals only. The scored radiance retains its sign.

The diffuse residual can also correct screen averaging. In a layer the current scheme is of the form $W_i (H L)_i/(H W)_i$ with throughput $W$ and returned light $L$. Constant demodulated light is exact. Even with infinite samples and fixed geometry the error on a varying response $f$ is
$$
 W_i\frac{\sum_j H_{ij}W_j(f_j-f_i)}{\sum_j H_{ij}W_j}.
$$
Visibility changes and gradients survive a same-surface test. At finite count the random denominator and reach can add correlation. Freeze geometry, membership, weights and a normalized linear map $A$ on an independent pilot. Estimate $A F$ with broad samples and $(I-A)F$ with fresh coupled samples, using the same destination measure in both. For row sum one the second is a weighted average of differences. Couple endpoints and random coordinates while evaluating each visibility, material, PDF and path separately. The expectation is $F$. High positive covariance makes differences cheap. Across discontinuities prefer $A=I$ or the analytic boundary model and direct sampling. Independent noisy differences can be worse than raw. A second application of the old nonlinear filter is not this estimator. Keep focused, direct and single-wavelength terms out of the broad filter. This is related to [image-space control variates](https://jannovak.info/publications/CVRendering/CVRendering.pdf) and [controlled mixture sampling](https://graphics.cg.uni-saarland.de/papers/hua-2023-sig-cms.pdf).

## 5. Integrate spectral dimensions that cannot move a path

Use the project's signed dual observer and extensive convention. For a geometry-independent product of $d$ basis-linear spectral factors, the two transition ranges contain only two active basis functions each. Let $t$ be the rising member (the actual cubic smoothstep), and $a_i,b_i$ the two endpoint levels. On that interval
$$
\prod_{i=1}^d[(1-t)a_i+t b_i]=\sum_{j=0}^d {d\choose j}(1-t)^{d-j}t^j C_j,
\qquad
C_j={\sum_{|S|=j}\prod_{i\in S}b_i\prod_{i\notin S}a_i\over {d\choose j}}.
$$
Start with the three pure-channel products in the original basis. On each transition subtract the degree-elevated chord $(1-j/d)C_0+(j/d)C_d$ from interior coefficients. The residual vanishes at the endpoints. This takes $3+2(d-1)$ scalars, seven for a triple. Build coefficients by convolution. Pad shorter products with white. A source times constant tint times receiver colour is the first useful case, provided they really are three such factors.

For each shape $\phi_l$, precompute $\sum_k0.5\,\phi_l(\lambda_k)[w_r,w_g,w_b,1]_k$ globally and over each band. A tiny contraction gives the **exact same discrete quadrature**, power and band sums up to roundoff. This is temporary algebra internal to a kernel. Publish the canonical basis, spectral identity, power and covariance. The estimator/quadrature change must be versioned and validated under the existing contract before use. Do not multiply projected RGB spectra. Factor joint angular response only when certified, e.g. $f=c(\lambda)I(\omega_i)O(\omega_o)$. Store incident moments after $c I$ once, apply $O$ only at exit. Retain deposits for Charlie and other nonseparable queries. A low-rank fit may guide or control after measuring its residual. Never infer incident direction from an outgoing moment.

**Dispatch rule.** Enumerate exact polynomial factors only where scattering coordinates, branch choice, geometry and sampling weights permit. Wavelength-dependent Beer, changing refractive index, TIR, spectral visibility, nonlinear products outside the degree limit and incompatible suffixes take the real node law. Retain enough factors or replay data through the first dispersive split. Use one uniform first node in 0…99 then offsets of 100, each weighted $1/(8p_\lambda)$, $p_\lambda=1/400$ per nm. Aggregate children before computing statistics. If a deterministic prefix was integrated at its earlier deposit, expansion at glass still uses the *unintegrated prefix spectrum*.

An eye suffix $g_k$ acting on spectral signal $f_k$ inside band $b$ needs $E_b[g f]$ for matching node weights. Replacing by $E_b[g]E_b[f]$ loses $\mathrm{Cov}_b(g,f)$, componentwise with observer weights in $f$. Band sums agreeing with RGB cannot bound this. A correction is $\bar f_b E_b[g]+E_b[g(f-\bar f_b)]$. Use the identical band law, conditional node, geometry-dependent eye response and selection PDF on both terms. For exact shapes evaluate $f_k$ directly. For general stored deposits a band mean alone cannot recover $f_k$. Replay matched nodes, retain sufficient joint data or report the measured systematic bound. Test a moving razor edge behind dispersive glass and a saturated step inside one band. The [prior evidence](../../../../docs/qa/g4-stage-6b/ws8-evidence.md) found 0.67% colour error on one tinted-glass control. It does not imply a universal bound.

## 6. Launching, inference and allocation

For the unresolved sun path draw the actual solar direction and any homogeneous pane scatter first. Condition on them and back-project the glass entrance and pane/reveal constraints onto the common launch plane perpendicular to travel. Clip **the same ray's** admissible coordinates, including shifts at the pane. Use the exact polygon area density with Jacobian back to the canonical plane. Sample convex pieces by area with an explicit mixture over indistinguishable routes. For point origins use the shared slope plane with $d\omega=du\,dv/(1+u^2+v^2)^{3/2}$. An uncertain hull is only a proposal. Trace actual occlusion, order and medium transitions. If shapes are empty or nearly singular fall back before the draw. Never normalize by empirical success. Combine base, incumbent caster and clipped proposals, beginning at .25/.375/.375 of total mass where supported. Flatten the existing .25/.75 mixture first so the **unconditional** base stays at least .25. Evaluate every competing density on the same variables, including conditional latent uniforms on the base branch. A change in order is valid only under that common law. Keep any directional atoms separate.

For independent strata $h$ choose counts to minimize $\sum_h V_h/n_h$ at $\sum c_h n_h=C$, with $V_h=\mathrm{tr}(W\Sigma_h W^\top)$ measured on complete source-normalized root contributions including zeros, not on hits. $W$ stacks fixed physical, colour, edge and display objectives with separate world minima. If stratum mass is factored outside the score include its square. Differentiation gives
$$
n_h=\frac{C\sqrt{V_h/c_h}}{\sum_j\sqrt{V_j c_j}}.
$$
Clamp to admitted floors and caps and re-solve for the remaining budget. Use positive conservative floors for rare zero-hit cases, a separate independent validation pilot and actual batch costs including sorting, fails and transfers. For fitted $V_h n_h^{-\alpha_h}$ use $(\alpha_h V_h/(\lambda c_h))^{1/(1+\alpha_h)}$ with the cost multiplier found by bisection. Verify rates out of sample. With correlated groups allocate on joint randomized blocks. A useful split decision follows from variance $[A+B/m]/n$ and cost $n(c_0+mc_1)$, yielding $m^*=\sqrt{Bc_0/(Ac_1)}$ for independent conditional children. Use measured joint variance for correlated wavelength lanes. Keep eight until colour and tails pass.

Freeze choices, scales, geometry, proposals and sample layout before the measured epoch. Use counter-addressable dimensions by source, replicate, root, event and lane group. Extra splits cannot shift later independent draws. Retain unordered scratch, commit sealed ordered prefixes exactly once. IID remains the qualification control. Sobol/Owen is particularly attractive for a few shared aperture coordinates. Use independent scrambles as replicates, fixed power-of-two prefixes and stable dimension assignment, with a defined IID tail for unbounded events. Never treat lanes, sibling vertices, pixels hit by a shared beam or points of one net as independent. Conditional on a random retained field, repeated eye samples estimate only eye variance. Total variance is $E[\mathrm{Var}(Y\mid W)]+\mathrm{Var}(E[Y\mid W])$ for the eye estimate given field $W$. Repeat the entire world or preserve matching replicate-level reads. Refitting to the same samples, optional stopping on a quiet preview and merging old draws with new PDFs invalidate the inference.

## 7. Sharing rays without changing either marginal

For the same primary hit and two eligible straight broad links, let ordinary row probabilities be $p$, U probabilities $q$. **Draw ordinary first from its own stream.** Use the same cosine draw on the common defensive branch. On the guided branch draw $i\sim p$. With probability $\min(1,q_i/p_i)$ share its uniform polygon point and V1 query. Otherwise draw a U row from $(q_j-p_j)_+/\delta$ where $\delta=1-\sum_i\min(p_i,q_i)$. The second marginal is $\min(p_j,q_j)+(q_j-p_j)_+=q_j$. Only this common portion can be matched row by row. If $\delta=0$ no secondary draw is needed. Rejection from $q$ with acceptance $(1-p_j/q_j)_+$ avoids another distribution. The probability of entering the rejection loop is $\delta$ and its conditional mean length $1/\delta$. Yield with the rejection stream intact on long tails. No biased cap. Different partitions require common refinement or separate draws. Restrict this to compatible prefixes.

For overlap $\eta$ the expected segment count is $2-\eta$. With observed $\eta=.402$–.629 the query-only ratio is 1.25–1.46 before coupling costs. Each marginal uses its own PDF, local response and eligibility. Count covariance on the sum. If positive covariance makes the variance-time product worse, use independent draws. Treat the sum-optimized joint probe as an efficiency comparison only. In production the ordinary chart, grouping, CDF, sample allocation, primary coordinates, random stream, ordering and accumulation must be independent of G4, even when absent. Map shared intersections to separate addresses after tracing. The research common-support mesh is convenient for testing, insufficient proof of this invariant.

