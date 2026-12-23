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

## 5. Wider smoothing for skylight only · picture pending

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

## Tried and rejected

- Sampling panes by area instead of solid angle: noisy close to a pane.
- Resampling sky directions (RIS): no gain.
- One radius three times wider for all light: keeps only 57–72 % of caustic peaks.
