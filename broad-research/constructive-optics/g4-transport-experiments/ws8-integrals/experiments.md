# Evidence and reproduction

[Recommendation](README.md) · [Derivation](derivation.md) · [Trial data](observations.json) · [Interactive viewer](explorer.html)

Apple M2, Node 26.7.0, Vitest 3.2.7, `df6f9828e`. Playwright Chromium 153.0.8010.12 on non-fallback Apple Metal 3 for the compute probe. All new experiments use a private module graph or an isolated page. The Exhibition probes use the supplied `buildReal` fixture with authored geometry, sky cache, sources and mean materials. Image loads warn of missing DOM in Node. Texture fidelity, mounted camera, lifecycle and production capacity are outside these tests. The direct producer uses enlarged research headroom (4 GiB), eight replicates, 12.5 cm base, two initial gathers per eligible cell and no mounted progressive allocation. Repeated fields can differ. Use within-run comparisons.

## The edge has a representation floor

[edge.probe.ts](edge.probe.ts) uses the real solar cone, east pane and `scatterForwardSheet`. It hard-codes Exhibition doorway, reveal, rotated block and plinth geometry to test one path class. For each sampled transfer intersect both faces of the reveal and door, subtract projected blockers and integrate on $x\in[8.25,9.25]$ m. The glass block is an occluder for this path only. Its transmitted contribution is separate. Green throughput times entry, exit and receiver factors, unit source, 200 bins each 5 mm.

For four floor cuts, 65,536 point/direction trials each compared membership against actual V1 nearest-hit and onward source visibility. Of 241,497 eligible transmissions 95,497 were lit, zero classifications disagreed and zero queries were uncertain. Use V1's `from` position-error convention. An earlier test started below the numerical floor and misread the clear status. Its data were discarded. No guarantee for untested slivers follows.

| Floor z in m | Ideal cell means | Cell MC 8 × 16 | Integrated IID 16 | Integrated Owen 16 | Integrated IID 128 | Integrated Owen 128 | Reference repeat |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 4.25 | 12.80% | 16.07% | 9.16% | 5.52% | 3.20% | **0.86%** | 0.084% |
| 4.60 | 30.36% | 34.53% | 15.17% | 7.72% | 5.35% | **1.40%** | 0.186% |
| 5.15 | 12.80% | 16.02% | 8.81% | 4.68% | 3.30% | **0.81%** | 0.151% |

The 4.85 m control is dark, so relative error is undefined. Table entries are $\sqrt{E\|X-R\|^2/\|R\|^2}$ over 32 runs with two independent 131,072-draw integrations of the same clipped model for reference and repeat. This numerical reference is insufficient for physical qualification. Ideal means are the orthogonal projection of the reference onto eight aligned 12.5 cm bins. Any piecewise constant readout on this grid has at least that error. Cell MC draws 16 independent positions and directions per cell. It is a transparent control, distinct from the shipping shifted lattice and reconstruction. The 128 arms match directional count. At 4.60 m medians were 0.115 ms for cell MC, 0.110 ms shared IID and 0.254 ms Owen 128. Mean signed integrated error of the latter was −0.029%.

![Projected sun profile and ideal cell averages](edge.svg)

## Wall attribution

[tails.probe.ts](tails.probe.ts) records root ancestry and unfiltered scores. One successful full-count realization of 131,072 roots per source × six, 62,307 U leaves and 218,569 U events. A separate attempt refused forward commit and contributes no observations. A centre-ray scan at 480 × 300 saw 3,154 wall cells. For each parent $r$ and cell $i$ sum lane and return scores before squaring. Rank histories by share of $\sum_{i,r}Y(P_{ir})^2/A_i$. This raw second-moment diagnostic precedes normalization, reconstruction and daylight gathering. It omits cross-cell covariance and subtraction of the squared mean.

| Set | Dominant contributors | Share |
|---|---|---:|
| Visible walls | Sun, transmission → specular → transmission → transmission, one parent-cell | 38.36% |
| Visible walls | Sun, transmission → specular on ground floor, ten parent-cells | 33.76% |
| All walls | Sun, one specular event, three parent-cells | 84.54% |
| All ground floor | Sky, one specular event, thirteen parent-cells | 42.63% |

For a localized test take the reconstructed U table at normal exit, ≥12 primary pixels, ≥3 same-occurrence neighbours, >1.25× their positive median. Rank by excess over median. Four of the first five have a largest raw contribution from the floor return. At (216,38), Y 375.58 vs median 51.50 included sun 327.39 and sky 48.16. The strongest raw deposit was sun r4 ordinal 14114 at (4.700,3.0765,2.5304). At (100,71) the strongest was the longer chain r6 ordinal 3051. Other bright cells have zero raw local deposits. Audit gather and neighbouring transfer separately. This locates a mechanism in the new run. It cannot identify the root of a specific pixel in the pre-split PNG.

