# Qualification execution (QEI)

QEI runs G4 qualification witnesses independently, keeps their evidence while its inputs are
unchanged, and shows every declared gate even when the product it checks is withheld. It changes
how witnesses are executed, not what they accept: sample budgets, thresholds, fixtures and the
floor-M2 requirement are those of the mounted runner.

## Use it

Run from the repository root, on the floor M2, with sources committed. Use Node 26 throughout: the
Node version is part of the evidence identity. A fresh worktree needs `npm ci` and
`npm exec -w @portfolio/editor -- svelte-kit sync`.

```sh
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs --lane=ws1-preview --plan
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs --mechanism=relight,preview --preflight
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs --lane=ws1 --missing
node tools/qualification/report.mjs apps/editor/tests/e2e/g4-stage-6b/witnesses.mjs --lane=ws1 --gates
node tools/qualification/coord.mjs status
node tools/qualification/witnesses/run.mjs
node tools/qualification/preflight.mjs --manifest=<manifest.json> --observations=<checkpoint.json.gz>
```

| Lane | Runs | Waits on WS6/WS8 |
| --- | --- | --- |
| `ws1-preview` | Preview initial publication and root history only | no |
| `ws1` | WS1 full-scene readback, G4 publication, Preview, WS0 identity | no |
| `integrated` (default) | every mounted witness, full journey | yes |

`--witness=<id,...>` selects single witnesses; `--mechanism=<m,...>` selects witnesses by optical
or lifecycle mechanism (`dielectric`, `spectral`, `explicit-u`, `relight`, `epoch`, `matte`, etc.);
`--list` prints the phase plan and runs nothing; `--plan` prints a full dry-run with historical
phase cost projections, exact changed files since the latest run, preserved failures and preflight
blockers without launching Chromium; `--preflight` validates readiness and exits non-zero if blocked;
`--missing` skips witnesses with compatible, stable, healthy **passing** acceptance evidence (and
exits non-zero if any selected witness has a preserved compatible failure, unhealthy `run.health`, or
unstable outcome — even in mixed selections where newly run witnesses pass, a failed gate never
silently resumes past a recorded failure). The runner refuses a busy host and a second concurrent
qualification. `--allow-contended` runs anyway and records diagnostic evidence.

