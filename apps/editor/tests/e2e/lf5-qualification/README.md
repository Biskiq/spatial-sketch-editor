# LF5 spatial skylight qualification

The matched specimen uses a two-storey enclosure, a 60 mm native Form separator, a
courtyard, and an off-camera glTF screen loaded through Three's glTF parser and the
World model realizer. The screen closes the opening, admits half of it through the
asset's alpha cutoff, or leaves the real opening exposed. The witness cards acquire
their Lambert materials from the Canvas's MaterialStore. The production optical
scope registers the actual drawables and obtains the cold geographic field from
WorldEnvironment's LF4 worker. A fresh detached Visitor Preview also compiles and
renders an independent Layout specimen through its own Canvas and optical scope.

## Reproduce

```sh
cd apps/editor
npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
node tests/e2e/lf5-qualification/run.mjs /tmp/lf5-proof
```

The runner observes the actual backend and forces fallback by removing WebGPU
availability only in the WebGL2 context. Matched patch reads sample floating-point
linear output on a witness-only camera layer without body lights, fog, display exposure
or the output transfer. Each patch's mean, median and p95 cover 256 pixels. The
reference integrates 8,192 cosine-weighted rays at each of nine patch points, with
three independently rotated sequences. Slab and finite-plane intersections are
independent of the production raster and its direction weighting. Both computations
read the same accepted LF4 radiance interpolation. The scene uses metres and converts
white Lambert output back to incident lux with π.

The browser runner checks the 1% median and p95 sealed limits, 10% exposed-reference
error bounds, near-window versus recess recovery, dominant incident hemisphere,
metric first hits, a stable-geometry relight, exposure independence, cancellation
during a capture and cold detached Preview. The direction oracle compares 4,608 rays
per backend at three sites with off-axis and near-separator views. The CPU test checks
exact cube solid-angle closure, face indexing, constant radiance and moment behavior.

## Representation and resources

The settled fixture takes 120 sites at 2 m with occupied extents about 8.53 × 5.13 ×
4.06 m. The coarse epoch uses 12 sites and at most 72 faces. The lattice omits
padding whose basis is zero across occupied bounds. It retains one recapture attempt
per invalid settled sample, with a displacement of at most 0.4 cell. A physical
coverage key survives changes in sky, exposure, light and opaque colour. A newly
accepted geometry epoch cancels unfinished work and detaches the diffuse field.
Release reweights the retained mask when the geometry key still matches.

One floating-point scratch target holds the six faces, using 30,720 bytes including
depth. One asynchronous transfer per site supplies a 24,576-byte readback payload.
The two site tiers retain 1,013,760 bytes of mask and radial depth in the specimen.
The fixed 256-slot texture set uses 1,970,176 bytes in each of the typed backing and
GPU allocations. The irradiance and moment textures account for 393,216 of those
bytes. The remainder stores hard-rejection depths and valid site positions. The
settled worker output uses 935,808 bytes, plus one clone of its current site's tier
data and the LF4 field while integrating. The fixed atlas row sizes align to 256 bytes.
Backend allocation overhead, JS object overhead, and borrowed scene geometry are
outside those byte totals. The producer submits at most two faces before yielding.

A coarse or settled result installs atomically. Persistent texture objects keep the
GPU binding identities stable when the uploaded contents change. LF3's geographic
capture resumes after the matching settled LF5 epoch. Visibility capture still
samples only covered blocker geometry. Fractional-alpha and unsupported deformation
contribute conservative bounds and provisional coverage. Animation suspends accepted
visibility until its caster stream settles.

## Limits and selection

The original 3 m volume showed a sealed seam above the p95 limit and overestimated
the open window. Correcting the two vertical camera face signs fixed the directional
mapping defect. Removing irrelevant padding allowed a compact 2 m lattice to meet the
same patch criteria. An exploratory 1.5 m lattice also fit the cap but missed the open
window tolerance. This is a placement sensitivity of sparse interpolation. The 2 m
result qualified the sealed, exposed, window and recovery witnesses with positive
support at the exposed, near and recess patches. The surface-cache decision remains
available for a shell whose measured thresholds cannot be reached with this bound.

The orthogonal window-facing cards qualify hemisphere sign. Their vertical
irradiance magnitude can deviate substantially when a few sites straddle the opening.
The retained field also has finite angular coverage at 16² face resolution. Very small
projected features or unsupported animated coverage require finer evidence before
claiming comparable accuracy. The evidence applies to this Study-sized specimen and
its source states.

See the browser JSON for all patch readings, layout extents, active sites, costs and
Preview marks. The screenshot sequence is a visual witness. Metrics are install
latencies and CPU submission durations on headless Chromium, rather than physical
display timings.
