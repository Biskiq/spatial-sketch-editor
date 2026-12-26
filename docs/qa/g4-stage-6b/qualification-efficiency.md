# G4 Stage 6b WS1 · qualification efficiency harvest

> **Scope.** This is the efficiency harvest of the single clean full mounted
> WebGPU run at source commit `db643fbc754f8a915f62cbde801ecc1a2b609c34`
> (`db643fbc7`; evidence bundle `docs/qa/g4-stage-6b/evidence/ws1/`, PR #632
> head `c83041bd5`). The run started `2026-12-21T16:13:08.402Z` and finished
> `2026-12-21T18:54:42.064Z` (161.56 min). It remains the full-run qualification
> record for WS1 and has the 11 failed gates documented below. WS1 acceptance is
> now tracked through the QEI focused lanes (`ws1.preview-initial-publication`
> and `ws1`) in `ws1-evidence.md` and the local QEI evidence store; the QEI
> harness was adopted after this run. This harvest does not change any run,
> gate, witness, threshold, sample budget, production file or qualification
> infrastructure. It is not authorization to refactor the qualification
> infrastructure and does not request a new campaign solely for harvesting.
> Prior-run measurements from commit `0b75fed6caeea0a8568598a29df63e93e2665d59`
> (`0b75fed6c`, 2026-12-21T08:05:44.915Z to 09:48:11.685Z) are comparative only.

## 0. Purpose, method and evidence labels

This report records a qualification-efficiency harvest for WS1. It supports a
later infrastructure improvement assignment before WS7; it does not change any
gate, witness, threshold, sample budget or qualification policy.

**Measured** means read from `mounted.json` (`phaseTimeline`, `phaseSummary`,
witness blocks, capacity snapshots), raw telemetry JSON (`coordinator`,
`capacity`, `caustic` events), collect JSON, or test logs. **Inferred** means
derived from measured event times or job reports and is labelled as such. The
prior run `0b75fed6c` passed 237/249 gates and failed 12 (10 G4 product/cell/
radiance gates + burst `startsDelta 2` + 24 page errors). The final full run
`db643fbc7` passed 237/248 gates and failed 11; its gate list has 248 entries,
so comparisons use each run's own gate list. All final-run numbers below come
from that single run at `db643fbc7`; prior-run values are comparative only.

---

## 1. Campaign summary

| Item | Prior run `0b75fed6c` (measured) | Final run `db643fbc7` (measured) |
| --- | --- | --- |
| Start / end (UTC) | 2026-12-21T08:05:44.915Z / 09:48:11.685Z | 2026-12-21T16:13:08.402Z / 2026-12-21T18:54:42.064Z |
| Campaign wall clock (`startedAt`→`finishedAt`) | 6,146.77 s (102.4 min) | 9,693,662 ms (161.56 min) |
| Gates | 237/249 passed, 12 failed | 237/248 passed, 11 failed |
| Non-product failures | 24 page errors; burst `startsDelta 2` | 0 page errors; 12 warnings; 0 shader issues; 0 crash events; burst `startsDelta 0` |
| Failure list | 10 WS8/WS6 product gates + matched ON radiance; burst; page errors | 9 Stage G4 product/cell/qualified-pixel gates + matched-ON linear radiance + `noDielectric` journey timeout (all 11 listed in §1.1) |
| Peak renderer / browser RSS | 1,163 MB | 906 MB |
| Peak GPU-process RSS | 397 MB | 375 MB |
| Peak CDP JS heap | 122 MB (limit 3,760 MB) | 140.7 MB (140,715,420 B at `initial-settle`) |
| Capacity unified peak / limit | 152,009,868 / 402,653,184 B (37.7%) | 152,012,220 / 402,653,184 B (37.75%) |
| Worker lanes busy (union of Stage + Preview token intervals) | Stage 6,052 s (98.5% wall), Preview 4,964 s (80.8% wall) | Stage 9,604.9 s (99.1% wall), Preview 6,409.5 s (66.1% wall) |
| Focused contract tests | 57/57 in 13.53 s (`focused-contract-tests.log`) | 57/57 in 13.53 s (`focused-contract-tests.log`, 4 files) |

Host for both runs: Apple M2, 16 GiB, arm64, `floor-m2-16gb`, macOS 15.8.2,
Darwin 24.6.0, Node v26.7.0. Backend: WebGPU only. Hardware, browser identity
and provenance remain gated. `contract.provenance.git` records
`trackedSourceDirty: false` for `db643fbc7`; only the runner's tracked evidence
outputs are marked dirty during the run.

### 1.1 Final-run failed gates (`db643fbc7`, 11 of 248)

1. `webgpu: full-scene G4 report keeps the 0.125 m receiver cell size (0.5)`
2. `webgpu: full-scene G4 product is qualified (qualified=false, diagnostic=false)`
3. `webgpu: full-scene G4 retainedQ channel is non-zero (0)`
4. `webgpu: full-scene G4 qualifies every owned pixel (744/143988)`
5. `webgpu: full-scene G4 has no provisional or refused pixels (provisional=0, refused=143244)`
6. `webgpu: matched G4 ON Stage G4 product is qualified (qualified=false, diagnostic=false)`
7. `webgpu: matched G4 ON Stage G4 retainedQ channel is non-zero (0)`
8. `webgpu: matched G4 ON Stage G4 qualifies every owned pixel (744/143988)`
9. `webgpu: matched G4 ON Stage G4 has no provisional or refused pixels (provisional=0, refused=143244)`
10. `webgpu: matched G4 ON Stage linear capture adds positive radiance over G4 OFF (4428.207993733988 -> 157.89021753453522)`
11. `webgpu: noDielectric journey settled on both surfaces (timed out)`

In the same run, Preview's initial G4 job was withheld with
`forward-commit-refused` (23,692 roots, total 53,229 ms) and Preview full G3
stayed at 8,400 owned / 0 unresolved with `caustic-omitted`. That Preview
publication failure was subsequently diagnosed and fixed by the internal
dielectric-reflection folding change (`519150ecf`) and accepted through the QEI
focused lanes; it is recorded here as the behaviour of the full-run evidence
bundle, not as a resolved result of that run.

---

## 2. Per-witness durations

Prior-run values below are measured phase deltas or witness `elapsedMs`;
overheads under ~1.4 s are grouped as orchestration. The final-run column is
measured from the same phase markers and witness fields of `db643fbc7`.

| Witness | Main measured blocks (prior run) | Prior wall (s) | Share | Final wall (s) | Final share |
| --- | --- | ---: | ---: | ---: | ---: |
| Browser start, fixture load, canvas ready | `readyMs` 6.27; boot→canvas 6.427; boot→load 36 ms; load→canvas 3,318 ms | 6.4 | 0.1% | 4.7 | 0.05% |
| Full baseline (settle + first G4 wait + post-G4 settle + full collect/probe/fault) | initialSettle 615.308; G4 stage wait 402.854 (preview 0.019); post-G4 settle 502.915; full collect 19.316; probe 0.027; fault 0.165 | 1,540.6 | 25.1% | 2,012.9 | 20.77% |
| Matched full G4 OFF + ON (waits) | OFF 13.824; ON 482.008; onOutcome 0.020; both collects/probe stage ~1.8 | 497.6 | 8.1% | 789.2 | 8.14% |
| noDielectric replacement + refinement + collect | replaceAndMonitor 597.709; waitCausticStart 0.018; terminal stage 387.704; terminal preview 6.077; post-G4 settle 507.987; collect 1.676 | 1,501.2 | 24.4% | 2,967.1 | 30.61% |
| noDielectric G4 OFF + ON toggles | OFF 10.245; ON 483.991; overhead 0.063 | 494.3 | 8.0% | 537.4 | 5.54% |
| skyEdit | replaceAndMonitor 610.468; waitCausticStart 0.019; collect 1.353 | 611.8 | 10.0% | 791.5 | 8.17% |
| skyGain | replaceAndMonitor 593.111; waitCausticStart 0.030 | 593.1 | 9.7% | 930.0 | 9.59% |
| weatherFog | replaceAndMonitor 256.352; waitCausticStart 0.003; terminal stage 397.725; terminal preview 0.006 | 654.1 | 10.6% | 1,282.8 | 13.23% |
| Interaction burst + post-burst settle | burst off 5.240; burst on 4.757; post-burst settle 228.841; final reads/writes ~0.7 | 239.5 | 3.9% | 377.8 | 3.90% |
| Orchestration/polling/fault overhead | phase-marker overhead ~3.1 s total | ~3.1 | 0.1% | 0.3 | 0.00% |
| **Total** | | **6,146.8** | **100%** | **9,693.662** | **100%** |

