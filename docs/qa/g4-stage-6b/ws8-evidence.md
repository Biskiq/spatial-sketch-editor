# G4 Stage 6b · WS8 spectral transport, U receivers and the 0.125 m base

**Pull request:** #638, branch `feat/g4-stage-6b-ws8-spectral`, on top of the landed WS6 kernel.
Independent acceptance is required before merge.

This is the record of what WS8 changed, why, what each step measured and what did not work.
Contracts live in [the programme](../../plans/t2-light-and-form/g4-programme.md),
[transport](../../plans/t2-light-and-form/transport.md) and
[the spectral contract](../../plans/t2-light-and-form/ws8-spectral-contract.md).
All times are from one 16 GB M2. "Hall" is the exhibition room bench at 0.125 m; "exhibition"
is the mounted editor scene.

## What ships

1. **Spectral-first transport.** Every caustic path carries eight coupled wavelengths, and light
   is stored as three signed dual-Rec.709 lanes. RGB remains only as the labelled `rgb-control`.
2. **U receivers.** Glossy-coat and cloth receivers, which is nearly every exhibition surface,
   keep incident light as exact moments per lit cell and source. Behind dispersive glass they also
   keep twelve wavelength bands.
3. **Regular 0.125 m receiver base** over the whole exhibition, inside the existing memory policy.
4. **Exact finite cylinders** beside exact spheres, one shape contract for drawing, tracing,
   contact and glass.
5. **Reciprocal partial metals** and tabulated Schlick albedo.

## Derivations

**Coupled wavelengths.** One root draws a wavelength and carries seven more at equal spacing,
each weighted `W·w_k(λ)/(8·pdf)`. The estimate stays unbiased because every node is uniform on
380–780 nm by itself. Relative per-root variance of the three lanes falls from 6.35/4.14/4.60 to
0.0004/0.0007/0.0023, so a spectral root is as good as an RGB one.

**U moments.** A coupled diffuse response factors as `f(ωi, ωo, λ) = c(λ)·I(ωi)·O(ωo)`, so
the cell needs only `Σ W·w_k·c·I`, its power and its covariance; the view factor is applied when
the eye arrives. No direction is stored and nothing is approximated. Cloth does not factor and
keeps its deposits. The covariance is over roots, misses included, not over landings: a root that
lands twice in one cell is one sample.

**Bands behind glass.** An eye path behind dispersive glass carries one wavelength and cannot read
an RGB sum. The dual basis is constant except at 480–510 and 570–600 nm, so only there are the
bands narrow. Eight bands left a 2.6 % colour error under strongly tinted glass; twelve leave
0.67 % (cloth 0.50 %).

**Partial metals.** The diffuse part is scaled by `(1 − metalness)` once and coupled as
`share·A·(1−E(ωi))(1−E(ωo)) / (π(1−Ē))`. This is symmetric in the two directions. The earlier form
was not: swapping them changed the answer by up to a factor of 1.164. Adapted from the scattering
study at `6b5e46438`.

**Schlick albedo.** `E(ω) = F0·scale + bias` from two tables replaces 32 samples a bounce.
Worst error 0.0729 → 0.0027; 10.2 → 1.2 µs an evaluation.

**Cylinder.** The solid is the overlap of an interval between its two cap planes and an interval inside
its infinite side. Entry and exit are the later start and the earlier end, each naming its part, so a
ray cannot slip between cap and side. Level rays bend by `2(asin b − asin(b/n))` to 12 digits, and each colour of
a Cauchy glass follows its own index to the same precision, through cylinder and sphere alike.

**Regular cells.** A fully covered rectangle is its own support, so only irregular cells need an
explicit index. Links, neighbours and components match the explicit builder bit for bit.

**Root fingerprints.** A traced root used to be written as canonical text, hashed, and hashed twice
more. A typed 128-bit fingerprint reads numbers as IEEE-754 words and text as code units, with a tag
and a length per value. Digests are session identities and are not persisted. Root digest v3, block
chain v2.

## Measured effect of each step

| Step | Before | After |
| --- | ---: | ---: |
| Receiver allocation at 0.125 m | 26.3 s | 13.4 s |
| Longest worker step in it | 65 ms | 22 ms |
| First light, hall 0.125 m | 3.71 s | 3.09 s |
| Coupled D1 | 1.04 s | 0.54 s |
| Receiver preparation | 1.34 s | 1.15 s |
| Reconstruction | 2,253 ms | ~1,150 ms |
| Reconstructed field | 39 MiB | 6.4 MiB |
| Readback | 7.0 MB | 1.3 MB |
| Statistics store | 18.1 MB | 0.17 MB |
| Receiver geometry | 115 MiB, and 194 MiB never charged | 59.1 MiB, and 27.1 MiB support, all charged |
| Final image, per path | 125 µs | 68.8 µs |
| Schlick albedo, per bounce | 10.2 µs | 1.2 µs |
| Exact triangles against exact shapes, GPU | 0.237 ms | 0.332 ms |

