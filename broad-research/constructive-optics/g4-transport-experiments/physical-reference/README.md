# Independent physical references (Checkpoint 05)

Two FP64 references for the mounted Gallery and Hall that share no code with production or with each
other. `forward.cpp` follows photons from the lights through hand-written solid boxes. `reverse.cpp`
follows paths from frozen sensors back to the lights through hand-written one-sided faces, with its own
sheet, glass, gloss, spectrum and light joining. They share only `inputs/<room>.txt`: the numbers of
lights, sky and materials that `capture.mjs` read out of the mounted Worlds.

## Rules, set before the scored runs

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

## Second holdout and canonical scoring, set before they ran

An independent replay of `55d748fc9` found faults in reverse and in the judge. Both were mended (see *Repair* below), so both
are tested again, on ten new places a room (`sensors/<room>-holdout-2.txt`), and the frozen sensors are scored for the
first time with the canonical contact and wavelength tints. `score.sh` holds every seed and count. One run, no extension.
`places.py` finds every place bare, and every eye's view free, in the rooms of both programs. The tolerance, the
verdicts, Holm's correction and the holdout's pass rules are those above. What the judge adds can only take an `agrees`
away: it refuses evidence that is not whole, charges histories that a side met too seldom, and charges the upper 95%
bound of the glass-first share. Holm now runs over all lights of a room together, as the rule always said.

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

## Results of the repair

**The second holdout passed in both rooms.** It ran once, from `8d80c6e12`. The first holdout's failure stands below.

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

**Controls** (`controls-2`). Every defect is found wherever it had to be: `no-side-exit` at 2 of 2, `hide-sliver` at 1 of 1,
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
- **West lamp**: the −0.23 W offset was noise. Reference 52.976 ±0.008 (standard error), production 52.90 (−0.13% ±0.29%)
  at the shipped count and 52.95 (−0.03% ±0.13%) at four times.
- **Hall sky outliers**: a tail of rare light, not a loss. 10,116 tiles lie over 5 of their own errors low in one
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

**Returned light is low in production, and why** (made anew in the repair). Lumens that arrive, on both sides, on one set of surfaces a
room that was frozen on the full reference: 60 in the Gallery, 99 in the Hall, where returned light is over 30%.
Errors are standard errors over 8 runs with separate seeds. The solver's exitance is read before publication.

| Simplification of production's exchange | Moves the reference, Gallery | Hall |
| --- | ---: | ---: |
| returned light ends at panes | −13.18% ±0.09 | −10.19% ±0.09 |
| light leaves from anywhere on a 0.5 m patch, also one that a pane divides | +6.90% ±0.08 | +0.91% ±0.07 |
| glass bodies are passed straight | −0.86% ±0.07 | −0.39% ±0.10 |
| gloss as the exchange has it | −0.82% ±0.11 | −0.63% ±0.08 |
| the first bounce is flat | +0.16% ±0.08 | +1.45% ±0.13 |
| all five | −6.98% ±0.08 | −8.29% ±0.10 |
| **Production against the full reference** | **−7.50% ±0.03** | **−8.20% ±0.04** |
| Production against the reference with all five | −0.55% ±0.08 | +0.10% ±0.10 |

Each is put in alone, and also left out of the five (`returned-surfaces.txt`). They do not add up, since they act on
each other. The earlier 7.6% and 9.8% chose surfaces by another rule and are replaced. Solver and sampling were varied apart in the
Gallery: another seed −7.81%, the tolerance alone (1e-7 for 1e-3) −7.44%, the rays alone −7.60%, both −7.23%. So neither explains the gap.

**A total can hide errors of single surfaces.** Against the full reference 48 of 60 and 80 of 99 surfaces are off by over 3% beyond
3 errors. With all five put in, 32 of 60 and 46 of 99 still are, by 3.3% and 2.0% on average. In the Gallery more rays take that
to 7 of 60 and 1.5%, so most of it is the exchange's own sampling; in the Hall that was not run. A reveal that a pane divides reads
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
./replay.sh <empty folder>      # seconds: unpacks raw/, checks every hash, judges again, compares with results/
```

`raw/batches.tar.xz` holds every batch and history of the scored runs, the surface sums, and the runs of the first scoring and the probes.
The mounted captures and cells are too large for Git. They are the release `g4-cp05-v1` of a private evidence repository.
[raw/README.md](./raw/README.md) says how to fetch and check them, and which commits made them; `raw/manifest.txt` has the sha256 of every file.

```
B=<folder>
for p in forward reverse; do git show 8d80c6e12:./$p.cpp > $B/$p.cpp; clang++ -O3 -std=c++20 -mcpu=native -Wall $B/$p.cpp -o $B/$p; done
for r in gallery hall; do for k in holdout-2 frozen; do ./score.sh $B $r $k; done; done   # 90 minutes on eight threads
./report.sh $B/scored results
```

The returned light: `cells.py`, `mechanisms.sh`, then `surfaces.py table`, from the captures;
`surfaces.sh` makes the table again from the evidence. The first holdout: `holdout.sh`, with the
programs of `f3ebd0589`, and `fd4650f6b` for `reverse-first`. The same seed gives the same batches whatever the number of threads.
`pair.py`, `split.py`, `classes.py` and `returned.py` made the first tables and are kept for those only.

## Limits

- 244 of 328 canonical pairs are open. A later estimator can only be judged at sensors that `agree`, or after longer runs.
- Sun or moon that meets a glass body first and then goes on: forward alone (see above). The C2 oracle reaches it in the east bay only, up to three specular bounces.
- A plinth that touches its block: reverse is too noisy under the sun, so forward and the C2 oracle stand alone.
- Polished light followed by several bounces is still seldom found by reverse. The judge charges it instead.
- Light that three or more panes throw back before anything opaque: none in 9.6e7 photons or more. The judge charges 0.02%.
  Production's own cut-off of such series was not compared at glancing angles.
- An eye must see the whole of its sensor (`places.py`): forward does not test the view.
- `inputs/` has roughness 1 for textured stone and wood, because `surfaceShading` in production's `transport/shading.ts`
  does not read roughness maps, while its diffuse exchange uses their mean. Both references inherit the first. The effect
  on the light was not measured. Owner: checkpoint 17.
- Both references read the same lights and materials from the mounted World. A wrong input there would go unseen.
- Production's direct light from lamps without shadows is not like for like with the references.
- Cut cells are left out of `tiles.py`.

## Against the unchanged gates of checkpoint 05

| Gate | State |
| --- | --- |
| Separate geometry, sheet and solid, forward and reverse | met; both read the same measured inputs |
| Remote returns and eye masks | met on the frozen sensors |
| Defects found: side exit, direct twice, dark sliver | met in forms declared before this run; the first forms failed and stay recorded |
| 8 randomizations, 95% half-width at most a third of the tolerance, systematic error charged | **met at 84 of 328 canonical pairs and 58 of 165 of the holdout; open at the rest** |
| Tail treatment for thin histories | met by the charge |
| Support proof or bound for what is not seen | **in part**: panes and polished metal are bounded; glass-first light has forward's own interval only |
| West lamp, Hall sky outliers, common-mode errors | west lamp met; outliers explained, the ledger's 159 tiles open; shared inputs untested |
| No adoption while unresolved | kept: nothing is adopted |
