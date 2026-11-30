/**
 * §6.5 Level steps: PageUp and PageDown move the working Level by elevation,
 * never by a Sheet tick.
 *
 * Text entry has already returned by the time this runs, and a focused control
 * that pages natively (the Index list, a Card field, the Sheet's slider, which
 * handles the keys itself) keeps the keys: `stageKeyFromControl` covers all of
 * them, so this only fires on the Stage itself.
 */
import { stageKeyFromControl } from '../stage-input';

export function handleLevelStepKey(
	event: KeyboardEvent,
	input: {
		readonly lens: () => 'world' | 'experience';
		readonly stepLevel: (direction: 1 | -1) => void;
	},
): boolean {
	if (event.key !== 'PageUp' && event.key !== 'PageDown') return false;
	if (input.lens() !== 'world') return false;
	if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return false;
	if (stageKeyFromControl(event.target)) return false;
	event.preventDefault();
	input.stepLevel(event.key === 'PageUp' ? 1 : -1);
	return true;
}
