/**
 * The support plane one drawing gesture works on.
 *
 * A Free run fixes its elevation and support choice at the first corner. Every
 * later corner, hover and close reads that plane directly instead of resolving
 * the visible face again, so crossing a different surface cannot rebase a run.
 * These helpers keep that rule and the CSS close/hit test out of the session
 * factory; they hold no state.
 */
import type { Vec3 } from '@portfolio/camera-core/camera';
import type { SceneSupportChoice } from '@portfolio/project-model/scene-planning';
import type { StageAdapterContext } from '$lib/authoring/stage/stage-adapter-host';
import { snapDraftingPoint } from '$lib/authoring/stage/stage-adapter-host';
import { pointerPlanePoint } from '../pointer-support';
import type { PointerSupport } from './draw-support';
import type { ShapePoint } from './outline';

const CLOSE_CSS_PX = 12;
const CLOSE_COARSE_CSS_PX = 22;

export function snapped(context: StageAdapterContext, point: ShapePoint): ShapePoint {
	const [u, v] = snapDraftingPoint([point.u, point.v], context.drafting());
	return { u, v };
}

export function retainedPoint(
	context: StageAdapterContext,
	css: readonly [number, number],
	elevation: number,
	choice: SceneSupportChoice | null,
): PointerSupport | null {
	const point = pointerPlanePoint(context, css, elevation);
	if (point === null) return null;
	const raw = { u: point[0], v: point[2] };
	return { point: snapped(context, raw), raw, elevation, choice };
}

export function drawingElevation(
	planeElevation: number | null,
	hover: PointerSupport | null,
	datum: number,
): number {
	return planeElevation ?? hover?.elevation ?? datum;
}

export function worldPointOnSupport(
	context: StageAdapterContext,
	point: ShapePoint,
	planeElevation: number | null,
	hover: PointerSupport | null,
): Vec3 {
	return [
		point.u,
		drawingElevation(planeElevation, hover, context.snapshot.domain.datumMeters),
		point.v,
	];
}

/** Whether a Stage-local point closes on the Free start. */
export function nearStart(
	context: StageAdapterContext,
	css: readonly [number, number],
	coarse: boolean,
	start: ShapePoint | undefined,
	planeElevation: number | null,
	hover: PointerSupport | null,
): boolean {
	if (start === undefined) return false;
	const projected = context.project(worldPointOnSupport(context, start, planeElevation, hover));
	if (projected === null) return false;
	const x = projected[0] - context.evaluation.rect.left;
	const y = projected[1] - context.evaluation.rect.top;
	return Math.hypot(css[0] - x, css[1] - y) <= (coarse ? CLOSE_COARSE_CSS_PX : CLOSE_CSS_PX);
}
