/**
 * Aerial perspective: `L_view = T(0,d)·L_surface + S(0,d)` per band, in the
 * same absolute units as the sky field.
 *
 * Two forms share one transport:
 *
 * - `aerialSegment` is the exact segment contract. It integrates any straight
 *   segment (primary or secondary ray, any origin) and is the reference the
 *   table is qualified against. It obeys `T(0,0)=1, S(0,0)=0`, the vacuum
 *   identity and the composition `T02 = T01·T12`, `S02 = S01 + T01·S12`.
 * - `AerialTable` is the bounded interactive realization. It is camera
 *   independent: rays leave a few fixed heights above the site ground in every
 *   World direction (azimuth × horizon-aware elevation) and record cumulative
 *   results at log-spaced distances. A camera or capture origin interpolates
 *   between heights; a camera move never rebuilds it.
 *
 * In-scattering is stored phase-free, per body and per scattering species,
 * plus the isotropic multiple-scattering term. Along a straight segment the
 * scattering angle to a body is constant, so applying `p_R(ν)` and `p_HG(ν)`
 * per pixel is exact. The transmittance is realized in RGB under the
 * normalized solar spectrum (one declared conversion); in-scattering is
 * converted from spectral to RGB linearly before the phase is applied.
 */

import { solarSpectrum, toRgb } from './basis';
import { pathBreakpoints, sampleColumnTable, transmittanceOf } from './columns';
import { fieldElevationRow, fieldRowElevation } from './field';
import { densitiesAt } from './medium';
import { type RecipeTables, transportContext } from './multiple';
import {
	adaptiveSteps,
	henyeyGreensteinPhase,
	integrateRay,
	rayleighPhase,
	RayWorkspace,
	sampleRadialTable,
	type SpectralBody,
	type Vec3,
} from './transport';
import type { Rgb } from '../types';

export const AERIAL_LEVELS_METERS = [0, 15, 50, 120, 250, 500, 1000, 2000] as const;
export const AERIAL_DEFAULTS = {
	azimuthCount: 16,
	elevationCount: 32,
	distanceCount: 32,
	maxDistanceMeters: 200_000,
	distanceScaleMeters: 20,
} as const;

/** Channels per cell: T, A_R(sun), A_M(sun), A_R(moon), A_M(moon), MS — RGB each. */
export const AERIAL_TILES = 6;
const CELL = AERIAL_TILES * 3;

export type AerialTable = {
	readonly key: string;
	readonly levels: readonly number[];
	readonly azimuthCount: number;
	readonly elevationCount: number;
	readonly distanceCount: number;
	readonly maxDistanceMeters: number;
	readonly distanceScaleMeters: number;
	/** Body directions (World) the phase-free tiles were integrated for. */
	readonly sunDirection: Vec3;
	readonly moonDirection: Vec3;
	readonly aerosolAsymmetry: number;
	readonly tint: readonly [number, number, number];
	/** [level][elevation][azimuth][distance][tile][rgb]. */
	readonly data: Float32Array;
};

export function aerialDistanceCoordinate(
	table: Pick<AerialTable, 'maxDistanceMeters' | 'distanceScaleMeters'>,
	d: number,
): number {
	const s = table.distanceScaleMeters;
	return Math.min(1, Math.log1p(Math.max(0, d) / s) / Math.log1p(table.maxDistanceMeters / s));
}

export function aerialSliceDistance(
	table: Pick<AerialTable, 'maxDistanceMeters' | 'distanceScaleMeters' | 'distanceCount'>,
	k: number,
): number {
	const s = table.distanceScaleMeters;
	const u = k / (table.distanceCount - 1);
	return s * Math.expm1(u * Math.log1p(table.maxDistanceMeters / s));
}

export type AerialOptions = { readonly [K in keyof typeof AERIAL_DEFAULTS]?: number } & {
	readonly levels?: readonly number[];
	readonly tint?: readonly [number, number, number];
};

/** Solar-reference RGB realization of a spectral transmittance. */
export function transmittanceRgb(
	tables: RecipeTables,
	transmittance: ArrayLike<number>,
	reference: Float64Array,
): Rgb {
	const basis = tables.medium.basis;
	const weighted = new Float64Array(reference.length);
	for (let i = 0; i < reference.length; i += 1) weighted[i] = reference[i]! * transmittance[i]!;
	const a = toRgb(basis, weighted);
	const b = toRgb(basis, reference);
	return [0, 1, 2].map((c) =>
		Math.min(1, Math.max(0, b[c]! > 0 ? a[c]! / b[c]! : 1)),
	) as unknown as Rgb;
}

/**
 * Build the camera-independent table for one instant's two bodies. `sun` and
 * `moon` carry their top-of-atmosphere spectral irradiance (zero allowed).
 */
