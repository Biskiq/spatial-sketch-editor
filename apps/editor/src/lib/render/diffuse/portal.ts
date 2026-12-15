/**
 * D3 · Portal-guided sampling.
 *
 * An evaluated opening is a *sampling proposal*, never an emitter and never a
 * visibility answer. From an origin, a direction is chosen by a mixture:
 *
 *   p(ω) = c · cosθ/π  +  s · p_sky(ω)  +  h · Σ_a p_a · p_cell / A_cell · t²/|cosθ_a|
 *
 * The cosine term keeps full support (`c ≥ 1/4`), the G3 sky term (when a
 * qualified sampler is supplied) keeps its exact density, and the portal terms
 * sum over *every* opening whose plane the direction crosses inside the
 * opening's clipped cross-section — so overlapping openings have overlapping
 * proposal densities and the estimator stays unbiased. The area-to-solid-angle
 * Jacobian `t²/|cosθ_a|` is applied exactly once, at the sampled point.
 *
 * The ray is then traced through the complete optical scene from the origin.
 * The opening does not transmit, block or substitute a hit: if a wall, sheet or
 * other solid lies on the path, V1 reports it and the sample contributes zero.
 * A ray that never crosses a tagged opening is still sampled by the cosine and
 * sky terms.
 *
 * Histograms are per opening and oriented side, over clipped cell area. Cell
 * weights are measured flux from verified first crossings of retained exchange
 * and receiver rays. They are pinned for one batch (the next update samples the
 * table this one built), always mixed with a positive floor, and fall back to
 * normalized cell area when a side has no measurement. A zero-weight bin
 * therefore still has positive proposal density: when a later edit lights it,
 * the estimator already samples it and the bin is measured again.
 */
import type { Vec3 } from '../atmosphere/types';
import type { OpticalAperture } from '../optics/types';
import type { SkySampler } from '../transport/sky-sampler';
import { rayBeer, type Fog } from '../weather/bounds';
import { ESCAPE, type Rgb } from './types';
import type { RayRow } from './exchange';
import { basis, cosineDirection } from './random';

/** Share of cell selection that is uniform over the side (never zero). */
export const PORTAL_FLOOR = 0.02;
/** The cosine baseline's minimum share of the mixture (full support). */
export const MIN_COSINE_SHARE = 0.25;

export type PortalMode = 'off' | 'area' | 'histogram' | 'auto';
export type PortalResolution = 4 | 8;

export type PortalCell = {
	/** Centred local x and y bounds on the opening plane, metres. */
	x0: number;
	y0: number;
	x1: number;
	y1: number;
};

export type PortalEntry = {
	id: string;
	center: Vec3;
	tangent: Vec3;
	normal: Vec3;
	width: number;
	height: number;
	profile: readonly (readonly [number, number])[] | null;
	columns: number;
	rows: number;
	cells: PortalCell[];
	/** Row-major cell index or −1 where the arch profile removes the cell. */
	lookup: Int32Array;
	/** Measured flux per cell and oriented side (0 = the `normal` face). */
	measured: [Float64Array, Float64Array];
	/** Normalized cell probabilities after the positive floor. */
	probability: [Float64Array, Float64Array];
	cdf: [Float64Array, Float64Array];
	/** Σ effective weight per side (area when no measurement). */
	sideWeight: [number, number];
	area: number;
};

export type PortalTable = {
	/** Geometry digest; a table with another key is not reused. */
	geometry: string;
	/** Geometry + mode + resolution: a row retains rays only under the same key. */
	key: string;
	mode: 'area' | 'histogram';
	resolution: PortalResolution;
	portals: PortalEntry[];
	crossings: number;
	zeroCells: number;
	bytes: number;
	milliseconds: number;
};

function digest(text: string) {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(36);
}

const rounded = (values: readonly number[]) =>
	values.map((v) => Math.round(v * 1e6) / 1e6).join(',');

export function apertureKey(apertures: readonly OpticalAperture[]) {
	return digest(
		apertures
			.map((a) =>
				[a.id, rounded(a.center), rounded(a.tangent), rounded(a.normal), a.width, a.height].join(
					':',
				),
			)
			.join('|'),
	);
}

