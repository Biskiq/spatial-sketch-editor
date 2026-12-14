# G2 · planar mirror and a qualified thin pane

Production qualification for G2 of
`docs/plans/t2-light-and-form/directional-optics.md`. The probe draws the
**production** pane material, the **production** frame stage and the
**production** V1 producer. It does not reimplement them. A second section drives
the actual `MaterialStore` and `FramePresenter` through the same pixels.

## What is qualified

### Recipes and occurrence bindings

`thin-pane-material.ts` defines the shared **recipe**; `frame-optics.ts` owns the
occurrence **binding**:

- `createThinPaneMaterial` returns the store's one recipe for a pane look: its
  material (the authored opaque fallback) and immutable surface data. Equal
  panes share it. It carries **no resolved texture**.
- The stage adopts each visible pane occurrence with its own binding material
  built from the recipe (`instantiate`) and its own uniforms. Identical
  materials on distinct panes therefore sample distinct background and reflected
  views, in either draw order. The store's recipe is never written.
- The dominant mirror likewise draws a **per-occurrence node clone** prepared by
  the same `prepareReflectionMaterial` the local reflection path uses. The
  authored metal recipe is restored on release, so another receiver sharing that
  recipe (a polished chair, say) keeps its own response. Store-built classic
  materials are converted here; the mirror path no longer depends on the mesh
  already holding a node material.
- The clone carries **plain reflected radiance**. The physical mirror model
  applies `F0` once; the stage does not tint the radiance by `colour × metalness`
  as well. A store material built from a classic `MeshStandardMaterial` converts
  on the occurrence without a second colour authority.
- A refused pane's authored material is a lit `MeshStandardNodeMaterial`
  (`shadowSide = DoubleSide`), not a flat self-luminous colour. In an unlit scene
  it is black, and its shadow does not depend on which face points at the light.
  An admitted pane draws double-sided, so a view of its back face is a sheet with
  Fresnel on the facing normal, never a hole.
- Secondary draws that bypass the stage (the local-reflection capture) quiet the
  bound panes: each pane returns to its authored opaque material and the mirror to
  its authored metal for that capture, then the binding is reasserted.
- Bindings, clones and render targets are owned by the stage: keyed by mesh,
  released when the receiver leaves, disposed exactly once with the presenter.
  Nothing is module-global, so two presenter generations can share the store and
  dispose independently.

### One evaluated admission

`pane-admission.ts` is the single decision, called by playback and by the V1
producer on the **same evaluated world triangles** (`pane-geometry.ts`):

- **qualified**: one layer, every accepted vertex within 1 mm of its plane, no
  triangle more than ~1.8° from the fitted normal, no coplanar overlap with
  another qualified pane;
- **refused**: `nonplanar`, `thick` (a second parallel layer ≥ 1 mm away or ≥ 5 %
  of the area), `overlapping` (two coplanar panes with intersecting footprints),
  `multi-material`, or `instanced` (an `InstancedMesh` occurrence, whose
  per-instance transforms playback does not read);
- **refused in playback only**: `pane-overlapping-view:<uuid>`. Two distinct
  planes whose *projected* footprints overlap would make the raster show one
  sheet where V1 sees several interfaces. Playback refuses both panes and keeps
  their authored opaque response. V1 keeps the two physical sheets; the refusal
  is a camera-dependent presentation rule, reported separately, not a second
  optical model.

A refused pane keeps its **authored opaque response** in playback and reports
`pane-<reason>:<uuid>`. V1 emits an `unsupported` surface with the same
`pane-<reason>`; a query that reaches it returns uncertainty with that reason, and
D1 labels the affected samples instead of fabricating transmission. No refused
pane samples a placeholder or a neighbour's reflection.

### Frame stage

Admission is settled **before any pass**: the mirror, every pane's bind or
refusal (geometry, projected overlap, the reflection cap, the near clip, an
edge-on plane) and the released material of every refused pane. The hidden set
is derived from that final admitted set, never from an earlier guess, so a frame
depends only on the scene in front of it. A refused pane keeps its authored lit
material, depth and `castShadow` in the primary view, in every secondary view and
in every other receiver's resolved background.