Final-run measured blocks behind the table (all times in seconds unless shown):

- Browser start: `startup.readyMs` 4,586 ms; boot→canvas 4,706 ms; boot→load 52
  ms; load→canvas 1,108 ms; canvas-ready→initial-settle gap 0.313 s.
- Full baseline: initialSettle 752.245; Stage G4 wait 523.325 (Preview G4 was
  withheld after 0.017 s on `forward-commit-refused`); post-G4 settle 724.493;
  full collect 11.744; projection probe 0.027; mounted fault 0.159. Wall
  2,012.878 s from the `initial-settle` marker to `caustic-toggle-full`.
- Matched full G4 OFF/ON: OFF 15.086; ON 772.466; `onOutcome` 0.016; collects
  and other readback overhead 1.646. Wall 789.214 s. Preview isolation stayed
  unchanged (`requestedDelta 0`, `publishedDelta 0`).
- noDielectric: `replaceAndMonitor` timed out after 1,200.036 s; waitCausticStart
  0.040; terminal Stage 879.436; terminal Preview 13.290; post-G4 settle
  872.520; collect 1.417; marker gap 0.331. Wall 2,967.070 s. Stage published
  196,608 roots on both terminal states; Preview initial refined product also
  published 196,608 roots.
- noDielectric toggles: OFF 11.791; ON 525.554; overhead 0.072. Wall 537.417 s.
- skyEdit: replaceAndMonitor 789.558; caustic outcome wait 0.027; collect 1.766;
  marker gap 0.125. Wall 791.476 s.
- skyGain: replaceAndMonitor 929.256; waitCausticStart 0.031; marker gap 0.711.
  Wall 929.998 s.
- weatherFog: replaceAndMonitor 434.728; waitCausticStart 0.021; terminal Stage
  842.307; terminal Preview 1.011; marker gap 4.683. Wall 1,282.750 s.
- Interaction: burst OFF 7.912; inter-burst gap 0.868; burst ON 8.803;
  post-burst settle 359.154; final reads/writes 1.103. Wall 377.840 s. The burst
  left the Stage overlay hidden at end (`shown=false`); post-burst settle
  elapsed 359,154 ms and presented the final overlay. `startsDelta 0`.

`phaseSummary` groups the final run differently: phase 1 boot→canvas 4.706 s,
phase 2 initial settle 2,000.921 s, phase 3 full capture 11.957 s, phase 4
journeys 7,297.925 s, phase 5 `0` (the 377.8 s post-burst tail is outside
phase 5 because `interaction-burst` is the last marker). Use the phase timeline
or witness fields for shares.

---

## 3. Where the wall clock goes

### 3.1 Worker scheduling and lane occupancy

- Each surface (Stage, Preview) has its own optical coordinator with
  `workerLimit = 1` (measured in every coordinator event); Stage and Preview
  can execute in parallel, while all worker jobs on one surface serialize.
- Within a surface, G3 (`trace-g3 settled`) and G4 (`caustic-g4 first-valid` /
  `refinement`), plus D1, skylight and navigation, share that single worker
  lane. The coordinator defers `trace-g3 settled` while a same-epoch
  `caustic-g4 first-valid` is queued/active/suspended, and applies 2:1 weighted
  round-robin between `trace-g3 settled` and `caustic-g4 refinement`.
- **Token `started` is not execution start for suspended work.** In the final
  run, Stage noDielectric refinement token 28 spans 2,965.8→4,886.5 s
  (1,920.7 s), while G3 pass token 29 runs 2,965.8→4,139.8 s (1,174.1 s) and
  its G4 report total is 746.5 s; 1,920.7 − 1,174.1 = 746.6 s. Preview token 20
  (refinement) spans 2,965.0→4,899.3 s (1,934.3 s), G3 token 21 runs
  1,182.6 s, and the G4 report total is 751.5 s; 1,934.3 − 1,182.6 = 751.7 s.
- In the full run, cancelling G3 tokens behind first-valid jobs also cause
  resubmission churn: Stage tokens 11/27/43/54 and Preview 19/32/43 are
  submitted with the first-valid job, start at its publication, cancel within
  ~10 ms, and are resubmitted at the same publication. Their queue residence is
  60.9, 112.9, 60.0, 95.0 s (Stage) and 112.8, 60.4, 92.6 s (Preview).

### 3.2 Final-run G3/G4/campaign reconciliation

| Category | Stage | Preview | Combined | Note |
| --- | ---: | ---: | ---: | --- |
| G3 completed pass runtime (`trace-g3` tokens, 12 / 7 passes) | 6,898.1 s | 4,238.1 s | 11,136.2 s | Sum of completed token `started`→`completed`; 0 s for canceled tokens |
| G4 first-valid completed (5 / 5 jobs) | 432.7 s | 423.2 s | 855.9 s | Token durations; first-valid roots 24,576, except withheld Preview initial 23,692 roots |
| G4 refinement completed (3 / 2 jobs) | 2,112.8 s | 1,594.2 s | 3,707.0 s | Report totals: Stage 522.7 + 746.5 + 843.6 s; Preview 751.5 + 842.8 s |
| G4 refinement canceled active time | 2.9 s | 9.7 s | 12.6 s | Token span minus concurrent G3 duration (2.0 + 0.9 s Stage; 2.7 + 7.0 s Preview; inferred) |
| **G4 active execution** | **2,548.4 s** | **2,027.2 s** | **4,575.6 s** | First-valid + completed refinement + canceled active |
| **G3 + G4 active execution** | **9,446.5 s** | **6,265.3 s** | **15,711.8 s** | 162.1% of 9,693.7 s wall because the two surface lanes run in parallel |
| D1 worker tokens (`diffuse-d1`) | 140.7 s | 126.0 s | 266.7 s | Completed token intervals; 11 tokens per surface |
| Skylight + navigation + solid-table | 17.3 s | 17.9 s | 35.2 s | Skylight 9.7 / 13.7 s; navigation 7.6 / 4.2 s; solid-table ~0.02 s |
| **Worker-lane busy (union of token intervals)** | **9,604.9 s** | **6,409.5 s** | **16,014.4 s** | 82.6% of two-lane capacity (19,387.3 s); residual vs active+other ~0.2–0.3 s per lane |
| Worker-lane idle (union gaps) | 88.8 s | 3,284.2 s | — | Stage idle 0.9% wall; Preview idle 33.9% wall, mainly 2,684.4 s while Preview G4 was withheld initially and 540.4 s during Stage-only toggles/next edit |

Reconciliation rules:

