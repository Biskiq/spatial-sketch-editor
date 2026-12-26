# G4 Stage 6b · WS1 dielectric partition evidence

**Status: WS1 is accepted on PR #632 at production source `a06a81c3c`. Both focused
lanes pass at QEI tier `acceptance`: Preview publication 10/10, and the full-scene run
99/99 including health. WS6 cell-size, qualified-pixel and matched-ON gates, WS7 integrated
qualification and WS8 spectral work remain outstanding downstream. WS1 acceptance does
not claim Stage 6b closure.**

## Final review findings

| Finding | Resolution |
| --- | --- |
| Rough thin-sheet transmission was classed as straight T, so G4 never deposited it while D1 held a G4-owned zero. The exhibition glazing (roughness 0.04) was affected. | Treated as S on the forward and eye paths. |
| With that deposit restored, a shadow-off source through a rough sheet would be counted by D1 and G4. | G4 absorbs that history (`shadow-disabled-rough-sheet`). |
| The eye path ignored the scattered direction on rough transmission. | Direction applied. |
| The sky guide discarded flat casters (unbiased, inefficient). | Boxes with one zero extent are admitted. |
| Shared assembly rows lost the chord flag (assemblies are off in production). | Flag set in every branch. |
| The Stage 3c straight-pane gate required the straight-T label on a rough pane. | Expects `sheet-rough-transmission`; numeric gates unchanged, and values identical. |
| CI failed on formatting in 20 files. | Repository formatter applied. |

Known limitations: partly metallic surfaces couple non-reciprocally in the forward
diffuse walk (no bias found, because forward diffuse terminates), and the retired
`diffuse/paired.ts` diagnostic uses an RGB-mean chord.

Detailed acceptance record: [`evidence/ws1/qei-acceptance.md`](evidence/ws1/qei-acceptance.md).
Programme QEI guide: [`docs/qa/qei/README.md`](../qei/README.md). Efficiency
harvest for the earlier full run: [`qualification-efficiency.md`](qualification-efficiency.md).

## Earlier source and qualification harness (`7fa3ede71`, superseded)

- Branch `feat/g4-stage-6b-ws1-dielectric-partition`; PR #632 base `main`.
- `519150ecf732a3169fd8c9189091ce47784eb428` — fold internal dielectric
  reflections into one outer history step, fixing `invalid-root-history`
  (`truncated-outside-bounded-estimator`) on near-critical internal TIR chains.
  Outer bounce/memory bounds, full weights, medium stack, roulette and unbiased
  termination are preserved; `maxBounces: 1` negative control still truncates.
- `7fa3ede71` — merge of QEI #639 (`407661ad9`) into the WS1 branch. QEI #639 is
  merged upstream at `4d3f3772275747f545d1222a4ac25b87f15eb9a0`; the adopted
  `apps/editor/tests/e2e/g4-stage-6b/mounted.mjs` matches `407661ad9`
  byte-for-byte. WS1-specific folding change is unchanged by the merge.
- Acceptance source is `7fa3ede71` with clean tracked production/harness code
  and Node v26.7.0 on floor-M2 (`Mac14,2`, Apple M2, 16 GiB, WebGPU). QEI
  evidence is in the local store `.git/qei/g4-stage-6b-mounted/runs/`; report
  outputs are committed in `evidence/ws1/qei-ws1-report.txt` and
  `qei-ws1-preview-report.txt`. Docs and evidence files are not fingerprint
  inputs.

## Earlier QEI evidence (`7fa3ede71`, superseded)

| Lane / run | Witnesses and gates | Result |
| --- | --- | --- |
| `ws1-preview` · `20261221T214834Z-f25c53` | `ws1.preview-initial-publication` 10/10; `run.health` 4/4 | `lane ws1-preview: accepted` |
| `ws1` · `20261221T221600Z-1adbd4` (preview witness retained from `f25c53`) | `ws1.full-scene-readback` 41/41; `ws1.full-scene-g4-publication` 24/24; `ws0.identity` 30/30; `run.health` 4/4 | `lane ws1: accepted` |

