# Lean Engineering — Implementation-Agent Dispatch Prompts

Self-contained prompts for each cleanup packet in [README.md](./README.md). Dispatch in the order shown in the dependency graph: **Priority 1: `P1` (with `P2` in parallel) → Wave 2 (`P3`, `P4`, `P5`, then `P6` after `P3`, `P7` after `P2`+`P4`) → Wave 3 (`P8`)**.

Every prompt assumes the agent starts on a fresh branch from current `origin/main` and opens a single PR verified against the active CI gate.

---

## Packet P1 (Priority 1) — Lean CI, Registry Fix & Heavy-Suite Pruning

**Depends on:** Owner approval (requires updating GitHub branch ruleset to remove `verifier anchor` from required status checks). Land P1 first so all remaining open PRs benefit from lean CI, Public ECR Postgres, and `onTaskUpdate`-free heavy runs.

```text
Task: Implement Packet P1 (Lean CI, Registry Fix & Heavy-Suite Pruning) from docs/plans/lean-engineering/README.md.

Goal: Replace Biskiq's ~39k-LOC custom verification/receipt/anchor/planner machinery with one lean, fail-closed GitHub Actions workflow (.github/workflows/ci.yml) and a ~70-LOC path classifier (tools/ci/classify.mjs), incorporate #598's Public ECR Postgres image, and bring forward pruning the 13 research/parity `.heavy.test.ts` files that cause recurring Vitest `onTaskUpdate` worker timeouts. Do not invent any new verification framework, receipt format, or certification ledger.

Scope:
1. Create tools/ci/classify.mjs (+ one small unit test tools/ci/classify.test.mjs):
   - Reads changed file paths (git diff --name-only BASE HEAD) and emits JSON outputs: docs_only, run_editor, run_api, run_heavy.
   - Explicit non-runtime allowlist (docs_only=true, including deletes and renames within the allowlist):
     - docs/**, broad-research/**, README.md, AGENTS.md, apps/api/AGENTS.md, .agents/**, .claude/**, .git-blame-ignore-revs.
     - prototypes/** EXCEPT prototypes/appearance-ux/shared/** (keep prototypes/appearance-ux/shared/** fail-closed until P4/P7 removes the e2e import of measure.js).
   - Explicit heavy-lane ownership boundaries (run_heavy=true ONLY when changes touch — no dependency graph):
     - packages/layout-core/** or apps/editor/src/lib/layout/**
     - packages/camera-core/**
     - packages/geometry-core/**, packages/project-model/**, or apps/editor/src/lib/content/**
     - apps/editor/src/lib/render/**
     - **/*.heavy.test.*, root build/vitest configs (package*.json, tsconfig.json, vitest.config.ts, biome.json), .github/workflows/**, tools/**, or any unknown/unmatched path (fail-closed).
     - Changes confined to apps/editor/src/lib/authoring/**, apps/editor/src/routes/**, apps/editor/src/lib/experience/**, apps/editor/src/lib/platform/**, apps/editor/src/lib/visitor/**, or apps/api/** must NOT set run_heavy=true.
   - Standard lane routing (fail-closed):
     - apps/api/** -> run_api=true
     - apps/editor/** -> run_editor=true
     - packages/** -> run_editor=true, run_api=true
     - Root configs / .github/workflows/** / tools/** / unknown path -> run_editor=true, run_api=true, run_heavy=true.
2. Replace .github/workflows/merge-gate.yml and DELETE .github/workflows/verifier-anchor.yml with one concise .github/workflows/ci.yml (~200 LOC):
   - Single required final job named `merge gate` (preserves branch protection check name).
   - Use `public.ecr.aws/docker/library/postgres:16` for the `api` job's Postgres service (incorporating PR #598's Docker Hub rate-limit fix).
   - Triggers: pull_request (opened, synchronize, reopened, ready_for_review), merge_group (checks_requested), workflow_dispatch, plus an optional lightweight nightly schedule on main (full build + npm test + test:api). No push-to-main postsubmit certification or red-main auto-revert.
   - Concurrency with cancel-in-progress: true on pull_request (not on merge_group).
   - Lightweight PR feedback vs authoritative merge_group:
     - docs_only=true (PR or merge_group): classify -> docs (check:docs + git diff --check) -> merge gate. No Vitest or Postgres.
     - Draft PR (code): classify -> static (biome ci, typechecks, check:docs) + arch (test:arch) -> merge gate. No `verify` label manipulation or synthetic failure.
     - Ready PR (code): classify -> static (biome ci, typechecks, test:tooling, check:docs) + arch + build + fast (native Vitest `--shard=1/2` and `2/2`), plus api ONLY if apps/api/** changed -> merge gate. Do NOT run `heavy` on PRs.
     - merge_group (code, authoritative landing gate): classify -> static + arch + build + fast + heavy (only if run_heavy=true) + api (if run_api=true), with `fail-fast: true` -> merge gate.
3. Update .github/rulesets/main-branch.json to remove `verifier anchor` from required_status_checks, leaving only `merge gate`.
4. Bring forward heavy-lane pruning to eliminate recurring `[vitest-worker]: Timeout calling "onTaskUpdate"` failures:
   - Delete apps/editor/tests/lib/render/diffuse/d{1,2,3,4}-*.heavy.test.ts (9 files: d1-chain, d1-depth-one, d1-incremental, d1-witnesses, d2-hall, d3-paired, d3-production, d3-qualification, d4-qualification). Analytical physical witnesses remain covered by e2e/d{1..4}-qualification/ until P4 consolidates them into tests/lib/render/diffuse/.
   - Delete apps/editor/tests/lib/render/g4/g4-stage-1b-parity.heavy.test.ts (fast G4 unit tests remain intact).
   - Delete apps/editor/tests/lib/layout/t1s06-persistent-pipeline.heavy.test.ts, packages/layout-core/tests/t1s06-persistent-spatial.heavy.test.ts, and packages/layout-core/tests/p23b-room-unit-proposal-parity.heavy.test.ts.
   - Preserve the 10 real heavy geometric/watertight/scale/motion/correspondence sweeps (`normalize-asset`, `wall-mesh-watertight-matrices`, `skylight-bounce-contrast`, `camera-motion-dense-sweeps`, `angled-plan-noding-sweeps`, `correspondence-reference-differential`, `layout-level-compile-generation`, `layout-level-compile`, `layout-scale-compile`, `layout-section-dense`).
5. Delete retired tooling directories and files:
   - Delete entire directories: tools/verify/, tools/canaries/, tools/admission/.
   - Collapse tools/harness/: keep tools/harness/check-docs.mjs and API shard runner (tools/harness/api-shards.mjs + run-api-shards.mjs, or plain `node --test` if fast enough); delete all other files in tools/harness/ and their *.test.mjs.
   - Delete shared-isolation cohort: apps/editor/vitest.cohort.config.ts, apps/editor/vitest.cohort-isolated.config.ts, apps/editor/tests/helpers/isolation-cohort.ts; remove the cohort exclusion from apps/editor/vitest.fast.config.ts so those 10 files run in `test:fast`.
   - Delete suspended perf tooling tests coupled to removed harness: apps/editor/tooling-tests/perf/, apps/editor/perf/bundle-report.test.mjs, apps/editor/perf/flows/*.spec.ts (verify whether apps/editor/perf/lib/ is still referenced anywhere first; keep only what is referenced).
6. Clean up root package.json scripts referencing deleted tools (test:admitted, test:cohort, harness:discover, harness:check, harness:shard, harness:history, harness:admission; update test:harness to run tools/ci/classify.test.mjs).

Verification:
- Run `node --test tools/ci/classify.test.mjs`, `npm run check:docs`, `npm run lint:ci`, `npm run test:arch`, `npm run test:heavy` (confirm all 10 surviving heavy files pass quickly with zero `onTaskUpdate` errors), and a focused `npm run test:fast` on the 10 formerly-cohort stage-facade tests.
- Open PR, note in the PR description that the owner must remove `verifier anchor` from GitHub repository ruleset settings when merging P1, and wait for required checks on the final head.
```