### Finite wall connection

`RETURN=1` keeps east-pane transmission then floor S from $x\in[8.25,9.25], z\in[4.2,5.2]$ m. It uses the fixture's roughness-1 floor, segment tests, lobe split and 12.5 cm square wall targets at $x\simeq4.7$. Eight batches of 8,192 per target. See the [second moment derivation](derivation.md#3-integrate-the-rare-return-in-the-useful-direction). Green units omit source scale. Forward probabilities and variances are estimated by change of measure.

| Target centre (y,z) | Mean | Connected CV | Forward hit probability | Forward / connected variance |
|---|---:|---:|---:|---:|
| 3.0765, 2.5304 | 1.5485e−5 | 0.919 | 1.739e−6 | 760,874 |
| 1.47, 6.26 | 3.6844e−5 | 0.897 | 4.231e−6 | 332,116 |
| 2.70, 4.80 | 2.7293e−5 | 0.897 | 3.067e−6 | 454,388 |

These large ratios concern **one prescribed patch and one path class**. Forward work serves the whole world. Brute-force connection per patch pays for every patch and visibility query. Test a shared approximation and sparse correction. No aggregate speed factor is credited.

## The 7% issue is spatial

[bias.probe.ts](bias.probe.ts) measures ordinary G3 with D1 closure in the 100 × 63 WS8 glossy view. For each of five seed pairs at 64 spp compute $e_{br}$, the block mean of filtered minus raw on identical samples, and $x_{br}$, raw block mean. Estimate relative squared spatial bias by $\sum_b e_{bA}e_{bB}/\sum_b x_{bA}x_{bB}$. Cross-products remove independent zero-mean errors in expectation separately in numerator and denominator. Their ratio has sampling uncertainty. Noise is $\sqrt{\sum_p(f_{pA}-f_{pB})^2/(2\sum_p f_{pA}f_{pB})}$ on filtered pixels. Signed change is net block correction over raw sum. Independent 16 spp pilot, fixed ten-times-median mask, complete 5 × 5 blocks only. Historical 5,923 pixels / 218 blocks, current 5,938 / 219. Zero rejected draws. Historical loads `context.ts` and `vertex.ts` at `fcbf65c22` with the rest on current code. Different masks and illumination preclude subtracting columns.

| Floor px, metres, reach fraction | Historical bias² ± SE | Noise | Current bias² ± SE | Noise |
|---|---:|---:|---:|---:|
| 2, .05, .10 | .004495 ± .000231 | .181 | .005224 ± .001489 | .245 |
| 1, .02, .03 | .000639 ± .000107 | .243 | .001649 ± .000299 | .353 |
| 0, 0, .03 | .000329 ± .000096 | .408 | .001048 ± .000311 | .676 |
| 0, .005, .01 | .000041 ± .000015 | .603 | .000166 ± .000069 | .941 |
| 2, 0, 0 | .003059 ± .000229 | .194 | .004393 ± .000796 | .264 |
| 0, 0, .10 | .002820 ± .000443 | .293 | .002545 ± .001356 | .487 |

Default corresponds to 6.70% and 7.23% RMS spatial changes with +0.56% and +0.47% signed changes. The diffuse-only correction yields .004333 and .004733 squared error. It need not add linearly with the specular error. The top positive block product in all ten pairs had a centre labelled west partition diffuse. That label is diagnostic of the centre only. The pixel floor alone reproduces much of the effect. Narrowing reach leaves other minima active. The old 3% result also used a noisier reference comparison. These are exploratory five-pair standard errors. Test a fixed pilot versus the random ratios and a signed residual on either side of each visibility discontinuity before attributing the stripes conclusively.

## Wavelength and compute costs

