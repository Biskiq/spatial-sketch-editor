/**
 * Mount coverage certification for the one geometric authority.
 *
 * Facets are projected into the mount frame, clipped to the contact
 * rectangle, checked for normal agreement and depth, and swept in vertical
 * slabs. A region that fails any step is a typed refusal; no tolerance is
 * relaxed to admit a candidate.
 */
import type { LayoutVec2 } from '../coordinates';
import {
	MOUNT_CERTIFICATION,
	type MountBasis,
	type MountFacet,
	type MountFootprint,
	type MountFrame,
	type MountVec3,
} from './mount';

type Projected = { readonly u: number; readonly v: number; readonly depth: number };

const add = (a: MountVec3, b: MountVec3): MountVec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: MountVec3, b: MountVec3): MountVec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: MountVec3, k: number): MountVec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: MountVec3, b: MountVec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function normalize(a: MountVec3): MountVec3 | null {
	const size = Math.hypot(a[0], a[1], a[2]);
	if (!(size > 0) || !Number.isFinite(size)) return null;
	return [a[0] / size, a[1] / size, a[2] / size];
}
function finite(point: MountVec3): boolean {
	return point.every(Number.isFinite);
}

const CLIP_EPSILON = MOUNT_CERTIFICATION.arithmeticMeters;
const AREA_EPSILON = MOUNT_CERTIFICATION.areaMeters2;

/** Sutherland–Hodgman against the contact rectangle, preserving the polygon. */
function clipToRectangle(
	vertices: readonly Projected[],
	minimum: LayoutVec2,
	maximum: LayoutVec2,
): Projected[] {
	let polygon = [...vertices];
	const edges: readonly {
		readonly inside: (vertex: Projected) => boolean;
		readonly intersect: (a: Projected, b: Projected) => Projected;
	}[] = [
		{
			inside: (vertex) => vertex.u >= minimum[0] - CLIP_EPSILON,
			intersect: (a, b) => interpolate(a, b, 'u', minimum[0]),
		},
		{
			inside: (vertex) => vertex.u <= maximum[0] + CLIP_EPSILON,
			intersect: (a, b) => interpolate(a, b, 'u', maximum[0]),
		},
		{
			inside: (vertex) => vertex.v >= minimum[1] - CLIP_EPSILON,
			intersect: (a, b) => interpolate(a, b, 'v', minimum[1]),
		},
		{
			inside: (vertex) => vertex.v <= maximum[1] + CLIP_EPSILON,
			intersect: (a, b) => interpolate(a, b, 'v', maximum[1]),
		},
	];
	for (const edge of edges) {
		if (polygon.length === 0) return [];
		const clipped: Projected[] = [];
		for (let index = 0; index < polygon.length; index += 1) {
			const current = polygon[index]!;
			const previous = polygon[(index + polygon.length - 1) % polygon.length]!;
			const currentInside = edge.inside(current);
			const previousInside = edge.inside(previous);
			if (currentInside) {
				if (!previousInside) clipped.push(edge.intersect(previous, current));
				clipped.push(current);
			} else if (previousInside) {
				clipped.push(edge.intersect(previous, current));
			}
		}
		polygon = clipped;
	}
	return polygon;
}

function interpolate(a: Projected, b: Projected, axis: 'u' | 'v', value: number): Projected {
	const from = a[axis];
	const to = b[axis];
	const span = to - from;
	const t = Math.abs(span) <= CLIP_EPSILON ? 0 : (value - from) / span;
	return {
		u: a.u + (b.u - a.u) * t,
		v: a.v + (b.v - a.v) * t,
		depth: a.depth + (b.depth - a.depth) * t,
	};
}

function polygonArea(vertices: readonly Projected[]): number {
	let twice = 0;
	for (let index = 0; index < vertices.length; index += 1) {
		const current = vertices[index]!;
		const next = vertices[(index + 1) % vertices.length]!;
		twice += current.u * next.v - next.u * current.v;
	}
	return Math.abs(twice) / 2;
}

