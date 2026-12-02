import type { CompiledRegion, CompiledRoom } from '../types';
import { LAYOUT_GEOMETRY_EPSILON as EPSILON } from '../openings';
import { convexRings, intersectRings, subtractRings } from './clip';
import type { Carrier, RoomPlane, VoidInput } from './inputs';
import { ownsRoomPlane, voidCutsPlane, type PlaneRank } from './precedence';
import type { CarrierMaterial, HorizontalSurfaceRef, RoomCover, SurfaceOwner } from './types';

export function ownerFor(room: CompiledRoom): SurfaceOwner {
	return { kind: 'room', id: room.roomId, floorId: room.floorId };
}

export function regionRef(region: CompiledRegion, face: 'top' | 'underside'): HorizontalSurfaceRef {
	return { kind: 'region-face', regionId: region.regionId, face };
}

export function exposedPlane(
	plane: RoomPlane,
	planes: readonly RoomPlane[],
	carriers: readonly Carrier[],
	openings: readonly VoidInput[],
	material: (carrier: Carrier, uncut?: boolean) => CarrierMaterial,
	rank: PlaneRank,
) {
	const owned = ownsRoomPlane(plane, planes, rank);
	const straddlers = carriers.filter(
		(carrier) =>
			carrier.flat && carrier.bottom <= plane.y + EPSILON && carrier.top >= plane.y - EPSILON,
	);
	const cuts = openings
		.filter(({ source }) => voidCutsPlane(source, plane.y))
		.flatMap(({ source }) => convexRings(source.ring));
	const uncut = straddlers.flatMap((carrier) => material(carrier, true).pieces);
	const rings = subtractRings(owned, [...uncut, ...cuts]);
	let cover: RoomCover | undefined;
	if (plane.kind === 'lid') {
		// Covered by a membrane or solid carrier even when that carrier's
		// visible underside is at a different elevation or has a Region ref.
		const solid = straddlers.flatMap((carrier) => material(carrier).pieces);
		const holes = subtractRings(intersectRings(plane.rings, cuts), solid);
		cover = holes.length ? 'perforated' : 'closed';
	}
	return { rings, cover };
}
