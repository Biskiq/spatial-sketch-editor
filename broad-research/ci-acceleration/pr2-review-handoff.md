# PR2 review handoff: incremental verification engine

Scope: S2, S4, S9b only. PR1 (#469) is merged. This branch does **not** activate
the planner, change the required status, or begin PR3. Exact-tree fast reuse is
implemented but remains shadow because owner approval point B1 is not given; the
fresh fast job still runs and the comparison is recorded.

Base: `origin/main` at `b25f63fd9`. Branch: `codex/incremental-verification-pr2`.
Functional integration head: `9e7640ec73243aac1d191931a49deb0d25576f65`.
The handoff/measurement documentation follows in a separate documentation commit;
the functional head above is the review target. Hosted Full run `46539813943`
was executed at `028ba6911`; the follow-up only tightens the A5 comparison and
the synthetic tree-refusal test.

## Closeout

All five follow-up findings are resolved at `9e7640ec7`. The focused PR2
closeout is complete: exact-tree reuse remains shadow, B1 is not activated, and
no planner or gate semantics changed. Hosted Full `46539813943` exercised the
actual API, producer, sealing and accounting path; local harness and Biome checks
pass. Discovery reuse and the advisor refinements below are activation work for
PR3, not additional PR2 implementation.

## What is new

`tools/verify/` is the control plane:

- `canonical.mjs`, `snapshot.mjs`, `manifest.mjs`, `computations.mjs` — canonical
  JSON, tree/projected-tree identities, obligation manifest validation,
  computation identities and doc projection.
- `obligations.json` — 28 obligations, 659 owned test files, 14 suites, policy
  epoch 1. Every harness suite is mapped; every current test is owned once.
- `records.mjs` — obligation, receipt-part, receipt and certification records.
  Obligation, computation and certification identities stay separate.
- `store.mjs`, `zip.mjs` — local store for adversarial tests and a read-only
  GitHub artifact store with digest verification and a pure-JS ZIP reader. No new
  npm dependency.
- `admission.mjs` — A1–A7. Receipts are claims; the verifier recomputes the
  candidate computation, exact inventory, freshness and integrity.
- `discovery.mjs` — canonical discovery sealed by lane, tree or docs projection,
  verifier and collection semantics. Raw discovery is never an exact-case
  inventory.
- `planner.mjs` — envelope + explicit edges + reverse closure, with Full
  fallbacks for lockfile, config, harness, delete, rename, unresolved dynamic
  import, unresolved local dependency, unsupported syntax, unavailable source
  bytes and empty delta. Every changed file must be owned.
- `reuse.mjs` — shadow fast reuse and exact comparison with the fresh job.
- `accounting.mjs` — every manifest obligation is satisfied by an admitted
  receipt, a verified fresh execution, or a declared trigger; a raw receipt or a
  manifest file name is not evidence. Integration defers an unselected
  complement explicitly; postsubmit has no complement.
- `cli.mjs` — `manifest-check|plan|explain|run|seal|discovery-seal|shadow-reuse|shadow-compare|account|policy`. `audit` is deliberately reserved for PR3 (exit 2).
- `testkit.mjs`, `*.test.mjs`, `fixtures/historical.json` — adversarial and T2
  evidence.
- `fetch-historical.mjs`, `measure-pr2.mjs` — evidence builders, not gate steps.

Local admission (`tools/admission/`) is hardened:

- A lease survives a killed wrapper until the spawned worker exits.
- The service attaches the worker PID plus a process-start token, so PID reuse
  does not hold capacity.
- A journal recovers live orphans after a service restart; a clean restart drops
  dead ones.
- An explicit release while the worker is alive is deferred to orphan tracking.
- Cancellation waits for child exit and force-kills a stuck child after the grace
  period before releasing.

## Admission invariants (A1–A7)

| Invariant | Enforcement |
| --- | --- |
| A1 trusted producer | merge-gate workflow, successful run, repository/head match, admitted event, authorized dispatch, attempt/run/source-head equality, separate non-empty execution head |
| A2 admitted verifier | producer verifier recomputed at the producing head, equality with current verifier and policy epoch, receipt verifier equality; main-policy failure is A2, never a candidate fallback |
| A3 exact computation | recomputed from candidate entries, manifest, toolchain, runner, executor, isolation and execution-bound declared inputs; missing required inputs refuse; field-for-field canonical equality |
| A4 complete population | exact-case inventory from sealed discovery; missing/extra/duplicate/skipped/todo cases, file-only evidence, repeated shards and non-zero commands refused |
| A5 freshness | device never admitted; service requires whole tree; history requires declared ledger equality; docs projection allowed only when declared |
| A6 integrity | receipt and part digests, receipt recomposition, quarantine lookup |
| A7 fail closed | any lookup, parse or verification exception becomes a miss |

The adversarial corpus has one positive control and at least one refusal per
invariant, including fork, foreign repo, failed run, unauthorized dispatch,
changed verifier, changed tree, docs difference on projected vs full obligations,
missing/extra/skip cases, file-only, failed command, device, tampered records,
quarantine and store exceptions.

## Discovery and reuse

Discovery is a computation whose answer is reusable under the same lane,
tree/projection, verifier and collection semantics. `sealDiscovery` writes a
record; `admittedDiscovery` verifies it and refuses a raw record or a file-only
record for exact-case admission. The fast lane uses `docs-v1`; service/device
lanes use the whole tree; history uses the declared ledger plus projection.

Shadow reuse fetches the PR's fast receipt parts from Actions artifacts, admits
them against the group's expected computation and sealed group discovery, then
compares the reused case map with the fresh fast manifests. Any miss, refusal,
store error or malformed artifact leaves the fresh job in charge. The gate never
consumes the reuse decision. The group's source identity is the non-base parent
from `merge_group.base_sha`; the synthetic execution head is separate, and the
record keeps both.

## Remaining findings resolved in this head

1. **A3/A5 history authority.** Admission resolves the candidate's required
   history inputs independently at the trusted policy base and compares them
   with the inputs bound into the producer execution. A receipt can no longer
   make its own freshness true. A changed ledger refuses at A5; a missing
   candidate or producer input refuses at A3. The history control includes both
   directions and a producer-input omission.
2. **Complete accounting membership.** A verified suite execution satisfies an
   obligation only when every expected shard is present once and the union of
   files and case IDs equals the independently discovered membership. A single
   successful fast shard cannot satisfy a multi-shard suite; a complete shard
   set with a missing case also refuses. The Full fast lane is checked as four
   shards, the PR fast lane as two, and the API lane as its three named shards.
3. **API participation.** API TAP shards now carry the same producer identity
   and execution-input capture as Vitest suites. The API job materializes main,
   seals three receipt parts, uploads them, and the gate downloads them with the
   other evidence. Hosted Full run `46539813943` ran all three DB shards and
   sealed `3` parts / `1` suite receipt; the API manifests name source and
   execution head `028ba6911` and contain 177 passing tests across 18 files.
4. **Stronger synthetic control.** `workflow-shadow.test.mjs` now builds distinct
   base, source, PR-execution and merge-group commits. The PR run's trusted
   `head_sha` is the execution commit, while its source identity comes from the
   run's pull-request metadata. The CLI independently fetches the producer
   execution commit, recomputes its projected tree and refuses if that tree does
   not match the receipt computation; the valid record exposes
   `producerExecutionTree` alongside `producerExecutionHead`.
5. **Discovery cost and scope.** `complete` is now files-only and remains the
   independent file-partition check. Cases are collected for the active lanes:
   fast, arch and cohort, plus heavy only when the profile runs it. Lean no longer
   pays for a heavy case listing and no run pays for a duplicate complete case
   listing. `discovery-seal` seals the canonical cases that exist and no longer
   demands a complete case record. Canonical listing on hosted Full run
   `46539813943` was **175.3 s**, down from **582.0 s** on run `46534904654`
   (69.9% less); the complete files listing alone fell from 277.6 s to 0.4 s.

## Earlier findings retained

The earlier corrections for canonical case sealing, separate source/execution
identities, execution-bound inputs, fail-closed policy and conservative graph
widening remain in force.

## T1 evidence

- Admission corpus: 11 tests under `tools/verify/admission.test.mjs`, plus the
  workflow-facing `workflow-seal.test.mjs` hit and A1/A3/A6 refusals.
- Projection soundness: deleting every docs-classified file leaves every
  projected obligation's computation identity unchanged; every docs-reading
  obligation changes. `tools/verify/projection.test.mjs`.
- Positive reuse: exact tree hit; docs-only difference hits on the projected fast
  lane; changed product byte, fork and missing discovery miss.
- Shadow comparison: exact case-map equality and one-case missing/extra
  detection.
- Workflow: merge groups run `shadow-reuse` and record `reuse-shadow.json`; no
  gate status consumes it. `workflow-shadow.test.mjs` builds distinct source,
  PR-execution and group commits in a temporary git repository, serves the PR
  artifact through the GitHub store, and exercises a hit with independently
  validated execution-tree identity, an A3 candidate-identity refusal, an A3
  wrong-execution-tree refusal and an A2 main-verifier refusal. Every group while
  PR2 is open must compare equal before B1.

Measured: hit 53.0 ms median / 60.0 ms p95; miss 2.7 ms median; sealed discovery
load 19.0 ms. Full details in [pr2-measurements.md](pr2-measurements.md).

## T2 evidence

1. 46/46 catalog canaries through `verify plan`, every named test selected, zero
   Full fallbacks.
2. Every consequential class has an envelope mutant outside the import closure
   selected (test is data-driven over the manifest).
3. 24 historical red attempts: every logged failing test selected, zero misses.
   18 historical groups: every changed test selected, zero misses. Fixture built
   from the public Actions logs.
4. Broad fallbacks all select Full: lockfile, config, harness, unresolved dynamic
   import, unresolved dependency edge, unsupported `new Function` syntax,
   unavailable source bytes, delete, rename, empty delta. Docs-only is not Full.
5. Independent frontier review is the remaining step.

## Verification run

```
node tools/verify/cli.mjs manifest-check
npm run test:harness
npx biome ci .
```

Last local results at `9e7640ec7`: manifest 28 obligations / 659 tests / 14
suites; `test:harness` **115 passed, 0 failed, 1 integration test skipped**;
with `VERIFY_WORKFLOW_INTEGRATION=1` the real fast discovery producer + CLI seal
also passed. `npx biome ci .` passed with 18 pre-existing warnings; the workflow
YAML parsed. Measurement script exit 0; historical replay 24 + 18.

Hosted Full run `46539813943` (`workflow_dispatch`, head `028ba6911`) passed
**every job**: prepare, discover, both static jobs, 4 fast shards, arch, heavy,
cohort, build and the API job. The final code head adds only the A5 bound-input
comparison and the tree-refusal control after that run. The API job ran all three DB shards and sealed
`3` receipt parts / `1` suite receipt. `discovery-seal` produced **4 canonical
identities** (fast, arch, cohort, heavy); the complete inventory was files-only.
`evidence` reported 17 manifests / 12 required suites. Accounting satisfied
**26 of 28 obligations**; `tooling.static` and `docs.links` remain missing
because those suites still produce no verifier manifest. That is reported, not
hidden. The earlier A2-only PR run `46534904654` remains the fail-closed policy
control.

## PR3 activation handoff

The remaining activation requirements are carried in
[handoff.md](handoff.md#pr3-activation-requirements-carried-from-pr2): discovery
is an independently admitted computation whose identity binds toolchain,
platform, configuration and registration-affecting environment; certification
boundaries admit it before collecting; ordinary diagnostic pushes stop canonical
case collection once S3 activates; and canonical file/case membership remains
independent and exact. No new slice or research PR is introduced.

## Known limits and review questions

- **B1 not approved.** Reuse stays shadow; the fresh fast job runs and no gate
  status changes. The first real merge group after merge is the first live
  comparison.
- **T1 projection was executed for the test lanes.** `project-docs-execute.mjs`
  deleted 116 docs-classified files and ran fast (145 s), arch (47 s), heavy
  (26 s) and cohort (5 s), all exit 0, then restored every file. The identity
  proof also covers command-inventory lanes; the API TAP lane was exercised in
  hosted Full run `46539813943`, not locally because it needs the service stack.
- **Planner stays shadow.** Historical group replay puts 11/18 deltas into Full,
  mostly unresolved dynamic imports and configs. That is conservative, not a
  miss; no selection is activated.
- **Artifact network latency is not measured.** The store verifies downloaded
  bytes against the declared digest; production download time is not claimed.
- **Shard count.** The group fast job was the 300 s tail; PR shards were 224/182 s.
  A future shard decision should use the complete workflow tail, not the lane
  duration alone. PR2 does not change shard counts.
- **History freshness.** A5 allows a projected history computation and binds the
  declared ledger separately. Review this against the engine rule that history
  inputs are declared, not whole-tree.
- **Verifier separation.** Computation identity excludes the verifier; A2 and
  certification carry it. A new verifier never inherits an old receipt or
  certification.
- **Workflow steps are non-blocking.** `continue-on-error` on every shadow step;
  `Require the exact population` and `merge gate` are unchanged. Full run
  `46539813943` is green at `028ba6911`. It records two expected
  accounting gaps (`tooling.static`, `docs.links`) because those suites still
  have no manifest producer; the other 26 obligations are satisfied by bound
  executions. Earlier runs (`46523948901`, `46524927361`, `46525812105`) predate
  the corrected path.
- **Live merge-group qualification remains.** The shadow test is synthetic. A
  real group must prove: candidate/base parents are fetched at depth 2; the base
  verifier resolves with `VERIFY_POLICY_REF`; every suite job materializes main
  before sealing; the PR fast artifact is discoverable for the candidate source
  head; and the hit comparison equals the fresh fast job. No live hit is claimed
  until that run exists. [B1 qualification](b1-qualification.md) records what is
  proven instead: the host-group shadow step's own `A2` refusal and its cause,
  the producer source/execution identity corrected against the real API payload,
  a hit with exact equality on the group's real hosted artifacts after PR2
  merged, discovery admission per lane, the upstream admission and scheduling
  path, and the timings and consumption those measurements give.
- **First Actions runs:** PR #472 runs `46523948901` and `46524927361` passed all
  required jobs; shadow compare found 0 selection misses among scheduled suites,
  with 4 suites unscheduled. `account` reported 9 unaccounted obligations because
  heavy/API/tooling/docs lanes were skipped or had no manifest on that event.
  Those runs predate the execution-bound accounting changes. Full run
  `46539813943` qualifies the corrected producer, API sealing, shard-complete
  accounting and discovery path; its two tooling/docs gaps are explicit. After
  merge, the merge group must satisfy or declare every lane under the landed
  verifier.
