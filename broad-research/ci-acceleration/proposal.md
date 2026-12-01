# Verification plan: certify each change once, on the tree that lands

**Owner-accepted plan, 30 November 2026.** The research is closed. One coding executor implements it as [three PRs](slices.md). Independent frontier review covers PR2 and PR3. This PR stays proposal-only: no workflow, ruleset, hosting setting or test changes here. The [initial proposal](initial-proposal.md) and [100-run measurements](measurements.md) remain the evidence base. This plan supersedes their trigger choice, their shadow quotas and the fractional capacity model.

## Decision

1. **One explicit integration policy.** Every push gets cheap diagnostics. An explicit readiness request runs one preflight for that head and base. Enqueueing replans on the merge-group tree, reuses exact receipts and runs only what is missing. After merge, a cached Full runs over sound envelopes, and once per active day an uncached Full runs. A red main has an owner, a domain pause and a revert path. Details: [policy](#integration-policy).
2. **Consequential guarantees stay blocking.** Mathematical kernels, DB/codec/identity/atomicity and visitor isolation are selected by their sound workspace envelope, never by an import guess. The DB suite runs fresh on every distinct candidate tree. Only recoverable UI behaviour relies on refined selection plus prompt postsubmit.
3. **Bind production to the evidence it shipped with.** Vercel Production currently goes live a median **104 s after merge** (max 131 s) on all 18 sampled merges, with no check gating. Consequential proof therefore has to be blocking. The plan also proposes holding promotion until the postsubmit cached Full passes. That adds a modeled **+14.5 s median** to merge-to-production.
4. **Execution engine: the Biskiq-owned control plane, accepted by the owner and not reopened.** The [engine decision](engine.md#adoption-decision) compares Nx and Bazel/REAPI/Buildbarn and uses local probes of both. GitHub-hosted runners driven by a small, backend-neutral Biskiq obligation and receipt layer deliver the modeled gains on this workload. Nx Cloud is not adopted, because it would place the merge-evidence trust root and file-level fingerprinting in a closed vendor service. Open-source Nx is not adopted now. Bazel/REAPI/Buildbarn is the conditional backend for hermetic certification actions, with measured entry criteria. Either engine would sit below the one obligation manifest. Neither ever decides affectedness for the same obligation as the other.
5. **Suite changes land on demonstrated evidence.** The 50% deletion ambition was exploratory. PR1 lands the demonstrated changes and enforces the authoring contract, with no arbitrary reductions: [suite decisions](suite.md).
6. **Spend less on legacy CI during the migration.** PR1 brings forward every improvement that preserves today's guarantees, before any gate changes: matrix grouping, duration-balanced sharding, shallow checkout, minimal installs, collection overhead and audited isolation cohorts.

## Rollout

| PR | Checkpoints | Goes live | Owner approval |
| --- | --- | --- | --- |
| **PR1. Verification performance** | S0 suite changes and authoring contract; S1 evidence, membership, zero skips; S8 critical path and legacy CI cost; S9a local admission foundation | On merge; guarantee-preserving | **A:** first-party artifact actions; optional hotspot-guard retirement |
| **PR2. Incremental verification engine** | S2 identities, receipts, admission and exact-tree fast reuse; S4 obligation manifest and planner in shadow; S9b `verify` CLI | On merge: reuse and CLI. Planner stays shadow. | **B:** live identical-tree reuse, after independent review |
| **PR3. CI transition and production certification** | S5 postsubmit, audit and red-main routing; S3 readiness trigger; S6 selected integration gate; S7 promotion binding and verifier anchor; legacy removal | Postsubmit and audit on merge; the rest at point C | **C**, one activation session: per-domain removal of unconditional Full; Vercel/Render binding; ruleset anchor; revert policy; readiness switch |

Fixed shadow periods are replaced by [risk-tiered acceptance evidence](slices.md#acceptance-evidence): deliberately constructed adversarial fixtures, canaries, historical replays and per-item switches. S10, the backend entry, stays conditional and out of scope. By completion one authoritative verification system and one fresh Full fallback remain; the [legacy machinery](slices.md#legacy-removal) is deleted.

The 30 November [advisor refinements](slices.md#advisor-refinements-30-november-2026) refine S2 activation and the S3/S5/S6 discovery requirements: identity-bound reusable discovery, no diagnostic case collection after S3 activation, admission before fresh collection, independent exact membership, and partition parallelism only after measurement and equivalence. They add no slice or research PR and do not reopen the trust model.

## What the replay predicts

A discrete hit/miss replay of the same 18 integrations is in [frontier.md](frontier.md#discrete-replay-of-the-18-integrations). Every obligation is either reused whole or rerun whole. The replay uses measured hosted setup per lane, measured per-pair queue handoff and Vercel timings, per-file work weights and the existing suite. **15/18** groups find every required result already proven on the identical candidate, or need none. One misses only the fresh DB suite. One broad change misses everything. A third misses one history-reading file. Each row is a different layer; they do not add up.

| Layer (seconds, median / p95) | Observed | Final policy, hosted runners | Warm-pool sensitivity |
| --- | ---: | ---: | ---: |
| Push diagnostics: static and arch verdict | — (Lean PR 248 / 289 for all checks) | 115 / 159 (measured jobs) | — |
| Readiness preflight | — | 192 / 220 | — |
| Integration service (merge group) | 362.5 / 480 | **38 / 151** | 6 / 76 |
| Enqueue → merge (ready-to-land) | 391 / 511 | **70 / 182** | 37.5 / 107 |
| Paired preflight + integration CI | 612 / 754 | 247 / 371 | — |
| Merge → production, promotion bound to postsubmit | 104 / 131 (unbound) | 118.5 / 173 | — |
| Enqueue → production | 499 / 623 | 182 / 300 | — |

| Whole window (100 runs, 35.4 h) | Runner-s | Test-step s | vs observed |
| --- | ---: | ---: | --- |
| Observed | 74,717 | 40,563 | — |
| Final policy, one preflight per landing | **27,778** | **11,724** | 2.69× runner efficiency, 71% less testing |
| Any miss reruns the group's whole plan | 29,242 | — | 2.56× |
| One extra typical preflight per landing | 39,217 | 18,213 | 1.91×, 55% less testing |
| One always-on warm runner for the window | +127,260 | — | 1.7× the entire observed spend, per runner |

Cheap push diagnostics (11,263 runner-s, measured), preflights (9,760) and three uncached audits (2,736) dominate the remaining cost. Integration contributes 1,828 and postsubmit 2,191. **Warm capacity is not worth buying at 0.51 merges per hour.** It would save about 32 s of median integration at a standing cost larger than everything Biskiq spends now. The earlier 12.4× planning case charged warm 12 s diagnostics and omitted standing capacity; the discrete hosted replay replaces it. The measured workload still does not support a system-wide 50× claim.

## Integration policy

| Event | What runs | Blocks? | Evidence produced or consumed |
| --- | --- | --- | --- |
| **Push** (every revision) | Classifier, static checks, full arch lane, tooling when `tools/` changed. On the PR's synthetic merge. | Diagnostic only. | Produces receipts keyed by candidate tree, toolchain and verifier digest. |
| **Ready** (explicit, once per head SHA) | The integration plan for *head ⊕ current main*: selected behaviour, plus consequential obligations by sound envelope. | Diagnostic; it fails early so the queue doesn't. | Produces receipts the group can consume. Later pushes don't re-trigger it. A new request or enqueue does. |
| **Enqueue** (GitHub merge group, existing settings) | Replan on the group tree. Validate receipts. Join identical in-flight work. Run misses on hosted runners. Cancel siblings on the first hard failure. | **Yes.** The single required `merge gate` status. | Consumes receipts only from trusted producers on the *identical* candidate tree. Differences classified docs-only invalidate only docs/tooling obligations. DB never crosses trees. |
| **Merge** (main) | Postsubmit: a certification accounting for every obligation in the manifest. It reuses admitted receipts for the expected computations, runs the unselected complement over sound workspace envelopes, and declares the rest not applicable by manifest reason. | Holds production promotion after [activation C2](slices.md#s7-promotion-binding-and-verifier-anchor). | Catches refined-selection misses within minutes (modeled 89 / 173 s). |
| **Daily** (latest main on each active UTC day; any toolchain, lockfile or verifier change) | The fresh Full fallback, fully isolated, ignoring every receipt. | No; routes failures. | Catches cache-key, undeclared-input and nondeterminism errors. Records the covered range and tip. |

**Selection and evidence.** Obligation, computation and certification identities stay distinct. Receipts are admitted only under the [admission invariants](engine.md#receipt-admission-invariants). Reuse is exact-tree, with documentation-only differences handled by an [input-root projection](engine.md#exact-tree-reuse-documentation-projection-and-postsubmit-accounting) rather than a special case. Postsubmit accounts for every obligation. A change to the verifier is certified by main's verifier through an [independent path](engine.md#verifier-changes). The preflight and group select (a) changed tests and their static import closure, (b) every test of a consequential package whose workspace envelope changed, and (c) each indivisible lane whose roots changed. Lanes are arch, editor and package type checks, build, heavy, API check and DB. Lockfile, runtime, resolver, Vitest/Vite/TS configuration, shared test kit, workflow, harness and unclassified changes widen to every lane. A planner, store or trust failure runs the fresh Full fallback (`verify audit`; the existing Full profile until PR3 replaces it). The planner never reports green without complete evidence.

**Speculation.** The system builds only concrete candidates: the readiness candidate, plus GitHub's queue groups (up to three build concurrently). It never builds hypothetical future heads. One of 17 consecutive enqueues arrived within two minutes of its predecessor, so a speculative train has nothing to overlap. Revisit if, over four weeks, more than a quarter of groups start while another group is building.

**Stale work.** Receipts are per obligation and outlive their candidate until the policy epoch changes. A later candidate consumes any receipt whose key matches. A new push cancels the stale candidate's queued actions that no other waiter subscribes to. Running actions finish, because their receipts usually stay valid for the next candidate.

**Red main.** A postsubmit or daily failure marks the failing obligation red on main. The planner then forces that obligation fresh for every candidate that reaches its owner; unrelated candidates continue. Postsubmit failures name their merge. A daily failure bisects the first-parent range by rerunning only that obligation. A consequential failure gets an automatic revert PR, routed through the queue. Vercel production is rolled back to the last deployment whose postsubmit was green. A recoverable failure gets a fix-forward window chosen by the owner, then a revert. A cached pass contradicted by an uncached failure on the same key quarantines the key family and invalidates dependent certifications. That is a verifier incident. Each failure records time-to-detect and time-to-green.

## Guarantees by path

| Path class | Blocking before merge | Selection basis | Reuse rule | After merge |
| --- | --- | --- | --- | --- |
| Critical mathematics: Camera, Layout compiler, geometry kernel, native forms | Owning package suites, dense differential/property/golden families, Linux x64 native corpus, Camera-authority and geometry arch guards, reached consumers | Workspace envelope of the owning package plus import closure for consumers | Exact receipt on identical tree. Pinned seeds; generator version in the key. | Postsubmit, daily uncached |
| DB, codecs, Save/F4, identity and atomicity | `check:api`, real Postgres `test:api` with exact file membership and **zero skips**, version refusal per family, editor Save/F4 consumers | `apps/api` plus its workspace dependencies, which include camera-core and geometry-core through project-model | DB fresh per distinct candidate tree; one completion serves every waiter on that tree | Daily uncached |
| Visitor isolation and runtime/authoring boundary | Full arch lane on every code change, build when the editor changes | Whole source tree | Exact receipt on identical tree | Postsubmit |
| Recoverable editor behaviour | Changed tests and import-closure consumers; manual live Stage acceptance for visual changes | Refined import closure | Exact receipt on identical tree | Postsubmit catches misses; fix forward within the owner's window |
| Toolchain, configuration, harness, selector, verifier | Every lane. A verifier change is certified by main's verifier, then the successor's conformance. | Broad | None across verifier digests | Daily uncached after merge |
| Documentation only | Existing Minimal checks, reclassified at the group | Classifier | Not applicable | Unrelated suites in the next postsubmit |

## Execution resources

Settle these here so the executor does not revisit them:

- **Runners.** GitHub-hosted standard runners, scale-to-zero. They are free for this public repository.
- **Warm workers.** None. The standing cost is above.
- **Larger runners.** Out of scope. [S8](slices.md#s8-critical-path-and-legacy-ci-cost) compares 1/2/4 *standard* shards only; larger runners return only by owner opt-in.
- **Fail-fast.** Groups cancel siblings on the first hard failure. Preflights and pushes run to completion and report the first failure immediately.
- **Fallback order.** Planner or receipt error → existing Full profile. Full infrastructure error → pending/error, never green.

## What this plan does not establish

- The replay's file selection uses a static graph of the audit tip, so it has look-ahead bias.
- It assumes exactly one preflight per landing. Readiness counts must come from shadow.
- Per-file weights come from one Full run's bodies plus an evenly shared collection cost.
- The hosted floor for an all-hit integration is the measured Minimal profile (37.5 s). Receipt validation is assumed to fit inside its prepare job.
- No consequential miss rate, end-user escape or Render behaviour was measured.
- Vercel and Render can hold promotion on checks, but neither binding was exercised.

## Reading map

| Read | For |
| --- | --- |
| [Three-PR roadmap](slices.md) | Checkpoints, corrected dependencies, risk-tiered acceptance, legacy removal and approval points |
| [Engine decision and execution contract](engine.md) | Nx vs Bazel/REAPI/Buildbarn, records, trust rules and local admission |
| [Experiments and discrete replay](frontier.md) | Isolation, consolidation, mutation, Bazel and Nx probes; per-pair replay; latency and cost layers |
| [Suite decisions](suite.md) and [population ledger](population.md) | What to delete, fold or replace, with evidence levels |
| [Probe notebook](probe-notebook.md) | Scripts to reproduce every new probe |
| [Review handoff](handoff.md) | What the independent reviewers of PR2 and PR3 must challenge |
