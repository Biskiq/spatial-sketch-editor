/**
 * `visibility-occluders.ts` — face planes, slab clipping and occluder construction (C.5).
 *
 * A face is clipped by the four affine fields of the slab in a 2D frame where it
 * projects injectively: plan `(u, w)` for a non-vertical face, `(u, y)` or
 * `(w, y)` for a vertical one. Occluder depth is the signed ray–plane depth
 * through the face's own vertices, so a reversed or tangent-derived stored normal
 * cannot move the plane or flip the comparison.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import type { Vec3 } from '../../kernel/types';
import { clipConcave2, clipConvex2, markClipEdges, type ClipField } from './slab-clip';
import { SECTION_CONTACT_METERS, signedArea, type SectionFrame } from './frame';
import {
	type ClippedSectionFace,
	type SectionFace,
	type SectionOccluder,
	type SectionVec2,
} from './types';
import type { InteriorSegment } from './visibility-occlusion';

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

function _normalize(vector: Vec3): Vec3 {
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

/**
 * A convex polygon's inward edges, as five numbers each:
 * `[ex, ez, ax, az, length]`.
 *
 * `(ex, ez)` is the edge vector oriented so the interior is on its left, `a` is
 * its first vertex and `length` is `|(ex, ez)|`. `visibility.ts` evaluates the
 * same cross product the general boundary walk uses, so a crossing parameter is
 * bit-identical to the one the boundary walk would have produced; the stored
 * length turns the boundary test into a metre tolerance. A reflex turn, a
 * repeated vertex or a collinear-only ring reports `convex: false` and keeps the
 * exact general path.
 */
function convexData(polygon: readonly SectionVec2[]): {
	convex: boolean;
	planes: number[];
} {
	const count = polygon.length;
	if (count < 3) return { convex: false, planes: [] };
	const area = signedArea(polygon);
	if (!(Math.abs(area) > 1e-12)) return { convex: false, planes: [] };
	const orientation = area >= 0 ? 1 : -1;
	let turn = 0;
	for (let index = 0; index < count; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % count]!;
		const c = polygon[(index + 2) % count]!;
		const e1x = b[0] - a[0];
		const e1z = b[1] - a[1];
		const e2x = c[0] - b[0];
		const e2z = c[1] - b[1];
		const l1 = Math.hypot(e1x, e1z);
		const l2 = Math.hypot(e2x, e2z);
		if (!(l1 > 1e-12) || !(l2 > 1e-12)) continue;
		const sin = (e1x * e2z - e1z * e2x) / (l1 * l2);
		if (Math.abs(sin) <= 1e-12) continue;
		const next = Math.sign(sin);
		if (turn === 0) turn = next;
		else if (turn !== next) return { convex: false, planes: [] };
	}
	if (turn === 0) return { convex: false, planes: [] };
	const planes: number[] = [];
	for (let index = 0; index < count; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % count]!;
		const ex = (b[0] - a[0]) * orientation;
		const ez = (b[1] - a[1]) * orientation;
		const length = Math.hypot(ex, ez);
		if (!(length > 1e-12)) continue;
		planes.push(ex, ez, a[0], a[1], length);
	}
	return planes.length >= 15 ? { convex: true, planes } : { convex: false, planes: [] };
}

type OccluderDraft = {
	readonly sourceId: string;
	readonly seam: string;
	readonly normal: Vec3;
	readonly polygon: SectionVec2[];
	readonly depth: SectionOccluder['depth'];
	readonly meanDepth: number;
	readonly convex: boolean;
	readonly planes: number[];
	readonly box: SectionOccluder['box'];
	readonly interior: InteriorSegment[];
};

function centroidOf(points: readonly SectionVec2[]): SectionVec2 {
	let u = 0;
	let v = 0;
	for (const point of points) {
		u += point[0];
		v += point[1];
	}
	const count = points.length === 0 ? 1 : points.length;
	return [u / count, v / count];
}

