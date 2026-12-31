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

## Results

Units are lumens. `results/` holds the full tables: `<room>-1` the first scored runs, `<room>-2` after the
one extension, then `controls`, `ladder`, `returned`, `tiles`, `hall-sky-tiles`, `east-oracle` and `audit`.

**Forward against reverse.** Gallery 73 agree, 95 open, none differ. Hall 62 agree, 98 open, none differ. The 95%
interval holds zero in 97.0% and 95.6% of the pairs. Open pairs lack precision; 115 of the 193 have a half-width
between 1% and 3%, mostly in the dim light of moon and lamps. **They are not agreement.** The owner accepts the 193 as
unresolved evidence. No estimator may be adopted on them. Precision is raised only where a later decision needs it.

**The holdout failed in the Gallery and passed in the Hall.** It ran once and stands as it came out.

| Must hold | Gallery | Hall |
| --- | --- | --- |
| 1. nothing `DIFFERS` | **fails**: moon at `h-mirror-side`, −1.36% ±0.61% | holds |
| 2. interval holds zero in 90% | **fails**: 61 of 70 (87%) | holds, just: 72 of 80 |
| 3. returned light within 1% | −0.10% ±0.05% | −0.20% ±0.05% |
| 4. the first reverse program is caught | holds, under every light | not planned |
| 5. `direct-twice` is caught | holds | not planned |
| 6. planted errors of 4% and 10% never `agree` | holds | holds |

30 and 24 pairs agree, 39 and 56 are open. So **the judge is validated, and reverse only with a new limit**: it is low under
sun and moon. New seeds with more light repeat that for the moon (−0.4% to −2.0% over five places). Most of it is light that
meets the polished metal ball or cylinder before anything matte. The spot that throws the sun at a given place is so small
that reverse seldom finds it. Forward without that light loses 0.6–0.9% at the brighter moon places of the Gallery, and
1.7% of the returned light at `h-ball-floor` in the Hall, where reverse is 2.2% low. About 0.3% under the Gallery's sun
and 0.5% under the Hall's moon have other causes, not found. Reverse was not mended, and no rule changed.
`holdout-gallery`, `holdout-hall` and `holdout-cause` hold the tables.

**Controls.** As defined before scoring, `hide-sliver` is found, `direct-twice` is found with one exception, and
**`no-side-exit` failed**. Its widened form is post-scoring evidence and does not turn that into a pass.

| Defect | Found |
| --- | --- |
| `no-side-exit` as defined | **not found**: `amber-ceiling` reads 2,066 for 2,044, `open` |
| widened to every side, *after scoring* | at `amber-ceiling` (35.6 for 2,044) and five more sensors that the side exits light |
| `direct-twice` | at 30 of the 31 sensors with over 2% direct light. West lamp at `sill` (12% direct) stays open: −9.1% ±8.6% |
| `hide-sliver` | at `dark-sliver` under sun and sky. The strip holds 0.001–0.003% of the room's flux |

**Production's totals by source** agree with the forward reference under production's own conventions, over 8
fresh salts at the shipped count and 4 at four times the roots and gather. The largest gap is 0.43% (Hall moon).
None of the 30 is significant after Holm's correction.

**What was unresolved**
- **West lamp**: the −0.23 W offset was noise. Reference 52.976 ±0.008 (standard error), production 52.90 (−0.13% ±0.29%)
  at the shipped count and 52.95 (−0.03% ±0.13%) at four times.
- **Hall sky outliers**: a tail of rare light, not a loss. 10,116 tiles lie over 5 of their own errors low in one
  capture, together −65%. In three other captures the same tiles are −1.4% ±0.5%. Eight replicates that all miss
  understate their error. The 159 tiles of the ledger were not kept by name, so those very tiles were not retraced.
  63 tiles stay high because of this comparison: cells cut by a floor inlay overlap as boxes.
- **Common-mode errors**, which production shares with the C2 oracle:
  - *Contact.* **The owner has decided: the Gallery block touches its plinth. That is the canonical fixture.** The run
    with a thin film of air under the block is a sensitivity control: the plinth top gets 8.4 for 12.4 in the east bay,
    and about 2,087 lm go out by the sides to the ceiling instead. The scored tables `gallery-1`, `gallery-2` and
    `controls` were run with the film and RGB tints; the holdout and all comparisons with production touch. The Hall
    block stands 1 cm clear.
  - *Colour.* Tints multiplied by wavelength instead of in RGB move totals by +0.4% (sun) and −0.4% (sky).

