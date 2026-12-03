/**
 * The visible support under a drawn object's pointer.
 *
 * The ray hit only says which upward face the creator can see; the canonical
 * Layout query at the snapped X/Z is the accepted support. Keeping this read
 * beside the draw session, rather than inside it, leaves the gesture state and
 * the planner call in one module while the pointer/support math stays in
 * `../pointer-support`.
 */
import type { SceneSupportChoice } from '@portfolio/project-model/scene-planning';
import {
	draftingSnapIncrementMeters,
	type StageAdapterContext,
} from '$lib/authoring/stage/stage-adapter-host';
import { pointerFloorSupport, pointerPlaceSupport } from '../pointer-support';
import type { ShapePoint } from './outline';

export type PointerSupport = {
	readonly point: ShapePoint;
	readonly raw: ShapePoint;
	readonly elevation: number;
	readonly choice: SceneSupportChoice | null;
};

/**
 * The visible support under one pointer position, resolved exactly as Place
 * resolves it: the visible ML4 upward face, the snapped X/Z and the canonical
 * Layout support query at that point. The ray hit only says which face is
 * visible; its own height is never the drawing plane's Y.
 */
export function supportPoint(
	context: StageAdapterContext,
	css: readonly [number, number],
): PointerSupport | null {
	const visible = pointerFloorSupport(context, css, null);
	if (visible.kind !== 'floor') return null;
	const support = pointerPlaceSupport(
		context,
		css,
		draftingSnapIncrementMeters(context.drafting()),
	);
	if (support === null) return null;
	return {
		point: { u: support.x, v: support.z },
		raw: { u: visible.worldPoint[0], v: visible.worldPoint[2] },
		elevation: support.elevation,
		choice: support.choice,
	};
}
