# Light & Atmosphere · illumination as a creative instrument

The former Light & Sky study contains unusually strong control ideas. Keep its operation knowledge, not its old shell placement, celestial dial, colours or exact handles. Its composition is a donor to Forest Atelier, not a new approval of production UI.

## What the product source supports

[Scene](../../reference/scene.md#entity-kinds) describes Point and Spot lights; Sky owns the Sun rather than a directional Scene light. Intensity can be zero; Point and Spot have different supported fields. A physical fixture, its emitter entities, editor-only guides, rendered illumination and a possible volumetric shaft are separate things. Do not draw a guide as if it were a visible beam, or infer a fixture from a light icon. Current renderer and environment limits live in [rendering](../../reference/rendering.md) and the [celestial research](../../plans/t2-visual-depth/celestial-environments.md); code and tests decide which editing paths are live.

A Scene cluster is a flat group of member IDs, not a nested assembly or linked prefab. Saved groups are detached copies on insertion: support is revalidated, each member is placed as ordinary Scene source, and an invalid member refuses the entire operation. Ceiling/overhead, wall and floor placement are meaningfully different. Group-first fixture selection can be convenient, while a later, explicitly scoped member edit should identify its reach. See [Scene group placement](../../reference/scene.md#entity-kinds) and [resources / My Objects](../../reference/resources.md#my-objects-library).

## Retained Light Card ingredients

A compact everyday composition brings **Brightness, Colour, Beam or Reach, and Shadow** together, with exact values accessible without crowding the first read. The historic study proposed:

- **Brightness:** a logarithmic relative scale with soft stops and an exact intensity field; zero is **Off**, not deletion. Opening a control must not clamp an out-of-range stored value; show it honestly until the creator chooses a new value.
- **White and Colour:** two views of one colour, not two competing values. A warmth ramp has named visual intentions; a colour view offers hue and colour amount. Switching views writes nothing, and an off-ramp value remains visibly kept. Avoid labelling an artistic warmth ramp as a physical Kelvin measurement.
- **Radial picker:** angle chooses hue; distance from a white centre chooses colour amount. A swatch and numerical/keyboard controls provide alternative access to the same value. Use the shared icon family for common operations; the historic **Aperture** study is a source of proportions, not a second icon authority.
- **Spot beam:** express *full width* and soft edge separately, using an explanatory sectional diagram. The underlying Spot field is a half-angle; avoid presenting that as the full cone. Keep exact units and limits honest. Point lights instead expose reach; a rendered guide is not a scale gizmo.

The old specimen's details (detents, dimensions, screen positions and selected-state colour) are design hypotheses, not constraints on the new shell. Keyboard equivalents, precise entry and cancellation should survive any redesign.

## Sky and the celestial distinction

Sky is global environment rather than a selected object. Keep temporal and spatial representations distinct: **time** is an authored temporal choice; an apparent **direction / altitude** is a spatial result or an explicit artistic override. They can be linked views of one evaluation, but a circular time control is not a physical celestial orbit. This distinction, associated with the earlier Concept C direction, survives even though its prior dial composition does not.

Current documented sky is stylized, not a geographic ephemeris: its heading is a world-relative noon bearing, not geographic north. A future geography/date/season instrument should label its mode and effective instant; a spatial direction can correspond to multiple dates, may be unreachable for a given site, and must not silently change latitude or north. Indoors, numerical and non-occluded alternatives matter. Natural and deliberately pinned/artistic directions should be distinguishable. Exposure for viewing, source brightness, weather and material response are different controls, even when the creator experiences them together. The [research](../../plans/t2-visual-depth/celestial-environments.md#7-the-celestial-dial-geometric-and-interaction-findings) discusses polar/zenith cases and alternatives; it is not a committed feature or new implementation.

Future optical inspection, atmosphere, weather, sun-patch placement and advanced source development deserve a spacious task instrument when invoked, not permanently disabled placeholders. Keep measurements separate from artistic display treatments and avoid promising physical accuracy without a qualified model.

## T2 handoff · shared mechanics, distinct light meaning

Spline's [light documentation](https://docs.spline.design/lighting/working-with-lights) separates shared and type-specific properties and locates ambient context in Environment, while Blender distinguishes an omnidirectional point from a directional cone in its [light-object documentation](https://docs.blender.org/manual/en/latest/render/lights/light_object.html). The useful lesson is progressive disclosure by **actual light type and scope**, not importing either application's light classes, defaults or rendering physics. A selected emitter can inherit the shared Move/Rotate sequence, axis constraints, snap, numerical input and Y-up global orientation; a beam-angle control is a separate optical operation, not an object-scale gizmo. Labels and contrast-backed guides must remain readable over bright and dark authored content; colour may help identify a live axis but must not be the only cue.

T2 should resolve how target direction, beam width and softness, source size, illumination, optical measurements and environmental time/geography are authored and evaluated; which are physical versus artistic; and what is source, derived feedback or a non-rendered guide. Specify exact scope and a reason with a recovery route for invalid domain operations. The shared transformation vocabulary already answers ordinary Move/Rotate, framing, projection and cancellation; specialized optics should extend it only where the light's meaning requires it. The referenced systems are design precedents, not evidence that their lighting or geographic features exist in Biskiq.
