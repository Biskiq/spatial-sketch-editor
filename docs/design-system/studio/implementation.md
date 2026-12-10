# Object Studio · implementation & extension guide

This guide maps the **Graduated Composable Construction** specimen back to Biskiq's production architecture and domain contracts (`docs/reference/scene.md`, `docs/reference/layout.md`, `docs/reference/camera.md`, `docs/reference/resources.md`), separating immediate UX/shell work from geometry and domain-schema extensions.

## Architectural boundaries (non-negotiable)

1. **One Camera authority (`@portfolio/camera-core`).** All navigation, framing, orthographic alignment, and projection toggles route through the single Camera authority — never a second navigation controller.
2. **Distinct semantic authorities (`ProjectEnvelope` F2).** Scene, Layout, Camera, Experience, and typed Resources remain separate units. New Studio domains (e.g., independent Reference Planes/Axes or reusable assembly definitions) declare explicit schema units/fields under their owning authority rather than hiding inside another document.
3. **Authored truth vs derived state.** Persist semantic drawings, ordered operation specs (`ops[]`), transforms, hierarchy parentage, named parameters, and affine bindings — never generated meshes, WebGPU buffers, selection, gizmos, or held drafts.
4. **Visitor isolation (`npm run test:arch`).** Visitor `/p/[publicationId]` and Preview import only runtime-safe evaluators and render layers, excluding editor session, gizmos, selection, and authoring chrome.
5. **Dependency licensing & representation pragmatism (`docs/reference/resources.md`).** Respect existing repository dependency licensing constraints. Unify the creator's modelling UX without prematurely mandating a single universal B-rep geometry representation or external CAD kernel; keep the evaluator modular behind typed operation contracts so analytic extruded/revolved meshes and future solid/curve evaluators can evolve cleanly.

## Reuse of shared spatial interaction

The specimen extracts canonical spatial math, axis/plane constraint cycling, modal Move/Rotate/Scale solvers, 3D handle rendering/hit-testing, and the **Brass-and-Vellum Astrolabe XYZ Navigator** into [`../shared-spatial.js`](../shared-spatial.js), consumed verbatim by both `../interaction.html` (World/Experience) and `studio/index.html` (Studio).

**Production directive:** Extract one shared Svelte/Threlte spatial interaction controller and Viewport Header component set used identically across World, Studio, and Experience. Do not re-implement separate gizmo math, orientation compasses, or modal G/R/S lifecycles inside Studio.

## Sequence

### 1. Immediate UX & Shell work (buildable on landed contracts)

- **Unified Forest Atelier Shell & Docked 3-Zone Viewport Header:** Move Orientation/Pivot/Snap, View Layout (`3D | Split | 2D`), Peek (`C`), Overlays popover, and contextual selection/draft commands into the docked header; retire floating context pills and the permanent `Recipe` tab.
- **Brass-and-Vellum Astrolabe XYZ Navigator + unified Navigation Capsule:** Shared component across World, Studio, and Experience.
- **Quiet-Paper Properties Inspector:** Rest-vs-edit flush hairline inputs, right-aligned tabular numerals, one `ƒx` expression disclosure, axis-coded `X/Y/Z` transform strips, and inline construction lineage pills.
- **Empty-Stage marquee selection & reliable trackpad/mouse navigation alternatives.**
- **Parametric authoring on admitted Scene ports:** [Scene](../../reference/scene.md) defines stable parameter identities, typed bindings, affine sums and repeat semantics. Use the native planner for value edits, expression changes and Unbind. Add the authoring disclosure, compatible-parameter lookup, explicit driver chooser, stable rename and dependency view on that model.
- **Continuous live `Measure` (`M`)** with `ΔX/ΔY/ΔZ` projection legs and `Values` copy (ephemeral editor session state, zero schema change).
- **Truthful local held-attempt feedback:** Keep attempted vs accepted values in editor session state, highlight only the attempted field, and gate one-click repair offers behind verified validation (`verifiedMaxParam`).

### 2. Bounded Production Extensions (require Scene / Geometry-core contract work)

Each item below requires an explicit schema version bump (`unsupported_format_version` refusal coverage per family) and corresponding `@portfolio/geometry-core` evaluator work:

- **Ordered `part.ops[]` pipeline & universal Shell / Bevel / Face Inset:** Extend geometry-core beyond fixed extrude + hole evaluation to support ordered `[extrude|revolve, inset?, shell?, bevel?]` with domain-level pinch/fold diagnostics and exact `[u, v]` failure loci (retiring any Vessel-specific schema path).
- **Standalone & shared Drawings + Standing planes + 3D spatial paths:** First-class drawing entities (`standalone: boolean`, `standing: boolean`, `spatial: boolean`, normalized base-center origin) plus independent `refs[]` (planes/axes).
- **On-curve cubic Bezier tangent handles:** Extend anchor records with optional `[hIn, hOut, broken]` tangent vectors evaluated via centripetal auto-tangents when omitted.
- **Nested Groups & pose-preserving Reparenting:** Add `groups[]` with `parentId` and TRS transform composition; preserve world pose on reparenting via `decomposeTRS(inv(newParentWorld) * entityWorld)`.
- **Explicit Linked Copies & My Objects Library:** Distinguish independent duplication (`⌘D`) from explicit link groups (`part.link`), and add detached reusable object/group capture & insertion reconciled with T1 World placement semantics.
- **Semantic geometry selection:** session selection needs owner and evaluator-provided element identities. Extend geometry evaluation with stable region and boundary provenance through refinement and remeshing. Establish parameter-aware local operation contracts per supported geometry family.
- **Repeat `Span` mode:** Add `mode: 'spacing' | 'span'` and total `length` alongside existing spacing repeats.

### 3. Future Research (out of current production scope)

Documented in [Studies of future construction](./studies.html) only:
- Sweep along a 3D spine, multi-section Loft with anchor-key correspondence, general Boolean operations, non-rigid Deformation, face-to-face fitted construction (`Fit`) and imported external meshes.
- Capabilities this pass deliberately did **not** implement, and must not be closed off by the specimen's simplifications: general-purpose geometric Bevel/Chamfer, controlled Shell/hollow construction, boundary-derived regions and generalized region refinement, open-surface construction alongside solids, independent face removal, surface thickness/solidify, generalized face and body operations across generator types, and more expressive composable solid *and* surface operations. Biskiq's creative model must not be constrained to exclusively solid-based or mesh-based authoring.

## Specimen mechanisms and production implications

- **One selection and operation lifecycle.** The Stage resolves authored anchors, sampled authored segments and qualified regions. Mesh hits supply visibility and surface acquisition. Source keys supply identity. Session selection keeps one optional precision reference alongside its owner, and evaluated geometry supplies picking and ink. Production should resolve through the selection facade, validate on source changes and share command preview and Undo.
- **Local refinement writes source.** Opening adjustment edits one silhouette endpoint and evaluates the same Turn and Shell. A side face offset moves two authored segment endpoints. A top face edit changes the extrusion extent. These are working examples of the [interaction mappings](./interaction.md#precision-selection-and-local-refinement). Production chooses the correct source operation for each semantic edit, including dependency resolution where a driven dimension constrains the source.
- **Bounded geometry.** Plain extrusions and planar drawings supply representative selectable surfaces. Curved sides, blended extrusions, patterned openings, repeat member sub-elements and generalized topology editing need further provenance and semantics. Driven size can prevent a profile change in the specimen. Open Turn silhouettes can be shelled. Bottom Shell on a plain extrusion builds a bottom cavity. Through, inset and recessed details require feature-to-cavity evaluation before they can compose with a bottom cavity.
- **One expression instrument.** Properties and Repeat share the `ƒx` editor, automatic `=` entry and compatible operand lookup. Values edits identities and inspects dependencies. Plain numbers solve through the model. An ambiguous edit carries the proposed target and value to explicit driver selection. Store stable driver IDs and typed affine terms. Validate evaluated dependants before accepting. Unbind writes the evaluated field into independent source.
- **Geometry preview stays derived.** Inset uses a hosted offset drawing and displays the computed boundary during valid and refused previews. Its accepted region uses the join, recess and through paths. Compatible drawing frame changes rebase authored points and preserve their world placement. Incompatible changes refuse. Cardinal draw inference and the adaptive Stage grid use the same plane vocabulary.
- **Visual state stays local.** Use champagne ink for semantic Stage selection, quiet paper for all numeric fields, fern emphasis for an active `ƒx`, and amber for genuine refusal. Show the selected element and its eligible operations in Properties.
- **Outside this closeout:** arbitrary face motion and scaling, reconstructed surfaces, a general constraint solver, programmable expressions and Learn development. The Scene and geometry contracts govern native capabilities.

## Specimen vs Production Renderer

The specimen's `renderer.js` is a zero-dependency WebGL2 reference renderer for live interactive design validation; production renders through the established Threlte/Three/WebGPU pipeline with T2 Surface & Light materials and lighting.
