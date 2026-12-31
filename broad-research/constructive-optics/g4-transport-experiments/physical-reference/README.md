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

## Results

Units are lumens. `results/` holds the full tables: `<room>-1` the first scored runs, `<room>-2` after the
one extension, then `controls`, `ladder`, `returned`, `tiles`, `hall-sky-tiles`, `east-oracle` and `audit`.

**Forward against reverse.** Gallery 73 agree, 95 open, none differ. Hall 62 agree, 98 open, none differ. The 95%
interval holds zero in 97.0% and 95.6% of the pairs. Open pairs lack precision; 115 of the 193 have a half-width
between 1% and 3%, mostly in the dim light of moon and lamps. **They are not agreement.**

**Controls.** All three are found, `no-side-exit` only after a change (see below) and `direct-twice` with an exception.

| Defect | Found |
| --- | --- |
| `no-side-exit`, every side | at `amber-ceiling` (35.6 for 2,044) and five more sensors that the side exits light |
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
  - *Contact.* Both let the Gallery block touch its plinth. With a thin film of air under it, the plinth top
    gets 8.4 for 12.4 in the east bay, and about 2,087 lm go out by the sides to the ceiling instead. The fixture
    does say that they touch, so this is a choice to make, not a proven fault. The Hall block stands 1 cm clear.
  - *Colour.* Tints multiplied by wavelength instead of in RGB move totals by +0.4% (sun) and −0.4% (sky).

**New finding: returned light is low.** Light that arrives through glass agrees with the reference (large surfaces
within 1%). On surfaces where returned light is at least 30% of the total, production's exchange is 4.8% low in
the Gallery and 5.4% low in the Hall, and single surfaces run from −18% to +36%. That is beyond the 0.75% goal for
patches. One capture of each room; the cause was not looked for.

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

## Limits

- 193 of 328 pairs are open. A later estimator can only be judged at sensors that `agree`, or after longer runs.
- Reverse cannot find sun or moon that meets glass first. Forward alone, with the C2 oracle in the east bay, stands there.
- Reverse is too noisy for a plinth that touches its block.
- Both references read the same lights and materials from the mounted World. A wrong input there would go unseen.
- Production's direct light from lamps without shadows is not like for like with the references.
- Cut cells are left out of `tiles.py`.
