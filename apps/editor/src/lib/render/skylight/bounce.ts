/**
 * LF6 one-bounce integration. Pure and worker-safe.
 *
 * Every consumer replaces LF5's sum with
 *   E(n) = Σ_j [escape_j ? L_sky,j : L_hit,j] max(n·ω_j, 0) ΔΩ_j
 * over the same 1536 directions and the same LF5 escape decisions. `L_hit` is
 * the radiance an LF6 capture variant leaves at the first covered hit: the
 * Lambert reflection of LF5 direct sky plus the punctual sources. It never
 * includes a previous LF6 publication, so the estimate holds exactly one
 * diffuse reflection.
 *
 * A sparse site reads `L_hit` from its own capture. A chart sample traces its
 * blocked directions to their nearest hit and gathers that point's radiance
 * from a nearby site that resolves the same face at the same depth. Directions
 * with no such witness take the sample's mean resolved bounce radiance; they
 * never borrow across a face.
 */
import { DataUtils } from 'three';
import type { Vec3 } from '../atmosphere/types';
import {
	cosineWeights,
	cubeTexel,
	prepareSkyQuadrature,
	radianceExponent,
	tileOffset,
	type Site,
	type SkyInput,
} from './atlas';
import {
	ATLAS_COLUMNS,
	directions,
	dot,
	DIRECTION_COUNT,
	FACE_SIZE,
	IRRADIANCE_SIZE,
	type SiteGrid,
} from './sampling';
import type { SurfaceLight, SurfaceVisibility } from './surface-field';
import { chartNormals, chartPosition, SURFACE_NORMALS } from './surface-layout';

const toHalf = DataUtils.toHalfFloat;
const WORDS = DIRECTION_COUNT / 32;

export type BounceRequest = {
	readonly grid: SiteGrid;
	readonly sites: readonly Site[];
	/** Linear RGB radiance per direction for each active site; `null` otherwise. */
	readonly radiance: readonly (Float32Array | null)[];
	readonly sky: SkyInput;
	readonly surface?: SurfaceVisibility;
};

export type BounceStats = {
	/** Hit directions over all active sites. */
	readonly siteHits: number;
	/** Blocked chart directions, and how many found a same-face site witness. */
	readonly chartHits: number;
	readonly resolved: number;
	readonly filled: number;
	readonly unresolvedSamples: number;
	readonly peak: number;
};

export type BounceResult = {
	readonly irradiance: Uint16Array;
	readonly exponent: number;
	readonly surface?: SurfaceLight;
	readonly stats: BounceStats;
};

/** Absolute depth tolerance of a site witness, in metres plus a range share. */
const WITNESS_ABSOLUTE = 0.02;
const WITNESS_RELATIVE = 0.03;
/** Minimum sine between the witness ray and the hit plane. */
const WITNESS_GRAZING = 0.02;

/** One accepted witness; reused across hits so the gather allocates nothing. */
const witnessTaps = new Int32Array(4);
const witnessWeights = new Float64Array(4);

