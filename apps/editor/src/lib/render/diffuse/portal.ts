/**
 * D3 · Portal-guided sampling.
 *
 * An evaluated opening is a *sampling proposal*, never an emitter and never a
 * visibility answer. From an origin, a direction is chosen by a mixture:
 *
 *   p(ω) = c · cosθ/π  +  s · p_sky(ω)
 *        + h · Σ_a p_a · p_cell(origin) / A_cell · t²/|cosθ_a|
 *
 * The cosine term keeps full support (`c ≥ 1/4` **after** normalisation), the
 * G3 sky term keeps its exact density, and the portal terms sum over every
 * opening whose plane the direction crosses inside the opening's physical
 * profile. Overlapping openings therefore have overlapping proposals and the
 * estimator stays unbiased. `A_cell` is the exact area of the intersection of
 * the cell with the opening profile, and the sampler draws uniformly inside
 * that intersection; rectangle support and profile support can never disagree.
 *
 * The sampled ray is traced through the complete optical scene from the origin.
 * The opening does not transmit, block or substitute a hit: if a wall, sheet or
 * other solid lies on the path, V1 reports it and the sample contributes what it
 * actually hit. A ray that never crosses a tagged opening is still sampled by
 * the cosine and sky terms.
 *
 * Histograms are per opening and oriented side, over exact clipped cell area and
 * an incoming-direction hemisphere (4 × 4 bins). A crossing is tallied with its
 * own contribution and its incoming direction. For a receiver, each cell is
 * scored by the measured luminance in the cell's direction to that receiver,
 * its exact area, the projected aperture cosine and inverse-square distance.
 * That receiver-dependent score selects cells; the direction bin never changes
 * the sampling density by itself. The table is pinned for one batch, always
 * mixed with a positive floor, and falls back to normalised area when a side has
 * no measurement. A zero-weight bin stays samplable and is measured again after
 * an edit lights it.
 */
import type { Vec3 } from '../atmosphere/types';
import type { OpticalAperture } from '../optics/types';
import type { SkySampler } from '../transport/sky-sampler';
import { rayBeer, type Fog } from '../weather/bounds';
import { ESCAPE, type Rgb } from './types';
import type { RayRow } from './exchange';
import { basis, cosineDirection } from './random';
import { choose } from './portal-util';
import {
	apertureKey,
	digest,
	MIN_COSINE_SHARE,
	PORTAL_DIRECTIONS,
	PORTAL_FLOOR,
	portalDirectionBin,
} from './portal-key';

export {
	apertureKey,
	MIN_COSINE_SHARE,
	PORTAL_BINS,
	PORTAL_DIRECTIONS,
	PORTAL_FLOOR,
	portalDirectionBin,
} from './portal-key';

export type PortalMode = 'off' | 'area' | 'histogram' | 'auto';
export type PortalResolution = 4 | 8;

/** A linear-top vertical slice of a cell inside the opening profile. */
export type PortalSegment = {
	x0: number;
	x1: number;
	y0: number;
	top0: number;
	top1: number;
	area: number;
};

export type PortalCell = {
	/** Grid bounds on the opening plane, metres. */
	x0: number;
	x1: number;
	y0: number;
	y1: number;
	/** Exact intersection of the rectangle with the profile, split by profile vertices. */
	segments: PortalSegment[];
	/** Exact area of the profile intersection, m². */
	area: number;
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
	/** Row-major cell index or −1 where the profile removes the whole cell. */
	lookup: Int32Array;
	/** Measured contribution per cell × direction bin and oriented side. */
	measured: [Float64Array, Float64Array];
	/** Crossing count per cell × direction bin and oriented side. */
	samples: [Uint32Array, Uint32Array];
	/** Area-normalised fallback probability (also used by `area`). */
	probability: [Float64Array, Float64Array];
	cdf: [Float64Array, Float64Array];
	/** Exact profile area of this opening. */
	area: number;
};

export type PortalTable = {
	/** Geometry digest; a table with another key is not reused. */
	geometry: string;
	/** Geometry + mode + resolution + measured content + shares. */
	key: string;
	/** Digest of the measured bins/counts, empty for an area-only table. */
	content: string;
	mode: 'area' | 'histogram';
	resolution: PortalResolution;
	portals: PortalEntry[];
	crossings: number;
	zeroCells: number;
	bytes: number;
	milliseconds: number;
};

