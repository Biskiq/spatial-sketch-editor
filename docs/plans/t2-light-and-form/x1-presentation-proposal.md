# X1 · Expressive presentation: the Scene 26 record

**Status: implemented on this branch; owner review and merge decision pending.**
This document states the persisted contract that is now implemented. Accepted
presentation lives in the Scene unit under `environment.presentation`, next to
`sky`, `treatment`, `reproduction` and `exposureHold`; absence is **Physical**.
The Stage and Preview render from the accepted record, and Save, Undo/Redo and
cold reopen preserve it.

## Exact Scene 26 addition

`packages/project-model/src/scene/presentation-contracts.ts`:

```ts
export const SCENE_PRESENTATION_KINDS = ['illustrated', 'painterly'] as const;
export type ScenePresentationKind = (typeof SCENE_PRESENTATION_KINDS)[number];

export const SCENE_PRESENTATION_PALETTES = ['literal', 'warm-cool', 'limited'] as const;
export type ScenePresentationPalette = (typeof SCENE_PRESENTATION_PALETTES)[number];

/** Stable-seed bound: a non-negative 31-bit integer. */
export const SCENE_PRESENTATION_SEED_MAX = 0x7fffffff;
/** Metric mark scale in metres, inclusive. */
export const SCENE_PRESENTATION_MARK_METERS_MIN = 0.02;
export const SCENE_PRESENTATION_MARK_METERS_MAX = 2;
export const SCENE_PRESENTATION_EDGE_MIN = 0;
export const SCENE_PRESENTATION_EDGE_MAX = 1;
export const SCENE_PRESENTATION_TONE_MIN = 0;
export const SCENE_PRESENTATION_TONE_MAX = 1;
export const SCENE_PRESENTATION_BOUNCE_GAIN_MAX = 2;

/** Tagged artistic bounce emphasis; never physical measurement or transport. */
export type ScenePresentationBounce = {
	readonly kind: 'artistic';
	/** Gain on genuine first-diffuse transport. 0 removes it, 1 is physical. */
	readonly firstDiffuse: number;
	/** Gain on genuine higher-diffuse transport. 0 removes it, 1 is physical. */
	readonly higherDiffuse: number;
};

export type ScenePresentation = {
	readonly kind: ScenePresentationKind;
	readonly seed: number;
	readonly markMeters: number;
	readonly edge: number;
	readonly tone: number;
	readonly palette: ScenePresentationPalette;
	readonly bounce?: ScenePresentationBounce;
};

export type SceneEnvironment = {
	readonly sky?: SceneSkySource;
	readonly treatment?: SceneTreatment;
	readonly reproduction?: SceneReproduction;
	readonly exposureHold?: SceneExposureHold;
	/** X1: absent is Physical. */
	readonly presentation?: ScenePresentation;
};
```

The record carries no separate version field: the Scene unit header owns the
format version. `readPresentation` rejects unknown keys and out-of-range values
with the closed grammar above; `bounce`, when present, requires
`kind: 'artistic'` and finite gains in `[0, 2]`.

### Specimen

```json
{
  "environment": {
    "presentation": {
      "kind": "illustrated",
      "seed": 7031,
      "markMeters": 0.16,
      "edge": 0.9,
      "tone": 0.55,
      "palette": "limited"
    }
  }
}
```

```json
{
  "environment": {
    "presentation": {
      "kind": "painterly",
      "seed": 11417,
      "markMeters": 0.28,
      "edge": 0.28,
      "tone": 0.3,
      "palette": "warm-cool",
      "bounce": { "kind": "artistic", "firstDiffuse": 1.35, "higherDiffuse": 1.6 }
    }
  }
}
```

## Scene 26 and Scene 25 migration

`SCENE_UNIT_FORMAT_VERSION` is **26**; `LEGACY_SCENE_UNIT_FORMAT_VERSION` is
**25**. Scene 26 reads and writes `environment.presentation`. A Scene 25
document is admitted on read only when it carries no `presentation` member;
its authored meaning is preserved unchanged and normalization emits the
current Scene 26 header with `presentation` absent (Physical). A Scene 25
document that carries `presentation` is refused. Other versions refuse with
`unsupported_format_version`.

The migration exists because X1 widens the persisted Scene grammar and the
owner asked that existing Scene 25 documents keep their meaning. It is a
one-way, lossless read of the accepted pre-presentation Scene; it does not
retain a second writer or a dual-version reader.

## Lifecycle and authority

- `scene-presentation-set` writes only `environment.presentation`:
  `{ presentation }` sets it and `{ presentation: null }` clears it to
  Physical. A no-op is refused; a null/invalid payload or malformed record is
  refused with diagnostics. Every sibling Scene environment member is carried
  through untouched.
