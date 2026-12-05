<script lang="ts">
	/**
	 * Harness-gated camera read for the shared Canvas host.
	 *
	 * The P10 fidelity witness must prove the actual camera pose, projection and
	 * drawing-buffer size of each surface (Stage, Detached Preview, prepared
	 * fixture) rather than trusting the saved View it asked for. This probe is
	 * inert unless `__BISKIQ_PERF__` enabled the shared perf marks, exactly like
	 * `StagePerfBridge`; it adds no product state, no second camera authority and
	 * no evaluation of its own. It reports the camera the renderer is drawing with.
	 *
	 * Reads are keyed by surface because the editor can hold more than one Canvas
	 * host at a time (for example a Finish tile host); the last host of a surface
	 * is the one an observation of that surface means.
	 */
	import { useThrelte } from '@threlte/core';
	import { onDestroy } from 'svelte';
	import { PerspectiveCamera } from 'three';
	import { perfMarksEnabled } from '$lib/platform/perf-marks';

	let { surface }: { surface: string } = $props();

	type CameraRead = {
		readonly position: [number, number, number];
		readonly forward: [number, number, number];
		readonly fov: number | null;
		readonly near: number | null;
		readonly far: number | null;
		readonly aspect: number | null;
		readonly projection: readonly number[];
		readonly canvas: { readonly width: number; readonly height: number };
	};

	if (perfMarksEnabled()) {
		const { camera, renderer } = useThrelte();
		const target = globalThis as {
			__BISKIQ_CANVAS_CAMERAS__?: Record<string, () => CameraRead>;
		};
		const registry = (target.__BISKIQ_CANVAS_CAMERAS__ ??= {});
		const read = (): CameraRead => {
			const view = camera.current;
			if (!(view instanceof PerspectiveCamera)) {
				throw new Error('The camera probe needs the active perspective camera.');
			}
			view.updateMatrixWorld();
			const world = view.matrixWorld.elements;
			const dom = renderer.domElement;
			return {
				position: [world[12]!, world[13]!, world[14]!],
				// Column 3 of the world matrix is the camera's -Z (looking) axis.
				forward: [-world[8]!, -world[9]!, -world[10]!],
				fov: typeof view.fov === 'number' ? view.fov : null,
				near: typeof view.near === 'number' ? view.near : null,
				far: typeof view.far === 'number' ? view.far : null,
				aspect: typeof view.aspect === 'number' ? view.aspect : null,
				projection: Array.from(view.projectionMatrix.elements),
				canvas: { width: dom.width ?? 0, height: dom.height ?? 0 }
			};
		};
		registry[surface] = read;
		onDestroy(() => {
			if (registry[surface] !== read) return;
			delete registry[surface];
			if (Object.keys(registry).length === 0) delete target.__BISKIQ_CANVAS_CAMERAS__;
		});
	}
</script>