/** Top boundary of the opening at centred local x, or −Infinity outside its profile. */
export function portalTop(aperture: Pick<OpticalAperture, 'height' | 'profile'>, x: number) {
	const half = aperture.height / 2;
	const profile = aperture.profile;
	if (!profile || profile.length < 2) return half;
	const first = profile[0]!;
	const last = profile[profile.length - 1]!;
	if (x < first[0] - 1e-9 || x > last[0] + 1e-9) return -Infinity;
	if (x <= first[0]) return Math.min(half, first[1]);
	for (let i = 1; i < profile.length; i++) {
		const [x1, y1] = profile[i]!;
		if (x <= x1) {
			const [x0, y0] = profile[i - 1]!;
			const t = x1 > x0 ? (x - x0) / (x1 - x0) : 0;
			return Math.min(half, y0 + t * (y1 - y0));
		}
	}
	return Math.min(half, last[1]);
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

/** Split a linear-top segment at the cell's bottom and top, keeping the positive part. */
function addSegments(
	segments: PortalSegment[],
	a: number,
	b: number,
	ta: number,
	tb: number,
	low: number,
	high: number,
) {
	if (!(b > a) || !(high > low)) return;
	const x = [a, b];
	for (const level of [low, high]) {
		if ((ta - level) * (tb - level) < 0) x.push(a + ((level - ta) / (tb - ta)) * (b - a));
	}
	x.sort((p, q) => p - q);
	for (let i = 1; i < x.length; i++) {
		const x0 = x[i - 1]!;
		const x1 = x[i]!;
		if (!(x1 > x0 + 1e-12)) continue;
		const mid = (x0 + x1) / 2;
		const topMid = ta + ((mid - a) / (b - a)) * (tb - ta);
		if (!(topMid > low + 1e-12)) continue;
		const top0 = Math.min(high, Math.max(low, ta + ((x0 - a) / (b - a)) * (tb - ta)));
		const top1 = Math.min(high, Math.max(low, ta + ((x1 - a) / (b - a)) * (tb - ta)));
		// A triangle that starts at the cell bottom has top0 == low; it is still
		// a real region and must not be dropped.
		if (top0 <= low && top1 <= low) continue;
		const area = ((x1 - x0) * (top0 - low + (top1 - low))) / 2;
		if (!(area > 1e-12)) continue;
		segments.push({
			x0,
			x1,
			y0: low,
			top0,
			top1,
			area,
		});
	}
}

function cellOf(
	aperture: OpticalAperture,
	x0: number,
	x1: number,
	y0: number,
	y1: number,
): PortalCell | null {
	const half = aperture.height / 2;
	const low = Math.max(y0, -half);
	const high = Math.min(y1, half);
	if (!(high > low)) return null;
	// Profile vertices inside the cell split the top boundary into linear pieces.
	const xs = [x0, x1];
	for (const [x] of aperture.profile ?? []) if (x > x0 + 1e-12 && x < x1 - 1e-12) xs.push(x);
	xs.sort((a, b) => a - b);
	const segments: PortalSegment[] = [];
	for (let i = 1; i < xs.length; i++) {
		const a = xs[i - 1]!;
		const b = xs[i]!;
		const ta = portalTop(aperture, a);
		const tb = portalTop(aperture, b);
		if (!Number.isFinite(ta) || !Number.isFinite(tb)) continue;
		addSegments(segments, a, b, ta, tb, low, high);
	}
	let area = 0;
	for (const segment of segments) area += segment.area;
	if (!(area > 1e-12)) return null;
	return { x0, x1, y0, y1, segments, area };
}

function insideCell(cell: PortalCell, x: number, y: number) {
	if (x < cell.x0 - 1e-9 || x > cell.x1 + 1e-9) return false;
	if (y < cell.y0 - 1e-9) return false;
	for (const segment of cell.segments) {
		if (x < segment.x0 - 1e-9 || x > segment.x1 + 1e-9) continue;
		const t = segment.x1 > segment.x0 ? (x - segment.x0) / (segment.x1 - segment.x0) : 0;
		const top = segment.top0 + t * (segment.top1 - segment.top0);
		return y <= top + 1e-9;
	}
	return false;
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
			// The cell is the exact profile intersection, not the centre test of a
			// rectangle: a narrow or arched edge keeps only the area it really has.
			const cell = cellOf(aperture, x0, x0 + dx, y0, y0 + dy);
			if (!cell) continue;
			lookup[row * resolution + column] = cells.length;
			cells.push(cell);
		}
	}
	return { cells, lookup, columns: resolution, rows: resolution };
}

function cellIndex(entry: PortalEntry, x: number, y: number): number {
	const column = Math.min(
		entry.columns - 1,
		Math.max(0, Math.floor(((x + entry.width / 2) / entry.width) * entry.columns)),
	);
	const row = Math.min(
		entry.rows - 1,
		Math.max(0, Math.floor(((y + entry.height / 2) / entry.height) * entry.rows)),
	);
	const index = entry.lookup[row * entry.columns + column]!;
	if (index < 0) return -1;
	const cell = entry.cells[index]!;
	return insideCell(cell, x, y) ? index : -1;
}

