# E1 numerical appendix

This is a research harness for Biskiq revision `1cdce628d25d957d5199600646f6c4fd62a12d6f`. The existing checkout, its installed esbuild and Node v26.7.0 were used. The checkout is read only. Start from the appendix directory. The precomputed CSVs and batch files need no installation.

* **screen.csv** contains the 20 matched production-band observations, excluding ±0.95 stress cases. One entry per observation and model. Ground diagnostics are available on a subset. Filter model = L12 and use the seven D rows for diffuse and the other thirteen for view chromaticity.
* **estimates.csv** contains the 19 continuous-wavelength probes. **band-estimates.csv** has 21 band probes including four g overrides. **matched.csv** contains 10 band probes with extra ground diagnostics, seven already in band-estimates. The same label always denotes identical seeds. Use the matched row in a duplicate. Do not double count.
* **check.json** is the production single-scatter audit with four settings per view, two capped-step stress checks, raw f maxima and the production band weights. **edges.json** contains the bilateral interpolation test and worst direct errors by reference-lux threshold. All direct cases use ω 0.9, Hᵣ 8 km, h 0, scale 1 and no disc attenuation.
* **benchmark.jsonl** is the new homogeneous-shell benchmark output. Compare total to Korkin et al. as described in the report. **recheck.jsonl** is the twilight estimator comparison.
* **probes**, **bands**, **match** store the raw per-seed XYZ means in the order listed by names in each file. Index 3i + 1 gives Y for model i. Case names encode recipe, Sun elevation, view elevation or D, azimuth and optional g override. D uses lux, views cd/m². All angles are degrees.

## Read the results

In each CSV, Y and half95 are the mean and Student half-width of the named model. delta_percent_vs_full is the signed percentage relative to the paired physical control. paired_half95_pp is the delta-method half-width for that percentage in percentage points. delta_uv_vs_full uses chromaticities of means. refY and ref_half95 come from the committed reference. full_vs_ref_t compares the physical control to that reference using combined standard errors. model_vs_ref_t compares the current model to the same reference. A blank reference indicates a changed recipe. Inspect interval width and batch tails before interpreting the signed estimators.

The models full and iso change only redistribution after the direct source. Ronly keeps Rayleigh directional and Aonly keeps aerosol directional. L4 through L16 are raw harmonic truncations without damping. Extreme g signed estimates can be unusable. black excludes all ground paths. directGroundOnly excludes diffuse ground returns. isoBlack and isoDirect repeat these boundary tests with isotropic redistribution. ord23 retains fully directional interactions through order three, then isotropic air. through3/6/12 omit higher interactions. single scores only the first connection. All variants preserve the physical direct-source phase. See the report for derivations and limitations.

## Recompute summaries from the supplied batches

Set R to an absolute checkout path. The following commands print CSV and write nothing to the checkout.

```sh
R=/absolute/path/to/e1-atmosphere
A="$PWD"
for group in probes bands match
do
  (cd "$A/$group" && node "$A/analyze.mjs" "$R") > "$A/$group-recomputed.csv"
done
node combine.mjs bands-recomputed.csv match-recomputed.csv > screen-recomputed.csv
```

## Repeat the experiments

Use a new empty scratch directory. These are CPU-intensive numerical jobs. The worker count only controls concurrency. The instrumented reference asserts SHA-256 of both source modules before patching. Existing probe files are skipped. The original directory is untouched.

```sh
R=/absolute/path/to/e1-atmosphere
A="$PWD"
T="$(mktemp -d)"
mkdir "$T/bench" "$T/probes" "$T/bands" "$T/match"
for job in check edges
do
  "$R/node_modules/.bin/esbuild" "$A/$job.ts" --alias:production="$R/apps/editor/src/lib/render/atmosphere/spectral" --platform=node --bundle --outfile="$T/$job.cjs"
  node "$T/$job.cjs" "$R" > "$T/$job.json"
done
(cd "$T/bench" && node "$A/benchmark.mjs" "$R") > "$T/benchmark.jsonl"
node "$A/recheck.mjs" "$R" 2 > "$T/recheck.jsonl"
(cd "$T/probes" && node "$A/probe.mjs" "$R" 4 '^(?!.*_g)(?!aloft_-6_-5_0)')
(cd "$T/bands" && node "$A/probe.mjs" "$R" 4 '^(hazy_45|dense_45|natural_|dense_-6|hazy_-6|aloft_-6_-5_180)' "$T/check.json")
(cd "$T/match" && node "$A/probe.mjs" "$R" 4 '^(dense|natural_45|hazy_45_(D|15_0|15_180_12b)|aloft_-6_-5_0|hazy_0)' "$T/check.json" extended)
```

For a fast smoke run replace the probe filter with `^hazy_45_15_0`. The extra ground metrics require a separate scratch directory for the extended instrumented module. Only the probe array is scored from instrumented batches. The original reference's built-in accumulators are unused after changing the proposal. The fixed-seed samples are exploratory. Use fresh seed keys for a later qualification.