/** The interval a clipped convex piece occupies at one u station. */
function intervalAt(vertices: readonly Projected[], u: number): [number, number] | null {
	const values: number[] = [];
	for (let index = 0; index < vertices.length; index += 1) {
		const a = vertices[index]!;
		const b = vertices[(index + 1) % vertices.length]!;
		if ((a.u <= u && b.u >= u) || (b.u <= u && a.u >= u)) {
			const span = b.u - a.u;
			const t = Math.abs(span) <= CLIP_EPSILON ? 0 : (u - a.u) / span;
			values.push(a.v + (b.v - a.v) * t);
		}
	}
	if (values.length < 2) return null;
	return [Math.min(...values), Math.max(...values)];
}

function uniqueSorted(values: readonly number[]): number[] {
	const sorted = [...values].sort((left, right) => left - right);
	const unique: number[] = [];
	for (const value of sorted) {
		if (unique.length === 0 || Math.abs(value - unique[unique.length - 1]!) > CLIP_EPSILON) {
			unique.push(value);
		}
	}
	return unique;
}

/**
 * Every u at which the covered set can change.
 *
 * Rectangle sides, every clipped vertex and every intersection of a nonparallel
 * projected edge with another one (inside one piece or between two pieces). A
 * narrow gap that starts between two vertices must not slip through, so
 * cross-piece crossings are split points too.
 */
function coverageStations(
	pieces: readonly (readonly Projected[])[],
	minimum: LayoutVec2,
	maximum: LayoutVec2,
): number[] {
	const stations: number[] = [minimum[0], maximum[0]];
	const clamp = (value: number): number => Math.min(maximum[0], Math.max(minimum[0], value));
	for (const piece of pieces) for (const vertex of piece) stations.push(clamp(vertex.u));
	for (let first = 0; first < pieces.length; first += 1) {
		const a = pieces[first]!;
		for (let second = first; second < pieces.length; second += 1) {
			const b = pieces[second]!;
			for (let index = 0; index < a.length; index += 1) {
				const a0 = a[index]!;
				const a1 = a[(index + 1) % a.length]!;
				for (let other = 0; other < b.length; other += 1) {
					if (first === second && other === index) continue;
					if (first === second && other === (index + 1) % b.length) continue;
					const b0 = b[other]!;
					const b1 = b[(other + 1) % b.length]!;
					const ru = a1.u - a0.u;
					const rv = a1.v - a0.v;
					const su = b1.u - b0.u;
					const sv = b1.v - b0.v;
					const denominator = ru * sv - rv * su;
					if (Math.abs(denominator) <= AREA_EPSILON) continue;
					const t = ((b0.u - a0.u) * sv - (b0.v - a0.v) * su) / denominator;
					const s = ((b0.u - a0.u) * rv - (b0.v - a0.v) * ru) / denominator;
					if (t < 0 || t > 1 || s < 0 || s > 1) continue;
					const u = a0.u + ru * t;
					if (u > minimum[0] && u < maximum[0]) stations.push(u);
				}
			}
		}
	}
	return uniqueSorted(stations);
}

// ---------------------------------------------------------------------------
// Footprint certification
// ---------------------------------------------------------------------------

export type MountCoverageRefusalCode =
	| 'invalid-footprint'
	| 'missing-host'
	| 'ambiguous-host'
	| 'host-does-not-cover'
	| 'enclosed-hole'
	| 'narrow-gap'
	| 'incomplete-coverage'
	| 'overlapping-interior'
	| 'sloped-host'
	| 'folded-surface'
	| 'wrong-normal'
	| 'excess-depth';

