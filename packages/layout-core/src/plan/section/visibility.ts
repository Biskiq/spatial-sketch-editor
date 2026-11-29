import type { Vec3 } from '../../kernel/types';
import type { WorkObserver } from '../../kernel/work-observer';
import { countWork, p2311Measure } from '../../kernel/work-observer';
import { type SectionFrame } from './frame';
import {
	type ClippedSectionFace,
	type SectionEdge,
	type SectionFace,
	type SectionFragment,
	type SectionOccluder,
	type SectionVec2,
} from './types';
import {
	insideIntervals,
	pieceOf,
	subtractOverlaps,
	unionIntervals,
	type SectionEdgePiece,
	type SectionWorkCount,
} from './visibility-occlusion';

export type { SectionEdgePiece } from './visibility-occlusion';
export { buildOccluders, clipSectionFace } from './visibility-occluders';

const COINCIDENT_EPS = 1e-6;

function normalize(vector: Vec3): Vec3 {
	const length = Math.hypot(vector[0], vector[1], vector[2]);
	return length > 0 ? [vector[0] / length, vector[1] / length, vector[2] / length] : [0, 0, 0];
}

function pointKey(point: Vec3): string {
	const round = (value: number): number => Math.round(value * 1e7);
	return `${round(point[0])},${round(point[1])},${round(point[2])}`;
}

function edgeKey(a: Vec3, b: Vec3): string {
	const left = pointKey(a);
	const right = pointKey(b);
	return left < right ? `${left}|${right}` : `${right}|${left}`;
}

/** Quantize one coordinate the way `pointKey` does, without building a string. */
function coordinateCode(value: number): number {
	return Math.round(value * 1e7);
}

function hashCode(hash: number, code: number): number {
	const low = code | 0;
	const high = Math.floor(code / 4294967296) | 0;
	return (Math.imul(hash ^ low, 0x01000193) ^ Math.imul(high, 0x9e3779b1)) >>> 0;
}

