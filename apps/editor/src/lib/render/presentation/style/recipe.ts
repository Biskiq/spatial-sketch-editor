/**
 * X1 · the bounded expressive presentation recipe.
 *
 * A style is **presentation only**. It selects no optical producer, edits no
 * Finish, moves no geometry and never enters an optical product key. `physical`
 * is the absence of a style, never a tag: an absent value is the neutral
 * presentation the World already has.
 *
 * This module is the session-scoped vocabulary X1 qualifies. It is deliberately
 * not a Scene schema record: `docs/plans/t2-light-and-form/x1-presentation-proposal.md`
 * holds the exact proposed `environment.presentation` addition and its
 * specimen for owner review. A session comparison applies to the same accepted
 * World.
 *
 * Bounds are finite and closed so a recipe can be clamped without inventing a
 * value. The named seeds are stable recipe constants: two devices that select
 * the same recipe build the same marks.
 */

export const STYLE_KINDS = ['illustrated', 'painterly'] as const;

export type StyleKind = (typeof STYLE_KINDS)[number];

/** The recipe vocabulary version recorded in presentation-derived keys only. */
export const STYLE_VERSION = 1 as const;

/** Metric mark scale, in metres. */
export const STYLE_MARK_METERS_MIN = 0.02;
export const STYLE_MARK_METERS_MAX = 2;

/** Stable-seed bound: a non-negative 31-bit integer. */
export const STYLE_SEED_MAX = 0x7fffffff;

/** Edge treatment strength, 0 (none) .. 1 (maximum). */
export const STYLE_EDGE_MIN = 0;
export const STYLE_EDGE_MAX = 1;

/** Tonal-abstraction amount, 0 (literal) .. 1 (fully banded). */
export const STYLE_TONE_MIN = 0;
export const STYLE_TONE_MAX = 1;

/** The closed palette responses. `literal` leaves the material colour alone. */
export const STYLE_PALETTES = ['literal', 'warm-cool', 'limited'] as const;

export type StylePalette = (typeof STYLE_PALETTES)[number];

/** Artistic bounce emphasis: finite, nonnegative, tagged and never physical. */
export const STYLE_BOUNCE_GAIN_MAX = 2;

/**
 * Qualified artistic bounce emphasis.
 *
 * `kind: 'artistic'` is the explicit tag: a consumer that needs physical
 * radiance must refuse this record. The gains ride only on the separately
 * retained diffuse contributions; the physical solve and every optical
 * measurement keep their own values.
 */
export type StyleBounceEmphasis = {
	readonly kind: 'artistic';
	/** Gain on the first diffuse contribution. 0 removes it, 1 is physical. */
	readonly firstDiffuse: number;
	/** Gain on the higher diffuse contributions. 0 removes them, 1 is physical. */
	readonly higherDiffuse: number;
};

export type StyleRecipe = {
	readonly kind: StyleKind;
	/** Stable seed: 0 .. `STYLE_SEED_MAX`. */
	readonly seed: number;
	/** Metric mark scale in metres: one chart cell is one mark family. */
	readonly markMeters: number;
	/** Ink / boundary strength. */
	readonly edge: number;
	/** Tonal abstraction amount; 0 keeps literal shading. */
	readonly tone: number;
	readonly palette: StylePalette;
	/** Absent means the physical contribution grouping, exactly once each. */
	readonly bounce?: StyleBounceEmphasis;
};

/**
 * The two named session recipes. They are deliberately distinct art direction,
 * not one filter with two strengths:
 *
 * - **illustrated** is a printed plate: crisp directional hatch families in ink,
 *   keyed boundary and crease lines, a limited palette and posterised tone.
 * - **painterly** is a painted sketch: loaded directional brush strokes with a
 *   warm light / cool shade temperature, bristle lanes, a light warm contour
 *   and an emphasis on clean bounce separation.
 */
export const STYLE_PRESETS: Readonly<Record<StyleKind, StyleRecipe>> = {
	illustrated: Object.freeze({
		kind: 'illustrated',
		seed: 7031,
		markMeters: 0.16,
		edge: 0.9,
		tone: 0.55,
		palette: 'limited',
	}),
	painterly: Object.freeze({
		kind: 'painterly',
		seed: 11417,
		markMeters: 0.28,
		edge: 0.28,
		tone: 0.3,
		palette: 'warm-cool',
		bounce: Object.freeze({ kind: 'artistic', firstDiffuse: 1.35, higherDiffuse: 1.6 }),
	}),
};

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function finiteOr(value: number | undefined, fallback: number): number {
	return value !== undefined && Number.isFinite(value) ? value : fallback;
}

