/**
 * E2 on the production World components (CanvasHost, WorldReflectionScope,
 * WorldEnvironment, VisitorLayoutShell) in a 72 × 40 m Hall under a broken
 * geographic cloud layer with a local fog bank. The reopened World is the
 * canonical Save text read back through the Save reader and prepared again.
 */
import { mount, unmount } from 'svelte';
import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
import {
	createEmptyUnitEnvelope,
	createEmptyUnitSceneDocument,
	geographicSkyFrom,
	prepareUnitRuntime,
	readUnitEnvelopeForSave,
	serializeUnitEnvelope,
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
const projectId = 'e2-hall';
const envelope = await createEmptyUnitEnvelope({
	id: projectId,
	name: 'E2 Hall',
	acceptedRevision: { projectId, revisionId: 'e2-1' },
	layout: planned.document,
	scene: {
		...createEmptyUnitSceneDocument(),
		environment: { sky },
		// Polished metal receivers outdoors in four 32 m footprints and one inside.
		entities: (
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
			materialId: 'metal-stainless-satin',
			castShadow: true,
			receiveShadow: true,
			position: [...position] as [number, number, number],
			rotation: [0, 0, 0] as [number, number, number],
		})),
		fog: [
			{ id: 'bank', center: [-12, 2, 20], halfSize: [6, 2, 6], yaw: 0.4, density: 0.3, albedo: [0.9, 0.9, 0.9], g: 0.5 },
		],
	},
});
const target = document.body;
const camera = { position: [-30, 12, -24] as [number, number, number], target: [36, 3, 20] as [number, number, number], fov: 60 };
function show(source: ProjectEnvelope) {
	const runtime = prepareUnitRuntime(source);
	if (runtime.kind !== 'ready') throw new Error('Hall refused');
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
