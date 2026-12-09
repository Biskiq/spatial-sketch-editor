/**
 * The matched LF6 room. Every opaque part is an axis-aligned box or a finite
 * card, so the independent reference can intersect the same frozen geometry
 * exactly. Albedo is read back from each drawn material at reference time.
 */
import {
	BoxGeometry, Color, FloatType, Group, Mesh, NoToneMapping, OrthographicCamera,
	PlaneGeometry, PointLight, RenderTarget, type Material, type MeshStandardMaterial, type Object3D, type Scene,
	type Texture, Vector3,
} from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { saveRenderer, restoreRenderer } from '$lib/render/resources/local-reflection-capture-basis';
import type { RenderResources } from '$lib/render/resources/render-resources';
import { meshesOf } from '$lib/render/models/model-realization';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { importScreen } from '../lf5-qualification/participants';

export const PATCH_LAYER = 4;
const PATCH_SIZE = 0.5;
const PIXELS = 16;

export type Patch = { name: string; point: Vec3; normal: Vec3 };
export type Part = { part: Object3D; min: Vec3; max: Vec3; albedo: () => Vec3 };
export type Opening = 'sealed' | 'west' | 'east';
export type State = {
	opening: Opening;
	vivid: boolean;
	practical: boolean;
	night: boolean;
	occluder: 'none' | 'near' | 'far';
	remote: 0 | 1;
	/** The imported occluder's alpha has decoded: its cutoff mask clears the −x half. */
	cutout: boolean;
};

export const INITIAL: State = { opening: 'west', vivid: false, practical: false, night: false, occluder: 'none', remote: 0, cutout: false };

const NEUTRAL = 0xbcbcbc;
const VIVID = 0xd8241a;
// 'near' stands in the west skylight's Sun beam; 'far' is clear of every beam.
const OCCLUDER: Record<'near' | 'far', Vec3> = { near: [1.2, 2.3, 1.1], far: [3.9, 1.0, 3.3] };
const OCCLUDER_SIZE = 1.1;
// Skylights in the 0.1 m roof slab; the panel of the closed one fills it.
const SKYLIGHTS: Record<'west' | 'east', [number, number]> = { west: [0.9, 2.1], east: [2.9, 4.1] };
const SKYLIGHT_Z: [number, number] = [0.8, 2.0];

function linear(material: Material | Material[]): Vec3 {
	const one = (Array.isArray(material) ? material[0] : material) as Material & { color?: Color };
	const color = one.color ?? new Color(1, 1, 1);
	return [color.r, color.g, color.b];
}

