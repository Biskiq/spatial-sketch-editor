/**
 * N13's test-side geometric oracle.
 *
 * The analytic Section and SL2's mesh caps are two polygonal descriptions of
 * one cut. Comparing their **boundaries** at a fixed 5 mm step leaves the
 * maximum between samples unproved: a 5 mm step only bounds the gap by 2.5 mm,
 * far weaker than the 0.1 mm contract. This module establishes the comparison
 * without changing either side:
 *
 * - membership is the **filled** union (even-odd inside one ring, union across
 *   disjoint pieces), so an Opening's cap hole is a hole, not material;
 * - boundary distance is certified by **adaptive subdivision**: the distance to
 *   a closed set is 1-Lipschitz, so a subsegment of length `L` whose endpoints
 *   are at most `d` from the other boundary is at most `d + L/2` over the whole
 *   subsegment. Subdivision stops only when that bound is within tolerance;
 * - an edge is first split at every boundary crossing of the other set, so
 *   inside stretches are certified at distance 0 instead of being subdivided;
 * - a boundary segment index keeps a point query local, so certification does
 *   not become quadratic in the other set's edge count;
 * - the **symmetric-difference area** is integrated exactly over vertical
 *   slabs. Every vertex and every cross-set edge intersection is a slab break;
 *   inside a slab the interval endpoints are affine, so the midpoint rule is
 *   exact. This catches missing material, extra material, holes, slivers and
 *   overlap even where both boundaries are individually close.
 *
 * All of this is test infrastructure: no production mesh, cache or code path is
 * read or changed.
 */

export type Point = readonly [number, number];
export type Ring = readonly Point[];

/** Even-odd containment inside one simple ring. */
export function ringContains(ring: Ring, [x, y]: Point): boolean {
	let inside = false;
	for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
		const a = ring[index]!;
		const b = ring[previous]!;
		if (a[1] > y !== b[1] > y) {
			const crossX = ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0];
			if (x < crossX) inside = !inside;
		}
	}
	return inside;
}

/** Filled union: a point in an odd number of rings is material. */
export function insideUnion(point: Point, rings: readonly Ring[]): boolean {
	let count = 0;
	for (const ring of rings) if (ringContains(ring, point)) count += 1;
	return count % 2 === 1;
}

export function distanceToSegment(point: Point, a: Point, b: Point): number {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const squared = dx * dx + dy * dy;
	const t =
		squared === 0
			? 0
			: Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / squared));
	return Math.hypot(point[0] - (a[0] + dx * t), point[1] - (a[1] + dy * t));
}

export function distanceToRings(point: Point, rings: readonly Ring[]): number {
	let best = Infinity;
	for (const ring of rings) {
		for (let index = 0; index < ring.length; index += 1) {
			best = Math.min(best, distanceToSegment(point, ring[index]!, ring[(index + 1) % ring.length]!));
		}
	}
	return best;
}

/** Filled-set distance: zero anywhere inside, otherwise the nearest boundary. */
export function distanceToRegion(point: Point, rings: readonly Ring[]): number {
	return insideUnion(point, rings) ? 0 : distanceToRings(point, rings);
}

export function ringArea(ring: Ring): number {
	let sum = 0;
	for (let index = 0; index < ring.length; index += 1) {
		const a = ring[index]!;
		const b = ring[(index + 1) % ring.length]!;
		sum += a[0] * b[1] - b[0] * a[1];
	}
	return sum / 2;
}

/** Total filled area of disjoint simple rings, with holes counted negatively. */
export function netArea(rings: readonly Ring[], holes: readonly Ring[] = []): number {
	const outers = rings.reduce((sum, ring) => sum + Math.abs(ringArea(ring)), 0);
	const voids = holes.reduce((sum, ring) => sum + Math.abs(ringArea(ring)), 0);
	return outers - voids;
}

function segmentBounds(ring: Ring) {
	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	for (const [x, y] of ring) {
		minX = Math.min(minX, x);
		maxX = Math.max(maxX, x);
		minY = Math.min(minY, y);
		maxY = Math.max(maxY, y);
	}
	return { minX, maxX, minY, maxY };
}

/**
 * A uniform grid over one set's boundary segments. A point query scans growing
 * cell squares and stops when no unscanned cell can beat the best distance.
 */