function compareCodes(
	a: readonly [number, number, number],
	b: readonly [number, number, number],
): number {
	return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/**
 * A numeric identity for an undirected world edge, equivalent to `edgeKey`.
 *
 * Suppression and duplicate elimination compare tens of thousands of edges per
 * evaluation; building six rounded numbers as a string for each was a measurable
 * share of the whole pass. The hash is only a bucket selector: every hit is
 * confirmed against the quantized coordinates, so a collision can never change
 * an answer.
 */
function edgeHash(a: Vec3, b: Vec3): number {
	let ax = coordinateCode(a[0]);
	let ay = coordinateCode(a[1]);
	let az = coordinateCode(a[2]);
	let bx = coordinateCode(b[0]);
	let by = coordinateCode(b[1]);
	let bz = coordinateCode(b[2]);
	if (compareCodes([bx, by, bz], [ax, ay, az]) < 0) {
		[ax, bx] = [bx, ax];
		[ay, by] = [by, ay];
		[az, bz] = [bz, az];
	}
	let hash = 0x811c9dc5;
	hash = hashCode(hash, ax);
	hash = hashCode(hash, ay);
	hash = hashCode(hash, az);
	hash = hashCode(hash, bx);
	hash = hashCode(hash, by);
	return hashCode(hash, bz);
}

function edgeMatches(a: Vec3, b: Vec3, otherA: Vec3, otherB: Vec3): boolean {
	const forward =
		coordinateCode(a[0]) === coordinateCode(otherA[0]) &&
		coordinateCode(a[1]) === coordinateCode(otherA[1]) &&
		coordinateCode(a[2]) === coordinateCode(otherA[2]) &&
		coordinateCode(b[0]) === coordinateCode(otherB[0]) &&
		coordinateCode(b[1]) === coordinateCode(otherB[1]) &&
		coordinateCode(b[2]) === coordinateCode(otherB[2]);
	if (forward) return true;
	return (
		coordinateCode(a[0]) === coordinateCode(otherB[0]) &&
		coordinateCode(a[1]) === coordinateCode(otherB[1]) &&
		coordinateCode(a[2]) === coordinateCode(otherB[2]) &&
		coordinateCode(b[0]) === coordinateCode(otherA[0]) &&
		coordinateCode(b[1]) === coordinateCode(otherA[1]) &&
		coordinateCode(b[2]) === coordinateCode(otherA[2])
	);
}

function pointOnSegment(point: Vec3, a: Vec3, b: Vec3): boolean {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const dz = b[2] - a[2];
	const lengthSquared = dx * dx + dy * dy + dz * dz;
	if (!(lengthSquared > 0)) {
		return Math.hypot(point[0] - a[0], point[1] - a[1], point[2] - a[2]) <= 1e-7;
	}
	const amount =
		((point[0] - a[0]) * dx + (point[1] - a[1]) * dy + (point[2] - a[2]) * dz) / lengthSquared;
	if (amount < -1e-6 || amount > 1 + 1e-6) return false;
	const x = a[0] + dx * amount;
	const y = a[1] + dy * amount;
	const z = a[2] + dz * amount;
	return Math.hypot(point[0] - x, point[1] - y, point[2] - z) <= 1e-7;
}

/**
 * A shared edge that must not be drawn, owned by the source it suppresses.
 *
 * Suppression is never global: two different compiled sources that happen to
 * share a world-space edge each keep their own stroke (C.8).
 */
export type SuppressedSegment = {
	readonly sourceId: string;
	readonly a: Vec3;
	readonly b: Vec3;
};

/** The raw shared edges that must not be drawn, from the face adjacency rules. */
export function suppressedFaceSegments(
	faces: readonly SectionFace[],
	frame: SectionFrame,
): SuppressedSegment[] {
	type Occurrence = { readonly face: SectionFace; readonly index: number };
	type EdgeGroup = { a: Vec3; b: Vec3; occurrences: Occurrence[] };
	// Numeric buckets with an exact confirm, the same identity `featureEdges`
	// uses. Six quantized string conversions per shared edge were a measurable
	// share of the face-adjacency pass.
	const groups = new Map<number, EdgeGroup[]>();
	for (const face of faces) {
		for (let index = 0; index < face.vertices.length; index += 1) {
			const a = face.vertices[index]!;
			const b = face.vertices[(index + 1) % face.vertices.length]!;
			if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) <= 1e-9) continue;
			// An edge parallel to the view direction projects to a point and can
			// never be a feature edge, so it can never need suppressing.
			const projected = frame.sectionPoint(a);
			const projectedEnd = frame.sectionPoint(b);
			if (Math.hypot(projectedEnd[0] - projected[0], projectedEnd[1] - projected[1]) <= 1e-12)
				continue;
			const hash = edgeHash(a, b);
			const bucket = groups.get(hash);
			if (bucket === undefined) {
				groups.set(hash, [{ a, b, occurrences: [{ face, index }] }]);
				continue;
			}
			let group: EdgeGroup | undefined;
			for (const candidate of bucket) {
				if (edgeMatches(a, b, candidate.a, candidate.b)) {
					group = candidate;
					break;
				}
			}
			if (group === undefined) bucket.push({ a, b, occurrences: [{ face, index }] });
			else group.occurrences.push({ face, index });
		}
	}
	const suppressed: SuppressedSegment[] = [];
	const sectionNormal: Vec3 = [frame.parameters.normal[0], 0, frame.parameters.normal[1]];
	for (const bucket of groups.values()) for (const group of bucket) {
		if (group.occurrences.length < 2) continue;
		let owner: string | null = null;
		for (let left = 0; left < group.occurrences.length && owner === null; left += 1) {
			for (let right = left + 1; right < group.occurrences.length && owner === null; right += 1) {
				const first = group.occurrences[left]!.face;
				const second = group.occurrences[right]!.face;
				if (first.sourceId === second.sourceId) {
					const n1 = normalize(first.normal);
					const n2 = normalize(second.normal);
					const dot = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2];
					const c1 = first.vertices[0]!;
					const c2 = second.vertices[0]!;
					const offset = Math.abs(
						n1[0] * (c2[0] - c1[0]) + n1[1] * (c2[1] - c1[1]) + n1[2] * (c2[2] - c1[2]),
					);
					if (Math.abs(dot) >= 1 - 1e-9 && offset <= 1e-6) {
						owner = first.sourceId;
						break;
					}
					const sameSeam = first.seam === second.seam;
					const smooth = dot >= Math.cos(0.2);
					const facing = (value: number): number =>
						Math.abs(value) <= 1e-9 ? 0 : Math.sign(value);
					const sign1 = facing(
						n1[0] * sectionNormal[0] + n1[1] * sectionNormal[1] + n1[2] * sectionNormal[2],
					);
					const sign2 = facing(
						n2[0] * sectionNormal[0] + n2[1] * sectionNormal[1] + n2[2] * sectionNormal[2],
					);
					if (sameSeam && smooth && sign1 === sign2) owner = first.sourceId;
				} else if (
					first.sourceKind === 'opening' &&
					second.sourceKind === 'wall' &&
					first.hostWallId === second.sourceId
				) {
					// Explicit ownership: the host Wall yields the shared stroke to the
					// Opening, so the void's jamb, sill and head stay selectable.
					owner = second.sourceId;
				} else if (
					second.sourceKind === 'opening' &&
					first.sourceKind === 'wall' &&
					second.hostWallId === first.sourceId
				) {
					owner = first.sourceId;
				}
			}
		}
		if (owner !== null) suppressed.push({ sourceId: owner, a: group.a, b: group.b });
	}
	return suppressed;
}