Only receivers the primary camera can see are eligible. A wholly off-screen
mirror or pane is skipped before the reflection cap, so it takes no pass slot
and allocates no target (`receiver-discovery.ts`). The test is a conservative
world bounding-sphere test against the camera frustum; a sphere that only
touches the frame stays eligible, and an unusable projection leaves every
receiver eligible. The frustum uses the camera's declared clip convention —
WebGL `[-w, w]`, WebGPU `[0, w]` and reversed depth — so its near and far planes
match the projection the backend draws. Off-screen panes stay on their authored
opaque response; they are counted in `stats().optics.offscreenPanes`, not
refused. A smaller on-screen mirror becomes dominant when a larger one is
off-screen.

Before the single ordinary World draw: one reflected view per receiver (the
mirror, then up to `MAX_PANE_REFLECTIONS = 2` panes), then one background
resolve for the admitted panes. Only **admitted** panes are hidden in the
secondary views, so recursion stops at depth one. The mirror is hidden only in
its own pass: the background resolve keeps it, so a pane in front of the mirror
transmits the mirror's resolved image, not the world behind the mirror. The ink
mask is read from the camera actually rendered (`view.layers.mask`), and the
reflected clone copies that mask, so an ink layer cannot leak into a reflection.
The background resolve draws from its own camera instance: the renderer
de-duplicates shadow-map renders per camera and frame, and a resolve drawn from
the presenting camera would consume the pane's own shadow before the World draw.

No secondary pass renders a shadow map. Every light's policy is saved, held off
for the pass, and restored, so the World draw refreshes the due maps with the
panes visible, in the same pass as the shading that samples them. A pass that had
to hold a **due** map off sampled the previous one; the stage therefore asks the
presenter for one follow-up frame, and the secondary views settle on the fresh
map instead of holding a stale shadow on an on-demand Stage. A per-frame shadow
update (`autoUpdate`) needs no such request because frames continue.

The World draw itself is unchanged: tone mapping, shoulder and ink stay on the
one output. Targets unused by the frame are released in that frame, so residency
returns to zero when the receivers leave.

### Orthographic cameras

The oblique near-plane clip needs a perspective projection. A non-perspective
camera does not get a silently unclipped reflected view: the stage keeps every
receiver on its authored opaque or metal response, draws no optical pass and
allocates no target. It labels each qualified receiver with
`pane-orthographic-clip:<uuid>` or `mirror-orthographic-clip:<uuid>`. The
fallback is explicit and recovers when a perspective camera draws the same
scene.

### Stage snapshot

A Stage snapshot draws at an authored View pose, so a live occurrence would
sample the presenting camera's resolved sources at the wrong pixel. The snapshot
seam (`stage-snapshot-scene.ts`) swaps every stage occurrence back to its
authored response for the draw: the lit pane, the authored metal. It restores
the live bindings before the packed copy is awaited, so the next presented frame
still admits them. This is the snapshot fallback, not a second optical model; a
snapshot does not claim sheet transmission or a resolved mirror.

The production host draws through the presentation owner, not around it. The
facade calls `FramePresenter.draw` as usual; an explicit `drawSnapshot` scope
makes that call forward without preparing optics, applying the live response or
routing through the mixed pass. Generation checks, the frame counter and shadow
observation stay on the same route. The witness drives that route at a snapshot
pose of (2.4, 2.6, 3.2), different from the live camera at (0, 3, 3), and proves
the pane is authored inside the draw. If the scope were ignored, the facade's
ordinary draw would rebind the live occurrence and the witness would see it.

A snapshot is a full World draw with the receivers visible. A shadow map that a
light move invalidated is refreshed by that draw, so the snapshot shows the
fresh shadow rather than the map the last secondary pass sampled. The witness
moves the light while the map is due: the stale floor is 0 and the fresh one 35.

### Populated Cabinet at the receiver cap (M6)

