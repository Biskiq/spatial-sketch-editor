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
	import type { DisplayResponse } from './reproduction';

	let { response, inkLayer }: { response: DisplayResponse; inkLayer: number | null } = $props();

	const { invalidate } = useThrelte();
	const state = useCanvasRendererState();

	$effect(() => {
		const presenter = state.presenter;
		if (presenter === null) return;
		presenter.setFrameRequester(invalidate);
		presenter.setInkLayer(inkLayer);
		presenter.setResponse(response);
		return () => presenter.setFrameRequester(null);
	});
</script>