/**
 * One source's suppressed segments, indexed for exact sub-segment lookup.
 *
 * Containment is a 3D predicate, but a segment that contains the edge must have
 * a projected `u` span that contains the edge's, so bucketing by projected `u`
 * keeps only candidates that can possibly contain it. The exact-key set short-
 * circuits the common tiled-seam case, where the two faces share the identical
 * compiled edge and no tolerance test is needed at all.
 */
type SourceSuppression = {
	readonly keys: Map<number, SuppressedSegment[]>;
	readonly segments: SuppressedSegment[];
	buckets: Map<number, SuppressedSegment[]> | null;
	readonly bucketSize: number;
};

function addKeyedSegment(
	keys: Map<number, SuppressedSegment[]>,
	segment: SuppressedSegment,
): void {
	const hash = edgeHash(segment.a, segment.b);
	const bucket = keys.get(hash);
	if (bucket === undefined) keys.set(hash, [segment]);
	else bucket.push(segment);
}

function hasKeyedSegment(
	keys: Map<number, SuppressedSegment[]>,
	hash: number,
	a: Vec3,
	b: Vec3,
): boolean {
	const bucket = keys.get(hash);
	if (bucket === undefined) return false;
	for (const segment of bucket) {
		if (edgeMatches(a, b, segment.a, segment.b)) return true;
	}
	return false;
}

function buildSuppressionIndex(
	suppressed: readonly SuppressedSegment[],
	frame: SectionFrame,
	count?: SectionWorkCount,
): Map<string, SourceSuppression> {
	const bySource = new Map<string, SuppressedSegment[]>();
	const extents: number[] = [];
	for (const segment of suppressed) {
		count?.('section:suppression-segment');
		const group = bySource.get(segment.sourceId);
		if (group === undefined) bySource.set(segment.sourceId, [segment]);
		else group.push(segment);
		const a = frame.sectionPoint(segment.a);
		const b = frame.sectionPoint(segment.b);
		extents.push(Math.abs(b[0] - a[0]));
	}
	let bucketSize = 0.5;
	if (extents.length > 0) {
		extents.sort((left, right) => left - right);
		const median = extents[Math.floor(extents.length / 2)]!;
		bucketSize = Math.min(2, Math.max(0.25, median));
	}
	const index = new Map<string, SourceSuppression>();
	for (const [sourceId, segments] of bySource) {
		const keys = new Map<number, SuppressedSegment[]>();
		for (const segment of segments) addKeyedSegment(keys, segment);
		index.set(sourceId, { keys, segments, buckets: null, bucketSize });
	}
	return index;
}

