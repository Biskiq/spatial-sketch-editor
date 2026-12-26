# Brief B addendum · Cold illumination through architectural openings

**Compute the set of rays that can arrive, integrate its dominant variation, and sample the difference.** This worked well enough to make structured transport the primary solver for the tested first arrivals. There is no evidence yet that these arrivals dominate the editor's entire cold solve. The biggest improvement over [Brief B](../README.md) came from treating *direction and starting position together*.

## Cold results

Two rectangular emitters and one point lamp face a partition with windows and mirrors. Rays can reach either of two further glazed partitions, a diagonal shade and ten receiving panels. Given the surfaces and cells, the solver discovers the connections. No supplied list of illuminated cells, pilot, training image or previous lighting enters a solve.

| Mixed scene, 960 cells | Median CPU ms | Peak RMSE | Field error | Total power RMSE |
|---|---:|---:|---:|---:|
| World and face-guided points, 8.39 M per light | 730.47 | 0.480% | 0.813% | 0.040% |
| Integrate emitter area at sampled directions | 15.60 | 0.180% | 0.246% | 0.0034% |
| Integrate with deterministic bounds | 1.10 | 0.023% | 0.037% | 0.038% |
| Integrate a control and sample the residual | **0.474** | **0.011%** | **0.028%** | **0.0020%** |

The last three meet a common 0.3% peak and field target and 0.05% total power target. At those tested budgets the hybrid took **33× less time** than direction sampling (bootstrap 95% interval 32–34×), including 0.154 ms of discovery. The deterministic estimate beat direction sampling by 14× but had higher total-power error. Four times as many cells reduced the hybrid advantage to **13.1×** at a 1% peak and field target. A bright point fixture visible through a 2 mm slit produced just five lit cells. Discovery reduced this case from 2.06 ms to about 0.007 ms at better accuracy. That extreme ratio depends on a very sparse answer.

Counting a hit in a feasible region is still noisy. Eight draws inside each discovered region gave **2.66%** field error in 0.437 ms. Integrating the control first brought that to **0.028%** for almost the same time. The estimated sampling SE was 0.0281%.

## Why it works

* **Discovery.** In unfolded parallel planes, a coordinate is x = a + wu + ds, with normalized emitter coordinate u, slope s and depth d. Every aperture edge is a linear inequality in (u,s). Clip two convex polygons, one per axis, reusing each surviving prefix across later apertures and receiver rows and columns. A point lamp sets w = 0. Twelve initial pairs yielded 27 surviving second openings, 35 panel connections, 1,063 contributions and 559 lit cells. A diagonal shade couples the axes. Sweeping between projected vertex events makes the required volume and second-moment integrands polynomials of degree at most five, integrated by three-point Gauss. This extends [polygonal beam tracing](https://publications.ri.cmu.edu/beam-tracing-polygonal-objects) and [visibility discontinuity meshing](https://www.graphics.cornell.edu/pubs/1992/LTG92.pdf) to these finite launch domains.
* **Progressive bounds.** For q = s² + t² the tested cosine transmission laws give positive sums of (1+q)⁻ᵖ. Convexity brackets average throughput between the value at mean q and the endpoint secant evaluated there. The first lower estimate contained **99.925% of reference power** after 0.228 ms. This aggregate says little about individual peaks. Keep it and add the integrated gaps above each parent's tangent. After 3,135 splits the largest per-cell half-width was 0.0982% of the midpoint. No preview pass was discarded. This bound covers integration in real arithmetic. Floating-point geometry needs its own allowance.
* **Beyond a smooth law.** Following [primary-space control variates](https://arxiv.org/abs/2008.06722), add the exact integral of g to an unbiased estimate of f−g on the same domain. A synthetic oscillating angular filter broke the smooth approximation. Eight corrections left 1.02% field error. Integrating its separable cosine term by polygon edge integrals and spending 128 corrections on shade-cut regions reduced that to **0.069% in 1.13 ms**, versus 0.246% in 19.13 ms for direction sampling. The 16.9× gain uses a known harmonic. Fitting an unknown BRDF would cost extra. A control that moves a sharp edge can increase variance.
* **Curved optics.** For the [ball lens](https://iopscience.iop.org/article/10.1088/1361-6404/ad3eef), bound the miss distance in each pupil annulus per wavelength, retain every possible branch and sample the survivors with a shifted three-dimensional net. At 8,192 roots the original sphere peak fell to **0.310% in 7.88 ms**, versus 0.763% in 25.29 ms for the previous ring method. On a tenfold larger lens with a tenfold narrower disc, the net alone missed badly (3.47%). Pupil restriction plus the net reached **0.407%**. No inverse magnification or unique-root assumption is required. Circular averaging still requires symmetry.

## What transfers to G4

The [actual exhibition census](gallery.txt) rejected 11 of 30 direct lamp-to-caster pairs using only partition openings. An ideal mirror face left at most 1,287 of 24,192 lamp–floor boxes. The authored panel has roughness, so that last mask can guide a control only. Retain full-support paths for rough tails, side exits, curved occlusion and all unproved words. A thick dispersive block needs wavelength-specific Snell bounds or a coupled residual with support outside the proxy. Share geometric moments across compatible spectra and source basis weights, never across differing visibility without correction.

The measured problem has ordered layers, thin angular filters and ideal mirrors. **General building discovery, diffuse exchange, view transport, reconstruction, WebGPU and production f32 closure remain unmeasured.** With a 33× local gain, a 10× total speedup requires about 93% of cold time to benefit. [G4's own timings](../../RESEARCH-LOG.md) identify substantial work elsewhere. The strongest implication is to make one discovered support feed first arrivals, receiver coverage, error estimates and downstream integration. If those consumers still rebuild their own representations, the measured speedup cannot carry through.

[Experiment details and reproduction](METHOD.md) · [All cold measurements](summary.txt) · [Sphere](pupil.txt) · [Sharp focus](sharp.txt)
