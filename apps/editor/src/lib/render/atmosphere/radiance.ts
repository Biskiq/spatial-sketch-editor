/**
 * Disc-free single-scattered sky radiance and diffuse sky irradiance.
 *
 * The radiance integral is the LF4 bounded form
 *
 *   L(view) = Σ T(view) · (σ_s,R p_R + σ_s,M p_M) · T(body) · E_body · ds
 *
 * with 16 midpoint view steps by default. `T(view)` is accumulated from the
 * same midpoint densities, and `T(body)` is evaluated from the sample's local
 * radial toward the body. A ray that meets the planet stops at the ground;
 * samples above the terminator still receive light, which is the Earth-shadow
 * twilight behavior. Multiple bodies add linearly.
 *
 * `discFreeRadiance` excludes the visible Sun/Moon discs. `buildSkyRadianceMap`
 * is the bounded interactive representation: a deterministic 128×64
 * azimuth/elevation field that can be integrated for diffuse light or sampled
 * by the background. `diffuseSkyIrradiance` integrates that field on a
 * receiver and optionally adds a local Lambertian ground bounce. The optional
 * `multipleScattering` term adds a calibrated, achromatic twilight fill; it is
 * not a converged multiple-scattering solution. See the module-level
 * limitations below.
 *
 * Limitations: RGB rather than spectral integration; single scattering plus
 * the bounded twilight fill; a homogeneous local Lambertian ground at the
 * observer height; no clouds, local fog, terrain or depth-aware aerial
 * perspective. The ground bounce is first-order (direct + disc-free sky), not a
 * converged global solution.
 */

import { atmospherePathGeometry, observerRadius, radialCosineAt } from './geometry';
import {
	multipleScatteringKey,
	multipleScatteringRadiance,
	type MultipleScatteringOptions,
} from './multiple-scattering';
import { addRgb, clamp, dot, expRgb, normalize, assertNonNegativeFinite } from './math';
import { atmosphereProfileKey, resolveGroundAlbedo } from './profiles';
import { directNormalIlluminance, horizontalDirection } from './photometry';
import {
	atmospherePath,
	densitiesAtHeight,
	sampleTransmittance,
	transmittanceToTop,
	type TransmittanceOptions,
	type TransmittanceTable,
} from './transmittance';
import type {
	AtmosphereObserver,
	AtmosphereProfile,
	AtmosphereSource,
	LocalFrame,
	Rgb,
	Vec3,
} from './types';

const TWO_PI = Math.PI * 2;

export function rayleighPhase(mu: number): number {
	const c = clamp(mu, -1, 1);
	return (3 * (1 + c * c)) / (16 * Math.PI);
}

export function henyeyGreensteinPhase(mu: number, asymmetry: number): number {
	if (!Number.isFinite(asymmetry) || Math.abs(asymmetry) >= 1) {
		throw new RangeError('Henyey–Greenstein asymmetry must be within (-1, 1)');
	}
	const c = clamp(mu, -1, 1);
	const denominator = 1 + asymmetry * asymmetry - 2 * asymmetry * c;
	return (1 - asymmetry * asymmetry) / (4 * Math.PI) / denominator ** 1.5;
}

export type SkyRadianceOptions = {
	/**
	 * Midpoint view steps. LF4 starts at 16; bounded to 512. Sixteen steps is
	 * the bounded preview and under-resolves a long grazing ray at the
	 * horizon; use 64 or more for a settled horizon reading.
	 */
	readonly viewSteps?: number;
	/** Optional precomputed body-transmittance table. */
	readonly transmittanceTable?: TransmittanceTable;
	readonly transmittanceOptions?: TransmittanceOptions;
	/** Multiplies the atmospheric source term only; direct illumination is separate. */
	readonly skyGain?: number;
	/** Per-channel multiplier on the atmospheric source term. */
	readonly skyTint?: Rgb;
	/** Optional twilight multiple-scattering fill, tied to the same profile. */
	readonly multipleScattering?: MultipleScatteringOptions;
};

export type SkyRadianceMapOptions = SkyRadianceOptions & {
	readonly width?: number;
	readonly height?: number;
};

