# Review handoff for the implementation PRs

**Research closed and owner-accepted, 30 November 2026.** The [plan](proposal.md) and [three-PR roadmap](slices.md) are implementation-ready. PR #468 stays proposal-only.

Accepted and not reopened:

- the Biskiq-owned control plane, and the [engine decision](engine.md#adoption-decision);
- the suite outcome; the 50% ambition was exploratory;
- the integration policy;
- risk-tiered acceptance in place of fixed shadow periods.

One coding executor owns PR1–PR3. Independent frontier review is concentrated on PR2 and PR3.

Provenance:

- Product snapshot: `97a5960a9aa4af3fd6333d3955f5c5aca91ca9e5`.
- First audit: `08efb05a0`.
- Interrupted checkpoint: `8b3b9517e`.
- Closed research: `e530f9eda`.

## PR1: executor self-check

There is no independent review. The executor shows, in the PR:

- T0 manifest equality with main, minus the listed S0 removals;
- every negative control in [PR1](slices.md#pr1-verification-performance);
- measured per-lane runner time before and after.

Any change that cannot show identical membership and outcomes is not guarantee-preserving and moves to PR3's activation.

## PR2: what the reviewer must challenge

| Claim | Falsify by |
| --- | --- |
| Obligation, computation and [certification identities](engine.md#identities) are separate | Find a field in one record that decides another's validity. Examples: a verifier change that leaves a certification valid, or an obligation rename that invalidates computations. |
| Every [admission invariant](engine.md#receipt-admission-invariants) is enforced by recomputation, not by trusting the receipt | Submit the refusal corpus plus one receipt the executor did not anticipate. Candidates: a fork producer, a mismatched harness tree, a missing case, a different tree, a tampered blob. |
| The documentation projection is sound | Find a projected obligation whose outcome changes when a docs-classified file changes. Also find a docs-classified path a product suite reads at runtime. |
| Identical-tree fast reuse equals fresh execution | Compare every merge group while PR2 is open. A single mismatch blocks point B. |
| Planner shadow selects every consequential failure | T2 items 1–4: canaries, envelope-only mutants, historical reds, broad-fallback controls. Look for a consequential test that reads outside its declared envelope (filesystem, git, network, generated files). The arch index and the `shipped-model-pins` history reader are the known cases. |
| 15/18 replayed integrations would find every receipt | Check the stacked and rebased pairs (#464, #457, #456, #450, #449) for base-dependent inputs the [replay](frontier.md#discrete-replay-of-the-18-integrations) missed. |

### Constraints carried from PR1

These are PR2 admission requirements, not suggestions:

- **Lean cannot admit exact-case receipts on its own.** PR1's Lean evidence is file-only. An exact-case admission must use Full's canonical case inventory, or Lean must first gain the same collected case identity; a file-level Lean manifest must not be accepted as an exact-case receipt.
- **Canonical discovery is identity-bound reusable evidence.** Full's case population is now the critical path (the listing alone measured about 200 s of a 251 s discovery job). S2 stores the population with its complete collection identity (lane, tree/projection, toolchain, platform, configuration, registration-affecting environment, verifier and collection semantics). A certification boundary admits it before collecting; an identity miss or doubt collects once. Exact file/case multiset membership remains independent of every execution report.
- **Harden abandoned worker lifecycle before S9b.** Admission is not an enforced resource authority until abandoned workers, dead clients, orphaned services, restarts, PID reuse, startup-lock recovery and cancellation cleanup are proven end to end. Until then it remains advisory.
- **Shard counts are measured, not fixed.** Choose 1, 2 or 4 shards by critical-path improvement against runner consumption. Four-shard Full is the current certification topology, not a permanent requirement.

## PR3 activation requirements carried from PR2

These are not PR2 scope and are not activated by this branch:

- **Discovery reuse.** S3 readiness, S5 postsubmit/audit and S6 integration attempt admitted discovery before scheduling fresh collection. Ordinary diagnostic pushes run no canonical case collection once S3 activates. A miss or identity doubt collects once; an execution report cannot supply the expected population.
- **Exact membership.** Every boundary preserves independent canonical files and exact case multiset; a missing, duplicate or extra case refuses. Only deterministic file-partition parallelism may be considered later, after cold-miss measurements and a partition-equivalence proof.
- **S5/S6 ordering.** The postsubmit safety net goes live before any selected integration domain, which goes live before per-domain Full removal. Discovery admission is part of each activation's preflight, not a new slice.
- **Preserved trust model.** No OIDC attestations, blanket receipt TTLs, replacement identity architecture or new execution backend are part of this transition.

## PR3: what the reviewer must challenge

| Claim | Falsify by |
| --- | --- |
| A candidate is never certified by a verifier it changes | Construct a PR that edits the gate, the planner, the manifest or the workflow YAML so as to pass a known-bad receipt. [Main's verifier](engine.md#verifier-changes) must still refuse it. Before activation C3, the YAML is the stated residual risk. |
| Postsubmit accounts for every obligation | Add an obligation to the manifest without a producer. Postsubmit must fail, not omit it. |
| The red-main path works end to end | Rerun the scratch-branch drill: issue, domain pause, bisect, revert PR, key quarantine on contradiction. |
| Integration median 38 s holds on hosted runners | Receipt lookup and validation must fit inside the prepare job. A slow artifact download moves the median. |
| One preflight per landing | Readiness counts after activation C5. Each extra preflight costs ~635.5 runner-s. |
| Promotion binding costs about +14.5 s median | Measure it after C2. Exercise Vercel's documented race with rulesets before relying on it. |
| Legacy removal leaves one system and one fresh fallback | After activation, no profile table, Lean matrix or parallel job topology remains. `verify audit` must reproduce a full fresh certification. |

## Evidence limits

- **Look-ahead bias.** The replay's file selection uses a static graph of the audit tip.
- **Per-file weights.** One Full run's bodies, plus collection spread evenly across files.
- **DB partition.** The three-way timing is assumed.
- **Local probes.** The Bazel and Nx probes ran on a loaded Mac, on small scopes.
- **Unmeasured.** Render behaviour, end-user escapes, consequential miss rates and readiness behaviour.

## Reproduction and workspace

The [probe notebook](probe-notebook.md) holds every script. On the original Mac, raw Actions data is under `/tmp/biskiq-radical-ci`. Cohort, mutation and Bazel material is under `/tmp/biskiq-v2`, with the disposable lab checkout at `/tmp/biskiq-v2/lab`. Temporary locations may expire; the PR is the durable record. No measurement process is running.

## Closeout decisions, 1 December 2026

The activations C1–C5 are live and the legacy profile system is gone. These decisions were made under the owner's standing closeout authority; none weakens an accepted guarantee.

- **Consequential obligations.** The accepted [integration policy](proposal.md) stands: a consequential obligation runs whole when any file in its sound envelope changes, and the postsubmit safety net runs the unselected complement. The merge group is the blocking boundary. A stronger promise, that every consequential obligation is proven before merge, was proposed in review and is not the contract.
- **Readiness preflight is optional.** An ordinary push is diagnostic. The `verify` label runs a preflight over every domain; the merge group certifies whether or not one ran. Turning readiness off now means Full, not Lean, because Lean no longer exists.
- **Whole-fast B1 production.** A preflight runs the whole fast lane, so a later group can reuse it (B1), once its plan selects at least a third of the lane. The one-third threshold is a provisional economic heuristic from one measured break-even, not an established optimum; the measurements below test it.
- **C3 anchor.** The anchor is repository-level. The event-driven merge-group anchor runs from main's YAML on `workflow_run` once a group's gate completes. Its rollback switch read `vars.VERIFY_ANCHOR_EVENT != '0'`; an unset variable is `null`, which Actions compares as the number 0, so the report never ran and the polling job stayed authoritative throughout. A push-triggered probe confirmed the coercion. The condition now spells out its default (#497). Its first live run then failed on #498's group: the queue had already fast-forwarded main to the group commit, and the derive job's depth-1 fetch of main made that commit a shallow boundary, dropping `HEAD^1`; main's tip is now fetched only when missing (#499). The event-driven anchor then re-derived #499's and #500's groups, and GraphQL `isRequired` confirmed that its `github-actions` commit status alone satisfies the ruleset's `verifier anchor` (integration 15368), so the polling merge-group job and the `VERIFY_ANCHOR_EVENT` switch were removed. This removes about 5 runner-min of waiting per group. Residual risk: a candidate's pull-request anchor runs the candidate's YAML, so only the merge-group anchor is independent of the candidate.
- **Transient store errors.** One artifact 503 made a postsubmit INCOMPLETE, which correctly failed closed but paused every domain. The artifact store now retries 429, 5xx and network errors with bounded backoff; bytes are still digested, so a retry admits nothing new.
- **C2.** C2a (promotion binding) is active. C2b is deferred: a future host may deploy only SHAs whose postsubmit certification passed. Existing hosting is untouched.
- **C4 recovery boundary.** A consequential red main opens or updates its issue, prepares a `git revert -m 1` branch, dispatches the merge gate on it, and comments a ready-to-open PR link. A person opens the PR. This is an intentional human-authorized boundary: Actions cannot create or approve pull requests in this repository, and C4 does not change that.
- **Formatting judges the candidate.** Biome now runs before the base-verifier overlay. Before, a verifier-changing PR's formatting was judged on the base's copy of the overlaid files.
- **Verifier tests live under the verifier.** A candidate test outside the verifier paths that exercises verifier code runs against the base's code after the overlay; the profile classifier test moved to `tools/harness/`.
- **Rejected or deferred.** Job packing (the repository is public, so minutes are unbilled and the gain is small); receipt caching beyond B1; S10; general-purpose caches; any permission change.
- **Known costs.** A lagging safety net forces Full. Artifact egress is throttled under bursts, so downloads retry. The shrunken size budget costs occasional rebaselines.
