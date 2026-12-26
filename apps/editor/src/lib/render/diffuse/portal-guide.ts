import type { Vec3 } from '../atmosphere/types';
import type { SkySampler } from '../transport/sky-sampler';
import { basis, cosineDirection } from './random';
import { choose } from './portal-util';
import { cellIndex, portalCrossing, sampleCell } from './portal-geometry';
import {
	MIN_COSINE_SHARE,
	PORTAL_DIRECTIONS,
	PORTAL_FLOOR,
	guideKey,
	portalAcross,
	portalBinOf,
	portalSideNormal,
} from './portal-key';
import type { PortalEntry, PortalProposal, PortalStats, PortalTable } from './portal-types';

/** Zero-weight direction used when a selected component has no usable cell. */
function rejectedSample(
	normal: Vec3,
	sample: (index: number, dimension: number) => number,
	k: number,
): PortalProposal {
	return {
		direction: cosineDirection(normal, basis(normal), sample(k, 3), sample(k, 4)),
		pdf: 0,
		weight: 0,
		portal: -1,
	};
}

function facingSide(entry: PortalEntry, origin: Vec3): 0 | 1 {
	const facing =
		(origin[0] - entry.center[0]) * entry.normal[0] +
		(origin[1] - entry.center[1]) * entry.normal[1] +
		(origin[2] - entry.center[2]) * entry.normal[2];
	return facing >= 0 ? 0 : 1;
}

type ScoredEntry = {
	weights: Float64Array;
	/** Sums of the weights up to each cell; made when a cell is first drawn. */
	cdf: Float64Array | null;
	total: number;
};

/** What scoring an opening from one of its sides reads, whatever the origin. */
type ScoreTable = {
	/** World positions inside the cells, three values each. */
	readonly points: Float64Array;
	readonly areas: Float64Array;
	/** Share of the opening's area. */
	readonly shares: Float64Array;
	/** Measured light times area, by cell and direction bin; `null` where nothing was measured. */
	readonly light: Float64Array | null;
	/** Normal of the side, and the second axis of its direction bins. */
	readonly normal: Vec3;
	readonly across: Vec3;
	readonly weights: Float64Array;
};

function scoreTable(entry: PortalEntry, side: 0 | 1, measuredMode: boolean): ScoreTable {
	const n = entry.cells.length;
	const points = new Float64Array(n * 3);
	const areas = Float64Array.from(entry.cells, (cell) => cell.area);
	for (const [i, cell] of entry.cells.entries()) {
		// Use a point inside the clipped region, not the rectangle centre:
		// an arch cell's centre can lie outside its own support.
		const inside = sampleCell(cell, 0.5, 0.5, 0.5);
		points[i * 3] = entry.center[0] + entry.tangent[0] * inside.x;
		points[i * 3 + 1] = entry.center[1] + inside.y;
		points[i * 3 + 2] = entry.center[2] + entry.tangent[2] * inside.x;
	}
	const measured = entry.measured[side];
	const samples = entry.samples[side];
	let totalMeasured = 0;
	let totalSamples = 0;
	for (let i = 0; i < measured.length; i++) {
		totalMeasured += measured[i]!;
		totalSamples += samples[i]!;
	}
	let light: Float64Array | null = null;
	if (measuredMode && totalSamples >= 1) {
		const mean = totalMeasured / totalSamples;
		light = new Float64Array(n * PORTAL_DIRECTIONS);
		for (let at = 0; at < light.length; at++) {
			const lum = samples[at]! > 0 ? measured[at]! / samples[at]! : mean;
			light[at] = Math.max(0, lum) * areas[Math.floor(at / PORTAL_DIRECTIONS)]!;
		}
	}
	const normal = portalSideNormal(entry, side);
	return {
		points,
		areas,
		shares: areas.map((area) => area / entry.area),
		light,
		normal,
		across: portalAcross(entry.tangent, normal),
		weights: new Float64Array(n),
	};
}

function sumsOf(weights: Float64Array): Float64Array {
	const cdf = new Float64Array(weights.length + 1);
	for (let i = 0; i < weights.length; i++) cdf[i + 1] = cdf[i]! + weights[i]!;
	return cdf;
}

type ScoreCache = {
	origin: Vec3;
	normal: Vec3;
	entries: ScoredEntry[];
	total: number;
};

/**
 * The per-origin proposal. Created once per batch and shared by exchange and
 * gather rows; it never mutates the pinned table. The score cache holds the last
 * origin, which is exact for every ray of one gather row.
 */
export class PortalGuide {
	readonly table: PortalTable;
	/** Exact canonical proposal identity a retained ray was cast under. */
	readonly key: string;
	readonly stats: PortalStats;
	/** Independent stream domain for this sampling batch (`''` for area). */
	readonly streamDomain: string;
	readonly #portal: number;
	readonly #sky: number;
	readonly #cosine: number;
	readonly #sampler: SkySampler | null;
	#cache: ScoreCache | null = null;
	/** By opening and side. Their weights are written anew for each origin. */
	readonly #tables: (ScoreTable | undefined)[] = [];