Tracing alone after the root fingerprints: about 1,830 → 1,470 ms on the hall, 20 % less, in both
modes and with the same light bit for bit (three hashes each, four alternating pairs).

## The four arms

Full exhibition in the CPU bench, 131,072 roots over six sources, two runs each, within 2 %.
U was turned off in a scratch checkout; production has no such switch. The first two rows are the
landed WS6 kernel (`fe5812ece`) with the same scene and roots.

| Arm | Cells | Total | Tracing | Ledger peak |
| --- | ---: | ---: | ---: | ---: |
| WS6, RGB, 0.5 m | 6,579 | 15.8 s | 10.9 s | 35.8 MiB |
| WS6, RGB, 0.125 m (one run) | 62,660 | 34.7 s | 11.0 s | 237.6 MiB |
| WS8, RGB, no U, 0.5 m | 6,557 | 9.6 s | 8.0 s | 24.4 MiB |
| + spectral | 6,557 | 10.4 s | 8.3 s | 24.4 MiB |
| + U light | 6,557 | 10.2 s | 8.3 s | 25.7 MiB |
| + 0.125 m base | 62,539 | 14.2 s | 8.3 s | 100.5 MiB |

Equal work is 39 % faster. Everything WS8 adds, on ten times the cells, still costs less time than
WS6 did at 0.5 m. Spectral transport adds about 4 % to tracing; U adds nothing measurable in time.
The peaks exclude what the mounted editor holds beside the update.

The first-light job (4,096 roots, 0.5 m, cold): 5.4 s in WS6, 2.5 s RGB and 2.8–3.0 s spectral with U.
In the browser on the exhibition, 7.9 s before and 4.8 s after. The 2.6 s often quoted is the small court.

Receiver cells over the exhibition: 6,557–6,619 at 0.5 m, 18,687–18,803 at 0.25 m,
62,539–62,923 at 0.125 m; 63,260–63,388 in the browser.

U store on the hall: 65,536 roots light 4,352 rows, 5.3 MB while collecting and 3.8 MB as a table;
262,144 roots light 10,978 rows, 7.8 and 5.3 MB. Growth is sublinear because rows exist only where
light lands.

Light under a glass block at rest: 2.946 W and 2.817 W measured, 2.955 W analytic.

## Defects found on the way

- **Light lost on split cells.** Adaptive refinement replaced cells after the U collector had named
  them, so their light was dropped.
- **Wrong face read at edges.** A hit within tolerance of an edge read the neighbouring face.
- **Floor under resting glass** was removed as buried. It is a receiver of its own.
- **Contact seam.** A 12 µm strip beside a glass plinth had no owner; one path in 288,000 was refused.
- **Micrometre pieces** of receiver polygons were rejected as degenerate, which withheld the update.
- **Publication charged twice**, 93.4 MB, once in the worker and once by its picture.
- **Receiver geometry** was held by up to three owners and charged by one.
- **Refused U requests were charged** before they were given up, which raised the recorded peak past
  the limit. They are bids now, and the table is kept only if the field solve still fits beside it.
- **Footprint search** was quadratic in cells of one chart; it goes through a chart index.
- **Long worker steps.** Reconstruction and the raw-field read had loops over every cell without a
  pause, up to 44 ms in the browser at 0.125 m. They pause now, and one needless Set per cell is gone.
- **Light hidden after refinement.** The receiver cell size was sent as a scene dependency, so the
  first 0.125 m milestone read as an edit and hid the light already on screen.

## The view on the GPU

Tracing, pixel ownership, the bounce filter and the caustic light between surfaces run on the GPU, with the same
random numbers as the CPU. The CPU is the reference and takes over what the GPU does not support: coverage,
fog, weather, profiled lights, layered, wet and unshaded materials, a camera inside media it does not know, and a
GPU that runs out of memory or reports an error.

`tests/e2e/g4-stage-6b/gpu-parity/parity.mjs` compares both on one frozen World, over two views and 16 separate solves
each: total light within 0.1 %, U light within 0.2 %, light between surfaces within 0.1 ± 0.5 %. Ordinary light has the same bits
with and without caustic light. A deliberate 2 % fault in the GPU's share fails eleven of its gates.
A second, small scene sets two glass boxes on a glossy floor, where a wrong receiver cannot hide in noise: both read one solution
with one set of draws, and may differ by 0.1 %. They differ by less than 0.001 %.