export type MountCoverageVerdict =
	| {
			readonly kind: 'certified';
			readonly basis: MountBasis;
			readonly surface: string;
			/** Deepest signed depth of the certified host facets, in metres. */
			readonly contactMinY: number;
			/** Projected area of the certified contact, in square metres. */
			readonly coverageMeters2: number;
			/** Distinct compiled facets that cover the footprint. */
			readonly witnessCount: number;
	  }
	| {
			readonly kind: 'refused';
			readonly code: MountCoverageRefusalCode;
			readonly message: string;
			readonly at: MountVec3 | null;
			readonly surface: string;
	  };

type Candidate = {
	readonly facet: MountFacet;
	readonly polygon: Projected[];
	readonly depths: readonly [number, number];
};

function refusal(
	frame: MountFrame,
	code: MountCoverageRefusalCode,
	message: string,
	at: MountVec3 | null,
): MountCoverageVerdict {
	return { kind: 'refused', code, message, at, surface: frame.surface };
}

/**
 * Certify one mount footprint against the compiled facets of its host.
 *
 * `facets` must already be the facets of the host the frame belongs to: the
 * certified contact is exactly their union, never whatever else in the World
 * happens to share the plane. The expanded rectangle is only the contact
 * rectangle; it is never a coverage claim.
 */
