<script lang="ts">
	import { onMount } from 'svelte';
	import type { RuntimeScene, SceneFormEntity } from '@portfolio/project-model/scene';
	import type { Object3D } from 'three';
	import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import VisitorEntityGroups from '$lib/visitor/VisitorEntityGroups.svelte';

	const form: SceneFormEntity = {
		id: 'pending-form', kind: 'form', name: 'Shutter',
		position: [0, 0, -2], rotation: [0, 0, 0], materialId: 'paper-aged',
		castShadow: true, receiveShadow: true,
		form: {
			generator: {
				kind: 'extrude', plane: 'elevation', extent: 0.25, holes: [],
				outline: [
					{ key: 1, u: -0.5, v: 0, smooth: false },
					{ key: 2, u: 0.5, v: 0, smooth: false },
					{ key: 3, u: 0.5, v: 1, smooth: false },
					{ key: 4, u: -0.5, v: 1, smooth: false },
				],
			},
			scale: [1, 1, 1], nextKey: 5,
		},
	};
	const empty: RuntimeScene = { entities: [], objects: [], materials: [], textures: [] };
	let scene = $state.raw(empty);
	let root: Object3D | null = null;
	const scope = useWorldReflections()!;
	let { ready }: {
		ready: (probe: { queries: typeof scope.opticalQueries; addForm: () => void; root: () => Object3D | null }) => void;
	} = $props();
	const probe = {
		queries: scope.opticalQueries,
		addForm: () => { scene = { ...empty, entities: [form] }; },
		root: () => root,
	};
	onMount(() => ready(probe));
</script>

<VisitorEntityGroups
	{scene}
	modelSupport={null}
	onEntityRoot={(_, object) => { root = object; }}
/>
