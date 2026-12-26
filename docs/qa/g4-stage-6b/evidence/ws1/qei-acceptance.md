# QEI acceptance record — WS1 focused lanes

## Final acceptance record (production source `a06a81c3c`)

| Lane | Run | Result |
| --- | --- | --- |
| `ws1-preview` | `20261222T011629Z-b2de2f` (also passed: `20261222T000111Z-c0831c`) | `ws1.preview-initial-publication` 10/10; `run.health` 4/4 |
| `ws1` | `20261222T003249Z-7880b8` | `ws1.full-scene-readback` 41/41; `ws1.full-scene-g4-publication` 24/24; `ws0.identity` 30/30; `run.health` 4/4 |

Both lanes report `accepted`. The full-scene run passed 99/99 gates (41 + 24 + 30 + 4 health);
the Preview witness passed 10/10 in its own run. The runs used clean
commit `4cf2f1caa`; later commits change documentation and evidence only.

- **Publication.** Both surfaces published 196,608 roots and 48,960 slices, with no
  fallback or refusal. Nine casters admitted, six sources.
- **G3.** Final full-scene readback: 64 spp, 143,988 owned, 0 unresolved, 0 withheld,
  additive error 0. G4 pixels: Stage 744 qualified / 143,244 refused; Preview 780 / 143,208.
- **Memory.** Ledger peak 181,121,408 B; capacity peak 193,867,876 B, under the
  335,544,320 B ceiling.
- **Health.** 0 page errors, 4 known warnings, 0 shader issues, 0 crashes.

**What these runs do not show.** `retainedQ` is 0 on screen while receiver
qualification is outstanding (WS6/WS8), so final G3 luminance matches the runs made
before the rough-sheet correction. The mounted lane therefore neither detected that
defect nor demonstrates its fix. The focused regressions do.

**Voided run.** `20261221T231847Z-39ce1a` expired at the 1,200 s Preview limit while
still refining. The evidence of contention is circumstantial: load was not sampled
during the run. Another agent's source writes fall inside it, its type check and
8-worker test run were observed just after it ended, and the 15-minute load average
was 7.3 against 5.0-5.4 late in the next passing run. The rule was fixed beforehand:
void only if a further quiet-host run passed. It did, and `void.json` holds the reason.

**Timing limitation.** The Preview refinement limit has little headroom on the floor M2:
the passing runs took 1,138 s and 1,032 s of 1,200 s (1,014 s before the corrections).
Terminal forward time varied from 403 s to 544 s at one source revision. An alternating
old/new comparison on a small synthetic scene put the corrections at about 3%. The
cause of the remaining variation is not established; responsiveness belongs to WS7.

## Superseded record (source `7fa3ede71`)

Everything below describes the runs made before the final review. Its lane results are
superseded, because the production source changed; scope and downstream obligations still apply.

**Result:** both WS1 focused QEI lanes pass at evidence tier `acceptance` on source
commit `7fa3ede71100a2675c43d26d3cbc667fc2fcc270`.

- `lane ws1-preview: accepted` — `ws1.preview-initial-publication` 10/10 gates and
  `run.health` 4/4 gates.
- `lane ws1: accepted` — `ws1.preview-initial-publication` 10/10 gates (retained
  from preview run `20261221T214834Z-f25c53`), `ws1.full-scene-readback` 41/41,
  `ws1.full-scene-g4-publication` 24/24, `ws0.identity` 30/30 and `run.health`
  4/4. Total: 99/99 gates over four witnesses.

The acceptance evidence is held in the local QEI store:
`/Users/tony/Documents/Biskiq/spatial-sketch-editor/.git/qei/g4-stage-6b-mounted/runs/`.
The committed report outputs are `qei-ws1-preview-report.txt` and
`qei-ws1-report.txt` in this directory.

## Source and qualification harness

