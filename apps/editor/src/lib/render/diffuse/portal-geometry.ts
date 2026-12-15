import type { Vec3 } from '../atmosphere/types';
import type { OpticalAperture } from '../optics/types';
import type {
	PortalCell,
	PortalEntry,
	PortalHit,
	PortalResolution,
	PortalSegment,
} from './portal-types';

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

export function cellsOf(aperture: OpticalAperture, resolution: PortalResolution) {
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

export function cellIndex(entry: PortalEntry, x: number, y: number): number {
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
export function sampleCell(cell: PortalCell, u0: number, u1: number, u2: number) {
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

export function finalizeEntry(
	entry: Omit<PortalEntry, 'probability' | 'cdf'> & {
		measured: [Float64Array, Float64Array];
		samples: [Uint32Array, Uint32Array];
	},
): PortalEntry {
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
	return { ...entry, probability, cdf };
}
