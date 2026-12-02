# Merge-gate tooling

The classifier, the suite contract, the evidence checker and the gate are the
only contract here.

- `plan.mjs` classifies the tested delta as Minimal (eligible Markdown and
  styles) or Full, and publishes the profile and job flags. It never narrows a
  Full population by path: the base verifier's plan does. Merge groups, pushes
  and manual dispatch are Full. Invalid events, checkouts and deltas fail the
  gate.
- `suites.mjs` is the suite contract. A suite is `command`, `vitest` or `tap`.
  `group` lets homogeneous short suites share one checkout and install; each
  suite still runs through its own producer and the evidence checker still
  requires its own manifest.
- `matrix.mjs` turns the profile into the workflow matrix and writes
  `.harness/plan.json`, the exact suite and lane population the final merge-gate
  job enforces.
- `discover.mjs` writes the canonical population for one lane
  (`fast`, `arch`, `heavy`, `cohort`, `complete`). Files come from Vitest's own
  project resolution. Full certification runs `--cases` for the four execution
  lanes, which writes both the case inventory and its files-only sibling
  (`--files-out`) from one collection. The fast lane's cases are listed without
  per-file isolation (execution stays isolated); the fresh audit passes
  `--verify-isolation`, which also lists it isolated and fails on any
  difference.
- `shard.mjs` replaces positional `--shard` with longest-first placement over
  per-file history (`shard-history.json`). A cold file gets its lane's cohort
  median. `--verify` proves the shard files partition the canonical set exactly.
- `run-suite.mjs` runs one suite and writes a manifest: exact case IDs,
  per-file body and collect-and-environment seconds, skip/todo counts, runner
  OS/arch. A Vitest report is kept even when the suite fails. The TAP lane
  refuses any skip.
- `run-group.mjs` runs one matrix job's suites. A pull request runs all of them
  and reports the first failure; a merge group stops at the first hard failure.
  The suite matrix also sets `fail-fast` for merge groups, and
  `cancel-run.mjs` cancels the rest of the run through the Actions API.
- `check-manifest.mjs` fails closed: every required suite must have a manifest,
  every canonical file exactly once, zero skips/todos/cancellations, and the
  lane discoveries must partition `discover.complete.json`. On Full, the union
  of executed case IDs must equal the canonical case inventory with exact
  multiplicity; a missing or malformed inventory fails. Inactive lanes (Heavy
  or API when the plan says so) still own their discovery files but must have
  no manifest. The API lane must have exactly the three declared shards, each
  covering exactly its runner's files, with a complete and consistent TAP
  summary and more than zero tests.
- `gate.mjs` requires `success` from every job the profile implies. The gate job
  runs the evidence checker before the job-level gate, so a missing artifact,
  dropped shard or membership mismatch fails the single required status. A
  missing, skipped, cancelled or failed job fails; a merge group must be Full.
- `check-docs.mjs` resolves documentation links and written paths.
- `api-shards.mjs` and `run-api-shards.mjs` run the DB lane in three isolated
  shards from one migrated template; the core shard starts empty so migrations
  run from scratch.

## Evidence

Every suite job uploads its evidence directory as a GitHub Actions artifact
(first-party `actions/upload-artifact`). The final `merge gate` job downloads
them all, regenerates the plan from the prepare outputs and runs the checker
before the job-level gate. A missing artifact is a failure, so an upload
problem can never read green.

Manifests are schema-versioned JSON. `bodyMs` is the sum of assertion durations;
`collectAndEnvironmentMs` is the file window minus that sum, because Vitest
reports no finer split. `history.mjs` folds the manifests into
`shard-history.json`, the per-file timing the shard planner reads; a file absent
from history is cold and gets its lane's cohort median.

The final `merge gate` job downloads every suite artifact, runs the population
check and then requires the expected job results. Keeping both in one job saves
a checkout and an executor without weakening either check: a failed population
check fails the required status directly.

## Profiles

Minimal covers Markdown in `docs/` (except `docs/README.md`), `broad-research/`
and `README.md`, regular CSS edits and additions, and Svelte edits proven
style-only. Every other delta is Full, and a merge group is always Full. What a
Full run executes depends on the event:

- A diagnostic push runs its cheap lanes when touched, and the harness controls
  only when it touches `tools/`, `.github/` or the dependency set.
  Outside a verifier change, Biome, docs and the touched suites share the merge
  gate job. When selected, tooling and architecture each run alone on that
  runner. The remaining checks run concurrently via `run-group.mjs --parallel 1`.
  A push costs two jobs instead of one per suite. After successful diagnostics,
  the final step requests preflight for the current commit and blocks queue entry.
- A readiness preflight (`verify` label or ready-for-review) and a merge group
  run the base verifier's selective plan (`integration --purpose preflight` or
  `integration`). The group replans the whole manifest on its own tree and
  admits only identity-bound evidence. With readiness enabled, the required
  `merge gate` check permits queue entry for an implementation PR after this
  preflight passes for the current head. Apply `verify` at closeout, or mark
  the draft ready for review. A new push invalidates the prior result and clears
  the label. Reapply the label to verify the new head. Minimal and verifier
  changes retain their respective Minimal and fresh Full paths.
- Selected fast work runs the whole lane in a preflight and a group alike;
  partial fast evidence is never credited downstream (fast reuse and
  postsubmit both need complete membership), so a subset only moved the
  whole-lane run to the push.
- A planner fallback, a verifier change, readiness off, or a base that cannot
  plan, runs the Full matrix.

## Shared-isolation cohort