export function createSpecimen(resources: RenderResources) {
	const root = new Group();
	const neutral = resources.materials.acquire({ kind: 'lambert', color: NEUTRAL });
	const vivid = resources.materials.acquire({ kind: 'lambert', color: VIVID });
	const white = resources.materials.acquire({ kind: 'lambert', color: 0xffffff });
	const parts: Part[] = [];
	const owned: (BoxGeometry | PlaneGeometry)[] = [];
	const box = (center: Vec3, sizes: Vec3, finish = neutral) => {
		const shape = new BoxGeometry(...sizes);
		owned.push(shape);
		const mesh = new Mesh(shape, finish.material);
		mesh.castShadow = mesh.receiveShadow = true;
		mesh.position.set(...center);
		root.add(mesh);
		const entry: Part = {
			part: mesh,
			min: center.map((value, i) => value - sizes[i]! / 2) as unknown as Vec3,
			max: center.map((value, i) => value + sizes[i]! / 2) as unknown as Vec3,
			albedo: () => linear(mesh.material),
		};
		parts.push(entry);
		return { mesh, entry };
	};
	// Room interior x∈[0,5], y∈[0,3], z∈[0,4]; 0.1 m envelope. Walls run through
	// the floor and roof slabs and past each other, so no two parts share a
	// coincident face or an open seam.
	box([2.5, -0.05, 2], [5.2, 0.1, 4.2]);
	box([-0.05, 1.5, 2], [0.1, 3.2, 4.2]);
	// The north wall receives the skylight's Sun patch and takes the vivid Finish.
	const north = box([2.5, 1.5, -0.05], [5.2, 3.2, 0.1]);
	box([2.5, 1.5, 4.05], [5.2, 3.2, 0.1]);
	box([5.05, 1.5, 2], [0.1, 3.2, 4.2]);
	// The Sun-side walls are double leaves with a 0.1 m cavity. The shadow map
	// then stores the outer leaf's depth, so no interior receiver lies within the
	// Stage Sun's normal-bias contact band (see README).
	box([2.6, 1.5, 4.25], [5.4, 3.2, 0.1]);
	box([5.25, 1.5, 2.05], [0.1, 3.2, 4.3]);
	// Roof around the two skylights.
	const [w0, w1] = SKYLIGHTS.west;
	const [e0, e1] = SKYLIGHTS.east;
	const [z0, z1] = SKYLIGHT_Z;
	const roof = (x0: number, x1: number, za: number, zb: number) =>
		box([(x0 + x1) / 2, 3.05, (za + zb) / 2], [x1 - x0, 0.1, zb - za]);
	roof(-0.1, 5.1, -0.1, z0);
	roof(-0.1, 5.1, z1, 4.1);
	roof(-0.1, w0, z0, z1);
	roof(w1, e0, z0, z1);
	roof(e1, 5.1, z0, z1);
	const panels = {
		west: box([(w0 + w1) / 2, 3.05, (z0 + z1) / 2], [w1 - w0, 0.1, z1 - z0]).mesh,
		east: box([(e0 + e1) / 2, 3.05, (z0 + z1) / 2], [e1 - e0, 0.1, z1 - z0]).mesh,
	};
	// A neutral plinth whose north face looks at the vivid wall.
	box([1.0, 0.45, 1.2], [0.8, 0.9, 0.4]);
	// A remote blocker in the open courtyard east of the room.
	const remote = box([8, 0.6, 1], [1.2, 1.2, 1.2]);
	const remotePositions: Vec3[] = [[8, 0.6, 1], [8, 0.6, 2.6]];

	const practical = new PointLight(0xfff1dc, 60, 0, 2);
	practical.position.set(2.5, 2.2, 2.0);
	practical.castShadow = true;
	practical.shadow.mapSize.set(512, 512);
	practical.shadow.camera.near = 0.05;
	practical.shadow.camera.far = 12;
	root.add(practical);

	const patches: Patch[] = [
		{ name: 'exposed', point: [7.6, 0.005, 5.2], normal: [0, 1, 0] },
		{ name: 'ceiling', point: [2.5, 2.995, 3.2], normal: [0, -1, 0] },
		{ name: 'floor-recess', point: [0.6, 0.005, 3.4], normal: [0, 1, 0] },
		{ name: 'floor-east', point: [3.4, 0.005, 2.6], normal: [0, 1, 0] },
		{ name: 'plinth-face', point: [1.0, 0.5, 0.995], normal: [0, 0, -1] },
		{ name: 'back-wall', point: [2.5, 1.4, 3.995], normal: [0, 0, -1] },
		{ name: 'west-wall', point: [0.005, 1.4, 2.4], normal: [1, 0, 0] },
		{ name: 'east-wall', point: [4.995, 1.6, 1.2], normal: [-1, 0, 0] },
	];
	for (const patch of patches) {
		const shape = new PlaneGeometry(PATCH_SIZE, PATCH_SIZE);
		owned.push(shape);
		const card = new Mesh(shape, white.material);
		card.position.set(...patch.point);
		card.lookAt(new Vector3(...patch.point).add(new Vector3(...patch.normal)));
		card.layers.enable(PATCH_LAYER);
		card.receiveShadow = true;
		root.add(card);
	}

	let occluder: Awaited<ReturnType<typeof importScreen>> | undefined;
	let occluderPart: Part | undefined;
	let disposed = false;
	let state: State = { ...INITIAL };

	function apply(next: State) {
		state = { ...next };
		panels.west.visible = state.opening !== 'west';
		panels.east.visible = state.opening !== 'east';
		north.mesh.material = (state.vivid ? vivid : neutral).material;
		practical.visible = state.practical;
		remote.mesh.position.set(...remotePositions[state.remote]!);
		const [x, y, z] = remotePositions[state.remote]!;
		remote.entry.min = [x - 0.6, y - 0.6, z - 0.6];
		remote.entry.max = [x + 0.6, y + 0.6, z + 0.6];
		if (occluder && occluderPart) {
			occluder.root.visible = state.occluder !== 'none';
			if (state.occluder !== 'none') {
				const [ox, oy, oz] = OCCLUDER[state.occluder];
				occluder.root.position.set(ox, oy, oz);
				// The cutoff mask clears texture u < 0.5, i.e. the card's −x half.
				occluderPart.min = [ox - (state.cutout ? 0 : OCCLUDER_SIZE / 2), oy - OCCLUDER_SIZE / 2, oz - 1e-6];
				occluderPart.max = [ox + OCCLUDER_SIZE / 2, oy + OCCLUDER_SIZE / 2, oz + 1e-6];
			}
		}
		root.updateMatrixWorld(true);
	}

	/** The imported matte occluder arrives late, through the real import path,
	 * as an alpha-MASK card. Until `decodeCutout` its base-colour texture holds
	 * an opaque placeholder, like an image whose alpha has not decoded yet. */
	let decoded: { map: Texture; image: unknown } | null = null;
	async function loadOccluder() {
		const imported = await importScreen(resources, true, [0, 0, 0], OCCLUDER_SIZE, OCCLUDER_SIZE, true);
		if (disposed) {
			imported.release();
			return;
		}
		occluder = imported;
		const map = (meshesOf(imported.root)[0]!.material as MeshStandardMaterial).map!;
		decoded = { map, image: map.image };
		const placeholder = document.createElement('canvas');
		placeholder.width = placeholder.height = 32;
		const pixels = placeholder.getContext('2d')!;
		pixels.fillStyle = 'white';
		pixels.fillRect(0, 0, 32, 32);
		map.image = placeholder;
		map.needsUpdate = true;
		for (const mesh of meshesOf(imported.root)) mesh.castShadow = mesh.receiveShadow = true;
		root.add(imported.root);
		occluderPart = {
			part: imported.root,
			min: [0, 0, 0],
			max: [0, 0, 0],
			albedo: () => linear(meshesOf(imported.root)[0]!.material),
		};
		parts.push(occluderPart);
		if (state.cutout) decodeCutout();
		else apply(state);
	}

	/** The occluder's alpha decodes in place: same mesh, material and texture,
	 * new image and source version. */
	function decodeCutout() {
		if (!decoded) throw new Error('The occluder has not arrived.');
		decoded.map.image = decoded.image;
		decoded.map.needsUpdate = true;
		apply({ ...state, cutout: true });
	}

	apply(state);
	return {
		root, patches, parts, practical,
		state: () => ({ ...state }),
		apply,
		loadOccluder,
		decodeCutout,
		dispose() {
			disposed = true;
			occluder?.release();
			for (const item of owned) item.dispose();
			neutral.release();
			vivid.release();
			white.release();
		},
	};
}

