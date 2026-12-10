/**
 * Deterministic optical depth and transmittance for the LF4 atmosphere.
 *
 * The path is integrated over altitude bands rather than uniform distance
 * steps. That keeps the 1.2 km Mie layer, the 8 km Rayleigh layer and the
 * ozone tent kinks resolved even on long grazing rays. Each band uses an
 * 8-point Gauss–Legendre rule. A branch that starts at its tangent is
 * parameterised by `u = acosh(r / b)`, removing the `1 / sqrt(r − b)`
 * endpoint singularity while preserving the exact straight-line path.
 *
 * Accuracy is fixed by the band set and an optional uniform subdivision.
 * No adaptive recursion, random sampling or timer-dependent behavior is
 * involved, so repeated evaluation of the same input is bit-identical.
 */

import { atmospherePathGeometry } from './geometry';
import { clamp, expRgb } from './math';
import { atmosphereProfileKey } from './profiles';
import type { AtmosphereProfile, Rgb } from './types';

export type AtmospherePath = {
	readonly groundHit: boolean;
	readonly endDistanceMeters: number;
	readonly opticalDepth: Rgb;
	/** Column integral of dimensionless Rayleigh density, in metres. */
	readonly rayleighColumnMeters: number;
	/** Column integral of dimensionless Mie density, in metres. */
	readonly mieColumnMeters: number;
	/** Column integral of the dimensionless ozone tent, in metres. */
	readonly ozoneColumnMeters: number;
};

export type TransmittanceOptions = {
	/** Uniform subdivision of every altitude band. 1 is the default. */
	readonly subdivide?: number;
};

const GAUSS8_X = [
	0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363,
] as const;
const GAUSS8_W = [
	0.362683783378362, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763,
] as const;

/**
 * Absolute altitude bands in metres. They resolve the ground-level Mie layer,
 * the Rayleigh scale height and the ozone tent's 10/25/40 km kinks.
 */
const ABSOLUTE_ALTITUDE_BREAKS = [
	0, 50, 100, 250, 500, 1_000, 2_000, 4_000, 6_000, 8_000, 10_000, 12_000, 16_000, 20_000, 25_000,
	32_000, 40_000, 50_000, 64_000, 80_000, 100_000,
] as const;

/** Extra resolution around a tangent, where altitude changes quadratically with u. */
const TANGENT_OFFSETS = [
	0, 10, 50, 100, 250, 500, 1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000,
] as const;

export type AtmosphereDensities = { rayleigh: number; mie: number; ozone: number };

/** Normalised Rayleigh, Mie and ozone densities at one altitude. */
export function densitiesAtHeight(
	profile: AtmosphereProfile,
	heightMeters: number,
): AtmosphereDensities {
	const h = Math.max(0, heightMeters);
	const rayleigh = Math.exp(-h / profile.rayleighScaleHeightMeters);
	const mie = Math.exp(-h / profile.mieScaleHeightMeters);
	const ozoneDistance = Math.abs(h - profile.ozonePeakHeightMeters);
	const ozone =
		profile.ozoneHalfWidthMeters > 0 && ozoneDistance < profile.ozoneHalfWidthMeters
			? 1 - ozoneDistance / profile.ozoneHalfWidthMeters
			: 0;
	return { rayleigh, mie, ozone };
}

function breakpointsForBranch(
	profile: AtmosphereProfile,
	branchLo: number,
	branchHi: number,
	impactParameterMeters: number,
): number[] {
	const ground = profile.groundRadiusMeters;
	const hLo = branchLo - ground;
	const hHi = branchHi - ground;
	const altitudes = new Set<number>([hLo, hHi]);
	for (const altitude of ABSOLUTE_ALTITUDE_BREAKS) {
		if (altitude > hLo && altitude < hHi) altitudes.add(altitude);
	}
	// Keep a custom profile's density kinks resolved when it is not the pinned
	// Earth table (tests and future artistic atmospheres use custom profiles).
	for (const scale of [
		profile.rayleighScaleHeightMeters * 0.5,
		profile.rayleighScaleHeightMeters,
		profile.rayleighScaleHeightMeters * 2,
		profile.rayleighScaleHeightMeters * 4,
		profile.mieScaleHeightMeters * 0.5,
		profile.mieScaleHeightMeters,
		profile.mieScaleHeightMeters * 2,
		profile.mieScaleHeightMeters * 4,
		profile.ozonePeakHeightMeters - profile.ozoneHalfWidthMeters,
		profile.ozonePeakHeightMeters,
		profile.ozonePeakHeightMeters + profile.ozoneHalfWidthMeters,
	]) {
		if (Number.isFinite(scale) && scale > hLo && scale < hHi) altitudes.add(scale);
	}
	if (impactParameterMeters > ground + 1e-6) {
		const tangentAltitude = impactParameterMeters - ground;
		for (const offset of TANGENT_OFFSETS) {
			const altitude = tangentAltitude + offset;
			if (altitude > hLo && altitude < hHi) altitudes.add(altitude);
		}
	}
	return [...altitudes].sort((a, b) => a - b);
}

