<script lang="ts">
	import { onDestroy } from 'svelte';
	import { useThrelte } from '@threlte/core';
	import type { Mesh } from 'three';
	import type { MeshStandardNodeMaterial } from 'three/webgpu';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';

	let { route }: { route: number } = $props();
	const { scene } = useThrelte();
	const { backend, generation, renderer } = useCanvasRendererState();
	const reflection = useWorldReflections()!;
	const host = window as unknown as { p5RetiredWorld?: ReturnType<typeof reflection.stats>[] };
	onDestroy(() => {
		void reflection.settled().then(() => (host.p5RetiredWorld ??= []).push(reflection.stats()));
	});
	Object.assign(window, {
		p5LoseDevice() {
			renderer?.onDeviceLost({
				api: 'WebGPU', message: 'P5 controlled device loss', reason: 'unknown', originalEvent: null,
			});
		},
		async p5ReadMountedWorld() {
			await reflection.settled();
			const keys: string[] = [];
			scene.traverse((object) => {
				const mesh = object as Mesh;
				if (!mesh.isMesh) return;
				const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
				for (const material of materials) {
					const node = (material as MeshStandardNodeMaterial).envNode;
					const texture = node && 'value' in node ? node.value as { uuid?: string } : null;
					if (texture?.uuid) keys.push(texture.uuid);
				}
			});
			return { backend, generation, route, keys: keys.sort(), stats: reflection.stats(), global: scene.environment !== null };
		}
	});
</script>