export function certifyMountFootprint(input: {
	readonly frame: MountFrame;
	readonly footprint: MountFootprint;
	readonly facets: readonly MountFacet[];
}): MountCoverageVerdict {
	const { frame, footprint } = input;
	const outline = footprint.outline;
	if (
		outline.length < 3 ||
		outline.some((point) => !Number.isFinite(point[0]) || !Number.isFinite(point[1]))
	) {
		return refusal(
			frame,
			'invalid-footprint',
			'A mount footprint needs a finite polygon of at least three points.',
			null,
		);
	}
	let minimum: LayoutVec2 = [Infinity, Infinity];
	let maximum: LayoutVec2 = [-Infinity, -Infinity];
	for (const point of outline) {
		minimum = [Math.min(minimum[0], point[0]), Math.min(minimum[1], point[1])];
		maximum = [Math.max(maximum[0], point[0]), Math.max(maximum[1], point[1])];
	}
	const area = polygonArea(outline.map(([u, v]) => ({ u, v, depth: 0 })));
	if (area <= AREA_EPSILON) {
		return refusal(frame, 'invalid-footprint', 'The mount footprint encloses no area.', null);
	}
	// The footprint's own rectangle is the coverage claim; the expanded
	// rectangle is only the contact rectangle of the certification.
	const footprintMin: LayoutVec2 = [minimum[0], minimum[1]];
	const footprintMax: LayoutVec2 = [maximum[0], maximum[1]];
	minimum = [
		minimum[0] - MOUNT_CERTIFICATION.marginMeters,
		minimum[1] - MOUNT_CERTIFICATION.marginMeters,
	];
	maximum = [
		maximum[0] + MOUNT_CERTIFICATION.marginMeters,
		maximum[1] + MOUNT_CERTIFICATION.marginMeters,
	];

	const candidates: Candidate[] = [];
	for (const facet of input.facets) {
		if (facet.polygon.length < 3) continue;
		// Contact-prism AABB: a facet that cannot reach the expanded contact
		// rectangle never needs clipping.
		const vertices: Projected[] = [];
		let uMin = Infinity;
		let uMax = -Infinity;
		let vMin = Infinity;
		let vMax = -Infinity;
		let usable = true;
		for (const vertex of facet.polygon) {
			const relative = sub(vertex, frame.origin);
			if (!finite(relative)) {
				usable = false;
				break;
			}
			const u = dot(relative, frame.tangent);
			const v = dot(relative, frame.up);
			vertices.push({ u, v, depth: dot(relative, frame.normal) });
			uMin = Math.min(uMin, u);
			uMax = Math.max(uMax, u);
			vMin = Math.min(vMin, v);
			vMax = Math.max(vMax, v);
		}
		if (!usable) continue;
		if (uMax < minimum[0] || uMin > maximum[0] || vMax < minimum[1] || vMin > maximum[1]) {
			continue;
		}
		const clipped = clipToRectangle(vertices, minimum, maximum);
		// Screen zero projected area before normals: a vertical lintel, sill,
		// reveal or cap projects to a line and is ignored, not refused as a
		// foreign plane. Depth stays affine under clipping, so clipped vertex
		// extrema bound every interior depth of the contact.
		if (polygonArea(clipped) <= AREA_EPSILON) continue;
		let [depthLow, depthHigh] = [Infinity, -Infinity];
		for (const vertex of clipped) {
			depthLow = Math.min(depthLow, vertex.depth);
			depthHigh = Math.max(depthHigh, vertex.depth);
		}
		if (!Number.isFinite(depthLow) || !Number.isFinite(depthHigh)) continue;
		// A sloped or gabled patch is not a host plane at all, so the kind is
		// what refuses, before any depth tolerance is read: its elevation spread
		// is a consequence, never the reason.
		if (facet.sloped === true) {
			return refusal(
				frame,
				'sloped-host',
				`Facet "${facet.surface}" is a sloped or gabled patch; an upright mount cannot rest on it.`,
				facet.polygon[0] ?? null,
			);
		}
		// Facets wholly disjoint from the ±10 mm contact slab are ignored; a
		// facet that only partly reaches it is a body in front of the plane.
		if (depthHigh < -MOUNT_CERTIFICATION.depthMeters) continue;
		if (depthLow > MOUNT_CERTIFICATION.depthMeters) continue;
		if (
			depthLow < -MOUNT_CERTIFICATION.depthMeters ||
			depthHigh > MOUNT_CERTIFICATION.depthMeters
		) {
			return refusal(
				frame,
				'excess-depth',
				`Facet "${facet.surface}" crosses the mount plane by more than ${MOUNT_CERTIFICATION.depthMeters} m (${depthLow} m to ${depthHigh} m).`,
				facet.polygon[0] ?? null,
			);
		}
		const normal = normalize(facet.normal);
		if (normal === null) continue;
		const agreement = dot(normal, frame.normal);
		if (agreement < MOUNT_CERTIFICATION.normalCosine) {
			if (agreement < 0) {
				return refusal(
					frame,
					'folded-surface',
					`Facet "${facet.surface}" is folded against the mount plane.`,
					facet.polygon[0] ?? null,
				);
			}
			return refusal(
				frame,
				'wrong-normal',
				`Facet "${facet.surface}" is ${(Math.acos(Math.min(1, agreement)) * 180) / Math.PI}° from the mount normal; only 5° is admitted.`,
				facet.polygon[0] ?? null,
			);
		}
		candidates.push({
			facet,
			polygon: clipped,
			depths: [depthLow, depthHigh],
		});
	}

	if (candidates.length === 0) {
		return refusal(
			frame,
			'host-does-not-cover',
			`No compiled facet of "${frame.surface}" covers the mount footprint.`,
			frame.origin,
		);
	}

	// Sweep vertical slabs across the footprint. A slab midpoint orders the
	// facets' Y intervals deterministically, and every depth is affine inside
	// it, so this proves coverage, enclosed holes, narrow gaps and multiply
	// covered interiors even when all four corners and the centre are covered.
	// Stations sweep the *footprint* rectangle, not the expanded contact
	// rectangle: the 1 µm margin is contact slack, never a claim that the host
	// covers space outside the fixture.
	const stations = coverageStations(
		candidates.map((candidate) => candidate.polygon),
		footprintMin,
		footprintMax,
	);
	for (let index = 1; index < stations.length; index += 1) {
		const from = stations[index - 1]!;
		const to = stations[index]!;
		if (to - from <= CLIP_EPSILON) continue;
		// The contact rectangle's own 1 µm margin is not a coverage claim.
		const overlapFrom = Math.max(from, footprintMin[0]);
		const overlapTo = Math.min(to, footprintMax[0]);
		if (overlapTo - overlapFrom <= CLIP_EPSILON) continue;
		const u = (overlapFrom + overlapTo) / 2;
		const intervals = slabIntervals(candidates, u, u);
		// Multiply covered interiors: two compiled facets may share a seam, but
		// they cannot both claim a nonzero area of the same contact.
		const overlapRefusal = overlappingInteriorRefusal(frame, intervals, u);
		if (overlapRefusal !== null) return overlapRefusal;
		// Check limiting interval endpoints at both slab edges (overlapFrom⁺ and overlapTo⁻)
		// for interior overlaps before classifying any uncovered gaps.
		for (const limitX of [overlapFrom, overlapTo]) {
			const limitIntervals = slabIntervals(candidates, u, limitX);
			const limitOverlap = overlappingInteriorRefusal(frame, limitIntervals, limitX);
			if (limitOverlap !== null) return limitOverlap;
		}
		const gaps = uncoveredIntervals(intervals, footprintMin[1], footprintMax[1]);
		if (gaps.length === 0) {
			for (const limitX of [overlapFrom, overlapTo]) {
				const limitIntervals = slabIntervals(candidates, u, limitX);
				if (uncoveredIntervals(limitIntervals, footprintMin[1], footprintMax[1]).length > 0) {
					return refusal(
						frame,
						'incomplete-coverage',
						`The host leaves a limiting-endpoint gap at ${limitX} m.`,
						add(frame.origin, scale(frame.tangent, limitX)),
					);
				}
			}
		}
		for (const gap of gaps) {
			const at = add(frame.origin, add(scale(frame.tangent, u), scale(frame.up, gap.lo)));
			// A slit is classified by its structure, never by a width threshold
			// borrowed from another quantity: it must span the footprint height,
			// and both limiting slabs must cover that height. That is the
			// "limiting interval endpoints at both slab edges" reading.
			const spansHeight =
				gap.lo <= footprintMin[1] + CLIP_EPSILON && gap.hi >= footprintMax[1] - CLIP_EPSILON;
			if (
				spansHeight &&
				uncoveredIntervals(coverageIntervals(candidates, from), footprintMin[1], footprintMax[1])
					.length === 0 &&
				uncoveredIntervals(coverageIntervals(candidates, to), footprintMin[1], footprintMax[1])
					.length === 0
			) {
				return refusal(
					frame,
					'narrow-gap',
					`The host leaves a ${to - from} m slit between facet bands inside the mount footprint at ${u} m.`,
					at,
				);
			}
			// A gap that reaches the footprint boundary is an incursion: the
			// host simply ends inside the mount.
			const boundary =
				gap.lo <= footprintMin[1] + CLIP_EPSILON || gap.hi >= footprintMax[1] - CLIP_EPSILON;
			if (boundary) {
				return refusal(
					frame,
					'incomplete-coverage',
					`The host does not cover the mount footprint from ${gap.lo} m to ${gap.hi} m at ${u} m.`,
					at,
				);
			}
			return refusal(
				frame,
				'enclosed-hole',
				`The host encloses a ${gap.hi - gap.lo} m hole inside the mount footprint at ${u} m.`,
				at,
			);
		}
	}

	// The closed host boundary at every event X must still cover the
	// footprint height: a zero-width crack or an edge incursion is refused.
	for (const station of stations) {
		if (station < footprintMin[0] - CLIP_EPSILON || station > footprintMax[0] + CLIP_EPSILON) {
			continue;
		}
		const intervals = coverageIntervals(candidates, station);
		if (uncoveredIntervals(intervals, footprintMin[1], footprintMax[1]).length > 0) {
			return refusal(
				frame,
				'incomplete-coverage',
				`The host does not meet the mount boundary at ${station} m.`,
				add(frame.origin, scale(frame.tangent, station)),
			);
		}
	}

	let contactMinY = -Infinity;
	for (const candidate of candidates) {
		contactMinY = Math.max(contactMinY, candidate.depths[0]);
	}
	return {
		kind: 'certified',
		basis: frame.basis,
		surface: frame.surface,
		contactMinY: Number.isFinite(contactMinY) ? contactMinY : 0,
		coverageMeters2: area,
		witnessCount: candidates.length,
	};
}

