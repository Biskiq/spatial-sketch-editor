/**
 * Pierced profiles: authored inner loops, their exact placement rules, the
 * combined cap triangulation and the evaluated-metre separation promise.
 *
 * The outer outline remains owned by `evaluateProfile`; this module only adds
 * explicit holes. It never repairs, reorders or drops source. Cap triangles are
 * made conforming by `triangulatePiercedCap`, which subdivides any cap edge at
 * the retained vertices lying on it before this module accepts the result.
 */
import { GeometryCoreError } from './errors';
import { orient2dExact } from './predicates';
import { triangulatePiercedCap } from './profile-triangulation';
import {
	PROFILE_LIMITS,
	canonicalizeWinding,
	evaluateProfile,
	type EvaluatedProfile,
	type ProfileAnchor,
	type ProfileIssue,
} from './profile';

/** Bounds on the first profile-holes capability. */
export const HOLE_LIMITS = Object.freeze({
	maxHoles: 8,
	/** Outer outline plus every hole loop, counted in authored anchors. */
	maxControlVertices: 256,
	/** Minimum separation between distinct loops in evaluated object metres. */
	minSeparationMeters: 0.001,
});

/**
 * One authored hole: a straight closed loop with its own stable identity.
 *
 * The key is a positive safe integer allocated from the form's monotonic
 * `nextKey`, exactly like an outline anchor key; it is never derived from the
 * loop's position, label or geometry.
 */
export type ProfileHole = {
	readonly key: number;
	readonly outline: readonly ProfileAnchor[];
};

/** One evaluated hole loop. All of its points are straight anchors. */
export type EvaluatedHole = {
	readonly key: number;
	readonly points: Float64Array;
	readonly pointEdgeKeys: Float64Array;
	/** Two per point: the leaving edge's source parameter interval (see `EvaluatedProfile`). */
	readonly pointEdgeParams: Float64Array;
	readonly pointCreases: Uint8Array;
};

/**
 * One closed loop of the combined profile: the outer outline or one hole.
 * `pointStart`/`pointCount` index the combined `points` array.
 */
export type EvaluatedLoop = {
	readonly kind: 'outer' | 'hole';
	/** The hole identity; `0` for the outer outline. */
	readonly key: number;
	readonly pointStart: number;
	readonly pointCount: number;
};

/**
 * Evaluate an outer outline with authored inner loops.
 *
 * The outer outline and every hole are validated by the one profile contract
 * (simple, counter-clockwise, no collinear triples, at least 1 mm control
 * edges). A hole additionally must be a straight polygon, lie strictly inside
 * the outer ring, be separated from every other loop, and not nest inside
 * another hole. The combined rings are triangulated with `earcut`, and the
 * cap triangulation is then checked for boundary conformity and analytic area
 * coverage before it is admitted.
 *
 * Throws a `GeometryCoreError` carrying typed issues; it never repairs,
 * reorders or drops source.
 */