The representative populated Cabinet has a carcase, plinth, two shelves, a vase,
books and a bowl, one dominant planar mirror and three glazed panes (two doors
and one top sheet). It is a scene fixture, not the shipped editor project. The
stage admits the cap's full receiver set: one mirror plus two panes. The third
pane reports `pane-reflection-cap` and stays opaque.

| Measurement (M6) | WebGPU | WebGL2 |
| --- | --- | --- |
| Admitted receivers | 3 (1 mirror + 2 panes) | 3 (1 mirror + 2 panes) |
| Pane refused by the cap | 1 | 1 |
| Optical passes | 4 | 4 |
| Frame cost at 1280×720, cap scene | 0.64 ms | 1.08 ms |
| Bare control (receivers hidden) | 0.08 ms | 0.59 ms |
| Difference vs bare | 0.56 ms | 0.49 ms |
| Target residency at 1280×720 | 42.19 MiB | 42.19 MiB |
| Target residency at 256² | 3.00 MiB | 3.00 MiB |
| Target residency at 512² | 12.00 MiB | 12.00 MiB |
| Resize back to 256² | same bytes, same pane sample | same bytes, same pane sample |

The difference is not optical passes alone. The bare control hides the mirror
and all three panes, so it also removes their primary receiver draws. The
measured difference therefore includes those four World draws and the four
optical passes. Frame timing varies by a few hundredths of a millisecond between
runs; this table is the committed run. Residency is colour plus depth for four targets: the background
and three reflected views. The 720p colour share is 28.13 MiB and the depth
share is 14.06 MiB. A resize reallocates every target at the drawing buffer's
size and restores the previous bytes when the buffer returns; the transmitted
pane sample is unchanged. These are I1's bounded per-frame work and I2's
residency figures for the accepted architecture. No optimisation was started
from them.

### Raster direct light through an admitted pane

A shadow-casting raster source other than an Area cannot carry a sheet's
transmission: its shadow path is one opaque segment. The admitted pane therefore
keeps its authored `castShadow`, which makes that segment opaque, and the stage
reports `pane-raster-direct:<uuid>` for every admitted pane in the scene. This is
the approved rule in `transport.md:50` and `directional-optics.md:25`: an opaque
shadow plus the explicit unsupported-transmission label, never a silent hole and
never a second application of `T`. The Area term is D1's settled replacement and
carries `T_sheet` exactly once.

### V1 and D1

