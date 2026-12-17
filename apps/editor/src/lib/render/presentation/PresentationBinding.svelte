<script lang="ts">
	/**
	 * Binds the surface's resolved display response to the live generation.
	 *
	 * It lives inside the Canvas so it can reach Threlte's scheduler: a response or
	 * exposure edit is a uniform change that owes exactly one visible frame, and
	 * nothing else (no optical rebuild, no capture, no shadow refresh).
	 */
	import { useThrelte } from '@threlte/core';
	import { useCanvasRendererState } from '../renderer-context';
	import type { ScenePresentation } from '@portfolio/project-model/units';
	import type { DisplayResponse } from './reproduction';
	import type { LensCameraSample } from './optics/thin-lens';

	let {
		surface = 'stage',
		response,
		inkLayer,
		presentation = null,
		lens = null
	}: {
		surface?: string;
		response: DisplayResponse;
		inkLayer: number | null;
		presentation?: ScenePresentation | null;
		lens?: LensCameraSample | null;
	} = $props();

	const { invalidate } = useThrelte();
	const state = useCanvasRendererState();

	$effect(() => {
		const presenter = state.presenter;
		if (presenter === null) return;
		presenter.setFrameRequester(invalidate);
		presenter.setInkLayer(inkLayer);
		presenter.setResponse(response);
		presenter.setPresentation(presentation);
		presenter.setLens(lens);
		// DEV-only witness: qualification reads the live generation's presenter
		// stats (lens resolution, frames, draws, attachment bytes) without
		// changing the production presenter or its frame loop.
		let published: { stats: () => unknown } | null = null;
		if (import.meta.env.DEV) {
			const global = globalThis as { __biskiqPresenterStatsBySurface?: Record<string, { stats: () => unknown }> };
			const bySurface = (global.__biskiqPresenterStatsBySurface ??= {});
			published = { stats: () => presenter.stats() };
			bySurface[surface] = published;
		}
		return () => {
			presenter.setFrameRequester(null);
			if (published !== null && import.meta.env.DEV) {
				const global = globalThis as { __biskiqPresenterStatsBySurface?: Record<string, { stats: () => unknown }> };
				if (global.__biskiqPresenterStatsBySurface?.[surface] === published) {
					delete global.__biskiqPresenterStatsBySurface[surface];
				}
			}
		};
	});
</script>
