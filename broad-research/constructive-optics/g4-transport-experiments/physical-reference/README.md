# Independent physical references (Checkpoint 05)

Two FP64 references for the mounted Gallery and Hall that share no code with production or with each
other. `forward.cpp` follows photons from the lights through hand-written solid boxes. `reverse.cpp`
follows paths from frozen sensors back to the lights through hand-written one-sided faces, with its own
sheet, glass, gloss, spectrum and light joining. They share only `inputs/<room>.txt`: the numbers of
lights, sky and materials that `capture.mjs` read out of the mounted Worlds.

## Result of `g4-cp05-v2`

**The one formal run passed every gate, and an independent review accepted it as a restricted qualification: 62 totals of 553, and nothing else.** [The 62](./results/qualified-v2.md), [all reports](./results/v2/summary.txt),
[raw evidence](./raw/v2/manifest.txt). Run once from `106cd5763` with manifest `787e34e2…4c386c4c` on 31 December 2026, with no interruption, no repeat and no change to the design.

| Stage | agree | open | differ | interval holds zero | Where they agree | Tracing |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| Gallery, frozen | 27 of 168 | 141 | 0 | 161 | 23 lamp, 3 sun, 1 moon | 2,686 s |
| Hall, third holdout | 12 of 120 | 108 | 0 | 118 | 12 lamp | 2,793 s |
| Gallery, third holdout | 12 of 105 | 93 | 0 | 103 | 12 lamp | 1,342 s |
| Hall, frozen | 11 of 160 | 149 | 0 | 157 | 7 lamp, 4 sun | 1,315 s |

| Gate | Outcome |
| --- | --- |
| Returned light, pooled over the holdout | all sensors: Hall −0.04% ±0.24%, Gallery −0.04% ±0.22%. Incident flux alone: −0.05% ±0.25% and −0.04% ±0.22% |
| Planted ±4%, ±10% | never `agrees`. With none planted nothing differs; 14 (Hall) and 17 (Gallery) agree |
| Controls | 5 of 5, 1 of 1, 29 of 29; the untouched and the impossible nowhere. Weakest is again the west lamp at `sill`: −10.77% ±3.36%, Holm p = .0016 |

**What it does not show.**
- **No sky total is qualified, in either room**, nor any sun or moon total on a holdout. 54 of the 62 are lamps, 7 sun, 1 moon.
- The 491 open pairs are unresolved. Open is not a pass: it says the light was too rare or too noisy to tell, not that the references agree.
- The table of permitted uses and the exclusions below stand as they were frozen. The 159 Hall tiles of v1 stay unresolved.
- Production's own exchange discrepancies are no subject of this run. They stay with CP08 and CP17.
- Light through two separate glass bodies is in forward alone and has no bound. What both references take from the same inputs, and a path that forward lacks and reverse never met, would go unseen.

**How it stands to v1.** v1 is history: its verdicts, failures and restrictions are kept as they were, and none of its agreements is carried over. v2 alone qualifies.
The two frozen stages judge the same 328 lit pairs as v1's canonical scoring, with other programs, seeds and rules:

| v1 | open in v2 | qualified in v2 |
| --- | ---: | ---: |
| 244 open, kept by the owner as unresolved | 240 | 4 |
| 84 agreed, diagnosis only | 50 | 34 |

So 290 of the 491 open pairs are at frozen sensors and 201 on the third holdouts. The 28/29 failure of v1's control stands for v1; v2 found 29 of 29 with more light for the west lamp.
Sun and moon that meet one glass body first had forward alone in v1, and have both references in v2. With two bodies it is still forward alone.

**Seen beside the gates, and not explained.** These are unresolved diagnostics. They have no gate and change no verdict.
- In the frozen Gallery the pooled returned light is +0.19% ±0.14%, so its interval misses zero. It is far inside 1%, but the gate reads the holdouts only.
- Of 56 [families of rare light](./results/v2/histories.txt) with any light, five differ by more than two standard errors, where two or three are to be expected. (Three of the 56 have a difference that rounds to 0.0 standard errors.
  An earlier count of 53 left them out.)
- **Moonlight by way of the flat panel in the Gallery** does not settle. As a share of all moonlight at the sensors, forward / reverse, ± one standard error:

  | Sensors | Forward | Reverse | Difference | Standard errors |
  | --- | ---: | ---: | ---: | ---: |
  | Frozen | 3.2555% | 3.4705% | +0.2150 ±0.1119 | +1.9 |
  | Third holdout | 0.3346% | 0.2378% | −0.0968 ±0.0278 | −3.5, the largest of all families |

  The signs are opposite. In the frozen Gallery the returned moonlight as a whole is +1.00% ±1.06% (95%). The one qualified moon total is `mirror-floor` in the frozen Gallery. On the holdout none is.
- `direct-twice` also shows at two gloss sensors where it was not demanded.

**Replay.** The archive was unpacked in a fresh checkout of the frozen commit and read again with programs built there. Every report came out the same to the last byte as from the
original folder. The independent review then replayed all 244 files, got every report the same to the last byte, and confirmed the 62 totals with their allowances for rare light and v1's 28/29 failure.