- Branch: `feat/g4-stage-6b-ws1-dielectric-partition`.
- Qualification source: `7fa3ede71` (merge of QEI #639 head `407661ad9` into WS1).
  QEI #639 is merged upstream at `4d3f3772275747f545d1222a4ac25b87f15eb9a0`.
- `apps/editor/tests/e2e/g4-stage-6b/mounted.mjs` matches `407661ad9` byte-for-byte.
- The dielectric folding fix is `519150ecf732a3169fd8c9189091ce47784eb428`.
- Both runs executed on committed tracked sources with no production, harness,
  toolchain or configuration edits during the runs. Later changes in this PR are
  documentation and evidence only; docs are not fingerprint inputs.
- Host: Apple M2 (`Mac14,2`), 16 GiB, arm64, `floor-m2-16gb`, Node v26.7.0,
  WebGPU only. Report host line: `host: ready; lock: free`.

## Root history regression and fix

The Preview publication regression was an `invalid-root-history` refusal:
near-critical internal dielectric TIR chains consumed all 16 outer bounce steps
and produced a truncated history that `admitClosedRootHistory` rejects
(`truncated-outside-bounded-estimator`).

Commit `519150ecf` folds internal dielectric reflections into the enclosing outer
history event on independent RNG lanes (`MAX_FOLDED_INTERNAL_LANES = 64`). It
preserves outer bounce accounting, the memory bound, full weights, medium stack,
roulette and unbiased termination. The negative control at `maxBounces: 1` still
truncates. The regression test
`A4: folds grazing internal dielectric reflections into one outer bounce step without truncating closed histories`
fails with folding disabled with the exact refusal and passes with folding
enabled.

## Voided run (environmental contention, diagnostic only)

Run `20261221T210227Z-363e13` was voided with
`node tools/qualification/report.mjs ... --void=20261221T210227Z-363e13 --reason="..."`.
`void.json` records that Spotlight (`spotlightknowledged`) used about 100% CPU for
the whole 20-minute Preview phase and load rose to 4.7. The phase expired during
normal G4 refinement after provisional publication (`published=1, running=true`,
no refusal). The run is excluded from retention and acceptance; it is not
evidence of resolution. A quiet-host rerun followed.

## Acceptance runs

### Preview lane — `20261221T214834Z-f25c53`

- Start/finish: `2026-12-21T21:48:34.430Z` / `2026-12-21T22:14:08.773Z`
  (1,534,340 ms, 25.57 min). Tiers: `acceptance`; manifest status `complete`.
- Phases: boot 2,573 ms; load 1,172 ms; caustic-terminal-preview 1,014,310 ms;
  preview-post-g4-settle 512,388 ms; collect-full 2,644 ms.
- `initialPreviewCausticOutcome`: `settled=true`, `timedOut=false`,
  `elapsedMs=1,014,228`; state `starts=1, published=1, running=false`,
  `lastStatus="published"`, `lastReason=null`, `transmissionFallback=null`,
  `roots=196,608`, `slices=48,960`, route `d1-coupled`.
- Preview terminal job timings: forward 411,239.1 ms, receivers 62.6 ms,
  reconstruction 3,051.3 ms (raw field 1,719.4; bandwidth plan 15.0; identity
  55.2; Neumann 200.3; variability 1,061.4), RHS 2,156.8 ms, coupled-D1 136.5 ms,
  admission 1.8 ms, total 416,722.3 ms. No fallback or refusal.
- `previewPostG4Settle`: `settled=true`, `timedOut=false`, `requireG4=true`,
  elapsed 512,344 ms.
- Preview full G3 readback: `final=true`, `epochCurrent=true`, `finite=true`,
  `spp=64`, `owned=143,988`, `unresolved=0`, `withheldRatio=0`, 512,348.5 ms.
  G4 composed; `additiveOk=true`, recomputed maximum additive error 0.
  Product: `qualified=false` (downstream receiver/U qualification), 780 qualified
  pixels, 143,208 refused pixels.
- Health: 0 page errors, 4 warnings (two zero-index-count draw warnings and two
  `toHalfFloat` range warnings), 0 shader issues, 0 crash events; peak
  renderer/browser RSS 1,186 MB.
- Report: `ACCEPTED ws1.preview-initial-publication`, `lane ws1-preview: accepted`.

### WS1 lane — `20261221T221600Z-1adbd4`

- Start/finish: `2026-12-21T22:16:00.935Z` / `2026-12-21T22:42:36.367Z`
  (1,595,447 ms, 26.59 min). Tiers: `acceptance`; manifest status `complete`.
- Phases: boot 2,579 ms; load 1,229 ms; initial-settle 622,515 ms;
  caustic-terminal-stage 421,059 ms; caustic-terminal-preview 49 ms;
  post-g4-settle 543,928 ms; collect-full 2,618 ms. The Preview witness was
  retained from `20261221T214834Z-f25c53`.
- Stage terminal outcome: `settled=true`, `timedOut=false`, `elapsedMs=420,993`;
  `published=1`, `running=false`, `lastStatus="published"`, `lastReason=null`,
  `transmissionFallback=null`, `roots=196,608`, `slices=48,960`. Stage job:
  forward 417,173.9 ms, receivers 63.0 ms, reconstruction 3,148.4 ms, RHS
  2,198.4 ms, coupled-D1 144.7 ms, admission 2.1 ms, total 422,804.3 ms.
- Preview full refinement in this run: forward 401,685.2 ms, reconstruction
  2,724.2 ms, RHS 2,185.1 ms, coupled-D1 145.6 ms, receivers 40.6 ms, total
  406,855.0 ms; published 196,608 roots.
- Initial settle: 621,893 ms. Post-G4 settle: `settled=true`, `timedOut=false`,
  543,876 ms (Stage 543,876 ms; Preview 533,254 ms).
- G4 report (Stage): route `d1-coupled`; 9 admitted casters (7 dielectric, 2
  specular), no refused caster; 6 sources; 8 replicates × 4,096 roots; 48,960
  slices; cell size 0.5 m (`receiver-coarsened`); memory ledger peak 181,121,408 B,
  capacity peak 193,741,408 B under 335,544,320 B ceiling, dense matrix 0 B.
  Labels include `dielectric-caster-active`, `sky-caster-guided`,
  `shadow-disabled-refraction-suppressed`, `receiver-coarsened`,
  `reconstruction-identity-fallback`, and `relight-retained`.
- Full G3 readback (both surfaces): `final=true`, `epochCurrent=true`,
  `finite=true`, `spp=64`, `owned=143,988`, `unresolved=0`, `withheldRatio=0`
  (Stage 543,984.9 ms, Preview 547,509.4 ms). G4 composed on both;
  `additiveOk=true`, recomputed maximum additive error 0. Stage G4 product:
  `qualified=false`, 744 qualified pixels, 143,244 refused. Preview:
  `qualified=false`, 780 qualified pixels, 143,208 refused.
- Health: 0 page errors, 4 warnings (same two draw warnings and two `toHalfFloat`
  warnings), 0 shader issues, 0 crash events; peak renderer/browser RSS 1,186 MB.
- Report: `ws1.full-scene-readback` 41/41, `ws1.full-scene-g4-publication`
  24/24, `ws0.identity` 30/30, `run.health` 4/4; `lane ws1: accepted`.

## Scope and downstream obligations

WS1 focused acceptance covers only the WS1 lane witnesses above. It does not run
the integrated journey or claim WS6, WS8 or WS7 qualification.

- **WS6-owned gates (explicitly outstanding downstream, not WS1 acceptance
  blockers):** the owner approved WS6 execution ownership of cell-size,
  qualified-pixel and matched-ON gates. They live in the integrated lane:
  `ws6.full-scene-g4-qualification` (14 gates, including `stage.cell-size`,
  qualification, `retainedQ`, refused pixels) and
  `ws6.matched-g4-on-qualification` (15 gates, including qualified product,
  retained Q, refused pixels and linear positive radiance over G4 OFF). Both
  require capability `ws6-correct` (`capabilities.json` currently
  `landed: false`, source PR #637).
- **QEI programme obligations:** `ws7.final-tree-integrated-journeys`
  (integrated lane on the final merged tree with WS1, WS4, WS5, WS6-correct and
  WS8 landed), `ws7.m2-capacity-responsiveness-watchdog` (physical floor-M2
  capacity, responsiveness and watchdog qualification), and `ws8.spectral`
  (WS8 spectral witnesses, PR #638, not yet declared in QEI).
- **Integrated-lane witnesses not run in the WS1 lane:** `ws6.*` (2 witnesses),
  `ws0.epoch-fault` (10 gates), `ws0.full-g4-toggle` (14),
  `ws4.epoch-journeys` (31), `ws4.lifecycle` (48), `ws5.telemetry` (10),
  `ws5.interaction-burst` (9). These remain WS4/WS5/WS6/WS7 obligations.
- **WS8 stable interfaces:** the folding change preserves the dielectric
  admission and transport contracts (`scanCausticCasters`/`CausticCasterAdmission`,
  `casterAdmission`, `transmissionFallback`,
  `DielectricPolicy`/`DielectricQueryInfo`/`ignoreRefusedDielectrics`,
  `scatterForwardDielectric(..., lambdaNm)`, `mediumIorAt`/`mediumSigmaAt`,
  `dielectricSceneSignature`, `deriveForwardProducerRecipe`, aperture guide).
  No wavelength-dependent chord dispersion was added; WS8 still needs a
  wavelength-parameterized chord/D1 path or explicit replay interface and keeps
  fail-closed dielectric withholding until then. The updated interface note is
  posted on PR #638.
- **PR state:** draft, open, not merged. WS1 source and focused qualification are
  ready for review; downstream obligations above stay explicitly open.

## Historical full-run evidence

`docs/qa/g4-stage-6b/evidence/ws1/mounted.json` and the older `webgpu-*` files
belong to the full mounted run at source `db643fbc7` (PR head `c83041bd5`): 248
gates, 237 passed, 11 failed (WS6/WS8 product/cell/qualified-pixel gates,
matched-ON radiance and a `noDielectric` journey timeout). That run also
contained the Preview `forward-commit-refused` root-history refusal that the
folding fix and acceptance run `20261221T214834Z-f25c53` resolve. The old bundle
is retained unchanged as historical full-run evidence; the efficiency harvest is
in `docs/qa/g4-stage-6b/qualification-efficiency.md`.

## Focused checks at `7fa3ede71`

- `focused-contract-tests.log`: 5 files, 65/65 tests pass in 14.04 s
  (`forward-transport-physics.test.ts`, `stage-6b-ws1.test.ts`,
  `stage-6a-producer.test.ts`, `exhibition.test.ts`,
  `stage-3a-d1-coupling.test.ts`).
- `focused-w6a-tests.log`: `stage-6b-ws1-w6a.test.ts`, 2/2 tests pass in
  103.93 s (independent closed-box reference).
- `qei-harness-tests.log`: 27/27 tests pass.
- `npm run check`: 0 errors, 17 pre-existing warnings.
- `qei-ws1-preview-report.txt` and `qei-ws1-report.txt`: accepted lanes above.

## Reproduce

```sh
# QEI focused lanes (Node 26, quiet floor-M2 host, clean tracked source)
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs --lane=ws1-preview
node apps/editor/tests/e2e/g4-stage-6b/mounted.mjs --lane=ws1 --missing
node tools/qualification/report.mjs apps/editor/tests/e2e/g4-stage-6b/witnesses.mjs --lane=ws1 --gates
```

The QEI evidence store is local; the fingerprints, manifests, checkpoints and
void record are under `.git/qei/g4-stage-6b-mounted/runs/`.
