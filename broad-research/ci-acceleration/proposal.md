# Verification engineering plan — interrupted research checkpoint

**Status, 30 November 2026:** the original CI audit is complete. The expanded implementation plan is in progress. The owner requested a handoff before the integration policy, migration slices and acceptance criteria had been reconciled into a final plan. Treat the new documents as research and draft design.

**Start with the [researcher handoff](handoff.md).**

| Read | What it contains |
| --- | --- |
| [Original proposal](initial-proposal.md) and [100-run measurements](measurements.md) | Accepted research foundation, original trigger-policy alternatives, run ledger and assumptions. |
| [Suite decisions](suite.md) and [population ledger](population.md) | Family-level dispositions, proposed removals and successors, and measured populations. |
| [Execution contract draft](engine.md) | Bazel/REAPI adoption decision, integration points, graph, identity, evidence and multi-worktree execution. |
| [Experiments and frontier](frontier.md) | Measured isolation, consolidation, mutation and cache experiments, followed by a conditional performance model. |
| [Probe notebook](probe-notebook.md) | Source for the new disposable probes and compact results for reproduction. |

PR #468 remains proposal-only. Production infrastructure, live repository rules and the product suite are unchanged.