- **Preview publication fixed.** In `f25c53`, Preview terminal G4 published
  `196,608` roots and `48,960` slices with `lastStatus="published"`,
  `lastReason=null`, no transmission fallback and no refusal. Forward took
  `411,239.1 ms`, total job `416,722.3 ms`; post-G4 settle `512,344 ms`. The
  earlier valid-host vs contended diagnostic: run `20261221T210227Z-363e13` was
  voided because Spotlight used about 100% CPU and load rose to 4.7; it expired
  during normal refinement and is excluded from retention/acceptance.
- **Both surfaces in `1adbd4`.** Stage published `196,608` roots (`forward
  417,173.9 ms`, total `422,804.3 ms`); Preview refined to `196,608` roots
  (`forward 401,685.2 ms`, total `406,855.0 ms`); no fallback/refusal. All 9
  casters admitted (7 dielectric, 2 specular), 6 sources, 8 replicates × 4,096
  roots. G4 memory ledger peak `181,121,408 B`, capacity peak `193,741,408 B`
  under the `335,544,320 B` ceiling.
- **G3/G4 physical checks.** Both surfaces finish `final=true`,
  `epochCurrent=true`, `finite=true`, 64 spp, `owned=143,988`, `unresolved=0`,
  `withheldRatio=0`, with G4 composed, `additiveOk=true` and maximum additive
  error 0. Stage G4 product has 744 qualified / 143,244 refused pixels;
  Preview has 780 qualified / 143,208 refused; both `qualified=false` because
  production receiver/U qualification is not landed (WS8/WS6), not because of
  publication or additive failure.
- **Health.** Both acceptance runs: 0 page errors, 4 warnings (two zero-index
  draw warnings, two `toHalfFloat` range warnings), 0 shader issues, 0 crash
  events; peak renderer/browser RSS 1,186 MB.

## WS1 scope and disposition

| Item | Implementation and observed result | State |
| --- | --- | --- |
| **a · Definite G4-owned zero** | D1 direct, shadow and exchange estimators take a definite retained G4-owned zero at refracted crossings. Shadow-off sources carry no refracted G4 history; labels include `shadow-disabled` and `shadow-disabled-refraction-suppressed`. Final review extended the suppression to rough sheets, which would otherwise be counted by both D1 (T = 1) and G4. | Corrected at `a06a81c3c`; regression test in `forward-transport-physics.test.ts`. |
| **b · V1 straight-chord query** | V1 straight-chord transmission through admitted solids (Fresnel, Beer–Lambert, exit TIR, opaque cores) is used only by D1 exchange and display gather on diffuse-patch hits; escaping gather rays score zero. W5a and W5b pass independent references. No dispersion in the chord; WS8 needs wavelength-dependent chord/D1 or replay. | Implemented; reported W5a/W5b pass. |
| **c · Per-caster admission** | Full scene admits 9 casters (7 dielectric, 2 specular) with no refused caster; `casterAdmission` and `transmissionFallback` remain stable interfaces. Labels include `dielectric-caster-active`, `sky-caster-guided`; refused casters retain per-caster reasons. | Implemented; closed on both surfaces in acceptance run. |
| **d · G4 sky emission and change classes** | Full product carries 6 sources and `sky-caster-guided`. The guide now includes flat casters (panes, mirror sheets), which it had discarded; the estimator was unbiased without them, but they received only base coverage. Sky/source edit journeys are not part of the WS1 focused lane; the earlier full run recorded sky-gain/weather-fog scheduling failures that belong to the downstream WS4/WS7 journey qualification. | Focused interface implemented; edit-journey acceptance remains integrated/WS7. |
| **e · Rough-sheet measurement and disposition** | A8 routes rough-sheet transmission to G4. **Until `a06a81c3c` the production walk still classed it as straight T, so it never deposited while D1 held a G4-owned zero.** W6a did not detect this: it tallies `scatterForwardSheet` directly and does not exercise production deposits. Forward and eye paths now treat it as S (`sheet-rough-transmission`), including the scattered eye direction. Independent W6a reference validates the smooth baseline; production G4 matches rough-sheet and frosted-slab references within gates (`w6a-closed-box-measurement.log`); rough panes carry `pane-rough-sheet`, smooth panes `pane-delta-roughness`. Current focused W6a test passes 2/2 in 103.93 s. | Corrected at `a06a81c3c`; production deposit and eye regressions added; W6a passes 2/2. |
| **f · G3 withholding and visual convergence** | G3 readback reaches 143,988 owned / 0 unresolved under G4 composition, with additive-valid G4 channels. The product is unqualified and refuses about 143k pixels because receiver/U families, cell resolution and qualified-pixel coverage need WS6-correct/WS8. Graded visual acceptance remains WS4c/WS7. | Published on both surfaces; visual/product qualification is downstream WS6/WS7/WS8. |

