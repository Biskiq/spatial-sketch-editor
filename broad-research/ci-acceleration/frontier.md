# Experiments and the discrete replay

Use the [original 100-run measurements](measurements.md) for the observed workload. These experiments settle choices the first audit could not. Product revision 97a5960a9, installed Vitest 3.2.7, on a local 8-core/16 GiB Mac with Node 26.7.0. The historical Linux baseline used Node 22.23.5. Local timings choose isolation and action boundaries. They are not CI speeds. Scripts are in the [probe notebook](probe-notebook.md).

## What we ran

**Isolation.** Each cell is one fresh Vitest invocation, one fork worker, a pinned file population and the lane's mode (`--mode fast` or `--mode arch`). The sequence was isolated/shared/shared/isolated with file-shuffle seeds 17/17/73/73. Flags: `--maxWorkers=1 --sequence.shuffle.files --sequence.seed=<seed>`, plus `--no-isolate` for shared. The stopwatch includes process startup.

| Environment and entry stems | Cases | Isolated seconds, seeds 17 / 73 | Shared seconds, seeds 17 / 73 | Decision |
| --- | ---: | ---: | ---: | --- |
| Layout core: wall-chain, section-representation, snap, identity-capture (all prefixed layout-) | 220 | 3.67 / 2.88 | 2.10 / 2.10 | Eligible for one bounded pure cohort. |
| Editor layout: wall-face, wall-mesh, wall-unfold, layout-wall-development | 86 | 3.34 / 3.41 | 2.38 / 2.45 | Eligible in a dedicated editor-cwd worker. |
| Stage route: mounted-stage-drawing, mounted-height-sheet, mounted-stage-measure-and-erase, mounted-stage-pointer-lifecycle (spatial-route-gesture family) | 51 | 21.60 / 19.15 | 11.27 / 9.34, **47 failures both times** | Keep file isolation. Shared timings have no value as passing performance. |
| Arch: camera, geometry, visitor, design | 94 | 6.50 / 5.16 | 3.97 / 3.52 | Share immutable facts. The four-file cohort passed both orders. |

Route failures included a DOM hierarchy exception during mounting. These files install hoisted mocks and build their own route state. We did not establish that resetting any single global fixes them. On isolated route seed 17, collection alone took 10.25 s, bodies 8.38 s and environment 1.66 s. On isolated editor-layout seed 17, collection was 1.40 s against 0.90 s shared.

Module graph evaluation, setup and environment restarts are real costs, even where little can be removed from assertions. Allow reuse only for the audited class, and run fresh on order, teardown, loader or toolchain changes. Green in two orders does not establish hermeticity.

**Fragmentation and deletion.** We parsed tracked test/spec and arch-case source with TypeScript, normalized each literal callback without comments and compared hashes. 745 files matched; there were four repeated-body groups with twelve extra copies. The scan misses generated cases and semantically equivalent code. Two apparent pairs exercise different data and stay: catalogue tiles/thumbnails, and layout fixture validation.

Ten Stage facade files share one byte-identical prelude. A disposable merged entry kept the first prelude and registration test plus each file's distinct feature describe. The ten originals (46 cases) and the merged entry (37 cases) all passed with one worker, at 8.77 vs 3.80 s. We then replaced the deferred `queueMicrotask` notification in the [binding scheduler](../../apps/editor/src/lib/authoring/stage/facade/adapter-bindings.ts) with an immediate call. All ten copies failed on event order. The merged suite had one matching failure and 36 passes. This supports deleting nine executions. It does not prove that unrelated facade regressions are covered.

Seven heavily fragmented prefixes hold **65 files and 438 registrations**: 17 spatial-route-gesture, 13 layout-wall-manipulation, ten stage-facade, eight unit-acceptance-conformance, six scene-editing-surface, six scene-operation-acceptance and five stage-host-acceptance. The two large mounted and layout families cost 37.4 and 5.58 aggregate body-seconds in the hosted reference. Extract common setup only where mocks, environment and teardown are identical. Put pure Height Sheet transitions and planner relations in a Node cohort with narrow imports. Keep keyboard/pointer dispatch and reactive subscriptions in an isolated route fixture.

**Native forms.** In a disposable copy we moved the second independent evaluation and digest assertions into each valid profile's manifold case, reusing the first mesh. Every digest, refusal and mesh assertion stayed green. Registered cases fell 125→77, valid-shape extrusions 144→96, and body time went 281→296 ms in one pair. The two geometry canaries from the [catalog](../../tools/canaries/catalog.json) still kill the folded corpus: **11-orientation-sign** fails 99 tests before and 51 after, and **12-mesh-digest-multiplier** fails 48 before and 48 after. Counts, compute and catch-rate are three separate measures.