**What is checked about the tools, and when.** `run` compares the versions that are *live* on the machine (compiler, Python, NumPy, SciPy, Pillow, processor) with the manifest on every start, also when it goes on
after a break, and refuses others. `report` compares the versions *recorded* in the log with the manifest. It does not look at the live ones, so it can read the evidence with other versions, and does not say so.
It builds both programs anew, but only to look at the inputs again: no light is traced. What ties a replay to the run is the hash of every file, the gates on record, which must come out the same,
and the comparison of the reports. With other versions the last digits may differ.

```
git checkout 106cd5763 && python3 qualify.py check <raw/v2 of this branch> <new folder>      # 244 of 244 files as recorded
python3 qualify.py report <that folder> <another new folder>                                 # some 3 minutes, exits 0
diff -r <that other folder> <results/v2 of this branch>                                      # no difference
```

## Qualification protocol `g4-cp05-v2`, as set before it ran


[`qualification.json`](./qualification.json) pins every program, reader, input and sensor by sha256, with all seeds, counts and gates, the compiler with
its flags, and the versions of what runs it. `qualify.py` works out the whole manifest again and refuses it unless it is the same to the last byte. It runs each line once and logs it. The gates are those of v1. None is relaxed.

**What changed, and why.**
- *Reverse* finds sun and moon that meet one glass body first (classes 5 and 6), light by polished metal, and any series of panes. Before,
  the first was missing and the last cut at two. Its `glass` mode aims by maps traced from the glass bodies themselves. Light through two
  separate bodies on one way is in forward alone. None reached a sensor in 1.9 × 10⁸ photons a room.
- *Forward* raises the weight of a photon at two places only: at the draw of a wavelength below, and in roulette, which lifts it to at most a
  tenth of what it was at the start. So no photon is ever worth more to the eye than its start / .9. Of the two lobes of a surface each goes on with a chance of at least what it keeps.
  Where dispersive glass lets one of the 16 wavelengths go on, it is drawn nine times in ten by what each is worth to the eye, so the photon
  is worth at most 1/.9 of the mean of the 16. Before, it could be worth the best of all 8,000: 3.4 times as much, and every bound with it.
- *Rare histories.* The screens stand: under 32 positive roots, or one root above 1% of the absolute mass, in any batch. A history that trips
  one, or that nobody met, is no longer judged by what was seen. It is charged whole at an upper bound that holds with 99% confidence over all pairs together (WS6, bounded scores, `judge.enclosed`):
  what one photon can be worth follows from how photons are drawn, and 1% is split over 1,000 pairs and every choice of the histories. The
  bound (`judge.score`) takes the better of a second-moment bound and Chernoff's. First and second landings of a photon are kept apart: only
  what comes behind the second is bounded by what the surface sends back. The first form of this bound, seen only in development, charged every
  landing as if it came back for ever. On the second Hall holdout at the planned counts it left all 88 pairs open, and no planted error could
  have been told from none, so it was replaced before the freeze. No gate moved. The rest must agree by itself too. `forward.cpp` encloses what each kind of
  surface sends back over every angle at once, by interval arithmetic (`sends`), so no sum is taken on trust. That rests on the maths library being as exact as it says, and on reflection
  at a smooth face growing toward grazing. It must be at most 1 for every
  surface of the room, or the reader refuses the run. The table of a gloss is finer near grazing than in v1, where one row for the thin pane,
  which no surface uses, came to 1.05. A photon may fork: what its first two branches land is bounded by itself, and any later branch by the
  chance of a third fork. `evidence.bounds` ties every line of landings to its history. It cannot tell
  a wrong reflectance or count of forks that forward itself wrote: those rest on the program, and on its log's hashes from then on. Without the tie a lost line once turned `open` into `agrees`. A pair stays `open` where there is no
  such bound (gloss toward an eye), where one side meets a history well and the other never does, and where reverse finds more than the bound.
  So `agrees` now says more than in v1, where any rare history left a pair open: it may cover rare light, charged in full. The bound is on what
  forward could have missed. A rare path that forward lacks and reverse never met would still go unseen.
- *Inputs.* `materials.py` works out every material, the sheet colour, the lamps and their shadow flags again from the authored catalogue and
  textures, without the capture. All are as authored.

**Holdout.** `sensors/<room>-holdout-3.txt`: twelve places a room, drawn by lot (`places.py … draw`), bare in both programs and clear of all older
sensors. No light had been computed there before the run. Rehearsals use the second holdout, whose light is known.

| Gate | Must hold |
| --- | --- |
| Difference | no pair of either room `DIFFERS`, frozen or holdout |
| Coverage | the 95% interval holds zero in 90% of the lit pairs of each holdout |
| Returned light | pooled over each holdout, for all sensors and for incident flux alone: within 1%, half-width below ⅓% |
| Planted | an error of 4% or 10% never `agrees`; with none planted nothing `DIFFERS` and something `agrees` |
| Controls, Holm over all lit pairs | `no-side-exit` at 5 of 5, with `amber-ceiling`, where it was first declared and failed; `hide-sliver` 1 of 1; `direct-twice` 29 of 29; the untouched and the impossible defect nowhere |
| Scope | a pair is qualified only where it `agrees` |

