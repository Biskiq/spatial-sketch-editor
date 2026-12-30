# Findings from production, for the synthesis with briefs A and B

One furnished gallery on a 16 GB M2, seconds from the request, on `feat/g4-gpu-completion`. Finished pictures are equal to the merged build but for rounding: mean ratio 1.0000, root mean square 0.16 of 255.

## Where we stand

| Seconds until finished | Merged | Now | The gain needs |
| --- | ---: | ---: | --- |
| Cold | 32.6–35.2 | **22.2–22.7** | nothing kept |
| Cold, first light | 10.5–11.4 | **6.7–7.0** | nothing kept |
| Cold, 4 galleries | 77 | 59 | nothing kept |
| Cold, Hall | 59 | 43 | nothing kept |
| Move | 25.4 | 17.2–17.7 | nothing new; paths were kept before too |
| Undo | 16.5 | 4.8–5.0 | **kept light of that World** |
| Hour | 26.5 | 19.3 | nothing new |
| Sky, lamp, camera | 5.8–6.5, 4.4–5.1, 0.7 | 5.2, 3.9, 0.7 | nothing new |

## What a cold World still waits for

| | Seconds | |
| --- | ---: | --- |
| World and sky | 2.6 | outside both briefs |
| First diffuse solve | 1.4 | outside |
| First look | 2.6 | |
| Display of it | 2.8 | outside |
| Receivers · paths · reconstruction · patches | 1.3 · 4.4 · 5.1 · 0.8 | what the briefs are about |
| Last display | 1.2 | outside |

## What this says about the briefs

1. **B alone cannot make it fast.** With free paths a cold World would take 17.8 s. Its worth is accuracy at the peaks, and fewer paths for A to add up.
2. **A decides the time.** Receivers and reconstruction are 6.4 of the 11.6 s of the settled solve, before counting how paths are added up. Meanwhile the GPU has nothing to do and the helpers half as much as they could: one JavaScript thread walks objects.
3. **Dropping pilots is right for simplicity, not for speed.** They overlap with the first look: about 0.4 s cold, at most 1.4 s of a move.
4. **Dropping the smoothing is worth 2 to 3 s.** That supports A's cells that merge up to 1 m.
5. **The remaining 14 to 15 s of a move,** which A's answer asks about: receivers 3.7 (three builds), paths 3.1, displays 3 to 4, diffuse solves 1.5, first look without receivers 1.8. Pages must be built for each object, or a third of it stays.
6. **The first look is thrown away.** Its paths are 3 % of the solve's, so using them again saves nothing. What costs is that everything around them is built twice. Under A, a first look could be the beginning of the solve and not another solve.
7. **Path counts should follow the strength of a source.** Four of seven sources bring 0.04 % of the light and take 57 % of the paths. Leaving them out saved 5.0 s. Counts from the scene alone, in powers of two, keep the mean right
   and fit A's rule that counts must not depend on what pilots saw.

## The way below 20 s, and below 10

Estimates, except where measured. They need no kept state.

| Step | Cold after it |
| --- | ---: |
| Now | 22.2 |
| Fewer paths for faint sources (5.0 measured for none at all, on an earlier build) | 17–18 |
| No smoothing, packed pages instead of cell objects | 13–14 |
| Paths added up on the GPU, first look as the start of the solve | 10–11 |
| Displays off the scene thread, sky and diffuse solve side by side with it | 8–9 |

World and sky, first diffuse solve and last display take 5.2 s today. For less than 10 s, those have to shrink as well as the caustics.

## What construction knowledge gave

- **Used:** faces with the whole World behind them get no fine cells. 35 % of all cells went. Geometry alone proves it.
- **Worth doing:** receivers kept for each object. A moved bench changes its own and those it touches.
- **Not worth it:** the same rule for diffuse patches (0.2 to 0.4 s), or Rooms as solving units. Areas stay a way to organise work.

## Decisions for the synthesis

1. May a source get fewer paths by its known strength, with its error reported?
2. Is the smoothing given up once cells can merge?
3. May the diffuse solve of an earlier World be kept? It saves 1.3 s of an undo and needs a place in the memory ledger.
