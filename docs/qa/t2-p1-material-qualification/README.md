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
  occlusion. Its incident still carries every associated Finish/target/role, but actions are
  scoped to the Finish and target that opened them: Replace writes one authored patch for the
  roles whose live binding names the affected asset and pin, and Turn off disables only those
  roles. The card revalidates the live binding after the upload; a healthy sibling role that
  uses another image is neither overwritten nor released. The exact-byte repair and retry use
  the canonical `/project-assets/<id>` URI; the earlier internal `project-asset://` spelling
  never matched the Stage's texture scope.
- **Colour-only entity Replace.** `scene-finish-from-image` now accepts the explicit release
  requested by an entity colour recovery, so the replacement no longer bypasses the Save-window
  texture release. The write keeps the Finish tint, reach, target and pin identity, and Undo
  restores the exact pre-recovery record and binding.
- **Runtime incident reconciliation.** Runtime outcomes are reconciled with the accepted
  bindings: pending and budget outcomes preserve a genuine failure, a newer typed failure
  replaces its reason, and replaced or removed bindings drop their obsolete incident. A Finish
  with no sampled image reports terminal `ready`, so Turn off does not leave a stale tile.
- **Qualification identity.** Byte and acquisition failures still aggregate by pinned asset.
  Mapping, normal-frame and target-qualification failures are keyed by Finish, exact failing
  target, role and code; the same image can qualify differently on another target. Mapping
  repair dispatches against that target's association, never the incident's primary role.
- **Relink confirmation identity.** A Relink confirmation records a request-generation floor;
  only a newer terminal draw that actually sampled the repaired pin can convert the incident
  into a *Repaired* entry. A target whose binding changed or was removed is dropped; a partial
  repair is never recorded as success.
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
| Project-model types | `npx tsc --noEmit -p packages/project-model/tsconfig.json` | pass |
| API types | `npm run check:api` | pass |
| Editor types | `cd apps/editor && npm run check` | 0 errors, 6 pre-existing warnings (`StageToolbars.svelte`, `StagePanels.svelte`, `StudioRootPanel.svelte`, `VisitorPreviewSurface.svelte`); the `perf/sl-family/vite.config.ts` config-load notice is pre-existing |
| Final focused regressions | `npx vitest run` over the four files below | 122 pass across 4 files |
| Architecture | `npm run test:arch` | 460 tests, 16 files, pass |
| DB-backed API suite | `DATABASE_URL=postgresql://biskiq:<local-password>@127.0.0.1:49140/biskiq npm run test:api` | 172 pass, 0 fail, 0 skipped |
| Changed-file format/lint | `npx biome check` over the changed files | pass |

Final focused files:

- `apps/editor/tests/lib/authoring/look/appearance-issues.test.ts` (cross-Finish association
  scoping, UV0/UV1 qualification scoping, differing qualification reasons, newer failure
  reason, pending preservation, stale binding/target retirement, repaired-pin confirmation
  and changed targets, real entity producer → consumer)
- `apps/editor/tests/lib/authoring/look/finish-card.test.ts` (live-binding filtering, healthy
  sibling preservation, scoped disable/release)
- `apps/editor/tests/lib/project-model/finish-planners.test.ts` (entity colour release through
  `scene-finish-from-image`, tint/reach/pin preservation, retention and exact Undo)
- `apps/editor/tests/lib/render/scene-entity-representation.test.ts` (untextured Finish reports
  terminal ready)

The architecture ratchet and locality budgets were updated deliberately for the reviewed
growth in `finish-authoring`, `finish-card`, `project-session`, `appearance-issues`,
`FinishCardSection`, `material-import` and the hotspot baselines; `workspace-host` and
`createWorkspaceHost` shrank and were lowered. `finish-editor` stayed under 1,000 lines by
moving image identity/display facts to `finish-image-facts.ts`, so `filesOver1000` remains 13.
The save-window release then raised four reviewed baselines (`record-scope.ts`,
`finish-card.svelte.ts`, `createFinishCard`, `planSceneFinishPatch`) to their exact current
sizes; no count changed and no new file crossed 1,000 lines. The final review follow-up raised
exactly the affected exact-size baselines: `appearance-issues` 854/`createAppearanceIssues`
653, `finish-authoring` 1311/`createFinishAuthoring` 1192, `finish-card` 1247/
`createFinishCard` 1121, `FinishCardSection` 602, `register.ts` 818/
`planSceneFinishFromImage` 314, `scene-model-representation` 791/
`createSceneModelRepresentation` 527, `scene-entity-representation`
354, and the `finish-authoring` hotspot (1312 lines, 40 functions, new `colourStillNames`).
`stage-adapter-host` rose by the one line that exposes `actionsForTarget` (345).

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
- `private, no-store` on mutable asset failures with successful reuse still cacheable;
- save-window release: removing the last Finish/material-definition binding releases the
  texture record and resource, still-referenced textures are retained, explicit removal is
  admitted, and Undo restores the exact pre-recovery envelope;
