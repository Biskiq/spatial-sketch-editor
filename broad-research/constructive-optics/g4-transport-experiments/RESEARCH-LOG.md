# WS8 research log: from blocky light to settled light

Oldest first. Each entry gives the revision, what changed and why, the measurement, and the pictures.
Superseded and failed results stay here. New entries go at the end.

**Where the material is.** Pictures and full records are in the shared git directory of the clone that
ran them, not in the repository: `.git/qei/g4-stage-6b-mounted/runs/<run>/artifacts/`. The files are
`webgpu-full-stage-graded.png` (what a visitor sees), `…-preview-…` (first light), `…-g3-explicitU.png`
and `…-g3-retainedQ.png` (glossy and matte light alone), and `mounted.json` (settings, timings, labels).
Each run's `manifest.json` names its commit and environment. Loose benches, profiles, composed
before/after pictures and photon references are in `.git/qei/ws8-development/`.

**Fixed conditions.** Apple M2, 16 GB, macOS 15.8.2, Node 26.7.0. Exhibition scene, 960 × 600, the same
stage viewpoint in every run. Receiver cells are 0.125 m. Full scene: 131,072 light paths per source at
settle, in milestones of 32,768, 65,536 and 131,072.

**Repeat a picture** from `apps/editor`, at the entry's commit, on an idle machine:

```bash
node tests/e2e/g4-stage-6b/mounted.mjs --witness=ws1.full-scene-g4-publication
```

`bench/cap.sh` in the development folder is the exact wrapper that was used.

## 1. Before the WS8 port · `b50543b4a` · run `20261221T195430Z-3276eb`

Earlier baseline from the WS6 line, with the G4-off, no-glass and edited-sky variants from the same
viewpoints.

## 2. Qualified but blocky · `0c0361dec` · run `20261223T134550Z-25ffe9`

Passed 82 of 82 gates. The settled picture still had large bright and coloured blocks on walls and floor
and was rejected on sight. First light 3.5–4.6 s, settled about 61 s, memory peak 270 of 320 MiB.
The gates did not measure this fault. The stopped repeat `20261223T154652Z-2ca39d` shows it as well.

## 3. Sunlight leak closed · `f23a3745d` · run `20261223T164735Z-7e1e0d`

Light arriving behind one-sided walls was accepted by G4 only. Stopping it there, as the other two
renderers do, removed false light, so this picture is darker for a physical reason. Relative squared
error at 32,768 paths:

| View | Before | After |
| --- | --- | --- |
| Gallery | 4.61 | 0.513 |
| Enfilade | 4.28 | 3.07 |
| West | 112 | 1.73 |
| WS8 glossy view | 114 | 0.554 |

## 4. Daylight gathered at receivers, glossy light reconstructed · `68a2bad00` · run `20261223T172807Z-3b055f`

Each receiver now samples the window panes for light scattered once in one flat rough pane. Photons keep
every other path. The two agree within about 1.7 standard errors. Most block grain went away. Left over:
isolated coloured squares, fine speckle, and a stepped edge on the sun patch.

It cost time: caustic stage 133 → 210 s, first light 5.05 → 5.8 s, and the longest worker step rose to
44.3 ms, **over the 32 ms limit**.

## 5. Wider smoothing for skylight only · `5fe18cafe` · run `20261223T175148Z-807a09`

The remaining squares are rare sky paths. Squared error against independent samples, relative to signal,
over the four views (`bench/sm.test.ts`; sky, 8 samples per cell):

| Radius | Gathered sky | Photon sky |
| --- | --- | --- |
| none | .147 .083 .192 .142 | 10.0 14.0 10.7 86.4 |
| × 1 (0.055 m) | .125 .074 .162 .121 | 8.21 11.4 8.97 71.0 |
| × 2 | .085 .063 .107 .081 | 4.97 6.70 5.68 42.6 |
| **× 4** | .050 .077 .039 .038 | 1.38 3.00 2.02 11.5 |
| × 8 | .045 .098 .013 .028 | .210 5.99 .879 1.86 |

× 4 was chosen: × 8 makes the enfilade worse beside its window. **Rejected for the sun:** there × 4 raises
gathered error from .032 to .076 in the gallery, because the patch edge blurs. The scale was chosen on
this one scene and is not yet checked on another.

Provisional pictures also skip smoothing of the wavelength bands, which only a view through dispersive
glass reads. Reconstruction in the first-light bench fell from 9.7 to 4.0 s.

The picture lost most coloured patches on the left wall. Left over: a few single squares, fine speckle,
and the stepped edge of the sun patch. 24 of 28 gates passed. The four others expect the retired sampler
(4096 paths per replicate, the `sky-caster-guided` label, no word "allocation"); they fail the same way on
main and were left as they are. The longest step, 91.9 ms, is unreliable: other work ran at the same time.

Smoothing leaves about 82 % of the noise at 131,072 paths, not one third as WS6 assumed, so the noise
target now describes the smoothed field (0.05) instead of the raw one.

## 6. Light after the first broad bounce, averaged along a surface · `a6804d905` · run `20261223T182448Z-42d1ec`

The speckle comes from the viewing pass, not from the stored light. By path from the eye, nearly all of
it follows a first matte bounce; paths that start with a reflection carry 5 % or less
(`bench/eyec.test.ts`). That light is now averaged over neighbours on the same surface, within 20 % of the
harmonic mean way to the surfaces around and at least 5 cm. Texture is divided out first. Weights never
look at brightness. Direct light, sharp reflections and single-wavelength paths are untouched.

Root squared error over signal, against two independent 96-sample references (`bench/eyef-3.test.ts`,
100 pixels wide, 2048 paths per batch):

| View | 16 raw | 16 averaged | 64 raw | 64 averaged | Squared bias |
| --- | --- | --- | --- | --- | --- |
| Gallery | .877 | .367 | .415 | .158 | .0019 ± .0015 |
| Enfilade | 1.013 | .264 | .549 | .141 | .0045 ± .0034 |
| West | 1.195 | .366 | .585 | .170 | −.0011 ± .0028 |
| WS8 glossy view | 1.041 | .341 | .534 | .143 | −.0007 ± .0023 |

Sixteen averaged samples beat 64 raw ones in every view. **Rejected:** 40 % with a 10 cm minimum is less
noisy still, but its squared bias in the gallery is .0051 ± .0018.

**Invalid measurement, kept on record** (`outputs/eyef-*.txt`, `outputs/eyeg-*.txt`): the first two
comparisons scored only pixels where the two references summed to 100 or less. Ordinary walls exceed that,
so the noise itself chose the pixels, which looked like a squared bias of .02 to .41. The mask now comes
from a separate render.

The picture (`pictures/ba-bounce.png`): grain is gone from the G4 layers, and bright dots in the glossy layer
fall from 15 to 1. All grain left is ordinary light. Longest step 43.9 ms against the 32 ms limit, when
the raw field is read. This entry first blamed a needless sort of the cell ids. That was wrong: without it the
step still took 42.3 ms. The causes were earlier work running into it without a pause and tables of every cell
built in one go; with pauses in both, 36.5 ms became 7.8 ms (`bench/rawf.test.ts`).

## 7. Ordinary light: lamps found, light averaged the same way · `fcbf65c22` · run `20261223T191440Z-46c2e5`

**A flaw older than G4.** One light was drawn per hit, in proportion to a weight in which the sun's
brightness was multiplied by the size of the scene. The gallery's lamps were drawn with a probability of
about 0.0000, so most of their light was missing and the rest arrived as rare huge dots. Far lights (sun,
sky) and near ones (lamps) now each get one draw per hit, near ones by what they would bring unblocked.

The average of entry 6 then covers ordinary light too, including skylight sampled directly. Root squared
error over signal at 64 samples (`bench/ordf.test.ts`, `outputs/ordn-*.txt`):

| View | One draw | Two draws | Averaged, 20 % |
| --- | --- | --- | --- |
| Gallery | 1.067 | .518 | .200 |
| Enfilade | 2.90 | 1.018 | .124 |
| West | 1.27 | .731 | .195 |
| WS8 glossy view | .795 | .674 | .223 |

**Kernel shape.** With the width taken from each pixel alone, walls beside windows showed stripes and
corners were ragged (`pictures/ordinary-filter-asymmetric.png`). Sharing the mean way over 5 × 5 pixels,
letting the narrower of a pair decide and allowing at least two pixels cured the corners; faint stripes remain
(`pictures/ordinary-filter-final.png`).

**Width.** Per pixel, noise hides the bias, so it was measured on 5 × 5 blocks against two 192-sample
references (`bench/swp.test.ts`, `outputs/swp-*.txt`). Squared bias over signal, then noise at 64 samples:

| View | 20 % | 10 % (chosen) |
| --- | --- | --- |
| Gallery | .0085 ± .0019, .256 | .0024 ± .0016, .258 |
| Enfilade | .0023 ± .0014, .091 | .0011 ± .0013, .098 |
| West | .0074 ± .0019, .185 | .0025 ± .0018, .191 |
| WS8 glossy view | .0097 ± .0019, .135 | .0048 ± .0011, .141 |

The bias left in the last view is significant, about 7 % of the light, and narrower settings do not
remove it (.0053 ± .0020 at 3 %). Its cause is open.

**Caught by an existing gate.** Turning G4 on changed ordinary light by up to 0.22, because pixels traced
only for G4 joined their neighbours' averages. The two kinds of pixel now average apart, and the ordinary
light is again the same bit for bit.

## 8. Window daylight counted twice, sky too coarse · `9b073a498` · run `20261223T195302Z-f6f2d0`

Every picture up to entry 7 is too bright beside the windows. The parts had only been checked one by one;
adding ordinary and G4 light and comparing with a full path trace showed skylight 1.2 to 1.9 times too
strong on most surfaces, while lamps agreed (`bench/tot2.test.ts`, `outputs/tot-before.txt`).

**Counted twice.** The panes are slightly rough, and light through a rough sheet belongs to G4. The diffuse
solve already left it out. The viewing pass still let it straight through. It now leaves out what a
matte surface receives through a rough sheet; views through the pane and reflections of it stay its own.

**Too coarse.** What remained was tinted: walls 10 % short of red, floors 15 % over. G4 held the sky as cells of
15 degrees, each read at its centre only, and red changes fastest at the horizon. Cells of 3.75 degrees holding
true means keep each channel within 0.5 % in five directions (`bench/skyg.test.ts`), for 12 ms once per
sky.

Skylight at single points, red / green / blue (`outputs/tot3-sky.txt`; errors of the trace 2–3 %):

| Point | Before | Both fixed | Full trace |
| --- | --- | --- | --- |
| Centre floor | 51 / 113 / 193 | 37 / 71 / 106 | 36 / 71 / 105 |
| Centre wall | 140 / 236 / 265 | 82 / 136 / 144 | 90 / 148 / 154 |
| West wall | 76 / 126 / 131 | 57 / 90 / 84 | 55 / 87 / 82 |
| Block | 52 / 99 / 138 | 38 / 66 / 83 | 39 / 68 / 89 |

