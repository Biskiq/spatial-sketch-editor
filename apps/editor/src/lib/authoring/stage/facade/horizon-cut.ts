/**
 * The Plan cut and depth, derived from the working horizon (§6.4).
 *
 * There is no cut control: every horizon move — scrub, detent, ownership —
 * recomputes these two parameters, and nothing else writes them. The binding is
 * a small owner so the coordinator only registers the consumer.
 */
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import { stagePlanCut } from '../stage-plan-cut';
import { nextStoreySlabUndersides } from '../stage-reveal-interior';
import type { StageHeightSheet, StageHorizonLevel } from '../stage-height-sheet';

export function createHorizonPlanCut(input: {
	readonly sheet: () => StageHeightSheet;
	readonly levels: () => readonly StageHorizonLevel[];
	/** The accepted compile, for the next storey's slab undersides (§6.4's `B`). */
	readonly geometry: () => Pick<CompiledLayoutGeometry, 'regions'>;
	readonly setParameters: (parameters: {
		readonly cutHeightMeters: number;
		readonly depthMeters: number;
		readonly datumMeters: number;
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
				nextStoreySlabUndersidesMeters: slabUndersides(levels, sheet, input.geometry()),
			});
			// The cut height is relative to the sheet's Level, so the Plan evaluates
			// at that datum, not the admitted Layout one (Go to level, §6.4).
			input.setParameters({
				cutHeightMeters: cut.cutHeightMeters,
				depthMeters: cut.depthMeters,
				datumMeters: cut.cutWorldMeters - cut.cutHeightMeters,
			});
		},
	};
}

/** The undersides the cut clamps to, read at the sheet's current horizon. */
export function slabUndersides(
	levels: readonly StageHorizonLevel[],
	sheet: Pick<StageHeightSheet, 'levelId' | 'height'>,
	geometry: Pick<CompiledLayoutGeometry, 'regions'>,
): readonly number[] {
	const datum = levels.find((level) => level.id === sheet.levelId())?.elevationMeters ?? 0;
	return nextStoreySlabUndersides({
		geometry,
		levels,
		horizonMeters: datum + sheet.height(),
	});
}
