/**
 * Scene 27 · persisted expressive presentation, owned under `SceneEnvironment`.
 *
 * Absence is Physical. A presentation record names one expressive reading:
 *
 * - `illustrated` and `painterly` are X1's surface-anchored treatments;
 * - `miniature` is X2's Living Maquette: a dimensionless look-scale, optional
 *   metric focus distance and aperture, a bounded bright-print halo and the
 *   explicitly artistic area-source angular-size multiplier.
 *
 * No record selects a physical producer, enters a physical optical key or
 * changes transport, capture or measurement. The accepted record is
 * presentation-derived input: marks, overlay layouts, lens blur, material
 * variants and renderer resources are rebuilt from it and are never stored as
 * authored truth.
 */
export const SCENE_PRESENTATION_COLOUR_KINDS = ['illustrated', 'painterly'] as const;
export type ScenePresentationColourKind = (typeof SCENE_PRESENTATION_COLOUR_KINDS)[number];

export const SCENE_PRESENTATION_KINDS = ['illustrated', 'painterly', 'miniature'] as const;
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

/** X2 miniature look-scale: dimensionless k, architectural 1 down to 0.02. */
export const SCENE_PRESENTATION_LOOK_SCALE_MIN = 0.02;
export const SCENE_PRESENTATION_LOOK_SCALE_MAX = 1;
/** Metric focus distance in world metres, inclusive. */
export const SCENE_PRESENTATION_FOCUS_METERS_MIN = 0.05;
export const SCENE_PRESENTATION_FOCUS_METERS_MAX = 1000;
/** Thin-lens f-number; 0 (or absence) is exact blur identity. */
export const SCENE_PRESENTATION_APERTURE_MIN = 0;
export const SCENE_PRESENTATION_APERTURE_MAX = 32;
/** Bounded bright-print halo strength. */
export const SCENE_PRESENTATION_HALO_MIN = 0;
export const SCENE_PRESENTATION_HALO_MAX = 1;
/** Tagged artistic area-source angular-size multiplier. */
export const SCENE_PRESENTATION_SOURCE_ANGULAR_SCALE_MIN = 0.25;
export const SCENE_PRESENTATION_SOURCE_ANGULAR_SCALE_MAX = 4;

/** Tagged artistic bounce emphasis; never physical measurement or transport. */
export type ScenePresentationBounce = {
	readonly kind: 'artistic';
	/** Gain on genuine first-diffuse transport. 0 removes it, 1 is physical. */
	readonly firstDiffuse: number;
	/** Gain on genuine higher-diffuse transport. 0 removes it, 1 is physical. */
	readonly higherDiffuse: number;
};

/**
 * Artistically widen or narrow an area source's apparent angular size. The
 * total emitted flux stays the physical authored flux (luminance rescales as
 * 1/scale²); physical calibration and transport read the physical area.
 */
export type ScenePresentationSourceAngularScale = {
	readonly kind: 'artistic';
	/** Multiplier on apparent width and height; 1 is the physical source size. */
	readonly scale: number;
};

/** X1 surface-anchored illustration / painted representation. */
export type ScenePresentationColour = {
	readonly kind: ScenePresentationColourKind;
	readonly seed: number;
	readonly markMeters: number;
	readonly edge: number;
	readonly tone: number;
	readonly palette: ScenePresentationPalette;
	readonly bounce?: ScenePresentationBounce;
};

/** X2 architectural / miniature optical and material presentation. */
export type ScenePresentationMiniature = {
	readonly kind: 'miniature';
	/** Dimensionless look-scale k in [0.02, 1]; 1 is architectural scale. */
	readonly lookScale: number;
	/** Optional metric focus distance in world metres. */
	readonly focusMeters?: number;
	/** Optional thin-lens f-number N in [0, 32]; 0/absent is exact identity. */
	readonly aperture?: number;
	/** Bounded bright-print halo strength in [0, 1]. */
	readonly halo: number;
	/** Omitted = physical source angular size. */
	readonly sourceAngularScale?: ScenePresentationSourceAngularScale;
};

export type ScenePresentation = ScenePresentationColour | ScenePresentationMiniature;