**A reference that was itself incomplete.** Sunlight still summed to 1.3 to 1.5 times the trace. In the patch lit
directly the two agree (4246 / 5908 / 4637 against 4251 / 5872 / 4730). The rest lies in a strip where the glass block
stands between floor and sun: a real caustic, which the trace leaves out (`bench/{facesun,ray}.test.ts`).
With few photons its rainbow is a scatter of tinted cells, the likely source of the coloured squares.

**Consequence to know.** Until G4 has published, or where it refuses, matte surfaces show no window daylight.
The diffuse solve already behaved so.

**The picture** (`pictures/08-daylight-once.png`) is darker, for a physical reason. The same 24 of 28 gates passed.
The caustic stage took 167 s and the viewing pass 758 s. Left over: coloured squares, single pale squares on
the walls, a stepped sun patch, faint stripes beside windows. One worker step per milestone still takes 36 to 45 ms
against the 32 ms limit. Its two likely causes now carry their own labels, and are not measured yet.

The very dark centre floor is no fault: the walnut's tint times its texture reflects about 8 / 4 / 2 %.

## 9. Wavelengths go on apart from dispersive glass · `df6f9828e`

A path carries eight wavelengths. At the first dispersive solid it used to keep one and drop seven, so each
path behind the glass block landed as one saturated colour. Now all eight go on, each with an eighth of the
power and the same random numbers. Path statistics add up all eight before squaring, so paths stay independent.

Root mean squared error over the mean, sun only, 8 × 1024 paths against 8 × 8192
(`bench/wsplit.test.ts`, `outputs/wsplit-1.txt`):

| Surface | Colour, one kept | Colour, all kept | Brightness, one kept | Brightness, all kept |
| --- | --- | --- | --- | --- |
| Whole floor | 3.02 | .376 | 1.50 | .775 |
| Centre floor | 5.15 | .829 | 1.41 | 1.51 |
| Plinth top | .649 | .331 | .293 | .234 |

**Limits of this result.** One realization of each, and the reference itself uses the new method. The times in the
output are not comparable, because the first run includes the warm-up.

**Memory.** The largest of 131,072 sun paths held 34 nodes. A path may hold 49 at 16 bounces; light beyond is
booked as omitted. Charging every run for that broke nine tests with tight budgets, so only scenes with
a dispersive solid pay.

**This limit was a mistake; see entry 13.** One path in about 190,000 did need more, and one cut path refuses
a whole refinement.

**Test.** A prism: each path's energy balances to rounding, eight wavelengths leave in order, the mean
agrees with one-wavelength paths, and the squared error is less than half of theirs. Two earlier forms of this test failed through
their own faults: smoothed normals on a three-sided prism, and an order check along the prism's axis, where
the direction does not change.

## 10. Bounces aimed at bright patches, then solved once · `cac474933`, `a9983985c`, `a7519322b`

The picture for entries 9 to 11 is run `20261223T232313Z-a33d8c` at `aecaeb274`, `pictures/09-11-before-after.png`.
Errors below are at 96 × 60 against independent path-traced references.

- **Guide.** Half of the broad bounces aim at the bright patches of the solved room. It lowers noise
  per sample, but at equal time it first lost, because preparing the aim cost more than it saved.
- **Closure.** The caustic light of every patch is solved once (16 paths a patch), and eye paths end
  on it after their first broad bounce. A first version came out too dark: it counted points of a
  patch that something covers. Those are now left out.
- **Even samples.** All pixels share one scrambled Sobol sequence along a Z-curve.

| 16 samples a pixel | before (64 needed) | now |
| --- | --- | --- |
| gallery, relative error | 0.322 | 0.135 |
| west, relative error | – | 0.069 |

The solve is tested in a closed glowing room, where the answer is `own / (1 - reflectance)`: it is
within 1.2 %. In the gallery, five random seeds of the solve put the light 0.9 % below to 2.3 %
above the reference. That error is noise, but it stays fixed in a picture.

## 11. The sun sampled where it is seen

A sun patch showed as a staircase, because a cell holds one mean. Eye paths now sample the sun at
the point they see, and the cell mean is taken out of the stored light.

- **Rejected: sky and sun together.** One sky sample has 1.5 times its light as noise. At 16 samples
  the gallery went from 0.135 to 0.273 and west from 0.069 to 0.202. The sky stays in the cells.
- **Sun only.** One draw has 0.48 of the light as noise, since a pane passes a ray or turns it back.
  Eight draws, only where a pane stands before the sun, give 0.19 for 3.7 µs. Eight draws everywhere
  cost 24 µs.
- **Found on the way.** The gallery came out 4.4 % bright. The cell means of the sun were noisy at
  the first publication (3.4 % over all walls), and the closure fixed that noise in place. The cells
  now also draw eight times behind a pane.
- With steady means: gallery 0.133, west 0.098 at 16 samples. West lost against entry 10; the two
  runs have different references, so the size of that loss is not settled.
- Ordinary light is bit for bit the same with G4 on and off in both views (1, 4 and 8 samples).

## 12. pmndrs/denoiser and pmndrs/upscaler

Tested outside the product: denoiser 2.3.0 with the Open Image Denoise weights, upscaler 0.6.2.
240 × 150 pixels, two views, two or three seeds, references of 256 samples a pixel split in halves
so that their own noise drops out. Relative error over all pixels:

| | gallery 4 | gallery 8 | gallery 16 | west 4 | west 8 | west 16 |
| --- | --- | --- | --- | --- | --- | --- |
| raw | 0.539 | 0.364 | 0.275 | 0.593 | 0.418 | 0.241 |
| our bounce filter | 0.230 | 0.148 | 0.106 | 0.428 | 0.111 | 0.064 |
| denoiser alone | 0.151 | 0.114 | 0.085 | 0.097 | 0.078 | 0.061 |
| our filter, then denoiser | 0.161 | 0.118 | 0.094 | 0.080 | 0.077 | 0.049 |

- The denoiser reaches with 8 samples about what our filter needs 14 to 16 for. Glass, gold and sun
  patches keep their detail. It darkens the picture by 0.3 to 1.2 %, so it may only shape the display
  and never a qualified number.
- What our filter leaves over at edges is directly seen light, which it does not touch.
- Cost on the M2 at 480 × 300, after a first run of 70 to 200 ms: small network 16 ms and 42 MB,
  base 31 ms and 52 MB, large 74 ms and 69 MB. Buffers only, of a 96 MB budget.
- **Upscaler rejected.** A clean picture at half size, scaled up, is off by 0.40 (gallery) and 0.50
  (west); plain interpolation gives 0.49 in the gallery. Tracing costs by the sample, so fewer
  pixels save nothing by themselves. For a still camera its temporal part averages shifted frames,
  which our samples already do.
- The owner approved it for the product on 2026-12-23.

## 13. A rare path refused whole refinements · `7f7cb00dd`

The capture of entries 9 to 11 passed its usual 24 of 28 gates, but its Preview lost the G4 light after the first
milestone (`forward-commit-refused`). No gate looks at that.

**Not the cause:** the memory budget, which the first guess blamed. It refused nothing.

**Cause.** Entry 9 let a root hold 49 nodes. A sun path that crosses several panes and the glass block with eight
wavelengths can need more. It was cut off, and the statistics rightly refuse a cut path. Sun only, new
random numbers each time (`trunc.test.ts`): 13 such paths in about 4.5 million. A source gets up to 131,072 paths.

**Fix.** When a root runs short of room, one of its waiting wavelengths is drawn in proportion to power and
carries the power of all. Each wavelength keeps its own power on average, and the total exactly. The limit
is now 66 nodes at 16 bounces, which guarantees every branch room for a full path; roots up to 34 nodes, the
largest seen in entry 9, are traced as before. After it: none in 3.1 million sun paths.

## 14. The denoiser in the product · `d328fab4f`, `f62298d42`

The small network runs on the traced tile in the app's own GPU device, for the display only. Stored light,
layers and every qualified number stay as traced. One live run of the gallery (18 minutes, no errors):

- The first tile takes 1.2 s because the pipelines are built then, later ones 42 to 67 ms.
- GPU memory peaks at 57.5 of 96 MB, and 46.9 MB of it is given back.
- Distance to the denoised 64-sample tile: .246 at 1 sample, .106 at 4, .034 at 16. Single samples leave black dots.
- The passes of the Stage ended after 29, 69, 219 and 824 s (`pictures/12-live-denoised-1-4-16-64.png`).

## 15. Sunlight gathered after one reflection · `e10c21173`

Receivers now also gather sunlight that crosses a pane and reflects once, weighed against photons that do the
same (MIS). Sun noise, squared, at 8 × 4096 paths: 5.96e5 → 2.04e5; on the east wall about 31 times less. The
solve takes 29.5 instead of 28 s. Both agree without it and with it: floor 3.407 ± .053 and 3.338 ± .101,
wall 7.591 ± .029 and 7.570 ± .088. The bright cells left on the east wall are rare paths of several reflections.

## 16. The same picture in 1.7 times less time · `3e41de127`

Rays walk the tree's own arrays, guide places in use survive a full cache, and samples are drawn by the byte.
Gallery at 240 × 150, all passes up to 16 samples: 77 → 45.5 s. The ray hits are identical bit for bit and all
printed errors are the same.

## 17. More samples only where the picture needs them · `65abb8243`

After 16 samples, only the fifth of the pixels that differ most from their neighbours go on to 64: 25.6 samples a
pixel on average. The real tile code at 240 × 150, two seeds each, against two other 64-sample tiles
(times taken with two such runs side by side):

| | all 64 | a fifth |
| --- | --- | --- |
| gallery, relative error | .037, .045 | .043, .050 |
| west, relative error | .025, .026 | .030, .031 |
| light against the reference | .9993–1.0002 | 1.0022–1.0038 |
| time | 202–336 s | 79–91 s |

**Two costs.** The error is 11 to 23 % higher than with 64 everywhere. And the light is 0.2 to 0.4 % too strong in all
four runs, because the samples that choose the pixels are also kept. An earlier estimate from saved renders
showed the first cost smaller and missed the second.

## 18. Extra workers for the viewing pass: work in the bench, refused in the app

A tile is traced in blocks that any worker can do; each block starts from zero, and a pixel is in one block of a
pass. Light-guide places used to depend on which path reached them first, and now depend on the place alone. With
both, the picture is the same bit for bit with 0, 1 and 2 helpers. A helper that is slow or dies never holds up
a tile. Its memory is charged, and it goes before anything else is refused.

Gallery, 240 × 150, up to 16 samples, one run each, other apps open (`par.test.ts`):

| Helpers | Whole view | 16-sample pass alone |
| --- | --- | --- |
| 0 | 40.8 s, 48.4 s | 24.5 s, 31.1 s |
| 1 | 36.0 s | 21.7 s |
| 2 | 24.7 s, 35.9 s | 10.8 s, 16.1 s |

The light solve before the first pass (8 to 13 s) is not shared yet. Handing a world over takes at most 21 ms at a time.

**In the live app no helper starts.** A copy of the world is charged 82 MiB, and 250 of the 320 MiB are in use when
viewing begins (kept light by source 91, receiver geometry 59 + 23, canvas 71, the published light 7). So the live
gain below comes from entries 16 and 17 alone. Time until each pass ended, Stage, 480 × 300:

