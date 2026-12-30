# G4 transport experiments

Scripts and results behind the WS6 [transport review](../../../docs/qa/g4-stage-6b/ws6-correct/transport-review.md)
and the [transport advisory](../g4-transport-advisory.md). This is research material, not a test
suite, a product contract or qualification evidence.

## GPU completion

[Brief A](./briefs/a-persistent-light-field.md) · [Field experiments](./light-field/README.md) · [Brief B](./briefs/b-caustics-as-transported-flux.md) · [Flux experiments](./flux/README.md) · [Cold follow-up](./flux/cold/README.md) · [Production findings](./briefs/c-findings-from-production.md) · [Joint tests](./synthesis/README.md) · [Estimator selection](./estimator/README.md) · [Brief D (foundational)](./briefs/d-persistent-world-transport.md) · [Brief E (portal/visibility)](./briefs/e-certified-portal-and-visibility-transport.md) · [Execution handoff](../../../docs/plans/t2-light-and-form/g4-synthesis.md)

## What is here

| Question | Harness | Result |
| --- | --- | --- |
| Which surface refuses a view path, and why? | [silhouettes.ts](./harness/silhouettes.ts) | [silhouettes.txt](./results/silhouettes.txt) |
| Do finer meshes, triangle normals or exact spheres give the right focus? | [sphere-optics.ts](./harness/sphere-optics.ts), [independent closed form](./harness/sphere-closed-form.mjs) | [sphere-optics.txt](./results/sphere-optics.txt) |
| Does scrambled Sobol sampling lower the error? Six scenes, eight seeds | [sampling.ts](./harness/sampling.ts) | [summary](./results/sampling.txt) · [per seed](./results/sampling-per-seed.json) |
| Does a better split score lower the error? Four seeds | [sampling.ts](./harness/sampling.ts), [fine bins for glass](./harness/sampling-fine-bins.ts) | [split-scores.txt](./results/split-scores.txt) |
| WS6 against `main` and uniform grids, eight seeds | [production-comparison.ts](./harness/production-comparison.ts), [glass reference](./harness/glass-reference.ts) | [checked-in data](../../../docs/qa/g4-stage-6b/ws6-correct/production-comparison.json) |

