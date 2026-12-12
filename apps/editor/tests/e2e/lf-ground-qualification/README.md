# LF ground final-canvas qualification

Qualifies the ground repair in [docs/qa/lf-ground-rendering](../../../../../docs/qa/lf-ground-rendering/README.md)
on **visible output**: final sRGB bytes read from the presented canvas and from the graded Stage
snapshot, not linear patch values. LF4–LF6 passed with a black ground because their witnesses read
linear patches; this harness is the counterpart that reads what a person sees.

The specimen is a production Stage `Canvas` with `WorldEnvironment` (lit ground, LF5 skylight
receiver, LF6 bounce on WebGPU) around a small Layout: an open courtyard between two walls, so the
exterior lattice boundary runs through the ground, and a sealed room (an enclosed receiver).

## Reproduce

```sh
cd apps/editor
npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
node tests/e2e/lf-ground-qualification/run.mjs /tmp/lf-ground-proof
```

Runs WebGPU and forced WebGL2, each under the Calibrated and Spatial responses.

## Checks

At noon, golden hour and civil dusk (Toronto, 20 March, the Natural E1 atmosphere, default albedo 0.2):

- Presenter exposure equals the look's gain (exposure applied once, by the presenter).
- Open ground away from the site, west and east, is within 4 sRGB levels of
  `srgb((T·groundRadiance + S) × gain)`: the albedo-predicted radiance seen through E1's aerial
  perspective along that point's own segment (`lfg.viewedGround`), graded. It must be visible.
- Courtyard ground inside the lattice is lit and never brighter than open ground plus LF6's one
  bounce (10 % + 3 levels in code value on WebGPU, none on WebGL2). A doubled open-sky term is not
  2× in code value (the OETF and shoulder compress it to ≈ 1.37×), so a negative control passes
  doubled open ground through the presenter's transfer and asserts the check refuses it.
- The graded snapshot matches the canvas within 6 levels at every in-frame point.
- The sealed room's floor and wall stay dark at civil dusk (LF5 enclosure).

Also:

- An exposure-only edit (hold) runs zero optical builds and zero skylight work, and the held gain
  reaches the presenter.
- A geographic edit under a held evaluation gate (`lfg.hold()` / `lfg.release()`) is genuinely
  pending: the accepted product, gain, installed lattice and every sampled pixel (±2 levels) are
  retained. After release the final frame is one generation: the lattice is the shown product's,
  open ground is that product's graded value and the courtyard is within the allowance.
- Held-exposure civil dusk: with exposure held at the noon baseline, a held edit to civil dusk
  retains noon, then lands near-black at the noon gain, checked in linear.
- The Experience snapshot service (the Stage's snapshot host and cache) matches the canvas within
  6 levels before the edit, while pending and after publication.
- Empty World: removing every body (bounds null) publishes LF5's `'empty'` outcome. No obsolete
  lattice extent remains: every point, including the former courtyard, equals its graded viewed
  open ground. A geographic edit while empty publishes again. Restoring the
  bodies publishes a settled lattice with the courtyard within the allowance.
- The stylized Daylight control presents at unit gain.
- No browser or GPU errors.

[E1's witness](../e1-qualification/README.md) extends this page with sky, twilight, Moon, site and
camera-height cases.