| Samples | Entry 14 | Now |
| --- | --- | --- |
| 1 | 29 s | 23 s |
| 4 | 69 s | 55 s |
| 16 | 219 s | 176 s |
| 64 (now a fifth of the pixels) | 824 s | 264 s |

**Found on the way.** Stage and Preview each have a scene worker of their own, and each solves the same light, holds the
same world and traces the same kind of tile. Both were busy at 97 to 99 % throughout.

## 19. How good could a surface light cache be? (bench only)

The first broad bounce replaced by its exact mean ("perfect cache"), 240 × 150, noise relative to
the light, trimmed as elsewhere in this log:

| Samples per pixel | 4 | 8 | 16 | 32 |
| --- | --- | --- | --- | --- |
| Gallery, as today | .497 | .339 | .230 | .177 |
| Gallery, matte bounces cached | .223 | .158 | .095 | .084 |
| Gallery, all broad bounces cached | .208 | .139 | .077 | .070 |
| West, as today | .423 | .298 | .287 | .182 |
| West, matte bounces cached | .129 | .110 | .070 | .046 |
| West, all broad bounces cached | .072 | .021 | .026 | .017 |

So a perfect cache is worth 5 to 10 times the samples, and what is left sits on about 1 % of the
pixels. Error from interpolating between points: gallery .040 / .068 / .163 and west
.036 / .020 / .012 at .125 / .25 / .5 m. A point needs about 1,000 rays.

What a point costs. A **simple gather** sends one ray from a matte point to the nearest surface and
reads the light stored there. A second, randomly chosen full path along the same ray adds what is
not stored: gloss, glass solids, open surfaces. 40 points, 1,024 rays each:

| View | Mean, full path | Mean, simple gather | µs per ray, full → simple | Noise, full → simple | Gain at equal error |
| --- | --- | --- | --- | --- | --- |
| Gallery | 118.00 | 117.80 | 215 → 24.8 | .0376 → .0479 | 5.4 |
| West | 59.56 | 59.39 | 214 → 23.7 | .0335 → .0443 | 5.2 |

Two mistakes on the way. Rays that crossed a frosted pane were dropped (light 9–17 % too weak); then
the sky seen through frosted glass was counted, which the stored light already has (31–49 % too
strong). The noise that remains comes from glass solids. At 24 µs the whole gallery (about 15,600
points) would take some 380 s on one thread. That is too long without fewer rays or sharing between
neighbours, so the cache is not built yet: where points go and how their error is bounded wait for
the commissioned research.

## 20. Real memory, and the guide that kept too much

The budget of the app counted about 250 MiB. The browser's own numbers said several times that. Live,
one view, two helper workers, memory still in use after a forced collection early in the viewing
pass:

| | Before | After |
| --- | --- | --- |
| Scene worker, heap + buffers (MiB) | 577 + 239 | 190 + 254 |
| Each helper, heap + buffers (MiB) | 433 + 75 | 61 + 78 |
| Whole page, all workers (MiB) | about 1,900 | about 980 |
| Settled picture | 358.5 s | 324.7 s |

Every place of the broad guide kept alive the whole computation that made it, because the function
that draws from a place was created inside it. It now has only its own entries. The same run without
helpers was not finished after 460 s (one run each, other programs running).

The page now has one budget for all its views instead of one per view: 1 GiB in all, up to 1.25 GiB
while a job's scratch is held, and caches trimmed to 750 MiB when a picture settles. It applies from
8 GB of device memory; below that the old floor of 320 MiB stays. **Not yet true of the browser's
own figures:** during the world solve the scene worker's heap still grows to about 1.1 GiB, most of
it garbage, and two full views with four helpers ended a page once.

## 21. One solved world for Stage and Preview

Stage and Preview take turns, yet each solved the same light for itself. Now the view that stops leaves
its worker, scene and finished light for 60 s, and the next view takes them when its own capture has the
same content, material by material. Every product must still prove its dependencies to its new owner.

Live, gallery, two helpers, one run each, other apps open. Time from the switch to the first picture
with finished light:

| Switch | Time | Light solved again |
| --- | --- | --- |
| Stage, from nothing | 171.5 s | yes |
| Stage → Preview | 24.6 s | no |
| Preview → Stage, first attempt | 174.7 s | yes, see 3 below |

What stood in the way, each found only in the live app:

1. **The Preview restarted itself about every 2 s.** The room for local reflections was chosen from the
   material on show. A pane shown by a stand-in lost its area, the choice flipped between two rooms,
   every material was made again, and the world counted as changed. The choice now reads the surface's
   own material.
2. **A closing view had nothing left to leave**, because its scene roots went first. It now leaves its
   world when the first root goes.
3. **Lights were keyed in the order they were added to the scene**, which differs when a view is built
   again. They now have a fixed order. The full budget was then
   repeated: Stage from nothing 181.5 s, Preview 30.8 s, Stage again 58.5 s, Preview again 32.6 s, the
   light solved once. Why the return to the Stage takes longer has not been looked into.

Limits: a view that stops in the middle of a solve leaves nothing, and the next one starts over. About
9 s of the switch is the ordinary diffuse solve running again for the new view.

## 22. Wide smoothing for stored sunlight, again rejected (bench only)

Entry 5 rejected it while the patch edge was still in stored light. Eye paths and receivers gather that
now, so it was tried again on what is still stored: 5.6 % of the sunlight, of which 97 % passed glass
or left metal. Squared error in the gallery, two independent halves of 262,144 paths:

| Radius | One half | Other half |
| --- | --- | --- |
| none | .031 | .025 |
| × 1 (in use) | .020 | .027 |
| × 2 | .005 | .038 |
| × 4 | .034 | .100 |
| × 8 | .225 | .297 |

× 4 blurs the light behind the glass block; × 2 is undecided. The other views had too few paths for a
reference. Light that met neither glass nor metal is only 0.18 % of the sunlight, but it makes the
single bright cells, so it may deserve smoothing of its own. Bench: `sm2.test.ts`.

## 23. One cheap ray for both kinds of light

Ordinary and caustic light were each found by a full path that left the first matte or dull surface in
its own direction, only to read stored light where it landed. Now both paths end there and short rays
read the light instead (`transport/bounce-gather.ts`). **The tables below are of the first version**, in
which four rays read both kinds. It was replaced: see the end of this entry. What is not stored (reflections, glass solids)
comes from the full paths, resumed at random and weighted by the chance, so the mean stays. About 6 %
of the rays need one.

Per path, before the bounce filter, 8 samples, 2,250 pixels, 6 seeds, four rays, error over the light:

| View | Before | Now | Gain at equal error | Gain without the worst 1 % |
|---|---|---|---|---|
| Gallery | .379 | .250 | 2.2 | 2.9 |
| West | .295 | .195 | 2.0 | 1.9 |

Whole tiles through the host, 240 × 150, today's schedule, two seeds each, old and new side by side,
against four older tiles of 64 samples everywhere:

| View | Error, all | Error, 99 % of pixels | Time |
|---|---|---|---|
| Gallery before | .053, .048 | .026, .026 | 80, 79 s |
| Gallery now | .042, .042 | .015, .016 | 98, 90 s |
| West before | .033, .031 | .022, .022 | 84, 77 s |
| West now | .035, .027 | .013, .013 | 99, 90 s |

So the finished picture takes about 17 % longer, with about 2.8 times less squared error in 99 % of the
pixels. The worst 1 % (glass, edges, bright spots) hardly changes, and it holds most of the total. The gain
is smaller than per path, since the bounce filter already removed much of the same noise.

- **The first version failed a gate.** Aimed at both kinds of light at once, ordinary light with and
  without G4 agreed only in the mean, and `stage-3c-qualification` asks for the same bits. Now two rays
  are aimed at ordinary light alone and read both kinds, and two more, aimed at caustic light, read only
  that. Ordinary light has the same bits with G4 on and off. In the gallery, at equal samples, the error
  goes from .0526 to .047 over all pixels and from .026 to .016 over 99 % of them; the broad tone error
  from .0205 to .0165.
- **Rejected: other schedules.** 8 whole then 20 % to 64; 8 then 10 % to 128; 8 then 5 % to 256; 16 then
  5 % to 256; 4 then 10 % to 128. None was better at both the worst pixels and the rest for its time. An
  earlier look suggested that the 99 % were nearly done after 16 samples; that came from a reference of
  two noisy tiles and was wrong.

## 24. The live app decides: a clock for each stage of a picture

From here on a change counts when it helps the running editor, not when it helps a bench. The method:
find the largest block on the live timeline, ask what a perfect answer to it could gain, write down
what is expected, build it in the app, compare. Tools: `harness/ws8/live-timeline.mjs` (clocks, saved
pictures, stack profiles), `timeline-blocks.py` (what each stretch was spent on), `timeline-pictures.py`
(when a picture became coherent and convincing).

Where a cold start goes, scene worker, seconds after opening (profiled, `6f96fbafb`):

| Stretch | Seconds |
|---|---|
| Set-up until ordinary light is ready | 28.7, of which 10.4 idle |
| First caustic light | to 33.4 |
| Three rounds of photons | 51.9, 32.5, 34.6 |
| Finished light | at 152.3 |
| First traced picture | at 166.8 |

Of the 124 s of rounds, tracing photons takes 45 (14.5 of it checking and hashing records), gathering
31.5, reconstruction 13.1 (only about 8 of it repeated), the glossy table 11.3. The two helpers do
nothing meanwhile.

**The largest fault is not noise.** Until the first traced picture, about 163 s, the editor shows the
raster view, whose daylight comes through the ceiling. It is 107 to 120 (of 255, block rms) away from the
traced picture. After a camera move the same view is back for about 7 s.

Two readings that changed the plan: repeated reconstruction is much smaller than thought, and a
convincing picture follows 10 to 12 s after the first traced one, so the rest of the settling is polish.

## 25. Helpers for the solve, and a picture while it runs · `6b7a0d76b`, `aefb9a9f2`, `5a4943bca`

- **Gathering in blocks.** Any worker computes a block, blocks are added in one order, the sums have the
  same bits.
- **Photons in blocks.** The same for 256 photons at a time, over all rounds, so helpers trace later
  rounds while this worker reconstructs the present one. A helper also checks and hashes the records. A
  block travels as flat arrays; the session holds at most 48 MB of them.
- **One traced picture during the solve.** A view at rest gets a single quick pass of the light there is.
  It stays until finished light is traced.

Tests: a solve of two rounds and two sources has the same field, variability and reconstruction with two
helpers that answer out of order, one of which leaves in the middle (`forward-blocks.test.ts`).

Expected before any live run: finished picture from 165 s to about 100 s; first coherent picture from
165 s to about 46 s, at about 15 s more until all is settled.

## 26. Live gains, one at a time

Gallery, cold start, seconds from opening, floor machine (M2, 16 GB). "Traced" is the first traced picture
of any light, "finished" the first one of finished light.

