/**
 * Canonical extrusion of one evaluated profile into a closed form mesh.
 *
 * The result is source-independent output: positions are local metres, indices
 * form a closed outward-oriented 2-manifold, `regions` names the base cap, the
 * top cap and one side run per profile segment, and the result carries bounds,
 * an XZ footprint ring (with explicit hole rings), the closed-loop metadata and
 * the floor contact. Normals and UVs are render derivatives computed outside
 * this package.
 *
 * A profile may carry authored holes. Caps are triangulated over the combined
 * rings, each loop's sides use that loop's own winding and arclength, and the
 * result is checked for exact boundary conformity, one-shot analytic volume and
 * geometric edge closure before it is admitted. An unmodified form evaluates to
 * the same positions, indices and regions as before holes existed.
 */
import { GeometryCoreError } from './errors';
import { PROFILE_LIMITS, type EvaluatedProfile } from './profile';
import { firstLoopSeparationIssue, HOLE_LIMITS } from './profile-holes';
import { appendSideMesh } from './extrude-sides';

export type FormBounds = {
	readonly min: readonly [number, number, number];
	readonly max: readonly [number, number, number];
};

/** One closed loop of the evaluated body, in emitted-vertex terms. */
export type FormMeshLoop = {
	readonly kind: 'outer' | 'hole';
	/** The hole identity; `0` for the outer outline. */
	readonly key: number;
	/** First combined cap point of this loop. */
	readonly pointStart: number;
	readonly pointCount: number;
	/** First side triangle of this loop, and how many it owns. */
	readonly triangleStart: number;
	readonly triangleCount: number;
};

export type FormMesh = {
	/** Local metres, xyz triples. */
	readonly positions: Float64Array;
	/** Triangles into `positions`. */
	readonly indices: Uint32Array;
	/**
	 * One region per triangle: `0` base cap, `1` top cap, `2 + runIndex` a
	 * side. Runs follow loop order (outer first, then each hole); a run is one
	 * segment of its loop in that loop's own direction.
	 */
	readonly regions: Uint32Array;
	/** One outline edge key per combined cap point; safe integers, never truncated. */
	readonly segmentKeys: Float64Array;
	/**
	 * Two per combined cap point, beside `segmentKeys`: the source parameter
	 * interval `[s0, s1]` of the evaluated edge leaving that point on its keyed
	 * segment, from the very curve subdivision that generated the vertex.
	 */
	readonly segmentParams: Float64Array;
	/** Combined cap points: outer ring first, then each hole ring. */
	readonly profilePointCount: number;
	/** Base plus top cap vertices; every later vertex is a side vertex. */
	readonly capVertexCount: number;
	/** The outer loop first, then one loop per hole. */
	readonly loops: readonly FormMeshLoop[];
	/**
	 * Per emitted vertex: its loop index, or `-1` for a cap vertex. Side UVs
	 * read `vertexArclength` in metres; caps use their profile-plane position.
	 */
	readonly vertexLoop: Int32Array;
	/** Per emitted vertex: the loop arclength at that side vertex, in metres. */
	readonly vertexArclength: Float64Array;
	/**
	 * Per emitted vertex of an extrusion: the combined cap point it was emitted
	 * from (cap and side vertices alike). Provenance, not a position lookup;
	 * absent on a revolved body.
	 */
	readonly vertexPoint?: Int32Array;
	readonly bounds: FormBounds;
	/** XZ footprint ring in local metres, counter-clockwise. */
	readonly footprint: readonly (readonly [number, number])[];
	/** Inner XZ rings of the plan footprint; empty for elevation forms. */
	readonly footprintHoles: readonly (readonly (readonly [number, number])[])[];
	/** Lowest local Y of the body. */
	readonly contactMinY: number;
	/** Present only when the mesh was evaluated by `revolveProfile`. */
	readonly revolve?: FormMeshRevolveMetadata;
};

