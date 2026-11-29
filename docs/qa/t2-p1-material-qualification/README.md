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
- **Shared packed-image recovery.** One ORM/ARM/RMA asset can feed roughness, metalness and
  occlusion. Its incident carries all associated Finish/role/target facts, Replace binds every
  role in one authored write, and Turn off disables every role in one write (the label names
  them all). The exact-byte repair and retry retry the canonical `/project-assets/<id>` URI;
  the earlier internal `project-asset://` spelling never matched the Stage's texture scope.
- **Relink confirmation identity.** A Relink confirmation records a request-generation floor;
  only a draw requested after that floor can convert the incident into a *Repaired* entry. A
  queued ready outcome from before the Relink cannot settle it.
- **Texture-arrival invalidation.** The retained Scene entity representation notifies the
  Canvas when a sampled/effective texture look is bound, so an idle Stage shows the packed
  material immediately instead of waiting for selection to invalidate the frame.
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
| Scoped editor/render tests | `npx vitest run` over the focused files below | 70 pass across 5 files |
| Architecture | `npm run test:arch` | 460 tests, 16 files, pass |
| DB-backed API suite | `DATABASE_URL=postgresql://biskiq:biskiq@127.0.0.1:5433/biskiq npm run test:api` | 172 pass, 0 fail, 0 skipped |

Focused files:

- `packages/project-model/tests/material-set-proposal.test.ts`
- `packages/project-model/tests/materials/target-binding.test.ts`
- `apps/editor/tests/lib/render/materials/model-derivative-analysis.test.ts`
- `apps/editor/tests/lib/render/materials/target-analysis.test.ts`
- `apps/editor/tests/lib/authoring/look/appearance-issues.test.ts` (pinned identity, shared
  packed roles, generation floor, real entity producer → consumer)
- `apps/editor/tests/lib/authoring/look/finish-card.test.ts` (multi-role Replace)
- `apps/editor/tests/lib/authoring/look/finish-editor.test.ts`
- `apps/editor/tests/lib/render/materials/finish-retry.test.ts`
- `apps/editor/tests/lib/render/scene-entity-representation.test.ts` (texture-arrival Canvas
  invalidation)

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

## Signed-in Stage acceptance

Run on 29 November 2026 against the isolated worktree's `npm run dev:local` stack:

- editor `http://localhost:5175`, API `http://localhost:49142`, Postgres/P20 and SeaweedFS
  loopback ports from `.local/dev-stack.json`;
- disposable account created through ordinary registration, not a test-auth secret;
- seeded packed-ORM project with `checker-asymmetric.png`, `orm-distinct.png` and
  `normal-plus-y.png`, bound to colour, normal and the three packed ORM roles;
- no production credentials and no production fault seam. Faults were real deletion and
  restoration of the backing object in the local SeaweedFS bucket, followed by a real WebGL
  context loss and Canvas Retry (the same path as a device reset).

Observed sequence:

1. **Cold refusal** — deleting the ORM object and reopening the project stops admission with
   *Project unavailable*, names the exact asset id, and offers *Repair with the original file…*
   (`signed-in-cold-refusal.png`). Choosing the exact bytes repairs the project and admits it.
2. **Live failure** — with the project open, deleting the backing object and losing the WebGL
   context makes the Stage offer *Rendering is unavailable* → *Retry*. Retry recovers the
   Canvas, then the fresh acquisition reports *Missing image*: the roughness image is not
   available, with the saved digest and asset id, an amber hatch on the Stage, and the
   Finish Card's Relink/Replace/Turn-off actions (`signed-in-live-incident.png`).
3. **Wrong Relink** — choosing a different image returns the typed 422 refusal, *That file does
   not match the saved image*, and keeps the incident open (`signed-in-relink-wrong.png`).
4. **Exact Relink** — choosing the original ORM image uploads and swaps the bytes; the
   *Confirming draw* state begins and the incident clears only after the fresh target draw.
   The Card then shows no incident and the *Relinked …* toast (`signed-in-relink-confirmed.png`).
5. **Packed Replace** — on a fresh failure, *Replace image…* now binds the replacement to
   **all three** roles of one packed ORM image in a single write. The incident clears in the
   session and the Card no longer offers roughness-only recovery (`signed-in-replace-packed.png`).
6. **Turn off packed ORM** — the action is labelled *Turn off roughness, metal and occlusion*
   and disables all three role maps in one accepted write; the incident and hatch clear
   (`signed-in-turn-off-packed.png`).
7. **Use colour instead** — deleting the colour object and repeating the Canvas recovery
   produces the colour incident; *Use colour instead* clears it and leaves the Card on the
   painted colour (`signed-in-use-colour.png`).
8. **Rendered packed texture** — the seeded project renders the packed checker in 3D at idle
   without a selection or edit (`signed-in-packed-render.png`). This exposed and fixed a real
   invalidation gap: the retained Scene entity representation now notifies the Canvas when an
   arrived texture look is bound, instead of waiting for a later selection to invalidate the
   frame. RMA/ORM component selection and recipe lowering remain asserted by the proposal
   tests; this acceptance verifies the signed-in Stage render path, not a per-channel pixel
   decomposition.

**Save-window limitation observed:** after Replace or Turn off, the old texture record stays
registered for exact Undo, so the project image closure still names the deleted backing
object. Save therefore refuses with *Project image “…” bytes are missing from storage* until
those bytes are restored. This is the existing all-registered-images Save policy, not a
relink/repair success; it is reported here rather than weakening the repair checks.
