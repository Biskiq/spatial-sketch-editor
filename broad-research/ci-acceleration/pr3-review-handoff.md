# PR3 review handoff: CI transition and production certification

Scope: S5, S3, S6, S7 only, in that dependency order. S10 is out of scope. The
implementation merges with every **gate-changing** switch at today's default.
Postsubmit certification, the daily audit and red-main routing are additive and
go live on merge; they weaken nothing.

- Base: `origin/main` at `c758f91e2` (PR #477, B1 active under policy epoch 2).
- Branch: `codex/pr3-ci-transition`.
- PR: [#478](https://github.com/Biskiq/spatial-sketch-editor/pull/478).
- Functional head: `290ae0bb5` (the workflow and documentation follow in
  separate commits; this document is the review package).
- Policy epoch: **3**. Verifier paths changed, so every epoch-2 receipt is a
  miss by design rather than by accident.

## What is new

`tools/verify/` gains the lifecycle the control plane was missing:

| Module | Responsibility |
| --- | --- |
| `postsubmit.mjs` | plan, misses from the group's executions and admitted receipts, certification of the merge commit |
| `audit.mjs` | fresh, fully isolated Full plan and certification; refuses reused, foreign-run, pre-plan and non-isolated evidence |
| `redmain.mjs` | failure classification, first-parent bisect, domain pause, issue and revert-PR rendering, key-family quarantine |
| `readiness.mjs` | per-SHA preflight decision: `requested`, `trigger`, `mode`, selected suites, diagnostic gate |
| `integration.mjs` | plan-driven population, forced-Full complement, explicit deferral, selected-domain certification |
| `promotion.mjs` | production promotion decision bound to a complete postsubmit and a deployment binding |
| `anchor.mjs` | independent re-derivation of a claimed certification with main's code |
| `activation.mjs` | the switch table, live-on-merge list and enabled domains |
| `collect.mjs` | evidence collection shared by the three certifications |
| `drill.mjs` | the scratch drill: accounting, manifest refusals, routing, audit freshness |
| `conformance.test.mjs` | fixed known-good/known-bad fixtures the successor verifier must admit or refuse |

The CLI exposes `postsubmit`, `audit`, `integration`, `certify`, `readiness`,
`red-main`, `promotion`, `anchor` and `activation`. `audit` no longer exits 2.

`tools/verify/drill.mjs` is the scratch drill. It needs no runner, repository or
network access:

```
node tools/verify/drill.mjs
```

## The lifecycle

```
pull request      readiness → plan → static + Lean matrix → population check → claim
merge group       admission → integration plan → Full/selected matrix → gate → claim
push to main      postsubmit: certify every obligation for the merge commit
schedule/dispatch audit: fresh, isolated, Full, its own canonical discovery
any red           red-main: issue + domain pause + bisect + revert plan
anchor            re-derive the claim with main's code (separate workflow)
```

The **single required status stays `merge gate`**. The anchor is a second
workflow only because a ruleset requires a workflow, not a job; it is not
required until C3.

## Implemented, tested, live on merge, dormant

| Behaviour | Implemented | Tested | Live on merge | Dormant |
| --- | --- | --- | --- | --- |
| Postsubmit certification of the merge commit | yes | harness + local plan | yes | — |
| Fresh isolated daily audit | yes | harness + hosted dispatch | yes | — |
| Red-main route (issue, pause, bisect, revert plan) | yes | harness + drill | routing; issue on red main | automatic revert (C4) |
| Readiness preflight | yes | harness | — | `VERIFY_READINESS=1` (C5) |
| Selective integration **certification** | yes | harness | — | `VERIFY_INTEGRATION_DOMAINS` (C1) |
| Promotion binding | decision logic + docs | harness | — | `VERIFY_PROMOTION_BINDING=1` + hosting (C2) |
| Verifier anchor workflow | yes | hosted PR run | runs unrequired | ruleset entry (C3) |
| Legacy removal | no (by design) | — | — | after activation |

The matrix follows the **planner's** population. When the planner falls back
to Full (verifier paths, configuration, deletions, unresolved imports,
unavailable bytes), `prepare` forces the Full profile, so the run certifies the
population its plan demands instead of producing an honest but empty claim.
This is engine rule 2's fresh Full fallback for the job set; the anchor workflow
supplies the same requirement under main's code.

Two deliberate deviations, stated plainly:

1. **Selective integration changes certification, not the executed job set.**
   Enabling a domain makes the gate claim the plan's selected population and
   defer the rest explicitly; the matrix still schedules every suite. Narrowing
   execution is a separate, measurable step and is not part of a dormant C1.
2. **`render.yaml` is not edited.** Writing `autoDeployTrigger: checksPass`
   there would activate C2 on merge, which is a live hosting change. The exact
   line and order are in the activation runbook below.

## Preserved guarantees

- **Base-verifier authority.** `admit`, `integration`, `promotion` and `anchor`
  load policy from the declared base commit, never from the candidate. The
  anchor workflow waits for the gate's artifact and re-derives the plan and the
  claim with main's code.
- **B1 architecture unchanged.** Same admission record, receipt shape, shadow
  comparison and refusal corpus. `VERIFY_DISCOVERY_ADMISSION` and
  `VERIFY_FAST_REUSE` still default off; the acceptance was B1's, not PR3's.
- **Consequential envelopes, exact membership, zero skips.** The population
  check still requires every required suite, every shard exactly once, every
  case passed, no skips or todos, and a nonzero command exit fails.
- **Fail closed.** A missing manifest, unreadable admission, planner error or
  absent merge-group run is a failure, never a green status.
- **S5 before C1 by data.** `integrationPlan` calls `safetyNetOperational`; with
  no complete postsubmit certification on main it returns Full with
  `code: S5-not-operational`. There is no switch that can bypass this.
- **No new dependencies.** First-party GitHub actions only; no npm change.
- **Static producers are evidence.** `npm run test:tooling` and `docs-check` run
  in the static job and in `audit-static`, with their own canonical discovery
  and sealed receipts. They are required suites, not lint-adjacent scripts, so
  complete accounting can prove them. Before this change the docs check wrote
  no manifest at all.

## Evidence

### Local

| Check | Result |
| --- | --- |
| `npm run test:harness` | 202 tests, **201 pass, 0 fail**, 1 pre-existing skip |
| `npx biome ci .` | clean |
| `node tools/verify/cli.mjs manifest-check` | 28 obligations, 659 owned files, 14 suites, epoch 3 |
| `node tools/verify/drill.mjs` | **9/9 checks passed** |
| `npm run check:docs` | passes and now produces a manifest |

The harness total moved from 148 (pre-PR1 baseline) to 202 because every PR3
module has its own negative controls.

### Drill output

```
PASS  the manifest declares a complete, mapped population — 28 obligations, 14 suites
PASS  complete accounting cannot ignore an obligation — 28 missing obligations refused
PASS  the manifest cannot drop a producer — editor.arch has no producer
PASS  the manifest cannot name an undeclared producer lane — editor.arch names unknown producer lane ghost
PASS  a consequential failure routes to issue, pause, bisect and revert — editor paused; revert revert/bbbbbbbbbbbb
PASS  a recoverable failure waits for a fix forward — fix forward until ...
PASS  the audit plan is fresh and isolated — 28 obligations, 4 fast shards
PASS  the audit refuses a shared execution — shared execution refused
PASS  the audit refuses another run and admitted receipts — foreign run and admitted receipts refused
```

The drill writes `.harness/drill/{red-main-consequential.json,issue.md,audit-plan.json}`
so the rendered issue and revert plan can be read without rerunning it.

### Hosted

| Run | Purpose | Result |
| --- | --- | --- |
| [PR #478 merge gate (46578752130)](https://github.com/Biskiq/spatial-sketch-editor/actions/runs/46578752130) | Full population: 4 fast shards, arch, heavy, checks, build, API | **success**; the required status is the population check |
| [PR #478 merge gate, Lean (46574432548)](https://github.com/Biskiq/spatial-sketch-editor/actions/runs/46574432548) | an earlier head that did not touch verifier paths | success, Lean population |
| [audit dispatch (46578771061)](https://github.com/Biskiq/spatial-sketch-editor/actions/runs/46578771061) | fresh, isolated **Full** certification with its own discovery | **complete, 28/28 satisfied**, policy epoch 3, 19 executions, 5 sealed discoveries |
| `verifier-anchor` on PR #478 | the anchor waits for the claim; main has no anchor command yet | skipped with an explicit message, as designed |
| merge group | Full certification of the batch | happens after approval, in the queue |
| push to main | postsubmit certification | happens after merge; it is the postsubmit trigger |

Postsubmit and the merge-group path cannot be observed before merge: the first
push to main is what runs postsubmit, and the queue is what creates a merge
group. The review therefore relies on the modules' harness tests, the local
postsubmit plan, and this PR's gate run. A reviewer who wants a hosted
postsubmit before merge must merge a rehearsal PR; that is an owner decision.

### Why this PR's own claim is incomplete, and why that is correct

PR3 changes verifier paths. The gate emits its claim **under main's verifier**
(policy epoch 2), which cannot validate discovery identities sealed by the
candidate verifier. The result is an honest `incomplete` claim even though the
population check is green and the candidate's own accounting is complete
(`accounting.json`: 28 rows, `ok: true`).

That is engine rule 1 working: a candidate is never certified by a verifier it
changes. The same run's audit — which uses the candidate verifier and is not a
merge decision — is **complete**: `28/28 satisfied`, epoch 3, five sealed
discoveries, nineteen isolated executions. The machinery is sound; the
incompleteness is the verifier boundary, not a failure to account. Rule 2's separate path — Full under main's verifier plus the successor
conformance suite — is only partly in this PR: the conformance suite and the
anchor workflow exist, but the "Full under main's verifier" run is the
dispatched audit, which executes the candidate's code. **This is the main open
guarantee question for the reviewer.** It does not weaken any PR1/B1 guarantee,
and it is why C3 must not be activated until the verifier-change path is
reviewed and completed.

## Activation runbook (owner only, after this PR merges and its evidence passes)

Every item is independent. Set one, observe one, roll back if it misbehaves.
`node tools/verify/cli.mjs activation` prints the live picture and writes
`.harness/verify/activation.json`.

### C1 — selective integration, per domain

```bash
gh variable set VERIFY_INTEGRATION_DOMAINS --body "editor"
# verify
node tools/verify/cli.mjs activation          # integration ON, domains editor
# on the next merge group, read the artifacts
gh run download <run> --name verify-admission --dir .harness/verify
node -e "console.log(require('./.harness/verify/integration-plan.json').mode)"  # selected
```

Watch `selected`, `forcedFull` and `deferred` in `integration-plan.json`: the
deferred set must equal the plan's declared deferral exactly
(`integration --certify` fails otherwise). Add the next domain only after a
green selective run. **Rollback:** `gh variable delete VERIFY_INTEGRATION_DOMAINS`
(or set the remaining domains). The next merge group is Full again. If main is
red, C1 is paused automatically because `integrationPlan` refuses a paused
domain.

### C2 — production promotion

1. Deploy once so Vercel/Render see the workflow.
2. Vercel: Project → Settings → Git → Deployment Checks → add **Merge gate**
   (the postsubmit job) with "Block production deployment".
3. Render: in `render.yaml`, under the service, set
   `autoDeployTrigger: checksPass` (the line is intentionally absent today).
4. `gh variable set VERIFY_PROMOTION_BINDING --body 1` so
   `promotionDecision` can require a complete postsubmit.

**Rollback:** remove the Vercel check, revert the `render.yaml` line, delete the
variable. In that order, so a deployment is never blocked by a check that no
longer exists. Vercel's force-promote remains owner-only: document it in the
project, do not automate it.

### C3 — verifier anchor

Add the **Verifier anchor** workflow to the ruleset's required workflows for
`main`, with `pull_request` and `merge_group`. The workflow is already green and
unrequired, so this is a pure settings change. **Rollback:** remove the ruleset
entry; the workflow keeps running unrequired.

Do not add the ruleset entry while the workflow's wait step cannot see the gate
run. The wait is bounded (110 × 15 s) and fails closed on timeout; a slow queue
would report a failure, not a false pass.

### C4 — automatic revert

`gh variable set VERIFY_RED_MAIN_AUTOMATION --body 1`, and change
`permissions.contents` in `merge-gate.yml` from `read` to `write` (the revert
pushes a branch). **Rollback:** delete the variable; set `contents: read` again.
The issue is still opened and the domain is still paused either way; only the
automated branch/PR disappears.

### C5 — readiness trigger

```bash
gh variable set VERIFY_READINESS --body 1
```

Then a push runs the diagnostic population; `verify` label or
`ready_for_review` runs the preflight. **Rollback:** delete the variable. The
label is cleared on `synchronize` either way.

### Full PR rollback

Revert the merge commit. Postsubmit and the audit stop with it; nothing in
hosting or the ruleset changes, because nothing was activated. If C1–C5 were
activated first, roll those back in reverse order, then revert.

## Legacy removal (after activation, not in this PR)

The profile classifier, the hard-coded Lean matrix, the standalone `api` job,
the `EXPECTED` profile table and PR2's shadow comparison are deleted **only**
after the corresponding switch has run green and the owner accepted it. Until
then both paths are live and the Full fallback is `verify audit`. This is why
the PR does not shrink the workflow.

## Negative controls and falsifiers for the reviewer

1. **Complete accounting.** Delete one suite's manifest from a run's artifacts;
   `merge gate` fails naming the suite. The drill reproduces the same refusal
   without a runner.
2. **Isolation.** Dispatch an audit with `EVIDENCE_ISOLATION` unset; the audit
   certification fails "did not run fully isolated".
3. **Freshness.** Point the audit at a previous run's evidence; it fails
   "came from another run" / "was admitted, not collected".
4. **S5 ordering.** Enable `VERIFY_INTEGRATION_DOMAINS` while main has no
   complete postsubmit; `integration-plan.json` is `mode: full`,
   `code: S5-not-operational`. No setting bypasses this.
5. **Producerless obligation.** Remove an obligation's `producers` and run
   `manifest-check`; it fails "has no producer" rather than deferring the
   failure to a postsubmit that can never complete.
6. **Anchor.** Change a claimed certification's digest; the anchor workflow
   fails. Before C3 it is unrequired, so a failure is evidence, not a block.
7. **Base authority.** Change `tools/verify` in the candidate; the gate's
   admission and the anchor still execute the base copy (visible in the run log
   as the `base-verifier`/`anchor-base` worktree).

## Open questions for the review

- **Verifier-change Full run.** Rule 2 asks for the fresh Full fallback *under
  main's verifier*. The anchor re-derives the claim and runs the conformance
  suite with main's code, but the executed population still runs the
  candidate's harness. Closing this needs a job that checks out the base, copies
  the candidate tree into it, and runs the suites with base tooling — a
  contained follow-up, not a dormant switch. Until then, a verifier-changing
  PR's claim is incomplete by design (see above), and C3 stays off.
- **Anchor wait semantics.** A required anchor that waits for the gate creates
  a second check on the same SHA. The bounded wait and fail-closed timeout are
  deliberate; the reviewer should confirm the ruleset behaviour at C3.
- **Selective certification without selective execution.** See the deviation
  above. If the owner wants C1 to reduce job count, the next step is to make
  `matrix.mjs` accept the integration plan's `requiredSuites` and to teach the
  population check about unscheduled lanes. That is measurable and should be
  its own change.
