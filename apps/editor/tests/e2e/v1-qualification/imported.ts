import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { Mesh, MeshBasicMaterial } from 'three';

const dataUrl = (type: string, bytes: Uint8Array) =>
	'data:' + type + ';base64,' + btoa(String.fromCharCode(...bytes));

/** Self-contained glTF MASK fixture with normalized base alpha and COLOR_0. */
export async function importedMask() {
	const canvas = new OffscreenCanvas(2, 1);
	const context = canvas.getContext('2d')!;
	context.putImageData(new ImageData(new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 0]), 2, 1), 0, 0);
	const png = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
	const arrays = [
		new Float32Array([-0.9, -0.9, -1, 0.9, -0.9, -1, 0.9, 0.9, -1, -0.9, 0.9, -1]),
		new Float32Array([0.75, 0, 0.75, 0, 0.75, 1, 0.75, 1]),
		new Float32Array([1, 0, 2, 0, 2, 1, 1, 1]),
		new Float32Array([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 0]),
		new Uint16Array([0, 1, 2, 0, 2, 3]),
	];
	const bytes = new Uint8Array(arrays.reduce((sum, array) => sum + array.byteLength, 0));
	let offset = 0;
	const bufferViews = arrays.map((array) => {
		const view = { buffer: 0, byteOffset: offset, byteLength: array.byteLength };
		bytes.set(new Uint8Array(array.buffer), offset);
		offset += array.byteLength;
		return view;
	});
	const data = {
		asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
		extensionsUsed: ['KHR_materials_unlit', 'KHR_texture_transform'],
		meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1, TEXCOORD_1: 2, COLOR_0: 3 }, indices: 4, material: 0 }] }],
		materials: [{
			extensions: { KHR_materials_unlit: {} }, alphaMode: 'MASK', alphaCutoff: 0.5,
			pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1], baseColorTexture: { index: 0, texCoord: 1, extensions: { KHR_texture_transform: { offset: [-1, 0] } } } },
		}],
		textures: [{ sampler: 0, source: 0 }],
		samplers: [{ magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071 }],
		images: [{ uri: dataUrl('image/png', png) }],
		buffers: [{ byteLength: bytes.byteLength, uri: dataUrl('application/octet-stream', bytes) }], bufferViews,
		accessors: [
			{ bufferView: 0, count: 4, type: 'VEC3', componentType: 5126, min: [-0.9,-0.9,-1], max: [0.9,0.9,-1] },
			{ bufferView: 1, count: 4, type: 'VEC2', componentType: 5126 },
			{ bufferView: 2, count: 4, type: 'VEC2', componentType: 5126 },
			{ bufferView: 3, count: 4, type: 'VEC4', componentType: 5126 },
			{ bufferView: 4, count: 6, type: 'SCALAR', componentType: 5123 },
		],
	};
	const result = await new GLTFLoader().parseAsync(JSON.stringify(data), '');
	const mesh = result.scene.children[0] as Mesh;
	return {
		root: result.scene,
		dispose() {
			const material = mesh.material as MeshBasicMaterial;
			const map = material.map;
			material.dispose();
			mesh.geometry.dispose();
			map?.dispose();
			if (map?.image instanceof ImageBitmap) map.image.close();
		},
	};
}