- **Active execution** is measured G3 pass runtime plus G4 job report/active
  time. G3 and G4 never execute simultaneously on one surface. Apparent token
  overlap is G4 refinement waiting/suspended behind G3, counted once in lane
  busy time and not as extra active execution.
- **Overlap** is between Stage and Preview lanes: both surfaces run nearly the
  same sequence from the same accepted changes, so their G3/G4 work overlaps
  for most of the campaign. That is why aggregate active time is 1.62× wall.
- **Queue residence**: trace-g3 waits 60–113 s behind each same-epoch G4
  first-valid before being canceled/resubmitted (or 104 s for Stage/Preview
  weatherFog before running); G4 refinement waits 1,174–1,183 s behind G3 for
  the first noDielectric passes; canceled skyEdit/skyGain refinements also wait
  behind G3 before executing only 0.9–7.0 s. Queue time occurs while the lane
  is busy with the other job; it is not idle wall time.
- **Naive token sum overstates work**: G3 11,136 s + G4 token spans (Stage
  first-valid 433 + refinement token 3,287 + canceled spans 1,499; Preview
  first-valid 423 + refinement 2,777 + canceled spans 1,515 ≈ 9,934 s) =
  21,070 s (217% of wall) because suspended G4 tokens double-count G3 time.
  The corrected active figure is 15,711.8 s (162.1% of wall).
- **Idle waits**: the only real idle gaps are boot/fixture (4.7 s), the 11.7 s
  full collect, small inter-step gaps (0.3–9 s), Stage collect gaps, and
  Preview-only gaps during Stage-only witnesses and while Preview's initial G4
  was withheld. No 1,200,000 ms timeout was hit before
  `noDielectricJourney.replaceAndMonitor` reached its 1,200,036 ms limit.
  Polling intervals are 1,000 ms (`waitCausticOutcome`), 250 ms
  (`waitCausticStart`, `waitSettled`, `waitPostG4Settled`) and 150 ms
  (`replaceAndMonitor`); these contribute at most a few seconds across the run.
  `REST_MS = 250 ms` delays G3 after a view change.

### 3.3 G4 job costs (final run, measured)

- **First-valid** (24,576 roots, 5,952 slices; withheld initial Preview 23,692
  roots, 5,735 slices): Stage token durations 60.9, 112.9, 60.0, 95.0, 104.0 s;
  Preview 53.2, 112.8, 60.4, 92.6, 104.2 s. Snapshot report timings exist for
  skyEdit: Stage total 59,928 ms, forward 52,807 ms (88.1%), receivers 1,247 ms,
  reconstruction 2,986 ms, RHS 2,519 ms, coupled-D1 280 ms; Preview total
  60,346 ms, forward 53,213 ms (88.2%), receivers 1,304 ms, reconstruction
  2,993 ms, RHS 2,437 ms, coupled-D1 308 ms. Initial Preview withheld
  (`forward-commit-refused`) total 53,229.4 ms, receivers 1,190.6 ms, admission
  3.8 ms; forward timing was not recorded. Other first-valid report timings are
  not retained in `mounted.json` because the terminal report was overwritten or
  canceled.
- **Refinement completed** (196,608 roots = 6 sources × 8 IID replicates ×
  4,096 roots; 48,960 slices): five reports, total 522,679–843,581 ms; **forward
  517,283–830,280 ms (98.3–99.0% of total)**; receivers 46–133 ms;
  reconstruction 2,869–6,841 ms; RHS 2,250–5,653 ms; coupled-D1 147–1,303 ms;
  admission 3.3–33.6 ms on the final reports; remaining publication/ledger
  overhead is small. Non-forward cost is 5.4–13.3 s per refined job (1.0–1.7%),
  aggregate ~57.0 s across five completions. Canceled refinements executed only
  ~2.9 s (Stage) and ~9.7 s (Preview) active.
- **Matched/noDielectric G4 toggles reuse retained products**: full-scene G4 ON
  `onOutcome` elapsed 16 ms, starts 1→1, published 1→1, roots 196,608; no new
  G4 job. Full OFF waited 15,086 ms; noDielectric OFF waited 11,791 ms and ON
  waited 525,554 ms, both settled with Preview isolation unchanged.
- **G4 report rows** (all measured terminal reports present in `mounted.json`):

| Job / surface | Report state | Roots / slices | Total (ms) | Forward (ms) | Non-forward (ms) | Other timings (ms) |
| --- | --- | --- | ---: | ---: | ---: | --- |
| Initial Stage refinement (full snapshot) | published | 196,608 / 48,960 | 522,679 | 517,283 | 5,396 | receivers 46; recon 2,869; RHS 2,250; D1 147; admission 3.2 |
| Initial Preview first-valid | withheld `forward-commit-refused` | 23,692 / 5,735 | 53,229 | not recorded | 52,038 (receivers only recorded) | receivers 1,191; admission 3.8; no recon/RHS/D1 |
| noDielectric Stage refinement | published | 196,608 / 48,960 | 746,501 | 734,067 | 12,434 | receivers 65; recon 6,841; RHS 4,922; D1 422; admission 4.4 |
| noDielectric Preview refinement | published | 196,608 / 48,960 | 751,457 | 738,731 | 12,726 | receivers 73; recon 6,314; RHS 5,653; D1 465; admission 3.3 |
| skyEdit Stage first-valid | published | 24,576 / 5,952 | 59,928 | 52,807 | 7,121 | receivers 1,247; recon 2,986; RHS 2,519; D1 280 |
| skyEdit Preview first-valid | published | 24,576 / 5,952 | 60,346 | 53,213 | 7,133 | receivers 1,304; recon 2,993; RHS 2,437; D1 308 |
| skyGain Stage/Preview first-valid | published; refinement canceled | 24,576 / 5,952 (inferred) | not recorded | not recorded | not recorded | token durations 95.0 / 92.6 s; canceled refinement active ~0.9 / 7.0 s |
| weatherFog Stage refinement | published | 196,608 / 48,960 | 843,581 | 830,280 | 13,300 | receivers 86; recon 6,628; RHS 5,095; D1 1,303; admission 9.9 |
| weatherFog Preview refinement | published | 196,608 / 48,960 | 842,758 | 829,625 | 13,133 | receivers 133; recon 6,484; RHS 5,074; D1 1,227; admission 33.6 |
| Matched full G4 ON (Stage) | reused retained product | 196,608 (retained) | 16 ms outcome | — | — | starts 1→1; published 1→1; no new job |

- Sample counts are gate-protected: roots = 196,608, 8 replicates × 4,096
  roots, 6 sources, all queued roots complete on completed jobs. G4 memory at
  the full snapshot: ledger peak live CPU 181.1 MB, capacity peak CPU 193.75 MB
  under the 335.54 MB ceiling, resident store moment 15.25 MB, 6,619 receiver
  leaves, receiver accounted 18.76 MB, D1 peak 60.79 MB, dense qualification
  matrix 0 B.

### 3.4 D1, skylight, browser and capture (final run, measured)

- **D1**: completed token sums Stage 140.7 s, Preview 126.0 s (combined
  266.7 s); skylight bounce `settledMs` 30,374 ms; skylight `jobQueue`: 16
  requests, 9 coalesced, 12 starts, 2 aborts. Capacity owners at the full Stage
  snapshot: `lf-surface` 13.94 MB CPU + 8.18 MB GPU, `d1-transport` 59.04 MB
  CPU, `g4-caustic-committed` 34.85 MB CPU, publication owner 34.85 MB CPU +
  1.15 MB GPU.
- **Browser/fixture**: browser launch/page/boot to canvas 4.7 s; initial
  `waitSettled` call itself returns after the first G3 pass (Stage 752.2 s;
  Preview 119.7 s).