export function buildAerialTable(
	tables: RecipeTables,
	sun: SpectralBody,
	moon: SpectralBody,
	options: AerialOptions = {},
): AerialTable {
	const o = { ...AERIAL_DEFAULTS, ...options };
	const levels = options.levels ?? AERIAL_LEVELS_METERS;
	const medium = tables.medium;
	const basis = medium.basis;
	const n = basis.wavelengths.length;
	const shape = {
		maxDistanceMeters: o.maxDistanceMeters,
		distanceScaleMeters: o.distanceScaleMeters,
		distanceCount: o.distanceCount,
	};
	const distances = Array.from({ length: o.distanceCount }, (_, k) =>
		aerialSliceDistance(shape, k),
	);
	const data = new Float32Array(
		levels.length * o.elevationCount * o.azimuthCount * o.distanceCount * CELL,
	);
	const reference = solarSpectrum(basis, 1);
	const bodies = [sun, moon];
	const tint = options.tint ?? [1, 1, 1];
	// Spectral accumulators: T, then A_R/A_M per body, then MS.
	const T = new Float64Array(n);
	const tiles = [0, 1, 2, 3, 4].map(() => new Float64Array(n));
	const bodyT = new Float64Array(n);
	const psi = new Float64Array(n);
	const columns = { rayleigh: 0, aerosol: 0, ozone: 0 };
	const d = { rayleigh: 0, aerosol: 0, ozone: 0 };
	const sourceR = [new Float64Array(n), new Float64Array(n)];
	const sourceM = [new Float64Array(n), new Float64Array(n)];
	const sourceMS = new Float64Array(n);
	const weighted = new Float64Array(n);
	const referenceRgb = toRgb(basis, reference);
	for (let level = 0; level < levels.length; level += 1) {
		const r0 = medium.groundRadius + levels[level]!;
		for (let ey = 0; ey < o.elevationCount; ey += 1) {
			const elevation = fieldRowElevation((ey + 0.5) / o.elevationCount);
			for (let ax = 0; ax < o.azimuthCount; ax += 1) {
				const azimuth = ((ax + 0.5) / o.azimuthCount) * Math.PI * 2;
				const c = Math.cos(elevation);
				// World frame: +X east, −Z north at bearing 0; azimuth here is World-relative.
				const direction: Vec3 = [
					c * Math.sin(azimuth),
					Math.sin(elevation),
					-c * Math.cos(azimuth),
				];
				const mu = direction[1];
				const rmu = r0 * mu;
				// The segment ends at the rendered surface, never at the ground sphere.
				const discTop = rmu * rmu - (r0 * r0 - medium.topRadius * medium.topRadius);
				const toTop = Math.max(0, -rmu + Math.sqrt(Math.max(0, discTop)));
				const end = Math.min(toTop, o.maxDistanceMeters);
				const points = new Set(pathBreakpoints(medium, r0, mu, end));
				for (const value of distances) if (value > 0 && value < end) points.add(value);
				const sorted = [...points].sort((a, b) => a - b);
				T.fill(1);
				for (const tile of tiles) tile.fill(0);
				let record = 0;
				const writeRecord = (k: number) => {
					const base =
						(((level * o.elevationCount + ey) * o.azimuthCount + ax) * o.distanceCount + k) * CELL;
					for (let i = 0; i < n; i += 1) weighted[i] = reference[i]! * T[i]!;
					const tRgb = toRgb(basis, weighted);
					for (let ch = 0; ch < 3; ch += 1) {
						data[base + ch] = Math.min(
							1,
							Math.max(0, referenceRgb[ch]! > 0 ? tRgb[ch]! / referenceRgb[ch]! : 1),
						);
					}
					for (let t = 0; t < 5; t += 1) {
						const rgb = toRgb(basis, tiles[t]!);
						for (let ch = 0; ch < 3; ch += 1) data[base + 3 + t * 3 + ch] = rgb[ch]! * tint[ch]!;
					}
				};
				while (record < o.distanceCount && distances[record]! <= 0) writeRecord(record++);
				let extinguished = false;
				for (let s = 0; s + 1 < sorted.length && !extinguished; s += 1) {
					const span = sorted[s + 1]! - sorted[s]!;
					const ra = Math.hypot(
						direction[0] * sorted[s]!,
						r0 + direction[1] * sorted[s]!,
						direction[2] * sorted[s]!,
					);
					const rb = Math.hypot(
						direction[0] * sorted[s + 1]!,
						r0 + direction[1] * sorted[s + 1]!,
						direction[2] * sorted[s + 1]!,
					);
					const count = adaptiveSteps(medium, ra, rb, span, 1);
					const width = span / count;
					for (let step = 0; step < count; step += 1) {
						const t = sorted[s]! + (step + 0.5) * width;
						const px = direction[0] * t;
						const py = r0 + direction[1] * t;
						const pz = direction[2] * t;
						const r = Math.sqrt(px * px + py * py + pz * pz);
						densitiesAt(medium, r, d);
						sourceMS.fill(0);
						for (let b = 0; b < 2; b += 1) {
							const body = bodies[b]!;
							const muB =
								(px * body.direction[0] + py * body.direction[1] + pz * body.direction[2]) / r;
							const lit = sampleColumnTable(tables.columns, r, muB, columns);
							if (lit) transmittanceOf(medium, columns, bodyT);
							sampleRadialTable(tables.multiple, r, muB, 1, psi, false);
							for (let i = 0; i < n; i += 1) {
								const e = body.irradiance[i]!;
								sourceR[b]![i] = lit ? medium.rayleigh[i]! * d.rayleigh * bodyT[i]! * e : 0;
								sourceM[b]![i] = lit ? medium.aerosolScattering[i]! * d.aerosol * bodyT[i]! * e : 0;
								sourceMS[i] =
									sourceMS[i]! +
									(medium.rayleigh[i]! * d.rayleigh + medium.aerosolScattering[i]! * d.aerosol) *
										psi[i]! *
										e;
							}
						}
						for (let i = 0; i < n; i += 1) {
							const sigma =
								medium.rayleigh[i]! * d.rayleigh +
								(medium.aerosolScattering[i]! + medium.aerosolAbsorption[i]!) * d.aerosol +
								medium.ozone[i]! * d.ozone;
							const optical = sigma * width;
							const stepT = Math.exp(-optical);
							const w = T[i]! * (optical > 1e-7 ? (1 - stepT) / sigma : width);
							tiles[0]![i] = tiles[0]![i]! + sourceR[0]![i]! * w;
							tiles[1]![i] = tiles[1]![i]! + sourceM[0]![i]! * w;
							tiles[2]![i] = tiles[2]![i]! + sourceR[1]![i]! * w;
							tiles[3]![i] = tiles[3]![i]! + sourceM[1]![i]! * w;
							tiles[4]![i] = tiles[4]![i]! + sourceMS[i]! * w;
							T[i] = T[i]! * stepT;
						}
					}
					let peakT = 0;
					for (let i = 0; i < n; i += 1) peakT = Math.max(peakT, T[i]!);
					if (peakT < 1e-9) {
						T.fill(0);
						extinguished = true;
					}
					const reached = sorted[s + 1]!;
					while (record < o.distanceCount && distances[record]! <= reached + 1e-6)
						writeRecord(record++);
				}
				// Beyond the top or the table range the segment does not grow.
				while (record < o.distanceCount) writeRecord(record++);
			}
		}
	}
	return {
		key: [
			'e1-aerial/1',
			tables.multiple.key,
			levels.join(','),
			`${o.azimuthCount}x${o.elevationCount}x${o.distanceCount}`,
			o.maxDistanceMeters,
			o.distanceScaleMeters,
			sun.direction.map((v) => v.toPrecision(9)).join(','),
			moon.direction.map((v) => v.toPrecision(9)).join(','),
			Array.from(toRgb(basis, sun.irradiance))
				.map((v) => v.toPrecision(9))
				.join(','),
			Array.from(toRgb(basis, moon.irradiance))
				.map((v) => v.toPrecision(9))
				.join(','),
			tint.join(','),
		].join('|'),
		levels: [...levels],
		azimuthCount: o.azimuthCount,
		elevationCount: o.elevationCount,
		distanceCount: o.distanceCount,
		maxDistanceMeters: o.maxDistanceMeters,
		distanceScaleMeters: o.distanceScaleMeters,
		sunDirection: sun.direction,
		moonDirection: moon.direction,
		aerosolAsymmetry: medium.aerosolAsymmetry,
		tint,
		data,
	};
}

