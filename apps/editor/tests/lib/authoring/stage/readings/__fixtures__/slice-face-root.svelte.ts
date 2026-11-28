/**
 * Mounts the Slice host outside a component (SL3a).
 *
 * The host starts effects — the lens/preview teardown, and the Face port it is
 * given — so it must be created inside an effect root. Runes are compiled only in
 * `.svelte.ts` modules, which is why the mount lives here and not in the plain test.
 * The lens, preview and snapshot cells are real dependencies: assigning any of them
 * re-runs the host's effects exactly as the route's own state change does.
 */
import { flushSync } from 'svelte';

import type { ViewportEvaluation } from '@portfolio/camera-core/viewport';

import type { StageReadSnapshot } from '$lib/authoring/stage/accepted-read';
import { createSliceHost } from '$lib/authoring/stage/readings/slice-host.svelte';

type SliceHostInput = Parameters<typeof createSliceHost>[0];

export type SliceFaceRoot = {
	readonly host: ReturnType<typeof createSliceHost>;
	setLens(lens: 'world' | 'experience'): void;
	setPreviewing(previewing: boolean): void;
	setSnapshot(snapshot: StageReadSnapshot | null): void;
	flush(): void;
	dispose(): void;
};

export function mountSliceHost(input: {
	readonly draw: SliceHostInput['draw'];
	readonly shell: SliceHostInput['shell'];
	readonly evaluation: () => ViewportEvaluation | null;
	readonly face: SliceHostInput['face'];
	readonly snapshot: StageReadSnapshot | null;
}): SliceFaceRoot {
	let lens = $state<'world' | 'experience'>('world');
	let previewing = $state(false);
	let snapshot = $state<StageReadSnapshot | null>(input.snapshot);
	const box: { host?: ReturnType<typeof createSliceHost> } = {};
	let failure: unknown = null;
	const dispose = $effect.root(() => {
		try {
			box.host = createSliceHost({
			draw: input.draw,
			shell: input.shell,
			snapshot: () => snapshot,
			lens: () => lens,
			previewing: () => previewing,
				evaluation: input.evaluation,
			selection: () => null,
			face: input.face
			});
		} catch (error) {
			failure = error;
		}
	});
	flushSync();
	if (failure !== null) throw failure;
	if (box.host === undefined) throw new Error('the Slice host did not mount');
	return {
		host: box.host,
		setLens(next) {
			lens = next;
		},
		setPreviewing(next) {
			previewing = next;
		},
		setSnapshot(next) {
			snapshot = next;
		},
		flush: () => flushSync(),
		dispose
	};
}
