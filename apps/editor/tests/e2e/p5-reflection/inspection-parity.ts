import { Color, Mesh, Scene } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { skyFromPreset } from '@portfolio/project-model/units';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import {
	createInspectionCamera,
	renderInspectionFrame,
	type InspectionFrame,
} from '$lib/render/materials/inspection';
import { createInspectionGeometry } from '$lib/render/materials/inspection-geometry';
import { createWorldInspectionLighting, worldLightSampleFor } from '$lib/render/materials/inspection-world';
import { createInspectionReflections } from '$lib/render/materials/inspection-reflections';
import { worldReflectionRequest } from '$lib/render/materials/world-reflection-pmrem';
import { worldReflectionSources } from '$lib/render/world-reflection';
import type { RendererBackend } from '$lib/render/renderer-backend';
import { createLightStore } from '$lib/render/resources/light-store';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { createReflectionStore } from '$lib/render/resources/reflection-store';

function png({ pixels, width, height }: InspectionFrame): string {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
	return canvas.toDataURL('image/png').split(',')[1]!;
}

export async function inspectionParity(renderer: WebGPURenderer, backend: RendererBackend) {
	const materials = createMaterialStore();
	const lights = createLightStore();
	const reflections = createReflectionStore();
	const inspection = createInspectionReflections(renderer);
	const stage = reflections.createHandle();
	const { geometry } = createInspectionGeometry('sphere');
	const frames: Record<string, string> = {};
	const anchor = [2, 1.5, -3] as const;
	const backdrop = '#adada9';
	try {
		for (const preset of ['daylight', 'overcast', 'dusk', 'studio'] as const) {
			const sky = skyFromPreset(preset, 0);
			for (const selection of ['interior', 'exterior'] as const) {
				const source = worldReflectionSources(sky)?.[selection] ?? null;
				const sample = worldLightSampleFor({
					scene: { entities: [] } as unknown as RuntimeScene,
					acceptedRevision: preset,
					anchorWorld: anchor,
					sky,
					frame: { bounds: null, shadowBounds: null, groundY: 0, flatGround: true },
					reflection: { selection, source, acceptedSkyKey: JSON.stringify(sky) },
				});
				const reference = createWorldInspectionLighting({ ...sample, anchorWorld: anchor }, lights);
				const release = stage.binding.subscribe(() => {});
				stage.request(source === null ? null : worldReflectionRequest(renderer, source));
				await reflections.settled();
				release();
				const inspected = await inspection.bindingFor(sample.reflection!);
				for (const kind of ['stage', 'inspection'] as const) {
					const scene = new Scene();
					scene.background = new Color(backdrop);
					scene.add(reference.group);
					const material = materials.acquire({
						kind: 'standard', color: '#b2bcc7', roughness: 0.23, metalness: 1,
					}, undefined, undefined, undefined, kind === 'stage' ? stage.binding : inspected);
					scene.add(new Mesh(geometry, material.material));
					try {
						const frame = await renderInspectionFrame({
							renderer, scene, camera: createInspectionCamera('sphere', 1, backend), size: 192,
						});
						if (frame === null) throw new Error('Missing This World comparison frame');
						frames[`e7-${preset}-${selection}-${kind}`] = png(frame);
					} finally {
						material.release();
					}
				}
				reference.dispose();
			}
		}
		return frames;
	} finally {
		inspection.dispose();
		reflections.dispose();
		geometry.dispose();
		lights.dispose();
		materials.dispose();
	}
}