---

## Packet P2 — Dead Code, Obsolete Configs, Static Assets & Binary Bloat

**Depends on:** None (can run in parallel with P1).

```text
Task: Implement Packet P2 (Dead Code, Obsolete Configs, Static Assets & Binary Bloat) from docs/plans/lean-engineering/README.md.

Goal: Remove verified-unused source files, legacy exports, unused static assets, stray directories, unused devDependencies, and redundant non-runtime binary/HTML exports without altering any active product capability.

Scope:
1. Re-verify zero callers via ripgrep, then delete these 11 dead source files:
   - apps/api/src/scene-registry.ts
   - apps/editor/src/lib/authoring/camera/editor-camera-connections.ts
   - apps/editor/src/lib/authoring/camera/editor-camera-framing-envelope.ts
   - apps/editor/src/lib/authoring/camera/editor-camera-timing.ts
   - apps/editor/src/lib/authoring/camera/editor-camera-view.ts
   - apps/editor/src/lib/authoring/camera/route-clone.ts
   - apps/editor/src/lib/authoring/adapters/scene/shape/upright-sheet.ts
   - apps/editor/src/lib/authoring/layout/snap-input-validation.ts
   - apps/editor/src/lib/authoring/scene/editor-vector.ts
   - apps/editor/src/lib/authoring/scene/obb-util.ts
   - apps/editor/src/lib/render/materials/MaterialPreviewItem.svelte
   (Keep apps/editor/src/lib/authoring/camera/editor-camera-path.ts — it is still used.)
2. Remove dead legacy adapter `legacyBezierToAutoBezier` and `LegacyBezierSegment` from packages/layout-core/src/geometry/curve/bezier.ts, contracts.ts, and their re-exports in curve.ts and geometry/index.ts (verify 0 callers first).
3. Delete unused static fixtures shipped into production builds:
   - apps/editor/static/s8-fixtures/ (5 PNGs; keep apps/editor/static/museum/models/).
4. Delete obsolete directories and scripts:
   - apps/docs/ (stray 45-byte Playwright .last-run.json).
   - tools/migrations/ (one-off lift-layout-12-to-14.mjs; current layout version is 16).
5. Remove unused devDependency `@sveltejs/adapter-auto` from apps/editor/package.json and refresh package-lock.json.
6. Remove non-runtime duplicate exports and historical PR screenshots:
   - Delete the 6 duplicate HTML exports in broad-research/ (keep all sibling .md originals):
     spatial-interface-authoring-ux.html, creative-scene-composition-ux.html, spatial-storytelling-ux.html, expressive-roof-volume-authoring-ux.html, procedural-architectural-authoring-ux.html, multi-level-spatial-authoring-ux.html.
   - Delete docs/qa/ and docs/evidence/ (historical PR screenshots; check via `npm run check:docs` that no active doc links break, and fix any stale link found).
7. If tools/metrics/budgets.json is still present on this branch, remove any deleted file entries from budgets.json so `npm run test:arch` passes cleanly.

Verification:
- Run `npm run check`, `npm run check:api`, `npm run check:layout-core`, `npm run check:docs`, `npm run lint:ci`, `npm run test:arch`, and `npm run build`.
- Open PR and mark ready for review.
```

