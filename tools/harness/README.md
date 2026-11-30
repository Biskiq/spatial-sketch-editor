# Merge-gate tooling

The classifier, the suite contract, the evidence checker and the gate are the
only contract here.

- `plan.mjs` classifies the tested delta and publishes the profile and job flags.
  Code pull requests run Lean with heavy and API verification for their affected
  paths. Eligible Markdown and styles run Minimal. Merge groups and manual
  dispatch run Full. Invalid events, checkouts and deltas fail the gate.
- `suites.mjs` is the suite contract. A suite is `command`, `vitest` or `tap`.
  `group` lets homogeneous short suites share one checkout and install; each
  suite still runs through its own producer and the evidence checker still
  requires its own manifest.
- `matrix.mjs` turns the profile into the workflow matrix and writes
  `.harness/plan.json`, the exact suite and lane population the evidence job
  enforces.
- `discover.mjs` writes the canonical population for one lane
  (`fast`, `arch`, `heavy`, `cohort`, `complete`). Files come from Vitest's own
  project resolution; `--cases` adds the full case inventory where exact case-ID
  equivalence is the point.
- `shard.mjs` replaces positional `--shard` with longest-first placement over
  per-file history (`shard-history.json`). A cold file gets its lane's cohort
  median. `--verify` proves the shard files partition the canonical set exactly.
- `run-suite.mjs` runs one suite and writes a manifest: exact case IDs,
  per-file body and collect-and-environment seconds, skip/todo counts, runner
  OS/arch. A Vitest report is kept even when the suite fails. The TAP lane
  refuses any skip.
- `run-group.mjs` runs one matrix job's suites. A pull request runs all of them
  and reports the first failure; a merge group cancels siblings on the first
  hard failure.
- `check-manifest.mjs` fails closed: every required suite must have a manifest,
  every canonical file exactly once, zero skips/todos, and the lane discoveries
  must partition `discover.complete.json`.
- `gate.mjs` requires `success` from every job the profile implies, including
  `discover` and `evidence`. A missing, skipped, cancelled or failed job fails;
  a merge group must be Full.
- `check-docs.mjs` resolves documentation links and written paths.
- `api-shards.mjs` and `run-api-shards.mjs` run the DB lane in three isolated
  shards from one migrated template; the core shard starts empty so migrations
  run from scratch.

## Evidence

Every suite job uploads its evidence directory as a GitHub Actions artifact
(first-party `actions/upload-artifact`). The evidence job downloads them all,
regenerates the plan from the prepare outputs and runs the checker. A missing
artifact is a failure, so an upload problem can never read green.

Manifests are schema-versioned JSON. `bodyMs` is the sum of assertion durations;
`collectAndEnvironmentMs` is the file window minus that sum, because Vitest
reports no finer split. `history.mjs` folds the manifests into
`shard-history.json`, the per-file timing the shard planner reads; a file absent
from history is cold and gets its lane's cohort median.

## Profiles

Minimal covers Markdown in `docs/` (except `docs/README.md`), `broad-research/`
and `README.md`, regular CSS edits and additions, and Svelte edits proven
style-only. Lean runs static checks (Biome, tooling and admission tests), the
fast shards, arch, the shared cohort, the grouped editor/package checks, and the
build; edits to `AGENTS.md`, `apps/api/AGENTS.md` and `docs/README.md` run Lean
so the full tooling and arch gates cover routing changes. Heavy joins Lean for
`packages/**` or `apps/editor/src/lib/{layout,render,authoring}/**`. API joins
Lean for `apps/api/**` (excluding `apps/api/AGENTS.md`) or `packages/**`. Full
runs at merge group or manual dispatch. The highest applicable profile wins, and
a merge group must be Full.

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
CPU slots and max(3 GiB, 25% of RAM) reserved for interactive work. The client
starts it detached on an owner-only Unix socket. Use:

```sh
npm run test:admitted -- run --mode fast
```

The wrapper passes the granted slot count to Vitest as `--maxWorkers`. A request
that does not fit queues; a request larger than the budget is refused rather
than overcommitting. `npm run harness:admission` is the conformance test.

## Merge queue

The owner activates the prepared ruleset `.github/rulesets/main-branch.json`.
It permits merge commits and sets the queue method to `MERGE` to preserve packet
history and blame-ignore SHAs, with one entry per batch, `ALLGREEN`, three
concurrent builds and a 60-minute check response timeout. Apply or restore it
with:

```sh
gh api --method PUT repos/Biskiq/spatial-sketch-editor/rulesets/22803329 \
  --input .github/rulesets/main-branch.json
```

The native golden job is folded into the regular jobs: the fast lane asserts
Linux x64 and runs the geometry corpus, the grouped checks run
`check:geometry-core`, and the arch lane runs the geometry boundary. Add a
distinct platform obligation for any new native backend or ABI.