| Change | First light | Traced | Finished | Expected |
|---|---|---|---|---|
| Before helpers | 30.7 | 165.3 | 165.3 | |
| Helpers for the solve, a picture during it (section 25) | 30.5 | 93.6 | 139.5 | 46 / 100 |
| A helper plans the solve while the view is traced · `e795baa81`, `7f849a3d5` | 30.8 | 44.5 | 110.4 | 55 / 120 |
| Helpers cast the display rays of ordinary light, flat solver | 24.8 | 37.8 | 95.9 | 38 / 98 |
| Helpers settle a view's pixels and solve its caustic light · `00e3a7989` | 24.9 | 35.2 | 91.6 | 34 / 91 |
| Photons start with the plan, cells linked from outlines | 24.7 | 35.3 | 84.8 | – / 85 |
| Helpers reconstruct lanes of light | 24.7 | 35.1 | 82.2 | – / 79.5 |
| Milestones grow fourfold | 24.7 | 35.3 | 80.0 | – / 76.5 |

After a camera move the first traced picture comes after 5.9 s instead of 9.3.

Every change but the last gives the same bits as before it, with helpers or without; each has a test that
says so. The last drops the look at 65,536 photons a source. A look never ends a run early, so nothing
statistical depends on it, but it reconstructs all the light.

What the misses taught:

- **Section 25 missed by a factor of two** because the picture and the plan both ran on the scene worker,
  one after the other. Only moving the plan away gave the early picture.
- **The first live run of that plan never delivered it.** First light started a task of its own and took
  the helper that was planning. No test had run two tasks at once. A held helper now belongs to one task.
- **A step that overlaps other work costs less than its own time.** The look at 65,536 photons took 6.5 s,
  but helpers traced the next photons meanwhile, so dropping it gained 2.1. The same holds for lanes in
  the first round. Expect the gain on the longest chain, not the time of the step.

**Rejected live: one shared ray for both kinds of light (section 23).** It won in the bench. In the app, the
settled cold picture had rms 1.71 instead of 1.70 against the reference (99 % of pixels: 1.21 instead of
1.16), the picture after a camera move 1.42 instead of 1.31, and it settled 10 to 13 s later. Removed.

**The faint squares on the walls are noise of stored light.** Eight times more gathered sky samples lower the
error of 99 % of the pixels from 1.11–1.16 to 1.00, over 4 px blocks to 0.97, over 16 px to 0.83.
Gathering makes about 0.27 of the squared error and 0.43 of a picture's own variance; photons make most of the
rest. More samples are worth taking only on time that helpers have to spare.

**Where set-up goes.** Of the 23 s before first light, 10 pass before ordinary light may start: the sky worker
(3 to 7.5 s), then captures of the skylight, one face at a time. Overlapping them with ordinary light could
save about 2.5 s but would change what ordinary light is guided by. Not pursued.

## 27. Work that was thrown away: set-up, view switches and edits

Same scene and machine as section 26. This round started from a list of what each step repeats, not from
a slower kernel. Every row is one live run; two runs of the same code differ by about 1 s.

| Step, seconds after it began (cold: from opening) | Before | After | Expected |
|---|---|---|---|
| Cold: first light | 24.8 | 21.4 | 20.5 |
| Cold: first finished light on screen | 79.7 | 76.0 | 75.5 |
| Stage to Preview, finished light | 13.3 | 8.9 | 9 |
| Preview to Stage, finished light | 14.4 | 10.0 | 9 |
| One lamp at half, finished light | 69.9 (traced again) | 16.7 | not predicted |
| One lamp at 400 times, finished light | 78.4 (from opening) | 17.1 | not predicted |

What was thrown away, and what holds it now:

- **The first solve of ordinary light.** The final sky arrives about 14 s in and stops the solve that the
  preliminary sky had started, with all its rays. The exchange between surfaces depends on no sky, so it now
  starts while the skylight is still captured, on a worker that was idle. A display that is stopped keeps
  the rays it had cast; rays know no light.
- **Ordinary light at a view switch.** The Preview lists one material more than the Stage, which no surface
  shows. That alone changed the key. The key now has only the surfaces of the captured scene.
- **The whole world, at every edit of the sky or a lamp.** An accepted edit resolves the Scene again, into
  new objects with the same content, and the world was compared by object. A comment in the code said
  that unchanged members keep their identity. They did not. Now they do, and a light, which is no surface,
  is not part of the comparison.
- **The names of surfaces.** A surface that mirrors a new capture gets a new material, and with it a new
  name in the solved world. Names now follow what a surface is.

**The reuse of finished light had never run in the app.** Tests covered it. In the app the world was new after
each edit, the first look at new light dropped the retained field because it asks for coarser cells, and
two of six sources shared one bucket that cannot be scaled. Now the first look is skipped when the retained
field can answer, and each source keeps its own channel: 98.6 MB instead of 95.9.

**Is the reused light right?** A lamp at half cannot tell: from this view the undimmed room is as close to the
dimmed one as the reused picture is (1.08 both). So a lamp at 400 times was solved from nothing and
compared (levels of 255, root mean square over the closest 99 % of pixels):

| Compared with the full solve at 400 times | 1 px | 4 px | 16 px | Mean difference, R G B |
|---|---|---|---|---|
| Reused | 1.05 | 1.02 | 0.83 | +0.04 +0.06 +0.02 |
| Not edited | 37.99 | 37.96 | 37.59 | -43.96 -28.94 -15.49 |
| Two full solves of the same light, for scale (lamps at 1) | 1.11 | 1.09 | 0.94 | -0.01 -0.01 +0.02 |

One scene, one view, one run each. Most of the change is the lamp's ordinary light, which is solved again
either way; the reused part is what the lamp sends through glass and off metal.

**The gain of the sky is no scaling of one source.** It scales the half above the horizon and not the ground
below it. The check refuses that, rightly, so such an edit traces again, in the same world.

**Two mistakes on the way.** With the key trimmed, the view no longer recognised its own closure and traced
without it: a camera move took 1.3 s instead of 5.9 and the room was black. The time gave it away, the
tests did not; one now does. And sharing the surface trace among workers (4.3 to 2.0 s) gained nothing cold,
because the solve waited for the final sky anyway.

**A defect found on the way, older than WS8:** an item that survived an edit of the scene lost its textures
the next time its reflections were bound. Plinths of travertine turned plain white after a sky edit.

## 28. From finished light to the picture

After a lamp edit the light is finished 7.2 s after the edit and the picture is there at 17. Those last
9.9 s, by the main worker's own samples (`gap-p1`, profiler on): tracing the view 3.9, caustic light for
the view 1.9, the bounce filter 1.2, setting up the scene 0.7, the rest 2.2. Both helpers trace too, and
then wait 2.1 to 2.3 s. A camera move has the same parts without the caustic light, 5.9 s.

- **The caustic light is already shared.** Each worker shows about 1.8 s of it, which looks like the same work
  three times. It is not: they solve different blocks, 5.5 s in all. There is nothing to win by dividing.
- **The filter's inner loop** now does less for each neighbour. On a synthetic 480 by 300 picture
  one filter went from about 830 to 580 ms, with not one bit different. Expected live: 0.35 s a picture. Found: 0.19
  (4.45 to 3.71 s over four pictures), too little to see on the clock.
- **What is left** is tracing: 13 s of worker time for one picture of 480 by 300 pixels at one path each. No
  trim of the code around it changes that, so the next thing to try is the view on the graphics
  processor, reading the light the workers have solved.

The timeline tool and its readers are in `live-timeline/`; the runs named here and in section 27 are kept
under `.git/qei/ws8-development/timelines`, on the machine that made them.

## 29. The view on the graphics processor

Same scene and machine as section 26. The GPU traces the view, decides which pixels the tile owns, filters
the bounces, and works out the caustic light of the patches. The CPU does the same by the same draws, as reference and
fallback: it takes over single pixels or patches the GPU cannot settle, and everything when the device is lost.

| Step, seconds until the finished light is lit | Before | View and filter | + ownership and patches | Expected |
|---|---|---|---|---|
| Camera move | 5.9 | 1.9 | 0.8 | 0.5 to 1 |
| Stage to Preview | 8.9 | 8.2 to 8.7 | 5.4 | not predicted |
| Preview to Stage | 10.0 | 6.2 to 7.6 | 5.3 | not predicted |
| One lamp at half | 16.7 | 14.1 | 9.2 | 8 to 9 |
| Cold | 76.0 | 72.7 to 77.7 | 75.5 | about 65 |
| Sky at 1.5 times | 71.5 | not run | 77.0 | 50 to 62 |
| The sun an hour on | 60.1 | not run | 59.1 | 50 to 62 |

One to three runs each. The sky and hour runs, and one cold run that took 82.3, had the page draw every
frame, which slows the workers; they are not comparable with the column before. **Cold and sky did not
reach what was expected.** Their time is in the world, which is still solved on the CPU.

**The same light.** One view by both tracers in the live app, 64 samples a pixel: 3.3 s against 115.6 (4.2
against 86.8 in the round before), 0.19 of 255 apart on average, 99 % of pixels within 1.

| Compared with the CPU | Result |
|---|---|
| Ownership, with caustic light | 1 pixel of 468,000 differs |
| Ownership, without | 2 pixels of 468,000 |
| What the patches send out by themselves, same draws | 7e-8 (relative, root mean square) |
| What they send each other, 200 GPU and 40 CPU solves | +0.09 % (standard error 0.20 %) |
| Whole solution, 12 solves each with other draws | -0.48 % (standard error 0.40 %) |
| Time of a solve, one CPU thread | 142 ms against 3,368 |

The links between patches use other aims than the CPU, so they agree in the mean and not path by path. In that
comparison three neighbouring patches stood out at about 4 standard errors, 12 % too bright. With 400 GPU
and 1,500 CPU solves they are within 1.2. One difference stayed: some almost dark patches get about
0.0003 on the CPU and nothing on the GPU, where lit ones have hundreds. The cause is not known.

**Without a GPU.** `gpu13` changed to the CPU half way, with helpers that had nothing loaded yet: 9.0 s for a camera
move. Traced by the CPU from the start (`cpu1`, `TRACER=cpu`) it takes 6.4 s, and 5.6 to 6.3 before this round, so the
camera move has not become slower. A lamp edit took 19.4 s against 16.7 to 17.1; that is one run, whose
cold start was slow as well (84 s against 76 to 80), so it does not settle the question. The Preview and
Stage took 12.9 and 13.0 s. The 8.9 and 10.0 in the table come from runs that did not wait for each picture to
settle, so they cannot be compared with these. Pictures need 48 to 98 s more to settle.

**Frames.** In every step the gap between two frames had a 95th percentile of 16.8 ms. The longest single gaps
were 633 ms cold, 300 after a sky edit and 283 after an hour edit; none over 17 on a camera move.

**Found on the way:**

- **The final light was refused** on the GPU because its cells came in another order than the first light's.
  Cells are now found by where they are.
- **The switch to Preview solved the world again**, 82 to 89 s. Two materials that light cannot tell apart share
  one name, and the check took them for a change. This was a defect of this branch.
- **A lamp edit after such a switch traced again**, 55 s: the kept table listed a surface that the
  key did not.
- **One run was spoiled** by an edit of the source while it went on; its Preview time was not used.

## 30. A second World, and what it broke

The Grand Hall (`hall-exhibition.ts`) has two floors, a stair opening and slanted room edges, and is several times the
gallery. It is the first World that is too large for cells of 0.125 m, and nothing had been tuned on it.

