/**
 * The four-room staggered-door chain: four 3 × 2.5 × 3 m rooms in a row whose
 * interior doors alternate sides, so no room sees past its neighbour. A lamp lights
 * room 1 only; room 2 has a red wall; an independent red lamp can light room 4.
 * Built once as analytic boxes (for the path tracer) and once as Three meshes (for
 * D1 through S1/V1), from the same list.
 */
import { BoxGeometry, Group, Mesh, MeshLambertMaterial } from 'three';
import type { DiffuseLight } from '$lib/render/diffuse/types';
import type { Box, Lamp, V } from './path-tracer';

export const GREY: V = [0.7, 0.7, 0.7];
export const FLOOR: V = [0.5, 0.5, 0.5];
export const RED: V = [0.8, 0.2, 0.1];

export type ChainOptions = { albedo?: (box: Omit<Box, 'albedo'>, kind: string) => V | undefined; redLamp?: boolean; warmLamp?: boolean };

export function chainBoxes({ albedo, redLamp = false, warmLamp = true }: ChainOptions = {}) {
	const boxes: (Box & { kind: string })[] = [];
	const add = (kind: string, min: V, max: V, base: V) => boxes.push({ kind, min, max, albedo: albedo?.({ min, max }, kind) ?? base });
	// One floor slab per room (meeting under the interior walls), so a room's floor can be repainted alone.
	add('floor1', [-0.1, -0.1, -0.1], [3, 0, 3.1], FLOOR);
	add('floor2', [3, -0.1, -0.1], [6, 0, 3.1], FLOOR);
	add('floor3', [6, -0.1, -0.1], [9, 0, 3.1], FLOOR);
	add('floor4', [9, -0.1, -0.1], [12.1, 0, 3.1], FLOOR);
	add('ceiling', [-0.1, 2.5, -0.1], [12.1, 2.6, 3.1], GREY);
	add('south', [-0.1, 0, -0.1], [12.1, 2.5, 0], GREY);
	add('north', [-0.1, 0, 3], [12.1, 2.5, 3.1], GREY);
	add('west', [-0.1, 0, 0], [0, 2.5, 3], GREY);
	add('east', [12, 0, 0], [12.1, 2.5, 3], GREY);
	for (const k of [1, 2, 3]) {
		const x0 = 3 * k - 0.05;
		const x1 = 3 * k + 0.05;
		const [d0, d1] = k % 2 ? [0.3, 1.3] : [1.7, 2.7];
		add(`wall${k}`, [x0, 0, 0], [x1, 2.5, d0], GREY);
		add(`wall${k}`, [x0, 0, d1], [x1, 2.5, 3], GREY);
		add(`wall${k}`, [x0, 2.1, d0], [x1, 2.5, d1], GREY);
	}
	// Room 2's north wall is red: a thin lining over the grey leaf.
	add('red', [3.05, 0, 2.98], [5.95, 2.5, 3], RED);
	const lamps: Lamp[] = [];
	if (warmLamp) lamps.push({ position: [1.5, 1.8, 2.2], intensity: [110, 100, 85] });
	if (redLamp) lamps.push({ position: [10.5, 1.8, 0.8], intensity: [60, 9, 5] });
	return { boxes, lamps };
}

export function chainScene(options: ChainOptions = {}) {
	const { boxes, lamps } = chainBoxes(options);
	const root = new Group();
	const materials = new Map<string, MeshLambertMaterial>();
	for (const box of boxes) {
		const key = box.albedo.join(',');
		let material = materials.get(key);
		if (!material) {
			material = new MeshLambertMaterial();
			material.color.setRGB(...box.albedo);
			materials.set(key, material);
		}
		const size = box.max.map((v, k) => v - box.min[k]!) as V;
		const mesh = new Mesh(new BoxGeometry(...size), material);
		mesh.name = `${box.kind}:${box.min.join(',')}`;
		mesh.position.set(...(box.min.map((v, k) => v + size[k]! / 2) as V));
		root.add(mesh);
	}
	root.updateMatrixWorld(true);
	const lights: DiffuseLight[] = lamps.map((lamp, i) => ({ kind: 'point', key: `lamp${i}`, position: lamp.position, intensity: lamp.intensity }));
	return { root, boxes, lamps, lights };
}

/** Three readings per room: floor centre (up), ceiling centre (down), south wall (+z). */
export const CHAIN_RECEIVERS = [0, 1, 2, 3].flatMap((room) => {
	const x = 3 * room + 1.5;
	return [
		{ name: `room${room + 1}-floor`, position: [x, 0, 1.5] as V, normal: [0, 1, 0] as V },
		{ name: `room${room + 1}-ceiling`, position: [x, 2.5, 1.5] as V, normal: [0, -1, 0] as V },
		{ name: `room${room + 1}-south`, position: [x + 0.4, 1.2, 0] as V, normal: [0, 0, 1] as V },
	];
});
