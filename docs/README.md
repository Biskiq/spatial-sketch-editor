# Biskiq documentation

**Start here.** Code and tests establish landed behavior. The eight `docs/reference/` contracts state
semantic authority, invariants and tolerances. [design-system.md](./design-system.md) owns the shared
shell and Stage grammar. [prototypes/README.md](../prototypes/README.md) routes each surface to its
approved visual target. [plans/README.md](./plans/README.md) holds active multi-PR blueprints only.

## Contract and visual router

| Code or concern | Read |
| --- | --- |
| Routes, platform, semantic owners, F.1–F.4, Stage adapter seam | [architecture.md](./reference/architecture.md) |
| `packages/layout-core`, Walls/Spaces/Regions/Openings, Plan compiler | [layout.md](./reference/layout.md) |
| `packages/project-model` Scene, placement, Finishes, `surfaceFinishes` | [scene.md](./reference/scene.md) |
| `packages/camera-core`, Views, routes, motion, Guide time map | [camera.md](./reference/camera.md) |
| Experience unit, Presentations, Guides, interpreter, accessibility | [experience.md](./reference/experience.md) |
| `packages/geometry-core` Forms, P20 images, material resources, libraries, licensing | [resources.md](./reference/resources.md) |
| `apps/editor/src/lib/render`, `lib/visitor`, renderer and frame work | [rendering.md](./reference/rendering.md) |
| `apps/api`, codecs, Save/Load, source admission, release baselines | [persistence.md](./reference/persistence.md) |
| `apps/editor/src/lib/authoring`, Stage route, workspace composition, adapters | [architecture.md](./reference/architecture.md#shared-stage-seam) · [authoring README](../apps/editor/src/lib/authoring/README.md) |
| UI surfaces and responsive states | [prototypes/README.md](../prototypes/README.md) |
| Shared shell, coexistence, marks | [design-system.md](./design-system.md) |
| T1/T2/T4/T5 remaining work | [plans/README.md](./plans/README.md) |
| Tests, lanes and browser QA | [apps/editor/tests/README.md](../apps/editor/tests/README.md) |
| Harness profiles, CI and merge automation | [tools/harness/README.md](../tools/harness/README.md) |
| Long-term research and historical spikes | [broad-research/README.md](../broad-research/README.md) |

Read only the owning section needed for the task. Routine implementation does not require a
reference edit. Update a contract for an actual contract change, an accepted design promotion, a
material contradiction or a deliberate audit — replacing old text rather than appending amendment
history. Put a single-PR plan on its PR; keep a multi-PR blueprint here only while it is active.

## Vocabulary

A domain term is defined once, by its owner: Space/Room, Region and Plan in
[layout.md](./reference/layout.md); Scene, placement and Finish in [scene.md](./reference/scene.md);
View, route and Guide time in [camera.md](./reference/camera.md); Presentation, Stop and Guide in
[experience.md](./reference/experience.md); Form, Material family and licensing in
[resources.md](./reference/resources.md); and the F2 `ProjectEnvelope` in
[architecture.md](./reference/architecture.md). A term restated here would be a second definition
that drifts from the type module, so this router keeps none.

## Planning non-trivial work

Wire a capability that already exists in `packages/*` before inventing one. Falsify the riskiest
assumption with a cheap probe on the PR before locking a schema. Prove capability in vertical slices
and explore UX in `prototypes/` over the real limits. Keep a multi-PR blueprint here only while it is
active, with its deletion condition; keep enduring design authority in `docs/design-system/`.

For exact geometry, spatial-query and performance work, the
[measurement policy](./reference/rendering.md#measurement-policy) decides when to measure and the
[SL findings](../apps/editor/perf/sl-family/FINDINGS.md) shape how an investigation is done: compare
against the verbatim pre-change code at full precision, name what each oracle covers, prove each
pruning bound per configuration and fall back to the exact path where it is false, treat a changed
boundary convention as material, decompose and check the fixture before optimising, and
mutation-check each new regression.