export class BoundaryGrid {
	readonly #cell: number;
	readonly #cells = new Map<string, Array<readonly [Point, Point]>>();
	readonly #segments: Array<readonly [Point, Point]> = [];
	readonly #maxRadius: number;

	constructor(rings: readonly Ring[], cell = 0.25) {
		this.#cell = cell;
		let minX = Infinity;
		let maxX = -Infinity;
		let minY = Infinity;
		let maxY = -Infinity;
		for (const ring of rings) {
			const bounds = segmentBounds(ring);
			minX = Math.min(minX, bounds.minX);
			maxX = Math.max(maxX, bounds.maxX);
			minY = Math.min(minY, bounds.minY);
			maxY = Math.max(maxY, bounds.maxY);
			for (let index = 0; index < ring.length; index += 1) {
				const segment = [ring[index]!, ring[(index + 1) % ring.length]!] as const;
				this.#segments.push(segment);
				const x0 = Math.floor(Math.min(segment[0][0], segment[1][0]) / cell);
				const x1 = Math.floor(Math.max(segment[0][0], segment[1][0]) / cell);
				const y0 = Math.floor(Math.min(segment[0][1], segment[1][1]) / cell);
				const y1 = Math.floor(Math.max(segment[0][1], segment[1][1]) / cell);
				for (let ix = x0; ix <= x1; ix += 1) {
					for (let iy = y0; iy <= y1; iy += 1) {
						const key = `${ix},${iy}`;
						const bucket = this.#cells.get(key);
						if (bucket === undefined) this.#cells.set(key, [segment]);
						else bucket.push(segment);
					}
				}
			}
		}
		const span = Math.max(maxX - minX, maxY - minY, cell);
		this.#maxRadius = Math.ceil(span / cell) + 2;
	}