export type FormMeshRevolveMetadata = {
	readonly axis: 'x' | 'y' | 'z';
	readonly seam: number;
	readonly angularSteps: number;
	readonly meridianPointCount: number;
	/** Per emitted vertex: `0..angularSteps - 1`, or `-1` for a pole vertex. */
	readonly vertexStep: Int32Array;
	/**
	 * Per emitted vertex: the meridian point that emitted it. Provenance for the
	 * S2 keyed meridian chart, never a position lookup. A realisation that
	 * carries a chart must keep it aligned with every position it emits.
	 */
	readonly vertexMeridian: Int32Array;
	/** Authored meridian radius per meridian point, in source profile units. */
	readonly meridianRadius: Float64Array;
	/** Authored meridian height along the turning axis, per meridian point. */
	readonly meridianHeight: Float64Array;
	/**
	 * Cumulative authored meridian arclength: `meridianPointCount + 1` entries.
	 * Entry `i` is the arclength from the first meridian point to point `i`; the
	 * last entry closes the loop. Radius and height changes therefore preserve a
	 * keyed segment's own `(0, length)` interval rather than shifting every
	 * later meridian coordinate.
	 */
	readonly meridianArclength: Float64Array;
	/** Per emitted vertex: local radius in evaluated object metres. */
	readonly vertexRadius: Float64Array;
	/** Per emitted vertex: cumulative metric circumferential arclength from seam, in metres. */
	readonly vertexCircumferentialArclength: Float64Array;
	/** Per emitted vertex: full ring perimeter in evaluated object metres (`0` at poles). */
	readonly vertexRingPerimeter: Float64Array;
};

export type ExtrudeFormInput = {
	readonly profile: EvaluatedProfile;
	readonly extent: number;
	readonly scale: readonly [number, number, number];
	readonly plane: 'plan' | 'elevation';
};