export type SkyRadianceMap = {
	readonly width: number;
	readonly height: number;
	/** Atmosphere identity; ground albedo is not part of this field. */
	readonly profileKey: string;
	readonly observerHeightMeters: number;
	readonly frame: LocalFrame;
	/** Effective body directions and above-atmosphere RGB flux. */
	readonly sourcesKey: string;
	/** Diagnostic recipe identity, including view steps, gain, tint and LUT. */
	readonly recipeKey: string;
	/** RGB radiance, row-major by elevation then azimuth. */
	readonly data: Float32Array;
	sample(direction: Vec3): Rgb;
};

function positiveViewSteps(options: SkyRadianceOptions | undefined): number {
	const steps = options?.viewSteps ?? 16;
	if (!Number.isInteger(steps) || steps < 1 || steps > 512) {
		throw new RangeError('viewSteps must be an integer within [1, 512]');
	}
	return steps;
}

function skyGainOf(options: SkyRadianceOptions | undefined): number {
	const gain = options?.skyGain ?? 1;
	assertNonNegativeFinite(gain, 'skyGain');
	return gain;
}

function skyTintOf(options: SkyRadianceOptions | undefined): Rgb {
	const tint = options?.skyTint ?? [1, 1, 1];
	if (!tint.every((channel) => Number.isFinite(channel) && channel >= 0)) {
		throw new RangeError('skyTint channels must be finite and non-negative');
	}
	return [tint[0], tint[1], tint[2]];
}

export function validateTable(
	profile: AtmosphereProfile,
	table: TransmittanceTable | undefined,
): void {
	if (table && table.profileKey !== atmosphereProfileKey(profile)) {
		throw new Error('transmittance table does not match the atmosphere profile');
	}
}

function normalizedSources(sources: readonly AtmosphereSource[]): {
	direction: Vec3;
	illuminance: Rgb;
}[] {
	return sources.map((source) => {
		if (!source.aboveAtmosphereNormalIlluminance.every((c) => Number.isFinite(c) && c >= 0)) {
			throw new RangeError('source illuminance must be finite and non-negative');
		}
		return {
			direction: normalize(source.direction),
			illuminance: source.aboveAtmosphereNormalIlluminance,
		};
	});
}

/**
 * Disc-free atmospheric radiance in cd/m² for one view direction.
 *
 * Sources contribute their above-atmosphere normal illuminance; extinction
 * toward each in-scattering sample is applied here. The visible body disc is
 * not included.
 */