export function evaluatePiercedProfile(input: {
	readonly outer: readonly ProfileAnchor[];
	readonly holes: readonly ProfileHole[];
}): EvaluatedProfile {
	const issues: ProfileIssue[] = [];
	if (!Array.isArray(input.holes)) {
		throw new GeometryCoreError('Profile refuses: too-many-holes ()', [
			{ code: 'too-many-holes', anchorKeys: [] },
		]);
	}
	if (input.holes.length > HOLE_LIMITS.maxHoles) {
		issues.push({
			code: 'too-many-holes',
			anchorKeys: input.holes.map((hole) => hole.key),
		});
	}
	const controlVertices =
		input.outer.length + input.holes.reduce((total, hole) => total + hole.outline.length, 0);
	if (controlVertices > HOLE_LIMITS.maxControlVertices) {
		issues.push({ code: 'too-many-vertices', anchorKeys: keysOf(input.outer) });
	}
	if (issues.length > 0) throw new GeometryCoreError(`Profile refuses: ${issues[0]!.code}`, issues);

	const outer = evaluateProfile(input.outer);
	if (input.holes.length === 0) return outer;

	const keys = new Set<number>(input.outer.map((anchor) => anchor.key));
	const evaluated: EvaluatedHole[] = [];
	for (const hole of input.holes) {
		if (
			hole === null ||
			typeof hole !== 'object' ||
			!Number.isSafeInteger(hole.key) ||
			hole.key <= 0
		) {
			throw new GeometryCoreError('Profile refuses: out-of-range ()', [
				{ code: 'out-of-range', anchorKeys: [] },
			]);
		}
		if (keys.has(hole.key)) {
			throw new GeometryCoreError('Profile refuses: duplicate-key ()', [
				{ code: 'duplicate-key', anchorKeys: [hole.key] },
			]);
		}
		keys.add(hole.key);
		if (!Array.isArray(hole.outline) || hole.outline.length < PROFILE_LIMITS.minAnchors) {
			throw new GeometryCoreError('Profile refuses: too-few-hole-anchors ()', [
				{ code: 'too-few-hole-anchors', anchorKeys: [hole.key] },
			]);
		}
		if (hole.outline.some((anchor: ProfileAnchor) => anchor.smooth !== false)) {
			throw new GeometryCoreError('Profile refuses: curved-hole ()', [
				{ code: 'curved-hole', anchorKeys: [hole.key] },
			]);
		}
		for (const anchor of hole.outline) {
			if (keys.has(anchor.key)) {
				throw new GeometryCoreError('Profile refuses: duplicate-key ()', [
					{ code: 'duplicate-key', anchorKeys: [anchor.key] },
				]);
			}
			keys.add(anchor.key);
		}
		let profile: EvaluatedProfile;
		try {
			profile = evaluateProfile(hole.outline);
		} catch (error) {
			if (error instanceof GeometryCoreError) throw error;
			throw new GeometryCoreError('Profile refuses: curved-hole ()', [
				{ code: 'curved-hole', anchorKeys: [hole.key] },
			]);
		}
		evaluated.push({
			key: hole.key,
			points: profile.points,
			pointEdgeKeys: profile.pointEdgeKeys,
			pointEdgeParams: profile.pointEdgeParams,
			pointCreases: profile.pointCreases,
		});
	}

	assertHolePlacement(outer, evaluated);

	const pointCount = outer.points.length / 2;
	const holesPointCount = evaluated.reduce((total, hole) => total + hole.points.length / 2, 0);
	const totalPoints = pointCount + holesPointCount;
	const points = new Float64Array(totalPoints * 2);
	const pointEdgeKeys = new Float64Array(totalPoints);
	const pointEdgeParams = new Float64Array(totalPoints * 2);
	const pointCreases = new Uint8Array(totalPoints);
	points.set(outer.points, 0);
	pointEdgeKeys.set(outer.pointEdgeKeys, 0);
	pointEdgeParams.set(outer.pointEdgeParams, 0);
	pointCreases.set(outer.pointCreases, 0);
	const loopList: EvaluatedLoop[] = [{ kind: 'outer', key: 0, pointStart: 0, pointCount }];
	let cursor = pointCount;
	for (const hole of evaluated) {
		points.set(hole.points, cursor * 2);
		pointEdgeKeys.set(hole.pointEdgeKeys, cursor);
		pointEdgeParams.set(hole.pointEdgeParams, cursor * 2);
		pointCreases.set(hole.pointCreases, cursor);
		const count = hole.points.length / 2;
		loopList.push({ kind: 'hole', key: hole.key, pointStart: cursor, pointCount: count });
		cursor += count;
	}

	const cap = triangulatePiercedCap(points, loopList);
	if (cap.kind === 'degenerate') {
		throw new GeometryCoreError('Profile refuses: self-intersecting ()', [
			{ code: 'self-intersecting', anchorKeys: keysOf(input.outer) },
		]);
	}
	if (cap.kind === 'unconformed') {
		// A retained source vertex could not be placed on the cap. Its genuine
		// anchor key names the exact source control that the triangulation lost.
		throw new GeometryCoreError('Profile refuses: cap-not-conforming ()', [
			{
				code: 'cap-not-conforming',
				anchorKeys:
					cap.pointIndex >= 0 && Number.isFinite(pointEdgeKeys[cap.pointIndex])
						? [pointEdgeKeys[cap.pointIndex]!]
						: [],
			},
		]);
	}
	const triangles = cap.triangles;
	const conformity = capConformityIssue(points, pointEdgeKeys, loopList, triangles);
	if (conformity !== null)
		throw new GeometryCoreError(`Profile refuses: ${conformity.code}`, [conformity]);
	const coverage = capCoverageIssue(points, loopList, triangles);
	if (coverage !== null)
		throw new GeometryCoreError(`Profile refuses: ${coverage.code}`, [coverage]);

	return {
		points,
		pointEdgeKeys,
		pointEdgeParams,
		pointCreases,
		triangles,
		bounds: outer.bounds,
		holes: evaluated,
		loops: loopList,
	};
}

