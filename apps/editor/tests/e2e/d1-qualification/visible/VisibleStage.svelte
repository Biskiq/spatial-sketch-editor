<script lang="ts">
	/**
	 * The court on the production Stage binding: the compiled Layout drawn by the
	 * runtime Layout shell (the layer the Preview draws), the World optical scope
	 * and the D1 display bank. `withdraw()` is diagnostic only: it removes the bank
	 * to show LF5's direct sky alone at the same pose and gain.
	 */
	import { renderStageSnapshot } from '$lib/authoring/stage/shell/StageSnapshotRenderer.svelte';
	import { CALIBRATED_RESPONSE } from '$lib/render/presentation/reproduction';
	import { onMount } from 'svelte';
	import { T, useThrelte } from '@threlte/core';
	import { physicalGroundDatum } from '@portfolio/layout-core/geometry';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import { provideWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import VisitorLayoutShell from '$lib/visitor/VisitorLayoutShell.svelte';
	import { courtGeometry, HOLD, POSE, SKY } from './fixture';

	const geometry = courtGeometry();
	const resources = provideRenderResources({ spatialSkylight: true });
	const optics = provideWorldReflections(() => geometry, () => SKY);
	const { invalidate, camera, scene } = useThrelte();
	const owner = useCanvasRendererState();

	onMount(() => {
		camera.current.position.set(...POSE.eye);
		camera.current.lookAt(...POSE.target);
		Object.assign(window, {
			d1v: {
				async snapshot() {
					const { eye, target, fov } = POSE;
					const frame = await renderStageSnapshot(
						owner.renderer!, scene,
						{ viewId: 'court', sourceRevision: 'q', pose: { eye, target, fovDegrees: fov }, aspect: 960 / 600 },
						geometry.bounds ?? null, null, owner.backend!, null,
						CALIBRATED_RESPONSE, owner.renderer!.toneMappingExposure,
					);
					if (!frame || frame.encoding !== 'srgb8') throw new Error('Missing graded court snapshot');
					const x = Math.round(0.92 * frame.width);
					const y = Math.round(0.45 * frame.height);
					const i = 4 * (y * frame.width + x);
					return Array.from(frame.pixels.slice(i, i + 3));
				},
				backend: () => owner.backend,
				stats: optics.skylightStats,
				exposure: () => owner.renderer?.toneMappingExposure ?? null,
				withdraw() {
					resources.skylight!.installDisplay(null);
					invalidate();
				},
				redraw: () =>
					new Promise<void>((done) => {
						invalidate();
						requestAnimationFrame(() => requestAnimationFrame(() => done()));
					}),
			},
		});
		invalidate();
	});
</script>

<T.PerspectiveCamera makeDefault position={POSE.eye} fov={POSE.fov} near={0.05} far={2000} />
<WorldEnvironment sky={SKY} exposureHold={HOLD} bounds={geometry.bounds ?? null} groundY={physicalGroundDatum(geometry)} />
<VisitorLayoutShell {geometry} />
