import type { LayoutVec2 } from '../coordinates';
import {
	geometryId,
	type CompiledLayoutGeometry,
	type CompiledRegion,
	type CompiledRoom,
	type LayoutBounds2,
} from '../types';
import { LAYOUT_GEOMETRY_EPSILON as EPSILON } from '../openings';
import { lowestFloorDatum } from '../subject-base';
import { forEachRetainedCompiledRoom } from '../delta/lookup';
import { convexRings } from './clip';
import type { SurfaceVoid } from './types';

export type Extent = {
	readonly box: LayoutBounds2;
	readonly bottom: number;
	readonly top: number;
};

export type RoomPlane = Extent & {
	readonly kind: 'floor' | 'lid';
	readonly key: string;
	readonly room: CompiledRoom;
	readonly y: number;
	readonly outline: LayoutVec2[];
	readonly rings: LayoutVec2[][];
	readonly soffit: boolean;
};

export type Carrier = Extent & {
	readonly kind: 'carrier';
	readonly key: string;
	readonly region: CompiledRegion;
	readonly flat: boolean;
};

export type VoidInput = Extent & {
	readonly kind: 'void';
	readonly key: string;
	readonly source: SurfaceVoid;
};

export type SurfaceInput = RoomPlane | Carrier | VoidInput;

export function byKey(a: { key: string }, b: { key: string }): number {
	return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function planBounds(ring: LayoutVec2[]): LayoutBounds2 {
	const min: LayoutVec2 = [Infinity, Infinity];
	const max: LayoutVec2 = [-Infinity, -Infinity];
	for (const point of ring) {
		for (const axis of [0, 1] as const) {
			min[axis] = Math.min(min[axis], point[axis]);
			max[axis] = Math.max(max[axis], point[axis]);
		}
	}
	return { min, max };
}

const roomRings = new WeakMap<LayoutVec2[], LayoutVec2[][]>();
function partitionOf(outline: LayoutVec2[]): LayoutVec2[][] {
	const cached = roomRings.get(outline);
	if (cached) return cached;
	const rings = convexRings(outline);
	roomRings.set(outline, rings);
	return rings;
}

function plane(room: CompiledRoom, kind: RoomPlane['kind'], lowest: number): RoomPlane {
	const floor = kind === 'floor';
	const y = floor ? room.floorElevation : room.ceilingElevation;
	const outline = floor ? room.floorPolygon : room.ceilingPolygon;
	return {
		kind,
		key: geometryId([kind, room.roomId]),
		room,
		y,
		outline,
		rings: partitionOf(outline),
		box: room.bounds2,
		bottom: y,
		top: y,
		soffit: floor && y > lowest + EPSILON,
	};
}

export function surfaceInputs(geometry: CompiledLayoutGeometry, voids: readonly SurfaceVoid[]) {
	const lowest = lowestFloorDatum(geometry);
	const planes: RoomPlane[] = [];
	const visit = (room: CompiledRoom) => {
		planes.push(plane(room, 'floor', lowest));
		if (room.overhead === 'closed') planes.push(plane(room, 'lid', lowest));
	};
	// Read retained Room slots without flattening the compiled Room array.
	if (!forEachRetainedCompiledRoom(geometry, visit)) geometry.rooms.forEach(visit);
	const carriers: Carrier[] = geometry.regions.map((region) => ({
		kind: 'carrier',
		key: geometryId(['carrier', region.regionId]),
		region,
		flat: region.form === undefined || region.form.kind === 'flat',
		box: region.bounds2,
		top: region.topY,
		bottom: region.bottomY,
	}));
	const byId = new Map(carriers.map((carrier) => [carrier.region.regionId, carrier]));
	const openings: VoidInput[] = voids.map((source) => {
		let [bottom, top] = source.span;
		for (const id of source.cuts) {
			const carrier = byId.get(id);
			if (!carrier) continue;
			bottom = Math.min(bottom, carrier.bottom);
			top = Math.max(top, carrier.top);
		}
		return {
			kind: 'void',
			key: geometryId(['void', source.id]),
			source,
			box: planBounds(source.ring),
			bottom,
			top,
		};
	});
	return {
		planes: planes.sort(byKey),
		carriers: carriers.sort(byKey),
		openings: openings.sort(byKey),
	};
}

export function planMeets(a: Extent, b: Extent, edgeContact = false): boolean {
	return ([0, 1] as const).every((axis) => {
		const overlap =
			Math.min(a.box.max[axis], b.box.max[axis]) - Math.max(a.box.min[axis], b.box.min[axis]);
		return edgeContact ? overlap >= 0 : overlap > 0;
	});
}

export function meets(a: SurfaceInput, b: SurfaceInput): boolean {
	return (
		a.bottom <= b.top + EPSILON &&
		b.bottom <= a.top + EPSILON &&
		planMeets(a, b, a.kind === 'carrier' && b.kind === 'carrier')
	);
}

export function sameInput(before: SurfaceInput, after: SurfaceInput): boolean {
	if (before.kind === 'carrier' && after.kind === 'carrier') return before.region === after.region;
	if (before.kind === 'void' && after.kind === 'void') return before.source === after.source;
	if ((before.kind === 'floor' || before.kind === 'lid') && before.kind === after.kind)
		return before.room === after.room && before.soffit === after.soffit;
	return false;
}
