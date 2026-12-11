<script lang="ts">
	import { Canvas } from '@threlte/core';
	import type { ComponentProps } from 'svelte';
	import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
	import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
	import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
	import ScopeParticipant from './ScopeParticipant.svelte';

	let { root, ready }: ComponentProps<typeof ScopeParticipant> = $props();
	const { geometry } = compileWallFirstLayoutGeometry(createEmptyWallFirstLayoutDocument());
</script>

<div style="width:32px;height:32px">
	<Canvas renderMode="manual">
		<WorldReflectionScope layout={geometry} sky={null}>
			<ScopeParticipant {root} {ready} />
		</WorldReflectionScope>
	</Canvas>
</div>
