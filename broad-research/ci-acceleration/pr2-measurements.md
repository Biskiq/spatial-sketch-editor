# PR2 measurements: incremental verification engine

Measured 30 November 2026 on the author's Mac (darwin arm64, Node 26.7.0) against
the merged PR1 evidence at `b25f63fd9`. CI reference numbers are from the Actions
records named below, not inferred from local wall time. Raw output:
`.harness/verify/pr2-measurements.json` (local, ignored), produced by
`node tools/verify/measure-pr2.mjs`.

## Receipt admission

A real fast receipt was composed from PR1's 595-file / 6,848-case manifest and
canonical discovery, then admitted for the same tree and refused for one changed
source byte. Each sample recomputes the expected computation from the candidate.

| Case | Samples | Median | p95 | Refusal |
| --- | ---: | ---: | ---: | --- |
| Receipt hit, exact tree | 20 | **53.0 ms** | 60.0 ms | admitted |
| Receipt miss, changed tree | 20 | **2.7 ms** | 5.9 ms | A3 |
| Shadow reuse decision (hit) | 10 | **140.1 ms** | 144.1 ms | admitted |
| Sealed discovery load + verification | 100 | **19.0 ms** | 25.6 ms | exact identity |

The hit is slower than the miss because it compares every one of the 6,848 case
executions after the exact computation check; the miss stops at A3. Both are far
below the 300 s fast job they gate. Artifact ZIP download and API latency are
not included; the store verifies the artifact digest after download and fails
closed. The p95 of the first reuse decision was 652 ms before the sealed
discovery record was added; the final run is 144 ms.

## Discovery reuse

PR1 measured the canonical listing at about **200 s** of a 251 s discovery job.
The sealed, identity-bound record loads and verifies in **19.0 ms** median. The
saving is available only when the lane tree/projection, verifier and collection
semantics match; a raw `discover.*.json` is never admitted as an exact-case
inventory. Discovery still runs in shadow; the saving is not claimed until the
preflight/PR-reuse path consumes it.

## Projection execution control

`node tools/verify/project-docs-execute.mjs` moved all **116** docs-classified
Markdown files out of the tree, ran the projected test lanes, and restored them
in a `finally` block. Every lane exited 0:

| Lane | Duration | Result |
| --- | ---: | --- |
| fast | 145,450 ms | pass |
| arch | 46,519 ms | pass |
| heavy | 26,262 ms | pass |
| cohort | 4,676 ms | pass |

This is the executable cross-check for T1's projection requirement, not only
the identity assertion. Command-inventory lanes (`check`, `check:api`, `build`)
and the API TAP lane are not part of this local run; they need the repository's
service stack or are not test-body executions, and the identity proof covers the
declared docs inputs for them. No gate consumes this local evidence.

## Planner and fallbacks

The planner selects by sound envelope, explicit edge and reverse import closure.
It does not prune by static closure alone.

| Observation | Result |
| --- | --- |
| 46 catalog canaries | 46/46 selected every named test, 0 Full |
| Canary fast population | median **376 / 595** files, maximum 537 |
| One mutant per consequential envelope, outside every import closure | selected, never Full |
| 24 historical red attempts | every logged failing test selected; 0 misses |
| 18 historical merge groups | every changed test selected; 0 misses |
| Lockfile change | Full (`lockfile`) |
| Unresolved dynamic import | Full (`unresolved-dynamic`) |
| Unresolved local dependency edge | Full (`unresolved-dependency`) |
| Unsupported `new Function` syntax | Full (`unsupported-syntax`) |
| Unavailable source bytes | Full (`unavailable-source`) |
| Config / harness change | Full (`config` / `harness`) |
| Delete / rename / empty delta | Full (`delete` / `rename` / `empty-delta`) |
| Docs-only change | not Full; only docs/tooling obligations |

Replaying the current graph against historical changed paths put 11 of the 18
group deltas into Full, mostly from unresolved dynamic imports and config files.
That is the correct conservative shadow answer: those groups keep the fresh
fast job. The canary population is broader than the roadmap's static-closure
probe (median 262.5/605) because a consequential envelope selects its whole
sound population, not just imported tests.

The historical fixture (`.json` in `tools/verify/fixtures/historical.json`) is
built by `node tools/verify/fetch-historical.mjs` from the public Actions logs:
23 failed pull-request attempts plus the manual startup failure make the
measured 24, and the 18 successful merge groups are the paired table's groups.
Replay uses the current tree graph, not a historical checkout.

## Identity, discovery and accounting resolution

Integration findings were resolved in commits `e79eb8484` and `ab59967df`
without activating reuse. The measured planner/admission numbers above remain
valid; the following are correctness checks rather than new latency claims.

- Discovery sealing now prefers the canonical `discover.<lane>.cases.json` and
  refuses a files-only sibling. A real fast discovery through
  `tools/harness/discover.mjs` plus `cli.mjs discovery-seal` sealed a case
  inventory in 162.7 s; synthetic lanes filled the remaining identities. This is
  a correctness run, not a discovery speed claim.
