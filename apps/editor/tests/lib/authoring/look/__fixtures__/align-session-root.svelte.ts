import { flushSync } from 'svelte';
import { createAlignSession } from '$lib/authoring/look/appearance/align-session.svelte';

export function mountAlignSession(deps: Parameters<typeof createAlignSession>[0]) {
	const box: { session?: ReturnType<typeof createAlignSession> } = {};
	const dispose = $effect.root(() => {
		box.session = createAlignSession(deps);
	});
	flushSync();
	if (box.session === undefined) throw new Error('Align session did not mount');
	return { session: box.session, flush: () => flushSync(), dispose };
}

export function reactiveCell<T>(initial: T) {
	let value = $state<T>(initial);
	return {
		get value(): T {
			return value;
		},
		set value(next: T) {
			value = next;
		},
	};
}