/** Extrude one valid profile. Invalid limits refuse; they are never clamped. */
export function extrudeProfile(input: ExtrudeFormInput): FormMesh {
	const { profile, extent, scale, plane } = input;
	if (plane !== 'plan' && plane !== 'elevation') {
		throw new GeometryCoreError(`Unknown form plane "${String(plane)}".`);
	}
	assertFiniteRange(
		extent,
		PROFILE_LIMITS.minExtentMeters,
		PROFILE_LIMITS.maxExtentMeters,
		'extent',
	);
	for (const factor of scale) {
		assertFiniteRange(factor, PROFILE_LIMITS.minScale, PROFILE_LIMITS.maxScale, 'scale');
	}
	const count = profile.points.length / 2;
	if (count < PROFILE_LIMITS.minAnchors) {
		throw new GeometryCoreError('An evaluated profile needs at least three points.');
	}
	if (count > PROFILE_LIMITS.maxEvaluatedPoints) {
		throw new GeometryCoreError('An evaluated profile exceeds the admitted point count.');
	}
	const loops = profile.loops;
	if (loops.length === 0 || loops[0]!.kind !== 'outer') {
		throw new GeometryCoreError('An evaluated profile needs its outer loop.');
	}

	const [scaleX, scaleY, scaleZ] = scale;
	const [scaleU, scaleV] = plane === 'plan' ? [scaleX, scaleZ] : [scaleX, scaleY];
	const width = (profile.bounds.maxU - profile.bounds.minU) * scaleX;
	if (profile.holes.length > 0) {
		const separation = firstLoopSeparationIssue(
			profile.points,
			loops,
			profile.pointEdgeKeys,
			scaleU,
			scaleV,
		);
		if (separation !== null) {
			throw new GeometryCoreError(
				`The pierced profile refuses: ${HOLE_LIMITS.minSeparationMeters} m feature separation (${separation.join(', ')}).`,
				[{ code: 'hole-touching', anchorKeys: separation }],
			);
		}
	}
	const height =
		plane === 'plan' ? extent * scaleY : (profile.bounds.maxV - profile.bounds.minV) * scaleY;
	const thickness = plane === 'plan' ? scaleZ : height;
	assertScaledDimension(width, 'width');
	if (plane === 'plan') {
		assertScaledDimension(height, 'height');
		assertScaledDimension((profile.bounds.maxV - profile.bounds.minV) * scaleZ, 'depth');
	} else {
		assertScaledDimension(height, 'height');
		assertScaledDimension(extent * scaleZ, 'depth');
	}
	if (!Number.isFinite(thickness) || thickness <= 0) {
		throw new GeometryCoreError('The extruded body has no positive thickness.');
	}

	const positions: number[] = [];
	const indices: number[] = [];
	const regions: number[] = [];
	const vertexLoop: number[] = [];
	const vertexArclength: number[] = [];
	const vertexPoint: number[] = [];

	// Cap vertices are separate from side vertices so ordinary vertex normals
	// stay flat on each cap and crease only where the source requires it.
	for (let index = 0; index < count; index += 1) {
		const u = profile.points[index * 2]!;
		const v = profile.points[index * 2 + 1]!;
		if (plane === 'plan') {
			positions.push(u * scaleX, 0, v * scaleZ);
		} else {
			positions.push(u * scaleX, v * scaleY, 0);
		}
		vertexLoop.push(-1);
		vertexArclength.push(0);
		vertexPoint.push(index);
	}
	const topStart = count;
	for (let index = 0; index < count; index += 1) {
		const u = profile.points[index * 2]!;
		const v = profile.points[index * 2 + 1]!;
		if (plane === 'plan') {
			positions.push(u * scaleX, extent * scaleY, v * scaleZ);
		} else {
			positions.push(u * scaleX, v * scaleY, extent * scaleZ);
		}
		vertexLoop.push(-1);
		vertexArclength.push(0);
		vertexPoint.push(index);
	}

	// Plan: a positively oriented outer triangle faces −Y at the base, so the
	// base keeps profile order and the top reverses it. Elevation: it faces +Z,
	// so the top keeps profile order and the base reverses it. Hole rings share
	// the outer ring's orientation after `earcut`.
	const topIndexStart = topStart;
	for (let triangle = 0; triangle < profile.triangles.length; triangle += 3) {
		const a = profile.triangles[triangle]!;
		const b = profile.triangles[triangle + 1]!;
		const c = profile.triangles[triangle + 2]!;
		if (plane === 'plan') {
			indices.push(a, b, c);
			regions.push(0);
			indices.push(topIndexStart + a, topIndexStart + c, topIndexStart + b);
			regions.push(1);
		} else {
			indices.push(a, c, b);
			regions.push(0);
			indices.push(topIndexStart + a, topIndexStart + b, topIndexStart + c);
			regions.push(1);
		}
	}

	const meshLoops = appendSideMesh({
		profile,
		loops,
		plane,
		scaleX,
		scaleY,
		scaleZ,
		scaleU,
		scaleV,
		extent,
		positions,
		indices,
		regions,
		vertexLoop,
		vertexArclength,
		vertexPoint,
	});

	let volume = signedVolume(positions, indices);
	if (!Number.isFinite(volume) || volume === 0) {
		throw new GeometryCoreError('The extruded body has no positive signed volume.');
	}
	if (volume < 0) {
		for (let index = 0; index < indices.length; index += 3) {
			const swap = indices[index + 1]!;
			indices[index + 1] = indices[index + 2]!;
			indices[index + 2] = swap;
		}
		volume = -volume;
	}
	const expectedVolume =
		piercedArea(profile, scaleU, scaleV) * (plane === 'plan' ? extent * scaleY : extent * scaleZ);
	if (
		!Number.isFinite(expectedVolume) ||
		!(expectedVolume > 0) ||
		Math.abs(volume - expectedVolume) > 1e-9 * Math.max(1, expectedVolume)
	) {
		throw new GeometryCoreError('The extruded body disagrees with its analytic volume.');
	}
	assertClosedGeometricEdges(positions, indices);

	const footprint =
		plane === 'plan'
			? footprintOfPlan(profile, scaleX, scaleZ)
			: footprintOfElevation(profile, scaleX, extent, scaleZ);
	const footprintHoles =
		plane === 'plan'
			? profile.holes.map((hole) => {
					const ring: (readonly [number, number])[] = [];
					for (let point = 0; point < hole.points.length / 2; point += 1) {
						ring.push([hole.points[point * 2]! * scaleX, hole.points[point * 2 + 1]! * scaleZ]);
					}
					return ring;
				})
			: [];
	const contactMinY = plane === 'plan' ? 0 : profile.bounds.minV * scaleY;

	return {
		positions: new Float64Array(positions),
		indices: new Uint32Array(indices),
		regions: new Uint32Array(regions),
		segmentKeys: new Float64Array(profile.pointEdgeKeys),
		segmentParams: new Float64Array(profile.pointEdgeParams),
		profilePointCount: count,
		capVertexCount: count * 2,
		loops: meshLoops,
		vertexLoop: new Int32Array(vertexLoop),
		vertexArclength: new Float64Array(vertexArclength),
		vertexPoint: new Int32Array(vertexPoint),
		bounds: boundsOf(positions),
		footprint,
		footprintHoles,
		contactMinY,
	};
}

