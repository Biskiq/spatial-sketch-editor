/**
 * Deterministic geometric helpers for `revolveProfile`:
 * - Exact horizontal-axis Plan footprint via piecewise-linear upper envelope.
 * - Exact metric circumferential arclength (Simpson's rule on scaled ellipse)
 *   and per-step meridian arclength under nonuniform radial scaling.
 * - Closed 2-manifold edge and vertex-link verification.
 */
import { GeometryCoreError } from './errors';
import type { FormBounds } from './extrude';

export type RevolveAxis = 'x' | 'y' | 'z';

const RADIUS_EPSILON = 1e-9;

export function normZero(v: number): number {
	return Object.is(v, -0) ? 0 : v;
}

/** Deterministic `(cos, sin)` via quadrant reduction and Taylor series (`+ - * /` only). */
export function cosSinDeterministic(radians: number): readonly [number, number] {
	const halfPi = Math.PI * 0.5;
	const q = Math.round(radians / halfPi);
	const x = radians - q * halfPi;
	const x2 = x * x;
	const cosX =
		1 -
		x2 *
			(0.5 -
				x2 * (1 / 24 - x2 * (1 / 720 - x2 * (1 / 40320 - x2 * (1 / 3628800 - x2 / 479001600)))));
	const sinX =
		x *
		(1 -
			x2 *
				(1 / 6 -
					x2 *
						(1 / 120 -
							x2 * (1 / 5040 - x2 * (1 / 362880 - x2 * (1 / 39916800 - x2 / 6227020800))))));
	const quad = ((q % 4) + 4) % 4;
	if (quad === 0) return [cosX, sinX];
	if (quad === 1) return [normZero(-sinX), cosX];
	if (quad === 2) return [normZero(-cosX), normZero(-sinX)];
	return [sinX, normZero(-cosX)];
}

export function computeUnitCircumference(
	table: readonly (readonly [number, number])[],
	radialScaleA: number,
	radialScaleB: number,
): Float64Array {
	const n = table.length;
	const dTheta = (2 * Math.PI) / n;
	const [cosHalf, sinHalf] = cosSinDeterministic(dTheta * 0.5);
	const speed = (c: number, s: number): number => {
		const dx = -radialScaleA * s;
		const dy = radialScaleB * c;
		return Math.sqrt(dx * dx + dy * dy);
	};
	const out = new Float64Array(n + 1);
	for (let step = 0; step < n; step += 1) {
		const [c0, s0] = table[step]!;
		const [c1, s1] = table[(step + 1) % n]!;
		const cMid = c0 * cosHalf - s0 * sinHalf;
		const sMid = s0 * cosHalf + c0 * sinHalf;
		const ds = (dTheta / 6) * (speed(c0, s0) + 4 * speed(cMid, sMid) + speed(c1, s1));
		out[step + 1] = out[step]! + ds;
	}
	return out;
}

export function computeStepMeridianArclengths(
	radii: Float64Array,
	heights: Float64Array,
	count: number,
	table: readonly (readonly [number, number])[],
	radialScaleA: number,
	radialScaleB: number,
	axialScale: number,
): readonly Float64Array[] {
	const result: Float64Array[] = new Array(table.length);
	for (let step = 0; step < table.length; step += 1) {
		const [c, s] = table[step]!;
		const sx = c * radialScaleA;
		const sy = s * radialScaleB;
		const radialScale = Math.sqrt(sx * sx + sy * sy);
		const arc = new Float64Array(count + 1);
		for (let i = 1; i < count; i += 1) {
			const dr = (radii[i]! - radii[i - 1]!) * radialScale;
			const dh = (heights[i]! - heights[i - 1]!) * axialScale;
			arc[i] = arc[i - 1]! + Math.sqrt(dr * dr + dh * dh);
		}
		const closingDr = (radii[0]! - radii[count - 1]!) * radialScale;
		const closingDh = (heights[0]! - heights[count - 1]!) * axialScale;
		arc[count] = arc[count - 1]! + Math.sqrt(closingDr * closingDr + closingDh * closingDh);
		result[step] = arc;
	}
	return result;
}

type EnvelopeSegment = {
	readonly h0: number;
	readonly r0: number;
	readonly h1: number;
	readonly r1: number;
};

