# PR3 verification transition

[PR #478](https://github.com/Biskiq/spatial-sketch-editor/pull/478) continues
from `a8fea7323` on `codex/pr3-ci-transition`. Read the PR handoff comment for
the final commit and its hosted runs. The declared base for the bootstrap is
`c758f91e2` (policy epoch 2). PR3 introduces epoch 3. Keep C1–C5 dormant until
their qualification is complete and the owner approves activation.
[Engine contract](engine.md#verifier-changes) · [Activation sequence](slices.md)

## What to review

| Path | Verification |
| --- | --- |
| Postsubmit | Credit only group executions with complete membership. Run misses with fresh discovery, suites and API shards. Structured certification rows drive red-main routing. |
| Safety net and selection | Read the exact base’s successful postsubmit, later failed or cancelled runs and open incidents through base code. Pauses force the affected domain’s full population. Quarantine or unavailable safety-net state sends the group through Full. |
| Selected gate | Run planned suite and API jobs and use the scheduled fast-file subset. The gate requires independent canonical membership and certification under the base verifier. |
| Readiness | The `verify` label event, `ready_for_review` and manual dispatch request preflight. Ordinary PR updates remain diagnostic when enabled. The gate verifies the record’s source, execution and base SHAs. Unrelated labels use a separate concurrency group and check name. |
| Verifier changes | The base manifest detects the change. The base harness runs the fresh Full population over the candidate, and the gate requires successor qualification. After bootstrap, qualification executes the base’s fixed conformance tests against the successor and runs the successor’s full harness. |
| Anchor | Independently derives a certification from the run evidence under the base verifier. Requires complete, digest-verifying claims, equal obligation rows and passing qualification when the verifier changed. |
| Audit dispatch | A main push changing verifier, toolchain or lockfile paths dispatches a fresh Full audit. Branch audit results stay on their own runs. |

`npm run test:harness`, `npx biome ci .` and
`node tools/verify/cli.mjs manifest-check` cover the local gates. Run
`node tools/verify/drill.mjs` to reproduce the incident drill. It runs
postsubmit and red-main from an actual failing merge, consumes the pause in
integration, finds the offending merge with first-parent Git bisect, and
executes the revert. It also exercises contradiction quarantine, admission
refusal A6, integration fallback and promotion decisions. The drill renders
the issue and revert PR under `.harness/drill/`.

## Qualification still needed

- **Before approval** require a successful hosted PR gate at the exact final
  head, including the base-overlay Full population, the qualification job and
  the DB-backed API job. Inspect the branch-dispatched audit certification
  for a complete epoch-3 result, every obligation accounted for and fresh
  isolated evidence.
- **Bootstrap** the current base predates the overlay helper, safety-net,
  conformance suite, anchor and standalone static evidence producers. The
  bootstrap uses the base’s existing matrix, producers and population
  checker, runs the static checks directly, and requires the successor
  harness. Its certification claim is incomplete. The anchor reports base
  support unavailable. Treat both outcomes as bootstrap evidence only.
- **Queue and main** the queue is needed to observe a hosted merge-group
  run. A push to main is needed for the first hosted postsubmit using this
  workflow and for the audit-dispatch trigger. Inspect the resulting
  postsubmit and audit records and verify the actual merge commit is the
  certified head.
- **Before C1 or C3** rehearse an operational safety net and selected group
  against a base with PR3 tooling. Also rehearse a later verifier-changing
  candidate through base-overlay Full, independent conformance and anchor
  re-derivation. Validate required-check behavior for the intended PR and
  queue paths before changing the ruleset.
- **Before C2, C4 or C5** follow the owner activation sequence and collect
  the corresponding live promotion, incident and readiness evidence. The
  scratch drill uses a local GitHub API double and renders incident messages.

No hosting or ruleset changes are part of this PR.