/** The frame-free index: one exact-key set and one bucket, i.e. the plain scan. */
function plainSuppressionIndex(
	suppressed: readonly SuppressedSegment[],
): Map<string, SourceSuppression> {
	const index = new Map<string, SourceSuppression>();
	for (const segment of suppressed) {
		const group = index.get(segment.sourceId);
		if (group === undefined) {
			const keys = new Map<number, SuppressedSegment[]>();
			addKeyedSegment(keys, segment);
			index.set(segment.sourceId, {
				keys,
				segments: [segment],
				buckets: null,
				bucketSize: 1,
			});
		} else {
			addKeyedSegment(group.keys, segment);
			group.segments.push(segment);
		}
	}
	return index;
}

function suppressionBuckets(
	group: SourceSuppression,
	frame?: SectionFrame,
): Map<number, SuppressedSegment[]> {
	if (group.buckets !== null) return group.buckets;
	if (frame === undefined) {
		group.buckets = new Map([[0, group.segments]]);
		return group.buckets;
	}
	const buckets = new Map<number, SuppressedSegment[]>();
	for (const segment of group.segments) {
		const a = frame.sectionPoint(segment.a);
		const b = frame.sectionPoint(segment.b);
		const low = Math.floor(Math.min(a[0], b[0]) / group.bucketSize);
		const high = Math.floor(Math.max(a[0], b[0]) / group.bucketSize);
		for (let bucket = low; bucket <= high; bucket += 1) {
			const list = buckets.get(bucket);
			if (list === undefined) buckets.set(bucket, [segment]);
			else list.push(segment);
		}
	}
	group.buckets = buckets;
	return buckets;
}

/**
 * The surviving feature edges of the clipped faces.
 *
 * Suppression is per canonical source: a segment may only hide an edge of its
 * own source. An exact shared-edge key resolves the tiled-seam case in O(1);
 * only a sub-segment of a longer suppressed edge falls through to the
 * tolerance test, and that test reads one projected-`u` bucket instead of the
 * source's whole suppressed set. Without a frame the whole set is one bucket,
 * which is the original scan and the reference used by tests.
 */