function integrateBranch(
	profile: AtmosphereProfile,
	impactParameterMeters: number,
	branchLo: number,
	branchHi: number,
	subdivide: number,
	out: AtmosphereDensities,
): void {
	if (!(branchHi > branchLo)) return;
	const ground = profile.groundRadiusMeters;
	const b = impactParameterMeters >= 1e-6 ? impactParameterMeters : 0;
	const altitudes = breakpointsForBranch(profile, branchLo, branchHi, b);
	const half = 0.5;

	for (let band = 0; band < altitudes.length - 1; band += 1) {
		const rA = ground + altitudes[band]!;
		const rB = ground + altitudes[band + 1]!;
		if (!(rB > rA)) continue;

		for (let piece = 0; piece < subdivide; piece += 1) {
			const pieceStart = rA + ((rB - rA) * piece) / subdivide;
			const pieceEnd = rA + ((rB - rA) * (piece + 1)) / subdivide;
			if (!(pieceEnd > pieceStart)) continue;

			if (b === 0) {
				const center = (pieceStart + pieceEnd) * half;
				const halfWidth = (pieceEnd - pieceStart) * half;
				for (let i = 0; i < GAUSS8_X.length; i += 1) {
					for (const sign of [-1, 1] as const) {
						const r = center + sign * halfWidth * GAUSS8_X[i]!;
						const weight = GAUSS8_W[i]! * halfWidth;
						const density = densitiesAtHeight(profile, r - ground);
						out.rayleigh += density.rayleigh * weight;
						out.mie += density.mie * weight;
						out.ozone += density.ozone * weight;
					}
				}
				continue;
			}

			const uA = Math.acosh(Math.max(1, pieceStart / b));
			const uB = Math.acosh(Math.max(1, pieceEnd / b));
			if (!(uB > uA)) continue;
			const center = (uA + uB) * half;
			const halfWidth = (uB - uA) * half;
			for (let i = 0; i < GAUSS8_X.length; i += 1) {
				for (const sign of [-1, 1] as const) {
					const u = center + sign * halfWidth * GAUSS8_X[i]!;
					const r = b * Math.cosh(u);
					const weight = GAUSS8_W[i]! * halfWidth * r;
					const density = densitiesAtHeight(profile, r - ground);
					out.rayleigh += density.rayleigh * weight;
					out.mie += density.mie * weight;
					out.ozone += density.ozone * weight;
				}
			}
		}
	}
}

function opticalDepthFromColumns(profile: AtmosphereProfile, columns: AtmosphereDensities): Rgb {
	return [
		profile.rayleighScatteringPerMeter[0] * columns.rayleigh +
			profile.mieExtinctionPerMeter[0] * columns.mie +
			profile.ozoneAbsorptionPerMeter[0] * columns.ozone,
		profile.rayleighScatteringPerMeter[1] * columns.rayleigh +
			profile.mieExtinctionPerMeter[1] * columns.mie +
			profile.ozoneAbsorptionPerMeter[1] * columns.ozone,
		profile.rayleighScatteringPerMeter[2] * columns.rayleigh +
			profile.mieExtinctionPerMeter[2] * columns.mie +
			profile.ozoneAbsorptionPerMeter[2] * columns.ozone,
	];
}

