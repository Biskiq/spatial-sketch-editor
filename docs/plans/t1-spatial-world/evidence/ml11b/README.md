# ML11b — Walls on any surface

**Format 15.** A Wall carries an optional `baseOffset`, floor-local metres above its Level datum.
Absent and explicit zero compile to the same base-0 geometry, while an authored zero stays
explicit in the document. The G0 behavioural digests stay byte-identical apart from the projected
schema version. SP3's floor-backed Space follows as format 16; this slice does not depend on it.

## What landed

- Codec: `baseOffset` read, validated within the Layout envelope, preserved on write, and refused on
  older format versions whole.
- Topology: base-class membership and cross-class validation are scoped to the touched Walls and
  reuse a maintained Level Wall index; a mixed-base Room and a mixed-base Junction are refused.
- Compile: physical Walls, Junctions, Rooms and Openings are measured from their class base.
  Rooms derive their ceiling from `datum + base + max(boundary height)`; “no resolvable ceiling”
  still produces the blocking `room_ceiling_undefined` issue, never a manufactured plane. Junction
  legs and bands are class-local; the Junction record names its `baseOffset` and only `bounds3` is
  world.
- Creation: chain, segment and Circle planners attach the working base, inherit the unique incident
  height on that base, otherwise cap at `min(3 m, headroom to the next Level)`. An explicit or
  inherited height is never capped. A pre-ML11b caller that supplies neither a base nor headroom
  keeps the historical compound-chain default exactly.
- Lifecycle: split, dissolve, duplicate, round-room release, Circle birth, junction and rigid
  coordinate edits, centerline edits and scalar edits preserve the class base.
- Retention: the Junction signature always includes the class base, while its compiled cache key
  includes it only when nonzero, so a base-only edit recomputes its records without moving G0 bytes.
  A document with any raised Wall also bypasses the datum-relative retained delta and recompiles
  through the base-aware compiler, so a retained result matches a fresh compile.
- Placement: open Spaces on different bases may share plan area; one base stays conservative.
- Ink: the height sheet's working horizon is the Wall base, and the commit intent replays the base
  and headroom for both chains and Circles. The retired `wall-horizon.ts` refusal is gone: a Wall may
  now start at any horizon. A pre-ML11b payload that names neither a base nor headroom still takes
  the historical 3 m default; an explicit `baseOffset: 0` opts into horizon inheritance.
- Ink targeting: every Junction and Wall projects on its own base, and connection targets are
  filtered to the working base. Coincident plan marks on another base are never offered as a
  Junction or host snap, so a projected snap identity cannot acquire shared topology. Typed and Box
  points classify against the same working base. An explicit host or Junction anchor on another
  base fails closed with `junction_mixed_base`.
- Chain noding: `validateEndpointHostSnaps` refuses a declared host or Junction anchor on another
  base (same Level and offset), and `nextNodingFix` ignores a different-base pair even if a caller
  reaches it with a forged declaration. Same-base snapping, splitting and T-junction adoption are
  unchanged.
- G0: the shared `ml11a-g0-corpus` digest projects only `formatVersion` back to the frozen format 14
  in objects and embedded canonical JSON strings, and only for the known additive versions 14, 15 and
  16. An additive format bump therefore moves no digest; every other byte, including the
  absent-versus-zero Wall shape, is still compared exactly, while an unknown version is not projected
  and fails. The suite has a format-16 digest-projection case, not a format-16 document/codec handoff, so SP3
  reuses the same qualification instead of re-freezing the oracle.
- Subject base: picking, Plan and the shared subject-base reader include `baseOffset`.

## Exit scenarios

All are executable in `packages/layout-core/tests/ml11b-walls-any-surface.test.ts`.

| Exit | Test |
| --- | --- |
| Mezzanine railing and the closet under it on one Level, without joining | `admits a mezzanine railing and the closet under it without joining them` |
| Balcony partition standing on a slab | `stands a balcony partition on the slab and refuses a mixed-base Room` |
| E1b band case for a different-base pair meeting by abutment | `keeps each base's bands for a different-base abutment` |
| G0 at offset 0 | `compiles an absent offset and an explicit zero identically` |

