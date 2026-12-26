# I2 bounded residency and Grand Hall qualification

Evidence for [I2](../../../../../docs/plans/t2-light-and-form/instrument.md#i2--bounded-residency-prepared-reading-and-grand-hall-acceptance).
The record and its dispositions are in
[i2-qualification.md](../../../../../docs/plans/t2-light-and-form/i2-qualification.md).

## Files

| File | Role |
| --- | --- |
| `hall.ts` | The multilevel Grand Hall: T1 Layout (two Levels, accepted voids and elevations, upper balcony, bridge, atrium, offset doorways, glazed corridor, lower alcove, six repeated native columns), its Scene with a large imported screen (the mounted page supplies the GLB), Camera poses, and its three edits (move an upper opening, change a lower Finish, turn off a fixture out of view). |
| `hall.test.ts` | Node witnesses on the production surface epoch: complete cold coarse field, both Levels in one pose, view patches against the V1 quadrature, LRU orbit with exact coarse return, pressure halving, finite idle, off-camera edit footprint and recovery, and the prepared fixture. |
| `prepared.ts` | The internal prepared working-light fixture (`biskiq.i2.prepared-working-light` v1): header, relative page keys, caps and checks before allocation, refusal to current-source realization. Test-only; no publishing reader. |
| `trace-worker.ts` | Runs the production surface trace in node for the witnesses. |
| `mounted.html`, `mounted.ts`, `MountedHall.svelte`, `HallProbe.svelte`, `vite.config.ts` | The Hall mounted in the production World components on WebGPU, hosted as the Stage Canvas (its clip, Lift and cutaway readings) or as detached visitor Preview, with a read-only probe of the skylight producer, the Canvas optical capacity ledger and renderer memory. |
| `mounted.mjs` | The browser journey on WebGPU: cold open in the Stage host, finite idle, Lift/cutaway/Slice and reset with no producer work, the three edits with orbit during recovery, Undo to the opened pixels, allocation pressure at the next geometric epoch, recovery, and a cold open of the edited source in a detached Preview host against the live pixels (Undo and cold-open pixels gated, metered and at +4 EV). It reads the installed illumination per term at `HALL_RECEIVERS`, captures each state again at +4 EV (gated to change no optical state), opens a 07:30 sunlit witness at +2 EV, gates three skylight-off negative controls against their lit counterparts, and writes a labelled `<backend>-contact-sheet.png`. |

Production witnesses that I2 adds outside this folder:
`tests/lib/render/i2-residency.test.ts` (directory, residency, capacity),
`tests/lib/render/i2-surface-epoch.test.ts` (admission, cancellation, pressure
ladder, recovery), `tests/lib/render/i2-display-pages.test.ts` (D1 reads pages
from their coarse parent), `tests/lib/render/i2-display-components.test.ts`
(D1 per-term components follow pack order) and `tests/e2e/d1-qualification/compaction.test.ts`
(lossless D1 retained layout).

## Run

G4/I2 qualification runs use explicit `webgpu` only under the
[WebGPU-only policy](../../../../../docs/reference/rendering.md#one-renderer-one-generation).
Any non-`webgpu` backend argument exits with status 2 and reason `webgpu-required`. The historical
WebGL2 runner arm and evidence are superseded and not rerun. The browser step requires
[automation authorization](../../README.md#browser-qa-policy).
From `apps/editor`:

```sh
npx vitest run tests/e2e/i2-qualification/hall.test.ts
node tests/e2e/i2-qualification/mounted.mjs <evidence-directory> webgpu
```

`mounted.mjs` serves the page with its own Vite config on port 5389 and drives
headless Chromium with WebGPU on Metal. `I2_SETTLE_MS` overrides the per-stage
settle timeout (default 600 s). It writes screenshots and `mounted.json` to the
evidence directory and exits non-zero on any failed gate.