/** Top boundary of the opening at centred local x (rectangular when `profile` is null). */
export function portalTop(aperture: Pick<OpticalAperture, 'height' | 'profile'>, x: number) {
	const half = aperture.height / 2;
	const profile = aperture.profile;
	if (!profile || profile.length < 2) return half;
	if (x <= profile[0]![0]) return Math.min(half, profile[0]![1]);
	for (let i = 1; i < profile.length; i++) {
		const [x1, y1] = profile[i]!;
		if (x <= x1) {
			const [x0, y0] = profile[i - 1]!;
			const t = x1 > x0 ? (x - x0) / (x1 - x0) : 0;
			return Math.min(half, y0 + t * (y1 - y0));
		}
	}
	return Math.min(half, profile[profile.length - 1]![1]);
}

function insideProfile(
	aperture: Pick<OpticalAperture, 'width' | 'height' | 'profile'>,
	x: number,
	y: number,
) {
	return (
		Math.abs(x) <= aperture.width / 2 + 1e-9 &&
		y >= -aperture.height / 2 - 1e-9 &&
		y <= portalTop(aperture, x) + 1e-9
	);
}

function cellsOf(aperture: OpticalAperture, resolution: PortalResolution) {
	const dx = aperture.width / resolution;
	const dy = aperture.height / resolution;
	const cells: PortalCell[] = [];
	const lookup = new Int32Array(resolution * resolution).fill(-1);
	for (let row = 0; row < resolution; row++) {
		const y0 = -aperture.height / 2 + row * dy;
		for (let column = 0; column < resolution; column++) {
			const x0 = -aperture.width / 2 + column * dx;
			// A cell belongs to the clipped cross-section when its centre is inside:
			// the cell is then sampled uniformly over its whole rectangle, and the
			// density uses the same rectangle. The arch edge only removes cells; it
			// never re-weights a sampled region (which would bias the proposal).
			if (!insideProfile(aperture, x0 + dx / 2, y0 + dy / 2)) continue;
			lookup[row * resolution + column] = cells.length;
			cells.push({ x0, y0, x1: x0 + dx, y1: y0 + dy });
		}
	}
	return { cells, lookup, columns: resolution, rows: resolution };
}

const cellArea = (cell: PortalCell) => (cell.x1 - cell.x0) * (cell.y1 - cell.y0);

function cellIndex(entry: PortalEntry, x: number, y: number): number {
	const column = Math.floor(((x + entry.width / 2) / entry.width) * entry.columns);
	const row = Math.floor(((y + entry.height / 2) / entry.height) * entry.rows);
	if (column < 0 || column >= entry.columns || row < 0 || row >= entry.rows) return -1;
	const index = entry.lookup[row * entry.columns + column]!;
	if (index < 0) return -1;
	const cell = entry.cells[index];
	if (!cell) return -1;
	return x >= cell.x0 - 1e-9 && x <= cell.x1 + 1e-9 && y >= cell.y0 - 1e-9 && y <= cell.y1 + 1e-9
		? index
		: -1;
}

export type PortalHit = {
	t: number;
	u: number;
	v: number;
	/** 0 = origin on the +normal side; 1 = the other face. */
	side: 0 | 1;
};

/**
 * One opening intersected by a ray. `side` is the face the origin is on,
 * `t` the distance and `u`/`v` the centred elevation coordinates.
 */
export function portalCrossing(
	entry: Pick<PortalEntry, 'center' | 'tangent' | 'normal' | 'width' | 'height' | 'profile'>,
	origin: Vec3,
	direction: Vec3,
): PortalHit | null {
	const denominator =
		direction[0] * entry.normal[0] +
		direction[1] * entry.normal[1] +
		direction[2] * entry.normal[2];
	if (Math.abs(denominator) <= 1e-12) return null;
	const t =
		((entry.center[0] - origin[0]) * entry.normal[0] +
			(entry.center[1] - origin[1]) * entry.normal[1] +
			(entry.center[2] - origin[2]) * entry.normal[2]) /
		denominator;
	if (!(t > 1e-6) || !Number.isFinite(t)) return null;
	const qx = origin[0] + direction[0] * t - entry.center[0];
	const qy = origin[1] + direction[1] * t - entry.center[1];
	const qz = origin[2] + direction[2] * t - entry.center[2];
	const u = qx * entry.tangent[0] + qy * entry.tangent[1] + qz * entry.tangent[2];
	if (!insideProfile(entry, u, qy)) return null;
	const facing =
		(origin[0] - entry.center[0]) * entry.normal[0] +
		(origin[1] - entry.center[1]) * entry.normal[1] +
		(origin[2] - entry.center[2]) * entry.normal[2];
	return { t, u, v: qy, side: facing >= 0 ? 0 : 1 };
}

