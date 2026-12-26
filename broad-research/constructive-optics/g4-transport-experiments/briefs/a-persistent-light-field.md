# Brief A · A light field that survives edits

**For:** a specialist in adaptive numerical methods or Monte Carlo statistics. Nothing else needs to be read first.

**The question.** Can we keep one adaptive estimate of light on all surfaces and update only what an edit changes, so that the
result is *exactly* what a fresh solve gives, with error estimates that stay valid?

## What the engine does

A browser editor computes how light travels through glass and off metal onto matte surfaces. The scene changes by edits: an object
moves, a lamp dims, someone presses undo. All numbers are for one furnished gallery on a 16 GB Apple M2.

- **Unknown.** For each of 7 light sources, irradiance on 62,982 receiver cells (12.5 cm squares, clipped to the surface, split by up to 12 levels).
- **Estimator.** 8 independent replicates of 16,384 light paths for each source. Cell value = sum of path scores / (paths × area). The
  spread of the 8 replicate means gives the standard error. Most sources add light gathered from the cell itself: 8 batches of 2 samples.
- **Adaptivity.** Separate pilot paths choose which cells split and how many paths each source gets. Pilots never enter the estimate, so
  the choice does not bias it. A cell splits if the expected loss of squared error is positive:

  `removed = Σ_j m_aj·m_bj/(a_j·A) − m_a·m_b/A`, `added = [Σ_j s_j²/(a_j·A) − s²/A] / N`, split if `removed − one standard error − added > 0`

  Here m_a and m_b are means of two independent halves of the pilot, a_j the child's share of area A, and s² the variance per path.
- **Smoothing.** Four implicit steps `(M + L/4)·x' = M·x` on the graph of cells, radius `h·(1 + N/1000)^(−1/6)`, solved by conjugate gradients in
  64-bit floats to 1e-12. It conserves energy and keeps values nonnegative.
- **Checks.** 65,736 regions, each with a list of its cells and its own target for the standard error.

## Why this must change

| Fact | Measured |
| --- | --- |
| An object moves half a metre: paths that stay bit for bit the same | 96 % |
| Time until the light is finished again | 25–31 s |
| Undo, where all light was already known | 16–19 s |
| Noise that is left after smoothing | about 82 % |
| The regions' cell lists in four galleries, as text | 98 MB |

Mesh, smoothing operator, region lists and hand-over to the bounce solver are rebuilt for the whole World, because all of them belong
to one immutable plan. We tried to keep the plan across edits. **It changed the finished light:** once an object that shaded a glass was gone, the old
cells flattened the new caustic. So each edit now runs pilots and plans again.

## What we would like to build

Fixed square pages of cells on each surface, in typed arrays, held for each source only where it sends light. Refinement by whole blocks, as in
block-structured mesh refinement. Sums in integers, so that a changed path is subtracted and its successor added exactly. Pages that an edit touches
are marked, and every later stage runs on those and a border around them.

## Questions, in order

1. **Refinement without history.** Give a rule under which the refinement after any sequence of edits equals that of a fresh solve. It may
   depend on the scene, fixed random numbers and the current sums, but not on the way there. How far can a local change spread through it?
2. **One set of paths for choosing and for estimating.** Can the pilots go without making the mean or its error wrong? Candidates: let each replicate be
   refined by the others (cross-fitting); a correction for the selection; or bounds that hold at any stopping time. State the bias for 8 replicates, not
   only in the limit. If separate pilots remain best, say so, and say whether they can be kept and repaired like other paths.
3. **Errors for many regions at once.** Replace the 65,736 lists by a pyramid of sums and variances over blocks. Which regions does it answer
   exactly, which with a bound? How trustworthy is a standard error from 8 replicates when single paths carry over 1 % of the light, and how should
   thousands of simultaneous checks be read?
4. **Is this smoothing worth having?** It removes a fifth of the noise and costs 2.4 s of scene-thread time in a move. Compare no smoothing, an explicit
   conservative stencil, and a multilevel shrinkage guided by the replicates. It must conserve energy, stay nonnegative, respect edges between
   surfaces, and have a bounded reach, so that a local change stays local.
5. **32-bit arithmetic.** GPUs in browsers have no 64-bit floats. Give error bounds, or a scheme of integers and refinement, for sums, variances and the filter.

## Limits

- Repaired must equal fresh **bit for bit** for sums. For filtered values a proven bound may do.
- Cells and paths may change. The physics, independent sources and a slow reference to compare with stay.
- 8 replicates and the split rule may be replaced. Say what the evidence for a replacement must show.
- The target is a finished move in 5–8 s, an undo in under 2 s, and cost that follows the size of the edit and not of the World.

## Please deliver

1. A recommendation with derivations, and what you rejected.
2. A small reference program in Python or TypeScript, on a synthetic field: a smooth background, one sharp caustic, and rare paths with a heavy tail. Show fresh
   against repaired after 20 random edits with undo, the true coverage of the error estimates over at least 200 seeds, and error for equal work against the rule above.
3. The most likely way in which this fails, and the smallest experiment in our engine that would show it.

A clear "this cannot be done, because" for question 1 or 2 is worth as much as a scheme.
