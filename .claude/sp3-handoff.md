# SP3 · Space from a floor: handoff (2026-12-05)

Branch `t1-sp3-floor-spaces`, local only (not pushed). Clean tree apart from this untracked note; do
not commit it. Blueprint PR #544 is still open. The deleted blueprint can be read with
`git show f0280dde7:docs/plans/t1-spatial-world/sp3-plan-floor-spaces.md`.

## Owner direction (latest, supersedes the plan's merge-order text)

ML11a (#543) has merged. **Merge order is now ML11b first, SP3 second.** SP3's provisional Layout
format moves from 15 to **16**. Keep developing without waiting for ML11b, synchronise with current
`main`, coordinate G0 qualification and the shared contracts (SC1–SC6) with ML11b, and reconcile
against ML11b's landed implementation before final qualification. Do not merge the implementation
PR.

## Commits on the branch (after the blueprint)

| Commit | What |
| --- | --- |
| `0ae5d125e` | Codec, gate, topology exclusion (FB6), compile, format bump (currently 15) |
| `dee45cc5e` | Carrier claim, owned surface area vs carrier material area |
| `f049f7f6a` | Terrace, Make a space, atomic retirement, lineage (layout-core) |
| `7f210b16f` | Editor: Terrace tool, Make a space, Space Card, Plan-pick tier rule (`membership.ts`), W12/W15 |
| `f7c1409ca` | A selected Space shows its floor's handles; Region edits preserve the following Space in correspondence (`following-space-correspondence.ts`) |
| `0288e609d` | Docs: contract promoted to `docs/reference/layout.md#floor-backed-spaces`; blueprint deleted; links repointed; ML11b's SC obligations recorded in `multilevel-foundation.md` |
| `7a9812711` | Review fixes: Erase in Plan keeps the Region (Space rewrite is select-only); `roomLevels` derives a floor-backed Space's Level from its Region (Index grouping) |

Verified at `7a9812711`: layout-core 111 files / 1692 tests; editor stage 179 / 1707 (two 5 s
timeouts under contention pass alone); adapters, layout and project-model groups; arch 17 / 463;
svelte-check 0 errors; `check:docs` clean.

## Frontier review (fresh context, one pass + continuation)

Fixed:
1. **Plan Eraser on a floor a Space follows.** `planSurfaceHit` rewrote every non-paint pick to the
   Space, so `eraseAction` refused it. It's now select-only (`plan-surface-ref.ts`), with a witness in
   `sp3-floor-space-plan-pick.test.ts`. The reviewer withdrew this finding because its probe ran
   after the fix was already in the tree.
2. **Minor: Index grouping.** In a multi-Level project a floor-backed Space's rows landed in the
   Scene group. Fixed in `junction-ownership.ts`, with a witness in `world-index-model-levels.ml8.test.ts`.

Suspicions it didn't verify (each needs a quick decision):
- Floor-backed Spaces are appended at the end of `rooms` after a Wall-edit reconciliation
  (`room/floor-backed-reconciliation.ts:145-150`). The records are unchanged but their order shifts.
  Nothing it read depends on order.
- Region lineage may be registered twice (in `preparedLayoutCandidate` and again in
  `withFloorSpaceCorrespondence`). Harmless if registering replaces.
- Remove space lineage `{to: top, from: [top, room-floor]}`: confirm that a retired source is
  copied before it's pruned, and that the first source wins.
- A 3D hit on the drawn top returns the Region rather than the Space. Confirm against §11 ("a click
  on the floor (3D, or Plan) selects the Space").
- A door that connects to a floor-backed Space can't pass `validateWallFirstPortalRelations`. This
  is probably intended by FB6, but nothing states it.

The review did not cover `7a9812711` itself. Run one more fresh-context pass before closeout.

## Rebase to format 16 (after ML11b lands; the reviewer's list)

Change these in the same commit as the bump, and regenerate fixtures:
- `packages/layout-core/src/wall/types.ts:101`: the constant, plus its comment (the predecessor
  becomes ML11b's 15; expect a textual conflict with ML11b).
- `apps/editor/tests/lib/layout/sp1a-open-spaces.test.ts:201,643`: `toBe(15)`.
- `packages/project-model/tests/hot-acceptance-layout-gate.test.ts:71`: `toBe(15)`.
- `apps/editor/tests/lib/authoring/stage/world-index-model-levels.ml8.test.ts:52`: `formatVersion: 15`.
- `apps/api/tests/projects.test.mjs:49`: `formatVersion: 15`. This only fails in the CI DB lane
  (`test:api`).
- `packages/layout-core/tests/fixtures/curved-correspondence-repro.json:3`: regenerate.

These are safe: `layout-level-foundation.test.ts` derives its cases from the constant; the P23B
digests normalise the version.

Reconcile with ML11b's landed code:
- SC1/SC2: `CompiledRoom.baseOffset` and `floorElevation = datum + (baseOffset ?? 0)` in
  `geometry/rooms.ts`.
- SC3: walled-only topology entry points.
- SC4: Plan picking uses the `membership.ts` tier rule and `plan-pick-provider`, not
  `findPlanHitRoom`.
- SC5: `roomBoundaryPolygon`.
- G0: re-run the full-vs-incremental gate differential and the compile and stage G0 witnesses on the
  merged base.

## Live acceptance (W16): partly done

Done on WebGPU (`data-backend="webgpu"`, three.js r187 webgpu), local stack, project scope:
- The Terrace stroke creates the floor and its Space in one gesture, with the name field ready.
- The Index reads "Terrace" and "Terrace floor · Floor of Terrace".
- The Card reads Area 13.31 m², Floor `Terrace floor · +0.00 m · 0.10 m thick ›`, Overhead "Open to
  sky", and Bounds "Follows a floor" under Advanced.
- The height ray, then a body drag, from the Space selection: the floor rose to +0.91 m and moved;
  the Space stayed selected.
- The Card ··· menu shows Duplicate and **Erase**. By shell convention every destructive item is
  labelled Erase (`EditorCard.svelte:486`); this one is `layout-space-remove` (aria-label "Remove
  space"). Click it through live to confirm the consequence line.

No screenshots are saved yet; capture fresh ones for the PR.

Remaining:
- Duplicate; Remove space (confirm the "Keeps the floor ·" line); Make a space from a floor Region
  Card; erase the floor in Plan and in 3D ("Removes Terrace and its floor").
- A mezzanine Plan pick on a two-Level horizon; Undo and Redo.
- Visitor Preview: no ink, label or handles.
- A WebGL2 smoke only.
- Then `npm run dev:local:stop`. The stack is stopped now; data is kept.

## Closeout

1. Sync with `main` now (ML11a merged); keep working.
2. When ML11b lands: rebase, bump to 16, regenerate fixtures, reconcile SC1–SC6 and G0.
3. Run a final fresh-context review pass and fix what it finds.
4. Push, open the PR (body ends with the 🤖 line; commits carry no attribution trailers), and put
   the acceptance record on it: W1–W17 with test names, the WebGPU screenshots and the WebGL2 smoke.
5. Get green required checks on the exact head, mark it ready or apply `verify`, and link the run.
   Do not merge.
