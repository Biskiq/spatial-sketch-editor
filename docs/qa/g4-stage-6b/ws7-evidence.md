# G4 Stage 6b · WS7 evidence of light in motion

What the integrated tree shows while its light, its objects and its Sky change. All runs are from one 16 GB M2.

## 1 · The takes

World: variant `dynamic` of the exhibition. `DYNAMIC_TAKE` in
[exhibition.ts](../../../apps/editor/tests/e2e/g4-stage-6b/exhibition.ts) fixes its hour, lamps, exposure, white
balance and grade. No take changes the last three. Driver:
[live-takes.mjs](../../../apps/editor/tests/e2e/g4-stage-6b/live-light/live-takes.mjs). Every take is one function of
time, so the film, the frozen pictures and the repeat without a film show the same states.

| Take | What happens |
| --- | --- |
| `lamp` | The centre fixture sweeps, reverses twice as fast, jumps, rests, and goes back to where it was |
| `opaque` | The baffle leaves the neutral panel uncovered, then covers it again |
| `metal` | The brass cylinder moves across its plinth and back |
| `glass` | The glass orb moves along its plinth and back |
| `sun` | The hour runs from 8.2 to 9.6 and jumps back |
| `camera` | The eye moves, the World rests |

A state from before comes back as a new revision that holds the same. The editor's own undo is not driven here.

Each runs on the Stage and on the detached Preview, one surface at a time, as in the product.

The Stage also has `gesture`: a pointer held on the Stage, an object dropped where its ghost was dragged, a click, the
hour dragged on the dial, and that hour accepted. It has no limits of its own; what it shows is told in section 3.

## 2 · Tolerances, fixed on 2026-12-26 before the first run

A **reference** is the settled linear picture of the same state and pose in a page that has just loaded it. It shares
no history with the take.

| Measure | Limit |
| --- | --- |
| Picture time, `camera` | p95 ≤ 33.3 ms |
| Picture time, `lamp`, `opaque`, `metal`, `glass` | p50 ≤ 50 ms, p95 ≤ 100 ms |
| Input to the first picture that has it, objects and lamps | ≤ 150 ms |
| Input to the first picture that has it, `sun` | ≤ 2 s |
| Pictures without thrown light while something moves | 0 |
| Total light of the first picture against its reference | within 3% |
| Share of the old picture left in the first one, over all pixels that change | ≤ 5% |
| Total light of the settled picture against its reference | within 1% |
| Share of the old picture left once settled | ≤ 1% |
| Colour of the neutral panel, red over green, first picture against its reference | within 3% |
| At rest after the end, largest change of any 16 × 16 block between two pictures | ≤ 4 of 255 levels, apart from the one step to the settled light |

The share of the old picture is `⟨P − R, O − R⟩ / ⟨O − R, O − R⟩` with the picture `P`, its reference `R` and the
reference `O` of the state before, each value limited to four times the median of `R`. It is 0 when nothing of the old
state is left and 1 when nothing has changed yet.

A miss is recorded as a miss. The limits do not move.

### Changes to the driver after the first run

No limit changed. These changed how a picture is taken:

- The camera is placed only when its pose changes. It was placed in every frame, so nothing ever came to rest.
- The first picture after a Sky edit is the first one that shows the new Sky. It was the next picture, which still
  showed the Sky before.
- Whether a picture is another one is judged on the drawn view. The traced one goes away at every edit, which is no
  new light.
- A canvas that has nothing new reads as blank. That no longer counts as another picture.
- A settled picture and its reference are taken once the traced view is refined to its end, not in the middle of it.
- Each first picture is also set against a reference that is drawn, not traced (`firstToDrawn`). Pictures in motion are
  drawn, and the drawn and the traced view of one settled state differ by more than the limits. The limits still apply
  to the traced reference.
- An independent review found ways in which the driver could have hidden a fault. Since then it reports light without the
  cut at four times the median (`uncut`), pictures taken in the middle of a motion with all its history (`moving`),
  blank canvases, the first picture of a film apart from the others, and whether each traced picture was refined to its
  end. It also names every limit that is missed. The first picture of a new Sky must differ from the one before, not
  only be lit by another Sky.
