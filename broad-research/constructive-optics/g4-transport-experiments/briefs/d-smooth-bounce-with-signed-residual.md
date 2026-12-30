# Brief D: light that bounces off ordinary walls, without random noise

You need no other document. Derive, falsify and measure; a survey is not useful. Say of every claim whether it is proven, measured by you, or a guess.

## The problem

A renderer for furnished rooms computes light that reaches every wall, floor and object, on a laptop GPU, and keeps it while the user edits the room. It must state a trustworthy error for each of about 100,000 to 300,000 *goals*. A goal is the light on a region (a cell of some centimetres, a tile of 25 cm, a patch, a whole surface) in three colour channels. The permitted standard error is 0.75 to 3 % of the light, never less than 1 % of the light of that surface.

Light starts at a sun (a cone of half a degree), a sky and a ground (smooth over the hemisphere), and lamps. It enters through openings and through flat rough glass sheets. Paths are traced from the sources as photons: 262,144 for each source, in eight independent replicates of 32,768. The error of a goal is the spread of its eight means.

Surfaces reflect in two parts:

- **Matte part.** Handled already by a deterministic linear solve between patches. It is not your subject.
- **Specular part.** The GGX microfacet lobe f with Smith height-correlated masking, Schlick Fresnel, F0 ≈ 0.04 and roughness r (alpha = r²). For r ≥ 0.3 photons sample it and go on; where they land, they light a goal. Most such surfaces have r = 0.85 to 0.9: painted walls, plaster.

## What we measured

| | Gallery (7 sources) | Hall (8 sources) |
| --- | ---: | ---: |
| Goals that miss their error, as one solve reports | 6,200 of 138,000 | 12,600 of 275,000 |
| The same, judged by the noise of several solves together | 8,300 | 17,400 |
| Median error over light, of missed goals | 0.12 | 0.20 to 0.28 |
| Extra photons that the median missed goal needs | 9 to 30 times | 9 to 30 times |
| Share of photon noise of missed goals after at least one GGX bounce, sun / sky | 0.47 / 0.47 | 0.48 / 0.41 |
| The same for noise of the whole field, sun / sky | 0.92 / 0.57 | 0.78 / 0.90 |

1. Curved glass and mirrors are not the cause. One GGX bounce is: with two or more, the share is 0.01 to 0.05.
2. A solve cannot be trusted on its own noise where few photons land: eight replicates that saw almost no light agree with each other. That is the gap between the first two rows.
3. The light is smooth and weak, and photons estimate it as badly as anything else: error falls as one over the root of the hits on a goal.
4. **Few products describe the lobe when r is high.** Let photons carry only the signed rest f − Σ a_k(in) b_k(out), drawn from f. Their variance, over that of plain photons, for one bounce in the open:

| r | 1 | 3 | 6 | 10 | 16 | 25 products |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.60 | 3.6 | 3.4 | 2.1 | 1.5 | 0.96 | 0.68 |
| 0.70 | 1.4 | 1.2 | 0.63 | 0.40 | 0.18 | 0.10 |
| 0.85 | 0.44 | 0.32 | 0.15 | 0.040 | 0.016 | 0.010 |
| 0.90 | 0.31 | 0.22 | 0.11 | 0.018 | 0.007 | 0.003 |

   The products were fitted by singular values of √cos f √cos, not for this variance, so a better fit exists. This is a bound: visibility, texture and cells of finite size only add noise.
5. **Joining photon landings to receivers did not reach it.** In a 6 × 3 × 5 m room with one box, r = 0.85, we let every receiver use landings of all photons, with one shadow ray per join. Segments of length s were divided between join and photon by s⁴/(s⁴ + 0.35⁴ m⁴), which is unbiased. Variance times rays improved 1.5 to 5 times when a receiver picked 1 of 16 or 64 landings, and 10 to 13 times when it used all of them with visibility for free. Two things limit it: segments shorter than about 35 cm, and the noise of the landings themselves.

## What must hold

- **Unbiased, or with a bound that is proven and counted in the error.** A fitted part is welcome only if photons or rays carry the signed rest.
- **The error is measured from eight replicates.** Anything shared between them must be deterministic, or its error stated apart.
- **Edits are local.** Moving one object must not rebuild the room. Retained quantities need a rule that says which of them an edit invalidates, visibility included.
- **Strengths are free.** Light is linear in the strength of a source, so a dimmed lamp must need no new rays.
- **Bounded memory.** At most 100 MB for a room of 100,000 cells, and passes of at most about 50 ms on a GPU with 32-bit floats. A photon costs 0.6 to 0.9 µs there in all, bounces included. A sample gathered through glass costs 0.04 to 0.3 µs, by how many sheets it must try. One shadow ray costs about 0.03 µs, which is an estimate; the other two are measured.

## What to find

Turn point 4 into an estimator for a room, at least 25 times and if possible 100 times less variance at equal time for r ≥ 0.85, without loss for lower r.

1. **The operator.** Light on a goal after one bounce is ∫∫ L_in(y, ω) f_y(ω, y→x) V(x, y) G(x, y). With products it is Σ_k ∫ m_k(y) b_k(y→x) V G dy, where m_k(y) are a few moments of the light that arrives at y. Where should m_k come from: photons, or rays gathered at y, which are far less noisy for sun and sky? What does the error of m_k do to goals that share it?
2. **The near field.** At an edge between two walls G is singular though the light is finite. Find a splitting, an exact integral over the cell or a change of variables that leaves neither a singularity nor most of the variance to photons.
3. **Visibility.** It is not smooth. Compare an exact visible polygon, a kept shadow ray per pair with a signed correction, and photons for only the part where a coarse visibility is wrong. Which of them survives a moved object most cheaply?
4. **The choice of products.** Minimise ∫(f − f̃)²/p for the density p that the rest is drawn from, and choose p as well. Can few products serve all r between 0.7 and 1, as interpolated tables?
5. **Allocation.** Given the errors above, how should time be divided between moments, visibility and the signed rest?

## What to return

- The estimator, with a proof that it is unbiased, and its variance in terms of quantities that can be measured.
- A program without dependencies beyond numpy: the closed room above, plain photons against your estimator, at equal rays and at equal time, for goals of 12.5 cm, 1 m and whole walls, with r of 0.4, 0.7, 0.85 and 0.9. Include one moved box, with the count of what is recomputed.
- A control that has to fail, such as the fitted part without the signed rest, and that does.
- The case where your method loses, and the measurement by which one would have known before.
- If 25 times cannot be reached, the term that prevents it.
