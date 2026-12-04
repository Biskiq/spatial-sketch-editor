/**
 * Body clearance for the one geometric authority.
 *
 * The body's world X/Z footprint and vertical extents are tested against the
 * host floors, lids and ceilings with interval overlap. Only the intended canopy
 * contact may cross the host; no one-sided plane approximation is used.
 */
import type { LayoutVec2 } from '../coordinates';
import {
	MOUNT_CERTIFICATION,
	pointInsidePolygon,
	type MountFacet,
	type MountFrame,
	type MountFootprint,
	type MountVec3,
} from './mount';

const CLIP_EPSILON = MOUNT_CERTIFICATION.arithmeticMeters;
const AREA_EPSILON = MOUNT_CERTIFICATION.areaMeters2;
const sub = (a: MountVec3, b: MountVec3): MountVec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: MountVec3, b: MountVec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Body clearance
// ---------------------------------------------------------------------------

/** The body a mount must fit: conservative X/Z polygon and vertical extents. */
export type MountBody = {
	readonly footprint: readonly LayoutVec2[];
	readonly minY: number;
	readonly maxY: number;
};

export type MountClearanceRefusalCode =
	| 'invalid-body'
	| 'floor-penetration'
	| 'overhead-penetration';

export type MountClearanceVerdict =
	| { readonly kind: 'clear'; readonly witnesses: number }
	| {
			readonly kind: 'refused';
			readonly code: MountClearanceRefusalCode;
			readonly message: string;
			readonly surface: string;
			readonly at: MountVec3 | null;
	  };

/** The certified canopy contact; crossing it is the intended contact. */
export type MountContact = {
	readonly surface: string;
	readonly frame: MountFrame;
	readonly footprint: MountFootprint;
};

function boundsOf(polygon: readonly LayoutVec2[]): {
	readonly min: LayoutVec2;
	readonly max: LayoutVec2;
} {
	let min: LayoutVec2 = [Infinity, Infinity];
	let max: LayoutVec2 = [-Infinity, -Infinity];
	for (const point of polygon) {
		min = [Math.min(min[0], point[0]), Math.min(min[1], point[1])];
		max = [Math.max(max[0], point[0]), Math.max(max[1], point[1])];
	}
	return { min, max };
}

/** Twice the signed X/Z area; the sign names the polygon winding. */
function signedArea(polygon: readonly LayoutVec2[]): number {
	let area = 0;
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		area += a[0] * b[1] - b[0] * a[1];
	}
	return area;
}

/** The facet plane's elevation at an X/Z point. */
function elevationAt(facet: MountFacet, point: LayoutVec2): number {
	const normal = facet.normal;
	const anchor = facet.polygon[0]!;
	return (
		anchor[1] -
		(normal[0] * (point[0] - anchor[0]) + normal[2] * (point[1] - anchor[2])) / normal[1]
	);
}

/**
 * The facet polygon clipped to the body footprint. A floor or overhead is
 * planar, so the intersection polygon's elevations are the exact interval the
 * body overlaps; the whole facet's extrema can belong to geometry metres away.
 */
function clipFacetToFootprint(
	facet: MountFacet,
	footprint: readonly LayoutVec2[],
): readonly LayoutVec2[] {
	const subject = facet.polygon.map(([x, _y, z]): LayoutVec2 => [x, z]);
	if (signedArea(subject) < 0) subject.reverse();
	const clip = [...footprint];
	if (signedArea(clip) < 0) clip.reverse();
	let polygon = subject;
	for (let edge = 0; edge < clip.length && polygon.length > 0; edge += 1) {
		const from = clip[edge]!;
		const to = clip[(edge + 1) % clip.length]!;
		const edgeLen = Math.hypot(to[0] - from[0], to[1] - from[1]);
		if (edgeLen <= CLIP_EPSILON) continue;
		const side = (point: LayoutVec2): number =>
			((to[0] - from[0]) * (point[1] - from[1]) - (to[1] - from[1]) * (point[0] - from[0])) /
			edgeLen;
		const clipped: LayoutVec2[] = [];
		for (let index = 0; index < polygon.length; index += 1) {
			const current = polygon[index]!;
			const previous = polygon[(index + polygon.length - 1) % polygon.length]!;
			const currentSide = side(current);
			const previousSide = side(previous);
			if (currentSide >= -CLIP_EPSILON) {
				if (previousSide < -CLIP_EPSILON) {
					const t = previousSide / (previousSide - currentSide);
					clipped.push([
						previous[0] + (current[0] - previous[0]) * t,
						previous[1] + (current[1] - previous[1]) * t,
					]);
				}
				clipped.push(current);
			} else if (previousSide >= -CLIP_EPSILON) {
				const t = previousSide / (previousSide - currentSide);
				clipped.push([
					previous[0] + (current[0] - previous[0]) * t,
					previous[1] + (current[1] - previous[1]) * t,
				]);
			}
		}
		polygon = clipped;
	}
	return polygon;
}