function positiveSubdivide(options: TransmittanceOptions | undefined): number {
	const subdivide = options?.subdivide ?? 1;
	if (!Number.isInteger(subdivide) || subdivide < 1 || subdivide > 16) {
		throw new RangeError('subdivide must be an integer within [1, 16]');
	}
	return subdivide;
}

/**
 * Integrate the atmosphere along a ray from `heightMeters` with radial cosine
 * `mu` to the first ground or top intersection. `opticalDepth` is the
 * exponent for transmittance; it is finite even for a ground hit.
 */
export function atmospherePath(
	profile: AtmosphereProfile,
	heightMeters: number,
	mu: number,
	options?: TransmittanceOptions,
): AtmospherePath {
	const subdivide = positiveSubdivide(options);
	const geometry = atmospherePathGeometry(profile, heightMeters, mu);
	const columns: AtmosphereDensities = { rayleigh: 0, mie: 0, ozone: 0 };
	for (const branch of geometry.branches) {
		integrateBranch(
			profile,
			geometry.impactParameterMeters,
			branch.lo,
			branch.hi,
			subdivide,
			columns,
		);
	}
	return {
		groundHit: geometry.groundHit,
		endDistanceMeters: geometry.endDistanceMeters,
		opticalDepth: opticalDepthFromColumns(profile, columns),
		rayleighColumnMeters: columns.rayleigh,
		mieColumnMeters: columns.mie,
		ozoneColumnMeters: columns.ozone,
	};
}

/** Transmittance from the observer to the top; zero when the planet blocks the ray. */
export function transmittanceToTop(
	profile: AtmosphereProfile,
	heightMeters: number,
	mu: number,
	options?: TransmittanceOptions,
): Rgb {
	const path = atmospherePath(profile, heightMeters, mu, options);
	if (path.groundHit) return [0, 0, 0];
	return expRgb(path.opticalDepth);
}

/** Transmittance from the observer to the ground; zero when the ray escapes. */
export function transmittanceToGround(
	profile: AtmosphereProfile,
	heightMeters: number,
	mu: number,
	options?: TransmittanceOptions,
): Rgb {
	const path = atmospherePath(profile, heightMeters, mu, options);
	if (!path.groundHit) return [0, 0, 0];
	return expRgb(path.opticalDepth);
}

export type TransmittanceTableOptions = {
	readonly width?: number;
	readonly height?: number;
	readonly subdivide?: number;
};

/**
 * Direction mapping for the transmittance table. Three quarters of the rows
 * cover |mu| ≤ 0.2 (about 11.5° of the horizon), where the terminator and the
 * ground-shadow cutoff live; the remaining rows cover the rest of the sphere.
 * A square-root height mapping concentrates rows near the ground.
 */
const TABLE_INNER_MU = 0.2;

/**
 * Choose the inner band's share of the signed-cosine axis so a texel row
 * lands exactly on the |mu| = 0.2 boundary. Without that row, bilinear
 * interpolation jumps across a wide outer interval at the terminator.
 */
function tableInnerFraction(height: number): number {
	if (height < 8) return 0.75;
	const boundaryRow = Math.round((height - 1) * 0.875);
	return 2 * (boundaryRow / (height - 1)) - 1;
}

function tableMuFromV(v: number, innerFraction: number): number {
	const signed = 2 * v - 1;
	const magnitude = Math.abs(signed);
	if (magnitude <= innerFraction) {
		return Math.sign(signed) * (magnitude / innerFraction) * TABLE_INNER_MU;
	}
	const outer = (magnitude - innerFraction) / (1 - innerFraction);
	return Math.sign(signed) * (TABLE_INNER_MU + outer * (1 - TABLE_INNER_MU));
}

function tableVFromMu(mu: number, innerFraction: number): number {
	const clamped = clamp(mu, -1, 1);
	const magnitude = Math.abs(clamped);
	const sign = Math.sign(clamped);
	if (magnitude <= TABLE_INNER_MU) {
		return 0.5 + 0.5 * sign * innerFraction * (magnitude / TABLE_INNER_MU);
	}
	const outer = (magnitude - TABLE_INNER_MU) / (1 - TABLE_INNER_MU);
	return 0.5 + 0.5 * sign * (innerFraction + (1 - innerFraction) * outer);
}

