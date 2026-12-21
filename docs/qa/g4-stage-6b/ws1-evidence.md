# G4 Stage 6b · WS1 dielectric partition evidence

**Status: the WS1 implementation is integrated through commits `b619952b5`, `d5a287dcb` and
`03fb21623`, with evidence/closeout commit `1f401bf25`, on draft PR #632. The clean mounted
WebGPU qualification at `03fb21623` passes 222 of 249 gates and fails 27 gates. WS1 is not
qualified and does not claim Stage 6b closure. Every failed gate is recorded below; no gate,
resolution or witness threshold was weakened.**

Branch: `feat/g4-stage-6b-ws1-dielectric-partition`. The qualification source commit is
`03fb21623` (`03fb216234694f0b8eab896b9919017003d2eb71`). The evidence/closeout commit
`1f401bf25` changes docs and evidence only, not product source; later docs-only correction
commits do not change the qualification source. `origin/main` is `b081f59ea` (WS2 #634 and
WS4b #635 advanced it externally); the branch was 3 ahead / 30 behind at run start and 4
ahead / 30 behind at `1f401bf25`. It was not rebased or merged. All new qualification
evidence is WebGPU only; earlier WebGL2 measurements in the repository are historical and
superseded.

## Commits

| Commit | Purpose |
| --- | --- |
| `b619952b5` | Integrate WS1 dielectric transport with the merged WS5 capacity and scheduling mechanisms. |
| `d5a287dcb` | Reduce mounted G3 settle cost with indexed receiver/eye queries, frozen result data, a replicate cache and caustic sub-timings. |
| `03fb21623` | Update WS1 dielectric caster readiness and W5/W6a status in `g4/caustic-modes.ts`; qualification source commit. |
| `1f401bf25` | Record the clean mounted WebGPU evidence, gate results, and Stage 6b docs/register updates. |

## WS1 scope and disposition

| Item | Implementation and observed result | State |
| --- | --- | --- |
| **a · Definite G4-owned zero** | D1 direct, shadow and exchange estimators take a definite retained G4-owned zero at refracted crossings. Shadow-off sources carry no refracted G4 history; the full report labels `shadow-disabled` and `shadow-disabled-refraction-suppressed`. | Implemented and covered by the focused contract tests. |
| **b · V1 straight-chord query** | V1 straight-chord transmission through admitted solids (Fresnel, Beer–Lambert, exit TIR, opaque cores) is used only by D1 exchange and display gather on diffuse-patch hits. An escaping gather ray scores zero. W5a and W5b pass (below). | Implemented and verified by independent references. |
| **c · Per-caster admission** | Per-caster admission and labelled raster transmission are active. The full scene admits 9 casters: 7 dielectric (`exhibit-glass-orb`, `exhibit-glass-block`, five panes) and 2 specular (mirror and brass); `noDielectric` admits 5 dielectric panes and 2 specular. Labels include `dielectric-caster-active`, `sky-caster-guided` and `refused-path` where applicable. | Implemented; full-scene composition remains unqualified (WS8 gap). |
| **d · G4 sky emission and change classes** | The published full product has 6 sources (`gallery-light-west`, `gallery-light-centre`, `gallery-light-east`, `sun`, `moon`, `sky`) and the `sky-caster-guided` label. The sky edit starts G4 update 2→3 and publishes a first-valid product at 24,576 roots while refining. The sky-gain edit starts two updates (3→5) and is superseded `d1-unsettled`; the weather/fog edit starts no update and times out. | Partly implemented; change-class scheduling fails strict gates (below). |
| **e · Rough-sheet measurement and disposition** | A8 routes rough-sheet transmission to G4. The independent W6a closed-box reference validates the smooth baseline; production G4 matches the rough-sheet reference within the D1 local/flux gates and the frosted solid slab within the same gates (numbers below). Rough panes carry `pane-rough-sheet`; smooth panes carry `pane-delta-roughness`. | Disposition recorded; focused W6a tests pass. |
| **f · G3 withholding and visual convergence** | The full G3 pass reports 143,988 owned / 0 unresolved (WS0 baseline: 1,213 owned / 7,325 unresolved) because G4 composition owns the full pixel mask. This does not establish qualified coverage: the G4 product is `qualified=false` and refuses 143,244 of 143,988 pixels with `refused-path`, `explicit-u-store-absent`, `missing-response:u-response-unavailable` and `missing-response:unsupported-response-family`. No graded-frame visual-convergence acceptance is claimed; WS4c/WS7 remain. | Open; not accepted in WS1. |

## Focused and independent-reference evidence

These logs are in `docs/qa/g4-stage-6b/evidence/ws1/`:

| Evidence | Result |
| --- | --- |
| `focused-contract-tests.log` | 4 test files, 55/55 tests pass in the committed log (`stage-6b-ws1.test.ts`, `stage-6a-producer.test.ts`, `exhibition.test.ts`, `stage-3a-d1-coupling.test.ts`). The same 4-file command rechecked at closeout passes 56/56 (one test was added by a later implementation commit). |
| `w5-production-d1.log` | **W5a**: production/D1 F/1.0 lens in a 10:1 diffuse room, 9 receiver values; NRMS 0.968% (0.009683), p95 1.658% (0.01658), flux relative error 0.810% (0.008104). Gates: NRMS ≤5%, p95 ≤10%, flux <1%. **W5b**: 45°–90°–45° TIR prism, open ratio 1.0119, sealed chamber ratio 0 ≤1% gate. |
| `w6a-closed-box-measurement.log` | Independent closed-box reference: smooth baseline NRMS 1.936%, p95 4.842%, flux 0.011%, total flux 0.011%. Rough sheet at roughness 0.2: production NRMS 2.5007%, p95 5.715%, flux 0.0436%, total flux 0.397%; the reference itself fails the D1 shape gates (NRMS 29.19%, p95 70.51%) and is used through G4. Frosted solid slab at roughness 0.2: NRMS 2.4937%, p95 5.2049%, flux 0.0283%, production total flux 0.405%. Gates: production NRMS ≤3%, p95 ≤10%, flux/total flux ≤1%. |
| `w6a-sheet-measurement.log` | Historical straight-sheet comparator: rough-sheet NRMS 29.80%, p95 67.52%, flux 0.342%. This record supports routing rough-sheet transmission to G4; it is not the production result. |
| `after-nocaustic-*` and `g3-probe-*` | Historical branch diagnostics, including the superseded WebGL2 probe in `g3-probe-after-nocaustic.json` (`backend: webgl2`) and the `g3-probe-diag-caustic.log` page crash. They are not WebGPU qualification evidence. |

## Mounted WebGPU qualification

### Session and provenance

- **Source:** commit `03fb216234694f0b8eab896b9919017003d2eb71`, branch
  `feat/g4-stage-6b-ws1-dielectric-partition`. `contract.provenance.git.start` records
  `trackedSourceDirty: false`; `git.end` records the same commit and `trackedSourceDirty:
  false` (only untracked evidence outputs were present).
- **Host:** `Mac14,2`, chip `Apple M2`, arm64, physical memory `17,179,869,184` bytes
  (16 GiB), tier `floor-m2-16gb`; macOS 15.8.2, Darwin 24.6.0; Node v26.7.0.
- **Run:** `node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs docs/qa/g4-stage-6b/evidence/ws1 webgpu`
  with default `G4_6B_SETTLE_MS=1200000` and `G4_6B_BURST_FRAMES=90`. Started
  `2026-12-21T03:31:07.837Z`, finished `2026-12-21T05:35:44.286Z` (about 2 h 05 min).
- **Backend identity:** both real production surfaces report `webgpu`; observed backend is
  `webgpu`; renderer `WebGPURenderer` / `WebGPUBackend`; adapter vendor `apple`,
  architecture `metal-3`, max texture 16384, max storage buffer 4,294,967,292; canvases
  960×600; `navigator.gpu` true. Stage and Preview cameras both report position
  `[7.90, 1.65, 7.80]`, matching direction, FOV 50 and projection difference 0; the
  behind-camera probe reports `inFront: false, inside: false`, and the front point reports
  `inFront: true, inside: true`.
- **Stability:** 0 page errors, 0 crash events, 0 shader issues, 0 WebGL copy calls. 9 console
  warnings: two zero-index-count draw warnings at `load` and seven
  `THREE.DataUtils.toHalfFloat(): Value out of range.` warnings (1 at `initial-settle`, 1 at
  `collect-g4off`, 1 at `journey-noDielectric`, 1 at `caustic-toggle-noDielectric`, 3 at
  `journey-skyEdit`). Maximum renderer RSS 969 MB (browser total 969 MB).

### Gates

**222 / 249 passed; 27 failed; exit status 1.** The 27 failures are:

**Full-scene and matched G4 product (11):**

1. `stage G3 overlay is shown after settle` — at the full capture Stage `g3.shown=false`,
   `shownEpoch=null`, `lastReason=cancelled`; Preview stayed shown. The Stage overlay was
   visible at the end of the initial wait, then G4 publication invalidated the Stage pass.
2. `full-scene G4 report keeps the 0.125 m receiver cell size (0.5)` — report
   `cellSizeM=0.5` with label `receiver-coarsened`.
3. `full-scene G4 product is qualified (qualified=false, diagnostic=false)`.
4. `full-scene G4 retainedQ channel is non-zero (0)`.
5. `full-scene G4 qualifies every owned pixel (744/143988)`.
6. `full-scene G4 has no provisional or refused pixels (provisional=0, refused=143244)`.
7. `matched G4 ON Stage G4 product is qualified (qualified=false, diagnostic=false)`.
8. `matched G4 ON Stage G4 retainedQ channel is non-zero (0)`.
9. `matched G4 ON Stage G4 qualifies every owned pixel (744/143988)`.
10. `matched G4 ON Stage G4 has no provisional or refused pixels (provisional=0, refused=143244)`.
11. `matched G4 ON Stage linear capture adds positive radiance over G4 OFF (4428.207993792335 -> 157.89021753455285)`.

**Stage mounted epoch fault injection (5):** armed, draw-path catch, one real overlay draw,
stale-epoch record and fail-closed hide all fail because the Stage overlay was not shown
(`armed: {armed:false, reason:"overlay-not-shown"}`). The Preview fault control passes:
armed, one wrong-epoch draw, one presentation frame, stale epoch recorded, hidden
fail-closed, probe record cleared.

**NoDielectric toggle isolation (1):** `nonDielectric G4 toggles on Stage leave Preview pass
state unchanged`. On toggle OFF (waited 484,949 ms, settled true) Preview `g3Requested` went
4→5 and `shown` true→false; on toggle ON (waited 734,120 ms, settled true) Preview
`g3Published` went 8→12 and `shown` false→true.

**Source-edit and burst lifecycle (10):**

12. `accepted sky-gain edit starts one dependency-keyed G4 update (3 -> 5)` — two starts.
13. `accepted weather/fog edit starts one dependency-keyed G4 update (5 -> 5)` — zero starts.
14. `weatherFog accepted source change starts its dependency-keyed G4 update (started=false)`.
15. `Stage burst telemetry has events`.
16. `Stage telemetry recorded without dropping events`.
17. `a new final G3 pass settled after the burst`.
18. `Stage overlay is shown after the interaction settle`.
19. `WS4a lifecycle interactionSettled stage G3 observation is in the current epoch`.
20. `WS4a lifecycle interactionSettled preview G3 observation is in the current epoch`.
21. `WS4a post-burst G3 observation is final and current`.

### Full G3 pass and G4 product

- **G3 full pass:** Stage 621,241.8 ms and Preview 629,972.4 ms (64 spp, 480×300); Stage
  143,988 owned / 0 unresolved, finite; radiance mean 157.916, p95 308.141, max 13,203.63.
  Raw `webgpu-full-collect.json` path stats: 9,215,232 paths, 23,235,280 vertices,
  30,256,214 queries, 263,605,229 triangles, 3,724,862 roulette decisions, 14,547 spectral
  samples, 13,089,894 closures, 449 closure misses, 0 truncated depth/work, 1,507
  `shadingLeak`, uncertain `{}`. Labels include `caustic-omitted`, `closure-diffuse-only`,
  `closure-directional-coupling`, `diffuse-continuation`, `exchange-gap`,
  `explicit-u-store-absent`, `g4-caustic-composed`,
  `missing-response:u-response-unavailable`, `missing-response:unsupported-response-family`,
  `mixed-resolution-conservative-ownership`, `no-scattering-lobe`, `pane-delta-roughness`,
  `pane-rough-sheet`, `qualified-false`, `refused-path`, `roulette-tail`, `shading-leak`,
  `shading-normal-leak`, `sheet-exchange-break-physical`, `sheet-reflection`,
  `specular-continuation`, `tile-resolution-capped`, `u-unavailable:u-store-absent`.
- **Published G4 product:** status `published`, route `d1-coupled`, labels `d1-provisional`,
  `dielectric-caster-active`, `reach-cutoff`, `receiver-coarsened`,
  `reconstruction-identity-fallback`, `relative-rgb-ledger`, `shadow-disabled`,
  `shadow-disabled-refraction-suppressed`, `sky-caster-guided`. 9 admitted casters
  (7 dielectric, 2 specular), 6 sources, 196,608 roots, 48,960 slices, 0.5 m receiver cells,
  8 replicates × 4,096 roots. Timings: forward 524,564.4 ms, reconstruction 3,370.0 ms
  (`rawField` 1,847.3, `bandwidthPlan` 30.2, `identity` 88.2, `Neumann` 245.2,
  `variability` 1,158.9), RHS 2,323.2 ms, coupled D1 158.7 ms, receivers 66.3 ms, admission
  0.9 ms, total 530,485.8 ms. Memory: ledger peak CPU 181,121,408 B, resident caustic
  42,469,905 B, 6,619 receiver leaves, capacity peak 188,642,145 B under the 335,544,320 B
  ceiling.
- **Full G4 channels:** Stage `qualified=false`, 744 qualified / 143,244 refused pixels,
  0 provisional; `ordinary` and `combined` sum 68,797,746.006 with 431,919 non-zero values,
  max 13,923.56; `retainedQ` sum 0; `explicitU` sum 0; additive tolerance 1e-12, maximum
  additive error 0, `additiveOk=true`. Preview: 780 qualified / 143,208 refused, `ordinary`
  and `combined` sum 68,848,383.557 with 431,929 non-zero values, max 14,300.73, additive
  error 0.

### Matched controls and journeys

| Control / journey | Observed result |
| --- | --- |
| Full G4 OFF toggle | Stage toggle wait 15,085 ms, settled; Preview state unchanged; Stage G3 readback 8,400 owned / 0 unresolved, no G4 channels; Stage linear mean 4,428.21 (p95 19,828.14); epoch `world:1:11:13:24`. |
| Full G4 ON toggle | Stage toggle wait 688,253 ms, settled; Preview state unchanged; caustic outcome already published (23 ms, starts 1); Stage G4 744/143,244 refused; Stage linear mean 157.89 (p95 264.86, max 10,560.32); gate expects a positive increase over 4,428.21 and fails. |
| `noDielectric` replacement | Epoch `world:1:16:13:29` (Preview `world:2:16:11:27`); journey settled in 857,583 ms; Stage 143,988 owned / 0 unresolved, G4 present; 5 dielectric panes + 2 specular admitted; G4 status published with `refining` at 24,576 reported roots; Stage 743 qualified / 143,245 refused; Preview 779 / 143,209 refused. |
| `noDielectric` G4 toggle | OFF waited 484,949 ms; ON waited 734,120 ms; both settled, but Preview pass state changed (isolation gate fails, above). |
| Sky edit | Epoch `world:1:22:43:65` (Preview `world:2:22:35:57`); journey settled in 890,232 ms; Stage G3 755,273.7 ms, Preview 761,531.7 ms, both 143,988 owned / 0 unresolved; G4 starts 2→3, published 3; first-valid report 24,576 roots with `refining`, 6 sources, Stage 744 / 143,244 refused, Preview 780 / 143,208 refused. |
| Sky-gain edit | Journey settled in 104,798 ms; G4 starts 3→5 (two starts); published stayed 3; last status `superseded`, reason `d1-unsettled`. |
| Weather/fog edit | Journey timed out after 1,200,066 ms; G4 starts stayed 5→5; wait for a start timed out after 15,009 ms (`started=false`); last status `superseded`, reason `d1-unsettled`; no new final G3 pass. |

### Fault injection, interaction and telemetry

- **Mounted epoch fault injection:** Preview passes all five fault gates (one injected stale
  draw caught, hidden fail-closed, record cleared). Stage cannot arm because its overlay is
  not shown at the fault phase; five Stage fault gates fail as listed.
- **Interaction burst:** 90 frames per burst. rAF interval mean off/on 52.011 / 24.308 ms,
  median 24.1 / 23.0 ms, p95 40.6 / 30.7 ms, max 1,968.6 / 32.4 ms; frames over 16 ms
  84 / 84, over 33.4 ms 5 / 0. Presented frames Stage/Preview 91/92 off and 91/92 on. At
  burst end Stage `shown=false`, epoch `world:1:32:63:95`. The post-burst settle timed out
  after 1,200,056 ms with no new final G3 pass (`stageFinalPassAfterBurstEndMs=-1,227,759`,
  presentation frames delta 0); G4 starts stayed 5→5 and last status was `superseded`
  (`d1-unsettled`). `interactionSettled` observations are stale: Stage `world:1:27:53:80`
  vs current `world:1:32:63:95`, Preview `world:2:27:45:72` vs current
  `world:2:32:55:87`; both hidden and 8,400 owned / 0 unresolved.
- **Telemetry:** baseline Stage capacity stream hit its 20,000 limit and dropped 242,590
  capacity events (19,999 `resize`, 1 `release`; 10,041 coordinator and 16 caustic events
  retained); baseline Preview dropped 274,219 capacity events. Post-burst telemetry
  recorded 0 capacity, 0 coordinator and 0 caustic events on both surfaces; burst telemetry
  and no-dropped gates fail.
- **Phase summary:** boot to canvas 3,945 ms; initial settle 1,261,705 ms; full capture
  2,373 ms; journeys 5,000,367 ms; max renderer/browser total RSS 969 MB.

## Limitations and handoffs

1. **WS8 production receiver families and U store are absent.** The full product cannot
   qualify `Q`/`U` channels: `explicit-u-store-absent`, `missing-response:u-response-unavailable`
   and `missing-response:unsupported-response-family` (non-zero metalness architectural
   materials). `retainedQ` and `explicitU` are zero and 143,244 pixels are refused. WS1
   does not fake Q or U and does not weaken the strict gates. WS8 owns the production
   receiver families and U store.
2. **Receiver cell size is 0.5 m, not 0.125 m.** The report carries `receiver-coarsened` and
   fails the strict 0.125 m gate. WS6-correct owns adaptive focus leaves/receiver resolution;
   WS1 does not reduce the gate threshold.
3. **G4 composition is not presentation-valid yet.** The matched G4 ON Stage linear capture
   is 157.89 mean luminance against 4,428.21 for G4 OFF, so the strict positive-radiance
   gate fails. After G4 publication the Stage overlay is hidden at the full capture
   (`shown=false`, `lastReason=cancelled`), which also blocks the Stage epoch fault
   injection. These are open WS1/WS2/WS4 presentation issues.
4. **Source-edit and post-burst scheduling is not closed.** Sky-gain starts two G4 updates
   instead of one; weather/fog starts none and times out; the interaction burst leaves the
   overlay hidden with no new final pass and empty post-burst telemetry. These fail the
   WS4a/WS1 lifecycle gates. `noDielectric` Stage toggles also change Preview pass state,
   failing Preview isolation.
5. **G3 withholding is not a qualified visual result.** The G3 readback now reports
   143,988 owned / 0 unresolved under G4 composition, but the G4 product is unqualified
   and refuses 143,244 pixels. Graded-frame visual acceptance remains open for WS4c/WS7.
6. **WS5 capacity policy remains provisional and out of scope.** `OPTICAL_FLOOR_POLICY`
   stays `provisional-pre-measurement` (`320 MiB CPU / 96 MiB GPU / 384 MiB unified`). Its
   16 ms raw-field watchdog exception is owned by WS6-correct, with integrated verification
   in WS7; WS1 did not absorb that correction or the final capacity calibration. The WS1
   full job itself is slow on the M2 floor (G4 total 530.5 s; G3 Stage 621.2 s; full run
   about 2 h 05 min).
7. **Historical artifacts.** `after-nocaustic-*.png`, `g3-probe-before.log`,
   `g3-probe-diag-caustic.log`, `g3-probe-after-nocaustic.json` and its log, and
   `w6a-sheet-measurement.log` predate the clean WS1 WebGPU run. The
   `g3-probe-after-nocaustic.json` probe is forced WebGL2 and is superseded; none of these
   files is used as WebGPU qualification evidence.

## Evidence bundle and reproduction

`docs/qa/g4-stage-6b/evidence/ws1/` contains the clean run (`mounted.json`,
`webgpu-contact-sheet.png`, `webgpu-{full,g4off,g4on,noDielectric,skyEdit}-collect.json`,
per-scene graded/linear/G3/G4 PNGs, `webgpu-telemetry-{baseline-,}stage.json` and
`webgpu-telemetry-{baseline-,}preview.json`), the focused logs
(`focused-contract-tests.log`, `w5-production-d1.log`, `w6a-closed-box-measurement.log`)
and the historical diagnostics listed above.

Reproduce from clean tracked source (the runner gates on clean tracked source):

```sh
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs docs/qa/g4-stage-6b/evidence/ws1 webgpu
# Focused contract set (4 files, 55 tests; recorded in focused-contract-tests.log)
./node_modules/.bin/vitest run --config vitest.config.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws1.test.ts \
  apps/editor/tests/lib/render/g4/stage-6a-producer.test.ts \
  apps/editor/tests/e2e/g4-stage-6b/exhibition.test.ts \
  apps/editor/tests/lib/render/g4/stage-3a-d1-coupling.test.ts
# WS1/W6a witness set (2 files, 26 tests)
(cd apps/editor && npx vitest run --mode fast \
  tests/lib/render/g4/stage-6b-ws1.test.ts \
  tests/lib/render/g4/stage-6b-ws1-w6a.test.ts)
npm run check
npm run check:docs
npx vitest run --mode arch apps/editor/tests/arch
```

See [`README.md`](README.md) and [`runbook.md`](runbook.md) for the shared WS0 runner,
evidence layout and historical WebGL2 baseline. See
[`ws5/README.md`](ws5/README.md) for the WS5 provisional policy and WS6-correct ownership.
