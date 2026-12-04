/**
 * Room → Add a floor above (ML8, §6.9): one capture from preview to install.
 *
 * The disclosure and the accepted intent share one `LayoutIdCapture`, and the
 * follow-up reads the identities the installed operation reported: navigation
 * goes to the Level the plan used (minted or reused) and the selection is the
 * new Room on it. Nothing is inferred from a before/after diff of Level ids,
 * which misses a reused Level and could pick an unrelated one.
 */
import {
	FLOOR_ABOVE_DEFAULT_SLAB_THICKNESS,
	formatLevelElevation,
	planAddFloorAbove,
	type OverheadOverRoomChoice,
} from '@portfolio/layout-core/level';
import { mintLayoutIdCapture, type LayoutIdCapture } from '@portfolio/layout-core/plan';
import type {
	StageAdapterServices,
	StageCardAction,
	StageCardActionOutcome,
} from '$lib/authoring/stage/stage-adapter-host';
import { stageLayout } from '$lib/authoring/stage/stage-adapter-host';
import { roomFloorAboveIntent } from './level-card';

export type FloorAboveInput = {
	readonly roomId: string;
	readonly slabThickness?: number;
	readonly overhead?: Readonly<Record<string, OverheadOverRoomChoice>>;
};

/** The canonical plan for one capture against the current accepted Layout. */
export function planFloorAbove(
	services: StageAdapterServices,
	input: FloorAboveInput,
	capture: LayoutIdCapture,
): ReturnType<typeof planAddFloorAbove> {
	const snapshot = services.stage.snapshot();
	return planAddFloorAbove(stageLayout(snapshot), snapshot.domain.geometry, input, capture);
}

/**
 * Accept one floor-above with `capture`, then navigate to the installed
 * operation's Level and select its new Room. The plan is re-read against the
 * exact snapshot the intent captures, and the follow-up runs only when the
 * installed change names that Room.
 */
export async function acceptFloorAbove(
	services: StageAdapterServices,
	input: FloorAboveInput,
	capture: LayoutIdCapture,
): Promise<StageCardActionOutcome> {
	const plan = planFloorAbove(services, input, capture);
	const outcome = await services.authoring.accept(
		roomFloorAboveIntent(services, { ...input, capture }),
	);
	if (outcome.kind === 'refused') return { kind: 'refused', message: outcome.message };
	if (outcome.kind !== 'installed') return { kind: 'no-op', message: 'No floor was added.' };
	services.stage.notifySurfaceChange();
	const made = plan.kind === 'planned' ? plan.floorAbove : undefined;
	const installed = outcome.changes?.some(({ subjectIds }) =>
		subjectIds.includes(made?.roomId ?? ''),
	);
	if (plan.kind !== 'planned' || made === undefined || installed !== true)
		return { kind: 'accepted' };
	services.levels?.navigate(plan.levelId);
	const fresh = services.stage.snapshot();
	const reference = {
		sourceId: made.roomId,
		sourceKind: 'room-floor',
		generationId: fresh.compileGeneration,
	} as const;
	services.stage.select({ ...reference, ref: { ...reference, stream: 'projected', subRef: null } });
	return { kind: 'accepted' };
}

/**
 * The Room Card's quick `Add a floor above` action: the planner's own words
 * for the new (or reused) Level, the slab and the copied enclosure, and the
 * same capture at commit.
 */
export function roomFloorAboveAction(
	services: StageAdapterServices,
	roomId: string,
	roomName: string,
): StageCardAction {
	const capture = mintLayoutIdCapture();
	const plan = planFloorAbove(services, { roomId }, capture);
	const made = plan.kind === 'planned' ? plan.floorAbove : undefined;
	const level =
		plan.kind === 'planned'
			? plan.document.levels.find(({ id }) => id === plan.levelId)
			: undefined;
	const walls = made === undefined ? 0 : made.createdWallIds.length;
	const detail =
		plan.kind !== 'planned'
			? plan.message
			: level === undefined || made === undefined
				? 'Adds a storey above this room.'
				: `${made.levelCreated ? 'Adds' : 'Uses'} ${level.name} at ${formatLevelElevation(level.elevation)}${made.slabRegionId === undefined ? '' : ` with a ${FLOOR_ABOVE_DEFAULT_SLAB_THICKNESS.toFixed(2)} m slab`} and copies ${roomName}'s ${walls === 1 ? 'wall' : 'walls'}. Nothing stays linked, and ${level.name} becomes the working level.`;
	return {
		id: 'layout-room-floor-above',
		label: 'Add a floor above',
		group: 'secondary',
		disabled: plan.kind !== 'planned',
		detail,
		run: () => acceptFloorAbove(services, { roomId }, capture),
	};
}
