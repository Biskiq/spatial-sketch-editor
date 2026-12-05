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

The Ink rules, the absent-versus-zero chain replay and the horizon intent wire are covered by
`apps/editor/tests/lib/authoring/adapters/layout-ink-horizon.test.ts`. Lifecycle preservation, the
base-only Junction retention case, the raised-Wall fresh differential and open-Space placement are
cases in the ML11b suite.

## Commands run

```text
npx vitest run packages/layout-core/tests/ml11b-walls-any-surface.test.ts \
  packages/layout-core/tests/ml11a-base-classes.test.ts \
  packages/layout-core/tests/layout-voids.test.ts \
  packages/layout-core/tests/ml11a-g0-differential.test.ts \
  packages/layout-core/tests/layout-curve-correspondence.test.ts
# Test Files 5 passed (5) · Tests 145 passed (145)

npx vitest run apps/editor/tests/lib/authoring/adapters/layout-ink-horizon.test.ts
# Test Files 1 passed (1) · Tests 5 passed (5)

npm run check:layout-core     # tsc --noEmit, exit 0
npm run check                 # svelte-check: 0 errors, 9 warnings
npx biome ci .                # 1681 files checked, 0 errors, 15 warnings
npm run check:docs            # exit 0
```

`npm run test:arch -- --maxWorkers=1 --testTimeout=180000` passed all 463 tests in 17 files, exit 0.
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

- No running editor session was driven: the Ink wiring is covered by unit tests, not a live pointer
  gesture.
- Format 15 is not merged. This branch is based on merged ML11a `5e6a8dfc0` (`origin/main`); the
  preferred merge order is ML11b then SP3, so SP3 follows with format 16.
- The plan's `ML11b` status stays “remaining” until this branch merges.
