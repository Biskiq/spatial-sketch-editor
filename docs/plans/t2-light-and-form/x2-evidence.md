# X2 · Miniature optics and the Living Maquette: evidence

**Status: implemented on `x2-living-maquette`; owner review and acceptance
pending. Not merged or enqueued.** All figures below were produced from this
worktree on the owner's machine with the real production renderer on WebGPU and
WebGL2, unless a section says otherwise. The Scene 27 contract extends X1's
`x1-evidence.md` and `x1-presentation-proposal.md`.

## What is implemented

### Scene 27 presentation and migration

`environment.presentation` now holds either X1's `illustrated`/`painterly`
record or X2's `miniature` record:

```json
{
  "kind": "miniature",
  "lookScale": 0.05,
  "focusMeters": 6,
  "aperture": 2,
  "halo": 0.65,
  "sourceAngularScale": { "kind": "artistic", "scale": 1.8 }
}
```

- `lookScale` `k` is dimensionless in `[0.02, 1]`; `1` is architectural scale,
  smaller values read as a smaller maquette without rescaling geometry.
- `focusMeters` is an optional metric world distance in `[0.05, 1000]`;
  absence uses the evaluated Camera focus-target distance. It is a
  presentation input, not a second Camera solver and does not replace the
  authoring Camera's focus semantics.
- `aperture` is an optional thin-lens f-number `N` in `[0, 32]`; `0` or
  absence is exact blur identity.
- `halo` is a bounded bright-print energy strength in `[0, 1]`.
- `sourceAngularScale` is an optional tagged
  `{ kind: 'artistic', scale }` G1 angular multiplier in `[0.25, 4]`. It is
  presentation state, never physical calibration.
- Unknown keys and out-of-range values are refused by the strict Scene reader.
- Scene unit `formatVersion` is **27**. Scene 26 documents migrate losslessly
  with their X1 colour record intact and no `presentation` member added when
  absent (Physical). A Scene 26 document carrying a miniature record is
  refused; a Scene 25 document carrying any presentation is still refused.
- Physical presentation remains the absent record. Architectural scale is
  stored as the miniature record `lookScale: 1, aperture: 0, halo: 0`, which
  resolves to exact zero-aperture identity. It is one saved World record, not a
  second effect stack.

The Looks panel writes this record through the existing acceptance
coordinator. Save, Undo/Redo and cold reopen preserve it. Stage and detached
Preview read the same accepted record.

### Virtual thin lens and bounded depth blur

`apps/editor/src/lib/render/presentation/optics/thin-lens.ts` is a pure
presentation resolver over one sample of the already evaluated Camera:

- fixed sensor height `h = 0.024 m`;
  `f = h / (2 tan(FOV/2))`;
- represented focus distance `k z_f`; the lens requires `k z_f > f` and reports
  `unavailable` with an explicit reason rather than blurring when the lens is
  outside its range (invalid focus, focus before focal, invalid camera or
  missing camera);
- represented sensor CoC diameter
  `d = |f² (k z − k z_f) / (N k z (k z_f − f))|`, with signed preview radius
  negative nearer than focus, positive farther than focus;
- preview blur radius is clamped by recipe to **12 px** and the resolver
  exposes both the clamp value and the requested maximum;
- camera projection and framing are untouched. Orthographic and
  projective-transition views return the explicit `orthographic-sharp`
  identity; Perspective remains perspective;
- absence of a miniature, a non-miniature presentation, or zero aperture
  returns exact identity (`physical` / `zero-aperture`).

`mixed-pass.ts` implements the production route for both WebGPU and WebGL2:

- World renders into a non-MSAA RGBA16F target with sampleable Depth32F; the
  colour is linear scene colour;
- a single `Fn`-wrapped fragment gather runs a fixed **32-tap** golden-angle
  spiral disk. Each tap reads linear colour and view depth, evaluates signed
  CoC from the same thin-lens formula, and accepts samples by coverage radius,
  near/far occlusion tolerance and near/far inclusion rules. Near samples
  spread over nearer pixels (foreground dilation); far samples are accepted
  only where the centre is beyond focus or the tap covers the pixel, so
  foreground edges keep their dark core and sharp foreground detail is not
  smeared by background;
- the bounded gather adds the bright-print halo below display grading; the
  graded result is written back with the depth attachment preserved;
