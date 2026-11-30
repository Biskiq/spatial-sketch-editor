# Execution engine decision and verification contract

## Adoption decision

**Accepted by the owner, 30 November 2026; not to be reopened.** **Ratify a small Biskiq-owned verification contract on GitHub-hosted runners. Do not adopt Nx Cloud. Do not adopt open-source Nx now. Keep Bazel/REAPI/Buildbarn as the conditional backend for hermetic certification actions.** The contract covers the obligation manifest, planner, receipts, admission and status. It drives today's npm entry points. All three candidates were treated as first-class. Each was probed locally on the audited product tree; the results are [in the experiments](frontier.md#nx-probe).

The decision follows from three findings:

1. **The policy delivers the measured gains without an engine.** In the [discrete replay](frontier.md#discrete-replay-of-the-18-integrations), 15 of 18 integrations reuse whole receipts from the identical candidate. Median integration falls from 362.5 to 38 s on hosted runners. No engine's finer invalidation is on that path.
2. **What open-source Nx replaces is small. What would matter is closed and vendor-hosted.** Open-source Nx 24.1.0 inferred Biskiq's seven workspaces and per-file Vitest tasks in minutes. But each atomized test task inherits the whole project's inputs. A one-file Layout change selected 132 tasks where the import closure selects 2 Layout tests. The atomized parent target refuses to run without Nx Cloud. Ultracache's file-level fingerprinting, distributed Workers, task packing and CREEP-safe cache isolation exist only in Nx Cloud. Ultracache records only on Nx Cloud Workers, and its handling of absent files and directory enumeration is undocumented. Admitting those results as merge evidence would move the certification trust root into a closed service.
3. **Bazel's guarantees are the strongest, but its JavaScript cost is not yet justified.** Bazel enforces a sandbox and action-level keys. REAPI is an open protocol. Buildbarn is Apache-2.0 and its scheduler deduplicates identical in-flight actions (verified in source). But rules_js mirrors a pnpm lockfile, and Vitest support is a 10-star community fork. Vite/Svelte transforms would have to run inside declared roots. The hosted adapter already meets the latency target, so the migration and operations cost buys little until the entry criteria below are met.

Every engine sits below the one obligation manifest. An engine may execute, cache and distribute. It never decides *what a merge must prove*. Two engines never both decide affectedness for the same obligation.

### What each candidate would replace

| Component the draft planned to build | Open-source Nx 24.1 | Nx Cloud | Bazel + REAPI + Buildbarn |
| --- | --- | --- | --- |
| Obligation manifest, harm classes, mandatory consequential proofs | No | No | No |
| Receipts: exact membership, zero skips, fresh DB, trusted producer | No | No | No |
| Admission and the single required status | No | No | No |
| Source hashing and incremental graph | Yes, project-level, native hasher and daemon | Same | Yes, Skyframe over declared targets |
| Affected selection | Yes, task inputs; project-wide for Vitest tasks (132 vs 2 above) | File-level from Ultracache recordings, CI only | Needs bazel-diff/target-determinator or our planner |
| Hermetic execution | Detection only (task sandboxing reports violations; tasks still run) | Same, plus Cloud analysis view | **Enforced** sandbox on Linux and macOS |
| Remote cache with trust separation | Self-hosted OpenAPI server you build. Nx's bucket plugins are CREEP-vulnerable by design (CVE-2025-36852). | Branch-isolated, vendor-hosted | Self-hosted; you configure instance and write ACLs |
| Distributed execution and packing | No | Workers, task granularity, vendor compute | Action granularity, you operate it |
| In-flight single-flight | Not documented | Not documented | Built into Buildbarn's scheduler |
| Per-file test splitting | Child tasks run; parent needs Cloud | Atomizer | Per-file targets or `shard_count` |
| Cross-worktree local reuse | Yes, pooled by git remote under `~/.nx` | Same | Shared disk cache, separate output bases (probed) |
| Cross-worktree CPU/memory admission | No | No | No |

### Claims checked independently

| Claim | Source | Independent check | Verdict |
| --- | --- | --- | --- |
| Nx "adopts in place" | [Nx vs Bazel](https://nx.dev/docs/kb/nx-vs-bazel) | Inferred all seven workspaces and the package Vitest targets. Needed plugin scoping, because prototype Vite configs failed to load. | Holds, with minor friction |
| Atomizer splits suites into per-file tasks | [Split tasks](https://nx.dev/docs/kb/split-e2e-tasks) | 33 project-model child tasks: 32.6 s cold at parallelism 4 vs 7.9 s for one Vitest process; 0.62 s all-hit. Parent `test-ci` refused: "should only be run with Nx Cloud". | Holds for execution. Per-file processes cost ~4× cold. Parent needs Cloud. |
| Task-based affected runs only what a change touches | [Nx 24](https://nx.dev/blog/nx-24-release) | Inferred Vitest inputs are `default` + `^production` for every atomized task. One-file change selected all 99 Layout tasks (heavy and fixture files included) and 33 project-model tasks. | Correct at project granularity. File precision needs Ultracache. |
| Ultracache hashes from files actually read | [Ultracache](https://nx.dev/blog/dynamic-task-packing-ultracache) | The 24.1.0 client receives per-task input *globs* from Nx Cloud. It falls back to declared inputs when none exist. Recording runs only on Workers. | Plausible. Semantics for absent files and enumeration are unverifiable outside Nx Cloud. |
| Worktree-aware caching | [Nx 22.7](https://nx.dev/blog/nx-22-7-release) | 24.1.0 source keys the default cache and DB by git-remote identity + path under `~/.nx`. That pools *every clone* of the remote, not only worktrees. [#36675](https://github.com/nrwl/nx/issues/36675) reported an intermittent false cached PASS. The maintainer called pooling deliberate; the issue closed unreproduced. The `reset --only-cache` path reran correctly in our probe. | Real and broader than described. Opt out with a checkout-local `cacheDirectory`. |
| Daemon ~7× smaller (~200 MB on Nx's repo) | [Nx 22.7](https://nx.dev/blog/nx-22-7-release) | 131 MB RSS on Biskiq's small graph | Consistent; not comparable in size |
| 9.2× faster CI with 52% less compute | [Ultracache post](https://nx.dev/blog/dynamic-task-packing-ultracache) | Vendor benchmark; baseline undefined | Unverified |
| Bazel JS rules require pnpm; no first-party Vitest | Nx vs Bazel | rules_js README: builds from a pnpm-style lock and layout. Only [fremtind/rules_vitest](https://github.com/fremtind/rules_vitest) exists, a 10-star fork of rules_jest. | Holds |
| Bazel adoption takes weeks plus 0.75–1 build engineer | Aspect estimate cited by Nx | Both sources sell the alternative | Unverified; treat as an upper bound for large orgs |

### Comparison

| Dimension | Biskiq contract on hosted runners | Open-source Nx | Nx Cloud | Bazel + REAPI + Buildbarn |
| --- | --- | --- | --- | --- |
| Correctness of merge evidence | Clean VM per job; whole-tree identity; Full fallback | Declared/inferred inputs, not enforced. Pooled local cache has had false-pass reports. | Observed reads plus branch isolation; closed fingerprinting | Enforced sandbox, action keys; hermeticity escapes are explicit tags |
| Scaling limit that binds first | Hosted setup per job (~32 s) on misses | Project-level invalidation on the 600-file editor workspace | 25 concurrent workers on Hobby/Team; vendor pricing | Operations of a self-hosted cluster |
| Licence | Repository's own | MIT | Proprietary SaaS; Hobby free, Team from $29/month, CI plan beta, Enterprise for on-prem | Apache-2.0 throughout |
| Vendor dependency | GitHub | Nrwl, forkable. The [s1ngularity](https://nx.dev/blog/s1ngularity-postmortem) compromise of `nx` (August 2025) ran through its postinstall hook. 24.1.0 carries SLSA provenance and still has a postinstall. | Hard dependency for fingerprints, distribution and cache trust | Google-led core; Aspect for rules_js; community Buildbarn |
| Cold / warm (local probes) | Existing Vitest (7.9 s for 33 files in one process) | 32.6 s cold per-file, 0.62 s warm | Not probed: needs an account | 5.41 s cold including server start, 0.08 s warm, 1.75 s cross-workspace hit (minimal rule, not Vitest) |
| Integration cost for Biskiq | Manifest, planner, receipt checker: [the three PRs](slices.md) | Days: config per lane, SvelteKit sync, input declarations for fs-reading tests | Plus account, GitHub app and trust review | Weeks: Linux Node layer, npm-compatible repository rule, Vitest/Svelte rules, Buildbarn operations |

### Hybrids considered

- **Nx for developers, Bazel for certification.** Rejected now. Two graphs would decide affectedness differently. The developer benefit of Nx's local cache is unmeasured. Biskiq's local contract already runs focused files.
- **Nx Cloud as an accelerator whose hits are re-verified.** Rejected. Re-verifying at the gate removes the saving, and not re-verifying gives the vendor the trust root.
- **Adopted hybrid: Biskiq contract now, conditional backends later.** The contract's backend interface (below) admits a hosted adapter now. Two later options each have an entry criterion. Bazel/REAPI/Buildbarn covers pure certification actions. Open-source Nx covers developer-side orchestration only, never merge evidence.

### Entry criteria

- **Bazel/REAPI/Buildbarn backend.** This is S10, outside the implementation scope. Enter only when [S1](slices.md#s1-evidence-membership-and-zero-skips) evidence shows either of these over four weeks:
  - (a) integration misses exceed a quarter of groups, or push-to-ready p95 exceeds 300 s after [S8](slices.md#s8-critical-path-and-legacy-ci-cost);
  - (b) reusing receipts across trees would meet the target, but read tracing shows a consequential envelope cannot be bounded without enforcement.

  Start with the pure packages: geometry-core, camera-core and layout-core. Use a repository rule that consumes the npm lockfile; do not convert to pnpm. Requires owner approval of the new dependencies.
- **Open-source Nx, developer side.** Enter when measured duplicate local verification across worktrees costs more than the admission service saves. Set a checkout-local `cacheDirectory`, keep analytics unset, use no Nx Cloud, and install with scripts disabled. Its results never become receipts.

## Identities

Three identities are kept distinct. Each answers a different question and changes for different reasons. Conflating them is what makes a cache unsafe or un-upgradable.

| Identity | Answers | Key | Changes when |
| --- | --- | --- | --- |
| **Obligation** | *What must be proven?* | Stable semantic ID from the versioned manifest, such as `geometry.native-corpus`, `api.db-contracts`, `visitor.isolation`. Carries owner, harm class (consequential or recoverable), sound envelope, selection rule, inventory rule, producer and freshness class. | The guarantee itself changes. A file rename keeps the ID. |
| **Computation** | *Which execution produced this result?* | Digest of the input root, command (argv, cwd, allowlisted environment), toolchain (Node, npm, lockfile digest), runner image and OS/arch, executor digest (runner and adapter code), isolation class, and partition when results depend on it. Results and receipts are keyed by it. | Any input that can change the result changes. |
| **Certification** | *Is this candidate allowed to land or ship?* | Purpose (integration, postsubmit, audit, release), event head SHA, base SHA, plan digest, verifier digest and policy epoch. Value: sorted map from obligation to (computation identity, receipt digest). Immutable; the only source of the `merge gate` status. | Any of its keys changes. A new verifier never inherits an old certification. |

**One obligation can map to several computations.** Examples: a platform variant, the shards of a lane, an obligation that splits later. One computation can serve several obligations, such as a lane run whose manifest covers many. Planning maps obligations to expected computation identities. Admission checks receipts against those identities. Certification records the mapping.

**Forward compatibility without premature implementation.** The computation identity carries an explicit `inputRoot` descriptor:

| Stage | `inputRoot` |
| --- | --- |
| Now | `{kind: "tree", digest}` (the exact candidate tree), or `{kind: "projected-tree", digest, projection}` (the documentation projection below) |
| Later | `{kind: "envelope", digest}` over a declared input set, or a REAPI Action digest |

Finer roots change only how computation identity is derived and how many receipts match. Obligations, admission invariants and certifications stay the same. The same descriptor makes the [conditional engines](#entry-criteria) adapters, not migrations:

- fine-grained caching, Bazel's action cache;
- incremental graphs that narrow envelopes;
- distributed execution behind the backend interface (submit, wait/stream, fetch/cancel, capabilities).

None of those is built in this initiative.

**Records.** Serialize as schema-versioned canonical JSON with stable key ordering. The **snapshot** names repository, tree digest, base tree, event head and ancestry. The **plan** names the snapshot, purpose, obligations with platform variants, the expected computation identities, the expected inventory from canonical discovery, the partition, the reason for each selection and any fallback taken. An empty product delta still requires a validated classification. A **receipt** names its computation identity and the producer's run, attempt, job and verifier digest. It records exact collected/executed/pass/fail/skip/todo IDs (or their manifest digest) with counts. For DB it adds the PostgreSQL image, migration-set digest, a real service and zero skips.

## Exact-tree reuse, documentation projection and postsubmit accounting

These three rules are one mechanism, not exceptions to each other.

1. **Exact-tree reuse.** A computation's input root is the exact candidate tree. A receipt is reusable only where the plan expects the same computation identity: the same tree with the same command, toolchain, image and executor. There is no other cross-tree reuse in this initiative.
2. **Documentation projection.** For an obligation whose manifest declares `reads-docs: false`, the input root is the tree with every docs-classified path removed. Those paths are Markdown under `docs/` and `broad-research/`, plus the root `README.md`, using the classifier's existing pattern. A documentation-only difference then yields the *same* computation identity, and admission needs no special case.
   - Product suites reference Markdown only in comments. The arch index covers `apps/editor/src`, `packages` and `apps/api/src`.
   - The docs checker and the tooling suite read docs, so they keep the full tree.
   - The DB obligation keeps the full tree, because it runs fresh per distinct candidate.
   - The projection is verifier code. It is proven per obligation by S2's deletion check: identical outcome with every docs-classified file removed.
3. **Complete postsubmit accounting.** For each merge commit, postsubmit produces a certification that accounts for *every* obligation in the manifest. Each is satisfied by an admitted receipt for the expected computation, executed fresh, or declared not applicable with a manifest trigger reason (manual visual acceptance, benchmarks, on-demand canaries, local stack). The queue fast-forwards main to the tested group commit, so integration receipts apply directly. An obligation that is neither satisfied nor declared fails the postsubmit; silent omission is impossible. The daily audit is the same accounting with every receipt ignored and everything executed fresh and fully isolated.

## Receipt admission invariants

The admitting verifier runs from main's code ([verifier changes](#verifier-changes)). It enforces all of these and fails closed on any doubt.

| # | Invariant | How it is checked |
| --- | --- | --- |
| A1 | **Trusted producer.** The producing run belongs to this repository's merge-gate workflow, on a `merge_group` event, a push to main, an owner `workflow_dispatch`, or a `pull_request` whose head repository *is* this repository. Fork runs are never admitted. | GitHub API run metadata, read by the admitting job, never taken from the receipt. |
| A2 | **Admitted verifier.** The producing run's workflow blob, `tools/harness/` tree and manifest digest form a verifier digest admitted under the current policy epoch. | Recomputed from git objects at the producing run's head SHA. A `pull_request` run executes the PR's own workflow, so a PR that edits either produces a non-admitted digest. |
| A3 | **Exact computation.** The receipt's computation identity equals the identity the plan expects for this candidate. | Recomputed from the candidate by the admitting verifier, never copied from the receipt. |
| A4 | **Complete population.** Executed membership equals canonical discovery: exact union and multiplicity, zero unapproved skip or todo, no cancellation, timeout or missing report. DB: zero skips and a real service. | Compared with the plan's expected inventory. |
| A5 | **Freshness class respected.** Service-, time- or device-dependent obligations (DB, perf, visual) are never admitted across trees. Perf and visual are never admitted from a store at all. | Freshness class is an obligation field. |
| A6 | **Integrity and immutability.** Blobs are referenced by digest and verified on download. One receipt per (computation identity, producer attempt). Contradictory outcomes for one computation identity quarantine the key family and invalidate dependent certifications. | Digest check; quarantine list read by the planner. |
| A7 | **Fail closed.** A lookup, download, parse or verification error is a miss. A miss runs. Planner or store failure runs the fresh Full fallback. Infrastructure failure leaves the status pending or error. | No code path publishes success without a complete certification. |

**Threat model.** Same-repository writers are trusted not to be adversarial. Their runs execute main's harness bytes (A2) over the candidate. Forks are untrusted and excluded (A1). This store is CREEP-safe by construction: untrusted runs can never write an admissible receipt, so a pull request cannot poison what main restores.

## Verifier changes

A candidate must never be certified by a verifier it changes. Verifier paths are: the workflow file, `tools/harness/`, the obligation manifest, the planner and admission code, and Vitest/TypeScript/test-kit configuration. They are declared in the manifest.

1. **Main's verifier certifies.** The gate loads the admitting verifier by content from the *base* commit into a separate directory. It is never loaded from the candidate. Policy epoch and verifier digest come from main.
2. **Independent path for verifier changes.** A candidate touching verifier paths is planned by main's verifier as a verifier change. It runs the fresh Full fallback under main's verifier, plus the successor verifier's conformance suite executed under main's verifier. The conformance suite is fixed fixtures: known-bad receipts, plans and manifests the successor must refuse, and known-good ones it must admit. Receipts from the change's own runs are not admissible (A2). The successor becomes active only when it is on main, for later candidates. Its first activation bumps the policy epoch, so earlier receipts become misses.
3. **The workflow file is the irreducible bootstrap.** GitHub executes the candidate's workflow YAML, so keep it minimal: check out, fetch base, run main's verifier. At activation point C3, a ruleset-required anchor workflow sourced from the default branch re-derives the expected certification with main's code for every PR and merge group. It must declare the `merge_group` trigger, which GitHub needs to run a required workflow in the queue. Until C3, a YAML change is a verifier change under rule 2. The owner reviews such PRs before enqueueing.

## Public operations

One CLI: `verify plan|run|explain|audit`.

- **Arguments.** Revision and base, or the working tree; purpose; requested owners; JSON output.
- **`plan`** emits required obligations with expected computation identities, reasons and fallbacks.
- **`run`** streams the first failure. It exits 0 only on a complete certification for its purpose, 1 on failed obligations, and 2 on invalid, incomplete or infrastructure error.
- **`explain <id>`** names the first changed input, policy reason or admission refusal.
- **`audit`** is the fresh Full fallback.

Today's npm commands keep their scope, lane semantics, exit codes and direct fresh path. A local run names its selected population and never writes trusted receipts.

## Selection facts the planner owns

The planner extracts typed facts from source bytes:

- static and dynamic literal imports, re-exports and package exports;
- `$lib` and Vite aliases;
- globbed fixtures, migrations and declared history inputs. The only history-reading fast test today, `shipped-model-pins`, reads main's ledger blob, and that blob is part of its computation identity.

Unknown syntax, plugin output or an unresolved dynamic import widens to the owner's sound envelope, or to Full if nothing bounds it. The **sound envelope** certifies consequential work and drives postsubmit. The **refined selection** narrows recoverable work only. Seven catalog canaries name tests outside the static closure (three API, two partial directory targets, the visitor and Camera guards). Each needs an explicit edge or a broader envelope. At Biskiq's size a full reparse per plan is cheap. Partitioned graphs and Merkle-indexed snapshots stay with the conditional backend.

## Worktrees and local admission

Independent agents in separate worktrees contend for one machine's CPU and memory. Neither Nx nor Bazel schedules across workspaces. A per-user admission service on a Unix socket, owner-only, independent of any engine:

- **Capacity.** max(1, logical cores − 2) CPU tokens; reserve max(3 GiB, 25% of RAM) for interactive work.
- **Estimates.** Initially 1 GiB per pure worker, 2 GiB mounted or compiler, 3 GiB DB or build including children; revised upward on overrun.
- **Fairness.** Weighted fair queues per worktree, with aging.
- **Nested workers.** The wrapper (PR1) and later `verify run` (PR2) pass granted slots to Vitest as `--maxWorkers`.

Never share writable checkouts, `.svelte-kit`, Vitest result directories, module caches or DB schemas across requests.