- **Capture/readback**: first full collect (G3 channel readback for both
  surfaces, linear + graded captures, JSON + PNG writes) 11.744 s; later
  collects are bounded ≤1.8 s (noDielectric 1.417, skyEdit 1.766; matched
  collects and scaffold gap 1.646). Projection probe 27 ms; mounted fault
  injection 159 ms. Contact-sheet creation and `mounted.json` write occur after
  `finishedAt` is stamped and are outside the 161.56 min total.

---

## 4. Per-G3-pass inventory

**Invariants for every `trace-g3` job**: producer `trace-g3`, purpose `settled`,
generation `g3/1`; view 960×600 is capped at `TILE_MAX_EDGE = 480` to
480×300 with label `tile-resolution-capped`; sample budget is the fixed
cumulative schedule `DEFAULT_PASSES = [1, 4, 16, 64]` (64 spp final; no
adaptive convergence termination); the job publishes intermediate passes at 1,
4, 16 spp and terminates at 64 spp or at the next cooperative chunk boundary
(≤4 ms or 32–256 paths) on cancellation/supersession. The view must rest
250 ms after a view-key change. Inputs invalidate the job when any of view key,
D1 settled serial, D1 sources key, shading table key, active G4 caustic
publication version, or epoch changes (`stage.ts`; `client.ts` dependency is
`${sources.key}|${view.key}`; G4 version is added in the stage input string).
With G4 composition active and qualified, owned pixels are 143,988 and 64 spp
= 9,215,232 paths; with G4 OFF or withheld, owned pixels are 8,400 and 64 spp
= 537,600 paths (measured on g4off and withheld/weatherFog/final passes;
confirmed by collect stats). `stats` currently records paths, triangles,
closures, closureMisses but no wall-clock phase split.

### 4.1 Prior-run completed passes (`0b75fed6c`)

| # | Surface / epoch | Token | Start–end (s) | Duration | Owned px / paths | Trigger and invalidated dependency | Evidence consumed by gate? |
| ---: | --- | ---: | --- | ---: | --- | --- | --- |
| 1 | S `world:1:11:13:24` | 13 | 118–627 | 509 s | 143,988 / 9,215,232 (inferred) | Initial D1 settled + G4 first-valid publication at 117 (caustic version; first pass queued behind first-valid) | Yes: initial settle gate (`initial.settled`), initial overlay state |
| 2 | S `world:1:11:13:24` | 15 | 1,030–1,532 | 501 s | 143,988 / 9,215,232 (measured) | G4 refinement published at 1,030 (196,608 roots; caustic version) | Yes: full collect/readback, matched baselines, full-scene gates |
| 3 | S `world:1:11:13:24` | 17 | 1,553–1,567 | 14 s | 8,400 / 537,600 (measured) | Full matched G4 toggle OFF (caustic clear) | Yes: matched OFF G3/G4/luminance gates |
| 4 | S `world:1:11:13:24` | 18 | 1,567–2,049 | 482 s | 143,988 / 9,215,232 (measured) | Full matched G4 toggle ON (retained product reinstall, 20 ms outcome) | Yes: matched ON product/labels/luminance gates |
| 5 | S `world:1:16:13:29` | 29 | 2,140–2,645 | 506 s | 143,988 / 9.2M (inferred) | noDielectric source change + D1 recompute + G4 first-valid publication at 2,139 | Yes: noDielectric journey settled/epoch/hide/after-overlay recovery gates |
| 6 | S `world:1:16:13:29` | 31 | 3,036–3,543 | 507 s | 143,988 / 9,215,232 (measured) | G4 refinement published at 3,036 (196,608 roots) | Yes: noDielectric collect, WS4a lifecycle, G4 readback gates |
| 7 | S `world:1:16:13:29` | 33 | 3,552–3,562 | 10 s | 8,400 / 537,600 (inferred) | noDielectric G4 toggle OFF | Yes: noDielectric toggle/isolation gates |
| 8 | S `world:1:16:13:29` | 34 | 3,562–4,063 | 501 s | 143,988 / 9.2M (inferred) | noDielectric G4 toggle ON | Yes: noDielectric toggle/isolation gates |
| 9 | S `world:1:22:43:65` | 45 | 4,143–4,832 | 689 s | 143,988 / 9.2M (inferred) | skyEdit source change + D1 + G4 first-valid publication at 4,142 | Yes: skyEdit journey/collect/WS4a lifecycle gates |
| 10 | S `world:1:27:53:80` | 56 | 4,730–5,251 | 521 s | 143,988 / 9.2M (inferred) | skyGain source change + D1 recompute + G4 first-valid publication at 4,729 | No: no skyGain collect; journey fields not gated; only start/count gates |
| 11 | S `world:1:32:63:95` | 64 | 5,334–5,504 | 170 s | 8,400 / 537,600 (inferred; measured owned 8,400) | weatherFog source change + D1 + G4 first-valid 5,278–5,334; G4 composition withheld (`q-readback-unqualified`) | No: no collect; gates read only start/count |
| 12 | S `world:1:32:63:95` | 80 | 5,982–6,146 | 164 s | 8,400 / 537,600 (inferred; measured owned 8,400) | Post-burst G4 first-valid 5,927–5,982 (prior-run defect, startsDelta 2) + burst view key | Yes: post-burst settle, interactionSettled, overlay-shown gates |
| 13 | P `world:2:11:11:22` | 13 | 118–627 | 509 s | 143,988 / 9.2M (inferred) | Same initial change as Stage pass 1 (Preview G4 first-valid) | Yes: initial settle gate (Preview) |
| 14 | P `world:2:11:11:22` | 15 | 1,029–1,533 | 504 s | 143,988 / 9,215,232 (measured) | G4 refinement published at 1,029 | Yes: full collect Preview gates |
| 15 | P `world:2:16:11:27` | 26 | 2,140–2,648 | 508 s | 143,988 / 9.2M (inferred) | noDielectric source change + G4 first-valid publication at 2,139 | Yes: noDielectric journey recovery (Preview overlay) |
| 16 | P `world:2:16:11:27` | 28 | 3,041–3,550 | 509 s | 143,988 / 9,215,232 (measured) | G4 refinement published at 3,041 | Yes: WS4a lifecycle noDielectric Preview, noDielectric collect |
| 17 | P `world:2:22:35:57` | 39 | 4,143–4,656 | 513 s | 143,988 / 9,215,232 (measured) | skyEdit + G4 first-valid publication at 4,142 | Yes: skyEdit journey Preview recovery, WS4a lifecycle skyEdit Preview |
| 18 | P `world:2:27:45:72` | 50 | 4,721–5,244 | 523 s | 143,988 / 9.2M (inferred) | skyGain + G4 first-valid publication at 4,721 | No: no collect; not gate-consumed |
| 19 | P `world:2:32:55:87` | 58 | 5,337–5,508 | 171 s | 8,400 / 537,600 (inferred) | weatherFog + G4 first-valid 5,278–5,337; G4 composition withheld | No: no collect; gates read only start/count |
| 20 | P `world:2:32:55:87` | 67 | 5,919–6,086 | 167 s | 8,400 / 537,600 (inferred) | Burst view key after burst end; no new Stage G4 start is required for Preview | Yes: WS4a interactionSettled Preview readback gates |

**Prior-run canceled/superseded trace tokens (0 s execution):** Stage tokens 11
(initial, 61 s queued), 27 (noDielectric, 54 s), 43 (skyEdit, 55 s), 54 (skyGain,
55 s), 68 (post-burst cancel without started/ended fields); Preview tokens 11
(61 s), 24 (55 s), 37 (55 s), 48 (55 s), 60 (post-burst cancel without
started/ended fields). Each queued behind the same-epoch G4 first-valid and
was canceled at its publication (the pass was resubmitted with the new caustic
version) or at burst end. They add no execution time but add scheduler/event
churn (~284–339 s of trace queue residence per surface, overlapping active G4
first-valid time).