/** A direction inside a cell, chosen uniformly by the cell's exact area. */
function sampleCell(cell: PortalCell, u0: number, u1: number, u2: number) {
	let target = u0 * cell.area;
	let segment = cell.segments[cell.segments.length - 1]!;
	for (const candidate of cell.segments) {
		if (target <= candidate.area) {
			segment = candidate;
			break;
		}
		target -= candidate.area;
	}
	const h0 = segment.top0 - segment.y0;
	const h1 = segment.top1 - segment.y0;
	let t = u1;
	if (Math.abs(h1 - h0) > 1e-12) {
		// Invert F(t) = ((1−k)t + k t²) with k = (h1−h0)/(h0+h1).
		const k = (h1 - h0) / (h0 + h1);
		const b = 1 - k;
		const d = Math.sqrt(Math.max(0, b * b + 4 * k * u1));
		const q = -0.5 * (b + Math.sign(b || 1) * d);
		const roots = [q / k, -u1 / q];
		const root = roots.find((value) => value >= -1e-9 && value <= 1 + 1e-9);
		if (root !== undefined) t = Math.min(1, Math.max(0, root));
	}
	const x = segment.x0 + (segment.x1 - segment.x0) * t;
	const top = segment.top0 + (segment.top1 - segment.top0) * t;
	const y = segment.y0 + (top - segment.y0) * u2;
	return { x, y };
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
	entry: Omit<PortalEntry, 'probability' | 'cdf'> & {
		measured: [Float64Array, Float64Array];
		samples: [Uint32Array, Uint32Array];
	},
) {
	const n = entry.cells.length;
	const probability: [Float64Array, Float64Array] = [new Float64Array(n), new Float64Array(n)];
	const cdf: [Float64Array, Float64Array] = [new Float64Array(n + 1), new Float64Array(n + 1)];
	for (const side of [0, 1] as const) {
		let total = 0;
		for (let i = 0; i < n; i++) {
			probability[side][i] = entry.cells[i]!.area;
			total += probability[side][i]!;
		}
		for (let i = 0; i < n; i++)
			probability[side][i] = total > 0 ? probability[side][i]! / total : 0;
		for (let i = 0; i < n; i++) cdf[side][i + 1] = cdf[side][i]! + probability[side][i]!;
	}
	return { ...entry, probability, cdf } as PortalEntry;
}

export function emptyTable(
	apertures: readonly OpticalAperture[],
	resolution: PortalResolution,
): PortalTable {
	const portals: PortalEntry[] = [];
	for (const aperture of apertures) {
		const { cells, lookup, columns, rows } = cellsOf(aperture, resolution);
		if (cells.length === 0) continue;
		let area = 0;
		for (const cell of cells) area += cell.area;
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
				measured: [
					new Float64Array(cells.length * PORTAL_DIRECTIONS),
					new Float64Array(cells.length * PORTAL_DIRECTIONS),
				],
				samples: [
					new Uint32Array(cells.length * PORTAL_DIRECTIONS),
					new Uint32Array(cells.length * PORTAL_DIRECTIONS),
				],
				area,
			}),
		);
	}
	const geometry = apertureKey(apertures);
	let bytes = 0;
	for (const portal of portals)
		bytes +=
			portal.lookup.byteLength +
			portal.measured[0].byteLength +
			portal.measured[1].byteLength +
			portal.samples[0].byteLength +
			portal.samples[1].byteLength +
			portal.probability[0].byteLength +
			portal.probability[1].byteLength +
			portal.cdf[0].byteLength +
			portal.cdf[1].byteLength +
			portal.cells.length * 64;
	return {
		geometry,
		key: `${geometry}|area|${resolution}|`,
		content: '',
		mode: 'area',
		resolution,
		portals,
		crossings: 0,
		zeroCells: portals.reduce((sum, portal) => sum + portal.cells.length * 2, 0),
		bytes,
		milliseconds: 0,
	};
}

/** A measured crossing of one opening in centred aperture coordinates. */
export type PortalCrossing = {
	portal: number;
	side: 0 | 1;
	u: number;
	v: number;
	/** Ray propagation direction at the crossing. */
	direction: Vec3;
	weight: number;
};

function contentOf(portals: readonly PortalEntry[]) {
	let h = 0x811c9dc5;
	for (const entry of portals)
		for (const side of [0, 1] as const) {
			for (let i = 0; i < entry.measured[side].length; i++) {
				h = Math.imul(h ^ Math.round(entry.measured[side][i]! * 1e6), 0x01000193);
				h = Math.imul(h ^ entry.samples[side][i]!, 0x01000193);
			}
		}
	return (h >>> 0).toString(36);
}