/**
 * Reverse one drawn hole into canonical counter-clockwise ring order, keeping
 * its anchors and their order. The caller still owns key allocation: winding is
 * canonicalized before fresh keys are captured.
 */
export function canonicalizeHoleWinding(
	outline: readonly ProfileAnchor[],
): readonly ProfileAnchor[] {
	return canonicalizeWinding(outline);
}

/** The exact loop placement rules that do not depend on object scale. */
function assertHolePlacement(outer: EvaluatedProfile, holes: readonly EvaluatedHole[]): void {
	const outerRing = { points: outer.points, pointEdgeKeys: outer.pointEdgeKeys };
	for (const [index, hole] of holes.entries()) {
		const ring = { points: hole.points, pointEdgeKeys: hole.pointEdgeKeys };
		for (let point = 0; point < hole.points.length / 2; point += 1) {
			const location = locatePointInRing(
				hole.points[point * 2]!,
				hole.points[point * 2 + 1]!,
				outerRing,
			);
			if (location === 'boundary') {
				throw new GeometryCoreError('Profile refuses: hole-touching ()', [
					{ code: 'hole-touching', anchorKeys: [hole.pointEdgeKeys[point]!] },
				]);
			}
			if (location === 'outside') {
				throw new GeometryCoreError('Profile refuses: hole-outside ()', [
					{ code: 'hole-outside', anchorKeys: [hole.pointEdgeKeys[point]!] },
				]);
			}
		}
		const crossing = firstLoopIntersection(ring, outerRing);
		if (crossing !== null) {
			throw new GeometryCoreError('Profile refuses: hole-touching ()', [
				{ code: 'hole-touching', anchorKeys: crossing },
			]);
		}
		for (const other of holes.slice(0, index)) {
			const otherRing = { points: other.points, pointEdgeKeys: other.pointEdgeKeys };
			// Crossing or touching edges are the overlap family; a fully enclosed loop
			// has no intersections and is nesting, which is a different refusal.
			const overlap = firstLoopIntersection(ring, otherRing);
			if (overlap !== null) {
				throw new GeometryCoreError('Profile refuses: hole-touching ()', [
					{ code: 'hole-touching', anchorKeys: overlap },
				]);
			}
			if (loopContainsRing(ring, otherRing) || loopContainsRing(otherRing, ring)) {
				throw new GeometryCoreError('Profile refuses: hole-nesting ()', [
					{ code: 'hole-nesting', anchorKeys: [other.pointEdgeKeys[0]!, hole.pointEdgeKeys[0]!] },
				]);
			}
		}
	}
}