**Duplicate P23B.11 builds.** [The freeze](../../packages/layout-core/tests/p23b11-correspondence-reference.test.ts) builds `liveRows` once at module load. Its 24 per-row tests only compare entries, so deleting them saves registrations and loses per-row failure localization; it saves no evaluation. Two real duplicates exist:

- the nonce test rebuilds the planner rows under the identical default capture;
- the four-row production-carry freeze re-analyses rows the preceding test has just analysed in the same configuration.

Reusing `liveRows` and memoizing the production-carry analyses kept all 38 cases green. Wall time fell from a median 7.02 to 5.83 s and summed bodies from 3.72 to 2.94 s (three alternating runs each). The heavy [differential](../../packages/layout-core/tests/correspondence-reference-differential.heavy.test.ts) evaluates with an observer in both modes. The fast file is the only unobserved evaluation of the whole table on the production configuration, so the two must not be merged.

**Minimization stress test.** We ran the 45-case Stage Height Sheet suite clean, then once per small production-decision change, with one worker and the source restored between runs. The four training faults were:

- disabled clamp (2 failing cases);
- inverted nearest selection (5);
- inverted lower-Level tie (1);
- inverted detent rank (0).

Enumerating subsets of the killing cases, minimizing cardinality then clean duration, left two tests covering all three killed faults: the range-change clamp and the nearest-zero Level/tie tests. The held-out faults were inverted unpin membership, positive chip sign and pin sorting. The full suite caught all three (2, 3 and 2 failures); the two witnesses caught **none**. Deleting the other 43 on training coverage would lose real protection.

The existing detent test claims to exercise a tie, but its inputs exercise proximity and refusal. We strengthened that case with two equidistant ticks at 0 and 0.75 m, a query at 0.375 with tolerance 0.375, and reversed input order. Reversing the [priority comparison](../../apps/editor/src/lib/authoring/stage/stage-horizon-ticks.ts) then failed the strengthened case while the rest stayed green. No new case was added.

**Bazel feasibility.** We used Bazel 7.4.1 for Darwin/arm64 with its published SHA-256 verified. Two temporary WORKSPACE roots had distinct output bases and one shared disk cache. A minimal Starlark rule declares the real geometry golden file as its sole input and passes only if the expected export is present. External elapsed:

- first invocation **5.41 s**;
- warm **0.08 s**;
- unrelated added file **0.07 s**;
- second workspace **1.75 s** (one disk-cache hit);
- changed export **0.16 s** (action failed);
- restored input **0.07 s** (cache hit).

This proves incremental execution, content invalidation and cross-workspace local reuse for this mechanism only. It did not certify geometry, a DB, Node packaging, a remote fleet or a trusted receipt.

### Nx probe

We used a disposable git worktree of the audited tree. Nx 24.1.0, @nx/vitest, @nx/vite and @nx/js were installed with `--ignore-scripts`. npm verified registry signatures for 768 packages and attestations for 229, including `nx`. The `@nx/vitest` plugin was scoped to the four package Vitest configs, with `ciTargetName: test-ci`. The unscoped plugin failed to load two prototype Vite configs. Daemon off, no Nx Cloud.

- **Inference.** Nx found all seven workspaces. Geometry-core got `test`, `test-ci` and one `test-ci--<file>` child per test file. Every child's inputs are `default` (the whole project), `^production` (dependencies' production files), tsconfig files, the Vitest version and `CI`.
- **Affected.** Nx 24 runs task-based affected by default. `nx affected -t test-ci --files=packages/layout-core/src/level/document-gate-changed.ts --explain` selected **132** tasks: every Layout child, including heavy and fixture files, plus all 33 project-model children. The static import closure reaches **2** Layout tests from that file.
- **Atomizer without Cloud.** `nx run-many -t test-ci` exited with "should only be run with Nx Cloud". Naming the 33 project-model children directly worked:
  - 32.6 s cold at parallelism 4, against 7.9 s for one Vitest process over the same files;
  - 0.62 s with every child a cache hit;
  - after `nx reset --only-cache`, all 33 reran (35 s), so no false hit.