**Returned light is low in production, and why.** On surfaces where returned light is at least 30% of the total,
the total is 4.8% low in the Gallery and 5.4% low in the Hall. Counted as returned light alone it is 7.6% and 9.8% low.
Light that arrives without a matte bounce agrees within 0.5%. The cause is **how production's diffuse exchange models
the rooms**, not the references, not sampling and not publication:

- *Not the references.* Forward and reverse agree on returned light alone to −0.03% ±0.03% in the Gallery and
  −0.01% ±0.03% in the Hall (`pool.py`, standard error).
- *Not publication or display.* The deficit is read from the exchange's solution, before either. What they
  may add to returned light was not measured.
- *Not its rays or its solver.* Another seed gives −7.8%, at least 8 times the rays −7.5%. Solving to 1e-7 for 1e-3
  gives back 0.4 points.
- *Not its operator.* Production's own exitance, carried one flight through the reference's room, lands within 0.7% as shipped
  (−0.4% Gallery, −0.7% Hall) and 0.1% with the Gallery solved to 1e-7.
- *Its idealisations.* Put into the reference one after another (`d1=`), they close the gap:

| Reference, with | Production, Gallery | Production, Hall |
| --- | ---: | ---: |
| nothing changed | −7.6% | −9.8% |
| panes that end returned light | +6.0% | −0.5% |
| and light leaving evenly from each 0.5 m patch, also over a reveal that the pane divides | −2.9% | −0.1% |
| and glass bodies passed straight | −2.1% | +0.4% |
| and gloss as the exchange has it | −0.8% | −0.2% |
| and the solver at 1e-7 | −0.3% | not run |

The largest is the first: returned light that meets a pane is dropped, where the pane should pass most of it.
Averaging over patches that straddle a pane hides over half of that in the Gallery, so mending the pane alone could
overshoot. The order of the rows matters to their sizes. Single surfaces still scatter by several percent.
`results/returned-causes.txt` holds the tables. **Not repaired here. Owner: checkpoint 17 of the
[roadmap](../../../../docs/plans/t2-light-and-form/g4-roadmap.md), with checkpoint 08 where the exchange is assembled anew.**

**Tiles.** Under each light 3.7–12% of the light lies in whole, resolved tiles that stand over 3% and 5 errors
apart. The gaps lie along edges of light and nearly cancel over a surface. In the tiles checked by hand, the
gathered samples before display smoothing lie nearer the reference than the published field.

**Checks.** Geometry: 1 of 50,960 rays differs in the Gallery (a graze between glass ball and plinth), none of
53,254 in the Hall. Clear glass loses nothing. The forward reference meets the C2 oracle in the east bay:
25 of 26 comparisons do not differ, and the last is 0.00004 lm that the oracle hardly samples.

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

## To run it again

```
B=<folder>; mkdir $B/r
clang++ -O3 -std=c++20 -mcpu=native -Wall forward.cpp -o $B/forward
clang++ -O3 -std=c++20 -mcpu=native -Wall reverse.cpp -o $B/reverse
git show fd4650f6b:./reverse.cpp > $B/first.cpp && clang++ -O3 -std=c++20 -mcpu=native $B/first.cpp -o $B/reverse-first
./holdout.sh $B gallery; ./holdout.sh $B hall
python3 judge.py $B/r/gallery-HF $B/r/gallery-HR sun moon sky sky-ground gallery-light-{centre,east,west}
```

The same seed gives the same batches whatever the number of threads. The batches and the mounted captures are not
committed, only the tables made from them. Each room of the holdout takes 15–20 minutes on eight threads.

## Limits

- 193 of 328 pairs are open. A later estimator can only be judged at sensors that `agree`, or after longer runs.
- Reverse cannot find sun or moon that meets glass first. Forward alone, with the C2 oracle in the east bay, stands there.
- Reverse is too noisy for a plinth that touches its block, so the canonical contact has forward and the C2 oracle there.
- Reverse runs low, by up to about 2% where seen, on sun or moon that meets curved polished metal first. A `DIFFERS` or
  a gap of that size under a sun or moon is not evidence against forward. Lamps and sky showed no such gap.
- An eye must see the whole of its sensor (`eyes.py`): forward does not test the view.
- `inputs/` has roughness 1 for textured stone and wood, because `surfaceShading` in production's `transport/shading.ts`
  does not read roughness maps, while its diffuse exchange uses their mean. Both references inherit the first. The effect
  on the light was not measured. Owner: checkpoint 17.
- Both references read the same lights and materials from the mounted World. A wrong input there would go unseen.
- Production's direct light from lamps without shadows is not like for like with the references.
- Cut cells are left out of `tiles.py`.
