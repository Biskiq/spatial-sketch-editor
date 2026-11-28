/**
 * The first declaring binding whose no-task surface tool owns the press.
 *
 * A tool such as D8p's armed group copy has no subject to select, so ordinary
 * selection routing cannot reach it. Registration order is the host's
 * deterministic order, and a throwing claim is a refusal, not a stolen press.
 */
import type { StageAdapterContext, StagePointerIntent } from './adapter-contract';

type NoSelectionBindings = ReadonlyMap<
	string,
	{
		readonly contributions: {
			readonly pointerWhenNoSelection?: () => boolean;
			readonly pointerIntent?: (
				intent: StagePointerIntent,
				context: StageAdapterContext,
			) => boolean;
		};
	}
>;

export function claimNoSelectionPress(
	bindings: NoSelectionBindings,
	intent: StagePointerIntent,
	context: StageAdapterContext,
): string | null {
	for (const [adapterId, binding] of bindings) {
		if (binding.contributions.pointerWhenNoSelection?.() !== true) continue;
		const claim = binding.contributions.pointerIntent;
		if (claim === undefined) continue;
		try {
			if (claim(intent, context)) return adapterId;
		} catch {
			// A throwing claim refuses; the press stays available to the next owner.
		}
	}
	return null;
}
