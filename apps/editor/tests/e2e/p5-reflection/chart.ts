import { skyFromPreset, type SceneSkyPreset } from '@portfolio/project-model/units';
import {
	AmbientLight, Box3, Color, DataTexture, DirectionalLight, Group, HemisphereLight, Mesh,
	PerspectiveCamera, PlaneGeometry, Scene, SphereGeometry, SRGBColorSpace, Vector3,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { worldReflectionRequest } from '$lib/render/materials/world-reflection-pmrem';
import { worldReflectionSources, type ReflectionCategory } from '$lib/render/world-reflection';
import { renderStageSnapshot } from '$lib/authoring/stage/shell/StageSnapshotRenderer.svelte';
import { snapshotDataUrl } from '$lib/authoring/stage/snapshot-image';
import type { MaterialDescriptor } from '$lib/render/resources/material-descriptor';
import { renderInspectionFrame } from '$lib/render/materials/inspection';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { createReflectionStore } from '$lib/render/resources/reflection-store';
import { realizeModel } from '$lib/render/models/model-realization';
import { colorHex, worldEnvironmentLook } from '$lib/render/world-environment';
import { createProductRenderer, rendererBackendOf } from '$lib/render/renderer-backend';
import { mount } from 'svelte';
import ParityRoot from './ParityRoot.svelte';

const WIDTH = 960;
const HEIGHT = 480;
const background = '#292b31';
const sconce = '/probe-models/industrial_wall_sconce/probe-stripped.glb';

async function proof() {
	const fallback = new URLSearchParams(location.search).get('backend') === 'webgl2';
	const renderer = createProductRenderer(document.createElement('canvas'), fallback ? 'webgl2' : 'auto', 'stage');
	await renderer.init();
	const backend = rendererBackendOf(renderer);
	const asset = await new GLTFLoader().loadAsync(sconce);
	const materials = createMaterialStore();
	const reflections = createReflectionStore();
	const handles = { interior: reflections.createHandle(), exterior: reflections.createHandle() };
	const scene = new Scene();
	scene.background = new Color(background);
	const camera = new PerspectiveCamera(32, WIDTH / HEIGHT, 0.1, 80);
	camera.position.set(0, 0, 10);
	camera.updateMatrixWorld();
	const sphere = new SphereGeometry(0.65, 80, 48);
	const plane = new PlaneGeometry(1.32, 0.84);
	const geometry = [sphere, plane];
	const artwork = new DataTexture(new Uint8Array([
		210, 198, 174, 255, 245, 239, 229, 255,
		145, 103, 88, 255, 205, 201, 190, 255,
	]), 2, 2);
	artwork.colorSpace = SRGBColorSpace;
	artwork.needsUpdate = true;
	const cells = [
		{ id: 'steel-smooth', x: -4.25, y: 1.68, color: '#b2bcc7', roughness: 0.08 },
		{ id: 'brass-smooth', x: -2.67, y: 1.68, color: '#ceab68', roughness: 0.08 },
		{ id: 'steel-rough', x: -4.25, y: 0.12, color: '#b2bcc7', roughness: 0.23 },
		{ id: 'brass-rough', x: -2.67, y: 0.12, color: '#ceab68', roughness: 0.23 },
		{ id: 'wall', x: -4.25, y: -1.54, color: '#cfc5ad', roughness: 0.88 },
		{ id: 'artwork', x: -2.67, y: -1.54, color: '#d8d5c8', roughness: 1 },
	];
	const categories = ['interior', 'exterior'] as const;
	const presets = ['daylight', 'overcast', 'dusk', 'studio'] as const;
	const frames: Record<string, string> = {};
	let orbitBuilds = -1;
	const patches: Record<string, readonly [number, number]> = {};

	function pixel(point: Vector3): [number, number] {
		const p = point.project(camera);
		return [Math.round((p.x + 1) * WIDTH / 2), Math.round((1 - p.y) * HEIGHT / 2)];
	}

	function setPatches(category: ReflectionCategory, cell: typeof cells[number], offset: number) {
		const center = new Vector3(cell.x + offset, cell.y, 0);
		const key = `${category}/${cell.id}`;
		patches[key] = pixel(center.clone().setZ(0.65));
		if (cell.id === 'artwork') {
			for (const [name, dx, dy] of [['top-left', -0.30, 0.22], ['top-right', 0.30, 0.22],
				['bottom-left', -0.30, -0.22], ['bottom-right', 0.30, -0.22]] as const) {
				patches[`${key}/${name}`] = pixel(new Vector3(center.x + dx, center.y + dy, 0));
			}
		}
		if (!cell.id.endsWith('rough')) return;
		if (category === 'exterior') {
			// Fixed upper highlight and west-horizon windows, shared by every Sky and backend.
			const brass = cell.id.startsWith('brass');
			patches[`${key}/upper`] = brass ? [708, 185] : [581, 185];
			patches[`${key}/west`] = brass ? [762, 223] : [625, 223];
			return;
		}
		const aim = new Vector3(-0.7, 0.75, 0.9);
		const view = camera.position.clone().sub(center).normalize();
		for (const [name, direction] of [
			['light', aim],
			['dark', new Vector3(0.17, -0.98, 0.15)],
		] as const) {
			const normal = direction.normalize().add(view).normalize();
			patches[`${key}/${name}`] = pixel(center.clone().addScaledVector(normal, 0.65));
		}
	}

	function skyLighting(preset: SceneSkyPreset) {
		const sky = skyFromPreset(preset, 0);
		const look = worldEnvironmentLook(sky);
		const group = new Group();
		if (look === null) {
			const a = new DirectionalLight(0xffffff, 1.1);
			a.position.set(6, 12, 8);
			const b = new DirectionalLight(0xffffff, 0.35);
			b.position.set(-8, 6, -6);
			group.add(new AmbientLight(0xffffff, 0.45), a, b);
		} else {
			const color = look.lightColor;
			if (typeof color === 'string') throw new Error('a stylized Sky has a linear light colour');
			const key = new DirectionalLight(colorHex(color), look.lightIntensity);
			key.position.set(look.direction[0], look.direction[1], look.direction[2]).multiplyScalar(30);
			group.add(
				new AmbientLight(0xffffff, look.ambient),
				new HemisphereLight(colorHex(look.hemisphere.skyColor), colorHex(look.hemisphere.groundColor), look.hemisphere.intensity),
				key,
			);
		}
		return group;
	}

	async function capture(id: string) {
		if (scene.environment !== null) throw new Error('World chart populated the global environment');
		const frame = await renderInspectionFrame({ renderer, scene, camera, size: WIDTH, width: WIDTH, height: HEIGHT });
		if (!frame) throw new Error(`No readback for ${id}`);
		const canvas = document.createElement('canvas');
		canvas.width = WIDTH;
		canvas.height = HEIGHT;
		canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(frame.pixels), WIDTH, HEIGHT), 0, 0);
		frames[id] = canvas.toDataURL('image/png').split(',')[1]!;
	}

	// Keep the same material leases and scene objects across accepted Sky replacements.
	for (const enabled of [false, true]) {
		const chart = new Group();
		const release: (() => void)[] = [];
		for (const [index, category] of categories.entries()) {
			const offset = index * 5.5;
			const binding = enabled ? handles[category].binding : null;
			for (const cell of cells) {
				const metal = cell.id.startsWith('steel') || cell.id.startsWith('brass');
				const descriptor: MaterialDescriptor = cell.id === 'artwork'
					? { kind: 'lambert', map: 'p5-proof-artwork', transparent: false, depthWrite: true, opacity: 1 }
					: { kind: 'standard' as const, color: cell.color, metalness: metal ? 1 : 0, roughness: cell.roughness,
						...(metal ? { finish: { profile: 'pbr-metallic-roughness/v1' as const, entries: [], normalScale: 1, occlusionStrength: 1 } } : {}) };
				const lease = materials.acquire(descriptor, cell.id === 'artwork' ? { map: artwork } : undefined, undefined, {}, binding);
				release.push(lease.release);
				const mesh = new Mesh(metal ? sphere : plane, lease.material);
				mesh.position.set(cell.x + offset, cell.y, 0);
				chart.add(mesh);
				setPatches(category, cell, offset);
			}
			const model = realizeModel(asset.scene, {
				asset: sconce, store: materials, look: null, wireframe: false, castShadow: false, receiveShadow: false, reflection: binding,
			});
			const standardized = new Group();
			model.root.rotation.y = index === 0 ? 0.27 : -0.31;
			standardized.add(model.root);
			model.root.updateMatrixWorld();
			const box = new Box3().setFromObject(model.root);
			const center = box.getCenter(new Vector3());
			const scale = 1.55 / box.getSize(new Vector3()).length();
			model.root.position.copy(center.negate());
			standardized.scale.setScalar(scale);
			standardized.position.set(-1.17 + offset, 0.22, 0);
			chart.add(standardized);
			release.push(model.release);
		}
		scene.add(chart);
		for (const preset of presets) {
			const sources = worldReflectionSources(skyFromPreset(preset, 0));
			for (const category of categories) {
				handles[category].request(enabled && sources ? worldReflectionRequest(renderer, sources[category]) : null);
			}
			await reflections.settled();
			const lighting = skyLighting(preset);
			scene.add(lighting);
			const id = `${preset}-${enabled ? 'local' : 'baseline'}`;
			await capture(id);
			{
				const snapshot = await renderStageSnapshot(renderer, scene, {
					viewId: 'proof', sourceRevision: preset,
					pose: { eye: [0, 0, 10], target: [0, 0, 0], fovDegrees: 32 }, aspect: WIDTH / HEIGHT,
				}, null, null, backend);
				if (!snapshot) throw new Error(`No Stage snapshot for ${id}`);
				frames[`${id}-snapshot`] = snapshotDataUrl(snapshot.pixels, snapshot.width, snapshot.height)!.split(',')[1]!;
				snapshot.target.dispose();
			}
			if (enabled && preset === 'dusk') {
				const before = reflections.stats().builds;
				for (const x of [-1, 1, 0]) {
					camera.position.x = x;
					camera.lookAt(0, 0, 0);
					await capture(`orbit-${x}`);
				}
				orbitBuilds = reflections.stats().builds - before;
			}
			scene.remove(lighting);
		}
		chart.removeFromParent();
		for (const done of release) done();
	}
	const beforeTeardown = reflections.stats();
	reflections.dispose();
	await reflections.settled();
	const teardown = reflections.stats();
	for (const item of geometry) item.dispose();
	materials.dispose();
	artwork.dispose();
	await renderer.dispose();
	return { backend, patches, frames, beforeTeardown, teardown, orbitBuilds };
}

if (new URLSearchParams(location.search).has('parity')) {
	mount(ParityRoot, { target: document.body });
} else {
	Object.assign(window, { p5Proof: proof() });
}
