# Active blueprints

Multi-PR programmes and approved unbuilt designs only. A programme folder exists while it has
unshipped scope and is deleted in its closing PR; single-PR plans and closeout evidence live on their
GitHub PR. Semantic authority is [docs/reference](../reference/architecture.md); enduring design
authority is [docs/design-system](../design-system.md).

| Programme | Remaining scope | Deletion condition |
| --- | --- | --- |
| [T1 · Spatial World](./t1-spatial-world/README.md) | Space from a floor (`SP3`) and Unroll the room (`R`). Final for owner authorization: the [multilevel foundation](./t1-spatial-world/multilevel-foundation.md) (`ML0–ML12`: Levels, slabs, voids, raised Walls, working horizon), delivered concurrently with T2 under the shared contracts in the T2 production foundation. Landed slices `A0–A8`, `X0–X2`, `SL1–SL3`, `SP1–SP2`, `C1–C4`, `V1a–d`, `V2a–c`, `V3a–c` stay as implementation evidence, not future work. | Delete each plan file when its remaining slices merge; delete the folder when `R` closes. |
| [T2 · Look & Atmosphere](./t2-look-atmosphere/README.md) | The [production foundation proposal](./t2-look-atmosphere/production-foundation.md) reconciles the remaining look, renderer, material and workflow scope against main. G1 and D8 have delivered closeout evidence. [Integrated acceptance #405](https://github.com/Biskiq/spatial-sketch-editor/issues/405) remains open. | Retire S8 and the programme after owner acceptance of the integrated foundation and its recorded boundaries. |
| [T2 · Visual Depth](./t2-visual-depth/README.md) | Proposal for owner review: the consolidated rendering architecture, research disposition and capability sequence `V0–V7` (frame pipeline, display transform, contact grounding, enclosure reflections, celestial state, retained indirect light, optical families) with a conditional hierarchical-transport research lane. Nothing is authorized or shipped; it enters after the T2 foundation closes. | Delete when the admitted slices land and their rules are in the rendering contract, or the owner retires the direction. |
| [T4 · Release](./t4-release/README.md) | The prepared visitor package, separate release reader, delivery profiles and activation gate. Nothing here is shipped; Publish/Update still return `prepared-reader-required`. | Delete when the prepared reader is active and the release baseline is declared. |
| [T5 · Expressive Geometry](./t5-expressive-geometry/README.md) | Studio entry and profile revision landed. Owner-accepted roadmap: after T1–T2 single-level docking, deliver editable assemblies, holes, parametric repetition and turned profiles for the single-level Chopin Study, then resume deeper native modeling. | Delete when the admitted capabilities and Studio journeys land, or the owner retires the direction. |

A blueprint states technical design and unresolved choices; it grants no implementation permission
beyond its approved slices and creates no second authority beside the contracts. Research and
[prototype donors](../../prototypes/README.md) are opt-in inputs.

Design authorities that outlive a programme live in [docs/design-system](../design-system.md), not
in a programme folder. T1's interaction sketches and T5's Object Studio journeys are already there;
closing a programme never deletes them.