function applyCrossings(
	table: PortalTable,
	crossings: readonly PortalCrossing[],
	mode: 'area' | 'histogram',
): PortalTable {
	const sums = table.portals.map(
		(entry) =>
			[
				new Float64Array(entry.cells.length * PORTAL_DIRECTIONS),
				new Float64Array(entry.cells.length * PORTAL_DIRECTIONS),
			] as [Float64Array, Float64Array],
	);
	const counts = table.portals.map(
		(entry) =>
			[
				new Uint32Array(entry.cells.length * PORTAL_DIRECTIONS),
				new Uint32Array(entry.cells.length * PORTAL_DIRECTIONS),
			] as [Uint32Array, Uint32Array],
	);
	for (const crossing of crossings) {
		const entry = table.portals[crossing.portal];
		if (!entry) continue;
		const cell = cellIndex(entry, crossing.u, crossing.v);
		if (cell < 0) continue;
		const direction: Vec3 = [
			-crossing.direction[0],
			-crossing.direction[1],
			-crossing.direction[2],
		];
		const bin = portalDirectionBin(entry, crossing.side, direction);
		if (bin < 0) continue;
		const at = cell * PORTAL_DIRECTIONS + bin;
		sums[crossing.portal]![crossing.side][at] += crossing.weight;
		counts[crossing.portal]![crossing.side][at] += 1;
	}
	const portals = table.portals.map((entry, index) =>
		finalize({
			...entry,
			measured: sums[index]!,
			samples: counts[index]!,
		}),
	);
	let zeroCells = 0;
	for (const entry of portals)
		for (const side of [0, 1] as const)
			for (let cell = 0; cell < entry.cells.length; cell++) {
				let measured = 0;
				for (let bin = 0; bin < PORTAL_DIRECTIONS; bin++)
					measured += entry.measured[side][cell * PORTAL_DIRECTIONS + bin]!;
				if (measured === 0) zeroCells++;
			}
	const content = contentOf(portals);
	let bytes = 0;
	for (const entry of portals)
		bytes +=
			entry.lookup.byteLength +
			entry.measured[0].byteLength +
			entry.measured[1].byteLength +
			entry.samples[0].byteLength +
			entry.samples[1].byteLength +
			entry.probability[0].byteLength +
			entry.probability[1].byteLength +
			entry.cdf[0].byteLength +
			entry.cdf[1].byteLength +
			entry.cells.length * 64;
	return {
		...table,
		key: `${table.geometry}|${mode}|${table.resolution}|${content}`,
		content,
		mode,
		portals,
		crossings: crossings.length,
		zeroCells,
		bytes,
	};
}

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
 * the first surface hit) is recorded with the ray's own contribution and its
 * incoming direction. A ray whose first opening is behind a surface records
 * nothing. Rays that hit a wall instead of the opening are not proposals, but
 * their exchange contribution is retained and counted normally.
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
			if (cellIndex(found.entry, found.hit.u, found.hit.v) < 0) continue;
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
				direction,
				weight: value,
			});
		}
	};
	for (const row of rows) scan(row);
	for (const row of receivers) scan(row);
	return crossings;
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
	/** Effective mixture shares actually used. */
	portalShare: number;
	skyShare: number;
	cosineShare: number;
	tableMilliseconds: number;
	guideMilliseconds: number;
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
		portalShare: 0,
		skyShare: 0,
		cosineShare: 1,
		tableMilliseconds: 0,
		guideMilliseconds: 0,
		bytes: 0,
	};
}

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
	/** The proposal identity a retained ray was cast under. */
	readonly key: string;
	readonly stats: PortalStats;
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
	) {
		this.table = table;
		this.stats = stats;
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
		const shareKey = digest(
			`${this.#sky > 0 ? sourceKey : ''}|${this.#portal.toFixed(9)}|${this.#sky.toFixed(9)}|${this.#cosine.toFixed(9)}`,
		);
		this.key = `${table.key}|${shareKey}`;
		stats.mode = table.mode;
		stats.resolution = table.resolution;
		stats.portals = table.portals.length;
		stats.cells = table.portals.reduce((sum, entry) => sum + entry.cells.length, 0);
		stats.crossings = table.crossings;
		stats.zeroCells = table.zeroCells;
		stats.portalShare = this.#portal;
		stats.skyShare = this.#sky;
		stats.cosineShare = this.#cosine;
		stats.bytes = table.bytes;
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
						// The portal component was selected but no cell was usable. A
						// cosine fallback would have probability #portal but no matching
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
				let measured = 0;
				for (let bin = 0; bin < PORTAL_DIRECTIONS; bin++)
					measured +=
						trained.portals[crossing.portal]!.measured[crossing.side][
							index * PORTAL_DIRECTIONS + bin
						]!;
				nll -= Math.log(Math.max(measured / Math.max(1e-12, cell.area), 1e-12));
			}
			return nll / Math.max(1, test.length);
		};
		if (score(fine) < score(coarse) * 0.98) table = fine;
	}
	return { ...table, milliseconds: performance.now() - start };
}