`apps/editor/tests/helpers/isolation-cohort.ts` names the audited files that run
with one module graph (`isolate: false`, `singleFork`, shuffled with a logged
seed). Admission requires: node environment; no global mock, fake timer or
working-directory change; passes shared in two shuffled orders. A shared-mode
failure is rerun isolated to classify it, and order dependence evicts the file.
Mounted routes stay isolated. The fast lane excludes exactly the cohort files and
the cohort suite runs inside the arch job, so every file still runs once without
a second checkout; `discover complete` proves the cross-lane partition. `node --test tools/harness/cohort-order.test.mjs` plants an
order-dependent pair and proves shared mode fails it while isolation passes.

## Local admission

`node tools/admission/service.mjs` holds the machine budget: max(1, cores − 2)
CPU slots, with max(3 GiB, 25% of RAM) reserved for interactive work; the
admission budget is the remainder, and memory is estimated per worker (1 GiB
pure, 2 GiB mounted/compiler, 3 GiB DB/build). The client starts it detached on
an owner-only Unix socket under a startup lock, so concurrent worktrees start
exactly one service. A lease is the acquiring connection: a client that dies
returns its capacity, and cancellation forwards the signal and waits for Vitest
to exit before releasing. Use:

```sh
npm run test:admitted -- run --mode fast
```

The wrapper passes the granted slot count to Vitest as `--maxWorkers`. A request
that does not fit queues; a request larger than the budget is refused rather
than overcommitting. `npm run harness:admission` is the conformance test.

## Merge queue

A merge group cancels its matrix siblings on the first hard failure and the
failing job cancels the rest of the run through the Actions API. A pull request
keeps every diagnostic. The merge-group `verifier anchor` status links to a
summary of jobs and steps with recorded failures, with separate lists for
cancelled jobs and a downstream gate failure. Open the linked producer job
for case details and a focused reproduction.

The owner activates the prepared ruleset `.github/rulesets/main-branch.json`.
It permits merge commits and sets the queue
method to `MERGE` to preserve packet history and blame-ignore SHAs, with one
entry per batch, `ALLGREEN`, three concurrent builds and a 60-minute check
response timeout. Apply or restore it with:

```sh
gh api --method PUT repos/Biskiq/spatial-sketch-editor/rulesets/22803329 \
  --input .github/rulesets/main-branch.json
```

### Activation switches

Repository variables switch each capability on; [`activation.mjs`](../verify/activation.mjs)
is the registry. Unsetting one restores the stronger behaviour it replaced, so
each is also the rollback.

| Variable                     | Live value                                | Off restores                                        |
| ---------------------------- | ----------------------------------------- | --------------------------------------------------- |
| `VERIFY_READINESS`           | `1` (C5)                                  | Every non-Minimal push runs a Full certification    |
| `VERIFY_DISCOVERY_ADMISSION` | `1`                                       | Every boundary collects canonical discovery fresh   |
| `VERIFY_FAST_REUSE`          | `1` (B1)                                  | Every merge group runs its fast shards fresh        |
| `VERIFY_INTEGRATION_DOMAINS` | `editor,packages,checks,tooling,api` (C1) | Every merge group runs Full                         |
| `VERIFY_PROMOTION_BINDING`   | `1` (C2a)                                 | Postsubmit does not bind the promotion decision     |
| `VERIFY_RED_MAIN_AUTOMATION` | `1` (C4)                                  | A red main is routed; the owner prepares the revert |

C2b, the hosting gate, is deferred until a production host is chosen. That
host must deploy only a main commit whose `postsubmit certification` passed.

C4 stops at an intentional, human-authorized recovery boundary. A consequential
red main opens its issue, pauses its domains, pushes a `revert/<sha>` branch,
dispatches the merge gate on it and comments a ready-to-open PR link. A person
opens the PR and queues it. Actions cannot create or approve pull requests in
this repository, and C4 does not change that.

### Verifier anchor

The ruleset requires two GitHub Actions checks: `merge gate` and
`verifier anchor`. The anchor re-derives the gate's certification with the
declared base's verifier, plus the successor qualification when the candidate
changes the verifier, and fails on any disagreement.

- **Landing authority.** The merge-group anchor runs from main's YAML on
  `workflow_run` once every group's gate completes, is never cancelled, and
  fails when the group made no certification claim. A derive job without write
  permission re-derives the claim, and a report job that runs no candidate code
  posts `verifier anchor` as a commit status on the group commit. It takes the
  base from the group commit's first parent and requires the queue branch to
  name the same base. Because `workflow_run` always uses the default branch's
  YAML, a change to this anchor takes effect for the groups after it lands.
- **Pull requests.** Both the gate and the anchor are required for queue entry.
  The anchor runs on open, push, reopen and ready-for-review. On a diagnostic
  push with an unchanged verifier, the anchor passes immediately and the gate
  reports whether the head still needs preflight. The `verify` label runs the
  existing preflight in the gate. The group's admission rechecks any reusable
  evidence against its own identity. An unrelated label runs no job in either
  workflow.
- **Residual risk.** This is a repository ruleset on GitHub Free. GitHub runs
  the candidate's own `verifier-anchor.yml` and `merge-gate.yml`, on the pull
  request and in the merge group. A candidate that edits that YAML can make
  either required check report success. The anchor runs the base's verifier
  code, but it is not equivalent to an organization ruleset's required workflow
  sourced from the default branch, and this repository does not use one.
- **Owner review.** Every path in `verifierPaths`
  ([`tools/verify/obligations.json`](../verify/obligations.json)) makes a
  verifier change, both workflow files included. A verifier change runs
  base-overlay Full and successor qualification. The owner reviews it before it
  is enqueued, and an agent enqueues it only on the owner's explicit approval.

The native golden job is folded into the regular jobs: the fast lane asserts
Linux x64 and runs the geometry corpus, the grouped checks run
`check:geometry-core`, and the arch lane runs the geometry boundary. Add a
distinct platform obligation for any new native backend or ABI.
