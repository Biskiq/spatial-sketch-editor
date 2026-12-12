/**
 * Instant-level spectral products for one observer: direct body light, the
 * disc-free Earth-intersected sky field and the local ground radiance.
 *
 * Every quantity is integrated per sample wavelength and converted to linear
 * Rec.709 once, at the end, with the basis's photometric weights. The visible
 * Sun and Moon discs are never part of the field.
 */

import type { SpectralBasis } from './basis';
import { clampGamut, toRgb } from './basis';
import { sampleColumnTable, transmittanceOf } from './columns';
import {
	fieldDirection,
	fieldRowCenterElevation,
	rehydrateSkyRadianceMap,
	SKY_FIELD_LAYOUT,
	type SkyRadianceMap,
} from './field';
import type { RecipeTables } from './multiple';
import { recipeTransportKey, transportContext } from './multiple';
import {
	DEFAULT_SEGMENT_STEPS,
	groundRadianceAt,
	integrateRay,
	RayWorkspace,
	type SpectralBody,
	type Vec3,
} from './transport';
import type { LocalFrame, Rgb } from '../types';

export type Triple = readonly [number, number, number];

function rgbOf(basis: SpectralBasis, spectrum: ArrayLike<number>): Rgb {
	return toRgb(basis, spectrum);
}

export type SpectralDirect = {
	/** Spectral transmittance toward the body from the observer (zero in planetary shadow). */
	readonly transmittance: Float64Array;
	/** Direct normal spectral irradiance including the geometric disc fraction. */
	readonly normal: Float64Array;
	readonly normalRgb: Rgb;
	/** RGB transmittance under the body's own spectrum, channel by channel. */
	readonly transmittanceRgb: Rgb;
	readonly blocked: boolean;
};

/** The medium and column table: all direct light and transmittance need. */
export type ColumnOptics = Pick<RecipeTables, 'medium' | 'columns'>;

export function observerRadius(tables: ColumnOptics, heightMeters: number): number {
	return tables.medium.groundRadius + Math.max(0, heightMeters);
}

/** Gauss–Chebyshev (second kind) nodes across a disc's vertical diameter: chord-length weights. */
const DISC_NODES = Array.from({ length: 16 }, (_, k) => {
	const t = ((k + 1) * Math.PI) / 17;
	return { x: Math.cos(t), w: Math.sin(t) ** 2 };
});

/**
 * Mean spectral transmittance over the part of a disc above the horizontal
 * plane (centre elevation asin(mu), angular radius in radians). Near the
 * horizon transmittance changes steeply across the disc, so the centre's alone
 * misstates a rising or setting body (zero while its upper limb is visible).
 */
function visibleDiscTransmittance(
	tables: ColumnOptics,
	r: number,
	mu: number,
	angularRadius: number,
	out: Float64Array,
): boolean {
	const centre = Math.asin(Math.max(-1, Math.min(1, mu)));
	const columns = { rayleigh: 0, aerosol: 0, ozone: 0 };
	const sample = new Float64Array(out.length);
	let weight = 0;
	let lit = false;
	for (const { x, w } of DISC_NODES) {
		const elevation = centre + x * angularRadius;
		if (elevation < 0) continue;
		weight += w;
		if (!sampleColumnTable(tables.columns, r, Math.sin(elevation), columns)) continue;
		lit = true;
		transmittanceOf(tables.medium, columns, sample);
		for (let i = 0; i < out.length; i += 1) out[i] += w * sample[i]!;
	}
	for (let i = 0; i < out.length; i += 1) out[i] = weight > 0 ? out[i]! / weight : 0;
	return lit;
}

/**
 * Spectral direct light from one body at the observer. With the body's angular
 * radius, a disc cut by the horizon carries its visible part's mean
 * transmittance; the visible fraction itself stays the caller's (geometric).
 */