function centroid(points: readonly Vec3[]): Vec3 {
	let x = 0;
	let y = 0;
	let z = 0;
	for (const point of points) {
		x += point[0];
		y += point[1];
		z += point[2];
	}
	const count = points.length === 0 ? 1 : points.length;
	return [x / count, y / count, z / count];
}

/**
 * The face's verified plane: the area-weighted normal of its own vertices,
 * oriented by the stored outward normal, through the vertex centroid.
 *
 * The stored normal of a curved Wall side is tangent-derived and can miss the
 * actual chord plane by more than a millimetre; the vertices cannot.
 */
function facePlane(
	face: SectionFace,
	vertices: readonly Vec3[],
): { normal: Vec3; point: Vec3 } | null {
	const areaNormal = polygonNormal(vertices);
	const length = Math.hypot(areaNormal[0], areaNormal[1], areaNormal[2]);
	if (!(length > 1e-12)) return null;
	let normal: Vec3 = [areaNormal[0] / length, areaNormal[1] / length, areaNormal[2] / length];
	const stored = face.normal;
	const storedLength = Math.hypot(stored[0], stored[1], stored[2]);
	if (
		storedLength > 0 &&
		normal[0] * stored[0] + normal[1] * stored[1] + normal[2] * stored[2] < 0
	) {
		normal = [-normal[0], -normal[1], -normal[2]];
	}
	return { normal, point: centroid(vertices) };
}

function edgeKey2D(a: SectionVec2, b: SectionVec2): string {
	const round = (value: number): number => Math.round(value * 1e7);
	const left = `${round(a[0])},${round(a[1])}`;
	const right = `${round(b[0])},${round(b[1])}`;
	return left < right ? `${left}|${right}` : `${right}|${left}`;
}

/**
 * Mark the boundary edges two coplanar faces of one source and side share.
 *
 * A tiling's internal seam is material on both sides; a gap edge or a front/back
 * silhouette is not, because it is not shared by faces of the same seam group.
 */
/** Whether two clipped faces fill exactly the same sheet region. */
function sameProjection(left: OccluderDraft, right: OccluderDraft): boolean {
	const count = left.polygon.length;
	if (count !== right.polygon.length) return false;
	const near = (a: SectionVec2, b: SectionVec2): boolean =>
		Math.abs(a[0] - b[0]) <= 1e-9 && Math.abs(a[1] - b[1]) <= 1e-9;
	for (let offset = 0; offset < count; offset += 1) {
		if (!near(left.polygon[0]!, right.polygon[offset]!)) continue;
		let forward = true;
		let backward = true;
		for (let step = 1; step < count; step += 1) {
			if (forward && !near(left.polygon[step]!, right.polygon[(offset + step) % count]!))
				forward = false;
			if (backward && !near(left.polygon[step]!, right.polygon[(offset - step + count * 2) % count]!))
				backward = false;
			if (!forward && !backward) break;
		}
		if (forward || backward) return true;
	}
	return false;
}

/**
 * Drop a face that its own source's nearer face covers exactly (C.5).
 *
 * A Wall parallel to the cut projects its two faces to the same sheet region;
 * the back face can then only hide what the front face already hides, and the
 * front face does it from a strictly smaller depth. The 1e-6 separation is the
 * classifier's own hiding margin, so every point the dropped face hid stays
 * hidden. A mitered, oblique or otherwise different projection never matches
 * and both faces stay: the check is an identity, not an approximation.
 */