### 4.2 Final-run completed passes (`db643fbc7`)

The final run has 19 completed G3 passes (Stage 12, Preview 7). Owned paths are
`64 × owned`; "measured" means captured in a collect JSON or state snapshot,
and "inferred" means the G4 composition/withheld state fixes the owned count
from the pass trigger and snapshot. Start–end times are milliseconds divided by
1,000, relative to the browser start clock.

| # | Surface / epoch | Token | Start–end (s) | Duration | Owned px / paths | Trigger and invalidated dependency | Evidence consumed by gate? |
| ---: | --- | ---: | --- | ---: | --- | --- | --- |
| 1 | S `world:1:11:13:24` | 13 | 113.1–757.5 | 644.4 s | 143,988 / 9,215,232 (inferred) | Initial D1 + G4 first-valid publication at 112.5 s (24,576 roots); G4 composed | Yes: initial settle gate and initial overlay state |
| 2 | S `world:1:11:13:24` | 15 | 1,280.2–2,005.6 | 725.4 s | 143,988 / 9,215,232 (measured) | Initial G4 refinement published at 1,280.2 s (196,608 roots; report 522,679 ms) | Yes: full collect/readback and full-scene gates |
| 3 | S `world:1:11:13:24` | 17 | 2,017.8–2,032.8 | 15.0 s | 8,400 / 537,600 (inferred) | Full matched G4 toggle OFF (caustic clear) | Yes: matched OFF G3/G4/luminance gates |
| 4 | S `world:1:11:13:24` | 18 | 2,033.4–2,805.7 | 772.3 s | 143,988 / 9,215,232 (inferred) | Full matched G4 toggle ON (retained product reinstalled, 16 ms outcome) | Yes: matched ON product/labels/luminance gates |
| 5 | S `world:1:16:13:29` | 29 | 2,965.8–4,139.8 | 1,174.1 s | 143,988 / 9,215,232 (inferred) | noDielectric replacement + D1 + G4 first-valid at 2,963.4 s (24,576 roots); shares lane with suspended refinement token 28 | No: journey timed out at 1,200 s before this pass completed; gate fails |
| 6 | S `world:1:16:13:29` | 31 | 4,886.5–5,760.6 | 874.1 s | 143,988 / 9,215,232 (measured) | G4 refinement token 28 completed at 4,886.5 s (196,608 roots; report 746,501 ms) | Yes: noDielectric collect, WS4a lifecycle, G4 readback gates |
| 7 | S `world:1:16:13:29` | 33 | 5,774.0–5,785.5 | 11.5 s | 8,400 / 537,600 (inferred) | noDielectric G4 toggle OFF | Yes: noDielectric toggle/Preview-isolation gates |
| 8 | S `world:1:16:13:29` | 34 | 5,785.8–6,311.2 | 525.4 s | 143,988 / 9,215,232 (inferred) | noDielectric G4 toggle ON (retained product) | Yes: noDielectric toggle/Preview-isolation gates |
| 9 | S `world:1:22:43:65` | 45 | 6,413.8–7,100.9 | 687.2 s | 143,988 / 9,215,232 (measured) | skyEdit + D1 + G4 first-valid at 6,413.0 s (24,576 roots; 59,928 ms report) | Yes: skyEdit journey/collect/WS4a lifecycle gates |
| 10 | S `world:1:27:53:80` | 56 | 7,223.4–8,032.1 | 808.7 s | 143,988 / 9,215,232 (inferred) | skyGain + D1 + G4 first-valid at 7,222.2 s (24,576 roots) | No: no skyGain collect; only start/count gates read this journey |
| 11 | S `world:1:32:63:95` | 64 | 8,165.5–8,465.7 | 300.2 s | 8,400 / 537,600 (inferred) | weatherFog + D1 + G4 first-valid at 8,165.5 s (24,576 roots); composition withheld `q-readback-unqualified` | No: only weatherFog start/count and terminal waits; terminal result not read by a gate |
| 12 | S `world:1:32:63:95` | 68 | 9,333.5–9,693.2 | 359.8 s | 8,400 / 537,600 (measured; final `lastPass.owned=8400`) | Post-burst settle; G4 retained product (`startsDelta 0`), composition withheld `q-readback-unqualified` | Yes: post-burst settle, interactionSettled, overlay-presented gates |
| 13 | P `world:2:11:11:22` | 11 | 109.2–124.9 | 15.8 s | 8,400 / 537,600 (measured; initial `lastPass.owned=8400`) | Initial D1; Preview G4 first-valid withheld `forward-commit-refused` at 109.2 s (23,692 roots) | Yes: initial settle/overlay gates for Preview |
| 14 | P `world:2:16:11:27` | 21 | 2,965.0–4,147.6 | 1,182.6 s | 143,988 / 9,215,232 (inferred) | noDielectric replacement + D1 + G4 first-valid at 2,963.5 s (24,576 roots); shares lane with suspended refinement token 20 | No: journey timed out at 1,200 s before this pass completed; gate fails |
| 15 | P `world:2:16:11:27` | 23 | 4,899.3–5,772.3 | 873.0 s | 143,988 / 9,215,232 (measured) | G4 refinement token 20 completed at 4,899.3 s (196,608 roots; report 751,457 ms) | Yes: noDielectric collect, WS4a lifecycle noDielectric Preview gates |
| 16 | P `world:2:22:35:57` | 34 | 6,414.0–7,100.2 | 686.3 s | 143,988 / 9,215,232 (measured) | skyEdit + D1 + G4 first-valid at 6,413.2 s (24,576 roots; 60,346 ms report) | Yes: skyEdit journey Preview recovery, WS4a lifecycle skyEdit Preview, collect |
| 17 | P `world:2:27:45:72` | 45 | 7,206.7–8,026.0 | 819.4 s | 143,988 / 9,215,232 (inferred) | skyGain + D1 + G4 first-valid at 7,205.6 s (24,576 roots) | No: no collect; not gate-consumed |
| 18 | P `world:2:32:55:87` | 53 | 8,165.2–8,467.6 | 302.4 s | 8,400 / 537,600 (inferred) | weatherFog + D1 + G4 first-valid at 8,165.2 s (24,576 roots); composition withheld | No: no weatherFog collect; gates read only start/count |
| 19 | P `world:2:32:55:87` | 57 | 9,333.5–9,692.1 | 358.6 s | 8,400 / 537,600 (measured; final `lastPass.owned=8400`) | Post-burst settle; G4 retained product (`startsDelta 0`), composition withheld | Yes: WS4a interactionSettled Preview readback gates |

**Final-run canceled/superseded trace tokens (0 s execution):** Stage tokens 11,
27, 43, 54, 66; Preview tokens 19, 32, 43, 55. The first seven were submitted
with a same-epoch G4 first-valid job, started at its publication, were canceled
within ~10 ms, and resubmitted at the same publication; their queued residence
was Stage 60.9, 112.9, 60.0, 95.0 s and Preview 112.8, 60.4, 92.6 s (~329 s
Stage and ~266 s Preview of queue residence, overlapping active G4
first-valid). Tokens Stage 66 and Preview 55 carry `cancelled`/`superseded`
events at ~9,324.5 s after the burst without submitted/started fields, so no
queue residence can be derived for them. They add no execution time but add
scheduler/event churn.

---

## 5. Mandatory lifecycle transitions vs redundant recomputation

**Mandatory under current strict gates (gate-consumed):**

