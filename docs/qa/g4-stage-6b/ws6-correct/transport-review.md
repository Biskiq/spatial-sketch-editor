# WS6-correct · Transport review

Outcome of each recommendation in the
[transport advisory](../../../../broad-research/constructive-optics/g4-transport-advisory.md), tested
on the WS6 kernel on 2026-12-22. [Scripts and per-seed data](../../../../broad-research/constructive-optics/g4-transport-experiments/README.md)
reproduce the refusal, sampling and allocation tables. The
[handoff](../../../plans/t2-light-and-form/g4-transport-handoff.md) assigns what is deferred. **Adopted** items are in the code. **Rejected** items have a measured or mathematical
reason. **Deferred** items name the open question and its owner. No threshold changed.

| Recommendation | Outcome | Reason or owner |
| --- | --- | --- |
| Attribute the refused pixels | Adopted | [Refusals](#refused-pixels-on-curved-casters): every one lies on a tessellated sphere |
| Exact ray intersection for authored spheres | Adopted · owner approved 2026-12-22 | [Exact spheres](#exact-spheres): one surface for rays, raster, shadows and skylight; removes every refusal |
| Geometric normals on the mesh | Rejected | Removes refusals but loses 2.6% of the lens flux and three quarters of its peak |
| Finer tessellation | Rejected | Refusals fall but never reach zero |
| Sobol sequences with eight independent scrambles | Deferred · G4 sampling follow-up | [Sampling](#sobol-against-independent-random-paths): a real gain, but planning and calibration assume independent paths |
| Optimised independent paths as the control | Adopted | They remain the production sampler |
| Cheaper per-path records | Adopted | [Remaining cost](#remaining-cost) |
| Pausable bounce-light setup and solve | Adopted | [Setup stalls](#setup-stalls); results are bit-identical |
| Reuse of the bounce-light operator | Already present | The engine keeps it unless geometry, coverage or a medium changes |
| Covariance in the split score | Rejected | [Allocation](#allocation) |
| Give the base grid more than half the cells | Rejected | [Allocation](#allocation) |
| Implicit storage for regular 12.5 cm regions | Deferred · WS8, then G4 receiver follow-up | 97–99% of base cells stay regular, so the case is strong. It changes the forest, index, store and reconstruction together. WS8 needs it, or another way to reach a 12.5 cm base, for `ws6.full-scene-g4-qualification` |
| Price the closure cells of a split | Rejected | Balance adds 10–61 splits, at most 7% of the cells, and no test scene reached the cell limit, where the price would act |
| Bias from extending a pilot | Adopted (wording) | The extension depends on what the pilot saw, so the split estimate is a heuristic there. Pilots never enter the field, so the field stays unbiased |
| Material-response factors, partial-metal reciprocity, receiver families, spectral integration, directional storage | Deferred · WS8 | Owned by WS8 |
| Path guiding, bidirectional or photon methods, neural fields | Deferred · later programme | Outside WS6; the refusals and noise measured here do not need them |

## Refused pixels on curved casters

Matte court, 480 × 300 pixels, 8 samples each: 454 pixels are refused (0.044% of the scored light).
212 lie on the metal sphere, 242 on the glass sphere and none on the flat panel. The browser court
at 64 samples refused 2,368 of 138,177.

The cause is one mismatch. Rays hit flat triangles, while the smooth normal belongs to the sphere:
4.1° apart at the median and 5.8° at the 95th percentile.

| Cause, in refused samples | Metal | Glass |
| --- | ---: | ---: |
| Outgoing reflection falls below the triangle | 180 | 201 |
| Incoming ray lies below the smooth normal | 70 | 71 |
| Refraction leaving the glass | – | 14 |

| Geometry | Refused samples | Glass focus flux (exact 0.15451) | Largest path weight |
| --- | ---: | ---: | ---: |
| 32 × 24 mesh, smooth normals (today) | 536 | 0.1530 | 76.9 |
| 32 × 24 mesh, triangle normals | 0 | 0.1504 | 1 |
| 64 × 48 mesh | 139 | 0.1546 | 191 |
| 128 × 96 mesh | 25 | 0.1544 | 13 |
| Exact glass sphere only | 255, all metal | – | – |
| **Exact spheres** | **0** | **0.1544** | **1.0** |

Exact spheres match the closed-form solution within 0.1% for glass (absorption included) and for
metal (0.14682 against 0.14688). Forward and backward transport agree within one standard error
(9.668e-3 and 9.688e-3). A rough glass sphere behaves the same way. In that probe a path took
7.3 µs against 20.1 µs.

## Exact spheres

The [contract](../../../plans/t2-light-and-form/transport.md#analytic-surfaces) sets eligibility, identity
and consumers. The refusal rule is unchanged: spheres that stay triangles still refuse. Evidence:

| Check | Result |
| --- | --- |
| Resolved WebGPU coverage, 60 camera poses, 4 samples | 1,670,923 covered samples, none wrong, 198 on the rasterizer's 1/256 px grid boundary |
| 1 and 4 samples; close, grazing, small, near-plane, inside, parallel; depth texture; shadows | 49 of 49 checks pass |
| Per-sample ray | Generated WGSL has `@interpolate(perspective, sample)` |
| M2 cost at 1920 × 1200, 4 samples | Exhibition-size sphere about 0.3 → 0.34–0.48 ms; view-filling 0.8 → 1.9 ms |
| Clear glass flux · absorbing glass | Conserved to 10⁻⁶ · within 0.3% of closed form |
| Ball-lens landing and reversal · mirror angle | 10⁻¹⁰ · 10⁻¹² |
| View paths over both spheres | 0 refused (triangles refuse more than 10 in the same test) |
| Skylight distance, facing, identity, escape | Exact; representation changes invalidate the coverage key |
| Contact in the running app | 9 mm move into contact → triangles; back → exact |

Court and exhibition both admit their two spheres on WebGPU. WebGL2 admits none.

## Sobol against independent random paths

Compiled Owen-scrambled and Burley-scrambled Sobol sequences, eight independent scrambles, same
semantic dimensions, guide, pilots and cells as production. Eight seeds per scene. A figure above 1
means less noise variance than independent paths at the same number of paths. Owen scrambling:

| Scene | 6 cm, 32k | 6 cm, 131k | 25 cm, 32k | 25 cm, 131k |
| --- | ---: | ---: | ---: | ---: |
| Smooth lens | 1.37 | 1.20 | 1.58 | 1.52 |
| Rough lens | 1.13 | 1.09 | 1.49 | 1.43 |
| Lens and mirror, two sources | 1.40 | 1.11 | 2.17 | 1.21 |
| Mirror | 1.35 | 1.12 | 2.10 | 1.33 |
| Partly blocked mirror | 1.37 | 1.12 | 1.78 | 1.23 |
| Hall, broad light | 2.01 | 1.34 | 2.87 | 1.65 |

Paths are per source. Against the analytic reference, total squared error at 6 cm falls by 19% (mirror) and 21% (hall)
at 32k paths, and by 7% and 9% at 131k. In both scenes 32k Sobol paths are about as accurate as 65k
independent ones. Total flux improves far more, by 3 to 680 times in variance. The remaining error
comes from the cells the pilot chose, which is why the gain shrinks as paths increase.

Run times were equal within the noise of a shared machine, so an equal-time comparison would need
its own quiet run. No scene was built with a caster that is almost never hit, so the rare-path
question stays open.

**Deferred.** Root counts, terminal targets and low-evidence checks use the variance between single
paths, which assumes independent paths. The scrambles themselves stay independent, so the error
across the eight replicates remains usable. Adoption means changing those rules together and
repeating the 200-run calibration. It is the strongest open improvement and should come first.

## Allocation

**Covariance in the split score.** The current score ignores that light landing in one quarter of a
cell is light missing from the others. Three corrected scores were tried, four seeds each, at 131k
paths. Total squared error relative to the current rule (below 1 is better):

| Score | Mirror, 6 cm | Hall, 6 cm | Glass, 1.6 cm | Glass, 6 cm | Glass, 25 cm |
| --- | ---: | ---: | ---: | ---: | ---: |
| Full covariance, one standard error | 0.75 | 0.86 | 1.02 | 1.19 | 1.52 |
| Trace term only | 0.94 | 1.09 | 1.18 | 1.02 | 0.96 |
| Full covariance, half a standard error | 0.61 | 1.13 | 1.35 | 0.87 | 1.00 |

None is better everywhere, and each loses in the glass focus or the hall. The current rule stays.

**More of the budget for the base grid.** With 95% instead of 50% of the 16,384 cells, the exhibition
still falls back to a 0.5 m base (6,619 cells). A 0.25 m base alone exceeds even that share.

**Balance between neighbours.** One seed per scene:

| Scene | Base cells | Split | Splits the plan chose | Extra splits for 2:1 balance |
| --- | ---: | ---: | ---: | ---: |
| Glass | 2,048 | 47 | 73 | 61 |
| Mirror | 2,112 | 33 | 34 | 26 |
| Hall | 4,224 | 33 | 33 | 28 |
| Exhibition | 6,619 | 46 | 44 | 10 |

## Remaining cost

CPU profile of one hall session on a quiet machine, 14.4 s of work, 131,072 paths per source:

| Work | Share |
| --- | ---: |
| Path records, checks, digests and accumulation | 40% |
| Finding the cell under each deposit | 14% |
| Receiver setup | 7% |
| Ray intersection | 7% |
| Memory collection | 5% |
| Random numbers · launch and guide · material response | 5% each |
| Pilot planning | 3% |
| Coupled solve, reconstruction and publication together | 4% |

Physical transport is therefore a minority of the time. Encoding repeated keys once saved a further
2–3% (15.5 → 15.0 s and 15.3 → 14.9 s in alternating runs) with bit-identical output. The next real
saving is a packed path record in place of one object tree per path. It would change the replay
and digest format shared with WS8, so it is left for after the WS8 port.

## Setup stalls

Longest uninterrupted step in the first ordinary bounce-light solve of a scene, Node:

| Scene | Before | After |
| --- | ---: | ---: |
| Exhibition | 406 ms | 21 ms |
| Hall | 56 ms | under 8 ms |

Operator assembly in the exhibition takes longer in total (406 → 594 ms of a 4 s setup), which is
the price of pausing. A later change to light or paint reuses the operator and takes 0.4 s, with
no step over 17 ms.

## Follow-up decisions

Advisor and owner, 2026-12-22:

- Exact spheres: approved with the eligibility limits in the contract.
- Sobol sequences: deferred. Planning and calibration must change with them.
- Split score: kept.
- Implicit storage for the regular base: a WS8 prerequisite for the full-scene gate.
- Packed path records: with the WS8 port.
- Pausable bounce-light solve: accepted. Operator reuse: already present, closed.