type RingView = {
	readonly points: Float64Array;
	readonly pointEdgeKeys: Float64Array;
};

/** Exact point location against one simple closed ring. */
function locatePointInRing(
	u: number,
	v: number,
	ring: RingView,
): 'inside' | 'outside' | 'boundary' {
	const count = ring.points.length / 2;
	let inside = false;
	for (let index = 0, previous = count - 1; index < count; previous = index++) {
		const aU = ring.points[previous * 2]!;
		const aV = ring.points[previous * 2 + 1]!;
		const bU = ring.points[index * 2]!;
		const bV = ring.points[index * 2 + 1]!;
		const orientation = orient2dExact(aU, aV, bU, bV, u, v);
		if (orientation === 0 && onSegment(u, v, aU, aV, bU, bV)) return 'boundary';
		if (aV > v !== bV > v) {
			const upward = bV > aV;
			if (upward ? orientation > 0 : orientation < 0) inside = !inside;
		}
	}
	return inside ? 'inside' : 'outside';
}

/** Every point of `ring` lies inside `container` (edges already proven disjoint). */
function loopContainsRing(container: RingView, ring: RingView): boolean {
	for (let point = 0; point < ring.points.length / 2; point += 1) {
		if (
			locatePointInRing(ring.points[point * 2]!, ring.points[point * 2 + 1]!, container) !==
			'inside'
		)
			return false;
	}
	return true;
}

/** The first exactly intersecting cross-loop segment pair, or `null`. */
function firstLoopIntersection(first: RingView, second: RingView): readonly number[] | null {
	const firstCount = first.points.length / 2;
	const secondCount = second.points.length / 2;
	for (let a = 0; a < firstCount; a += 1) {
		const aNext = (a + 1) % firstCount;
		const aU = first.points[a * 2]!;
		const aV = first.points[a * 2 + 1]!;
		const bU = first.points[aNext * 2]!;
		const bV = first.points[aNext * 2 + 1]!;
		for (let c = 0; c < secondCount; c += 1) {
			const cNext = (c + 1) % secondCount;
			const cU = second.points[c * 2]!;
			const cV = second.points[c * 2 + 1]!;
			const dU = second.points[cNext * 2]!;
			const dV = second.points[cNext * 2 + 1]!;
			if (segmentsTouch(aU, aV, bU, bV, cU, cV, dU, dV)) {
				return [first.pointEdgeKeys[a]!, second.pointEdgeKeys[c]!];
			}
		}
	}
	return null;
}

function segmentsTouch(
	aU: number,
	aV: number,
	bU: number,
	bV: number,
	cU: number,
	cV: number,
	dU: number,
	dV: number,
): boolean {
	const firstC = orient2dExact(aU, aV, bU, bV, cU, cV);
	const firstD = orient2dExact(aU, aV, bU, bV, dU, dV);
	const secondA = orient2dExact(cU, cV, dU, dV, aU, aV);
	const secondB = orient2dExact(cU, cV, dU, dV, bU, bV);
	if (firstC === 0 && onSegment(cU, cV, aU, aV, bU, bV)) return true;
	if (firstD === 0 && onSegment(dU, dV, aU, aV, bU, bV)) return true;
	if (secondA === 0 && onSegment(aU, aV, cU, cV, dU, dV)) return true;
	if (secondB === 0 && onSegment(bU, bV, cU, cV, dU, dV)) return true;
	return (
		firstC > 0 !== firstD > 0 &&
		secondA > 0 !== secondB > 0 &&
		firstC !== 0 &&
		firstD !== 0 &&
		secondA !== 0 &&
		secondB !== 0
	);
}

function edgeKey(first: number, second: number): string {
	return first < second ? `${first}:${second}` : `${second}:${first}`;
}

/**
 * Every source boundary edge must be a triangle edge exactly once, and every
 * other triangle edge must be shared by exactly two triangles. Every retained
 * point must also be a cap vertex. This rejects a cap gap, a dropped boundary
 * vertex and a non-conforming diagonal before any caller can draw or pick the
 * body.
 */