**Excluded beforehand.** Gloss toward an eye. The picture on the print (its mean is not checked). The gloss of travertine, walnut and warm plaster:
production's `surfaceShading` gives textured finishes the roughness factor, not the texture (travertine 1 for a mean of .037), and both references
take that number from it, so their agreement says nothing about it. That repair belongs to CP08 and CP17. The 159 Hall tiles of v1 have no
identifiers and stay open. On whole regions that share no tile, [Hall sky is +0.47% ±0.50%](./results/hall-disjoint.txt).

**What an agreement may be used for.** It qualifies one number: all the light of one source at one sensor, within 3%. Errors that cancel within it stay
unseen: with a fifth of the gloss counted as returned light the judge still says `agrees`, as it should. So no component is qualified (direct, pane,
glass, gloss, returned), nor a map, another place, a sum over sources, or a rule for sampling. `scope.py` writes this beside every result, with the
components as a diagnosis and no authority of its own (`test_errors_that_cancel`).

**When an agreement may be used at all.** Only when the whole formal run has passed: all four stages recorded, every gate passed, and all of it read again by
`qualify.py report`, which then writes `qualified.json`. `scope.total` takes that folder, checks the log, the manifest and the readings against it, and returns
the total of an agreeing pair. Rehearsals, development probes, unfinished runs and failed runs are diagnosis, also where single pairs agree and also for the stages
that passed before the failure. `total` refuses them all. This guards against mistakes, not against somebody who writes these files by hand or reads the raw ones.

| Checkpoint | May use | May not take from it |
| --- | --- | --- |
| CP12 | agreeing totals, to see that old estimators on shared rows still give the same light; the controls, to see that a lost or doubled path is found | that one guard, pane order or row is right by itself |
| CP13 | agreeing totals of sun, moon and sky, where there are any | the split between points and integrated arms, sky against ground |
| CP14 | the way both tracers treat glass, as code to compare with; agreeing totals that hold light through glass, as totals | light through pane or solid alone, and orders within a solid. They need the east oracle or a test of their own |
| CP15 | both references as sources of variance to study | which of gloss, pane or returned light is wrong when a total is wrong, or right when it agrees |
| CP16 | agreeing totals as fixed targets at equal work | any claim of a lower error by component or by family |
| CP17 | agreeing totals as end checks of the whole | coverage by family, the returned-light deficit, gloss and roughness maps: each needs evidence for that component |

A checkpoint that needs one component declares its own comparison of that component, with its bound, seeds and family of tests, before it looks. The raw
batches keep all classes for that.

**What is cut off, and what is known of it.** As read, the other cut-offs in `reverse.cpp` only choose where it looks, and cost time, not light. These do end
light. The list comes from reading both programs, not from a proof that it is whole.
*Proven* follows from the program for every path. *Calculated* is a number worked out for one case. *Observed* is what some runs showed; it bounds nothing outside them.

| Cut | Known | What is known |
| --- | --- | --- |
| A way through a block under 10⁻¹² of its start | proven | what is dropped is under 10⁻¹² of that way |
| Forward: a pass through glass under 10⁻¹² of its start | proven | the same |
| Sun or moon through a ball after more than 14 turns within, unless `landings` found the way | calculated | 3 × 10⁻⁵ of what meets the ball, over its whole face at one index. At a single sensor it may be more |
| Forward: a photon after 100,000 turns | observed | never reached in 2.4 × 10⁷ photons |
| A way through a block after 400 turns | observed | never reached in 6,000 ways |
| A walk after 4,000 steps | observed | one in some 300,000 walks, with 4 × 10⁻¹⁰ of its weight left |
| A series of panes to a lamp beyond 4,000 | observed | never reached |
| Reverse: sun or moon through two separate glass bodies before anything opaque | observed | none reached a sensor in 1.9 × 10⁸ photons a room. **No bound is known** |

What reverse alone lacks shows as a difference to forward, if it is large enough to be seen; it is not a common error. The flat .02% that the judge adds to every
total is a margin, no proof for any row. No observed or calculated row may be used as a bound, by a later checkpoint either.

**Independent review of the draw and of what `.bounds` holds** (a fresh reader, before the freeze). No fault that touches a qualified line. *Proven* by argument: the draw keeps the mean;
no photon is worth more than the declared most, also after roulette, repeated glass and forks; every landing of light lies in a group that is charged. Matte light must be
kept by a chance of at most 1, which holds for these materials (.9216 at most) and is not checked for others. *Observed* beside that: the most that a photon was worth was .9000 of the bound,
and 17,851 lines of bounds, made again from single landings, all matched. Two faults outside the qualified mode were mended: without `colour=waves` light behind
dispersive glass was lost, and the check for stray light stopped the `east` room, which has no walls. A sensor that lies on no surface is now refused.
The light of the qualified mode is the same to the last byte before and after.

**Order, stopping and what voids what.** The inputs are checked first. Then come four stages, each with its gates read at once: the frozen
Gallery with all controls, the Hall holdout, the Gallery holdout, the frozen Hall. The first failed gate ends the run as failed. The stages
behind it stay unmeasured, and nothing is run again with other seeds or counts. A line that breaks off is run once more, the same. On each start, and again in
`report`, the whole log is walked in the one order in which it can have been written. A record that is missing, empty, early, twice or not of its place is refused, and
a failure on record ends the run even if it was cut off before it could say so. A defect in
`forward.cpp` voids all forward runs and comparisons, one in `reverse.cpp` all of reverse, a wrong room input that room. A defect in a reader
voids no batches: both readings are kept. Any correction made after a look at a holdout needs a new holdout. More light later is another
protocol with its own seeds, declared before it runs, and these batches stay as they are.