	distance(point: Point): number {
		const cx = Math.floor(point[0] / this.#cell);
		const cy = Math.floor(point[1] / this.#cell);
		let best = Infinity;
		for (let radius = 1; radius <= this.#maxRadius; radius *= 2) {
			for (let ix = cx - radius; ix <= cx + radius; ix += 1) {
				for (let iy = cy - radius; iy <= cy + radius; iy += 1) {
					// Only the shell is new; the interior was scanned at half radius.
					if (
						radius > 1 &&
						Math.abs(ix - cx) < radius &&
						Math.abs(iy - cy) < radius
					)
						continue;
					const bucket = this.#cells.get(`${ix},${iy}`);
					if (bucket === undefined) continue;
					for (const [a, b] of bucket) best = Math.min(best, distanceToSegment(point, a, b));
				}
			}
			// A cell with index distance radius + 1 or more is at least radius·cell away.
			if (best <= radius * this.#cell) return best;
		}
		for (const [a, b] of this.#segments) best = Math.min(best, distanceToSegment(point, a, b));
		return best;
	}
}

function dedupe(values: readonly number[], epsilon = 1e-9): number[] {
	const sorted = [...values].sort((left, right) => left - right);
	const unique: number[] = [];
	for (const value of sorted) {
		if (unique.length === 0 || value - unique[unique.length - 1]! > epsilon) unique.push(value);
	}
	return unique;
}

/**
 * Parameters where a segment meets the boundary of the other filled set,
 * including collinear boundary endpoints. Membership is constant on each open
 * interval between them.
 */
function boundaryParameters(start: Point, end: Point, rings: readonly Ring[]): number[] {
	const values: number[] = [0, 1];
	const dx = end[0] - start[0];
	const dy = end[1] - start[1];
	const lengthSquared = dx * dx + dy * dy;
	if (!(lengthSquared > 0)) return values;
	for (const ring of rings) {
		for (let index = 0; index < ring.length; index += 1) {
			const a = ring[index]!;
			const b = ring[(index + 1) % ring.length]!;
			const ex = b[0] - a[0];
			const ey = b[1] - a[1];
			const denominator = dx * ey - dy * ex;
			if (Math.abs(denominator) <= 1e-14) {
				// Collinear: the boundary's own endpoints can change membership.
				if (Math.abs((a[0] - start[0]) * dy - (a[1] - start[1]) * dx) > 1e-9) continue;
				for (const point of [a, b]) {
					const amount =
						((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lengthSquared;
					if (amount >= -1e-12 && amount <= 1 + 1e-12)
						values.push(Math.max(0, Math.min(1, amount)));
				}
				continue;
			}
			const relativeX = a[0] - start[0];
			const relativeY = a[1] - start[1];
			const amount = (relativeX * ey - relativeY * ex) / denominator;
			const alongEdge = (relativeX * dy - relativeY * dx) / denominator;
			if (amount < -1e-12 || amount > 1 + 1e-12) continue;
			if (alongEdge < -1e-12 || alongEdge > 1 + 1e-12) continue;
			values.push(Math.max(0, Math.min(1, amount)));
		}
	}
	return dedupe(values);
}

export type Certification = {
	readonly within: boolean;
	/** Certified upper bound on the directed Hausdorff distance. */
	readonly bound: number;
	readonly samples: number;
	readonly witness: Point | null;
};

/** Subdivision stops below this length; the accumulated bound is then final. */
const MIN_SPLIT_METERS = 1e-7;
const MAX_SAMPLES = 4_000_000;

/**
 * One certified direction: every point of `a`'s boundary is within `tolerance`
 * of `b`'s filled region. Interior points inherit the bound because an extra
 * interior region is enclosed by `a`'s boundary, which is checked.
 */
export function certifyWithin(
	a: readonly Ring[],
	b: readonly Ring[],
	tolerance: number,
): Certification {
	const grid = new BoundaryGrid(b);
	let worst = 0;
	let samples = 0;
	let witness: Point | null = null;
	let failed = false;

	const boundSegment = (start: Point, end: Point): void => {
		const stack: Array<readonly [Point, Point]> = [[start, end]];
		while (stack.length > 0) {
			const [p, q] = stack.pop()!;
			const dp = distanceToRegion(p, b);
			const dq = distanceToRegion(q, b);
			samples += 2;
			if (samples > MAX_SAMPLES) {
				failed = true;
				witness = p;
				return;
			}
			if (dp > tolerance || dq > tolerance) {
				failed = true;
				witness = dp > tolerance ? p : q;
				return;
			}
			const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
			const bound = Math.max(dp, dq) + length / 2;
			if (bound <= tolerance) {
				worst = Math.max(worst, Math.max(dp, dq));
				continue;
			}
			if (length <= MIN_SPLIT_METERS) {
				failed = true;
				witness = p;
				return;
			}
			const middle: Point = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
			stack.push([p, middle], [middle, q]);
		}
	};

	for (const ring of a) {
		for (let index = 0; index < ring.length && !failed; index += 1) {
			const start = ring[index]!;
			const end = ring[(index + 1) % ring.length]!;
			const values = boundaryParameters(start, end, b);
			for (let part = 0; part + 1 < values.length && !failed; part += 1) {
				const t0 = values[part]!;
				const t1 = values[part + 1]!;
				if (!(t1 - t0 > 1e-12)) continue;
				const at = (t: number): Point => [
					start[0] + (end[0] - start[0]) * t,
					start[1] + (end[1] - start[1]) * t,
				];
				const p = at(t0);
				const q = at(t1);
				const middle = at((t0 + t1) / 2);
				// The interval has no boundary crossing; if its middle is material the
				// whole open interval is material and its distance is exactly zero.
				if (insideUnion(middle, b)) continue;
				boundSegment(p, q);
			}
		}
	}
	return { within: !failed, bound: failed ? Infinity : worst, samples, witness };
}

/**
 * The area of the symmetric difference, integrated exactly on vertical slabs.
 *
 * Slabs break at every vertex of either set and every proper cross-set edge
 * intersection. Inside a slab the two interval sets are affine, so their
 * symmetric-difference length is affine and the midpoint rule is exact.
 */
export function symmetricDifferenceArea(a: readonly Ring[], b: readonly Ring[]): number {
	const verticals: number[] = [];
	for (const ring of [...a, ...b]) for (const [, y] of ring) verticals.push(y);
	const edges = (rings: readonly Ring[]): Array<readonly [Point, Point]> =>
		rings.flatMap((ring) =>
			ring.map((point, index) => [point, ring[(index + 1) % ring.length]!] as const),
		);
	const aEdges = edges(a);
	const bEdges = edges(b);
	for (const [p, q] of aEdges) {
		const rx = q[0] - p[0];
		const ry = q[1] - p[1];
		for (const [s, t] of bEdges) {
			const sx = t[0] - s[0];
			const sy = t[1] - s[1];
			const denominator = rx * sy - ry * sx;
			if (Math.abs(denominator) <= 1e-14) continue;
			const amount = ((s[0] - p[0]) * sy - (s[1] - p[1]) * sx) / denominator;
			const along = ((s[0] - p[0]) * ry - (s[1] - p[1]) * rx) / denominator;
			if (amount < -1e-9 || amount > 1 + 1e-9) continue;
			if (along < -1e-9 || along > 1 + 1e-9) continue;
			verticals.push(p[1] + ry * amount);
		}
	}
	const levels = dedupe(verticals, 1e-10);
	let area = 0;
	for (let index = 0; index + 1 < levels.length; index += 1) {
		const low = levels[index]!;
		const high = levels[index + 1]!;
		const height = high - low;
		if (!(height > 1e-12)) continue;
		const middle = (low + high) / 2;
		const left = intervalsAt(a, middle);
		const right = intervalsAt(b, middle);
		area += height * differenceLength(left, right);
	}
	return area;
}

/**
 * Material intervals of a filled polygon set at one scanline.
 *
 * Crossings from **all** rings are sorted together and paired, the even-odd
 * rule. That is what makes an Opening's cap hole a hole: its two crossings sit
 * inside the outer ring's interval and split it. Sorting each ring separately
 * and unioning the results would fill every hole.
 */
export function intervalsAt(rings: readonly Ring[], y: number): Array<readonly [number, number]> {
	const crossings: number[] = [];
	for (const ring of rings) {
		for (let index = 0; index < ring.length; index += 1) {
			const a = ring[index]!;
			const b = ring[(index + 1) % ring.length]!;
			if (a[1] > y !== b[1] > y) {
				crossings.push(a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]));
			}
		}
	}
	crossings.sort((left, right) => left - right);
	const intervals: Array<readonly [number, number]> = [];
	for (let index = 0; index + 1 < crossings.length; index += 2) {
		if (crossings[index + 1]! - crossings[index]! > 1e-12) {
			intervals.push([crossings[index]!, crossings[index + 1]!]);
		}
	}
	return intervals;
}

function differenceLength(
	left: ReadonlyArray<readonly [number, number]>,
	right: ReadonlyArray<readonly [number, number]>,
): number {
	const measure = (from: ReadonlyArray<readonly [number, number]>, subtract: ReadonlyArray<readonly [number, number]>) => {
		let total = 0;
		for (const [start, end] of from) {
			let cursor = start;
			for (const [holeStart, holeEnd] of subtract) {
				if (holeEnd <= cursor) continue;
				if (holeStart >= end) break;
				if (holeStart > cursor) total += Math.min(holeStart, end) - cursor;
				cursor = Math.max(cursor, holeEnd);
				if (cursor >= end) break;
			}
			if (cursor < end) total += end - cursor;
		}
		return total;
	};
	return measure(left, right) + measure(right, left);
}

/** Total filled area of arbitrary rings (union, not XOR). */
export function unionArea(rings: readonly Ring[]): number {
	const verticals: number[] = [];
	for (const ring of rings) for (const [, y] of ring) verticals.push(y);
	const levels = dedupe(verticals, 1e-10);
	let area = 0;
	for (let index = 0; index + 1 < levels.length; index += 1) {
		const height = levels[index + 1]! - levels[index]!;
		if (!(height > 1e-12)) continue;
		const middle = (levels[index]! + levels[index + 1]!) / 2;
		const intervals = intervalsAt(rings, middle);
		area += height * intervals.reduce((sum, [start, end]) => sum + end - start, 0);
	}
	return area;
}

/** True when no two non-adjacent edges of the ring cross properly. */
export function ringIsSimple(ring: Ring): boolean {
	for (let i = 0; i < ring.length; i += 1) {
		const a = ring[i]!;
		const b = ring[(i + 1) % ring.length]!;
		for (let j = i + 2; j < ring.length; j += 1) {
			if (i === 0 && j === ring.length - 1) continue;
			const c = ring[j]!;
			const d = ring[(j + 1) % ring.length]!;
			const rx = b[0] - a[0];
			const ry = b[1] - a[1];
			const sx = d[0] - c[0];
			const sy = d[1] - c[1];
			const denominator = rx * sy - ry * sx;
			if (Math.abs(denominator) <= 1e-14) continue;
			const amount = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / denominator;
			const along = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / denominator;
			if (amount > 1e-9 && amount < 1 - 1e-9 && along > 1e-9 && along < 1 - 1e-9) return false;
		}
	}
	return true;
}
