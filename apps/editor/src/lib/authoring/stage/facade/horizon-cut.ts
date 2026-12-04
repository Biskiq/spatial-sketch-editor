/**
 * The Plan cut and depth, derived from the working horizon (§6.4).
 *
 * There is no cut control: every horizon move — scrub, detent, ownership —
 * recomputes these two parameters, and nothing else writes them. The binding is
 * a small owner so the coordinator only registers the consumer.
 *
 * ML8: Layout authoring binds the working Level its horizon names, so a change
 * of working Level rebinds the adapters exactly as a lens change does: no
 * gesture, preview or capture survives into another storey. Writers already in
 * flight are left alone: each carries the Level it captured, so it still lands
 * on its own storey. Selection survives too, because an edit follows its
 * subject's Level rather than the working one.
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
	readonly rebind: {
		isLive(): boolean;
		readonly contributions: { resetMarks(): void };
		rebindAdapters(): unknown;
		notifyAdaptersChanged(): void;
	};
}): { apply(): void; dispose(): void } {
	const { rebind } = input;
	let boundLevelId = input.sheet().levelId();
	const planCut = {
		dispose: () => unsubscribe(),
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
	// One consumer: mount, replacement and every horizon move push the cut.
	// The rebind does not hang on the cut: a cut that throws must not leave the
	// adapters bound to the storey the horizon has already left.
	const unsubscribe = input.sheet().subscribeHorizon('plan-cut', (horizon) => {
		try {
			planCut.apply();
		} finally {
			if (horizon.levelId !== boundLevelId && rebind.isLive()) {
				boundLevelId = horizon.levelId;
				rebind.contributions.resetMarks();
				rebind.rebindAdapters();
				rebind.notifyAdaptersChanged();
			}
		}
	});
	return planCut;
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
