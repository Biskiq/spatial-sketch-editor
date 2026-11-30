# Review handoff for PR #468

**Research closed, 30 November 2026.** The [plan](proposal.md) is ready for independent review before any slice is implemented. The PR stays proposal-only: no workflow, ruleset, hosting setting, dependency or test changes here.

Provenance:

- Product snapshot: `97a5960a9aa4af3fd6333d3955f5c5aca91ca9e5`.
- First audit: commit `08efb05a0`.
- Interrupted checkpoint: commit `8b3b9517e`.

Since the checkpoint, the research has:

- chosen the integration policy;
- replaced the fractional capacity model with a discrete per-pair replay;
- measured hosted setup per lane, push-diagnostic latency and Vercel promotion timing;
- run catalog canaries against the native-form fold and timed the P23B.11 duplicate builds;
- probed Nx 24.1.0 against the vendor's claims, and reversed the draft's Bazel adoption into a conditional backend.

## What the reviewer must challenge

| Claim | Where | How to falsify it |
| --- | --- | --- |
| 15/18 integrations find every required receipt on the identical candidate | [Replay](frontier.md#discrete-replay-of-the-18-integrations) | The hit rule depends on the preflight running the same plan on the same tree. Check against [pairs](measurements.md#paired-runs-and-candidate-selection) whether stacked or rebased PRs (#464, #457, #456, #450, #449) had other required inputs. History readers, generated files and base-dependent tests are examples. |
| Integration median 38 s on hosted runners | Replay | The floor is the measured Minimal median: prepare plus join with no lanes. Receipt lookup and manifest validation must fit inside prepare. A larger artifact download moves the median. |
| One preflight per landing | [Policy](proposal.md#integration-policy) | Slice 3's shadow count. Each extra preflight costs ~635.5 runner-s. |
| Consequential classes are safe under the selection rules | [Guarantees](proposal.md#guarantees-by-path) | Look for a consequential test that reads outside its workspace envelope (filesystem, git, network, generated files). The arch lane and the history reader are known; anything else breaks the rule. |
| Bound promotion costs +14.5 s median | Replay | The model sets postsubmit wall against measured Vercel time. Vercel warns its Deployment Checks can race with GitHub rulesets. |
| Nx would replace little that the plan needs | [Engine decision](engine.md#adoption-decision) | Find a stage-1 component that open-source Nx would replace with less code and an equivalent correctness argument. Or show that Ultracache's recordings can be verified without an Nx Cloud account. |
| No warm capacity | [Proposal](proposal.md#what-the-replay-predicts) | Show a cheaper standing configuration than one runner per window, e.g. warm only between enqueue and merge, that still beats hosted p95. |
| Suite cuts keep their protection | [Suite](suite.md#first-deletion-and-consolidation-changes) | Re-run each *demonstrated* row's mutant and canaries on the current main before slice 0 lands. |

## Evidence limits

- **Look-ahead bias.** The replay's file selection uses a static graph of the audit tip.
- **Per-file weights.** One Full run's bodies, plus collection spread evenly across files.
- **DB partition.** The three-way timing is assumed, not measured.
- **Local probes.** The Bazel and Nx probes ran on a loaded Mac, on small scopes. Ultracache, Nx Cloud Workers, Buildbarn and Render were not exercised.
- **Unmeasured.** End-user escapes, consequential miss rates and author readiness behaviour.

## Reproduction and workspace

The [probe notebook](probe-notebook.md) holds every script. On the original Mac, raw Actions data and earlier replays are under `/tmp/biskiq-radical-ci`. Cohort, mutation and Bazel material is under `/tmp/biskiq-v2`, with the disposable lab checkout at `/tmp/biskiq-v2/lab`. Temporary locations may expire; the PR is the durable record.

After experiments the lab's tracked tree was clean. The Nx worktree, its `~/.nx` cache and the daemon were removed. No measurement process is running.