function finalize(
	entry: Omit<PortalEntry, 'probability' | 'cdf' | 'sideWeight'> & { cells: PortalCell[] },
) {
	const n = entry.cells.length;
	const probability: [Float64Array, Float64Array] = [new Float64Array(n), new Float64Array(n)];
	const cdf: [Float64Array, Float64Array] = [new Float64Array(n + 1), new Float64Array(n + 1)];
	const sideWeight: [number, number] = [0, 0];
	for (const side of [0, 1] as const) {
		let total = 0;
		for (let i = 0; i < n; i++) {
			probability[side][i] = cellArea(entry.cells[i]!);
			total += probability[side][i]!;
		}
		sideWeight[side] = total;
		for (let i = 0; i < n; i++)
			probability[side][i] = total > 0 ? probability[side][i]! / total : 0;
		for (let i = 0; i < n; i++) cdf[side][i + 1] = cdf[side][i]! + probability[side][i]!;
	}
	return { ...entry, probability, cdf, sideWeight } as PortalEntry;
}

export function emptyTable(
	apertures: readonly OpticalAperture[],
	resolution: PortalResolution,
): PortalTable {
	const portals: PortalEntry[] = [];
	for (const aperture of apertures) {
		const { cells, lookup, columns, rows } = cellsOf(aperture, resolution);
		if (cells.length === 0) continue;
		portals.push(
			finalize({
				id: aperture.id,
				center: aperture.center,
				tangent: aperture.tangent,
				normal: aperture.normal,
				width: aperture.width,
				height: aperture.height,
				profile: aperture.profile,
				columns,
				rows,
				lookup,
				cells,
				measured: [new Float64Array(cells.length), new Float64Array(cells.length)],
				area: cells.reduce((sum, cell) => sum + cellArea(cell), 0),
			}),
		);
	}
	let bytes = 0;
	for (const portal of portals)
		bytes +=
			portal.cells.length * 4 * 8 +
			portal.lookup.byteLength +
			portal.measured[0].byteLength +
			portal.measured[1].byteLength +
			portal.probability[0].byteLength +
			portal.probability[1].byteLength +
			portal.cdf[0].byteLength +
			portal.cdf[1].byteLength;
	return {
		geometry: apertureKey(apertures),
		key: `${apertureKey(apertures)}|area|${resolution}`,
		mode: 'area',
		resolution,
		portals,
		crossings: 0,
		zeroCells: portals.reduce((sum, portal) => sum + portal.cells.length, 0),
		bytes,
		milliseconds: 0,
	};
}

/**
 * A measured crossing of one opening (one ray, one opening, first along the
 * path), in centred aperture coordinates. Coordinates, not a cell index: a
 * table may be rebuilt at another resolution and must map the same crossing.
 */
export type PortalCrossing = { portal: number; side: 0 | 1; u: number; v: number; weight: number };

function applyCrossings(
	table: PortalTable,
	crossings: readonly PortalCrossing[],
	mode: 'area' | 'histogram',
): PortalTable {
	const sums = table.portals.map(
		(entry) =>
			[new Float64Array(entry.cells.length), new Float64Array(entry.cells.length)] as [
				Float64Array,
				Float64Array,
			],
	);
	for (const crossing of crossings) {
		const entry = table.portals[crossing.portal];
		const measured = sums[crossing.portal];
		if (!entry || !measured) continue;
		const cell = cellIndex(entry, crossing.u, crossing.v);
		if (cell >= 0) measured[crossing.side][cell] += crossing.weight;
	}
	const portals = table.portals.map((entry, index) =>
		finalize({ ...entry, measured: sums[index]! }),
	);
	let zeroCells = 0;
	for (const entry of portals) {
		for (const side of [0, 1] as const) {
			let measuredTotal = 0;
			for (const value of entry.measured[side]) measuredTotal += value;
			const effective = mode === 'histogram' && measuredTotal > 0;
			if (!effective) continue;
			const floor = (PORTAL_FLOOR * measuredTotal) / Math.max(1, entry.cells.length);
			let total = 0;
			for (let i = 0; i < entry.cells.length; i++) {
				const value = entry.measured[side][i]! + floor;
				entry.probability[side][i] = value;
				total += value;
				if (entry.measured[side][i] === 0) zeroCells++;
			}
			for (let i = 0; i < entry.cells.length; i++) entry.probability[side][i] /= total;
			for (let i = 0; i < entry.cells.length; i++)
				entry.cdf[side][i + 1] = entry.cdf[side][i]! + entry.probability[side][i]!;
			entry.sideWeight[side] = measuredTotal * (1 + PORTAL_FLOOR);
		}
	}
	let bytes = 0;
	for (const entry of portals)
		bytes +=
			entry.cells.length * 4 * 8 +
			entry.lookup.byteLength +
			entry.measured[0].byteLength +
			entry.measured[1].byteLength +
			entry.probability[0].byteLength +
			entry.probability[1].byteLength +
			entry.cdf[0].byteLength +
			entry.cdf[1].byteLength;
	return {
		...table,
		key: `${table.geometry}|${mode}|${table.resolution}`,
		mode,
		portals,
		crossings: crossings.length,
		zeroCells,
		bytes,
	};
}