Production-authoring evidence is in `packages/layout-core/tests/ml11b-authored-surfaces.test.ts`.
It authors a floor slab with `planCreateRegion`, then plans the closet, mezzanine and slab partition
with `planWallChain`; the mezzanine and closet share plan corners on different bases, and the
partition host-nodes the actual slab-base Walls and divides the raised Room. Base-aware Ink targets
and typed points are covered by `apps/editor/tests/lib/authoring/adapters/layout-ink-base-targeting.test.ts`.

## Retained-delta qualification

`packages/layout-core/tests/ml11b-retained-mixed.test.ts` builds a 120-Wall document with alternating
base-0 and base-2.6 Rooms through `planWallChain`, edits one Wall, and compares the raised-document
fallback with the fresh compiler and with a same-size flat control.

- Correctness: fallback Wall, Junction and Room geometry equals the fresh compile.
- Locality: the fallback evaluated 1 Wall and reused 119; the flat control also evaluated 1 and
  reused 119. The datum-relative delta is bypassed, but the base-aware full compiler retains every
  untouched Wall.
- Cost (macOS host, 120 Walls, 9 samples, median): fallback 1.29 ms, fresh 12.26 ms. The test keeps
  no product latency budget; it asserts only that the representative fallback is not an order of
  magnitude slower than a cold fresh pass. No optimization is warranted by this evidence.

## Live WebGPU journey

`apps/editor/tests/e2e/p6-stage/run-ml11b-live.mjs` drives the local editor on an empty admitted
project seeded by `apps/editor/tests/e2e/ml11b-live-seed.ts`. Evidence is in
`apps/editor/tests/e2e/p6-stage/evidence/ml11b-live/`.

1. The observed Stage backend is `webgpu`; the Height Sheet moves from 0.00 m to 2.60 m.
2. Ink is armed at that horizon in 3D. Five clicks continue one chain around a concave ring, then
   **Close ring** commits it as five Walls at `baseOffset: 2.6` around Room 1.
3. The reading switches to Plan at the same horizon and Ink authors a sixth Wall with two free
   presses and **Finish**. No working-plane refusal is reported. This preserves the 3D journey above
   and qualifies raised Wall creation through Plan.
4. The selected Plan Wall's Card height changes from 3.0 m to 2.8 m.
5. Save reports `saved`; `saved-project.json` is format 15, carries all six bases and the edited
   height, and keeps Room 1. Reload returns the `webgpu` Stage with the Room present.

Captures: `01-open.png`, `02-height-2.6.png`, `03-chain-hover.png`, `04-chain-finished.png`,
`05-plan-created.png`, `06-wall-edited.png`, `07-reloaded.png`; `journey.json` records both readings'
clicks, saved facts and reload. The run also logged one cutaway diagnostic: the Height Sheet's cut
plane equals the new Wall base, so the cap group for one Wall is open and its edges are drawn without
a filled cap. Geometry, topology, Save and reload are unaffected; this is the slice's base-plane cap
limitation, not a targeting or noding failure.

### Raised-horizon Plan pointer

The closeout reproduced "That press does not land on the working plane" on the live WebGPU empty
project. It was a **product defect in the pointer/camera seam**, not a test-environment limitation.
The empty project supplied the Camera's no-bounds fallback `sceneRadiusMeters = 1`. Plan stands its
eye 100 m above the target, so `depthRange` put the near plane at y = 1 m; the 2.6 m working plane was
above that orthographic near origin and `intersectWorkingPlane` returned `behind`.

An orthographic pointer ray is a line through the frame, not a sightline from an eye at its
near-plane origin. `intersectWorkingPlane` therefore accepts a negative line parameter in the Plan
endpoint and keeps the `behind` refusal for perspective rays. The 3D path is unchanged. Regressions:
`camera-viewport-evaluation.test.ts` — "keeps a raised Plan working plane on its orthographic pointer
line"; `stage-facade.the-height-sheet-drives-the-plan.test.ts` — "lands a raised Ink press in Plan on
an empty scene". The live journey above exercises the same press through the mounted Plan reading.

The Ink rules, the absent-versus-zero chain replay and the horizon intent wire are covered by
`apps/editor/tests/lib/authoring/adapters/layout-ink-horizon.test.ts`. Lifecycle preservation, the
base-only Junction retention case, the raised-Wall fresh differential and open-Space placement are
cases in the ML11b suite.

