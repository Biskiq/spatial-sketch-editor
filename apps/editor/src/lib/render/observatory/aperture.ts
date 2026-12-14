/**
 * E3 aperture admission against the evaluated architecture.
 *
 * The request does not carry a second opening representation. It carries the
 * compiled `CompiledOpening` and its host `CompiledPhysicalWall` (the same
 * records Stage, Plan and V1 consume) plus the selected covered point. This
 * module validates that identity, that the point is on the opening's open
 * cross-section, and whether one solar path crosses that selected opening.
 *
 * A crossing is a pure geometric fact. V1 still decides whether the path is
 * clear; the opening test prevents a clear path through a different hole from
 * being counted as passage through the authored aperture.
 */

import type { CompiledOpening, CompiledPhysicalWall } from '@portfolio/layout-core/geometry';
import type { Vec3 } from '../atmosphere/types';

export type EvaluatedAperture = {
	/** The evaluated opening, never a re-authored rectangle. */
	readonly opening: CompiledOpening;
	/** The wall record that owns `opening`. */
	readonly wall: CompiledPhysicalWall;
	/** World elevation of the opening's sill datum, metres. */
	readonly datumMeters: number;
};

export type ApertureReference = {
	readonly id: string;
	/** Selected covered point on the opening's open cross-section. */
	readonly point: Vec3;
	/** Present when the caller has the evaluated architecture. */
	readonly evaluated?: EvaluatedAperture;
};

export type ApertureFrame = {
	readonly identity: string;
	readonly origin: Vec3;
	readonly normal: Vec3;
	readonly u: Vec3;
	readonly v: Vec3;
	readonly vertices: readonly Vec3[];
	/** Opening width and height for evidence, metres. */
	readonly width: number;
	readonly height: number;
};

/**
 * The centre tangent is the qualified frame only while the host wall's local
 * tangent change over the selected opening stays within this bound. Beyond it,
 * the planar centre frame is an explicit approximation, never a definitive
 * aperture certificate.
 */
export const MAX_CENTRE_FRAME_TANGENT_DEGREES = 1;

export type ApertureEvaluation =
	| {
			readonly status: 'qualified';
			readonly identity: string;
			readonly frame: ApertureFrame;
			/** The selected point is inside the open cross-section. */
			readonly pointValid: true;
			readonly centreFrameQualified: boolean;
			readonly tangentSpreadDegrees: number;
			readonly centreFrameReason?: string;
	  }
	| { readonly status: 'unqualified'; readonly identity: string; readonly reason: string }
	| { readonly status: 'invalid'; readonly identity: string; readonly reason: string };

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const finite = (a: Vec3) => a.length === 3 && a.every(Number.isFinite);

const EPSILON = 1e-7;
const RADIANS = 180 / Math.PI;

function tangentSpreadDegrees(
	opening: CompiledOpening,
	wall: CompiledPhysicalWall,
): { readonly degrees: number; readonly reason?: string } {
	if (wall.samples.length < 2) return { degrees: 180, reason: 'no-wall-samples' };
	const reach = Math.max(opening.width, wall.thickness) / 2;
	const local = wall.samples.filter(
		(sample) => Math.abs(sample.distance - opening.center.distance) <= reach,
	);
	const samples = local.length >= 2 ? local : wall.samples;
	const reference = opening.center.tangent;
	const referenceLength = Math.hypot(reference[0], reference[1]);
	let spread = 0;
	for (const sample of samples) {
		const tangent = sample.tangent;
		const length = Math.hypot(tangent[0], tangent[1]);
		if (!(referenceLength > 0) || !(length > 0)) continue;
		const cosine =
			(reference[0] * tangent[0] + reference[1] * tangent[1]) / (referenceLength * length);
		const sine =
			(reference[0] * tangent[1] - reference[1] * tangent[0]) / (referenceLength * length);
		spread = Math.max(
			spread,
			Math.abs(Math.atan2(sine, Math.max(-1, Math.min(1, cosine)))) * RADIANS,
		);
	}
	return spread > MAX_CENTRE_FRAME_TANGENT_DEGREES
		? { degrees: spread, reason: 'curved-wall-centre-frame' }
		: { degrees: spread };
}

function insidePolygon(
	vertices: readonly (readonly [number, number])[],
	point: readonly [number, number],
) {
	let inside = false;
	for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
		const a = vertices[i]!;
		const b = vertices[j]!;
		if (
			a[1] > point[1] !== b[1] > point[1] &&
			point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]
		)
			inside = !inside;
	}
	return inside;
}

function openingOutline(opening: CompiledOpening): [number, number][] {
	const top = opening.profileShape?.topBoundary;
	// The authored boundary runs left-to-right; reverse it so the closed loop is
	// bottom-left → bottom-right → top-right → top-left. The rectangular
	// fallback follows the same convention, not the already-reversed one.
	const boundary: [number, number][] =
		top && top.length >= 2
			? top.map(([x, y]) => [x, y] as [number, number])
			: [
					[0, opening.height],
					[opening.width, opening.height],
				];
	// Work in centred local x: -width/2 at one jamb, +width/2 at the other.
	const outline: [number, number][] = [
		[-opening.width / 2, 0],
		[opening.width / 2, 0],
		...boundary.map(([x, y]) => [x - opening.width / 2, y] as [number, number]).reverse(),
	];
	return outline;
}

