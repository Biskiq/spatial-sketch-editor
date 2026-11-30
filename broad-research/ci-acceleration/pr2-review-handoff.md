# PR2 review handoff: incremental verification engine

Scope: S2, S4, S9b only. PR1 (#469) is merged. This branch does **not** activate
the planner, change the required status, or begin PR3. Exact-tree fast reuse is
implemented but remains shadow because owner approval point B1 is not given; the
fresh fast job still runs and the comparison is recorded.

Base: `origin/main` at `b25f63fd9`. Branch: `codex/incremental-verification-pr2`.
Functional integration head: `ab59967df16b2344c81263d6a6788862795ef227`.
The handoff/measurement documentation follows in a separate documentation commit;
the functional head above is the CI-qualified review target.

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

## Integration findings resolved in this head

1. **Canonical discovery sealing.** `discovery-seal` now requires
   `discover.<lane>.cases.json` for every lane and refuses a files-only sibling.
   The workflow generates cases unconditionally, including `complete`; the
   production CLI/producer path is covered by `workflow-discovery.test.mjs`.
2. **Separate identities.** Producer records carry `sourceHead`,
   `executionHead`, `sourceRepository` and the legacy `headSha` alias. For a
   merge group, `run-suite` derives the source head from the trusted event's
   base SHA and the non-base parent; the workflow no longer uses the synthetic
   group head as `SOURCE_HEAD`. Shadow records preserve source, execution and
   candidate-projection identities.
3. **Execution-bound inputs.** `run-suite` captures declared main inputs at the
   producing execution and writes them into the manifest. `seal` reads only the
   manifest's execution inputs and refuses missing required inputs; shadow reuse
   recovers inputs from producer parts and refuses disagreement or loss.
4. **Accounting.** `account` consumes admitted receipt records and verified
   fresh manifests, not file presence. Integration reports unselected rows as
   `deferred`; postsubmit and audit require the complement. Fresh evidence is
   bound to the current execution head and its required inputs.
5. **Fail-closed policy.** The shadow path resolves main's verifier first; if it
   cannot, the decision is A2 even when the candidate verifier and artifacts are
   available. Candidate-verifier fallback was removed.
6. **Conservative widening.** Unresolved local dependency edges, `new Function`
   syntax, binary/unavailable source bytes and any opaque dependency in the
   closure now force Full. Negative controls are in `planner.test.mjs`.

## T1 evidence

- Admission corpus: 10 tests under `tools/verify/admission.test.mjs`, plus the
  workflow-facing `workflow-seal.test.mjs` hit and A1/A3/A6 refusals.
- Projection soundness: deleting every docs-classified file leaves every
  projected obligation's computation identity unchanged; every docs-reading
  obligation changes. `tools/verify/projection.test.mjs`.
- Positive reuse: exact tree hit; docs-only difference hits on the projected fast
  lane; changed product byte, fork and missing discovery miss.
- Shadow comparison: exact case-map equality and one-case missing/extra
  detection.
- Workflow: merge groups run `shadow-reuse` and record `reuse-shadow.json`; no
  gate status consumes it. `workflow-shadow.test.mjs` builds a real synthetic
  group in a temporary git repository, serves the PR artifact through the GitHub
  store, and exercises a hit, an A3 candidate-identity refusal and an A2
  main-verifier refusal. Every group while PR2 is open must compare equal before
  B1.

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

Last local results at `ab59967df`: manifest 28 obligations / 659 tests / 14
suites; `test:harness` **112 passed, 0 failed, 1 integration test skipped**;
with `VERIFY_WORKFLOW_INTEGRATION=1` the real fast discovery producer + CLI seal
also passed (2/2). `npx biome ci .` passed with 18 warnings; the workflow YAML
parsed. Measurement script exit 0; historical replay 24 + 18.

Actions run `46534904654` (PR [#472](https://github.com/Biskiq/spatial-sketch-editor/pull/472),
head `ab59967df`, Lean) passed every required job. The corrected producer path
sealed **5 canonical discovery identities** and suite receipts (6 checks, 2 arch,
1 build, 1+1 fast shards). `shadow-compare` still reported 0 selection misses,
0 run-but-not-planned and 4 unscheduled suites. Accounting correctly refused
with A2 because the event base `b25f63fd9` predates `tools/verify/obligations.json`;
that is the required fail-closed result on this PR, not a green accounting row.
No candidate fallback was used.

## Known limits and review questions

- **B1 not approved.** Reuse stays shadow; the fresh fast job runs and no gate
  status changes. The first real merge group after merge is the first live
  comparison.
- **T1 projection was executed for the test lanes.** `project-docs-execute.mjs`
  deleted 116 docs-classified files and ran fast (145 s), arch (47 s), heavy
  (26 s) and cohort (5 s), all exit 0, then restored every file. The identity
  proof also covers command-inventory lanes; the API TAP lane was not run locally
  because it needs the service stack.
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
  `Require the exact population` and `merge gate` are unchanged. PR run
  `46534904654` is green at the functional head; the prior runs
  (`46523948901`, `46524927361`, `46525812105`) predate the corrected path.
- **Live merge-group qualification remains.** The shadow test is synthetic. A
  real group must prove: candidate/base parents are fetched at depth 2; the base
  verifier resolves with `VERIFY_POLICY_REF`; every suite job materializes main
  before sealing; the PR fast artifact is discoverable for the candidate source
  head; and the hit comparison equals the fresh fast job. No live hit is claimed
  until that run exists.
- **First Actions runs:** PR #472 runs `46523948901` and `46524927361` passed all
  required jobs; shadow compare found 0 selection misses among scheduled suites,
  with 4 suites unscheduled. `account` reported 9 unaccounted obligations because
  heavy/API/tooling/docs lanes were skipped or had no manifest on that event.
  Those runs predate the execution-bound accounting changes. Run `46534904654`
  qualifies the corrected producer/seal/discovery path; its accounting A2 refusal
  is correct because the base has no manifest. After merge, the merge group must
  satisfy or declare every lane under the landed verifier.
