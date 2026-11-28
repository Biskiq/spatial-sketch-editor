/**
 * `object-section.ts` — a Layout object's cut and prism faces (C.4, C.5).
 *
 * The section of an object is Plan's own footprint prism: its `planFootprint`
 * between `worldAabb.min.y` and `worldAabb.max.y`. This is exact for a yaw-only
 * box and a **declared approximation** for every other rotation, as the plan
 * states; no second object geometry authority is introduced.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import type { CompiledLayoutObject } from '../../geometry/types';
import type { Vec3 } from '../../kernel/types';
import {
	counterClockwise,
	lineIntervalsInRing,
	SECTION_CONTACT_METERS,
	SECTION_STATION_EPSILON,
	signedArea,
	type SectionFrame,
} from './frame';
import { clipConvex2 } from './slab-clip';
import type { SectionFace, SectionFragment, SectionSourceGeometry, SectionVec2 } from './types';

const EPS = 1e-6;

function clipToCrop(points: readonly SectionVec2[], halfLength: number): SectionVec2[] | null {
	const clipped = clipConvex2(points as readonly LayoutVec2[], [
		{ a: -1, b: 0, c: -halfLength, tag: 'u-min' },
		{ a: 1, b: 0, c: -halfLength, tag: 'u-max' },
	]);
	if (clipped.length < 3) return null;
	let minU = Infinity;
	let maxU = -Infinity;
	let minV = Infinity;
	let maxV = -Infinity;
	for (const point of clipped) {
		minU = Math.min(minU, point[0]);
		maxU = Math.max(maxU, point[0]);
		minV = Math.min(minV, point[1]);
		maxV = Math.max(maxV, point[1]);
	}
	if (maxU - minU <= EPS || maxV - minV <= EPS) return null;
	return counterClockwise(clipped as SectionVec2[]);
}

function cutFragment(
	object: CompiledLayoutObject,
	generationId: string,
	polygon: SectionVec2[],
): SectionFragment {
	return {
		ref: {
			sourceId: object.objectId,
			sourceKind: 'object',
			generationId,
			stream: 'cut',
			subRef: null,
		},
		geometry: { kind: 'polygon', polygon },
		membership: 'included',
		role: 'body',
		depth: { near: SECTION_CONTACT_METERS, far: SECTION_CONTACT_METERS },
		revealed: false,
	};
}

function objectCut(
	object: CompiledLayoutObject,
	frame: SectionFrame,
	generationId: string,
): SectionFragment[] {
	const fragments: SectionFragment[] = [];
	const bottom = frame.v(object.worldAabb.min[1]);
	const top = frame.v(object.worldAabb.max[1]);
	for (const interval of lineIntervalsInRing(
		object.planFootprint,
		frame.lineOrigin,
		frame.parameters.along,
	)) {
		const start = Math.max(interval.start, -frame.parameters.halfLength);
		const end = Math.min(interval.end, frame.parameters.halfLength);
		if (!(end - start > SECTION_STATION_EPSILON) || !(top - bottom > EPS)) continue;
		const clipped = clipToCrop(
			[
				[start, bottom],
				[end, bottom],
				[end, top],
				[start, top],
			],
			frame.parameters.halfLength,
		);
		if (clipped !== null) fragments.push(cutFragment(object, generationId, clipped));
	}
	return fragments;
}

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

function orient(points: Vec3[], desired: Vec3): Vec3[] {
	const normal = polygonNormal(points);
	const dot = normal[0] * desired[0] + normal[1] * desired[1] + normal[2] * desired[2];
	return dot >= 0 ? points : [...points].reverse();
}

function objectFaces(object: CompiledLayoutObject): SectionFace[] {
	const faces: SectionFace[] = [];
	let footprint = [...object.planFootprint];
	if (footprint.length < 3) return faces;
	if (signedArea(footprint as SectionVec2[]) < 0) footprint = [...footprint].reverse();
	const bottom = object.worldAabb.min[1];
	const top = object.worldAabb.max[1];
	if (!(top > bottom)) return faces;
	for (let index = 0; index < footprint.length; index += 1) {
		const a = footprint[index]!;
		const b = footprint[(index + 1) % footprint.length]!;
		const dx = b[0] - a[0];
		const dz = b[1] - a[1];
		const length = Math.hypot(dx, dz);
		if (!(length > 1e-9)) continue;
		const normal: Vec3 = [dz / length, 0, -dx / length];
		faces.push({
			sourceId: object.objectId,
			sourceKind: 'object',
			role: 'body',
			subRef: null,
			vertices: orient(
				[
					[a[0], bottom, a[1]],
					[b[0], bottom, b[1]],
					[b[0], top, b[1]],
					[a[0], top, a[1]],
				],
				normal,
			),
			normal,
			seam: `object:${object.objectId}:side`,
			convex: true,
		});
	}
	const topRing = footprint.map((point): Vec3 => [point[0], top, point[1]]);
	const bottomRing = footprint.map((point): Vec3 => [point[0], bottom, point[1]]);
	faces.push({
		sourceId: object.objectId,
		sourceKind: 'object',
		role: 'body',
		subRef: null,
		vertices: orient(topRing, [0, 1, 0]),
		normal: [0, 1, 0],
		seam: `object:${object.objectId}:top`,
		convex: false,
	});
	faces.push({
		sourceId: object.objectId,
		sourceKind: 'object',
		role: 'body',
		subRef: null,
		vertices: orient(bottomRing, [0, -1, 0]),
		normal: [0, -1, 0],
		seam: `object:${object.objectId}:bottom`,
		convex: false,
	});
	return faces;
}

export function objectSectionGeometry(
	object: CompiledLayoutObject,
	frame: SectionFrame,
	generationId: string,
): SectionSourceGeometry {
	return {
		sourceId: object.objectId,
		sourceKind: 'object',
		cut: objectCut(object, frame, generationId),
		symbol: [],
		faces: objectFaces(object),
	};
}

/** The object's plan body for membership: Plan's footprint. */
export function objectBody(object: CompiledLayoutObject): LayoutVec2[][] {
	return object.planFootprint.length >= 3 ? [[...object.planFootprint]] : [];
}