	constructor(
		table: PortalTable,
		shares: { portal: number; sky: number },
		sampler: SkySampler | null,
		stats: PortalStats,
		sourceKey = '',
		streamDomain = '',
	) {
		this.table = table;
		this.stats = stats;
		this.streamDomain = streamDomain;
		const maxPortalSky = 1 - MIN_COSINE_SHARE;
		let portal = table.portals.length > 0 ? Math.min(1, Math.max(0, shares.portal)) : 0;
		let sky = sampler ? Math.min(1, Math.max(0, shares.sky)) : 0;
		// Enforce the cosine floor after normalisation. Scaling both guided
		// components keeps their relative mix and guarantees c ≥ 1/4.
		if (portal + sky > maxPortalSky) {
			const scale = maxPortalSky / (portal + sky);
			portal *= scale;
			sky *= scale;
		}
		this.#portal = portal;
		this.#sky = sky;
		this.#cosine = 1 - portal - sky;
		this.#sampler = sampler;
		this.key = guideKey(
			table.key,
			{ portal: this.#portal, sky: this.#sky, cosine: this.#cosine },
			this.#sky > 0 ? sourceKey : null,
		);
		stats.mode = table.mode;
		stats.resolution = table.resolution;
		stats.portals = table.portals.length;
		stats.cells = table.portals.reduce((sum, entry) => sum + entry.cells.length, 0);
		stats.crossings = table.crossings;
		stats.zeroCells = table.zeroCells;
		stats.portalShare = this.#portal;
		stats.skyShare = this.#sky;
		stats.cosineShare = this.#cosine;
		stats.streamDomain = streamDomain;
		stats.bytes = table.bytes;
		stats.typedBytes = table.typedBytes;
		stats.canonicalCharacters = table.canonicalCharacters;
	}

	/** What another worker needs to make this guide; `null` when it also samples the sky. */
	plain() {
		if (this.#sampler) return null;
		return { table: this.table, shares: { portal: this.#portal, sky: 0 } };
	}

	#same(a: Vec3, b: Vec3) {
		return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
	}

	#tableOf(index: number, side: 0 | 1): ScoreTable {
		const at = index * 2 + side;
		return (this.#tables[at] ??= scoreTable(
			this.table.portals[index]!,
			side,
			this.table.mode !== 'area',
		));
	}

	/** Runs for nearly every ray, so it makes nothing but the entry. */
	#score(index: number, origin: Vec3, normal: Vec3): ScoredEntry {
		const entry = this.table.portals[index]!;
		const table = this.#tableOf(index, facingSide(entry, origin));
		const { points, areas, shares, light, normal: h, across: b, weights } = table;
		const t = entry.tangent;
		const n = areas.length;
		let rawTotal = 0;
		if (light)
			for (let i = 0; i < n; i++) {
				weights[i] = 0;
				const dx = origin[0] - points[i * 3]!;
				const dy = origin[1] - points[i * 3 + 1]!;
				const dz = origin[2] - points[i * 3 + 2]!;
				const distance2 = dx * dx + dy * dy + dz * dz;
				if (!(distance2 > 1e-12)) continue;
				const inv = 1 / Math.sqrt(distance2);
				const x = dx * inv;
				const y = dy * inv;
				const z = dz * inv;
				const cosA = x * h[0] + y * h[1] + z * h[2];
				// The way points from the aperture cell to the receiver, so the receiver
				// cosine is along its negative (the direction it actually sees).
				const cosR = -(x * normal[0] + y * normal[1] + z * normal[2]);
				if (!(cosA > 1e-9) || !(cosR > 0)) continue;
				const bin = portalBinOf(x * t[0] + y * t[1] + z * t[2], x * b[0] + y * b[1] + z * b[2]);
				const raw = light[i * PORTAL_DIRECTIONS + bin]! * (cosA / distance2) * cosR;
				weights[i] = raw;
				rawTotal += raw;
			}
		let total = 0;
		for (let i = 0; i < n; i++) {
			if (rawTotal > 0)
				weights[i] = (1 - PORTAL_FLOOR) * weights[i]! + PORTAL_FLOOR * (shares[i]! * rawTotal);
			else weights[i] = areas[i]!;
			total += weights[i]!;
		}
		return { weights, cdf: null, total };
	}

	#prepare(origin: Vec3, normal: Vec3): ScoreCache {
		if (
			this.#cache &&
			this.#same(this.#cache.origin, origin) &&
			this.#same(this.#cache.normal, normal)
		)
			return this.#cache;
		const entries = this.table.portals.map((_, index) => this.#score(index, origin, normal));
		let total = 0;
		for (const entry of entries) total += entry.total;
		this.#cache = { origin, normal, entries, total };
		return this.#cache;
	}