function dropDominatedFaces(drafts: OccluderDraft[]): OccluderDraft[] {
	const bySource = new Map<string, number[]>();
	for (const [index, draft] of drafts.entries()) {
		const group = bySource.get(draft.sourceId);
		if (group === undefined) bySource.set(draft.sourceId, [index]);
		else group.push(index);
	}
	const dropped = new Uint8Array(drafts.length);
	for (const group of bySource.values()) {
		if (group.length < 2) continue;
		group.sort((left, right) => drafts[left]!.meanDepth - drafts[right]!.meanDepth);
		for (let farAt = 1; farAt < group.length; farAt += 1) {
			const far = drafts[group[farAt]!]!;
			for (let nearAt = 0; nearAt < farAt; nearAt += 1) {
				const nearIndex = group[nearAt]!;
				if (dropped[nearIndex]) continue;
				const near = drafts[nearIndex]!;
				if (!sameProjection(near, far)) continue;
				let covers = true;
				for (const point of far.polygon) {
					const nearDepth = near.depth.du * point[0] + near.depth.dv * point[1] + near.depth.c;
					const farDepth = far.depth.du * point[0] + far.depth.dv * point[1] + far.depth.c;
					if (!(nearDepth <= farDepth - 1e-6)) {
						covers = false;
						break;
					}
				}
				if (covers) {
					dropped[group[farAt]!] = 1;
					break;
				}
			}
		}
	}
	return drafts.filter((_draft, index) => dropped[index] === 0);
}

/** Smallest affine depth over a box (a lower bound on the polygon's depth). */
function minDepthOver(
	box: SectionOccluder['box'],
	depth: SectionOccluder['depth'],
): number {
	return Math.min(
		depth.du * box.minU + depth.dv * box.minV + depth.c,
		depth.du * box.maxU + depth.dv * box.minV + depth.c,
		depth.du * box.minU + depth.dv * box.maxV + depth.c,
		depth.du * box.maxU + depth.dv * box.maxV + depth.c,
	);
}

/**
 * Sides that carry no interior seam, as bits 1/2/4/8 for minU/maxU/minV/maxV.
 *
 * A seam is material, not a silhouette, so a stroke just outside a seam side
 * can still be covered; only a seam-free side supports strict separation.
 */
function openSidesOf(draft: OccluderDraft): number {
	const { minU, maxU, minV, maxV } = draft.box;
	let mask = 15;
	for (const [a, b] of draft.interior) {
		if (Math.abs(a[0] - minU) <= 1e-9 && Math.abs(b[0] - minU) <= 1e-9) mask &= ~1;
		if (Math.abs(a[0] - maxU) <= 1e-9 && Math.abs(b[0] - maxU) <= 1e-9) mask &= ~2;
		if (Math.abs(a[1] - minV) <= 1e-9 && Math.abs(b[1] - minV) <= 1e-9) mask &= ~4;
		if (Math.abs(a[1] - maxV) <= 1e-9 && Math.abs(b[1] - maxV) <= 1e-9) mask &= ~8;
	}
	return mask;
}

function markInteriorSeams(drafts: OccluderDraft[]): void {
	type Occurrence = { readonly index: number; readonly a: SectionVec2; readonly b: SectionVec2 };
	const groups = new Map<string, Occurrence[]>();
	for (const [index, draft] of drafts.entries()) {
		for (let at = 0; at < draft.polygon.length; at += 1) {
			const a = draft.polygon[at]!;
			const b = draft.polygon[(at + 1) % draft.polygon.length]!;
			if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-9) continue;
			const key = edgeKey2D(a, b);
			const group = groups.get(key);
			if (group === undefined) groups.set(key, [{ index, a, b }]);
			else group.push({ index, a, b });
		}
	}
	const smooth = Math.cos(0.2);
	for (const group of groups.values()) {
		if (group.length < 2) continue;
		for (let left = 0; left < group.length; left += 1) {
			for (let right = left + 1; right < group.length; right += 1) {
				const first = drafts[group[left]!.index]!;
				const second = drafts[group[right]!.index]!;
				if (first.sourceId !== second.sourceId) continue;
				if (first.seam !== second.seam) continue;
				const dot =
					first.normal[0] * second.normal[0] +
					first.normal[1] * second.normal[1] +
					first.normal[2] * second.normal[2];
				if (dot < smooth) continue;
				first.interior.push([group[left]!.a, group[left]!.b]);
				second.interior.push([group[right]!.a, group[right]!.b]);
			}
		}
	}
}