- **Cache location.** The 24.1.0 source stores the default cache and DB under `~/.nx/<sha256(remote identity + path)>`. That pools every checkout of the same remote on the machine. A configured `cacheDirectory` or `NX_CACHE_DIRECTORY` opts out. Analytics are opt-in and stay off when unset.
- **Ultracache client.** The open-source client imports per-task input globs that Nx Cloud returns for HEAD. It falls back to declared inputs when none exist. It records nothing itself.
- **Daemon.** 131 MB resident after graph and affected queries.

The probe left the user's checkouts untouched. The worktree, the `~/.nx` entry and the daemon were removed afterwards.

**Deployment timing.** The GitHub Deployments API records Vercel Production for all 18 sampled merge commits. Success came a median **104 s** after merge (82–131 s). Vercel created no record before success.

## Critical path after the fast lane shrinks

In the reference Full, fast finished at 09:02:51 UTC. Without it the join would wait on API (08:59:39), then arch (08:59:19) and build (08:59:15). Hosted medians across the 18 groups:

| Lane | Median command (s) |
| --- | ---: |
| fast | 280.5 |
| API | 65.5, plus 14 s service setup |
| arch | 55 |
| build | 41.5 |

Measured hosted setup per lane job is 27–38 s (checkout, Node, `npm ci`, sync). The DB job's setup includes its service.

The existing Full TAP log puts 177 bodies at 58.23 s. **Authentication/session/origin takes 36.26 s and durable project lifecycle 17.52 s.** Three clean DB shards (auth/session/origin, project lifecycle, everything else) bound the DB path at about 44 s, *if* warm provisioning of 3 s and startup of 5 s hold. Those two values are assumptions; no three-way timing was taken. The DB envelope is `apps/api` plus every workspace it depends on. project-model depends on camera-core and geometry-core. The earlier frontier's three-path bucket omitted those two and under-approximated the envelope.

## Discrete replay of the 18 integrations