```
python3 qualify.py run <folder>                      # 145 to 155 minutes on eight threads; goes on where it was cut off
python3 qualify.py report <folder> <new folder>      # exits 1 when a gate fails or was not reached
```

**What development says to expect.** The planned counts with other seeds, on frozen sensors and the second holdout, which have all been looked at, so this
is a forecast and no result. [What it cost](./costs.md).

| | agree | open | differ | where they agree |
| --- | ---: | ---: | ---: | --- |
| Gallery, frozen | 27 of 168 | 141 | 0 | 23 lamp, 3 sun, 1 moon, no sky |
| Hall, second holdout | 16 of 88 | 72 | 0 | 15 lamp, 1 sun, no moon or sky |
| Hall, frozen | 10 of 160 | 150 | 0 | 7 lamp, 3 sun, no moon or sky |

Most open pairs are open for the charge on rare light alone. All controls are found (5 of 5, 1 of 1, 29 of 29; the weakest is the west lamp at `sill`, Holm p = .0035).
The Gallery holdout has no forecast at full count. Its budget is that of the frozen Gallery with a quarter of the light for the west lamp and, in reverse, all lamps.

## Re-review of v1

**Diagnostic use only. All from here on is v1, as it stood before v2.** [How v2 stands to it](#result-of-g4-cp05-v2). The v1 record below is pinned to `e20ea174d`. It retains the original failures,
the second holdout and the owner's acceptance of 244 unresolved comparisons. None of the 84 historical
agreements qualifies the revised binaries. This re-review made no new scored run or holdout; v2 came after it. A successful
replay means that the historical numbers and the following **failure** were reproduced.

- **Defect sensitivity failed.** The v1 reader restricted Holm to the lights injected, including just
  72 lit lamp pairs for direct duplication. [Rechecking](./results/control-audit.txt) against all 168 lit Gallery pairs,
  with untouched streams restored, gives **28/29**. West lamp at `sill` is −8.86% ±4.17%, Holm p = 0.087701.
  The side and sliver controls still detect 2/2 and 1/1. The clean and impossible-exit arms detect nothing.
  The total west lamp production ladder is a different test. Its consistency with sampling noise cannot close this failure.
- **Spectral response.** Even after the pane and flat-panel fixes, reverse multiplied the coloured source
  and final lobe in RGB before spectral reconstruction. Forward applied the eye lobe after RGB projection.
  Both now evaluate these factors separately per wavelength. Forward tests eye visibility. Reverse no longer
  drops weak disc connections by intensity or pane count for the vertical windows and above-horizon discs here.
  [Matched checks](./results/review-probe.txt) on already inspected cuts give −0.285% for reverse returned sun
  at `j-panel-floor` and +0.089% for forward matte sun at `j-eye-floor`. Sky checks were unchanged.
  Both tracers now also account for the projected-disc PDF and use [G3 cone radiance](../../../../docs/plans/t2-light-and-form/g4-architecture.md)
  E/Ω, including reverse escapes through glass. At the fixture half-angle the multiplicative correction to a
  projected draw is (1 + cos α)/(2 cos θ), within 5.41 ppm of one. This calibration was probed separately.
- **Tails.** For returned moon by the flat panel at `h-mirror-side`, one batch has 2,744 arrivals,
  171 positive paths and one path carrying 88.74% of absolute mass. The v1 arrival heuristic cannot
  establish precision. New histories record sum, positive roots, largest absolute root and absolute mass
  per batch, class and first encounter. Fewer than 32 positive roots or a root above 1% of absolute
  stratum mass in any batch blocks agreement. One-sided and observed unsupported strata also block it.
  The old 0.02% margin remains a floor only. No count proves omitted paths negligible.
- **Statistics.** Treat the judge as it was at this re-review as a diagnostic screen. A numerical `agrees` still needs a
  support proof or joint bounds under [WS6](../../../../docs/plans/t2-light-and-form/ws6-statistics.md).
  The historical return pool mixed eye and incident measurements. Keep its gate and also require incident flux
  separately, carrying the forward denominator and within-batch covariance. On the v1 second holdout the
  incident-only diagnostic is +0.18% ±0.15% and −0.03% ±0.28% respectively. It excludes unsupported solar returns.
  These intervals do not bound unseen light.

## Historical v1 rules, set before the scored runs

**Sensors.** `sensors/<room>.txt` is frozen: sunlit places, caustics, contact, reveals, places that only
returned light reaches, a dark sliver, and surfaces as an eye sees them, by lobe. Sensors were chosen
from pilot runs with other seeds. No scored seed was used while the references were built.

**Classes.** Light at a surface is `direct`, `sheet` (panes only), `solid` (a glass body, no opaque
gloss), `gloss` (opaque gloss, nothing matte) or `returned` (at least one matte bounce). The last two are
told apart when a glass body came first. Caustic light Q is everything but `direct` and `returned`.

**Claim.** For each light and sensor, all classes together agree within 3%, the closeout tolerance for
interior flux.
- `agrees`: the 95% half-width of the difference is below 1% (a third of the tolerance), and difference
  plus half-width is below 3%.
- `DIFFERS`: significant at 5% after Holm's correction over every light and sensor of the room, and
  above 1%.
- `open`: anything else. Open is not agreement, and nothing may be adopted on it.

**Runs.** 8 independent batches a side, with separate seeds. One extension of the reverse side is allowed
where a sensor is open for want of precision; it replaces the shorter run whatever it says.

**What reverse cannot find.** A sun or moon whose light meets a glass body before an opaque gloss or matte
surface. Its forward share is listed as `set aside`. Under the sky both sides find it.

**Controls.** Each defect goes into forward, at the budget of the scored runs or less, against the
untouched reverse run. It must be `DIFFERS` where named, and the untouched arm must have no `DIFFERS`.

| Defect | Must fail at |
| --- | --- |
| `no-side-exit`: light may not leave a block by a side next to the one it came in by | sun, `amber-ceiling` |
| `direct-twice`: direct light is also booked as sheet light | lamps, every sensor in their direct light |
| `hide-sliver`: the strip behind the mirror is left out of the receivers | `dark-sliver`, while the room's flux moves less than 0.01% |

## Holdout, set before it ran

The reverse reference and the judge were corrected after scoring began, on the sensors that showed the
faults. So they are tested once more on ten new places a room, `sensors/<room>-holdout.txt`, picked from the plan of
the rooms without looking at either reference there. Both sides use the canonical fixture (the Gallery block touches
its plinth, tints by wavelength). The rules above hold unchanged: the same judge, tolerance, verdicts and Holm
correction. `holdout.sh` holds every seed and count. There is no extension and no second run.

It passes if all of these hold:
1. no pair `DIFFERS` in either room;
2. the 95% interval holds zero in at least 90% of the pairs of each room;
3. returned light alone, pooled over the sensors (`pool.py`), agrees within 1%;
4. the first reverse program (`fd4650f6b`), which gave gloss to a print that has none, `DIFFERS` at
   `h-eye-print.gloss` under the sky;
5. `direct-twice` in forward `DIFFERS` at every Gallery sensor that gets over half its light from a lamp directly;
6. `planted.py`: of two forward runs, an error of 4% or 10% planted in one is never `agrees`, and with none planted
   nothing `DIFFERS`.

Whatever comes out is reported, also where it fails.

A short run to see that each new place gets light found one eye whose view was blocked. It was moved before this plan
was committed: reverse counts only what the eye sees, forward does not test it. `eyes.py` finds no blocked view at the
scored eyes, so no scored number is touched.

## Historical second holdout and canonical scoring, set before they ran

An independent replay of `55d748fc9` found faults in reverse and in the judge. Both were mended (see *Repair* below), so both
are tested again, on ten new places a room (`sensors/<room>-holdout-2.txt`), and the frozen sensors are scored for the
first time with the canonical contact and wavelength tints. `score.sh` holds every seed and count. One run, no extension.
`places.py` finds every place bare, and every eye's view free, in the rooms of both programs. The tolerance, the
verdicts, Holm's correction and the holdout's pass rules are those above. What the judge adds can only take an `agrees`
away: it refuses evidence that is not whole, charges histories that a side met too seldom, and charges the upper 95%
bound of the glass-first share. Holm was required over all lights together. The v1 control reader violated this requirement.

**The holdout passes** in a room if 1. no pair `DIFFERS`; 2. the interval holds zero in at least 90% of the lit pairs;
3. returned light of all sensors, all lights alike (`pool.py`), agrees within 1%; 4. of two forward runs with errors of
4% and 10% planted in one, none `agrees`, and with none planted nothing `DIFFERS` (`planted.py`).

**Controls** run on the frozen Gallery sensors (`controls.py`). From pilots with other seeds, a defect must be found where
it moves the light that the judge compares by 5% or more and reverse can resolve it:

| Defect | Must be `DIFFERS` at |
| --- | --- |
| `no-side-exit`, every side | sun: `amber-floor` (pilot −36%), `mirror-floor` (−8%) |
| `hide-sliver` | sun: `dark-sliver` |
| `direct-twice` | the 29 pairs of lamp and sensor with 5% or more direct light, listed in `controls.py` |
| `no-next-side-exit`, the control that failed | nowhere. Light cannot leave a block of index 1.5 that way, so it is no test |

Known beforehand: the defect also takes 7–17% of all light at `amber-ceiling`, `centre-ceiling`, `orb-floor` and
`door-side`, but nearly all of that is glass-first, which reverse cannot see. It takes 9% at `amber-plinth`, where reverse is
too noisy. RGB tints in place of wavelengths (0.3–0.5%) and the lost panel light (0.7% at `j-panel-floor`) are
below what the judge can tell; `modes.py` shows them history by history. In a rehearsal with a tenth of the light and
other seeds, one of 77 Gallery pairs was `DIFFERS` (east lamp, `j-west-ceiling`, about 60 arrivals a batch). With twenty
times the light the two agree there. So a `DIFFERS` at a pair whose thin charge is large may be chance. The rule still counts it as a failure.

## Historical v1 results of the repair

**The second holdout met its four numerical checks in both rooms under the v1 readers.** It ran once, from `8d80c6e12`. The first holdout's failure stands below.

| Must hold | Gallery | Hall |
| --- | --- | --- |
| 1. nothing `DIFFERS` | holds, 77 pairs | holds, 88 pairs |
| 2. interval holds zero in 90% | 74 of 77 (96%) | 81 of 88 (92%) |
| 3. returned light within 1% | +0.18% ±0.14% | −0.04% ±0.27% |
| 4. planted errors of 4% and 10% never `agree`, and none planted, none found | holds | holds |

| Verdicts | `agrees` | `open` | `DIFFERS` | dark | interval holds zero |
| --- | ---: | ---: | ---: | ---: | ---: |
| Gallery, frozen sensors, canonical | 41 | 127 | 0 | 7 | 158 of 168 |
| Hall, frozen sensors, canonical | 43 | 117 | 0 | 0 | 154 of 160 |
| Gallery, second holdout | 28 | 49 | 0 | 0 | 74 of 77 |
| Hall, second holdout | 30 | 58 | 0 | 0 | 81 of 88 |

**The canonical tables replace the 135 and 193 of the first scoring, which used the air film and RGB tints. They leave
244 of 328 pairs open**, more than before, since reverse ran shorter and the judge charges more. All but one of the open
pairs lack precision; that one fails only on what is charged. Open is not agreement and supports no adoption. **Owner decision:** all 244 are kept
as unresolved evidence, not as agreement or authority to adopt. Precision is raised only where a later decision needs it. This waives
neither the transport histories without support nor any other requirement of checkpoint 05. A small offset may remain: returned light is 0.2% higher in
reverse in three of the four sets, with zero outside the 95% interval in two. It is far inside the 3% claim, and its cause is not known.

**Superseded controls** (`controls-2`, reduced Holm family). The historical reader reported `no-side-exit` at 2 of 2, `hide-sliver` at 1 of 1,
`direct-twice` at 29 of 29. `no-next-side-exit` changes nothing, as it should. **The two original failures stay
failures**: `no-side-exit` as first defined, and `direct-twice` by its first criterion (every sensor in direct light),
where 30 of 33 were found. The "30 of 31" once given here had put a 2% floor in after the fact.

**What meets polished metal or glass first** (`histories`), as part of all light at a set of sensors. Moonlight by the flat panel
in the Gallery: 3.24% forward and 3.25% reverse (±0.08), and 1.81% and 1.82% (±0.02) in the holdout; before the repair reverse found about
an eighth of it. Sunlight by the Hall's ball: 0.743% and 0.728% (±0.027). The largest significant gap by ball or cylinder is
0.03%, under the Gallery's centre lamp. **Only forward has sun or moon that meets a glass body first and then goes on past it.** That is 0.35% and 2.5% of the
Gallery's sunlight at the two sets and up to 0.14% of the Hall's, but 17% at `centre-ceiling`, 15% at `j-mid-wall`,
13% at `amber-ceiling`. Such pairs cannot `agree`. This is not checked by a second method anywhere.

## Repair

These are the v1 changes. The re-review above supersedes their qualification claims.

- *Moon by the flat panel.* The first holdout's miss was put down to the polished ball or cylinder. **That was wrong: it is the
  flat mirror panel.** Reverse evaluated such light rightly but hardly ever looked for it. It now aims at the reflected sun, moon
  and lit strips, with every aim counted in one density.
- *Panes.* Reverse multiplied pane tints in RGB on its direct joins to sun, moon and lamps. That made it low by 0.48% (Hall sun), 0.39%
  (Gallery sun) and 0.29% (moon in both). This was the unexplained 0.3–0.5%. Forward was right in both faults.
- *Judge.* It let missing, doubled, cut and non-finite evidence through. `evidence.py` refuses it, and `test_judge.py` holds 23 such cases.
  Zero spread on both sides with a gap is now `DIFFERS`. A history with fewer than 32 arrivals in a batch, with one arrival above 1% of the
  sensor's light, or seen by one side only, is charged whole as systematic error.
- *Pool.* It weighted by noise and treated sensors that share paths as separate. It now sums them within a batch. The "−0.03% ±0.03%" once
  given here came from the old form and is withdrawn.

## Results of the first scoring and holdout

Kept as they came out, with the first judge. *Repair* corrects the causes given then.

Units are lumens. `results/` holds the full tables: `<room>-1` the first scored runs, `<room>-2` after the
one extension, then `controls`, `ladder`, `returned`, `tiles`, `hall-sky-tiles`, `east-oracle` and `audit`.

**Forward against reverse.** Gallery 73 agree, 95 open, none differ. Hall 62 agree, 98 open, none differ. The 95%
interval holds zero in 97.0% and 95.6% of the pairs. Open pairs lack precision; 115 of the 193 have a half-width
between 1% and 3%, mostly in the dim light of moon and lamps. **They are not agreement.** The owner accepts the 193 as
unresolved evidence. No estimator may be adopted on them. Precision is raised only where a later decision needs it.

**The first holdout failed in the Gallery and passed in the Hall.** It ran once and stands as it came out.

| Must hold | Gallery | Hall |
| --- | --- | --- |
| 1. nothing `DIFFERS` | **fails**: moon at `h-mirror-side`, −1.36% ±0.61% | holds |
| 2. interval holds zero in 90% | **fails**: 61 of 70 (87%) | holds, just: 72 of 80 |
| 3. returned light within 1% | −0.10% ±0.05% | −0.20% ±0.05% |
| 4. the first reverse program is caught | holds, under every light | not planned |
| 5. `direct-twice` is caught | holds | not planned |
| 6. planted errors of 4% and 10% never `agree` | holds | holds |

30 and 24 pairs agree, 39 and 56 are open. So **the judge is validated, and reverse only with a new limit**: it is low under
sun and moon. The causes are under *Repair*. `holdout-gallery`, `holdout-hall` and `holdout-cause` hold the tables.

**Controls.** As defined before scoring, `hide-sliver` is found, `direct-twice` is found with one exception, and
**`no-side-exit` failed**. Its widened form is post-scoring evidence and does not turn that into a pass.

| Defect | Found |
| --- | --- |
| `no-side-exit` as defined | **not found**: `amber-ceiling` reads 2,066 for 2,044, `open` |
| widened to every side, *after scoring* | at `amber-ceiling` (35.6 for 2,044) and five more sensors that the side exits light |
| `direct-twice` | **fails as defined**: at 30 of the 33 sensors in direct light. West lamp at `sill` (12% direct) reads −9.1% ±8.6%; the other two have under 2% |
| `hide-sliver` | at `dark-sliver` under sun and sky. The strip holds 0.001–0.003% of the room's flux |

**Production's totals by source** agree with the forward reference under production's own conventions, over 8
fresh salts at the shipped count and 4 at four times the roots and gather. The largest gap is 0.43% (Hall moon).
None of the 30 is significant after Holm's correction.

**What was unresolved**
- **West lamp**: the −0.23 W offset is consistent with noise. Reference 52.976 ±0.008 (standard error), production 52.90 (−0.13% ±0.29%)
  at the shipped count and 52.95 (−0.03% ±0.13%) at four times.
- **Hall sky outliers**: the new low cohort shows strong selection and sampling effects. 10,116 tiles lie over 5 of their own errors low in one
  capture, together −65% (−28% in that capture's published field: the tiles were picked for being low). In three other captures the same
  tiles are −1.4% ±0.5%, in eight at more light +1.0%. Eight replicates that all miss understate their error. The 159 tiles of the ledger were not kept by name, so those very tiles were not retraced: **open** for them.
  63 tiles stay high because of this comparison: cells cut by a floor inlay overlap as boxes.
- **Common-mode errors**, which production shares with the C2 oracle:
  - *Contact.* **The owner has decided: the Gallery block touches its plinth. That is the canonical fixture.** The run
    with a thin film of air under the block is a sensitivity control: the plinth top gets 8.4 for 12.4 in the east bay,
    and about 2,087 lm go out by the sides to the ceiling instead. The scored tables `gallery-1`, `gallery-2` and
    `controls` were run with the film and RGB tints; the holdout and all comparisons with production touch. The Hall
    block stands 1 cm clear.
  - *Colour.* Tints multiplied by wavelength instead of in RGB move totals by +0.4% (sun) and −0.4% (sky).

**Returned light on the v1 support** ([paired reanalysis](./results/returned-paired.txt)). Lumens that arrive, on both sides, on one set of surfaces a
room that was frozen on the full reference: 60 in the Gallery, 99 in the Hall, where returned light is over 30%.
Reference variants share eight seeds. The paired standard errors condition on fixed support and a single production capture per row. They exclude production uncertainty and model error. The solver's exitance is read before publication.

| Simplification of production's exchange | Moves the reference, Gallery | Hall |
| --- | ---: | ---: |
| returned light ends at panes | −13.18% ±0.08 | −10.19% ±0.08 |
| light leaves from anywhere on a 0.5 m patch, also one that a pane divides | +6.90% ±0.07 | +0.91% ±0.07 |
| glass bodies are passed straight | −0.86% ±0.05 | −0.39% ±0.11 |
| gloss as the exchange has it | −0.82% ±0.09 | −0.63% ±0.07 |
| the first bounce is flat | +0.16% ±0.07 | +1.45% ±0.13 |
| all five | −6.98% ±0.07 | −8.29% ±0.07 |
| **Production against the full reference** | **−7.50% ±0.03** | **−8.20% ±0.04** |
| Production against the reference with all five | −0.55% ±0.08 | +0.10% ±0.10 |

Each is put in alone, and also left out of the five (`returned-surfaces.txt`). They do not add up, since they act on
each other. The earlier 7.6% and 9.8% chose surfaces by another rule and are replaced. Solver and sampling were varied apart in the
Gallery: another seed −7.81%, the tolerance alone (1e-7 for 1e-3) −7.44%, the rays alone −7.60%, both −7.23%. Neither variation closes the gap. Pane termination is a substantial contributor in the forward ablation. Cancellation, residual surface errors and shared inputs preclude exclusive attribution.

**A total can hide errors of single surfaces.** Against the full reference 48 of 60 and 80 of 99 surfaces are off by over 3% beyond
3 errors. With all five put in, 32 of 60 and 46 of 99 still are, by 3.3% and 2.0% on average. In the Gallery more rays take that
to 7 of 60 and 1.5%, consistent with substantial exchange sampling error; in the Hall that was not run. A reveal that a pane divides reads
+31%. What publication and display add was not measured.
**Not repaired here. Owner: checkpoint 17 of the [roadmap](../../../../docs/plans/t2-light-and-form/g4-roadmap.md), with checkpoint 08 where the exchange is assembled anew.**

**Tiles.** Under each light 3.7–12% of the light lies in whole, resolved tiles that stand over 3% and 5 errors
apart. The gaps lie along edges of light and nearly cancel over a surface. In the tiles checked by hand, the
gathered samples before display smoothing lie nearer the reference than the published field.

**Checks.** Geometry: 1 of 50,960 rays differs in the Gallery (a graze between glass ball and plinth), none of
53,254 in the Hall. Clear glass loses nothing. The forward reference meets the C2 oracle in the east bay:
25 of 26 comparisons do not differ. **The last does** (skylight by solid glass, Holm p 0.0001): 0.00004 lm, under 0.01% of
that place's skylight. The oracle follows three specular bounces, so it says nothing of returned light in the full room.

## Corrections made after scoring began

- The first scored Gallery run had one `DIFFERS`: moon at `dark-sliver`, reverse 59% low. Reverse seldom looked
  at the moon in polished faces. It now also aims there. The extension gives −2.9% ±11.7%, which is `open`.
- `judge.py` passed over sensors where forward has no light. That hid `hide-sliver`, and a fault in reverse: it gave
  gloss to a print that has none. Both are mended. The lamps were run again, longer, with new seeds.
- **`no-side-exit` as defined above was not found**: `amber-ceiling` read 2,066 for 2,044, `open`. Hardly any light
  leaves by such a side, so that defect changes next to nothing. The control now blocks every side, a change made
  after seeing this. The sensor that must fail did not change. `defect=no-next-side-exit` keeps the first form.
- `direct-twice` first ran at a quarter of the scored photons and missed 3 sensors. Both runs are in `controls.txt`.
  The longer one also flags west lamp at `amber-plinth`, which has no direct light. A run with new seeds,
  7.5 times the photons and 4 times the paths gave 0.008652 ±0.000069 forward and 0.008625 ±0.000035 reverse
  (p 0.74), so that was chance.
- The forward Hall block was first set on its plinth in the runs under production's conventions. Those were replaced.

## To check it and run it again

```
./replay.sh <empty folder>      # verify Git evidence and compare pinned tables and review diagnostics
```

`raw/batches.tar.xz` holds every batch and history of the scored runs, the surface sums, and the runs of the first scoring and the probes.
The mounted captures and cells are too large for Git. They are the release `g4-cp05-v1` of a private evidence repository.
[raw/README.md](./raw/README.md) says how to fetch and check them, and which commits made them; `raw/manifest.txt` has the sha256 of every file.

```
B=<folder>
for p in forward reverse; do git show 8d80c6e12:./$p.cpp > $B/$p.cpp; clang++ -O3 -std=c++20 -mcpu=native -Wall $B/$p.cpp -o $B/$p; done
for r in gallery hall; do for k in holdout-2 frozen; do ./score.sh $B $r $k; done; done   # 90 minutes on eight threads
# Use historical readers extracted by replay.sh in $W/v1, and a fresh output directory.
./report.sh "$B/scored" "$B/out" "$W/v1"
```

The returned light: `cells.py`, `mechanisms.sh`, then `surfaces.py table`, from the captures;
`surfaces.sh` makes the table again from the evidence. The first holdout: `holdout.sh`, with the
programs of `f3ebd0589`, and `fd4650f6b` for `reverse-first`. The same seed gives the same batches whatever the number of threads.
`pair.py`, `split.py`, `classes.py` and `returned.py` made the first tables and are kept for those only.

## Current gates and restrictions

| CP05 requirement | Review disposition |
| --- | --- |
| Separate geometry, sheet and solid scattering, forward and reverse, remote and eye cuts | Implemented with shared source and material inputs. Canonical contact and spectral operation are required. The air film and RGB runs are controls only. |
| Side exit, direct duplication, dark sliver | **Failed** in v1 after the full-family correction. Retain all original misses and the first Gallery holdout failure. |
| Precision, tails and support | **Open**. No qualification transfers from v1. Joint sparse bounds, finer path support and truncation accounting remain outstanding. |
| Independent checks | **Open**. The east oracle reaches only three specular bounces and retains a significant sky discrepancy. The historical 159 Hall tiles lack identifiers. The 63 high tiles need disjoint geometry. |
| Common inputs and adoption | **Open**. Neither reference independently checks shared roughness, light inputs or production's shadow overrides. No adoption. |

*This paragraph is about v1.* Reverse lacks solar classes 5 and 6 (glass first, then opaque gloss or matte). The touched plinth is noisy.
Reverse lamp joins enumerate at most two pane reflections. No observed zero, forward-only interval or nominal
margin bounds missing transport. Check the production pane-series cutoff at grazing angles. Both readers inherit
roughness 1 on textured stone and wood from production shading while exchange uses mean roughness.
Cut cells remain outside the tile study. CP08 and CP17 own exchange changes and validation. Independent
reference support, control sensitivity and qualification stay with CP05.
