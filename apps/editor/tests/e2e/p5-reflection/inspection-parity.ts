import {
	Color, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Scene,
	type BufferGeometry, type Material,
} from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { planCreateRegion } from '@portfolio/layout-core/room';
import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
import { skyFromPreset, type SceneSky } from '@portfolio/project-model/units';
import { createFinishWorldSampler, type WorldAnchorSubject } from '$lib/authoring/look/appearance/world-sample';
import {
	createInspectionCamera,
	renderInspectionFrame,
	type InspectionFrame,
} from '$lib/render/materials/inspection';
import { createInspectionGeometry } from '$lib/render/materials/inspection-geometry';
import { createWorldInspectionLighting, type WorldLightSample } from '$lib/render/materials/inspection-world';
import { createInspectionReflections } from '$lib/render/materials/inspection-reflections';
import type { RendererBackend } from '$lib/render/renderer-backend';
import type { provideWorldReflections } from '$lib/render/world-reflection-context.svelte';
import { createLightStore } from '$lib/render/resources/light-store';
import { createMaterialStore } from '$lib/render/resources/material-store';
import type { MaterialDescriptor } from '$lib/render/resources/material-descriptor';
import { captureFor } from '../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

function png({ pixels, width, height }: InspectionFrame): string {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
	return canvas.toDataURL('image/png').split(',')[1]!;
}

export function parityFixture() {
	const baseline = createEmptyWallFirstLayoutDocument();
	const walls = planWallChain({
		baseline, points: [[0, 0], [8, 0], [8, 6], [0, 6]], close: true, height: 4,
		thickness: 0.2, capture: captureFor('p5-parity-room'), levelId: baseline.levels[0]!.id,
	});
	if (walls.kind !== 'success') throw new Error('Parity Room refused');
	const placed = planCreateRegion({
		baseline: walls.document, capture: captureFor('p5-parity-region'),
		intent: { role: 'floor', footprint: [[2, 2], [4, 2], [4, 4], [2, 4]], elevation: 1.5, thickness: 0.2 },
	});
	if (placed.kind !== 'success') throw new Error('Parity Region refused');
	const { geometry, issues } = compileWallFirstLayoutGeometry(placed.document);
	if (issues.length) throw new Error('Parity Layout refused');
	const [x, z] = geometry.rooms[0]!.floorPolygon[0]!;
	const positions = {
		// A Layout row supplies the plan centre at datum, so treating this
		// placed face as an entity point would see the Room floor boundary.
		[placed.regionId]: [3, 0, 3],
		'open-metal': [12, 1.5, 3],
		'edge-metal': [x, 1.5, z],
	} as Record<string, readonly [number, number, number]>;
	const subjects: { witness: 'interior' | 'exterior' | 'ambiguous'; target: WorldAnchorSubject }[] = [
		{ witness: 'interior', target: { kind: 'surface', surface: { kind: 'region-face', regionId: placed.regionId, face: 'top' } } },
		{ witness: 'exterior', target: { kind: 'entity', entityId: 'open-metal' } },
		{ witness: 'ambiguous', target: { kind: 'entity', entityId: 'edge-metal' } },
	];
	return { geometry, layout: placed.document, positions, subjects };
}

const finish: MaterialDescriptor = {
	kind: 'standard', color: '#b2bcc7', roughness: 0.23, metalness: 1,
	finish: { profile: 'pbr-metallic-roughness/v1', entries: [], normalScale: 1, occlusionStrength: 1 },
};

