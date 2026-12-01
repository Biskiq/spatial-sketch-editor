# Implementation roadmap: three PRs

**Owner-accepted, 30 November 2026.** One coding executor owns all three PRs and settles ordinary implementation details on their own. Independent frontier review covers PR2 and PR3. The eleven slices are kept as internal checkpoints. S10 stays conditional and outside implementation scope. The [identity, admission and verifier rules](engine.md#identities) bind every PR. No further planning round is needed. A design conflict found during implementation is resolved inside the owning PR's review, against these rules.

| PR | Scope | Checkpoints | Review | Goes live |
| --- | --- | --- | --- | --- |
| **PR1. Verification performance** | Cut legacy CI cost and collection overhead without weakening a guarantee; retain evidence; land demonstrated suite changes; local admission foundation | S0, S1, S8, S9a | Executor's adversarial checks | On merge. Every change preserves the current guarantees. |
| **PR2. Incremental verification engine** | Identities, receipt store and admission; exact-tree fast reuse; obligation manifest and planner in shadow; `verify` CLI on local admission | S2, S4, S9b | **Independent frontier review** | On merge: S2 reuse and the CLI. The planner and discovery reuse stay shadow-only until S3/S5/S6 activation. |
| **PR3. CI transition and production certification** | Readiness trigger, postsubmit and daily audit, red-main routing, selected integration gate, promotion binding, verifier anchor, legacy removal | S3, S5, S6, S7 | **Independent frontier review** | Implementation merges dormant. Postsubmit and audit go live on merge. Everything else activates at approval point C. |

**Corrected dependencies.**

| Checkpoint | Needs | Why |
| --- | --- | --- |
| S0 suite changes | — | Uses the existing canary runner |
| S1 evidence and membership | — | — |
| S8 critical path and legacy cost | S1 | Duration history for balanced shards; membership equality proves each change preserved the suite |
| S9a admission foundation | — | Wraps Vitest directly |
| S2 exact-tree reuse | S1 | Receipts are built from S1's manifests |
| S4 manifest and planner | S1 | Canonical discovery is the expected inventory |
| S9b `verify run` | S4, S9a | The CLI plans, then acquires tokens |
| S3 readiness trigger | S2, S4 | A preflight is only worth running if the group can consume its receipts |
| S5 postsubmit, audit, red main | S2, S4 | Complete obligation accounting needs the manifest and the receipt store |
| S6 selected integration gate | S2, S4, S5 | The postsubmit safety net must be live before any selection gates |
| S7 promotion binding | S5 | It gates on postsubmit's status |
| S10 backend entry | — | Conditional; out of scope |

The earlier draft listed S3 as needing only S1 and S6 as needing S3. A preflight without consumable receipts only moves cost. S6 consumes receipts whether they come from a preflight or from a push run.

## Acceptance evidence

Fixed shadow periods are replaced by bounded evidence proportional to risk. Every check below is constructed deliberately; none waits for traffic.

**Shadow costs nothing extra.** Shadow evidence is computed from executions the legacy path already pays for. The planner compares its selection with the Full results that already run, and reuse lookup compares with the Full fast job that already runs. Only adversarial fixtures may launch extra executors.

| Risk tier | Applies to | Evidence required before going live |
| --- | --- | --- |
| **T0: guarantee-preserving** | S0 demonstrated rows; S1; S8; S9a | Run the Full profile on the PR and compare its S1 manifest with main's. Case IDs, multiplicity and outcomes must be identical, except deliberate S0 removals listed in the PR. Each change also has a named negative control (below). |
| **T1: equivalence by identity** | S2 | Adversarial admission corpus: every invariant in [engine.md](engine.md#receipt-admission-invariants) has a receipt that must be refused. Positive controls: identical tree hits; docs-only difference hits on projected obligations and misses on docs/tooling obligations. Every merge group while PR2 is open compares reuse with the fresh fast job and must match exactly. |
| **T2: selection that skips work** | S4, then S6 per domain | 1. All 46 catalog canaries through `verify plan`: each named test must be selected when its source changes. 2. For each consequential class, a mutant placed under the sound envelope but outside the import closure must be selected. 3. Replay of the 24 historical red attempts and 18 groups: every logged failing file must be selected. 4. Broad-fallback controls must select Full: lockfile, config, harness, unresolved dynamic import, delete, rename, empty delta. 5. Independent review. |
| **T3: live activation** | S3, S6, S7, verifier anchor | One switch per item, defaulting to current behaviour. Activate after T2 passes and the owner approves at point C. Watch the first ten integrations through postsubmit and the daily audit. Any consequential discrepancy returns the domain to Full automatically. |

## PR1. Verification performance

Goal: cut what the legacy pipeline spends while it still runs, without dropping or weakening any check, and lay the evidence foundation the later PRs need.

In the measured window:

| Cost | Runner-s | Share of 74,717 |
| --- | ---: | ---: |
| Checkout and history materialization | 10,290 | 14% |
| `npm ci` | 5,264 | 7% |
| Node setup and cache steps | 3,788 | 5% |
| Service initialization | 1,063 | 1.4% |
| SvelteKit sync | 687 | 0.9% |

In the reference fast lane, aggregate collection was 359.6 worker-seconds against 250.9 s of test bodies. These bound PR1's savings; they are not a forecast.

### S0. Demonstrated suite changes and the authoring contract

- **Changes.** Land the *demonstrated* and *by inspection* rows in [suite.md](suite.md#first-deletion-and-consolidation-changes):
  - facade consolidation;
  - Height Sheet detent strengthening;
  - native-form fold;
  - P23B.11 duplicate builds;
  - P23B.8 self-comparison.

  Write the [authoring contract](suite.md#population-budget-and-authoring-contract) into the [verification contract](../../apps/editor/tests/README.md). Each PR names the plausible fault, the cheapest catching layer, and the witness extended or replaced. The runner's PR summary reports changed cases, new collectors and environment groups, per-file collect/body seconds, and duplicate AST bodies. Reports never block. Blocking is limited to S1's membership rules.
- **Not in scope.** The 50% ambition was exploratory, so no further reductions. *Conditional* rows land later in ordinary PRs that follow the contract, each with its successor. The hotspot-count retirement is excluded unless the owner opts in at point A.
- **Negative controls.**
  - The synchronous-notification mutant fails the retained facade witness.
  - Reversed tick rank fails the strengthened detent case.
  - Catalog canaries 11 and 12 kill the folded corpus.
  - P23B.11 keeps all 38 cases.

### S1. Evidence, membership and zero skips

- **Changes.**
  - `tools/harness/run-suite.mjs` keeps the Vitest JSON. It records case IDs, per-file collect/environment/body seconds and skip/todo counts.
  - The API lane emits TAP totals and fails on any skip. `apps/api/tests/test-auth.test.mjs` still has a DB-unreachable skip path.
  - Canonical discovery writes the expected file/case manifest independent of sharding. A checker enforces exact union and multiplicity.
  - Each job uploads its manifest and records its runner OS/arch.
- **Negative controls.** Drop a shard, skip a DB test, duplicate a file across shards, empty a lane. Each fails the gate.

### S8. Critical path and legacy CI cost

Each item preserves membership and outcomes, as shown by S1's manifests.

| Lever | Change | Guarantee kept by | Negative control |
| --- | --- | --- | --- |
| **Matrix execution** | Group homogeneous short jobs through the existing `group` field in `suites.mjs`. The Full `npm run check`, `npm run check:api` and `package checks` jobs each pay about 33 s of setup for 6–28 s of work; they become one job. Fold the `linux-x64` golden job into the fast lane once S1 records Linux x64 on that lane's receipt. The corpus, `check:geometry-core` and the geometry arch test already run there. | The gate still requires every suite's own result | Removing one grouped suite's result fails the gate |
| **Duration-balanced sharding** | Replace Vitest's default `--shard` split with longest-first placement over S1's per-file history. Cold files get their cohort median. Compare 1/2/4 standard shards. | Membership is the canonical discovery set, partitioned exactly | A file in two shards, or none, fails |
| **Shallow checkout** | Depth 1 for every suite job. Fetch only `origin/main` at depth 1 where the history reader `shipped-model-pins` runs. Prepare keeps the depth-2 checkout and deepens only when the ancestry check fails, for groups too. | The history reader still resolves main's ledger; the classifier keeps its ancestry check | A base not reachable at depth 2 deepens rather than failing open |
| **Minimal installations** | `npm ci --prefer-offline --no-audit --no-fund` with the existing npm download cache. The DB job uses a workspace install (`-w @biskiq/api`); locally that is 156 vs 512 packages. Prepare and gate stay install-free. No `node_modules` archive cache: restoring native modules can cost more than the 5–9 s install. | The real Postgres suite passes 177/177 with zero skips under the narrowed install | Removing a needed workspace dependency fails the DB job, not silently passes |
| **Caching** | Keep only caches whose measured restore beats recompute in S1 timing: npm downloads now. Exact result reuse belongs to PR2's receipts, not to tool caches. | No cache supplies a verdict | — |
| **Collection overhead** | Pure tests import narrow modules, not barrels. S0's collector consolidation. Shared setup only where mocks, environment and teardown match. | Same case IDs and outcomes | — |
| **Safe isolation cohorts** | A Vitest project with `isolate: false` for audited pure Node cohorts (Layout core, editor-layout pure, Camera navigation, arch shared facts). Admission rule: node environment; no global mocks, timers or cwd change; passes shared in two shuffled orders. Each run uses a logged shuffle seed. A shared-mode failure reruns isolated to classify, and order dependence evicts the file. Mounted routes stay isolated. The fresh Full fallback and the daily audit always run fully isolated. | Isolated audit is the independent check | A planted order-dependent test fails in shuffled shared mode |
| **DB critical path** | Three clean shards (auth/session/origin, project lifecycle, everything else) with exact inventory, a migrated template cloned per shard, restart/race tests in one shard, and an empty DB for migration from scratch. | Exact inventory; no test removed for time | Shard membership must equal the discovered set |
| **Fail-fast in groups** | A merge group cancels siblings on the first hard failure. Pull requests still run to completion and report the first failure. | A failed group cannot merge anyway | — |
| **Dormant machinery** | Delete the `focused` job, `tools/harness/focused.mjs` and the `focused` profile; the classifier never emits it. | Unreachable today | — |

Larger runners are out of scope. Standard hosted runners are free for this public repository. Revisit only by owner opt-in.

### S9a. Local admission foundation

A per-user token service, as in [engine.md](engine.md#worktrees-and-local-admission), with a thin Vitest wrapper that passes granted slots as `--maxWorkers`. It replaces today's "one Vitest group at a time" practice with enforced admission.

- **Negative control.** More concurrent requests than the memory reserve allows must queue, not overcommit.

**PR1 is done when:**

- every T0 comparison and negative control above passes;
- the reference Full has the same case-ID manifest as main, minus S0's listed removals;
- PR1 reports measured per-lane runner time before and after.

## PR2. Incremental verification engine

Goal: build the control plane's identity and evidence core and prove it adversarially. Only identical-tree fast reuse goes live; everything that skips work stays in shadow.

### S2. Identities, receipt store, admission and exact-tree fast reuse

- **Changes.**
  - The obligation, computation and certification records in [engine.md](engine.md#identities).
  - The receipt store on GitHub Actions artifacts, read through the REST API with the job token.
  - The admitting verifier, which enforces every [admission invariant](engine.md#receipt-admission-invariants).
  - The documentation projection, with its soundness check.
  - Merge groups reuse the PR's complete fast result when the computation identity matches. On any refusal, miss or error, they run the fast job as today.
  - **Discovery evidence.** Discovery is an independently reusable computation. Its identity binds the lane, tree or projection, toolchain, platform, configuration and registration-affecting environment, verifier and collection semantics. A certification boundary attempts admission before scheduling fresh collection; a miss or identity doubt causes exactly one fresh collection. The canonical file/case inventory and exact multiset stay independent: an execution report never establishes its own expected population. This contract is implemented with S2 but consumed only when S3, S5 or S6 activates.
- **Evidence.** T1. Plus the projection's adversarial check: on the candidate, run each projected obligation with every docs-classified file deleted; the outcome must be identical. Discovery refusal controls cover a changed toolchain/platform/config/registration environment and a non-matching inventory.

### S4. Obligation manifest and planner in shadow

- **Changes.**
  - The versioned manifest maps every current suite file and lane to an obligation with owner, harm class, sound envelope, producer and inventory rule. An unowned test file fails the manifest check.
  - `verify plan|explain` and the selection rules.
  - Explicit edges or envelopes for the seven canaries outside the static closure.
  - Every PR and group logs its plan beside the real result.
  - Complete obligation accounting: every obligation is required, satisfied by an admitted receipt, or declared not applicable for a stated trigger reason.
- **Evidence.** T2 items 1–4.

### S9b. `verify` CLI on local admission

`verify run` plans, acquires tokens and runs. It reports its selected population and never writes trusted receipts. Local results are developer feedback only.

**PR2 is done when:**

- T1 passes;
- T2 items 1–4 pass with zero unexplained selection misses;
- the independent reviewer signs off on identity separation, admission and the projection;
- every merge group while PR2 was open shows reuse equal to the fresh fast job;
- discovery identity and exact-multiset refusal controls pass; discovery reuse remains shadow until PR3.

## PR3. CI transition and production certification

Goal: make the control plane the single authoritative verification system, keep one fresh Full fallback, and remove the legacy topology. Implementation merges with every gate-changing switch at its current default.

### S5. Postsubmit, daily audit and red-main routing

- **Changes.**
  - The merge-gate workflow gains `push: main` and `schedule` triggers rather than new workflows.
  - Postsubmit certifies every obligation for the merge commit by complete accounting. The group's receipts apply directly, because the queue fast-forwards main to the tested group commit.
  - The daily audit is the fresh, fully isolated Full fallback, run as `verify audit`. It also runs on toolchain, lockfile or verifier changes.
  - Postsubmit and the daily audit attempt admitted discovery for their expected lanes before scheduling collection; a miss collects once. The audit still executes every obligation fresh and isolated, and never trusts a receipt. An execution report never defines expected membership.
  - Red-main routing: issue, domain red flag consumed by the planner, bisect, automatic revert PR for consequential failures, and key-family quarantine on contradiction.
- **Goes live on merge.** It adds verification and weakens nothing.
- **Evidence.** A scratch-branch drill that injects a failing obligation must produce the issue, domain pause, bisect and revert PR. A deliberately undeclared input must surface in postsubmit or the audit.

### S3. Readiness trigger

- **Changes.**
  - Pushes run classify, static, arch, and tooling when touched. Once active, ordinary diagnostic pushes do not run canonical case discovery.
  - An explicit per-SHA request (`verify` label, `ready_for_review`, `workflow_dispatch`) runs the plan as a preflight that produces receipts. It first attempts admitted discovery for the planned lanes and collects once on a miss; the identity is recorded with the plan.
  - The workflow clears the label on `synchronize`.
- **Dormant default.** The current Lean set runs on every push.
- **Activation.** C5; readiness counts are then measured live.

### S6. Selected integration gate

- **Changes.**
  - Merge groups certify a plan: attempt admitted discovery before scheduling collection, consume admitted receipts, join in-flight work, run misses, and fall back to Full on any planner, store or trust error.
  - The expected file/case membership is the independently admitted canonical inventory, exactly once each. An execution manifest cannot establish it; a discovery miss schedules one collection.
  - Domains are enabled one at a time by the manifest.
  - The single required status stays `merge gate`, so no ruleset change is needed for this.
- **Dormant default.** Every domain runs Full.
- **Activation.** C1, per domain, after T2 item 5 and T3.

### S7. Promotion binding and verifier anchor

- **Changes.**
  - Add the postsubmit check as a Vercel [Deployment Check](https://vercel.com/docs/deployment-checks).
  - Set Render to `autoDeployTrigger: checksPass` in [`render.yaml`](../../render.yaml).
  - Add the ruleset-required verifier anchor workflow described in [engine.md](engine.md#verifier-changes).
  - Document Vercel's force-promote override as owner-only.
- **Dormant default.** Nothing is configured.
- **Activation.** C2 and C3.
- **Negative controls.** A red postsubmit on a scratch project must leave the previous production deployment assigned. A ruleset-protected merge must be exercised against Vercel's documented race with rulesets.

### Legacy removal

PR3 deletes what the control plane makes obsolete, once the corresponding switch is active and accepted. Retained: one workflow, one planner, one gate, one fresh Full fallback.

| Remove or consolidate | Replaced by |
| --- | --- |
| Profile classifier in `tools/harness/plan.mjs` (`fileProfile`, `CRITICAL`, `HEAVY_PATHS`, `API_PATHS`, Lean/Minimal reducer) | Obligation manifest and planner. Documentation-only becomes the docs obligation plus the projection. |
| Hard-coded `LEAN` matrix in `tools/harness/matrix.mjs`, and the Lean/Full split of job topologies | One plan-driven matrix over S8's grouped jobs |
| Lean-only `heavy`, `checks` and `build` jobs; standalone `api` job | Plan-driven matrix entries on the same runners |
| `EXPECTED` profile table in `tools/harness/gate.mjs` | The gate validates a certification against its plan |
| Full *profile* as a separate code path | `verify audit` is the fresh Full fallback: same runners, every obligation, fresh, fully isolated |
| PR2's shadow comparison code | A small conformance fixture set kept with the verifier |

Unchanged: `vitest.config.ts` lanes, the canary runner (on demand), manual live Stage acceptance and benchmarks.

**PR3 is done when:**

- the drill and T2/T3 evidence pass;
- the reviewer signs off on the verifier-change path, complete accounting and the activation switches;
- after activation, the legacy machinery above is deleted and `verify audit` reproduces a full fresh certification.

## Owner approval points

Implementation is separate from activation. Ordinary implementation needs no approval. Only the items below do.

| Point | When | Items, each approved explicitly |
| --- | --- | --- |
| **A** | PR1 merge | A1: first-party GitHub artifact actions for manifests and receipts. No new npm or runtime dependency. A2 (optional): hotspot-count retirement, which removes a guard. |
| **B** | PR2 merge, after independent review | B1: live identical-tree fast reuse in merge groups. Same assertions, same tree; the refusal corpus is the evidence. |
| **C** | After PR3 merges and its evidence passes; one activation session | C1: remove the unconditional Full requirement per domain (**consequential gate weakening**). C2: Vercel Deployment Checks and Render `checksPass` (**live hosting**). C3: ruleset-required verifier anchor workflow (**live repository rule**). C4: automatic revert PR or notification for consequential red main, and the fix-forward window for recoverable failures. C5: switch push feedback to the readiness trigger. |

New npm dependencies need their own approval and are not expected in any PR. S10's backend dependencies are outside scope.

## Advisor refinements (30 November 2026)

These refine the existing S2/S3/S5/S6 requirements; they add no slice and no research PR.

**Accepted.** Discovery is an independently reusable computation whose identity binds every collection input: lane, tree/projection, toolchain, platform, configuration, registration-affecting environment, verifier and collection semantics. At a certification boundary, admit existing discovery evidence before scheduling fresh collection. Canonical inventory and exact multiset membership stay independent; execution reports cannot define their own expected population. Once S3 activates, ordinary diagnostic pushes do not pay for canonical case discovery.

**Conditional.** Parallelizing discovery over deterministic file partitions is allowed only after cold-miss measurements justify it and partition equivalence is established first: the union must reproduce the canonical files and case multiset exactly, with no duplicate or missing case.

**Not adopted.** OIDC attestations, blanket receipt TTLs, a new execution backend and a replacement identity architecture. The accepted trust model and obligation/computation/certification separation remain unchanged.
