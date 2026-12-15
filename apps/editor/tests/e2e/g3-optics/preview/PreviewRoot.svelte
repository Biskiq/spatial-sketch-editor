<script lang="ts">
	/**
	 * G3 · Live Preview witness: mounts the real VisitorPreviewSurface with a
	 * compiled geographic-sky court and a closed native `optical-solid/v1` glass
	 * Form so D1 and G3 run end-to-end through the production Preview surface.
	 */
	import {
		MATERIAL_OPTICAL_SOLID_PROFILE,
		type MaterialRuntimeIndex,
		type OpticalSolidRecipe,
	} from '@portfolio/project-model/materials';
	import type {
		NavigationGraph,
		NavigationNodeData,
		RuntimeScene,
		SceneEntity,
	} from '@portfolio/project-model/scene';
	import VisitorPreviewSurface from '$lib/visitor/VisitorPreviewSurface.svelte';
	import { courtGeometry, HOLD, POSE, SKY } from '../../d1-qualification/visible/fixture';

	const view: NavigationNodeData = {
		id: 'court',
		label: 'Court',
		position: POSE.eye,
		cameraTarget: POSE.target,
		fov: POSE.fov,
		connectedNodeIds: [],
	};
	const graph: NavigationGraph = {
		navigationNodes: [view],
		connections: [],
		nodeById: new Map([[view.id, view]]),
	};
	const geometry = courtGeometry();
	const glassRecipeHash = 'sha256:g3-preview-glass-v1';
	const glassInstanceId = 'inst-g3-preview-glass';
	const glassRecipe: OpticalSolidRecipe = {
		profile: MATERIAL_OPTICAL_SOLID_PROFILE,
		transmittance: [0.95, 0.98, 0.99],
		distance: 1,
		refraction: { kind: 'constant', ior: 1.5 },
		roughness: 0.02,
	};
	const materialIndex: MaterialRuntimeIndex = {
		definitions: new Map([[glassRecipeHash, glassRecipe]]),
		definitionImages: new Map([[glassRecipeHash, []]]),
		images: [],
	};
	const glassBlock: SceneEntity = {
		id: 'prim-g3-preview-glass',
		kind: 'primitive',
		primitive: 'box',
		name: 'Glass Block',
		position: [1.8, 0.5, 1.8],
		rotation: [0, 0.35, 0],
		// A cube keeps the production primitive's unit-box scale uniform; the
		// navigation stage refuses non-uniform scale explicitly.
		dimensions: { width: 0.9, height: 0.9, depth: 0.9 },
		materialId: 'plaster-warm',
		materialInstanceId: glassInstanceId,
		castShadow: true,
		receiveShadow: true,
	};
	// `?nav=1` adds a second identical glass block in the camera's path. It is
	// the same captured mesh and medium, so the navigation stage must share one
	// exit table across both occurrences and the tile must hide while moving.
	const navigation = typeof location !== 'undefined' && new URLSearchParams(location.search).has('nav');
	const navigationGlass: SceneEntity = {
		...glassBlock,
		id: 'prim-g3-navigation-glass',
		name: 'Navigation Glass',
		position: [2.6, 1.0, 2.2],
		rotation: [0, 0.25, 0],
		dimensions: { width: 1.0, height: 1.0, depth: 1.0 },
	};
	const navigationGlass2: SceneEntity = {
		...navigationGlass,
		id: 'prim-g3-navigation-glass-2',
		position: [4.4, 1.0, 2.2],
		rotation: [0, -0.2, 0],
	};
	const scene: RuntimeScene = {
		textures: [],
		materials: [
			{
				id: glassInstanceId,
				name: 'Preview Glass',
				base: { material: glassRecipeHash },
			},
		],
		materialIndex,
		entities: navigation ? [navigationGlass, navigationGlass2] : [glassBlock],
		objects: [],
		environment: { sky: SKY, exposureHold: HOLD },
	};
	const program = {
		kind: 'execution-program',
		formatVersion: 4,
		capabilities: [],
		experienceId: 'court',
		welcome: null,
		pacing: 'manual',
		entryStopId: 'stop',
		presentations: [
			{ id: 'p', label: 'Court', viewIds: [view.id], steps: [], explorable: true, content: [] },
		],
		stops: [
			{
				id: 'stop',
				presentationId: 'p',
				entryViewId: view.id,
				staySeconds: 2,
				invitation: null,
				invocation: { kind: 'cut', viewId: view.id },
				continuation: { kind: 'sequence-next' },
			},
		],
		state: [],
		localTime: [],
		channels: [],
		lifecycle: [],
		profile: { reducedMotion: 'required', semanticDomNavigation: 'required' },
	} satisfies import('@portfolio/project-model/units').ExecutionProgram;
</script>

<VisitorPreviewSurface
	{geometry}
	{scene}
	sky={SKY}
	{graph}
	{program}
	experienceOptions={{ runId: 'g3-preview', runEpoch: 0 }}
	resolveTexture={() => null}
	startMode="guided"
	reducedMotion
/>
