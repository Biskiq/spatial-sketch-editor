# G4 handoff · Dynamic illumination on the 16 GB M2

Continue [#647](https://github.com/Biskiq/spatial-sketch-editor/pull/647) on `feat/g4-gpu-completion` through WS7. Keep the [synthesis contracts](../../../../docs/plans/t2-light-and-form/g4-synthesis.md). This research changes the implementation order.

**Build a persistent surface response on the Canvas device.** For gains, recombine complete unit responses. For moving lights, refresh direct visibility and propagate the changed illumination globally. For moving geometry, repair affected paths and update reciprocal exchange. Integrate sharp footprints and solve the stochastic remainder on the same pages. Feed the renderer directly. Start with ordinary geometry and use construction hints where available.

## Evidence that determines the order

[Observations and checkout digest](./measurements.txt) include 17 pending production/test files after `2c60f5c8a`. All [mounted runs](./mounted.mjs) remain **limited by missing strata**. No qualified cold time exists here.

| Mounted exhibition | M2 result |
|---|---|
| Current cold | 24.20 s published, 25.17 s traced final generation, 27.75 s at 64 spp. Of 5.87 s captured compute through traced light, gather consumed 4.63 s and resident photon trace 0.27 s. The older ~22 s baseline used a different gather policy. |
| Reflected U corrected for diagnosis | 23.16–24.73 s traced. Flipping `oneLook` took 20.02 s to publish and 25.56 s traced. Two gather samples per batch, quarter roots and zero smoothing together still took 17.43/18.24 s. |
| Warm edits | Half lamp gain 4.25 s, sky gain 5.58 s, both with zero gather or resident trace. Orb +10 cm 20.72 s, undo 17.83 s, both repeated >4.6 s gather. Current centre bench +50 cm 19.47 s. |

[Combined WebGPU experiment](./gpu.mjs) on exhibition geometry, production intersection code and shadow origins, a moving shadowed point, 3,520 patches and 135,450 RGB links. Each update includes 112,640 shadow slots, diffuse corrections, history and a 960×600 lookup/write.

| Warm uniform update through fence | Median range | Worst run p95 |
|---|---:|---:|
| Two-vector gain arithmetic and write only | 0.5–0.6 ms | 0.9 ms |
| Shadows + two corrections + write | 1.6–2.6 ms | 5.0 ms |
| Shadows + eight corrections + write | 1.9–5.7 ms | 6.8 ms |

This establishes millisecond ordinary GI kernels. The operator was resident. World preparation, changed balance, focused transport, certification, Stage rendering and presentation are unmeasured in this test. **Retain 32 shadow slots per patch here.** Input error versus CPU was ≤5.1×10⁻⁷ relative area-weighted L2 with zero unresolved flags on the validation track. Four slots caused up to 5.05% error on smooth motion and 38.6% on a jump.

## 1 · Deliver one moving-light path behind the comparison switch

Fix these before trusting the comparison.

- [Receiver probes](./probes.sh) found zero reflected U rows versus 3,328 sun and 2,642 moon eligible CPU cell-batches. The shader control restored both. Scale reflected moments and bands with base flux. The unit host probe returned 1/64 at 128:2. Check direction, hemisphere, spectra, nonseparable fallback and undecided events.
- Separate rounding keys from launch dimension 3 and sibling events. Compare fractional remainders against independent bits. Adding float noise before floor gave +0.251 at exact 2²². Freeze scale across append and repair, bound aggregate range and error, subtract original signed limbs exactly, replay or withhold on overflow.
- Merge counts, losses, moments, maps and uncertainty across chunks. Force mid-source fallback against uninterrupted replay. Use one range ledger or replay the source. Reserve old + new + scratch through retirement before allocating. Reproduce sky and lean/spread parity on identical inputs across heads before assigning provenance.

Mount a shadowed lamp, coloured return wall, east aperture, glass block and receiving floor on Stage and detached Preview. Exercise gain, drag, jump, stop, undo and cancellation. Key stable occurrences, sides, coverage, optical laws, sources and spatial dependencies separately. Keep actual geometry, packed pages, D1 rows, Q/U and G3 bindings resident under I1/I2. Route gains around planning and assembly. Eliminate worker maps and object rebuilds. Use content-keyed generation leases.

**Solve `B=b+KB`.** Seed `B*=b_new+J_old` with compatible indirect return `J=B−b`. Correct `r=b_new+K_new B*−B*` globally. Keep ordinary and focused attribution and actual operators distinct. At Q return `(ρE_c+B_c−b_c)/π` once. For frequent gains, store unit responses through return and recompute uncertainty and coverage at current gains. Superposition error was 1.5×10⁻¹⁶.

Across [12 consecutive lamp steps](./response.py), two corrections kept worst indirect area-weighted L2 error at **0.387%**. Blending 90% history with exact new return left 8.09%. A jump left **30.9%** after two corrections, 0.82% after eight and 0.0077% after sixteen on GPU. Schedule by residual. Verify the [contraction bound](../../../../docs/plans/t2-light-and-form/g4-synthesis.md#from-world-acceptance-to-the-frame) including packing and projection. The jump passed the global 0.001 bound with 2.7% indirect error. Require independent dark, local and indirect checks.

## 2 · Extend that path to objects, sky and cold convergence

**Repair rays locally and rebalance globally.** [Factor replay](./balance.py) for west bench +50 cm / glass block +8 cm found 358/93 changed directed rows, 507/245 paired and **2,114 each** after balancing (row L1 >10⁻¹⁰). One warm correction met the D1 bound once new operators were supplied. Keep raw hits, symmetric areas S and balance factors separate. Query old/new/swept bounds against endpoints, open spans, misses, rejected guides and whole bundles. Rediscover connections from both ends and replay changed suffixes. Missing dependencies widen to family or World. A diffuse albedo edit updates reflectance and return. A changed scattering law invalidates dependent paths. Rooms never truncate exchange.

[Production balance](../../../../apps/editor/src/lib/render/diffuse/operator.ts) hit 500 sweeps. Ten red-channel neighbours cannot satisfy even degree-one demands. One needs 0.03281 against 0.01958 available. Factors reached 2.36×10⁴⁰. Keep guarded FP64 projection for degenerate components, the final clamp and loss reporting. Reuse unchanged components exactly. On positive feasible support try `s=exp(z)`, `z_next=z+log(a/(s·(S s)))+0.5(z−z_prev)` elementwise for observed exchange area a. On the largest component (2,136 patches), warm FP64 maximum row L1 error versus production was ≤1.22×10⁻⁶ after 32 updates and ≤1.60×10⁻¹¹ after 64. Reject unstable or uncertified candidates. Check reciprocity, conservation and operator perturbation. Changed balance still needs device timing.

**Replace broad sky gather first.** Reducing sky 32→2 cut gather 4.62→0.79 s but other flux misses rose 4,561→8,775. Reducing distant 128→2 raised peak misses 12→22 for little gain. Erasing estimated forward noise alone left seven peak misses, gather alone four. Erasing both left zero peaks and 19 other flux misses, excluding unsupported strata. This frozen-design sensitivity cannot certify a new estimator.

- Build [joint launch-domain overlaps](../flux/cold/README.md) once per feasible path family, clipped support and directional/spectral stratum. Assign one forward or reverse owner. Retain visibility, throughput and angular weights. Four columns reproduced an affine sky over 40,712 escape directions to roundoff. A 32×64 centre approximation lost a synthetic 2° cap entirely. Keep discs, halo, reflection and dispersion explicit. Re-evaluate changed atmospheric segments.
- The [moving projected disk](./edge.py) needed edge integration on ~2,153 of 16,384 cells. ~2,486 changed per update. A 3×3 mean introduced 11% full-scale error. Use closed integrals under certified geometry and throughput. Otherwise sample the disjoint remainder or use `∫g + estimate(f−g)` on the same measure. Combine signed contributions, descendants and Q/U per replicate before covariance. Preserve [mixture weights, floors, independent pilots and stopping](../../../../docs/plans/t2-light-and-form/g4-synthesis.md#one-estimator).
- Store extensive source/replicate scores, covered area, directional exceptions, lineage and bounds in [adaptive pages](../light-field/README.md). Split on variance and spatial error. Replace parent mass conservatively. Read qualified leaves directly, retaining constrained reconstruction elsewhere. Zero Neumann steps still cost 2.40 s versus 3.28 s in reconstruction. Remove intermediate fields before tuning PCG.

**Publish one progressive solution.** Overlap immutable World uploads, atmosphere, compilation, exchange and support discovery. Start the smallest complete balanced prefix including offscreen causes, remote coverage and every required class. Append deterministic ranges with launch denominators. Publish only coherent coupled generations under the existing rules. Use latest-input scheduling with bounded submissions and cancel superseded work through confirmed retirement. Recheck leases at draw. Never expose stale light or partial iterates. Camera changes touch only the view suffix. Undo reattaches complete exact-key snapshots with fresh tokens and cost-aware eviction.

Use [precomputed transfer](https://www.microsoft.com/en-us/research/wp-content/uploads/2017/01/allfreq.pdf) for fixed inputs, [DDGI](https://research.nvidia.com/publication/2019-05_dynamic-diffuse-global-illumination-ray-traced-irradiance-fields) visibility guards and [correlation-aware reuse](https://research.nvidia.com/labs/rtr/publication/lin2022generalized/index.html) for proposals. Require bounds for [hierarchical blocks](https://graphics.stanford.edu/papers/rad/). Simple 1 m far grouping saved ~19% of links with up to 39% one-product indirect error. Keep sparse exchange. Leave dense cascades, sweeping and showcase features downstream.

Start with CSR. At 16 independent graph copies, sliced ELL reduced eight-product median GPU service from 5.67–5.68 to 4.53–4.69 ms. Select one layout per job by measured end-to-end cost. Adapt concurrency, tile size, retention and refinement to frame headroom and I1/I2 admission. Retain [packed TS and checked CPU exceptions](../../../../docs/plans/t2-light-and-form/g4-synthesis.md#memory-and-language). No language migration or stronger-device claims.

**Development targets.** Aim for ≤5 ms ordinary p95 and current lighting in one 33.3 ms frame, then challenge 16.7 ms. Test <1 s useful cold with concurrent preparation and prefix. For 5 s qualified, test ≤1 s gather, ≤2 s other device work and ≤2 s exposed preparation and tail on one timeline. For 3 s require ≤2 s total device and ≤1 s exposed work. None is demonstrated end to end.

## 3 · Close WS7 on the frozen integrated tree

Preserve every [qualification obligation](../../../../docs/plans/t2-light-and-form/g4-synthesis.md#closeout-contract), [integrated audit](../../../../docs/plans/t2-light-and-form/g4-transport-handoff.md#ws7-integrated-audit) and original fixture. Add **one bright dynamic exhibition variant** in the existing shell. Calibrate daylight and practical lights. Lock and document exposure, white balance and grade per take. Show multibounce colour on a screened neutral receiver beside a coloured wall with a direct-only control. Retain sealed, dark and high-contrast witnesses.

- Script continuous lamp sweeps, reversals, jumps and stops, moving opaque, reflective and dielectric objects, environmental transitions, camera motion, undo and convergence. Show shadow and caustic motion, occlusion and recovery.
- Require **live M2 Stage and detached Preview videos**, synchronized frame traces, settled linear and graded images, independent frozen-pose references and differences. Track input to first correct direct, indirect and caustic presentation, first useful light, independent qualification and settle. Measure lag, dropped updates, stale draws, ghost energy in vacated footprints, leak energy, moving peaks, colour return, clipping and flicker after removing true motion. Freeze tolerances before runs. Repeat without capture. Require owner P6 acceptance in motion and at rest.
- Run both WS7 campaigns including D5, H8, spectral, Q/U, furnace, negatives, 200 independent updates, fresh phase checks, paired cold/warm and evicted journeys and 1/4/8/16-area scaling. Enforce Stage p95 ≤33.3 ms and within 10% of G4-off, cancellation p95 ≤50 ms, zero worker steps >32 ms, zero stale frames or leaks and full memory margins. Record failures and hardware coverage on #647.

## Replay

From repo root run `bash broad-research/constructive-optics/g4-transport-experiments/dynamic/replay.sh` with existing Node, Playwright Chromium, NumPy, SciPy and Pillow. For separate runs export a fresh absolute `OUT`, then pass `math`, `gpu`, `mounted`, `report` in order. Vite transforms are temporary. The mounted harness polls, captures frames and timestamps worker passes. GPU sums can overlap and exclude renderer work. Only `current` uses unchanged optics. Other arms restore reflected U and normalization diagnostically.

WebGPU used CSR / sliced ELL / reverse order, eight warmups and 64 trials per case. Single-graph buffers occupied 17.96–18.03 MB. Pipeline creation took 14–130 ms and decode, pack, upload and binding 16–22 ms. These exclude browser and driver overhead. SSR uses the parity fixture’s matte rows and reports unavailable texture images. Numerical comparisons share discretization. Replicated graphs measure throughput only. Rebaseline after implementation.
