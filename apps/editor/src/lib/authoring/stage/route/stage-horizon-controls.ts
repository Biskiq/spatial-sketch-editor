/**
 * The shell's horizon controls: the gesture guard, the Sheet's setters, the
 * Level step and the state a rail reads back.
 *
 * The camera owns the lift and the fit; this module owns only the session
 * guards that must hold before either may happen. The refusal is stated, not
 * silent, because the creator's input did happen.
 */
import type { StageHeightState } from './stage-height-state.svelte';
import type { StageHorizonLevel, StageHorizonTarget } from '../stage-height-sheet';
import type { StageSession } from '../stage-session';

export type HorizonTarget = StageHorizonTarget;
export type HorizonTargetKind = 'level' | 'surface';
export type HorizonChangeCause = 'drag' | 'key' | 'tick';
export type HorizonNavigation = (target: HorizonTarget, kind: HorizonTargetKind) => void;

export function createStageHorizonControls(input: {
	readonly height: StageHeightState;
	readonly session: Pick<StageSession, 'gesture'>;
	readonly setNotice: (message: string) => void;
	readonly navigate?: HorizonNavigation;
	/** §6.5: explicit navigation to a Level's own floor, by the one Camera lift. */
	readonly navigateLevel?: (levelId: string) => void;
}) {
	/**
	 * A mid-drag Level change would replan work whose samples were taken on
	 * another horizon, so the Sheet is ignored while an authored gesture holds
	 * the Stage.
	 */
	function heldByGesture(): boolean {
		if (input.session.gesture() === null) return false;
		input.setNotice('The sheet stays put until the current gesture ends');
		return true;
	}

	function setHeight(heightMetersValue: number, cause: HorizonChangeCause): void {
		if (heldByGesture()) return;
		input.height.setHeight(heightMetersValue, cause);
	}

	function setHorizon(next: HorizonTarget, cause: HorizonChangeCause): void {
		if (heldByGesture()) return;
		input.height.setHorizon(next, cause);
	}

	function navigateHorizon(target: HorizonTarget, kind: HorizonTargetKind): void {
		if (heldByGesture()) return;
		input.navigate?.(target, kind);
	}

	function stepLevel(direction: 1 | -1): void {
		const target = levelStepTarget(
			{
				levels: input.height.levels,
				levelId: input.height.levelId,
				heightMeters: input.height.meters,
			},
			direction,
		);
		if (target !== null) navigateHorizon(target, 'level');
	}

	/** Session-only pin creation; pin removal is intentionally unexposed. */
	function addHeightPin(): void {
		input.height.addPin();
	}

	function setHeightPlaneActive(active: boolean): void {
		input.height.setPlaneActive(active);
	}

	/**
	 * The Level menu, Find and a Level Card action land on the destination's
	 * floor at height 0. A gesture that captured another horizon still holds
	 * the Stage, exactly as a rail navigation does.
	 */
	function navigateLevel(levelId: string): void {
		if (heldByGesture()) return;
		input.navigateLevel?.(levelId);
	}

	return {
		setHeight,
		setHorizon,
		navigateHorizon,
		navigateLevel,
		stepLevel,
		addHeightPin,
		setHeightPlaneActive,
	};
}

/**
 * The Level a PageUp/PageDown lands on, or null at the end of the catalog.
 *
 * PageDown first returns a raised horizon to the working Level's own floor
 * (§6.5 J11); only then does it step down a Level. PageUp always steps up.
 */
export function levelStepTarget(
	input: {
		readonly levels: readonly StageHorizonLevel[];
		readonly levelId: string;
		readonly heightMeters: number;
	},
	direction: 1 | -1,
): HorizonTarget | null {
	if (direction === -1 && input.heightMeters > 1e-9) {
		return { levelId: input.levelId, heightMeters: 0 };
	}
	const levels = [...input.levels].sort((a, b) => a.elevationMeters - b.elevationMeters);
	const index = levels.findIndex((level) => level.id === input.levelId);
	const next = levels[index < 0 ? 0 : index + direction];
	return next === undefined ? null : { levelId: next.id, heightMeters: 0 };
}

/** The rail's read-only state, grouped so the shell's return stays a list. */
export function horizonReadState(height: StageHeightState) {
	return {
		get heightLevelId() {
			return height.levelId;
		},
		get heightLevels() {
			return height.levels;
		},
		get heightWorldMeters() {
			return height.worldMeters;
		},
		get heightMinMeters() {
			return height.minMeters;
		},
		get heightMaxMeters() {
			return height.maxMeters;
		},
		get heightLevelNotice() {
			return height.levelNotice;
		},
	};
}

type HorizonReadState = ReturnType<typeof horizonReadState>;

/**
 * Attach the rail's getters without evaluating them: an object spread would
 * freeze today's values, while descriptors keep the shell's contract reactive.
 */
export function withHorizonReadState(height: StageHeightState) {
	return <T extends object>(target: T): T & HorizonReadState =>
		Object.defineProperties(
			target,
			Object.getOwnPropertyDescriptors(horizonReadState(height)),
		) as T & HorizonReadState;
}
