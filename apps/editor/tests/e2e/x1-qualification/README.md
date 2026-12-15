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

`run.mjs` writes `<backend>.json` (plates, layouts, cost, browser errors) and
`<backend>-{physical,illustrated,painterly}.png` plus five orbit frames per
style. It exits non-zero on any failed expectation, including a browser or
shader error.

The harness is deliberately not part of `vitest`: it needs a browser with
WebGPU and it measures the renderer, not a model. The model-level qualification
lives in `qualification.test.ts` and runs in the normal test lane.

## What the page contains

- a room with a **keyed Window opening** (four chart pieces, one hole), a floor,
  two side walls and a free-standing panel that really occludes the wall behind
  it;
- the same triangles are the rendered geometry and the S1 chart domains, so the
  plates show exactly the surfaces the marks attach to;
- one warm sun, one cool fill and a neutral ambient; the treatment multiplies the
  already shaded, tone-mapped frame colour, so it inherits both material colour
  and illumination without a second lighting solve;
- five poses: an interior arc at normal viewing distance, including a close
  grazing view of the panel.

## Notes

- `?forceWebgl=1` plus `navigator.gpu = undefined` selects the WebGL2 backend.
- `optimizeDeps.noDiscovery` is required: a dependency scan of the other harness
  pages fails on a package that only they import.
- `cost()` samples the renderer call itself (`lastFrameMs`), not the display
  refresh interval; a vsynced 16.7 ms frame would otherwise hide the overlay.
