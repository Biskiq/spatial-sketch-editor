# Estimator research (CP2)

What the production solve spends, what it misses, and which other estimator is worth building. Measured on
2026-12-30 over `acf3d7e9a` on a base M2 with 16 GB, headless Chromium. Production source was not changed: every
variant is a transform of the served modules in [probe.mjs](./probe.mjs). The decision and the plan for
production are in the [ledger](../../../../docs/plans/t2-light-and-form/g4-ledger.md#cp2-estimator-selection).

**Selected.** Divide work between sources by what their goals still miss and by measured cost, gather by place, and
use Sobol points for gathered samples. Everything below is one machine. Arms with tables have two runs, timed arms one.

## The mounted result

"Reported" is what one solve says of itself. "Pooled" judges both arms by the noise of two runs together.

| | Shipped | Selected | Same estimator, 4x photons |
| --- | ---: | ---: | ---: |
| Gallery, lit | 25.8 s | 25.8 s | 27.8 s |
| Gallery, misses reported | 6,277 | 4,482 | 5,152 |
| Gallery, misses pooled | 7,087 | **4,663** (−34%) | not run |
| Gallery, field noise | 0.88% | 0.67% | 0.64% |
| Hall, lit | 49.7 s | 47.0 s | 54.0 s |
| Hall, misses reported | 12,606 | 12,470 | 12,411 |
| Hall, misses pooled | 14,397 | **13,354** (−7%) | not run |
| Hall, field noise (limit 5%) | 6.1% | **3.6%** | 3.7% |

Runs: `gk0 gft gk3`, `hk0 hft hk3` timed; `g0 g1` against `gf1 gf2`, `h1 h2` against `hf1 hf2` pooled. The selected arm
gives the sun 4x, the sky 8x and the ground 8x (Hall 4x) photons. These numbers were chosen from other runs by
hand, not by a production allocator. The timed arm read its goals from an earlier run, since production starts to
gather before the goals exist. Closing that gap is part of the plan.

**Same light.** Gathered sun, sky and ground of the two arms agree within 0.1%, summed over footprints. More photons shift most goals up a little, and the shipped estimator does so too when only its photons
grow (`shift.py`: `g1` to `g3` against `gt3`). Sums do not move (1.00003), so this is rare light that short runs miss,
not a bias.

## What was wrong

1. **The pilot measured another estimator.** It leaves out gathered light and counts photons that a planar integral
   owns. It overstates field noise about tenfold, so every source sat at its cap and nothing was allocated.
2. **Work went to the wrong place.** Gathering takes 77% of GPU time in the Gallery and 82% in the Hall, photons 7%
   and 5%. Photons make 81% of the variance of missed Gallery goals. About 95% of cells need an eighth of their
   gathered samples.
3. **A solve undercounts what it misses.** Where few photons land, eight replicates agree by accident. Pooled over
   all runs, the Hall misses 17,400 goals and one solve reports 12,600; the Gallery 8,300 and 6,200 (`unseen.py`).
4. **The dominant source rule** looked at field noise alone. It would feed the sun, while the sky causes most misses.

## Candidates

| Candidate | Result | Verdict |
| --- | --- | --- |
| Allocation by goals and measured cost | Predicted alone at equal work: Gallery 4,714 misses, Hall 10,267. Measured for the whole selected arm: 4,663 and 13,354. | **Selected.** The Hall prediction failed: a short run underrates rare light, so 1/N scaling flatters. |
| Gather by place (`BYPLACE`) | Gallery gather wait 5.9 to 3.8 s, misses 6,277 to 6,420. Hall 11.7 to 9.1 s, 12,606 to 12,883. Control, all cells at an eighth: 9,281 misses. | **Selected**, never above today's samples. With up to 4x samples: 5,723 misses but 14.8 s. |
| Sobol for gathered points | Field variance of gathered sun 2.2 to 2.8x lower, sky 1.6 to 1.8x. | **Selected.** Nearly free. |
| Uniform 4x photons | See the table. | Rejected: slower than the selection, more misses in the Gallery. |
| Sobol for photons | 1.07 to 1.22x. | Rejected: bounces and choices use up the good dimensions. |
| Dominant source at 4x | Not run again: its premise fails, see point 4 above. | Rejected. |
| Join photon landings to receivers | 1.5 to 5x per ray in a [toy room](./join_room.py). The control without weights is 5.6% off. | Rejected: near field and landing noise. |
| Gather broad reflections for more sources | Costs as much as photons or more. | Rejected on cost. |
| Low rank lobe with signed residual | Bound: at roughness 0.85, 16 products keep 1.6% of one bounce noise ([lobe_rank.py](./lobe_rank.py)). | Open: [brief D](../briefs/d-smooth-bounce-with-signed-residual.md). |

**Where 100x could come from.** One broad reflection makes most of the photon noise. If it were free, the Gallery would
still miss about three quarters of its goals, so it is not enough by itself. Sheets and gathering have to fall
too: with all three free, 1,173 remain (`bound.py`). The low rank bound is the only thing found that could remove a whole
category instead of thinning it. It is a bound on a formula and not a result in a room.

## Edits, Gallery

| Arm | Dimmed lamp, lit | Roots traced for it | Moved object, lit |
| --- | ---: | ---: | ---: |
| Shipped (`gm0`) | 2.6 s | 0 | 16.8 s |
| Raised photons (`gm1`) | **11.6 s** | **262,144** | 19.3 s |
| The same, repair notes for every root (`gm2`) | 11.6 s | 262,144 | 19.3 s, 50 MB more |

Raised budgets break relighting: the code compares kept roots with a ceiling and traces a lamp anew. That has to be
fixed before any budget varies. Longer repair notes repair every source and save no time.

## Files

| Question | File |
| --- | --- |
| Every variant, and its controls | [probe.mjs](./probe.mjs), [runs.sh](./runs.sh) for a queue |
| Every run: settings, times, noise, misses | [runs.json](./runs.json) (`g0`–`g3`, `h1`–`h3`: shipped, `TABLES=1`, independent draws) |
| Two arms judged alike; what one run hides; bias or rare light | [compare.py](./compare.py), [unseen.py](./unseen.py), [shift.py](./shift.py) |
| Who makes the noise; times; kernels | [read.py](./read.py), [ways.py](./ways.py), [bound.py](./bound.py), [times.py](./times.py), [passes.py](./passes.py) |
| Plans from measured noise and cost | [allocate.py](./allocate.py) with [costs](./costs-gallery.json), [allocate_cells.py](./allocate_cells.py) |
| Is a variable plan sound? 800 sound plans pass, ten kinds of damage are refused | [plan-contract.mjs](./plan-contract.mjs) |
| Does planning from production's own prefix bias the light? 0.13% when 10 goals decide, 0.02% with 100 | [prefix_bias.py](./prefix_bias.py) |
| Toy rooms | [join_room.py](./join_room.py), [floor_room.py](./floor_room.py) |

## Reproduce

From the root of the repository, with dependencies installed. Run nothing else on the GPU or the CPU meanwhile.

```sh
E=broad-research/constructive-optics/g4-transport-experiments/estimator
export OUT=/tmp/g4-estimator; mkdir -p $OUT
cat > $OUT/queue <<'Q'
g0 gallery TABLES=1 SALT=k1
g1 gallery TABLES=1 SALT=k2
gf1 gallery TABLES=1 SALT=k1 LOOK=late RQMC=sky,cell BYPLACE='{"most":1}' EXPONENTS='{"sun":5,"sky":6,"sky-ground":6,"*":3}' BUDGET='{"rootsPerReplicate":262144}'
gf2 gallery TABLES=1 SALT=k2 LOOK=late RQMC=sky,cell BYPLACE='{"most":1}' EXPONENTS='{"sun":5,"sky":6,"sky-ground":6,"*":3}' BUDGET='{"rootsPerReplicate":262144}'
Q
$E/runs.sh $OUT/queue
python3 $E/compare.py $OUT g0,g1 gf1,gf2
node $E/plan-contract.mjs
```

The tables themselves are about 120 MB a run and are not kept. Times with `TABLES=1` are not comparable.
Late gathering in the Hall sends light back to the CPU (`resident-light-brought:light-budget`) and adds about 30 s, so its
times count only with `GOALS`.
