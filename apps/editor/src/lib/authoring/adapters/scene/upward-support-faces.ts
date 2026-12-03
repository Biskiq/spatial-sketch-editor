import type {
	CompiledLayoutGeometry,
	HorizontalSurfaceRef,
	LayoutVec2,
	SurfaceOwner,
} from '@portfolio/layout-core/geometry';

/**
 * Where a visible upward support came from, qualified by the ML4 physical
 * surface that published it.
 *
 * `ref`, `owner` and `digest` are present for an authored face. They let a
 * caller that resolves support more than once prove it is looking at the same
 * surface, including two claimed pieces of one Room plane. The datum fallback
 * has no authored provenance.
 */
export type FloorSupportSurface =
	| {
			readonly kind: 'room-floor';
			readonly roomId: string;
			readonly ref?: HorizontalSurfaceRef;
			readonly owner?: SurfaceOwner;
			readonly digest?: string;
	  }
	| {
			readonly kind: 'region-top';
			readonly regionId: string;
			readonly ref?: HorizontalSurfaceRef;
			readonly owner?: SurfaceOwner;
			readonly digest?: string;
	  }
	| { readonly kind: 'datum' };

/** The support surface identity of one compiled face, provenance included. */
export function supportSurface(face: UpwardSupportFace): FloorSupportSurface {
	const provenance = {
		...(face.ref === undefined ? {} : { ref: face.ref }),
		...(face.owner === undefined ? {} : { owner: face.owner }),
		...(face.digest === undefined ? {} : { digest: face.digest }),
	};
	return face.kind === 'room-floor'
		? { kind: 'room-floor', roomId: face.roomId!, ...provenance }
		: { kind: 'region-top', regionId: face.regionId!, ...provenance };
}

/** One compiled upward face a pointer ray may stand on. */
export type UpwardSupportFace = {
	readonly id: string;
	readonly kind: 'room-floor' | 'region-top';
	readonly polygon: readonly LayoutVec2[];
	readonly elevation: number;
	readonly roomId?: string;
	readonly regionId?: string;
	/** The ML4 surface's ref, owner and digest; absent on a legacy room floor. */
	readonly ref?: HorizontalSurfaceRef;
	readonly owner?: SurfaceOwner;
	readonly digest?: string;
};

/**
 * The compiled upward faces of one Layout, in no priority order.
 *
 * Only a Room floor and a floor-role region top offer upward support. A face
 * with no usable boundary is skipped rather than guessed at.
 */
export function upwardSupportFaces(geometry: CompiledLayoutGeometry): readonly UpwardSupportFace[] {
	const faces: UpwardSupportFace[] = [];
	if (geometry.surfaces) {
		const walkable = new Set(
			geometry.regions.filter(({ role }) => role === 'floor').map(({ regionId }) => regionId),
		);
		for (const surface of geometry.surfaces) {
			const { ref } = surface;
			if (surface.facing !== 'up' || ref.kind === 'room-lid' || ref.kind === 'room-soffit')
				continue;
			if (ref.kind === 'region-face' && !walkable.has(ref.regionId)) continue;
			for (const { ring, evaluation } of surface.pieces) {
				if (evaluation.kind !== 'flat') continue;
				faces.push(
					ref.kind === 'room-floor'
						? {
								id: surface.digest,
								kind: ref.kind,
								roomId: ref.roomId,
								polygon: ring,
								elevation: evaluation.elevation,
								ref,
								owner: surface.owner,
								digest: surface.digest,
							}
						: {
								id: surface.digest,
								kind: 'region-top',
								regionId: ref.regionId,
								polygon: ring,
								elevation: evaluation.elevation,
								ref,
								owner: surface.owner,
								digest: surface.digest,
							},
				);
			}
		}
		return faces;
	}
	for (const room of geometry.rooms) {
		if (room.floorPolygon.length < 3 || !Number.isFinite(room.floorElevation)) continue;
		faces.push({
			id: `room-floor:${room.roomId}`,
			kind: 'room-floor',
			polygon: room.floorPolygon,
			elevation: room.floorElevation,
			roomId: room.roomId,
			owner: { kind: 'room', id: room.roomId, floorId: room.floorId },
		});
	}
	for (const region of geometry.regions) {
		if (region.role !== 'floor') continue;
		if (region.footprint.length < 3 || !Number.isFinite(region.topY)) continue;
		faces.push({
			id: `region-top:${region.regionId}`,
			kind: 'region-top',
			polygon: region.footprint,
			elevation: region.topY,
			regionId: region.regionId,
			owner: { kind: 'region', id: region.regionId, floorId: region.floorId },
		});
	}
	return faces;
}