- Stage editor ink then composites ungraded on the preserved depth, so ink is
  not blurred, graded or haloed; Preview has no ink layer and issues four
  internal draws (World, 32-tap gather, grade/writeback, sRGB present); Stage
  with ink issues five (adding the ink composite);
- calibrated and spatial response paths both have lens variants
  (`calibrated-lens-{plain,mixed}`, `spatial-lens-{plain,mixed}`). The
  ordinary non-lens routes are byte-for-byte unchanged;
- plain lens resource cost is **20 bytes per pixel** (RGBA16F colour 8,
  Depth32F depth 4, RGBA16F scratch 8); targets resize with the viewport and
  idle frames submit no lens/DoF/mixed work.

### Miniature material perception and artistic source size

- **C1 material variant.** `miniatureSolidWoodPlan` derives a presentation plan
  from C1's metric `SolidWoodMaterialPlan`; the authored plan and material
  source are never mutated. It sets `presentationDetailScale = k`, scales the
  metric stock coordinate so fibre, ring and pore features read larger at
  smaller `k`, softens the C1 grain relief, and widens the C1 metric bevel
  within a bounded share of the smallest half-extent. At `k = 1` the authored
  plan object is returned unchanged. `scene-finish.ts` selects this variant for
  the production solid-wood finish; the production integration test verifies
  the rendered Kit is derived from the plan and reproducible.
- **G1 artistic area-source angular size.** An explicitly tagged artistic
  multiplier changes only the raster-resolution area-light rectangle and its
  luminance (total emitted flux is preserved: width and height multiply by the
  scale, luminance divides by its square). The descriptor carries the tagged
  artistic record and the retained physical `{width, height, luminance}`.
  `punctualSources` and the settled bounce key read the retained physical
  source, so physical transport and calibration readings are identical; the
  artistic descriptor and its raster light key are distinct. Scale `1` or an
  inspection treatment yields the physical descriptor unchanged.
- **Artistic source identity.** The artistic departure changes the raster
  light descriptor key (`|artistic:<scale>` suffix in `lightKey`), separate from
  the physical key. `physicalLightKey` reads the retained physical width,
  height and luminance and stays equal, and `punctualSources` plus the settled
  bounce key read that physical source. A lens blur change does not invalidate
  physical transport or optical products; an artistic light change invalidates
  only the raster artistic descriptor.

### Calibration and protected paths

Physical calibration queries keep reading the physical effective state:
presentation records, lens settings and artistic source departures are absent
from optical keys. The G1 physical source and bounce keys are proven equal
while the artistic raster key is distinct. Calibrated Artwork remains excluded
from X1 marks and tone, and zero-aperture/architectural/physical returns exact
blur-free identity. Stage editor ink is composited after the lens on the
preserved depth; its measured pixel is identical in Physical and Miniature
(even with the lens active). The optional bloom/motion-blur comparisons were
evaluated and not adopted (see below), so no extra post-stack touches Artwork
or overlays.

## Independent thin-lens reference and harness qualification

`tests/e2e/x2-qualification/run.mjs` renders the production path in a bare
Vite harness World on both backends and compares it with an independent
thin-lens implementation written only from the accepted equations. The
harness configuration is `k = 0.05`, `N = 2`, focus `6 m`, vertical FOV `50°`,
sensor height `0.024 m`, viewport `960 × 600`, 32 taps, preview clamp `12 px`.
The independent oracle and the production resolver agree at every tested depth
to better than `1e-6 px` on both backends:

| Depth (m) | Independent signed radius (px) | Production signed radius (px) |
| ---: | ---: | ---: |
| 4.5 | −5.0304208 | −5.0304208 |
| 6.0 (focus) | 0 | 0 |
| 9.0 | +5.0304208 | +5.0304208 |
| 13.9 | +8.5770485 | +8.5770485 |
| 14.0 | +8.6235786 | +8.6235786 |

The production focal length for this camera is `0.0257340830 m`; the resolver
reports `sampleCount: 32`, `previewBlurRadiusPx: 12`, and
`previewBlurRadiusClamped: true` for the low-f-number clamp case.

