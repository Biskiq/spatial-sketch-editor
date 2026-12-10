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

At noon, golden hour and civil dusk (Toronto, 20 March, haze 0.15, default albedo 0.2):

- Presenter exposure equals the look's gain (exposure applied once, by the presenter).
- Open ground away from the site, west and east, is within 4 sRGB levels of
  `srgb(groundRadiance × gain)`, the albedo-predicted graded value, and is visible.
- Courtyard ground inside the lattice is lit and never brighter than open ground plus LF6's one
  bounce (10 % on WebGPU, none on WebGL2), so no open-sky term stacks on the lattice read.
- The graded snapshot matches the canvas within 6 levels at every in-frame point.
- The sealed room's floor and wall stay dark at civil dusk (LF5 enclosure).

Also:

- An exposure-only edit (hold) runs zero optical builds and zero skylight work, and the held gain
  reaches the presenter.
- A geographic edit observed while evaluation is pending keeps the accepted product, its gain and
  the presented frame together; the next product lands with its own gain.
- The stylized Daylight control presents at unit gain.
- No browser or GPU errors.
