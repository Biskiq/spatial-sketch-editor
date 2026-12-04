/**
 * Mounts the Stage height state outside a component.
 *
 * The state subscribes to the height sheet in `$effect` and derives the Level
 * notice, so it needs a disposable owner. Runes compile only in `.svelte.ts`.
 */
import { flushSync } from 'svelte';
import {
	createStageHeightState,
	type StageHeightState,
	type StageHeightStatePorts,
} from '$lib/authoring/stage/route/stage-height-state.svelte';

export function mountStageHeightState(ports: StageHeightStatePorts): {
	readonly state: StageHeightState;
	readonly flush: () => void;
	readonly dispose: () => void;
} {
	const box: { state?: StageHeightState } = {};
	let failure: unknown = null;
	const dispose = $effect.root(() => {
		try {
			box.state = createStageHeightState(ports);
		} catch (error) {
			failure = error;
		}
	});
	flushSync();
	if (failure !== null) throw failure;
	if (box.state === undefined) throw new Error('the Stage height state did not mount');
	return { state: box.state, flush: () => flushSync(), dispose };
}
