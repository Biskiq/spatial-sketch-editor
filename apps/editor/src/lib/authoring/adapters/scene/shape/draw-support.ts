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
	type StageAdapterPort,
} from '$lib/authoring/stage/stage-adapter-host';
import { placementSupportAt, pointerFloorSupport } from '../pointer-support';
import type { ShapePoint } from './outline';

export type PointerSupport = {
	readonly point: ShapePoint;
	readonly raw: ShapePoint;
	readonly elevation: number;
	readonly choice: SceneSupportChoice | null;
};

/**
 * The support under one pointer position, resolved exactly as Place resolves
 * it: the visible ML4 upward face in 3D, the Plan cut downward, the snapped X/Z
 * and the canonical Layout support query at that point. The ray hit only says
 * which face is visible; its own height is never the drawing plane's Y.
 */
export function supportPoint(
	context: StageAdapterContext,
	css: readonly [number, number],
	stage: Pick<StageAdapterPort, 'plan' | 'heightSheet'>,
	altKey = false,
): PointerSupport | null {
	const support = placementSupportAt(
		context,
		{ css, altKey },
		draftingSnapIncrementMeters(context.drafting()),
		stage,
	);
	if (support === null) return null;
	const visible =
		context.evaluation.renderedReading === 'plan' ? null : pointerFloorSupport(context, css, null);
	const raw =
		visible?.kind === 'floor'
			? { u: visible.worldPoint[0], v: visible.worldPoint[2] }
			: { u: support.x, v: support.z };
	return {
		point: { u: support.x, v: support.z },
		raw,
		elevation: support.elevation,
		choice: support.choice,
	};
}