type Interval = { readonly lo: number; readonly hi: number };

/** The frame-local Y intervals of every compiled facet at one X station. */
function coverageIntervals(candidates: readonly Candidate[], u: number): Interval[] {
	const intervals: Interval[] = [];
	for (const candidate of candidates) {
		const interval = intervalAt(candidate.polygon, u);
		if (interval !== null) intervals.push({ lo: interval[0], hi: interval[1] });
	}
	return intervals;
}

/**
 * The frame-local Y interval of one clipped piece across an open slab,
 * evaluated at `atX` (`u`, `overlapFrom⁺`, or `overlapTo⁻`) using only the
 * edges that strictly straddle the slab midpoint `u`.
 */
function slabIntervalAt(
	vertices: readonly Projected[],
	slabMidU: number,
	atX: number,
): [number, number] | null {
	const values: number[] = [];
	for (let index = 0; index < vertices.length; index += 1) {
		const a = vertices[index]!;
		const b = vertices[(index + 1) % vertices.length]!;
		if ((a.u < slabMidU && b.u > slabMidU) || (b.u < slabMidU && a.u > slabMidU)) {
			const span = b.u - a.u;
			const t = (atX - a.u) / span;
			values.push(a.v + (b.v - a.v) * t);
		}
	}
	if (values.length < 2) return null;
	return [Math.min(...values), Math.max(...values)];
}

