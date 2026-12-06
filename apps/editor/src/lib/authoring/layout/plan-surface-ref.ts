import type { Vec3 } from '@portfolio/camera-core/camera';
import type { CompiledLayoutGeometry, LayoutVec2 } from '@portfolio/layout-core/geometry';
import {
	surfaceKey,
	type LayoutGeometrySurfaceRef,
	type LayoutRegionSurfaceRef,
} from '@portfolio/layout-core/plan';
import { polygonContainsWithTolerance } from '@portfolio/layout-core/room';
import type { PlanSourceRef } from '@portfolio/layout-core/world';
import type { SceneRenderedHit } from '../scene/scene-pick-source';

/** Read the semantic face on the Region picked by the projected Plan fragment. */
export function planSurfaceRef(
	{ sourceId, sourceKind, subRef }: PlanSourceRef,
	geometry: CompiledLayoutGeometry,
	[x, , z]: Vec3,
): LayoutGeometrySurfaceRef | undefined {
	if (sourceKind === 'room-floor') return { kind: 'room-floor', roomId: sourceId };
	if (sourceKind !== 'region' || subRef?.kind !== 'component') return undefined;
	const face = subRef.componentId;
	if (face === 'edge') return { kind: 'region-face', regionId: sourceId, face };
	if (face !== 'top' && face !== 'underside') return undefined;

	const point: LayoutVec2 = [x, z];
	const facing = face === 'top' ? 'up' : 'down';
	let matched: LayoutGeometrySurfaceRef | undefined;
	for (const { owner, facing: side, ref, pieces } of geometry.surfaces ?? []) {
		if (owner.kind !== 'region' || owner.id !== sourceId || side !== facing) continue;
		if (
			ref.kind === 'room-soffit' ||
			!pieces.some(({ ring }) => polygonContainsWithTolerance(point, ring))
		)
			continue;
		if (matched && surfaceKey(matched) !== surfaceKey(ref)) return undefined;
		matched = ref;
	}
	return matched;
}

/**
 * SP3 §11: the carrier is a floor-backed Space's material, so selecting the
 * piece that Space owns on its own floor selects the Space. A walled Room's
 * claim on the slab keeps the landed physical selection.
 */
function followingSpaceFloor(
	ref: Pick<PlanSourceRef, 'sourceKind' | 'sourceId'>,
	geometry: CompiledLayoutGeometry,
	surfaceRef: LayoutGeometrySurfaceRef | undefined,
): Extract<LayoutGeometrySurfaceRef, { kind: 'room-floor' }> | null {
	if (ref.sourceKind !== 'region' || surfaceRef?.kind !== 'room-floor') return null;
	const roomId = surfaceRef.roomId;
	const followed = geometry.rooms.some(
		(room) => room.roomId === roomId && room.floorRegionId === ref.sourceId,
	);
	return followed ? surfaceRef : null;
}

/**
 * The 3D reading's hit on a drawn Region face. As in Plan, only a selection
 * resolves a floor-backed Space's claim on its own floor to the Space (§11);
 * every tool keeps the Region it hit.
 */
export function drawnRegionHit(
	drawn: Pick<SceneRenderedHit, 'surfaceRef' | 'worldPoint'> & {
		readonly region: LayoutRegionSurfaceRef;
	},
	geometry: CompiledLayoutGeometry,
	generationId: string,
	select: boolean,
) {
	const { regionId, face } = drawn.region;
	const room = select
		? followingSpaceFloor({ sourceKind: 'region', sourceId: regionId }, geometry, drawn.surfaceRef)
		: null;
	return {
		sourceId: room?.roomId ?? regionId,
		sourceKind: room?.kind ?? ('region' as const),
		generationId,
		stream: 'projected' as const,
		subRef: room ? null : { kind: 'component' as const, componentId: face },
		carrierId: regionId,
		...(drawn.surfaceRef ? { surfaceRef: drawn.surfaceRef } : {}),
		worldPoint: drawn.worldPoint,
	};
}

/**
 * Preserve physical selection while forwarding only a qualified semantic target to Paint.
 * Only a selection resolves a floor-backed Space's floor to the Space: every other tool
 * (Erase above all) keeps the Region it hit.
 */
export function planSurfaceHit(
	ref: PlanSourceRef,
	geometry: CompiledLayoutGeometry,
	worldPoint: Vec3,
	use: 'select' | 'paint' | 'tool',
) {
	const painting = use === 'paint';
	const surfaceRef = planSurfaceRef(ref, geometry, worldPoint);
	const room =
		painting && (surfaceRef?.kind === 'room-floor' || surfaceRef?.kind === 'room-lid')
			? surfaceRef
			: use === 'select'
				? followingSpaceFloor(ref, geometry, surfaceRef)
				: null;
	const carrier = ref.sourceKind === 'region';
	return {
		...ref,
		sourceId: room?.roomId ?? ref.sourceId,
		sourceKind: room?.kind ?? ref.sourceKind,
		subRef: room || (painting && carrier && !surfaceRef) ? null : ref.subRef,
		...(surfaceRef ? { surfaceRef } : {}),
		...(carrier ? { carrierId: ref.sourceId } : {}),
		worldPoint,
	};
}