| Seconds until lit | Gallery (`gal7`, quiet machine) | Hall, first runs | Hall, now |
|---|---|---|---|
| Cold | 67.1, first light at 20.8 | light refused | 84 to 86 |
| One lamp changed | 7.9 | 54 to 90 | 13.6 |
| Camera move | 0.7 | | |
| Stage to Preview, and back | 4.7, 4.3 | | |

One to three runs each. Every one of these was a defect that the gallery could not show:

- **Slanted edges lost the light.** Cells cut by a slanted edge were refused in a large World.
- **A lamp edit traced again.** The key of the retained light held the cell size that was asked for, and not the
  coarser one that was used.
- **Patches aimed with lists of their own.** Those of a large World did not fit. Neighbours now share one.
- **Worker steps** over 32 ms in four places that grow with the World. They pause now.

On the lower floor the GPU's picture at 64 paths is 1.4 to 2.0 % brighter than the CPU's at one path, and blocks differ
by 2.5 % in the median, which is the CPU's noise. A full CPU picture of the Hall takes more than 170 s, so there is
no better comparison of this World.

**A path for a first look at new light, written and never run, was removed** and not kept for later.

## 31. The GPU against the CPU, to the third digit

Section 29 compared one view at 64 paths. `gpu-parity/` now does it as a test: one frozen gallery, two views, eight
pictures each with other draws, and 16 solves of the light between patches by each tracer. The limits were set before
the first comparison. The CPU's pictures take three to five minutes and are kept; a run that finds them takes
about one.

| GPU against CPU, ± one standard error | Exhibits | West | Limit |
|---|---|---|---|
| Which pixels are drawn | same | same | 0.1 % |
| Ordinary light, worst colour | +0.12 ± 0.08 % | 0.00 ± 0.05 % | 1 % |
| Caustic light in glossy surfaces, worst colour | -0.17 ± 0.14 % | +0.13 ± 0.09 % | 1 % |
| All light, worst colour | -0.03 ± 0.07 % | +0.06 ± 0.05 % | 1 % |
| Darkest part of the picture | -0.08 ± 0.12 % | +0.11 ± 0.13 % | 2 % |
| Light between patches, 16 solves each | -0.07 ± 0.45 % red, +0.03 ± 0.39, +0.09 ± 0.24 | | 2 % |
| Ordinary light with and without caustic light, GPU | same bits | same bits | none |

The test holds the shift plus its 95 % interval against the limit; the largest of these is 0.99 % of 2, for the solves in red.

- **The first run failed**, 3 % too dark in red. Each tracer had solved the patches once with draws of its own, and all
  eight pictures read that one solution, so its error was in none of the intervals. With the reference's
  solution in both, the difference is gone; and 16 solves each show the solves agree. The spread
  of one solve is about 1.4 % in red.
- **It notices.** Matte reflection made 2 % too bright on the GPU fails eleven checks.
- **A pixel traced alone lost surfaces.** The store of the bounce filter began with room for one and could not grow
  from there. Found because a comparison came out as not-a-number.

**The bias of glossy views is gone.** Section 26 had left the shared bounce with a relative squared bias of 0.0053. The same
four views on the present GPU tracer give at most 0.0003, and no band of brightness is off by more than
0.8 %. Which of the later corrections removed it was not isolated.

**`missing-sampled-strata` is not missing light in this scene.** An object counts as sampled when each source has
been seen to reach it. 28 of 60 pairs never were, and with 20,000 rays aimed at each of them still none was: they are out
of sight. The status stays, because the check cannot tell this from bad luck. What does fall short: 924 of 40,314
goals for a cell's noise, 48 of 72 for peaks.

## 32. What a visitor would download

`gpu-parity` opens a page that is given a solved World and nothing else, and draws from it. From the same machine the page is ready
in 0.4 to 3 s, and it solves no light. That is the visitor's case, so its file was measured, all of it: geometry, D1's
closure, caustic light by source, glossy moments, gathered daylight.

| Gallery | Cells | In memory | Compressed (zstd) | With 32-bit numbers |
|---|---|---|---|---|
| Preview quality, 0.25 m | 18,687 | 27 MB | 4.9 MB | 3.6 MB |
| Full quality, 0.125 m | 62,539 | 55 MB | 13.9 MB | 10.6 MB |

- The caustic light by source is most of it, and it splits by source and by area. Progressive loading is
  possible without a new format of the light.
- Text, mostly names of cells, is a quarter to a half of the size in memory and almost nothing once compressed.
- **Kept open:** the light has no camera, no editor state and no machine in it, so it can be a delivery derivative
  beside the authored project. Smaller numbers and coarser cells for weak machines need evidence of their own.
- **Not done:** a file format, versions, or anything in the publishing system. Pictures with 32-bit values were not compared.

## 33. The page that ran out of memory

The final qualification passed twice and then crashed twice, 74 s into a cold solve: `V8 javascript OOM`. Chrome's
workers share one space of about 4 GB with their page for JavaScript objects. The optical ledger counts payloads and
does not see it.

| Two views open | Reserved at most | Second solve after the first |
| --- | ---: | ---: |
| Both solve at once, two helpers each | 4.07 GB, crash | – |
| Both at once, two helpers in all | 3.85 GB | – |
| In turn, two helpers in all | 2.56 GB | 95 s, without helpers |
| **In turn, two helpers each** | 3.1 GB | 42 s |

- **Most of it is garbage.** After full collections about 1.3 GB were live when 3.9 GB were reserved. A heap grows until its own
  limit and cannot see the others, so fewer workers only made the rest larger. Turns were what helped.
- **One solve alone** reserves 2.2 to 2.6 GB, in the gallery and in the Grand Hall.
- **No single culprit.** Of 6.3 GB that outlived young collections, tracing photons made 37 %; the rest is spread thinly.
- **Pauses for collection** took 2 to 4 % of a busy worker's time, so this is a matter of memory and not of speed.
- `HEAP=1` and `ALLOC=1` of the live timeline measure both.

Live times afterwards, two runs on a quiet machine: cold 70.6 and 68.4 s, camera 0.83 and 0.67, to Preview 4.9 and 4.7, to Stage 5.0 and 4.5,
lamp 8.1 and 8.1. A run straight after the test suites took 87 s cold.

## 34. What an outside review found, and what its fixes broke

The review of `b6ba08ce1` named 31 merge-blocking defects in five areas; 29 held up. The list and the outcome are in the
[evidence](../../../docs/qa/g4-stage-6b/ws8-evidence.md). What is worth remembering:

- **A large error hid in a small place.** On the gallery the GPU agreed with the CPU to 0.2 % in glossy light, and yet every cell under
  a resting glass body was looked up wrongly. Two glass boxes on one floor show it at once: 15.4 % of the glossy light was missing.
  The gallery holds too little such floor to show it. The small scene is now part of the comparison.
- **Three wrong repairs before the right one.** The patch first, then the floor under the glass: 0.9 % missing, a 1 mm band inside the edge, where the
  patch beside it also answers. Under the glass first, by cells: 17 % too much, because cut cells reach past the contact line. By the exact outline: no
  difference to 3e-8, but a plinth lit its own underside, since the outline of its top was asked without its height. The comparison
  of separate solves found that one: the spread between patches was 2.56 where 1.25 is allowed. With outline and height it is 0.82.
- **The reference can be wrong too.** Another repair let the bounce filter keep light in a colour that a surface barely returns. A weight at the
  smallest 32-bit numbers averaged to zero, and the *CPU* picture had three values that were no numbers. Shares below 1e-30 now stay unshared.
- **A shared input hides its own faults.** A literal 5 left behind by a change of layout took 32 % of the glossy light of the exhibition. Tests, the comparison
  of GPU and CPU (53 of 53) and the gates passed: every one of them read the same wrong light. It showed only when the totals of two runs were put side by
  side. The table halved from 49,977 samples to 28,025 while the light gathered on the cells stayed the same. Compare totals across
  versions, and refuse light that is impossible where it arrives.
- **Rejected.** A second meeting of one thin sheet: capture admits only sheets that are flat within 1 mm. Straight light behind a solid that stops or bends
  it: zero whatever stands in front.

## 35. A sky table costs less than its preview

The directional table takes 15 s on one CPU thread and 0.15 s on the GPU, to 2e-7 ([evidence](../../../docs/qa/g4-stage-6b/ws9-evidence.md)).

- **Measure the stand-in too.** The plan was to keep the preview and swap in the GPU's table when it came. The preview's own tables cost
  0.8–3.5 s, so the real table is there first, and nothing is evaluated twice.
- **Waiting costs more than solving.** Reading each scattering order back before sending the next one took longer than the order. Three
  on their way at a time, with the stopping rule applied to what arrives, stop at the same order as the CPU in every band.
- **Two halves of one rule drift.** The rule that stops the orders and adds the tail is now one module that both solvers feed.

## 36. Areas and path budgets: built for stability, not for less noise · PR 644

A World above the cell limit can keep fine cells where glass and metal throw light, and paths can be given out in fixed
numbers for each source and glass object. Both are off until the GPU makes their paths cheap.

- **Finer is grainier.** By area the Hall gets 65,400 cells instead of 24,603, with the same number of paths. It took 98.6 s
  instead of 74.4 and looked noisier.
- **Budgets do not lower the noise by themselves.** Taking paths from objects that look dark in a pilot lowered the Hall's
  median error from 0.032 to 0.023 and raised its total from 400 to 488: rare bright paths got worse. **Rejected** for an even
  share for each object (median 0.032, total 414).
- **What they do give:** a new distant pane leaves every path that misses it the same to the bit. Repair needs that.
- **Rejected:** areas of 8 × 4 × 8 m. They hold too much beside an exhibit to tell near from far. 4 m it is.

## 37. Whole light paths on the GPU · `70739025b`

The kernels take the CPU's own random numbers, so each path can be compared with its twin. A path costs about 5 µs instead
of 40. Cold, budgets on, one run each: gallery 64.7 → 54.4 s, Hall 74.4 → 61.3 s.

What a kernel cannot settle it gives back, and the CPU traces that path again whole. In these runs that was none.

## 38. Light in the wrong place, and a check that only printed it · `749c3440e`

The comparison of section 37 printed "moved 28 %" for one lamp of the gallery and passed.

- **The first explanation was wrong.** We blamed surfaces that share a plane, which is true for the sun, moon and sky, and wrote it down for
  the lamp as well.
- **The cause.** To scatter light, a surface needs a frame around its normal, and the frame turns over where the normal's z
  passes zero. An upright wall had z = −2e-16 from rounding. The CPU turned at 0, the GPU at −1e-6, so the same draws went
  different ways. Neither was biased.
- **After the repair,** 0.000 % of that lamp's light moved, and no path differs.
- **What it teaches.** A total that agrees does not show that the light is in the right place. A check that prints a
  difference must be able to fail on it: more than 0.2 % moved now fails. Repair subtracts single paths, so for it agreement
  in the mean is not enough.

## 39. Gathering, pilots and the openings · `63eae67b3`, `361568d62`, `4c3bb3ed9`

Cold, budgets on, 16 GB M2, seconds until the finished light:

