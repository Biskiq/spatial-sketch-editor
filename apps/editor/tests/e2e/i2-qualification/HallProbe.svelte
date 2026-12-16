<script lang="ts">
	/**
	 * Read-only I2 observation of the mounted World: the skylight producer's
	 * stats (surface epoch, residency, D1), the Canvas's optical capacity ledger
	 * and renderer memory. Camera moves and the capacity limit are the only
	 * controls; both go through the same objects the product uses.
	 */
	import { useThrelte } from '@threlte/core';
	import type { Mesh, PerspectiveCamera } from 'three';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';

	let { camera }: { camera: () => PerspectiveCamera | undefined } = $props();
	const { scene, invalidate, renderer } = useThrelte();
	const owner = useCanvasRendererState();
	const reflection = useWorldReflections()!;
	function read() {
		const skylight = reflection.skylightStats() as Record<string, unknown> | undefined;
		// The imported GLB's own panel mesh, not the generic fallback.
		let screen = 0;
		scene.traverse((object) => {
			if ((object as Mesh).isMesh && object.name === 'i2-screen-panel') screen += 1;
		});
		const info = renderer.info as { memory?: { geometries?: number; textures?: number } };
		const view = camera();
		return {
			backend: owner.backend,
			now: performance.now(),
			camera: view ? view.position.toArray().map((v) => Number(v.toFixed(2))) : null,
			skylight: skylight ?? null,
			capacity: owner.opticalCapacity.stats(),
			coordinator: owner.opticalCoordinator?.stats() ?? null,
			screenMeshes: screen,
			device: (() => {
				const backend = (renderer as unknown as { backend: { device?: { limits: Record<string, number> }; parameters?: { requiredLimits?: object } } }).backend;
				return { sampled: backend.device?.limits.maxSampledTexturesPerShaderStage ?? null, required: backend.parameters?.requiredLimits ?? null };
			})(),
			memory: { geometries: info.memory?.geometries ?? 0, textures: info.memory?.textures ?? 0 },
		};
	}
	Object.assign(window, {
		i2Read: read,
		i2Camera(position: [number, number, number], target: [number, number, number]) {
			const view = camera();
			if (!view) throw new Error('No camera');
			view.position.set(...position);
			view.lookAt(...target);
			view.updateMatrixWorld();
			invalidate();
			return read();
		},
		i2Limits(limits: { gpu: number; cpu: number }) {
			owner.opticalCapacity.setLimits(limits);
			return owner.opticalCapacity.stats();
		},
	});
</script>