function slabIntervals(
	candidates: readonly Candidate[],
	slabMidU: number,
	atX: number,
): Interval[] {
	const intervals: Interval[] = [];
	for (const candidate of candidates) {
		const interval = slabIntervalAt(candidate.polygon, slabMidU, atX);
		if (interval !== null) intervals.push({ lo: interval[0], hi: interval[1] });
	}
	return intervals;
}

function overlappingInteriorRefusal(
	frame: MountFrame,
	intervals: readonly Interval[],
	u: number,
): MountCoverageVerdict | null {
	for (let first = 0; first < intervals.length; first += 1) {
		for (let second = first + 1; second < intervals.length; second += 1) {
			const overlap =
				Math.min(intervals[first]!.hi, intervals[second]!.hi) -
				Math.max(intervals[first]!.lo, intervals[second]!.lo);
			if (overlap <= CLIP_EPSILON) continue;
			return refusal(
				frame,
				'overlapping-interior',
				`Two compiled facets claim a ${overlap} m overlap of the same contact at ${u} m.`,
				add(
					frame.origin,
					add(
						scale(frame.tangent, u),
						scale(frame.up, Math.max(intervals[first]!.lo, intervals[second]!.lo)),
					),
				),
			);
		}
	}
	return null;
}

/** The Y intervals a union of compiled facets leaves uncovered. */
function uncoveredIntervals(
	intervals: readonly Interval[],
	vMin: number,
	vMax: number,
): Interval[] {
	let coveredTo = vMin;
	const gaps: Interval[] = [];
	for (const interval of [...intervals].sort((left, right) => left.lo - right.lo)) {
		if (interval.hi <= coveredTo + CLIP_EPSILON) continue;
		if (interval.lo > coveredTo + CLIP_EPSILON) {
			gaps.push({ lo: coveredTo, hi: interval.lo });
		}
		coveredTo = Math.max(coveredTo, interval.hi);
	}
	if (coveredTo < vMax - CLIP_EPSILON) gaps.push({ lo: coveredTo, hi: vMax });
	return gaps;
}