- The supplied `outputs/wsplit-1.txt` compares 8 × 1,024 roots with an 8 × 8,192 split reference. Floor chroma 3.017→.376, central floor 5.147→.829. Brightness 1.501→.775 and 1.409→1.515 respectively. One realization per method and a shared-method reference. Keep the split and attack conditional brightness separately.
- [split.probe.ts](split.probe.ts) times just two validated forward kernels on identical sun contexts within a run. Four prior modules are loaded from `9b073a498`. Of ten alternating AB/BA pairs per run discard the first two. The first series under load took median 781→1,168 ms per 8,192 roots, with 390 splitting parents and 11,209→15,901 nodes. A separate repeat after the other CPU probes took 627→827 ms, 359 splitting parents and 11,153→15,655 nodes. Zero non-closed roots in these timed batches. Within-series median paired cost ratios 1.46 and 1.30, with outliers. Across runs the root realizations differ. No production validation, queue, gather or publication timing is implied.
- [spectrum.probe.ts](spectrum.probe.ts) compared 1,000 random triples against the actual 800 midpoints. Maximum absolute difference over signed lanes and power was 3.27e−12. Maximum discrepancy between the global and summed band contractions was 5.68e−14. The comparison eight stratified lanes had relative RGB RMS 10.93% on **these synthetic products**, not the production path population. For 65,536 prepacked seven-coefficient rows to four outputs, alternating passes, last 20 of 24, JS loop 2.661 ms, unrolled JS 2.036 ms, generated WASM SIMD f64x2 0.485 ms. Zero differing output scalars between the final JS and WASM results. This compares the same contraction only. Coefficient construction, classification, ordinary lane evaluation, data conversion, and crossing costs outside the one bulk call are excluded.
- [spans.wgsl](spans.wgsl) and [gpu.mjs](gpu.mjs) process 128 precomputed rough directions × 200 floor lines × 200 horizontal bins. Two dispatches project intervals and integrate coverage including blocker overlap. The z coordinate uses each row midpoint. This is a horizontal line integral, not exact 2D area. 1,143,552 bytes for inputs, spans, output and staging. Fresh page per run, first two of 25 passes omitted. Upload, submit, copy, map and JS copy included. Setup 275.2 and 14.6 ms, median .9 and .7 ms, p95 5.8 and 8.1 ms. Node FP64 reference median 11.52 ms after four warmups, same packet for both. Relative RMS 6.27e−5 and max absolute error .000108 on a .26549 peak. The browser and Node loops differ and the GPU uses FP32. No direction generation, editor traffic, display or browser launch cost included. This is evidence to try a bounded compute pass, not whole-frame throughput or a production precision certificate.

## One broad link on the real retained fields

[link.probe.ts](link.probe.ts) asks what a unit Lambert receiver would receive by one uninterrupted link from rows addressable by the published U resolver. Use a complete fixed field per comparison and the true exit-angle lookup. `D1` reads the ordinary closure at the same resolved hits and applies `diffuseClosureScale` in the local receiver frame. `joint` scores the sum on this common subset. They exclude non-resolving supports, through-sheet paths, actual first-vertex lobe selection, other emission, sky, higher continuation and nonseparable cloth. Normal-exit pilot values for D1 use a short normal cast. The exact score uses the actual traced endpoint. This is a controlled test of the link, not the production eye estimator.

Each arm uses 65,536 trials in eight alternating batches with separate streams, after 512 warmups. Compare cosine to 25% cosine plus 75% area targeting. Build a [shared list](cluster.ts) per occurrence, normal rounded in half units and world-coordinate bin. Row mass is $m_i=A_i|Y_i(n)|$. Store $M_g=\sum m_i$, mass-weighted centre and mean normal. Score groups by
$M_g [n_x\cdot d]_+[-\bar n_g\cdot d]_+/\max(.01,\|d\|^2)^2$
where $d=\bar x_g-x$. This distance floor affects probabilities only. Select a group, then a row by $m_i/M_g$ and a point by covered area. The second CDF can use the remapped first uniform. Re-evaluate both densities on actual hit polygons. Blocked aim attempts return zero. The statistic below is the sample variance ratio cosine / guided. Larger is better.

| Probe | U, 1 m groups | U, centre shifted 10 cm | D1, 1 m | Joint, 1 m | Joint, 0.5 m | Joint, 1 m, adjusted for time per 64 reads |
|---|---:|---:|---:|---:|---:|---:|
| Partition at (4.70,1.47,6.26) | 47.34 | 48.74 | 32.10 | 38.90 | 39.96 | 18.46 |
| Wall (0.10,1.50,4.50) | 28.90 | 30.41 | 65.72 | 27.59 | 27.97 | 10.38 |
| Floor (6.90,0,5.90) | 23.26 | 14.87 | 21.22 | 14.01 | 14.66 | 9.76 |
| Ceiling (6.75,3.20,5.04) | 23.98 | 25.72 | 102.31 | 22.44 | 23.37 | 17.49 |
| West floor (2.90,0,3.60) | **2.98** | 3.11 | 6.52 | **3.43** | 3.58 | **3.20** |
| Door (9.40,0,4.70) | 46.43 | 50.32 | 253.84 | 44.00 | 46.11 | 34.25 |

Last column models variance × time using measured cosine and guided per-draw times and charging **both** CDF constructions once per 64 reads, $v_0 t_0/[v_1(t_1+t_\mathrm{prep}/64)]$. The 64 reads are amortization, not a batch directly measured at that size. Joint exact-query time was 14.43–17.98 µs vs cosine 14.82–17.68 µs. Per-centre construction cost 0.29–1.60 ms. Joint preprocessing was 760 ms to make rows and 84 ms to form both sets, excluded from that ratio. The 1 m plan has 1,447 groups / 61,576 positive rows, the 0.5 m plan 4,232. The compact 1 m group array needs 11,576 bytes per FP64 centre CDF. The 1 m trial is the first choice. Share within a small tile and rebuild on a boundary. Never reuse the centre visibility to score the hit.

