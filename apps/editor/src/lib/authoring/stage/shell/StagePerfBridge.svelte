<script lang="ts">
	/**
	 * Harness-gated Stage retention read.
	 *
	 * The P7 acceptance driver must observe that an emission-only edit keeps the
	 * drawn material and its GPU program/texture allocations instead of inferring
	 * it from a screenshot. This bridge is inert unless `__BISKIQ_PERF__` enabled
	 * the shared perf marks; it adds no product state and no second authority.
	 */
	import { onDestroy } from 'svelte';
	import { perfMarksEnabled } from '$lib/platform/perf-marks';
	import { useRenderResources } from '$lib/render/resources/render-resources';
	import type { MaterialStoreStats } from '$lib/render/resources/material-store';
	import { tryUseCanvasRendererState } from '$lib/render/renderer-context';
	import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';

	type StageStatsGlobal = typeof globalThis & {
		__BISKIQ_STAGE_STATS__?: () => {
			readonly materials: MaterialStoreStats;
			readonly geometries: number;
			readonly textures: number;
			readonly programs: number;
			readonly calls: number;
			/** The World reflection store's PMREM build ledger; `null` when no Sky is shown. */
			readonly reflections: ReturnType<NonNullable<ReturnType<typeof useWorldReflections>>['stats']> | null;
		};
	};

	if (perfMarksEnabled()) {
		const resources = useRenderResources();
		const rendererState = tryUseCanvasRendererState();
		const reflections = useWorldReflections();
		const target = globalThis as StageStatsGlobal;
		target.__BISKIQ_STAGE_STATS__ = () => {
			const info = rendererState?.renderer?.info;
			// WebGPURenderer tracks programs in memory; WebGLRenderer keeps the
			// legacy array, which its public Info type no longer declares.
			const memory = info?.memory as { readonly programs?: number } | undefined;
			const legacy = info as unknown as { readonly programs?: readonly unknown[] | null } | undefined;
			return {
				materials: resources.materials.stats(),
				geometries: info?.memory?.geometries ?? 0,
				textures: info?.memory?.textures ?? 0,
				programs: memory?.programs ?? legacy?.programs?.length ?? 0,
				calls: info?.render?.calls ?? 0,
				reflections: reflections?.stats() ?? null
			};
		};
		onDestroy(() => {
			delete target.__BISKIQ_STAGE_STATS__;
		});
	}
</script>
