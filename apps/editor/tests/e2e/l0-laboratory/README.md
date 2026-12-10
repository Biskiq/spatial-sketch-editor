# L0 · Light Laboratory

The [L0 contract](../../../../../docs/plans/t2-light-and-form/laboratory.md#l0--editable-fixtures-optical-readings-and-independent-reference)
is implemented here as test tooling. Every file lives outside the product import graph. The Laboratory's own
offline integrator uses only the Python standard library; the optional [Mitsuba 3 reference](./reference/mitsuba/README.md)
runs from an isolated, pinned Python environment. No reference or runner enters the shipping bundle or
mandatory CI.

This README covers commands, artefacts, reference assumptions, limitations, evidence and how to extend the
Laboratory.

The Laboratory runs the **production** pipeline on accepted F2 sources, headlessly in Node:

1. Layout compile.
2. The Room, Wall, Object and Region representations.
3. `snapshotSurfaces`.
4. LF5 `acquireSurfaceVisibility` and `integrateSurfaceField`.

There is no second scene resolver. It reads the resulting fields at declared optical queries through a CPU
mirror of LF5's production receiver read, exports the evaluated world, and compares the readings with three
independent oracles:

- closed-form integrals;
- the Laboratory's separately written stdlib ray integrator ([`reference/l0_reference.py`](./reference/l0_reference.py));
- Mitsuba 3 (`scalar_rgb`, CPU) through the same reference boundary ([`reference/l0_mitsuba.py`](./reference/l0_mitsuba.py)), when installed.

## Commands

Run from `apps/editor`. A run writes into `tests/e2e/l0-laboratory/out/`, which is ignored by Git.

```bash
npm run lab:l0 -- run --fixture lf1-study --edits study-l0 --revision last --variant none --budget 1024 --max-rays 65536 --seed 11,23,37,51 --backend node-cpu --out tests/e2e/l0-laboratory/out/study
```

```bash
npm run lab:l0 -- reference --out tests/e2e/l0-laboratory/out/study
```

```bash
npm run lab:l0 -- compare --out tests/e2e/l0-laboratory/out/study
```

```bash
L0_MITSUBA_PYTHON=~/.cache/biskiq-l0-mitsuba/bin/python npm run lab:l0 -- reference --reference mitsuba --out tests/e2e/l0-laboratory/out/study
```

```bash
npm run lab:l0 -- read --fixture partition-plane --position 0.37,0,0.12 --normal 0,1,0 --reader production
```

```bash
npm run lab:l0 -- qualify --out tests/e2e/l0-laboratory/out/qualify
```

| Command | Purpose |
| --- | --- |
| `run` | Replays the edit sequence and evaluates every revision (cold on first content, warm on repeated content). Writes the matched export, candidate and raw FP32 artifacts for the revision `--revision` selects (default the last), under a fresh run id, and deletes any earlier run's reference and comparison artifacts in that directory. |
| `reference` | Runs `--reference python` (default, `python3 -I -B`, or `L0_PYTHON`) or `--reference mitsuba` (`L0_MITSUBA_PYTHON`). `--budget` is the starting rays per point per seed, `--max-rays` the adaptive ceiling. |
| `compare` | Checks run and artifact identity, the reference audit and every reading's identity, then applies the LF5 thresholds and writes `comparison-<reference>.json`. |
| `read` | The debugger. It reads one receiver at one position and normal, with no camera pixel. `--reader raw-atlas` shows the diagnostic plain atlas lookup; no receiver is reported as unavailable, not as zero. |
| `qualify` | Runs the 25 predeclared cases below against every available reference. It exits non-zero if any case does not raise its intended diagnostic. |

**Clean-profile reproduction** needs the per-worktree stack (`npm run dev:local`). Stop the stack afterwards
with `npm run dev:local:stop`.

```bash
npm run lab:l0:clean-profile -- --out tests/e2e/l0-laboratory/out/clean-profile
```

The clean-profile run does the following:

1. Registers a fresh owner. The evidence records that the owner had zero prior projects.
2. Recreates the LF1 Study through the create-only and expected-saved-base Save path, and uploads the
   original Artwork verbatim.
3. Reloads the Study cold through the editor's admission path.
4. Replays `study-l0` from that reloaded source and saves each accepted revision.
5. Reads each revision back and checks both its `revisionId` and its `sourceContentId`.
6. Requires the final reloaded revision to reproduce the in-memory readings bit for bit.

**Fast contract.** [`laboratory.test.ts`](./laboratory.test.ts) runs in the fast lane. It needs no Python and
no stack. It covers:

- query and reading validation, canonical query digests and distinct seeds;
- producer refusal of incoming radiance, integral flux, other bases, other path classes and unknown sources;
- epoch, quantity, query, source-table and path-class mismatches failing whatever the numbers;
- invalid sentinels failing, inaccurate sentinels reported, imprecise references inconclusive;
- the raw FP32 round trip;
- the furnace plane and sealed room against their closed forms;
- the duplicated-source, radiometric-scale, Z-up and centimetre faults, each with its intended diagnostic;
- unavailable receivers reported as unavailable, never as a dark value;
- the partition cut witness: the production read drops lattice taps across the wall where the raw atlas
  does not;
- replay identity and corrupted-history detection;
- the edit changing the reading;
- the export, its identities and its faults.

## Fixtures, edits and variants

Fixtures are defined in [`fixtures.ts`](./fixtures.ts) and versioned `l0-fixtures@1`. Each carries its
predeclared uncertainty targets: exposed ±10%/3 relative, sentinels ±10%/3 relative or 0.002 absolute,
sealed 1%/3 of the exposed normalizer.

| Fixture | World | Queries (role) | Closed form |
| --- | --- | --- | --- |
| `furnace-plane` | 4×4 m Region slab at 0.5 m under the control sky. | `plane-top` 3×3 m (exposed), `plane-top-outgoing` at ρ=1 (exposed), `plane-centre` point (exposed). | E = π·L = π; L<sub>o</sub> = ρE/π = 1. |
| `sealed-room` | 4×3×3 m closed room with 0.2 m walls, plus a raised pad 30 m away. | Floor, ceiling and the south and east inner walls (sealed). Pad top and south outer wall (exposed normalizers with the same orientation). | Sealed 0; pad π; outer vertical wall π (the full sky over its hemisphere, because the control sky covers the whole sphere). |
| `lf1-study` | The LF1 recipe, unmodified: its Layout shell under the controlled sky. | Window and door pools, floor centre, west wall inside and out (exposed). Remote corner, east outer wall and Artwork wall (sentinels). | West outer wall π. The other queries use only the offline references. |
| `partition-plane` | 6×6 m floor slab, a 0.2 m open wall across it at z=0 and a 2.5 m canopy over the z>0 side (the porch). | 6 cm strips beside the wall's porch and open faces, porch interior (sentinels); open floor far from the wall (exposed). | None. It witnesses LF5's chart cut where one floor chart's lattice straddles the wall. |

The `study-l0` edit sequence runs through the real F4 coordinator with stable subject references:

1. Move the door by +0.4 m.
2. Open the overhead to the sky.
3. Close the overhead.
4. Turn the practical off.
5. Turn the practical on.
6. Undo, Undo, Redo, Redo.

The coordinator mints deterministic UUID-shaped revision ids.

`replayIdentityIssues` predicts each revision's content from a linear-history model. It then requires that:

- every cold parse reproduces the recorded `sourceContentId`;
- every accepted edit changes the content;
- Undo and Redo land on exactly the predicted earlier content.

Each variant injects one deliberate error at one stage:

| Stage | Variants |
| --- | --- |
| World evaluation | `world-z-up`, `world-centimetres` |
| Candidate | `candidate-duplicate-source`, `candidate-radiometric-scale-pi` |
| Export | `export-units-centimetres`, `export-axis-swap-yz`, `export-mirror-x`, `export-duplicate-source` |
| Reading | `reading-relabel-lux`, `reading-malformed-sentinel` |
| Query admission | `query-incoming-radiance`, `query-integral-flux`, `query-unknown-source` |
| Export (corrupted physics) | `export-drop-lid` (removes the sealed room's lid) |

Three identity controls reuse a clean run and change exactly one identity: `mismatched-epoch` (candidate
readings relabelled to another Study revision), `mismatched-quantity` (an irradiance reading labelled
outgoing radiance) and `stale-reference` (a re-run in the same directory with the previous run's reference
restored).

## Queries, readings and artefacts

A query specifies:

- a footprint: a point, or a finite rectangle with a grid;
- the world frame `world-m-y-up-right-handed` and an oriented side;
- the quantity: the vocabulary admits hemispherical irradiance, outgoing radiance, incoming directional
  radiance and integral flux;
- the RGB basis, path classes, source group (empty means every declared source), epoch and recipe.

Producers admit explicitly. The LF5 candidate and both references answer only hemispherical irradiance and
outgoing radiance (with an albedo), in linear Rec.709 RGB, for exactly the `sky-direct` path class, from
known constant-sky sources of the group. Anything else is a **refused** reading with reasons, never a
substituted quantity. A query the producer admits but cannot place on a receiver is **unavailable**
(coverage 0, no values), never a dark zero.

A reading (`l0-optical-reading@2`) is bound to its experiment by the query's canonical SHA-256, the resolved
source group and source-table SHA-256, the quantity, basis, path classes and epoch. A comparison fails on any
mismatch with the run's epoch or query before it looks at values. A reading also reports:

- units and source scale;
- the spatial, angular and time footprint;
- coverage;
- the estimator, sample count, distinct seeds, half-width, predeclared target and whether it was met;
- unsupported participants and declared approximations;
- mean, median, p95, minimum, maximum and per-channel values.

All values are incident or pre-display quantities, recorded before albedo (except outgoing radiance, where the
albedo is declared), view gain, tone mapping and encoding.

`validateReading` refuses `lx`, `cd/m2`, `lm` or `cd` unless the source scale is photometrically calibrated.
The control sky and the Study are relative, so their readings stay relative.

| Artefact | Content |
| --- | --- |
| `manifest.json` (`l0-run@2`) | Run id, command, fixture, edits, selected revision, variant, faults, budget, ceiling, seeds, uncertainty targets and backend. Candidate, renderer (Three r187, Node and platform), repository head and dirty flag. Source table with licences, cameras, unsupported participants, substitutions, epoch, SHA-256 of every artifact and seconds. |
| `revisions.json` | Ordinal, step, outcome, `revisionId`, `sourceContentId`, canonical SHA-256 and cold-parse identity, and the selected ordinal. |
| `timeseries.csv` | One row per revision and query: cold or warm, status, mean, median, p95, coverage, and visibility and integration seconds. |
| `candidate.json`, `candidate-points.f32` | The run id, epoch, production readings and per-point luminance (null where unavailable), the raw-atlas diagnostic readings, and raw scene-linear FP32 rows (query, point, position, side, RGB; NaN where unavailable). |
| `world.json` + `world.f32` | The evaluated-world export (`l0-evaluated-world@2`), described below. |
| `reference-<name>.json` | `l0-reference-artifact@1`: the run id and SHA-256 of the `world.json` and `world.f32` it read, the reference environment, its audit, readings and per-point values. |
| `comparison-closed-form.json`, `comparison-<name>.json` | The candidate compared with the closed form and with each reference: run-level identity diagnostics, per-query verdicts, and the raw-atlas diagnostic comparison. |
| `references.json` | The closed form and every reference side by side, with pairwise z-scores and disagreements. |
| `beauty.png` + `display-recipe.json` | A separate presentation map (exposure 1/π, sRGB). Comparisons never read it. |

The evaluated-world export contains:

- the triangles after physical precedence and object-to-world transforms, in metres, right-handed with +Y up;
- participants, with material type, colour, side, the sides they receive and coverage;
- sources, with id, kind, radiance, scale, orientation and licence;
- Camera Views, with perspective, vertical FOV axis, pose and FOV;
- queries, normalizers, expectations and the declared control boxes;
- unsupported participants and substitutions;
- the run id and revision, the SHA-256 of the triangle sidecar and of each query definition.

The raw FP32 format is the magic `BQL0F32\0`, a uint32 header length, a JSON header, then little-endian
float32 values ([`raw.ts`](./raw.ts)).

## Receiver readings

The candidate reading is the **production** receiver read: a CPU mirror of `chartRead` in
`surface-receiver.ts` and `chartTapWeights` in `surface-taps.ts`. It searches the charts of the drawn mesh in
order and uses LF5's plane and containment tests and its rectangle or triangle lattice mapping. A bilinear tap
whose segment from the receiver crosses a chart cut gets weight zero. A chart whose cuts were omitted yields
no value. LF5 itself is not modified.

The former plain bilinear atlas lookup survives only as `rawAtlas` diagnostics in `candidate.json` and
`comparison-<name>.json`, and is never gated. The `partition-plane` witness shows the difference. Beside the
wall's porch face the production read is +2.5% from both references (0.5843 against 0.5699 and 0.5702).
The raw atlas reads 0.6341 (+11.3%), because it interpolates the bright open-side lattice across the wall.
Qualification requires the production error to stay within 10% and below half the raw atlas error.

## References and their independence

The offline references share no code with the candidate. They do not use Three, the snapshot reader, LF5
visibility, or the BVH library. They read only the exported `world.json` and `world.f32`, through the shared
stdlib boundary [`reference/l0_common.py`](./reference/l0_common.py). It identifies the export by run id and file
digests, audits it, admits queries, applies the predeclared targets and writes the reference artifact. Each
reference supplies only its sampler: the stdlib integrator its own BVH and rays, Mitsuba its own scene,
sensors and integrator.

**Audit.** Before measuring, it checks:

- the format version, frame, unit and handedness;
- that `world.f32` is the sidecar `world.json` declares, and that each query matches its declared digest;
- the exported bounds against the union of the declared control boxes (1 mm tolerance);
- that every triangle lies inside a control box;
- that no source id is duplicated;
- that every receiver point lies on a correctly wound receiving triangle whose participant declares that side
  (5 mm tolerance).

**Measurement.** The stdlib integrator uses its own median-split BVH and Möller–Trumbore intersection. Rays are
cosine-weighted over the hemisphere, seeded per query, point, seed and ray. The estimator is E = π·mean(L),
with L taken from the declared sources. Mitsuba's mapping is in its [README](./reference/mitsuba/README.md).

Both use at least four distinct seeds (a repeated seed is refused). For every role they double the rays until
the Student-t 95% half-width meets the predeclared target, up to 65,536 rays per point per seed. Otherwise the
reading is marked `insufficient`. Sealed queries are measured last, against the measured normalizer. An
all-dark estimate is bounded by the rule of three, not reported as exact.

**Closed forms.** Every closed form must hold within the band, or within 0.01π for zero values.

**Comparison** ([`compare.ts`](./compare.ts)). Each of these fails the comparison:

- any run-level `stale-artifact`, `reference-missing` or `audit:*` diagnostic;
- any mismatch of epoch, query, quantity, basis, path classes, source group or units;
- an invalid, refused or unavailable reading (except an unavailable sentinel);
- incomplete coverage of a gated query.

The thresholds then apply:

- Sealed: candidate and reference median and p95 ≤ 1% of the equally oriented exposed normalizer.
- Exposed: |error| ≤ 10%.
- A dark candidate below half the reference fails.

Sentinels must be valid and compatible, or they fail the gate. If they are, their inaccuracy, partial
coverage or unavailability is reported as informational, not gated. A reference that did not meet its target
for a gated query or sentinel makes the comparison **inconclusive**, never a pass.

**Cross-reference.** `references.json` sets the closed form, the stdlib integrator and Mitsuba side by side.
A pair disagrees when the difference exceeds 1% and is statistically significant (z > 4, or both exact). A
disagreement makes the qualification case inconclusive.

The harvested path tracer is not used. It would share BVH traversal with the candidate, so it can serve only as
a secondary image comparator.

### Assumptions

- The control sky is constant unit radiance over the full sphere (`ground: 'sky'`) and relative. The furnace
  plane is ρ=1 Lambertian.
- The only path class is direct sky visibility, with no interreflection (`sky-direct`); outgoing radiance
  adds one Lambert reflection of it. This matches the LF5 producer under test. Materials are opaque, and
  coverage is binary per participant.
- Scene entities (the practical, the Artwork light) are reported as unsupported by this path class. They are
  not silently dropped.

## Evidence

[`evidence/`](./evidence/) holds the committed summaries for the 25 qualification cases, produced from a
clean committed head with Mitsuba installed:

- [`qualification.csv`](./evidence/qualification.csv) and `qualification.json`;
- each case's manifest, comparisons and cross-reference table;
- the full artifacts of the five clean runs, except the raw `.f32` files;
- [`clean-profile.json`](./evidence/clean-profile.json).

All 25 cases raise exactly their intended outcome:

| Case | Intended outcome |
| --- | --- |
| Furnace plane, sealed room, Study at its final revision and at revision 2 (overhead open), partition plane | pass against the closed forms, the stdlib integrator and Mitsuba; the three agree |
| `world-z-up`, `world-centimetres`, `export-units-centimetres`, `export-axis-swap-yz`, `export-mirror-x` | `audit:control-bounds` |
| `candidate-duplicate-source`, `candidate-radiometric-scale-pi` (sealed room and furnace) | `exposed-error` |
| `export-duplicate-source` (sealed room and furnace) | `source-mismatch` and `exposed-error`, from both references |
| `export-drop-lid` | `reference-not-sealed`, from both references: the references measure the corrupted physics |
| `reading-relabel-lux`, `reading-malformed-sentinel` | `invalid-reading` |
| `query-incoming-radiance`, `query-integral-flux`, `query-unknown-source` | `refused` |
| `mismatched-epoch`, `mismatched-quantity`, `stale-reference` | `epoch-mismatch`, `quantity-mismatch`, `stale-artifact` |
| Partition plane at 32 rays and a 32-ray ceiling | inconclusive with `reference-precision-insufficient` |

A case also fails if an `invalid-reading`, `stale-artifact` or `reference-missing` code appears that it did
not intend.

Readings are in relative units. The candidate is the production receiver read. The references are given as
mean ± 95% half-width.

| Query | Role | Candidate | Stdlib | Mitsuba | Error vs stdlib |
| --- | --- | ---: | ---: | ---: | ---: |
| *Study, final revision* | | | | | |
| study-window-pool | exposed | 0.2659 | 0.2876 ± 0.0085 | 0.2856 ± 0.0078 | −7.6% |
| study-door-pool | exposed | 0.4211 | 0.4383 ± 0.0132 | 0.4450 ± 0.0086 | −3.9% |
| study-floor-centre | exposed | 0.0974 | 0.0965 ± 0.0029 | 0.0972 ± 0.0019 | +1.0% |
| study-west-wall-inner | exposed | 0.1466 | 0.1417 ± 0.0028 | 0.1436 ± 0.0035 | +3.5% |
| study-west-wall-outer | exposed | 3.1445 | 3.1416 (exact) | 3.1416 (exact) | +0.1% |
| study-remote-corner | sentinel | 0.0347 | 0.0343 ± 0.0015 | 0.0328 ± 0.0017 | +1.3% |
| study-artwork-wall | sentinel | 0.1441 | 0.1319 ± 0.0036 | 0.1318 ± 0.0027 | +9.3% |
| study-east-wall-outer | sentinel | unavailable | 3.1416 | 3.1416 | reported |
| *Study, revision 2 (overhead open)* | | | | | |
| study-window-pool | exposed | 1.4228 | 1.4026 ± 0.0226 | 1.4034 ± 0.0212 | +1.4% |
| study-door-pool | exposed | 1.4742 | 1.5026 ± 0.0151 | 1.5229 ± 0.0102 | −1.9% |
| study-floor-centre | exposed | 1.6004 | 1.6171 ± 0.0161 | 1.6091 ± 0.0118 | −1.0% |
| *Partition plane* | | | | | |
| porch-face-strip | sentinel | 0.5843 | 0.5699 ± 0.0120 | 0.5702 ± 0.0176 | +2.5% |
| open-face-strip | sentinel | 1.5733 | 1.6077 ± 0.0158 | 1.6054 ± 0.0323 | −2.1% |
| open-far | exposed | 2.6630 | 2.6779 ± 0.0152 | 2.6823 ± 0.0143 | −0.6% |

On the furnace plane and the sealed room, both references reproduce the closed forms. The exposed values are
exactly π (Mitsuba's float32 π differs by 8·10⁻⁶), the furnace outgoing radiance is 1.0000 and 0.9996 ± 0.0019,
and every sealed reading is 0 within the rule-of-three bound. The candidate's +0.1% is LF5's known
direction-quantization bias.

No pair of references disagrees on any qualified query. The stdlib integrator takes about 50 s on the Study;
Mitsuba takes about 1 s.

The clean profile passed:

- a fresh owner with no prior projects;
- the Study reloaded to the same `sourceContentId`;
- 9 of 9 revisions saved and re-identified by `revisionId` and `sourceContentId`;
- final readings reproduced bit for bit after a cold reload.

That clean-profile record comes from the first L0 revision (PR head `0828bcfc`). Since then the only change
to `clean-profile.ts` is the move to the `candidateFields` / `readQuery` call signature. It was not rerun for
this revision because another worktree's orphaned editor server occupied the local stack's port.

## Limitations

- **Producer coverage.** Only the shipped LF5 sky-visibility producer is attached. LF6 bounce, scene-entity
  emitters, BSDFs and media are not exercised. The query vocabulary names incoming radiance and integral flux
  for later producers; today every producer refuses them. No speculative adapter exists.
- **Study scope.** The Study measurement is its Layout shell under the controlled constant sky. The practical
  and Artwork light are scene entities that LF5 does not carry, and they are reported as unsupported.
- **Window error.** At the final revision the window pool reads −7.6% against the stdlib integrator and −6.9%
  against Mitsuba. It is inside the band and retained as a finding. With the overhead open the same pool reads
  +1.4%. No refinement evidence attributes the closed-overhead error to chart resolution, so no cause is
  claimed.
- **Artwork wall.** The Artwork-wall sentinel reads +9.3%, inside the band and reported.
- **East wall.** LF5 omits the Study's windowed east wall entirely, because the wall has more than 48 side
  charts. The `study-east-wall-outer` sentinel is unavailable, not dark.
- **Mitsuba scope.** The adapter covers only the current sky-direct irradiance and one-reflection outgoing
  radiance, with a constant sky over the full sphere, in the portable `scalar_rgb` variant. Future BRDF,
  multibounce, caustic, spectral or volumetric experiments extend the same boundary when their slices land.
- **Headless.** Measurements run headlessly in Node. The clean profile uses a fresh owner on the local stack,
  not a fresh browser profile, because no browser is involved.
- **No restricted assets.** The Study Artwork is generated, so no restricted beauty witness exists.

## Extending

A new producer adds its production invocation and an explicit admission next to `admitSkyDirect` in
[`producer.ts`](./producer.ts). It then declares queries and expectations in a fixture. Each reference adds
the new quantity or path class to its sampler, and its admission through [`l0_common.py`](./reference/l0_common.py).
Future surface-correspondence experiments (S1/S2) attach to `run.ts` when their owning slices land. The
Laboratory does not define correspondence itself.