Mean checks on the joint 1 m arm were −1.30, −1.09, −1.37, +0.15, −0.69 and −0.02 nominal pooled standard errors from cosine. No detected out-of-polygon successful reads or uncertain hits. Some aimed rays resolve to a different row within 1 µm, for instance 56 across arms at the joint ceiling probe. These are rejected as failed proposals. A proper seam/overlap and grazing audit remains necessary. These selected points and finite second moments cannot certify mean parity, global variance, or performance in other views. The west floor warrants a dedicated variance floor and higher sample count. The shift and source experiments build independent fields, so compare ratios to controls in their own runs.

**Rejected alternatives.** A per-centre dense scan with 256 visibility pilot rays and a half-metre occlusion prior achieved U variance gains 66.98, 39.56, 8.04, 34.52, 10.73 and 66.00, but cost 23–42 ms to prepare each point. Shifting the centre 40 cm in a separate field gave only 9.70 at the partition and 3.19 at the door. A [binary light tree](light-tree.ts) packed into 3,645,016 bytes took 229 ms to build and returned time-adjusted ratios 1.41, 5.70, **.71**, 14.91, **.68**, 1.26 for its first distance regularizer. The second regularizer also lost on both floors. Local probability errors compound through the tree. Prefer a single normalized group distribution for this room.

### Do the two broad fields need different samples?

`FIELD=paired` used D1 mass to propose U targets. Its variance ratios were .65, .71, .94, .43, .69 and .78. It **lost at every point**. Separate 1 m D1 and U laws in the same run gave overlap $.25+.75\sum_i\min(p_i,q_i)$ of 46.70%, 56.13%, 62.89%, 40.83%, 62.64%, 40.18%. These probabilities come from normalized row distributions with common support and a shared cosine branch. They predict the opportunity for sharing a segment. The maximal coupling and its queue cost have not been benchmarked. A joint law chosen using U would also cause ordinary output to change with G4. Use a fixed ordinary marginal and share compatible queries via the [coupling construction](derivation.md#7-sharing-rays-without-changing-either-marginal).

## Reproduction

From the named worktree root with installed dependencies, the historic Git objects and supplied `.git/qei/ws8-development/{bench/zz-fixtures.ts,references/sky.bin}`. The Vitest plugin loads the fixture and alternate calculations in memory. Score archived observations offline using Python's standard library. Preserve any refusal on rerun and withhold that trial. Scene identity, machine load and browser cache affect repeats.

```sh
L=broad-research/constructive-optics/g4-transport-experiments/ws8-integrals
python3 "$L/score.py"
python3 "$L/mounted.py"
python3 "$L/plot.py"

# Independent new trials, keeping the original observations
out=$(mktemp -d)
run_trial() {
  tag=$1
  shift
  env "$@" > "$out/$tag.log" 2>&1
}
run_trial history HISTORIC=1 sh "$L/bench.sh" bias
run_trial current sh "$L/bench.sh" bias
run_trial edge sh "$L/bench.sh" edge
run_trial return RETURN=1 sh "$L/bench.sh" edge
run_trial full sh "$L/bench.sh" tails
run_trial a sh "$L/bench.sh" link
run_trial b SHIFT=0.4 sh "$L/bench.sh" link
run_trial tree TREE=1 sh "$L/bench.sh" link
run_trial bins BINS=1 sh "$L/bench.sh" link
run_trial near BINS=1 SHIFT=0.1 sh "$L/bench.sh" link
run_trial ordinary FIELD=D1 BINS=1 sh "$L/bench.sh" link
run_trial joint FIELD=joint BINS=1 sh "$L/bench.sh" link
run_trial paired FIELD=paired BINS=1 sh "$L/bench.sh" link
run_trial spectrum sh "$L/bench.sh" spectrum
run_trial split sh "$L/bench.sh" split
run_trial quiet sh "$L/bench.sh" split
PACK="$out/packet.json" sh "$L/bench.sh" edge
node "$L/gpu.mjs" "$out/packet.json" > "$out/gpu.log"
node "$L/gpu.mjs" "$out/packet.json" >> "$out/gpu.log"
cp "$L/score.py" "$out/score.py"
python3 "$out/score.py" --collect "$out/"
```

The GPU probe launches its own browser, routes the empty document in memory and closes it. It requires an actual Apple GPU adapter. The observation file stores trial aggregates, sorted examples, first profiles and timings. It excludes full histories, images and fixture logs. `score.py` checks trial counts and several invariants. Product gates require the separate mounted protocol.