Derivations, the second World (the Grand Hall) and what went wrong are in the
[research log](../../../broad-research/constructive-optics/g4-transport-experiments/RESEARCH-LOG.md), sections 30 to 32.

## Acceptance

Floor M2, mains power, quiet host, WebGPU, clean sources at `b01499ee0`.

| Run | Witness | Gates |
| --- | --- | ---: |
| `20261225T024221Z-f0f898`, 10 min | `ws6.full-scene-g4-qualification` | 14 / 14 |
| | `ws1.full-scene-g4-publication` | 25 / 25 |
| | `ws8.spectral-first-publication` | 24 / 24 |
| | `ws8.explicit-u-publication` | 9 / 9 |
| | `ws8.u-gain-replay` | 7 / 7 |
| | `ws8.dispersive-admission-replay` | 8 / 8 |
| | `ws6.exhibition-artwork-qualification` | 17 / 17 |
| | `run.health` | 4 / 4 |
| `20261225T023910Z-557cd2`, 3 min | `ws6.matched-g4-on-qualification` | 18 / 18 |
| | `ws0.full-g4-toggle` | 14 / 14 |
| | `run.health` | 4 / 4 |

All updates end as `limited`: 786,432 paths leave many accuracy goals of small peaks unmet. This is reported and is not a
gate. The 200-update calibration belongs to WS7.

### Checks that changed on the way

No tolerance on light was raised.

- **Matched pictures.** The mean of the picture with G4 off is no baseline, because the raster lets light through that the traced
  pass blocks. The witness now compares ordinary light with ordinary light, then fits the displayed picture by
  channel (owner approval, 2026-12-23). Channels are fitted without the display denoiser, which moves light between
  pixels; a new gate holds the denoised picture to the same 1 % in total and by pixel.
- **WS1 publication.** Four gates looked for a label and a root budget that no longer exist; they now read the work done.
  Pure metals, which have no diffuse light to keep, no longer count as refused. The memory ceiling reported is the one the app
  enforces for the machine.
- **WS8** gained a gate that Preview shows its own qualified light.

Each has cases that must fail, in `tools/qualification/qei.test.mjs`.

### The independent review of `b6ba08ce1`

A review by five risk areas asked for changes before merging. Each finding was checked against the code; the confirmed ones are
fixed, each with a test or gate that fails on the old code.

| Area | Fixed | What was wrong |
| --- | ---: | --- |
| Reuse after an edit | 4 of 4 | Frosted panes changed in place kept their old daylight; a view could take over a World that was not qualified, or one with two things swapped; dim lights kept old light after an edit |
| Light counted once | 5 of 5 | Light gathered on covered parts of a cell; the clear sun under clouds; filtered light lost where a surface returns none of a colour; sheen counted twice, or missing without a report |
| GPU and CPU | 8 of 10 | Unsupported materials and media drawn on the GPU; **15 % of the glossy light under glass missing**; silent GPU errors; results that never arrived |
| Hangs and turns | 4 of 4 | A job that was already replaced could stop its successor; two full solves could run at once; a solve left in a hidden tab was not taken up again; an error could keep the turn |
| Checks | 6 of 8, two in part | Below |

Two GPU findings were rejected. A ray cannot meet one thin sheet twice, because capture admits only flat ones. Straight light behind
an opaque or refracting body is zero whatever stands in front of it.

The gates now ask for more:

- every source has its guide, and light is traced from the sky and not only sampled by the receivers;
- a frozen or unguided plan, coarser receivers, a capacity limit and an empty receiver list are refusals; only a surface of metalness one is a pure metal;
- memory figures have to be there and positive; the ownership ledger is held to its own ceiling; both views to their CPU, GPU and joint
  budgets. The budgets are those the machine was given: there is no fixed cap, by the owner's rule. How often the normal joint limit was passed is told;
- each channel of the denoised picture is within 5 % (looser than the 1 % as traced, because the denoiser moves light between pixels), and both pictures
  come from the same pass;
- Preview shows the version it published, denoised; a brighter sky brings 1.5 times its light and leaves the other sources alone, within four standard errors.

**What they still do not show.** Without caustics matte pixels stay with the raster, so the matched witness has no traced ordinary light to
hold them against; the GPU comparison judges those against the CPU. Pixels that mix with the raster, and tone mapping over the overlay, are not
compared. The memory of the page process as a whole is recorded and not judged. The light between patches is `d1-provisional` in the exhibition, which the gate now says.