- Initial D1→G3→G4 chain and the initial settle pass (gates: initial settled,
  initial G4 published, overlay shown, full baseline).
- Every accepted source change that is gated: noDielectric replacement (journey
  recovery + collect/WS4a + G4 readback), skyEdit (journey recovery + collect +
  WS4a), and the count/start transition for skyGain and weatherFog.
- G4 full-scene matched OFF/ON passes and noDielectric toggle OFF/ON passes:
  gates require new settled Stage passes, matched G3/G4 readback and linear
  captures, and Preview isolation. Removing these passes would fail gates
  unless gate owners change thresholds/witnesses.
- Post-burst G3 passes: gates require a new final pass after the burst,
  interactionSettled final/current readback, and overlay shown.
- G4 refinement passes for full scene and noDielectric produce the 196,608-root
  product consumed by the collected gates. weatherFog refinement is different:
  it is not collected and no gate reads its terminal result (see §10).

**Potentially redundant recomputation (not gate-consumed, or only sequencing):**

- skyGain G3 passes (Stage 808.7 s + Preview 819.4 s, wall ≈930 s) are not
  collected and no gate reads their state; they finish `replaceAndMonitor`
  before the next step. Narrowing to the start/count observation would avoid
  them (conditional; see §10).
- weatherFog G3 passes (Stage 300.2 s + Preview 302.4 s, wall ≈435 s) are not
  collected; only start/count and terminal waits read weatherFog. weatherFog G4
  refinement (Stage 843.6 s, Preview 842.8 s; terminal waits 842.3 s + 1.0 s)
  produced published products, but the post-burst composition remained
  withheld (`q-readback-unqualified`) and no captured pass is read by a gate.
- Canceled refinements skyEdit/skyGain executed only ~0.9–7.0 s each after
  their G3 passes ended before cancellation (~12.6 s total active, inferred from
  token/report overlap) — small wasted work.
- Toggle ON passes are NOT redundant in gate terms (protected); they are the
  largest non-removable recomputation (1,298.0 s wall: full 772.5 s +
  noDielectric 525.6 s).

