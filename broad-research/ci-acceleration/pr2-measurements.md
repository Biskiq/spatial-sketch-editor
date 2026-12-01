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

### Hosted discovery correction

The canonical listing had a redundant fifth pass: `complete` re-imported the
entire editor population after fast, arch, heavy and cohort had already listed
their disjoint lanes. Run `46534904654` spent **582.0 s** in canonical listing
(complete alone 277.6 s). The corrected Full run `46539813943` spends **175.3 s**
(fast 152.6 s, arch 15.4 s, cohort 3.1 s, heavy 3.7 s, complete files-only
0.4 s), a **406.7 s / 69.9% reduction**. The complete suite is still listed with
`--filesOnly`; it remains the independent file-partition check, not a case
inventory. Lean additionally skips the heavy case listing.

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

Integration findings were resolved through commits `e79eb8484`, `ab59967df`,
`028ba6911` and `9e7640ec7` without activating reuse. The measured planner/admission numbers
above remain valid; the following are correctness checks rather than new latency
claims.

- Discovery sealing now prefers the canonical `discover.<lane>.cases.json` and
  refuses a files-only sibling. A real fast discovery through
  `tools/harness/discover.mjs` plus `cli.mjs discovery-seal` sealed a case
  inventory in 162.7 s; synthetic lanes filled the remaining identities. This is
  a correctness run, not a discovery speed claim. The complete pass is now
  files-only and is not sealed as a case identity.
- `run-suite` writes source head, synthetic execution head and execution-time
  main inputs into the manifest. A real command suite (`check:camera-core`)
  sealed through the CLI and admitted through a GitHub artifact fetch in the
  workflow-facing test. Admission resolves the history input at the trusted
  policy base, not from the receipt, and refuses a changed ledger at A5.
- API TAP shards use the same producer contract. Hosted Full run `46539813943`
  sealed three API parts and one suite receipt; the API manifests name source and
  execution head `028ba6911` and contain 177 passing tests across 18 files.
- Accounting accepts only `admitted: true` receipt records or verified fresh
  executions bound to the current execution head, and a fresh suite must cover
  every expected shard and the exact file/case membership. A single shard cannot
  satisfy a multi-shard suite. Integration `not-selected` is recorded as
  `deferred`, not not-applicable; postsubmit requires it.
- Full run `46539813943` satisfies 26 of 28 obligations; `tooling.static` and
  `docs.links` are explicitly missing because those suites still produce no
  verifier manifest.
- The shadow policy path fails closed at A2 when main's verifier cannot be
  resolved; no candidate-verifier fallback remains.
- Negative controls force Full for unresolved local dependency edges,
  unsupported `new Function`, unavailable source bytes, and binary sources.
- The synthetic merge-group test now separates source, PR execution and group
  commits and independently validates the producer execution tree.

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
admitted receipts or verified fresh executions. The follow-up PR run
`46534904654` (Lean, green) sealed all 5 canonical discovery identities (before
the complete case pass was removed) and suite receipts; accounting then refused
at A2 because the event base has no verifier manifest. That is the intended
fail-closed result before the verifier lands on main.

Hosted Full run `46539813943` (green, head `028ba6911`) exercises the corrected
path: 4 canonical lane identities, complete files-only partition, 17 manifests,
all 12 required suites, three API shards sealed, and shard/case-complete
accounting. It reports 26/28 obligations satisfied; `tooling.static` and
`docs.links` remain missing because those suites still have no manifest producer.
The follow-up `9e7640ec7` tightens the A5 bound-input comparison and adds the
synthetic wrong-tree refusal; it does not change the measured path. The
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
  (`46534904654`, Lean) and the actual hosted Full path ran on
  `46539813943` (all jobs green, API included). No claim about a real merge group
  is made; the synthetic workflow tests cover the artifact, identity, refusal and
  execution-tree paths, but not GitHub's live parent/artifact availability.
- No claim that unselected integration rows are not applicable. They are
  deferred until postsubmit covers them.
- The PR's accounting run refused at A2 because the declared base predates the
  manifest. Full accounting now satisfies 26/28; tooling/docs are explicit gaps,
  not a completed accounting pass.
- No claim that the 175.3 s discovery measurement is stable across runner
  contention; it is the measured hosted Full run against the 582.0 s hosted
  baseline.
- No downloaded-artifact latency measurement in the PR2 sample; the store's
  digest verification is covered by tests, not by a production network sample.
  [B1 qualification](b1-qualification.md#timings) supplies that measurement
  separately, on the hosted artifacts of run `46541674283`.

## B1 qualification sample

Measured after PR2 merged, on the real artifacts of producer run `46541674283`
and the fresh fast jobs of merge group `46544054088`. Both reuse paths were run
under the producer's exact toolchain (Node `v22.23.5`) and runner identity, so
the comparison below is an admission result and not a fixture.

| Path | Wall | Artifact list | Artifact download | Bytes | Git fetch | Admission |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `shadow-reuse` hit, cold | 10.0 s | 217 ms | 1 439 ms | 1 059 482 (2) | 1 082 ms | — |
| `shadow-reuse` hit, warm ×3 | 4.5 / 5.0 / 5.2 s | 273–343 ms | 1 251–1 448 ms | 1 059 482 (2) | 22–29 ms | — |
| `admit` hit ×3 | 4.8 / 4.8 / 5.5 s | 446–576 ms | 1 575–1 877 ms | 1 586 903 (3) | 22–32 ms | 151–195 ms |
| `shadow-reuse` miss, no policy | 0.23 s | — | — | — | — | — |

The hit admitted computation `8b8287bd…`, the producer's own recorded id, and
compared **6 848 case entries on each side — 6 847 distinct ids, identical
multiset — equal**. The 6 848/6 847 difference is one duplicated test name in
`program-conformance.test.ts`, present twice on both sides. The group's job
seconds were 1 205; the fast shards are 452 of them and the canonical case
listing about 175 of the discover job's 239. Artifact retrieval runs at
0.7–1.0 MB/s (1.0–1.4 s per MB) and is 35–45 % of a hit's total cost.