- `run-suite` writes source head, synthetic execution head and execution-time
  main inputs into the manifest. A real command suite (`check:camera-core`)
  sealed through the CLI and admitted through a GitHub artifact fetch in the
  workflow-facing test.
- Accounting accepts only `admitted: true` receipt records or verified fresh
  executions bound to the current execution head. Integration `not-selected` is
  recorded as `deferred`, not not-applicable; postsubmit requires it.
- The shadow policy path fails closed at A2 when main's verifier cannot be
  resolved; no candidate-verifier fallback remains.
- Negative controls now force Full for unresolved local dependency edges,
  unsupported `new Function`, unavailable source bytes, and binary sources.

## Runner consumption and critical path

From merge group `46386131228` (all jobs success): group workflow **334 s**,
`npm run test:fast` **300 s** and the tail work **139 s** after removing that job.
On the paired PR `46385405941`, the two fast shards were **224 s** and **182 s**.

- Exact-tree hit (B1 only): removes the 300 s fast job; group wall **334 → ~139 s**
  (about **195 s**, 58%), and **300 runner-seconds** per hit. The fresh fast job
  still runs while reuse is in shadow, so the current net saving is **zero**.
- The 300 s group fast job is the correct shard target, not the 280.5 s original
  single-executor projection. The original projection is **7% low** for the group
  critical path; a one-executor model using that projection would understate the
  job by about 20 s.
- PR fast shard imbalance was 42 s (224 vs 182). Shard count should be judged on
  the workflow tail: the fast job ended 3 s before the gate, so it was the
  critical tail. Removing it leaves the API job (108 s at start+127 s) and the
  12 s gate as the new tail.

## Shadow overhead

Locally, the non-blocking additions cost: plan **1.38 s**, discovery seal
**0.13 s**, receipt seal **0.27 s**, shadow compare **0.04 s**, plus the no-op
reuse record. These run inside prepare/discover/gate jobs that already exist;
they add no test execution and do not change the required status. The first
Actions measurement of these steps is the first post-merge group, because PR2
has not run on GitHub yet.

## First Actions run

PR [#472](https://github.com/Biskiq/spatial-sketch-editor/pull/472) run
`46523948901` and rerun `46524927361` were green on all required jobs. The
rerun's shadow plan was Full (the manifest/tooling change hits config), planned
659 files, executed 622, and `shadow-compare` reported **0 selection misses**
among the scheduled suites, 0 extra files, and 37 files across four suites not
scheduled for the event (`docs-check`, API, heavy and tooling).

The same run's `verify account` reported **9 unaccounted obligations**: heavy,
cohort, API, tooling and docs lanes were skipped or produced no manifest on that
PR. That was the expected no-silent-omission result for the pre-finding
accounting path, not a green accounting claim. The corrected path requires
admitted receipts or verified fresh executions. The follow-up run `46534904654`
(Lean, green) sealed all 5 canonical discovery identities and suite receipts;
accounting then refused at A2 because the event base has no verifier manifest.
That is the intended fail-closed result before the verifier lands on main. The
merge-group run must satisfy or explicitly declare every lane before B1.

## Recalibration against PR1

| Quantity | Original projection | PR1/PR2 measurement | Effect |
| --- | ---: | ---: | --- |
| Fast population | 605 files | 595 files / 6,848 cases | 10 fewer files; case inventory is exact |
| Fast execution | 280.5 s selective one-executor model | 177.9 s local one-shard; 300 s group job; 224/182 s PR shards | use 300 s for group reuse, not 280.5 s |
| Canonical discovery | ~200 s listing | 19.0 ms sealed reuse | 4 orders of magnitude on a matching identity |
| Admission lookup | not modeled | 53 ms hit / 2.7 ms miss | negligible against a 300 s job |
| Group critical path | 334 s observed | 139 s with fast removed | 58% wall, 300 runner-s per exact hit |

The earlier selective-pilot arithmetic also assumed a 262.5/605 median static
selection. PR2's sound envelopes select a median 376/595 on canaries. The two
numbers answer different questions: the pilot estimated skipped work, while the
envelope is the guarantee boundary. Do not reuse the pilot's candidate fraction
as a PR2 prediction.

## What is deliberately not claimed

- No live saving while the fresh fast job runs; B1 is not approved.
- No planner activation; selection remains shadow-only and no gate semantics
  changed.
- The corrected producer/seal/discovery path ran on PR Actions
  (`46534904654`, Lean, green on required jobs). No claim about a real merge group
  is made; the synthetic workflow tests cover the artifact, identity, refusal and
  accounting paths, but not GitHub's live parent/artifact availability.
- No claim that unselected integration rows are not applicable. They are
  deferred until postsubmit covers them.
- The PR's accounting run refused at A2 because the declared base predates the
  manifest. That is the fail-closed policy result; it is not a completed
  accounting pass.
- No downloaded-artifact latency measurement; the store's digest verification is
  covered by tests, not by a production network sample.