/** Exact piecewise-linear upper envelope `R_max(h)` of the meridian polygon. */
function meridianUpperEnvelope(
	radii: Float64Array,
	heights: Float64Array,
	count: number,
): readonly (readonly [number, number])[] {
	const segments: EnvelopeSegment[] = [];
	const criticalH: number[] = [];
	for (let i = 0; i < count; i += 1) {
		const next = (i + 1) % count;
		const h0 = heights[i]!;
		const r0 = radii[i]!;
		const h1 = heights[next]!;
		const r1 = radii[next]!;
		criticalH.push(h0);
		if (Math.abs(h1 - h0) <= 1e-12) continue;
		if (h0 < h1) {
			segments.push({ h0, r0, h1, r1 });
		} else {
			segments.push({ h0: h1, r0: r1, h1: h0, r1: r0 });
		}
	}
	for (let i = 0; i < segments.length; i += 1) {
		const a = segments[i]!;
		const slopeA = (a.r1 - a.r0) / (a.h1 - a.h0);
		for (let j = i + 1; j < segments.length; j += 1) {
			const b = segments[j]!;
			const lo = Math.max(a.h0, b.h0);
			const hi = Math.min(a.h1, b.h1);
			if (hi - lo <= 1e-12) continue;
			const slopeB = (b.r1 - b.r0) / (b.h1 - b.h0);
			const denom = slopeA - slopeB;
			if (Math.abs(denom) <= 1e-12) continue;
			const hInt = (b.r0 - slopeB * b.h0 - (a.r0 - slopeA * a.h0)) / denom;
			if (hInt > lo + 1e-12 && hInt < hi - 1e-12) {
				criticalH.push(hInt);
			}
		}
	}
	criticalH.sort((a, b) => a - b);
	const uniqueH: number[] = [];
	for (const h of criticalH) {
		if (uniqueH.length === 0 || h - uniqueH[uniqueH.length - 1]! > 1e-12) {
			uniqueH.push(h);
		}
	}

	const raw: [number, number][] = [];
	const pushPoint = (h: number, r: number): void => {
		const prev = raw[raw.length - 1];
		if (prev !== undefined && Math.abs(prev[0] - h) <= 1e-12 && Math.abs(prev[1] - r) <= 1e-12) {
			return;
		}
		raw.push([h, r]);
	};

	for (let i = 0; i < uniqueH.length - 1; i += 1) {
		const hL = uniqueH[i]!;
		const hR = uniqueH[i + 1]!;
		const hMid = (hL + hR) * 0.5;
		let bestSeg: EnvelopeSegment | null = null;
		let bestR = -1;
		for (const seg of segments) {
			if (seg.h0 <= hMid && seg.h1 >= hMid) {
				const t = (hMid - seg.h0) / (seg.h1 - seg.h0);
				const rMid = seg.r0 + t * (seg.r1 - seg.r0);
				if (rMid > bestR) {
					bestR = rMid;
					bestSeg = seg;
				}
			}
		}
		if (bestSeg === null) continue;
		const tL = (hL - bestSeg.h0) / (bestSeg.h1 - bestSeg.h0);
		const tR = (hR - bestSeg.h0) / (bestSeg.h1 - bestSeg.h0);
		const rL = Math.max(0, bestSeg.r0 + tL * (bestSeg.r1 - bestSeg.r0));
		const rR = Math.max(0, bestSeg.r0 + tR * (bestSeg.r1 - bestSeg.r0));
		pushPoint(hL, rL);
		pushPoint(hR, rR);
	}

	const simplified: [number, number][] = [];
	for (const pt of raw) {
		while (simplified.length >= 2) {
			const a = simplified[simplified.length - 2]!;
			const b = simplified[simplified.length - 1]!;
			const cross = (b[0] - a[0]) * (pt[1] - a[1]) - (b[1] - a[1]) * (pt[0] - a[0]);
			if (Math.abs(cross) <= 1e-12) {
				simplified.pop();
			} else {
				break;
			}
		}
		simplified.push(pt);
	}
	return simplified;
}

export function revolveFootprint(
	axis: RevolveAxis,
	radii: Float64Array,
	heights: Float64Array,
	count: number,
	maxR: number,
	scale: readonly [number, number, number],
	table: readonly (readonly [number, number])[],
): readonly (readonly [number, number])[] {
	const [scaleX, , scaleZ] = scale;
	if (axis === 'y') {
		const ring: (readonly [number, number])[] = [];
		for (let step = table.length - 1; step >= 0; step -= 1) {
			const [c, s] = table[step]!;
			ring.push([maxR * c * scaleX, -maxR * s * scaleZ]);
		}
		return ring;
	}
	const envelope = meridianUpperEnvelope(radii, heights, count);
	const ring: (readonly [number, number])[] = [];
	if (axis === 'x') {
		let maxS = 0;
		for (const [, s] of table) {
			const absS = Math.abs(s);
			if (absS > maxS) maxS = absS;
		}
		const zFactor = maxS * scaleZ;
		for (let i = 0; i < envelope.length; i += 1) {
			const [h, r] = envelope[i]!;
			ring.push([normZero(h * scaleX), normZero(-r * zFactor)]);
		}
		for (let i = envelope.length - 1; i >= 0; i -= 1) {
			const [h, r] = envelope[i]!;
			if (r <= RADIUS_EPSILON && (i === 0 || i === envelope.length - 1)) continue;
			ring.push([normZero(h * scaleX), normZero(r * zFactor)]);
		}
		return ring;
	}
	let maxC = 0;
	for (const [c] of table) {
		const absC = Math.abs(c);
		if (absC > maxC) maxC = absC;
	}
	const xFactor = maxC * scaleX;
	for (let i = 0; i < envelope.length; i += 1) {
		const [h, r] = envelope[i]!;
		ring.push([normZero(r * xFactor), normZero(h * scaleZ)]);
	}
	for (let i = envelope.length - 1; i >= 0; i -= 1) {
		const [h, r] = envelope[i]!;
		if (r <= RADIUS_EPSILON && (i === 0 || i === envelope.length - 1)) continue;
		ring.push([normZero(-r * xFactor), normZero(h * scaleZ)]);
	}
	return ring;
}

