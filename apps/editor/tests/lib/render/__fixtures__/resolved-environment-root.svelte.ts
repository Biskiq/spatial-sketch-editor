// Rune root for resolved-world-environment.test.ts (runes compile only in .svelte.ts).
import { flushSync } from 'svelte';
import type { SceneExposureHold, SceneSkySource } from '@portfolio/project-model/units';
import {
	resolveGeographicOpticalProduct,
	type GeographicOpticalProduct,
} from '$lib/render/geographic-environment';
import { createGeographicSkyScheduler } from '$lib/render/geographic-sky-scheduler';
import { createResolvedWorldEnvironment } from '$lib/render/resolved-world-environment.svelte';
import { createSkylightPublication } from '$lib/render/skylight/publication.svelte';

export function harness(initial: SceneSkySource | null, options: { gated?: boolean } = {}) {
	/** Stand-in for the spatial skylight: the opticalKeys whose lattice is installed. */
	let presented = $state.raw<ReadonlySet<string>>(new Set());
	const publication = createSkylightPublication();
	if (options.gated) publication.attach((product) => presented.has(product.opticalKey));
	let sky = $state<SceneSkySource | null>(initial);
	let hold = $state<SceneExposureHold | undefined>(undefined);
	const pending: Array<{ resolve: (product: GeographicOpticalProduct) => void; sky: SceneSkySource }> = [];
	const scheduler = createGeographicSkyScheduler({
		evaluate: (next) =>
			new Promise((resolve) => {
				pending.push({ sky: next, resolve });
			}),
	});
	let resolved!: ReturnType<typeof createResolvedWorldEnvironment>;
	const destroy = $effect.root(() => {
		resolved = createResolvedWorldEnvironment(
			{ sky: () => sky, exposureHold: () => hold, previewing: () => false },
			{ scheduler, publication },
		);
	});
	flushSync();
	return {
		get resolved() {
			return resolved;
		},
		pending,
		setSky(next: SceneSkySource | null) {
			sky = next;
			flushSync();
		},
		setHold(next: SceneExposureHold | undefined) {
			hold = next;
			flushSync();
		},
		async deliver() {
			// A product the optical cache already holds is delivered synchronously.
			const job = pending.shift();
			if (job === undefined) return;
			job.resolve(resolveGeographicOpticalProduct(job.sky as never, 'full'));
			await new Promise((resolve) => setTimeout(resolve, 0));
			flushSync();
		},
		present(opticalKey: string) {
			presented = new Set([...presented, opticalKey]);
			flushSync();
		},
		destroy,
	};
}

