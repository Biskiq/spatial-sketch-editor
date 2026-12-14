/**
 * G1 qualification world: ordinary Three meshes → V1 capture → OpticalScene.
 * Independent of the D1 and E2 harnesses so their fixtures can change freely.
 */
import {
	BoxGeometry,
	FrontSide,
	DoubleSide,
	Group,
	Mesh,
	MeshLambertMaterial,
	PlaneGeometry,
	Vector3,
	type Object3D,
	type Side,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { opticalIdentityOf, registerOpticalEntity } from '$lib/render/optics/identity';
import { OpticalScene } from '$lib/render/optics/scene';
import type { Vec3 } from '$lib/render/emitters/sampling';

export async function opticalWorld(roots: Object3D[]) {
	roots.forEach((root, i) => {
		if (!opticalIdentityOf(root)) registerOpticalEntity(root, `g1-fixture:${i}`);
		root.updateMatrixWorld(true);
	});
	const scene = new OpticalScene();
	const prepared = await createOpticalCapture()(
		roots,
		{ project: 'g1', source: 0, assets: 0, acceptance: 0 },
		null,
	);
	const result = scene.install(prepared.update);
	if (result.status !== 'installed') throw new Error(JSON.stringify(result));
	if (prepared.update.unqualified.length) throw new Error('unqualified fixture');
	return scene;
}

export const lambert = (side: Side = FrontSide) => new MeshLambertMaterial({ side });

/** An axis-aligned square card of `size` at `center` facing `normal`. */
export function card(center: Vec3, normal: Vec3, size: number | [number, number], side: Side = DoubleSide) {
	const [w, h] = typeof size === 'number' ? [size, size] : size;
	const mesh = new Mesh(new PlaneGeometry(w, h), lambert(side));
	mesh.position.set(...center);
	mesh.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(...normal).normalize());
	return mesh;
}

/** A closed box resting on y = 0 with its footprint centred at (x, z). */
export function restingBox(x: number, z: number, size: Vec3) {
	const mesh = new Mesh(new BoxGeometry(...size), lambert(FrontSide));
	mesh.position.set(x, size[1] / 2, z);
	return mesh;
}

export function group(...children: Object3D[]) {
	const root = new Group();
	for (const child of children) root.add(child);
	return root;
}

/** Packs glTF JSON and its one binary buffer as GLB, so no URI loader runs. */
function glb(json: object, bin: Uint8Array): ArrayBuffer {
	const pad = (n: number) => (n + 3) & ~3;
	const text = new TextEncoder().encode(JSON.stringify(json));
	const jsonLength = pad(text.byteLength);
	const binLength = pad(bin.byteLength);
	const out = new Uint8Array(12 + 8 + jsonLength + 8 + binLength);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x46546c67, true);
	view.setUint32(4, 2, true);
	view.setUint32(8, out.byteLength, true);
	view.setUint32(12, jsonLength, true);
	view.setUint32(16, 0x4e4f534a, true);
	out.fill(0x20, 20, 20 + jsonLength);
	out.set(text, 20);
	view.setUint32(20 + jsonLength, binLength, true);
	view.setUint32(24 + jsonLength, 0x004e4942, true);
	out.set(bin, 28 + jsonLength);
	return out.buffer;
}

/**
 * An imported opaque slat: a glTF mesh (two-sided quad, OPAQUE) spanning
 * x ∈ [x0, x1], z ∈ [z0, z1] at height y, loaded through the production GLTFLoader.
 */
export async function importedSlat(y: number, [x0, x1]: [number, number], [z0, z1]: [number, number]) {
	const positions = new Float32Array([x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1]);
	const indices = new Uint16Array([0, 2, 1, 0, 3, 2]);
	const bytes = new Uint8Array(positions.byteLength + indices.byteLength);
	bytes.set(new Uint8Array(positions.buffer), 0);
	bytes.set(new Uint8Array(indices.buffer), positions.byteLength);
	const gltf = {
		asset: { version: '2.0' },
		scene: 0,
		scenes: [{ nodes: [0] }],
		nodes: [{ mesh: 0 }],
		meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
		materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.4, 0.4, 0.4, 1] } }],
		buffers: [{ byteLength: bytes.byteLength }],
		bufferViews: [
			{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
			{ buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength },
		],
		accessors: [
			{
				bufferView: 0,
				count: 4,
				type: 'VEC3',
				componentType: 5126,
				min: [Math.min(x0, x1), y, Math.min(z0, z1)],
				max: [Math.max(x0, x1), y, Math.max(z0, z1)],
			},
			{ bufferView: 1, count: 6, type: 'SCALAR', componentType: 5123 },
		],
	};
	const result = await new GLTFLoader().parseAsync(glb(gltf, bytes), '');
	return result.scene;
}