	/** Exact mixture density at one direction from `origin` about `normal`. */
	density(origin: Vec3, normal: Vec3, direction: Vec3): number {
		this.stats.densityEvaluations++;
		const cosine = direction[0] * normal[0] + direction[1] * normal[1] + direction[2] * normal[2];
		let pdf = this.#cosine * (cosine > 0 ? cosine / Math.PI : 0);
		if (this.#sampler) pdf += this.#sky * this.#sampler.pdf(direction);
		if (this.#portal === 0) return pdf;
		const scored = this.#prepare(origin, normal);
		if (!(scored.total > 0)) return pdf;
		let portal = 0;
		for (let a = 0; a < this.table.portals.length; a++) {
			const entry = this.table.portals[a]!;
			const hit = portalCrossing(entry, origin, direction);
			if (!hit) continue;
			const cell = cellIndex(entry, hit.u, hit.v);
			if (cell < 0) continue;
			const weight = scored.entries[a]!.weights[cell]!;
			if (!(weight > 0)) continue;
			const cosA = Math.abs(
				direction[0] * entry.normal[0] +
					direction[1] * entry.normal[1] +
					direction[2] * entry.normal[2],
			);
			if (!(cosA > 1e-12)) continue;
			const area = entry.cells[cell]!.area;
			portal += (weight / scored.total) * (1 / area) * ((hit.t * hit.t) / cosA);
		}
		return pdf + this.#portal * portal;
	}

	/**
	 * Sample one direction. Dimensions 5–7 select component/opening/cell, 8–10
	 * the exact cell point, and 11–13 the sky; 3–4 remain the cosine direction.
	 */
	propose(
		origin: Vec3,
		normal: Vec3,
		sample: (index: number, dimension: number) => number,
		k: number,
	): PortalProposal {
		const component = sample(k, 5);
		let direction: Vec3;
		let portal = -1;
		let own = 0;
		if (this.#portal > 0 && component < this.#portal) {
			const scored = this.#prepare(origin, normal);
			if (scored.total > 0) {
				const pick = sample(k, 6) * scored.total;
				let a = 0;
				let running = 0;
				for (; a < scored.entries.length; a++) {
					running += scored.entries[a]!.total;
					if (pick < running) break;
				}
				a = Math.min(a, scored.entries.length - 1);
				const entry = this.table.portals[a];
				const score = scored.entries[a];
				if (entry && score && score.total > 0) {
					const cell = choose((score.cdf ??= sumsOf(score.weights)), sample(k, 7));
					const bounds = entry.cells[cell]!;
					const point = sampleCell(bounds, sample(k, 8), sample(k, 9), sample(k, 10));
					const target: Vec3 = [
						entry.center[0] + entry.tangent[0] * point.x,
						entry.center[1] + point.y,
						entry.center[2] + entry.tangent[2] * point.x,
					];
					const dx = target[0] - origin[0];
					const dy = target[1] - origin[1];
					const dz = target[2] - origin[2];
					const length = Math.hypot(dx, dy, dz);
					if (length > 1e-9) {
						direction = [dx / length, dy / length, dz / length];
						portal = a;
						const cosA = Math.abs(
							direction[0]! * entry.normal[0] +
								direction[1]! * entry.normal[1] +
								direction[2]! * entry.normal[2],
						);
						own =
							this.#portal *
							(score.weights[cell]! / scored.total) *
							(1 / bounds.area) *
							((length * length) / Math.max(cosA, 1e-12));
						this.stats.portalRays++;
					} else {
						// A cosine fallback would have probability #portal but no matching
						// density term, so emit a zero-weight sample instead of biasing
						// the estimator. Valid tables always have positive cell area.
						return rejectedSample(normal, sample, k);
					}
				} else return rejectedSample(normal, sample, k);
			} else return rejectedSample(normal, sample, k);
		} else if (this.#sampler && component < this.#portal + this.#sky) {
			direction = this.#sampler.sample(sample(k, 11), sample(k, 12), sample(k, 13)).direction;
			portal = -2;
			this.stats.skyRays++;
		} else {
			direction = cosineDirection(normal, basis(normal), sample(k, 3), sample(k, 4));
			this.stats.cosineRays++;
		}
		const cosine = direction[0] * normal[0] + direction[1] * normal[1] + direction[2] * normal[2];
		const pdf = this.density(origin, normal, direction);
		if (own > 0 && pdf + 1e-12 < own) this.stats.densityMisses++;
		if (!(pdf > 0) || !Number.isFinite(pdf)) return { direction, pdf: 0, weight: 0, portal };
		if (cosine <= 0) return { direction, pdf, weight: 0, portal };
		const weight = cosine / (Math.PI * pdf);
		if (!Number.isFinite(weight) || weight < 0) return { direction, pdf, weight: 0, portal };
		if (portal >= 0) {
			const entry = this.table.portals[portal];
			if (entry && portalCrossing(entry, origin, direction)) this.stats.portalHits++;
		}
		return { direction, pdf, weight, portal };
	}
}