export function capConformityIssue(
	points: Float64Array,
	pointEdgeKeys: Float64Array,
	loops: readonly EvaluatedLoop[],
	triangles: Uint32Array,
): ProfileIssue | null {
	const boundary = new Set<string>();
	for (const loop of loops) {
		for (let index = 0; index < loop.pointCount; index += 1) {
			const next = (index + 1) % loop.pointCount;
			boundary.add(edgeKey(loop.pointStart + index, loop.pointStart + next));
		}
	}
	const counts = new Map<string, number>();
	const used = new Uint8Array(points.length / 2);
	for (let index = 0; index < triangles.length; index += 3) {
		const a = triangles[index]!;
		const b = triangles[index + 1]!;
		const c = triangles[index + 2]!;
		used[a] = 1;
		used[b] = 1;
		used[c] = 1;
		for (const [first, second] of [
			[a, b],
			[b, c],
			[c, a],
		] as const) {
			const key = edgeKey(first, second);
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
	}
	for (const [key, count] of counts) {
		if (boundary.has(key) ? count !== 1 : count !== 2) {
			return {
				code: 'cap-not-conforming',
				anchorKeys: keysOfEdgeKey(key, pointEdgeKeys),
			};
		}
	}
	for (const key of boundary) {
		if (!counts.has(key))
			return {
				code: 'cap-not-conforming',
				anchorKeys: keysOfEdgeKey(key, pointEdgeKeys),
			};
	}
	for (let index = 0; index < used.length; index += 1) {
		if (used[index] === 0) {
			return { code: 'cap-not-conforming', anchorKeys: [pointEdgeKeys[index]!] };
		}
	}
	return null;
}

/** The genuine source anchor key of each endpoint of one cap edge. */
function keysOfEdgeKey(key: string, pointEdgeKeys: Float64Array): readonly number[] {
	const [first, second] = key.split(':').map(Number);
	const keys = [pointEdgeKeys[first!], pointEdgeKeys[second!]].filter(
		(value): value is number => value !== undefined && Number.isFinite(value),
	);
	return [...new Set(keys)];
}

/** The cap triangles must cover the outer area minus every hole exactly. */
function capCoverageIssue(
	points: Float64Array,
	loops: readonly EvaluatedLoop[],
	triangles: Uint32Array,
): ProfileIssue | null {
	let expected = 0;
	for (const loop of loops) {
		let area = 0;
		for (let index = 0; index < loop.pointCount; index += 1) {
			const next = (index + 1) % loop.pointCount;
			const aU = points[(loop.pointStart + index) * 2]!;
			const aV = points[(loop.pointStart + index) * 2 + 1]!;
			const bU = points[(loop.pointStart + next) * 2]!;
			const bV = points[(loop.pointStart + next) * 2 + 1]!;
			area += aU * bV - bU * aV;
		}
		expected += loop.kind === 'outer' ? area / 2 : -area / 2;
	}
	let actual = 0;
	for (let index = 0; index < triangles.length; index += 3) {
		const a = triangles[index]! * 2;
		const b = triangles[index + 1]! * 2;
		const c = triangles[index + 2]! * 2;
		actual +=
			(points[a]! * (points[b + 1]! - points[c + 1]!) +
				points[b]! * (points[c + 1]! - points[a + 1]!) +
				points[c]! * (points[a + 1]! - points[b + 1]!)) /
			2;
	}
	if (!(Number.isFinite(expected) && expected > 0)) {
		return { code: 'cap-coverage-mismatch', anchorKeys: [] };
	}
	if (Math.abs(actual - expected) > 1e-9 * Math.max(1, Math.abs(expected))) {
		return { code: 'cap-coverage-mismatch', anchorKeys: [] };
	}
	return null;
}

/**
 * The declared quantitative separation check, in evaluated object metres.
 *
 * Exact predicates decide intersections; this adds the 1 mm promise between
 * distinct loops after the form's own per-axis scale. It returns the first
 * offending segment-key pair, or `null`.
 */
export function firstLoopSeparationIssue(
	points: Float64Array,
	loops: readonly EvaluatedLoop[],
	pointEdgeKeys: Float64Array,
	scaleU: number,
	scaleV: number,
): readonly number[] | null {
	const minimum = HOLE_LIMITS.minSeparationMeters;
	const minimumSquared = minimum * minimum;
	for (let firstLoop = 0; firstLoop < loops.length; firstLoop += 1) {
		const first = loops[firstLoop]!;
		for (let secondLoop = firstLoop + 1; secondLoop < loops.length; secondLoop += 1) {
			const second = loops[secondLoop]!;
			for (let a = 0; a < first.pointCount; a += 1) {
				const aNext = (a + 1) % first.pointCount;
				const aU = points[(first.pointStart + a) * 2]! * scaleU;
				const aV = points[(first.pointStart + a) * 2 + 1]! * scaleV;
				const bU = points[(first.pointStart + aNext) * 2]! * scaleU;
				const bV = points[(first.pointStart + aNext) * 2 + 1]! * scaleV;
				for (let c = 0; c < second.pointCount; c += 1) {
					const cNext = (c + 1) % second.pointCount;
					const cU = points[(second.pointStart + c) * 2]! * scaleU;
					const cV = points[(second.pointStart + c) * 2 + 1]! * scaleV;
					const dU = points[(second.pointStart + cNext) * 2]! * scaleU;
					const dV = points[(second.pointStart + cNext) * 2 + 1]! * scaleV;
					if (segmentDistanceSquared(aU, aV, bU, bV, cU, cV, dU, dV) < minimumSquared) {
						return [pointEdgeKeys[first.pointStart + a]!, pointEdgeKeys[second.pointStart + c]!];
					}
				}
			}
		}
	}
	return null;
}

function segmentDistanceSquared(
	aU: number,
	aV: number,
	bU: number,
	bV: number,
	cU: number,
	cV: number,
	dU: number,
	dV: number,
): number {
	if (segmentsTouch(aU, aV, bU, bV, cU, cV, dU, dV)) return 0;
	return Math.min(
		pointSegmentDistanceSquared(aU, aV, cU, cV, dU, dV),
		pointSegmentDistanceSquared(bU, bV, cU, cV, dU, dV),
		pointSegmentDistanceSquared(cU, cV, aU, aV, bU, bV),
		pointSegmentDistanceSquared(dU, dV, aU, aV, bU, bV),
	);
}

function pointSegmentDistanceSquared(
	u: number,
	v: number,
	aU: number,
	aV: number,
	bU: number,
	bV: number,
): number {
	const deltaU = bU - aU;
	const deltaV = bV - aV;
	const lengthSquared = deltaU * deltaU + deltaV * deltaV;
	if (!(lengthSquared > 0)) {
		const du = u - aU;
		const dv = v - aV;
		return du * du + dv * dv;
	}
	const t = Math.max(0, Math.min(1, ((u - aU) * deltaU + (v - aV) * deltaV) / lengthSquared));
	const du = u - (aU + t * deltaU);
	const dv = v - (aV + t * deltaV);
	return du * du + dv * dv;
}

function keysOf(anchors: readonly ProfileAnchor[]): readonly number[] {
	return Array.isArray(anchors)
		? anchors.map((anchor) => (typeof anchor?.key === 'number' ? anchor.key : 0))
		: [];
}

function onSegment(u: number, v: number, aU: number, aV: number, bU: number, bV: number): boolean {
	return (
		u >= Math.min(aU, bU) && u <= Math.max(aU, bU) && v >= Math.min(aV, bV) && v <= Math.max(aV, bV)
	);
}