For the full G4 experimental cost audit, 8-class numerical reuse policy, reusable FP64 witnesses,
statistical experimentation study, concurrent-agent hardware protocol (`coord.mjs`), and CP05–17
playbook, see [experimental-efficiency.md](./experimental-efficiency.md). Before launching mounted
or multi-minute runs for CP09–17, apply the
[analytical-first optimization contract](../../plans/t2-light-and-form/g4-synthesis.md#analytical-first-optimization):
hand-bound complexity, populations, memory coexistence and critical path first, run cheap
falsifiers (`witnesses/run.mjs`, focused tests, `--plan` / `PLAN=1`) with event-triggered proof
that the target mechanism executed, record forecast vs actual cost and downstream reuse, and stop
exploratory repetitions when additional runs cannot change the decision. Formal acceptance runs
remain full-strength under the guarantees below.

Evidence is stored in `<git common dir>/qei/`, shared by all worktrees and never committed.
Machine-level hardware reservations (`coord.mjs` and `heavy-qualification.lock`) live in a
machine-scoped directory (`machineCoordDir()`, decoupled from `QEI_STORE`) so isolated evidence
stores on the same host still respect each other's reservations.

## Guarantees

- **Gates cannot disappear.** A witness's gate ids are declared in `inventory.json`, checked by
  `npm run test:harness`. Withheld output gives `not-observed`; a missing or undeclared gate fails.
- **Dispositions.** `pass` and documented `not-applicable` satisfy a gate. `fail`, `not-observed`,
  `blocked` (prerequisite failed) and `outstanding` (downstream capability not landed) do not.
- **Reuse fails closed.** Evidence is reused only when the production, harness and toolchain
  files, the host and the run configuration all match. Unknown inputs are incompatible, and the
  report names what changed. A source change during a run invalidates that run.
- **No favorable-run selection.** A compatible failure is retained. A later pass on the same
  inputs reads `unstable`. An environmental interruption is excluded only by
  `report.mjs <module> --void=<runId> --reason="..."`, which is recorded.
- **Gate code is not an input.** Observations are checkpointed and re-evaluated with the current
  gates, so changing a gate or landing a capability needs no rerun.
- **Tiers.** `acceptance` needs the floor M2, a ready host, committed sources and a completed run.
  Anything else is `diagnostic`. Programme acceptance also needs every entry in `OBLIGATIONS`.

## Adoption

- **WS1:** take this branch's harness files (they extend `c83041bd5`), run `ws1-preview` while
  fixing the Preview regression, then `ws1` once for requalification.
- **WS6-correct:** set `ws6-correct.landed` to `true` in `capabilities.json` when it lands.
- **WS8:** owns `ws6.full-scene-g4-qualification` (14 gates) and `ws6.matched-g4-on-qualification`
  (15 gates), transferred from WS6 on 2026-12-21 with ids, gates and thresholds unchanged. It also owns
  `ws6.exhibition-artwork-qualification` (17 gates), added on 2026-12-22 when WS6's matte witness
  moved to a matte court. All three need `ws8-explicit-u`, because the exhibition's glossy dielectrics can only be qualified by the
  explicit-U path. They block WS8: #638 is not merge-ready until all three pass at acceptance tier on its
  head with `ws8-explicit-u.landed` set to `true`. WS8 also adds its own witnesses, regenerates
  `inventory.json`, and removes `ws8.spectral` from `OBLIGATIONS`.
- **Offline references & frozen problems:** `cachedReference()` and `cachedArtifact()` in `qei.mjs`
  key immutable JSON and multi-file binary artifacts by problem, algorithm, precision, sampling and
  generator digest (verified by SHA-256 on every read). Both
  [`gpu-parity`](../../../apps/editor/tests/e2e/g4-stage-6b/gpu-parity/parity.mjs) (supporting `--plan`
  and `--only=<parts>`) and
  [`gpu-photons`](../../../apps/editor/tests/e2e/g4-stage-6b/gpu-photons/photons.mjs) (supporting
  `PLAN=1` and comma-separated `ONLY=a,b`) cache their frozen problem artifacts and acquire the
  exclusive `gpu-timing` lease via [`coord.mjs`](../../../tools/qualification/coord.mjs). What the
  GPU draws is never kept.
- **Numerical evidence & independent witnesses:** [`evidence-store.mjs`](../../../tools/qualification/evidence-store.mjs)
  stores content-addressed sufficient statistics for numerical campaigns (supporting millisecond reader/judge
  replays and component-level invalidation while failing closed on any sampling/support/RNG drift).
  [`tools/qualification/witnesses/run.mjs`](../../../tools/qualification/witnesses/run.mjs) runs 10
  independent FP64 mathematical/physical witnesses (`W01–W10`, <0.5 s) before expensive campaigns.
- **Mechanism-exercise verification:** Experiment manifests may optionally declare `mechanismChecks`
  validated by `validateExperimentManifest()` (rejecting unknown fields within check declarations
  while preserving unrelated top-level manifest fields) and evaluated post-run via
  `evaluateMechanismChecks()` or `preflight.mjs --manifest=<path> --observations=<path> [--json]`
  (accepting flat plain-object counter maps or checkpoint envelopes using the reserved
  `mechanismCounters` field). Exits `0` only when the manifest is valid and all declared checks are
  `exercised` (or none declared); unexercised, missing, or invalid runs exit `1` (probabilistic
  `continue-exposure` runs are identified via `--json` with `valid: true` and `stopExploratory: false`;
  see [experimental-efficiency.md](./experimental-efficiency.md#mechanism-exercise-verification-mechanismchecks-for-cp1017)).
  An exercised mechanism establishes experimental relevance only — never correctness, performance, or
  qualification.

A new witness calls `gate(id, check)` unconditionally and wraps observations that may be absent
in `need()`.

`--trace-gc` records Chrome garbage collection beside the run and lists each slice over 16 ms
with the collection time inside it (`row.gcTrace`). Tracing has a cost, so these runs are always
`diagnostic`.

## Decisions

| Decision | Reason |
| --- | --- |
| Extend `mounted.mjs`; files, no service or database | The smallest design that meets the obligation |
| One coarse dependency group set for all mounted witnesses | They observe the same product; finer groups risk stale evidence |
| Preview waits for its own terminal and a current final pass carrying G4 | The Stage convergence waits do not affect what this witness checks |
| Canonical witnesses keep every earlier action | Their acceptance depends on journey history |
| Cell size, qualified-pixel and matched-ON gates belong to WS8 | They need both WS6 output and WS8's explicit-U receivers. Transferred by the programme owner on 2026-12-21; WS6 lands first and is not fully qualified until they pass |

## Turnaround

All times are from the floor M2.

| Selection | Production code | Time | Basis |
| --- | --- | --- | --- |
| Full journey | WS1 `c83041bd5` | 155 min | measured, retained WS1 run |
| `ws1` | WS1 `c83041bd5` | about 34 min | projected from that run's phase times; not measured |
| `ws1-preview` | WS1 `c83041bd5` | 20 min 16 s, **not finished** | measured, busy host; see below |
| `ws1-preview` | `main` | 2 min 35 s | measured, busy host |
| `--witness=ws0.identity` | `main` | about 15 s | measured, busy host |

In the WS1 `ws1-preview` run, Preview published a provisional product but was still refining when the
20-minute wait limit ended the phase. It is therefore a failing run, not a time to completion, and
the time WS1 will see on a quiet host is not yet known.

On `main`, G4 withholds early (`ordinary-partition-unqualified`) because WS1's dielectric partition
has not merged, so its times are not a like-for-like comparison with the WS1 baseline.

## Verification and status

- Every phase of the full plan ran on `main` production code with settle limits cut to 30 s: 16 of 16
  phases completed in 7.3 min and all 260 gates were reported. This checks the runner; it is not
  qualification evidence.
- Replaying the retained WS1 run through these gates matches 246 of the 248 original gates with no
  verdict difference. Of the other two, one was reworded and one was not recorded in that run.
- The WS1 `c83041bd5` Preview run did not reproduce the `invalid-root-history` refusal recorded in the
  retained run. Its final commit was never reached, so this does not show the regression is fixed.
- No acceptance-tier run exists yet: the host was in use by other work.
- WS1 has integration instructions on #632. WS6-correct and WS8 have adoption notes on #637 and #638
  and need no change until this is on `main`.

## Limits

- One browser session per run. Resume restarts at the witness, not in the middle of a phase.
- Any production or harness change invalidates every mounted witness. This is deliberate, and
  narrower dependency groups would need proof that they are safe.
- `cachedReference()` serves numerical references only. A mounted witness never reads one.
- Evidence is local to one clone and has no automatic cleanup.
- Capacity, responsiveness and watchdog qualification on the physical M2 are outside this runner. The
  `ws7.m2-capacity-responsiveness-watchdog` obligation tracks them against
  [Stage 6b §5.3](../../plans/t2-light-and-form/g4-stage-6b.md#53-responsiveness-and-continuity-targets):
  zero worker units over 32 ms, frame p95 ≤33.3 ms and ≤10% over G4 off, and cancellation p95 ≤50 ms.
  Units over 16 ms are diagnostics.
