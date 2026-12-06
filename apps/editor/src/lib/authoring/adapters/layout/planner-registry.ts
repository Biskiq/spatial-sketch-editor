/**
 * The Layout adapter's one planner registry (ML8, §6.8–§6.11).
 *
 * Every Layout operation registers here, once, against this project's compile
 * context: Walls, Openings, Rooms, Regions and the Level writes the Card, the
 * Index and the Level control address. A refusal is a programming error — no
 * mark may promise an operation the authoring coordinator never received.
 */
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';

import { createLayoutCompileContext, plannerInContext } from './compile-context';
import { createDrawingPlanners } from './drawing-planners';
import { createFloorSpacePlanners } from './floor-space-planners';
import { createJoinPlanners } from './join-planners';
import { createLevelPlanners } from './level-planners';
import { architecturalMovementHost } from '$lib/authoring/movement-carry-host';
import { createOpeningPlanners } from './opening-planners';
import { createOpeningRepeatPlanners } from './opening-repeat';
import { createOpenSidePlanners } from './open-side-planners';
import { createLayoutPlanners } from './precision-planners';
import { createRegionPlanners } from './region-planners';
import { createRoomDuplicatePlanners } from './room-duplicate-planners';
import { createSpaceCreatePlanner } from './space-create-planners';
import { createSplitPlanners } from './split-planners';
import { createVoidPlanners } from './void-planners';

export function registerLayoutPlanners(
	compileContext: ReturnType<typeof createLayoutCompileContext>,
	register: StageAdapterServices['authoring']['registerPlanner'],
): readonly string[] {
	const planners = [
		...createLayoutPlanners(),
		...createDrawingPlanners(),
		...createSplitPlanners(),
		...createJoinPlanners(),
		...createRoomDuplicatePlanners(),
		...createOpenSidePlanners(),
		createSpaceCreatePlanner(),
		...createOpeningPlanners(),
		// V1c — Terrace and Flat Roof authoring through the same planners the
		// Card and the direct marks use.
		...createRegionPlanners(),
		// SP3 — Terrace (a floor and its Space) and Make a space on a floor's Card.
		...createFloorSpacePlanners(),
		// ML10 — authored openings: creation, contour, span, explicit targets and
		// the one delete that restores every carrier exactly.
		...createVoidPlanners(),
		// Repeat is one retained planner beside the other Opening operations, on
		// the same registry, admission and coordinator.
		...createOpeningRepeatPlanners(),
		// ML8 lifts the capability, so the Level operations the Card, the Index
		// and the Level control address join the same registry.
		// The carry host is the same one the Level Card's preview reads, so the
		// disclosure and the committed carry are one plan.
		...createLevelPlanners({ carryHost: architecturalMovementHost }),
	].map((planner) => plannerInContext(compileContext, planner));
	for (const planner of planners) {
		const registration = register(planner);
		if (registration.kind !== 'registered') {
			throw new Error(
				`Layout adapter planner "${planner.kind}" was refused: ${registration.reason} — ${registration.message}`,
			);
		}
	}
	return planners.map((planner) => planner.kind);
}
