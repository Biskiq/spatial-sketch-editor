/**
 * `visibility.ts` — planar faces, feature edges and analytic occlusion (C.5).
 *
 * Every face is clipped by the four affine fields of the slab in a 2D frame where
 * it projects injectively: plan `(u, w)` for a non-vertical face, `(u, y)` or
 * `(w, y)` for a vertical one. Nothing is rasterized and no mesh is read.
 *
 * Feature edges are the clipped face boundaries minus clip-generated edges, minus
 * edges shared with a coplanar face of the same source, minus a smooth seam on
 * one Wall side (unless the two faces face opposite sides, which is a silhouette).
 * Hidden intervals are the union, per edge, of analytic inside-and-ahead intervals
 * from convex (Cyrus–Beck-equivalent) and simple-polygon occluders.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import type { Vec3 } from '../../kernel/types';
import type { WorkObserver } from '../../kernel/work-observer';
import { countWork } from '../../kernel/work-observer';
import { createPlanBoxIndex, type PlanBox } from '../../world/plan-box-index';
import { markClipEdges, clipConcave2, clipConvex2, type ClipField } from './slab-clip';
import { SECTION_CONTACT_METERS, signedArea, type SectionFrame } from './frame';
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
} from './visibility-occlusion';

export type { SectionEdgePiece } from './visibility-occlusion';

const COINCIDENT_EPS = 1e-6;

type FaceProjection = {
	readonly to2: (point: Vec3) => LayoutVec2;
	readonly from2: (a: number, b: number) => Vec3;
	readonly fields: ClipField[];
	readonly original: LayoutVec2[];
};

function polygonNormal(points: readonly Vec3[]): Vec3 {
	let nx = 0;
	let ny = 0;
	let nz = 0;
	for (let index = 0; index < points.length; index += 1) {
		const a = points[index]!;
		const b = points[(index + 1) % points.length]!;
		nx += (a[1] - b[1]) * (a[2] + b[2]);
		ny += (a[2] - b[2]) * (a[0] + b[0]);
		nz += (a[0] - b[0]) * (a[1] + b[1]);
	}
	return [nx, ny, nz];
}

function normalize(vector: Vec3): Vec3 {
	const length = Math.hypot(vector[0], vector[1], vector[2]);
	return length > 0 ? [vector[0] / length, vector[1] / length, vector[2] / length] : [0, 0, 0];
}

function faceProjection(face: SectionFace, frame: SectionFrame): FaceProjection | null {
	const { origin, along, normal, halfLength, depthMeters } = frame.parameters;
	const [ox, oz] = origin;
	const [ax, az] = along;
	const [nx, nz] = normal;
	const uOf = (point: Vec3): number => (point[0] - ox) * ax + (point[2] - oz) * az;
	const wOf = (point: Vec3): number => -((point[0] - ox) * nx + (point[2] - oz) * nz);
	const n = face.normal;
	const norm = Math.hypot(n[0], n[1], n[2]);
	if (!(norm > 0)) return null;
	const vertical = Math.abs(n[1]) <= 1e-12 * norm;
	if (!vertical) {
		const nd =
			n[0] * face.vertices[0]![0] + n[1] * face.vertices[0]![1] + n[2] * face.vertices[0]![2];
		const from2 = (u: number, w: number): Vec3 => {
			const x = ox + ax * u - nx * w;
			const z = oz + az * u - nz * w;
			return [x, (nd - n[0] * x - n[2] * z) / n[1], z];
		};
		const original = face.vertices.map((point) => [uOf(point), wOf(point)] as LayoutVec2);
		return {
			to2: (point) => [uOf(point), wOf(point)],
			from2,
			original,
			fields: [
				{ a: -1, b: 0, c: -halfLength, tag: 'u-min' },
				{ a: 1, b: 0, c: -halfLength, tag: 'u-max' },
				{ a: 0, b: -1, c: SECTION_CONTACT_METERS, tag: 'w-min' },
				{ a: 0, b: 1, c: -depthMeters, tag: 'w-max' },
			],
		};
	}
	let direction: LayoutVec2 = [1, 0];
	for (let index = 0; index < face.vertices.length; index += 1) {
		const a = face.vertices[index]!;
		const b = face.vertices[(index + 1) % face.vertices.length]!;
		const dx = b[0] - a[0];
		const dz = b[2] - a[2];
		const length = Math.hypot(dx, dz);
		if (length > 1e-9) {
			direction = [dx / length, dz / length];
			break;
		}
	}
	const dAlong = direction[0] * ax + direction[1] * az;
	const dNormal = direction[0] * nx + direction[1] * nz;
	const first = face.vertices[0]!;
	const u0 = uOf(first);
	const w0 = wOf(first);
	if (Math.abs(dAlong) > 1e-9) {
		const wa = -dNormal / dAlong;
		const wc = w0 - wa * u0;
		return {
			to2: (_point) => [0, 0],
			from2: (u, w) => {
				const plan = frame.planAt(u, w);
				return [plan[0], first[1], plan[1]];
			},
			original: [],
			fields: [
				{ a: -1, b: 0, c: -halfLength, tag: 'u-min' },
				{ a: 1, b: 0, c: -halfLength, tag: 'u-max' },
				{ a: -wa, b: 0, c: SECTION_CONTACT_METERS - wc, tag: 'w-min' },
				{ a: wa, b: 0, c: wc - depthMeters, tag: 'w-max' },
			],
		};
	}
	if (Math.abs(dNormal) > 1e-9) {
		const ua = -dAlong / dNormal;
		const uc = u0 - ua * w0;
		return {
			to2: (_point) => [0, 0],
			from2: (w, y) => {
				const u = ua * w + uc;
				const plan = frame.planAt(u, w);
				return [plan[0], y, plan[1]];
			},
			original: [],
			fields: [
				{ a: -ua, b: 0, c: -halfLength - uc, tag: 'u-min' },
				{ a: ua, b: 0, c: uc - halfLength, tag: 'u-max' },
				{ a: -1, b: 0, c: SECTION_CONTACT_METERS, tag: 'w-min' },
				{ a: 1, b: 0, c: -depthMeters, tag: 'w-max' },
			],
		};
	}
	return null;
}

function verticalProjection(face: SectionFace, frame: SectionFrame): FaceProjection | null {
	const { origin, along, normal, halfLength, depthMeters } = frame.parameters;
	const [ox, oz] = origin;
	const [ax, az] = along;
	const [nx, nz] = normal;
	const uOf = (point: Vec3): number => (point[0] - ox) * ax + (point[2] - oz) * az;
	const wOf = (point: Vec3): number => -((point[0] - ox) * nx + (point[2] - oz) * nz);
	let direction: LayoutVec2 = [1, 0];
	for (let index = 0; index < face.vertices.length; index += 1) {
		const a = face.vertices[index]!;
		const b = face.vertices[(index + 1) % face.vertices.length]!;
		const dx = b[0] - a[0];
		const dz = b[2] - a[2];
		const length = Math.hypot(dx, dz);
		if (length > 1e-9) {
			direction = [dx / length, dz / length];
			break;
		}
	}
	const dAlong = direction[0] * ax + direction[1] * az;
	const dNormal = direction[0] * nx + direction[1] * nz;
	const first = face.vertices[0]!;
	const u0 = uOf(first);
	const w0 = wOf(first);
	if (Math.abs(dAlong) > 1e-9) {
		const wa = -dNormal / dAlong;
		const wc = w0 - wa * u0;
		const to2 = (point: Vec3): LayoutVec2 => [uOf(point), point[1]];
		const from2 = (u: number, y: number): Vec3 => {
			const plan = frame.planAt(u, wa * u + wc);
			return [plan[0], y, plan[1]];
		};
		return {
			to2,
			from2,
			original: face.vertices.map(to2),
			fields: [
				{ a: -1, b: 0, c: -halfLength, tag: 'u-min' },
				{ a: 1, b: 0, c: -halfLength, tag: 'u-max' },
				{ a: -wa, b: 0, c: SECTION_CONTACT_METERS - wc, tag: 'w-min' },
				{ a: wa, b: 0, c: wc - depthMeters, tag: 'w-max' },
			],
		};
	}
	if (Math.abs(dNormal) > 1e-9) {
		const ua = -dAlong / dNormal;
		const uc = u0 - ua * w0;
		const to2 = (point: Vec3): LayoutVec2 => [wOf(point), point[1]];
		const from2 = (w: number, y: number): Vec3 => {
			const plan = frame.planAt(ua * w + uc, w);
			return [plan[0], y, plan[1]];
		};
		return {
			to2,
			from2,
			original: face.vertices.map(to2),
			fields: [
				{ a: -ua, b: 0, c: -halfLength - uc, tag: 'u-min' },
				{ a: ua, b: 0, c: uc - halfLength, tag: 'u-max' },
				{ a: -1, b: 0, c: SECTION_CONTACT_METERS, tag: 'w-min' },
				{ a: 1, b: 0, c: -depthMeters, tag: 'w-max' },
			],
		};
	}
	return null;
}

function projectionOf(face: SectionFace, frame: SectionFrame): FaceProjection | null {
	const n = face.normal;
	const norm = Math.hypot(n[0], n[1], n[2]);
	if (!(norm > 0)) return null;
	return Math.abs(n[1]) <= 1e-12 * norm
		? verticalProjection(face, frame)
		: faceProjection(face, frame);
}

/** Clip one planar face to the slab (`mode: 'slab'`) or to the crop only (`'crop'`). */
export function clipSectionFace(
	face: SectionFace,
	frame: SectionFrame,
	mode: 'slab' | 'crop' = 'slab',
): ClippedSectionFace[] {
	const projection = projectionOf(face, frame);
	if (projection === null) return [];
	const fields = mode === 'crop' ? projection.fields.slice(0, 2) : projection.fields;
	const loops = face.convex
		? (() => {
				const one = clipConvex2(projection.original, fields);
				return one.length >= 3 ? [one] : [];
			})()
		: clipConcave2(projection.original, fields);
	const clipped: ClippedSectionFace[] = [];
	for (const loop of loops) {
		if (loop.length < 3) continue;
		let points = loop;
		let vertices = points.map((point) => projection.from2(point[0], point[1]));
		const normal = polygonNormal(vertices);
		const dot =
			normal[0] * face.normal[0] + normal[1] * face.normal[1] + normal[2] * face.normal[2];
		if (dot < 0) points = [...points].reverse();
		const clipEdges = markClipEdges(points, projection.original, fields);
		vertices = points.map((point) => projection.from2(point[0], point[1]));
		clipped.push({ face, vertices, clipEdges });
	}
	return clipped;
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

type Segment3 = { readonly a: Vec3; readonly b: Vec3 };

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

/** The raw shared edges that must not be drawn, from the face adjacency rules. */
export function suppressedFaceSegments(
	faces: readonly SectionFace[],
	frame: SectionFrame,
): Segment3[] {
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
	const suppressed: Segment3[] = [];
	const sectionNormal: Vec3 = [frame.parameters.normal[0], 0, frame.parameters.normal[1]];
	for (const group of groups.values()) {
		if (group.occurrences.length < 2) continue;
		let drop = false;
		for (let left = 0; left < group.occurrences.length && !drop; left += 1) {
			for (let right = left + 1; right < group.occurrences.length; right += 1) {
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
						drop = true;
						break;
					}
					const sameSeam = first.seam === second.seam;
					const smooth = dot >= Math.cos(0.2);
					const sign1 = Math.sign(
						n1[0] * sectionNormal[0] + n1[1] * sectionNormal[1] + n1[2] * sectionNormal[2],
					);
					const sign2 = Math.sign(
						n2[0] * sectionNormal[0] + n2[1] * sectionNormal[1] + n2[2] * sectionNormal[2],
					);
					if (sameSeam && smooth && sign1 === sign2) {
						drop = true;
						break;
					}
				} else if (
					(first.sourceKind === 'opening' &&
						second.sourceKind === 'wall' &&
						first.hostWallId === second.sourceId) ||
					(second.sourceKind === 'opening' &&
						first.sourceKind === 'wall' &&
						second.hostWallId === first.sourceId)
				) {
					drop = true;
					break;
				}
			}
		}
		if (drop) suppressed.push({ a: group.a, b: group.b });
	}
	return suppressed;
}

