/** The six Sky presets. A preset is provenance, never the stored look. */
export const SCENE_SKY_PRESETS = [
	'studio',
	'daylight',
	'golden-hour',
	'dusk',
	'overcast',
	'moonlit',
] as const;

export type SceneSkyPreset = (typeof SCENE_SKY_PRESETS)[number];

/** The two Look treatments. `natural` is the absence of a treatment, never a tag. */
export const SCENE_TREATMENTS = ['flat-colour', 'clay'] as const;

export type SceneTreatment = (typeof SCENE_TREATMENTS)[number];

/** Authored stylized Sky settings. The Sun and Moon positions and lighting are derived. */
export type SceneSky = {
	/** Provenance and Reset target. */
	readonly preset: SceneSkyPreset;
	/** Solar hours in [0, 24). */
	readonly time: number;
	/** Noon bearing in degrees, clockwise from world −Z. */
	readonly heading: number;
	/** Noon elevation in degrees. */
	readonly arcHeight: number;
	readonly haze: number;
	readonly exposure: number;
	readonly softness: number;
	readonly sunShadows: boolean;
	readonly moon: { readonly color: string; readonly strength: number };
	readonly skyColor: string;
	readonly groundColor: string;
};
