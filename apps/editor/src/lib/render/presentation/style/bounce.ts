/**
 * X1 · qualified artistic bounce emphasis.
 *
 * The physical solve keeps its own contributions. Presentation may form
 *
 *     Lstyle = Ldirect + g1·L1 + g2·Lhigher + Σ named terms
 *
 * from **separately retained** contributions only. Each term appears exactly
 * once, the gains are finite and nonnegative, and the result is tagged
 * `artistic`. Nothing here may feed D1's solve, a capture, a transport term or a
 * physical measurement: this module imports no optical owner, and the arch test
 * refuses the reverse direction.
 */
import type { LinearRgb } from '../reproduction';
import { STYLE_BOUNCE_GAIN_MAX, type StyleBounceEmphasis } from './recipe';

/** The reserved contribution names. A named term may never repeat one. */
export const PHYSICAL_TERM_NAMES = ['sky', 'direct', 'first-diffuse', 'higher-diffuse'] as const;

type Vec3 = readonly [number, number, number];

export type QualifiedContributions = {
	/** Unreflected environment radiance, when the producer separates it. */
	readonly sky?: LinearRgb;
	/** The accepted direct term from every emitter family. */
	readonly direct: LinearRgb;
	/** The first diffuse bounce, separately retained. */
	readonly firstDiffuse: LinearRgb;
	/** Higher diffuse contributions, separately retained. */
	readonly higherDiffuse: LinearRgb;
	/** Every other named optical term, each once. */
	readonly named: Readonly<Record<string, LinearRgb>>;
};

export type ArtisticEmphasis = {
	readonly kind: 'artistic';
	readonly rgb: [number, number, number];
	readonly gains: { readonly firstDiffuse: number; readonly higherDiffuse: number };
	readonly terms: readonly string[];
};

const finiteNonNegative = (rgb: LinearRgb): boolean =>
	rgb.length === 3 && rgb.every((value) => Number.isFinite(value) && value >= 0);

function add(target: Vec3, source: Vec3, scale = 1): [number, number, number] {
	return [
		target[0] + source[0] * scale,
		target[1] + source[1] * scale,
		target[2] + source[2] * scale,
	];
}

/** The exact physical grouping: every contribution once, gains of 1. */
export function physicalContributions(
	sample: QualifiedContributions,
): [number, number, number] | null {
	if (
		(sample.sky !== undefined && !finiteNonNegative(sample.sky)) ||
		!finiteNonNegative(sample.direct) ||
		!finiteNonNegative(sample.firstDiffuse) ||
		!finiteNonNegative(sample.higherDiffuse)
	)
		return null;
	let sum: [number, number, number] = [0, 0, 0];
	if (sample.sky !== undefined) sum = add(sum, sample.sky);
	sum = add(sum, sample.direct);
	sum = add(sum, sample.firstDiffuse);
	sum = add(sum, sample.higherDiffuse);
	for (const [name, term] of Object.entries(sample.named)) {
		if (!finiteNonNegative(term)) return null;
		if ((PHYSICAL_TERM_NAMES as readonly string[]).includes(name)) return null;
		sum = add(sum, term);
	}
	return sum;
}

/**
 * Apply the tagged artistic grouping. Returns null when the sample is not a
 * qualified grouping (non-finite, negative or a duplicated optical term), so a
 * caller cannot silently emphasise an unqualified contribution.
 */
export function artisticEmphasis(
	sample: QualifiedContributions,
	bounce: StyleBounceEmphasis,
): ArtisticEmphasis | null {
	if (bounce.kind !== 'artistic') return null;
	const finiteGain = (value: number) =>
		Number.isFinite(value) ? Math.min(STYLE_BOUNCE_GAIN_MAX, Math.max(0, value)) : null;
	const first = finiteGain(bounce.firstDiffuse);
	const higher = finiteGain(bounce.higherDiffuse);
	if (first === null || higher === null) return null;
	if (
		(sample.sky !== undefined && !finiteNonNegative(sample.sky)) ||
		!finiteNonNegative(sample.direct) ||
		!finiteNonNegative(sample.firstDiffuse) ||
		!finiteNonNegative(sample.higherDiffuse)
	)
		return null;
	const terms: string[] = [];
	let sum: [number, number, number] = [0, 0, 0];
	if (sample.sky !== undefined) {
		terms.push('sky');
		sum = add(sum, sample.sky);
	}
	terms.push('direct');
	sum = add(sum, sample.direct);
	if (first > 0) terms.push(`first-diffuse×${first.toFixed(3)}`);
	sum = add(sum, sample.firstDiffuse, first);
	if (higher > 0) terms.push(`higher-diffuse×${higher.toFixed(3)}`);
	sum = add(sum, sample.higherDiffuse, higher);
	for (const [name, term] of Object.entries(sample.named)) {
		if (!finiteNonNegative(term)) return null;
		if ((PHYSICAL_TERM_NAMES as readonly string[]).includes(name)) return null;
		terms.push(name);
		sum = add(sum, term);
	}
	return {
		kind: 'artistic',
		rgb: sum,
		gains: { firstDiffuse: first, higherDiffuse: higher },
		terms,
	};
}
