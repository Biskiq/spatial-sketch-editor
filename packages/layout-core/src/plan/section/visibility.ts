import type { Vec3 } from '../../kernel/types';
import type { WorkObserver } from '../../kernel/work-observer';
import { countWork } from '../../kernel/work-observer';
import { createPlanBoxIndex, type PlanBox } from '../../world/plan-box-index';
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
	const groups = new Map<string, { a: Vec3; b: Vec3; occurrences: Occurrence[] }>();
	for (const face of faces) {
		for (let index = 0; index < face.vertices.length; index += 1) {
			const a = face.vertices[index]!;
			const b = face.vertices[(index + 1) % face.vertices.length]!;
			if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) <= 1e-9) continue;
			const key = edgeKey(a, b);
			const group = groups.get(key);
			if (group === undefined) groups.set(key, { a, b, occurrences: [{ face, index }] });
			else group.occurrences.push({ face, index });
		}
	}
	const suppressed: SuppressedSegment[] = [];
	const sectionNormal: Vec3 = [frame.parameters.normal[0], 0, frame.parameters.normal[1]];
	for (const group of groups.values()) {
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
 * The surviving feature edges of the clipped faces.
 *
 * Suppression is per canonical source: a segment may only hide an edge of its
 * own source. Indexing by that id turns the scan from `edges × all suppressed`
 * into `edges × that source's suppressed`. The comparison and its result are
 * unchanged; a global scan was the dominant cost of a full-width cut on a
 * dense project.
 */
export function featureEdges(
	faces: readonly ClippedSectionFace[],
	suppressed: readonly SuppressedSegment[],
	count?: SectionWorkCount,
): SectionEdge[] {
	const bySource = new Map<string, SuppressedSegment[]>();
	for (const segment of suppressed) {
		count?.('section:suppression-segment');
		const group = bySource.get(segment.sourceId);
		if (group === undefined) bySource.set(segment.sourceId, [segment]);
		else group.push(segment);
	}
	const edges: SectionEdge[] = [];
	const seen = new Set<string>();
	for (const clipped of faces) {
		const own = bySource.get(clipped.face.sourceId);
		for (let index = 0; index < clipped.vertices.length; index += 1) {
			if (clipped.clipEdges[index]) continue;
			const a = clipped.vertices[index]!;
			const b = clipped.vertices[(index + 1) % clipped.vertices.length]!;
			if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) <= 1e-9) continue;
			count?.('section:feature-candidate');
			if (own !== undefined) {
				let hidden = false;
				for (const segment of own) {
					count?.('section:suppression-compare');
					// A cheap world-box reject before the two point-on-segment tests: the
					// edge must lie inside the segment's box to lie on the segment.
					if (
						Math.min(a[0], b[0]) < Math.min(segment.a[0], segment.b[0]) - 1e-7 ||
						Math.max(a[0], b[0]) > Math.max(segment.a[0], segment.b[0]) + 1e-7 ||
						Math.min(a[1], b[1]) < Math.min(segment.a[1], segment.b[1]) - 1e-7 ||
						Math.max(a[1], b[1]) > Math.max(segment.a[1], segment.b[1]) + 1e-7 ||
						Math.min(a[2], b[2]) < Math.min(segment.a[2], segment.b[2]) - 1e-7 ||
						Math.max(a[2], b[2]) > Math.max(segment.a[2], segment.b[2]) + 1e-7
					)
						continue;
					if (pointOnSegment(a, segment.a, segment.b) && pointOnSegment(b, segment.a, segment.b)) {
						hidden = true;
						break;
					}
				}
				if (hidden) continue;
			}
			const key = `${clipped.face.sourceId}|${edgeKey(a, b)}`;
			if (seen.has(key)) continue;
			seen.add(key);
			edges.push({
				sourceId: clipped.face.sourceId,
				sourceKind: clipped.face.sourceKind,
				role: clipped.face.role,
				subRef: clipped.face.subRef,
				seam: clipped.face.seam,
				...(clipped.face.hostWallId === undefined ? {} : { hostWallId: clipped.face.hostWallId }),
				a,
				b,
			});
		}
	}
	return edges;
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
	const boxes: PlanBox[] = occluders.map((occluder) => ({
		minX: occluder.box.minU,
		maxX: occluder.box.maxU,
		minZ: occluder.box.minV,
		maxZ: occluder.box.maxV,
	}));
	const index = createPlanBoxIndex(boxes);
	const projected: SectionEdgePiece[] = [];
	const hidden: SectionEdgePiece[] = [];
	for (const edge of edges) {
		countWork('section:edge-visit');
		const start = frame.sectionPoint(edge.a);
		const end = frame.sectionPoint(edge.b);
		const wStart = frame.depth(edge.a);
		const wEnd = frame.depth(edge.b);
		if (Math.hypot(end[0] - start[0], end[1] - start[1]) <= 1e-12) continue;
		report('section:edge');
		const query: PlanBox = {
			minX: Math.min(start[0], end[0]),
			maxX: Math.max(start[0], end[0]),
			minZ: Math.min(start[1], end[1]),
			maxZ: Math.max(start[1], end[1]),
		};
		const candidates = index.overlaps(query);
		const hiddenIntervals: Array<{ start: number; end: number }> = [];
		for (const candidate of candidates) {
			const occluder = occluders[candidate]!;
			if (
				occluder.box.maxU < query.minX ||
				occluder.box.minU > query.maxX ||
				occluder.box.maxV < query.minZ ||
				occluder.box.minV > query.maxZ
			) {
				continue;
			}
			report('section:occlusion-pair');
			for (const interval of insideIntervals(start, end, occluder.polygon, occluder.interior)) {
				const valueAt = (amount: number): number => {
					const u = start[0] + (end[0] - start[0]) * amount;
					const v = start[1] + (end[1] - start[1]) * amount;
					const depth = occluder.depth.du * u + occluder.depth.dv * v + occluder.depth.c;
					const w = wStart + (wEnd - wStart) * amount;
					return depth - w + 1e-6;
				};
				const a = valueAt(interval.start);
				const b = valueAt(interval.end);
				if (a < 0 && b < 0) {
					hiddenIntervals.push({ start: interval.start, end: interval.end });
				} else if (a < 0 || b < 0) {
					const root = interval.start + ((interval.end - interval.start) * a) / (a - b);
					hiddenIntervals.push(
						a < 0 ? { start: interval.start, end: root } : { start: root, end: interval.end },
					);
				}
			}
		}
		const merged = unionIntervals(hiddenIntervals);
		const pointAt = (amount: number): SectionVec2 => [
			start[0] + (end[0] - start[0]) * amount,
			start[1] + (end[1] - start[1]) * amount,
		];
		const wAt = (amount: number): number => wStart + (wEnd - wStart) * amount;
		let cursor = 0;
		for (const interval of merged) {
			if (interval.start - cursor > 1e-9) {
				projected.push(
					pieceOf(edge, pointAt(cursor), pointAt(interval.start), wAt(cursor), wAt(interval.start)),
				);
			}
			hidden.push(
				pieceOf(
					edge,
					pointAt(interval.start),
					pointAt(interval.end),
					wAt(interval.start),
					wAt(interval.end),
				),
			);
			cursor = Math.max(cursor, interval.end);
		}
		if (1 - cursor > 1e-9)
			projected.push(pieceOf(edge, pointAt(cursor), pointAt(1), wAt(cursor), wAt(1)));
	}
	const projectedUnique = subtractOverlaps(projected, [], report);
	return {
		projected: projectedUnique,
		hidden: subtractOverlaps(hidden, projectedUnique, report),
	};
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