| Reading (both backends unless noted) | WebGPU | WebGL2 |
| --- | --- | --- |
| Physical path / lens frames | `calibrated` / 0 | `calibrated` / 0 |
| Architectural (`k=1, N=0`) path | `calibrated`, `zero-aperture` | same |
| Architectural changed pixels vs Physical | 0 | 0 |
| Zero-aperture miniature with halo changed px vs Physical | 0 | 0 |
| Illustrated record alone changed px vs Physical | 0 | 0 |
| Auto focus vs explicit 6 m changed px | 0 | 0 |
| Miniature plain path / draws | `calibrated-lens-plain` / 4 | same |
| Spatial-response lens path / draws | `spatial-lens-plain` / 4 | same |
| Focus marker width, centre / corner (Physical → Miniature) | 1 → 1 / 1 → 1 px | same |
| Centre marker edge alignment error to Camera projection | 0.0755 px | 0.0755 px |
| Corner marker edge alignment error to Camera projection | 0.0543 px | 0.0543 px |
| Near bar width (Physical → Miniature), oracle radius | 2 → 8 px, 5.03 px | same |
| Far bar width (Physical → Miniature), oracle radius | 1 → 14 px, 8.62 px | same |
| Far/near broadening excess ratio, oracle ratio | 2.17, 1.714 | same |
| Focused railing width (Physical → Miniature) | 2 → 1 px | same |
| Clamped low-f-number near bar width | 14 px (requested max 2225.96 px clamped to 12) | same |
| Foreground railing width (Physical → Miniature) | 26 → 39 px | same |
| Foreground railing dark core min / distant background luma | 33.2 / 178.4 | same |
| Halo ring around bright print: mean Δ luma / max Δ luma / pixels | +10.36 / +35.99 / 3640 | same |
| Halo distant-corner control luma (halo off → on) | 178.374 → 178.374 | same |
| Protected ink pixel (Physical → Miniature) | `[243, 63, 225]` → `[243, 63, 225]` | same |
| Ink path / draws; no-ink pixel | `calibrated-lens-mixed` / 5; `[173, 179, 188]` | same |
| C1 material variant changed px / max channel Δ | 11,641 / 63 | 11,640 / 63 |
| C1 wood region mean luma (base → variant) | 113.25 → 116.51 | 113.25 → 116.51 |
| Saved architectural, miniature, illustrated cold-reopen changed px | 0 / 0 / 0 | 0 / 0 / 0 |
| Model move / relight change | model X 609.56 → 636.37; 1629 relit px | same |
| Attachment bytes at 960 × 600 / at 800 × 500 | 11,520,000 / 8,000,000 (20 B/px) | same |
| Idle lens + DoF + mixed frame deltas over 300 ms | 0 + 0 + 0 | 0 + 0 + 0 |
| Browser / shader errors and harness failures | 0 / 0 | 0 / 0 |

The foreground-railing width is measured where the near railing occludes a
bright background; the miniature's dark core is preserved while the railing
broadens by 13 px. The focused railing at the focus plane stays sharp while
the near and far bars broaden. The `spatial-lens-plain` check confirms the
existing spatial response route is retained with the lens active. The C1
material comparison runs at zero aperture so the change is material, not blur.

The harness also saves three Worlds (architectural, miniature, illustrated)
with different model positions and Sun intensities, reloads the page, restores
each and compares frames exactly: all three reproduce 0 changed pixels and the
moved model returns to its saved projection (`modelX` restored). Motion plates
`motion-{0,6,12,18}.png` orbit the Camera at normal speed; there is no temporal
history and the idle counters stay at zero.

## Production Stage and detached Preview qualification

`tests/e2e/x2-qualification/stage.mjs` drives two fresh seeded LF1 Study
projects (one per backend) through the real `/project/<id>/spatial` Stage and
detached Preview, using the Environment → Looks controls and the real Save,
Undo/Redo, cold reopen and Stage drag gizmo. Both reports are in
`apps/editor/tests/e2e/x2-qualification/evidence/stage/`.

