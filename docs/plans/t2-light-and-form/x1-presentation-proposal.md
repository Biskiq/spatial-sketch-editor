# X1 · Expressive presentation: proposed Scene record

**Status: proposed for owner review.** This document is the only place the
persisted contract exists. The implementation ships the same vocabulary as a
**session-scoped** comparison (`styleSession`); no project writes it and no
serialized Scene carries it until this record is approved.

## Why a record is needed at all

The treatment is presentation, not physical truth: it lays pigment on the
surfaces S1 already qualified. But a World that must reopen illustrated or
painterly has to remember *which* recipe it was given, exactly as it remembers
its Sky and Treatment. A session choice is enough to qualify and compare; it is
not enough for a saved World.

The record belongs to the existing World presentation authority — `SceneEnvironment`
next to `sky`, `treatment`, `reproduction` and `exposureHold` — and to nowhere else:

- not a Finish, a material instance or a texture (nothing is rewritten);
- not a Look (a Look may *propose* a recipe; it does not own the World's);
- not an optical key, a capture variant or a saved AOV.

## Exact proposed addition

`packages/project-model/src/scene/contracts.ts`:

```ts
export const SCENE_PRESENTATION_KINDS = ['illustrated', 'painterly'] as const;
export type ScenePresentationKind = (typeof SCENE_PRESENTATION_KINDS)[number];

export const SCENE_PRESENTATION_PALETTES = ['literal', 'warm-cool', 'limited'] as const;
export type ScenePresentationPalette = (typeof SCENE_PRESENTATION_PALETTES)[number];

/** A stable 31-bit recipe seed: two devices with the same seed build the same marks. */
export const SCENE_PRESENTATION_SEED_MAX = 0x7fffffff as const;
/** Metric mark scale in metres. */
export const SCENE_PRESENTATION_MARK_METERS_MIN = 0.02 as const;
export const SCENE_PRESENTATION_MARK_METERS_MAX = 2 as const;
/** Artistic bounce gain bounds; the record is tagged and never physical. */
export const SCENE_PRESENTATION_BOUNCE_GAIN_MAX = 2 as const;

/**
 * Qualified artistic bounce emphasis. `kind: 'artistic'` is the explicit tag: a
 * consumer that needs physical radiance must refuse this record. The gains ride
 * only on the separately retained diffuse contributions; the physical solve and
 * every optical measurement keep their own values.
 */
export type ScenePresentationBounce = {
	readonly kind: 'artistic';
	/** Gain on the first diffuse contribution. 0 removes it, 1 is physical. */
	readonly firstDiffuse: number;
	/** Gain on the higher diffuse contributions. 0 removes them, 1 is physical. */
	readonly higherDiffuse: number;
};

/**
 * The World's expressive presentation. Its absence is **Physical** — the
 * neutral presentation the World already has — never a tag.
 */
export type ScenePresentation = {
	readonly kind: ScenePresentationKind;
	/** Recipe vocabulary version. A reader refuses a version it does not know. */
	readonly version: 1;
	/** Integer in [0, SCENE_PRESENTATION_SEED_MAX]. */
	readonly seed: number;
	/** Finite metres in [0.02, 2]: one chart cell is one mark family. */
	readonly markMeters: number;
	/** Ink / boundary strength in [0, 1]. */
	readonly edge: number;
	/** Tonal abstraction in [0, 1]; 0 keeps literal shading. */
	readonly tone: number;
	readonly palette: ScenePresentationPalette;
	/** Absent means the physical contribution grouping, exactly once each. */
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

Validation joins `readEnvironment` (`units/validate/scene.ts`) and its closed key
list, with the bounds above enforced and `bounce` accepted only when
`kind: 'artistic'` and both gains are finite in `[0, 2]`.

### Specimen

```json
{
  "environment": {
    "presentation": {
      "kind": "illustrated",
      "version": 1,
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
      "version": 1,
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

## What the record may and may not do

| It may | It must not |
| --- | --- |
| select the recipe the overlay builds | change a Finish, a material, a texture or a light |
| name a stable seed and metric scale | enter a transport input, an optical key or an AOV |
| name a tonal/palette response | claim a physical radiance or a second bounce solve |
| carry a **tagged** artistic bounce emphasis | replace, duplicate or rescale a physical contribution |

The implemented models enforce this split, and they are wired into the
production overlay: `styleIdentity` is a presentation-derived key, `tonal.ts`
and `palette.ts` are pure functions of the recipe, `illumination.ts` samples the
actual Scene lights, and `bounce.ts` applies the tagged artistic emphasis to the
separately retained contributions exactly once before `tonalLevel` drives the
ink load and pigment temperature. The
optical-product key tests (`optical-key-independence.test.ts`) stay green with a
style selected, and the style overlay never joins a capture, snapshot or shadow
camera.

## Scene version decision for the owner

`SCENE_UNIT_FORMAT_VERSION` is **25** (`CameraFreeSceneDocument`, "Scene 25").
Adding `environment.presentation` widens the persisted grammar, so the strict
reading is a **Scene 26** bump with a migration that leaves Scene 25 documents
byte-identical (the new key is simply absent) and admits `presentation` only at
26. The alternative — accepting the optional key at 25 — avoids a version bump
but makes one Scene version mean two grammars, which this repository has refused
before.

X1 does **not** decide this. Until the owner does, the feature stays session-only,
the schema files are untouched, and the evidence below is produced without a
persisted record.

## Deferred, and deliberately out of scope

- a unified creator-facing presentation UX (the current control is a segmented
  comparison inside the existing Looks panel);
- X2 miniature optics, general post-processing, procedural material authoring;
- styled snapshots or styled exports (the overlay is excluded from capture and
  snapshot cameras today; exporting a styled image is a separate contract);
- an impasto highlight layer (pigment multiplies only; see the limitations in
  `x1-evidence.md`).

View-dependent silhouette ink is implemented: shared smooth edges carry their
two adjacent normals and draw only when they straddle the view.
