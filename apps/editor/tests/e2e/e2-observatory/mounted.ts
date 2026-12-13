/**
 * E2 on the production World components (CanvasHost, WorldReflectionScope,
 * WorldEnvironment, VisitorLayoutShell) in a 72 × 40 m Hall under a broken
 * geographic cloud layer with a local fog bank. The reopened World is the
 * canonical Save text read back through the Save reader and prepared again.
 */
import { mount, unmount } from 'svelte';
import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
import {
	CRAFT_SURFACE_SPECIMENS,
	expectedMaterialLockCapability,
	recipeHash,
} from '@portfolio/project-model/materials';
import {
	RESOURCE_UNIT_FORMAT_VERSION,
	normalizeUnitEnvelope,
	replaceUnitData,
	createEmptyUnitEnvelope,
	createEmptyUnitSceneDocument,
	geographicSkyFrom,
	prepareUnitRuntime,
	readUnitEnvelopeForSave,
	serializeUnitEnvelope,
	type CameraFreeSceneDocument,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import MountedHall from './MountedHall.svelte';

const backend = new URLSearchParams(location.search).get('backend') ?? 'webgpu';
if (backend === 'webgl2') Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });

const baseline = createEmptyWallFirstLayoutDocument();
const planned = planWallChain({
	baseline,
	points: [
		[0, 0],
		[72, 0],
		[72, 40],
		[0, 40],
	],
	close: true,
	height: 9,
	thickness: 0.3,
	capture: { nonce: 'e2-observatory-hall' },
	levelId: baseline.levels[0]!.id,
});
if (planned.kind !== 'success') throw new Error('No accepted Hall');
const sky = geographicSkyFrom({
	site: { latitude: 43, longitude: -79, elevation: 70, northBearing: 0 },
	instant: { utcSeconds: Date.UTC(2025, 5, 21, 17) / 1000, offsetMinutes: -240 },
	clouds: {
		base: 400,
		top: 650,
		originX: 0,
		originZ: 0,
		phaseX: 30,
		phaseZ: -51,
		seed: 14,
		coverage: 0.5,
		opticalDepth: 4,
		precipitation: 0.8,
	},
});
// A porous wettable ceramic plinth outdoors in the rain: a project material
// resource, so the wet response survives Save and reopen with the World.
const wetRecipe = { ...CRAFT_SURFACE_SPECIMENS.ceramic, wettable: { porous: true, uptake: 1 } };
const wetHash = await recipeHash(wetRecipe);
const projectId = 'e2-hall';
// The Scene names the material resource, so the resources unit is admitted first.
const shell = await createEmptyUnitEnvelope({
	id: projectId,
	name: 'E2 Hall',
	acceptedRevision: { projectId, revisionId: 'e2-1' },
	layout: planned.document,
});
const scene: CameraFreeSceneDocument = {
		...createEmptyUnitSceneDocument(),
		environment: { sky },
		// Polished metal receivers outdoors in four 32 m footprints and one inside.
		materials: [{ id: 'finish-wet-stone', name: 'Wet stone', base: { material: wetHash } }],
		entities: [
			{
				kind: 'primitive' as const,
				primitive: 'box' as const,
				id: 'wet-plinth',
				name: 'wet plinth',
				dimensions: { width: 8, height: 1, depth: 8 },
				materialId: 'stone-travertine',
				materialInstanceId: 'finish-wet-stone',
				castShadow: true,
				receiveShadow: true,
				position: [-14, 0.5, -8] as [number, number, number],
				rotation: [0, 0, 0] as [number, number, number],
			},
			...(
			[
				['north-west', [-20, 1, -20]],
				['north-east', [92, 1, -20]],
				['south-east', [92, 1, 60]],
				['south-west', [-20, 1, 60]],
			] as const
		).map(([id, position]) => ({
			kind: 'primitive' as const,
			primitive: 'box' as const,
			id: `mirror-${id}`,
			name: id,
			dimensions: { width: 4, height: 2, depth: 4 },
			materialId: 'metal-stainless-satin' as const,
			castShadow: true,
			receiveShadow: true,
			position: [...position] as [number, number, number],
			rotation: [0, 0, 0] as [number, number, number],
		})),
		],
		fog: [
			{ id: 'bank', center: [-12, 2, 20], halfSize: [6, 2, 6], yaw: 0.4, density: 0.3, albedo: [0.9, 0.9, 0.9], g: 0.5 },
		],
	};
const withResources = await replaceUnitData(shell, 'resources', {
	formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
	resources: [
		{
			kind: 'material',
			id: wetHash,
			contentRevision: wetHash,
			pin: null,
			unresolved: null,
			material: { recipe: wetRecipe, images: [] },
		},
	],
});
const located = await replaceUnitData(withResources, 'scene', scene);
// Units replaced in place carry stale content revisions until normalized; the
// material resource carries its one root lock pinning the recipe identity.
const envelope = await normalizeUnitEnvelope({
	...located,
	dependencyLock: {
		...located.dependencyLock,
		entries: [
			...located.dependencyLock.entries,
			{
				domain: 'resource:material',
				subjectKind: 'resource',
				subjectId: wetHash,
				instancePath: [],
				contentRevision: wetHash,
				requiredCapabilities: [expectedMaterialLockCapability(wetRecipe.profile)],
				pin: null,
			},
		],
	},
});
const target = document.body;
const camera = { position: [-30, 12, -24] as [number, number, number], target: [36, 3, 20] as [number, number, number], fov: 60 };
function show(source: ProjectEnvelope) {
	const runtime = prepareUnitRuntime(source);
	if (runtime.kind !== 'ready') throw new Error('Hall refused ' + JSON.stringify(runtime).slice(0, 1500));
	return mount(MountedHall, { target, props: { runtime, camera } });
}
let current = show(envelope);
Object.assign(window, {
	e2Backend: backend,
	async e2Reopen() {
		const saved = serializeUnitEnvelope(envelope);
		const read = await readUnitEnvelopeForSave(saved);
		if (read.kind !== 'read') throw new Error(JSON.stringify(read));
		await unmount(current);
		current = show(read.envelope);
		return { bytes: saved.length, identical: serializeUnitEnvelope(read.envelope) === saved };
	},
});
