<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { T, useThrelte } from '@threlte/core';
	import { geographicSkyFrom } from '@portfolio/project-model/units';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import type { PerspectiveCamera } from 'three';
	import { createQualification } from './qualification';

	let sky = $state(geographicSkyFrom({
		site: { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 },
		instant: { utcSeconds: 1742472000, offsetMinutes: -240 },
		atmosphere: { haze: 0.15 },
	}));
	const bounds = { min: [-8, 0, -8], max: [8, 5, 8] } as const;
	const hold = { mode: 'held', baselineEV: 0 } as const;

	const resources = provideRenderResources();
	const { scene, camera } = useThrelte();
	const { renderer, backend } = useCanvasRendererState();

	onDestroy(() => resources.dispose());
	onMount(() => {
		camera.current?.lookAt(0, 2.6, 0);
		const timer = setInterval(() => {
			if (renderer === null || backend === null || camera.current === null) return;
			clearInterval(timer);
			camera.current.lookAt(0, 2.6, 0);
			Object.assign(window, {
				lf4: createQualification({
					renderer,
					backend,
					scene,
					camera: camera.current as PerspectiveCamera,
					setSky: (next) => { sky = next; },
				}),
			});
		}, 25);
	});
</script>

<T.PerspectiveCamera makeDefault position={[0, 2.4, -9]} fov={85} near={0.1} far={2000} />

<T.Mesh rotation.x={-Math.PI / 2} receiveShadow>
	<T.PlaneGeometry args={[30, 30]} />
	<T.MeshStandardMaterial color="#b8b4aa" roughness={1} metalness={0} />
</T.Mesh>

<!-- A two-pillar arch and its overhead beam. Sunlight through the opening
     projects the patch whose centroid the witness tracks. -->
<T.Mesh position={[-2.2, 1.5, 1]} castShadow receiveShadow>
	<T.BoxGeometry args={[0.4, 3, 0.4]} />
	<T.MeshStandardMaterial color="#8d8d8d" roughness={0.9} />
</T.Mesh>
<T.Mesh position={[2.2, 1.5, 1]} castShadow receiveShadow>
	<T.BoxGeometry args={[0.4, 3, 0.4]} />
	<T.MeshStandardMaterial color="#8d8d8d" roughness={0.9} />
</T.Mesh>
<T.Mesh position={[0, 3.25, 1]} castShadow receiveShadow>
	<T.BoxGeometry args={[4.8, 0.5, 0.4]} />
	<T.MeshStandardMaterial color="#8d8d8d" roughness={0.9} />
</T.Mesh>

<!-- The shadow stick and its two ground samples. -->
<T.Mesh position={[5.5, 1.5, 4.5]} castShadow>
	<T.BoxGeometry args={[0.12, 3, 0.12]} />
	<T.MeshStandardMaterial color="#3a3a3a" roughness={0.8} />
</T.Mesh>

<!-- A horizontal 18% grey reading card. Its up-facing normal has a known
     cosine with the effective Sun, so the card samples direct plus sky. -->
<T.Mesh position={[0, 1.0, -2.2]} castShadow receiveShadow>
	<T.BoxGeometry args={[2.2, 0.06, 2.2]} />
	<T.MeshStandardMaterial color="#737373" roughness={0.95} metalness={0} />
</T.Mesh>
<T.Mesh position={[0, 0.48, -2.2]} castShadow>
	<T.BoxGeometry args={[0.1, 0.96, 0.1]} />
	<T.MeshStandardMaterial color="#e8e8e8" roughness={0.9} />
</T.Mesh>

<WorldEnvironment {sky} exposureHold={hold} {bounds} groundY={0} />