| Reading | WebGPU | WebGL2 |
| --- | --- | --- |
| Architectural Stage mean │Δ│ vs Physical | 0.040 | 0.040 |
| Miniature preset Stage mean │Δ│ vs Physical | 0.918 | 0.920 |
| Miniature edited Stage mean │Δ│ vs preset | 0.313 | 0.312 |
| Miniature edited Stage mean │Δ│ vs Physical | 1.174 | 1.174 |
| Illustrated Stage mean │Δ│ vs Physical | 1.565 | 1.572 |
| Illustrated Stage mean │Δ│ vs Miniature | 2.460 | 2.469 |
| Stage Undo / Redo frame difference | 0.000 / 0.000 | 0.000 / 0.000 |
| Model move / relight frame difference | 0.538 / 1.432 | 0.537 / 1.432 |
| Sculpture displacement on reopen | 1.7408 m | 1.7408 m |
| Saved architectural Stage / Preview reopen difference | 0.496 / 0.000 | 0.495 / 0.000 |
| Saved miniature Stage / Preview reopen difference | 0.000 / 0.000 | 0.000 / 0.000 |
| Saved illustrated Stage / Preview reopen difference | 0.000 / 0.000 | 0.000 / 0.000 |
| Miniature Stage path / draws | `calibrated-lens-mixed` / 5 | same |
| Miniature Preview path / draws | `calibrated-lens-plain` / 4 | same |
| Miniature Stage / Preview attachment bytes | 23,968,000 / 25,200,000 | same |
| Miniature Stage / Preview idle lens + DoF + mixed frame deltas over 1000 ms | 0 / 0 / 0 | 0 / 0 / 0 |
| Sky change after stage relight; saved source exact | true; all records exact | true; all records exact |
| Browser / shader errors and harness failures | 0 / 0 | 0 / 0 |

State records saved in the production source and read after cold reopen:

- **Architectural:** `{ kind: 'miniature', lookScale: 1, aperture: 0, halo: 0 }`
  (plain `calibrated` Stage and Preview, exact zero-aperture identity; focus
  and artistic source default omitted);
- **Miniature edited:** `{ kind: 'miniature', lookScale: 0.05, aperture: 2,
  halo: 0.65, sourceAngularScale: { kind: 'artistic', scale: 1.8 } }`; the
  metric focus input is driven to 6 m to verify explicit focus and then cleared,
  so the saved record omits `focusMeters` and resolves through the evaluated
  Camera focus target. After reopening, the Stage shows the blank auto-focus
  input, the saved source record omits `focusMeters`, and Stage/Preview both
  resolve the lens with the same controls;
- **Illustrated:** `{ kind: 'illustrated', seed: 7031, markMeters: 0.16, edge:
  0.9, tone: 0.55, palette: 'limited' }`.

Production idle is measured on the live app, not only the bare harness. With
Miniature active and no input for a 1000 ms window, `stage.mjs` requires
`lensFrames`, `dofFrames` and `mixedFrames` deltas of zero on Stage after
Miniature authoring, Stage after cold reopen, and Preview on both the saved and
reopened miniature visits. Both backends measure zero on every check. The
Stage and Preview tasks request frames only on an actual pose, weather-cell or
accepted-state change, and Preview no longer forces `renderMode="always"`.

The miniature record is reauthored after the model move and Sky relight, saved,
and reopened; the Stage and Preview paths remain the lens variants with the
same bounded attachments. Undo/Redo after architectural state returns exact
frames, and the reopened Stage differs only at the tolerance of camera/AA
sampling for the architectural state (0.495–0.496 mean │Δ│), while cold reopen
reproduces the miniature and illustrated Stage frames exactly and Preview
reproduces all three states exactly (0.000). Stage shows the X1/Stage ink and
sun-path overlay sharp over the blurred World, and the World-plus-halo
miniature frame differs measurably from Architectural and Illustrated. The Stage specimen's auto focus places the focus plane on the
evaluated Camera target, so its overview-frame differences are smaller than
the harness plates at explicit 6 m focus (the harness also proves explicit
6 m and auto focus changed 0 px against each other). Plates are in `evidence/stage/` (`webgpu-` and `webgl2-` prefixes):
`stage-physical`, `stage-architectural`, `stage-miniature-preset`,
`stage-miniature-edited`, `stage-after-move`, `stage-relit`, `stage-illustrated`,
`stage-reopened-*`, and the corresponding `preview-*` plates. The real Study
Artwork is framed on the wall and carries no marks or tone overlay.

## Optional bloom and motion-blur comparisons

The programme asked X2 to evaluate the donor thresholded reduced-mip bloom and
velocity-tile motion blur as optional preview plate comparisons, and to adopt
them only with evidence of visual benefit, bounded cost and compatibility with
protected presentation paths. **Decision: neither is adopted for X2.**