/**
 * The total recipe a value selects: unknown kinds fall back to the named
 * preset they most resemble (`illustrated`), out-of-range numbers clamp and a
 * malformed bounce gain becomes the neutral physical gain.
 */
export function normalizeStyleRecipe(recipe: StyleRecipe): StyleRecipe {
	const kind: StyleKind = recipe.kind === 'painterly' ? 'painterly' : 'illustrated';
	const preset = STYLE_PRESETS[kind];
	const seed = Math.round(finiteOr(recipe.seed, preset.seed));
	const palette = STYLE_PALETTES.includes(recipe.palette) ? recipe.palette : preset.palette;
	const bounce = recipe.bounce;
	const normalizedBounce: StyleBounceEmphasis | undefined =
		bounce === undefined
			? undefined
			: {
					kind: 'artistic',
					firstDiffuse: clamp(finiteOr(bounce.firstDiffuse, 1), 0, STYLE_BOUNCE_GAIN_MAX),
					higherDiffuse: clamp(finiteOr(bounce.higherDiffuse, 1), 0, STYLE_BOUNCE_GAIN_MAX),
				};
	return {
		kind,
		seed: clamp(seed, 0, STYLE_SEED_MAX),
		markMeters: clamp(
			finiteOr(recipe.markMeters, preset.markMeters),
			STYLE_MARK_METERS_MIN,
			STYLE_MARK_METERS_MAX,
		),
		edge: clamp(finiteOr(recipe.edge, preset.edge), STYLE_EDGE_MIN, STYLE_EDGE_MAX),
		tone: clamp(finiteOr(recipe.tone, preset.tone), STYLE_TONE_MIN, STYLE_TONE_MAX),
		palette,
		...(normalizedBounce === undefined ? {} : { bounce: normalizedBounce }),
	};
}

export function sameStyleRecipe(a: StyleRecipe | null, b: StyleRecipe | null): boolean {
	if (a === null || b === null) return a === b;
	return styleIdentity(a) === styleIdentity(b);
}

/**
 * Stable identity of a **presentation-derived** product (an overlay layout, a
 * plate). It is never an optical key: no optical producer or product may read
 * it. Absence is `physical`.
 */
export function styleIdentity(recipe: StyleRecipe | null): string {
	if (recipe === null) return 'physical';
	const bounce =
		recipe.bounce === undefined
			? '-'
			: `${recipe.bounce.firstDiffuse.toFixed(3)}:${recipe.bounce.higherDiffuse.toFixed(3)}`;
	return [
		`${recipe.kind}-v${STYLE_VERSION}`,
		recipe.seed,
		recipe.markMeters.toFixed(4),
		recipe.edge.toFixed(3),
		recipe.tone.toFixed(3),
		recipe.palette,
		bounce,
	].join('@');
}

/** A recipe is physical when no style is selected. */
export type StyleChoice = StyleRecipe | null;

export const PHYSICAL_STYLE: StyleChoice = null;

/** Convert the persisted Scene presentation record into the runtime recipe; a miniature record has no colour-plate overlay. */
export function styleRecipeOfPresentation(
	presentation: import('@portfolio/project-model/units').ScenePresentation | null | undefined,
): StyleChoice {
	if (presentation === null || presentation === undefined || presentation.kind === 'miniature') {
		return null;
	}
	return normalizeStyleRecipe({
		kind: presentation.kind,
		seed: presentation.seed,
		markMeters: presentation.markMeters,
		edge: presentation.edge,
		tone: presentation.tone,
		palette: presentation.palette,
		...(presentation.bounce === undefined ? {} : { bounce: presentation.bounce }),
	});
}

/** Convert a recipe into the exact Scene 27 colour presentation record; physical is null. */
export function stylePresentationOfRecipe(
	recipe: StyleChoice,
): import('@portfolio/project-model/units').ScenePresentation | null {
	if (recipe === null) return null;
	const normalized = normalizeStyleRecipe(recipe);
	return {
		kind: normalized.kind,
		seed: normalized.seed,
		markMeters: normalized.markMeters,
		edge: normalized.edge,
		tone: normalized.tone,
		palette: normalized.palette,
		...(normalized.bounce === undefined
			? {}
			: {
					bounce: {
						kind: 'artistic' as const,
						firstDiffuse: normalized.bounce.firstDiffuse,
						higherDiffuse: normalized.bounce.higherDiffuse,
					},
				}),
	};
}
