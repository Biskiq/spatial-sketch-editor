# D8c requalification — criteria (fixed before any sweep)

Written 2026-11-28, before Stage A. Changes after this point are listed at the end
with their reason; no criterion was tuned to a result.

## Measurement frame

- Captures: lossless PNG, 1280×720 at DPR 1, HUD off, fixed cameras independent of
  the emitter anchor. Readiness is earned (model drawn, textures decoded,
  `compileAsync`, WebGPU queue drained, 30 observed frames), then two captures 20
  frames apart must be identical (≤ 0.05% of pixels differing by > 2/255).
- Renderer policy under test is the product's: `NoToneMapping`, exposure 1, sRGB
  output, physical decay 2, candela. Display values therefore clip at 1.0; that is
  Gate A policy, not an engine defect.
- Regions come from a flat-colour mask render of the same camera: fixture,
  ceiling (painted plaster panel, standing in for a Painted lid), wall, receiver
  (furniture), floor (rug or flush plank slab, standing in for a Painted floor),
  background. Antialiased edge pixels that match no class are excluded.
  The unpainted Layout floor is an unlit `basic` surface and the unpainted lid is
  `#111018`; neither can show a light, so neither is used as a receiver.
- Per region: mean linear luminance of displayed pixels (`L`), sRGB-luma
  percentiles, `sat` (any channel ≥ 254) and `white` (all channels ≥ 254).
- **Contribution** of a fixture configuration = `L_on − L_off` per region, with the
  Off capture identical except `state=off` (the Scene light is not realized).

## Objective measures

| Id | Measure | Definition |
|---|---|---|
| M1 | Receiver contribution | `ΔL` on the fixture's designated receiver(s), range view. Ceiling pendants: floor + furniture under the fixture. Sconce: wall scallop below the shade, console top, floor. |
| M2 | Surface blowout | `white` share on wall / ceiling / receiver / floor in the On capture, close and room views. |
| M3 | Off truthfulness | Fixture-region `L_off` of the served variant versus the stripped variant with no light. |
| M4 | Fixture legibility | Fixture-region `L_on`, p50/p95, and its `ΔL`; share of fixture pixels with sRGB luma < 10 (crushed). |
| M5 | Backend parity | Per-region `|L_webgpu − L_webgl2|` and the pixel fraction differing by > 2/255. |
| M6 | Repeatability | Repeat captures of one configuration (three loads). |
| M7 | Mount and anchor | Ray-measured datum − surface, real-geometry contact depth, emitter world error and body-local position. |

No numeric pass line is invented for M1, M4 or M5. M2 = 0 on surfaces is the only
hard objective line, because a blown surface is information destroyed by
display clipping under the product's own policy; `white > 0` is reported with its
magnitude and judged.

## Qualification criteria

A candidate configuration (asset variant + ordinary Scene light: kind, anchor,
Brightness, Range, angle, penumbra, Shadow) qualifies when, in both reference
Worlds and on both backends:

1. **Acceptable illumination** — M1 shows a visible contribution on the designated
   receiver at some admitted Brightness (judged on the contact sheet; M1 reported).
2. **No excessive exposure** — at that Brightness, M2 is 0 on wall, ceiling,
   receiver and floor in the close and room views (the emitting fixture region and
   its interior may clip).
3. **Truthful Off** — M3: Off shows no light. The served variant's Off fixture
   region must not exceed the stripped variant's beyond repeat noise (no baked
   self-emission), and no Scene light is realized.
4. **Material fidelity** — judged against the Poly Haven reference renders: metal
   reads as metal, glass reads as glass of its authored kind, and no part that
   should transmit or reflect reads as a black void. M4 is the objective proxy.
5. **Usable range** — the set of admitted Brightness stops (×π: 0.25, 0.5, 1, 2,
   4) satisfying 1 and 2. It must be non-empty; its width in stops is reported.
   Range (metres) is reported separately because it changes reach, not exposure.
6. **Backend parity** — M5 differences are not visible on the contact sheet and
   do not flip any criterion above.

## Per fixture type (no universal "body must glow" rule)

- **Transparent diffuser** (Hanging Industrial dome, Lantern panes): the glass
  must read as glass — the interior and the emitter's effect are visible through
  or on it. A black or opaque-reading pane fails fidelity.
- **Opaque shade** (Hanging Industrial metal shade, Sconce shade): a dark shade
  exterior is correct. Light must appear on receivers and inside the shade/rim.
- **Opal diffuser** (Modern Ceiling globe): physically the globe glows from inside
  via diffuse transmission. Its appearance is judged; inability to show it is
  attributed only after testing the admitted material paths (transmission,
  roughness) offline.
- **Visible bulbs**: under P2 the bulb mesh carries no emission. A dark bulb is a
  consequence of product policy (no emitter-linked glow until the Glow family) and
  is recorded separately, not counted as an asset or engine failure.
- **Directional fixtures**: a spot is admissible when its axis and cone follow the
  shade geometry (cone edge ≈ the shade's cut-off from the bulb).

## Attribution of a failure

- **Asset authoring**: the glTF encodes something other than the reference (e.g.
  an alpha map routed to transmission); demonstrated by an offline corrected
  derivative passing where the original fails.
- **Emitter calibration**: passes at some admitted Brightness/Range/kind/anchor.
- **Mounting**: changes with datum or anchor correction alone.
- **Methodology**: changes with camera, readiness, compression or region
  definition alone.
- **Engine limitation**: fails for every admitted material path and emitter
  configuration tried, with a named missing capability in three r187 (verified in
  source), not merely an unexplored parameter.

## Classification

- Qualified as supplied, with ordinary emitter calibration.
- Qualified after bounded asset preprocessing.
- Not qualified within the tested parameter envelope.
- Blocked by a demonstrated engine limitation.

## Staging

- A (coarse, Salon, WebGPU, close + range): Brightness stops × kind × anchor; for
  spots, angle 30/45/60 at penumbra 0.5. Off control per camera.
- B (narrow): around survivors — penumbra, Range, Shadow on/off, body shadow,
  half-stops via the slider range.
- C (validate finalists): both Worlds × both backends × close/room/range/under ×
  On/Off × ±1 stop × Range × Shadow × sky (World default, studio, moonlit), and
  three repeat loads.

## Changes after this point

1. **Receiving context (after Stage A, before Stage B).** Stage A found that an
   unpainted Layout Wall is half self-lit (`DEFAULT_WALL_UNLIT_SHARE = 0.5`, an
   emissive equal to its colour), the unpainted floor is an unlit `basic`
   surface and the unpainted lid is `#111018`; the World supplies only
   hemisphere + ambient light (no environment map). Unpainted Worlds therefore
   show walls that glow regardless of the fixture while every Scene material
   (fixtures, furniture) is lit only by the dim World ambient. Stages B and C use
   the product Paint path (`surfaceFinishes`: plaster on Walls and lid, oak
   planks on the floor) as the primary context, and keep unpainted captures as
   a control. The criteria themselves are unchanged.
