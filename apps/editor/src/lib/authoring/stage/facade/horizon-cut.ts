/**
 * The Plan cut and depth, derived from the working horizon (§6.4).
 *
 * There is no cut control: every horizon move — scrub, detent, ownership —
 * recomputes these two parameters, and nothing else writes them. The binding is
 * a small owner so the coordinator only registers the consumer.
 */
import { stagePlanCut } from '../stage-plan-cut';
import type { StageHeightSheet, StageHorizonLevel } from '../stage-height-sheet';

export function createHorizonPlanCut(input: {
	readonly sheet: () => StageHeightSheet;
	readonly levels: () => readonly StageHorizonLevel[];
	readonly setParameters: (parameters: {
		readonly cutHeightMeters: number;
		readonly depthMeters: number;
	}) => void;
}): { apply(): void } {
	return {
		apply() {
			const sheet = input.sheet();
			const levels = input.levels();
			sheet.setLevels(levels);
			const cut = stagePlanCut({
				levels,
				levelId: sheet.levelId(),
				heightMeters: sheet.height(),
			});
			input.setParameters({
				cutHeightMeters: cut.cutHeightMeters,
				depthMeters: cut.depthMeters,
			});
		},
	};
}
