# T2 · Visual Depth — rendering architecture consolidation and capability programme

**Status:** planning proposal for owner review. It changes no production code, admits no dependency
and authorizes no slice; each slice needs its own authorization. It is the single authority for
this programme: the architecture, the research disposition, the sequence, the cross-track
schedule and the demonstration checkpoints are all here.

**Inspected revision:** editor `main` at `16d411444` (after #534: T2 P1–P9 and T1 ML0–ML8 merged;
P10 #535 and ML9 #539 open; [#405](https://github.com/Biskiq/spatial-sketch-editor/issues/405) and
[#361](https://github.com/Biskiq/spatial-sketch-editor/issues/361) open). Installed `three` is
`0.187.0`. Asset Factory read at `80b9803`, limited to its transfer map, the Romantic Artisan
reference and its capability-gap register.

**Research inputs** (owner-supplied, outside this repository; treated as claims to test, not as
approved architecture). SHA-256 prefixes identify the versions read:

| Input | Lines | SHA-256 |
| --- | ---: | --- |
| `ARCH-GI.md` | 448 | `a5ccb517ba35271d` |
| `ARCH-GI-Review.md` | 503 | `f04534e95ea5f4f4` |
| `Natural-clestial-light.md` (filename as received) | 757 | `4f1425708c111a9b` |
| `Strategic-exploration.md` | 485 | `cff307136b23b430` |

**Evidence labels.** **[C]** read in product code at the inspected revision. **[S]** read in the
installed Three r187 source. **[M]** measured in existing repository evidence, cited. **[R]** a
research claim not verified here. **[E]** an estimate made in this document. **[P]** prescribed by
this plan.

## 1. Answer first

1. **Adopt a layered lighting architecture with one new authority, not a GI engine.** The durable
   decisions are the layer boundaries in [§3](#3-consolidated-architecture): authored intent,
   pure derived environment state, a shared optical scene description, exposure-independent
   scene-linear lighting, retained lighting data with explicit validity, and a display stage. The
   algorithms inside each layer are replaceable.
2. **H-ARCH is not the product architecture.** Its central claims are projected, not demonstrated,
   and several of its foundations fail on inspection ([§4.2](#42-corrections-to-the-research)).
   It is preserved as a conditional research lane with a defined evaluation
   ([§6](#6-the-hierarchical-transport-research-lane)). The product baseline is conventional:
   occlusion of ambient light, enclosure-scoped reflection capture, and Three's `LightProbeGrid`
   as the first retained indirect solution and the baseline any hierarchy must beat.
3. **The first production change is a frame pipeline, and it is look-neutral.** There is no post
   chain or HDR intermediate today **[C]**. Tone reproduction, contact grounding and every
   screen-space technique need one. It lands first with an identity display transform that
   reproduces the accepted `NoToneMapping` output exactly.
4. **The accepted Artwork fidelity mechanism no longer exists on the shipped renderer.** Gate B
   measured `toneMapped = false` as an exact opt-out, on the former `WebGLRenderer`. r187's
   `WebGPURenderer` never reads that flag **[S]**. Any display transform therefore needs a new
   Artwork lane, proven before the transform is chosen.
5. **Look-changing work follows the constructed Study, as already ruled.** The T5 umbrella keeps
   filmic tone mapping, indirect bounce, sheen, SSAO/SSR and KTX2 out of the single-level Chopin
   checkpoint and ranks showcase polish from deficiencies observed in the built Study. This
   programme keeps that ruling. Only evidence probes and the look-neutral pipeline may run
   before the checkpoint.
6. **Seven standing decisions would change, each by explicit owner decision** ([§9](#9-owner-decisions)).
   None is changed by merging this document.

## 2. What exists at the inspected revision

| Area | State | Evidence |
| --- | --- | --- |
| Renderer | One r187 `WebGPURenderer` factory, WebGPU first, built-in WebGL2 backend. `NoToneMapping`, exposure 1.0, sRGB out, `srgb-linear` working space, `PCFShadowMap`. Frames render on demand. | **[C]** [`renderer-backend.ts`](../../../apps/editor/src/lib/render/renderer-backend.ts), [rendering contract](../../reference/rendering.md) |
| Post chain | None. No `RenderPipeline`, pass node, AO, SSR, bloom or probe grid anywhere in product source. PMREM appears in two modules only. | **[C]** grep of `apps/editor/src`, `packages/*/src` |
| Light units | Point/Spot in candela with decay 2, Sun in lux, **calibrated, not photometric**: intensity π on 50% grey reads `#808080`. Brightness stops are linear because no mapper exists. | **[M]** [Gate A pipeline](../../../broad-research/t2-s0-rendering-gate/pipeline.md) |
| Ambient | One `HemisphereLight` and one `AmbientLight` from the Sky look. Neither knows enclosure: a sealed Room receives the same fill as a terrace. | **[C]** `WorldEnvironment.svelte` |
| Sky | Authored `SceneSky` (time, heading, arc height, haze, exposure, softness, Sun shadows, Moon, colours). A stylised evaluator: fixed sunrise 06:30 and sunset 19:30, sinusoidal elevation, Moon 21:00–04:30, **no direct light at dawn and dusk**, one directional lease. `sky.exposure` scales the Sky's lights by `2^EV`. | **[C]** [`contracts.ts`](../../../packages/project-model/src/scene/contracts.ts), `sky-time.ts`, `sky-atmosphere.ts` |
| Reflections | P5: two analytic sources (`gallery-light/1`, `exterior-sky/1`) at 128×64, chosen per surface by a closed-Room test over compiled Layout and `cover`. Recipients are metals ≥ 0.5 at intensity 0.45. `scene.environment` stays unset because r187 has no per-material opt-out. | **[C]** `world-reflection.ts`; **[M]** [Gate B E4](../../../broad-research/t2-s0-rendering-gate/report.md) |
| Shadows | Per-light invalidation, `autoUpdate = false`, camera motion is not a trigger. P6 derives local near/far and fixture cast roles. D9's budget is proposed, not in force. | **[C]** `shadow-invalidation.ts`, `light-store.ts` |
| Materials | A closed family switch: opaque, cutout and Glow admitted; `pbr-thin-pane/v1` spelled but **not admitted** (`THIN_PANE_ADMITTED = false`). Artwork is `MeshLambertMaterial`. | **[C]** [`family.ts`](../../../packages/project-model/src/materials/family.ts) |
| Layout facts | Compiled rooms carry `cover` (`closed`, `perforated`, `open`), overhead, open sides, polygons and elevations. Physical surfaces carry refs and a revision. `generationId` digests the per-Level compiles and the surface stage. | **[C]** [`level-compile.ts`](../../../packages/layout-core/src/geometry/level-compile.ts), `geometry/types.ts` |
| Three addons present | `GTAONode`, `SSSNode`, `SSRNode`, `SSGINode`, `TRAANode`, `BloomNode`, `LightProbeGrid`, `LightMapper`, `ClusteredLighting`, `DynamicLighting`, `TileShadowNode`, `SkyMesh`. | **[S]** file presence only; not behaviour, cost or parity |

Three source facts that shape the plan **[S]**:

- `RenderPipeline` renders the scene with tone mapping forced off and applies tone mapping and the
  output colour space once, over the whole image (`outputColorTransform`). `PassNode` inherits the
  renderer's sample count, so multisampling can be kept.
- `material.toneMapped` is referenced only by the legacy `WebGLRenderer`. No node, node material
  or common-renderer module reads it.
- `builtinAOContext(aoNode)` exists and scopes an occlusion term to a material context.
- `LightProbeGrid` stores L2 spherical harmonics in one RGBA 3D atlas, bakes on the GPU by
  rasterising cube faces (default 8² per face, eight probes per batch), supports ranged bakes
  (`start`, `count`, `pass`) and extra bounce passes, and is a `Light` that applies to every lit
  node material. Its sampler pads the atlas against bleeding between sub-volumes. No
  visibility-weighted interpolation was found. `LightProbeGridWebGL` targets the legacy
  `WebGLRenderer`, not the WebGL2 backend of `WebGPURenderer`.

## 3. Consolidated architecture

### 3.1 Layers and authorities

| # | Layer | Owner | Persisted | Durable decision | Replaceable inside |
| --- | --- | --- | --- | --- | --- |
| 1 | **Authored environmental and lighting intent** | Scene (`SceneEnvironment`, lights, Finishes), Layout (architecture) | Yes, existing codecs | Intent is semantic and small. No renderer state, no derived Sun vector, no cache. | Which Sky fields exist |
| 2 | **Derived environment state** | A pure, Three-free evaluator beside the Sky schema | No | One function from authored Sky and an instant to Sun, Moon, sky radiance and ambient terms. Sun and Moon come from the **same instant**. | Stylised model today; a physical ephemeris and sky model later |
| 3 | **Optical scene description** | Derived from compiled Layout and resolved Scene | No | One description of what blocks, reflects and emits light, keyed by `generationId` and the Scene's resolved identities. Every lighting consumer reads it; none re-derives enclosure. | Its internal form (room volumes today; portals, BVH or charts later) |
| 4 | **Scene-linear lighting** | Light store, material store, the one renderer | No | Lighting is computed in calibrated scene-linear units and is **independent of view exposure and display grading**. | Direct, shadow, reflection and indirect techniques |
| 5 | **Retained lighting data** | A per-Canvas lighting store (new, [§3.7](#37-resource-ownership-scheduling-invalidation-and-budgets)) | No (a prepared derivative may be delivered, [§3.8](#38-surfaces-prepared-data-and-backend-degradation)) | Every datum has a key, a validity state and a byte cost. Stale data is either provably conservative or replaced by the fallback. | Probe grids, captures, any future transport cache |
| 6 | **Display stage** | The frame pipeline behind the renderer factory | No | View exposure, display transform and output encoding happen once, last, in one module. The Artwork lane is decided here. | The curve; later grading |

This adds one authority (the lighting store) and one module (the frame pipeline). It adds no
second renderer, material factory, light realizer or look resolver, and it persists nothing new.

### 3.2 Units, exposure and the display transform

- **Keep the calibrated unit.** Scene-linear 1.0 stays "diffuse white under the reference light"
  ([Gate A](../../../broad-research/t2-s0-rendering-gate/pipeline.md)). The research's absolute
  lux and EV100 pipeline is a convention change with no consumer; a physical evaluator converts to
  calibrated units at one boundary inside layer 2. **[P]**
- **Two different quantities are both called exposure in the research.** `sky.exposure` is
  *environment gain*: authored, source-side, it sets the balance between the Sky and practical
  lights and already exists. *View exposure* is display-side, does not exist today, and is 1.0.
  They stay separate. Environment gain belongs to layer 1; view exposure to layer 6. **[P]**
- **Retained lighting stores exposure-independent values.** Transport is linear in emitter power,
  so a cache keyed on geometry, materials and light *shape* is rescaled by a uniform when only a
  gain changes. View exposure never enters a cache key. Pre-exposure, if half-float precision
  ever needs it, is a shade-time uniform and not a property of stored data. **[P]**
- **The display transform is chosen by measurement against the existing oracle.** Gate A rejected
  ACES, AgX and Neutral on Artwork fidelity (mid-tone ΔE00 3.35, 6.35, 4.07 against a target of 2)
  **[M]**. The recommended first candidate is therefore a **highlight shoulder that is the
  identity below a knee**: every value the product renders correctly today is unchanged, the
  π-equals-128 calibration and the linear Brightness stops survive, and only values that clip
  today are remapped. AgX or Neutral with an Artwork lane remains the alternative if the
  constructed Study shows the shoulder is not enough. **[P]**
- **Artwork lane.** The transform runs over the whole image, so exemption needs a mechanism the
  renderer actually has: a mask attachment written by the scene pass and mixed in the output node,
  or a transform that is the identity over the Artwork range. The probe ([V0](#v0--evidence-probes))
  decides. Indirect light is part of the same question: a probe grid is a `Light` and reaches the
  Lambert Artwork, so fidelity under coloured bounce is an owner decision, not only tone mapping.

### 3.3 Environment and celestial state

- Today's stylised evaluator becomes the first implementation of the layer-2 function, with
  byte-equal results. It moves no authored field and bumps no format.
- A physical evaluator derives Sun and Moon from one instant and one place. An artist who wants a
  full Moon at a chosen hour sets an **explicit, visible override** of the derived value. A hidden
  second date for the Moon, as the celestial report's seasonal mode implies, is rejected.
- Sky radiance starts with Three's analytic `SkyMesh` model feeding the existing consumers: the
  background, the `exterior-sky/1` reflection source and the ambient terms. A Hillaire LUT
  atmosphere waits for a Study that shows aerial perspective.
- Geographic and date fields, uploaded HDRIs and per-Stop moods stay deferred by ruling R8 until
  the owner lifts it. The Light & Sky dial revision 4 stays as approved; the dial redesign in the
  celestial report belongs to #361 and is not adopted here.

### 3.4 Optical scene description and surface correspondence

- **Room membership is a selection rule, never a visibility or invalidation rule.** A Room's
  volume selects which retained datum shades a point. What that datum contains is captured from
  the actual scene, through Openings, voids and neighbouring Rooms.
- **Enclosure comes from the surface stage.** `cover`, overhead, open sides and Opening facts are
  already compiled; the P5 closed-Room test is the first reader and becomes the shared one.
  Overlapping Rooms are admitted, so selection uses the same lower-id ownership the compiler
  already applies to shared pieces.
- **Stable surface identity does not carry lighting across a geometry change.** A surface ref
  that survives an edit proves the surface is the same semantic thing. It says nothing about the
  light arriving at it. Retained data is keyed by content (`generationId`, resolved Scene
  identities, light keys), never by ref alone.
- **Imported and native objects are first-class.** Factory heroes and T5 forms carry most of a
  Study's visual interest and sit on no Layout surface. An architecture that lights only
  chartable Layout surfaces is not unified; every layer here treats objects through the same
  probe and capture paths.

### 3.5 Direct light, shadows, occlusion and reflections

- **Direct light and shadows** keep the existing store, descriptors and per-light invalidation.
  Soft shadow quality, cascades and cached shadows stay with D9.
- **Contact grounding** is ambient occlusion applied to the ambient and indirect terms only, never
  to direct light, through `builtinAOContext`. It is the cheapest correction to the product's
  largest visible flaw, the enclosure-blind flat fill.
- **Reflections** extend the P5 seam: a `room-capture/1` source captured from the real scene at a
  Room anchor replaces the analytic `gallery-light/1` for the same recipients. Matte surfaces stay
  unbound and `scene.environment` stays unset. Parallax correction and screen-space reflection are
  conditional on a named reflector that shows the error.

### 3.6 Indirect light

- **Baseline:** enclosure-scoped irradiance volumes built with `LightProbeGrid`, baked
  progressively, replacing the flat fill inside closed Rooms. Outdoors and in open Rooms the
  existing hemisphere term stays.
- **Fallbacks, in order:** (a) one L2 probe per Room, captured at the Room anchor and selected by
  membership, if grids leak through thin or non-box Rooms; (b) the existing fill scaled by a
  compiled enclosure factor, if capture cost or parity fails. Both keep layers 3 and 5 intact.
- **Transport seam:** a future solver replaces what fills the lighting store. It must satisfy the
  layer-5 contract and the termination rule in [§4.2](#42-corrections-to-the-research) item 5.
  Nothing else in the product learns which solver ran.

### 3.7 Resource ownership, scheduling, invalidation and budgets

- **Lighting store, per Canvas,** beside the material, geometry and light stores. It leases
  captures and volumes by content key, accounts their bytes, disposes with the Canvas generation
  and starts empty after device loss, like the PMREM store P5 already keeps.
- **Refinement frames.** The product renders on demand, so anything that converges over frames
  (a ranged probe bake, occlusion accumulation, soft shadow jitter) requests a **bounded** number
  of follow-up frames and then stops. There is no continuous render loop and no temporal
  technique that assumes one.
- **Validity states:** `current`, `stale-conservative` (the datum can only be dimmer or equal,
  for example after a light dims; it stays on screen while a re-bake runs) and `invalid`
  (geometry or enclosure changed, so the datum may leak light; the fallback term is used until
  the re-bake completes). No black flash and no trusted stale light.
- **Invalidation is by optical reach, and starts conservative.** Any change to the optical
  description or the light set marks every volume, then re-bakes in priority order from the
  camera outward. Narrowing that set needs a visibility relation and is an optimisation with its
  own proof; Room adjacency is not that proof.
- **Budgets are semantic counts, not timings,** under the suspended measurement policy: probes
  per volume, volumes per Canvas, capture faces per refinement frame, bytes per store. Exceeding
  one refuses or degrades visibly; nothing is capped silently.
- **Order of magnitude [E]:** a 12 × 4 × 12 volume is 576 probes and about 32 KiB of half-float
  atlas. Its bake is 72 batches of 48 views. Memory is not the constraint for the baseline;
  submissions are, which is why bakes are ranged across refinement frames.

### 3.8 Surfaces, prepared data and backend degradation

- **Editor Stage, visitor Preview and a future public visit** share the frame pipeline, the
  lighting store and every evaluator. Editor-only state stays out, as `test:arch` already holds.
  The editor bakes progressively during editing; Preview bakes once on entry.
- **Prepared lighting data** is an immutable delivery derivative under invariant 3: T4's lowering
  may emit volumes and captures keyed by source and build hashes, and the reader loads them
  through the same store. The runtime bake remains the fallback. No format is designed until the
  prepared reader exists.
- **Backends.** Every slice V1–V6 passes on native WebGPU and on the WebGL2 backend, observed, or
  it ships on neither. Quality may differ by a declared tier (fewer probes, a smaller occlusion
  kernel); authored meaning may not. A technique that needs compute shaders would be the first
  WebGPU-exclusive path, which R7 defers; it needs an owner decision when it has a consumer.

### 3.9 Durable decisions and replaceable algorithms

Durable: the six layers and their owners; calibrated scene-linear units; the split between
environment gain and view exposure; exposure-independent retained data; content-keyed validity;
membership as selection only; refinement frames in place of a render loop; one display stage with
an Artwork lane; both-backend admission.

Replaceable: the display curve, the occlusion estimator, the sky model, the ephemeris, capture
resolution and placement, the probe representation, and whether a hierarchical solver ever fills
the store.

## 4. Research disposition

### 4.1 Recommendations

Class: **E** exists already; **X** extends an existing seam; **N** needs new infrastructure;
**K** conflicts with a contract or ruling; **U** depends on an unresolved assumption.

| Recommendation | Class | Disposition |
| --- | --- | --- |
| Tone mapping with AgX default and Neutral for galleries | K | **Revised.** Gate A measured both as failing Artwork fidelity. Identity-below-knee shoulder first; AgX or Neutral only with a proven Artwork lane ([V2](#v2--display-transform-and-view-exposure)). |
| HDR intermediate target and post chain | N | **Adopted** as the look-neutral frame pipeline ([V1](#v1--frame-pipeline-look-neutral)). Lifts R7 and R9 narrowly. |
| GTAO on indirect only via `builtinAOContext` | N | **Adopted** ([V3](#v3--contact-grounding)). |
| Screen-space contact shadows (`SSSNode`) | N | **Deferred**, conditional on V3 captures showing ungrounded contacts. |
| Room-local PMREM reflection probes | X | **Adopted** as `room-capture/1` on the P5 seam ([V4](#v4--enclosure-aware-reflections)). |
| Parallax-corrected probes, multi-probe blending | U | **Deferred.** Three has no native blending **[R]**; conditional on a named reflector. |
| SSR, SSGI | N | **Deferred.** No consumer; SSGI carries a reported validation defect **[R]**. |
| `LightProbeGrid` irradiance | N | **Adopted** as the indirect baseline ([V6](#v6--retained-indirect-baseline)), behind a leak probe. |
| `LightMapper` baked lightmaps | K | **Rejected** for product. Needs lightmap UVs on every surface and conflicts with editable architecture; possible prepared-data input later. |
| LTC `RectAreaLight` window portals | U | **Rejected as a default.** Unshadowed, so it lights through walls in multi-Room plans. Conditional as a shaped practical light under R6. |
| IES fixtures | X | **Deferred** to the next lighting batch (R6); third-party photometric files need a licence review. |
| `ClusteredLighting` / `DynamicLighting` | X | **Deferred**, conditional on a Study above about 16 lights. `DynamicLighting` held 256 lights on one M2 **[M]**; clustered was unstable. WebGPU-only. |
| PCSS, jittered soft shadows, cascades | K | **Deferred** to D9, which is proposed and not in force. |
| Thin glass | X | **Stays gated** by P7's own probe (`THIN_PANE_ADMITTED`). |
| Sheen, clearcoat, anisotropy, diffuse transmission | X | **Conditional** ([V7](#v7--optical-material-families)), one named family at a time, with a Factory delivery change. |
| Specular anti-aliasing, Toksvig | N | **Deferred.** Custom shading code; needs a captured shimmer defect. |
| TRAA / SMAA | K | **Deferred.** Temporal AA assumes continuous frames. Multisampling is kept through the pass. |
| KTX2 / Basis | X | **Deferred** to M6 and T4. |
| Geographic ephemeris, location, date | K | **Conditional** on lifting R8 ([V5b](#v5--natural-celestial-illumination)). |
| Hillaire LUT atmosphere | N | **Deferred.** Analytic sky first. |
| Three-layer celestial state with sparse overrides | X | **Adopted** as layers 1, 2 and 5. |
| Pre-exposure into RGBA16F | U | **Revised.** A shade-time uniform at most; never stored. |
| Clamped interior exposure adaptation | U | **Deferred and corrected** (item 8 below). No automatic adaptation without an owner-approved design. |
| Lunar flux, Purkinje shift, Sun-to-Moon crossfade | N | **Partly adopted.** Twilight and Moon continuity enter V5a; Purkinje is a display-stage grade and is deferred. |
| Dial redesign, gazetteer | K | **Not adopted.** Rev 4 is preserved; #361 owns dial UX. |
| ARCH-GI (coarse radiosity, paged surface cache, DDGI probes) | N, U | **Rejected** as specified; the review's findings F1–F9 stand. |
| H-ARCH (chart hierarchy, residual transport, probe transfer) | N, U | **Deferred** to the research lane ([§6](#6-the-hierarchical-transport-research-lane)). |
| Alt A (fine cache, no coarse solver) | N | **Kept** as the research lane's first baseline and H-ARCH's fallback. |
| Alt B (hash or surfel cache), Alt C | N | **Kept** as comparison points only. |
| Prepared visitor lighting | X | **Adopted in principle** ([§3.8](#38-surfaces-prepared-data-and-backend-degradation)); format waits for T4. |
| Migration paths for new fields | K | **Rejected.** Pre-beta policy is bump and strict refusal. |
| Quality tiers A–E | U | **Revised** to declared per-backend tiers of one feature set. |

### 4.2 Corrections to the research

The twelve weaknesses named in the brief, as this plan resolves them:

1. **Room membership is not optical visibility.** Membership selects a datum; capture and
   invalidation follow real light paths ([§3.4](#34-optical-scene-description-and-surface-correspondence)).
   The review's own Z-gallery case (−82.9% in Rooms with no sightline **[R]**) shows the failure.
2. **Invalidation is not Room-local.** It starts global and conservative and narrows only with a
   proven visibility relation ([§3.7](#37-resource-ownership-scheduling-invalidation-and-budgets)).
3. **Stable identity is not valid lighting.** Keys are content digests; a ref never revalidates a
   datum.
4. **A small coarse residual does not bound fine error.** A coarse patch can balance while a
   contact shadow or a sun patch inside it is wrong. Any hierarchy reports error at the finest
   displayed level, at receiver samples.
5. **Coarse and fine must not double count.** One termination rule: each path's energy is
   accounted at exactly one level. The acceptance test is a closed uniform room with a known
   emitter, where total irradiance has the closed form `Φ / (A · (1 − ρ))`. It also catches the
   albedo-correlation bias (−41.3% **[R]**) and demodulation feedback (+327% **[R]**).
6. **H-ARCH performance is not demonstrated.** Its integrated-GPU figures are labelled projections
   by their own author. No budget, tier or schedule here depends on them.
7. **Sun and Moon are coherent unless explicitly overridden** ([§3.3](#33-environment-and-celestial-state)).
8. **The exposure adaptation has an inconsistent sign.** `EV_base` follows EV100, where larger is
   darker, while `ΔEV_adapt ∈ [−1.5, +3.5]` is described as brightening interiors when positive.
   If adaptation is ever built, it is defined as compensation: `EV100_effective = EV_base − ΔEC`.
9. **HDR and tone mapping touch accepted contracts.** A transform change requalifies the
   inspection oracle (ΔE00 ≤ 2), fixture qualification, the Glow strength formula, the P5
   reflection intensity, Brightness stops, thumbnails and snapshots, and published parity. V2
   lists them as its acceptance.
10. **Pre-exposure must not invalidate caches** ([§3.2](#32-units-exposure-and-the-display-transform)).
11. **An addon's presence proves nothing about cost, correctness or parity.** Every adopted addon
    passes through [V0](#v0--evidence-probes) on both backends first.
12. **Percentage estimates are conjecture.** "85–90% of path-traced fidelity" and similar figures
    are not used anywhere in this plan.

Further weaknesses found on inspection:

13. **`toneMapped = false` is dead on the shipped renderer [S].** The research and Gate B both
    lean on it.
14. **No post chain exists [C].** The research assumes one and prices nothing for introducing it
    under on-demand frames, the snapshot path, device loss and two backends.
15. **Stored light units are calibrated, not photometric [M].** The research's lux and EV figures
    cannot be applied to stored intensities.
16. **Environment gain and view exposure are conflated** ([§3.2](#32-units-exposure-and-the-display-transform)).
17. **Temporal techniques assume a render loop.** TRAA, temporal denoising and probe hysteresis
    need continuous frames; the product has refinement frames.
18. **`LightProbeGrid` interpolates without a visibility term [S],** so thin walls leak unless a
    volume is scoped to an enclosure, and non-box and overlapping Rooms make that scoping
    imperfect. The WebGL variant is for a renderer the product does not ship.
19. **A probe grid lights the Artwork.** Fidelity is an indirect-light question as well.
20. **The hierarchy is not unified.** Imported and native objects lie outside every surface chart
    and need the probe path regardless. The share of lit, visible area on chartable surfaces in a
    real Study is unmeasured and is the research lane's first falsifier.
21. **Several "verified" citations cannot be verified.** Some benchmarks and licences in the
    review are dated days before this inspection or are described as pending public release. They
    are treated as **[R]**.
22. **Hemisphere and ambient lights are not realized by the light store [C].** Replacing the flat
    fill touches `WorldEnvironment.svelte`, not only the store the research assumes.

## 5. Capability sequence

Agent tiers follow the foundation plan's convention: implementation model, then the review it
needs. Sizes are S, M, L. Acceptance uses assertions, deterministic counters and observed captures
on both backends; no slice has a wall-clock threshold.

| Slice | Observable capability | Enters | Depends on | Size | Tier |
| --- | --- | --- | --- | --- | --- |
| **V0** Evidence probes | Four falsifiers answered on the PR | Now | – | S | Sol high; owner reads the result |
| **V1** Frame pipeline | Nothing visible; identical pixels through one pipeline | After #405; may run beside T5 | V0a | M | Sol high; Frontier review (shared renderer, parity) |
| **V2** Display transform | Highlights roll off instead of clipping; Artwork unchanged | After the Study checkpoint | V1, V0b, decision D2 | M | Sol high; Frontier review (fidelity) and owner look acceptance |
| **V3** Contact grounding | Objects and corners sit in the room | After the Study checkpoint | V1, V0c, D3 | M | Sol high; Frontier review (both backends) |
| **V4** Enclosure reflections | Metals reflect the room they are in | After V1 | P5, V0d | M | Sol high; Frontier review (leases, invalidation) |
| **V5a** Derived celestial state | Continuous dawn, dusk and night; no dead zones | After the Study checkpoint | – | M | Sol high; Independent product review |
| **V5b** Geographic Sky | Sun and Moon for a place and date | Conditional | V5a, D5, D6, #361 | L | Sol high; Frontier review (codec) |
| **V6** Retained indirect | Closed Rooms are lit by their Openings and bounce | After V3, V4 | V0d, D4, D8 | L | Sol high; Frontier review (validity, leaks) |
| **V7** Optical families | Sheen, coat or pane, one family per PR | Conditional | Study deficiency, Factory contract | M each | Sol high; Frontier review (family, codec) |
| **R** Research lane | An evaluation report, no product change | Conditional | V6 shipped, D7 | – | Frontier investigation |

V1 and V0 are resolved enough to start. V2–V4 and V5a are resolved up to the decisions named.
V5b, V6 fallbacks, V7 and R are conditional and are specified only as far as their gates.

### V0 · Evidence probes

- **Purpose.** Falsify the riskiest assumptions before any contract moves. Results live on the PR
  or in `broad-research/`; the harness follows the
  [render-cost calibration](../../../prototypes/render-cost-calibration) precedent and is not
  imported by production.
- **Probes.** (a) *Identity:* a `RenderPipeline` with no effect and no tone mapping reproduces the
  18-patch chart at ΔE00 0 with multisampling kept, on both backends, through the Stage, Preview
  and snapshot paths, including the clip seam and alpha-blended surfaces. (b) *Artwork lane:* an
  identity-below-knee shoulder, and a mask-mixed AgX, each read back on the chart and on a
  sunlit plaster patch. (c) *Occlusion:* `GTAONode` through `builtinAOContext` darkens ambient
  only; direct-lit patches are unchanged; draw and pass counts recorded. (d) *Probe grid:* a
  sealed dark Room beside a lit one across a 0.1 m Wall, a curved Room and two overlapping Rooms;
  record the leak ratio, ranged-bake behaviour, the grid's effect on a Lambert Artwork, and
  whether multiple volumes select correctly.
- **Non-goals.** No timing claims, no product code, no dependency.
- **Outcome rule.** A failed probe selects the stated fallback; it does not stall the programme.

### V1 · Frame pipeline, look-neutral

- **Scope.** One `frame-pipeline` module constructed only through the renderer factory: scene
  pass, half-float intermediate, display stage with an identity transform. `CANVAS_TONE_MAPPING`
  is replaced by one exported display-transform constant with the same regression. Stage, Preview
  and snapshot render through it. Regeneration after device loss rebuilds it with the Canvas.
- **Non-goals.** No effect, no authored field, no format change, no Treatment change, no
  authored post stack.
- **Boundaries.** `test:arch` admits `RenderPipeline` at this one site. Svelte components never
  touch passes. The on-demand scheduler gains the bounded refinement-frame request and nothing
  uses it yet.
- **Compatibility.** Pixels are unchanged within the tolerances already recorded for the snapshot
  path. This lifts R7's and R9's "generic post stack" deferral for infrastructure only.
- **Acceptance.** The tone-mapping arch case reads the pipeline's configuration; the inspection
  oracle and the P10 acceptance captures are unchanged on both backends; shadow-invalidation
  counters are unchanged; no additional submission occurs on an idle Stage.
- **Remaining decision.** D1.

### V2 · Display transform and view exposure

- **Scope.** View exposure (a constant 1.0 until a consumer exists) and the chosen transform in
  the display stage, with the Artwork lane from V0b.
- **Non-goals.** No authored grading, bloom, automatic adaptation or per-World look field.
- **Approach.** Default candidate: identity below a knee near diffuse white, a smooth shoulder
  above it. The knee and shoulder are fixed constants recorded in the rendering contract.
- **Compatibility.** Requalify every item in correction 9. With the shoulder, values at or below
  the knee are byte-equal, which bounds the requalification to highlights: the Sky disc, Glow,
  sunlit pale Finishes and specular peaks.
- **Acceptance.** Chart ΔE00 0 below the knee and Artwork ΔE00 0 everywhere; fixture and Glow
  captures re-read; the Romantic Artisan Daylight state shows no clipped plaster in the built
  Study; both backends; snapshot parity within its recorded tolerance.
- **Demonstrable result.** The Study's sunlit wall holds texture where it clips today.
- **Remaining decisions.** D2. Enter only if Study captures show clipping, as gap G-02 records.

### V3 · Contact grounding

- **Scope.** A depth and normal pre-pass, `GTAONode`, and `builtinAOContext` on the scene pass,
  in the natural look, in perspective views.
- **Non-goals.** No occlusion of direct light; no Paper, Plan, flat-colour or clay change (their
  constants are frozen; a new look is a new Treatment id); no screen-space shadows.
- **Approach.** Occlusion multiplies the hemisphere and ambient terms and, later, probe
  irradiance. Accumulation, if the estimator needs it, uses refinement frames.
- **Compatibility.** The pre-pass doubles opaque submissions on frames that render; idle frames
  stay at zero. Alpha-blended and cutout surfaces follow the material family's depth behaviour.
  Appearance of existing Worlds changes without a format change.
- **Acceptance.** Direct-lit chart patches unchanged; an object on a floor and a wall-floor
  corner show measurable ambient falloff; no haloing at the clip seam; Artwork fidelity read
  again; both backends; pass counts recorded.
- **Demonstrable result.** The Study's plinth, piano legs and cornice line read as touching the
  room instead of floating on a uniform fill.
- **Remaining decision.** D3.

### V4 · Enclosure-aware reflections

- **Scope.** A `room-capture/1` reflection source: a low-resolution cube captured at the Room
  anchor, prefiltered, leased from the lighting store, bound to the existing P5 recipients.
- **Non-goals.** No matte binding, no `scene.environment`, no parallax correction, no SSR.
- **Approach.** The capture renders the real scene with the product's own materials and lights.
  Its key is `generationId`, the resolved Scene identity and the light and Sky keys. Rooms that
  are not closed keep `exterior-sky/1`.
- **Compatibility.** `gallery-light/1` stays as the fallback and as the `invalid` state's term.
- **Acceptance.** Brass in a warm-lit Room reflects warm, and in a neighbouring cool Room cool;
  moving a Wall invalidates and re-captures; a capture never crosses a Canvas; lease counts
  return to zero on dispose.
- **Demonstrable result.** The Material Cabinet's brass shows the Room around it, and changes
  when a fixture in that Room is switched.
- **Remaining decisions.** None beyond V0d's outcome; the slice changes no standing ruling.

### V5 · Natural celestial illumination

- **V5a, derived state.** Extract the layer-2 function with today's model byte-equal, then
  replace the fixed windows' dead zones: twilight carries a continuous sky term, and the Sun and
  Moon hand over without a period of no direct light. Authored fields are unchanged. This is a
  Sky look change and needs product acceptance against the approved Light & Sky target.
- **V5b, geographic Sky (conditional).** Adds place and date to the authored Sky with a Scene
  format bump, an ephemeris, and explicit overrides. It needs R8 lifted, a UX design under #361
  and a dependency decision. Recommended ephemeris: `astronomy-engine` `2.1.19` (MIT, no
  dependencies, last published December 2023), isolated in the Three-free evaluator.
- **Non-goals.** LUT atmosphere, stars, clouds, exposure adaptation, dial changes.

### V6 · Retained indirect baseline

- **Scope.** One irradiance volume per closed Room, built with `LightProbeGrid`, ranged-baked in
  refinement frames, with the validity states of [§3.7](#37-resource-ownership-scheduling-invalidation-and-budgets).
  The flat fill is removed inside those Rooms and kept elsewhere.
- **Non-goals.** No persistence, no prepared format, no per-object probes, no dynamic objects
  casting indirect shadow.
- **Approach.** Volume bounds and probe counts derive from the compiled Room; probes inside Walls
  or outside the Room are excluded or the fallback applies. One bounce pass first; more are a
  budgeted option.
- **Acceptance.** Sealed dark Room stays dark beside a lit one (leak ratio bound set from V0d);
  the closed uniform room meets its closed form within a stated tolerance; opening a door
  marks the volume `invalid` and never shows trusted stale light; time scrubbing stays
  interactive with the old volume in `stale-conservative` or fallback; both backends.
- **Demonstrable result.** In the Celestial Room, closing the Opening darkens the Room and a warm
  floor tints the ceiling above it.
- **Remaining decisions.** D4 (Artwork under indirect), D8 (shadow budget before captures rely on
  shadowed lights). Fallbacks (a) and (b) in [§3.6](#36-indirect-light).

### V7 · Optical material families

One named family per PR through the closed switch in `family.ts`, each with a Resources and Scene
bump and regenerated fixtures: thin pane by its existing probe; cloth sheen for velvet (G-05);
clearcoat for polished wood. Each needs a matching Factory delivery extension and is entered only
for a deficiency seen in the built Study.

## 6. The hierarchical-transport research lane

**Hypothesis to test.** On Biskiq-shaped interiors, a transport solver that exploits compiled
architectural semantics, with coarse-to-fine residual updates, reaches a given error with fewer
leaks, lower cost and faster recovery after an edit than geometry-agnostic baselines.

**It is an owner-initiated investigation.** The measurement policy is suspended, so timing work
needs an explicit trigger. It lives in `prototypes/` and `broad-research/`, extracts no package
and makes no novelty or performance claim until the evaluation below is complete.

| Element | Definition |
| --- | --- |
| Baselines | B0 flat fill (today). B1 `LightProbeGrid` as shipped in V6. B2 Alt A, a fine surface cache with no coarse solver. Reference: an offline path-traced render of the same scene, used only as ground truth. |
| Ablations | No coarse level. Full recompute in place of residual updates. Adjacency against visibility-based invalidation. With and without the control variate. Chart resolution. Probe transfer against direct probe capture. |
| Workloads | Narrow gallery. Thin-wall enfilade with a sealed dark Room. Cluttered exhibition with imported props. Curved pavilion. Multilevel atrium (after ML10). |
| Edit scripts | Scrub Sky time. Toggle a fixture. Move a Wall. Change a Finish albedo. Open an Opening. Move a large prop. |
| Metrics | Relative error of irradiance at receiver samples against the reference. Leak ratio in the sealed Room. Closed-room energy against its closed form. Frames and submissions to recover within a stated error after each edit. Variance while scrubbing. Bytes. Share of visible lit area on chartable surfaces. Timing only under an authorized spot check. |

**Entry.** V6 has shipped and a built Study shows a deficiency B1 cannot fix.
**Proceed to product planning only if** the hierarchy beats B1 and B2 on leak and edit recovery at
equal budget on the enfilade and the atrium, on an M-class and an Iris-Xe-class device, and the
chartable share in a real Study is high enough to matter. The original proposal's falsifiers
remain: a chartable share under 40% favours a geometry-agnostic cache, and a compute requirement
makes it a WebGPU-exclusive path.

## 7. Cross-track coordination

| When | T1 | T2 foundation | T5 | Factory | This programme |
| --- | --- | --- | --- | --- | --- |
| Now, until #405 closes | ML9 acceptance | P10 integrated acceptance | Docking | WP-2 to WP-7 | V0 only |
| T5 focus period | ML10–ML12, SP3 by their plans | Closed | Four Study slices | Production | V1 may land; nothing look-changing |
| **Single-level Chopin checkpoint** | Integration first | – | Integration first | Masters and plates | Capture protocol below; no new scope |
| After the checkpoint | Continues | – | Native depth sequence | Showcase assets | V2–V5a ranked by captured deficiency, then V6 |
| Grand Hall (ML12) | Acceptance scene | – | Stair, railings | Assets | Lighting at scale; research lane decision |

- **Entry point.** After P10 and #405, as the owning plan for the renderer and material polish
  the [T5 umbrella](../t5-expressive-geometry/umbrella-plan.md#single-level-chopin-exit) set aside.
- **T1 capabilities the Studies need.** Single-level Rooms, Openings, `cover` and `generationId`
  are landed and are enough for every Study through checkpoint C2. Voids (ML10) are needed for
  light wells and the atrium workload. Walls on any surface (ML11b) and SP3 are needed only for
  the Grand Hall.
- **T5 proceeds concurrently and independently.** Its results reach the renderer through the
  existing stores. Its only obligation to this programme is one it already has: evaluated
  surfaces keep source-keyed roles.
- **Experience.** Per-Stop moods stay deferred (R8, T3). The one requirement placed now is that
  derived lighting is a function of authored state and an instant, so Experience can later map
  invocation time to Sky time through one evaluator.
- **Merge order.** Slices with a format change (V5b, V7) serialize fixture regeneration with T1
  under contract C7. V1–V4, V5a and V6 change no format.
- **Capture protocol at the checkpoint.** Render the built Study in the five Romantic Artisan
  lighting states from the Camera-owned room view and the 0.3 m views, on both backends, and
  classify what is seen against gaps G-01 to G-09. That ranking, not this document's order,
  sets the sequence of V2–V7.

## 8. Demonstration checkpoints

The seven candidate Studies consolidate into three kinds.

| Kind | Name | Purpose | Needs |
| --- | --- | --- | --- |
| Engineering fixture | **Light Laboratory** | Deterministic test scenes: calibration chart room, sealed dark Room and enfilade, closed uniform room, raised-datum witness. Not artistic. | Current geometry |
| Technical demonstration | **Material Cabinet** | Admitted material families under the five lighting states | Current geometry and Finishes |
| Technical demonstration | **Artwork Gallery** | The Artwork lane under each look change | P9 |
| Technical demonstration | **Celestial Room** (with Sunlit Observatory) | One Room with a large Opening and an open overhead: time scrub, sun patch, indirect | Current geometry |
| Technical demonstration | **Curved Exhibition** | Non-box and overlapping Rooms for captures and volumes | Current curved Walls |
| Artistic showcase | **Chopin Study** | Parity with the Romantic Artisan reference | T5 slices, Factory WP-2 to WP-7 |
| Artistic showcase | **Grand Hall** | Multilevel light, voids and scale; T1's ML12 scene | ML10–ML12, SP3 |
| Artistic showcase | **Artisan Workshop** | Unscheduled; depends on T5 native depth after the Study | Not planned here |

| Checkpoint | Shows | Capability required |
| --- | --- | --- |
| **C0** Chopin integration checkpoint | The committed edit-and-inspect exit, unchanged. This programme adds only the capture protocol. | T1 single-level, T2 P1–P10, four T5 slices, Factory |
| **C1** Grounded Study | The same Study with contact grounding and, if clipping was captured, the display transform. Material Cabinet and Artwork Gallery pass. | V1, V3, V2 if entered |
| **C2** Daylit Study | Room-true reflections, continuous day and night, and Openings that light the Room. Celestial Room and Curved Exhibition pass. | V4, V5a, V6 |
| **C3** Polished Chopin showcase | The post-checkpoint showcase the umbrella describes | V7 as ranked, Factory showcase assets |
| **C4** Grand Hall | Lighting holds at multilevel scale; research lane decision | ML12, V6 at scale |

C0 is a bounded integration checkpoint and stays one. C3 is the later polished showcase. Nothing in
C1–C3 is a precondition for C0.

## 9. Owner decisions

Each is a standing decision this programme would change. Merging this document changes none.

| # | Decision | Standing position | Recommendation |
| --- | --- | --- | --- |
| D1 | Admit one frame pipeline | R7 and R9 defer a generic post stack | Admit as renderer infrastructure only (V1) |
| D2 | Change the display transform | `NoToneMapping`, Gate A | Identity-below-knee shoulder, only if the Study shows clipping |
| D3 | Ambient occlusion in the natural look | None; visible change to existing Worlds | Admit for the natural look only |
| D4 | Indirect light on Artwork | Lambert Artwork lit by neutral fill | Keep Artwork on the neutral term until fidelity under bounce is measured |
| D5 | Geographic Sky fields | R8 defers; dial rev 4 preserved | Defer until #361 designs it |
| D6 | `astronomy-engine` dependency | No ephemeris dependency | Admit only with D5 |
| D7 | Research lane and its spot checks | Measurement policy suspended | Authorize after V6, as an investigation |
| D8 | Shadow budget | D9 proposed, not in force | Authorize D9 before V6 |

## 10. Uncertainties, fallbacks and validation

| Uncertainty | Validation | Fallback |
| --- | --- | --- |
| The pipeline is not pixel-identical on one backend | V0a | Keep direct rendering on that path; pipeline-dependent slices ship on neither backend |
| No Artwork lane holds ΔE00 0 | V0b | Keep `NoToneMapping`; clipping is handled by lighting levels |
| A shoulder does not read as the reference's roll-off | Study captures at C1 | Mask-mixed AgX or Neutral with owner look acceptance |
| GTAO cost or WebGL2 behaviour | V0c | Smaller kernel tier; then a compiled enclosure factor on the fill |
| Probe grids leak in thin, curved or overlapping Rooms | V0d | One probe per Room; then enclosure factor |
| Multiple volumes do not select as needed | V0d | One volume per Canvas scoped to the camera's Room |
| Bake submissions stall editing on integrated GPUs | Refinement-frame counters; an authorized spot check | Fewer probes, lower face size, bake on settle |
| Analytic sky reads wrong against the approved Sky look | Product review in V5a | Keep the stylised colours; adopt only the continuity change |
| Chartable share of a real Study is low | First research measurement | Hierarchy stays research; geometry-agnostic comparison |
| WebGPU per-draw cost exceeds WebGL's (3.6× on one M2 **[M]**) | Existing calibration | Capture budgets stay in submissions, not probes |

## 11. Asset Factory: compatibility and proposed follow-ups

Compatibility requirements this programme places on the existing transfer contract:

- **Materials.** `pbr-metallic-roughness/v1` with +Y normals, packed ORM and neutral factors stays
  the delivery contract. Honest roughness for velvet and polished wood (G-05) is correct and must
  not be altered to imitate sheen before V7 admits a family.
- **Occlusion maps.** Baked micro-occlusion in ORM red stays small-scale. Large-scale baked
  occlusion would double with V3 and V6.
- **Colour management.** Factory hero renders are judged in Cycles under AgX; the editor shows
  `NoToneMapping`. A matched-render comparison is valid only under a declared view transform on
  both sides. When D2 is decided, the Factory's matched render uses the same transform.
- **No baked lighting in albedo,** as the reference already rejects; V6 makes it visibly wrong.
- **Geometry admission.** Unchanged. Thin single-sided shells and open backs become visible to
  captures and occlusion; the existing import probes are the right gate.
- **Texture preparation.** PNG at 2048 px stays; KTX2 stays with M6 and T4.

Proposed Factory-side follow-ups, recorded only, not prerequisites for any slice above:

1. A neutral-view matched render beside each AgX hero plate, so the editor comparison has a
   like-for-like reference.
2. The five lighting states as numeric targets (key-to-fill ratios, colour temperatures) alongside
   the plates.
3. Sheen and clearcoat parameter intervals in the style bible for velvet and polished wood, ready
   for V7.
4. An occlusion-scale note in the Finish bible, bounding the radius of baked occlusion.

## 12. Dependencies and licences

No dependency is admitted by this plan. Under the
[dependency licensing rule](../../reference/resources.md#dependency-licensing):

| Package | Version | Licence | Use | Status |
| --- | --- | --- | --- | --- |
| `three` and its addons | 0.187.0 installed | MIT | V1–V6 use only core and bundled addons | Already admitted |
| `astronomy-engine` | 2.1.19 (registry) | MIT | V5b ephemeris | Candidate; owner decision D6 |
| `suncalc` | 2.1.4 (registry) | No licence field in registry metadata | – | Not recommended; unclear licence stops |
| `three-mesh-bvh` | 0.9.10, transitive through `@threlte/extras` | MIT | Research lane only | Not a direct dependency |
| `three-gpu-pathtracer` | 0.0.30 (registry) | MIT | Offline reference for the research lane | Candidate, development only |
| `@pmndrs/sky`, `@takram/three-atmosphere` | 0.6.0, 0.19.1 (registry) | MIT | – | Not recommended; analytic sky first |

Third-party IES photometric files and gazetteer data are content, not code, and need their own
licence review before any slice uses them.

## 13. Assumptions, blockers and closure

**Assumptions.**

- P10 and #405 are accepted without changing the renderer boundaries described in §2.
- The single-level Chopin checkpoint is built before look-changing slices are ranked.
- Three stays at r187 for V0 and V1. A Three upgrade re-runs V0.
- The research documents are the versions hashed above.

**Unresolved blockers.**

- Decisions D1–D8.
- Whether the WebGL2 backend runs the pass chain and probe bake at all is unobserved until V0.
- No Iris-Xe-class device result exists for any technique named here.

**Remaining scope:** V0–V7 and the conditional research lane.
**Deletion condition:** delete this folder when the admitted slices have landed and their enduring
rules are in the [rendering contract](../../reference/rendering.md), or when the owner retires the
direction.
