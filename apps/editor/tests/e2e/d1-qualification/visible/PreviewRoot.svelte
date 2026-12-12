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
	// A real Camera Cut aligns Preview with the calibrated Stage probe.
	const program = {
		kind: 'execution-program', formatVersion: 4, capabilities: [], experienceId: 'court',
		welcome: null, pacing: 'manual', entryStopId: 'stop',
		presentations: [{ id: 'p', label: 'Court', viewIds: [view.id], steps: [], explorable: true, content: [] }],
		stops: [{
			id: 'stop', presentationId: 'p', entryViewId: view.id, staySeconds: 2, invitation: null,
			invocation: { kind: 'cut', viewId: view.id }, continuation: { kind: 'sequence-next' },
		}],
		state: [], localTime: [], channels: [], lifecycle: [],
		profile: { reducedMotion: 'required', semanticDomNavigation: 'required' },
	} satisfies import('@portfolio/project-model/units').ExecutionProgram;
</script>

<VisitorPreviewSurface {geometry} {scene} sky={SKY} {graph} {program} experienceOptions={{ runId: 'court', runEpoch: 0 }} resolveTexture={() => null} startMode="guided" reducedMotion />
