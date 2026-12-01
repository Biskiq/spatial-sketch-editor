# B1 qualification: hosted hit evidence and the upstream admission path

**Status: B1 stays disabled.** Exact-tree fast reuse and admitted discovery are
implemented, admitted against main's verifier, and demonstrated on real hosted
evidence. Both switches default to today's behaviour, so every job still runs
fresh and the comparison stays shadow until the independent frontier review and
the owner's explicit approval at point B.

Base: `origin/main` at `579d0bf272999fcbfcae0e3e64420484612d8236` (PR #472,
PR2 merged at 00:23:10Z on 1 December 2026).

## What changed

**Producer commit fetch ordering.** `shadow-reuse` resolved the producer's
verifier before fetching the producer's execution commit. A commit that is not
in the gate's depth-2 checkout — the normal case for a synthetic pull-request
merge — therefore raised an unhandled error inside the shadow step instead of
producing a named refusal. `ensureCommit` now fetches first (anonymously, with
the job token only as a fallback), and the verifier and tree are read only after
the commit is present. A commit that cannot be fetched is an `A3` refusal.

**GitHub source and execution identity.** Two separate defects:

- `run.head_sha` for a `pull_request` run is the PR head, and the REST payload
  returns `pull_requests: []` for every run in this repository (checked on
  `46541674283`, `46541144705`, `46541086786`). The previous code treated
  `pull_requests` as the source authority and fell back to `head_sha`, so a hit
  could not be established at all. The source identity is now `head_sha`,
  corroborated by `pull_requests` only when present; a contradiction refuses at
  `A1`.
- The execution head is **not** in the run metadata. It is the synthetic merge
  commit the receipt names, and the admitting verifier recomputes its projected
  tree and its verifier from git. `producerRun.executionHead` is now `null`
  rather than a copy of `head_sha`, so nothing can be relabelled into it.
- A merge-group suite job checks out at depth 1, whose graft has no parents.
  `prepare` — the only depth-2 checkout — derives the non-base parent from the
  trusted event and exports it as `SOURCE_HEAD` to `discover`, `suite` and
  `api`. Deriving it from a shallow commit is not allowed to guess.

**Discovery identity and admission.** The identity now binds every collection
input the accepted advisor addendum names: lane, tree or docs projection,
toolchain, platform, configuration and isolation class, the registration-
affecting environment, the verifier and the collection semantics. A discovery
record also names its producing execution, so a certification boundary applies
the same `A1`/`A2` rules it applies to receipts. The canonical file and case
inventory remains independent of every execution report: an admitted discovery is
the only admissible expected population, and a file-only record never satisfies
an exact-case question.

**Upstream admission and scheduling.** `verify admit` runs in `prepare`, before
the matrix exists. It resolves main's verifier, the candidate's non-base parent,
the trusted producer run and its artifacts, then admits discovery per lane and
the fast lane. `matrix.mjs --admission` drops a suite only when the admission
says `applied`, and `check-manifest --admission` then requires that suite's
admitted receipt to prove the same files and the same case multiset against the
canonical discovery, under the plan's admitted verifier, and to name the
obligations the suite owns so accounting credits them. `discover` materializes
the canonical inventory from an admitted record instead of collecting it. Those
files have no single execution head, so they carry the admitted identity and
`check-manifest` refuses them unless the admission record names the same
identity and marks that lane applied; a hand-written "admitted" file is not
evidence. Any miss, refusal or error leaves the fresh job in charge.

`VERIFY_DISCOVERY_ADMISSION` and `VERIFY_FAST_REUSE` are repository variables;
both are unset, so both read `0`. No gate status, required job or population
rule changes while they are off.

## The hosted hit

The merge group for PR #472 (`46544054088`, head `579d0bf2`, base
`b25f63fd9`) ran the shadow step and refused at `A2`: at that moment
`tools/verify/obligations.json` did not exist at `b25f63fd9`, because PR2 was
not yet on main. That refusal was correct.

PR2 then merged, so main *is* `579d0bf2` — the very commit that group tested.
The group's admission is therefore resolvable today, and it was replayed with
the corrected verifier against the real hosted artifacts:

| Fact | Value |
| --- | --- |
| Producer run | `46541674283`, `pull_request`, source head `c079b58b` |
| Producer execution head | `87297227` (synthetic PR merge commit) |
| Producer verifier | `aac30b11…`, policy epoch 1 |
| Candidate (group non-base parent) | `c079b58b` |
| Group tree / producer tree | `6cf95613…` (docs projection), identical |
| Computation identity | `8b8287bd…` — identical to the producer's recorded id |
| Decision | **HIT** |
| Comparison with the hosted fresh execution | **equal** — 6 848 case entries on each side (6 847 distinct ids), identical multiset |

The computation identity matching the producer's recorded id byte for byte is
the proof that the identity refactor changed no semantic input: a single
different field would have produced a miss.

**Why the report says 6 848 and 6 847.** The fast inventory held **6 848 case
entries** but **6 847 distinct ids**:
`packages/project-model/tests/program-conformance.test.ts` declared two tests
under the identical `describe > it` name
("Experience 4 Presentation steps, entry and invitation > refuses step-count"),
so `path::name` collided for that pair. Both sides held the same multiplicity
(2), and the comparison is a multiset — it compares ids *and* counts — so it
proved both entries transferred. 6 847 was the map size (`reused.size`,
`fresh.size`), not the entry count.

