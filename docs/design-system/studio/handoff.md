# Object Studio · cross-discipline handoff

This note reconciles the shared shell, visual craft, spatial interaction, and copy/placement semantics established in Object Studio with **T1 World**, **T2 Surface & Light**, **T3 Experience**, and the **Art Director**.

## T1 · World & Spatial Interaction

1. **Shared Docked 3-Zone Viewport Header & Astrolabe Navigator:** Reconciled live in [`../interaction.html`](../interaction.html), [`../interaction.css`](../interaction.css), and [`../shared-spatial.js`](../shared-spatial.js). World and Studio share:
   - Center Viewport Header cluster: `Orientation (Global / Local)` · `Pivot (Origin / Center / Active)` · `Snap (⇧Tab)`.
   - Top-right XYZ navigator, simplified in this pass: three visible endpoints only (mineral X/Y/Z tips, hairline spokes, no negative tips, brass rings or dial ticks), clicking an axis aligns and clicking the aligned axis turns to the opposite view, plus the vertical frosted Navigation Capsule (`+`, `−`, `Ortho/Persp`, `Frame`). The same component is shared with World, so the simplification applies there too. View captions are re-derived from the camera each tween step; an oblique view can no longer display a cardinal caption.
   - Topbar right cluster: Save state, Undo/Redo icon triggers, Save.
   - Zero floating contextual pill bars obscuring subjects on the Stage.
2. **Independent Duplicate vs Explicit Linked Copy (reconciliation required):**
   - Inside Studio AND in World, ordinary duplication (`⌘D`, `Alt`-drag) creates an **independent copy** so edits never mutate siblings unexpectedly.
   - Shared geometry/definitions use an explicit **Linked copy** action (showing fern `∞` reach indicator and explicit `Make independent` escape hatch).
   - **T1 reconciliation:** World's existing placement duplication should adopt the exact same distinction — `Duplicate` creates a detached object definition copy, while `Linked placement` (or `Linked copy`) shares the underlying object definition and announces shared placement count when opened in Studio.
3. **Empty-Stage marquee selection & navigation parity:** Empty-Stage left-drag performs marquee box selection; orbit/pan remain reliably reachable via Right-drag, Middle-drag, `Alt+Left-drag`, `Shift+wheel`, compass drag, and rail `Orbit`/`Pan` tools.

## T2 · Surface & Light

- Studio's **Finish** swatches (`Oiled oak`, `Walnut`, `Ivory lacquer`, `Sage paint`, `Terracotta`, `Brushed brass`, `Graphite steel`) and **Workshop / Daylight** lighting toggle in the Viewport Header `Overlays` popover are placeholders for T2's contextual **Surface** and **Environment** instruments.
- Studio never invents a permanent fourth workspace tab for materials; T2's deeper finish/coating/mapping controls invoke contextually from Properties or the Viewport Header Overlays/Surface trigger.

## T3 · Experience

- Experience shares the identical four-band Forest Atelier chassis: Pine Menu Bar (with Undo/Redo/Save), Forest Workspace Ribbon (`World | Studio | Experience` + `Find command`), Docked 3-Zone Viewport Header (substituting Experience framing/View controls in Left/Right zones while preserving shared Navigation & Projection), and the Quiet-Paper Inspector.
- All Studio camera framing (`F`, `Home`, `Num 1/3/5/7/9`, Astrolabe compass) routes through `@portfolio/camera-core`, preserving the single Camera authority across Experience and Studio.

## Art Director · Forest Atelier Visual Craft

- **Palette & surface restraint:** Deep pine (`#162E22`) menu/status edges, forest (`#1D3B2A`) chassis, warm parchment (`#EBE7DB`) docked Viewport Header and inspector bands, warm ivory (`#F5F2E9`) working paper, and refined mineral axis pigments (`#C85A4C` Terracotta X, `#5C9450` Sage-Emerald Y, `#5785C4` Slate-Cerulean Z) that harmonize with the atelier palette while remaining unmistakably R/G/B.
- **Quiet-Paper rest-vs-edit fields:** Resting Properties values sit flush on warm ivory with a hairline bottom rule and right-aligned tabular monospace numerals. Editing happens in place — no bordered white overlay boxes, no Apply/Cancel cards, no layout jump — with a subtle focus underline; `Enter` accepts and `Esc` restores. Hierarchy names rename on double-click. Transform `X/Y/Z` rows use subtle mineral-axis left ticks in a recessed parchment strip.
- **Iconography and cursor truthfulness:** unified 1.4px round-cap stroke family across the 24×24 tool rail and 16×16 Hierarchy tree icons (Group, Extrude, Revolve/Lathe, 2D Drawing, Spatial curve, Reference Plane/Axis, Library Asset, Caliper Measure) — zero raw Unicode symbols. Cursors match affordances: text only on real fields, pointer only on real commands and draggable values, default on read-only labels and section headings.
- **Quiet Stage marks:** the adaptive grid shares the Stage with a compact point, contour or tint for semantic selection and a champagne outline for bodies. Hover is lighter than persistent selection. Preview updates selected geometry. Properties carries eligible commands.
- **Expressions in the native palette:** fern emphasis on `ƒx` and a wrapping expression line distinguish driven fields on the same warm paper. Values presents dependency targets and usage counts with compact rules.
- **Visual quality gate:** All future production PRs and specimens must pass visual craft, contrast, and zero-overlap verification across `1440×900`, `1280×800`, `1024×768`, and Split 2D — visual polish is part of acceptance, never deferred indefinitely.
