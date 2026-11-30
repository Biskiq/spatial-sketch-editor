# Execution engine decision and verification contract

## Adoption decision

**Ratify a small Biskiq-owned verification contract on GitHub-hosted runners. Do not adopt Nx Cloud. Do not adopt open-source Nx now. Keep Bazel/REAPI/Buildbarn as the conditional backend for hermetic certification actions.** The contract covers the obligation manifest, planner, receipts, admission and status. It drives today's npm entry points. All three candidates were treated as first-class. Each was probed locally on the audited product tree; the results are [in the experiments](frontier.md#nx-probe).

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
| Integration cost for Biskiq | Manifest, planner, receipt checker: [slices 1–6](slices.md) | Days: config per lane, SvelteKit sync, input declarations for fs-reading tests | Plus account, GitHub app and trust review | Weeks: Linux Node layer, npm-compatible repository rule, Vitest/Svelte rules, Buildbarn operations |

### Hybrids considered

- **Nx for developers, Bazel for certification.** Rejected now. Two graphs would decide affectedness differently. The developer benefit of Nx's local cache is unmeasured. Biskiq's local contract already runs focused files.
- **Nx Cloud as an accelerator whose hits are re-verified.** Rejected. Re-verifying at the gate removes the saving, and not re-verifying gives the vendor the trust root.
- **Adopted hybrid: Biskiq contract now, conditional backends later.** The contract's backend interface (below) admits a hosted adapter now. Two later options each have an entry criterion. Bazel/REAPI/Buildbarn covers pure certification actions. Open-source Nx covers developer-side orchestration only, never merge evidence.

### Entry criteria

- **Bazel/REAPI/Buildbarn backend.** Enter when shadow data from [slice 1](slices.md#1-retain-evidence-and-enforce-membership) shows either of these over four weeks:
  - (a) integration misses exceed a quarter of groups, or push-to-ready p95 exceeds 300 s after [slice 8](slices.md#8-shorten-the-remaining-critical-path);
  - (b) reusing receipts across trees would meet the target, but read tracing shows a consequential envelope cannot be bounded without enforcement.

  Start with the pure packages: geometry-core, camera-core and layout-core. Use a repository rule that consumes the npm lockfile; do not convert to pnpm. Requires owner approval of the new dependencies.
- **Open-source Nx, developer side.** Enter when measured duplicate local verification across worktrees costs more than the admission service saves. Set a checkout-local `cacheDirectory`, keep analytics unset, use no Nx Cloud, and install with scripts disabled. Its results never become receipts.

## Public operations and persisted records

Provide one CLI, proposed as `verify plan|run|explain|audit`. Arguments:

- revision and base, or the working tree;
- purpose: feedback, integration, audit or release;
- requested owners;
- output JSON.

`plan` emits the required set, with reasons and fallbacks. `run` streams the first failure. It exits 0 only on complete evidence for the purpose, 1 on failed obligations, and 2 on invalid, incomplete or infrastructure error. `explain <id>` names the first changed input, policy reason or trust mismatch. `audit` forces fresh comprehensive execution. Today's npm commands keep their scope, lane semantics, exit codes and direct fresh path. A local focused pass always names its selected population.

| Versioned record | Required fields and meaning |
| --- | --- |
| Obligation | Stable semantic ID, owner, harm class (consequential or recoverable), sound envelope (workspace roots, history inputs, migrations, image), selection rule, producer label, inventory rule, execution environment, comparison policy. A geometry corpus and a mesh consumer invoking it are distinct obligations. A rename keeps the ID while the obligation survives. |
| Snapshot | Repository identity, tree digest, base tree, event head and ancestry, policy digest, verifier digest. Local snapshots overlay saved, staged, unstaged and relevant untracked files, removes included. |
| Plan | Snapshot, purpose, required obligation IDs with platform variants, expected test inventory from canonical discovery, shard partition, reason per selection, fallback taken. An empty product delta still requires a validated classification. |
| Receipt | Obligation, candidate tree digest, toolchain and runner image, verifier digest, producer run and attempt, trust class, timestamps. Exact collected/executed/pass/fail/skip/todo IDs or their manifest digest, plus counts. For DB: PostgreSQL image, migration-set digest, real service, zero skips. |
| Certification | Digest of the validated plan, the sorted obligation→receipt map, purpose and exact event head. Immutable. Only the trusted publisher turns it into the `merge gate` status. |

Serialize records as schema-versioned canonical JSON with stable key ordering. Policy or adapter changes that affect semantics change the verifier digest. Display names never make two keys interchangeable.

## Trust and failure semantics

- **Trusted producers.** A receipt is admissible only from a `merge-gate` run on this repository. That run's workflow and `tools/harness/` bytes must equal the integration's. Its candidate tree, verifier digest and toolchain must match. `pull_request` runs execute the PR's own workflow, so any workflow or harness change already widens to Full and cannot produce reusable receipts. The store is CREEP-safe by construction. Untrusted runs may read; writes are keyed by producer identity and checked by the gate. A matching tree, green badge or branch name proves nothing alone.
- **Membership.** Expected sets come from canonical discovery, independent of sharding. Manifest identity is file plus fully qualified case name plus occurrence index. Refuse duplicate membership, missing or extra files, unapproved skip/todo, missing JSON/TAP, cancellation, zero collection where a test is required, nonzero exit and timeout.
- **DB.** Clean PostgreSQL per run, exact file membership, zero skips. Reuse only on the identical candidate tree, image and migration set.
- **Single flight.** Join an identical in-flight action by candidate and key. Cancel a waiter without killing work another waiter needs. Retry infrastructure failures once on a clean runner, then fall back to Full or report incomplete. Contradictory results for an identical key quarantine the key family.
- **Store loss.** An evicted or missing receipt is a miss. Bulk loss makes the system slower, never less correct.

## Selection facts the planner owns

The planner extracts typed facts from source bytes:

- static and dynamic literal imports, re-exports and package exports;
- `$lib` and Vite aliases;
- globbed fixtures, migration files and declared history inputs. Today's only history-reading fast test, `shipped-model-pins`, reads main's ledger blob, and that blob is its key.

Unknown syntax, plugin output or an unresolved dynamic import widens to the owner's sound envelope. If no envelope bounds the change, the planner widens to Full. Keep the **sound envelope**, which certifies consequential work and drives postsubmit, separate from the **refined selection**, which ranks and narrows recoverable work. The canary catalog provides positive controls. Each of the seven current canaries whose named test is outside the static closure needs an explicit edge or a broader envelope: three API, two partial directory targets, and the visitor and Camera guards. At Biskiq's size a full reparse is cheap. Partitioned graphs and Merkle-indexed snapshots are deferred to the Bazel backend, if entered.

## Worktrees and local admission

Independent agents in separate worktrees contend for one machine's CPU and memory. Neither Nx nor Bazel schedules across workspaces. Provide a per-user admission service on a Unix socket with owner-only permissions, independent of any engine.

- **Capacity.** max(1, logical cores − 2) CPU tokens. Reserve max(3 GiB, 25% of RAM) for interactive work.
- **Estimates.** Initially 1 GiB per pure worker, 2 GiB mounted or compiler, 3 GiB DB or build including children. Revise upward on overrun.
- **Fairness.** Weighted fair queues per worktree, with aging so no worktree starves.
- **Nested workers.** `verify run` passes the granted slots to Vitest as `--maxWorkers`.

This turns today's "run editor Vitest groups one at a time" practice into enforced admission. Never share writable checkouts, `.svelte-kit`, Vitest result directories, module caches or DB schemas across requests.
