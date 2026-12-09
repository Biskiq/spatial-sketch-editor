<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { T, useThrelte } from '@threlte/core';
	import { geographicSkyFrom } from '@portfolio/project-model/units';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import { provideWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import { createQualificationFixture } from '../lf3-qualification/qualification-fixture';
	import { createSpecimen, readPatches } from './specimen';
	import { inspectVisibility, referencePatches } from './reference';
	import { measureDrawCost } from './draw-cost';

	let sky = $state(geographicSkyFrom({
		site: { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 },
		instant: { utcSeconds: 1742472000, offsetMinutes: -240 },
		atmosphere: { haze: 0.15 },
	}));
	let previewing = $state(false);
	let assetsReady = $state(false);
	const bounds = { min: [-4, 0, -4], max: [8, 6, 6] } as const;
	let hold = $state({ mode: 'held' as const, baselineEV: -12 });
	const resources = provideRenderResources({ spatialSkylight: true });
	const geometry = createQualificationFixture().geometry;
	const optics = provideWorldReflections(() => geometry, () => sky, { previewing: () => previewing });
	const { scene, invalidate, camera } = useThrelte();
	const owner = useCanvasRendererState();
	const specimen = createSpecimen(resources, new URLSearchParams(location.search).has('penetration'));
	onDestroy(() => {
		specimen.dispose();
		resources.dispose();
	});

	onMount(() => {
		void specimen.load().then(() => {
			assetsReady = true;
			optics.markWorldChanged();
		});
		const unregister = optics.registerCaptureRoot(specimen.root, 'shell');
		camera.current.lookAt(2, 2.5, 2);
		invalidate();
		Object.assign(window, {
			lf5: {
				backend: owner.backend,
				stats: optics.skylightStats,
				ready: () => assetsReady,
				setExposure(baselineEV: number) { hold = { mode: 'held', baselineEV }; },
				orbit() { camera.current.position.set(3.2, 1.5, 2.8); camera.current.lookAt(2.5, 1.2, 0); invalidate(); },
				// LF5 qualifies the direct sky field against a sky-only reference. Its
				// shell casts no Sun shadow, so the LF6 bounce is detached for the read;
				// reflected light is qualified by lf6-qualification.
				read: async () => {
					resources.skylight!.installDisplay(null);
					return {
						...await readPatches(owner.renderer!, scene, specimen.patches, sky),
						reference: referencePatches(specimen, sky),
					};
				},
				drawCost: () => measureDrawCost(owner.renderer!, scene, camera.current),
				checkFaces: (point: [number, number, number]) => inspectVisibility(owner.renderer!, specimen, point),
				open() {
					specimen.setMode('open');
					optics.markWorldChanged();
				},
				close() {
					specimen.setMode('sealed');
					optics.markWorldChanged();
				},
				cutout() { specimen.setMode('cutout'); optics.markWorldChanged(); },
				relight() {
					sky = geographicSkyFrom({ ...sky, instant: { ...sky.instant, utcSeconds: sky.instant.utcSeconds + 3600 } });
				},
				preview(active: boolean) { previewing = active; },
			},
		});
		return unregister;
	});
</script>

<T.PerspectiveCamera makeDefault position={[-5, 5, -8]} fov={57} />
<T is={specimen.root} />
<WorldEnvironment {sky} exposureHold={hold} {bounds} groundY={0} />
