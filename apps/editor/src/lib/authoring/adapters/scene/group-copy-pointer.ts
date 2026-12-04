/**
 * The pointer facts one group-copy placement reads.
 *
 * `point` is the Stage's own any-hit surface (or its datum point): the overhead
 * and wall origins keep that X/Z and height. `support` is Place's visible,
 * snapped support — already on the Stage grid and pinned to the witness the
 * planner will commit — so the support origin stands exactly where a single
 * Place would. A picked underside qualifies the floor beneath that host
 * through Layout's support query.
 */
import {
	snapDraftingPlacement,
	type StageAdapterContext,
} from '$lib/authoring/stage/stage-adapter-host';
import { FLOOR_SUPPORT_TOLERANCES } from '@portfolio/layout-core/room';
import {
	resolveSceneSupportAtOrBelowOnGeometry,
	sceneSupportGenerationId,
} from '@portfolio/project-model/scene-planning';
import type { GroupCopyPointer } from './group-copy-contract';
import { pointerDatumPoint, pointerPlaceSupport } from './pointer-support';

export function groupCopyPointerAt(
	context: StageAdapterContext,
	css: readonly [number, number],
	snapStep: number | null,
): GroupCopyPointer | null {
	const ray = context.ray([
		css[0] + context.evaluation.rect.left,
		css[1] + context.evaluation.rect.top,
	]);
	if (ray === null) return null;
	const hit = context.pickScene(ray);
	const point = hit === null ? pointerDatumPoint(context, css) : hit.worldPoint;
	if (point === null || !point.every(Number.isFinite)) return null;
	const support = pointerPlaceSupport(context, css, snapStep);
	const overheadFloor =
		hit?.normal && hit.normal[1] < -1e-6 && hit.entityId === null
			? floorBelowHost(context, point, snapStep)
			: undefined;
	return {
		...(overheadFloor ? { overheadFloor } : {}),
		point: [point[0], point[1], point[2]],
		wallNormal: hit?.wallNormal ?? null,
		...(hit?.wallId !== undefined ? { wallId: hit.wallId } : {}),
		...(hit?.wallSide !== undefined ? { wallSide: hit.wallSide } : {}),
		support,
	};
}

function floorBelowHost(
	context: StageAdapterContext,
	point: readonly [number, number, number],
	step: number | null,
): GroupCopyPointer['overheadFloor'] {
	const { x, z } = snapDraftingPlacement([point[0], point[2]], step);
	// Leave a coplanar band below the underside, accounting for the resolver's
	// inclusive tolerance at its ceiling.
	const ceiling = point[1] - 2 * FLOOR_SUPPORT_TOLERANCES.coplanarElevationMeters;
	const floor = resolveSceneSupportAtOrBelowOnGeometry({
		geometry: context.snapshot.domain.geometry,
		generationId: sceneSupportGenerationId(context.snapshot.sourceContentId),
		point: [x, z],
		ceiling,
	});
	return floor.kind === 'resolved'
		? { kind: 'order-key', orderKey: floor.support.orderKey, generationId: floor.generationId }
		: floor;
}