/** First opening crossed by one ray, if any (the opening nearest the origin). */
function firstCrossing(table: PortalTable, origin: Vec3, direction: Vec3, limit: number) {
	let best: { entry: PortalEntry; portal: number; hit: PortalHit } | null = null;
	for (let i = 0; i < table.portals.length; i++) {
		const entry = table.portals[i]!;
		const hit = portalCrossing(entry, origin, direction);
		if (!hit || hit.t >= limit) continue;
		if (!best || hit.t < best.hit.t) best = { entry, portal: i, hit };
	}
	return best;
}

const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

export type CrossingSources = {
	set: { patches: readonly { key: string }[] };
	x: Float64Array;
	radiance: (direction: Vec3, origin: Vec3) => Rgb;
	fog?: Fog;
};

/**
 * The first-crossing histogram of one batch. Every retained exchange and
 * receiver ray is tested once; its *first* opening (nearest the origin, before
 * the first surface hit) is recorded with the ray's own contribution: sky
 * radiance through the opening for an escape, or the retained patch exitance at
 * its hit, times the ray's estimator weight and fog transmission. A ray whose
 * first geometric event is not an opening records nothing.
 */
export function collectCrossings(
	table: PortalTable,
	rows: readonly RayRow[],
	receivers: readonly RayRow[],
	sources: CrossingSources,
) {
	const crossings: PortalCrossing[] = [];
	const scan = (row: RayRow) => {
		for (let k = 0; k < row.cast; k++) {
			const target = row.target[k]!;
			if (target !== ESCAPE && target < 0) continue;
			const origin: Vec3 = [row.origin[k * 3]!, row.origin[k * 3 + 1]!, row.origin[k * 3 + 2]!];
			const direction: Vec3 = [
				row.direction[k * 3]!,
				row.direction[k * 3 + 1]!,
				row.direction[k * 3 + 2]!,
			];
			const limit = Number.isFinite(row.distance[k]!) ? row.distance[k]! : 1e4;
			const found = firstCrossing(table, origin, direction, limit * (1 - 1e-6));
			if (!found) continue;
			const cell = cellIndex(found.entry, found.hit.u, found.hit.v);
			if (cell < 0) continue;
			const weight = row.weight[k]! * rayBeer(sources.fog, row, k);
			const contribution =
				target === ESCAPE
					? Math.PI * luminance(sources.radiance(direction, origin))
					: luminance([
							sources.x[target * 3]!,
							sources.x[target * 3 + 1]!,
							sources.x[target * 3 + 2]!,
						] as Rgb);
			const value = weight * contribution;
			if (!Number.isFinite(value) || value <= 0) continue;
			crossings.push({
				portal: found.portal,
				side: found.hit.side,
				u: found.hit.u,
				v: found.hit.v,
				weight: value,
			});
		}
	};
	for (const row of rows) scan(row);
	for (const row of receivers) scan(row);
	return crossings;
}

