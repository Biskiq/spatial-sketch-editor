# Merge-queue reliability incident record

**Date:** 2026-12-21. **Scope:** recurring merge-group failures after green pull-request CI.
**Primary incident:** PR #634 (WS2). **Historical incidents:** #627, #629, #617, #610.

## Finding

The same pull-request content repeatedly passed ordinary PR CI and then failed in the merge
group. Four of the five historical failures were wall-clock test timeouts whose budgets sat too
close to CPU-bound runtimes. GitHub-hosted runner speed varies between jobs: on PR #634 the
merge-group retry and the PR run tested the identical tree, yet one fast shard ran 38% slower
(sum of test durations 540 s on the PR runner, 748 s on the failed merge-group runner; every
test file slowed proportionally). The ML11b test took 3394 ms in the PR run and 5202 ms in the
merge-group run against Vitest's implicit 5 s default.

Each earlier fix widened one file's budget (atmosphere residency, WS6-measure, Stage 6a), which
fixed that file but left the next new CPU-bound fast-lane test exposed to the same 5 s default.
Only the architecture lane had an explicit 30 s budget.

One incident had a different mechanism: PR #617's forward-transport test derived its accepted
snapshot and sampling seed from random Three.js material UUIDs, so the Monte Carlo estimate
varied per run and occasionally exceeded the 0.035 relative tolerance (0.035529). That was
fixed in `cb1d08445` by pinning material UUIDs.

No workflow defect was found. PR and merge-group runs used the same classifier output, test
command, shard split, Node version, install steps and required check (`merge gate`). Merge
queue `check_response_timeout_minutes` is 60 while runs took 4–9 minutes. Fast shard 2 carries
about 1.7x the test time of shard 1 (914 s vs 540 s), but PR #634 failed in the lighter shard 1
on a slow runner, so shard balance is not causal and was left unchanged.

## Incidents

| PR | Merge-group run | Failed test | Failure | Runtime vs budget | Content vs PR CI | Correction |
| --- | --- | --- | --- | --- | --- | --- |
| #610 | `50118718798` | `atmosphere-residency.test.ts` E1 residency | `Test timed out in 5000ms` | 5037 ms vs 5000 ms | Same tree as green PR head `174db918` | `09cf2def4` suite timeout 30 s (effective) |
| #617 | `50193274435` | `forward-transport-physics.test.ts` A10 & A4 | `AssertionError: expected 0.035529… to be less than 0.035` | tolerance boundary | Same tree as green PR head `62e1ca42` | `cb1d08445` pinned material UUIDs |
| #627 | `50536919535`, `50537996191` | `stage-6b-ws6-measure.test.ts` (3 cases) | 2x `Test timed out in 5000ms`, 1x `60000ms` | 5.3–6.6 s vs 5 s; 70.4–83.6 s vs 60 s | PR run `50534950582` checked out merge `45bba70` on main `0d4d4131`; main merged #628 (WS6 tests) during that run at 20:19:51; merge group merged onto `b09d79e9` (tree `4746ca57`) | `f9bae0981` budgets 60 s / 180 s |
| #629 | `50569699412` | `stage-6a-integration.test.ts` five-transition case | `Error: timeout: gain transition` | 31.1 s vs 30 s wait | Same tree as green PR head `c3f50847` | `97aa35062` waits 90 s, test 180 s |
| #634 | `50717815301` | `layout-core/tests/ml11b-retained-mixed.test.ts` | `Test timed out in 5000ms` | 5202 ms vs 5000 ms (PR run 3394 ms) | Identical tree `dbccdf174` for PR head `d070227d`, failed merge group `33954d90`, and passing retry `ec778a4d` | This change |

PR #634's retry (`50722067969`, 03:34–03:42 UTC) passed on the identical tree and the PR merged.
That retry is evidence of nondeterminism, not of a fix.

## Corrections

- Shared lane budget in `tools/ci/test-budgets.mjs` (`LANE_TEST_TIMEOUT_MS = 30_000`), applied
  to the root package projects, every editor Vitest config and every package Vitest config. This
  gives the same explicit floor the architecture lane already used. Assertions, test populations,
  classification, sharding and required checks are unchanged; no retries were added.
- `packages/layout-core/tests/ml11b-retained-mixed.test.ts` declares its own 30 s budget because
  it runs a median-of-nine compile benchmark beside two 30-Wall document builds.
- `tools/ci/ci-reliability.test.mjs` (run by `npm run test:harness` in the static job) guards the
  shared budget: at least 30 s, imported and applied by every Vitest project, and no retries.
- The fast job logs runner CPU count, CPU model and memory to correlate future slow-runner
  incidents.

## Verification

- Before: under 24 busy-loop CPU hogs on an 8-core host, the ML11b test reproduced
  `Test timed out in 5000ms` (test ran 6176 ms).
- After: under the same load the test passed four times: 7392 ms, 7979 ms and 8336 ms through
  the root fast project, and 10314 ms through the standalone layout-core config.
- Temporary 5.5 s probe tests with no explicit timeout passed in both the layout-core project
  and the editor fast lane, proving both configs inherit the 30 s budget.
- The ML11b, atmosphere-residency and forward-transport-physics files pass together
  (12 tests); `npm run test:harness` (13 tests), `npm run check:docs` and `npm run lint:ci`
  pass.
- Routine cost is unchanged: same jobs, same two shards, same tests; only explicit budgets and
  one diagnostic log line were added.
- Merge-group verification on this branch needs owner enqueue after PR CI passes.

## Remaining risks and recommendations

- GitHub-hosted runner speed variation is external and remains. A CPU-bound test that needs more
  than 30 s must declare its own budget; wall-clock timeouts are not performance assertions.
- Fast shard 2 is heavier than shard 1. A workload-balanced shard map is an optional follow-up,
  not a demonstrated cause of these failures.
- Merge queue settings need no change: `check_response_timeout_minutes` 60, `max_entries_to_build`
  3, `grouping_strategy` ALLGREEN and single-entry merge all match observed 4–9 minute runs.
- WS2 has no established production defect: its code was identical in the green PR run, the
  failed merge group and the passing retry. It merged after the retry.
