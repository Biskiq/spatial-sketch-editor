<script lang="ts">
	/** The court in a fresh detached Preview at the Stage page's pose and held gain. */
	import type { NavigationGraph, NavigationNodeData, RuntimeScene } from '@portfolio/project-model/scene';
	import VisitorPreviewSurface from '$lib/visitor/VisitorPreviewSurface.svelte';
	import { courtGeometry, HOLD, POSE, SKY } from './fixture';

	const view: NavigationNodeData = {
		id: 'court', label: 'Court', position: POSE.eye, cameraTarget: POSE.target,
		fov: POSE.fov, connectedNodeIds: [],
	};
	const graph: NavigationGraph = { navigationNodes: [view], connections: [], nodeById: new Map([[view.id, view]]) };
	const geometry = courtGeometry();
	const scene: RuntimeScene = { textures: [], materials: [], entities: [], objects: [], environment: { sky: SKY, exposureHold: HOLD } };
</script>

<VisitorPreviewSurface {geometry} {scene} sky={SKY} {graph} resolveTexture={() => null} startMode="free" reducedMotion />