/**
 * Validate one evaluated aperture and derive the selected opening's plane.
 *
 * The selected point must name this opening's id, lie within the wall's
 * through-thickness void and inside the opening's authored profile. A point in
 * the reveal, above an arch, in the solid jamb or in another opening is
 * refused as `point-outside-opening`; it is never accepted as an aperture.
 */
export function evaluateAperture(reference: ApertureReference): ApertureEvaluation {
	const evaluated = reference.evaluated;
	if (!evaluated)
		return {
			status: 'unqualified',
			identity: reference.id,
			reason: 'no-evaluated-opening',
		};
	const { opening, wall, datumMeters } = evaluated;
	if (opening.openingId !== reference.id)
		return { status: 'invalid', identity: reference.id, reason: 'opening-identity-mismatch' };
	if (opening.center.openingId !== reference.id)
		return {
			status: 'invalid',
			identity: reference.id,
			reason: 'opening-center-identity-mismatch',
		};
	const hosted = wall.openings.some(
		(candidate) => candidate.openingId === reference.id && candidate.cacheKey === opening.cacheKey,
	);
	if (!hosted)
		return { status: 'invalid', identity: reference.id, reason: 'opening-not-hosted-by-wall' };
	if (!Number.isFinite(datumMeters) || !finite(reference.point))
		return { status: 'invalid', identity: reference.id, reason: 'non-finite-aperture' };
	if (!(opening.width > 0) || !(opening.height > 0) || !(wall.thickness > 0))
		return { status: 'invalid', identity: reference.id, reason: 'degenerate-opening' };

	const center: Vec3 = [
		opening.center.point[0],
		datumMeters + opening.sillHeight,
		opening.center.point[1],
	];
	const tangent: Vec3 = [opening.center.tangent[0], 0, opening.center.tangent[1]];
	const normal: Vec3 = [opening.center.normal[0], 0, opening.center.normal[1]];
	const fromCenter: Vec3 = [
		reference.point[0] - center[0],
		reference.point[1] - center[1],
		reference.point[2] - center[2],
	];
	const localX = dot(fromCenter, tangent);
	const localY = reference.point[1] - center[1];
	const normalOffset = dot(fromCenter, normal);
	if (Math.abs(normalOffset) > wall.thickness / 2 + EPSILON)
		return { status: 'invalid', identity: reference.id, reason: 'point-not-through-opening' };
	const outline = openingOutline(opening);
	if (!insidePolygon(outline, [localX, localY]))
		return { status: 'invalid', identity: reference.id, reason: 'point-outside-opening' };

	const origin: Vec3 = [
		center[0] + normal[0] * normalOffset,
		center[1],
		center[2] + normal[2] * normalOffset,
	];
	const vertices = outline.map(([x, y]) => add(origin, add(scale(tangent, x), [0, y, 0] as Vec3)));
	const spread = tangentSpreadDegrees(opening, wall);
	return {
		status: 'qualified',
		identity: reference.id,
		pointValid: true,
		centreFrameQualified: spread.reason === undefined,
		tangentSpreadDegrees: spread.degrees,
		...(spread.reason === undefined ? {} : { centreFrameReason: spread.reason }),
		frame: {
			identity: reference.id,
			origin,
			normal,
			u: tangent,
			v: [0, 1, 0],
			vertices,
			width: opening.width,
			height: opening.height,
		},
	};
}

/**
 * The world point where a ray crosses the selected opening, or null.
 *
 * The ray is directed from the receiver toward the Sun or one disc sample. The
 * opening's plane is finite: crossing the infinite wall plane outside the
 * authored opening (a jamb, a lintel, another wall) is not a crossing.
 */
export function apertureCrossing(frame: ApertureFrame, from: Vec3, direction: Vec3): Vec3 | null {
	const denominator = dot(direction, frame.normal);
	if (Math.abs(denominator) <= 1e-12) return null;
	const t =
		dot(
			[frame.origin[0] - from[0], frame.origin[1] - from[1], frame.origin[2] - from[2]],
			frame.normal,
		) / denominator;
	if (!(t > 1e-9) || !Number.isFinite(t)) return null;
	const point = add(from, scale(direction, t));
	const local = [
		dot([point[0] - frame.origin[0], 0, point[2] - frame.origin[2]], frame.u),
		point[1] - frame.origin[1],
	] as const;
	const outline = frame.vertices.map((vertex) => {
		const delta: Vec3 = [
			vertex[0] - frame.origin[0],
			vertex[1] - frame.origin[1],
			vertex[2] - frame.origin[2],
		];
		return [dot(delta, frame.u), dot(delta, frame.v)] as [number, number];
	});
	return insidePolygon(outline, local) ? point : null;
}

/** A stable key for proposal provenance. */
export function apertureKey(reference: ApertureReference): string {
	const evaluated = reference.evaluated;
	const point = reference.point.map((value) => value.toPrecision(12)).join(',');
	return evaluated
		? `${reference.id}:${evaluated.wall.cacheKey}:${evaluated.opening.cacheKey}:${point}`
		: `${reference.id}:unqualified`;
}
