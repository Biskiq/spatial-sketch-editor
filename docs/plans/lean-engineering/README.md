# Lean Engineering & Repository Gardening

**Status:** Proposed planning blueprint — awaiting owner approval. No consequential removals are implemented here.
**Baseline audited:** `origin/main` @ `88b26f066` (949 test files, 150 CI/verification files / 39.3k LOC, ~230 MB of non-runtime captures and duplicate research exports).
**Objective:** Subtraction. Remove low-value tests, overbuilt verification machinery, dead code, and accumulated binary/doc weight without weakening product invariants, physical witnesses, or fail-closed merge integrity. Do not replace retired complexity with new governance or frameworks.

**Dispatch instructions:** Self-contained implementation-agent prompts for every cleanup packet live in [dispatch-prompts.md](./dispatch-prompts.md).

---

## Owner decisions flagged upfront

Three items touch explicit repository policy or GitHub settings and are flagged for explicit sign-off when accepting this plan:

1. **GitHub branch ruleset (`.github/rulesets/main-branch.json`):** Retiring `.github/workflows/verifier-anchor.yml` requires removing `verifier anchor` from required status checks so `merge gate` is the sole required check. (Per `tools/harness/README.md`, on GitHub Free the candidate's own workflow YAML runs anyway, so `verifier-anchor` does not close its stated threat model.)
2. **Locality size ratchet (`tools/metrics/budgets.json` & `AGENTS.md` Invariant #6):** Retiring the 1,344-line shrink-only file/function line-count ratchet (`budgets.json`) removes artificial file-splitting churn (which directly drove 65 mechanically sharded test files) while keeping structural boundary guards (`test:arch`).
3. **Pre-beta Scene v25 dual-read (`LEGACY_SCENE_UNIT_FORMAT_VERSION = 25`):** Retiring v25 dual-read restores Core Invariant #5 (one admitted format version pre-beta) once confirmed no persisted v25 records remain in production DB.

---

## 1. CI & Verification Pruning

### Current footprint & empirical waste

Biskiq's CI and verification tooling spans **150 files / 39,313 LOC** (`tools/verify/`: 60 files / 26,594 LOC incl. a 9,738-line `fixtures/historical.json`; `tools/harness/`: 30 files / 5,431 LOC; `tools/canaries/`: 51 files / 1,643 LOC; `tools/admission/`: 4 files / 1,297 LOC; `.github/workflows/`: 2 files / 1,944 LOC).

Recent GitHub Actions runs on `origin/main` demonstrate the cost:
- **Docs blueprint PR (`codex/master-showcase-blueprint`, run `49876752783`):** Executed **13 jobs** (including `npm run test:heavy` at 11m28s, `npm run test:api`, 4 `fast` shards, `discover`, `build`) — **~39 runner-minutes** for a blueprint.
- **Design study PR (`codex/observatory-design-study`, run `49888635778`):** Executed **13 jobs** — **~38 runner-minutes** (24m28s wall clock).
- **Single-file visitor fix (`claude/recursing-aryabhata-11aea2`, run `49896901983`):** Executed **10 jobs** (`test:heavy` alone took 12m31s) — **~34 runner-minutes**.
- **Daily isolated audit (run `49832355732`):** Executed **13 jobs** (`audit discover` 9m01s, `audit test:heavy` 12m37s) — **~45 runner-minutes** every day at 04:17 UTC.
- **Redundant setup:** A Full run invokes `npm ci` **11–12×**, `svelte-kit sync` **7–10×**, and `git fetch origin main` **10–12×** across separate jobs.

### Root causes of unnecessary Full fallbacks

1. **Strict `DOCS` regex (`tools/harness/plan.mjs:18, 62–66`):** Only `docs/**/*.md`, `broad-research/**/*.md`, and `README.md` are Minimal. All non-`.md` files in `docs/` (`docs/design-system/studio/*.{js,html,css}`, `docs/evidence/*.{png,json}`), all of `prototypes/**`, `docs/README.md`, `AGENTS.md`, `.agents/**`, and `.claude/**` fall through to `full`.
2. **Unconditional Full on `merge_group` and `push` (`tools/harness/plan.mjs:130`):** Even a 1-line doc typo that passed Minimal on the PR runs Full on `merge_group` and `push`.
3. **Unconditional Full on any delete or rename (`tools/verify/planner.mjs:150–161`):** Deleting or renaming a markdown plan or screenshot forces Full regardless of path.
4. **Unowned paths & greedy `CONFIG` regex (`tools/verify/planner.mjs:21–22, 275–298`):** `prototypes/**` has no owner in `obligations.json` (`unknown-owner` → Full), and `.*config.*` matches any filename containing `config` anywhere in the tree.

### Mechanisms proposed for retirement or collapse

| Mechanism | Paths | Size | Verdict & rationale |
| --- | --- | --- | --- |
| Cryptographic receipts, upstream reuse & admission | `tools/verify/{admission,upstream,reuse,records,snapshot,computations,collect,store,zip,canonical,context,discovery,accounting,cli}.mjs` + tests | ~32 files, ~9.5k LOC | **Retire.** ~10k LOC of artifact-hashing/download machinery to avoid re-running a ~2.5 min sharded `fast` suite. |
| Verifier anchor & base-overlay qualification | `.github/workflows/verifier-anchor.yml`, `tools/verify/{anchor,overlay}.mjs`, `qualify` job | 4 files + workflow, ~900 LOC | **Retire.** Does not close its threat model on GitHub Free; owner review + ruleset is the real boundary. |
| Custom import-graph planner & obligations registry | `tools/verify/{planner,graph,integration,safetynet,manifest,activation,pr3-fixtures}.mjs`, `obligations.json`, `fixtures/historical.json` | ~20 files, ~14.5k LOC | **Retire.** Replace with a ~60-LOC fail-closed path classifier (`tools/ci/classify.mjs`). |
| Postsubmit certification, promotion binding, daily isolated audit & red-main bot | `tools/verify/{postsubmit,promotion,audit,redmain,drill,scratch,project-docs-execute,fetch-historical}.mjs`, `merge-gate.yml:1069–1566` | ~14 files + 500L YAML | **Retire.** `ALLGREEN` merge queue already certifies the exact merge commit before fast-forwarding `main`. Promotion host is unchosen. |
| `verify` label / diagnostic failure dance | `tools/verify/readiness.mjs`, diagnostic path in `gate.mjs` | ~530 LOC | **Retire.** Use native `github.event.pull_request.draft`: drafts run fast checks; marking ready runs full PR gate. |
| Harness manifest/discovery/evidence/sharding suite | `tools/harness/` (30 files) | 5,431 LOC | **Collapse to ~3–4 files (~250 LOC).** Use native Vitest `--shard=i/n` and Biome/Vitest no-skip checks. Keep `check-docs.mjs` and API shard runner (or plain `node --test`). |
| Shared-isolation cohort | `apps/editor/vitest.cohort*.config.ts`, `isolation-cohort.ts`, `cohort-order.test.mjs` | 4 files | **Retire.** Extra Vitest lane + shuffle harness for 10 files totaling 5.0 seconds. Fold back into `fast`. |
| Local admission daemon | `tools/admission/` | 4 files, 1,297 LOC | **Retire.** Zero CI usage; Vitest natively supports `--maxWorkers`. |
| Mutation canaries | `tools/canaries/` | 51 files, 1,643 LOC | **Retire.** Never runs in CI; 46 static patches decay on refactors; only consumers are retired `tools/verify/*.test.mjs`. |

### Target lean CI architecture

- **One workflow:** `.github/workflows/ci.yml` (~200 LOC, down from 1,944 LOC across 2 workflows).
- **One required status check:** `merge gate`.
- **One fail-closed classifier (`tools/ci/classify.mjs`, ~60 LOC):**
  - **Explicit non-runtime allowlist** (`docs_only=true`, including deletes/renames within the allowlist): `docs/**`, `broad-research/**`, `prototypes/**`, `README.md`, `AGENTS.md`, `apps/api/AGENTS.md`, `.agents/**`, `.claude/**`, `.git-blame-ignore-revs`. Runs only `check:docs` + `git diff --check` (~30s, zero Vitest/Postgres).
  - **Fail-closed routing for everything else:**
    - `apps/api/**` → `run_api=true`
    - `apps/editor/**` → `run_editor=true`, `run_heavy=true`
    - `packages/**` → `run_editor=true`, `run_api=true`, `run_heavy=true`
    - Root configs (`package*.json`, `tsconfig.json`, `vitest.config.ts`, `biome.json`, `.github/workflows/**`, `tools/**`) or **any unknown path** → all lanes (`run_editor`, `run_api`, `run_heavy`).
- **Lifecycle:**
  - **Docs-only (PR or `merge_group`):** `classify` → `docs` → `merge gate`.
  - **Draft PR (code):** `classify` → `static` (`biome ci`, typechecks, `check:docs`) + `arch` (`test:arch`) → `merge gate`. (GitHub natively blocks merging drafts; no `verify` label or synthetic failures.)
  - **Ready PR (code):** `classify` → `static` (biome + typechecks + `test:tooling` + `check:docs`) + `build` + `arch` + `fast` (native `--shard`) + `heavy` (if `run_heavy`) + `api` (if `run_api`) → `merge gate`, with `cancel-in-progress: true`.
  - **`merge_group` (`checks_requested`):** Same path-routed fail-closed matrix with `fail-fast: true` → `merge gate`.
  - **`push` to `main`:** None (merge queue already certified the exact commit). Optional single lightweight nightly `schedule` running `npm test` + `test:api` + `build` if desired for drift detection.

**Net CI reduction:** **~140 files and ~36,000 LOC deleted** (>90% of CI/verification code), ~85% less workflow YAML, and near-zero CI spend on docs, illustrations, design specimens, and prototypes.

---

## 2. Test Rationalization

Current footprint: **949 test files** (~320k+ test LOC) plus **~171 MB** of committed media/JSON artifacts under `apps/editor/tests/e2e/`.

### Grouped deletions, consolidations & re-lanings

| Group | Concrete paths | Proposed action | Rationale | Surviving protections |
| --- | --- | --- | --- | --- |
| **1. CI/verification meta-tests** | `tools/verify/*.test.mjs` (25 files, 5,997L), `tools/harness/*.test.mjs` (7 files, 1,551L), `tools/admission/admission.test.mjs` (420L), `apps/editor/tooling-tests/perf/*.test.ts` (5 files), `apps/editor/perf/{bundle-report.test.mjs,flows/*.spec.ts}` | **Delete** with P1 | ~8.5k LOC testing retired verification machinery and a suspended perf matrix (`tests/README.md`). | `tooling-tests/docs/documentation-references.test.ts`, `shipped-asset-audit.test.ts`, `test-projects.test.ts`, `tools/local-dev/stack.test.mjs`, and 1 tiny test for `classify.mjs`. |
| **2. Over-restrictive arch & budget guards** | `locality-budgets.arch.arch.case.ts` + `tools/metrics/budgets.json` (1,344L), `integration-ownership.arch.case.ts` (1,730L) + manifest, `stage-shell-composition.arch.case.ts` (866L), `slice-ink-wiring.arch.case.ts` (126L), `experience-structure-tokens.arch.case.ts` (133L), `presentation-tokens.arch.case.ts` (325L), `authoring-selection-primary.arch.test.ts` (209L), `save-call-sites.arch.case.ts` (61L), `g4-retirement-boundary.arch.case.ts` (204L), regex half of `canvas-tone-mapping.arch.case.ts` | **Delete / trim** (~4.3k LOC + 1.3k JSON) | Polices line counts, CSS literals, exact helper names, and deleted symbols (`saveProject(`); forces artificial file sharding and breaks on routine refactors. | Retain all true boundary guards: `visitor.arch.test.ts` + Vite preview/public boundary plugins, `camera.arch.test.ts`, `layout.arch.test.ts`, `geometry.arch.test.ts`, `layout-geometry-boundary.arch.test.ts`, `legacy-isolation.arch.case.ts`, `optics-bvh-boundary.arch.case.ts`, `presentation-boundary.arch.case.ts`, `render-layer-boundary.arch.case.ts`, `f4-public-isolation.arch.case.ts`. Keep ~40L check for no `OrbitControls`/`TransformControls` + single `<CanvasHost>`, and keep the 12L runtime `createProductRenderer` tone-mapping check. |
| **3. Mis-laned jsdom route suite in `test:arch`** | `apps/editor/tests/arch/authoring-route-experience.arch.test.ts` → `spatial-route-experience-homes.arch.case.ts` (1,672L) | **Move out of `arch`** | Full jsdom `+page.svelte` UI suite with 15s timeouts forcing every `test:arch` run to boot jsdom. | Move to `test:fast` (and trim/split into controller unit tests + slim route smoke test in P6). |
| **4. Heavy-lane research experiments** | `apps/editor/tests/lib/render/diffuse/d{1,2,3,4}-*.heavy.test.ts` (9 files, 2,797L, timeouts up to 3,600s), `g4/g4-stage-1b-parity.heavy.test.ts` (97,655-word exhaustive enum), `t1s06-persistent-{pipeline,spatial}.heavy.test.ts`, `p23b-room-unit-proposal-parity.heavy.test.ts` (13 of 23 `.heavy.test.ts` files) | **Delete / downgrade from CI** | Multi-minute solver comparisons (sweeps vs CG, clamp vs balance, negative-result preservation) and retired optimization-parity checks make `test:heavy` take 10–13 min on every Full run. | Retain the 10 genuine geometric/watertight/scale/motion/correspondence heavy sweeps (`normalize-asset`, `wall-mesh-watertight-matrices`, `skylight-bounce-contrast`, `camera-motion-dense-sweeps`, `angled-plan-noding-sweeps`, `correspondence-reference-differential`, `layout-level-compile*`, `layout-scale-compile`, `layout-section-dense`) plus fast deterministic physical witnesses in `tests/lib/render/diffuse/` and `g4/`. |
| **5. `e2e/` historical captures, probes & misplaced qualification suites** | 26+ capture dirs (~170 MB / ~1,300 media+JSON files), `d8c2-production-verdict.test.js`, `lf1-study/*.test.ts`, `l0-laboratory/` (172 files), `g4-stage-1b/g4-stage-1b.test.ts` (asserts static committed JSONs `allPassed === true`), plus 36 misplaced Vitest files in `e2e/{d1..d4,g1,v1,s1,s2,x1}-qualification/` | **Delete archives/probes; consolidate live witnesses** into `tests/lib/render/{diffuse,emitters,optics,correspondence,presentation}/` | Eliminates ~170 MB of committed PNG/WebM captures and removes 120s–300s qualification timeouts from `test:fast`. Note: active `src/lib/render/g4/` unit tests stay intact (PR #592 builds on G4 Stage 1a/1b). | All analytical physical witnesses preserved in owning `tests/lib/render/` dirs: coaxial form factor `0.19982`, white furnace, open-sky `πL`, Beer/Snell/TIR (`g3-witnesses.test.ts`), exhaustive raycast (`v1`), `preview + correction = settled` (`g1`), S1/S2 correspondence, X1 ≤1px survival, plus `e2e/test-auth.test.ts`. |
| **6. Dead, spike, falsifier, benchmark & brittle snapshot tests** | Orphaned `authoring/__snapshots__/light-adapter-sessions.test.ts.snap` (2,382L), `layout/spikes/s1-connected-curves.{test.ts,ts}` (641L), `layout/p23b8-d5-identity-falsifier.test.ts` (120s timeout, imports Svelte private `proxy()`), `cutaway-benchmark.test.ts` & `slice-cap-performance.test.ts` (unasserted benchmarks in `test:fast`), `stage-pick-differential.test.ts` + `stage-pick-baseline.json` | **Delete** (~3,660L) | Superseded spikes, orphaned snapshots, unasserted CPU benchmarks in the fast lane, and a brittle raycast baseline re-recorded 3×. | `packages/layout-core/tests/layout-connected-curves.test.ts` (2,440L) and live behavioral picking/cutaway/slice tests. |
| **7. Source-regex & internal work-counter tests** | `stage-shell-coarse-targets.test.ts`, `sky-panel-cancel-scope.test.ts`, `appearance-shared-regions.test.ts`, `slice-press-refusal.test.ts`, `stage-clip-shadows.test.ts` (reads `node_modules/three/.../WebGLClipping.js` via `readFileSync`), `stage-counting.test.ts` (60s `beforeAll`), `x2-stationary-work.test.ts`, 9 `t1s06-*` files (1,327L), `ml11a-single-base.test.ts` | **Delete** (fold behavioral `material.clipShadows === false` into `stage-clip.test.ts`) | Pins CSS text, Three.js internal source files, and internal `setWorkObserver`/`countWork` counters instead of product behavior. | Behavioral tests for sky cancel, slice clip, layout compilation, and cutaway output. |
| **8. Mechanically sharded jsdom/adapter suites** | `spatial-route-gesture.*.test.ts` (17 files, 10,602L), `layout-wall-manipulation.*.test.ts` (13 files, 6,777L), `stage-facade.*.test.ts` (10 files, 2,286L), `unit-acceptance-conformance.*.test.ts` (8 files, 2,636L), `scene-editing-surface.*.test.ts` (6 files, 4,017L) + `scene-operation-acceptance.*.test.ts` (6 files, 3,177L) — **65 files / 31,478L** | **Consolidate** into ~12–15 cohesive behavioral suites | Copy-pastes ~100-line `vi.mock` + full Svelte `+page.svelte` mount preambles into dozens of shards to stay under `budgets.json`. | Keep 2–3 slim route-mount smoke tests for real route wiring; keep headless adapter/host tests for F4 atomic acceptance, undo/redo, and refusal-without-mutation. |
| **9. Milestone-sprint differential sprawl & micro-files** | `p23b*` in `layout-core/tests` (11 files, ~5,260L), `ml*` (14 files, 4,656L), `sp1*/sp3*` (12 files, 5,088L), 47 tiny `<=60L` files (1,881L), 22 fragmented files in `stage/slice/` (4,310L) | **Prune shadow oracles; fold useful assertions into owning domain suites** | Re-implements unpruned shadow oracles from completed optimization sprints (`P23B`) and scatters 10–30L plumbing checks across dozens of files. | Core `layout-core/tests/` topology, face extraction, wall/opening/void/region/level planners, `precision/`, `camera-core/tests/`, `geometry-core/tests/`, and `apps/api/tests/`. |
| **10. Misplaced package tests in `apps/editor/tests/lib/`** | 7 files in `apps/editor/tests/lib/project-model/` (7,108L) and 8 files in `apps/editor/tests/lib/layout/` with zero `$lib/` imports | **Move & deduplicate** into `packages/{project-model,layout-core}/tests/` | Eliminates duplicate coverage (e.g., `layout-round-room.test.ts` vs `layout-circular-room.test.ts`; `shipped-model-files.test.ts` vs `shipped-model-pins.test.ts`) and aligns test ownership with package boundaries. | Full codec & format-version refusal (`unsupported_format_version`) coverage per family in owning packages. |

---

## 3. Repository Gardening

All non-usage claims below were verified via full-repo import/reference scans:

- **11 dead source files (773 LOC, 0 callers):**
  - `apps/api/src/scene-registry.ts`
  - `apps/editor/src/lib/authoring/camera/{editor-camera-connections,editor-camera-framing-envelope,editor-camera-timing,editor-camera-view,route-clone}.ts`
  - `apps/editor/src/lib/authoring/adapters/scene/shape/upright-sheet.ts`
  - `apps/editor/src/lib/authoring/layout/snap-input-validation.ts`
  - `apps/editor/src/lib/authoring/scene/{editor-vector,obb-util}.ts`
  - `apps/editor/src/lib/render/materials/MaterialPreviewItem.svelte`
- **Dead legacy export:** `legacyBezierToAutoBezier` and `LegacyBezierSegment` in `packages/layout-core/src/geometry/curve/{bezier,contracts}.ts` (0 callers; comment confirms unused).
- **Unused static assets shipped to production builds:** `apps/editor/static/s8-fixtures/` (5 PNGs, 0 references). *(Keep `apps/editor/static/museum/models/` — actively referenced.)*
- **Stray `apps/docs/` directory:** Contains only a single 45-byte Playwright `.last-run.json` with 0 references.
- **Unused dependency:** `@sveltejs/adapter-auto` in `apps/editor/package.json` (`svelte.config.js` exclusively uses `@sveltejs/adapter-vercel`).
- **Dead one-off migration:** `tools/migrations/lift-layout-12-to-14.mjs` (0 references; current `LAYOUT_UNIT_FORMAT_VERSION` is 16).
- **Legacy Docker stack & stale script copy:** `docker-compose.yml` + 6 root `stack:*` scripts (`stack:up` still references nonexistent Google auth). Add `test:api:local` targeting `dev:local`'s Postgres, repoint `apps/api/AGENTS.md`, and retire `docker-compose.yml` + `stack:*`.
- **Pre-beta dual-version shim:** `LEGACY_SCENE_UNIT_FORMAT_VERSION = 25` in `packages/project-model/src/units/types.ts:126` (admitted alongside v26 in `units/validate/{scene,payload}.ts`). Retire once DB has no v25 records.
- **Non-runtime binary & duplicate export weight (~200+ MB):**
  - `apps/editor/tests/e2e/*/evidence/` (~165 MB, 725 PNG/JPG/WebP captures) — cleaned in P4.
  - `docs/qa/` (16 MB) + `docs/evidence/` (4.8 MB) — 147 historical PR screenshots with 0 code references (`AGENTS.md` puts single-PR evidence on its PR) — cleaned in P2.
  - `broad-research/*.html` — **6 duplicate HTML exports (8.3 MB)** duplicating sibling `.md` originals — cleaned in P2.
  - `prototypes/` (13 MB): break the `tests/e2e/` → `prototypes/appearance-ux/shared/measure.js` import by moving `ciede2000`/`patchLabs` into `apps/editor/tests/helpers/`; delete stray `prototypes/p3-vellum/.claude/` and trim unused prototype captures/vendor copies — cleaned in P7.

---

## 4. Cleanup Packets & Merge Order

Each packet is an independently reviewable, mergeable PR. Self-contained agent prompts live in [dispatch-prompts.md](./dispatch-prompts.md).

```mermaid
flowchart LR
  P1["P1: Lean CI & Verification Pruning"] --> P3["P3: Arch Guards & Budgets"]
  P1 --> P4["P4: Render, Heavy & E2E Tests"]
  P1 --> P5["P5: Core & Layout Tests"]
  P2["P2: Dead Code, Configs & Bloat"] --> P7["P7: Dev Stack, v25 Shim & Prototypes"]
  P3 --> P6["P6: Authoring & Stage Consolidation"]
  P4 --> P8["P8: Docs & Programme Closeout"]
  P5 --> P8
  P6 --> P8
  P7 --> P8
```

| Packet | Scope | Depends on | Expected subtraction |
| --- | --- | --- | --- |
| **P1** | Replace `merge-gate.yml` + `verifier-anchor.yml` with lean `ci.yml` + `tools/ci/classify.mjs`; delete `tools/verify/`, `tools/canaries/`, `tools/admission/`, cohort configs, and redundant `tools/harness/` files; remove `verifier anchor` from ruleset. | Owner approval (ruleset) | ~140 files, ~36,000 LOC, ~1,700L YAML, ~8.5k meta-test LOC |
| **P2** | Delete 11 dead source files, `legacyBezierToAutoBezier`, `static/s8-fixtures/`, `apps/docs/`, `tools/migrations/`, `@sveltejs/adapter-auto`, 6 duplicate `broad-research/*.html` exports, and `docs/qa/` + `docs/evidence/`. | None (parallel with P1) | ~200+ files, ~30 MB disk, ~850 dead LOC |
| **P3** | Retire `tools/metrics/budgets.json` size ratchet, over-restrictive source/CSS/allowlist arch guards (`integration-ownership`, `stage-shell-composition`, `slice-ink-wiring`, `experience-structure-tokens`, `presentation-tokens`, `authoring-selection-primary`, `save-call-sites`, `g4-retirement-boundary`, regex half of `canvas-tone-mapping`); re-lane `spatial-route-experience-homes` out of `test:arch`. | P1 + owner approval (`budgets.json`) | ~12 files, ~4,300 LOC + 1,344L JSON |
| **P4** | Remove 13 research/parity `*.heavy.test.ts` files from CI; delete 26+ `e2e/` capture archives (~170 MB) and probe/lab/static-JSON tests; consolidate live physical witnesses from `e2e/{d1..d4,g1,v1,s1,s2,x1}-qualification/` into owning `tests/lib/render/` dirs; trim 60s–120s timeouts in `test:fast`. | P1 | ~1,300+ files, ~170 MB disk, ~8k+ test LOC, `test:heavy` slashed from ~12.5m to <3m |
| **P5** | Delete orphaned snapshot, `s1-connected-curves` spike, `p23b8-d5-identity-falsifier`, unasserted benchmarks, `stage-pick-differential`; prune `p23b*` / `t1s06-*` / `ml11a` optimization-parity & work-counter scaffolding; move & deduplicate 15 zero-editor-import tests from `apps/editor/tests/lib/{project-model,layout}/` into `packages/*`. | P1 | ~40+ files, ~10k+ test LOC |
| **P6** | Delete source-regex & work-counter authoring tests (`stage-counting`, `x2-stationary-work`, CSS/markup greps); consolidate 65 mechanically sharded suites (`spatial-route-gesture`, `layout-wall-manipulation`, `stage-facade`, `unit-acceptance-conformance`, `scene-editing-surface`, `scene-operation-acceptance`) into ~12–15 cohesive behavioral suites; fold 47 micro-files and 22 `stage/slice/` fragments. | P3 (removes size ratchet) | ~100+ files, ~20k+ duplicated test LOC |
| **P7** | Add `test:api:local` for `dev:local` and retire legacy `docker-compose.yml` + `stack:*`; retire `LEGACY_SCENE_UNIT_FORMAT_VERSION = 25` (after DB check); move `ciede2000`/`patchLabs` out of `prototypes/` into `apps/editor/tests/helpers/` and delete `prototypes/p3-vellum/.claude/`. | P2 + owner confirmation (v25 DB check) | Legacy stack + compatibility shim + prototype coupling |
| **P8** | Update `AGENTS.md`, `apps/api/AGENTS.md`, `apps/editor/tests/README.md`, `tools/harness/README.md` (or remove if collapsed), and delete `docs/plans/lean-engineering/` + its `docs/plans/README.md` entry. | P4, P5, P6, P7 | Closes programme cleanly |
