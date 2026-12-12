/** Small analytic D1 fixtures built from ordinary Three meshes. */
import {
	BackSide, BoxGeometry, DoubleSide, FrontSide, Group, Mesh, MeshLambertMaterial, PlaneGeometry,
	Vector3, type Side,
} from 'three';
import type { SkyInput } from '$lib/render/skylight/atlas';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { SKY_FIELD_LAYOUT } from '$lib/render/atmosphere/spectral/field';

/** A disc-free sky of constant radiance `L` above and below the horizon. */
export function uniformSky(L: number): SkyInput {
	return {
		field: {
			layout: SKY_FIELD_LAYOUT, width: 4, height: 4, profileKey: 'uniform', observerHeightMeters: 0,
			frame: { up: [0, 1, 0], north: [0, 0, -1], east: [1, 0, 0] },
			sourcesKey: 'uniform', recipeKey: 'uniform', data: new Float32Array(48).fill(L),
		},
	};
}

export function lambert(color: number | [number, number, number], side: Side = FrontSide) {
	const material = new MeshLambertMaterial({ side });
	if (Array.isArray(color)) material.color.setRGB(...color);
	else material.color.setRGB(color, color, color);
	return material;
}

/** A unit square at `center` facing `normal` (axis-aligned). */
export function card(center: Vec3, normal: Vec3, size: number, material: MeshLambertMaterial) {
	const mesh = new Mesh(new PlaneGeometry(size, size), material);
	mesh.position.set(...center);
	mesh.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(...normal).normalize());
	return mesh;
}

/** A closed room seen from inside: a box whose back faces receive. */
export function sealedRoom(size: Vec3, material: MeshLambertMaterial) {
	material.side = BackSide;
	const mesh = new Mesh(new BoxGeometry(...size), material);
	mesh.position.set(size[0] / 2, size[1] / 2, size[2] / 2);
	return mesh;
}

export function group(...children: Mesh[]) {
	const root = new Group();
	for (const child of children) root.add(child);
	return root;
}

export { DoubleSide, FrontSide, BackSide };