**Existing reuse already working (measured):** final G3 shading memo counters
reach 5 builds / 1,136,173 reuses on Stage and 5 builds / 1,139,065 reuses on
Preview; G4 receiver geometry cache at the end builds 5 / reuses 5 /
invalidations 4 / releases 4; skylight job queue coalesces 9 of 16 requests;
full-scene G4 ON reuses the retained product (16 ms outcome); G4 relight
retains 4 channels (`retainedChannels=4`) and does not skip forward on this
run (`relightForwardSkipped=false` in the full report). No runner-level
reference cache, checkpoint, resume or witness selector existed in the full-run
runner (the later QEI adoption adds focused lanes and evidence reuse outside
this report's scope).

---

## 6. Runner and CI inspection (full-run runner at `db643fbc7`)

- The full-run runner that produced this bundle (`mounted.mjs` at `db643fbc7`)
  accepts `[outDir] [webgpu]` only; env: `G4_6B_SETTLE_MS` (default
  1,200,000), `G4_6B_BURST_SETTLE_MS` (default same), `G4_6B_BURST_FRAMES`
  (90), `G4_6B_ALLOW_ABOVE_FLOOR`. It has no witness filter, no
  resume/checkpoint, no retry loop. `mounted.json` is written only at the end;
  per-witness collect JSON/PNGs and telemetry JSON are written as the run
  proceeds. A crash or timeout before the end loses the summary and gates, and
  another run starts from boot. The later adopted QEI harness (`#639`) moves
  gates to `witnesses.mjs`, adds lanes, witness selection and retained
  evidence; this harvest reports the earlier full run and does not change it.
- Per-witness execution is fixed sequential order in the full-run runner: boot
  → full baseline → probe/fault → full OFF/ON → noDielectric (replace/toggles)
  → skyEdit → skyGain → weatherFog → burst/post-burst settle. All witnesses
  always run.
- `tools/ci/classify.mjs` only classifies changed paths into docs / editor /
  api / heavy lanes; it has no mounted witness selection. Focused Vitest files
  can be selected by path, but that is outside the mounted runner.
- Reference reuse: none in the runner or `w6a` measurement test (each test run
  regenerates the full independent reference). W5 uses analytic/closed-form
  references; focused logs are reused as static evidence.
- Device qualification: `hostHardware()` requires Mac14,2/7/15, Apple M2,
  16 GiB, macOS arm64, WebGPU; dirty tracked source fails the provenance gate
  (evidence outputs are excluded). Any future witness selection/checkpointing
  must keep these checks and the full gate set.

---

## 7. Independent references vs production transport/convergence

| Evidence | Measured logs (prior/supporting) | What dominates | Reuse/caching opportunity |
| --- | --- | --- | --- |
| W6a closed-box independent reference (`w6a-closed-box-measurement.log`) | 2 tests pass in 107.40 s (test time 30,239 + 75,208 ms). Smooth 8M sun + 6M sky; rough 12M sun + 8M sky + 10M production probes (PROD_STRIDE 2); solid 12M + 8M + 10M production probes. Total 54M reference samples + 20M production probes = 74M. | Independent reference tracing is 54/74 = 73% of samples; production probes 27%. Test durations: sheet 30.2 s, solid 75.2 s. | Inferred: caching deterministic reference fields keyed by probe/seed/roughness could save roughly 70–80 s per invocation; not measured, and requires preserving independent seed streams and reference validity. |
| W5 production/D1 (`w5-production-d1.log`) | 1 file, 4 passed / 20 skipped in 17.57 s (tests 12.11 s); W5a production D1 solve 9,393 ms vs analytic reference; W5b TIR prism. | Production D1 solve inside the test; reference is analytic/in-test arrays, not sampled transport. | Little cache opportunity; already small vs mounted run. |
| Focused contract set (`focused-contract-tests.log`) | 57/57 in 13.53 s (W5a 9.39 s; stage-6a-producer 5.41 s; d1-coupling 8.04 s; exhibition 0.46 s). | W5a and D1-coupling; Vitest file parallelism. | Not on the mounted critical path. |
| Mounted G3 convergence (final run) | Fixed 64 spp; 19 completed passes; G3 active 11,136.2 s (Stage 6,898.1 s / Preview 4,238.1 s); passes 11.5–1,182.6 s; 9,215,232 paths for 143,988-owned passes and 537,600 for 8,400-owned passes. | No adaptive run-time convergence test; fixed sample schedule, terminated at 64 spp or cancellation chunk. Withheld Preview initial pass was 15.8 s; noDielectric first passes included lane sharing. | G3 internal phases unmeasured (see §8); main target. |
| Mounted G4 transport (final run) | First-valid 53.2–112.9 s; refinement 522.7–843.6 s with forward 98.3–99.0%; full-scene roots gate-protected at 196,608 (8×4,096). | Forward tracing (517.3–830.3 s per refined job). | Must keep 8 IID replicates, 4,096 roots/replicate, 6 sources; no sample reduction allowed without gate change. |

The W6a independent reference uses deterministic xorshift seeds and fresh random
streams per probe; production probes are interleaved at stride 2. Any reference
reuse must key by all probe inputs and roughness and must not share random
streams with production probes.

---

## 8. G3 execution-cost instrumentation proposal

Today `traceProduct` in `transport/host.ts` records only total elapsed
`milliseconds` and operation counters (`stats.paths`, `triangles`, `closures`,
`closureMisses`, `roulette` etc.); the outer job also records bytes and G4
coverage counts. `performance.now()` is sampled only at job start, pass
boundaries, chunk yields, and finalization. There is no breakdown inside a G3
pass (15.8–1,182.6 s in the final run), so G3 cost cannot be split into ownership
probes, path tracing, G4 composition, finalization, or publication.

Proposed opt-in (DEV/qualification only; zero cost in production by default)
instrumentation, emitted as a `trace-g3` telemetry/profile record per job:

1. **Job setup** (`setupMs`): input validation, closure lookup, light-set
   creation, `mediumStackAt`, G4 trace-runtime build; record `ownedProbes`
   count and `g4Available`/`g4Refused`.
2. **Ownership probe** (`ownershipProbeMs`, `ownershipProbes`, `probeRows`,
   `unresolved`): bracket `findOwnedPixels` with `performance.now()`; record
   2×2 or capped 5×5 probe count. This separates probe cost from tracing.
3. **Per target pass `[1, 4, 16, 64]`** (`passProfile[target]`):
   - `activeTraceMs`: sum of active intervals between chunk yields inside the
     sample loop (pause the clock at `await yieldTask()` and resume after);
   - `yieldWaitMs`: wall time spent suspended/queued at chunk yields, kept
     separate from active trace time (fixes the current token-start artifact);
   - `paths`, `samples` (`done`), `queries`, `triangles`, and G4 counters
     (`g4EyeSamples`, `g4ComposedSamples`, `g4UnqualifiedSamples`);
   - sub-bracket timers accumulated on coarse boundaries: `primaryRayMs`,
     `v1QueryMs`, `transportMs` (medium/fog march + BSDF/event handling),
     `neeMs` (light/sky sampling), `g4EyeMs` (`traceEyePathSample`), and
     `composeMs` (`composeCausticSample` + accumulation). To keep overhead
     negligible on 9.2M paths, time outer brackets at each chunk boundary and
     sample inner brackets every Nth path (e.g., 1/256, configurable), or use
     counters only for innermost operations; record the sampling rate with the
     profile.
   - `cancelled`/`superseded` outcomes keep partial per-pass profiles.
4. **Finalization** (`finalizeMs`): per-target reduction, fractional boundary
   filtering, G4 channel assembly, additive/coverage checks, and stats copy;
   record `passPublishMs` and `bytesOut` for each intermediate publish (`1`,
   `4`, `16` spp) separately from the final `64` spp pass.
5. **Totals**: `totalMs = setupMs + ownershipProbeMs + sum(activeTraceMs) +
   sum(yieldWaitMs) + sum(finalizeMs) + publishMs` (with residual reported),
   so the sum can be checked against the existing total `milliseconds`.

This yields the main split asked for by WS7 planning: ownership probes vs
primary/V1 traversal vs transport/NEE vs G4 eye/composition vs finalization
publishes vs scheduler suspension. Existing operation counters
(`triangles`, `queries`, `closures`) let a normalization per query/path be
computed without changing the sampling budget or accepted results. It adds no
new gate and does not alter the 248 strict gates of the full-run evidence.

---

## 9. Peak resources and memory/GC effects (final run, measured)

- Renderer RSS peaks 906 MB at the `journey-skyGain` marker; GPU-process RSS
  peaks 375 MB at `post-fault`; both then fall (519 MB renderer / 46 MB GPU at
  `collect-g4on`; 642–723 MB renderer at later journey markers). CDP
  `JSHeapUsedSize` peaks 140.7 MB (140,715,420 B) at `initial-settle`; heap
  falls to 74.1 MB at `collect-full` and later oscillates ~78.9–121.8 MB. Max
  CDP Nodes 902; cumulative TaskDuration 1,356.6 s; ScriptDuration 942.6 s
  (9.7% of 161.56 min wall) — main-thread script is not the bottleneck.
- Optical capacity (Stage full snapshot): unified peak 152,012,220 B /
  402,653,184 B (37.75%); CPU 142.68 MB, GPU 9.34 MB used (GPU peak 16.11 MB);
  4 leases, 7 reservations, 0 refusals, 0 evictions, 0 overruns. G4 report
  memory: ledger peak live CPU 181.1 MB, capacity peak CPU 193.75 MB under the
  335.54 MB ceiling; resident store moment 15.25 MB; receiver leaves 6,619,
  receiver accounted bytes 18.76 MB; D1 peak 60.79 MB; dense qualification
  matrix 0 B.
- Telemetry windows: baseline Stage 10,171 coordinator / 84 capacity / 19
  caustic events; Preview 10,139 / 70 / 17; dropped 0. Post-burst Stage 10 /
  4 / 0; Preview 10 / 4 / 0; dropped 0. Capacity antichain/limit 20,000 events
  per stream was not hit in this run.
- GC: no GC counters or pause timings exist in the harness. The JS heap
  sawtooth (140.7→74.1→121.8 MB) and RSS drops after captures are consistent
  with collections/releases, but GC pause contribution is **unmeasured**.
  Memory is not a constraint on this free-budget campaign; no capacity refusal
  occurred.

---

## 10. Verification: sky-gain and weather/fog terminal waits

Static audit of all gates in the full-run runner at `db643fbc7` (248 gates in
`mounted.json`, matched against the runner source):

- **skyGain.** The runner does **not** call `waitCausticOutcome` for skyGain.
  Its costly wait is `replaceAndMonitor` (929.256 s), which waits for both
  surfaces' epoch change and a final G3 overlay on the new epoch, then calls
  `waitCausticStart` (31 ms after that; 15 s timeout, 250 ms polling). Gates
  that consume skyGain are only:
  1. `accepted sky-gain edit starts one dependency-keyed G4 update (count +1)`;
  2. `skyGain accepted source change starts its dependency-keyed G4 update
     (started=true)`.
  The journey gate loop covers only `noDielectric` and `skyEdit`; the WS4a
  lifecycle gate loop covers `initial`, `noDielectric`, `skyEdit`,
  `interactionSettled`. No gate reads `skyGainJourney.settled`,
  `epochChanged`, `hideSeen`, `after`, or `lifecycleObservations.skyGain`. The
  skyGain G3 passes are also not collected. **Conclusion:** the full-settle
  wait can be replaced by a narrower observable completion: accept the edit,
  wait for both epoch keys to change, wait for the Stage caustic `starts`
  increment and the start event (the existing `waitCausticStart`), record the
  snapshot, and proceed to weatherFog only after the increment is observed.
  This preserves every skyGain gate input and the required 3→4 start-count
  chain. It does not preserve the un-gated skyGain overlay-recovery
  observation; that is not acceptance evidence today. The measured full wait
  is 929.3 s; the first-valid G4 token started at 7,127.2 s against the
  `journey-skyGain` marker at 7,103.1 s (~24 s after the marker, inferred from
  telemetry), so the conditional saving is ~905 s (15.1 min). A validation run
  is required before relying on it.
- **weatherFog.** `waitCausticStart` returns after 21 ms; the runner then waits
  `weatherFogJourney.terminal.stage` 842.307 s and `.preview` 1.011 s, recorded
  but never read by any gate. Gates that consume weatherFog are only:
  1. `accepted weather/fog edit starts one dependency-keyed G4 update (count +1)`;
  2. `weatherFog accepted source change starts its dependency-keyed G4 update
     (started=true)`.
  There is no weatherFog collect and no post-G4 settle wait. The terminal wait
  occurs immediately before the baseline telemetry snapshot and the interaction
  burst; it overlaps Stage G4 refinement 843.6 s / Preview 842.8 s and leaves
  the lane quiet for the burst. Removing or narrowing it therefore does
  **not** change any current gate input by itself, but it changes the state in
  which the burst and the post-burst settle run: a still-running refinement (or
  its publication) can install/clear the caustic product, trigger a new G3
  pass, change `hiddenAtBurstEnd`, and shift the post-burst final pass and
  `startsDelta` measurement. **Conclusion:** the terminal wait itself can be
  replaced by the narrower start-only completion for the weatherFog start
  gates, giving a conditional saving of up to ~843 s (14.1 min) wall, but doing
  so changes interaction-witness preconditions. To keep acceptance coverage
  unchanged, the burst must either keep a no-in-flight-G4 barrier (equivalent
  to the terminal wait) or gain an explicit new interaction gate that accounts
  for in-flight G4 publication; otherwise the change is a coverage change, not
  only an efficiency change. The weatherFog G3 settle wait (434.7 s
  `replaceAndMonitor`, of which the G3 passes are 300.2 s Stage / 302.4 s
  Preview) has the same coupling and is not separately removable on gate
  evidence alone. The final run's weatherFog refinement reached published
  products (Stage 196,608 roots, 843,581 ms; Preview 842,758 ms), while the
  post-burst composition stayed withheld (`q-readback-unqualified`), reinforcing
  that its terminal result is not consumed by current evidence.

---

## 11. Prioritized measured overhead, conditional savings and bottlenecks

Ranked by measured wall-clock cost. Both prior (`0b75fed6c`) and final
(`db643fbc7`) measurements are shown so the comparison stays explicit; the
final run is the delivered evidence and the ranking is not expected to change.

| Rank | Item | Measured cost prior run | Measured cost final run (`db643fbc7`) | Gate status | Conditional saving and condition | Confidence |
| ---: | --- | ---: | ---: | --- | --- | --- |
| 1 | skyGain full-settle wait (`replaceAndMonitor`) | 593.1 s wall | 929.3 s wall | Not gate-consumed (start/count gates only) | ~570 s prior / ~905 s final (15.1 min) if replaced by epoch+start increment wait; validate start-count chain and run once | High static; needs validation |
| 2 | weatherFog terminal wait (`terminal.stage` + `.preview`) | 397.7 s + 6 ms | 842.3 s + 1.0 s (843.3 s) | Recorded only, not read by any gate | Up to ~398 s prior / up to ~843 s final (14.1 min) if burst preconditions are kept explicit; otherwise coverage changes | Medium (burst coupling) |
| 3 | weatherFog G3 settle wait | 256.4 s wall | 434.7 s wall (`replaceAndMonitor`; G3 passes 300.2 / 302.4 s) | G3 content not gate-consumed; only start/count | ~220–230 s prior / up to ~300 s final (5.0 min) G3 portion with same burst caveat; do not sum with rank 2 without measuring overlap | Medium (same coupling) |
| 4 | Gate-protected G4 ON toggle passes (full + noDielectric) | 966 s wall (482 + 484) | 1,298.0 s wall (772.5 + 525.6) | Protected by matched ON/luminance/isolation gates | 0 without gate-owner decision; cannot remove under strict gates | High |
| 5 | Canceled G4 refinement tail compute | ~18 s active (inferred; 7+1+2+8 s) | ~12.6 s active (inferred; Stage 2.9 + Preview 9.7 s) | No (canceled) | Up to ~13 s; cancel/quit before refinement starts when next edit is queued | Low value, low risk |
| 6 | First full collect overhead over later collects | 19.3 s vs 0.7–1.7 s (later) | 11.74 s vs ≤1.8 s (later) | Capture evidence is gated | Up to ~10 s if the cause (first-readback/encode/write) is found; instrumentation gap | Low |
| 7 | W6a independent reference regeneration | 107.4 s per test invocation; 54M/74M reference samples | No new W6a run in this harvest; unchanged log 107.4 s per invocation | Reference witness validity depends on independence | Inferred ~70–80 s per invocation with a validated deterministic reference cache; not campaign wall | Medium (inferred) |
| 8 | G4 non-forward costs (receivers, recon, RHS, coupled D1, publication) | ~5.2 s per refined job (~1.3%); ~31 s across 6 completions | 5.4–13.3 s per refined job (1.0–1.7%); ~57.0 s across 5 completions | Root/sample/replicate gates protect budgets | Small; do not prioritize before G3/forward | High measured |
| — | **G3 execution** | 7,781 s active (70.6% of worker-lane busy; 63.3% of two-lane capacity) | 11,136.2 s active (69.5% of 16,014.4 s worker-lane busy; 57.4% of 19,387.3 s two-lane capacity) | Sample budget and ownership gates protect outputs | **Unresolved bottleneck**; needs §8 instrumentation before any optimization | Unmeasured internals |
| — | **G4 forward tracing** | 98.7% of refined G4 (385.5–397.7 s per ~391–403 s job) | 98.3–99.0% of refined G4 (517.3–830.3 s per 522.7–843.6 s job) | 196,608 roots / 8 replicates / 4,096 roots per replicate are gate-protected | **Unresolved bottleneck**; sample budget cannot be cut without gate change | High measured |
| — | Stage/Preview duplicate work | Stage 5,908 s + Preview 4,834 s active; lanes overlap ~1.75× | Stage 9,446.5 s + Preview 6,265.3 s G3+G4 active (162.1% of wall); Preview idle 33.9% wall | Preview isolation is gated; per-surface event/asset keys differ | Architectural only; Stage lane is 99.1% busy, so reducing Preview work alone saves little wall time | Inferred |
| — | Single worker lane per surface | `workerLimit = 1`; queue residence 54–61 s/first-valid and 170–510 s/refinement | `workerLimit = 1`; queue residence 60–113 s/first-valid and 1,174–1,183 s/refinement behind G3 | Policy/WS5 scheduling; gate semantics tied to deferral/WRR | Not removable overhead; explains serialization, not idle time | High measured |

### Pre-WS7 efficiency follow-up sequence (proposal only; not implemented)

1. Add §8 G3 phase/yield profile behind a DEV/qualification flag; run one
   bounded G3 profile (no new campaign for this harvest) to attribute a
   representative pass.
2. Replace the skyGain full-settle wait with the epoch+start observable; keep
   the weatherFog terminal wait until an explicit burst-isolation decision or
   gate is agreed.
3. Decide with gate owners whether weatherFog terminal/isolation can become a
   narrower observable plus an explicit burst gate; measure the net wall saving
   in the next scheduled run.
4. Add per-wait timing and GC/capacity counters to the runner (checkpointing is
   optional; write a partial summary at each phase) so future harvests need no
   inference from token timing quirkiness.
5. Treat G3 tracing and G4 forward tracing as the primary algorithmic
   bottlenecks; preserve the fixed G3 [1,4,16,64] spp schedule and G4
   8×4,096-root independence unless gate owners amend the thresholds.

---

## 12. Instrumentation gaps and constraints

- No G3 internal phase timers; no GC pause/counter metrics; no explicit
  per-wait idle/queue timers; `phaseSummary.phase5` excludes the 377.8 s
  post-burst tail; first collect (11.7 s) is not split into readback, encode
  and disk write; suspended G4 refinement tokens report a `started` event
  before real execution.
- No witness selection, no resume/checkpoint in the full-run runner;
  `mounted.json` only at the end. Any extension must keep clean-source
  provenance, floor-M2/16 GiB WebGPU device qualification, and all 248 gates of
  this full-run evidence.
- This harvest does not authorize qualification-infrastructure refactoring or
  a new campaign solely for harvesting. All final-run numbers in this report
  come from the single clean full mounted run at `db643fbc7`; prior-run values
  (`0b75fed6c`) are comparative only. WS1 acceptance is now via the QEI focused
  lanes in `ws1-evidence.md`; this `c830`/`db643` evidence bundle remains the
  full-run qualification record with the documented 11 failures.