## Commands run

```text
npx vitest run packages/layout-core/tests/ml11b-walls-any-surface.test.ts \
  packages/layout-core/tests/ml11b-authored-surfaces.test.ts \
  packages/layout-core/tests/ml11b-retained-mixed.test.ts \
  packages/layout-core/tests/ml11a-base-classes.test.ts \
  packages/layout-core/tests/layout-voids.test.ts \
  packages/layout-core/tests/ml11a-g0-differential.test.ts \
  packages/layout-core/tests/layout-curve-correspondence.test.ts
# Test Files 7 passed (7) · Tests 150 passed (150)

npx vitest run apps/editor/tests/lib/authoring/adapters/layout-ink-horizon.test.ts \
  apps/editor/tests/lib/authoring/adapters/layout-ink-base-targeting.test.ts
# Test Files 2 passed (2) · Tests 10 passed (10)

npx vitest run packages/camera-core/tests/navigation/camera-viewport-evaluation.test.ts
# Test Files 1 passed (1) · Tests 39 passed (39)

npx vitest run apps/editor/tests/lib/authoring/stage/stage-facade.the-height-sheet-drives-the-plan.test.ts \
  apps/editor/tests/lib/authoring/adapters/layout-ink-base-targeting.test.ts \
  apps/editor/tests/lib/authoring/adapters/layout-ink-horizon.test.ts
# Test Files 3 passed (3) · Tests 14 passed (14)

cd packages/camera-core && npm test    # 10 files, 183 tests, exit 0
cd apps/editor && ML11B_PROJECT_ID=<id> ML11B_COOKIE='<name>=<value>' \
  node tests/e2e/p6-stage/run-ml11b-live.mjs  # exit 0; journey.json and saved-project.json written

npm run check:camera-core    # tsc --noEmit, exit 0
npm run check:layout-core     # tsc --noEmit, exit 0
npm run check                 # svelte-check: 0 errors, 9 warnings
npx biome ci .                # 1688 files checked, 0 errors, 15 pre-existing warnings
npm run check:docs            # exit 0
npm run test:fast             # 659 files, 7558 tests, exit 0
npm run test:arch             # 17 files, 464 tests, exit 0
```

The required PR preflight then caught two incremental-path regressions: the raised-Wall retained
guard materialized every source Wall, and a precise height edit dropped the authored base. The
guard now reads only the COW-dirtied Walls, and scalar edits preserve the base; the 100-Room
persistence case is 4/4 and the ML11b suite is 23/23. The API oversized-Wall fixture now reads the
current source format instead of pinning 14.
The close-out audit then found the same class of loss in the coordinate COW paths: moving a
Junction or Wall, or replacing a centerline, cloned the Wall field by field and dropped its base.
`cloneWallRecord` now spreads the record, and the ML11b suite covers all three paths with a
compiled `bounds3.min[1]` assertion. The preflight's fast lane also exposed the remaining format-14 test pins: the format authority,
refusal and round-trip cases, the P23B canonical digests, and the World-index fixture were still
asserting the previous format. They were updated at format 15; shape, topology and compiler
expectations did not move. Single-worker execution avoided host-load `onTaskUpdate` timeouts from
unrelated worktrees; an earlier parallel run passed every assertion except the then-stale
shrink-only budget. The
locality budgets in `tools/metrics/budgets.json` were lowered to the measured values for the split
files and functions, and the compiler entry was removed because it is now below 600 lines.

## Limits

- The live journey authors in 3D and Plan at the same raised horizon. Plan pointer projection beyond
  the near-plane origin is qualified by the regression above; perspective keeps its behind refusal.
- The cutaway base-plane cap diagnostic above remains an observed limitation. It did not affect the
  authored source, the compiled Room, Save or reload. **ML12 integration acceptance carries the
  obligation** to resolve it or record a product acceptance for the open cap group when the Height
  Sheet's cut plane equals a raised Wall base (recorded in `multilevel-foundation.md` under ML12).
- Format 15 is not merged. This branch is based on merged ML11a `5e6a8dfc0` (`origin/main`); the
  preferred merge order is ML11b then SP3, so SP3 follows with format 16.
- The plan's `ML11b` status stays “remaining” until this branch merges.
