import { expect, it } from 'vitest';
import {
	BufferAttribute, DataTexture, FloatType, Mesh, MeshLambertMaterial, MeshStandardMaterial,
	PlaneGeometry, RGBAFormat, SRGBColorSpace, Texture,
} from 'three';
import { participantReflectance } from '$lib/render/diffuse/binding';
import { reflectanceOf } from '$lib/render/diffuse/reflectance';
import { createFinishMaterial } from '$lib/render/resources/finish-sampling';

/** A 2×1 image from two RGBA texels. */
function image(a: number[], b: number[], srgb = true) {
	const texture = new DataTexture(new Uint8Array([...a, ...b]), 2, 1, RGBAFormat);
	if (srgb) texture.colorSpace = SRGBColorSpace;
	return texture;
}
const BLACK = [0, 0, 0, 255];
const WHITE = [255, 255, 255, 255];

it('reads artwork as the mean of its linear colour, not of its stored bytes', () => {
	const checker = reflectanceOf(new MeshLambertMaterial({ map: image(BLACK, WHITE) }));
	expect(checker).toEqual({ rho: [0.5, 0.5, 0.5], labels: ['mean-reflectance'] });
	const grey = reflectanceOf(new MeshLambertMaterial({ map: image([128, 128, 128, 255], [128, 128, 128, 255]) }));
	expect(grey.rho[0]).toBeCloseTo(0.2159, 3);
	const float = new DataTexture(new Float32Array([0.2, 0.4, 0.6, 1]), 1, 1, RGBAFormat, FloatType);
	const linear = reflectanceOf(new MeshLambertMaterial({ map: float, color: 0xff0000 })).rho;
	expect(linear[0]).toBeCloseTo(0.2, 6);
	expect(linear.slice(1)).toEqual([0, 0]);
});

it('averages only the texels a cut-out keeps', () => {
	const map = image([255, 255, 255, 0], [0, 0, 0, 255]);
	expect(reflectanceOf(new MeshLambertMaterial({ map, alphaTest: 0.5 })).rho).toEqual([0, 0, 0]);
});

it('labels a texture it cannot read instead of guessing', () => {
	const entry = reflectanceOf(new MeshLambertMaterial({ map: new Texture() }));
	expect(entry.labels).toEqual(['textured-reflectance']);
});

it('reads a sampled Finish through its views, though its stock maps are empty', () => {
	const entry = (role: string, view: string, component?: string) => ({
		role, view, uvSet: 0, origin: 'gltf', repeat: [1, 1], rotation: 0, offset: [0, 0],
		...(component ? { component } : {}),
	});
	const material = createFinishMaterial(
		{
			kind: 'standard', color: '#ffffff', roughness: 1, metalness: 1,
			finish: {
				profile: 'test', occlusionStrength: 1, normalScale: 1,
				entries: [entry('color', 'c'), entry('roughness', 'orm', 'g'), entry('metalness', 'orm', 'b')],
			},
		} as never,
		{ c: image(BLACK, WHITE), orm: image([255, 255, 0, 255], [255, 255, 0, 255], false) },
	);
	const plain = reflectanceOf(new MeshStandardMaterial({ color: 0xffffff, roughness: 1 }));
	const read = reflectanceOf(material);
	expect(read.labels).toEqual(['mean-reflectance']);
	expect(read.rho[0]).toBeCloseTo(plain.rho[0] / 2, 12);
});

it('weights vertex colour by area and only for a material with one geometry', () => {
	const colored = () => {
		const geometry = new PlaneGeometry(1, 1);
		geometry.setAttribute('color', new BufferAttribute(new Float32Array(12).fill(0.25), 3));
		return geometry;
	};
	const material = new MeshLambertMaterial({ vertexColors: true });
	const entries = [colored(), colored()].map((geometry) => ({
		mesh: new Mesh(geometry, material), source: [material], uncertain: false,
	}));
	const read = (list: typeof entries) => participantReflectance(list as never);
	const single = read([entries[0]!]).table[0]![1];
	expect(single.labels).toEqual(['mean-reflectance']);
	for (const channel of single.rho) expect(channel).toBeCloseTo(0.25, 12);
	expect(read(entries).table[0]![1].labels).toEqual(['vertex-colour']);
	const before = read([entries[0]!]).key;
	const color = entries[0]!.mesh.geometry.getAttribute('color') as BufferAttribute;
	color.array.fill(0.5);
	color.needsUpdate = true;
	expect(read([entries[0]!]).key).not.toBe(before);
});