/** Whether `site` saw the same face at `point`; fills the witness taps. */
function witness(
	grid: SiteGrid,
	sites: readonly Site[],
	radiance: readonly (Float32Array | null)[],
	site: number,
	point: Vec3,
	code: number,
	facing: Vec3,
): boolean {
	const candidate = sites[site];
	if (!candidate?.active || !radiance[site]) return false;
	const vx = point[0] - candidate.origin[0];
	const vy = point[1] - candidate.origin[1];
	const vz = point[2] - candidate.origin[2];
	const range = Math.sqrt(vx * vx + vy * vy + vz * vz);
	if (range < 1e-4 || range >= grid.far) return false;
	// The site must view the hit plane from the receiver's side: a thin wall's
	// opposite face lies within depth tolerance but carries other light.
	if (-(vx * facing[0] + vy * facing[1] + vz * facing[2]) <= WITNESS_GRAZING * range) return false;
	const [face, column, row] = cubeTexel([vx / range, vy / range, vz / range]);
	const cx = Math.min(FACE_SIZE - 1, Math.max(0, column));
	const cy = Math.min(FACE_SIZE - 1, Math.max(0, row));
	const ix = Math.floor(cx);
	const iy = Math.floor(cy);
	const x2 = Math.min(ix + 1, FACE_SIZE - 1);
	const y2 = Math.min(iy + 1, FACE_SIZE - 1);
	const tx = cx - ix;
	const ty = cy - iy;
	const base = face * FACE_SIZE ** 2;
	witnessTaps[0] = base + iy * FACE_SIZE + ix;
	witnessTaps[1] = base + iy * FACE_SIZE + x2;
	witnessTaps[2] = base + y2 * FACE_SIZE + ix;
	witnessTaps[3] = base + y2 * FACE_SIZE + x2;
	witnessWeights[0] = (1 - tx) * (1 - ty);
	witnessWeights[1] = tx * (1 - ty);
	witnessWeights[2] = (1 - tx) * ty;
	witnessWeights[3] = tx * ty;
	let depth = 0;
	for (let k = 0; k < 4; k++) {
		const weight = witnessWeights[k]!;
		if (weight <= 1e-4) continue;
		const tap = witnessTaps[k]!;
		// Every contributing texel must show the same face of a surface.
		if (candidate.hit[tap] !== code) return false;
		depth += weight * candidate.depth[tap]! * grid.far;
	}
	return Math.abs(depth - range) <= WITNESS_ABSOLUTE + WITNESS_RELATIVE * range;
}

const neighbourOrder = new Int32Array(64);
const cornerDistance = new Float64Array(8);

/** Lattice neighbours of a point into `neighbourOrder`, nearest cell corners
 * first; returns how many. */
function neighbours(grid: SiteGrid, point: Vec3): number {
	const [nx, ny, nz] = grid.dimensions;
	const lx = (point[0] - grid.origin[0]) / grid.spacing;
	const ly = (point[1] - grid.origin[1]) / grid.spacing;
	const lz = (point[2] - grid.origin[2]) / grid.spacing;
	const bx = Math.floor(lx);
	const by = Math.floor(ly);
	const bz = Math.floor(lz);
	let corners = 0;
	for (let dz = 0; dz <= 1; dz++) {
		for (let dy = 0; dy <= 1; dy++) {
			for (let dx = 0; dx <= 1; dx++) {
				const x = bx + dx;
				const y = by + dy;
				const z = bz + dz;
				if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
				const distance = (x - lx) ** 2 + (y - ly) ** 2 + (z - lz) ** 2;
				// Insertion keeps the corners in ascending distance (stable on ties).
				let at = corners++;
				while (at > 0 && cornerDistance[at - 1]! > distance) {
					cornerDistance[at] = cornerDistance[at - 1]!;
					neighbourOrder[at] = neighbourOrder[at - 1]!;
					at--;
				}
				cornerDistance[at] = distance;
				neighbourOrder[at] = x + nx * (y + ny * z);
			}
		}
	}
	let count = corners;
	for (let dz = -1; dz <= 2; dz++) {
		for (let dy = -1; dy <= 2; dy++) {
			for (let dx = -1; dx <= 2; dx++) {
				if (dx >= 0 && dx <= 1 && dy >= 0 && dy <= 1 && dz >= 0 && dz <= 1) continue;
				const x = bx + dx;
				const y = by + dy;
				const z = bz + dz;
				if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
				neighbourOrder[count++] = x + nx * (y + ny * z);
			}
		}
	}
	return count;
}