/** The pierced profile area in evaluated object metres. */
function piercedArea(profile: EvaluatedProfile, scaleU: number, scaleV: number): number {
	let area = 0;
	for (const loop of profile.loops) {
		let loopArea = 0;
		for (let point = 0; point < loop.pointCount; point += 1) {
			const next = (point + 1) % loop.pointCount;
			const aU = profile.points[(loop.pointStart + point) * 2]!;
			const aV = profile.points[(loop.pointStart + point) * 2 + 1]!;
			const bU = profile.points[(loop.pointStart + next) * 2]!;
			const bV = profile.points[(loop.pointStart + next) * 2 + 1]!;
			loopArea += aU * bV - bU * aV;
		}
		area += loop.kind === 'outer' ? loopArea / 2 : -loopArea / 2;
	}
	return area * scaleU * scaleV;
}

function footprintOfPlan(
	profile: EvaluatedProfile,
	scaleX: number,
	scaleZ: number,
): readonly (readonly [number, number])[] {
	const points: (readonly [number, number])[] = [];
	const outer = profile.loops[0]!;
	for (let point = 0; point < outer.pointCount; point += 1) {
		const index = outer.pointStart + point;
		points.push([profile.points[index * 2]! * scaleX, profile.points[index * 2 + 1]! * scaleZ]);
	}
	return points;
}

function footprintOfElevation(
	profile: EvaluatedProfile,
	scaleX: number,
	extent: number,
	scaleZ: number,
): readonly (readonly [number, number])[] {
	const minX = profile.bounds.minU * scaleX;
	const maxX = profile.bounds.maxU * scaleX;
	const maxZ = extent * scaleZ;
	return [
		[minX, 0],
		[maxX, 0],
		[maxX, maxZ],
		[minX, maxZ],
	];
}

function boundsOf(positions: readonly number[]): FormBounds {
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

/** `Σ p0 · (p1 × p2) / 6` over the triangles. */
function signedVolume(positions: readonly number[], indices: readonly number[]): number {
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
		total += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
	}
	return total / 6;
}

/**
 * Every geometric edge — keyed by its two endpoint positions, not its vertex
 * indices — must be used by exactly two triangles. Render-vertex duplication at
 * normal and UV seams is intentional and disappears in this test; a cap gap,
 * T-junction or open side cannot.
 */
function assertClosedGeometricEdges(
	positions: readonly number[],
	indices: readonly number[],
): void {
	const pointKey = (vertex: number): string => {
		const x = positions[vertex * 3]!;
		const y = positions[vertex * 3 + 1]!;
		const z = positions[vertex * 3 + 2]!;
		return `${Object.is(x, -0) ? 0 : x},${Object.is(y, -0) ? 0 : y},${Object.is(z, -0) ? 0 : z}`;
	};
	const counts = new Map<string, number>();
	for (let index = 0; index < indices.length; index += 3) {
		const a = indices[index]!;
		const b = indices[index + 1]!;
		const c = indices[index + 2]!;
		for (const [first, second] of [
			[a, b],
			[b, c],
			[c, a],
		] as const) {
			const firstKey = pointKey(first);
			const secondKey = pointKey(second);
			const key = firstKey < secondKey ? `${firstKey}|${secondKey}` : `${secondKey}|${firstKey}`;
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
	}
	for (const [key, count] of counts) {
		if (count !== 2) {
			throw new GeometryCoreError(`The extruded body is not a closed manifold at ${key}.`);
		}
	}
}

function assertFiniteRange(value: number, minimum: number, maximum: number, name: string): void {
	if (!Number.isFinite(value) || value < minimum || value > maximum) {
		throw new GeometryCoreError(
			`A form ${name} must be finite and within [${minimum}, ${maximum}] m; received ${value}.`,
		);
	}
}

function assertScaledDimension(value: number, name: string): void {
	if (
		!Number.isFinite(value) ||
		value < PROFILE_LIMITS.minScaledDimensionMeters ||
		value > PROFILE_LIMITS.maxScaledDimensionMeters
	) {
		throw new GeometryCoreError(
			`A scaled form ${name} must be within [${PROFILE_LIMITS.minScaledDimensionMeters}, ${PROFILE_LIMITS.maxScaledDimensionMeters}] m; received ${value}.`,
		);
	}
}