/** The surviving feature edges of the clipped faces. */
export function featureEdges(
	faces: readonly ClippedSectionFace[],
	suppressed: readonly Segment3[],
): SectionEdge[] {
	const edges: SectionEdge[] = [];
	const seen = new Set<string>();
	for (const clipped of faces) {
		for (let index = 0; index < clipped.vertices.length; index += 1) {
			if (clipped.clipEdges[index]) continue;
			const a = clipped.vertices[index]!;
			const b = clipped.vertices[(index + 1) % clipped.vertices.length]!;
			if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) <= 1e-9) continue;
			if (
				suppressed.some(
					(segment) =>
						pointOnSegment(a, segment.a, segment.b) && pointOnSegment(b, segment.a, segment.b),
				)
			) {
				continue;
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

function boxOf(points: readonly SectionVec2[]): SectionOccluder['box'] {
	let minU = Infinity;
	let maxU = -Infinity;
	let minV = Infinity;
	let maxV = -Infinity;
	for (const point of points) {
		minU = Math.min(minU, point[0]);
		maxU = Math.max(maxU, point[0]);
		minV = Math.min(minV, point[1]);
		maxV = Math.max(maxV, point[1]);
	}
	return { minU, maxU, minV, maxV };
}

/** Occluders: eligible material faces plus the cut poché at `w = ε`. */
export function buildOccluders(
	faces: readonly ClippedSectionFace[],
	cutPolygons: readonly (readonly SectionVec2[])[],
	frame: SectionFrame,
): SectionOccluder[] {
	const occluders: SectionOccluder[] = [];
	const { origin, datumMeters } = frame.parameters;
	const [ox, oz] = origin;
	for (const clipped of faces) {
		const n = clipped.face.normal;
		const denom = n[0] * n[0] + n[2] * n[2];
		if (denom <= 1e-12) continue;
		const polygon = clipped.vertices.map((point) => frame.sectionPoint(point));
		if (Math.abs(signedArea(polygon)) < 1e-9) continue;
		const first = clipped.vertices[0]!;
		const nd = n[0] * first[0] + n[1] * first[1] + n[2] * first[2];
		const base = n[0] * ox + n[1] * datumMeters + n[2] * oz;
		const du = (n[0] * frame.parameters.along[0] + n[2] * frame.parameters.along[1]) / denom;
		const dv = n[1] / denom;
		const c = (base - nd) / denom;
		occluders.push({ polygon, depth: { du, dv, c }, box: boxOf(polygon) });
	}
	for (const polygon of cutPolygons) {
		if (polygon.length < 3 || Math.abs(signedArea(polygon)) < 1e-9) continue;
		occluders.push({
			polygon,
			depth: { du: 0, dv: 0, c: SECTION_CONTACT_METERS },
			box: boxOf(polygon),
		});
	}
	return occluders;
}

/** Classify every feature edge into `projected` and `hidden` pieces. */
export function classifySectionEdges(
	edges: readonly SectionEdge[],
	occluders: readonly SectionOccluder[],
	frame: SectionFrame,
	observer?: WorkObserver,
): { projected: SectionEdgePiece[]; hidden: SectionEdgePiece[] } {
	void observer;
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
			countWork('section:occlusion-pair');
			for (const interval of insideIntervals(start, end, occluder.polygon)) {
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
	const projectedUnique = subtractOverlaps(projected, []);
	return { projected: projectedUnique, hidden: subtractOverlaps(hidden, projectedUnique) };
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
