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

## Saved-project Stage journey

Use the worktree's isolated `npm run dev:local` stack. The journey creates a
project through the signed-in product route, switches it to Place and instant,
sets `2025-06-21 16:00`, saves, reopens the saved source, then on both observed
WebGPU and forced WebGL2 drags the annual-band dial once (preview, release,
one accepted instant), exercises Escape (preview cancels, accepted instant and
panel survive), saves again and cold-reloads the project.

```sh
node apps/editor/tests/e2e/lf4-qualification/journey.mjs http://localhost:5173 /tmp/lf4-journey
```

It writes `lf4-journey.json` and backend-labelled screenshots, reads the saved
envelope from the API after each commit, and exits non-zero on any failed
assertion. Passing one backend's project id as the optional third argument
reuses that saved project instead of creating one.

### Journey result

One saved project, authored 2025-06-21 16:00 UTC and reopened cold, passed on
both observed `webgpu` and forced `webgl2`:

| Read | WebGPU | WebGL2 |
| --- | ---: | ---: |
| Authored UTC seconds | 1,750,521,600 | 1,750,521,600 |
| Dial preview accepted UTC | 1,750,521,600 | 1,750,521,600 |
| Dial release UTC | 1,750,516,380 | 1,750,516,380 |
| Escape accepted UTC | 1,750,516,380 | 1,750,516,380 |

During each drag `data-geographic-previewing` was `true` and the accepted UTC
stayed at 1,750,521,600. Release committed one instant; Escape cleared the
preview, left the panel open, kept the accepted instant and left Save in its
saved state. The API envelope after Save held the geographic site, the
committed instant and the annual-band date on both backends. No page errors or
console errors were recorded. Evidence: `evidence/lf4-journey.json` and
`evidence/journey-*.png` (five per backend); the local project id is not part of
the committed evidence.

## Results

| Case | Sun altitude | Direct normal | Card / expected | Lit / shadow | Patch x |
| --- | ---: | ---: | ---: | ---: | ---: |
| 09:30 EDT | 22.1° | 91,154 lx | 0.0604 | 31.66 | −2.72 m |
| 12:20 EDT | 44.1° | 106,355 lx | 0.0630 | 5.34 | −0.48 m |
| 19:20 EDT | 1.0° | 9,565 lx | 0.0514 | 1.00 | 59.99 m (off-stage) |
| Sun −3.5° | −3.5° | 0 lx | 0.0522 | 1.00 | off-stage |
| Sun −7.1° | −7.1° | 0 lx | 0.0522 | 1.00 | off-stage |
| 03:00 Moon | −41.5° | 0 lx | — | 1.17 | off-stage |

The independent twilight check `tests/lib/render/twilight-reference.test.ts`
compares the disc-free field with Patat & Ugolnikov's dated ESO-Paranal V-band
mean law at the same site, aerosol and depression. After the additive
twilight-only fill, the measured sky/reference ratios are 0.502 at −3°,
1.206 at −6°, and 0.997, 0.994, 0.991, 0.992, 0.992 and 0.992 at −7.5°, −9°,
−10.5°, −12°, −13.5° and −15°. A pressure-column test at a 600 m site is within
10% of the `exp((2635 − 600)/8000)` factor 1.29 relative to Paranal; the fill is
zero at and above −6°, so daylight is unchanged.

The card's albedo/π is 0.057, so the linear renderer agrees with the evaluated
incident field across four decades of illuminance without a meter change.
WebGPU and WebGL2 agree on the card to `4.3 × 10⁻⁸` relative. `checks` also
covers the projected patch sign and morning→noon track, the morning shadow
direction, both body discs, zero direct light at −3°/−6°, and a Moon above the
horizon. The independent angular/photometric reference is
`tests/lib/render/environment/ephemeris.test.ts` (JPL DE441, max vector separation
0.0225°) and `tests/lib/render/geographic-environment.test.ts`.

## Limits

- The field is single-scattered RGB at 128 × 64, 16 view steps, plus a small
  achromatic multiple-scattering twilight fill below −6°; no cloud, terrain or
  eclipse.
- The twilight reference is `tests/lib/render/twilight-reference.test.ts`:
  Patat & Ugolnikov's ESO-Paranal V-band mean law. The fill matches −9° through
  −15° within 1%; the retained −3° single-scatter reading is about half the
  reference and −6° about 1.2×. The fill has no azimuth structure and no
  night-sky emission after −18°.
- The #361 annual-band dial is a panel control, not the stylized Stage ground
  dial; rooms can occlude the sky, so the panel keeps the track reachable.
- The fixed-camera witness is not a scrub-performance measurement; the separate
  saved-project journey is the product-route check.
