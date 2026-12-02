# P6 acceptance evidence — 2026-12-02

Base commit: `f7f6691fa` (branch `t2-p6-local-shadows`, PR #519).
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

No fixture association; the ordinary near plane applies. All three patches are
flat within the sample precision (`0` On−Off), and the near plane is `0.375 m`.
Caster distance is still measured (`0.032155 m`), but it is not used to qualify.

### Close-caster witness

The qualified Point fixture is placed at a measured caster distance of
`0.033095 m` (33.1 mm), well inside `0.1 m`, while the authored Reach remains
`6 m` and the qualified near plane is `0.02 m`.

| Measure | Value |
| --- | ---: |
| caster distance | 0.033095 m |
| qualified near | 0.02 m |
| authored Reach | 6 m |

Caster distance and Reach are separate quantities: the near plane follows the
measured caster, not the authored Reach. The previous close-caster failure used
the authored Reach and is not a valid witness.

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

Coincident emitters: `fixtureRigAssociations` associates every coincident
qualified model with the same emitter, per rig, with no winner. Test:
`local-shadow-projection.test.ts`, "associates every coincident qualified model
with one emitter, per rig" (14/14 local-shadow tests pass).

Unavailable primitive inventory: a pinned inventory that does not match the
arrived primitives is `unavailable` and the model keeps whole-model casting; it
never applies a partial inventory. Existing `model-parts.test.ts` covers this.
The near-plane association remains active for an unavailable inventory.

## 3. Production browser journey — blocked

The approved Point/Spot, finite/Unlimited, Undo, reopen, invalid-projection and
recovery journey was not completed in this environment. The Stage shell boots,
but a project cannot install far enough to mount the Canvas:

```text
useScheduler can only be used in a child component to <Canvas>.
```

The same shell remains at `Loading project`; `canvas=0`, no
`[data-canvas-host]`, and `__BISKIQ_SHADOW_STATS__` is absent. This reproduces
on both the normal editor configuration and the P6 test configuration. The
renderer-level occlusion witness above does not substitute for the missing
Stage journey; it only covers the shadow/instrumentation half.

The existing unit coverage for six Point cube faces and one Spot pass is
retained (`shadow-invalidation.test.ts` and the local-shadow projection tests),
but no actual Stage submission counts are claimed here.

## 4. #353-A reproduction — not rerun

No bias correction was introduced. The historical report is preserved. The
specified orbit × grid/catcher × Shadow On/Off × Paper/Living/Visitor matrix was
not rerun because the same Stage boot failure blocks the interactive controls
and style comparison; the renderer probe cannot exercise the Stage's grid,
catcher or style settings.

Exact conditions attempted for this round were the real shipped Hanging fixture,
painted lid/Wall/receiver, Spot `33.9°` / `6 m` / `4π` / penumbra `0`, fixed
probe camera, on both WebGPU and WebGL2. Those conditions produced the
occlusion evidence above, not a #353-A artefact comparison. The historical
#353-A report should remain the reference until the interactive matrix can be
run.

## 5. Checks run for this change

- `npm run check -w @portfolio/editor` — 0 errors, 6 pre-existing warnings.
- `packages/project-model` model-resource admission — 19/19 pass.
- `apps/editor` local-shadow projection — 14/14 pass.
- `p6-shadows/run.mjs` — 8 scenarios, 0 failures (four scenarios × two backends).
- `git diff --check` — clean.