## Focused and independent-reference evidence

Files are in `docs/qa/g4-stage-6b/evidence/ws1/`:

| Evidence | Result |
| --- | --- |
| `focused-contract-tests.log` | At `745dd3530` production source: 5 files, 66/66 tests pass (`forward-transport-physics.test.ts`, `stage-6b-ws1.test.ts`, `stage-6a-producer.test.ts`, `exhibition.test.ts`, `stage-3a-d1-coupling.test.ts`). Includes the A4 folding regression. |
| `focused-w6a-tests.log` | At the corrected source: `stage-6b-ws1-w6a.test.ts`, 2/2 tests pass. |
| `qei-harness-tests.log` | At the corrected source, with main merged: 37/37 tests pass (`classify`, CI reliability, CI infrastructure, QEI harness). |
| `w5-production-d1.log` | **W5a**: F/1.0 lens in 10:1 diffuse room, 9 receiver values; NRMS 0.968%, p95 1.658%, flux relative error 0.810% (gates NRMS ≤5%, p95 ≤10%, flux <1%). **W5b**: 45°–90°–45° TIR prism, open ratio 1.0119, sealed chamber ratio 0 — keeps leakage ≤1%. |
| `w6a-closed-box-measurement.log` | Independent closed-box reference: smooth baseline NRMS 1.936%, p95 4.842%, flux 0.011%. Rough sheet at roughness 0.2: production NRMS 2.5007%, p95 5.715%, flux 0.0436%, total flux 0.397%; the reference itself fails D1 shape gates (NRMS 29.19%, p95 70.51%) and is used through G4. Frosted solid slab: NRMS 2.4937%, p95 5.2049%, flux 0.0283%, total flux 0.405%. |
| `w6a-sheet-measurement.log` | Historical straight-sheet comparator: rough-sheet NRMS 29.80%, p95 67.52%, flux 0.342%. Supports routing rough-sheet transmission to G4; not the production result. |
| `after-nocaustic-*`, `g3-probe-*` | Historical branch diagnostics, including the superseded WebGL2 probe in `g3-probe-after-nocaustic.json` (`backend: webgl2`) and the `g3-probe-diag-caustic.log` crash. Not WebGPU qualification evidence. |

## Downstream obligations and merge readiness

WS1-owned focused qualification is accepted. The owner queues the merge;
these obligations are explicitly not claimed as WS1 acceptance:

