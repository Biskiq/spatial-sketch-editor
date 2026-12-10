# Forest Atelier · shared icon family

[Open the visual catalogue](./index.html) from a local HTTP server. It shows each of the 70 symbols at 24 and 16 CSS pixels and illustrates available, selected and disabled controls on forest and ivory. This is proposed design material for critique, not a production icon registry or evidence that its depicted capabilities exist. Specialist symbols are starting points to refine with their actual workflows.

## Use the assets

[`icons.svg`](./icons.svg) is a reusable, self-contained SVG symbol sprite. Each symbol has a 24 × 24 viewBox and a stable descriptive ID shown in the catalogue. Serve it from the same origin, or inline the sprite in the application; referencing an external SVG over `file://` is unreliable and browsers may block cross-origin SVG references. For example:

```html
<button type="button" aria-label="Move">
  <svg width="20" height="20" aria-hidden="true" focusable="false">
    <use href="/path/to/icons.svg#move"></use>
  </svg>
</button>
```

The paths use `currentColor`, so foreground follows the host. Keep the button or text as the accessible name; decorative SVGs are hidden from assistive technology. These are vector source assets: use a `<use>` reference or extract the desired `<symbol>` into an individual SVG with the same `viewBox`. No font, script, build step or new dependency is required.

## Visual grammar

- **Frame:** 24-unit square, usually 3–21 units of live drawing; 1.5-unit round-capped and round-joined strokes. Adjust optical centering and simplify crowded glyphs rather than mechanically scaling every detail. A few intentional heavier strokes distinguish a selected mesh edge or an emphasized sequence mark.
- **Silhouette first:** ordinary commands borrow familiar visual concepts without reproducing a particular vendor's paths. Selection is a pointer; Move has four directions; Rotate is a pivoted arc; Scale compares two concentric extents around a common center. Keep Move, Rotate and Scale as separate commands so each has an identifiable entry point and handle family. Creation silhouettes depict the subject, not a generic cube repeated for everything. Label specialized or potentially ambiguous actions, and keep search, menus, tooltips and accessible names consistent.
- **Colour:** foreground inherits the control. On dark forest, use ivory; on paper use graphite/forest. Selection belongs to a visible filled/bordered control with an accessible selected state, not just an icon-colour change. Focus, hover and disabled styling belong to the containing control. Evaluate contrast and actual target sizes in the final implementation; an illustration is not an accessibility certification.
- **Density:** 20–24 px is the normal toolbar canvas; 16 px is for compact menus, with text. Complex pictorial symbols need space and a label. The catalogue renders both sizes for critique, not a guarantee that all symbols are equally legible in every browser or display. Avoid mixing multiple weights and icon families without review.
- **Tools are not handles:** toolbar Move, Rotate and Scale identify an action. On the Stage, meaningful handles, axis colours, outlines and transient measurement describe the current geometry and operation; do not project a toolbar glyph onto a subject and call it a manipulator. The persistent XYZ navigation instrument shows the camera-relative global axes. The `#orientation` glyph identifies a transform frame control.
- **Semantics:** `#view-iso` is a view command, distinct from `#object` which names a subject; `#vertex`, `#edge`, and `#face` share one form but emphasize distinct editable elements. `#scale` denotes proportional transformation, not absolute dimension editing. `#axis-lock`/`#plane-lock` signify an operation constraint, not domain relationship or architectural validity. `#hole`, `#component`, `#keyframe` and other specialist invitations must not imply unsupported implementation.

## Provenance and licensing

The 70 symbols in `icons.svg` are first-party proposals and do not incorporate files, path data, screenshots or traced artwork from external products. The `#nature` symbol reuses the leaf glyph in the earlier Forest Atelier application study; the `#layers` symbol reuses the layer paths in Biskiq's retained [Aperture study](../../../prototypes/appearance-ux/shared/icons.js); the eight Object Studio glyphs (`#sheet` to `#loft`) were drawn for the [Object Studio specimen](../studio/README.md); the remaining glyphs were drawn for this Forest Atelier II study. The generic visual concepts and the 24-unit, 1.5-stroke rounded grammar are also informed by Aperture and the retained [Vellum icon study](../../../prototypes/p3-vellum/src/ui/icons.tsx). Aperture identifies earlier Light & Sky glyphs as donors, not an external library. No third-party asset, font, package or new licence is included.

Blender's [icon documentation](https://developer.blender.org/docs/features/interface/icons/) describes its SVG interface icons and separate toolbar sources; Blender's [FAQ](https://www.blender.org/support/faq/) says its icons are GPL material, even when isolated from screenshots. Its icon artwork was therefore **not copied**: Biskiq's [dependency licensing rule](../../reference/resources.md#dependency-licensing) says no strong-copyleft component ships and requires review of exact distributions. Spline and Tiny Glade informed interaction and pictorial intent, not source artwork. This statement records the source of these assets; it does not establish a product-wide copyright or choose a product licence.

## Extension and review

Specialists may extend the family by starting with a clear action or subject, preserving the 24-unit frame and currentColor behavior, and checking silhouette at 16, 20 and 24 px on both shell surfaces. Avoid reusing a glyph for different operations visible together, or inventing a new symbol for the same command in another workspace. Include readable names, a viewBox, grouping in the catalogue and provenance for additions. Test rendering and contrast on actual target surfaces before production adoption.