function integrateSites(
	{ grid, sites, radiance }: BounceRequest,
	sky: readonly (readonly number[])[],
	scale: number,
) {
	const is = IRRADIANCE_SIZE + 2;
	const rows = Math.ceil(grid.count / ATLAS_COLUMNS);
	const irradiance = new Uint16Array(4 * ATLAS_COLUMNS * rows * is ** 2);
	const red = new Float32Array(DIRECTION_COUNT);
	const green = new Float32Array(DIRECTION_COUNT);
	const blue = new Float32Array(DIRECTION_COUNT);
	let hits = 0;
	for (const [index, site] of sites.entries()) {
		const captured = radiance[index];
		if (!site.active || !captured) continue;
		for (let j = 0; j < DIRECTION_COUNT; j++) {
			const hit = site.hit[j] !== 0;
			if (hit) hits++;
			red[j] = hit ? captured[3 * j]! : sky[j]![0]!;
			green[j] = hit ? captured[3 * j + 1]! : sky[j]![1]!;
			blue[j] = hit ? captured[3 * j + 2]! : sky[j]![2]!;
		}
		for (const [texel, weights] of cosineWeights.entries()) {
			let r = 0;
			let g = 0;
			let b = 0;
			for (let j = 0; j < DIRECTION_COUNT; j++) {
				const weight = weights[j]!;
				if (weight === 0) continue;
				r += red[j]! * weight;
				g += green[j]! * weight;
				b += blue[j]! * weight;
			}
			const offset = 4 * tileOffset(index, texel, is);
			irradiance[offset] = toHalf(r * scale);
			irradiance[offset + 1] = toHalf(g * scale);
			irradiance[offset + 2] = toHalf(b * scale);
			irradiance[offset + 3] = toHalf(1);
		}
	}
	return { irradiance, hits };
}

