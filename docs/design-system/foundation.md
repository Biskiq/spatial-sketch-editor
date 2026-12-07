# Forest Atelier · identity and spatial ink

**Proposal for critique; not the definitive approved UI.** The application is a crafted workbench around an artistically independent World. Green is the continuous structural material of the shell; warm paper carries reading and adjustment. The Stage need not be green, photographic, warm, or constrained by the interface palette.

## The recommended composition

Use a deep evergreen menu line and a slightly lifted forest workspace rail to give the application an unmistakable silhouette. A quiet vertical pointer rail belongs to navigation and manipulation, not to the object catalogue. In World, a pictorial bottom shelf offers subjects the creator recognizes: wall, floor, opening, furnishing, paint and light. A right-hand stack holds Hierarchy above Properties; the narrow continuous status edge grounds gesture and precision. The Stage remains the largest area.

Studio exchanges the welcoming shelf for a local construction workbench and meaningful plane, constraint and assembly context. Experience exchanges it for an editorial sequence; framing belongs beside the Stage. Surface and optical work are invoked instruments, not permanent extra workspace tabs. Their deeper controls can grow without assuming that an illustrated operation exists. See the [application study](./atelier.html), [commands](./commands.md) and [panels](./panels.md).

**Signature:** the lower working edge changes its job with the creator's intent—pictorial creation, focused construction or an editorial strip—while the dark-green chassis and quiet right-hand instrument language hold the product together. Unlike a generic dashboard, hierarchy is expressed through alignment, size, whitespace and adjacent planes, not a stack of rounded cards.

## Tone and material

The 60–30–10 relationship is an interface-level composition, not a pixel count. Deep and mid greens read as the chassis and instrument frames; warm ivory and parchment concentrate around editable information. Small accents carry priority or meaning. The Stage may contain anything the creator chooses.

| Role | Token | Example | Use |
| --- | --- | --- | --- |
| Deep forest | `#162E22` | Pine | menu line, status, deep structural edges |
| Forest | `#1D3B2A` | Chassis | workspace rail, surrounding field |
| Fern | `#2D4D38` | Lifted green | active working regions and subtle separation |
| Moss | `#55705A` | Muted green | secondary borders and low-emphasis context |
| Sage | `#B7C4A3` | Soft selection | selected **interface row**, never the sole state signal |
| Warm ivory | `#F4F1E7` | Working paper | inspectors, menus, readable fields |
| Parchment | `#E8E4D7` | Recess | section bands and secondary surfaces |
| Graphite | `#1F3026` | Ink | primary text and pale-world under-stroke |
| Quiet brass | `#BF9662` | Accent | occasional warmth or significance, not trim or resize bars |

No mandatory gold selection and no permanent rainbow overlays. Recognizable red X, green Y and blue Z are useful for coordinate instruments and active constraints; labels, geometry and contrast make the meaning independent of hue. Operation highlights may distinguish active geometry when useful. The interface palette does not govern spatial ink or authored content. Evaluate text and non-text contrast in the real implementation, under light and dark artwork, rather than assuming a swatch guarantees accessibility.

## Typography, density and surface

The specimen uses a restrained **Georgia** editorial wordmark, **Inter / Helvetica Neue / Arial** functional stack, and **SF Mono / Consolas** for values (falling back to system faces when unavailable). The type mix can be refined by the specialist; the roles are intentional. Set names and commands in readable sans, normal text case and compact but uncramped rows; use the serif for identity or rare editorial titles, not every property label. Align numbers on a common right edge with tabular figures, preserve units and distinguish editable from read-only values. Technical Studio may fit more rows than World without shrinking touch targets or obscuring focus.

An instrument is a title, optional subject, tabs and a flat field of aligned content. Use hairline tonal separators, modest corner radii only where they aid recognition, no nested outlines and very limited shadow. Resizing uses a forgiving invisible hit target on a neutral divider, not a coloured decorative bar. Responsive layouts prioritize the Stage and recoverable instruments rather than miniaturizing every panel.

## Pictorial and technical marks

Creation icons depict the thing created—wall plane, opening, furnishing, lamp—using economy and recognition rather than the same abstract cube for every action. Common commands remain conventional and concise; domain-specific instruments can be more expressive. On the Stage, translation arrows, rotation rings, square-ended scaling handles and editable geometry are separate visual classes, not interchangeable toolbar icons. An anchored dimension stem is only truthful when its operation actually preserves that anchor. The [shared interaction design](./interaction.md) develops the operation sequence and feedback; the existing Aperture study remains a donor, not a complete production icon family.

### Meaningful spatial ink

- **Selection:** a coherent light contour with a fine dark contrast under-stroke; distinguish the selected identity from eligible operations. A contour follows a truthful projected boundary rather than fabricating edges.
- **Hover:** a lighter, shorter or thinner neutral cue without active handles; never depend on changing hue alone.
- **Proposal and refusal:** a live candidate is not an error. Use an original boundary or open contour only when comparing shapes helps. Preserve recoverable source; when a candidate is actually invalid, retain its attempted value where truthful and show a warning, reason and recovery. Shape and text reinforce any colour.
- **Move / scale / rotate:** use a directional shaft, square-ended axis handle or rotation ring respectively, with pivot, frame, constraint and value shown when relevant. Absolute dimensions are not scale factors; an anchor is shown only when actually preserved. Axis and plane names appear only when a real supported constraint is engaged.
- **Constrained drawing and geometry revision:** points, tangents and plane indicators describe available truth; a diagram must not imply a lock, host or relationship that the operation cannot enforce. RGB axes aid recognition in Studio and World, supported by labels and line geometry.
- **Contrast:** two-tone light/dark strokes adapt to bright daylight, white geometry, reflective surfaces, interiors and Paper. Use a contrast plate or label when local contrast is insufficient; retain occlusion truth and offer an explicit alternate instead of moving a handle to a false location. Inspect real content and measure contrast and hit targets during definitive design.

Semantic ownership matters more than any mark: a proposal is not source; a reference is not selection; a valid preview and committed result must correspond; a cancelled gesture writes nothing. Stage, property field, command and shortcut invoke the same owning operation. See [World](./disciplines/world.md), [Studio](./disciplines/object-studio.md) and the [domain router](../README.md).

## Additional precedents and judgment

- [Rhino's interface](https://www.rhino3d.com/en/docs/guides/modeling/rhino-windows-interface-introduction) demonstrates named commands, autocomplete and dockable right-side panels. Take explicit discoverability and recovery; do not require a command line for ordinary creation.
- [Blender areas](https://docs.blender.org/manual/en/latest/interface/window_system/areas.html) demonstrate neutral draggable borders and customizable areas. Take quiet, reversible resizing; do not make arbitrary subdivision the prerequisite to authoring a room.
- [Autodesk Fusion's workspace overview](https://www.autodesk.com/learn/ondemand/module/fusion-360-user-interface-overview) demonstrates task-specific groupings and contextual controls. Take task relevance; reject a ribbon of permanent unrelated disciplines.

ABCD references remain in [the entry point](./README.md#the-four-creative-references). These precedents inform decisions; they do not override Biskiq's semantics or prescribe a copied layout.
