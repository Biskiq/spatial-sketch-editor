<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { T } from '@threlte/core';
	import type { PerspectiveCamera, Plane } from 'three';
	import type { UnitRuntimeReady } from '@portfolio/project-model/units';
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import { createStageClip, setStageClip } from '$lib/authoring/stage/slice/stage-clip';
	import VisitorLayoutShell from '$lib/visitor/VisitorLayoutShell.svelte';
	import VisitorEntities from '$lib/visitor/VisitorEntities.svelte';
	import HallProbe from './HallProbe.svelte';
	import { CALIBRATED_RESPONSE, type DisplayResponse } from '$lib/render/presentation/reproduction';
	import type { StageReading } from './hall';

	type Pose = { position: [number, number, number]; target: [number, number, number]; fov: number };
	let {
		initial,
		pose,
		modelUrls,
		host,
		skylight = true,
	}: {
		initial: UnitRuntimeReady;
		pose: Pose;
		modelUrls: ReadonlyMap<string, string>;
		/** `stage` mirrors the Stage Canvas's clip and readings; `preview` is detached visitor Preview. */
		host: 'stage' | 'preview';
		/** The production spatial skylight (LF + D1); off is the negative control's World. */
		skylight?: boolean;
	} = $props();
	// The World's display response (calibrated, or `spatial-v1` at an exposure):
	// presentation only, never an optical input.
	let response = $state<DisplayResponse>(CALIBRATED_RESPONSE);
	export function expose(ev: number | null) {
		response = ev === null ? CALIBRATED_RESPONSE : { kind: 'spatial-v1', exposureEV: ev };
	}
	// The accepted source the World shows; an edit or Undo replaces it in place,
	// as the Stage's accepted read and visitor Preview do.
	let runtime = $state(untrack(() => initial));
	export function replace(next: UnitRuntimeReady) {
		runtime = next;
	}
	// The Stage Canvas's clip, published and wired into the resources as StageCanvas does.
	const stageClip = untrack(() => host) === 'stage' ? setStageClip(createStageClip()) : null;
	const spatialSkylight = untrack(() => skylight);
	const resources = provideRenderResources(
		stageClip === null
			? { spatialSkylight }
			: {
					spatialSkylight,
					clippingPlanes: stageClip.planes as Plane[],
					clipMasks: (cutaway) => stageClip.clipMasks(cutaway),
				},
	);
	let reading = $state<StageReading | null>(null);
	/** Apply a Stage reading (Lift, cutaway, Level Slice), or reset with `null`. */
	export function read(next: StageReading | null) {
		if (stageClip === null) throw new Error('Readings belong to the Stage host');
		reading = next;
		stageClip.apply(next === null ? null : { kind: 'level', cutY: next.sliceY, lowerY: null });
		stageClip.setCutawayTop(next === null ? null : next.cutawayTop);
	}
	onDestroy(resources.dispose);
	const scene = $derived(runtime.runtimeScene);
	const sky = $derived(scene.environment?.sky ?? null);
	let view: PerspectiveCamera | undefined;
	function setCamera(value: PerspectiveCamera) {
		view = value;
		value.position.set(...pose.position);
		value.lookAt(...pose.target);
	}
</script>

<CanvasHost surface={host} renderMode="always" {response}>
	{#snippet children()}
		<WorldReflectionScope layout={runtime.geometry} {sky}>
			<T.PerspectiveCamera makeDefault fov={pose.fov} near={0.1} far={2000} oncreate={setCamera} />
			<WorldEnvironment {sky} fog={scene.fog} bounds={runtime.geometry.bounds} />
			<VisitorLayoutShell
				geometry={runtime.geometry}
				{scene}
				liftedRegionIds={reading?.liftedRegionIds ?? []}
				cutawayWallIds={reading?.cutawayWallIds ?? []}
			/>
			<VisitorEntities {scene} {modelUrls} />
			<HallProbe camera={() => view} />
		</WorldReflectionScope>
	{/snippet}
</CanvasHost>