| Change | Gallery | Hall |
|---|---|---|
| Light paths on the GPU | 54.4 | 61.3 |
| Rough surfaces gather on the GPU | 47.4 | 56.2 |
| A plan's pilots on the GPU | 40.6 | 54.9 to 57.7 |
| Openings scored once instead of for every ray | 40.6 | 49.4 |
| Helpers cast the rays between surfaces | 39.5 to 41.1 | 44.7 to 45.5 |

The last row is from three runs for each World, counted from the start of the load like the others. The other rows are single runs, except the
Hall's pilots with three.

- **A larger World showed the next bottleneck again.** 7.8 s of the Hall's first light went into ranking the cells of its openings anew for
  every ray. The gallery has too few openings to show it.
- **Same bits.** The scored openings equal the former ones on 72,000 random draws. Rows cast by helpers, some of which hand
  work back, equal those of one thread byte for byte, also when they go on from rays they already hold.
- **What is left** is many short stretches on one thread while the others wait: shadows, the operator, coverage, smoothing.

## 40. Would more memory make it faster? Not yet

The direction is to be as efficient as possible, about 1 GB for a gallery, and to let stronger hardware use more. The app gives every
machine that reports 8 GB or more the same 1 GiB for the CPU and 256 MiB for the GPU. So we raised all limits fourfold and
solved from nothing:

| | Gallery | Hall |
|---|---|---|
| Today's limits, two runs, s | 39.6, 39.9 | 45.5, 45.5 |
| Fourfold, two runs, s | 39.5, 39.9 | 48.7, 46.1 |
| Most in use by the ledger, CPU + GPU, either limit | 540 + 63 MiB | 575 + 90 MiB |
| Requests refused, results evicted | 0, 0 | 0, 0 |

- **Permission alone gains nothing.** Batches, the number of helpers and what is kept have fixed sizes, so nothing asks for more.
  Room has to come together with something that uses it: kept results, larger batches, more helpers, finer cells.
- **Three kinds of memory, and only two grow with the machine.** GPU buffers and typed arrays do. JavaScript objects do not: a page and its
  workers share about 4 GB on every machine (section 33). Work that should scale must leave that space.
- **A browser does not say how strong a machine is.** The limits a GPU advertises are no evidence of headroom. Budgets have to grow by
  trying, and shrink when frames, cancellation or an allocation suffer.
- **Not tested:** two views at once, larger Worlds, edits, or any machine but the M2. There the limits may bind.
- **An invalid first count, kept on record.** The first runs also showed no refusals, but the tool does not record warnings, so it
  could not have shown any. The counts above come from a repeat with a marker that had to appear.

## 41. One look, and one tracer · 25 December

**Shared shadows, receivers during planning, one look.** Each row adds to the one above; single runs, budgets on, seconds from nothing to finished:

| | Gallery | Hall |
|---|---|---|
| Rays between surfaces shared (section 39) | 39.5–41.1 | 44.7–45.5 |
| Helpers also cast the shadows of lamps | 39.7 | 44.4 |
| The solve builds its receivers while a helper plans it | 38.4 | 45.1 |
| All paths are traced before the light is reconstructed, once | 34.0 | 41.6 |

- The first two are within the spread between runs. Only the last clearly shows.
- **Why one look.** A solve used to show its light at a quarter of the paths, then at all of them. On the GPU the paths take less time than
  that first reconstruction, so it cost more than it showed. Where no GPU traced the pilots, both looks stay. A test finds the same field
  and flux, to the last bit, with one look and with two.

**The same solve did not give the same light twice.** Unchanged code gave a worst error of 26.560302 in one run and 26.560301 in the next.
Blocks of paths went to whoever was free, and the GPU rounds to 32 bits where the CPU has 64. For a picture that is nothing. Repair takes
away the light of single old paths, and what it takes away must be what was put in.

- **Now the GPU gets every block while it is there**, also while its kernels still compile. The CPU traces only what the GPU gives back,
  and that depends on the path alone. It costs no time that shows: 33.9 s for the gallery, 41.9 s for the Hall.
- **Equal reports were not equal light.** Two runs then reported the same accuracy, digit for digit, and we nearly stopped there. The
  Hall's pictures still differed, in 13 % of their pixels. So we compared the light itself: a checksum of the solved field in two runs of
  each World.
- **A hole in the rule.** Workers know the plan before the solve can hand the GPU its tracer, and could start before the GPU was
  announced. Its place is now held from the first moment.
- **What two runs give now.** The finished light has the same checksums in both Worlds, and the settled pictures are identical to the byte.
  Unsettled pictures of the Hall differ, because the view is still refining when they are taken.
- **First light still differs between runs, and may.** Its random numbers come from a key of the session. Repair never touches it.
- **What went wrong on the way.** A block that a leaving worker gave back was offered to that worker again, for ever; an existing test hung
  for nine minutes. What the GPU gives back and what a worker gives back are now two lists.
- **What can still mix them.** If the GPU is lost midway, or there is no memory for blocks ahead, the CPU traces some of the rest. Such a
  solve must be recognised by repair, and refused.

**Does a path come out the same when traced alone?** The parity check now also traces every root again and compares all its words, with no
tolerance: 65,536 roots in the small World and 98,304 in the gallery.

| Traced again | Small World | Gallery |
|---|---|---|
| In another order, three blocks at a time: differ | 0 | 0 |
| With one more object of 0.05 m: changed / named by their notes | 26 / 16,929 | 0 / 1,017 |
| With one more object of 0.4 m | 910 / 50,359 | 3 / 23,285 |
| With one more object of 1.5 m | 6,254 / 13,298 | 22 / 6,498 |
| Changed without being named, in any of them | 0 | 0 |

- The new object comes first in the packed World, so every number after it shifts. Paths that it does not touch keep every bit.
- A path is named only when its note before **and** after the change names it, since taking the object away again has to find it too.
- **Not tested yet:** objects that move or change their material, glass, and lamps. The gallery's few changed paths are weak evidence;
  the small World's thousands carry the result.

## 42. A crumb of a cell, a sky in two halves, and a report that looks away · 25 December

**Changed.** Cells and paths are now budgeted by area in every World. Two things had to be right first.

**A crumb of a cell cost the Hall 8 s.** With cells by area, dividing its floor left one piece of a few millionths of a square millimetre, no
more than rounding makes. That one piece failed the check that lets D1 read the floor quickly, so all of it took the slow route. A
piece now has to be larger than 16 times what rounding can make of it. Hall 57.0 → 49.8 s, with 65,400 cells where it had 24,644, most
of them half as wide. Goals missed: 1,326 of 18,432 → 886 of 27,678. The gallery is as before.

**Why a brighter sky took 41 s.** The light kept from the last solve can be scaled by one factor for each source. An edit of the sky
brightens the upper half by 1.5 and leaves the ground as it was, so no single factor fits, and everything was traced again. Sky and ground are
now two sources. The horizon falls between two rows of both tables, so nothing is lost: the halves add up to the whole exactly.

| Gallery, seconds | One sky | Two halves |
| --- | ---: | ---: |
| Cold | 33.9 | 35.9 |
| Sky 1.5 times brighter | 40.9–43.3 | 9.8 |

**What it broke, and what noticed.** Total light agreed to 0.15 % and fewer goals were missed, but the walls had turned blotchy. Only the
picture showed it. Gathering draws the bright halo of a sky separately, and what counts as halo was measured on the upper half. For the
ground that half is black, so all of its light was halo, drawn a few rays at a time. The threshold now comes from the half
that has light, and the walls are smoother than before the split. The accuracy report gave the same figures, to the
last digit, for the blotchy walls and the clean ones: **it does not see the noise of gathering**. That belongs to D5.

**A test that failed by chance.** Two materials got new random names each run, and names seed the paths. Over 60 seeds a pair of results
differs by 1.8 %, so its limit of 5 % fails about once in 200 runs. The names are now fixed and the limit is unchanged.

## 43. An edit that leaves most of the light alone · `7bece0662` and the commit after it, 25 December

> **Corrected in section 52:** a design no longer serves another World. It changed the finished light, not only its noise.

**Changed.** An edit used to rename every cell, plan everything anew and draw new random numbers. Now cells keep their names, and an edit that
touches neither a light nor anything that throws light keeps the design: how many paths each light gets, where they aim, which cells are split.

| Seconds until the finished light | Gallery, object moved | Undone | Hall, column moved | Undone |
| --- | ---: | ---: | ---: | ---: |
| Names kept | 31.4 | 31.1 | 43.3 | 41.6 |
| Design kept too | 25.6 | 25.2 | – | – |
| And commits, reads and display points | 23.6–23.8 | 23.4–23.6 | 29.5 | 29.3 |

- **An undo gives the light back.** All numbers of the accuracy report are the same as before the edit, also those of gathered light. A test compares
  the light of each source bit for bit. Gathering had drawn from the number of the revision and the place of a cell in the list; it now draws from
  the cell's name. The pictures still differ a little (rms 0.38 of 255), since the view draws new noise for every revision.
- **Is the kept design as good?** Any design gives the same light on average. After the move the gallery misses 891 of 38,994 goals for cells,
  before it 982 of 39,342. **A known weakness:** when an object that shaded a glass or a mirror goes away, the design does not know the light that
  now gets there. That costs noise and no bias. D5 has to notice it.
- **What it costs.** With no pilots to wait for, there is no first look either: light comes after 23 s, where the first look came after 9 s. Fine if
  the whole edit gets fast, and not before. This is still open.
- **Memory that nobody counted.** The design was listed as a cache but never charged. Listing says only that something may be evicted. A test that asked
  for the bytes found it.

**Rounding refused whole solves.** A flat mirror had an edge of 1e-17 m where the arithmetic did not cancel. For some seeds an aim at it could not be
turned back, and the solve ended without light: 6 of 60 before, 0 of 60 after. Thickness below a nanometre is now zero.

**The bench measured nothing, twice.** After an edit it took the old light for the new, so the Hall seemed to need 0.3 s. And the Hall ignored
two options, moved objects and a brighter sky, without a word. Its "sky, 15.8 s" was a lamp being switched back. Unknown objects are now an error.

**Where the time went that is gone now.** Every commit wrote out the whole scene again to compare it with itself (0.8 s). Every read of a cell was copied
twice (0.7 s). Display points that an edit had made stale were cast by one thread while the others stood idle (2 s).

## 44. Trace only what an edit touches, and wait for nothing · `b002bdc30`, `b099d286e` and the commit after them, 25 December

**Changed.** (1) Every path keeps a note of where it went, 8 bytes, and what it left behind. After an edit, only the paths whose note meets a changed box
are traced again. (2) A solve starts once light is exchanged, before it is shown. (3) Work after tracing overlaps, and the thread goes to whoever
is awaited most: first light, then the display of indirect light, then the full solve.

| Gallery, 16 GB M2, seconds after the edit | Before | Paths kept | And this commit |
| --- | ---: | ---: | ---: |
| Cold, first picture | 17.6 | 13.2 | 11.9–12.3 |
| Cold, finished | 35–36 | 35.7 | 34.1–35.4 |
| Moved, indirect light shown | – | about 5 | 5.5 |
| Moved, finished | 23.5 | 22.4 | 20.4–20.6 |
| Undone, finished | 23.5 | 22.3 | 20.1–20.5 |

