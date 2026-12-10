# L0 · Light Laboratory

The [L0 contract](../../../../../docs/plans/t2-light-and-form/laboratory.md#l0--editable-fixtures-optical-readings-and-independent-reference)
is implemented here as test tooling. Every file lives outside the product import graph, and the offline
reference uses only the Python standard library. Neither the reference nor its runner enters the shipping
bundle or mandatory CI.

This README covers commands, artefacts, reference assumptions, limitations, evidence and how to extend the
Laboratory.

The Laboratory runs the **production** pipeline on accepted F2 sources, headlessly in Node:

1. Layout compile.
2. The Room, Wall, Object and Region representations.
3. `snapshotSurfaces`.
4. LF5 `acquireSurfaceVisibility` and `integrateSurfaceField`.

There is no second scene resolver. It reads the resulting fields at declared optical queries, exports the
evaluated world, and compares the readings with two independent oracles:

- closed-form integrals;
- a separately written offline ray integrator.

## Commands

Run from `apps/editor`. A run writes into `tests/e2e/l0-laboratory/out/`, which is ignored by Git.

```bash
npm run lab:l0 -- run --fixture lf1-study --edits study-l0 --variant none --budget 1024 --seed 11,23,37,51 --backend node-cpu --out tests/e2e/l0-laboratory/out/study
```

```bash
npm run lab:l0 -- reference --out tests/e2e/l0-laboratory/out/study
```

```bash
npm run lab:l0 -- compare --out tests/e2e/l0-laboratory/out/study
```

```bash
npm run lab:l0 -- read --fixture sealed-room --position 2,0,1.5 --normal 0,1,0
```

```bash
npm run lab:l0 -- qualify --out tests/e2e/l0-laboratory/out/qualify
```

| Command | Purpose |
| --- | --- |
| `run` | Replays the edit sequence and evaluates every revision (cold on first content, warm on repeated content). Writes readings, raw FP32 and the evaluated-world export for the final revision. |
| `reference` | Runs [`reference/l0_reference.py`](./reference/l0_reference.py) under `python3 -I`. Set `L0_PYTHON` to use another interpreter. |
| `compare` | Applies the LF5 thresholds and writes the gate. |
| `read` | The debugger. It reads one receiver at one position and normal, with no camera pixel. |
| `qualify` | Runs the 14 predeclared cases below. It exits non-zero if any case does not behave as expected. |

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

- query and reading validation;
- the raw FP32 round trip;
- the furnace plane and sealed room against their closed forms;
- the duplicated-source, radiometric-scale, Z-up and centimetre faults;
- coverage-0 reporting;
- replay identity and corrupted-history detection;
- the edit changing the reading;
- the export and its faults.

## Fixtures, edits and variants

Fixtures are defined in [`fixtures.ts`](./fixtures.ts) and versioned `l0-fixtures@1`.

| Fixture | World | Queries (role) | Closed form |
| --- | --- | --- | --- |
| `furnace-plane` | 4×4 m Region slab at 0.5 m under the control sky. | `plane-top` 3×3 m (exposed), `plane-top-outgoing` at ρ=1 (exposed), `plane-centre` point (exposed). | E = π·L = π; L<sub>o</sub> = ρE/π = 1. |
| `sealed-room` | 4×3×3 m closed room with 0.2 m walls, plus a raised pad 30 m away. | Floor, ceiling and the south and east inner walls (sealed). Pad top and south outer wall (exposed normalizers with the same orientation). | Sealed 0; pad π; outer vertical wall π (the full sky over its hemisphere, because the control sky covers the whole sphere). |
| `lf1-study` | The LF1 recipe, unmodified. | Window and door pools, floor centre, west wall inside and out (exposed). Remote corner, east outer wall and Artwork wall (sentinels). | West outer wall π. The other queries use only the offline reference. |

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
| Reading | `reading-relabel-lux` |

## Queries, readings and artefacts

A query specifies:

- a footprint: a point, or a finite rectangle with a grid;
- the world frame `world-m-y-up-right-handed` and an oriented side;
- the quantity: hemispherical irradiance or outgoing radiance;
- the RGB basis, path classes, source group, epoch and recipe.

A reading reports:

- units and source scale;
- the spatial, angular and time footprint;
- coverage;
- the estimator, sample count and half-width;
- unsupported participants and declared approximations;
- mean, median, p95, minimum, maximum and per-channel values.

All values are incident or pre-display quantities, recorded before albedo (except outgoing radiance, where the
albedo is declared), view gain, tone mapping and encoding.

`validateReading` refuses `lx`, `cd/m2`, `lm` or `cd` unless the source scale is photometrically calibrated.
The control sky and the Study are relative, so their readings stay relative.

| Artefact | Content |
| --- | --- |
| `manifest.json` | Command, fixture, edits, variant, faults, budget, seeds and backend. Candidate, renderer (Three r187, Node and platform), repository head and dirty flag. Source table with licences, cameras, unsupported participants, substitutions, final epoch, world SHA-256 and seconds. |
| `revisions.json` | Ordinal, step, outcome, `revisionId`, `sourceContentId`, canonical SHA-256 and cold-parse identity. |
| `timeseries.csv` | One row per revision and query: cold or warm, mean, median, p95, coverage, and visibility and integration seconds. |
| `candidate-readings.json`, `candidate-points.json`, `candidate-points.f32` | Readings, per-point luminance and raw scene-linear FP32 rows (query, point, position, side, RGB). |
| `world.json` + `world.f32` | The evaluated-world export (`l0-evaluated-world@1`), described below. |
| `reference-*.json`, `audit.json` | Offline reference readings, per-point values and the export audit. |
| `analytic-comparison.json`, `comparison.json` | The candidate compared with the closed form and with the offline reference. |
| `beauty.png` + `display-recipe.json` | A separate presentation map (exposure 1/π, sRGB). Comparisons never read it. |

The evaluated-world export contains:

- the triangles after physical precedence and object-to-world transforms, in metres, right-handed with +Y up;
- participants, with material type, colour, side, the sides they receive and coverage;
- sources, with id, kind, radiance, scale, orientation and licence;
- Camera Views, with perspective, vertical FOV axis, pose and FOV;
- queries, normalizers, expectations and the declared control boxes;
- unsupported participants and substitutions.

The raw FP32 format is the magic `BQL0F32\0`, a uint32 header length, a JSON header, then little-endian
float32 values ([`raw.ts`](./raw.ts)).

## Reference and its independence

The offline reference shares no code with the candidate. It does not use Three, the snapshot reader, LF5
visibility, or the BVH library. It reads only the exported `world.json` and `world.f32`.

**Audit.** Before measuring, it checks:

- the format version, frame, unit and handedness;
- the exported bounds against the union of the declared control boxes (1 mm tolerance);
- that every triangle lies inside a control box;
- that no source id is duplicated;
- that every receiver point lies on a correctly wound receiving triangle whose participant declares that side
  (5 mm tolerance).

**Measurement.** It uses its own median-split BVH and Möller–Trumbore intersection. Rays are cosine-weighted
over the hemisphere, seeded per query, point, seed and ray. The estimator is E = π·mean(L), with L taken from
the declared sources.

It uses four seeds. For exposed queries it doubles the rays until the Student-t 95% half-width is below a third
of the 10% band, up to 16,384 rays per point per seed. If that bound is not reached, the reading is
inconclusive.

**Closed forms.** Every closed form must hold within the band, or within 0.01π for zero values.

**Comparison** ([`compare.ts`](./compare.ts)):

- Sealed: median and p95 ≤ 1% of the equally oriented exposed normalizer.
- Exposed: |error| ≤ 10%.
- A dark candidate below half the reference fails.
- Sentinels are reported, not gated.

The harvested path tracer is not used. It would share BVH traversal with the candidate, so it can serve only as
a secondary image comparator. The closed forms and this integrator are the oracles.

### Assumptions

- The control sky is constant unit radiance over the full sphere (`ground: 'sky'`) and relative. The furnace
  plane is ρ=1 Lambertian.
- The only path class is direct sky visibility, with no interreflection. This matches the LF5 producer under
  test. Materials are opaque, and coverage is binary per participant.
- Scene entities (the practical, the Artwork light) are reported as unsupported by this path class. They are
  not silently dropped.

## Evidence

[`evidence/`](./evidence/) holds the committed summaries for the 14 qualification cases:
[`qualification.csv`](./evidence/qualification.csv), each case's manifest, comparison and audit, and the full
artefacts for the three clean runs except the raw `.f32` files. It also holds
[`clean-profile.json`](./evidence/clean-profile.json).

All 14 cases behave as expected:

- The furnace plane, the sealed room and the Study pass.
- Every deliberate error is detected: Z-up and centimetre world, duplicated and π-scaled candidate source,
  the lux relabel, and the centimetre, Y/Z-swapped, X-mirrored and duplicated-source export.

How each error is caught:

- **Units and axis errors** fail the reference audit (bounds, containment, receiver placement). They also fail
  the comparison: a sealed reference stops being sealed, or a normalizer loses its positive control.
- **Duplicated sources** fail the closed form by a factor of 2, and the duplicate source id is caught.

Study readings at the final revision (relative units; candidate first, reference second):

| Query | Role | Candidate | Reference | Error |
| --- | --- | ---: | ---: | ---: |
| study-window-pool | exposed | 0.2652 | 0.2910 | −8.9% |
| study-door-pool | exposed | 0.4239 | 0.4450 | −4.7% |
| study-floor-centre | exposed | 0.0975 | 0.0981 | −0.6% |
| study-west-wall-inner | exposed | 0.1465 | 0.1411 | +3.9% |
| study-west-wall-outer | exposed | 3.1445 | 3.1416 | +0.09% |
| study-remote-corner | sentinel | 0.0345 | 0.0314 | +9.8% |
| study-artwork-wall | sentinel | 0.1441 | 0.1312 | +9.9% |
| study-east-wall-outer | sentinel | 0 (coverage 0) | 3.1416 | reported |

The clean profile passed:

- a fresh owner with no prior projects;
- the Study reloaded to the same `sourceContentId`;
- 9 of 9 revisions saved and re-identified by `revisionId` and `sourceContentId`;
- final readings reproduced bit for bit after a cold reload.

## Limitations

- **Producer coverage.** Only the shipped LF5 sky-visibility producer is attached. LF6 bounce, scene-entity
  emitters, BSDFs and media are not exercised. They become attachable as their owning slices land; no
  speculative adapter exists.
- **Window bias.** The Study's window pool reads −8.9%. This is inside the 10% band, but it is LF5's
  chart-resolution bias near the aperture and is retained as a finding.
- **East wall.** LF5 omits the Study's windowed east wall entirely, because the wall has more than 48 side
  charts. The `study-east-wall-outer` sentinel reports coverage 0 instead of a dark value.
- **Offline reference.** Mitsuba 3 is not used, because adding it would be a new dependency. The analytic
  integrals plus the standard-library integrator meet the L0 independence requirement for the constant sky,
  slabs and sealed rooms.
- **Clean profile.** The clean profile uses a fresh owner on the local stack. It does not use a fresh browser
  profile, because no browser is involved in the measurements.
- **No restricted assets.** The Study Artwork is generated, so no restricted beauty witness exists.

## Extending

A new producer adds its production invocation next to `runCandidate` in [`producer.ts`](./producer.ts). It then
declares queries and expectations in a fixture, and any new path class in the reference. Future
surface-correspondence experiments (S1/S2) attach to `run.ts` when their owning slices land. The Laboratory
does not define correspondence itself.
