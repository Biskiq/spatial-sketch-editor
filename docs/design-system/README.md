# Forest Atelier · designer entry point

Biskiq is a spatial creative instrument: **playful precision, artistic warmth, technical maturity, progressive specialization**. Forest Atelier is the owner's direction for the next design and the proposed creative foundation developed from it. It is not the current editor, a capability promise, or the subsequently owner-approved definitive interface.

**Start with the [application study](./atelier.html)** (serve this directory over HTTP; see below), then **[try the shared spatial instrument](./interaction.html)** and browse the **[icon catalogue](./icons/index.html)**. The application study proposes one cohesive shell across World, architectural Plan, Studio, Experience, Surface and Light & optics; its scenes and controls illustrate composition, not working commands. The separate interactive study simulates ordinary transforms and viewing on simple objects, without writing project data or demonstrating production capability.

## Read in order

1. [Identity and shell](./foundation.md) — the creative direction and meaningful spatial ink.
2. [Shared spatial interaction](./interaction.md) and its [interactive specimen](./interaction.html) — Y-up navigation, modal transforms, precision and refusal. Blender leads the spatial vocabulary; Spline informs accessible organization. The specimen is deliberately smaller than the proposed system; its guide states what it simulates.
3. [Menus and keymap](./commands.md) — named discovery, transferable shortcuts and grounded versus anticipated commands. [Icon catalogue and source](./icons/README.md) — reusable glyphs, grammar and provenance.
4. [Panels and arrangements](./panels.md) and [Surface / optics compositions](./instruments.html) — workspace defaults, recovery and anticipated instrument depth.
5. Choose a discipline: [World](./disciplines/world.md) · [Light & Atmosphere](./disciplines/light-atmosphere.md) · [Appearance](./disciplines/appearance.md) · [Experience](./disciplines/experience.md) · [Object Studio](./disciplines/object-studio.md). Object Studio now has a specialist proposal: the [Studio design authority](./studio/README.md) and its [interactive specimen](./studio/index.html), submitted for owner approval.
6. [Observatory · celestial instrument](./observatory/README.md) — try the [Horizon Clock and sky compass](./observatory/index.html) and review the [design handoff](./observatory/HANDOFF.md). Owner-accepted on 16 December 2026 as the intended production design for geographic Worlds; production implementation requires separate execution authorization. The personal sky and location Library extension is deferred pending separate authorization. [#361](https://github.com/Biskiq/spatial-sketch-editor/issues/361)
7. [Design master](./design-master/README.md) — the owner-reviewed sheets for the next shell, colours, Experience and Plan, with a [handoff for milestone planning](./design-master/HANDOFF.md) that says item by item what is locked, open or still to design. Its sheets show honey for picked things; the owner has since chosen champagne. It leads the pages above on feel, shell, keys and layout; it authorizes no implementation.
8. [Retained research and donors](../../prototypes/README.md) — older specimens and executable technical research; none sets the new visual target.

```sh
python3 -m http.server 8861 --bind 127.0.0.1 --directory docs/design-system
```

Open <http://127.0.0.1:8861/atelier.html>, <http://127.0.0.1:8861/interaction.html> or <http://127.0.0.1:8861/studio/index.html>. The generated architectural scene is illustrative artwork, not an editor render or evidence of current rendering capabilities. These self-contained studies do not alter project data.

## The four creative references

These images are conceptual visual references, not proof of a shipped capability. They do not share equal authority: A leads; B–D contribute specific qualities without dictating the composition.

| Reference | Take | Leave behind |
| --- | --- | --- |
| [A · lead](./references/A-lead.png) | Forest chassis, ivory working surfaces, architectural warmth, craft, quiet spatial marks. | Its exact left rail, image and panel layout; permanent transform fields. |
| [B · professional organization](./references/B-donor.png) | Named commands, differentiated controls, hierarchy and technical status. | The pale dominant shell and permanently large creation rail. |
| [C · technical maturity](./references/C-donor.png) | Compact hierarchy, serious inspector and room for expert work. | Treating all editing as a conventional XYZ tool stack or showing sequencing in World by default. |
| [D · approachable creation](./references/D-donor.png) | Recognizable creation subjects, immediate manipulation, inviting material choices. | Generic primitives as the main World palette and nested inspector cards. |

## Authority and handoff

- **Durable meaning:** [domain contracts](../README.md) own identities, operations, validation, persistence and evaluation. One project source, one Camera authority, one selection facade and one chronological history are not visual conventions.
- **Implemented behavior:** code and tests determine what is available today; even contractually supported operations may not have a given UI entry point.
- **Retained knowledge:** discipline notes and surviving specimens record useful discoveries and their limits, not approved layouts.
- **Owner direction:** the creative destination and ABCD roles above govern the forthcoming redesign; historical shell approvals do not constrain it.
- **Proposed foundation:** this identity, specimen, command and panel language are a developed recommendation for critique, not final approval or implementation.
- **Definitive design:** owner-approved specialist designs establish the visual and interaction target in their scope. The Observatory design is accepted for geographic celestial authoring; the Studio authority remains a proposal. Production adoption works backward from the accepted target without changing domain semantics by accident.

The shared direction resolves ordinary navigation and transforms as a proposal. Specialists should address their own semantic constraints and creative workflows, validate the shared vocabulary against real content and devices, and contribute necessary refinements back. The [handoff](./interaction.md#specialist-inheritance-and-discoveries) names those boundaries. Unbuilt ideas remain explicitly distinct from current functionality.