export type AerialSample = {
	transmittance: [number, number, number];
	inScatter: [number, number, number];
};

/** Interpolated cell tiles (trilinear in elevation/azimuth/distance, linear in height). */
function sampleTiles(
	table: AerialTable,
	height: number,
	direction: Vec3,
	distance: number,
	out: Float64Array,
): void {
	out.fill(0);
	const levels = table.levels;
	let l0 = 0;
	while (l0 + 1 < levels.length - 1 && height > levels[l0 + 1]!) l0 += 1;
	const l1 = Math.min(levels.length - 1, l0 + 1);
	const lt =
		l1 === l0 ? 0 : Math.min(1, Math.max(0, (height - levels[l0]!) / (levels[l1]! - levels[l0]!)));
	const length = Math.hypot(direction[0], direction[1], direction[2]) || 1;
	const elevation = Math.asin(Math.min(1, Math.max(-1, direction[1] / length)));
	let azimuth = Math.atan2(direction[0], -direction[2]);
	if (azimuth < 0) azimuth += Math.PI * 2;
	const fe = Math.min(
		table.elevationCount - 1,
		Math.max(0, fieldElevationRow(elevation) * table.elevationCount - 0.5),
	);
	const fa = (azimuth / (Math.PI * 2)) * table.azimuthCount - 0.5;
	const fd = aerialDistanceCoordinate(table, distance) * (table.distanceCount - 1);
	const e0 = Math.min(table.elevationCount - 2, Math.floor(fe));
	const a0 = Math.floor(fa);
	const d0 = Math.min(table.distanceCount - 2, Math.floor(fd));
	const et = fe - e0;
	const at = fa - a0;
	const dt = fd - d0;
	for (const [level, wl] of [
		[l0, 1 - lt],
		[l1, lt],
	] as const) {
		if (wl === 0) continue;
		for (const [e, we] of [
			[e0, 1 - et],
			[e0 + 1, et],
		] as const) {
			if (we === 0) continue;
			for (const [aRaw, wa] of [
				[a0, 1 - at],
				[a0 + 1, at],
			] as const) {
				if (wa === 0) continue;
				const a = ((aRaw % table.azimuthCount) + table.azimuthCount) % table.azimuthCount;
				for (const [k, wd] of [
					[d0, 1 - dt],
					[d0 + 1, dt],
				] as const) {
					if (wd === 0) continue;
					const w = wl * we * wa * wd;
					const base =
						(((level * table.elevationCount + e) * table.azimuthCount + a) * table.distanceCount +
							k) *
						CELL;
					for (let c = 0; c < CELL; c += 1) out[c] = out[c]! + table.data[base + c]! * w;
				}
			}
		}
	}
}