export function discFreeRadiance(
	profile: AtmosphereProfile,
	observer: AtmosphereObserver,
	viewDirection: Vec3,
	sources: readonly AtmosphereSource[],
	options: SkyRadianceOptions = {},
): Rgb {
	const up = normalize(observer.up ?? [0, 1, 0]);
	const view = normalize(viewDirection);
	const viewSteps = positiveViewSteps(options);
	const gain = skyGainOf(options);
	const tint = skyTintOf(options);
	validateTable(profile, options.transmittanceTable);
	const preparedSources = normalizedSources(sources);
	const mu = clamp(dot(view, up), -1, 1);
	const geometry = atmospherePathGeometry(profile, observer.heightMeters, mu);
	if (preparedSources.length === 0) return [0, 0, 0];

	const distance = geometry.endDistanceMeters;
	if (!(distance > 0)) return [0, 0, 0];

	const ground = profile.groundRadiusMeters;
	const r0 = observerRadius(profile, observer.heightMeters);
	const step = distance / viewSteps;
	let viewTauR = 0;
	let viewTauG = 0;
	let viewTauB = 0;
	let radianceR = 0;
	let radianceG = 0;
	let radianceB = 0;

	for (let i = 0; i < viewSteps; i += 1) {
		const t = (i + 0.5) * step;
		const r = Math.sqrt(Math.max(0, r0 * r0 + t * t + 2 * r0 * mu * t));
		const height = Math.max(0, r - ground);
		const density = densitiesAtHeight(profile, height);
		const sigmaSR = profile.rayleighScatteringPerMeter[0] * density.rayleigh;
		const sigmaSG = profile.rayleighScatteringPerMeter[1] * density.rayleigh;
		const sigmaSB = profile.rayleighScatteringPerMeter[2] * density.rayleigh;
		const sigmaMR = profile.mieScatteringPerMeter[0] * density.mie;
		const sigmaMG = profile.mieScatteringPerMeter[1] * density.mie;
		const sigmaMB = profile.mieScatteringPerMeter[2] * density.mie;
		const extinctionR =
			profile.rayleighScatteringPerMeter[0] * density.rayleigh +
			profile.mieExtinctionPerMeter[0] * density.mie +
			profile.ozoneAbsorptionPerMeter[0] * density.ozone;
		const extinctionG =
			profile.rayleighScatteringPerMeter[1] * density.rayleigh +
			profile.mieExtinctionPerMeter[1] * density.mie +
			profile.ozoneAbsorptionPerMeter[1] * density.ozone;
		const extinctionB =
			profile.rayleighScatteringPerMeter[2] * density.rayleigh +
			profile.mieExtinctionPerMeter[2] * density.mie +
			profile.ozoneAbsorptionPerMeter[2] * density.ozone;
		const dTauR = extinctionR * step;
		const dTauG = extinctionG * step;
		const dTauB = extinctionB * step;
		const viewTR = Math.exp(-(viewTauR + 0.5 * dTauR));
		const viewTG = Math.exp(-(viewTauG + 0.5 * dTauG));
		const viewTB = Math.exp(-(viewTauB + 0.5 * dTauB));

		for (const source of preparedSources) {
			const muViewSource = dot(view, source.direction);
			const phaseR = rayleighPhase(muViewSource);
			const phaseM = henyeyGreensteinPhase(muViewSource, profile.mieAsymmetry);
			const muBody = radialCosineAt(up, view, observer.heightMeters, profile, t, source.direction);
			const bodyT = options.transmittanceTable
				? atmospherePathGeometry(profile, height, muBody).groundHit
					? ([0, 0, 0] as const)
					: sampleTransmittance(options.transmittanceTable, height, muBody)
				: transmittanceToTop(profile, height, muBody, options.transmittanceOptions);
			const scatterR = sigmaSR * phaseR + sigmaMR * phaseM;
			const scatterG = sigmaSG * phaseR + sigmaMG * phaseM;
			const scatterB = sigmaSB * phaseR + sigmaMB * phaseM;
			radianceR += viewTR * scatterR * bodyT[0] * source.illuminance[0] * step;
			radianceG += viewTG * scatterG * bodyT[1] * source.illuminance[1] * step;
			radianceB += viewTB * scatterB * bodyT[2] * source.illuminance[2] * step;
		}
		viewTauR += dTauR;
		viewTauG += dTauG;
		viewTauB += dTauB;
	}

	const multiple = options.multipleScattering
		? multipleScatteringRadiance(profile, up, view, options.multipleScattering)
		: ([0, 0, 0] as const);
	return [
		(radianceR + multiple[0]) * gain * tint[0],
		(radianceG + multiple[1]) * gain * tint[1],
		(radianceB + multiple[2]) * gain * tint[2],
	];
}

export function sourceKey(sources: readonly AtmosphereSource[]): string {
	return sources
		.map((source) => {
			const direction = normalize(source.direction);
			return [
				direction[0].toPrecision(12),
				direction[1].toPrecision(12),
				direction[2].toPrecision(12),
				source.aboveAtmosphereNormalIlluminance[0].toPrecision(12),
				source.aboveAtmosphereNormalIlluminance[1].toPrecision(12),
				source.aboveAtmosphereNormalIlluminance[2].toPrecision(12),
			].join(',');
		})
		.join(';');
}

function mapTexel(width: number, x: number, y: number): number {
	return (y * width + x) * 3;
}

function wrapIndex(index: number, size: number): number {
	return ((index % size) + size) % size;
}

function sampleMapData(map: SkyRadianceMap, azimuthRadians: number, elevationRadians: number): Rgb {
	const u = (azimuthRadians / TWO_PI) * map.width - 0.5;
	const v = ((elevationRadians + Math.PI / 2) / Math.PI) * map.height - 0.5;
	const x0 = Math.floor(u);
	const y0 = Math.floor(v);
	const fx = u - x0;
	const fy = v - y0;
	const xa = wrapIndex(x0, map.width);
	const xb = wrapIndex(x0 + 1, map.width);
	const ya = clamp(y0, 0, map.height - 1);
	const yb = clamp(y0 + 1, 0, map.height - 1);
	const i00 = mapTexel(map.width, xa, ya);
	const i10 = mapTexel(map.width, xb, ya);
	const i01 = mapTexel(map.width, xa, yb);
	const i11 = mapTexel(map.width, xb, yb);
	const result: [number, number, number] = [0, 0, 0];
	for (let channel = 0; channel < 3; channel += 1) {
		const a = map.data[i00 + channel]! * (1 - fx) + map.data[i10 + channel]! * fx;
		const b = map.data[i01 + channel]! * (1 - fx) + map.data[i11 + channel]! * fx;
		result[channel] = a * (1 - fy) + b * fy;
	}
	return result;
}

