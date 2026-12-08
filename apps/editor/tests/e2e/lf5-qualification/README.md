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
instance support. Static non-horizontal surfaces use triangle charts and exact
rectangles formed by connected coplanar pairs. Lookup stays inside the drawable
and oriented chart. A worker traces the geometric hemisphere against a bounded
triangle hierarchy built from the same registered as-built participants. The
chart stores the geometric-normal irradiance and eight nearby exact cosine
integrals of the same visibility. Shading normals interpolate within that stencil.
The apertures, occluders and cutout textures are evaluated at the local sample.

A sparse-only control reproduced the original vertical overestimate. The exact
site adjudication had already shown why. Every normal-facing neighbour of the
vertical window card was outside the aperture and observed essentially identical
sky. Exact segment rejection changed which site had weight, leaving no way for
normalized sparse weights to recover the aperture's directional attenuation.
The surface-cache control for every orientation met the room thresholds and
required more samples and visibility work. The hybrid preserves the measured
horizontal solution and corrects the measured side receivers.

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
axis at 18 samples. CPU acquisition and integration workers terminate on
cancellation. Sparse capture yields after at most two faces and transfers one
24,576-byte scratch readback per site. The fixed GPU payload is 2,631,680 bytes,
including 630,784 bytes for surfaces and 30,720 bytes for sparse scratch. CPU
visibility bitsets use 192 bytes per surface sample. Shader bindings use stable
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
| Open, first and settled install | 65 / 966 ms | 270 / 2,593 ms |
| Cold, first and settled install | 914 / 1,861 ms | 938 / 3,269 ms |
| Same-geometry relight | 172 ms | 714 ms |

Magnitude errors are absolute lux differences as a percentage of the matched
exposed reference. Near and recess had positive support and the expected
recovery order. The chart path recorded 52 active charts and 3,960 samples in
the open state. Their retained masks use 760,320 bytes, alongside 1,013,760
bytes of retained sparse visibility. Relight and exposure submitted zero
sparse faces and started zero surface acquisitions. Worst measured face
submission durations were 4.4 ms and 117.3 ms. The WebGL2 high value occurred
during the first sealed build. Opening added 852 faces and 103.4 ms of summed
face submission time. Install times include scheduling and worker setup.
They are elapsed-time observations rather than frame pacing guarantees.

## Matched-camera draw cost

This comparison draws the same settled, open 960 × 600 view. After six warm draws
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
witnesses for the sealed, cutout, open and cold Preview cases.