function integrateCharts(
	request: BounceRequest,
	surface: SurfaceVisibility,
	sky: readonly (readonly number[])[],
	scale: number,
) {
	const { grid, sites, radiance } = request;
	const values = new Uint16Array(4 * SURFACE_NORMALS * surface.samples);
	const incoming = new Float32Array(3 * DIRECTION_COUNT);
	const resolvedMask = new Uint8Array(DIRECTION_COUNT);
	const facing: [number, number, number] = [0, 0, 0];
	const point: [number, number, number] = [0, 0, 0];
	let hits = 0;
	let resolved = 0;
	let filled = 0;
	let unresolvedSamples = 0;
	for (const chart of surface.charts) {
		if (chart.cuts === null) continue;
		const hemisphere = directions.flatMap(({ direction }, index) =>
			dot(chart.normal, direction) > 0 ? [index] : [],
		);
		const normals = chartNormals(chart);
		// Cosine quadrature weights for the chart's normals, shared by every sample.
		const weights = new Float64Array(normals.length * hemisphere.length);
		for (const [normalIndex, normal] of normals.entries()) {
			for (const [k, j] of hemisphere.entries()) {
				const { direction, omega } = directions[j]!;
				weights[normalIndex * hemisphere.length + k] = Math.max(0, dot(normal, direction)) * omega;
			}
		}
		const write = (sample: number) => {
			for (let normalIndex = 0; normalIndex < normals.length; normalIndex++) {
				let r = 0;
				let g = 0;
				let b = 0;
				const row = normalIndex * hemisphere.length;
				for (let k = 0; k < hemisphere.length; k++) {
					const j = hemisphere[k]!;
					const weight = weights[row + k]!;
					r += incoming[3 * j]! * weight;
					g += incoming[3 * j + 1]! * weight;
					b += incoming[3 * j + 2]! * weight;
				}
				const offset = 4 * (SURFACE_NORMALS * sample + normalIndex);
				values[offset] = toHalf(r * scale);
				values[offset + 1] = toHalf(g * scale);
				values[offset + 2] = toHalf(b * scale);
			}
		};
		/** Blocked directions take `fill`; escapes take sky. */
		const fillBlocked = (sample: number, fill: readonly number[], skip: Uint8Array | null) => {
			for (const j of hemisphere) {
				const escaped = (surface.escaped[sample * WORDS + (j >>> 5)]! >>> (j & 31)) & 1;
				if (escaped) {
					incoming[3 * j] = sky[j]![0]!;
					incoming[3 * j + 1] = sky[j]![1]!;
					incoming[3 * j + 2] = sky[j]![2]!;
				} else if (!skip?.[j]) {
					incoming[3 * j] = fill[0]!;
					incoming[3 * j + 1] = fill[1]!;
					incoming[3 * j + 2] = fill[2]!;
				}
			}
		};
		// The chart's witnessed radiance stands in for samples with no witness.
		const chartSum = [0, 0, 0, 0];
		const unwitnessed: number[] = [];
		for (let y = 0; y < chart.height; y++) {
			for (let x = 0; x < chart.width; x++) {
				const origin = chartPosition(chart, x, y);
				const sample = chart.offset + y * chart.width + x;
				let cursor = surface.hitOffsets[sample]!;
				let sum0 = 0;
				let sum1 = 0;
				let sum2 = 0;
				let found = 0;
				let missing = 0;
				for (const j of hemisphere) {
					const escaped = (surface.escaped[sample * WORDS + (j >>> 5)]! >>> (j & 31)) & 1;
					if (escaped) {
						incoming[3 * j] = sky[j]![0]!;
						incoming[3 * j + 1] = sky[j]![1]!;
						incoming[3 * j + 2] = sky[j]![2]!;
						continue;
					}
					hits++;
					const signed = surface.hits[cursor++]!;
					const distance = Math.abs(signed);
					const ray = directions[j]!.direction;
					point[0] = origin[0] + distance * ray[0];
					point[1] = origin[1] + distance * ray[1];
					point[2] = origin[2] + distance * ray[2];
					const f = 3 * (cursor - 1);
					facing[0] = surface.facings[f]! / 127;
					facing[1] = surface.facings[f + 1]! / 127;
					facing[2] = surface.facings[f + 2]! / 127;
					const code = signed > 0 ? 1 : 2;
					const count = neighbours(grid, point);
					let match = -1;
					for (let n = 0; n < count && match < 0; n++) {
						const site = neighbourOrder[n]!;
						if (witness(grid, sites, radiance, site, point, code, facing)) match = site;
					}
					resolvedMask[j] = match >= 0 ? 1 : 0;
					if (match < 0) {
						missing++;
						continue;
					}
					const captured = radiance[match]!;
					let r = 0;
					let g = 0;
					let b = 0;
					for (let k = 0; k < 4; k++) {
						const w = witnessWeights[k]!;
						const tap = witnessTaps[k]!;
						r += w * captured[3 * tap]!;
						g += w * captured[3 * tap + 1]!;
						b += w * captured[3 * tap + 2]!;
					}
					incoming[3 * j] = r;
					incoming[3 * j + 1] = g;
					incoming[3 * j + 2] = b;
					sum0 += r;
					sum1 += g;
					sum2 += b;
					found++;
				}
				resolved += found;
				filled += missing;
				chartSum[0]! += sum0;
				chartSum[1]! += sum1;
				chartSum[2]! += sum2;
				chartSum[3]! += found;
				if (missing > 0 && found === 0) {
					unresolvedSamples++;
					unwitnessed.push(sample);
					continue;
				}
				// Unresolved hits take this sample's own mean.
				if (missing > 0)
					fillBlocked(sample, [sum0 / found, sum1 / found, sum2 / found], resolvedMask);
				write(sample);
			}
		}
		const count = Math.max(chartSum[3]!, 1);
		const chartMean = [chartSum[0]! / count, chartSum[1]! / count, chartSum[2]! / count];
		for (const sample of unwitnessed) {
			fillBlocked(sample, chartMean, null);
			write(sample);
		}
	}
	return { values, hits, resolved, filled, unresolvedSamples };
}

export function integrateBounce(request: BounceRequest): BounceResult {
	const { samples: sky } = prepareSkyQuadrature(request.sky);
	let peak = 0;
	for (const rgb of sky) peak = Math.max(peak, ...rgb);
	for (const captured of request.radiance) {
		if (!captured) continue;
		for (const value of captured) if (value > peak) peak = value;
	}
	const exponent = radianceExponent(peak);
	const scale = 2 ** exponent;
	const sparse = integrateSites(request, sky, scale);
	const charts = request.surface && integrateCharts(request, request.surface, sky, scale);
	return {
		irradiance: sparse.irradiance,
		exponent,
		surface: charts && { values: charts.values, decode: 2 ** -exponent },
		stats: {
			siteHits: sparse.hits,
			chartHits: charts?.hits ?? 0,
			resolved: charts?.resolved ?? 0,
			filled: charts?.filled ?? 0,
			unresolvedSamples: charts?.unresolvedSamples ?? 0,
			peak,
		},
	};
}
