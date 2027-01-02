# Agent context — Biskiq

**Start:** [documentation router](./docs/README.md), [Forest Atelier creative foundation](./docs/design-system/README.md),
[local development](./README.md#development). Read the smallest owning contract. Code and tests
establish landed behavior; contracts state invariants. Forest Atelier is the owner's direction and a
proposed foundation, not an approved definitive interface; retained specimens are donors. A later
owner-approved specialist design will set the target for implementation.

## Core invariants

1. **One Camera authority.** `@portfolio/camera-core` owns Views, connectivity, routes, framing,
   projection and pose/FOV evaluation across every profile; Experience maps invocation time through
   Camera. No second navigation graph, evaluator or pose/FOV interpolation exists.
2. **Distinct semantic authorities.** Layout (`@portfolio/layout-core`, one runtime-safe compiler),
   Camera-free world-local Scene and Camera and Experience and typed resources are separate units in
   the F2 `ProjectEnvelope`. Native Forms are evaluated by `@portfolio/geometry-core`. A new domain
   declares its own unit; it is never hidden inside another document.
3. **Authored truth versus derived state.** Persist semantic source and interior connection anchors
   only. Never serialize generated geometry, node-view endpoints, Three/WebGPU objects, selection,
   gizmos or history. Immutable, reproducible delivery derivatives stay separate.
4. **Visitor and prototype isolation.** `/p/[publicationId]` and visitor Preview share runtime-safe
   evaluators and render layers and exclude editor session, selection, history, gizmos and authoring
   UI (`npm run test:arch`). Production never imports `prototypes/` or externalized `/museum`.
   Frozen `/museum` projects are outside this repository's product routes and tests.
5. **One admitted format version pre-beta.** Bump the owning codec version and regenerate fixtures in
   the same change; reject every other version with `unsupported_format_version`. Keep version-refusal
   coverage per family. `LAYOUT_UNIT_FORMAT_VERSION` is the Layout payload version itself.
6. **Stack and locality.** Svelte 5 runes and Threlte patterns; one cohesive operation family per
   module; `npm run test:arch` holds boundaries. Pass optional per-call observers rather than
   production test seams.
7. **Autonomy, verification and Git hygiene.** A prompt or linked issue/PR sets scope; make
   reversible engineering choices directly. Pause for the owner only on invariant/design conflict,
   material UX departure, destructive data/schema action, a new dependency or licence, or gate
   weakening. Verify locally with focused runs of the touched contract. CI runs lightweight PR
   feedback — draft PRs run static checks and architecture; ready PRs add build, sharded fast and
   API when routed. The merge group is the authoritative landing gate and adds the heavy lane when
   its owners change; docs-only changes run the documentation check. The sole required check is
   `merge gate`. At implementation closeout, mark the draft ready for review, wait for the required
   checks on that head before declaring it ready to enqueue, and link the passing run in the
   closeout. Fix failures from the failed job's log. Visual work meets the approved target on the
   live Stage. Commit only when asked, with no agent attribution or co-author trailers. Keep
   single-PR plans and closeout reports on the PR. Run `npm run dev:local:stop` before finishing if
   you started the local stack, and `npm run dev:local:reset` before removing a worktree.

## Routes

| Need | Read |
| --- | --- |
| Domain contracts and planning guidance | [docs/README.md](./docs/README.md) |
| Creative foundation, proposed shell and Stage marks | [docs/design-system/README.md](./docs/design-system/README.md) |
| Retained studies and technical research | [prototypes/README.md](./prototypes/README.md) |
| Test lanes and browser QA | [apps/editor/tests/README.md](./apps/editor/tests/README.md) |
| API auth, Save and DB gate | [apps/api/AGENTS.md](./apps/api/AGENTS.md) |
| Local stack | [README.md#development](./README.md#development) |
| Active multi-PR blueprints | [docs/plans/README.md](./docs/plans/README.md) |
| G4 performance, experiments & QEI (analytical-first before GPU runs) | [g4-synthesis.md](./docs/plans/t2-light-and-form/g4-synthesis.md#analytical-first-optimization) · [experimental-efficiency.md](./docs/qa/qei/experimental-efficiency.md) · [QEI](./docs/qa/qei/README.md) |
| CI and merge gate | [.github/workflows/ci.yml](./.github/workflows/ci.yml) |

`broad-research/` holds long-term research quarantined from routine search; read it only for the
specific evidence a task needs.
