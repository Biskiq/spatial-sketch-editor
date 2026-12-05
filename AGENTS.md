# Agent context — Biskiq

**Start:** [documentation router](./docs/README.md) · [visual targets](./prototypes/README.md) ·
[local stack](./README.md#development). Code and tests establish landed behavior; the invariants
below are the ones no check can state.

## Invariants

Read the smallest owning contract in `docs/reference/` before changing a domain; it holds the design
judgment this file only names.

- **Authored, evaluated, session.** Persist semantic source and connection anchors; never generated
  geometry, node-view endpoints, Three/WebGPU objects, selection, gizmos or history
  ([architecture](./docs/reference/architecture.md)).
- **One authority per domain.** Camera, Layout, Scene, Experience and typed resources are separate
  codec-bounded units in the F2 `ProjectEnvelope`; a new domain declares its own unit. Held by
  `npm run test:arch`.
- **One admitted format version pre-beta.** Bump the owning codec version and regenerate its fixtures
  in one change; refuse every other version. Held by the per-family refusal suites.
- **Budgets, not targets.** `tools/metrics/budgets.json` owns module size and `tools/agents/text-budget.json`
  owns instruction size. Both are ceilings, not goals; instruction growth needs a fresh recorded reason.
  Frozen `/museum` projects are outside this repository's routes and tests.
- **No agent attribution** in commits: `npm run check:commits`.

## Autonomy

A prompt or linked issue/PR sets scope; make reversible choices directly. Pause for the owner only on
an invariant or design conflict, a material UX departure, a destructive data or schema action, a new
dependency or licence, or gate weakening. Commit only when asked; verify with focused runs of the
touched contract and leave broad lanes to CI
([verification contract](./apps/editor/tests/README.md)). At closeout apply `verify` to the final head
or mark the draft ready for review, and link the passing run. Run `npm run dev:local:stop` before
finishing and `npm run dev:local:reset` before removing a worktree.

## Routes

| Need | Read |
| --- | --- |
| Domain contracts and planning guidance | [docs/README.md](./docs/README.md) |
| Shared shell and Stage marks | [docs/design-system.md](./docs/design-system.md) |
| Feature layout and states | [prototypes/README.md](./prototypes/README.md) |
| Test lanes and browser QA | [apps/editor/tests/README.md](./apps/editor/tests/README.md) |
| Browser, session and process lifecycle | [browser-hygiene](./.agents/skills/browser-hygiene/SKILL.md) |
| API auth, Save and DB gate | [apps/api/AGENTS.md](./apps/api/AGENTS.md) |
| Stack, plans and CI | [README.md#development](./README.md#development) · [plans](./docs/plans/README.md) · [harness](./tools/harness/README.md) |

`broad-research/` is quarantined from routine search; read only the evidence a task needs.
