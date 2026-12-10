# Engineering decisions and planning evidence

The starting runtime is main at `178b323de58f`, with the four LF specifications on `ff226d680` and the source consolidation on `28b6e11e4`. The consolidation's lossless source archives, hashes, corrections and original numerical experiments remain the provenance record. This page records the additional decisions and small discriminators for dispatch. It establishes no measured Hall frame rate, convergence time or device certification. [Constructive Optics research](../../../broad-research/constructive-optics/README.md) · [Visual Depth implementation harvest](../t2-visual-depth/implementation-harvest.md).

The post-LF6 [BV1 qualification](./bvh-migration.md) records the two upstream revisions, dependency resolution and hardware probe. Each subsequent [dispatch specification](./README.md#dispatch-graph) owns its reuse decision and differential. The earlier covered-hit result below remains the 0.9.10 control.

## Three discriminating probes

Run from the repository root. Python uses the standard library. The Node probe reads the versions already resolved by the repository lock. It does not add a product dependency.

```sh
python3 broad-research/constructive-optics-experiments/edit-correction.py
python3 broad-research/constructive-optics-experiments/aperture-guidance.py
node broad-research/constructive-optics-experiments/covered-hit.cjs
```

**Changed operator and shared randomness.** Four unequal-area patches in two bays have reciprocal exchange areas, one cross-bay link, heterogeneous absorption after repaint and fixed unit source in patch 0. Compute the exact old solution and compare one two-group correction on the **new** area-weighted residual. A grouping crossed between bays provides an equal-dimensional negative control. This instrument uses a tiny dense solve solely to expose stability. In the same script enumerate exactly the variance of a two-stratum PDF-weighted correlated difference with a known old integral. Measured with Python 3.13.1. [Script and all coefficients](../../../broad-research/constructive-optics-experiments/edit-correction.py).

| Coarse system | Residual after raw step / before | Selected α | Residual after guarded step / before |
| --- | ---: | ---: | ---: |
| Current, bay grouping | 0.034059 | 0.997692 | 0.033981 |
| Current, crossed grouping | 0.208285 | 1.000000 | 0.208285 |
| Stale, bay grouping | 3.422300 | 0.225822 | 0.061626 |

A frozen fine matvec makes the residual check possible even when the coarse estimate is stale. A geometric clusterer could also find these bays. The experiment supports the guard and equal-dimensional comparator, not a semantic speedup. In the two-stratum test the source edit reduced variance from 0.2025 fresh to 0.0025 paired. The moving-edge edit raised it from 0.5625 to 1.5625. D3 charges old evaluations and estimator variance, and can turn pairing off.

**Opening as proposal.** A receiver below two finite rectangular apertures sees unit sky. Only the larger aperture is labelled. Integrate E/π by a 128×128 midpoint area quadrature on each opening as the independent reference. Draw 48 independent deterministic runs of 4,096 samples from cosine sampling, a 75% primary-opening proposal with 25% cosine, or an intentionally unsupported primary-only proposal. The second run blocks the tagged opening while retaining its sampling guide. RMSE is across runs around the quadrature reference. [Geometry, PDFs and seeds](../../../broad-research/constructive-optics-experiments/aperture-guidance.py).

| Tagged opening | Reference E/π | Cosine mean / RMSE | Mixture mean / RMSE | Tagged only mean / RMSE |
| --- | ---: | ---: | ---: | ---: |
| Open | 0.030374 | 0.029953 / 0.002454 | 0.030410 / 0.001596 | 0.027815 / 0.002559 |
| Screened | 0.002560 | 0.002431 / 0.000814 | 0.002604 / 0.001562 | 0 / 0.002560 |

The guide improved the open case, spent most of its work on blocked rays in the screened case and lost real light entirely when used exclusively there. This selects a full-support proposal with measured fallback in D3. It does not measure a 4D learned field or browser throughput.

**Covered hit.** Queried the actual installed `three-mesh-bvh@0.9.10` with Three 0.187.0, Node 26.7.0. In indirect-index mode the nearest geometric face was triangle 0. Rejecting its transparent test texel left a covered triangle at 4 world metres under 2× instance depth scale. The 3 m segment was clear and the source index order remained intact. This validates the distance conversion and the need to continue after coverage rejection. The alpha predicate is synthetic; V1 must qualify real texture sampling, broad-phase updates and coincident surfaces. [Runnable assertion](../../../broad-research/constructive-optics-experiments/covered-hit.cjs).

## Decisions carried from the research

| Finding or candidate | Selected engineering consequence |
| --- | --- |
| Existing LF shoulder and topocentric checks; Codevember pass/resource ownership; Solis directional irradiance, distance moments, relocation/classification and Mitsuba bridge | Keep LF1–LF6, the real two-backend display oracle, localized PMREM and bounded capture regime. Reuse the independent exporter equivalences and allocation discipline. Native HWRT, cascade churn and perpetual probe rotation buy no capability during ordinary Stage orbit. [LF dispatch evidence](./initial-batch.md) · [LF4 and Solis](./environment-and-illumination.md). |
| H-ARCH, PLR, H-matrices, ZH3, sparse SH and lightmaps | Carry incident diffuse separately from receiver colour. A receiver albedo edit can change its own incoming light. Use coarse geometry-corrected exchange and receiver-local final gather; spatial samples bridge uncharted/moving receivers. Area/distance alone cannot bound hidden aperture error. Solve only the Lambertian subproblem in D1; choose area-weighted guarded correction in D2. FP32 accumulation and scoped FP16 irradiance tiles precede lossy directional compression. An immutable lightmap is an I2 consumer, with no bake requirement on editing. [Transport research](../t2-visual-depth/light-transport.md). |
| Two-room spectral radius 0.182 with room coarse correction vs 0.784 Jacobi; six-room room/alcove 0.530/0.058; stale 0.95→0.50 albedo diverges at half damping but contracts at quarter in that model | Use measured fine exchange and per-patch albedo; retain room-only failure and same-dimension geometry/algebraic controls. Never infer GPU speed from matrix eigenvalues, assume SPD for a noisy operator or reuse a factor after its source changed. [Original experiments and reproduction](../../../broad-research/constructive-optics-experiments/README.md). |
| Edit residual, path-space differences, portal proxy fields and projected edit masks | Choose QB as prior, new fine residual globally, PDFs with full support, independently matched baseline for paired paths. Edit bounds and first crossings prioritize work. A local shadow segment cannot certify every path to a remote surface. A persistent portal emitter would duplicate transport. [Corrected estimator](../../../broad-research/constructive-optics/constructive-transport.md). |
| Parameter-space ReSTIR, moving bases, fitted local transfer and repeated assemblies | Use exact source linearity and bounded provisional bracketing; general forward deformation manifolds have no certified smoothness at a first slit. Use block elimination before lossy cage compression; count outgoing fields and per-instance incident work. Geometry instancing is already in the baseline. |
| Optical glass, photon transport, SHE, caustic meshes, analytic AO and screen-space effects | Select metric BVH paths and shrinking-radius surface photon density for G3/G4; PMREM, one planar view and bounded thin-sheet composition serve immediate navigation. A single-plane caustic mesh, screen-only refraction or painted contact patch cannot cover the Hall's off-camera paths, receivers or shelter. Qualify stock physical lobes and the actual P7 failure. [Optical fidelity](../t2-visual-depth/visual-fidelity.md). |
| Fabrication hints, statistical layering, filtered normals, spectral upsampling, wetness | Use keyed domains for binding, separate stock from tool axis, closed lobe families, slope-aware mips and explicit spectral approximations where wavelength matters. Use corrected water-interface series. General layer graphs, stochastic authoring shaders, native cloth/erosion and factory-built aging are unnecessary for the commissioned witnesses. [Cross-domain corrections](../../../broad-research/constructive-optics/constructive-knowledge.md). |
| Spectral atmosphere, counterfactual skies, inverse placement, cloud slab, local fog | One effective forward evaluator drives Sun/Moon, visibility, diffuse, reflection and art. Select layered atmospheric LUTs plus bounded local media and forward-certified inverse candidates. A phase-only sky colour shift or full fluid simulation cannot deliver the requested combination of editability and coherent response. [Celestial mathematics](../t2-visual-depth/celestial-environments.md). |
| Screen-space brush guides, miniature scale, artistic path manipulation, temporal and acoustic proposals | Geometry-anchored seeds and explicit path-class gains preserve editing and navigation. Keep physical readings accessible before art/display transforms. Do not introduce a temporal construction-history or acoustic domain for these witnesses. |

The archived 500,000-sample and assumed million-rays/second calculations are sizing examples. I2 budgets include retained and staging copies, geometry, texture/worker copies, acceleration, samples, variance and cancellation. They are implementation trial limits and failure policies. End-to-end benefit and the lowest-cost producer at matched optical accuracy are decided by [production-integrated Laboratory comparisons](./laboratory.md), with a conventional path for every creative exit.
