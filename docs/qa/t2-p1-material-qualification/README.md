# T2 P1 — Material qualification and recovery

Branch `t2-p1-material-qualification`, based on `origin/main` at `b1a69eceb` (after #459),
in `worktrees/t2-p1-material-qualification`. No project codec version changed and no T1
file is part of this branch.

## What changed

- **Terminal model qualification.** `TargetFacts` now carries `analysis: 'qualified' |
  'unsupported' | 'failed'` and an optional fixed `analysisReason`. The derivative cache is
  versioned (`model-derivative-v2`) and stores the terminal outcome as well as draws, so an
  incompatible or unreadable model no longer waits as `target-pending` forever. The approved
  bytes are still observed once per digest; a late completion may populate the digest cache
  but cannot patch the current target.
- **Sparse role repair.** `bindFinish` reports `unsupported-target` and
  `target-analysis-failed`. `repairRoleMappingEdits` returns a typed `RoleMappingRepair`
  union: `ok`, `refused`, or `unavailable`. A recipe-owned binding gets one role override
  built from the verified local image or a resolvable shipped URI, preserving the resolved
  pin, component, colour convention, inversion, repeat, rotation and offset, and replacing
  only the UV set. An implicit model target uses identity UV0. Incompatible metric↔UV
  transforms refuse instead of resetting authored mapping.
- **Recovery surfaces.** Appearance incidents are keyed per asset (`asset:<id>` or a digest
  key), list every affected target with a place name, and are stamped with the draw request
  generation. Retry is bounded (one active attempt per pin, 8 s default window), snapshots
  only the current affected targets, and a superseded/failed outcome keeps the hatch until a
  current successful terminal draw. `Repair` shows progress through `isRepairing`; exact
  relink is gated by project/readiness/Save state and returns a typed refusal rather than a
  raw network message.
- **Import alternatives.** Conflict alternatives are complete typed `RoleChoice`s (role,
  file key, channel, convention, inversion) passed to the composer. The identity never
  reparses a filename. `SetCandidate` has a stable key and sorted files; every admitted file
  gets a `selected`/`ignored`/`refused` row with provenance. Generic-normal acknowledgement
  is tied to the exact file and hash, resets when the active unknown-direction file changes,
  and an explicit correction wins over the name guess. When admitted stems differ the UI
  requires one explicit active candidate rather than merging sets.
- **API cache contract.** Mutable 404/409/410/422/503 outcomes from asset delivery and
  repair use `private, no-store`; successful verified byte reuse and the publication-facing
  opaque `notFound` remain unchanged.

## Verification

Run from the worktree root unless noted.

| Check | Command | Result |
| --- | --- | --- |
| Project-model types | `npm run check:project-model` | pass |
| API types | `npm run check:api` | pass |
| Editor types | `cd apps/editor && npm run check` | 0 errors, 6 pre-existing warnings (`StageToolbars.svelte`, `StagePanels.svelte`, `StudioRootPanel.svelte`, `VisitorPreviewSurface.svelte`); the `perf/sl-family/vite.config.ts` config-load notice is pre-existing |
| Scoped model, analysis, API and editor tests | `npx vitest run` over the files listed below | 111 pass across 9 files |
| Architecture | `npm run test:arch` | 460 tests, 16 files, pass |
| DB-backed API suite | `DATABASE_URL=postgresql://biskiq:biskiq@127.0.0.1:5433/biskiq npm run test:api` | 172 pass, 0 fail, 0 skipped |

Focused files:

- `packages/project-model/tests/material-set-proposal.test.ts`
- `packages/project-model/tests/materials/target-binding.test.ts`
- `apps/editor/tests/lib/render/materials/model-derivative-analysis.test.ts`
- `apps/editor/tests/lib/render/materials/target-analysis.test.ts`
- `apps/editor/tests/lib/authoring/look/appearance-issues.test.ts`
- `apps/editor/tests/lib/authoring/look/finish-editor.test.ts`
- `apps/editor/tests/lib/authoring/look/finish-card.test.ts`
- `apps/editor/tests/lib/authoring/project-session/repair-refusal.test.ts`
- `apps/editor/tests/lib/authoring/library/material-import.test.ts`
- API `assets.test.mjs` and `asset-repair.test.mjs` (within the DB suite)

The architecture ratchet and locality budgets were updated deliberately for the reviewed
growth in `finish-authoring`, `finish-card`, `project-session`, `appearance-issues`,
`FinishCardSection`, `material-import` and the hotspot baselines; `workspace-host` and
`createWorkspaceHost` shrank and were lowered. `finish-editor` stayed under 1,000 lines by
moving image identity/display facts to `finish-image-facts.ts`, so `filesOver1000` remains 13.

## Exit coverage and limitations

Covered by unit/integration tests:

- cache hit and cold read of the same model digest; two-UV positive, one-UV negative,
  malformed facts, terminal unsupported/failed;
- shared Wall + Model refusal and per-target draw identity;
- immutable role repair in one accepted intent, Cancel and Undo, and More staying open;
- metric↔UV transform refusal, recipe-owned component/inversion and implicit-model UV0;
- bounded Retry, per-asset incident ids, removed target budget, and generation filtering;
- typed relink refusals and the Save/readiness gate in `project-session`;
- RMA (roughness R, metallic G, AO B), ORM/ARM (AO R, roughness G, metallic B), GL/DX
  selection, explicit correction precedence, exact-file acknowledgement and candidate choice;
- imported-file provenance and no displacement assignment;
- `private, no-store` on mutable asset failures with successful reuse still cacheable.

**Not run (requires a signed-in live Stage and a controllable object store):** the plan's
signed-in project fault injection, a real backing-object failure during the first uncached
acquisition, the live Drawer→Card handoff, exact/wrong Relink and Replace/Use-colour through
the UI, and the strict cold/Save-window browser sequence. This environment has no
`E2E_TEST_AUTH_SECRET` or test account, and no fault seam was added to production code for
this verification. Those flows are covered here only by the API and service simulations
above; they remain a manual acceptance item on a signed-in Stage. No rendered-pixel
comparison of RMA/ORM samples was made either; channel mapping and recipe lowering are
asserted in the proposal tests.