- **Repair is exact, not merely as good.** On the GPU bench every repaired block is bit for bit that of a fresh trace, for seven edits: 27,295 of 32,768
  paths stay when a box is set in empty air, none when a glass moves. With the notes deliberately ignored four of the seven fail, so the check can fail.
  A moved object in the gallery keeps 96 % of its 917,504 paths. They take 146 MB, which the ledger may take back.
- **And yet it saved one second.** Tracing was no longer the cost; placing the light on cells was. Repairing the sums themselves is the next step there.
- **The app threw away good light after each edit, for 1.5 s.** Until new light comes, a solid glass is drawn with a stand-in material. A thin pane's
  stand-in names the real material, a solid's did not. So the World seemed to be repainted, the exchange that was just solved did not
  count, and it was solved again. All threads were idle meanwhile, which is how it was found.
- **One smoothing operator, not two.** The wide one for skies is the narrow one with conductances times 16. That is exact in binary, so it is derived.

**Four faults of ours, found on the way.**

- **Two solves in one scratch buffer.** Overlapping the reconstruction of cells with that of glossy receivers made two lanes of one operator take turns
  in one buffer. The residual check caught it and refused the light in two runs of five. It would have been easy to call the test flaky and rerun it. Every
  lane now has its own buffer, and a test solves two in turns.
- **A display that never came.** A caustic solve could stop the display of the same light in the moment between asking whether it was idle and
  starting. Nobody asked for the display again; one live run had none for 35 s. It now starts again after the solve.
- **The ledger believed an order that was gone.** It charged the table of glossy light as if the field were not there yet. Once both were made at the same
  time, memory went over the limit unasked. A test of a tight budget found it. The table now asks for room beside the field.
- **Fair sharing was slow for everyone who was looking.** With equal turns the display of an edit came after 11 s instead of 5, though the solve
  ended no sooner for it.

**The profile lied about idling.** It gave 35–80 % idle time during tracing. The samples were counted for the time before them instead of after, and a pause
of microseconds lasts until the next sample, 4 ms later. A counter in the code itself found 5–10 %.

## 45. Room that grows, and surfaces that need no second solve · 25 December

**Changed.** (1) The memory budget is no longer fixed. It grows to twice the most that was ever asked for, and halves, never below the 1.25 GiB start,
when the GPU runs out of memory or frames stay late. (2) A solve keeps the finished light of every surface. After an edit only surfaces whose cells or incoming
light changed are smoothed again. (3) The bench can build a World of several galleries in a row.

| Four galleries, 16 GB M2, seconds | 1 GiB, fixed | Elastic | Elastic, surfaces kept |
| --- | ---: | ---: | ---: |
| Cold, finished | 77–83, one run never | 75.8 | 76.3 |
| Moved, finished | 71.3, glossy light withheld | 42.8 | 40.9 |
| Undone, finished | not finished in 200 | 42.8 | 39.8 |

- **Section 40 was right about one gallery only.** There more memory gains nothing, still. With four, 1 GiB refused the design that an edit wants to
  keep, and withheld glossy light. The limit cost a correct picture, not just time.
- **A fallback nobody hears of.** In one run at 1 GiB the GPU was given up without a word, and one CPU thread traced for over 100 s. A refused reservation is
  the likely cause, but four later runs did not repeat it. The reason for giving up the GPU should be reported.
- **Smoothing is independent for each surface, but the solver did not know.** It ran four steps over all surfaces, one after another. Now each surface takes its
  four steps alone. The numbers are the same, and a digest of a surface's cells and light tells whether it must be solved at all. After a move 9,000 of 94,000 cells
  are; after an undo none, because two solves are kept.
- **Most of the cost was not the solving.** The first version saved 1 s: hashing 645 lanes and putting them together cost as much as it saved. Reading each lane
  once and leaving out an unused field gave another 1–3 s.
- **An edit still costs twice as much in four galleries as in one** (40.9 s against 20.7). The rest is spread over ten stages of 1–5 s, each of which does the whole World again.

## 46. What an edit of light does not change · `3be8c5e4d` and the commit after it, 25 December

> **Corrected in section 52:** times of moves are those of designs kept too freely.

**Changed.** (1) A block of paths that no edit touched is taken whole, and reading light skips the covariance that nobody reads. (2) Light that is only rescaled is
shown once, not at every milestone. (3) The cells, and the areas that cells share with patches, are kept while neither changes. (4) A design serves other strengths of
its lights, and two designs are kept. (5) A GPU helper plans the design after any edit that needs a new one, not only in a fresh World.

| One gallery, 16 GB M2, seconds until finished | Before | After |
| --- | ---: | ---: |
| Lamp at half | 8.7–9.0 | 4.7–4.9 |
| Sky half as bright again | 10.1 | 6.0 |
| Another hour | 36.7 | 22.4 |
| Bench moved | 20.5 | 17.9 |
| Bench moved beside a lamp at half | about 28, not measured | 18.4 |
| Hour, move and lamp undone | about 28, not measured | 16.0 |

Four galleries: a move takes 36.2 s, before 40.9.

- **The lamp was finished twice.** The light of a dimmed lamp is the old light rescaled. It was still delivered in two milestones, both the same, and each time with cells
  and shared areas built anew.
- **One helper stood idle for want of a condition.** After a change of hour the old light was still kept, so the host assumed that its design might serve, and planned on one
  CPU thread. It now asks whether that light answers.
- **The design forgot by strength.** Its key holds the lights whole, so an object moved after a lamp was dimmed paid for pilots again. The paths and aims do not
  depend on strength; only the accuracy targets do, and these are scaled. Keeping the plan of the rescaled light instead would have lost the aims.
- **A journey that undoes more than it says.** Each step of the timeline starts from the first World, so "move after hour" also turned the clock back. That looked like
  a slower move (27.9 s) and was the missing second design.
- **History leaves no trace.** After six edits, undo and move have the same accuracy reports as right after the first solve; lamp and sky pictures are identical to the pixel.
- The targets are 2–3 s for a lamp and 5 s for the sky. Of the lamp's 4.7 s, light exchanged between surfaces takes 0.8, its display 1.6 and the last picture 0.8.

## 47. Large Worlds and the 4 GB of JavaScript · 25 December

> **Corrected in section 52:** times and memory at eight galleries have changed.

**Question.** What happens past four galleries, now that budgets grow? The page and its workers share about 4 GB of JavaScript objects on any machine, however
much memory it has, and the memory ledger does not see them.

**Found.** Eight galleries crashed the page, with the cell limit as it always was. The planner alone held 2.5 GB.

**Changed.** (1) The planner keeps one shared object for "no light here" instead of one for every light, region and channel, and no longer keeps a record per accuracy
target that only a test read. (2) A recipe is named by a 128-bit digest instead of a text of up to a megabyte that every plan repeated. (3) A helper leaves after planning
and is replaced, because a worker gives its memory back only so. (4) The controller no longer refuses a solve by a fixed 1 GiB that nobody had stated.

| Galleries, 16 GB M2 | Cold | Move | Peak JavaScript, used / reserved |
| ---: | ---: | ---: | ---: |
| 1 | 33.8 s | 18.1 s | 1.5 / 1.8 GB |
| 8, before | crashed | – | – |
| 8, after | 140–143 s | 77–78 s | 3.3 / 3.8 GB |
| 12 and 16 | refused | – | 2.8 / 3.0 GB |

- **Eight galleries is the edge.** 0.2 GB of 4 is left. Next come the scene worker's messages from helpers (280 MB) and accuracy targets (170 MB).
- **A limit that must stay.** Twelve and sixteen galleries need more cells than the limit of 131,072 allows. Letting that limit grow with the World, as the budgets do, turned
  a clean refusal into a crash at 105 and 139 s, so it was taken back. Refused Worlds keep their ordinary light and say `receiver-leaf-budget-exceeded`. To go
  further, cells must move from objects into typed arrays, which are not part of the 4 GB.
- **An unchanged checksum that looked wrong.** The digest changes the names that seed random numbers, yet the gallery's accuracy report stayed the same to the last digit. The
  page did run the digest: its budgeted paths are seeded by light, replicate and target only, so that repair can replay them.
- **Two tests that one draw could fail.** The CPU reference paths do take their seeds from those names, and two tests of a single draw then missed their bounds (5.05 % against 5 %; 4 standard errors
  estimated from two replicates). Over 240 other seeds the mean flux is 0.12 % from the analytic value, 1.1 standard errors. Both tests now draw four times as many paths; their bounds are unchanged.
- **More helpers do not help this machine.** Three, four and five helpers gave 33.1, 34.7 and 35.6 s cold and 18.5, 20.0 and 20.9 s for a move, against 33.5 and 17.9 with two.
- **Left as it is.** The first display holds the scene thread for 13–18 s of a cold solve. Letting the solve in would save at most 3 s and show indirect light about 3 s later.

## 48. A caster out of sight, or missed? · 25 December

> **Corrected in section 52:** no caster is called dark any more.

**Question.** `missing-sampled-strata` was raised for every light and glass, mirror or metal object of which too little was seen. A lamp and a pane in another room raised it for ever.

**Changed.** Production knows how many paths it aimed at each object. If at least 300 did and none carried any light, then with 95 % confidence less than 3 in that number would:
the object is dark for that light, and the report says below which share. All other cases are judged as before, now by production's paths rather than the pilot's.

| World | Pairs of light and caster | Dark | Seen by too few paths | Enough |
| --- | ---: | ---: | ---: | ---: |
| Gallery | 70 | 12 | 57 | 1 |
| Hall | 96 | 30 | 66 | 0 |

- **The first version claimed too much.** It asked which caster a path met *first*, and called 33 pairs dark, among them the sky and every glass exhibit. Daylight reaches those through a pane, and
  the pane came first. A path is now also counted for what it aimed at.
- The status is still `missing-sampled-strata` in both Worlds, and now for true: in most pairs a single path brings over 1 % of the light in some replicate.
- **Peaks do not meet their goals.** 42 of 63 peaks in the gallery miss them. This changes no path and no light; it only names what is missing.

## 49. What to keep when there is no room, and what losing it costs · 25 December

> **Corrected in section 52:** with correct designs an edit without caches takes 30–34 s.

**Changed.** (1) A cache that finds no room may now take the place of caches that save less time for their bytes. If those are not enough it is refused, and nothing goes. Before, it was always
refused, however little the others were worth. (2) When the GPU leaves paths to the workers, the report says why (`gpu-paths-refused:…`). Before, it was only slower.

**Tested live.** Every cache was thrown away before each edit, one gallery, 16 GB M2.

| Edit | With caches | Without | Finished picture |
| --- | ---: | ---: | --- |
| Bench moved | 17.8 s | 28.4 s | the same to the byte |
| Undo | 16.7 s | 28.2 s | the same to the byte |
| Lamp at half | 4.8 s | 23.9 s | 5 % of pixels differ, by at most 2 of 255 |
| Sky half as bright again | 6.0 s | 24.1 s | 5 % of pixels differ, by at most 2 of 255 |

- **Losing a cache costs time and not light.** For the lamp, 15,159 values are brighter and 15,084 darker, and the mean moves by 2 millionths. The accuracy targets are the same. Why single
  pixels differ was not looked into; light rescaled and light summed anew need not round alike.