export type Reading = { mean: number; median: number; p95: number; rgb: Vec3 };

/** Linear incident irradiance (π × outgoing radiance of a unit-albedo card)
 * from the environment path only: punctual lights are off the patch layer. */
export async function readPatches(renderer: WebGPURenderer, scene: Scene, patches: readonly Patch[]) {
	const result: Record<string, Reading> = {};
	const target = new RenderTarget(PIXELS, PIXELS, { type: FloatType });
	const half = PATCH_SIZE * 0.4;
	const camera = new OrthographicCamera(-half, half, half, -half, 0.001, 0.9);
	camera.layers.set(PATCH_LAYER);
	camera.coordinateSystem = renderer.coordinateSystem;
	camera.updateProjectionMatrix();
	try {
		for (const patch of patches) {
			const normal = new Vector3(...patch.normal);
			if (Math.abs(normal.y) > 0.5) camera.up.set(0, 0, -1);
			else camera.up.set(0, 1, 0);
			camera.position.set(...patch.point).addScaledVector(normal, 0.5);
			camera.lookAt(new Vector3(...patch.point));
			camera.updateMatrixWorld(true);
			const saved = saveRenderer(renderer);
			const { background, fog } = scene;
			try {
				scene.background = null;
				scene.fog = null;
				renderer.toneMapping = NoToneMapping;
				renderer.setClearColor(0, 0);
				renderer.setRenderTarget(target);
				renderer.render(scene, camera);
			} finally {
				restoreRenderer(renderer, saved);
				scene.background = background;
				scene.fog = fog;
			}
			const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, PIXELS, PIXELS);
			const values: number[] = [];
			const rgb: [number, number, number] = [0, 0, 0];
			for (let p = 0; p < pixels.length; p += 4) {
				const [r, g, b] = [pixels[p]!, pixels[p + 1]!, pixels[p + 2]!].map((v) => Math.PI * Number(v));
				values.push(0.2126 * r! + 0.7152 * g! + 0.0722 * b!);
				rgb[0] += r!; rgb[1] += g!; rgb[2] += b!;
			}
			const count = values.length;
			values.sort((a, b) => a - b);
			result[patch.name] = {
				mean: values.reduce((a, b) => a + b, 0) / count,
				median: values[Math.floor(0.5 * count)]!,
				p95: values[Math.floor(0.95 * count)]!,
				rgb: rgb.map((v) => v / count) as unknown as Vec3,
			};
		}
	} finally {
		target.dispose();
	}
	return result;
}