- **Bloom — rejected.** The production thin-lens gather already produces a
  localized, bounded bright-print halo in the same fixed 32-tap disk: at the
  harness bright print it raises the surrounding ring by +10.36 mean luma
  (max +36) while leaving the distant wall-control pixel unchanged
  (178.374), and it sits below output grading and before the protected ink
  composite. A separate thresholded reduced-mip bloom would add a half-float
  mip chain and extra passes to every lens frame (above the current 20 B/px
  and 4/5 draws), would spread bright energy across the whole screen without
  a depth-aware disk, and would need an extra mask to stay outside calibrated
  Artwork and protected overlays. It duplicates the existing halo capability
  without demonstrated visual gain; halo strength remains an explicit 0–1
  author control.
- **Motion blur — rejected.** Native frames are deterministic single-view
  renders: four normal-speed orbit plates (`0, 6, 12, 18°`), finite idle
  (0 lens/DoF/mixed frames over 300 ms) and exact cold-reopen pixel identity
  are part of the qualification. Velocity-tile shutter blur requires
  previous-projection/velocity history, extra transient targets and
  per-frame accumulation; stopping submission at motion end and resetting on
  view cuts, Undo and reopen would add state that this working Maquette does
  not need for its miniature optical read. Without an Artwork/overlay mask it
  would also blur protected artwork and ink. The still and orbit plates show
  no visual need that the thin-lens depth treatment does not already serve,
  so no temporal history is introduced.

A generic screen-space blur/post stack was also rejected: it cannot preserve
foreground coverage, signed near/far CoC, depth for Stage ink or exact
zero-aperture identity, and would reimplement an effect system instead of
extending X1's presentation authority. A true World rescale or material-source
edit was rejected because the commission requires unchanged geometry,
dimensions and Camera framing.

## Approximation limits, assumptions and owner visual checks

### Numerical and visual limits

- The gather is a deterministic 32-tap golden-angle spiral with a 0.5 px
  coverage offset, not a stochastic aperture-disk integrator or denoiser. It
  has no blue-noise jitter and no temporal accumulation, by design, so cold
  reopen is exact and idle is finite. At strong blur the measured 10–90 %
  edge-width growth is wider than the geometric oracle radius (near 6 px vs
  5.03 px, far 13 px vs 8.62 px; observed excess ratio 2.17 vs oracle 1.71);
  these are profile-width vs CoC-radius measures of the bounded approximation,
  not a claim of exact disk support. Fine high-contrast detail can show
  discrete spiral behaviour at the clamp limit.
- The preview radius is clamped to 12 px for the recipe. The low-f-number
  clamp case requests a 2225.96 px radius and renders bounded blur (near bar
  14 px) without letting a lens amount allocate unbounded work or swamp the
  frame.
- Near and far samples use an occlusion tolerance
  `max(max(z)*0.002, 0.02)` and asymmetric acceptance: far taps are accepted
  only where the centre is beyond focus or the tap covers the pixel. This
  preserves foreground dark cores and prevents fireflies/leaks, but it is a
  depth-screen approximation, not a geometric ray-traced occlusion test; thin
  objects outside the 32 taps and depth discontinuities thinner than the
  tolerance are approximated.
- Halo is a brightness-gated energy average over the same disk (smoothstep
  `0.8–1.8` linear luma, gain `halo × 0.75`); its footprint is bounded by the
  12 px preview radius and it is absent on exact identity paths. At high halo
  and strong defocus it visibly spreads bright walls/windows, as intended by
  the control; the aesthetic strength is an owner choice.
- The focal model uses a fixed 0.024 m sensor height and the evaluated Camera
  vertical FOV. Orthographic and projective-transition views stay sharp;
  non-perspective optics are not simulated. Missing/invalid Camera or
  focus-before-focal returns `unavailable` with an explicit reason, while
  absent presentation/zero aperture returns identity.
- C1 miniature detail changes are a derived presentation plan over the
  authored solid-wood recipe; they do not rewrite material source, geometry or
  stored material records. G1 artistic source size preserves total flux but is
  a raster-descriptor departure only; physical transport reads the retained
  physical source.
- Resource evidence covers two backends on the same ANGLE/Metal machine. No
  other GPU or driver was tested, and no frame-rate target or long-run
  residency soak beyond the finite-idle and attachment-byte checks is claimed.

### Separation of the claims