**Method.** The same 18 pairs as the [measurements](measurements.md#paired-runs-and-candidate-selection). Deltas come from git, using the three synthetic PR merge commits fetched for the pairs whose trees differ. The plan follows the [policy's selection rules](proposal.md#integration-policy):

- **Fast files:** the static import closure of the delta, plus every fast test of a consequential package whose workspace envelope changed, plus editor Save/F4/visitor/publication tests whenever editor source or packages changed.
- **Lanes:** arch, check and build, heavy, package check, and API check plus DB, each by its roots.
- **Broad changes:** every lane.

The readiness preflight ran that plan on the PR candidate. At the group, an obligation hits only if the preflight ran it *and* its result applies to the group tree:

- identical tree, or a difference classified docs-only;
- DB only on an identical tree;
- the history-reading `shipped-model-pins` test only if main's ledger blob is unchanged.

Anything else is a whole miss. Misses run on hosted runners:

- **Per lane:** measured median setup plus command.
- **Fast:** longest-first into four shards. A file costs its measured body time plus 0.82 s (the reference run's collection, environment, transform, setup and prepare spread over 605 files), scaled so the whole lane equals the measured 280.5 s.
- **Integration wall:** the measured hosted Minimal floor (37.5 s: prepare plus join), plus the measured 10 s dispatch gap, plus the slowest miss lane.
- **Ready-to-land:** adds each pair's own measured handoff, enqueue-to-merge minus group wall.
- **Postsubmit:** runs fast tests inside sound workspace envelopes that integration did not run, on two shards.

| PR | Identity | Delta | Fast files PR / group | Group misses | Observed group s | Modeled s | Handoff s | Postsubmit files / s | Merge→prod s |
| --- | --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| #465 | tree+base | code | 255 / 255 | none | 338 | 38 | 35 | 246 / 129 | 112 |
| #467 | tree+base | code | 350 / 350 | none | 480 | 38 | 31 | 160 / 112 | 112 |
| #466 | tree+base | broad | 605 / 605 | none | 303 | 38 | 32 | 0 / 38 | 123 |
| #464 | tree | broad | 605 / 605 | none | 358 | 38 | 24 | 0 / 38 | 103 |
| #463 | tree+base | code | 536 / 536 | none | 343 | 38 | 32 | 57 / 89 | 127 |
| #461 | neither | code | 398 / 398 | DB + API check | 472 | 151 | 18 | 103 / 101 | 131 |
| #462 | tree+base | docs | 0 / 0 | none | 342 | 38 | 31 | 0 / 38 | 114 |
| #459 | neither | docs | 0 / 0 | none | 351 | 38 | 28 | 0 / 38 | 83 |
| #458 | tree+base | broad | 605 / 605 | none | 335 | 38 | 37 | 0 / 38 | 102 |
| #457 | tree | code | 109 / 108 | none | 421 | 38 | 34 | 360 / 154 | 116 |
| #456 | tree | code | 605 / 47 | none | 379 | 38 | 37 | 421 / 173 | 113 |
| #455 | neither | broad | 605 / 605 | every lane | 442 | 151 | 31 | 0 / 38 | 98 |
| #452 | tree+base | broad | 605 / 605 | none | 376 | 38 | 24 | 0 / 38 | 105 |
| #454 | tree+base | code | 255 / 255 | none | 330 | 38 | 31 | 246 / 129 | 98 |
| #451 | tree+base | code | 0 / 0 | none | 452 | 38 | 26 | 0 / 38 | 85 |
| #450 | tree | code | 538 / 206 | none | 367 | 38 | 35 | 262 / 132 | 94 |
| #449 | tree | code | 605 / 536 | 1 fast | 435 | 80 | 27 | 57 / 89 | 102 |
| #447 | tree+base | code | 147 / 147 | none | 337 | 38 | 25 | 321 / 147 | 90 |

**Notes on the misses.**

- **#461.** Main advanced by a documentation-only merge between preflight and group. Every non-DB receipt survives; the DB suite reruns by rule.
- **#455.** A broad change, and main moved underneath it.
- **#449.** Its base moved main's model-pins ledger, so the history reader reruns. It alone costs a fast job's 32.5 s setup.
- **Stacked PRs (#456, #450).** They carry larger PR deltas than group deltas, so the group plan is a subset of the preflight's.

**Results.** Each layer's medians and p95s are in the [proposal](proposal.md#what-the-replay-predicts).

| Configuration | Integration median / p95 s |
| --- | ---: |
| Hosted, misses on 4 fast shards | 38 / 151 |
| 2 fast shards | 38 / 220 |
| 1 fast shard | 38 / 360 |
| 3-way DB split, if its assumptions hold | 38 / 150 |
| Warm pool (6 s dispatch, no setup) | 6 / 76 |

**Whole-window cost.** Only the 18 final revisions are modeled; every other PR attempt keeps its measured cheap-diagnostic jobs.

| Component | Runner-s |
| --- | ---: |
| Cheap diagnostics on all 85 PR attempts (prepare, static, arch, join; measured) | 11,263 |
| One preflight per landing | 9,760 |
| Integration | 1,828 |
| Postsubmit | 2,191 |
| Three uncached daily Full audits (median Full each) | 2,736 |
| **Total** | **27,778** |

The total is **2.69×** better than the observed 74,717. Test-step seconds total **11,724**, 71% below 40,563.

Sensitivities:

| Variant | Runner-s | vs observed |
| --- | ---: | --- |
| Any miss reruns the group's whole plan | 29,242 | 2.56× |
| One extra median Lean preflight per landing (635.5 runner-s, 360.5 test-s) | 39,217 | 1.91×; 18,213 test-s, 55% less |
| One always-on warm runner for 35.35 h | +127,260 | 1.7× the observed total, per runner |

At 0.51 merges per hour, standing capacity can only buy latency at a loss.

**What this replaces.** The earlier fractional scenarios multiplied whole jobs by an average reuse fraction *h*. They charged 12 s warm diagnostics and no standing capacity, and arrived at 8.2–16.6×. Indivisible lanes either hit or miss. On hosted runners every job pays ~30 s of setup, and cheap diagnostics alone cost 11,263 runner-s. The discrete replay is the planning basis.

**50× is out of reach on this workload.** It would allow 1,494 runner-s for the whole window. The measured cheap diagnostics alone exceed it more than sevenfold.

**Single flight versus fan-out.** With 200 consumers of one identical 60 s pure action and 0.3 s per receipt check, single flight costs about 120 s instead of 12,000 s. That is 100× for that one obligation. Two hundred *distinct* changes invalidating the same kernel still need two hundred evaluations. Never add the second fan-out to the first.

**Falsifiers.**

- **Readiness count.** If shadow counts more than one preflight per landing, charge it at 635.5 runner-s each.
- **Integration misses.** If misses exceed a quarter of groups, the median moves off the floor; re-cost with the measured hit rate.
- **Promotion binding.** If Vercel promotion gating adds more than the modeled 14.5 s median, re-cost it.
- **Postsubmit failures.** Count any postsubmit failure as a refined-selection miss. A consequential one invalidates the selection rule for its class.

Do not extrapolate the two passing pure-cohort trials to mounted UI. Do not read the 48 avoided extrusions as a geometry wall-time cut.
