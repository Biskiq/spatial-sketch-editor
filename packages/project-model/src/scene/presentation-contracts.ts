/**
 * Scene 26 · persisted expressive presentation, owned under `SceneEnvironment`.
 *
 * Absence is Physical. A presentation record names one expressive reading
 * (Illustrated or Painterly) and its bounded parameters; it never selects a
 * physical producer, never enters an optical key and never changes transport,
 * capture or measurement. The accepted record is presentation-derived input:
 * marks, overlay layouts and renderer resources are rebuilt from it and are
 * never stored as authored truth.
 */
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