- The record goes through the normal F4 acceptance coordinator: accepted
  revisions, session history, Save capture, cold reopen and Undo/Redo all carry
  it. `presentation-acceptance.test.ts` and `scene-presentation.test.ts` cover
  these paths.
- Stage and detached Preview both consume the accepted record from prepared
  project state. Preview never has a separate persisted presentation.
- Marks, overlay layouts, import islands and renderer resources are derived
  from the accepted record and are never authored truth or serialized.

## What the record may and may not do

| It may | It must not |
| --- | --- |
| select the recipe the overlay builds | change a Finish, a material, a texture or a light |
| name a stable seed and metric scale | enter a transport input, an optical key or an AOV |
| name a tonal/palette response | claim a physical radiance or a second bounce solve |
| carry a **tagged** artistic bounce emphasis | replace, duplicate or rescale a physical contribution |

The implemented pipeline enforces this split. `StyleOverlay` obtains a
read-only `IlluminationField` from the World's optical scope: production D1/LF6
for Worlds that publish it, or a bounded D1 probe for stylized/Paper Worlds.
It never evaluates authored light entities. `sampleStyleIllumination` reads
the field's actual scene-linear terms (`sky`, `direct`, `firstDiffuse`,
`higherDiffuse`, future `named` terms) and returns luminance/tint for mark
choice and pigment temperature. Provisional fields still modulate ordinary
marks with their physical terms, but the tagged artistic bounce gain is applied
at most once only when the field is `qualified`; qualification is never
manufactured, and the probe budget stays `PROBE_BUDGET = 32`. A field's stable
optical input `key` excludes the recipe, seed, presentation record and camera;
its `generation` changes on every publication even when the input key repeats.
`illuminationFieldIdentity(field)` combines both, so style-layout caches never
reuse results across a same-key coarse-to-fine or re-solved publication.
`optical-key-independence.test.ts`, `style-illumination.test.ts` and
`illumination-currency.test.ts` cover this.

## Implemented interfaces

- **Presentation control:** the existing Looks panel carries a Physical /
  Illustrated / Painterly segmented control. It writes the accepted Scene 26
  record; it does not write a session-only schema.
- **Transient comparison:** `styleSession` remains a separate session-scoped
  A/B overlay only. It never writes the document and is not persisted.
- **Stage and Preview:** both mount `StyleOverlay` with the accepted recipe;
  Preview renders through the normal production visitor surface. Headless
  qualification of Preview uses a DEV-only offscreen readback
  (`__biskiqCanvasCapture`) of the same live renderer and does not change the
  production render mode or `preserveDrawingBuffer`.
- **Optical field:** `IlluminationField` is shared and read-only, with a stable
  input `key` and a publication `generation`; `DisplayProduct.components`
  carries the separately attributable terms (including settled `directTotal`),
  and `fieldFromDisplay` samples them for presentation. Stylized/Paper Worlds
  lazily solve a bounded D1 probe lattice (`PROBE_BUDGET = 32` sites, charts
  null, components true, `PRODUCTION_DIFFUSE_OPTIONS`). The probe key binds the
  incumbent V1 capture dependency (stable occurrence identities, mesh content,
  local roles, quantized world transforms) to sources, reflectance, sky and the
  probe lattice, so same-bounds geometry edits and asset replacement invalidate
  it while camera and presentation edits do not. A suspected change masks the
  cached field and verifies through the same capture dependency; an unchanged
  key reuses the field and generation without solving again. The probe is
  provisional (`qualified: false` when the solver reports provisional quality or
  any label such as textured reflectance or uncertain contact); its artistic
  bounce emphasis is withheld until a publication qualifies. LF6 publications
  carry a per-producer `generation` and keep the input key stable across
  coarse/fine levels.
- **Bounded probe lifecycle:** presentation demand is acquired and released by
  `StyleOverlay` only while a style is shown. One in-flight probe at a time is
  owned by the World optical scope without a second scheduler; it starts after a
  short delay, gets at most one retry on failure, then stays passive until a
  dependency or demand change. Physical mode, hidden Preview, terminal failure
  and disposal stop optical work and cancel in-flight requests through the
  incumbent optical client epoch/abort; suspending and resuming does not
  invalidate cached fields or bump dependency revisions.

## Deferred, and deliberately out of scope

- a unified creator-facing presentation UX beyond the Looks-panel control;
- X2 miniature optics, general post-processing, procedural material authoring;
- styled snapshots or styled exports (the overlay is excluded from capture and
  snapshot cameras; exporting a styled image is a separate contract);
- an impasto highlight layer (pigment multiplies only; see the limitations in
  `x1-evidence.md`);
- a converged/qualified global illumination solve for stylized/Paper probes;
  the probe is a provisional bounded reading of real D1 transport.

View-dependent silhouette ink is implemented: shared smooth edges carry their
two adjacent normals and draw only when they straddle the view.
