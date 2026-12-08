# LF4 qualification

One fixed camera renders the production `WorldEnvironment` with a geographic
Sky on the observed WebGPU backend and on forced WebGL2. The arch opening, a
shadow stick and a horizontal 18% grey card are read from a scene-linear float
render target, not from a tone-mapped screenshot. The page also records the
evaluator's topocentric directions, direct/horizontal illuminance, sky
irradiance, meter and held gain for the same source.

The six accepted sources are Toronto (43.6532° N, 79.3832° W, 76 m) on
2025-03-20 at 09:30, 12:20 and 19:20 EDT, the Sun at −3° and −6°, and a 03:00
Moon. The baseline is held at EV 0 (`gain = 1`) for the whole sequence, so a
day-to-night card change is not a re-meter. The PNGs apply a fixed Reinhard
1/1000 and sRGB only for review; all JSON readings are linear float.

## Reproduce

```sh
cd apps/editor
npx vite --config tests/e2e/lf4-qualification/vite.config.ts --host 127.0.0.1 --port 5344
# in another shell:
node tests/e2e/lf4-qualification/run.mjs /tmp/lf4-evidence
node tests/e2e/lf4-qualification/measure-lf4.mjs /tmp/lf4-evidence
```

The standalone Vite config is required because SvelteKit's dev middleware owns
`.html` requests. `run.mjs` installs the captured PNG/JSON set in `evidence/`.

## Results

| Case | Sun altitude | Direct normal | Card / expected | Lit / shadow | Patch x |
| --- | ---: | ---: | ---: | ---: | ---: |
| 09:30 EDT | 22.1° | 91,154 lx | 0.0604 | 31.66 | −2.72 m |
| 12:20 EDT | 44.1° | 106,355 lx | 0.0630 | 5.34 | −0.48 m |
| 19:20 EDT | 1.0° | 9,565 lx | 0.0514 | 1.00 | 59.99 m (off-stage) |
| Sun −3.5° | −3.5° | 0 lx | 0.0522 | 1.00 | off-stage |
| Sun −7.1° | −7.1° | 0 lx | 0.0522 | 1.00 | off-stage |
| 03:00 Moon | −41.5° | 0 lx | — | 1.17 | off-stage |

The card's albedo/π is 0.057, so the linear renderer agrees with the evaluated
incident field across four decades of illuminance without a meter change.
WebGPU and WebGL2 agree on the card to `4.3 × 10⁻⁸` relative. `checks` also
covers the projected patch sign and morning→noon track, the morning shadow
direction, both body discs, zero direct light at −3°/−6°, and a Moon above the
horizon. The independent angular/photometric reference is
`tests/lib/render/environment/ephemeris.test.ts` (JPL DE441, max vector separation
0.0225°) and `tests/lib/render/geographic-environment.test.ts`.

## Limits

- The field is single-scattered RGB at 128 × 64, 16 view steps; no multiple
  scattering, cloud, terrain or eclipse.
- The twilight cases are continuity/relative-gradient witnesses; no independent
  absolute twilight radiance dataset is included.
- The #361 annual-band projected dial and its preview/commit gesture are not
  implemented; the panel exposes numeric site/instant/offset/haze/hold controls.
- This is a diagnostic fixed-camera witness, not a scrub-performance or
  product-journey measurement.