export async function inspectionParity(
	renderer: WebGPURenderer,
	backend: RendererBackend,
	fixture: ReturnType<typeof parityFixture>,
	stage: ReturnType<typeof provideWorldReflections>,
	setStageSky: (accepted: SceneSky | null, shown: SceneSky | null) => Promise<void>,
) {
	const materials = createMaterialStore();
	const lights = createLightStore();
	const inspection = createInspectionReflections(renderer);
	const { geometry } = createInspectionGeometry('sphere');
	const frames: Record<string, string> = {};
	const selection: Record<string, Record<string, { selection: string | null; sourceKey: string | null; texture: string | null; acceptedTime: number | null; shownTime: number | null }>> = {};
	const neutral: Record<string, { builds: number; ready: number; environment: boolean }> = {};
	const importedStandard = new MeshStandardMaterial({
		color: '#c6b9a6', metalness: 0.8, roughness: 0.29,
	});
	const importedPhysical = new MeshPhysicalMaterial({
		color: '#aab7c6', metalness: 0.9, roughness: 0.21, clearcoat: 0.73,
		clearcoatRoughness: 0.16, anisotropy: 0.37, anisotropyRotation: 0.6,
	});
	const neutralMaterials = [
		['finish', undefined], ['imported-standard', importedStandard], ['imported-physical', importedPhysical],
	] as const;
	let accepted: SceneSky | null = null;
	let shown: SceneSky | null = null;
	let revision = 'cold';
	const sampleAt = createFinishWorldSampler({
		snapshot: () => ({
			scene: { entities: [], materials: [], textures: [], objects: [], environment: accepted ? { sky: accepted } : undefined },
			revision, datumMeters: 0, layout: fixture.layout, geometry: fixture.geometry,
		}),
		sky: () => ({ sky: shown, acceptedSky: accepted }),
		bounds: () => ({ stage: null, paper: null }),
		worldPoint: (subject) => fixture.positions[subject] ?? null,
	});

	async function capture(
		name: string, sample: WorldLightSample, shape: BufferGeometry, material: Material,
	) {
		const scene = new Scene();
		scene.background = new Color('#adada9');
		const { anchorWorld } = sample;
		if (anchorWorld === null) throw new Error('Missing inspection anchor');
		const reference = createWorldInspectionLighting({ ...sample, anchorWorld }, lights);
		scene.add(reference.group, new Mesh(shape, material));
		try {
			const frame = await renderInspectionFrame({
				renderer, scene, camera: createInspectionCamera('sphere', 1, backend), size: 192,
			});
			if (!frame || scene.environment !== null) throw new Error('Invalid This World comparison frame');
			frames[name] = png(frame);
		} finally {
			reference.dispose();
		}
	}

	async function sky(id: string, next: SceneSky | null, preview = next) {
		[revision, accepted, shown] = [id, next, preview];
		await setStageSky(next, preview);
	}

	async function compare(id: string) {
		const readings: typeof selection[string] = {};
		selection[id] = readings;
		for (const { target, witness } of fixture.subjects) {
			const sample = sampleAt(target);
			if (!sample?.reflection || !sample.anchorWorld) throw new Error('Missing production inspection sample');
			const binding = target.kind === 'surface'
				? stage.forSurface(target.surface)
				: stage.at(fixture.positions[target.kind === 'entity' ? target.entityId : target.sourceId]!);
			let texture: string | null = null;
			const release = binding?.subscribe((target) => {
				texture = target?.texture.uuid ?? null;
			});
			try {
				await stage.settled();
				const expected = witness === 'ambiguous' ? null : witness;
				const expectsTexture = expected !== null && shown !== null && shown.preset !== 'studio' && accepted !== null;
				const acceptedKey = accepted === null || shown === null || shown.preset === 'studio'
					? null : JSON.stringify(accepted);
				if (sample.reflection.acceptedSkyKey !== acceptedKey || sample.reflection.selection !== expected ||
					(sample.reflection.source !== null) !== expectsTexture
					|| (texture !== null) !== expectsTexture || (expected === null && binding !== null)) {
					throw new Error(`Incorrect Stage or inspection selection for ${id}/${witness}`);
				}
				readings[witness] = {
					selection: sample.reflection.selection, sourceKey: sample.reflection.source?.key ?? null,
					texture, acceptedTime: (accepted as SceneSky | null)?.time ?? null, shownTime: (sample.sky as SceneSky | null)?.time ?? null,
				};
				const inspected = await inspection.bindingFor(
					sample.reflection,
					sample.anchorWorld ?? [0, 0, 0],
					new AbortController().signal,
				);
				for (const [label, environment] of [['stage', binding], ['inspection', inspected]] as const) {
					const material = materials.acquire(finish, undefined, undefined, {}, environment);
					try {
						await capture(`e7-${id}-${witness}-${label}`, sample, geometry, material.material);
					} finally {
						material.release();
					}
				}
			} finally {
				release?.();
			}
		}
	}

	async function neutralControl(id: string, next: SceneSky | null, warm = false) {
		const target = fixture.subjects[0]!.target;
		if (target.kind !== 'surface') throw new Error('Missing placed surface');
		const binding = stage.forSurface(target.surface);
		const retained = neutralMaterials.map(([kind, source]) => {
			const descriptor: MaterialDescriptor = source
				? { kind: 'imported', asset: kind, mesh: 0, slot: 0, wireframe: false }
				: finish;
			return { kind, source, descriptor, lease: materials.acquire(descriptor, undefined, source, {}, binding) };
		});
		try {
			await stage.settled();
			if (warm && retained.some(({ lease }) => Reflect.get(lease.material, 'envNode') == null)) {
				throw new Error(`Metal leases did not bind in Living before ${id}`);
			}
			const before = stage.stats();
			await sky(id, next);
			const sample = sampleAt(target)!;
			for (const { kind, source, descriptor, lease } of retained) {
				const baseline = materials.acquire(descriptor, undefined, source, {});
				try {
					if (Reflect.get(lease.material, 'envNode') != null) {
						throw new Error(`Unexpected environment node in ${id}/${kind}`);
					}
					await capture(`neutral-${id}-${kind}-baseline`, sample, geometry, baseline.material);
					await capture(`neutral-${id}-${kind}-stage`, sample, geometry, lease.material);
				} finally {
					baseline.release();
				}
			}
			const after = stage.stats();
			if (after.builds !== before.builds || after.ready !== 0 || after.running !== 0 ||
				(!warm && after.builds !== 0)) {
				throw new Error(`PMREM work or residency in ${id}`);
			}
			neutral[id] = { builds: after.builds - before.builds, ready: after.ready, environment: false };
		} finally {
			for (const { lease } of retained) lease.release();
		}
	}

	try {
		const studio = skyFromPreset('studio', 0);
		await neutralControl('paper-cold', null);
		await neutralControl('studio-cold', studio);
		await sky('preview-before-acceptance', null, skyFromPreset('daylight', 0));
		await compare('preview-before-acceptance');
		for (const preset of ['daylight', 'overcast', 'dusk'] as const) {
			await sky(preset, skyFromPreset(preset, 0));
			await compare(preset);
		}
		const golden = skyFromPreset('golden-hour', 0);
		const night = { ...golden, time: 23 };
		for (const [id, next, preview] of [
			['accepted', golden, golden], ['preview', golden, night], ['commit', night, night],
		] as const) {
			await sky(id, next, preview);
			await compare(id);
		}
		for (const key of ['interior', 'exterior']) {
			const start = selection.accepted![key]!;
			const preview = selection.preview![key]!;
			const commit = selection.commit![key]!;
			if (start.sourceKey !== preview.sourceKey || start.texture !== preview.texture ||
				start.sourceKey === commit.sourceKey || start.texture === commit.texture ||
				start.shownTime === preview.shownTime || preview.shownTime !== commit.acceptedTime ||
				frames[`e7-accepted-${key}-stage`] === frames[`e7-preview-${key}-stage`]) {
				throw new Error(`Accepted/transient Sky parity failed for ${key}`);
			}
		}
		await neutralControl('studio-warm', studio, true);
		await compare('studio');
		await sky('daylight', skyFromPreset('daylight', 0));
		await neutralControl('paper-warm', null, true);
		return { backend, frames, selection, neutral };
	} finally {
		inspection.dispose();
		geometry.dispose();
		lights.dispose();
		materials.dispose();
		importedStandard.dispose();
		importedPhysical.dispose();
	}
}
