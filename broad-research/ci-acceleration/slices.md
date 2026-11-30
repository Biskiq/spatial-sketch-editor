# Implementation slices

These are for one executor, in dependency order. Every slice keeps the existing Full profile runnable and selectable by one switch until [slice 6](#6-enforce-the-selected-integration-gate) proves the replacement on every mandatory result. Each slice is its own PR under the current gate. Stop and ask the owner only where the **Decision** column says so: gate weakening, a new dependency, live repository or hosting configuration, or a change in when authors get feedback.

Shadow acceptance is defined by coverage, not by a count quota. A shadow period lasts at least two weeks of real traffic. It must include every change class:

- documentation-only and style-only;
- editor-only, package and API;
- lockfile/configuration and workflow/harness;
- delete or rename, and an empty selection;
- a stacked PR whose base moved, and a rebase.

It must also include all 46 catalog canaries, and replay the 24 historical red attempts from the [measurements](measurements.md). Any unexplained discrepancy restarts the period.

| # | Slice | Needs | Decision | Removes the existing path? |
| --- | --- | --- | --- | --- |
| 0 | Land demonstrated suite changes | — | Only for the conditional rows | No |
| 1 | Retain evidence and enforce membership | — | None: strengthens the gate | No |
| 2 | Reuse the complete fast result on an identical tree | 1 | Enable after shadow | No; Full stays the fallback |
| 3 | Separate push diagnostics from readiness | 1 | Yes: feedback timing | No; one switch restores Lean-on-push |
| 4 | Obligation manifest and planner in shadow | 1 | None | No |
| 5 | Postsubmit, daily audit and red-main routing | 1, 2, 4 | Revert policy | No |
| 6 | Enforce the selected integration gate | 2–5 | **Yes: removes unconditional Full** | Only per domain, after shadow |
| 7 | Bind production promotion | 5 | Yes: Vercel and Render settings | No |
| 8 | Shorten the remaining critical path | 1 | Larger-runner spend only | No |
| 9 | Local admission service | 4 | None | No |
| 10 | Backend entry review | 1, 6, 8 data | Yes: new dependency | No |

Slices 0, 1, 8 and 9 can proceed in parallel. They touch different files.

## 0. Land demonstrated suite changes

- **Changes.** The rows marked *demonstrated* in [suite.md](suite.md#first-deletion-and-consolidation-changes):
  - consolidate the ten Stage facade collectors (46→37 cases);
  - strengthen the Height Sheet detent tie, with no new case;
  - fold native-form evaluations (125→77 registrations, 144→96 extrusions);
  - remove the two duplicate P23B.11 table builds (38 cases kept, 7.02→5.83 s locally).

  Then land the *conditional* rows, each in the same PR as its successor witness: Slice false-input, texture-URI consumer rows, P23B.8 self-comparison.
- **Done when.** Each PR states removed cases, avoided evaluations and avoided setup separately. Before and after the change, it runs its named mutant and every catalog canary whose named tests it touches. Example: canaries 11 and 12 for the corpus fold kill 99→51 and 48→48 failing tests.
- **Falsifier.**
  - The synchronous-notification mutant must fail the retained facade witness.
  - Reversing tick rank must fail the strengthened detent case.
  - Canaries 11 and 12 must kill the folded corpus.
- **Rollback.** Revert the PR.
- **Decision.** None for duplicates. The hotspot-count retirement removes a structural guard, so it needs owner ratification as gate weakening. The connected-curves spike, finish-lease sweep and native golden job retire only when their named successors land.

## 1. Retain evidence and enforce membership

- **Changes.**
  - `tools/harness/run-suite.mjs` keeps the Vitest JSON. It records case IDs, per-file collect/environment/body time and skip/todo counts.
  - The API lane emits TAP totals and fails on any skip. `apps/api/tests/test-auth.test.mjs` still has a DB-unreachable skip path, and today's wrapper checks only nonzero totals.
  - A new canonical discovery step writes the expected file/case manifest, independent of sharding.
  - A checker validates shard union and multiplicity.
  - Each job uploads its manifest as an artifact.
- **Done when.** Every Lean and Full run publishes manifests. The checker passes over a full shadow period. Zero-skip is enforced on the DB lane.
- **Falsifier.** Drop a shard, skip a DB test, duplicate a file across shards, or empty a lane. Each must fail the gate.
- **Rollback.** Revert the step. Job names and the required status are unchanged.
- **Decision.** None. This strengthens the gate.

## 2. Reuse the complete fast result on an identical tree

- **Changes.** The group looks up PR fast-shard receipts under the trust rule in [engine.md](engine.md#trust-and-failure-semantics). The producing run's workflow and harness bytes, tree, toolchain and image must all match, and the union must equal the group's expected manifest. Ship read-only first: look up, then compare with the fresh Full fast job on every group.
- **Done when.** Every candidate hit equals the fresh result in outcome and membership, net of retrieval time, over a full shadow period. Then enable behind one switch.
- **Falsifier.**
  - A receipt from a run whose workflow file differs must be refused.
  - A receipt with one missing case must be refused.
  - A receipt from a different tree must be refused.
- **Rollback.** Flip the switch; the Full fast job runs as today.
- **Decision.** The owner approves enabling it. Assertions are unchanged.

## 3. Separate push diagnostics from readiness

- **Changes.** Pushes run classify, static, arch, and tooling when touched. An explicit per-SHA request runs the current Lean set: a `verify` label, the `ready_for_review` event or `workflow_dispatch`. The workflow clears the label on `synchronize`. Shadow first: keep Lean on every push and log when readiness would have fired.
- **Done when.** Shadow records readiness requests per landing, preflights abandoned by a later push, and failures that only the preflight would have caught. The model's one-preflight assumption is replaced by the measured count. Switch, then compare first-failure time with the shadow log.
- **Falsifier.** A push after readiness must not start a second preflight. Enqueue without readiness must still run every required obligation.
- **Rollback.** One switch restores Lean on every push.
- **Decision.** Yes. Behavioural CI feedback moves from every push to an explicit request.

## 4. Obligation manifest and planner in shadow

- **Changes.**
  - A versioned manifest maps each obligation to its owner, harm class, sound envelope and producer.
  - `verify plan|explain` implements [selection](proposal.md#integration-policy) and [the facts it owns](engine.md#selection-facts-the-planner-owns).
  - Every PR and group logs its plan beside the real Full result.
  - Add explicit edges or envelopes for the seven canaries whose named tests are outside the static closure.
- **Done when.** Over a full shadow period:
  - every consequential failure appears inside the selection;
  - every catalog canary's named test is selected when its source changes;
  - broad-fallback controls (lockfile, config, harness, unresolved dynamic import) select Full;
  - there are zero unexplained misses.

  Domains graduate one at a time.
- **Falsifier.** Run each catalog canary's source change through `verify plan`. A canary whose named test is not selected fails the slice.
- **Rollback.** Shadow only; nothing gates on it.
- **Decision.** None.

## 5. Postsubmit, daily audit and red-main routing

- **Changes.**
  - A workflow on push to main runs the cached Full over sound envelopes. It reuses receipts and runs the complement.
  - Each active UTC day, and on toolchain, lockfile or verifier changes, the existing Full profile runs uncached on the latest main and records the range and tip.
  - Routing on failure:
    - open an issue naming the merge or bisected culprit;
    - set the domain's red flag, which the planner consumes;
    - open an automatic revert PR for consequential failures;
    - quarantine the key family when cached and uncached results contradict.
- **Done when.** A full shadow period with zero unexplained failures. Also a drill on a scratch branch: inject a failing obligation, then watch the issue open, the domain pause, the bisect find the culprit and the revert PR open.
- **Falsifier.** A deliberately undeclared input must produce a postsubmit or daily failure, never a silent pass.
- **Rollback.** Disable the workflows; integration still runs Full.
- **Decision.** The owner chooses automatic revert or notification for consequential failures, and the fix-forward window for recoverable ones.

## 6. Enforce the selected integration gate

- **Changes.** `tools/harness/plan.mjs` and `gate.mjs` accept a group *plan* in place of the unconditional Full profile. The group consumes receipts, joins in-flight work, runs misses, and cancels siblings on the first hard failure. Enable it one domain at a time. Any planner, store or trust error runs Full.
- **Done when.** For each enabled domain, a full shadow period running both modes shows the same failures. Every mandatory result has a producing obligation. Replay of the historical reds keeps every consequential failure.
- **Falsifier.** For each consequential class, a canary in an unselected-looking file under that class's sound envelope must be caught at the group.
- **Rollback.** One switch returns the group to Full.
- **Decision.** **Yes.** This removes the unconditional Full requirement, which is gate weakening under the repository rules.

## 7. Bind production promotion

- **Changes.**
  - Add the postsubmit check as a Vercel [Deployment Check](https://vercel.com/docs/deployment-checks), reported on the merge commit.
  - Set Render to `autoDeployTrigger: checksPass` in [`render.yaml`](../../render.yaml) ([changelog](https://render.com/changelog/skip-auto-deploying-if-ci-checks-fail)).
  - Document Vercel's force-promote override as an owner-only emergency action.
- **Done when.** Over a full shadow period every production promotion follows a green postsubmit. Measured merge-to-production stays within the modeled 118.5 / 173 s.
- **Falsifier.** A red postsubmit on a scratch project must leave the previous production deployment assigned. Vercel warns that Deployment Checks can race with GitHub rulesets. Exercise a ruleset-protected merge before relying on it.
- **Rollback.** Remove the check in both hosts.
- **Decision.** Yes. These are live hosting settings.

## 8. Shorten the remaining critical path

- **Changes.**
  - **DB lane.** Split into three clean shards (auth/session/origin, project lifecycle, all other files) with exact inventory and a migrated template cloned per shard. Keep restart/race tests in one shard and an empty DB for migration-from-scratch.
  - **Fast lane.** Duration-balanced longest-first placement from slice 1's per-file history.
  - **Runner comparison.** Compare 1/2/4 standard shards against one larger runner on the preflight and miss paths. Measure boot, checkout, install, tests, peak RSS, makespan and price.
- **Done when.** Each change shows a measured p95 reduction with unchanged membership and outcomes.
- **Falsifier.** Shard membership must equal the canonical discovery set exactly. Removing concurrency or CPU-heavy credential tests to hit a time target is refused.
- **Rollback.** Revert the partition; the single DB job returns.
- **Decision.** Only larger-runner spend.

## 9. Local admission service

- **Changes.** The per-user token service in [engine.md](engine.md#worktrees-and-local-admission). `verify run` acquires tokens and passes the granted slots to Vitest.
- **Done when.** Concurrent agent runs in separate worktrees stop producing the boundary timeouts that today's sequential practice avoids. The admission log shows no starvation.
- **Falsifier.** Launch more concurrent requests than the memory reserve allows. Admission must queue them, not overcommit.
- **Rollback.** Bypass the service; Vitest runs directly as today.
- **Decision.** None.

## 10. Backend entry review

- **Changes.** None until a criterion in [engine.md](engine.md#entry-criteria) is met by slice 1, 6 and 8 data. Then pilot the chosen backend on its first scope in shadow. Bazel/REAPI/Buildbarn starts with the pure packages. Open-source Nx serves developer orchestration only.
- **Done when.** The pilot reproduces the hosted receipts exactly for its scope and beats the criterion that triggered it.
- **Falsifier.** For Bazel, an undeclared read must fail the sandboxed action. For Nx, a result produced by Nx must never be admitted as a receipt.
- **Rollback.** Remove the backend adapter; the hosted adapter remains.
- **Decision.** Yes. New dependency and licence, plus any hosting or procurement for Buildbarn.