---

## Packet P3 — Architecture Guard & Locality Budget Rationalization

**Depends on:** P1 (and owner approval to retire `tools/metrics/budgets.json` size ratchet).

```text
Task: Implement Packet P3 (Architecture Guard & Locality Budget Rationalization) from docs/plans/lean-engineering/README.md.

Goal: Remove over-restrictive line-count ratchets, AST style-policing, CSS-regex guards, and hardcoded allowlists from `test:arch`, while preserving every genuine architectural boundary invariant.

Scope:
1. Retire the shrink-only file/function size ratchet:
   - Delete apps/editor/tests/locality-budgets.arch.arch.case.ts, tools/metrics/budgets.json, and tools/metrics/metrics.ts (if nothing else imports tools/metrics/metrics.ts; verify via grep first).
2. Delete over-restrictive source-regex, CSS-regex, and allowlist arch cases (and any wrapper `.arch.test.ts` that becomes empty):
   - apps/editor/tests/lib/authoring/stage/integration-ownership.arch.case.ts + integration-ownership.manifest.ts
   - apps/editor/tests/lib/authoring/stage/stage-shell-composition.arch.case.ts
   - apps/editor/tests/lib/authoring/stage/slice/slice-ink-wiring.arch.case.ts
   - apps/editor/tests/lib/experience/experience-structure-tokens.arch.case.ts
   - apps/editor/tests/lib/design/presentation-tokens.arch.case.ts
   - apps/editor/tests/arch/authoring-selection-primary.arch.test.ts
   - apps/editor/tests/lib/authoring/save-call-sites.arch.case.ts
   - apps/editor/tests/lib/render/g4-retirement-boundary.arch.case.ts
3. Preserve genuine invariants extracted from deleted guards:
   - Add one tiny (~40 LOC) `stage-canvas-invariants.arch.case.ts` asserting only the two true composition invariants from `stage-shell-composition`: Stage never imports OrbitControls/TransformControls, and `<CanvasHost>` remains the single canvas host.
   - In apps/editor/tests/lib/render/canvas-tone-mapping.arch.case.ts, remove the brittle source-regex assertions (lines 54–88) and move the 12-line runtime `createProductRenderer` tone-mapping check into a normal render unit test; delete the `.arch.case.ts` file.
4. Re-lane mis-placed jsdom behavioral suite out of `test:arch`:
   - Delete apps/editor/tests/arch/authoring-route-experience.arch.test.ts.
   - Rename apps/editor/tests/lib/authoring/stage/spatial-route-experience-homes.arch.case.ts to `spatial-route-experience-homes.test.ts` so it runs in `test:fast` instead of booting jsdom on every `test:arch` run.
5. Verify ALL core boundary guards remain intact and green:
   - visitor.arch.test.ts, camera.arch.test.ts, layout.arch.test.ts, geometry.arch.test.ts, layout-geometry-boundary.arch.test.ts, legacy-isolation.arch.case.ts, optics-bvh-boundary.arch.case.ts, presentation-boundary.arch.case.ts, render-layer-boundary.arch.case.ts, f4-public-isolation.arch.case.ts.

Verification:
- Run `npm run test:arch`, `npm run lint:ci`, and run the renamed `spatial-route-experience-homes.test.ts` via Vitest.
- Open PR and mark ready for review.
```