export function featureEdges(
	faces: readonly ClippedSectionFace[],
	suppressed: readonly SuppressedSegment[],
	count?: SectionWorkCount,
	frame?: SectionFrame,
): SectionEdge[] {
	const index = p2311Measure('section:edges-index', () =>
		frame === undefined
			? plainSuppressionIndex(suppressed)
			: buildSuppressionIndex(suppressed, frame, count),
	);
	const edges: SectionEdge[] = [];
	// Duplicate identity includes the canonical source: two sources may share a
	// world edge (a Wall and its Opening's jamb) and each keeps its own stroke.
	const seenBySource = new Map<string, Map<number, SectionEdge[]>>();
	for (const clipped of faces) {
		const sourceId = clipped.face.sourceId;
		let seen = seenBySource.get(sourceId);
		if (seen === undefined) {
			seen = new Map<number, SectionEdge[]>();
			seenBySource.set(sourceId, seen);
		}
		const group = index.get(sourceId);
		const faceBuckets = group === undefined ? null : suppressionBuckets(group, frame);
		for (let index = 0; index < clipped.vertices.length; index += 1) {
			if (clipped.clipEdges[index]) continue;
			const a = clipped.vertices[index]!;
			const b = clipped.vertices[(index + 1) % clipped.vertices.length]!;
			if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) <= 1e-9) continue;
			count?.('section:feature-candidate');
			// An edge parallel to the view direction projects to a point and can
			// never produce a fragment, so it never needs identity or suppression
			// work either. Project once and reuse the endpoints for the bucket.
			const projectedStart = frame?.sectionPoint(a);
			const projectedEnd = frame?.sectionPoint(b);
			if (
				projectedStart !== undefined &&
				projectedEnd !== undefined &&
				Math.hypot(
					projectedEnd[0] - projectedStart[0],
					projectedEnd[1] - projectedStart[1],
				) <= 1e-12
			)
				continue;
			// Duplicate edges are the majority on a tiled face set (top, front and
			// back share their boundary). Reject them before the suppression scan.
			const hash = edgeHash(a, b);
			const duplicates = seen.get(hash);
			if (duplicates !== undefined) {
				let duplicate = false;
				for (const existing of duplicates) {
					if (edgeMatches(a, b, existing.a, existing.b)) {
						duplicate = true;
						break;
					}
				}
				if (duplicate) continue;
			}
			if (group !== undefined && faceBuckets !== null) {
				if (hasKeyedSegment(group.keys, hash, a, b)) continue;
				let low = 0;
				let high = 0;
				if (projectedStart !== undefined && projectedEnd !== undefined) {
					low = Math.floor(
						Math.min(projectedStart[0], projectedEnd[0]) / group.bucketSize,
					);
					high = Math.floor(
						Math.max(projectedStart[0], projectedEnd[0]) / group.bucketSize,
					);
				}
				let hidden = false;
				for (let bucket = low; bucket <= high && !hidden; bucket += 1) {
					const list = faceBuckets.get(bucket);
					if (list === undefined) continue;
					for (const segment of list) {
						count?.('section:suppression-compare');
						// A cheap world-box reject before the two point-on-segment tests:
						// the edge must lie inside the segment's box to lie on the segment.
						if (
							Math.min(a[0], b[0]) < Math.min(segment.a[0], segment.b[0]) - 1e-7 ||
							Math.max(a[0], b[0]) > Math.max(segment.a[0], segment.b[0]) + 1e-7 ||
							Math.min(a[1], b[1]) < Math.min(segment.a[1], segment.b[1]) - 1e-7 ||
							Math.max(a[1], b[1]) > Math.max(segment.a[1], segment.b[1]) + 1e-7 ||
							Math.min(a[2], b[2]) < Math.min(segment.a[2], segment.b[2]) - 1e-7 ||
							Math.max(a[2], b[2]) > Math.max(segment.a[2], segment.b[2]) + 1e-7
						)
							continue;
						if (
							pointOnSegment(a, segment.a, segment.b) &&
							pointOnSegment(b, segment.a, segment.b)
						) {
							hidden = true;
							break;
						}
					}
				}
				if (hidden) continue;
			}
			const edge: SectionEdge = {
				sourceId: clipped.face.sourceId,
				sourceKind: clipped.face.sourceKind,
				role: clipped.face.role,
				subRef: clipped.face.subRef,
				seam: clipped.face.seam,
				...(clipped.face.hostWallId === undefined ? {} : { hostWallId: clipped.face.hostWallId }),
				a,
				b,
			};
			edges.push(edge);
			if (duplicates === undefined) seen.set(hash, [edge]);
			else duplicates.push(edge);
		}
	}
	return edges;
}

type HiddenSpan = { start: number; end: number };

/**
 * Insert a parameter span into a sorted, merged span list.
 *
 * The merge rule is the one `unionIntervals` documents: two spans that meet
 * within `1e-9` are one covered span, so a tessellated boundary never leaks a
 * zero-length projected sliver through a seam.
 */
function addSpan(spans: HiddenSpan[], start: number, end: number): void {
	let at = 0;
	while (at < spans.length && spans[at]!.start < start) at += 1;
	spans.splice(at, 0, { start, end });
	if (at > 0) {
		const before = spans[at - 1]!;
		const current = spans[at]!;
		if (current.start <= before.end + 1e-9) {
			if (current.end > before.end) before.end = current.end;
			spans.splice(at, 1);
			at -= 1;
		}
	}
	while (at + 1 < spans.length) {
		const current = spans[at]!;
		const after = spans[at + 1]!;
		if (after.start > current.end + 1e-9) break;
		if (after.end > current.end) current.end = after.end;
		spans.splice(at + 1, 1);
	}
}

