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
- **Whole-fast execution.** Selected fast work runs the whole lane in a preflight and a group alike (#503). The earlier preflight-only one-third threshold counted only the group: partial fast evidence is never credited downstream, so a group subset moved a whole-lane re-run (about 470 runner-seconds) to the postsubmit push. A subset costs about 124 + 360p runner-seconds and the whole lane about 485, so the whole lane is cheaper at every p > 0. The integration plan no longer computes file subsets; a consequential envelope is contained in its whole lane.
- **C3 anchor.** The anchor is repository-level. The event-driven merge-group anchor runs from main's YAML on `workflow_run` once a group's gate completes. Its rollback switch read `vars.VERIFY_ANCHOR_EVENT != '0'`; an unset variable is `null`, which Actions compares as the number 0, so the report never ran and the polling job stayed authoritative throughout. A push-triggered probe confirmed the coercion. The condition now spells out its default (#497). Its first live run then failed on #498's group: the queue had already fast-forwarded main to the group commit, and the derive job's depth-1 fetch of main made that commit a shallow boundary, dropping `HEAD^1`; main's tip is now fetched only when missing (#499). The event-driven anchor then re-derived #499's and #500's groups, and GraphQL `isRequired` confirmed that its `github-actions` commit status alone satisfies the ruleset's `verifier anchor` (integration 15368), so the polling merge-group job and the `VERIFY_ANCHOR_EVENT` switch were removed. This removes about 5 runner-min of waiting per group. Residual risk: a candidate's pull-request anchor runs the candidate's YAML, so only the merge-group anchor is independent of the candidate.
- **Transient store errors.** One artifact 503 made a postsubmit INCOMPLETE, which correctly failed closed but paused every domain. The artifact store now retries 429, 5xx and network errors with bounded backoff; bytes are still digested, so a retry admits nothing new.
- **C2.** C2a (promotion binding) is active. C2b is deferred: a future host may deploy only SHAs whose postsubmit certification passed. Existing hosting is untouched.
- **C4 recovery boundary.** A consequential red main opens or updates its issue, prepares a `git revert -m 1` branch, dispatches the merge gate on it, and comments a ready-to-open PR link. A person opens the PR. This is an intentional human-authorized boundary: Actions cannot create or approve pull requests in this repository, and C4 does not change that.
- **Formatting judges the candidate.** Biome now runs before the base-verifier overlay. Before, a verifier-changing PR's formatting was judged on the base's copy of the overlaid files.
- **Verifier tests live under the verifier.** A candidate test outside the verifier paths that exercises verifier code runs against the base's code after the overlay; the profile classifier test moved to `tools/harness/`.
- **Rejected or deferred.** Job packing (the repository is public, so minutes are unbilled and the gain is small); receipt caching beyond B1; S10; general-purpose caches; any permission change.
- **Known costs.** A lagging safety net forces Full. Artifact egress is throttled under bursts, so downloads retry. The shrunken size budget costs occasional rebaselines.

## Bounded improvements and measured outcome, 1 December 2026

Three bounded changes followed the closeout:

- **Same-identity discovery admission (#502).** A postsubmit push admits the group's sealed discovery for each missed lane. It recomputes the identity for its own tree, projection, toolchain, runner, configuration, environment and verifier, and reads the inventory back at certification. This completes S5. A verifier-changing landing still collects fresh, because its group evidence was produced under the candidate verifier and base-verifier authority refuses it (#501 and #502 refused all five lanes, as designed).
- **Non-isolated fast listing (#503, `vitest-list-v2`).**
  - The fast lane's cases are listed with `--no-isolate`. Execution stays isolated, so a divergent listing fails exact membership closed.
  - A cross-job partition of the isolated listing was proven equivalent first: two parts composed to the same 6,848 cases over 595 files, with no gap or overlap. It was not adopted, because it saves less and adds jobs.
  - Every fresh audit runs `--verify-isolation`, which lists the lane both ways and fails on any file or case difference. The first CI audit passed. In it, the non-isolated listing took 34 s and the isolated listing 179 s.
- **Whole-fast execution (#503).** See the decision above.

Measured lifecycles after all three. Ready means enqueue for a no-preflight landing and the `verify` label for a preflight landing. Runner-minutes are summed job durations, with an amortized fresh audit of 2.5.

| Lifecycle | Diagnostic push | Preflight | Group (+anchor) | Postsubmit | Total + audit | Raw ready→merge |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| #506, no preflight, 1 push | 4.7 | — | 18.4 | 2.4 | 28.0 | 5.1 min |
| #505, preflight, 1 push | 4.9 | 16.4 | 10.2 | 2.4 | 36.4 | 9.1 min |
| #498 before, no preflight, 2 pushes | | | | | 46.6 | 5.8 min (enqueue→merge) |
| #500 before, preflight | | | | | 42.2 | 11.0 min (label→merge) |

The table counts only the landings' own runs. At the baseline's push mix of 4.5 pull-request runs per landing (69.2 runner-min per landing):
- a no-preflight landing costs 4.5 × 4.7 + 18.4 + 2.4 + 2.5 = **44.5 runner-min, −36%**;
- a preflight landing costs **53.6, −23%**;
- before these changes, the no-preflight figure was about 59 (−15%).

Discovery costs:

| Discovery | Before | Now |
| --- | --- | --- |
| Cold, group (#506) | about 280 s per job | 96 s job, 70 s after setup |
| Warm, group admitting the preflight's discovery (#505) | — | 32 s job, 6 s after setup |
| Postsubmit (#505, #506) | — | no discover job: every test suite was credited or admitted |
| Audit | — | 242 s; the isolation proof adds 34 s |

In the no-preflight group, the whole fast lane on four shards takes 111–140 s per shard, which is at least the 96 s discover job, so discovery is no longer on the critical path.

**The 50% target is not met.** No-preflight landings reach −36% at matched push frequency, and preflight landings −23%.
- **Where the remainder goes.** Diagnostic pushes are 21 of the 44.5 runner-min. Fixed job setup is 26–40% of every run.
- **What would close it.** The smallest remaining step is to narrow what an ordinary diagnostic push runs. It makes no claim, so this weakens no guarantee, but it changes developer feedback and is the owner's call.
- **Latency.** The no-preflight path is 5.1 min, at the top of the 3–5 min target. About 1.2 min of it is the gap from the group's completion, through the anchor, to the merge. A preflight adds about 4 min of latency and 8 runner-min against a no-preflight landing, so it is worth requesting only for its diagnosis.

**Not counted against the target**, but separate gains:
- Local throughput: fast listing now takes 26 s instead of 85–107 s.
- Verification correctness:
  - the null-coerced anchor switch;
  - the derive job's shallow-boundary loss;
  - store retries;
  - formatting now judges the candidate;
  - verifier tests run their own code;
  - the C4 recovery boundary;
  - a standing proof of listing equivalence.

**Discovery reuse across landings.** The existing identity keys a whole tree, or a docs-projected tree. Across landings it can therefore reuse only a docs-only change. Finer reuse needs a per-test-file key. If the planner's import closure supplies it, the inventory loses its independence from the planner. If dependencies observed during collection supply it, that is new architecture, and attribution is unclear under a shared, non-isolated module graph. Cold discovery is now off the critical path and costs about 1.6 runner-min per landing. Neither option is justified now. The bounded question below is prepared for the frontier advisor instead of an implementation.

> **Question: is sound per-file discovery reuse across landings worth it?**
>
> Exact case membership compares execution evidence against a canonical inventory collected by `vitest list`. That inventory is deliberately independent of the selective planner. It is admitted only under an identical identity: tree, toolchain, platform, configuration and isolation class, environment, verifier and collection semantics. Across landings the tree changes, so every landing collects cold: one non-isolated fast listing of about 34 s and about 1.6 runner-min per landing, now off the merge group's critical path. Execution stays isolated, and each fresh audit re-proves that the non-isolated listing equals the isolated one.
>
> Consider a per-test-file reuse key built from the dependencies observed during collection: the modules Vite actually loaded, with their blob digests. Answer three questions:
> 1. Which input classes would such a key miss (non-module reads, environment, glob imports that gain files, new files)? Is a periodic full fresh audit an acceptable backstop, or could a missed input certify a wrong inventory before the next audit?
> 2. Can dependencies be attributed soundly to a file under a shared, non-isolated module graph? Or does the scheme force isolated collection, which costs more than it saves at about 600 files?
> 3. At this saving, is any such scheme worth new architecture, compared with leaving discovery cold?

## Diagnostic pushes and initiative close, 2 December 2026

An ordinary diagnostic push certifies nothing, yet it cost about 4.7 runner-min across five jobs plus the anchor, mostly per-job setup, checkout and install. Outside a verifier change, the merge gate job now runs the whole diagnostic population itself (#508). Every check that ran before still runs:
- Biome;
- docs;
- the touched cheap suites, concurrently.

Qualification on a vehicle (#509) found two failures that the consolidation itself caused, and both were fixed before the measurement below:
- **A flaky tooling test.** The tooling suite's vite-node spawn test timed out under the concurrent load. That suite had run on every push regardless of what changed. It now runs only when touched, like every other diagnostic suite, and alone (#510).
- **Lost feedback.** A Biome failure skipped the suites, where separate jobs had reported both. Every diagnostic step now runs after an earlier failure (#511).

A Verifier change, a Minimal delta, a preflight, the merge group and the postsubmit keep their own jobs. A known pre-existing cost: right after a verifier change lands, an open pull request's stale `base.sha` makes its next push a Full verifier-delta run until the branch is rebased (#509 push 2, 22.6 runner-min).

Measured diagnostic pushes, including the anchor:

| Push | Before | After |
| --- | ---: | ---: |
| Successful, arch touched, five suites | 4.7 runner-min, 3:01 to feedback | 2.9 runner-min, 2:45 to feedback |
| Lint failure | — | 1.1 runner-min, 1:00 to feedback |

The target of about 2–2.5 runner-min is met for pushes that do not touch the architecture lane, and missed by about 0.4 for pushes that do. Concurrency stretches each suite: check takes 79 s instead of 34, and arch 96 s instead of 66. The concurrent total is still 98 s, against 153 s serial.

Complete no-preflight lifecycle (#509): group plus anchor 19.0, postsubmit 2.5, raw ready→merge 5.0 min.

At the baseline's push mix of 4.5 pull-request runs per landing (69.2 runner-min):
- **With successful arch-touching pushes** (2.9 each): 13.1 + 19.0 + 2.5 + 2.5 audit = **37.1 runner-min, −46%**.
- **With #509's observed mix of diagnostic pushes** (2.6, 1.1, 2.9), excluding the stale-base Full run: about **33.9, −51%**.
- **Preflight-inclusive**, reported separately (#505's preflight, group and postsubmit with the new push cost): **44.6, −36%**, at 9.1 min raw label→merge.

**The 50% target is met only on the observed push mix, not with a uniform successful-push cost.** The conservative figure is −46%. This is recorded as the outcome rather than redefined.

**The initiative is closed.** Further optimization proceeds alongside product development and does not block it. Candidates, in order:
- narrow the touched-lane envelopes, for example `check:api` on a layout-core change;
- give the merge group's fixed setup (28% of its runner time) the same consolidation;
- cross-landing discovery reuse stays deferred, per the advisor question above.
