# ML10 Cut opening — WIP handoff

**Status:** work in progress, 2026-12-05. Branch `t1-ml10-voids`, PR
[#542](https://github.com/Biskiq/spatial-sketch-editor/pull/542). Open, not merged.

This note accompanies the WIP push. It records what is in the branch, what was
verified, and what still has to happen before the PR can be called ready.

## In this work-in-progress

- Host discovery uses the compiled surface authority. Generated Room floors and
  lids are obstructions, not authored targets; an opening stops at the nearest
  obstruction and keeps lower membranes whole.
- No-pick host discovery is qualified against the working horizon. An explicit
  3D pick remains authoritative.
- The 3D Ink carrier plane, Plan carrier rule (`renderedReading === 'plan'` keeps
  the working horizon), and span recomputation use the compiled host elevation.
- §6.14 pre-commit review is wired through the Cut opening plate and the Layout
  palette: discovered targets and obstructions are disclosed, the creator can
  exclude targets, and `Create opening` is disabled until at least one target is
  chosen.
- The opening Card can edit size, rotation and span, and delete the opening.
- The Level Card teardown no longer reads a null service during acceptance.
- Added a dimensioned staircase GLB fixture and its generator:
  `apps/editor/tests/fixtures/staircase.glb`,
  `tools/fixtures/generate-stair-glb.mjs`.
- Updated the spatial-world README and multilevel foundation plan for the
  pre-commit review, nearest-obstruction span and the GLB witness. Curved void
  contours remain deferred under format 14.

## Live evidence obtained before the WIP push

Run headlessly against the local editor and the seeded project
`3ad1fe87-a1de-4a43-84dc-049e92425a65`.

- Imported `staircase.glb` through Library → Objects and placed `ml10-stair`.
- On Upper (3.20 m), a Plan cut produced saved Layout version 10:
  `void.83c8fe59-2814-4d80-a72d-06ffea008d98`, cutting `slab-upper`, span
  `{ top: 0.01, bottom: -0.31 }`.
- Edited width/depth, saved, Undo/Redo, deleted, Undo-restored, saved, reloaded
  and reselected the opening; the Card read back the edited values.
- Verified the refusal wording for a too-small opening and the disabled/enabled
  `Create opening` state while excluding/re-including a discovered target.
- Section Build → Slice → Drawn at z ≈ 2.1 showed the cut stair and the upper-slab
  gap. Visitor Preview from a saved Experience View showed the staircase through
  the opening.

Screenshots from that run were local `/tmp/ml10-*.png` evidence and are not in
this commit. The GLB fixture is committed so the run can be repeated.

## Checks at this handoff

- `npm run check:layout-core`: pass.
- `npm run check -w @portfolio/editor`: 0 errors, 6 warnings.
- `npm run test:arch`: 17 files / 463 tests pass.
- Earlier in the work: `layout-core` void tests 23/23, editor void tests 20/20,
  build, docs, lint and API checks passed. The final controller-bridge refactor
  and the handoff note came afterwards, so those focused tests were not rerun on
  this exact tree before the push.

## Still outstanding

1. Rerun the focused void tests on this exact head after the final controller
   bridge change: `void-selection`, `void-authoring` and
   `packages/layout-core/tests/layout-voids.test.ts`.
2. Run final `npm run lint:ci`/Biome over the changed files. The earlier lint run
   was clean apart from known warnings, but it predates the last edits.
3. Run `npm run build:editor` and the full exact-head CI, request preflight, and
   link the passing run before marking the PR ready.
4. Obtain independent frontier review. No `freebuff-auditor` pass has been run
   for this WIP.
5. Re-run the live GLB evidence if the review needs durable screenshots; the
   prior screenshots live only in `/tmp`.
6. `npm run dev:local:stop` if the local stack is still running.
7. Curved void contours are intentionally out of scope for format 14 and remain
   deferred.

## Where to resume

- Discovery/span: `packages/layout-core/src/room/void/targets.ts` and
  `packages/layout-core/tests/layout-voids.test.ts`.
- Ink and pre-commit review:
  `apps/editor/src/lib/authoring/adapters/layout/void-ink-session.ts`,
  `apps/editor/src/lib/authoring/world-toolbar/InkPlate.svelte`, and
  `apps/editor/src/lib/authoring/adapters/layout/LayoutInkPalette.svelte`.
- Opening Card: `LayoutVoidCard.svelte`, `layout-void-card-actions.ts`.
- Plan/3D carrier rule: `void-ink-session.ts` and `void-selection.test.ts`.
- Fixture: `apps/editor/tests/fixtures/staircase.glb`.