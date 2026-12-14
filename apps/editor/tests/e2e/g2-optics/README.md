# G2 · planar mirror and a qualified thin pane

Production qualification for G2 of
`docs/plans/t2-light-and-form/directional-optics.md`. The probe draws the
**production** pane material, the **production** frame stage and the
**production** V1 producer. It does not reimplement them.

## What is qualified

- **Thin pane** (`src/lib/render/optical/frame-optics.ts`,
  `createThinPaneMaterial`). One depth-writing mesh material combines:
  - the resolved background at the fragment's own pixel, filtered by the
    incoherent two-interface sheet transmission and the authored colour, both in
    linear light;
  - the Fresnel-weighted reflected view, filtered by a deterministic five-tap
    kernel from the authored roughness.
- **Planar mirror** (`attachMirrorRadiance`). The dominant planar metal is fitted
  from its **evaluated world triangles**; the reflected camera is the evaluated
  camera reflected about that plane; the reflected view is clipped with an
  oblique near plane (convention-free derivation, so WebGPU, WebGL2 and reversed
  depth agree) and replaces the material's environment radiance, tinted by the
  authored colour and weighted by metalness.
- **Frame stage**. Before the single ordinary World draw: one background
  resolve for every pane, and one reflected view per receiver (the mirror, then
  up to `MAX_PANE_REFLECTIONS = 2` panes). Receivers are hidden in the secondary
  views, so recursion stops at depth one. The World draw itself is unchanged:
  tone mapping, shoulder and ink stay on the one output.
- **V1**. The pane material carries a plain-data tag; the capture emits a
  `thin-sheet` interface with `sheetColour`; the query evaluates
  `sheetTransmissionLinear` from the hit normal. There is one authoritative
  sheet model: `sheet-optics.ts`, mirrored by the shader and checked against it.
- **D1**. `diffuse/patches.ts` still requires `surface.kind === 'opaque'`, so a
  pane produces no diffuse patch and its shadow is the transmitted segment. The
  pane mesh has `castShadow = false` when discovered, so no opaque raster shadow
  is added.
- **Codec**. `pbr-thin-pane/v1` is admitted through the existing standard
  descriptor (`thinPane: { colour, roughness }`) and is native-only; imported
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

Both backends pass all 13 gates. Values are from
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

Residency at the 256² qualification frame: 512 KiB background colour, 512 KiB
per reflected view, plus 256 KiB depth for each target. At 1280×720 the same
two receivers allocate ≈ 7.03 MiB colour per target plus 3.5 MiB depth. Targets
are half-float RGBA, linearly filtered, with a depth buffer and no history.

Frame cost, same scene, 50-frame batch including one GPU-completion read:
1280×720, one pane (one background + one reflection) — WebGPU
0.416 ms vs 0.072 ms bare (+0.344 ms); WebGL2 0.664 ms vs 0.336 ms bare
(+0.328 ms). Across four runs the added cost measured 0.32–0.87 ms on WebGPU
and 0.33–0.67 ms on WebGL2. This scene is fill-bound and has two meshes, so the
number bounds the added passes, not full World throughput.

`unsupported` is empty and no page error was recorded on either backend.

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
- **Panes are hidden in mirror views.** A pane seen in a mirror is not itself
  transmitted; recursion stops at depth one. This is deliberate and reported
  through the stage's receiver contract, not silent.
- **More than two panes lose their reflected view.** The first two keep the
  qualified transmission and the rest are reported as
  `reflection-unavailable`. Transmission is never duplicated.
- **The reflected lobe is a five-tap kernel**, up to ~5 screen pixels at the
  roughness ceiling; it is a qualified approximation, not a measured BSDF.
- **No history buffer or temporal accumulation.** Every frame resolves the same
  view deterministically.
- **Native representation only.** Imported or non-native representations keep
  an explicit repair and are refused, not silently rendered as opaque glass.
- **Perspective cameras only get the oblique clip.** A non-perspective camera
  keeps the plain reflected projection; the product camera is perspective.
- **Probe scenes are fixtures**, 256², with a plane, a backdrop, a card and an
  occluder. They qualify the bindings and the optics, not the shipped editor UI.
- **The frame cost is the added passes only** (fill-bound two-mesh scene at
  720p), measured with one pane; the mirror pass has the same shape and one
  extra receiver.

## Unresolved obligations

- G3 general specular transport and G4 caustics remain out of scope, as does the
  deferred creator-facing pane UX. The pane is admitted to the codec but no new
  authoring surface is added.
- The pane's D1 shadow is now the transmitted segment only. Its end-to-end
  appearance must be confirmed in a full D1 scene with a light on both sides of
  the sheet; this probe proves the transmission value and patch exclusion, not
  a complete room-level lighting comparison.
- Real-project residency at 4K was not measured. The targets scale with the
  drawing buffer: 4K colour is ≈ 63 MiB per target plus 32 MiB depth, so a
  reduced reflection resolution is the first lever if a budget is set.
- The thin-pane codec promotion is serialized against current main here; it
  still needs the owner's review of the admission and of the pane's native-only
  representation rule.

## Files

- `src/lib/render/optical/{frame-optics,sheet-optics,mirror-geometry}.ts` —
  stage, sheet model, plane and reflected-camera mathematics.
- `src/lib/render/optics/{capture,query,types}.ts` — V1 thin-sheet producer and
  per-incidence attenuation.
- `src/lib/render/presentation/frame-presenter.ts` — one `prepare` before the
  single World draw, `stats().optics`, disposal.
- `src/lib/render/resources/{material-descriptor,material-key,material-store}.ts`
  and `src/lib/render/materials/scene-finish.ts` — pane descriptor, cache key and
  material construction.
- `packages/project-model/src/materials/*` — admitted recipe, strict reader,
  resolution and native-only family rule.
- `packages/project-model/src/materials/diffuse/*` — unchanged opaque-only
  patch contract; `sheetTransmissionLinear` lives in the render optics.
- `tests/lib/render/g2-optics.test.ts` — 16 mathematical tests, independent of
  the renderer.
- `tests/e2e/g2-optics/{probe-entry,run,measure}.ts|mjs` and
  `evidence/qualification.json` — this probe and its measured run.