**The first repair lost light.** Run `20261225T021313Z-6b224f` on `969c656cb` passed 106 of 108 gates, and the glossy caustic light of the
exhibition was 32 % below the last accepted run, which no gate noticed. The repair had changed cells from five values to four, and one
reader still counted in fives: light got the direction of another cell, and about half of its samples were dropped as coming from behind. The GPU
comparison could not see it, since both sides read the same light. The light is back within 0.2 % on the reference pictures. A test now holds the
direction, and the store withholds itself, with a reason, when light arrives from behind the cell it was gathered on. The two failed
gates were a receiver gate that did not know clear glass, and labels of one-wavelength light that only the CPU had given.

**Matte caustic light is 27 % lower than before the review, and that is right.** It is 1 % of the caustic light of the exhibition and sits on
the flat Artwork. Its frame and mat are narrower than a cell, and the old code spread light over whole cells and then onto the narrow part.
Measured on that shape, old against new: 5.46 times on the cut cells of the frame, where their areas predict 5.48; 1.97 against 1.73 on the mat; 1.000 on the
picture and on every whole cell. Together the Artwork loses 25 % of its light.

### Runs that failed on 2026-12-24

| Run | What happened | Cause |
| --- | --- | --- |
| `222158Z-39b9e9`, `223243Z-e3e3e2` | 105 / 107 and 20 / 21 | The three gates above, not the light |
| `224129Z-ffd091`, `224449Z-bc1183` | The page crashed after 74 s | **Product.** Two full solves in one process filled the 4 GB that JavaScript shares there |
| `231237Z-296b00` | Stopped by hand | Runner. It waited for a Stage picture newer than one that was already final |

One solve now runs at a time for the whole site, by the browser's locks (`optics/site-locks.ts`). JavaScript memory reserved in
the crashing setup went from 4.07 to 3.1 GB. The editor itself mounts one view at a time, so a single tab was not exposed; two tabs in one
process were. The page process as a whole still reached 5.3 GB resident in the qualification run, which holds two solved views. The
optical ledger counts neither.

## The first campaign

The first acceptance, run `20261223T134550Z-25ffe9` on `0c0361dec`, passed 82 of 82 gates in 44 minutes, with the view on the CPU.

`20261223T071345Z-76de78` on `58f065cde` passed 71 of 82 gates. The causes:

- **Product.** An armed dispersive replay supplied a fixed synthetic field and refused any path that
  met two lights: 18,078 pixels. It now supplies only the wavelength and its density.
- **Product, already on main.** A sky-gain edit swapped the haze texture; static objects kept the old
  one and then submitted it destroyed: 82 page errors. The table is rewritten in place.
- **Runner.** The replay armed by the dielectric journey leaked into the artwork view: 2,629 pixels.
- **Gates of WS8's own draft witnesses.** Material ids are drawable ids; epochs are reported per
  surface; a gain edit through a new revision is a fresh design; the dielectric scene's receivers
  return U light, not only retained Q; a medium edit changes the glass identity, not the quadrature.
  The receiver gate now covers every material except pure metal. WS6 gates and thresholds are unchanged.

One stage worker step in that run took 132 ms. It did not recur and its cause is not known.

## Refused exhibition pixels

A path is refused, never guessed, when drawn and true normals disagree about its side. The accepted
Stage 3c rule was not relaxed. Tallies over the exhibition at 0.125 m:

| Shape of the brass cylinder and glass | Paths | Refused |
| --- | ---: | ---: |
| Triangles | 288,000 | 21 |
| Triangles | 512,000 | 39 |
| Exact cylinder | 288,000 | 1, the contact seam above |
| Exact cylinder, seam repaired | 288,000 | 0 |

Every refusal on triangles was on the brass cylinder. That is the evidence on which the exact-shape
contract was extended.

## Tried and not adopted

- **Eight bands** behind glass: 2.6 % colour error, above.
- **Recasting every bounce ray per wavelength** for spectral chords: replaced by weights computed
  after the one cast.
- **Multi-scatter compensation for conductors:** changes the accepted physical model. Owner decision.
- **Higher-order eight-bin table in U:** the coupled family already factors exactly.
- **0.0625 m base:** `receiver-links-too-large`, before and after. Not a target.
- **Coarse benches as a proxy for 0.125 m:** ranked the costs wrongly; every timing above is at the
  stated size.
- **Three.js r188 light model:** no dependency change was needed.

## Limits that remain

- D1 bounce uses diagonal dual-lane chord weights, an approximation for strongly coloured glass.
- Rough-surface directional albedo of craft surfaces is still a 64-sample estimate.
- Cloth receivers store deposits, so their memory grows with the light that lands on them.
- RGB control has no U light: its paths carry no independent power, and none is invented.
