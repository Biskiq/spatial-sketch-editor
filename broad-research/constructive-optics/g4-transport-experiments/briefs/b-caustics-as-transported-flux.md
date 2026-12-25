# Brief B · Caustics as transported flux, not counted points

**For:** a specialist in light transport or computational optics. Nothing else needs to be read first.

**The question.** Our bright caustic peaks would need about 250 times as many random paths to reach their accuracy goal. Which formulation closes
that gap for finite light sources, glass solids and metal, without bias that we cannot bound?

## What the engine does

A browser editor computes light that passes glass or metal before it lands on matte surfaces, in physical units. Numbers are for one furnished gallery on a 16 GB Apple M2.

- **Sources:** sun and moon as discs, sky as a measured field, lamps as rectangles, points and spots.
- **Casters:** flat panes (smooth and frosted), a glass block, exact glass and mirror spheres, a flat mirror, a brass form with a rough surface. Glass has Fresnel reflection,
  absorption and dispersion. Paths carry 8 wavelengths.
- **Estimator.** Paths start at the source. A quarter of the starting density is spread over the whole World, the rest aims at the bounding boxes of casters. A path weighs
  `1 / (n0·p + Σ_b n_b·g_b)`, where p and g_b are the densities and n the fixed counts. Where a path meets a matte surface, its whole power goes into one receiver
  cell: 12.5 cm, finer where light is concentrated, down to 1 mm.
- **Light found from the receiver instead:** sun and sky through panes, the same after one broad reflection (combined with traced paths by the balance heuristic), and light
  scattered by frosted panes. Every kind of path has either one estimator or weights that sum to one.
- **Budget:** 131,072 paths for each source, in 8 independent replicates. About 5 µs a path on the GPU, but the rest of the pipeline costs far more than the tracing.

## The gap

| Fact | Measured |
| --- | --- |
| Peaks that miss their goal of 1 % standard error | 33 of 39 |
| Worst peak, standard error against its goal | 3,438 against 218, 15.7 times |
| Paths that this needs if error falls with 1/√N | about 250 times as many |
| Paths that our planner asks for, for each source | 16.8 million, its upper limit |
| Worst peak error with 2 and 4 times the lowest number of paths | 0.95 and 0.85 of it, where 1/√N would give 0.71 and 0.5 |
| Scrambled Sobol points instead of independent ones | 19–21 % less error at 32,768 paths, 7–9 % at 131,072 |
| Pairs of source and caster (70) where one path carries over 1 % of the light in some replicate | at least 40; 9 more see no light at all |

The last row but two is a warning: more paths also change the cells, so these are not the same peaks each time, or the tail is so heavy that the error is itself badly known.

**We do not know yet which paths carry the error.** Three causes are possible and call for different cures: too few paths at the right place (density), a wrong choice of where they
start (weights), or rare paths of several reflections (tail). We can supply each path's source, start, casters met, weight and landing point.

## Ideas to judge, and to add to

1. **Transport areas.** Trace a small bundle, or a path with its derivatives, and spread its power over the area that it maps to, with exact conservation over cells. The integral is then smooth
   between folds. What is the order of convergence with a sun disc or a rectangular lamp, where source position and direction both vary? What happens at folds, at silhouettes, and where bundles split?
2. **Exact cases.** A flat pane shifts a ray and a flat mirror makes a virtual source. For these the path between a source point and a receiver point can be solved, not searched.
   Most casters here are flat. How far does this go: several panes, a glass block with internal reflections, dispersion?
3. **Solving for the path at spheres and blocks**, from receiver to source (manifold methods). Which guarantee finds all solutions, or gives an unbiased count?
4. **Better starting points.** Densities learned from earlier light, chosen so that no weight is large. How are they kept valid after an edit?
5. **A split of labour** between these for each kind of path, with weights that sum to one.

Our team decided earlier against caustic meshes for a single receiving plane: they cannot cover a whole building. That does not rule out bundles that land on any surface.

## Limits

- **Every number needs an error estimate.** Unbiased is best. A bias needs a bound that falls with more work and can be reported.
- **Energy is conserved** over each bundle to 1e-5, whatever the cells look like.
- **Repair.** After an edit, only paths near the changed object are traced again, and the result must equal a fresh solve bit for bit. So a path or bundle may
  depend on its own fixed random numbers and the scene, but not on its neighbours' results.
- **WebGPU compute:** 32-bit floats and integers, no hardware ray tracing, no 64-bit floats, single submissions under about 25 ms, tens of megabytes for all paths.
- Geometry comes from an editor: triangle meshes, exact spheres, slivers, shared planes. A method that needs smooth surfaces must say what it does elsewhere.
- Receiver cells may become fixed square pages with block refinement (brief A). Please assume only that a cell has a known area and shape.

## Please deliver

1. A recommendation for each kind of path: the estimator, its variance or bias, expected gain at equal time, and what remains for ordinary paths.
2. A small reference program in Python or TypeScript with three cases: sun disc through a glass sphere, a rectangular lamp through a glass block, and a lamp reflected by a flat mirror through a pane.
   Each against an independent reference, with error against work for today's estimator and the new one, over at least 32 seeds.
3. What each path or bundle must store for repair, in bytes.
4. The first experiment in our engine, and the result that would make you drop the idea.

**Worth adopting** is at least 10 times less work at equal peak error in two of the three cases, with nothing worse than today anywhere else.