function segmentsCross(a0: LayoutVec2, a1: LayoutVec2, b0: LayoutVec2, b1: LayoutVec2): boolean {
	const orient = (p: LayoutVec2, q: LayoutVec2, r: LayoutVec2): number =>
		(q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
	const lenA = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]);
	const lenB = Math.hypot(b1[0] - b0[0], b1[1] - b0[1]);
	if (lenA <= CLIP_EPSILON || lenB <= CLIP_EPSILON) return false;
	const tolB = CLIP_EPSILON * lenB;
	const tolA = CLIP_EPSILON * lenA;
	const d1 = orient(b0, b1, a0);
	const d2 = orient(b0, b1, a1);
	const d3 = orient(a0, a1, b0);
	const d4 = orient(a0, a1, b1);
	return (
		((d1 > tolB && d2 < -tolB) || (d1 < -tolB && d2 > tolB)) &&
		((d3 > tolA && d4 < -tolA) || (d3 < -tolA && d4 > tolA))
	);
}

function footprintsOverlap(
	a: readonly LayoutVec2[],
	b: readonly LayoutVec2[],
	boundsA: { readonly min: LayoutVec2; readonly max: LayoutVec2 },
	boundsB: { readonly min: LayoutVec2; readonly max: LayoutVec2 },
): boolean {
	if (
		Math.min(boundsA.max[0], boundsB.max[0]) <= Math.max(boundsA.min[0], boundsB.min[0]) ||
		Math.min(boundsA.max[1], boundsB.max[1]) <= Math.max(boundsA.min[1], boundsB.min[1])
	) {
		return false;
	}
	const inside = (polygon: readonly LayoutVec2[], point: LayoutVec2): boolean =>
		pointInsidePolygon(polygon, point);
	if (a.some((point) => inside(b, point)) || b.some((point) => inside(a, point))) return true;
	for (let index = 0; index < a.length; index += 1) {
		const a0 = a[index]!;
		const a1 = a[(index + 1) % a.length]!;
		for (let other = 0; other < b.length; other += 1) {
			const b0 = b[other]!;
			const b1 = b[(other + 1) % b.length]!;
			if (segmentsCross(a0, a1, b0, b1)) return true;
		}
	}
	return false;
}

/**
 * The only crossing of a body surface that is admitted: the certified canopy
 * contact, anywhere inside its own contact rectangle.
 *
 * A Wall contact is a vertical rectangle on the face, and clearance only
 * tests horizontal floors and undersides, so a Wall face is never the facet a
 * body may cross; only an overhead canopy contact is admitted here. The body
 * keeps its own plan footprint: it is projected into the level contact's
 * in-plane axes, and its vertical extent never enters that plane.
 */
function contactAllows(contact: MountContact, facet: MountFacet, body: MountBody): boolean {
	if (facet.surface !== contact.surface || facet.sloped === true) return false;
	const frame = contact.frame;
	if (frame.basis !== 'overhead') return false;
	let minimum: LayoutVec2 = [Infinity, Infinity];
	let maximum: LayoutVec2 = [-Infinity, -Infinity];
	for (const [u, v] of contact.footprint.outline) {
		minimum = [Math.min(minimum[0], u), Math.min(minimum[1], v)];
		maximum = [Math.max(maximum[0], u), Math.max(maximum[1], v)];
	}
	minimum = [
		minimum[0] - MOUNT_CERTIFICATION.marginMeters,
		minimum[1] - MOUNT_CERTIFICATION.marginMeters,
	];
	maximum = [
		maximum[0] + MOUNT_CERTIFICATION.marginMeters,
		maximum[1] + MOUNT_CERTIFICATION.marginMeters,
	];
	let elevationLow = Infinity;
	let elevationHigh = -Infinity;
	for (const vertex of facet.polygon) {
		elevationLow = Math.min(elevationLow, vertex[1]);
		elevationHigh = Math.max(elevationHigh, vertex[1]);
	}
	if (!Number.isFinite(elevationLow) || !Number.isFinite(elevationHigh)) return false;
	// The contact may cross its host plane by at most ±10 mm; beyond that the
	// canopy itself is penetrating the floor or overhead.
	const down = facet.normal[1] < 0;
	const depth = MOUNT_CERTIFICATION.depthMeters;
	if (down ? body.maxY > elevationHigh + depth : body.minY < elevationLow - depth) return false;
	for (const point of body.footprint) {
		// The body's plan point carries no height into the contact plane: both
		// of a level frame's in-plane axes are horizontal.
		const relative: MountVec3 = [point[0] - frame.origin[0], 0, point[1] - frame.origin[2]];
		const u = dot(relative, frame.tangent);
		const v = dot(relative, frame.up);
		if (u < minimum[0] || u > maximum[0] || v < minimum[1] || v > maximum[1]) return false;
	}
	return true;
}