`score-*.py` in `harness/` turn raw fields into these tables. [instrument.py](./instrument.py) holds
the temporary kernel edits: refusal attribution, triangle normals, ideal spheres, the two Sobol
samplers and the split scores. **None of them is production code.** The exact spheres that shipped were
written separately under the [analytic-sphere rule](../../../docs/plans/t2-light-and-form/transport.md#analytic-spheres).

## WS8 benches

`harness/ws8/` holds the benches behind the [WS8 evidence](../../../docs/qa/g4-stage-6b/ws8-evidence.md).
They run on the production CPU path, without a browser:

```sh
export LAB=../../../../g4-lab            # a scratch checkout of the WS8 head
SCENE=hall CELL=0.125 REPS=4 ROOTS=8192 HASH=1 ./run-ws8.sh path-phases
SCENE=full CELL=0.125 W=480 H=300 SPP=2 ROOTS=1024 ./run-ws8.sh refusal-tally
SCENE=hall CELL=0.125 SPP=16 ./run-ws8.sh final-image
./run-ws8.sh wavelength-variance
```

`HASH=1` prints fingerprints of the field and moments, which is how a faster version is held to the same
light. `PROF=<path>` writes a CPU profile. `mesh-parity`, `operator-parity` and `rhs-parity` compare a
rewritten module with a copy of its predecessor saved beside it under the name each file imports.

## Reproduce

Node 26.7.0 on a base M2 with 16 GB, with repository dependencies installed. Use a scratch checkout,
never a working branch:

```sh
git worktree add --detach ../g4-lab 29cecee35
(cd ../g4-lab && npm ci && (cd apps/editor && npx svelte-kit sync))
python3 broad-research/constructive-optics/g4-transport-experiments/instrument.py ../g4-lab

cd broad-research/constructive-optics/g4-transport-experiments
export LAB=../../../../g4-lab OUT=/tmp/g4-results
./run.sh silhouettes mesh 32x24          # also facet, exact1, exact2; 64x48 and 128x96
./run.sh optics exact 32x24              # also mesh, facet
./run.sh sampling owen mirror 1,2,3,4 a  # iid | owen | burley; lens rough mixed mirror obstructed hall
./run.sh sampling owen mirror 5,6,7,8 b
./run.sh split cov glass 1,2,3,4         # base | cov | trace | half | share
node harness/sphere-closed-form.mjs
```

Then score a complete set of arms:

```sh
python3 harness/score-noise.py mirror iid,owen,burley $OUT
(cd $OUT && python3 "$OLDPWD/harness/score-analytic.py" 'owen-SC-?.json')
python3 harness/score-glass.py $OUT      # needs reference-glass-95.json and reference-glass-96.json
```

The glass references come from `glass-reference.ts` with `REFONLY=1 MODE=ws6 SCENES=glass`, seeds 95
and 96. The production comparison ran `production-comparison.ts` twice: `MODE=ws6` at `93b66db47` and
`MODE=main` at `5ff475e0e`, scenes `mirror9`, `glass` and `hall`, seeds 1–8, alternating order. `score-production.py` expects
the outputs in the current directory as `f2-<main|ws6>-<scene>-<seed>`, and the glass references as
`q-ref-<seed>`.

**Checked on 2026-12-22** from this archive in a fresh checkout. The mesh and exact silhouette counts
and the exact-sphere optics matched the recorded output. One Sobol session (mirror, seed 1) and one
split-score session (glass, seed 1) were bit-identical in every bin and stage. The other arms and the
production comparison were not rerun.

## Limits

- **Times are not evidence.** Jobs shared the machine, up to three at once. Only counts, fields and
  errors are comparable. No equal-time Sobol comparison exists.
- **Raw fields are not kept** (about 430 MB). Fixed seeds regenerate them.
- **One raw set was overwritten.** The baseline fields of the split-score test were replaced by a later
  one-seed run. The table in `split-scores.txt` was copied from the session log, with its per-seed
  numbers for glass and its means for mirror and hall.
- **Small samples.** Variance ratios from eight seeds are noisy, above all the very large flux ratios.
  Split scores used four seeds.
- **Lens scenes used 64 × 48 triangle spheres**, before exact spheres existed.
- **No rare caster.** No scene holds a caster that is almost never hit.
- `instrument.py`, `run.sh` and the paths inside the scoring scripts were gathered from the session's
  commands afterwards. The measurement code is unchanged.

## Advisory experiments without scripts

The advisor ran these in memory. The report records the setup and results, but no script or raw
data was kept, so they must be rewritten before anyone cites them as reproducible.

| Section | Experiment | Recorded |
| --- | --- | --- |
| [3.2](../g4-transport-advisory.md#32-numerical-experiment-using-the-branchs-actual-sobol-implementation) | Five integrands, 4,096 evaluations, 256 seeds, 4, 8 and 16 replicates | Errors, zero-hit count, interval coverage (§6.4) |
| [3.4](../g4-transport-advisory.md#34-the-current-sobol-implementation-has-a-removable-performance-problem) | Sobol seed hashing by identity length | Medians of five |
| [5.3](../g4-transport-advisory.md#53-numerical-experiment-on-the-geometric-cause) | Polygons in a circle, 800,000 rays, 16 phases | Refusals, largest multiplier, angular error |
| [6.2](../g4-transport-advisory.md#62-separate-pilot-planning-operational-status-and-formal-acceptance) | Extended pilot, exact binomial sum | Can be recomputed from the stated parameters |
| [7.1](../g4-transport-advisory.md#71-the-present-estimator-is-expensive-and-has-measurable-numerical-error) | 32-sample directional integral, 32 azimuths | Ranges and dense estimates |
| [7.3](../g4-transport-advisory.md#73-a-partial-metal-reciprocity-issue-should-be-resolved-before-caching) | Partial-metal swap ratio | Three cosines at roughness 0.5 |

Section 5.3 agrees in kind with the WS6 silhouette result: refinement lowers refusals and never removes
them.

## Related evidence

- [WS6 design studies](../../../docs/qa/g4-stage-6b/ws6-correct/README.md#reproduce-the-design-evidence):
  five scripts with byte-compared output.
- [Error ladders and references](../../../docs/qa/g4-stage-6b/ws6-measure/README.md) ·
  [Stage 5c sampling study](../../../docs/qa/g4-stage-5c/README.md) ·
  [Stage 6a](../../../docs/qa/g4-stage-6a/README.md)
- [Exact-sphere tests](../../../apps/editor/tests/lib/render/exact-surface) and
  [GPU probe](../../../apps/editor/tests/e2e/exact-surface)
- [M2 responsiveness record](../../../docs/qa/g4-stage-6b/ws6-correct/m2-responsiveness.json)
