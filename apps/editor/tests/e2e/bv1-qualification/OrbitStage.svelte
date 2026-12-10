<script lang="ts">
	import { onMount } from 'svelte';
	import { T, useThrelte } from '@threlte/core';
	import { OrbitControls } from '@threlte/extras';

	let controls: any = $state();
	const { camera, invalidate } = useThrelte();

	onMount(() => {
		camera.current.position.set(0, 1.5, 4);
		camera.current.lookAt(0, 0, 0);
		invalidate();
		Object.assign(window, {
			orbitQualification: {
				camera: () => camera.current.position.toArray(),
				target: () => (controls?.target ? controls.target.toArray() : null),
				controls: () => controls,
			},
		});
	});
</script>

<T.PerspectiveCamera makeDefault position={[0, 1.5, 4]} fov={50} />
<T.Mesh position={[0, 0, 0]}>
	<T.BoxGeometry args={[1, 1, 1]} />
	<T.MeshStandardMaterial color="#c44" />
</T.Mesh>
<T.AmbientLight intensity={0.8} />
<OrbitControls bind:ref={controls} enableDamping={false} enablePan={true} enableZoom={true} />
