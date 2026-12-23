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

## Acceptance

Floor M2, mains power, quiet host, WebGPU, on `0c0361dec`. Run `20261223T134550Z-25ffe9`, 44 min.

| Witness | Gates |
| --- | ---: |
| `ws6.full-scene-g4-qualification` | 14 / 14 |
| `ws6.exhibition-artwork-qualification` | 17 / 17 |
| `ws8.spectral-first-publication` | 23 / 23 |
| `ws8.explicit-u-publication` | 9 / 9 |
| `ws8.u-gain-replay` | 7 / 7 |
| `ws8.dispersive-admission-replay` | 8 / 8 |
| `run.health` | 4 / 4 |

`ws6.matched-g4-on-qualification`, run `20261223T143232Z-9d32c6`: 14 / 15. **Open:**
`matched-on.linear-adds-radiance` compares mean picture luminance, 4,427 off against 274 on.

- Ray tracing from the west partition toward the real sun finds the ceiling or a wall in the way almost
  everywhere; only a narrow strip near the north wall is lit, through a pane.
- The off picture shows that wall in full sun because the raster lets it through: Room ceilings
  receive shadows but do not cast them, a landed rule in `layout-room-representation.ts`.
- With G4 on, the traced picture owns all 144,000 pixels and replaces the leak. Inside it caustic light
  does add: the channel sum rises from 64.8 M ordinary to 116.3 M combined.

The gate is unchanged. Changing it, or the ceiling rule, is an owner decision.

The settled picture is still visibly blocky and speckled at 0.125 m: 786,432 roots leave the update
`limited`, with 109 of 150 peak objectives short of their error target.

The artwork and dispersive witnesses are independent, so the consolidated report also asks for them
without earlier journeys; those runs are listed with the pull request.

| Exhibition at 0.125 m, 786,432 roots | Stage | Preview | Artwork view |
| --- | ---: | ---: | ---: |
| Qualified pixels of 144,000 | 144,000 | 144,000 | 144,000 |
| First light | 4.58 s | 4.59 s | 3.49 s |
| Settled update | 61.1 s | 61.1 s | 62.0 s |
| CPU peak of 320 MiB | 263.8 MiB | 263.0 MiB | 270.1 MiB |
| Longest worker step | 27.4 ms | 25.7 ms | 27.4 ms |
| Steps over 16 ms | 12 | 14 | 10 |

The WS6 artwork baseline (`20261222T235413Z-414b09`) drew first light in 7.89 s, had a longest step
of 35.3 ms and qualified none of the 144,000 pixels, on 0.5 m cells.

### The failed run before it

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