function spansCoverAll(spans: readonly HiddenSpan[]): boolean {
	return (
		spans.length === 1 && spans[0]!.start <= 1e-9 && spans[0]!.end >= 1 - 1e-9
	);
}

/**
 * The open parameter interval of one edge inside one convex occluder.
 *
 * This is the same containment the general boundary walk establishes, but the
 * polygon's half-planes are precomputed and unit-normalized, so it is one
 * allocation-free pass: no boundary array, no sort, no midpoint membership
 * test. A segment that lies along a boundary edge reports `boundary: true` and
 * the caller keeps the general path, which is where the interior-seam and
 * strict-boundary rules live. Every other case is exactly the open interval
 * between the two extreme crossings, so the result is unchanged.
 */
type ConvexSpan = { start: number; end: number; boundary: boolean; outside: boolean };

function convexInsideSpan(
	planes: readonly number[],
	start: SectionVec2,
	end: SectionVec2,
): ConvexSpan {
	let enter = 0;
	let exit = 1;
	let boundary = false;
	const startU = start[0];
	const startV = start[1];
	const endU = end[0];
	const endV = end[1];
	const dx = endU - startU;
	const dz = endV - startV;
	for (let index = 0; index + 4 < planes.length; index += 5) {
		const ex = planes[index]!;
		const ez = planes[index + 1]!;
		const ax = planes[index + 2]!;
		const az = planes[index + 3]!;
		const length = planes[index + 4]!;
		// Positive inside (the interior is on the left of the stored edge). The
		// numerator, denominator and quotient are the exact expressions
		// `boundaryParameters` evaluates, so a crossing parameter here is
		// bit-identical to the general path's.
		const relativeX = ax - startU;
		const relativeZ = az - startV;
		const atStart = relativeX * ez - relativeZ * ex;
		const atEnd = (ax - endU) * ez - (az - endV) * ex;
		if (atStart > 0 && atEnd > 0) continue;
		const tolerance = 1e-9 * length;
		if (
			atStart >= -tolerance &&
			atStart <= tolerance &&
			atEnd >= -tolerance &&
			atEnd <= tolerance
		) {
			boundary = true;
			continue;
		}
		// Entirely outside (or on) this half-plane: no point is strictly inside.
		if (atStart <= 0 && atEnd <= 0) {
			return { start: 0, end: 0, boundary, outside: true };
		}
		const denominator = dx * ez - dz * ex;
		const crossing = denominator === 0 ? atStart / (atStart - atEnd) : atStart / denominator;
		if (atStart > 0) {
			if (crossing < exit) exit = crossing;
		} else if (crossing > enter) enter = crossing;
	}
	const lo = Math.max(0, enter);
	const hi = Math.min(1, exit);
	if (!(hi - lo > 1e-9)) {
		return { start: 0, end: 0, boundary, outside: true };
	}
	// Strict containment is the general path's question, not the half-plane
	// sign: `strictlyInside` demands a real interior margin of 1e-9 m, so an
	// edge a nanometre or less inside a face is a boundary case. Without this
	// second look the same edge flips between projected and hidden when a rigid
	// motion rounds it to the other side of the face by 1e-16.
	if (!boundary) {
		const mid = (lo + hi) / 2;
		for (let index = 0; index + 4 < planes.length; index += 5) {
			const ex = planes[index]!;
			const ez = planes[index + 1]!;
			const ax = planes[index + 2]!;
			const az = planes[index + 3]!;
			const length = planes[index + 4]!;
			const atStart = (ax - startU) * ez - (az - startV) * ex;
			const atEnd = (ax - endU) * ez - (az - endV) * ex;
			if (atStart + (atEnd - atStart) * mid <= 1e-9 * length) {
				boundary = true;
				break;
			}
		}
	}
	return { start: lo, end: hi, boundary, outside: false };
}

