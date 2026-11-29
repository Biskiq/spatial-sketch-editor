/**
 * `visibility-edges.ts` — surviving feature edges and per-source suppression.
 *
 * Suppression is a property of a canonical source: a shared tiled seam may only
 * hide an edge of its own source, and an Opening yields the shared stroke to its
 * host Wall. Identity is a quantized numeric hash plus an exact coordinate
 * confirm, so a collision can only add a candidate. Work stays proportional to
 * candidates x that source's suppressed segments, never the global product.
 */
import type { Vec3 } from '../../kernel/types';
import { p2311Measure } from '../../kernel/work-observer';
import type { SectionFrame } from './frame';
import type { ClippedSectionFace, SectionEdge, SectionFace } from './types';
import type { SectionWorkCount } from './visibility-occlusion';
function normalize(vector: Vec3): Vec3 {
	const length = Math.hypot(vector[0], vector[1], vector[2]);
	return length > 0 ? [vector[0] / length, vector[1] / length, vector[2] / length] : [0, 0, 0];
}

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

/**
 * Bucket padding for the tolerance scan.
 *
 * The world-box reject admits a point up to 1e-7 m outside the segment's box
 * on each axis, so a candidate can sit up to sqrt(2)·1e-7 m outside the
 * segment's projected u span. Padding both the insertion and the query by
 * 2e-7 keeps a seam that lands exactly on a bucket boundary discoverable even
 * when clipping reconstructs its endpoints one representable step away.
 */
const SUPPRESSION_BUCKET_PAD = 2e-7;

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
	for (const bucket of groups.values())
		for (const group of bucket) {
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

function addKeyedSegment(keys: Map<number, SuppressedSegment[]>, segment: SuppressedSegment): void {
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
		const low = Math.floor((Math.min(a[0], b[0]) - SUPPRESSION_BUCKET_PAD) / group.bucketSize);
		const high = Math.floor((Math.max(a[0], b[0]) + SUPPRESSION_BUCKET_PAD) / group.bucketSize);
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
				Math.hypot(projectedEnd[0] - projectedStart[0], projectedEnd[1] - projectedStart[1]) <=
					1e-12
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
						(Math.min(projectedStart[0], projectedEnd[0]) - SUPPRESSION_BUCKET_PAD) /
							group.bucketSize,
					);
					high = Math.floor(
						(Math.max(projectedStart[0], projectedEnd[0]) + SUPPRESSION_BUCKET_PAD) /
							group.bucketSize,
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
