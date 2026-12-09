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

## Work classification: Immediate UX vs Production Extensions vs Future Research

### 1. Immediate UX & Shell work (buildable on landed contracts)

- **Unified Forest Atelier Shell & Docked 3-Zone Viewport Header:** Move Orientation/Pivot/Snap, View Layout (`3D | Split | 2D`), Peek (`C`), Overlays popover, and contextual selection/draft commands into the docked header; retire floating context pills and the permanent `Recipe` tab.
- **Brass-and-Vellum Astrolabe XYZ Navigator + unified Navigation Capsule:** Shared component across World, Studio, and Experience.
- **Quiet-Paper Properties Inspector:** Rest-vs-edit flush hairline inputs, right-aligned tabular numerals, whisper-quiet `Name` affordances, axis-coded `X/Y/Z` transform strips, and inline construction lineage pills.
- **Empty-Stage marquee selection & reliable trackpad/mouse navigation alternatives.**
- **Multi-term affine `=` expressions & explicit Multi-Driver Chooser:** `docs/reference/scene.md` (`edit-object-parametric`) already admits multi-term affine sums `c + Σ(k_i · p_i)`; parsing multi-term expressions and presenting an explicit driver chooser on ambiguous driven edits is pure editor UX over the landed parametric model.
- **Continuous live `Measure` (`M`)** with `ΔX/ΔY/ΔZ` projection legs and `Values` copy (ephemeral editor session state, zero schema change).
- **Truthful local held-attempt feedback:** Keep attempted vs accepted values in editor session state, highlight only the attempted field, and gate one-click repair offers behind verified validation (`verifiedMaxParam`).

### 2. Bounded Production Extensions (require Scene / Geometry-core contract work)

Each item below requires an explicit schema version bump (`unsupported_format_version` refusal coverage per family) and corresponding `@portfolio/geometry-core` evaluator work:

- **Ordered `part.ops[]` pipeline & universal Shell / Bevel / Face Inset:** Extend geometry-core beyond fixed extrude + hole evaluation to support ordered `[extrude|revolve, inset?, shell?, bevel?]` with domain-level pinch/fold diagnostics and exact `[u, v]` failure loci (retiring any Vessel-specific schema path).
- **Standalone & shared Drawings + Standing planes + 3D spatial paths:** First-class drawing entities (`standalone: boolean`, `standing: boolean`, `spatial: boolean`, normalized base-center origin) plus independent `refs[]` (planes/axes).
- **On-curve cubic Bezier tangent handles:** Extend anchor records with optional `[hIn, hOut, broken]` tangent vectors evaluated via centripetal auto-tangents when omitted.
- **Nested Groups & pose-preserving Reparenting:** Add `groups[]` with `parentId` and TRS transform composition; preserve world pose on reparenting via `decomposeTRS(inv(newParentWorld) * entityWorld)`.
- **Explicit Linked Copies & My Objects Library:** Distinguish independent duplication (`⌘D`) from explicit link groups (`part.link`), and add detached reusable object/group capture & insertion reconciled with T1 World placement semantics.
- **Repeat `Span` mode:** Add `mode: 'spacing' | 'span'` and total `length` alongside existing spacing repeats.

### 3. Future Research (out of current production scope)

Documented in [Studies of future construction](./studies.html) only:
- Sweep along 3D spine, multi-section Loft with anchor-key correspondence, general Boolean solid operations, non-rigid Deformation, face-to-face Fitted construction (`Fit`), and Imported external meshes.

## Specimen vs Production Renderer

The specimen's `renderer.js` is a zero-dependency WebGL2 reference renderer for live interactive design validation; production renders through the established Threlte/Three/WebGPU pipeline with T2 Surface & Light materials and lighting.