/** CPU sample of the table, with the per-pixel phase functions applied. */
export function sampleAerialTable(
	table: AerialTable,
	height: number,
	direction: Vec3,
	distance: number,
): AerialSample {
	const tiles = new Float64Array(CELL);
	sampleTiles(table, height, direction, distance, tiles);
	const length = Math.hypot(direction[0], direction[1], direction[2]) || 1;
	const nuSun =
		(direction[0] * table.sunDirection[0] +
			direction[1] * table.sunDirection[1] +
			direction[2] * table.sunDirection[2]) /
		length;
	const nuMoon =
		(direction[0] * table.moonDirection[0] +
			direction[1] * table.moonDirection[1] +
			direction[2] * table.moonDirection[2]) /
		length;
	const pRs = rayleighPhase(nuSun);
	const pMs = henyeyGreensteinPhase(nuSun, table.aerosolAsymmetry);
	const pRm = rayleighPhase(nuMoon);
	const pMm = henyeyGreensteinPhase(nuMoon, table.aerosolAsymmetry);
	const transmittance: [number, number, number] = [tiles[0]!, tiles[1]!, tiles[2]!];
	const inScatter: [number, number, number] = [0, 0, 0];
	for (let c = 0; c < 3; c += 1) {
		inScatter[c] =
			pRs * tiles[3 + c]! +
			pMs * tiles[6 + c]! +
			pRm * tiles[9 + c]! +
			pMm * tiles[12 + c]! +
			tiles[15 + c]!;
	}
	return { transmittance, inScatter };
}

export type AerialSegment = {
	readonly transmittance: Float64Array;
	readonly inScatter: Float64Array;
	readonly transmittanceRgb: Rgb;
	readonly inScatterRgb: Rgb;
	readonly length: number;
};

/**
 * Exact segment from `origin` (planet-centred metres) along `direction` for
 * `length` metres (shortened at the ground or the top), with both orders of
 * scattering. The reusable segment contract for primary and secondary rays.
 */
export function aerialSegment(
	tables: RecipeTables,
	origin: Vec3,
	direction: Vec3,
	length: number,
	bodies: readonly SpectralBody[],
	options: { readonly segmentSteps?: number } = {},
): AerialSegment {
	const n = tables.medium.basis.wavelengths.length;
	const ray = integrateRay(
		transportContext(tables),
		origin,
		direction,
		length,
		bodies,
		new RayWorkspace(n),
		{
			includeGround: false,
			ignoreGround: true,
			segmentSteps: options.segmentSteps ?? 4,
		},
	);
	const reference = solarSpectrum(tables.medium.basis, 1);
	return {
		transmittance: ray.transmittance,
		inScatter: ray.radiance,
		transmittanceRgb: transmittanceRgb(tables, ray.transmittance, reference),
		inScatterRgb: toRgb(tables.medium.basis, ray.radiance),
		length: ray.length,
	};
}