- target-scoped recovery: an asset-level incident keeps its Finish/target/role associations,
  but Replace and disable write only roles whose live binding names that asset and pin, and a
  healthy sibling image is preserved and never released;
- qualification identity: byte failures aggregate by asset, while mapping failures keep the
  exact target/role/code. A model with UV0 only repairs a UV1 metalness map without touching
  a UV0 roughness map, and missing-normal-frame versus missing-uv stay separate actions;
- colour-only entity Replace through `scene-finish-from-image`: tint, reach, pin and exact
  Undo are preserved while the old colour binding is explicitly released;
- runtime reconciliation: a newer failure updates its reason, pending does not clear a genuine
  failure, replaced/removed bindings leave no obsolete incident, and an untextured Finish
  reports terminal ready;
- Relink confirmation: only a newer terminal draw that sampled the repaired pin confirms, and
  a changed or removed target prevents a partial success.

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

## Save-window repair and signed-in reload regression

The earlier acceptance exposed a Save-window gap: after Replace or Turn off, the old texture
record stayed registered for exact Undo, so the project image closure still named the deleted
backing object and Save refused with *Project image “…” bytes are missing from storage*. That
gap is now closed without restoring the deleted bytes:

- `releaseUnusedProjectTextures` removes the old Scene texture record and its matching
  `texture` resource only after no Finish or material-definition binding still names it.
- Recovery writes declare an explicit `release`; the Scene scope grants the matching
  `textures.removed` admission. Ordinary Finish edits still retain an orphan record.
- Undo remains one authored step: it restores the exact pre-recovery envelope, including the
  old record, pin and binding. That undone state still carries the incident and is
  intentionally unsaveable until repaired again.

Signed-in regression run on 29 November 2026 against the isolated `npm run dev:local` stack,
using the disposable registered account, normal registration and real local SeaweedFS deletion:

1. A packed-ORM project was opened and the recovery box selected. The backing object for its
   three role maps was removed from the local SeaweedFS bucket.
2. WebGL context loss followed by Canvas *Retry* produced the real *Missing image* incident
   for the roughness role, naming the asset and the *Turn off roughness, metal and occlusion*
   action.
3. *Turn off roughness, metal and occlusion* produced one authored write (*Unsaved changes*
   plus one Undo step).
4. **Save succeeded with HTTP 200 as version 3.** The saved source had `scene.textures: []`,
   `resources: []`, and all three role maps `null`; the deleted object was not recreated. The
   asset row remains `ready` but is no longer part of the project image closure.
5. Reloading the saved project admitted it, and reselecting the box showed the recovered
   material with no incident, no amber hatch and no role maps
   (`signed-in-save-reload.png`). The earlier head left the incident tile visible until this
   reload in the headless WebGL recovery. The final head reconciles runtime outcomes against
   current bindings and emits `ready` for an untextured Finish; the new entity-colour run below
   cleared the tile without a reload, and `scene-entity-representation.test.ts` covers the
   untextured Turn-off path.

In short: Replace and Turn off can now be saved without restoring the lost texture bytes,
while Undo still restores the pre-recovery record and binding for a later repair.

## Entity colour Save/Reopen and healthy sibling (final head)

This run closes the remaining P1 exit evidence requested by the independent review. It used the
same isolated stack (`localhost:5175`, API `127.0.0.1:49142`) and disposable registered
account, not a fault seam.

Seeded project `project:2a58b452-0bdf-45d1-9a84-ed48661e38e9` contained one tinted Finish
`Colour + relief` (`#FFCCAA`, Stained, colour image `d3cce6fe…`) with a healthy normal image
`10193c43…`, plus a second Finish using that healthy image as its colour. The healthy asset and
pin therefore had to survive a repair that touched only the affected colour binding.

1. The project was opened and the Finish selected while both images were present.
2. Its colour object was deleted from the local SeaweedFS bucket; WebGL context loss and Canvas
   *Retry* produced the live *Missing image* incident naming asset `d3cce6fe…` and only the
   *Colour + relief* target.
3. *Replace image…* with `swatch-rgba.png` revalidated the live colour binding, wrote the new
   asset `26ea513a…` (pin `sha256-3b508c…`), preserved the tint, and produced one Undo step.
4. **Save succeeded with HTTP 200 as version 3.** The saved source no longer contains
   `d3cce6fe…` or `sha256-804eec…`; it contains the replacement texture/resource plus the
   healthy `10193c43…` asset and `sha256-7722fb…` pin, still used by both the Finish's normal
   role and the second Finish's colour role. The tint `#FFCCAA` is unchanged.
5. Reloading the saved project admitted it with no Appearance issue, no amber hatch and no
   stale repair tile. Reselecting *Colour + relief* showed the tinted Finish and the replacement
   image (`signed-in-entity-colour-save-reopen.png`).

Limitations: this signed-in run exercised one Finish's colour-only Replace and the persisted
healthy sibling references. Cross-Finish role scoping, the UV0/UV1 metalness repair, differing
qualification reasons, multi-target Relink, newer failure replacement and exact Undo are covered
by the focused tests; the browser run did not repeat those combinations.
