import { Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { SceneFormSource } from '@portfolio/project-model/scene';
import { sceneFormSupport } from '$lib/render/scene-form-support';
import { meshesOf, realizeModel } from '$lib/render/models/model-realization';
import type { Vec3 } from '$lib/render/atmosphere/types';
import type { RenderResources } from '$lib/render/resources/render-resources';

export const SCREEN_WIDTH = 3.9;
export const SCREEN_HEIGHT = 1.3;
export const SCREEN_CENTER = [2.5, 1.35, 0.01] as const;

export function createForm(resources: RenderResources, size: Vec3 = [5, 0.06, 4], origin: Vec3 = [0, 2.47, 0]) {
	const [width, extent, depth] = size;
	const source: SceneFormSource = {
		generator: { kind: 'extrude', plane: 'plan', extent, holes: [],
			outline: [[0, 0], [width, 0], [width, depth], [0, depth]].map(([u, v], index) =>
				({ u: u!, v: v!, key: index + 1, smooth: false })),
		},
		scale: [1, 1, 1],
		nextKey: 5,
	};
	const evaluated = sceneFormSupport.evaluate(source);
	if (!evaluated) throw new Error('The native separator Form did not evaluate');
	const geometry = resources.geometry.acquire({ kind: 'form', ...evaluated });
	const material = resources.materials.acquire({ kind: 'lambert', color: 0xffffff });
	const mesh = new Mesh(geometry.geometry, material.material);
	geometry.geometry.computeBoundingBox();
	const bounds = geometry.geometry.boundingBox!;
	mesh.position.set(origin[0] - bounds.min.x, origin[1] - bounds.min.y, origin[2] - bounds.min.z);
	return { mesh, release() { material.release(); geometry.release(); } };
}

/** A glTF alpha-MASK card. Parse and realize it through the same import
 * realization and MaterialStore paths used when an approved model arrives. */
export async function importScreen(
	resources: RenderResources,
	cutout: boolean,
	center: Vec3 = SCREEN_CENTER,
	width = SCREEN_WIDTH,
	height = SCREEN_HEIGHT,
	matteWitness = false,
) {
	const source = new PlaneGeometry(width, height);
	const position = source.getAttribute('position').array as Float32Array;
	const uv = source.getAttribute('uv').array as Float32Array;
	const index = source.index!.array as Uint16Array;
	const bytes = new Uint8Array(position.byteLength + uv.byteLength + index.byteLength);
	bytes.set(new Uint8Array(position.buffer), 0);
	bytes.set(new Uint8Array(uv.buffer), position.byteLength);
	bytes.set(new Uint8Array(index.buffer), position.byteLength + uv.byteLength);
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = 32;
	const pixels = canvas.getContext('2d')!;
	pixels.fillStyle = 'white';
	pixels.fillRect(0, 0, 32, 32);
	if (cutout) pixels.clearRect(0, 0, 16, 32);
	const data = {
		asset: { version: '2.0' },
		extensionsUsed: matteWitness ? ['KHR_materials_specular'] : undefined,
		buffers: [{ uri: 'data:application/octet-stream;base64,' + btoa(String.fromCharCode(...bytes)), byteLength: bytes.byteLength }],
		bufferViews: [
			{ buffer: 0, byteOffset: 0, byteLength: position.byteLength },
			{ buffer: 0, byteOffset: position.byteLength, byteLength: uv.byteLength },
			{ buffer: 0, byteOffset: position.byteLength + uv.byteLength, byteLength: index.byteLength },
		],
		accessors: [
			{ bufferView: 0, componentType: 5126, count: 4, type: 'VEC3',
				min: [-width / 2, -height / 2, 0], max: [width / 2, height / 2, 0] },
			{ bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
			{ bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
		],
		images: [{ uri: canvas.toDataURL() }],
		samplers: [{ magFilter: 9728, minFilter: 9728 }],
		textures: [{ source: 0, sampler: 0 }],
		materials: [{
			alphaMode: matteWitness && !cutout ? 'OPAQUE' : 'MASK', alphaCutoff: 0.5, doubleSided: true,
			pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 },
			extensions: matteWitness ? { KHR_materials_specular: { specularFactor: 0 } } : undefined,
		}],
		meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
		nodes: [{ mesh: 0, translation: center }],
		scenes: [{ nodes: [0] }],
		scene: 0,
	};
	source.dispose();
	const gltf = await new GLTFLoader().parseAsync(JSON.stringify(data), '');
	const instance = realizeModel(gltf.scene, {
		asset: matteWitness
			? cutout ? 'lf6-matte-cutout' : 'lf5-imported-furnishing'
			: cutout ? 'lf5-screen-cutout' : 'lf5-screen-opaque',
		store: resources.materials, look: null, wireframe: false, castShadow: true, receiveShadow: true,
	});
	return {
		root: instance.root,
		release() {
			instance.release();
			for (const mesh of meshesOf(gltf.scene)) {
				const material = mesh.material as MeshStandardMaterial;
				material.map?.dispose();
				material.dispose();
				mesh.geometry.dispose();
			}
		},
	};
}
