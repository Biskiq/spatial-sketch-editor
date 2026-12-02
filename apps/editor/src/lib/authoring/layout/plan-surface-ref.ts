import type { Vec3 } from '@portfolio/camera-core/camera';
import {
	pointStrictlyInsidePolygon,
	type CompiledLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import type { LayoutGeometrySurfaceRef } from '@portfolio/layout-core/plan';
import type { PlanSourceRef } from '@portfolio/layout-core/world';

/** Read the semantic face on the Region picked by the projected Plan fragment. */
export function planSurfaceRef(
	{ sourceId, sourceKind, subRef }: PlanSourceRef,
	geometry: CompiledLayoutGeometry,
	[x, , z]: Vec3,
): LayoutGeometrySurfaceRef | undefined {
	if (sourceKind === 'room-floor') return { kind: 'room-floor', roomId: sourceId };
	if (sourceKind !== 'region' || subRef?.kind !== 'component') return undefined;
	const face = subRef.componentId;
	if (face !== 'top' && face !== 'underside' && face !== 'edge') return undefined;
	const regionRef = { kind: 'region-face', regionId: sourceId, face } as const;
	if (face === 'edge') return regionRef;
	const point: LayoutVec2 = [x, z];
	for (const surface of geometry.surfaces ?? []) {
		if (
			surface.owner.kind !== 'region' ||
			surface.owner.id !== sourceId ||
			surface.facing !== (face === 'top' ? 'up' : 'down')
		)
			continue;
		if (
			surface.ref.kind !== 'room-soffit' &&
			surface.pieces.some(({ ring }) => pointStrictlyInsidePolygon(ring, point))
		)
			return surface.ref;
	}
	return regionRef;
}
