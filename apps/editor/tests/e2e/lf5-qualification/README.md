# LF5 spatial skylight qualification

The matched specimen includes two storeys, a 60 mm native Form separator, a courtyard,
an off-camera glTF alpha-MASK screen, a native Form furnishing and a separate glTF
furnishing. The screen alternately seals the window, admits light through the cutoff
or leaves the opening exposed. The shell, native Form and imported furnishings are
rendered as actual receivers. The imported radiometry witness has unit diffuse
albedo, zero metalness and a zero specular factor. The diagnostic camera reads
production materials and isolates indirect sky by excluding the direct-light layer.

The World optical scope registers the drawables, obtains the cold geographic field
from WorldEnvironment's LF4 worker and publishes the real LF5 products. A fresh
detached Visitor Preview builds and renders another Layout specimen through its own
Canvas, renderer and optical scope.

## Reproduce

```sh
cd apps/editor
npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
node tests/e2e/lf5-qualification/run.mjs /tmp/lf5-proof
LF5_PENETRATION=1 node tests/e2e/lf5-qualification/run.mjs /tmp/lf5-penetration
```

The runner verifies the backend and forces fallback by removing WebGPU availability
only in the WebGL2 context. Matched patch reads are floating-point linear output,
without fog, display exposure or output transfer. Patch mean, median and p95 cover
256 pixels each. The independent reference traces 8,192 cosine-weighted rays per
point at nine patch positions and three rotated sequences. Its slab and finite-plane
intersections are independent of both visibility implementations. Both computations
sample the same accepted physical LF4 interpolation. Distances are in metres and
the white diffuse read converts outgoing luminance to incident lux with π.

The browser checks the existing 1% sealed median and p95 limits and the 10%
exposed-reference magnitude limits, with positive support on the window card,
shell and both furnishings. It checks near-versus-recess recovery, dominant
incident hemisphere, cutout attenuation, cancellation, geometry-stable relight,
exposure isolation and cold Preview. The sparse direction oracle compares 4,608
rays per backend with independent intersections. Separate numerical tests cover
solid-angle closure, constant irradiance, chart adjacency and alpha cutoff.

## Representation

