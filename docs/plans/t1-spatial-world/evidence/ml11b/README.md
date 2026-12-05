# ML11b — Walls on any surface

**Format 16.** A Wall carries an optional `baseOffset`, floor-local metres above its Level datum.
Absent and explicit zero are the same base 0, and compiled output omits zero, so G0 stays
byte-identical. Format 15 belongs to SP3; this slice does not depend on it.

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
- Lifecycle: split, dissolve, duplicate, round-room release and Circle birth preserve the class base.
- Retention: the Junction signature and cache key include the class base, so a base-only edit
  recomputes its records. A document with any raised Wall also bypasses the datum-relative retained
  delta and recompiles through the base-aware compiler, so a retained result matches a fresh compile.
- Placement: open Spaces on different bases may share plan area; one base stays conservative.
- Ink: the height sheet's working horizon is the Wall base, and the commit intent replays the base
  and headroom for both chains and Circles. The retired `wall-horizon.ts` refusal is gone: a Wall may
  now start at any horizon.
- Subject base: picking, Plan and the shared subject-base reader include `baseOffset`.

## Exit scenarios

All are executable in `packages/layout-core/tests/ml11b-walls-any-surface.test.ts`.

| Exit | Test |
| --- | --- |
| Mezzanine railing and the closet under it on one Level, without joining | `admits a mezzanine railing and the closet under it without joining them` |
| Balcony partition standing on a slab | `stands a balcony partition on the slab and refuses a mixed-base Room` |
| E1b band case for a different-base pair meeting by abutment | `keeps each base's bands for a different-base abutment` |
| G0 at offset 0 | `compiles an absent offset and an explicit zero identically` |

The Ink rules are covered by `apps/editor/tests/lib/authoring/adapters/layout-ink-horizon.test.ts`
(including intent replay) and by the Ink section of the same suite. Lifecycle preservation, the
base-only Junction retention case, the raised-Wall fresh differential and open-Space placement are
cases in the same ML11b suite.

## Commands run

```text
npx vitest run packages/layout-core/tests/ml11b-walls-any-surface.test.ts \
  packages/layout-core/tests/ml11a-base-classes.test.ts \
  packages/layout-core/tests/layout-voids.test.ts
# Test Files 3 passed (3) · Tests 83 passed (83)

npx vitest run apps/editor/tests/lib/authoring/adapters/layout-ink-horizon.test.ts
# Test Files 1 passed (1) · Tests 3 passed (3)

npm run check:layout-core     # tsc --noEmit, exit 0
npm run check                 # svelte-check: 0 errors, 9 warnings
npx biome ci .                # 1667 files checked, 0 errors, 17 warnings
npm run check:docs            # exit 0
```

`npm run test:arch` passed all 463 tests in 17 files, exit 0. The locality budgets in
`tools/metrics/budgets.json` were lowered to the measured values for the split files and functions,
and the compiler entry was removed because it is now below 600 lines.

## Limits

- No running editor session was driven: the Ink wiring is covered by unit tests, not a live pointer
  gesture.
- `ml11a-g0-differential.test.ts` is red on this branch until the ML11a G0 oracle correction for
  ML10's format-14 admission lands. This slice deliberately does not edit the ML11a frozen corpus or
  its digest helper; the digest comparison is the only failing part, and every ML11b semantic case is
  green.
- Format 16 is not merged. SP3 owns format 15 and lands first; this branch is based on the local merge
  `29d6d426f` of ML11a onto the ML10 line and does not contain SP3.
- The plan's `ML11b` status stays “remaining” until this branch merges.
