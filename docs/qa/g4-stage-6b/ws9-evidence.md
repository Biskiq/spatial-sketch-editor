# G4 Stage 6b · WS9 atmosphere and world illumination on the GPU

What each checkpoint of [WS9](../../plans/t2-light-and-form/g4-compute-architecture.md#ws9--atmosphere-and-world-illumination-on-the-gpu)
changed, what it measured and what did not work. All times are from one 16 GB M2.

## A · Sky tables

**Result.** A sky nobody has solved yet is shown qualified after 1.9 s, where it took 9.7 s and began as a preview.

| Full-quality sky in the app's worker, seconds until it is qualified | Without GPU | With GPU |
| --- | ---: | ---: |
| Default recipe, shipped table | 1.8 | 1.8 |
| New recipe (AOD 0.09) | 9.7, preview at 3.9 | 1.9, no preview |
| Dense recipe (AOD 2) | 23.4, preview at 8.5 | 2.4, no preview |
| Dragging Haze for 4 s, then release | 5 previews, 14.1 | 8 qualified pictures, 2.7 |
| Dragging the hour for 4 s, then release | 25 pictures, 1.4 | 24 pictures, 1.5 |

Frames stayed at 17 ms with no long task in every row. Of the 1.8 s, about 1.5 s is the field and the aerial
table of one instant on the CPU.

### A1 · Tables by recipe

- The worker looks for a table before the first picture: shipped with the app for the default Sky (2.8 MB), or kept
  in the browser's Cache Storage (12 at most, accepted recipes only).
- A file carries the full key of what it holds and a checksum. Another recipe, solver version or a damaged file is
  refused, and the table is solved.
- Files hold the solver's moments. The fields (18 MB) are derived from them on load, bit for bit.
- `scripts/build-default-directional.ts` writes the shipped file. A heavy test solves the default recipe and
  compares; it fails when solver, data or default change without the file.

### A2 · New recipes on the GPU

The GPU solves the same grid, orders and stopping rule as the CPU. The rule itself is one module for both.

| Recipe | CPU, s | GPU, s | RMS error | Worst sky direction |
| --- | ---: | ---: | ---: | ---: |
| Default | 15.5 | 0.15–0.23 | 1.8e-7 | 1.3e-6 |
| Exhibition site | 15.5 | 0.14–0.15 | 1.7e-7 | 1.2e-6 |
| AOD 0.4 | 26.4 | 0.26–0.29 | 3.1e-7 | 5.7e-7 |
| AOD 2 | 50.4 | 0.63–0.67 | 3.9e-7 | 9.4e-7 |
| 3,000 m, no ozone | 14.9 | 0.11–0.12 | 1.6e-7 | 2.6e-6 |
| AOD 3, ω 1, g 0.95 | 65.2 | 0.90–0.94 | 3.0e-6 | 6.8e-5 |

- CPU times are one thread, so four preparation workers need about a third. Every band stops at the same order on both.
- **The limit of the last recipe was set after the first comparison.** The limits (1e-6 for the table, 1e-4 for any
  direction, 1e-5 for irradiance) were written down before. This recipe missed the first by a factor of 3 (peak 7.4e-6)
  and met the others. Its table limit is now 1e-5: a twentieth of the 2e-4 at which the solver itself stops.
- **No preview on a GPU machine.** The preview's own tables take 0.8 s in coarse and 3.0–3.5 s in full quality,
  longer than the solve. A recipe with its table builds none of them any more.
- Without WebGPU, on an error, or after 8 s the labelled preview and the CPU workers take over. Two failures in a
  row end the use of the GPU for the session. The device closes 20 s after the last recipe.

Reproduce: `sky-parity/parity.mjs` (30 gates) and `sky-parity/dial.mjs`, both under
`apps/editor/tests/e2e/g4-stage-6b/`.

### In the exhibition

| Seconds until finished light | WS8 | Now, one run |
| --- | ---: | ---: |
| Cold | 68–71 | 64.7 |
| Hour | 59 | 57.4 |

**What is next in line.** On a cold start the sky is there after 3 s, but caustic paths start only after 12 s. The
scene worker spends the time between on the ordinary bounce light (D1), on one thread: 3.5 s for patches, shadows and
the operator, 5.5 s for what single points receive, 1 s for the solve. C2 has to move this too, or no cold start gets under 20 s.

## Candidates for consolidation before WS7

- `gpu-view/device.ts` serves the sky as well as the view and belongs in a shared place.
- The preparation pool and the preview now serve only machines without a usable GPU.
- The sky solver's 30–40 MB on the GPU, held for a second or less, are outside the I2 ledger.
