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
fall from 15 to 1. All grain left is ordinary light. Longest step 43.9 ms against the 32 ms limit, from
sorting every cell id in one go when the raw field is read; the order was never used, so the sort is gone.

## 7. Ordinary light: lamps found, light averaged the same way · picture pending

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

## Tried and rejected

- Sampling panes by area instead of solid angle: noisy close to a pane.
- Resampling sky directions (RIS): no gain.
- One radius three times wider for all light: keeps only 57–72 % of caustic peaks.