/**
 * A 2D transmittance table. Height uses a square-root parameterisation and
 * the signed radial cosine reserves most rows for |mu| ≤ 0.2, so texels
 * concentrate near the ground and the terminator. Bilinear sampling is the
 * agreed encoding; direct `transmittanceToTop` remains the reference.
 */
export type TransmittanceTable = {
	readonly width: number;
	readonly height: number;
	readonly maxHeightMeters: number;
	readonly profileKey: string;
	readonly innerMuFraction: number;
	readonly data: Float32Array;
	sample(heightMeters: number, mu: number): Rgb;
};

/**
 * Build a table. Fewer than eight direction rows cannot land a row on the
 * |mu| = 0.2 boundary; 64 is the LF4 starting size. Small tables remain useful
 * only for cheap previews and tests.
 */
export function buildTransmittanceTable(
	profile: AtmosphereProfile,
	options: TransmittanceTableOptions = {},
): TransmittanceTable {
	const width = options.width ?? 256;
	const height = options.height ?? 64;
	if (!Number.isInteger(width) || width < 2 || width > 2_048) {
		throw new RangeError('width must be an integer within [2, 2048]');
	}
	if (!Number.isInteger(height) || height < 2 || height > 1_024) {
		throw new RangeError('height must be an integer within [2, 1024]');
	}
	if (!(profile.topRadiusMeters > profile.groundRadiusMeters)) {
		throw new RangeError('atmosphere top radius must exceed its ground radius');
	}
	const subdivide = positiveSubdivide({ subdivide: options.subdivide });
	const maxHeight = profile.topRadiusMeters - profile.groundRadiusMeters;
	const data = new Float32Array(width * height * 3);
	const innerMuFraction = tableInnerFraction(height);

	for (let y = 0; y < height; y += 1) {
		const v = y / (height - 1);
		const mu = tableMuFromV(v, innerMuFraction);
		for (let x = 0; x < width; x += 1) {
			const u = x / (width - 1);
			const h = maxHeight * u * u;
			const t = transmittanceToTop(profile, h, mu, { subdivide });
			const index = (y * width + x) * 3;
			data[index] = t[0];
			data[index + 1] = t[1];
			data[index + 2] = t[2];
		}
	}

	const table: TransmittanceTable = {
		width,
		height,
		maxHeightMeters: maxHeight,
		profileKey: atmosphereProfileKey(profile),
		innerMuFraction,
		data,
		sample(heightMeters: number, mu: number): Rgb {
			return sampleTransmittance(table, heightMeters, mu);
		},
	};
	return table;
}

function tableIndex(table: TransmittanceTable, x: number, y: number): number {
	const cx = clamp(x, 0, table.width - 1);
	const cy = clamp(y, 0, table.height - 1);
	return (cy * table.width + cx) * 3;
}

/** Bilinear lookup in a built transmittance table. */
export function sampleTransmittance(
	table: TransmittanceTable,
	heightMeters: number,
	mu: number,
): Rgb {
	if (!Number.isFinite(heightMeters) || !Number.isFinite(mu)) {
		throw new RangeError('height and mu must be finite');
	}
	const u = Math.sqrt(clamp(heightMeters / table.maxHeightMeters, 0, 1));
	const v = tableVFromMu(mu, table.innerMuFraction);

	const x = u * (table.width - 1);
	const y = v * (table.height - 1);
	const x0 = Math.floor(x);
	const y0 = Math.floor(y);
	const fx = x - x0;
	const fy = y - y0;
	const i00 = tableIndex(table, x0, y0);
	const i10 = tableIndex(table, x0 + 1, y0);
	const i01 = tableIndex(table, x0, y0 + 1);
	const i11 = tableIndex(table, x0 + 1, y0 + 1);
	const result: [number, number, number] = [0, 0, 0];
	for (let channel = 0; channel < 3; channel += 1) {
		const a = table.data[i00 + channel]! * (1 - fx) + table.data[i10 + channel]! * fx;
		const b = table.data[i01 + channel]! * (1 - fx) + table.data[i11 + channel]! * fx;
		result[channel] = a * (1 - fy) + b * fy;
	}
	return result;
}
