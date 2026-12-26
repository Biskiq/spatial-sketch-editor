# The material cupboard

[Colour direction](art-direction.md) · [Components](native.md) · [Visual effects](rendering.md) · [Optical controls](finish-studies.md)

![Room colour keys](plates/pigments.svg)

The widths describe which colours should occupy more of the picture. Do not sample a lit photograph for base colour. These are dry sRGB trial chips, physical repeat or feature dimensions in mm and starting perceptual roughness ranges. Establish the finish at neutral exposure before changing lighting. Metal chips suggest a visual family, not measured reflectance. Record actual optical measurements separately.

## At the cutting table

[Browse 16 Biskiq sets and 12 acquired sources](samples.md) · [Inspect maps and repeats](workshop/README.md#restore-a-sample-drawer) · [Finish and Align](adoption.md#making-and-dressing)

![Plaster](workshop/samples/Plaster007.png)

**Select in this order.** Fit a qualified catalogue recipe at its real size. If it describes the wrong substance, inspect the received scans or obtain a better documented source. Adjust a source, tint or combine compatible layers before authoring new pixels. Only commission a custom field for a remaining specific deficit, such as a family woodblock or handwritten repair. Preserve the licensed original, edit history, physical orientation and comparison. The five generated sets below have no default estate assignment.

| Start here | First production test and fallback |
|---|---|
| H1, H3, H4 · P1–4, L1–3 | Start on plaster-painted. Mix lime pigment as a variant and compare Plaster007 only for damaged exterior patches. Keep paint on joinery aligned with the stock beneath. Use repeated original paper impressions for L3, or painted plaster pending clearance. |
| H1, H4 · C1–3 | Tiles027 has a six-cycle signal in both axes and visible square joints. Try 1.20 m on a six-module board. Check 195 faces and 5 joints independently. Select a quiet tile interior and lay the joints separately if the scan disagrees. Tiles026 has staggered courses, reserve for a service patch. Stock ceramic has eight cycles on its 1 m square plus harmonics. Try a derivative at .80 for C2 only after checking lip width. Keep the cup a separate continuous glaze. |
| H2–5 · W1–4, T1–4 | Use the stocked oak, parquet and walnut sizes first. Cut individual long and end faces. Reject stretching a complete parquet image to force the border. For W3 and W4 compare a new species source against walnut and pale oak proxies before naming the species. Linen, leather and loop carpet are in stock. Fabric084 is a microfiber comparison for the grazing response. Velvet pile and compressed nap still need qualification. |
| H3–6 · B1–2, S1–3 | Red brick shows 14 and 28 vertical cycles at 1 m. Check 14 courses at 1.05 m against a 75 gauge. Confirm bond horizontally. RoofingTiles001 has 16 vertical cycles but shaped tabs. Reject it for the rectangular roof. Test cut grey mineral faces on N06. Keep travertine as a measured sill comparator, Rock024 a grain study only. Source real sawn stone and unprinted rag stock if the grain or fibres fail close inspection. |
| H3–7 · M1–4, G1 | Begin with satin copper and brushed steel for profile and reflection. Compare bare conductors with dielectric oxidation masks. Use actual approved optical controls for glass. No texture impersonates a caustic, thin sheet or transmitted silhouette. |
| H6–7 · V1–3 | Ground072 at 1.75 under trees, Ground106 at 2.50 near water, Gravel043 at 1.60 for compact tracks. Inspect wet and dry before adding silt. Bark015 has marked vertical ridges. Align up the bole, declare scale provisional, replace where graft and bark species disagree. Use actual leaf geometry at the threshold. |

![Clay border trial](workshop/clay.svg)

**Make the material useful.** In Face pick a return, inspect its basis, choose surface metres, set two known points along grain, then anchor one joint. Across an adjacent face offer continue around the bend, restart on this face or project from a fixed plane. Preview distortion at the reveal and refuse a degenerate projection. Display physical dimensions and native UV separately. Existing [mapping](../../../packages/project-model/src/materials/types.ts) can fall back to identity UV for a target. Demand explicit metric evidence for a measured fit. Show UV seams on imports and request another prepared mesh when unavoidable.

Compare the same surface in four readings. Raw channels with +Y direction and packing labels, neutral diffuse, fixed grazing practical and real room light. Pin exposure, camera and scale. Rotate the coupon alone, isolate each lobe and toggle the base. Preview every affected occurrence before changing a shared preset. Duplicate a recipe for a different response. Keep one alignment, badge of wear or tint local. Reopen and compare contact, tile size, inverse mapping at the pick and the unchanged sibling.

Use a border and field driven by actual cuts. Move the jamb 30 mm and flag cut slivers instead of scaling the grout. Route dirt by contact and wetness by exposure. Remove a local mark without changing the underlying receipt. In the selected sample record the source hash, crop, size, tangent convention, height range, roughness interpretation, colour transform and credited variant. Hold uncertain physical scales, baked shadows, normal seams, doubled cavities, periodic highlights and unsupported projections for correction.

## Development specimens only

![Lime](textures/lime-color.png) ![Peacock lime](textures/peacock-color.png)

![Oak](textures/oak-color.png) ![Quarry tile](textures/quarry-color.png) ![Ticking](textures/ticking-color.png)

Original periodic fields generated with [textures.mjs](textures.mjs), no external pixels. Run `node textures.mjs` with the repository Node version. Each is 512² PNG. Colour sRGB, others linear data, tangent normals +Y up, U right, image rows downward. Height black to white spans the interval below. Roughness is perceptual, metallic zero, neutral occlusion. No lamp, AO, sky, exposure or specular terms in colour. Use height to regenerate detail at the given scale or use the supplied normal. Avoid doubling slopes.

| Tile | Side / height span | Files | Scope and outstanding work |
|---|---|---|---|
| Lime | 1200 / 1.60 | [Colour](textures/lime-color.png) · [N](textures/lime-normal.png) · [R](textures/lime-rough.png) · [H](textures/lime-height.png) | Fine wall grain. Add separate course-scale plaster repairs. |
| Peacock | 1200 / 1.60 | [Colour](textures/peacock-color.png) · [N](textures/peacock-normal.png) · [R](textures/peacock-rough.png) · [H](textures/peacock-height.png) | Same substrate repainted. Vary larger trowel clouds across walls. |
| Oak | 600 / 1.00 | [Colour](textures/oak-color.png) · [N](textures/oak-normal.png) · [R](textures/oak-rough.png) · [H](textures/oak-height.png) | Quartered grain along U, separate end cut and multiple longer boards needed for hero stair. |
| Quarry | 800 / 5.00 | [Colour](textures/quarry-color.png) · [N](textures/quarry-normal.png) · [R](textures/quarry-rough.png) · [H](textures/quarry-height.png) | 4 × 4 modules, 195 clay + 5 grout. Start at threshold centre. Retain level furniture contacts. |
| Ticking | 128 / .65 | [Colour](textures/ticking-color.png) · [N](textures/ticking-normal.png) · [R](textures/ticking-rough.png) · [H](textures/ticking-height.png) | Stripe along V, coarse 2 mm yarn pitch. Test mips on folds and stop visible weave at distance. |

These are working texture sources. No new material has production approval. For product intake follow the [curated set rules](../../reference/resources.md) including WebP and ORM, derived map licences, hashes and exact consumer tests. Never ship a concept JPEG as albedo.

## Finish schedule

**Stock** points to existing licensed Biskiq resources for comparison or reuse, preserving their native physical scale first. **Adapt** follows the coupon choices above. **Make** marks a response still to resolve through sourcing, adaptation or optical work. For every opaque dielectric use colour, normal, roughness and metallic 0. Use metal 1 and validated conductor response on exposed metal only. Add the listed masks or geometry where needed. The [licence directory](../../../apps/editor/assets-source/licenses/) has the individual stock records.

| ID · route | Scale, colour, response | Where wear belongs |
|---|---|---|
| L1 lime · adapt | 1200, #DCCBAC .76–.91 | Facade soft chalk, cooler inside. Repairs under gutter, dry cornice. |
| L2 blue distemper · adapt | 1200, #476B69 .78–.9 | Music plaster, cloud by hand width, pale return. |
| L3 wallpaper · make | 90 × 130 block in half-drop, #D9C49D / #536349 .74–.88 | Guest. Set vertical seams 540 apart. One old tack shadow as stain. |
| P1 deep enamel · stock painted plaster as colour control | 125 brush stroke, #234848 .32–.48 | Frame and lining. Brush follows member. Rub edges to undercoat under latch. |
| P2 madder · make | 900 scumble, #803E39 .65–.82 | Sitting, oxblood #5D312C satin lower hall. Keep hand-height sheen narrow. |
| P3 butter / grey · stock painted base | 80 brush, #D6B166 / #A3A49A .38–.56 | Wet cupboard fronts, scuffed toe, lighter frame upstairs. |
| P4 bedroom · make | 1800, #C59082 .77–.89 | Thin lime, dusty bloom on one patch, ivory reveals. |
| W1 oak · adapt + [stock](../../../apps/editor/assets-source/licenses/material-wood-herringbone-parquet.md) | Stair U across flight. Music parquet 90 × 450 blocks, 1 joint, 145 border, #AA784F .4–.62 | Satin paths and worn nose. Fit stock only where its module matches. No end grain stretched round corner. |
| W2 walnut · stock veneer | 600 leaf, #55382A .32–.5 | Shelves, grip and tray. Figure turns around posts. Add a separate end-grain field. |
| W3 mahogany · make | 300 bookmatched leaves, #633227 .21–.35 beneath clear finish | Lid, less polished underside. Sparse fine scratches only against reflection. |
| W4 pale maple / scrubbed chestnut · make | 180 boards, #C99F72 / #9B643F .45–.7 | Trestle, two tables. Wipe along boards, blade cuts across. |
| B1 soft brick · stock red masonry | 215 × 102 × 65 + 10 lime joint, #AC6956 .68–.86 | Cross-bond at returns. Moss only by drip, model sill soldier course. |
| B2 slate · make | 250 × 155 show, #535969 .5–.73 | Blue-grey cleft grain down pitch, .24–.38 when wet. Keep edges dark. |
| S1 cut limestone · stock travertine control | 900 × 500 coping, 6 joint, #C7BA9F .54–.78 | Limit pits to 6, waterline stain below, rubbed sink edge above. |
| S2 flag · make | 600 × 900 staggered, 8 recessed joint, #85877D .65–.84 | Loggia and terrace. Wet film .16–.36 broken at proud grains. Hold dry control. |
| S3 chalk and paper · make | .6 rag sheet / 70 mould, #E2DACA .78–.94 | Emboss .4–1.2, visible deckle. Chalk absorbs at cut edge. |
| C1 quarry · adapt | 200 module, #A45941 .5–.71 | Kitchen. Studio use 200 × 100 brick pavers + 4, turn run to ridge. |
| C2 glazed · stock ceramic | 98 × 98 + 2, #98B8AC .16–.32 | Bath and splash. Restrained crazing, raised lip, dark grout. Hall checks 198 + 2 chalk / #485461, satin. |
| C3 crockery · make | 2–5 wall, 8–20 glaze breaks, #D9C9AD .19–.36 | Bare clay foot .72, thumb at handle, coffee tide inside. |
| T1 linen · adapt + stock linen | 128 stripes or plain 1 pitch, #D6C9AE .64–.82 | Tea towel, drape and robe. Transmit by cloth weight. Double hem darkens. |
| T2 velvet · make | 3 pile, #B46942 or #76713F .63–.87 | Back nap vertical, seat front to rear, worn elbow. Wine #683145 on tray. |
| T3 leather · stock smooth leather | 110 grain field, #46302B .38–.62 | Seat crown and apron. Tension around seams, softened edge. |
| T4 wool · stock loop carpet as control | 10 loop, 120 border, #8F5444 .78–.94 | Rug, darker under furniture. Model binding and 9 height. |
| M1 bronze · make | 50 patina islands, #67432E .3–.58 | Dark hollows, warmer touched knuckles, oxide as separate dielectric. |
| M2 brass / nickel · stock brushed metal | 100 brush, #B28D55 / #AFAEA5 .2–.44 | Along pulls, round lathed tap, sparse worn arcs around pivots. |
| M3 iron · make | 2 paint grain, #203C37 .38–.61 | Glazing and rail. Small bare burrs, paint remains dielectric. |
| M4 copper / zinc · make | 250 rolled sheet, #9C5D45 / #747D80 .31–.55 | Gutter, lip, canopy. Green oxide at seam, no uniform turquoise. |
| G1 glass · make | 8 sheet, 80 weight, start IOR 1.51, roughness .015–.09 | Neutral window, very weak green through thick edge. Condensation separate. Opal lamp broad diffusion, never clear. |
| V1 soil / gravel · make | 900 mix, 6–16 grains, #544232 / #AC997E .7–.96 | Damp low pockets, height at edge, wheel and foot compression. |
| V2 living leaf / bark · make | 65 × 38 pear leaf, 160 bark strip, #778149 / #675442 .4–.75 | Coverage, opposite-face transmission, veins, twig taper. Tie contact stays fixed. |
| V3 water · make | .95 m deep main bed, IOR 1.333 trial, .01–.08 calm | No painted blue. Dark silt under clearer shallow margin. Separate surface slope, depth tint, floating pads and reflected sky. |

![Retained craft swatches](plates/stock.jpg)

Test neutral grey, grazing lamp, backlight and wet shade. Rotate brushing by 90°, reverse nap, cut one board, move one decal and recheck on the far side of a doorway. Under matched light wax broadens the wood highlight, brass reads sharper than oxidized bronze, paper catches a raised rim and chalk holds a shadow. No invisible grime layer may supply contact or ambient shade.