---

## Packet P4 — Render & E2E Test Rationalization

**Depends on:** P1 (heavy research/parity pruning already landed in P1).

```text
Task: Implement Packet P4 (Render & E2E Test Rationalization) from docs/plans/lean-engineering/README.md.

Goal: Reclaim ~170 MB of committed historical E2E capture binaries, delete probe/lab/static-JSON tests from CI, consolidate live physical witnesses into their owning `apps/editor/tests/lib/render/` directories, and actively prune speculative edge cases, redundant permutations, and unnecessary fixtures in surviving ordinary render/material suites. Do NOT delete active `apps/editor/src/lib/render/g4/` production/foundation code or its live unit tests (PR #592 builds on G4 Stage 1a/1b).

Scope:
1. Delete historical E2E capture archives & probe/lab tests under `apps/editor/tests/e2e/`:
   - Delete the 26+ historical capture/evidence directories (`x1-qualification/evidence`, `lf3-local`, `p7-stage`, `d8c-probe`, `lf2-reproduction`, `lf1-study`, `p10-integrated`, `p6-stage`, `c1-qualification`, `p9-artwork`, `lf4-qualification`, `p8-stage`, `p6-shadows`, `i1-qualification`, `c2-qualification`, `e1-qualification`, `e2-observatory`, `g2-optics`, `g3-optics`, `lf-ground-qualification`, `lf3-qualification`, `lf5-qualification`, `lf6-qualification`, `bv1-qualification`, `p5-reflection`, `p7-thin-pane`, `material-tiles`, `stage-conformance`, `l0-laboratory`). Note: deleting `p5-reflection` and `p10-integrated` also removes the scripts importing `prototypes/appearance-ux/shared/measure.js`.
   - Delete `apps/editor/tests/e2e/d8c2-production-verdict.test.js` and `apps/editor/tests/e2e/g4-stage-1b/` (which only asserts static committed JSONs).
   - Keep `apps/editor/tests/e2e/test-auth.ts`, `test-auth.test.ts`, and `x-fixtures-seed.test.ts` (if still used by local QA).
2. Consolidate live analytical physical witnesses from `apps/editor/tests/e2e/{d1..d4,g1,v1,s1,s2,x1}-qualification/` into owning `apps/editor/tests/lib/render/` directories, then delete the moved `e2e/*-qualification/` directories:
   - `d1..d4-qualification` -> ~4–6 fast (<5s each) focused files in `apps/editor/tests/lib/render/diffuse/` preserving coaxial form factor (`0.19982`), white-furnace energy identity, open-sky `πL`, lossless withholding, multigrid agreement, exposure independence, and repaint cache invalidation. Drop redundant fixture permutations and overlapping setup rather than copying everything verbatim.
   - `g1-qualification` -> `apps/editor/tests/lib/render/emitters/` (or `diffuse/`) preserving `preview + correction = settled`.
   - `v1-qualification` -> `apps/editor/tests/lib/render/optics/` preserving exhaustive triangle raycast reference, deduplicated against existing `i1-*` tests.
   - `s1/s2-qualification` -> `apps/editor/tests/lib/render/correspondence/` deduplicated against existing `s1-*` tests.
   - `x1-qualification/qualification.test.ts` -> merge compact ≤1px intrinsic survival check into `apps/editor/tests/lib/render/presentation/style-marks.test.ts` with a fast fixture (no 120s timeout).
3. Challenge and prune surviving ordinary render/material tests (do not blindly preserve low-value coverage):
   - Trim excessive 60s–120s timeouts in `test:fast` (`geographic-sky-worker-replies.test.ts`, `twilight-reference.test.ts`, `geographic-sky-install-ack.test.ts`, `observatory-production-consumer.test.ts`) by reducing redundant sample counts or moving genuinely dense sweeps to `.heavy.test.ts`.
   - Audit oversized ordinary render suites (`materials/solid-wood-render.test.ts`, `materials/finish-views.test.ts`, `scene-model-representation.test.ts`, `scene-artwork-representation.test.ts`, `layout-room-representation.test.ts`, `materials/solid-wood-journey.test.ts`) and delete speculative edge cases, redundant parameter/orientation permutations, unnecessary heavy scene fixtures, and assertions on incidental internal structure without meaningful product consequences.
   - Preserve meaningful physical, behavioral, and performance invariants (`transport/g3-witnesses.test.ts`, `observatory-exit.test.ts`, bounded residency/admission invariants, tone-mapping runtime check).

Verification:
- Run focused Vitest on `apps/editor/tests/lib/render/` and `apps/editor/tests/e2e/`, plus `npm run test:arch` and `npm run lint:ci`.
- Open PR and mark ready for review.
```

---

## Packet P5 — Core & Layout Test Rationalization

**Depends on:** P1.

```text
Task: Implement Packet P5 (Core & Layout Test Rationalization) from docs/plans/lean-engineering/README.md.

Goal: Remove dead/spike/benchmark/falsifier/optimization-parity tests from layout and project-model suites, move misplaced zero-editor-import package tests into their owning packages, and actively challenge surviving ordinary tests to remove speculative edge cases, redundant input permutations, and unnecessary fixtures.

Scope:
1. Delete dead, spike, falsifier, benchmark, and brittle snapshot artifacts:
   - apps/editor/tests/lib/authoring/__snapshots__/light-adapter-sessions.test.ts.snap (orphaned duplicate of stage/__snapshots__/light-adapter-sessions.test.ts.snap)
   - apps/editor/tests/lib/layout/spikes/s1-connected-curves.test.ts and s1-connected-curves.ts (superseded by packages/layout-core/tests/layout-connected-curves.test.ts)
   - apps/editor/tests/lib/layout/p23b8-d5-identity-falsifier.test.ts (leftover PR #115 falsifier importing Svelte private proxy())
   - apps/editor/tests/lib/authoring/stage/cutaway/cutaway-benchmark.test.ts (unasserted CPU benchmark in fast lane)
   - apps/editor/tests/lib/authoring/stage/slice/slice-cap-performance.test.ts (unasserted CPU benchmark in fast lane)
   - apps/editor/tests/lib/authoring/stage/stage-pick-differential.test.ts and its stage-pick-baseline.json fixture
2. Prune optimization-parity and work-observer scaffolding:
   - Delete `t1s06-*` work-observer tests (9 files across apps/editor/tests/lib/layout/ and packages/layout-core/tests/) and `packages/layout-core/tests/ml11a-single-base.test.ts`. Extract only non-counter behavioral invariants not already covered by core layout-core tests.
   - Audit the 10 remaining `p23b*` files in `packages/layout-core/tests/`: preserve core component-scoping and topology-crossing behavioral invariants in `layout-topology-components.test.ts` / `layout-curve-distance-and-crossing.test.ts`, and delete redundant unpruned shadow-oracle differential files.
3. Move & deduplicate misplaced package tests that import ZERO `$lib/` editor code:
   - Move the 7 zero-editor-import files from `apps/editor/tests/lib/project-model/` (`scene-operation-planners.test.ts`, `finish-planners.test.ts`, `group-operation-planners.test.ts`, `colour-coat.test.ts`, `light-operation-planners.test.ts`, `scene-look-schema.test.ts`, `shipped-model-files.test.ts`) into `packages/project-model/tests/`, deduplicating `shipped-model-files` vs `shipped-model-pins` and `scene-look-schema` vs `scene-look-codec`.
   - Move/deduplicate the remaining zero-editor-import files from `apps/editor/tests/lib/layout/` (`e4-canonical-read.test.ts`, `layout-round-room.test.ts` vs `packages/layout-core/tests/layout-circular-room.test.ts` + `layout-closed-wall.test.ts`). Keep `layout-geometry-boundary.arch.test.ts` intact.
4. Challenge surviving ordinary core & layout suites (do not blindly preserve low-value coverage):
   - Audit the largest ordinary suites (`packages/layout-core/tests/layout-section-representation.test.ts` 2,563L, `layout-connected-curves.test.ts` 2,440L, `layout-wall-chain.test.ts` 1,342L, `layout-wall-top-planners.test.ts` 1,170L, `packages/project-model/tests/surface-lineage.test.ts` 1,157L, `references-conformance.test.ts` 974L, `object-definition-parametric.test.ts` 948L) and prune speculative degenerate edge cases without meaningful product consequences, redundant geometric/input permutations where 2 boundary cases prove the invariant, and assertions on incidental internal ordering or non-contractual wording.
5. Preserve all meaningful mathematical/geometric invariants (`camera-core/tests/`, `geometry-core/tests/`, `layout-core/tests/` core planners + `precision/`), `unsupported_format_version` refusal coverage per family, and `apps/api/tests/`.

Verification:
- Run `vitest run packages/layout-core/tests packages/project-model/tests apps/editor/tests/lib/layout apps/editor/tests/lib/project-model`, `npm run test:arch`, and `npm run lint:ci`.
- Open PR and mark ready for review.
```

---

## Packet P6 — Authoring, Stage & Experience Test Rationalization

**Depends on:** P3 (retiring `budgets.json` removes the line-count pressure that caused mechanical sharding).

```text
Task: Implement Packet P6 (Authoring, Stage & Experience Test Rationalization) from docs/plans/lean-engineering/README.md.

Goal: Delete source-text regex and internal work-counter tests in `apps/editor/tests/lib/authoring/`, consolidate 65 mechanically sharded jsdom/adapter suites into ~12–15 cohesive behavioral suites while actively cutting low-value coverage, and prune speculative edge cases, redundant permutations, and unnecessary DOM fixtures in surviving ordinary `experience/` and `look/` suites.

Scope:
1. Delete source-text/CSS/Three.js-internal regex & work-counter tests:
   - apps/editor/tests/lib/authoring/stage/stage-shell-coarse-targets.test.ts
   - apps/editor/tests/lib/authoring/look/sky-panel-cancel-scope.test.ts
   - apps/editor/tests/lib/authoring/look/appearance-shared-regions.test.ts
   - apps/editor/tests/lib/authoring/stage/slice/slice-press-refusal.test.ts
   - apps/editor/tests/lib/authoring/stage/slice/stage-clip-shadows.test.ts (first fold the behavioral `material.clipShadows === false` assertion into `stage-clip.test.ts`; drop the `readFileSync` of `node_modules/three/.../WebGLClipping.js`)
   - apps/editor/tests/lib/authoring/stage/stage-counting.test.ts (60s beforeAll work-counter test)
   - apps/editor/tests/lib/authoring/stage/cutaway/x2-stationary-work.test.ts
2. Consolidate mechanically sharded suites — actively PRUNING low-value tests rather than blindly merging them:
   - `spatial-route-gesture.*.test.ts` (17 files) + `spatial-route-experience-homes.test.ts` -> extract 2–3 slim jsdom route-integration smoke tests covering real mount/wiring, move genuinely valuable gesture/card/press-routing invariants to headless controller/adapter unit tests, and DELETE redundant gesture permutations, speculative multi-step sequences without product consequences, and copy-pasted DOM-button assertions.
   - `layout-wall-manipulation.*.test.ts` (13 files) -> 2–3 focused behavioral adapter suites (pointer gestures, typed/card edits, snap/refusals); remove `perf/lib/spot-measurement` and `workObserver` coupling and redundant permutations.
   - `stage-facade.*.test.ts` (10 files) -> 1–2 concise `stage-facade.test.ts` files (removing copy-pasted preambles, unused imports, and overlapping dispatch assertions).
   - `unit-acceptance-conformance.*.test.ts` (8 files) -> 1–2 files deduplicated against `authoring/f4/` and `stage-host-acceptance.*.test.ts`.
   - `scene-editing-surface.*.test.ts` (6 files) + `scene-operation-acceptance.*.test.ts` (6 files) -> 2–3 deduplicated behavioral suites.
3. Fold fragmented micro-files & challenge oversized ordinary `experience/` and `look/` suites:
   - Consolidate the 22 small files in `apps/editor/tests/lib/authoring/stage/slice/` into ~4–6 cohesive slice test files, dropping redundant cases.
   - Fold valuable assertions from tiny (`<=60L`) authoring files into owning domain files and delete trivial getter/plumbing checks (e.g., `look/import-accept-host.test.ts`, `stage/gesture-values.test.ts`).
   - Fold milestone-named `ml*` / `sp1*` / `sp3*` authoring tests into owning domain suites while dropping gate-migration scaffolding.
   - Audit oversized ordinary suites (`apps/editor/tests/lib/experience/experience-controller.test.ts` 1,272L, `experience-runtime.test.ts` 1,266L, `experience-homes-components.test.ts` 1,007L, `apps/editor/tests/lib/authoring/look/appearance-issues.test.ts` 1,227L, `finish-card.test.ts` 1,032L) and prune speculative edge cases, redundant state permutations, unnecessary jsdom mounts, and assertions on non-contractual UI copy/formatting.

Surviving protections:
- F4 atomic acceptance, undo/redo history, correspondence/requalification, refusal-without-mutation, real route mount smoke coverage, and performance invariants (such as `apps/editor/tests/lib/platform/studio-entry.test.ts` first-load bundle isolation) must remain green.

Verification:
- Run focused Vitest on `apps/editor/tests/lib/authoring/` and `apps/editor/tests/lib/experience/`, `npm run test:arch`, and `npm run lint:ci`.
- Open PR and mark ready for review.
```

---

## Packet P7 — Dev Stack, Pre-Beta Version Shim & Prototypes Decoupling

**Depends on:** P2, P4 (and owner confirmation that no persisted v25 scene records remain in production DB before removing v25 dual-read).

```text
Task: Implement Packet P7 (Dev Stack, Pre-Beta Version Shim & Prototypes Decoupling) from docs/plans/lean-engineering/README.md.

Goal: Retire the superseded legacy Docker Compose stack, restore Core Invariant #5 by removing the v25 Scene dual-read shim, and complete `prototypes/` isolation so the `prototypes/appearance-ux/shared/**` allowlist exclusion can be removed from `tools/ci/classify.mjs`.

Scope:
1. Replace legacy Docker Compose stack:
   - Add a `test:api:local` script in root `package.json` targeting `dev:local`'s Postgres instance (check `tools/local-dev/dev-local.mjs` for port/connection env conventions).
   - Update `apps/api/AGENTS.md` and `docs/local-development.md` (and `.env.example`) to reference `dev:local` and `test:api:local`.
   - Delete `docker-compose.yml` and the 6 legacy `stack:*` / `test:api:stack` scripts from root `package.json` (which also removes the stale Google auth error message).
2. Retire Scene v25 dual-read shim (confirm with owner first if production DB check is needed):
   - Remove `LEGACY_SCENE_UNIT_FORMAT_VERSION = 25` from `packages/project-model/src/units/types.ts` and the v25 admission branches in `packages/project-model/src/units/validate/scene.ts` and `payload.ts`.
   - Update `packages/project-model/tests/scene-presentation.test.ts` so v25 is rejected with `unsupported_format_version` (Core Invariant #5).
3. Finalize `prototypes/` decoupling and cleanup:
   - Verify via ripgrep that zero files in `apps/`, `packages/`, or `tools/` import anything under `prototypes/`. (If any remaining test imports `prototypes/appearance-ux/shared/measure.js`, move those pure functions into a new `color-measure.ts` helper under `apps/editor/tests/helpers/` and update imports.)
   - Remove the `prototypes/appearance-ux/shared/**` exclusion from `tools/ci/classify.mjs` (and update `tools/ci/classify.test.mjs`) so all of `prototypes/**` routes cleanly to `docs_only` (still running `check:docs` for `prototypes/README.md`).
   - Delete stray `prototypes/p3-vellum/.claude/`.
   - Review `.claude/launch.json` and remove entries for retired prototype servers if unused.

Verification:
- Run `npm run check:project-model`, `npm run check:api`, `vitest run packages/project-model/tests`, `node --test tools/ci/classify.test.mjs`, `npm run test:local-dev`, `npm run test:arch`, and `npm run lint:ci`.
- Open PR and mark ready for review.
```

---

## Packet P8 — Documentation & Programme Closeout

**Depends on:** P4, P5, P6, P7.

```text
Task: Implement Packet P8 (Documentation & Programme Closeout) from docs/plans/lean-engineering/README.md.

Goal: Align repository documentation and agent instructions with the leaner CI, test suite, and tooling state, then retire the `docs/plans/lean-engineering/` programme folder.

Scope:
1. Update `AGENTS.md`:
   - Update Invariant #6 if `tools/metrics/budgets.json` was retired in P3.
   - Update Invariant #7 to reflect the leaner CI lifecycle (draft PRs run static+arch; ready PRs run lightweight feedback without heavy; merge_group is the authoritative landing gate; no `verify` label ceremony).
2. Update `apps/editor/tests/README.md`:
   - Remove references to the retired `cohort` lane, suspended `perf` matrix, and deleted `e2e/` capture directories.
   - Document the clean lane structure (`test:arch`, `test:fast`, `test:heavy`, `test:api`) and explicit heavy-lane ownership boundaries.
3. Update or trim `tools/harness/README.md` (replace with a brief `tools/ci/README.md` or fold into `apps/editor/tests/README.md` and update links in `AGENTS.md` and `docs/README.md`).
4. Delete `docs/plans/lean-engineering/` and remove its row from `docs/plans/README.md`.

Verification:
- Run `npm run check:docs` and `npm run lint:ci`.
- Open PR and mark ready for review.
```
