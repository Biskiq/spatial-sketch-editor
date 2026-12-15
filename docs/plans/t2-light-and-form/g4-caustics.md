# G4 · Engineering brief and supersession record

The [original engineering brief at the reviewed head](https://github.com/Biskiq/spatial-sketch-editor/blob/9923874d56da773e22edaec974eae69b83b1a63f/docs/plans/t2-light-and-form/g4-caustics.md)
and [advisor packets](./g4-advisor-packets.md) record the initial design and its open questions.
The [decision record](./g4-architecture.md) replaces the implementation prescriptions. The
[programme](./g4-programme.md) replaces Q0–Q7 and the subsequent eleven-part sequence.
The [evidence](./g4-adjudications.md) distinguishes reproduced results from hypotheses.

## Commission retained

Use progressive forward photons, physical specular and transmission events and actual editable
receivers. Show focal light and transferred illumination on real surfaces, in indirect views,
in Stage and Live Preview on both rendering paths. Preserve the full target of finite emitters,
sky and bodies, absorption, nested dispersive glass, rough interfaces, G2 sheets, C2 layered
materials and adaptive secondary exchange. Preserve G3's ordinary estimator, editable source
authority, one optical worker and immediate invalidation. No projected-texture substitute,
mandatory bake, screen-only estimate or claim of absolute material metrology.

## Decision crosswalk

| Original brief | Current disposition |
| --- | --- |
| S1–S3, S7, C4, C7 | Classify physical terms. Score incident before selection, continue S with actual compensation. Include incoming directions and sufficient joint moments. Use importance mode. Inspect a single interface as well as the complete slab. |
| S4, §5.7 | Use a declared spectral model, signed dual weights, separate power and response-dependent payloads. Compare first spectral response and nonlinear composition explicitly. |
| S5–S6, C8 | Upstream projected aperture enclosing all geometry, surface cosine for area emission, source strata with conditional weights, root counts including misses and frozen gain basis. Never recompute old selection PDFs. |
| S8, S10–S12, C2–C3 | One incident measure with separate adaptive leaves, exchange patches, solver levels and pages. Reconstruct from `F_i/(N_i A_C)` at the current bandwidth. Clipped disk and progressive history are comparison arms. |
| S9, C6 | Glow/decor is not a second source. Keep physical reflection where supported and explicitly test source recovery. |
| S13–S15, C1, C5 | The caustic RHS is distinct from ordinary H₀. Scalar propagation, directional first arrival, suffixes and primary replacement have separate owners. No blanket direct-bank or combined closure addition. No inter-class MIS. |
| S16–S18, §7 and §8.3 | Streaming, bounded events and exact replay replace mandatory retention. Charge concurrent resources. Reuse final albedo only when the retained basis and upstream transport permit it. |
| §6.4 and §§9–10 | Two ledgers, independent path and publication tests, measured capability gates. No incident-deposit sum as a conservation proof. |

## Historical numerical leads

The original disposable scripts were not retained. Their reported one-dimensional Gaussian
results below motivate the bandwidth controls. They do not validate the old recursion or
establish a production threshold.

| Scheme | Photons | Peak ratio | Integrated ratio |
| --- | ---: | ---: | ---: |
| Fixed radius `R₀ = 0.02 m` (α = 1) | 160 k | 0.961 | 0.999 |
| Fixed radius `R₀ = 0.05 m` | 160 k | 0.793 | — |
| Fixed radius `R₀ = 0.10 m` | 160 k | 0.499 | — |
| Full sum, `R₀ = 0.10 m`, α = 2/3 | 40 k | 0.710 | 1.048 |
| Full sum, `R₀ = 0.10 m`, α = 2/3 | 640 k | 0.797 | 1.027 |
| α-weighted mean, `R₀ = 0.10 m`, α = 2/3 | 640 k | 0.770 | 1.009 |

The aperture experiment reported enclosing versus undersized ratios 0.9999, 0.566 and
0.142. The original text gives conflicting tilt angles (30° and 40°). Re-run with explicit
angles and analytic projected area. The original radius and selection heuristics, assumed
20 bytes/root and approximate arrival timings carry no acceptance authority. Reproduce the
bounded counterexamples with the [retained fixture](./fixtures/g4-contract-fixtures.mjs)
and qualify real scenes under the [new gates](./g4-programme.md#qualification-contract).
