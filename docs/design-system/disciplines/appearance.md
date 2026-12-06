# Appearance · Finish and Surface

A creator should be able to paint an inviting space quickly, then inspect and craft the same surface in depth. Surface is a shared task context reachable from World and Studio, not a fourth permanent workspace or a second material engine. This note harvests the former Appearance and Light & Sky studies; their scaffold, shell and selection colours do not set the new visual target.

## What is real

[Scene's Finish contract](../../reference/scene.md#finishes-and-surface-assignments) defines a Finish as a named base plus sparse overrides. It assigns to eligible objects or canonical Layout surface references. [Resources](../../reference/resources.md#material-family-pbr-metallic-roughnessv1) own immutable material definitions and images; Scene owns Finish identity and assignments. A rendered swatch or bake is not authored material source. `pbr-metallic-roughness/v1` is one material family, not a promise that all future families share its controls.

The documented Finish editing model includes Natural, Stained and Painted colour modes, effective sheen, mapping, image scale and direction where supported. A model's own UVs are authoritative; do not imply that every surface has the same mapping or that a generic direction field is valid everywhere. Palette slots and literals are distinct. Check product code and tests for the available entry point and control exposure before equating the contract with a shipped interface.

## Keep these interaction discoveries

- **Quick Finish, then exact material work.** Put the everyday choice of material, colour and sheen at hand, with an explicit route to exact material settings. The deeper editor works on the same underlying Finish, not a forked material. In the historical study *Customise* opens a draft and Apply is the write; it is a useful pattern, not proof the new design must reproduce that panel.
- **Reach before change.** Name whether an edit affects this surface or all compatible users, show how many, and preview the affected subjects before acceptance. Shared Finish editing and local specialization are different operations. A stale affected-user set must be re-read or refused, not silently widened. A gesture previews; release commits once; Escape cancels.
- **Catalogue for recognition.** Material swatches should communicate texture, scale, sheen and lighting rather than merely display a tinted square. The old study preferred a consistently lit physical sample tile and examined distinctness at small sizes; its particular thumbnail renderer and measurements were approximate, not production-render evidence. Name the material and treatment as well as showing them; colour alone cannot identify a material.
- **Paint is an action, not a material owner.** Applying, swapping and sampling should reach the same Finish/assignment operations regardless of whether the creator uses a pictorial tool, a menu, a contextual action or an exact editor. Preserve original mapping and colour choices where the operation actually promises to do so.
- **Coherent colour vocabulary.** The radial colour study uses angular hue and radial colour amount with a white centre; supplement the visual picker with exact, keyboard-accessible values. The Aperture icon study's 24-unit, 1.5-stroke, round-capped language is a useful starting character, not a finished glyph family.

## Growth without premature promises

A plausible progression is **choose → adjust Finish → edit exact material → layers → masks → texture painting**. Layers, masks, procedural patterns, grain/stock direction, coatings and painting are anticipated capabilities, not implied by the current family or swatch. A future editor must distinguish material source, sparse overrides, mapping and evaluated render; represent what is shared and where a local change reaches. Masks based on architectural facts should be derived from those facts rather than inventing stored geometry. Grain direction must be meaningful to the material's frame rather than always equated with UV rotation. See [surfaces and craft research](../../plans/t2-light-and-form/surfaces-and-craft.md) for hypotheses and tests, not a shipping specification.
