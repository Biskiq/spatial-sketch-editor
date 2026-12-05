import { mount } from 'svelte';
import {
	prepareUnitRuntime,
	skyFromPreset,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import type { ProjectTexturePin } from '$lib/render/resources/project-texture-scope';
import PreparedGallery from './PreparedGallery.svelte';

const params = new URLSearchParams(location.search);
const projectId = params.get('projectId') ?? 'project:f59cec66-deba-4d06-a970-de0ebaa440fa';
const skyParam = params.get('sky');
const VALID_PRESETS = new Set(['daylight', 'overcast', 'dusk', 'studio']);

const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`);
if (!res.ok) throw new Error(`Failed to fetch ${projectId}: ${res.status}`);
const { document: envelope } = (await res.json()) as { document: ProjectEnvelope };

if (skyParam !== null && VALID_PRESETS.has(skyParam)) {
	const overrideSky = skyFromPreset(skyParam as 'daylight' | 'overcast' | 'dusk' | 'studio', 0);
	envelope.units.scene.data = {
		...envelope.units.scene.data,
		environment: {
			...envelope.units.scene.data.environment,
			sky: overrideSky,
		},
	};
}

const runtime = prepareUnitRuntime(envelope);
if (runtime.kind !== 'ready') {
	throw new Error(`Prepared runtime refused: ${runtime.issues[0]?.message ?? runtime.reason}`);
}

const pins = new Map<string, ProjectTexturePin>();
for (const resource of envelope.units.resources.data.resources) {
	if (resource.kind === 'texture' && resource.pin) {
		const assetId = resource.pin.locator.split('/').at(-1)!;
		pins.set(assetId, {
			hash: resource.pin.hash,
			mime: resource.pin.mime,
			size: resource.pin.size,
		});
	}
}

const view = envelope.units.camera.data.views[0];
if (!view) throw new Error('Gallery A view missing');

mount(PreparedGallery, {
	target: document.body,
	props: {
		runtime,
		camera: {
			position: [...view.eye] as [number, number, number],
			target: [...view.target] as [number, number, number],
			fov: view.fov,
		},
		sky: envelope.units.scene.data.environment?.sky ?? skyFromPreset('overcast', 0),
		projectId,
		pins,
	},
});