That collision is resolved in this branch: the second row now names its case
("an extra step for a single View"), so the inventory is injective, and the
canonical inventory refuses a repeated id at both ends — `discoveryRecord` will
not seal one, and the gate's evidence checker rejects one (`repeats the case
id`). A future duplicate is a red gate, not a silent count.

Replayed with the producer's exact toolchain (Node `v22.23.5`), its runner
identity (`linux`/`x64`/`ubuntu24`, `CI=1`) and main's verifier read from git.
The four discovery records in that group were re-sealed under the completed
identity, because the hosted ones predate it; the discovery *payload* (files and
case IDs) is the hosted artifact's.

## Discovery admission

Run against the producer's hosted `evidence-discover` artifact, with the payload
re-sealed under the completed identity and bound to the producer:

| Lane | Result |
| --- | --- |
| fast | admitted |
| arch | admitted |
| cohort | admitted |
| heavy | miss — the PR run was Lean and collected no heavy cases |

A miss collects once. The pre-change hosted records are refused at `A1`
(they carry no producer) and would also fail the identity check: changing the
verifier invalidates earlier discovery evidence by design.

## Timings

Measured on the replay host, Node 22.23.5, over the public API.

| Path | Wall | Artifact list | Artifact download | Bytes (artifacts) | Git fetch | Admission compute |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `shadow-reuse` hit, cold | 10.0 s | 217 ms | 1 439 ms | 1 059 482 (2) | 1 082 ms | — |
| `shadow-reuse` hit, warm ×3 | 4.5 / 5.0 / 5.2 s | 273–343 ms | 1 251–1 448 ms | 1 059 482 (2) | 22–29 ms | — |
| `admit` hit ×3 | 4.8 / 4.8 / 5.5 s | 446–576 ms | 1 575–1 877 ms | 1 586 903 (3) | 22–32 ms | 151–195 ms (+6–12 discovery) |
| `shadow-reuse` miss, policy unavailable | 0.23 s | — | — | — | — | — |

The cold run pays a one-time fetch of the producer's execution commit (1 082 ms)
and a paged run lookup (three pages, ~6 s before the early exit was added).
Warm is the steady state a queue would see.

Artifact retrieval is the dominant cost of a hit: 1.5–2.4 s of a 4.5–5.5 s
admission (35–45 %), at **0.7–1.0 MB/s — about 1.0–1.4 s per MB** for one client
against GitHub's artifact API. Run lookup is bounded to the first page that
contains the producer. The admission compute itself is 0.15–0.2 s.

The retrieval rate is computed from the measured pair, not assumed: 1 059 482 B
in 1 251–1 448 ms is 0.73–0.85 MB/s, and 1 586 903 B in 1 575–1 877 ms is
0.85–1.01 MB/s. An earlier revision of this document stated 0.02 s/MB, which
would have implied 50 MB/s; that figure was wrong by roughly seventy times and
is corrected here.

## Runner consumption

Merge group `46544054088` (Full, 13 jobs): **1 205 job-seconds**, 292 s wall.

| Job | Seconds | Effect of a qualified hit |
| --- | ---: | --- |
| discover | 239 | −~175 (the canonical case listing); install and sync remain |
| fast 1/4 – 4/4 | 93 + 107 + 115 + 137 = 452 | removed entirely |
| api | 81 | unchanged |
| arch | 88 | unchanged |
| editor and package checks | 88 | unchanged |
| build | 77 | unchanged |
| static checks | 69 | unchanged |
| heavy | 65 | unchanged |
| prepare | 25 | +5 (admission) |
| gate | 21 | unchanged |

A qualifying group therefore projects about **583 job-seconds against 1 205**,
a 52% reduction, and a critical path near 110 s against 292 s. That is a
projection from measured components, not a measured future run, and it is the
reason the switches exist rather than an argument to flip them.

## Refusal controls exercised

`tools/verify/workflow-shadow.test.mjs` now covers, end to end through the
GitHub store: the hit; a changed candidate tree (`A3`); a producer execution
commit that cannot be fetched (`A3`, no unhandled shadow error); a producer
commit whose tree is not the candidate's (`A3`); pull-request metadata naming
another head (`A1`); a run whose `head_sha` is another commit (`A1`, no run); and
main's verifier being unresolvable (`A2`, never a candidate fallback).

`tools/verify/upstream.test.mjs` covers discovery admission: the trusted producer
(hit); a fork producer (`A1`); a producer naming another source head (`A1`); a
producer verifier that is not admitted (`A2`); a changed tree (`A3`); a file-only
record (`A4`); a record with no producer (`A1`). It also covers scheduling: the
unchanged plan, the admitted plan, and that only an admitted **and applied**
decision removes a job.

`tools/verify/discovery.test.mjs` adds identity controls for the toolchain, the
platform, the configuration, the registration environment and the collection
semantics, and refuses a record sealed for another platform.

`tools/harness/evidence.test.mjs` adds the substitution controls: an applied
admission replaces the fresh fast shards; a missing case, another verifier, a
plan that both schedules and admits, and a missing admission record all fail.

## Remaining blockers

1. **The live hit is not yet a live run.** A merge group settles A2 against
   main's verifier. This branch changes the verifier, so any group for it has a
   base — main — whose verifier is the previous one, and admission refuses at
   `A2`. That is correct. The first live comparison is the first merge group
   after this branch lands.
2. **The first hosted `shadow-reuse` cannot be green before the merge.** The
   same `A2` result. The replay above is the only way to see the decision before
   landing, and it is labelled as such.
3. **Discovery of the complete population is still collected.** A discovery hit
   removes the per-lane case listings, not the `complete` files listing: deriving
   the expected population from the lanes it is meant to check would be
   circular. The discover job keeps its checkout, install and sync.
4. **The heavy lane was not exercised on hosted data.** The producer was a Lean
   PR, so heavy discovery has no hosted payload to admit; the coverage comes from
   the unit controls.
5. **Independent frontier review and owner approval are outstanding.** Until
   both, `VERIFY_FAST_REUSE` and `VERIFY_DISCOVERY_ADMISSION` stay unset.
6. **Shard count and the artifact store remain as PR2 left them.** No shard
   decision is taken here, and production artifact latency is measured from this
   host, not from a hosted runner.

## Verification

```
node tools/verify/cli.mjs manifest-check   # 28 obligations, 659 files, 14 suites, epoch 1
npm run test:harness                       # 147 pass, 0 fail, 1 skipped (needs a real lane listing)
npx biome ci .                             # 0 errors, 18 pre-existing warnings
```

`tools/verify/upstream.test.mjs` is new (10 controls); `evidence.test.mjs` adds
the substitution and admitted-discovery controls; `discovery.test.mjs` adds the
identity controls; `workflow-shadow.test.mjs` adds the `A2` refusal, the `A1`
source contradiction, the missing producer, the unfetchable commit and the
non-`merge_group` event. The workflow parses and keeps its six jobs, its
`prepare.outputs.source` and its job-level switches.

No selective domain gating, no PR3 work and no gate-status change is included.