- **Why a new design gives the same picture.** After a move without caches the pilots run again and judge other targets (985 missed instead of 891), but the counts of paths are powers of two and came out the
  same. That is likely, not certain: another design may aim otherwise, and then the noise differs while the expected light does not.
- **A first attempt tested nothing for lamps.** Edits of light do not install the scene, where the caches were thrown away. The log of what went showed it.
- **Helpers stay at two on every machine.** More of them are no faster on the M2 (section 47). A machine with more cores might gain, but has the same 4 GB for JavaScript, which eight galleries already
  fill. It has to be measured there first.

## 50. What more paths buy · 25 December

> **Corrected in section 52:** seeds were shared, so the errors in the table and "halves with each doubling" do not hold.

**Question.** Which quality levels are worth having? Cells stay at 12.5 cm, since finer ones do not fit the cell limit. One gallery, 16 GB M2, one run each.

| Paths for each light and replicate | Cold | Move | Peak JavaScript | Worst error of a peak | Peaks missing their goal | Picture against four times the paths |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 8,192 | 32.1 s | 17.3 s | 1.4 GB | 1,241 | 48 of 63 | 0.86 of 255 |
| 16,384 (used) | 33.8 s | 18.1 s | 1.5 GB | 620 | 42 | 0.66 |
| 32,768 | 39.5 s | 20.5 s | 1.5 GB | 310 | 43 | 0.55 |
| 65,536 | 43.6 s | 22.7 s | 1.6 GB | 155 | 37 | – |

- **Paths are no longer what a solve waits for.** Four times as many take 29 % longer. Half as many save 5 %, so there is no point in a lower level for speed.
- **The usual count is enough for this picture:** root mean square 0.66 of 255 from the best one. That flatters it a little, because the best one contains the same paths. The largest differences, up to 35 of 255, are at few pixels.
- **More paths alone do not reach the goals of the peaks.** The worst error halves with each doubling, and still 37 of 63 miss.
- **No levels were added.** Nobody can choose one yet, and no stronger machine has run any of this. `rootsPerReplicate` is the one number that a level would set.

## 51. Moving a glass, and undoing it · 25 December

> **Corrected in section 52:** a design now belongs to one World, and an edit has a first look again.

**Found.** A moved glass orb took 29.6 s, and undoing that 33.5 s, although the design from before was still kept. Its key named the material of the glass by an id that is
new each time the object is built. **Changed:** a material is named by the place where it is used. The undo now takes 23.8 s and ends in the same light as the undo of a bench.

- Moving a glass still needs new pilots (30 s): the light it throws lands elsewhere, and cells split around the old place would fit badly.
- **No first look where a design is kept.** A new look at caustics after 6 s instead of 17 s would delay the finished light from 17.8 s to 26–28 s, because its display takes the scene thread. The comment in the code said that
  both come at about the same time. That was wrong. It is a choice between early and finished, and is left as it was for the owner to judge.

## 52. What an independent review found · `ba45c3fef`, `43a83c321`, `1e6d051cd` and the commits after them, 25 December

**Question.** Someone else read all of it. Six findings blocked the merge, and all six were right.

**Light that was wrong.**

- **A kept design changed the light.** Section 43 said that any design gives the same light on average, so a bad fit costs noise only. That holds for paths, not for cells and accuracy goals.
  Take away an object that shaded a glass, and the old cells flatten the new caustic. A design now belongs to one World exactly. What carries over is where paths aim, which pilots check.
- **Random streams were not independent.** The seed of a path was read from the text of a digest, which starts with the length of the name. So the first of its two words said only how long the name was.
  Reported errors assume independent draws, so the accuracy numbers since path budgets (section 36) rested on it. Both words now come from the digest. Over 36 seeds the scatter is 1.07 ± 0.12 of
  the reported error, for traced and for gathered light.
- **A lit glass was called dark.** The rule of section 48 counted traced paths and forgot that much light is gathered instead. It is withdrawn.
- **The GPU aimed at one box and weighed another.** A tolerance let a launch count as inside a pane it had missed. Invisible in the gallery: totals agreed, and so did CPU and GPU within noise. With panes
  0.5 mm apart at 1 km from the origin the sun came out 8 % low (13.6 standard errors) and a lamp 17 %. Only the share *entering the panes* shows it.

**Work and memory without an owner.** A cancelled plan freed its memory while its worker went on, and its late end could stop the next plan. Plans, sky tables and failed evictions were not in the ledger, or wrongly.
A plan now owns its worker, and cancelling ends both. 30 edits at random moments: a solve stops after 4.3 ms, 12.8 ms at p95.

**What correctness costs.** An edit plans again.

| Seconds until finished, 16 GB M2 | Kept too freely | Correct |
| --- | ---: | ---: |
| Gallery, move | 18 | 25–31, first look at 7 |
| Hall, move | 26.4 | 45.8 |
| 4 galleries, move | 36–41 | 57–60 |
| 8 galleries, move | 77–78 | 114 |

**And it brought the crash back.** At eight galleries a move ended the page in most runs.

- **Most of the memory was garbage.** The scene worker used 2.4 GB and held 0.7–0.9. Each worker clears up by its own measure and does not know that all share 4 GB.
- **Accuracy goals were 98 MB of text** at four galleries, copied at each step between threads. As bytes they are not part of the 4 GB. Reserved: 3.9 GB, still too close.
- **Small arrays cost more than their contents.** Each row of shadow samples was four of them. One buffer now holds a block of rows: 3.8 GB.
- **One helper instead of two** in a World this large: 2.9 GB, and no slower (142 s cold and 114 s for a move, against 144 and 118).

**Lessons.** An average over all light hides an error at one pane. An error bar is worth what its random numbers are worth. And a cache that is "only a hint" must be shown to be one.

## 53. A World nobody has solved, from the first second · `fa81539bb` to `7a0104c5d`, 25 December

**Question.** What does a World wait for that has no kept light, no kept plan and no kept receivers? All times from the request, one gallery, 16 GB M2.

| Seconds, cold | First light | Finished |
| --- | ---: | ---: |
| Merged in WS9–10 | 10.5–11.4 | 32.6–35.2 |
| GPU casts the bounce, shadow and display rays | 8.0 | 27.2–27.6 |
| One cell for each patch with nothing in front of it | 8.0 | 25.1–25.3 |
| GPU names the backs of walls | 8.0 | 24.2 |
| Receivers built while the sky is on its way | 7.2 | 22.6–23.1 |
| Aerial table beside the sky field | **6.7–7.0** | **22.2–22.7** |

Larger Worlds gained more: four galleries 77 to 59 s, the Hall 59 to 43 s.

**What helped.**

- **A third of the cells could never see light.** 21,780 of 62,982 lay on faces with the whole World behind them: the underside of the slab, the outside of outer walls. The plane of a face and the box around the World prove it. No Rooms
  needed to be known. They have one cell for each patch now. The accuracy report is the same to the last digit.
- **Two seconds of nothing.** Page, scene worker and helpers all waited for the sky, although receivers depend on geometry alone. All three sets are now built meanwhile, the last in moments when the thread has nothing else to do.
- **Rays that hit a wall from behind** went back to JavaScript, 486,000 of 5.9 million. The GPU now answers them. My first version trusted one ray, and 47 of 901,632 points then differed for sure: 32-bit rays slip
  through the edge between two triangles. A second ray, shifted by some 40 µm, has to agree, or JavaScript decides. Five points are left, with a limit of 18.
- **Adding up 5.9 million display rays** took a generic loop with a table for each point. The plain case has its own now, bit for bit the same over 41 displays.

**What did not.**

- **Three or four helpers instead of two:** 0.3 s less, and first light up to 0.4 s later. What is left is serial work of one thread.
- **Reusing the paths of the first look:** they are 3 % of the paths of the solve. Cold, that saves nothing worth having.
- **Building the diffuse operator once:** it is built twice because glass colours one of them. Not a duplicate.

**Corrected.** I had reported 31.0 s for a cold World once the GPU cast the rays. It was 33.9 s.

**Lesson.** Every step so far was cold work found by asking who waits for whom, not by making the longest part faster.

## 54. A World that comes back · `3d2b981b8`, 25 December

**Question.** Undo returns to light that was finished once. Can it have exactly that light again?

**Changed.** Light is kept by what the World *is*, not by when it was accepted: every object, mesh, place, material and source by content. The last three lights stay, with their receivers, while memory allows.

| Seconds until finished | Before | Now |
| --- | ---: | ---: |
| Undo of a move | 16.5 | **4.8–5.0**, first light at 2.8–3.0 |
| Move, for comparison | 25.4 | 17.2–17.7 |

- The undone World equals the first solve cell by cell, bit for bit. A test holds it to that.
- **Kept state, not speed.** None of it helps a World seen for the first time. Two Worlds take 1.46 GB of buffers in the worker, against 1.16 GB for one. All of it can go when room is needed.
- Letting go of light did not free its receivers at first: the cache still held them. Memory that is given back has to be measured, not assumed.
- 1.3 s of the rest is the diffuse solve, whose state for that World was also known. Its memory is not in the shared ledger, so keeping it is a decision and not a detail.

## 55. What is left of a cold World, and what new numbers could take from it · 25 December

**Question.** The two briefs propose a new receiver representation and new path estimators. How much of 22.2 s can each reach?

| Critical path, cold | Seconds | Who could shorten it |
| --- | ---: | --- |
| Loading the World, its sky | 2.6 | neither brief |
| First diffuse solve | 1.4 | neither |
| First look at caustics | 2.6 | both |
| Showing it, and the diffuse display | 2.8 | neither |
| Receivers, rebuilt with the split cells | 1.3 | A |
| Paths | 4.4 | B, and A by summing on the GPU |
| Reconstruction | 5.1 | A |
| Light on patches, last diffuse solve | 0.8 | A |
| Last display | 1.2 | neither |

- **Free paths would still leave 17.8 s.** A better estimator buys accuracy. It buys time only together with a representation that keeps up.
- **Leaving out pilots saves less than it seems.** They run beside the first look and its display. On the critical path they are about 0.4 s cold and at most 1.4 s of a move.
- **5.2 s belong to neither brief:** World and sky, first diffuse solve, last display. Below 10 s, all caustics have to fit into what is left.
- **Four of seven sources bring 0.04 % of the light and take 57 % of the paths.** Without them a cold World is 5.0 s faster. Nothing was changed: that is a rule about accuracy. Fewer paths for them, by their
  known strength, would keep the mean right.
- **A move builds its receivers three times, 3.7 s,** for one object that changed. Kept for each object, most of that would go. That comes from knowing what a World is made of, not from numerics.

The whole assessment: [findings](briefs/c-findings-from-production.md).

## Tried and rejected

- Sampling panes by area instead of solid angle: noisy close to a pane.
- Resampling sky directions (RIS): no gain.
- One radius three times wider for all light: keeps only 57–72 % of caustic peaks.
- Keeping a design across edits that throw no light: fast, and wrong once something is uncovered.
- Calling a caster dark after 300 paths without light: blind to gathered light.
- Trusting one 32-bit ray to name the back of a wall: it slips through edges between triangles.
- More than two helpers on the M2: the serial part decides.
