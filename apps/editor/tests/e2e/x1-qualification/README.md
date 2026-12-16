# X1 · qualification harness

The harness renders the same small World physically, illustrated and painterly
on the production overlay code, on a real WebGPU and a real WebGL2 context. It
is a bare Vite page, not a shipped route, and it imports the overlay and the mark
layout directly — no material or mark logic lives under `tests/`.

## Run it

```bash
cd apps/editor
X1_PORT=5356 npx vite --config tests/e2e/x1-qualification/vite.config.mjs
# in a second shell, same directory:
X1_PORT=5356 X1_BACKENDS=webgpu,webgl2 \
  node tests/e2e/x1-qualification/run.mjs tests/e2e/x1-qualification/evidence
```

`run.mjs` writes `<backend>.json` (plates, layouts, footprint, opening, imports,
orthographic/grazing LOD, frames, cost, browser errors) and plates for physical,
illustrated, painterly, five orbit frames per style, six motion frames,
near/far zoom, imported-island move/replace, orthographic wide/close, grazing
angle, the moved opening, relight, recolour and cold reopen. It exits non-zero
on any failed expectation, including a browser or shader error.

The in-page readback (`footprint()`) measures visible footprint integrity
against a white-surface mask, physical frame hash restoration, and Artwork-proxy
pixel invariance. `opening()` checks every mark vertex against the moved
opening. `importMarks()` checks imported island mark identity across a rigid
move and a replaced pin. `ortho()` / `grazing()` plus `lod()` qualify the real
`fwidth` fragment-footprint prefilter under orthographic zoom and grazing-angle
projection without rebuilding layouts. A cold page reopen must reproduce both
layouts and the styled frame hash.

The harness is deliberately not part of `vitest`: it needs a browser with
WebGPU and it measures the renderer, not a model. The model-level qualification
lives in `qualification.test.ts` and runs in the normal test lane.

## What the page contains

- an 8 × 3.2 × 6 m room with a **keyed Window opening**, floor, folded screen,
  two side walls, a free-standing occluding panel, a smooth-normal cylinder and
  sphere, and a pinned imported TorusKnot sculpture with smooth normals;
- an Artwork proxy plane that is rendered but never part of a style domain, so
  its pixels must survive every style change;
- the same triangles are the rendered geometry and the S1 chart domains, so the
  plates show exactly the surfaces the marks attach to;
- one warm sun, one cool fill and a neutral ambient; the page solves the
  production D1 presentation probe (`solvePresentationProbe`) from those lights
  and passes the shared read-only illumination field (with its production
  `sampleStyleIllumination` bounce gate) to the mark layout, so mark choice and
  pigment temperature read real solved transport; pigment still multiplies the
  tone-mapped frame colour in display space;
- every styled mesh carries a stable `registerOpticalEntity` identity, as
  production World entities do, so optical patch seeds, capture dependency and
  field keys reproduce exactly across cold reopen; `run.mjs` checks that camera
  motion and presentation switches keep the field key and generation and do not
  re-solve, while same-bounds geometry moves, asset replacement, relight and
  recolour change the key and publish a new generation; the harness probe is
  qualified, so Painterly demonstrates qualified artistic bounce emphasis
  (`artisticEmphasis: true`) while Illustrated claims none;
- orbit, perspective zoom, orthographic zoom, grazing-angle views and a
  six-pose normal-speed orbit-and-zoom path; keyed opening, import rigid move,
  pin replacement, relight and recolour paths mirror the authoring edits.

## Notes

- `?forceWebgl=1` plus `navigator.gpu = undefined` selects the WebGL2 backend.
- `optimizeDeps.noDiscovery` is required: a dependency scan of the other harness
  pages fails on a package that only they import.
- `cost()` samples the renderer call itself (`lastFrameMs`), not the display
  refresh interval; a vsynced 16.7 ms frame would otherwise hide the overlay.
