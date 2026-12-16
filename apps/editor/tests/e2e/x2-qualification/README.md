# X2 · qualification harness

The harness renders the production miniature-lens, C1 material variant and G1
artistic source paths on real WebGPU and WebGL2 contexts. `entry.ts` is a bare
Vite page, not a shipped route; it imports the production presentation and
renderer code. No lens or material math lives under `tests/`.

## Files

- `entry.ts` / `index.html`: an 8 × 3.2 × 6 m room with focus markers, near/far
  bars, a focused railing, a defocused foreground railing, a bright print and a
  C1 wood floor, rendered through the production frame presenter and lens path.
- `run.mjs`: drives both backends, measures the plates against an independent
  thin-lens oracle and writes `<backend>.json` plus the PNG plates.
- `stage.mjs`: drives the real seeded LF1 Study Stage and detached Preview in
  the local stack: architectural, miniature and illustrated treatments in one
  saved World, model move and relight, Undo/Redo, Save and cold reopen, plus
  production idle frame-delta checks for Stage and Preview in Miniature.
- `evidence/harness/`: `webgpu.json`, `webgl2.json` and the harness plates.
- `evidence/stage/`: `<backend>-stage.json`, Stage and Preview plates for both
  backends, captured on a fresh LF1 seed.

## Run the browser harness

```bash
cd apps/editor
X2_PORT=5357 npx vite --config tests/e2e/x2-qualification/vite.config.mjs
# in a second shell, same directory:
node tests/e2e/x2-qualification/run.mjs tests/e2e/x2-qualification/evidence/harness
```

The harness needs a browser with WebGPU (`--enable-unsafe-webgpu`,
`--enable-features=Metal`, `--use-angle=metal` are supplied by `run.mjs`) and
`sharp` for pixel measurements. `X2_BACKENDS=webgpu,webgl2` is the default.
`run.mjs` exits non-zero on any failed expectation, including browser or shader
errors.

## Run the Stage and Preview qualification

Start the local stack and seed one LF1 Study project per backend:

```bash
npm run dev:local
cd apps/editor
npx vite-node tests/e2e/lf1-study/seed.ts /tmp/x2-lf1-seeds.json
cd ../..
node apps/editor/tests/e2e/x2-qualification/stage.mjs /tmp/x2-lf1-seeds.json /tmp/x2-stage-evidence
```

`stage.mjs` needs the editor at the URL in the seed file (the default
`npm run dev:local` editor, `http://localhost:5173`), signs in as each seeded
owner, edits the real Stage through the Environment → Looks controls and saves
each state. Use a fresh seed before a final run: the script moves the Study
sculpture and changes the Sky time-of-day and presentation records. The
Stage specimen drives explicit 6 m metric focus to check the control, then
clears it so the saved miniature record omits `focusMeters` and resolves via
the evaluated Camera focus target; after reopening it checks the blank
auto-focus input and the omitted record member. It also measures production
idle: with Miniature active on Stage (after authoring and after cold reopen)
and on the active Preview, lens/DoF/mixed frame counters must not advance over
a 1000 ms quiet window.

## Notes

- `?forceWebgl=1` plus `navigator.gpu = undefined` selects WebGL2 in the
  harness; Stage uses `Navigator.prototype.gpu` suppression in a new browser
  context for its WebGL2 project.
- `optimizeDeps.noDiscovery` is required in the harness Vite config: a
  dependency scan of the other harness pages fails on a package only they
  import.
- The harness is deliberately not part of `vitest`: it needs a real browser and
  GPU. The model-level tests live in
  `tests/lib/render/presentation/{optics/thin-lens,miniature,artistic-area,miniature-material-variant,frame-presenter}.test.ts`
  and `packages/project-model/tests/scene-presentation.test.ts`.
- `attachmentBytes` reports live World, lens and scratch targets together. The
  plain calibrated lens path owns 20 bytes per pixel (RGBA16F colour + Depth32F
  depth + scratch); the Stage ink path adds the preserved-depth ink composite.
