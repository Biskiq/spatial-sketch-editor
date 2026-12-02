/** The Level-below ghost trace as Paper lines. */
import type { PlanFragment } from '@portfolio/layout-core/world';

/**
 * The Level-below ghost trace. It is not part of `plan.fragments` or the eligible
 * projection, so no pick provider can reach it; Paper draws the same plan geometry
 * with the hidden treatment so the storey beneath the working one reads as context.
 */
export function levelBelowLines<S, L extends number>(
	fragments: readonly PlanFragment[],
	segmentsOf: (fragment: PlanFragment) => S,
	layer: L,
) {
	return fragments.map((fragment, index) => ({
		key: `paper:below:${fragment.ref.sourceId}:${index}`,
		sourceId: fragment.ref.sourceId,
		stream: 'hidden' as const,
		layer,
		treatment: 'hidden' as const,
		elevationMeters: fragment.elevationMeters,
		segments: segmentsOf(fragment),
	}));
}
