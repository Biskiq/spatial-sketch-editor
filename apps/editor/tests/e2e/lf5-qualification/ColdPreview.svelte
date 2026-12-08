<script lang="ts">
	import { geographicSkyFrom } from '@portfolio/project-model/units';
	import type { NavigationGraph, NavigationNodeData, RuntimeScene } from '@portfolio/project-model/scene';
	import VisitorPreviewSurface from '$lib/visitor/VisitorPreviewSurface.svelte';
	import { createQualificationFixture } from '../lf3-qualification/qualification-fixture';

	const sky = geographicSkyFrom({
		site: { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 },
		instant: { utcSeconds: 1742472000, offsetMinutes: -240 },
		atmosphere: { haze: 0.15 },
	});
	const view: NavigationNodeData = {
		id: 'study', label: 'Study', position: [4, 1.6, 4], cameraTarget: [2, 1.6, 0],
		fov: 54, connectedNodeIds: [],
	};
	const graph: NavigationGraph = { navigationNodes: [view], connections: [], nodeById: new Map([[view.id, view]]) };
	const geometry = createQualificationFixture().geometry;
	const scene: RuntimeScene = { textures: [], materials: [], entities: [], objects: [], environment: { sky } };
</script>

<VisitorPreviewSurface {geometry} {scene} {sky} {graph} resolveTexture={() => null} startMode="free" reducedMotion />