export function directSpectral(
	tables: ColumnOptics,
	heightMeters: number,
	body: SpectralBody,
	discFraction: number,
	angularRadiusRadians = 0,
): SpectralDirect {
	const medium = tables.medium;
	const n = medium.basis.wavelengths.length;
	const r = observerRadius(tables, heightMeters);
	const mu = body.direction[1];
	const columns = { rayleigh: 0, aerosol: 0, ozone: 0 };
	const transmittance = new Float64Array(n);
	let blocked: boolean;
	if (angularRadiusRadians > 0 && discFraction > 0 && discFraction < 1) {
		blocked = !visibleDiscTransmittance(tables, r, mu, angularRadiusRadians, transmittance);
	} else {
		blocked = !sampleColumnTable(tables.columns, r, mu, columns);
		if (!blocked) transmittanceOf(medium, columns, transmittance);
	}
	const normal = new Float64Array(n);
	for (let i = 0; i < n; i += 1) normal[i] = body.irradiance[i]! * transmittance[i]! * discFraction;
	const normalRgb = rgbOf(medium.basis, normal);
	const above = rgbOf(medium.basis, body.irradiance);
	const transmittanceRgb: Rgb = [0, 1, 2].map((c) =>
		above[c]! > 0 && discFraction > 0
			? Math.max(0, normalRgb[c]! / (above[c]! * discFraction))
			: blocked
				? 0
				: 1,
	) as unknown as Rgb;
	return { transmittance, normal, normalRgb, transmittanceRgb, blocked };
}

export type SkyFieldOptions = {
	readonly width: number;
	readonly height: number;
	readonly segmentSteps?: number;
	/** Artistic multiplier on the disc-free sky (rows above the horizon only; the ground is untinted). */
	readonly tint?: Triple;
	readonly sourcesKey: string;
};

/** The disc-free, Earth-intersected sky field seen from `heightMeters` above the ground. */
export function buildSkyField(
	tables: RecipeTables,
	heightMeters: number,
	frame: LocalFrame,
	bodies: readonly SpectralBody[],
	options: SkyFieldOptions,
): SkyRadianceMap {
	const { width, height } = options;
	const medium = tables.medium;
	const n = medium.basis.wavelengths.length;
	const context = transportContext(tables);
	const work = new RayWorkspace(n);
	const origin: Vec3 = [0, observerRadius(tables, heightMeters), 0];
	const tint = options.tint ?? [1, 1, 1];
	const data = new Float32Array(width * height * 3);
	const result = {
		radiance: new Float64Array(n),
		transmittance: new Float64Array(n),
		groundHit: false,
		length: 0,
	};
	for (let y = 0; y < height; y += 1) {
		const elevation = fieldRowCenterElevation(y, height);
		const rowTint = elevation >= 0 ? tint : ([1, 1, 1] as const);
		for (let x = 0; x < width; x += 1) {
			const direction = fieldDirection(frame, ((x + 0.5) / width) * Math.PI * 2, elevation);
			integrateRay(
				context,
				origin,
				direction,
				Number.POSITIVE_INFINITY,
				bodies,
				work,
				{ segmentSteps: options.segmentSteps },
				result,
			);
			// Declared texture realization: negative gamut excursions clamp to zero here only.
			const rgb = clampGamut(rgbOf(medium.basis, result.radiance));
			const index = (y * width + x) * 3;
			data[index] = rgb[0] * rowTint[0];
			data[index + 1] = rgb[1] * rowTint[1];
			data[index + 2] = rgb[2] * rowTint[2];
		}
	}
	return rehydrateSkyRadianceMap({
		layout: SKY_FIELD_LAYOUT,
		width,
		height,
		profileKey: medium.opticalKey,
		observerHeightMeters: heightMeters,
		frame,
		sourcesKey: options.sourcesKey,
		recipeKey: [
			recipeTransportKey(tables),
			`field:${width}x${height}:${options.segmentSteps ?? DEFAULT_SEGMENT_STEPS}`,
			`tint:${tint.join(',')}`,
		].join('|'),
		data,
	});
}

/** Lambertian ground radiance at the observer's foot point, linear RGB cd/m². */
export function groundRadianceRgb(tables: RecipeTables, bodies: readonly SpectralBody[]): Rgb {
	const medium = tables.medium;
	const n = medium.basis.wavelengths.length;
	const out = new Float64Array(n);
	groundRadianceAt(
		transportContext(tables),
		[0, medium.groundRadius, 0],
		bodies,
		new RayWorkspace(n),
		out,
	);
	return rgbOf(medium.basis, out);
}
