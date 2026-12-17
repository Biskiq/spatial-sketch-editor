# Lean Engineering & Repository Gardening

**Status:** Active execution — P1 (lean CI), P2 (repository gardening) and P3 (architecture guard rationalization) have landed; P4–P7 remain.
**Baseline audited:** `origin/main` @ `88b26f066` (949 test files, 150 CI/verification files / 39.3k LOC, ~230 MB of non-runtime captures and duplicate research exports).
**Objective:** Subtraction. Remove low-value tests, overbuilt verification machinery, dead code, and accumulated binary/doc weight without weakening meaningful physical, behavioral, or performance invariants, or fail-closed merge integrity. Do not replace retired complexity with new governance or frameworks.

**Dispatch instructions:** Self-contained implementation-agent prompts for every cleanup packet live in [dispatch-prompts.md](./dispatch-prompts.md). **Prioritize P1 first** so all remaining open PRs immediately benefit from lean, flake-free CI.

---

## Owner decisions flagged upfront

Three items touch explicit repository policy or GitHub settings:

1. **GitHub branch ruleset (`.github/rulesets/main-branch.json`):** Retiring `.github/workflows/verifier-anchor.yml` requires removing `verifier anchor` from required status checks so `merge gate` is the sole required check. (Per `tools/harness/README.md`, on GitHub Free the candidate's own workflow YAML runs anyway, so `verifier-anchor` does not close its stated threat model.)
2. **Locality size ratchet (`tools/metrics/budgets.json` & `AGENTS.md` Invariant #6):** Retiring the 1,344-line shrink-only file/function line-count ratchet (`budgets.json`) removes artificial file-splitting churn (which directly drove 65 mechanically sharded test files) while keeping structural boundary guards (`test:arch`).
3. **Pre-beta Scene v25 dual-read (`LEGACY_SCENE_UNIT_FORMAT_VERSION = 25`):** Retiring v25 dual-read restores Core Invariant #5 (one admitted format version pre-beta) once confirmed no persisted v25 records remain in production DB.

---

## 1. CI & Verification Pruning

### Current footprint, empirical waste & `onTaskUpdate` root cause

Biskiq's CI and verification tooling spans **150 files / 39,313 LOC** (`tools/verify/`: 60 files / 26,594 LOC incl. a 9,738-line `fixtures/historical.json`; `tools/harness/`: 30 files / 5,431 LOC; `tools/canaries/`: 51 files / 1,643 LOC; `tools/admission/`: 4 files / 1,297 LOC; `.github/workflows/`: 2 files / 1,944 LOC).

Recent GitHub Actions runs on `origin/main` demonstrate the cost:
- **Docs blueprint PR (`codex/master-showcase-blueprint`, run `49876752783`):** Executed **13 jobs** (including `npm run test:heavy` at 11m28s, `npm run test:api`, 4 `fast` shards, `discover`, `build`) — **~39 runner-minutes** for a blueprint.
- **Design study PR (`codex/observatory-design-study`, run `49888635778`):** Executed **13 jobs** — **~38 runner-minutes** (24m28s wall clock).
- **Single-file visitor fix (`claude/recursing-aryabhata-11aea2`, run `49896901983`):** Executed **10 jobs** (`test:heavy` alone took 12m31s) — **~34 runner-minutes**.
- **Daily isolated audit (run `49832355732`):** Executed **13 jobs** (`audit discover` 9m01s, `audit test:heavy` 12m37s) — **~45 runner-minutes** every day at 04:17 UTC.
- **Redundant setup & duplication:** A Full run invokes `npm ci` **11–12×**, `svelte-kit sync` **7–10×**, and `git fetch origin main` **10–12×**, and runs the entire expensive matrix **twice** (once on ready PR, then identically on `merge_group`).
- **Docker Hub rate limits (#598):** Pulling `postgres:16` from Docker Hub hits rate limits; PR #598 switches the Postgres service image to `public.ecr.aws/docker/library/postgres:16`. **P1 incorporates this directly.**
- **Recurring Vitest `onTaskUpdate` timeout (run `49901979939`):** In PR #598's own run (`49901979939`), all 23 files / 157 tests in `npm run test:heavy` **passed**, yet Vitest exited 1 with `Error: [vitest-worker]: Timeout calling "onTaskUpdate"`. The log shows why: `d1-chain.heavy.test.ts` (467s), `d1-witnesses.heavy.test.ts` (247s), and `d1-depth-one.heavy.test.ts` (165s) consumed **878s (70% of all `test:heavy` CPU time)**, saturating the runner and starving Vitest's worker RPC even after PR #598 added `yieldToWorker()`. **P1 brings forward pruning the 13 research/parity `*.heavy.test.ts` files** to eliminate `onTaskUpdate` timeouts at the root and unblock the CI transition immediately. (Fast analytical diffuse witnesses remain live in `e2e/d{1..4}-qualification/` until P4 consolidates them into `tests/lib/render/diffuse/`.)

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
| Custom import-graph planner & obligations registry | `tools/verify/{planner,graph,integration,safetynet,manifest,activation,pr3-fixtures}.mjs`, `obligations.json`, `fixtures/historical.json` | ~20 files, ~14.5k LOC | **Retire.** Replace with a ~70-LOC fail-closed path classifier (`tools/ci/classify.mjs`). |
| Postsubmit certification, promotion binding, daily isolated audit & red-main bot | `tools/verify/{postsubmit,promotion,audit,redmain,drill,scratch,project-docs-execute,fetch-historical}.mjs`, `merge-gate.yml:1069–1566` | ~14 files + 500L YAML | **Retire.** `ALLGREEN` merge queue already certifies the exact merge commit before fast-forwarding `main`. Promotion host is unchosen. |
| `verify` label / diagnostic failure dance | `tools/verify/readiness.mjs`, diagnostic path in `gate.mjs` | ~530 LOC | **Retire.** Use native `github.event.pull_request.draft`: drafts run fast checks; ready PRs run lightweight feedback; `merge_group` is authoritative. |
| Harness manifest/discovery/evidence/sharding suite | `tools/harness/` (30 files) | 5,431 LOC | **Collapse to ~3–4 files (~250 LOC).** Use native Vitest `--shard=i/n` and Biome/Vitest no-skip checks. Keep `check-docs.mjs` and API runner. |
| Shared-isolation cohort | `apps/editor/vitest.cohort*.config.ts`, `isolation-cohort.ts`, `cohort-order.test.mjs` | 4 files | **Retire.** Extra Vitest lane + shuffle harness for 10 files totaling 5.0 seconds. Fold back into `fast`. |
| Local admission daemon | `tools/admission/` | 4 files, 1,297 LOC | **Retire.** Zero CI usage; Vitest natively supports `--maxWorkers`. |
| Mutation canaries | `tools/canaries/` | 51 files, 1,643 LOC | **Retire.** Never runs in CI; 46 static patches decay on refactors; only consumers are retired `tools/verify/*.test.mjs`. |

### Target lean CI architecture

- **One workflow:** `.github/workflows/ci.yml` (~200 LOC, down from 1,944 LOC across 2 workflows), using `public.ecr.aws/docker/library/postgres:16` for the `api` service (incorporating PR #598).
- **One required status check:** `merge gate`.
- **One fail-closed classifier (`tools/ci/classify.mjs`, ~70 LOC — no dependency graph):**
  - **Explicit non-runtime allowlist** (`docs_only=true`, including deletes/renames within the allowlist):
    - `docs/**`, `broad-research/**`, `README.md`, `AGENTS.md`, `apps/api/AGENTS.md`, `.agents/**`, `.claude/**`, `.git-blame-ignore-revs`.
    - `prototypes/**` **except** `prototypes/appearance-ux/shared/**` while `apps/editor/tests/e2e/{p5-reflection,p10-integrated}/` still imports `prototypes/appearance-ux/shared/measure.js`. (Once P4 removes those scripts and P7 verifies zero remaining imports, remove the exclusion.) Note `docs_only` still runs `check:docs`, which validates `prototypes/README.md`.
  - **Explicit heavy-lane ownership boundaries (`run_heavy=true`):**
    The 10 surviving heavy suites (`normalize-asset`, `wall-mesh-watertight-matrices`, `skylight-bounce-contrast`, `camera-motion-dense-sweeps`, and 6 `layout-core` dense/scale/noding/correspondence sweeps) are owned by **4 coarse directory prefixes** — no dependency graph needed:
    1. `packages/layout-core/**` or `apps/editor/src/lib/layout/**`
    2. `packages/camera-core/**`
    3. `packages/geometry-core/**`, `packages/project-model/**`, or `apps/editor/src/lib/content/**`
    4. `apps/editor/src/lib/render/**`
    - Plus `**/*.heavy.test.*`, root build/vitest configs, `.github/workflows/**`, `tools/**`, or **any unknown/unmatched path** (fail-closed).
    - Changes confined to `apps/editor/src/lib/authoring/**`, `apps/editor/src/routes/**`, `apps/editor/src/lib/experience/**`, `apps/editor/src/lib/platform/**`, `apps/editor/src/lib/visitor/**`, or `apps/api/**` do **not** trigger `heavy`.
  - **Standard lane routing:**
    - `apps/api/**` → `run_api=true`
    - `apps/editor/**` → `run_editor=true`
    - `packages/**` → `run_editor=true`, `run_api=true`
    - Root configs / `.github/workflows/**` / `tools/**` / unknown path → `run_editor=true`, `run_api=true`, `run_heavy=true` (fail-closed).

- **Lifecycle — lightweight PR feedback, authoritative `merge_group`:**

| Event | Jobs executed | Rationale |
| --- | --- | --- |
| **Docs-only (PR or `merge_group`)** | `classify` → `docs` (`check:docs` + `git diff --check`) → `merge gate` | ~30s; zero Vitest/Postgres for docs, specimens, illustrations, or isolated prototypes. |
| **Draft PR (code)** | `classify` → `static` (`biome ci`, typechecks, `check:docs`) + `arch` (`test:arch`) → `merge gate` | ~2 min fast loop; GitHub natively blocks merging drafts. No `verify` label or synthetic failures. |
| **Ready PR (code)** | `classify` → `static` + `arch` + `build` + `fast` (native `--shard=1/2, 2/2`), plus `api` *only* if `apps/api/**` changed → `merge gate` (`cancel-in-progress: true`) | Fast, high-signal PR feedback without duplicating `heavy` or unrelated Postgres runs before queue entry. |
| **`merge_group` (`checks_requested`)** | `classify` → `static` + `arch` + `build` + `fast` + `heavy` (only if `run_heavy`) + `api` (if `run_api`), `fail-fast: true` → `merge gate` | Authoritative fail-closed landing gate on the exact merge commit before GitHub fast-forwards `main`. |
| **`push` to `main`** | **None** (optional single lightweight nightly `schedule` running `build` + `npm test` + `test:api` for drift detection) | Eliminates postsubmit re-certification and red-main bot automation. |

**Net CI reduction:** **~153 files and ~39,000 LOC deleted** (>90% of CI/verification code + 13 research/parity heavy tests), ~85% less workflow YAML, elimination of `onTaskUpdate` timeouts and Docker Hub rate-limit failures, and no duplicated `heavy` runs across PR + merge queue.

---

## 2. Test Rationalization

Current footprint: **949 test files** (~320k+ test LOC) plus **~171 MB** of committed media/JSON artifacts under `apps/editor/tests/e2e/`.

### Retention bar & challenging surviving ordinary tests

**Consolidation must not blindly preserve low-value coverage.** Across P4, P5, and P6, agents must challenge surviving ordinary tests (not only historical experiments) against a strict bar:

- **Delete** tests or assertions that:
  - Exercise speculative or contrived edge cases unreachable through authoring/codecs or with harmless fallback behavior.
  - Enumerate redundant input permutations (e.g., 6–10 orientations/sizes/variants of the same invariant where 2 boundary cases prove the property).
  - Mount heavyweight Scene/World/DOM fixtures to assert trivial pure logic.
  - Pin incidental implementation details: internal formatting, non-contractual UI copy/error wording, intermediate array ordering, private helper plumbing, or `setWorkObserver`/`countWork` counter names.
- **Retain** tests that protect:
  - **Meaningful physical invariants & independent witnesses:** coaxial form factor (`0.19982`), white-furnace energy identity, open-sky `πL`, Beer/Snell/TIR (`g3-witnesses.test.ts`), exhaustive raycast reference (`v1`), `preview + correction = settled` (`g1`), S1/S2 correspondence, X1 ≤1px survival, runtime `createProductRenderer` tone-mapping.
  - **Mathematical, geometric & codec integrity:** single Camera authority (`camera-core`), `geometry-core` math, `layout-core` topology/face/planner invariants, and `unsupported_format_version` refusal per format family.
  - **Meaningful behavioral & product regressions:** F4 atomic acceptance, undo/redo history, refusal-without-mutation, visitor/preview parity & isolation, API auth/write-lease/save/R2 contracts.
  - **Meaningful performance invariants:** user-facing budget guards such as first-load bundle isolation (`studio-entry.test.ts`), bounded optical residency/admission, and real watertight/scale/motion stress sweeps — *not* unasserted console-logging benchmarks or internal work-counter names.

### Grouped deletions, consolidations & re-lanings

| Group | Concrete paths | Proposed action | Rationale | Surviving protections |
| --- | --- | --- | --- | --- |
| **1. CI/verification meta-tests & heavy research experiments (P1)** | `tools/verify/*.test.mjs` (25 files, 5,997L), `tools/harness/*.test.mjs` (7 files, 1,551L), `tools/admission/admission.test.mjs` (420L), `apps/editor/tooling-tests/perf/*.test.ts` (5 files), `apps/editor/perf/{bundle-report.test.mjs,flows/*.spec.ts}`, plus **13 `.heavy.test.ts` files** (`diffuse/d{1..4}-*.heavy.test.ts`, `g4/g4-stage-1b-parity.heavy.test.ts`, `t1s06-persistent-{pipeline,spatial}.heavy.test.ts`, `p23b-room-unit-proposal-parity.heavy.test.ts`) | **Delete in P1** (~11.5k LOC) | Meta-tests for retired CI machinery plus the multi-minute Monte Carlo research experiments causing `onTaskUpdate` worker timeouts (`49901979939`) and 12.5-min `test:heavy` runs. | `documentation-references.test.ts`, `shipped-asset-audit.test.ts`, `test-projects.test.ts`, `tools/local-dev/stack.test.mjs`, 1 tiny test for `classify.mjs`, the 10 surviving heavy sweeps, and fast analytical diffuse/G4 witnesses. |
| **2. Over-restrictive arch & budget guards (P3)** | `locality-budgets.arch.arch.case.ts` + `tools/metrics/budgets.json` (1,344L), `integration-ownership.arch.case.ts` (1,730L) + manifest and domain dependency table, `stage-shell-composition.arch.case.ts` (866L), `slice-ink-wiring.arch.case.ts` (126L), `experience-structure-tokens.arch.case.ts` (133L), `presentation-tokens.arch.case.ts` (325L), `authoring-selection-primary.arch.test.ts` (209L), `save-call-sites.arch.case.ts` (61L), `g4-retirement-boundary.arch.case.ts` (204L), adjacent `spatial-route-boundary.arch.case.ts` (210L) and `experience-shared-homes.arch.case.ts` (217L), regex half of `canvas-tone-mapping.arch.case.ts` | **Delete / trim** (~4.3k LOC + 1.3k JSON) | Polices line counts, CSS literals, exact helper names, and deleted symbols (`saveProject(`); forces artificial file sharding and breaks on routine refactors. | Retain all true boundary guards (`visitor`, `camera`, `layout`, `geometry`, `layout-geometry-boundary`, `legacy-isolation`, `optics-bvh-boundary`, `presentation-boundary`, `render-layer-boundary`, `f4-public-isolation`), ~40L Stage canvas invariant check (no `OrbitControls`/`TransformControls`, single `<CanvasHost>`), and 12L runtime `createProductRenderer` tone-mapping check. |
| **3. Mis-laned jsdom route suite in `test:arch` (P3, landed)** | `apps/editor/tests/lib/authoring/stage/spatial-route-experience.test.ts` (moved from the arch lane in P3; consolidated in P6) | **Moved to `test:fast`** | Full jsdom `+page.svelte` UI suite with 15s timeouts forcing every `test:arch` run to boot jsdom. | Prune redundant permutations and consolidate in P6. |
| **4. `e2e/` captures, probes, misplaced qualification & ordinary render suites (P4)** | 26+ capture dirs (~170 MB / ~1,300 media+JSON files), `d8c2-production-verdict.test.js`, `lf1-study/*.test.ts`, `l0-laboratory/`, `g4-stage-1b/g4-stage-1b.test.ts` (asserts static committed JSONs), 36 Vitest files in `e2e/{d1..d4,g1,v1,s1,s2,x1}-qualification/`, plus oversized ordinary render suites (`solid-wood-render.test.ts`, `finish-views.test.ts`, `scene-*-representation.test.ts`, `twilight-reference.test.ts`) | **Delete archives/probes; consolidate live witnesses; prune redundant permutations in ordinary render suites** | Reclaims ~170 MB, removes 60s–300s timeouts from `test:fast`, and trims redundant material/representation permutations while keeping active `src/lib/render/g4/` unit tests intact (PR #592). | All analytical physical witnesses in owning `tests/lib/render/` dirs, `g3-witnesses.test.ts`, `observatory-exit.test.ts`, and `e2e/test-auth.test.ts`. |
| **5. Core & layout dead/parity/ordinary-test pruning (P5)** | Orphaned `authoring/__snapshots__/light-adapter-sessions.test.ts.snap` (2,382L), `layout/spikes/s1-connected-curves.*`, `p23b8-d5-identity-falsifier.test.ts`, `cutaway-benchmark.test.ts`, `slice-cap-performance.test.ts`, `stage-pick-differential.test.ts`, `p23b*` / `t1s06-*` / `ml11a` parity/work-counter files, 15 zero-editor-import files in `apps/editor/tests/lib/{project-model,layout}/`, plus redundant permutations in large ordinary suites (`layout-section-representation.test.ts` 2,563L, `layout-connected-curves.test.ts` 2,440L, `layout-wall-chain.test.ts` 1,342L, `surface-lineage.test.ts` 1,157L) | **Delete dead/parity; move & deduplicate package tests; actively prune speculative/redundant cases in ordinary suites** | Removes superseded spikes, unasserted benchmarks, optimization-parity shadow oracles, cross-package duplication, and combinatorial input bloat. | Core mathematical/geometric invariants (`camera-core`, `geometry-core`, `layout-core` planners + `precision/`), format-version refusal per family, and `apps/api/tests/`. |
| **6. Authoring, Stage & Experience test pruning & consolidation (P6)** | Source-regex & work-counter tests (`stage-shell-coarse-targets`, `sky-panel-cancel-scope`, `appearance-shared-regions`, `slice-press-refusal`, `stage-clip-shadows`, `stage-counting`, `x2-stationary-work`), 65 mechanically sharded suites (`spatial-route-gesture`, `layout-wall-manipulation`, `stage-facade`, `unit-acceptance-conformance`, `scene-editing-surface`, `scene-operation-acceptance` — 31.5kL), 47 micro-files, 22 `stage/slice/` fragments, plus oversized ordinary suites (`experience-controller.test.ts` 1,272L, `experience-runtime.test.ts` 1,266L, `appearance-issues.test.ts` 1,227L, `finish-card.test.ts` 1,032L) | **Delete regex/counter tests; consolidate shards while aggressively cutting speculative edge cases, redundant UI/DOM fixtures & non-contractual copy checks** | Eliminates copy-pasted 100-line `vi.mock` + jsdom mount preambles and cuts low-value permutations instead of blindly merging them. | 2–3 slim route-mount smoke tests, headless F4 atomic acceptance / undo-redo / correspondence / refusal-without-mutation suites, and `studio-entry.test.ts` first-load performance invariant. |

---

## 3. Repository Gardening

All non-usage claims below were verified via full-repo import/reference scans:

- **11 dead source files (773 LOC, 0 callers):**
  - `apps/api/src/scene-registry.*`
  - `apps/editor/src/lib/authoring/camera/{editor-camera-connections,editor-camera-framing-envelope,editor-camera-timing,editor-camera-view,route-clone}.ts`
  - `apps/editor/src/lib/authoring/adapters/scene/shape/upright-sheet.*`
  - `apps/editor/src/lib/authoring/layout/snap-input-validation.*`
  - `apps/editor/src/lib/authoring/scene/{editor-vector,obb-util}.ts`
  - `apps/editor/src/lib/render/materials/MaterialPreviewItem.*`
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
  - `prototypes/` (13 MB): `p5-reflection` and `p10-integrated` scripts importing `prototypes/appearance-ux/shared/measure.js` are deleted in P4; P7 verifies zero remaining `prototypes/` test imports, removes the `prototypes/appearance-ux/shared/**` exclusion from `tools/ci/classify.mjs`, and deletes stray `prototypes/p3-vellum/.claude/`.

---

## 4. Cleanup Packets & Merge Order

Each packet is an independently reviewable, mergeable PR. Self-contained agent prompts live in [dispatch-prompts.md](./dispatch-prompts.md). **Dispatch P1 immediately** so all open PRs benefit from lean CI, Public ECR Postgres, and `onTaskUpdate`-free heavy runs.

```mermaid
flowchart LR
  P1["P1: Lean CI, Registry Fix & Heavy Pruning"] --> P3["P3: Arch Guards & Budgets"]
  P1 --> P4["P4: Render & E2E Tests"]
  P1 --> P5["P5: Core & Layout Tests"]
  P2["P2: Dead Code, Configs & Bloat"] --> P7["P7: Dev Stack, v25 Shim & Prototypes"]
  P3 --> P6["P6: Authoring, Stage & Experience Tests"]
  P4 --> P7
  P4 --> P8["P8: Docs & Programme Closeout"]
  P5 --> P8
  P6 --> P8
  P7 --> P8
```

| Packet | Scope | Depends on | Expected subtraction |
| --- | --- | --- | --- |
| **P1 (Priority 1)** | Replace `merge-gate.yml` + `verifier-anchor.yml` with lean `ci.yml` (incorporating #598's Public ECR Postgres image, lightweight PR feedback, authoritative `merge_group`, explicit 4-prefix heavy ownership, and prototype allowlist guard) + `tools/ci/classify.mjs`; delete `tools/verify/`, `tools/canaries/`, `tools/admission/`, cohort configs, redundant `tools/harness/` files, and the **13 research/parity `*.heavy.test.ts` files** causing `onTaskUpdate` timeouts; remove `verifier anchor` from ruleset. | Owner approval (ruleset) | ~153 files, ~39,000 LOC, ~1,700L YAML, `test:heavy` slashed from ~12.5m to ~1–2m |
| **P2** | Delete 11 dead source files, `legacyBezierToAutoBezier`, `static/s8-fixtures/`, `apps/docs/`, `tools/migrations/`, `@sveltejs/adapter-auto`, 6 duplicate `broad-research/*.html` exports, and `docs/qa/` + `docs/evidence/`. | None (parallel with P1) | ~200+ files, ~30 MB disk, ~850 dead LOC |
| **P3** | Retire `tools/metrics/budgets.json` size ratchet, over-restrictive source/CSS/allowlist arch guards (`integration-ownership`, `stage-shell-composition`, `slice-ink-wiring`, `experience-structure-tokens`, `presentation-tokens`, `authoring-selection-primary`, `save-call-sites`, `g4-retirement-boundary`, regex half of `canvas-tone-mapping`); re-lane `spatial-route-experience-homes` out of `test:arch`. | P1 + owner approval (`budgets.json`) | ~12 files, ~4,300 LOC + 1,344L JSON |
| **P4** | Delete 26+ `e2e/` capture archives (~170 MB) and probe/lab/static-JSON tests; consolidate live physical witnesses from `e2e/{d1..d4,g1,v1,s1,s2,x1}-qualification/` into owning `tests/lib/render/` dirs; trim 60s–120s `test:fast` timeouts; prune speculative edge cases and redundant permutations in surviving ordinary render/material suites. | P1 | ~1,300+ files, ~170 MB disk, ~6k+ test LOC |
| **P5** | Delete orphaned snapshot, `s1-connected-curves` spike, `p23b8-d5-identity-falsifier`, unasserted benchmarks, `stage-pick-differential`; prune `p23b*` / `t1s06-*` / `ml11a` optimization-parity & work-counter scaffolding; move & deduplicate 15 zero-editor-import tests to `packages/*`; prune redundant permutations & speculative edge cases in large ordinary `layout-core`/`project-model` suites. | P1 | ~40+ files, ~12k+ test LOC |
| **P6** | Delete source-regex & work-counter authoring tests; consolidate 65 mechanically sharded suites into ~12–15 cohesive behavioral suites **while cutting low-value permutations, unnecessary DOM fixtures, and non-contractual copy assertions**; fold micro-files and `stage/slice/` fragments; trim oversized ordinary `experience/` and `look/` suites. | P3 (removes size ratchet) | ~100+ files, ~25k+ test LOC |
| **P7** | Add `test:api:local` for `dev:local` and retire legacy `docker-compose.yml` + `stack:*`; retire `LEGACY_SCENE_UNIT_FORMAT_VERSION = 25` (after DB check); verify zero remaining `prototypes/` test imports, remove `prototypes/appearance-ux/shared/**` exclusion from `classify.mjs`, and delete `prototypes/p3-vellum/.claude/`. | P2, P4 + owner confirmation (v25 DB check) | Legacy stack + compatibility shim + prototype coupling |
| **P8** | Update `AGENTS.md`, `apps/api/AGENTS.md`, `apps/editor/tests/README.md`, `tools/harness/README.md` (or remove if collapsed), and delete `docs/plans/lean-engineering/` + its `docs/plans/README.md` entry. | P4, P5, P6, P7 | Closes programme cleanly |