The retained hybrid uses the sparse field on horizontal receivers and available
instance support. (Since LF6, horizontal static receivers are also charted from
the budget the sides leave; see the end of this section.) Static non-horizontal surfaces use triangle charts and exact
rectangles formed by connected coplanar pairs. If the side count exceeds 48,
LF5 joins adjacent rectangles along each chart axis before applying the same
whole-mesh limits. A join requires a common full directed edge, matching
orientation and straight continuation within one drawable. Gaps, separate
sides and unpaired triangles stay separate. Cuts still use the original blocker
triangles. The [compiled court regression](../d1-qualification/README.md#resolved-lf5-receiver-regression)
checks both display banks against the higher-density unjoined control.
Lookup stays inside the drawable
and oriented chart. Finite cuts from opaque blockers reject interpolation across
physical wall intersections, including where the receiving mesh is unsplit. A worker traces the geometric hemisphere against a bounded
triangle hierarchy built from the same registered as-built participants. The
chart stores the geometric-normal irradiance and eight nearby cosine
quadratures of the same visibility. Shading normals interpolate within that stencil.
The apertures, occluders and cutout textures are evaluated at the local sample.

A sparse-only control reproduced the original vertical overestimate. The exact
site adjudication had already shown why. Every normal-facing neighbour of the
vertical window card was outside the aperture and observed essentially identical
sky. Exact segment rejection changed which site had weight, leaving no way for
normalized sparse weights to recover the aperture's directional attenuation.
The surface-cache control for every orientation met the room thresholds and
required more samples and visibility work. The hybrid preserves the measured
horizontal solution and corrects the measured side receivers. LF6 later charted horizontal
static receivers too, because one bounce needs them; this specimen's results and
costs with that change are recorded in the [LF6 README](../lf6-qualification/README.md).

The coarse sparse publication uses at most 12 sites and 72 faces. The settled
specimen uses 120 sparse sites at 2 m over occupied extents about 8.53 × 5.13 ×
4.06 m. The settled publication installs both representations together. Static
sides without a trustworthy chart retain direct lighting during coarse work or when
unsupported. Source-only changes re-integrate both masks from the same LF4
quadrature and reuse the surface addressing. A geometry or coverage change cancels
pending work, detaches the accepted field and retires the superseded inputs. LF3
can capture the matching settled field. LF6 can consume that same physical
direct-sky epoch under the existing one-way dependency.

## Bounds and limits

Surface work has fixed caps of 1,024 mesh participants, 32,768 blocker triangles,
512 charts, 48 charts per mesh, 8,192 chart samples and 1,048,576 retained alpha
pixels during acquisition. World-space charts target 0.27 m spacing and cap each
axis at 18 samples. Each chart admits up to 16 finite cut segments after
joining contiguous collinear spans. Chart overflow is provisional. CPU acquisition and integration workers terminate on
cancellation. Sparse capture yields after at most two faces and transfers one
24,576-byte scratch readback per site. The fixed GPU payload is 2,762,752 bytes,
including 761,856 bytes for surfaces and 30,720 bytes for sparse scratch. CPU
visibility bitsets use 192 bytes per surface sample. (LF6 adds a 4-byte hit
distance and a 3-byte hit-plane normal per blocked direction; see the LF6 README.) Shader bindings use stable
texture identities. Allocation bookkeeping, object overhead and borrowed scene
geometry sit outside the payload totals.

The bounded format can leave a static side provisional when a mesh exceeds
admission limits or has unsupported deformation or coverage. Masked assets can
act as measured blockers. A masked receiving surface needs a chart clipped to
its covered components. Readable masks use the base-level texels and material
cutoff, so differences from mip-dependent silhouettes remain possible. Arbitrary
curved receivers, steep shading-normal perturbations beyond the stencil, and
smaller projected details need separate magnitude evidence. The qualified scope
is the measured Study specimen, its materials and its source states.

## Measured result

The production browser runs passed on headless Chromium on an Apple M2 with
16 GiB RAM and a 960 × 600 viewport. Both backends recorded zero leakage at
every designated sealed median and p95. The largest sparse radial first-hit error
was 5.4 mm, with no hit/miss disagreements in the direction witnesses.

| Metric | WebGPU | WebGL2 |
| --- | ---: | ---: |
| Exposed worst error | 8.69% | 8.97% |
| Horizontal window worst error | 4.57% | 4.57% |
| Vertical window worst error | 3.53% | 3.53% |
| Native shell worst error | 2.11% | 2.11% |
| Native Form furnishing worst error | 1.58% | 1.58% |
| glTF furnishing worst error | 1.29% | 1.29% |
| Open, first and settled install | 86 / 1,001 ms | 269 / 2,606 ms |
| Cold, first and settled install | 192 / 1,168 ms | 442 / 2,797 ms |
| Same-geometry relight | 180 ms | 261 ms |

Magnitude errors are absolute lux differences as a percentage of the matched
exposed reference. Near and recess had positive support and the expected
recovery order. The chart path recorded 52 active charts and 3,960 samples in
the open state. Their retained masks use 760,320 bytes, alongside 1,013,760
bytes of retained sparse visibility. Relight and exposure submitted zero
sparse faces and started zero surface acquisitions. Worst measured face
submission durations were 3.2 ms and 14.9 ms. Opening added 852 faces and
45.6 / 143.5 ms of summed face submission time. Install times include scheduling and worker setup.

**Since LF6.** The table and paragraph above record LF5 as it landed. LF6
charts horizontal static receivers from leftover budget and traces nearest hits
(with a surface-area BVH) instead of any hit. The regenerated
[`evidence/webgpu.json`](evidence/webgpu.json) and
[`webgl2.json`](evidence/webgl2.json) pass the same gate with 81 charts, 6,796
samples and 1,304,832 bytes of retained masks. Surface acquisition takes
1.37 / 1.28 s (WebGPU / WebGL2; 0.78 s before), and open first and settled
install take 62 / 1,632 ms (WebGPU) and 270 / 2,621 ms (WebGL2). The open-state
relight took 203 / 255 ms. The continuous-surface adversary below was rerun
with charted horizontals and still reads zero sealed median and p95.
They are elapsed-time observations rather than frame pacing guarantees.

## Matched-camera draw cost

The retained representation comparison was measured at `18618f737` before
the penetrating-wall correction. It draws the same settled, open 960 × 600 view. After six warm draws
it records 18 single draws and synchronizes the WebGPU queue or WebGL2 context.
CPU submission and fenced wall time are lightweight samples. They include driver
and browser scheduling and do not establish isolated GPU timings.

| Consumer | WebGPU CPU / fenced median | WebGL2 CPU / fenced median |
| --- | ---: | ---: |
| Sparse consumer control | 1.4 / 2.8 ms | 0.4 / 0.4 ms |
| Hybrid | 0.9 / 3.4 ms | 1.2 / 1.2 ms |
| All-orientation surface control | 1.1 / 2.4 ms | 1.2 / 1.2 ms |

The sparse consumer control disables the chart read and uses the unchanged sparse
receiver shader. Its producer still runs, so the control compares drawing only.
The all-orientation control extends the same surface charts to horizontal receivers.
It retains 6,796 open-state chart samples versus 3,960 in the hybrid, a 42% reduction
in samples and visibility bytes for the hybrid. Its WebGPU open-state capture and
settled install took 1.36 s and 1.58 s. The hybrid took 0.77 s and 0.97 s. The
controls were local qualification variants. The production threshold runner uses
the actual hybrid, with no variant override. The JSON contains both control
results, the raw production readings and timing counters. Screenshots are visual
witnesses for the sealed, cutout, open and cold Preview cases. After the cut
guard the standard hybrid measured 0.6 / 1.7 ms (WebGPU) and 1.2 / 1.3 ms
(WebGL2) CPU / fenced medians. These independent browser runs have noticeable
timing variation.


## Continuous-surface adversary

One unbroken floor slab and one vertical wall extend from the sealed room through
a 60 mm dividing wall into the courtyard. The sparse floor showed zero sealed
median and p95 before and after. Before the correction the vertical chart had
0 lx sealed median and 569.6 lx p95 on both backends. After the correction both
medians and p95s are zero. The exterior face keeps 1,431.7 lx against a 1,449.6 lx
reference. With the window open the interior wall reads 108.4 lx against 145.1 lx,
and the floor reads 186.3 lx against 69.0 lx. Both differences stay within 10% of
the 1,659.4 lx exposed reference. The guard adds 128 KiB of fixed GPU storage and
reuses cut addresses across relights. There were no chart omissions in the tested
adversary. [Before and after browser readings](evidence/continuous-surfaces.json).

With LF6's horizontal charts (`afterLf6HorizontalCharts` in the same file) the
slab is charted and cut by the dividing wall. Both backends read zero sealed
median and p95 on both continuous seams, sealed and resealed. With the window
open the floor reads 63.2 lx against the 69.0 lx reference (the sparse floor
read 186.3 lx), and the wall still reads 108.4 lx against 145.1 lx.

## Independent specialist disposition

| Recommendation | Disposition | Reason |
| --- | --- | --- |
| Receiver-local directional visibility and CPU hierarchy | Adopted in LF5 | Both browser backends clear the same magnitude bounds. Both products share one geometry invalidation, LF4 quadrature and optical publication. |
| Cross-wall support rejection | Adopted in LF5 | The continuous vertical wall reproduced 569.6 lx sealed p95 against zero in the reference, over 31% of the exposed reading. A bounded plane slice of the same opaque blocker snapshot produces finite cuts. The receiver discards only taps whose segment crosses a cut and renormalizes the rest. |
| Make the surface cache primary for every orientation | Retain the hybrid | Primary passed the original room. The hybrid used 42% fewer open-state chart samples and settled faster on WebGPU. Primary did have a lower fenced draw median in one WebGPU comparison. The horizontal sparse path also passes the sealed unsplit slab adversary. **Revisited by LF6 (owner acknowledgement pending):** a one-bounce ceiling needs charts, so horizontal receivers now take leftover chart budget and this room retains the 6,796 samples this row rejected. Sides keep priority, the gate and the slab adversary still pass, and settled install is 1.6 s against 1.0 s (WebGPU). |
| Adaptive oriented surfels and fractional bins | Defer | LF5 is already UV-free. Its local chart count can still vary with tessellation and its current vertex-based domains are revision-local. Area-driven placement is a candidate for dense curved imports or a measured chart-cap failure. Surfels on the same geometric plane also need explicit blocker separation. Compact bins need a matched relight and fine-cutout test because averaged sky and transmittance can lose within-bin correlation. |
| Scalar AO, bent normals, probe weighting and further lattice tuning | Reject for this aperture | All eligible exterior sites had the same directional input. A scalar fit under the first sky would still miss the relit reference by about 18% of the exposed reference, over the existing 10% bound. |
| Directional shadow bank or radiance cascades | Defer outside LF5 | A shadow bank is a separate producer with unresolved grazing, cutout, bandwidth and per-pixel cost. Cascades do not supply receiver-local aperture visibility by themselves. Neither has matching Biskiq evidence that warrants replacing the qualified field. The report's simulated error and timing claims are hypotheses for this renderer. |

The LF5 charts are disposable products, with no authored UV requirement and no
surface identity that survives a mesh revision. LF6 consumes the complete
physical irradiance at the actual covered hit. It does not need a new surfel
lookup. S1 owns oriented surface correspondence and real coverage domains.
V1 owns ordered first-covered-hit queries, parity, alpha footprints, finite
segments and uncertainty. LF5's any-hit worker and raster verification do not
claim that query contract. D1 owns finite-area receiver patches, reciprocal
exchange, covered area and residual checks. A positive direct mask alone does
not establish a conservative or contractive transport operator. Those contracts
provide a clear consolidation point if experiments justify adaptive surfels or
shared visibility queries later.