/**
 * Occluders: eligible material faces plus the cut poché at `w = ε`.
 *
 * A point `P = O + u·A + v·U − w·N` lies on a face's verified plane
 * `m · (P − P₀) = 0` exactly when
 *
 * ```text
 * w(u, v) = [m·(O − P₀) + u·(m·A) + v·(m·U)] / (m·N).
 * ```
 *
 * The denominator carries the face's orientation and the viewing direction: a
 * reversed normal flips numerator and denominator together, an oblique face
 * keeps its true depth, and `m·N = 0` is edge-on and cannot occlude.
 */
export function buildOccluders(
	faces: readonly ClippedSectionFace[],
	cutPolygons: readonly (readonly SectionVec2[])[],
	frame: SectionFrame,
): SectionOccluder[] {
	const drafts: OccluderDraft[] = [];
	const { origin, datumMeters, along, normal: sectionNormal } = frame.parameters;
	const [ox, oz] = origin;
	const A: Vec3 = [along[0], 0, along[1]];
	const U: Vec3 = [0, 1, 0];
	const N: Vec3 = [sectionNormal[0], 0, sectionNormal[1]];
	for (const clipped of faces) {
		// Project and reject before the plane, centroid and convexity work: an
		// edge-on face has no projected area, and the rejection is the same exact
		// area test it would have reached below.
		const polygon = clipped.vertices.map((point) => frame.sectionPoint(point));
		if (Math.abs(signedArea(polygon)) < 1e-9) continue;
		const plane = facePlane(clipped.face, clipped.vertices);
		if (plane === null) continue;
		const m = plane.normal;
		const mDotN = m[0] * N[0] + m[1] * N[1] + m[2] * N[2];
		if (Math.abs(mDotN) <= 1e-12) continue;
		const du = (m[0] * A[0] + m[1] * A[1] + m[2] * A[2]) / mDotN;
		const dv = (m[0] * U[0] + m[1] * U[1] + m[2] * U[2]) / mDotN;
		const c =
			(m[0] * (ox - plane.point[0]) +
				m[1] * (datumMeters - plane.point[1]) +
				m[2] * (oz - plane.point[2])) /
			mDotN;
		const centroid = centroidOf(polygon);
		const shape = convexData(polygon);
		drafts.push({
			sourceId: clipped.face.sourceId,
			seam: clipped.face.seam,
			normal: m,
			polygon,
			depth: { du, dv, c },
			meanDepth: du * centroid[0] + dv * centroid[1] + c,
			convex: shape.convex,
			planes: shape.planes,
			box: boxOf(polygon),
			interior: [],
		});
	}
	markInteriorSeams(drafts);
	const kept = dropDominatedFaces(drafts);
	const occluders: SectionOccluder[] = kept.map((draft) => ({
		sourceId: draft.sourceId,
		polygon: draft.polygon,
		depth: draft.depth,
		meanDepth: draft.meanDepth,
		wMin: minDepthOver(draft.box, draft.depth),
		openSides: openSidesOf(draft),
		convex: draft.convex,
		planes: draft.planes,
		box: draft.box,
		interior: draft.interior,
	}));
	for (const polygon of cutPolygons) {
		if (polygon.length < 3 || Math.abs(signedArea(polygon)) < 1e-9) continue;
		const shape = convexData(polygon);
		occluders.push({
			sourceId: '',
			polygon,
			depth: { du: 0, dv: 0, c: SECTION_CONTACT_METERS },
			meanDepth: SECTION_CONTACT_METERS,
			wMin: SECTION_CONTACT_METERS,
			openSides: 15,
			convex: shape.convex,
			planes: shape.planes,
			box: boxOf(polygon),
			interior: [],
		});
	}
	// Front-to-back by the nearest depth the occluder can reach: the cut poché at
	// `w = ε` and the nearest faces are tested first, so an edge behind them
	// breaks out of the scan before far material is touched. The union of hidden
	// spans is order-independent, so this changes work, never output.
	occluders.sort((left, right) => left.wMin - right.wMin);
	return occluders;
}

/** Classify every feature edge into `projected` and `hidden` pieces. */
