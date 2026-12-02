# P6 acceptance evidence — 2026-12-02

P6 base commit: `f7f6691fa` (branch `t2-p6-local-shadows`, PR #519), head
`da99f8688` at capture time. Stage acceptance ran on the composed tree
`da99f8688` + `3b65c9531` (`fix/stage-reflection-scope`, the separate startup
fix based on `origin/main` `e079b580b`). #519 alone still hits that pre-existing
failure; see §3.1.
Renderer: the shipped `CanvasHost` path, WebGPU and WebGL2.
No projection equation, shadow-map resolution, material contract or rendering
architecture changed for this evidence.

## 1. Painted-lid occlusion witness

Driver: `apps/editor/tests/e2e/p6-shadows/run.mjs`.
It loads the shipped Hanging fixture through the real renderer, adds a receiver,
projects three world-space patch centres through the live camera and samples an
`81`-pixel patch in Shadow On and Shadow Off captures. Shadow Off keeps the
emitter present (`state=on`, `shadow=0`), so the comparison isolates the shadow,
not the light. The fixture stays the only caster.

Command (both backends are run by the one driver):

```sh
cd apps/editor
D8C_PROBE_PORT=5321 npx vite --config vite.d8c-probe.config.ts --host 127.0.0.1
node tests/e2e/p6-shadows/run.mjs tests/e2e/p6-shadows/evidence http://127.0.0.1:5321
```

Raw records: `apps/editor/tests/e2e/p6-shadows/evidence/results.json`.
Representative captures: `apps/editor/tests/e2e/p6-shadows/evidence/png/`.

### Negative Spot control (lid, Wall and receiver outside the beam)

Spot `33.9°`, aimed down, Reach `6 m`, luminance `4π`, painted lid. All three
patches are visible and the Shadow On/Off difference is exactly zero on each
backend. This is the required control showing that the Off capture is lit and
that zero difference is not being read from black pixels.

| Patch    | WebGPU On−Off | WebGL2 On−Off | Required |
| -------- | ------------: | ------------: | -------: |
| lid      |             0 |             0 |  ≤ 0.005 |
| Wall     |             0 |             0 |  ≤ 0.005 |
| receiver |             0 |             0 |  ≤ 0.005 |

### Illuminated positive control (Point at the recorded bulb)

The same painted lid, Wall and receiver, now with a Point emitter at the fixture's
recorded bulb. The Off capture lights whole patches; On darkens them. The lid is
the prescribed blocked patch; the Wall and receiver are the two other samples.

| Patch    | WebGPU On−Off | WebGL2 On−Off | Required |
| -------- | ------------: | ------------: | -------: |
| lid      |     −0.941623 |     −0.941623 |  ≥ 0.02  |
| Wall     |     −0.218404 |     −0.218388 |  ≥ 0.005 |
| receiver |     −0.919125 |     −0.914836 |  ≥ 0.005 |

The positive control therefore distinguishes "the beam never reached the lid"
from "the lid was reached and the fixture correctly cast shade".

### Nearby Point control (1 mm off the recorded anchor)

No fixture association, so the ordinary near rule applies to the authored
Reach: `near = min(0.5 m, Reach / 16)`. With Reach `6 m` the near plane is
`0.375 m`. All three patches are flat within the sample precision (`0` On−Off).
Caster distance is recorded as `0.032155 m` only to show the caster sits beyond
that near plane; the projection never reads it.

### Close-caster witness

The qualified Point fixture is placed at a measured caster distance of
`0.033095 m` (33.1 mm), well inside `0.1 m`, while the authored Reach remains
`6 m`.

| Measure | Value |
| --- | ---: |
| caster distance | 0.033095 m |
| qualified near | 0.02 m |
| authored Reach | 6 m |

The near plane is derived from the authored Reach and the fixture qualification,
not from the measured caster: `near = min(0.5 m, Reach / 16)`, lowered to the
fixture-qualified `0.02 m` only for an exact admitted association. At Reach
`6 m` that is `0.02 m`. The measured caster distance is a witness that the
caster falls beyond the qualified near plane; it is not an input. The previous
close-caster failure applied the unqualified `0.375 m` near plane to a caster at
33 mm, so it is not a valid witness.

## 2. Exact fixture qualification audit

Admission now has one authority for a shipped id and one closure rule for each
way a project could try to bind different bytes to it:

- `asset` resources are checked against `shippedModelContentRevision(pin)`
  (`sha256-<pin>`); a different `contentRevision`/`pin.hash` is
  `asset-revision-mismatch` executable closure.
- A `model` resource may no longer reuse a shipped catalogue id. The new
  `reserved-shipped-asset-id` closure in
  `packages/project-model/src/units/validate/envelope.ts` refuses it before the
  fixture association can resolve pinned draw roles. The check reuses
  `getShippedModelByAssetId`; it does not add a second hash or association
  authority.
- The append-only `SHIPPED_MODEL_PINS` ledger and
  `shippedModelPinLedgerIssues` refuse a changed or removed pin at build time.
- Editor and visitor loading resolve a shipped id through the registry to its
  `productionFile` and pin. Neither path accepts a project-supplied URL for a
  reserved id.

Residual trust boundary, unchanged from the accepted architecture: the static
`productionFile` served at runtime is not re-hashed on every load. Admission
guarantees that the runtime id is the registered id, that its declared content
revision equals the pinned SHA and that project bytes cannot claim that id; the
build-time ledger, not a per-load digest, protects the static file itself.

Coincident association has two distinct cases. The tested case is *multiple
coincident models sharing one emitter*: `fixtureRigAssociations` associates
every coincident qualified model with that emitter, per rig, with no winner
(`local-shadow-projection.test.ts`, "associates every coincident qualified model
with one emitter, per rig"; 14/14 local-shadow tests pass). The untested case is
*multiple independent emitters placed at one anchor*: no test exercises it and
no behaviour is claimed for it. The first is not evidence for the second.

Unavailable primitive inventory: a pinned inventory that does not match the
arrived primitives is `unavailable` and the model keeps whole-model casting; it
never applies a partial inventory. Existing `model-parts.test.ts` covers this.
The near-plane association remains active for an unavailable inventory.

## 3. Production browser journey — completed

### 3.1 Isolated startup cause (pre-existing on main)

The earlier attempt stopped at:

```text
useScheduler can only be used in a child component to <Canvas>.
```

The browser stack at the failure:

```text
useScheduler
  ← useThrelte (@threlte/core)
  ← provideWorldReflections (src/lib/render/world-reflection-context.svelte.ts:13)
  ← StageCanvas.svelte:400 (compiled :376)
  ← StageViewportRegion.svelte / WorkspaceHost.svelte / +page.svelte
```

`StageCanvas` is the parent of `CanvasHost`: it renders `<CanvasHost>` and its
children, so its own script runs outside the Threlte context.
`provideWorldReflections()` reads `useThrelte()`/`useScheduler()`, so it must run
in a child of `<Canvas>` — the pattern `VisitorPreviewSurface.svelte` already
uses.

Provenance: `origin/main` at `e079b580b` contains the identical call at
`StageCanvas.svelte:400`; `git log -S provideWorldReflections` attributes it to
`705e4bab5` (P5, #518), not to a P6 commit. The failure therefore reproduces on
clean main and is not environmental:

- one resolved `@threlte/core` `8.5.16` (no duplicate Threlte install), Svelte
  `5.57.0`, Vite `6.4.3`;
- clearing Vite's dependency cache does not change it;
- `useScheduler` is a context-placement error, not a cache or resolution error.

Separate fix: `fix/stage-reflection-scope` at `3b65c9531`, based on
`origin/main`. It removes the provider call from `StageCanvas`, wraps the Canvas
children in the existing `WorldReflectionScope`, and includes
`reflections?.revision ?? 0` in the snapshot cache key (the environment prop no
longer carries that revision). `npm run check -w @portfolio/editor` on that
branch: 0 errors, 6 pre-existing warnings. The fix is not part of #519.

### 3.2 Journey on the composed tree

Driver: `apps/editor/tests/e2e/p6-stage/run.mjs`; seed:
`seed-extreme.ts`. The seed admits one project whose Point light carries a
historical Reach of `2,000,000 m` — the card's slider is bounded, so this
out-of-domain input can only enter through the Scene-input domain. The driver
logs in, opens the project, sets the Sky to Daylight, and drives the real cards.

```sh
npm run dev:local
cd apps/editor
npx vite-node tests/e2e/p6-stage/seed-extreme.ts
node tests/e2e/p6-stage/run.mjs
```

Raw records: `apps/editor/tests/e2e/p6-stage/evidence/results.json`.
Captures: `apps/editor/tests/e2e/p6-stage/evidence/png/`.

Conditions: Box caster, Point at the seeded position, Spot added through the
Furnish → Lights task, Daylight Sky, 1280 × 760, headless Chromium. WebGPU used
`--enable-unsafe-webgpu --enable-features=Metal --use-angle=metal`; WebGL2 hid
`navigator.gpu`. Both runs observed the requested backend (`data-backend`).

Authored lights render only once a Sky is active (`includeLights` requires it).
Daylight also casts one Sun shadow, so every admitted change re-renders the
settled Sun (1 pass / 1 map) alongside the changed light. The Point-only cost is
isolated by an identical Reach change with the Point's Shadow off and on.

| Step | WebGPU | WebGL2 | Composition |
| --- | ---: | ---: | --- |
| historical Reach refused | shadow checked, reason shown | same | light and Reach unchanged; settled Sun 1/1 |
| restore Reach 6 m | +2 passes / +7 maps | +2 / +7 | Sun 1/1 + Point 1/6 |
| Reach change, Shadow off | +1 / +1 | +1 / +1 | Sun only |
| Reach change, Shadow on | +2 / +7 | +2 / +7 | Sun 1/1 + Point 1/6 |
| orbit after settle | 0 / 0 | 0 / 0 | no shadow work |
| Reach Unlimited | +2 / +7 | +2 / +7 | Sun + Point |
| Undo | +2 / +7 | +2 / +7 | card returns to 4.0 m |
| add one Spot, Shadow on | +3 / +8 | +3 / +8 | Sun 1/1 + Point 1/6 + Spot 1/1 |
| save, reload, reopen | settled 3/8 | settled 3/8 | Reach 4.0 m and Shadow persist |

The refusal text is: "Shadow unavailable: Reach is outside
0.0001–1,000,000 m. The light and Reach are unchanged." The Shadow switch keeps
its authored on state; the reason is displayed beside it. Re-entering 6 m clears
the reason and restores the six-face Point map on the next settled change.

### 3.3 Renderer recovery

On WebGL2, `WEBGL_lose_context.loseContext()` moves the host to
`data-phase="unavailable"`, removes the canvas, and shows "Rendering is
unavailable on this device." with **Retry**. Retry reopens the Stage as a ready
WebGL2 host; the driver re-enables the Point's Shadow, and the next Reach change
costs `+3 / +8` (Sun 1/1 + Point 1/6 + Spot 1/1). Capture:
`webgl2-context-recovered.png`. WebGPU device loss was not simulated.

## 4. #353-A reproduction — conditions and limits

No bias correction was introduced; no artefact was reproduced. The historical
report remains the reference.

The comparable Stage matrix was run on both backends in the seeded projects:

- 3D orbit: a settled orbit adds 0 shadow passes / 0 maps.
- Grid: `data-drafting-grid` toggles its label between "Grid on" and "Grid off";
  captured in Plan Paper with the grid toggled.
- Paper / Living: Plan defaults to Paper; `Living` switches to shaded surfaces.
  Captures exist for both with Shadow On, and for Paper with Shadow Off.
- Shadow On/Off: the Point's switch changes the card and the next settled
  submission; the Plan captures show the view with and without it.

Limits, recorded rather than worked around:

- The product has no "catcher" toggle. Grid is a drafting aid, not a catcher;
  no catcher setting was available to compare.
- Visitor requires a Preview Experience ("Create an Experience in the Experience
  lens to Preview it"), so a Visitor comparison was not reachable in these
  projects.
- The historical #353-A view-angle patches were not reproduced under these
  conditions. No renderer or bias change was made to force them.

Captures (both backends):
`<backend>-plan-living-shadow-on.png`, `-plan-paper-shadow-on.png`,
`-plan-paper-grid-toggled.png`, `-plan-paper-shadow-off.png`.

## 5. Checks run for this change

- P6 tree, `npm run check -w @portfolio/editor` — 0 errors, 6 pre-existing
  warnings.
- Fix branch `3b65c9531`, same check — 0 errors, 6 warnings.
- `packages/project-model` model-resource admission — 19/19 pass.
- `apps/editor` local-shadow projection — 14/14 pass.
- `p6-shadows/run.mjs` — 8 scenarios, 0 failures (four scenarios × two backends).
- `p6-stage/run.mjs` — both backends, 0 failures.
- `git diff --check` — clean.
