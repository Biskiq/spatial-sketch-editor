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
	portalDirectionBin,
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
	side: 0 | 1;
	weights: Float64Array;
	cdf: Float64Array;
	total: number;
};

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

	#same(a: Vec3, b: Vec3) {
		return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
	}

	#score(entry: PortalEntry, origin: Vec3, normal: Vec3): ScoredEntry {
		const side = facingSide(entry, origin);
		const n = entry.cells.length;
		const weights = new Float64Array(n);
		const cdf = new Float64Array(n + 1);
		if (this.table.mode === 'area') {
			for (let i = 0; i < n; i++) weights[i] = entry.cells[i]!.area;
		} else {
			const measured = entry.measured[side];
			const samples = entry.samples[side];
			let totalMeasured = 0;
			let totalSamples = 0;
			for (let i = 0; i < measured.length; i++) {
				totalMeasured += measured[i]!;
				totalSamples += samples[i]!;
			}
			if (totalSamples < 1) {
				for (let i = 0; i < n; i++) weights[i] = entry.cells[i]!.area;
			} else {
				const mean = totalMeasured / totalSamples;
				const raw = new Float64Array(n);
				let rawTotal = 0;
				for (let i = 0; i < n; i++) {
					const cell = entry.cells[i]!;
					// Use a point inside the clipped region, not the rectangle centre:
					// an arch cell's centre can lie outside its own support.
					const inside = sampleCell(cell, 0.5, 0.5, 0.5);
					const point: Vec3 = [
						entry.center[0] + entry.tangent[0] * inside.x,
						entry.center[1] + inside.y,
						entry.center[2] + entry.tangent[2] * inside.x,
					];
					const dx = origin[0] - point[0];
					const dy = origin[1] - point[1];
					const dz = origin[2] - point[2];
					const distance2 = dx * dx + dy * dy + dz * dz;
					if (!(distance2 > 1e-12)) continue;
					const inv = 1 / Math.sqrt(distance2);
					const d: Vec3 = [dx * inv, dy * inv, dz * inv];
					const h: Vec3 =
						side === 0 ? entry.normal : [-entry.normal[0], -entry.normal[1], -entry.normal[2]];
					const cosA = Math.abs(d[0] * h[0] + d[1] * h[1] + d[2] * h[2]);
					// d points from the aperture cell to the receiver, so the receiver
					// cosine is along −d (the direction it actually sees).
					const cosR = -(d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2]);
					if (!(cosA > 1e-9) || !(cosR > 0)) continue;
					const bin = portalDirectionBin(entry, side, d);
					if (bin < 0) continue;
					const at = i * PORTAL_DIRECTIONS + bin;
					const count = samples[at]!;
					const lum = count > 0 ? measured[at]! / count : mean;
					raw[i] = Math.max(0, lum) * cell.area * (cosA / distance2) * cosR;
					rawTotal += raw[i]!;
				}
				if (!(rawTotal > 0)) {
					for (let i = 0; i < n; i++) weights[i] = entry.cells[i]!.area;
				} else {
					for (let i = 0; i < n; i++) {
						const uniform = (entry.cells[i]!.area / entry.area) * rawTotal;
						weights[i] = (1 - PORTAL_FLOOR) * raw[i]! + PORTAL_FLOOR * uniform;
					}
				}
			}
		}
		let total = 0;
		for (let i = 0; i < n; i++) total += weights[i]!;
		for (let i = 0; i < n; i++) cdf[i + 1] = cdf[i]! + weights[i]!;
		return { side, weights, cdf, total };
	}

	#prepare(origin: Vec3, normal: Vec3): ScoreCache {
		if (
			this.#cache &&
			this.#same(this.#cache.origin, origin) &&
			this.#same(this.#cache.normal, normal)
		)
			return this.#cache;
		const entries = this.table.portals.map((entry) => this.#score(entry, origin, normal));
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
					const cell = choose(score.cdf, sample(k, 7));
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