/** Sample the disc-free sky field in the map's local frame. */
export function sampleSkyRadiance(map: SkyRadianceMap, direction: Vec3): Rgb {
	const d = normalize(direction);
	const x = dot(d, map.frame.east);
	const y = clamp(dot(d, map.frame.up), -1, 1);
	const z = dot(d, map.frame.north);
	let azimuth = Math.atan2(x, z);
	if (azimuth < 0) azimuth += TWO_PI;
	const elevation = Math.asin(y);
	return sampleMapData(map, azimuth, elevation);
}

/**
 * Build the bounded disc-free sky field. 128×64 is the LF4 starting size;
 * every texel uses the same deterministic radiance recipe. The field is in
 * the supplied local frame and is valid only for that observer height,
 * profile and source set.
 */
export function buildSkyRadianceMap(
	profile: AtmosphereProfile,
	observer: AtmosphereObserver,
	frame: LocalFrame,
	sources: readonly AtmosphereSource[],
	options: SkyRadianceMapOptions = {},
): SkyRadianceMap {
	const width = options.width ?? 128;
	const height = options.height ?? 64;
	if (!Number.isInteger(width) || width < 2 || width > 512) {
		throw new RangeError('map width must be an integer within [2, 512]');
	}
	if (!Number.isInteger(height) || height < 2 || height > 256) {
		throw new RangeError('map height must be an integer within [2, 256]');
	}
	validateTable(profile, options.transmittanceTable);
	const up = normalize(observer.up ?? [0, 1, 0]);
	if (dot(up, frame.up) < 1 - 1e-9) {
		throw new Error('observer up must match the local frame up');
	}
	const data = new Float32Array(width * height * 3);
	const observerAtFrame = { heightMeters: observer.heightMeters, up: frame.up };

	for (let y = 0; y < height; y += 1) {
		const elevation = -90 + ((y + 0.5) / height) * 180;
		for (let x = 0; x < width; x += 1) {
			const azimuth = ((x + 0.5) / width) * 360;
			const direction = horizontalDirection(azimuth, elevation, frame);
			const radiance = discFreeRadiance(profile, observerAtFrame, direction, sources, options);
			const index = (y * width + x) * 3;
			data[index] = radiance[0];
			data[index + 1] = radiance[1];
			data[index + 2] = radiance[2];
		}
	}

	const map: SkyRadianceMap = {
		width,
		height,
		profileKey: atmosphereProfileKey(profile),
		observerHeightMeters: observer.heightMeters,
		frame,
		sourcesKey: sourceKey(sources),
		recipeKey: [
			atmosphereProfileKey(profile),
			observer.heightMeters.toPrecision(12),
			width,
			height,
			options.viewSteps ?? 16,
			options.skyGain ?? 1,
			...(options.skyTint ?? [1, 1, 1]),
			multipleScatteringKey(options.multipleScattering),
			options.transmittanceTable
				? `lut:${options.transmittanceTable.width}x${options.transmittanceTable.height}`
				: 'direct-transmittance',
		].join('|'),
		data,
		sample(direction: Vec3): Rgb {
			return sampleSkyRadiance(map, direction);
		},
	};
	return map;
}

/** Rehydrate a `SkyRadianceMap` transferred from the geographic sky worker. */
export function rehydrateSkyRadianceMap(input: {
	readonly width: number;
	readonly height: number;
	readonly profileKey: string;
	readonly observerHeightMeters: number;
	readonly frame: LocalFrame;
	readonly sourcesKey: string;
	readonly recipeKey: string;
	readonly data: Float32Array;
}): SkyRadianceMap {
	const map: SkyRadianceMap = {
		...input,
		sample(direction: Vec3): Rgb {
			return sampleSkyRadiance(map, direction);
		},
	};
	return map;
}