export function boundsOf(positions: readonly number[]): FormBounds {
	let minX = Infinity;
	let minY = Infinity;
	let minZ = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	let maxZ = -Infinity;
	for (let index = 0; index < positions.length; index += 3) {
		const x = positions[index]!;
		const y = positions[index + 1]!;
		const z = positions[index + 2]!;
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
		if (z < minZ) minZ = z;
		if (z > maxZ) maxZ = z;
	}
	return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

export function signedVolume(positions: readonly number[], indices: readonly number[]): number {
	let total = 0;
	for (let index = 0; index < indices.length; index += 3) {
		const a = indices[index]! * 3;
		const b = indices[index + 1]! * 3;
		const c = indices[index + 2]! * 3;
		const ax = positions[a]!;
		const ay = positions[a + 1]!;
		const az = positions[a + 2]!;
		const bx = positions[b]!;
		const by = positions[b + 1]!;
		const bz = positions[b + 2]!;
		const cx = positions[c]!;
		const cy = positions[c + 1]!;
		const cz = positions[c + 2]!;
		total += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
	}
	return total;
}

export function assertClosedManifold(
	positions: readonly number[],
	indices: readonly number[],
): void {
	const vertexCount = positions.length / 3;
	const posKey = (idx: number): string =>
		`${positions[idx * 3]}:${positions[idx * 3 + 1]}:${positions[idx * 3 + 2]}`;
	const halfEdges = new Map<string, number>();
	const vertexLinks = new Map<string, Map<string, string>>();
	const vertexIncidentCounts = new Map<string, number>();

	for (let i = 0; i < indices.length; i += 3) {
		const tri = [indices[i]!, indices[i + 1]!, indices[i + 2]!] as const;
		const keys = [posKey(tri[0]), posKey(tri[1]), posKey(tri[2])] as const;
		for (let edge = 0; edge < 3; edge += 1) {
			const u = tri[edge]!;
			const v = tri[(edge + 1) % 3]!;
			if (u < 0 || u >= vertexCount || v < 0 || v >= vertexCount || u === v) {
				throw new GeometryCoreError('Invalid triangle vertex index in revolved mesh.');
			}
			const ku = keys[edge]!;
			const kv = keys[(edge + 1) % 3]!;
			const kw = keys[(edge + 2) % 3]!;
			const forward = `${ku}->${kv}`;
			halfEdges.set(forward, (halfEdges.get(forward) ?? 0) + 1);

			let link = vertexLinks.get(ku);
			if (link === undefined) {
				link = new Map<string, string>();
				vertexLinks.set(ku, link);
			}
			if (link.has(kv)) {
				throw new GeometryCoreError(`Revolved mesh is non-manifold at vertex ${ku}.`);
			}
			link.set(kv, kw);
			vertexIncidentCounts.set(ku, (vertexIncidentCounts.get(ku) ?? 0) + 1);
		}
	}
	for (const [edge, count] of halfEdges) {
		const [a, b] = edge.split('->');
		if (count !== 1 || halfEdges.get(`${b}->${a}`) !== 1) {
			throw new GeometryCoreError(`Revolved mesh is not a closed 2-manifold at edge ${edge}.`);
		}
	}
	for (const [vertexKey, link] of vertexLinks) {
		const expected = vertexIncidentCounts.get(vertexKey)!;
		const start = link.keys().next().value;
		if (start === undefined) continue;
		let curr: string | undefined = start;
		let visited = 0;
		do {
			curr = link.get(curr);
			visited += 1;
		} while (curr !== undefined && curr !== start && visited <= expected);
		if (curr !== start || visited !== expected) {
			throw new GeometryCoreError(`Revolved mesh has a non-manifold pinch vertex at ${vertexKey}.`);
		}
	}
}