/** `depth(u, v) - w + 1e-6` at one parameter, with the general path's arithmetic. */
function depthValueAt(
	amount: number,
	start: SectionVec2,
	end: SectionVec2,
	wStart: number,
	wEnd: number,
	depth: SectionOccluder['depth'],
): number {
	const u = start[0] + (end[0] - start[0]) * amount;
	const v = start[1] + (end[1] - start[1]) * amount;
	return depth.du * u + depth.dv * v + depth.c - (wStart + (wEnd - wStart) * amount) + 1e-6;
}

export function classifySectionEdges(
	edges: readonly SectionEdge[],
	occluders: readonly SectionOccluder[],
	frame: SectionFrame,
	observer?: WorkObserver,
): { projected: SectionEdgePiece[]; hidden: SectionEdgePiece[] } {
	const report: SectionWorkCount = (name) => {
		observer?.count(name, 1);
		countWork(name);
	};
	const projected: SectionEdgePiece[] = [];
	const hidden: SectionEdgePiece[] = [];
	const spans: HiddenSpan[] = [];
	for (const edge of edges) {
		countWork('section:edge-visit');
		const start = frame.sectionPoint(edge.a);
		const end = frame.sectionPoint(edge.b);
		const wStart = frame.depth(edge.a);
		const wEnd = frame.depth(edge.b);
		if (Math.hypot(end[0] - start[0], end[1] - start[1]) <= 1e-12) continue;
		report('section:edge');
		spans.length = 0;
		const test = (occluder: SectionOccluder): boolean => {
			report('section:occlusion-test');
			const depth = occluder.depth;
			if (occluder.convex) {
				const span = convexInsideSpan(occluder.planes, start, end);
				if (span.outside) return false;
				if (!span.boundary) {
					report('section:occlusion-convex');
					const a = depthValueAt(span.start, start, end, wStart, wEnd, depth);
					const b = depthValueAt(span.end, start, end, wStart, wEnd, depth);
					if (a < 0 && b < 0) {
						addSpan(spans, span.start, span.end);
					} else if (a < 0 || b < 0) {
						const root = span.start + ((span.end - span.start) * a) / (a - b);
						addSpan(spans, a < 0 ? span.start : root, a < 0 ? root : span.end);
					}
					if (spansCoverAll(spans)) {
						report('section:occlusion-covered');
						return true;
					}
					return false;
				}
			}
			for (const interval of insideIntervals(start, end, occluder.polygon, occluder.interior)) {
				const a = depthValueAt(interval.start, start, end, wStart, wEnd, depth);
				const b = depthValueAt(interval.end, start, end, wStart, wEnd, depth);
				if (a < 0 && b < 0) {
					addSpan(spans, interval.start, interval.end);
				} else if (a < 0 || b < 0) {
					const root = interval.start + ((interval.end - interval.start) * a) / (a - b);
					addSpan(spans, a < 0 ? interval.start : root, a < 0 ? root : interval.end);
				}
			}
			if (spansCoverAll(spans)) {
				report('section:occlusion-covered');
				return true;
			}
			return false;
		};
		const minU = Math.min(start[0], end[0]);
		const maxU = Math.max(start[0], end[0]);
		const minV = Math.min(start[1], end[1]);
		const maxV = Math.max(start[1], end[1]);
		const wMax = Math.max(wStart, wEnd);
		for (const occluder of occluders) {
			// Occluders are wMin-sorted: once the nearest possible depth is behind
			// the deepest point of the edge, none of the rest can hide any of it.
			if (occluder.wMin >= wMax - 1e-6 + 1e-12) break;
			if (
				occluder.box.maxU < minU ||
				occluder.box.minU > maxU ||
				occluder.box.maxV < minV ||
				occluder.box.minV > maxV
			) {
				continue;
			}
			// A pair is counted once its boxes overlap: that is the census the
			// screening cascade is measured against, independently of how many of
			// those pairs the exact test then sees.
			report('section:occlusion-pair');
			// Strict side separation is only sound on a side without an interior
			// seam: on a seam the boundary is material and a stroke just outside the
			// box can still be covered. 0.5e-9 keeps the edge inside the 1e-9
			// interior margin, so no point of it is strictly covered.
			if (
				((occluder.openSides & 1) !== 0 && maxU <= occluder.box.minU + 0.5e-9) ||
				((occluder.openSides & 2) !== 0 && minU >= occluder.box.maxU - 0.5e-9) ||
				((occluder.openSides & 4) !== 0 && maxV <= occluder.box.minV + 0.5e-9) ||
				((occluder.openSides & 8) !== 0 && minV >= occluder.box.maxV - 0.5e-9)
			) {
				continue;
			}
			// Exact endpoint depth screen: the gap is affine along the edge, so both
			// endpoints below the hiding margin means no point can be hidden.
			const depth = occluder.depth;
			const gapStart = wStart - (depth.du * start[0] + depth.dv * start[1] + depth.c);
			const gapEnd = wEnd - (depth.du * end[0] + depth.dv * end[1] + depth.c);
			if (gapStart <= 1e-6 - 1e-12 && gapEnd <= 1e-6 - 1e-12) continue;
			if (test(occluder)) break;
		}
		const at = (amount: number): SectionVec2 => [
			start[0] + (end[0] - start[0]) * amount,
			start[1] + (end[1] - start[1]) * amount,
		];
		let cursor = 0;
		for (const span of spans) {
			if (span.start - cursor > 1e-9) {
				projected.push(
					pieceOf(
						edge,
						at(cursor),
						at(span.start),
						wStart + (wEnd - wStart) * cursor,
						wStart + (wEnd - wStart) * span.start,
					),
				);
			}
			hidden.push(
				pieceOf(
					edge,
					at(span.start),
					at(span.end),
					wStart + (wEnd - wStart) * span.start,
					wStart + (wEnd - wStart) * span.end,
				),
			);
			cursor = Math.max(cursor, span.end);
		}
		if (1 - cursor > 1e-9)
			projected.push(
				pieceOf(
					edge,
					at(cursor),
					at(1),
					wStart + (wEnd - wStart) * cursor,
					wStart + (wEnd - wStart) * 1,
				),
			);
	}
	return p2311Measure('section:classify-overlap', () => {
		const projectedUnique = subtractOverlaps(projected, [], report);
		return {
			projected: projectedUnique,
			hidden: subtractOverlaps(hidden, projectedUnique, report),
		};
	});
}