- **Numerical correctness:** the independent thin-lens oracle agreement
  (`< 1e-6 px`), focus marker edge alignment (`0.0755 px` centre / `0.0543 px`
  corner), near/far broadening, focused railing sharpness, foreground width
  and dark core, 12 px clamp, halo ring/control, zero-aperture/architectural/
  physical/illustrated pixel identity, C1 material difference, resource bytes,
  bare-harness and production Stage/Preview idle, and cold reopen. These are
  measured checks listed above.
- **Physical energy qualification:** no new D1/G3 optical solve or physical
  energy calibration was qualified or claimed here. What is checked is the
  contract: presentation is absent from physical optical keys; G1 retains the
  physical source size/luminance in `punctualSources` and the settled bounce
  key; the artistic descriptor has a distinct raster key; flux is preserved;
  lens blur changes only the view product and does not invalidate physical
  transport. Calibrated Artwork stays outside X1 marks/tone and exact identity
  paths restore it; the lens physically images the Artwork plane at its scene
  depth (a defocused artwork blurs with its wall) rather than masking it.
- **Aesthetic observations:** the harness and Stage/Preview plates are the
  specimen for owner judgment. The numerical checks do not assert that a
  particular `lookScale`/`aperture`/`halo` combination is artistically best.
  In the Stage specimen the authored `k = 0.05`, `N = 2`, 0.65 halo and
  auto focus (evaluated Camera target) give a visible miniature read with
  protected ink and sun-path overlay sharp; the effect is subtle at the
  Stage overview framing and stronger in the detached Preview and harness
  plates at the same settings. The earlier 4.25 m and explicit 6 m Stage runs
  were replaced by auto focus so the saved specimen follows the Camera's
  evaluated target; explicit 6 m remains covered by the harness.

### Outstanding owner visual checks

1. **Aesthetic acceptance of the miniature look:** judge the Stage and
   detached Preview plates and live app on both backends. In particular choose
   the default `lookScale`, `aperture`, `focusMeters`/auto-focus and `halo`
   values; the harness and Stage specimen use strong settings to make the
   optics measurable (halo 0.65 visibly blooms bright walls/windows).
2. **Detached Preview on a real display:** Preview plates come from real
   seeded Stage sessions via Playwright, so confirm scope, exposure and
   falloff on a physical display; the harness Preview/Stage run uses headless
   ANGLE/Metal.
3. **Protected Artwork interpretation:** confirm whether calibrated Artwork
   should image like a physical surface under lens defocus (implemented; it
   blurs with its wall when out of focus) or should be forced sharp with an
   exclusion mask. X1's Artwork exclusion from marks/tone is preserved; zero
   aperture and architectural/physical paths restore exact pixels.
4. **Artistic source and material variant:** review the C1 miniature wood
   plates and G1 angular-size departure in the Looks controls; the source-size
   control is tagged artistic and explicitly opt-in.
5. **Optional bloom/motion blur:** confirm the rejection is acceptable for the
   Living Maquette exit; if shutter blur is later requested, it needs an
   explicit motion-history budget, Artwork/overlay mask and idle/reset design.
6. **Hardware breadth:** verify on a second GPU/driver if owner acceptance
   requires broader device evidence than ANGLE/Metal WebGPU + WebGL2.

## Regression tests and final certification

Focused unit and model tests (commands from `package.json`):

- `apps/editor/tests/lib/render/presentation/optics/thin-lens.test.ts` (9):
  focal length, signed CoC, clamp, identity/unavailable ranges, orthographic,
  auto focus, preview clamp exposure, off-centre focus-plane ray oracle;
- `miniature.test.ts` (2), `artistic-area.test.ts` (3),
  `miniature-material-variant.test.ts` (1);
- `frame-presenter.test.ts` (15), `looks-panel.test.ts` (9),
  `presentation-acceptance.test.ts` (5), `visitor-camera-director.test.ts`
  (12), `visitor-preview-surface.test.ts` (5);
- `packages/project-model/tests/scene-presentation.test.ts` (35): Scene 27
  contract, Scene 26 migration, miniature validation and X1 preservation;
- existing X1/physical regressions: `scene-reproduction.test.ts`,
  `scene-fixture-glow.test.ts`, `solid-wood-contract.test.ts`,
  `optical-key-independence.test.ts`.

Repository checks and fresh certification are recorded on the implementation
PR after the final commit; they were run on the final head before requesting
independent acceptance.