/**
 * Clear the fixture body against every compiled floor and overhead facet on
 * every Level.
 *
 * A body may rest on its certified canopy contact and nothing else. Any other
 * crossing of a floor top or an overhead underside by more than the admitted
 * depth is a penetration, including a floor or overhead the layout only
 * exposes between compiled samples. Wall solids are deliberately out of scope:
 * the existing entity collision behavior keeps handling them.
 */
export function certifyBodyClearance(input: {
	readonly body: MountBody;
	readonly facets: readonly MountFacet[];
	/** The certified contact; crossing it is the intended canopy contact. */
	readonly contact: MountContact | null;
}): MountClearanceVerdict {
	const { body } = input;
	if (
		body.footprint.length < 3 ||
		!Number.isFinite(body.minY) ||
		!Number.isFinite(body.maxY) ||
		body.maxY < body.minY ||
		body.footprint.some((point) => !Number.isFinite(point[0]) || !Number.isFinite(point[1]))
	) {
		return {
			kind: 'refused',
			code: 'invalid-body',
			message: 'A mount body needs a finite footprint polygon and vertical extent.',
			surface: input.contact?.surface ?? 'none',
			at: null,
		};
	}
	const bodyBounds = boundsOf(body.footprint);
	let witnesses = 0;
	for (const facet of input.facets) {
		if (facet.polygon.length < 3) continue;
		// A vertical facet is a Wall solid, not a floor or an overhead; entity
		// collision behavior owns it.
		if (Math.abs(facet.normal[1]) <= 0.2) continue;
		const polygon = facet.polygon.map(([x, _y, z]): LayoutVec2 => [x, z]);
		if (!footprintsOverlap(body.footprint, polygon, bodyBounds, boundsOf(polygon))) {
			continue;
		}
		const overlap = clipFacetToFootprint(facet, body.footprint);
		if (overlap.length < 3 || Math.abs(signedArea(overlap)) / 2 <= AREA_EPSILON) continue;
		let elevationLow = Infinity;
		let elevationHigh = -Infinity;
		for (const point of overlap) {
			const elevation = elevationAt(facet, point);
			if (!Number.isFinite(elevation)) continue;
			elevationLow = Math.min(elevationLow, elevation);
			elevationHigh = Math.max(elevationHigh, elevation);
		}
		if (!Number.isFinite(elevationLow) || !Number.isFinite(elevationHigh)) continue;
		// A surface is a boundary, not an infinite solid on one side. Only a
		// body interval that overlaps the facet's own elevation range is a
		// penetration; the intended canopy is exempt separately and by depth.
		// The arithmetic epsilon is a comparison guard, not body slack.
		const overlaps =
			body.minY < elevationHigh - MOUNT_CERTIFICATION.arithmeticMeters &&
			body.maxY > elevationLow + MOUNT_CERTIFICATION.arithmeticMeters;
		if (!overlaps) continue;
		witnesses += 1;
		const down = facet.normal[1] < 0;
		if (!down) {
			if (input.contact !== null && contactAllows(input.contact, facet, body)) continue;
			return {
				kind: 'refused',
				code: 'floor-penetration',
				message: `The body crosses the floor of "${facet.surface}" below ${elevationHigh} m.`,
				surface: facet.surface,
				at: [overlap[0]![0], elevationHigh, overlap[0]![1]],
			};
		}
		if (input.contact !== null && contactAllows(input.contact, facet, body)) continue;
		return {
			kind: 'refused',
			code: 'overhead-penetration',
			message: `The body crosses the underside of "${facet.surface}" above ${elevationLow} m.`,
			surface: facet.surface,
			at: [overlap[0]![0], elevationLow, overlap[0]![1]],
		};
	}
	return { kind: 'clear', witnesses };
}