function _pointOnSpan(point: SectionVec2, start: SectionVec2, end: SectionVec2): boolean {
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	const squared = dx * dx + dz * dz;
	if (!(squared > 0)) {
		return Math.hypot(point[0] - start[0], point[1] - start[1]) <= COINCIDENT_EPS;
	}
	const amount = ((point[0] - start[0]) * dx + (point[1] - start[1]) * dz) / squared;
	if (amount < -1e-6 || amount > 1 + 1e-6) return false;
	const x = start[0] + dx * amount;
	const z = start[1] + dz * amount;
	return Math.hypot(point[0] - x, point[1] - z) <= COINCIDENT_EPS;
}

/** Every feature edge of a revealed source, over its crop-only extent. */
export function revealedEdgePieces(
	edges: readonly SectionEdge[],
	frame: SectionFrame,
): SectionEdgePiece[] {
	const pieces: SectionEdgePiece[] = [];
	for (const edge of edges) {
		const start = frame.sectionPoint(edge.a);
		const end = frame.sectionPoint(edge.b);
		if (Math.hypot(end[0] - start[0], end[1] - start[1]) <= 1e-12) continue;
		pieces.push(pieceOf(edge, start, end, frame.depth(edge.a), frame.depth(edge.b)));
	}
	return pieces;
}

/** The cut polygons of a set of fragments, for the occlusion pass. */
export function cutPolygonsOf(fragments: readonly SectionFragment[]): SectionVec2[][] {
	const polygons: SectionVec2[][] = [];
	for (const fragment of fragments) {
		if (fragment.geometry.kind === 'polygon') polygons.push([...fragment.geometry.polygon]);
	}
	return polygons;
}
