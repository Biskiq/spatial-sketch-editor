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
- Sweep along a 3D spine, multi-section Loft with anchor-key correspondence, general Boolean operations, non-rigid Deformation, face-to-face fitted construction (`Fit`) and imported external meshes.
- Capabilities this pass deliberately did **not** implement, and must not be closed off by the specimen's simplifications: general-purpose geometric Bevel/Chamfer, controlled Shell/hollow construction, boundary-derived regions and generalized region refinement, open-surface construction alongside solids, independent face removal, surface thickness/solidify, generalized face and body operations across generator types, and more expressive composable solid *and* surface operations. Biskiq's creative model must not be constrained to exclusively solid-based or mesh-based authoring.

## Decisions and mechanisms from the consolidation pass

- **Inset is a hosted offset drawing, not a boolean.** `A.applyInsetRegion` creates a standalone drawing carrying `offsetOf: { partId, amount }`, positioned at the host top face with a small epsilon. This is why the accepted region is selectable and why the existing `regionInside` / `regionToFeature` Push/Pull paths work unchanged (join, recess, through). The offset is editable on the region while the parent keeps its own shape; a legacy `addOrUpdateInset` op is still evaluated for older documents but is no longer created by the UI. After a join/recess the region is consumed by `regionToFeature`, so re-invoking Inset is the way to recreate it.
- **Planar to spatial is an explicit axis gesture.** `X/Y/Z` inside the plane constrain the next segment; pressing the axis that leaves the plane calls `releasePlane`, lifts the existing points into `pts3d` and locks subsequent segments. Finishing uses `finishOutline`, so a planar closed region stays closed and a spatial curve stays open. There is one drawing model and one draft overlay.
- **One grid frame.** `gridFrameForView()` returns an identity frame for perspective and a cardinal rotation for aligned orthographic views; the renderer uploads it as `uModel` and colours the in-plane axes with the shared mineral pigments. The ground is a single adaptive grid — no per-drawing sheets.
- **Selection-first is one code path.** `selectionTargetFor(kind)` resolves an eligible selection and `beginSelectionAdjust` arms the same drag the pointer path would create, so `P/I/B/H` with a selection behaves identically to a drag that started on that geometry. Cancelling an armed drag restores the accepted state and clears previews.
- **Caption honesty is positional.** `effectiveAligned()` only reports a cardinal view when the camera actually sits on it, and the camera tween notifies the caption on every step, so the header caption, projection and navigator cannot drift apart.
- **Offset validity is a distance test, not an area test.** A large inward offset can invert a narrow face through its centre and still land inside it, so `offsetStaysInside` requires every offset vertex to stay inside the source ring *and* keep its promised distance from it. The same test now bounds Face Inset and the plan-based Shell wall, which is why a 180 mm-deep board reports a truthful ~89.5 mm maximum wall.

### Qualification follow-up (bounded)

- **Inset preview is a single pipeline.** `actions.previewInset` computes the world-space boundary ring; `tools.startInsetDrag` now stores that ring in `S.insetPreview.ring`, and the overlay in `tools.draftOverlay` renders it. The ring is present on both valid and invalid offsets, so the preview does not vanish when an offset becomes unsupported, and it clears on accept, cancel and tool switch.
- **Shell opening follows the acquired face.** `startShellDrag` derives the opening from the hovered face (top or bottom) instead of a fabricated `top`, and threads `openFaces: [opening]` through the temporary `verifiedMaxParam` operation, the live `setShell` preview, typed entry and final apply. The highlight in `stage.drawFaceHighlight` also covers the bottom face for Shell.
- **Constraint changes are non-destructive.** `lockCardinalSheet` no longer resets points: compatible rebases keep world positions, incompatible changes refuse with a reason, and spatial drawings are left untouched. `inferSheet` returns the cardinal view's plane (`cameraSheet`) for empty space, using the shared `CANONICAL_SHEETS` / `VIEW_SHEET_AXIS` table.
- **Acquisition is truthful.** `selectionTargetFor` and `selectionTargetReason` resolve the real hovered face via `hoveredHitFor`; Inset/Shell/Push/Bevel refusal text names the unsupported face instead of substituting `top`. Bevel's rim highlight uses the same hovered hit.
- **Shared Shell eligibility.** `shellFaceEligible`, `shellRefusalReason` and `insetRefusalReason` are the single source of truth used by both the tool-first dispatcher and selection-first `selectionTargetFor`/`selectionTargetReason`, so hover highlight, cursor affordance and operation eligibility agree. Unsupported faces never initiate adjustment; the acquired face becomes the opening.
- **Coplanar frame safety.** `sameFrame` distinguishes an identical coordinate frame from a merely coplanar one. `lockCardinalSheet` now rebases world positions whenever the frames differ, even when the planes are coplanar, so changing a constraint cannot silently translate or rotate authored points.

### Known specimen limitations

- Shell, Bevel and Turn evaluate representative geometry with approximate meshes: no general offset-surface solver, no exact feature evaluation order for stacked ops, and no arbitrary turned-body refinement. Preview and refusal are honest about these limits but are not production geometry.
- Insets are computed on the host's top-face outline; they do not follow curved or multi-face boundaries in general.
- An in-place numeric edit is validated against the current part; values that depend on other pending edits are not re-solved as a system.
- Learn fixtures are retained but incomplete and are excluded from qualification; the tutorial shell must be rebuilt on production instruments.

## Specimen vs Production Renderer

The specimen's `renderer.js` is a zero-dependency WebGL2 reference renderer for live interactive design validation; production renders through the established Threlte/Three/WebGPU pipeline with T2 Surface & Light materials and lighting.
