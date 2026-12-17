# G4 · Evidence and adjudications

Use the [architectural decision record](./g4-architecture.md) for implementation and the
[programme register](./g4-programme.md#research-coverage-register) for the work still owed.
This audit uses the reconciled transport, spectral and density research (including the
continuation) in the [reviewed planning baseline](https://github.com/Biskiq/spatial-sketch-editor/tree/9923874d56da773e22edaec974eae69b83b1a63f/docs/plans/t2-light-and-form).
It distinguishes mathematical tests from repository qualification. None of the following
establishes production G4 image quality, timing or residency.

## Reproduction

From the repository root on Node with native TypeScript stripping (checked on v26.7.0),

```sh
node docs/plans/t2-light-and-form/fixtures/g4-contract-fixtures.mjs
npm run check:docs
git diff --check
```

The [entry point](./fixtures/g4-contract-fixtures.mjs) prints the full JSON on success.
[Independent checks](./fixtures/g4-audits.mjs) throw on failure. No local scene, network,
random environment seed or external package is needed. Compare numeric tolerances across
engines, not string equality at the last decimal. The only production import is the pure G3
spectrum under test. The checks exercise finite models, with deliberate bad alternatives.
Recreate them as repository witnesses tied to real producers after approval.

## Current code and interface consequences

Reviewed `main` at `0e4778b68f1827eb926427536fbdae36901bcdc0` including G3 #584 and D2 #582.
Paths below are relative to [render](../../../apps/editor/src/lib/render) unless linked otherwise.

| Boundary | Finding and required integration |
| --- | --- |
| V1 | [OpticalHit](../../../apps/editor/src/lib/render/optics/types.ts) carries original triangle, mesh revision, instance, range/group, side, barycentrics, geometric and shading frames. [Hit resolution](../../../apps/editor/src/lib/render/optics/hit.ts) prefers drawable ID. Reconcile that shading key with D1's material remap, including repeated occurrences. Coverage is explicit mip 0. Internally unready or uncertain means incomplete. Retain the known LF legacy green versus V1/raster red alpha-map warning. |
| G1 | [Emitter primitives](../../../apps/editor/src/lib/render/emitters/sampling.ts) expose `emitterPoint`, `coneDirection` and paired receiver samplers. [G3 lights](../../../apps/editor/src/lib/render/transport/lights.ts) uses `E/Ω` and a selection proxy. [Point attenuation](../../../apps/editor/src/lib/render/diffuse/sources.ts) includes a floor, Reach, cone and normalized profile. A forward aperture, direction proposal and emitted measure are new work. The old general formula omitted the surface cosine even though its rectangle example included it. |
| G2 and G3 | [Vertex handlers](../../../apps/editor/src/lib/render/transport/vertex.ts) are camera routines. `dielectricVertex` hardcodes radiance transport and can run NEE. `opaqueVertex` can score ordinary emission/closure. Factor shared physics, never call these as a complete forward integrator. [Dielectric](../../../packages/project-model/src/materials/dielectric.ts) keeps η conversion outside PDF. [Band](../../../apps/editor/src/lib/render/transport/context.ts) applies the eye wavelength PDF in `add`. |
| C2 | [Craft split](../../../packages/project-model/src/materials/craft-bsdf.ts) adds Charlie to diffuse and attenuates the coated substrate by a max of directional albedos. [Surface sampling](../../../apps/editor/src/lib/render/transport/surface.ts) first samples a direction, then a physical label based on evaluated luminances. `diffuseClosed` zeros base diffuse but can leave sheen. Test the actual split, including remaining diffuse NEE for sheen. |
| Material admission | [D1 reflectance](../../../apps/editor/src/lib/render/diffuse/reflectance.ts) and [binding](../../../apps/editor/src/lib/render/diffuse/binding.ts) can return zero for sheen and procedural cloth. [G3 shading](../../../apps/editor/src/lib/render/transport/shading.ts) uses D1's rho for the base, derives F0 even when IOR is absent and labels textured and procedural approximations. Neither a positive rho nor a Lambert material name certifies Q. Audit actual resolved terms, C2 tangent parity and wet coverage. Require a shared descriptor and explicit qualification for currently withheld responses. |
| D1 geometry | [Patches](../../../apps/editor/src/lib/render/diffuse/patches.ts) clip triangles and cluster slivers. `patchOfHit` then `globalPatch` resolves contact. [Operator](../../../apps/editor/src/lib/render/diffuse/operator.ts) uses geometric area times accepted/cast. An LF display site is not a quadrature cell. [Exchange](../../../apps/editor/src/lib/render/diffuse/exchange.ts) rejects nonunit sheet transmission before a surface, despite allowing transmission on escape. |
| D1 solve | [Engine](../../../apps/editor/src/lib/render/diffuse/engine.ts) constructs H₀ and rho, retains x and F, exposes a nullable `B/π` lookup. [Solve](../../../apps/editor/src/lib/render/diffuse/solve.ts) forms `b=rho·h0` internally. Provide an immutable operator lease and a reflected-RHS seam. [Direct bank](../../../apps/editor/src/lib/render/diffuse/direct.ts) is an Area preview correction. It is not a general reflected radiance input. |
| D2 | [Hierarchy](../../../apps/editor/src/lib/render/diffuse/hierarchy.ts), [coarse factors](../../../apps/editor/src/lib/render/diffuse/coarse.ts) and [multigrid](../../../apps/editor/src/lib/render/diffuse/multigrid.ts) propose corrections on fixed exchange. The cache stores coarse factors, not a guaranteed inverse of D1. New physical subdivisions require measured new exchange. |
| D3 in flight | [#585 at 0e840df55](https://github.com/Biskiq/spatial-sketch-editor/blob/0e840df55b8e406fa09562b7033c2299853d752b/apps/editor/tests/e2e/d3-qualification/README.md) splits engine phases and adds weighted exchange/gather, aperture support and exact proposal keys. Reuse geometry and mixture utilities where measures match. `PortalGuide` is receiver-cosine based. Area auto, diagnostic histogram and retired production pairing have different evidence. Do not revive pairing or infer independence from a key change. Coordinate changes to engine, exchange, V1 capture and `bounce-d1`. |
| D4 and I1/I2 | [D4](./transport.md#d4--shared-assembly-response-with-global-closure) and [I1/I2](./instrument.md) are intended interfaces on this base. Distinct incident fields, conventional exact block reuse, exterior closure, a single per-Canvas scheduler and lease directory are design constraints. No dependency on an unlanded accelerator or prepared reader. |
| X1 in flight | [#587 at a3f0936b5](https://github.com/Biskiq/spatial-sketch-editor/tree/a3f0936b5a65cb667532c0325a8fc8f72dc4aaa6) adds surface footprints and presentation treatments. Physical caustic measurements and attribution stay independent of artistic emphasis. Check Stage ordering, chart revisions and Preview isolation on integration. |

### What the path fixture proves

The [ordinary path](../../../apps/editor/src/lib/render/transport/path.ts) starts with
`continuation=false`. A continuation with positive base rho and a matching lookup may close on
`β κ B₀/π`, then continue through remaining lobes. A miss continues explicitly. `seenDiffuse`
persists after sampling diffuse, while `causticPrefix` resets on diffuse and becomes
`seenDiffuse` on S. A straight sheet preserves both and previous MIS provenance. Check rect,
sky/disc, emissive, opaque per-lobe NEE and dielectric NEE separately. A V1 refusal on a
straight segment counts an unavailable path. A counter is not the integral of omitted light.

For all 254 nonempty S/D words through length seven, 120 start S and contain D. A hypothetical
scalar closure with a complete initial diffuse run and nonempty suffix `S⁺` or `S*D` matches
70. Six `S⁺D` words have only a primary response. The remaining 44 require more. The narrower
`S⁺D⁺S*` expression matches 56. `SDSD` matches the 70, while `SDSDS`, `SDSDD` and `SDSDSD`
do not. **These are structural counts.** Current G3 excludes caustic endpoints and has no
caustic field. The 70 are neither measured paths today nor a coverage percentage of pixels.

`audit.structural` compares a forward maximal-run oracle to an independent reverse state walk
over all 97,655 nonempty S/Q/U/C/T words through length seven. Exactly one matching cut for
29,442 caustic words, none for 68,213 others. Here C is an identity and T is an attenuating
connector excluded by F. Mutation controls detect losing `SUQ` by gating U, losing `SQTQ` by
ignoring the break, duplicating `SQQ` and skipping primary `SQ`. The scalar two-patch direct
solve agrees with a 32-order sum at `B=(2.3411371,1.4214047)` and local subtraction recovers
the patch mean. Scoring the ordinary 0.5 twice with two caustic scores of 0.1 gives 1.2 instead
of 0.7. These tests cover algebra, not PDFs, medium transitions, visibility or texture sampling.

A second test, `audit.weightedWalk`, sums the expected contributions of a two-state
eye walk for 64 steps on a three-term (Q,U,S) transfer problem. It includes direct Q→Q
exchange and a distinct attenuated sheet route. Independent solution of `(I−K)x=b`
gives (1.675793,1.420273,0.504680). Both proposal distributions agree within 1e−11.
Ignoring the sheet break, gating U and dropping the continuation PDF give maximum errors
0.07487, 0.15723 and 0.62932 respectively. This is an estimator check in a finite linear
model only. Actual BSDFs, free-flight geometry and the compositor still require W1, W3 and W7.

### What must survive replacement

[Trace host](../../../apps/editor/src/lib/render/transport/host.ts) actually uses any eligible
hit among four native quadrant probes, or all five probes when capped at 480 px. Eligible means
non-opaque or sharp metal (metalness ≥0.5 and roughness ≤0.5). Uncertainty defers ownership.
Actual jitter rays can hit another surface. Any invalid sample withholds the pixel, even after
a prior valid pass. A labelled depth/work truncation can still be finite. Test both separately.
[Overlay](../../../apps/editor/src/lib/render/transport/overlay.ts) uploads premultiplied
half floats with linear filtering and One/OneMinusSrcAlpha blending. Mask values can become
fractional after filtering. A primary term present only in raster loses fraction a. Adding
it again over the resolved total duplicates it. The fixture checks constant-signal algebra
at 0, ¼ and 1. Only actual backend captures can verify material, filtering and grade order.

[World G3](../../../apps/editor/src/lib/render/transport/world-g3.svelte.ts) can run punctual
non-geographic jobs without D1. Stylized unsupported skies stay withheld. [Stage](../../../apps/editor/src/lib/render/transport/stage.ts)
uses a 250 ms rest delay, a settled serial and `endedFor`. [Diffuse host](../../../apps/editor/src/lib/render/diffuse/host.ts)
can return null during a solve. The current closure-presence check does not pin a particular
G4 generation. Extend keys and test cancellation in [the worker](../../../apps/editor/src/lib/render/optics/scene.worker.ts),
synchronous final chunks, middle passes, render replacement and retry. Re-run the
[G3 qualification](https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/g3-optics/README.md) and compare on/off.

## Normalization, energy and reconstruction

The production density is `q_i(C)=F_i(C)/(N_i A_C)`, then `K_i=Recon_{i,N_i}(q_i)`.
`F_i` sums conditional scores, `N_i` counts all completed source roots. See
[emission and units](./g4-architecture.md#2-emission-units-and-progressive-normalization).

| Fixture | Result and disposition |
| --- | --- |
| `normalization` | Two 100 W sources under correct global mixture or separate allocation give 100 each. Mixing conventions yields 50 or 200 each. A gain edit gives (300,100). Recomputing proposal probabilities gives (200,200) despite the same total. Stored 300 at gain 3 becomes 200 at gain 2, never 600. Hidden positive channels can re-enable. A never-sampled source requires new work. |
| `audit.field` | Four roots including a miss pair and repeated scores integrate to 7/4. Duplicating histories and N together leaves density unchanged. Two more misses give 7/6. A second stratum has two roots and integrates to 6. Scaling the first by 2/3 and second by 3 gives 19⅙. A zero-root stratum returns pending. |
| `depositAndInterface` and `accounting` | 100 W incident, ρ=0.4 gives 40 W, double application gives 16 W. With 50 W continuing specularly, two incident measurements sum to 150 W. Diffuse outputs 40 and 10 plus absorption 10 and 40 close at 100 W. A duplicated output fails. At air/glass entry the radiance factor is 1/2.25, the power factor 1. Reciprocal exit can cancel the radiance conversion, so use an intermediate reading too. |
| `audit.sampling` | Overlapping proposal mixture integrates a three-cell target exactly. Selection thinning with explicit compensation preserves expected transfer. Unequal-width complete bundle gives 41. Anticorrelated lanes yield zero variance of their sum despite positive marginal variances. Independent half contrasts −1 and 3 give mean squared contrast 5 but expected cross-product 1. |
| `variance` and `audit.field` | 20,000 trials (LCG 12345, 20 Bernoulli roots, p=0.05) estimate **sum** variance 0.94754 against 0.95. Hit-only yields zero. Divide by N² for variance of the mean of raw scores. Aggregate per root before squaring. The repeated-score case gives 0.75 by direct formula and leave-one-out jackknife, versus 0.41667 per score. IID formulas cannot certify one scrambled net. |
| `clippedKernel` | 260² midpoint integration on a half-plane gives edge weight 0.6932 (analytic ln 2 by integrating Z′/Z), 1.1219 one radius in and 1.00006 deep inside. Pointwise normalization fails integrated flux. Retest the reported adaptive +93% overshoot as a stress hypothesis, not a reproduced value. |
| `reconstruction` and `audit.field` | The uniform 64-cell check alone is weak. For areas (1,3,2,4), conductances (2,1,0), a unit first-cell density maps to (0.43590,0.15385,0.05128,0). Weighted mass is 1, unweighted sum 0.64103. Ordinary two-cell averaging doubles the mass. The inverse passes weighted conservation and constant tests. A separately area-balanced compact kernel passes the same tests with impulse (0.49590,0.16803,0,0). Equal invariants do not imply equal smoothing. |
| `progressive` | For 4,000 roots, `Z₀=0.09 m²`, `N_ref=1000`, the uniform field 2 survives every schedule. A unit Gaussian with σ=2 cm reads 16.2677 at the centre under historical smoothing versus 18.9997 at final bandwidth (−14.38%). Splitting changes it by 0.0763%, reducing the internal growth cap from 0.25 to 0.05 by 2.53%. These are analytic disk averages with continuous chunk sizes, not photon observations. Radius slope −0.16643 is an asymptotic check. |
| `audit.field.peakLoss` | Areas (1,3) with density (8,0) collapse and prolong to (2,2). Same mass, 75% lower peak. Rebin by overlap alone cannot restore history. |

## Spectral reconstruction and photometric vectors

With observer column c, basis b and invertible primary transform M, put
`G=∫b (Mc)ᵀ`. Then `w=G⁻ᵀMc=(∫b cᵀ)⁻ᵀc`. The second identity gives an independent
calculation without the RGB conversion or cofactor inverse. For `y=∫bȳ/∫ȳ`,
`yᵀw=ȳ/∫ȳ`. These are exact identities for the same quadrature. Substituting the green
primary for ȳ would compute a different dual.

- `spectral` at 0.5 nm midpoint spacing gives `∫ȳ=106.919735` and
  `y=(0.279445447,0.664464840,0.056089712)`. Basis identity error 1.11e−15,
  photometric residual 5.21e−18. Existing Rec.709 display/importance keeps
  `(0.2126,0.7152,0.0722)`. The green-target integral
  `(0.017065,1.000480,−0.017544)` is not photometric Y. Power is the independent scalar integral.
- `audit.spectral` solves directly in XYZ by pivoted elimination, compares every pinned
  [G3 projection](../../../apps/editor/src/lib/render/transport/spectrum.ts) and the fixture
  (maximum error 3.13e−17), then integrates at 0.0625 nm against the fixed dual. Maximum
  basis deviation 7.95e−8. The observer fit itself is held fixed. This comparison does not
  validate the fit against a separate physical observer.
- Construct two spectra on 430, 490, 540, 580 and 630 nm as the positive and negative parts
  of a null vector of the four rows `(1,w_R,w_G,w_B)`. The JSON gives both spectra. Their
  measured moments agree within 1e−11. Multiplication by `b_R` separates the dual triples
  by 0.00903265 in maximum absolute component. Swapping equal-power red and blue between
  two incident directions of response 1 and 0.2 preserves both marginals yet changes red
  response by 5×. These counterexamples rule out the old universal four-number field.
- `gamut` counts 800/800 monochromatic samples outside the positive octant. The per-line
  **unit display luminance** clamp-to-projection ratios are 2.398× display and 2.282×
  physical Y, not equal-energy spectral averages. Display-preserving projection changes
  physical Y by up to 100.9% (mean 13.2%). Holding physical Y changes display luminance by
  up to 64.6% (mean 11.8%). Neither guarantees recovered spectral power or small hue error.
  The 490/610 pair with equal **CIE Y** contributions is in gamut after summation, while
  per-line clipping adds 21.7% display and 26.4% physical Y. Equal-watt mixing is a separate
  identity control.

### The order of projection matters

For equal power at 450/650 nm, `H₀=(0.4,0.4,0.4)`, `ρ=(0.9,0.2,0.1)`, the
`composition` result with the display-preserving projection is

| Reflected exitance operation | RGB | Maximum absolute difference from spectral first |
| --- | --- | ---: |
| Spectral response before projection | (0.0012296, 0, 0.0005540) | 0 |
| Baseline `ρ · Proj(E_c)` | (0.0012699, 0, 0.0003054) | 0.000248626 |
| Historical diagnostic `Proj(ρ · E_c)` | (0.0023549, 0, 0.0007930) | 0.00112533 |

The reviewed fixture measured the last row under the name RGB first. It cannot stand in for
the middle row. Separate and joint incident projections differ by 0.005897. On two patches
with F rows (0.4,0.3), (0.3,0.4) and `ρ=(0.8,0.5,0.2)`, the solved totals differ by
0.0027855. `B_joint−B₀` reaches −0.0007848 in green. Projection before versus after a
caustic-only solve differs by 0.0004917. `audit` checks the iterative separate result against
the closed-form 2×2 inverse. Joint attribution requires a matched ordinary baseline and an
atomic replacement. There is no general distributive law.

## Capacity counterexample

`audit.memory` computes illustrative simultaneous allocations, **not measured hardware usage**.
Take 32,768 leaves, eight independent replicate fields per source, 12 FP32 moments, 2²⁰ total
roots across all strata, and a hypothetical 32 MiB already charged to other optical CPU data.
Raw blocks alone take 12 MiB per dense source. The example budgets 64 bytes/leaf geometry,
four means and ten covariance entries in FP64 per leaf (counts shared per stratum),
a 76-byte/leaf graph, two FP64 reconstruction buffers, 2,048 live root slots with 128 bytes
per branch/lane, 6 MiB for solver and factors, two 16-byte/leaf display buffers, 2 MiB transfer,
4 MiB prior and 2 MiB metadata/slack. The optional log assumes 32 bytes per score before
additional indices. Each assumption must be measured. A richer U model can exceed this by itself.

| Sources | Lanes × branches × hits | Retain scores | G4 MiB | Shared CPU MiB | Fits 128 MiB model |
| ---: | --- | --- | ---: | ---: | --- |
| 4 | 1 × 1 × 1 | No | 77.125 | 109.125 | Yes |
| 8 | 1 × 1 × 1 | No | 125.125 | 157.125 | No |
| 4 | 4 × 2 × 2 | Yes, 16,777,216 | 590.875 | 622.875 | No |
| 4 | 4 × 2 × 2 | Streamed | 78.875 | 110.875 | Yes |

This rejects a universal 20 bytes/root assumption and a dedicated 128 MiB allowance. It does
not establish a production root cap. Measure actual headroom, replay cost and peak overlaps
before adopting any layout. The old fixture also wrongly excluded caustic-only RHS work from
the ordinary byte-identity test. That case is now an explicit regression gate.