1. **WS6-owned gates — owner-approved downstream execution.** Cell-size
   (`stage.cell-size`; currently 0.5 m with `receiver-coarsened` instead of
   0.125 m), qualified-pixel/refused-pixel, `retainedQ` and matched-ON
   qualification gates live outside the WS1 lane:
   - `ws6.full-scene-g4-qualification` — 14 gates, including `stage.cell-size`,
     product qualification, `retainedQ`, qualified/refused pixels and coverage;
   - `ws6.matched-g4-on-qualification` — 15 gates, including qualified product,
     `retainedQ`, refused pixels and linear positive radiance over G4 OFF.
   Both require capability `ws6-correct` (`capabilities.json` `landed: false`,
   source PR #637). Per owner approval, WS6 executes these gates; they are not
   WS1 acceptance blockers. WS1 preserves its physical obligations (published
   product, valid root history, zero unresolved/withheld, finite/additive
   channels, full admission and memory bounds).
2. **QEI programme obligations.** `ws7.final-tree-integrated-journeys`
   (integrated lane on the final merged tree with WS1, WS4, WS5, WS6-correct and
   WS8 landed), `ws7.m2-capacity-responsiveness-watchdog`, and `ws8.spectral`
   (WS8 witnesses not yet declared in QEI).
3. **Integrated-lane witnesses not run in the WS1 lane.** `ws6.*`,
   `ws0.epoch-fault` (10 gates), `ws0.full-g4-toggle` (14),
   `ws4.epoch-journeys` (31), `ws4.lifecycle` (48), `ws5.telemetry` (10),
   `ws5.interaction-burst` (9). These remain downstream WS4/WS5/WS6/WS7 work;
   the historical full run's journey/timeouts and overlay/fault failures are
   carried in `qualification-efficiency.md`, not hidden or converted to passes.
4. **WS8 interface handoff.** Admission/transport interfaces are unchanged and
   stable for PR #638: `scanCausticCasters`/`CausticCasterAdmission`,
   `casterAdmission`, `transmissionFallback`,
   `DielectricPolicy`/`DielectricQueryInfo`/`ignoreRefusedDielectrics`,
   `scatterForwardDielectric(..., lambdaNm)`, `mediumIorAt`/`mediumSigmaAt`,
   `dielectricSceneSignature`, `deriveForwardProducerRecipe` and the
   `forwardAperture` guide. Folding preserves all contracts; no dispersion was
   added to the chord. WS8 still needs wavelength-parameterized chord/D1 (or an
   explicit replay interface) and keeps dielectric withholding fail-closed.
   Updated note posted on PR #638.
5. **Historical full-run bundle.** `mounted.json` and `webgpu-*` files under
   `evidence/ws1/` are the full mounted run at source `db643fbc7` (PR head
   `c83041bd5`): 248 gates, 237 passed, 11 failed; Preview initially refused with
   `forward-commit-refused` / `invalid-root-history`. They are retained verbatim
   as historical evidence and are superseded for WS1 acceptance by the QEI runs
   above. The efficiency harvest is in `qualification-efficiency.md`.

## Evidence bundle and reproduction

`docs/qa/g4-stage-6b/evidence/ws1/` contains:

- QEI acceptance record and report outputs: `qei-acceptance.md`,
  `qei-ws1-preview-report.txt`, `qei-ws1-report.txt`;
- current focused logs: `focused-contract-tests.log`, `focused-w6a-tests.log`,
  `qei-harness-tests.log`;
- independent-reference and historical logs listed above;
- the historical full-run `mounted.json`, contact sheet, collect JSONs, PNGs and
  telemetry files (retained unchanged).

Reproduce from clean tracked source on a quiet floor-M2 host with Node 26:

```sh
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs --lane=ws1-preview
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs --lane=ws1 --missing
node tools/qualification/report.mjs apps/editor/tests/e2e/g4-stage-6b/witnesses.mjs --lane=ws1 --gates
# Focused contract set (5 files, 65 tests)
./node_modules/.bin/vitest run --config vitest.config.ts \
  apps/editor/tests/lib/render/g4/forward-transport-physics.test.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws1.test.ts \
  apps/editor/tests/lib/render/g4/stage-6a-producer.test.ts \
  apps/editor/tests/e2e/g4-stage-6b/exhibition.test.ts \
  apps/editor/tests/lib/render/g4/stage-3a-d1-coupling.test.ts
# W6a witness set (2 tests)
./node_modules/.bin/vitest run --config vitest.config.ts \
  apps/editor/tests/lib/render/g4/stage-6b-ws1-w6a.test.ts
npm run test:harness
npm run check
```

See [`README.md`](README.md), [`runbook.md`](runbook.md) and
[`docs/qa/qei/README.md`](../qei/README.md) for the shared runner, evidence
layout and QEI workflow. The WS6-correct capability and gates are defined in
`apps/editor/tests/e2e/g4-stage-6b/{witnesses.mjs,capabilities.json,inventory.json}`.
