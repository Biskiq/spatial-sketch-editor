/**
 * X1 · presentation's read-only reading of actual solved illumination.
 *
 * Presentation no longer evaluates authored light entities or guesses a light
 * field. It samples the shared `IlluminationField` published by the optical
 * owner: complete direct irradiance from every emitter family, unreflected sky,
 * separately retained first-diffuse and higher-diffuse transport, and future
 * named terms. The single tagged artistic grouping applies bounce gains once,
 * and only when the field is qualified: a provisional field still modulates
 * ordinary mark tonality, but artistic bounce emphasis waits until the
 * contributing terms satisfy the accepted qualification contract. Missing
 * illumination leaves marks neutral/dark rather than inventing light.
 *
 * The returned luminance/tint are relative scene-linear values used only to
 * place a pigment mark in the scene's tonal hierarchy. Nothing here may feed a
 * physical solve, capture, measurement or optical key.
 */
import type { IlluminationField } from '../../illumination/field';
import { artisticEmphasis, physicalContributions, type QualifiedContributions } from './bounce';
import type { StyleBounceEmphasis } from './recipe';

type Vec3 = readonly [number, number, number];

export type StyleLightSample = {
	readonly luminance: number;
	readonly tint: Vec3;
};

const luminanceOf = (rgb: readonly [number, number, number]): number =>
	0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];

/** Artistic bounce emphasis requires a field qualified for its contributing terms. */
export function artisticBounceEnabled(
	field: IlluminationField | null,
	bounce?: StyleBounceEmphasis,
): boolean {
	return field !== null && field.qualified && bounce !== undefined;
}

export function sampleStyleIllumination(
	field: IlluminationField | null,
	position: Vec3,
	normal: Vec3,
	bounce?: StyleBounceEmphasis,
): StyleLightSample {
	if (field === null) return { luminance: 0, tint: [1, 1, 1] };
	const terms = field.sample(position, normal);
	const contributions: QualifiedContributions = {
		sky: terms.sky,
		direct: terms.direct,
		firstDiffuse: terms.firstDiffuse,
		higherDiffuse: terms.higherDiffuse,
		named: terms.named,
	};
	let rgb: readonly [number, number, number] | null;
	if (!artisticBounceEnabled(field, bounce)) rgb = physicalContributions(contributions);
	else {
		const emphasis = artisticEmphasis(contributions, bounce!);
		rgb = emphasis === null ? physicalContributions(contributions) : emphasis.rgb;
	}
	if (rgb === null) return { luminance: 0, tint: [1, 1, 1] };
	const luminance = luminanceOf(rgb);
	if (!(luminance > 1e-12)) return { luminance: 0, tint: [1, 1, 1] };
	return {
		luminance,
		tint: [rgb[0] / luminance, rgb[1] / luminance, rgb[2] / luminance],
	};
}
