# E1 qualification

The harnesses below back the [E1 QA record](../../../../../docs/qa/e1-spectral-atmosphere/README.md).

## Independent reference

[`reference/`](./reference/README.md) is a dependency-free spectral Monte Carlo and deterministic
integrator written only from [`reference/MATCHED-INPUTS.md`](./reference/MATCHED-INPUTS.md). It
never imports production code. `reference/results.json` is the committed final run (≈ 67 min on 6
workers); rerun it only when the matched inputs change.

## Numerical comparison

`compare.ts` evaluates the production evaluator at the same cases: 12-band rays, a 10 nm
basis through the same transport, the 128 × 64 field and its irradiance, direct light and
known-length transmittance. It writes `comparison.json`.

```sh
cd apps/editor
npx vite-node tests/e2e/e1-qualification/compare.ts \
  tests/e2e/e1-qualification/reference/results.json \
  tests/e2e/e1-qualification/comparison.json   # ≈ 2 min
```

## Partial disc and simultaneous bodies

`reference/bodies.mjs` (≈ 1 min on 6 workers) averages the point-source reference over a Sun
disc cut by the horizon and superposes a full Moon at 25° on the Sun at −12°; it writes
`reference/bodies.json`. `bodies.ts` evaluates production as it ships (geometric disc fraction,
visible-disc transmittance, disc-free centre-source sky, both bodies in one transport) and
writes `bodies-comparison.json`.

```sh
cd apps/editor/tests/e2e/e1-qualification/reference && node bodies.mjs
cd ../../../.. && npx vite-node tests/e2e/e1-qualification/bodies.ts   # ≈ 1 min
```

## Aerial-perspective envelope

`envelope.ts` compares the camera-independent aerial table, as the GPU samples it (trilinear in distance, elevation and azimuth, with single-scattering tiles blended geometrically in height), against the exact per-ray segment `aerialSegment`. It covers the Natural, hazy and dense recipes, full and coarse, at off-node camera heights from 2 m to 10 km, over a coloured-surface set. It also compares RGB-separable against spectral coloured surfaces.

Results are grouped as h ≤ 8000 m (the declared table ceiling), h > 8000 m (clamped, unqualified), and bands 0–250, 251–1000, 1001–2000 and 2001–8000 m.

`E1_ENVELOPE_RECIPES` (comma-separated recipe ids) limits the run for exploration. The run writes `envelope.json` (group statistics and the worst rows; `E1_ENVELOPE_ROWS=1` adds every row, ≈ 22 MB).

```sh
cd apps/editor
npx vite-node tests/e2e/e1-qualification/envelope.ts tests/e2e/e1-qualification/envelope.json
```

## Stress grid

`stress.ts` solves the directional table for 23 artistic and extreme recipes: scattering and absorption at ×0 and ×8; AOD 3 with ω 0…1 and g ±0.95; aerosol scale heights of 200 m and 8 km; molecular 6 and 10 km; sites at −400 m and 8 km; Ångström −0.5 and 3; ozone 600 DU; and ground albedo 0.9. For each it records solve time, finiteness, negativity, stop reason, orders, tail share and the conservative energy ratio G/(u/(1−ρ)), with G = T·u + D, at Sun 90°…2°. The plane-parallel bound is meaningful at high Sun.

Command (≈ 25 min, single thread):

```sh
cd apps/editor
npx vite-node tests/e2e/e1-qualification/stress.ts /tmp/e1-stress.json
```

## Visible-output witness

`witness.mjs` extends the [`lf-ground-qualification`](../lf-ground-qualification/README.md) page.
On observed WebGPU and forced WebGL2, in Calibrated and Spatial, it renders nine cases:
- noon, horizon, Sun −3°, −6° and −12°;
- full and quarter Moon;
- a 3000 m site;
- a 300 m camera.

The page is loaded with `?directional=1`, so each case waits for the directional transport (the production preparation pool) before it is checked, not the labelled preview.

It checks the final canvas sky against `present(gain·field)` (±3 codes) and the ground against `present(gain·(T·L_g + S))` (±4 codes). It then checks the graded snapshot against the canvas: ±2 codes for Spatial, and 1.5/255 in linear for Calibrated, whose snapshot is linear-8. It records readings, evaluation timings and settle times, and writes PNGs and `witness.json`.

After the nine cases it orbits the camera at Sun −6° through 8 poses (every 45° from the Sun) and holds each pose to the same sky and ground tolerances, with no new evaluation, request or optical product; it writes `*-orbit-*.png` every 90°.

Do not run `compare.ts`, `envelope.ts` or `stress.ts` with output into this folder, or edit `src/`, while a browser witness is running: Vite reloads the page.

```sh
cd apps/editor
npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
# in another shell:
node tests/e2e/e1-qualification/witness.mjs /tmp/e1-witness
```

## Time dial and preparation

`dial.mjs` opens `dial/index.html`, which runs the production worker-backed scheduler and preparation pool. It records first delivery, the preview → directional upgrade, and two 3-second dial drags (one during preparation and one after) with frame p95, long tasks, coarse deliveries and latency. It also records settle time, a recipe change, idle residency and disposal.

Run it with no other CPU-heavy job. Commands:

```sh
cd apps/editor
npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
# in another shell:
node tests/e2e/e1-qualification/dial.mjs /tmp/e1-dial
```
