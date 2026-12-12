# E1 qualification

Two harnesses back the [E1 QA record](../../../../../docs/qa/e1-spectral-atmosphere/README.md).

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

## Visible-output witness

`witness.mjs` extends the [`lf-ground-qualification`](../lf-ground-qualification/README.md) page.
On observed WebGPU and forced WebGL2, in Calibrated and Spatial, it renders nine cases:
- noon, horizon, Sun −3°, −6° and −12°;
- full and quarter Moon;
- a 3000 m site;
- a 300 m camera.

It checks the final canvas sky against `present(gain·field)` (±3 codes) and the ground against `present(gain·(T·L_g + S))` (±4 codes). It then checks the graded snapshot against the canvas: ±2 codes for Spatial, and 1.5/255 in linear for Calibrated, whose snapshot is linear-8. It records readings, evaluation timings and settle times, and writes PNGs, contact sheets and `witness.json`.

Do not run `compare.ts` while the witness is running: writing into this folder makes Vite reload the page.

```sh
cd apps/editor
npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
# in another shell:
node tests/e2e/e1-qualification/witness.mjs /tmp/e1-witness
```