function choose(cdf: Float64Array, u: number): number {
	let lo = 0;
	let hi = cdf.length - 2;
	const target = u * cdf[cdf.length - 1]!;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (cdf[mid]! <= target) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

export type PortalProposal = {
	direction: Vec3;
	/** Solid-angle mixture density. */
	pdf: number;
	/** cosθ/(π·pdf): the row/gather weight; 1 for an unmixed cosine sample. */
	weight: number;
	/** Sampled opening index, −1 cosine, −2 sky. */
	portal: number;
};

export type PortalStats = {
	mode: 'area' | 'histogram';
	resolution: PortalResolution;
	portals: number;
	cells: number;
	crossings: number;
	zeroCells: number;
	portalRays: number;
	portalHits: number;
	skyRays: number;
	cosineRays: number;
	densityEvaluations: number;
	/** Portal samples whose exact density did not contain their own proposal term. */
	densityMisses: number;
	tableMilliseconds: number;
	bytes: number;
};

export function newPortalStats(): PortalStats {
	return {
		mode: 'area',
		resolution: 4,
		portals: 0,
		cells: 0,
		crossings: 0,
		zeroCells: 0,
		portalRays: 0,
		portalHits: 0,
		skyRays: 0,
		cosineRays: 0,
		densityEvaluations: 0,
		densityMisses: 0,
		tableMilliseconds: 0,
		bytes: 0,
	};
}

function facingSide(entry: PortalEntry, origin: Vec3): 0 | 1 {
	const facing =
		(origin[0] - entry.center[0]) * entry.normal[0] +
		(origin[1] - entry.center[1]) * entry.normal[1] +
		(origin[2] - entry.center[2]) * entry.normal[2];
	return facing >= 0 ? 0 : 1;
}

/**
 * The per-origin proposal. It is created once per row (or receiver) and holds
 * the pinned table, the G3 sky sampler and the mixture shares; it never
 * mutates the table, so a cancelled update cannot leak guidance into retained
 * state.
 */
export class PortalGuide {
	readonly table: PortalTable;
	/** The proposal identity a retained ray was cast under. */
	readonly key: string;
	readonly stats: PortalStats;
	readonly #portal: number;
	readonly #sky: number;
	readonly #cosine: number;
	readonly #sampler: SkySampler | null;

	constructor(
		table: PortalTable,
		shares: { portal: number; sky: number },
		sampler: SkySampler | null,
		stats: PortalStats,
	) {
		this.table = table;
		this.key = table.key;
		this.stats = stats;
		const portal = table.portals.length > 0 ? Math.min(1, Math.max(0, shares.portal)) : 0;
		const sky = sampler ? Math.min(Math.max(0, shares.sky), 1 - portal) : 0;
		const cosine = Math.max(MIN_COSINE_SHARE, 1 - portal - sky);
		const total = portal + sky + cosine;
		this.#portal = portal / total;
		this.#sky = sky / total;
		this.#cosine = cosine / total;
		this.#sampler = sampler;
		stats.mode = table.mode;
		stats.resolution = table.resolution;
		stats.portals = table.portals.length;
		stats.cells = table.portals.reduce((sum, entry) => sum + entry.cells.length, 0);
		stats.crossings = table.crossings;
		stats.zeroCells = table.zeroCells;
		stats.bytes = table.bytes;
	}

	/** Σ side weight of the openings facing `origin` (the aperture selection mass). */
	#mass(origin: Vec3) {
		let total = 0;
		for (const entry of this.table.portals) total += entry.sideWeight[facingSide(entry, origin)];
		return total;
	}

	/** Exact mixture density at one direction from `origin` about `normal`. */
	density(origin: Vec3, normal: Vec3, direction: Vec3): number {
		this.stats.densityEvaluations++;
		const cosine = direction[0] * normal[0] + direction[1] * normal[1] + direction[2] * normal[2];
		let pdf = this.#cosine * (cosine > 0 ? cosine / Math.PI : 0);
		if (this.#sampler) pdf += this.#sky * this.#sampler.pdf(direction);
		if (this.#portal === 0) return pdf;
		const mass = this.#mass(origin);
		if (!(mass > 0)) return pdf;
		let portal = 0;
		for (const entry of this.table.portals) {
			const hit = portalCrossing(entry, origin, direction);
			if (!hit) continue;
			const side = hit.side;
			const cell = cellIndex(entry, hit.u, hit.v);
			if (cell < 0) continue;
			const probability = entry.probability[side][cell]!;
			const area = cellArea(entry.cells[cell]!);
			const cosA = Math.abs(
				direction[0] * entry.normal[0] +
					direction[1] * entry.normal[1] +
					direction[2] * entry.normal[2],
			);
			if (!(probability > 0) || !(area > 0) || !(cosA > 1e-12)) continue;
			portal += (entry.sideWeight[side] / mass) * (probability / area) * ((hit.t * hit.t) / cosA);
		}
		return pdf + this.#portal * portal;
	}

	/**
	 * Sample one direction from the mixture. Dimensions 5–9 are the portal
	 * uniforms (component, opening, cell, cell point), 10–12 the sky uniforms;
	 * 3–4 remain the cosine direction, so the conventional path is unchanged.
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
			const mass = this.#mass(origin);
			const pick = mass > 0 ? sample(k, 6) * mass : 0;
			let chosen: PortalEntry | null = null;
			let running = 0;
			for (const entry of this.table.portals) {
				running += entry.sideWeight[facingSide(entry, origin)];
				if (pick < running) {
					chosen = entry;
					break;
				}
			}
			chosen ??= this.table.portals[this.table.portals.length - 1] ?? null;
			if (chosen && chosen.cells.length > 0) {
				const side = facingSide(chosen, origin);
				const cell = choose(chosen.cdf[side], sample(k, 7));
				const bounds = chosen.cells[cell]!;
				const u = bounds.x0 + (bounds.x1 - bounds.x0) * sample(k, 8);
				const v = bounds.y0 + (bounds.y1 - bounds.y0) * sample(k, 9);
				const target: Vec3 = [
					chosen.center[0] + chosen.tangent[0] * u,
					chosen.center[1] + v,
					chosen.center[2] + chosen.tangent[2] * u,
				];
				const dx = target[0] - origin[0];
				const dy = target[1] - origin[1];
				const dz = target[2] - origin[2];
				const length = Math.hypot(dx, dy, dz);
				if (length > 1e-9) {
					direction = [dx / length, dy / length, dz / length];
					portal = this.table.portals.indexOf(chosen);
					this.stats.portalRays++;
					const cosA = Math.abs(
						direction[0]! * chosen.normal[0] +
							direction[1]! * chosen.normal[1] +
							direction[2]! * chosen.normal[2],
					);
					const area = cellArea(bounds);
					own =
						this.#portal *
						(chosen.sideWeight[side] / Math.max(mass, 1e-300)) *
						(chosen.probability[side][cell]! / area) *
						((length * length) / Math.max(cosA, 1e-12));
				} else direction = cosineDirection(normal, basis(normal), sample(k, 3), sample(k, 4));
			} else direction = cosineDirection(normal, basis(normal), sample(k, 3), sample(k, 4));
		} else if (this.#sampler && component < this.#portal + this.#sky) {
			direction = this.#sampler.sample(sample(k, 10), sample(k, 11), sample(k, 12)).direction;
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

/**
 * Build the next batch's table from this batch's retained rays. `auto` builds
 * the fine grid on a deterministic training split and keeps it only when it
 * predicts the held-out crossings better than the coarse grid.
 */
export function buildPortalTable(
	apertures: readonly OpticalAperture[],
	resolution: PortalResolution | 'auto',
	crossings: readonly PortalCrossing[],
): PortalTable {
	const start = performance.now();
	const coarse = applyCrossings(
		emptyTable(apertures, resolution === 8 ? 8 : 4),
		crossings,
		'histogram',
	);
	let table = coarse;
	if (resolution === 'auto' && crossings.length > 0) {
		const fine = applyCrossings(emptyTable(apertures, 8), crossings, 'histogram');
		const train = crossings.filter((_, i) => i % 3 !== 0);
		const test = crossings.filter((_, i) => i % 3 === 0);
		const score = (candidate: PortalTable) => {
			const trained = applyCrossings(candidate, train, 'histogram');
			let nll = 0;
			for (const crossing of test) {
				const entry = trained.portals[crossing.portal];
				if (!entry) continue;
				const index = cellIndex(entry, crossing.u, crossing.v);
				const cell = entry.cells[index];
				if (index < 0 || !cell) continue;
				const probability = entry.probability[crossing.side][index] ?? 0;
				nll -= Math.log(Math.max(probability / cellArea(cell), 1e-12));
			}
			return nll / Math.max(1, test.length);
		};
		if (score(fine) < score(coarse) * 0.98) table = fine;
	}
	return { ...table, milliseconds: performance.now() - start };
}
