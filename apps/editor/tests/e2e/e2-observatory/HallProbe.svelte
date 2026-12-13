<script lang="ts">
	import { useThrelte } from '@threlte/core';
	import { Box3, Vector3, type Mesh, type PerspectiveCamera } from 'three';
	import type { MeshStandardNodeMaterial } from 'three/webgpu';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import { receiverCell } from '$lib/render/weather/receivers';

	let { camera }: { camera: () => PerspectiveCamera | undefined } = $props();
	const { scene, invalidate } = useThrelte();
	const { backend } = useCanvasRendererState();
	const reflection = useWorldReflections()!;
	const frames = () =>
		new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	async function read() {
		await reflection.settled();
		await frames();
		const receivers: { centre: number[]; cell: readonly number[]; texture: string | null }[] = [];
		scene.traverse((object) => {
			const mesh = object as Mesh;
			if (!mesh.isMesh || !mesh.geometry) return;
			const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
			const node = (materials[0] as MeshStandardNodeMaterial | undefined)?.envNode;
			const texture = node && 'value' in node ? ((node.value as { uuid?: string } | null)?.uuid ?? null) : null;
			if (!texture) return;
			const c = new Box3().setFromObject(mesh).getCenter(new Vector3());
			const centre = [c.x, c.y, c.z].map((v) => Number(v.toFixed(2)));
			receivers.push({ centre, cell: receiverCell(centre as [number, number, number]), texture });
		});
		receivers.sort((a, b) => a.centre.join().localeCompare(b.centre.join()));
		const wet: string[] = [];
		scene.traverse((object) => {
			const material = (object as Mesh).material as { userData?: { wettable?: unknown } } | undefined;
			if ((object as Mesh).isMesh && material?.userData?.wettable) wet.push(object.name || object.uuid);
		});
		const skylight = reflection.skylightStats() as { bounce?: Record<string, unknown> } | undefined;
		const view = camera();
		return {
			backend,
			camera: view ? view.position.toArray().map((v) => Number(v.toFixed(2))) : null,
			receivers,
			stats: reflection.receiverStats(),
			world: reflection.stats(),
			wet,
			bounce: skylight?.bounce ?? null,
		};
	}
	Object.assign(window, {
		e2ReadHall: read,
		async e2MoveCamera(position: [number, number, number], target: [number, number, number]) {
			const view = camera();
			if (!view) throw new Error('No camera');
			view.position.set(...position);
			view.lookAt(...target);
			view.updateMatrixWorld();
			invalidate();
			return read();
		},
	});
</script>