The pane material carries a plain-data tag; the capture emits a `thin-sheet`
interface with `sheetColour`; the query evaluates `sheetTransmissionLinear` from
the hit normal. There is one authoritative sheet model: `sheet-optics.ts`,
mirrored by the shader and checked against it. A terminal opaque hit through a
pane reports zero segment transmission (D1's `OCCLUDED`), so exchange never
applies `T` a second time. The direct shadow ray escapes through each pane and
returns `T` once per interface; two distinct parallel panes compose `T²`.

The production fixture installs the **real** `DiffuseEngine` (`engine.ts`), not
only the cast row: the receiver's direct term reads `T` and `T²`, and a refused
pane returns zero direct with the affected shadow samples labelled uncertain
(`work.shadow.uncertain > 0`). The display bank is read from the same installed
engine (`uniformSky`, `paddedOctTile`): one pane gives `T` of the unoccluded
`πL`, two panes attenuate further, and a refused pane leaves only the labelled
uncertain share. Finally the real `FramePresenter` draws the same receiver with
and without an admitted pane, and the rendered centre pixel ratio must be `T`.
The raster and the retained terms therefore use the same pane attenuation: the
raster does not bypass it, and D1 does not apply it twice.

### Codec

`pbr-thin-pane/v1` is admitted through the existing standard descriptor
(`thinPane: { colour, roughness }`) and is native-only; imported
representations keep an explicit `unsupported-representation` repair.

## Run

```sh
cd apps/editor/tests/e2e/g2-optics
node run.mjs evidence/qualification.json
```

The runner bundles the probe, serves it on loopback and runs it in the packaged
Chromium twice: WebGPU (`--enable-unsafe-webgpu --use-angle=metal`) and forced
WebGL2. It prints one JSON object per backend and exits 0 only if every gate
passes on both. `evidence/qualification.json` is the measured run below.

Environment: macOS, Chromium 153.0.8010.12 (Playwright build), Apple GPU
through Metal for WebGPU and forced WebGL2 for the fallback lane. Qualification
scenes are 256²; the frame-cost batch is 1280×720.

## Measured — 2026-12-14

Both backends pass all 18 optical gates (including the four M6 Cabinet gates)
plus the production-integration gate (63 fixture sub-gates). Values are from
`evidence/qualification.json`.

| Gate | Bound | WebGPU | WebGL2 |
| --- | --- | --- | --- |
| Behind-pane patch ΔE00, pans −0.2 / 0 / +0.2 | ≤ 3.0 | 1.69 | 1.69 |
| Outside-specular p99 ΔE00 | ≤ 3.0 | 1.69 | 1.69 |
| Extra background passes per pane | ≤ 1 | 1 | 1 |
| Total optical passes with one pane | — | 2 | 2 |
| Oblique sheet transmission error, cos 0.6878 | ≤ 1 % | 0.82 % | 0.82 % |
| Occluder behind the pane stays dark | dark | yes | yes |
| Off-camera object visible only in the mirror | red | yes | yes |
| Reflected marker pixel error | ≤ max(2 px, 1 texel) | 1.41 px | 1.41 px |
| Mirror parallax over a 5 px pan | ≤ 2 px | 1.00 px | 1.00 px |
| Mirror depth: occluder in front hides it | green | yes | yes |
| V1 producer: normal incidence | 12/13 | 0.9230769 | 0.9230769 |
| V1 oblique at cos 0.83205 | `T(cos)` | exact | exact |
| Remove / re-add recovery | 0 / 2 passes | 0 / 2 | 0 / 2 |

Production integration (`fixture.ts`), both backends:

| Fixture gate | Measured |
| --- | --- |
| Identical pane descriptor shares one recipe | yes |
| Two panes hold distinct reflection targets | yes |
| First pane still shows its own reflected marker | 20/255 = `R_sheet` × white, not the second pane's view |
| Dominant mirror, then swap | large cloned → small cloned, large restored |
| Mirror reflection contains the off-camera red card | yes |
| Nonplanar / thick / overlapping refusal | `pane-nonplanar`, `pane-thick`, 2 × `pane-overlapping` |
| Refused pane pixel, unlit scene | lit black (0, 0, 0), not a self-luminous flat colour |
| Refused pane shadow side | `DoubleSide`; the shadow does not depend on the facing normal |
| Admitted back face | (0, 3, 0): the sheet filters red, not a hole |
| Pane in front of the mirror | mirror image (255, 4, 0) through the pane, not the card behind it |
| Raster direct, admitted pane / opaque control | 0 / 0 against open 57; one `pane-raster-direct` label; authored `castShadow` kept |
| Initial admission under on-demand shadows | 2 frames: the first requests one follow-up, the second requests none; pane shadow is present |
| Frustum convention, standard and reversed | near/far culled only when wholly outside; boundary spheres stay eligible |
| Gold mirror tint | (255, 147, 30) against `F0` (255, 147.4, 29.8); `F0` applied once |
| Capture during a live binding | (255, 4, 0) and (0, 255, 4): match the presenter reference exactly |
| Refusal releases the binding | authored material and `castShadow` restored before the next frame |
| Instanced pane, two non-coplanar instances | refused (`pane-instanced`), 0 admitted, authored material kept |
| Due shadow after a light move (W9) | one follow-up frame requested; through-pane 0 → 17 against open 18 |
| Capture reason parity | same `pane-<reason>` surfaces |
| Ink card in a reflected view | 0 pixels (excluded) |
| Card behind the pane in the reflected view | 0 green pixels (clipped); 18 906 in the background |
| Remove one / both panes | 1 048 576 → 524 288 → 0 reflection bytes; background 0 |
| Reinsert | marker returns |
| Dispose one of two presenters | other still admits 2 panes |
| Projected overlap of two distinct planes | both refused (`pane-overlapping-view`), then recovered |
| Refused pane in another receiver's view | 28 653 red pixels in the mirror; authored `castShadow` kept |
| Installed D1 direct, one sheet / two | 0.9230769 / 0.8520710 = `T` / `T²`, no uncertainty |
| Installed D1 direct, refused pane | 0, 17 shadow samples labelled uncertain |
| Installed display, one pane / two | 28.72 / 25.18 of `πL` (= `T` / less), no uncertainty |
| Installed display, refused pane | 5.10, 544 samples labelled uncertain |
| Rendered receiver through one pane | 51/55 = 0.927, `T` within 3 % |
| D1 one sheet / two sheets (cast row) | 0.9230769 / 0.8520710 = `T` / `T²` |
| D1 terminal segment | zero transmission (occluded, never applied twice) |
| D1 refused pane (cast row) | labelled uncertainty, value 0 |
| Replace / restore the pane material | rebinds to the new recipe and back; 2 admitted |
| Nonplanar edit / restore geometry | 1 fallback + 512 KiB target, then 2 admitted, marker returns |
| Off-screen panes take no reflection slot (M1) | 2 off-screen skipped, both on-screen panes admitted |
| Off-screen mirror loses to the on-screen one (M1) | large behind-camera mirror skipped, small mirror bound |
| Orthographic fallback (M3) | 0 admitted, 0 passes, both labels, then 1 pane + mirror on recovery |
| Stage snapshot through the presenter, different pose | authored pane (147, 2, 0); stale floor 0 → fresh 35; live binding 1 after; no optical re-prepare |
| Populated Cabinet at the cap (M6) | 3 admitted, 1 capped, 4 passes; see the M6 section |

Residency at the 256² qualification frame: 512 KiB background colour, 512 KiB
per reflected view, plus 256 KiB depth for each target. At 1280×720 the same
two receivers allocate ≈ 7.03 MiB colour per target plus 3.5 MiB depth. Targets
are half-float RGBA, linearly filtered, with a depth buffer and no history.

Frame cost, same scene, 50-frame batch including one GPU-completion read:
1280×720, one pane (one background + one reflection) — WebGPU
0.230 ms vs 0.070 ms bare (+0.160 ms); WebGL2 0.358 ms vs 0.060 ms bare
(+0.298 ms). The bare control hides the pane, so the difference also includes
its primary World draw; it is not only the background and reflected passes.
This scene is fill-bound and has two meshes, so the number bounds the added
passes, not full World throughput.

The primary optical scenes report `unsupported: []` and no page error on either
backend; the fixture scenes are the ones that exercise the refusal reasons.

## Admission / codec disposition

- **Admitted**: planar, one-interface panes with qualified roughness
  (`isQualifiedSheetRoughness`) and a resolved reflection view.
- **Refused, opaque fallback, labelled**: nonplanar, thick, overlapping,
  multi-material and instanced panes. Playback keeps the authored material; V1
  emits `unsupported`; D1 reports uncertainty. Nothing is silently approximated.
- **Codec**: `pbr-thin-pane/v1` stays native-only. No new authoring surface,
  no imported pane representation.
- **Mirror**: one dominant planar metal; a classic store material is converted
  per occurrence; other polished metals keep their local response.

## Independent references

- Pane patch colours are compared with the **bare** frame at the same pan
  (the same artwork without the pane), not with a shader intermediate.
- The oblique reference is `sheetTransmittance(cos)`, where `cos` is computed by
  intersecting the primary camera ray through the sampled pixel with the pane
  plane.
- The mirror marker's expected pixel comes from reflecting the marker about the
  fitted plane and projecting it through the primary camera. A second witness
  unprojects that pixel, intersects the mirror, reflects the ray and requires
  the marker centre to lie on it (miss 0.0398 m inside a 0.1 m-radius marker).
- The pane is required to sample the **stage's own resolved background**:
  `sources().background` is read and must be dark where the occluder is.
- V1 is required to return `T_sheet` at both incidences from the captured
  production material, and the captured interface itself must read 12/13.
- The production fixture reads each pane's own `sources().panes[].reflection`
  to prove ink exclusion and secondary-camera clipping on the actual target,
  and compares the final pane pixel with the recipe's Fresnel scale.
- The installed D1 terms come from `DiffuseEngine`, and the final composition
  from `FramePresenter` on the same scene, so the raster and retained paths are
  measured against one rendered receiver rather than re-derived shader maths.

## P7 resolution

The original P7 failures were WebGL2 `(0,0,0)` samples and a panned WebGPU p99
of 3.80. The pane now presents on WebGL2 with the same 1.69 measured patch and
p99 error as WebGPU, and the pass count stays at one extra background pass. See
the superseding note at the end of `../p7-thin-pane/probe-report.md`.

## Limitations

- **One dominant mirror.** The largest qualifying planar metal owns the
  deterministic reflected pass; any other polished metal keeps its existing
  local reflection. A bent or folded candidate is reported as
  `nonplanar-mirror` and does not enter qualified transport.
- **Admitted panes are hidden in mirror views.** A pane seen in a mirror is not
  itself transmitted; recursion stops at depth one. A refused pane stays
  visible with its authored material and shadow policy. This is deliberate and
  reported through the stage's receiver contract, not silent.
- **More than two admitted panes fall back.** The first two keep the resolved
  optical response; the rest report `pane-reflection-cap` and stay opaque.
  Transmission is never duplicated.
- **The reflected lobe is a five-tap kernel**, up to ~5 screen pixels at the
  roughness ceiling; it is a qualified approximation, not a measured BSDF.
- **No history buffer or temporal accumulation.** Every frame resolves the same
  view deterministically.
- **Native representation only.** Imported or non-native representations keep
  an explicit repair and are refused, not silently rendered as opaque glass.
- **Non-perspective cameras keep the authored fallback.** Orthographic
  reflection clipping is unsupported, so the stage draws no optical pass and
  labels the receiver (`*-orthographic-clip:<uuid>`). The product camera is
  perspective.
- **The fixture uses one renderer for two presenter generations.** It proves
  independent stage ownership and disposal; a second GPU context (a real second
  Canvas) exercises the same per-stage contract, not a different one.
- **Probe scenes are fixtures**, 256², with a plane, a backdrop, a card and an
  occluder. They qualify the bindings and the optics, not the shipped editor UI.
- **The M6 frame cost is one populated Cabinet at the cap** (mirror, two
  panes, background: 4 full-resolution passes) at 1280×720: +0.56 ms WebGPU and
  +0.49 ms WebGL2 over the same scene with the receiver meshes hidden. The bare
  control hides the mirror and all three panes, so the difference includes their
  primary World draws as well as the optical passes. The scene is fill-bound and
  small, so it bounds that added work, not full World throughput. At 4K each
  half-float target is ≈ 63 MiB colour plus 32 MiB depth; a reduced reflection
  resolution is the first lever if a budget is set.
- **Raster direct light is an opaque segment.** A shadow-casting non-Area light
  does not transmit a sheet; the pane keeps its authored `castShadow` and the
  stage reports `pane-raster-direct:<uuid>`. The Area term (D1) carries `T` once.
  A coloured transmissive shadow path is not implemented. Raster direct treats
  the pane as opaque while D1's incident term applies the sheet once, so D1 can
  light a floor patch that the raster shows in shadow. Nothing is counted twice;
  the split is explicit and the pane is labelled.
- **Secondary passes render no shadow map.** The stage holds the maps off during
  a pass and restores every light's policy, so the World draw refreshes them with
  the panes visible. A due map sampled by such a pass is one frame behind; the
  stage asks for one follow-up frame, so an on-demand Stage settles without an
  unrelated redraw. A capture that must show a pane's shadow needs the same
  treatment.
- **A pane has no thickness in playback.** The back face draws the same sheet
  with the facing normal; there is no second interface.

## Review dispositions (M1–M6)

| Item | Disposition |
| --- | --- |
| M1 visibility-blind dominance | Closed. Wholly off-screen panes and mirrors are skipped before the reflection cap; the largest mirror the camera can see is dominant. Witnessed on both backends. |
| M2 instanced panes | Closed. Per-instance optical playback is not implemented. Playback refuses the occurrence with `pane-instanced` and keeps the authored material; the capture's per-instance admission stays the V1/D1 disposition. |
| M3 orthographic reflection clipping | Closed. A non-perspective camera draws no optical pass, keeps the authored response and reports `pane-orthographic-clip:<uuid>` / `mirror-orthographic-clip:<uuid>`. |
| M4 `castShadow` change inside the World draw | Closed with the accepted disposition. Shadow-map invalidation belongs to the Stage's light owner, not the optical stage. The stage saves and restores each light's policy and adds no second invalidation pass. |
| M5 binding reuse | Closed. A live binding reasserts its occurrence material instead of accepting an authored material its owner put back. |
| M6 worst-case cost and residency | Closed. Measured in the populated Cabinet at the cap and recorded in *Measured* for I1/I2; no optimisation was started. |

## Unresolved obligations

- G3 general specular transport and G4 caustics remain out of scope, as does the
  deferred creator-facing pane UX. The pane is admitted to the codec but no new
  authoring surface is added.
- The production fixture proves direct transmission once per sheet on a real
  receiver and refused-pane labelling. It is not a room-level D1 comparison
  with lights on both sides of the sheet.
- A Stage snapshot draws the authored pane and mirror, not their resolved
  optics. The fallback is explicit; a snapshot of live glazing shows the sheet,
  not its transmission.
- Real-project residency at 4K was not measured. The targets scale with the
  drawing buffer: 4K colour is ≈ 63 MiB per target plus 32 MiB depth, so a
  reduced reflection resolution is the first lever if a budget is set.
- The thin-pane codec is accepted on main. The owner's review of the admission
  and of the pane's native-only representation rule remains the open governance
  item; no new authoring surface is added here.

## Files

- `src/lib/render/optical/{frame-optics,sheet-optics,mirror-geometry}.ts` —
  stage, sheet model, plane and reflected-camera mathematics.
- `src/lib/render/optical/{receiver-discovery,occurrence-bindings,secondary-view,mirror-radiance}.ts`
  — the four stage seams: discovery and admission, bindings, virtual cameras and
  targets, the mirror's radiance node.
- `src/lib/render/resources/{material-treatment,capture-fallback}.ts` — the
  treatment tuner and the capture-quiet swap.
- `src/lib/render/resources/thin-pane-material.ts` — the store-delegated pane
  recipe and its per-occurrence binding material.
- `src/lib/render/optical/{pane-admission,pane-geometry}.ts` — the shared
  evaluated admission and the world-triangle helper.
- `src/lib/render/optics/{capture,query,types}.ts` — V1 thin-sheet producer and
  per-incidence attenuation.
- `src/lib/render/presentation/frame-presenter.ts` — one `prepare` before the
  single World draw, `sources()`, `stats().optics`, disposal.
- `src/lib/authoring/stage/shell/stage-snapshot-scene.ts` — the Stage snapshot's
  authored-occurrence draw seam, shared with this probe.
- `src/lib/render/resources/local-reflection-capture-scene.ts` — capture and
  snapshot scene participation; restores every live binding.
- `src/lib/render/resources/{material-descriptor,material-key,material-store}.ts`
  and `src/lib/render/materials/scene-finish.ts` — pane descriptor, cache key and
  material construction.
- `packages/project-model/src/materials/*` — admitted recipe, strict reader,
  resolution and native-only family rule.
- `packages/project-model/src/materials/diffuse/*` — unchanged opaque-only
  patch contract; `sheetTransmissionLinear` lives in the render optics.
- `tests/lib/render/g2-optics.test.ts` — 16 sheet and mirror mathematics tests.
- `tests/lib/render/pane-admission.test.ts` — 9 admission tests.
- `tests/e2e/g2-optics/{probe-entry,fixture,run,measure}.ts|mjs` and
  `evidence/qualification.json` — this probe, its production fixtures and the
  measured run.
