import { BoxGeometry, FrontSide, Mesh, MeshBasicMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { createV1UReceiverHitResolver, findCausticQBindingForHit } from '$lib/render/g4/q-receiver';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import type { OpticalHit, RayInput } from '$lib/render/optics/types';
import { queryOpticalScene } from '$lib/render/optics/query';
import { opticalWorld } from '../diffuse/world';

/** A 1 m box; its faces meet at right angles. */
async function box() {
	const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ side: FrontSide }));
	mesh.uuid = 'box';
	const world = opticalWorld([mesh]);
	await world.install();
	const geometry = buildV1ReceiverGeometry({
		scene: world.scene,
		partitionGeneration: 'p',
		coverageRevision: 'c',
		contactRevision: 'k',
		patchSizeM: 0.5,
		cellSizeM: 0.125,
	});
	if (!geometry.ok) throw new Error(geometry.message);
	return { scene: world.scene, geometry };
}

const AXES = [0, 1, 2] as const;

describe('receiver of an optical hit', () => {
	it('answers with the face that was struck, up to the edge it shares', async () => {
		const { scene, geometry } = await box();
		const resolver = createV1UReceiverHitResolver({
			mesh: geometry.mesh,
			bindings: geometry.patchBindings,
		});
		const cells = new Map(geometry.mesh.cells.map((cell) => [cell.cellId, cell]));
		// Both faces lie within the 0.1 mm plane tolerance of a hit this close to their edge.
		for (const gap of [1e-7, 4e-5, 9e-5, 2e-3])
			for (const axis of AXES)
				for (const sign of [-1, 1])
					for (const beside of AXES.filter((other) => other !== axis)) {
						const origin: [number, number, number] = [0.13, 0.13, 0.13];
						origin[beside] = 0.5 - gap;
						origin[axis] = sign * 0.6;
						const direction: [number, number, number] = [0, 0, 0];
						direction[axis] = -sign;
						const result = queryOpticalScene(scene, {
							kind: 'nearest',
							ray: { origin, direction, mip: 0 },
						});
						if (result.status !== 'hit') throw new Error(result.status);
						const hit: OpticalHit = result.hit;
						const match = findCausticQBindingForHit(geometry.patchBindings, hit);
						expect(Math.abs(match!.binding.frame.normal[axis]!)).toBeCloseTo(1, 9);
						expect(resolver.patchKeyFor(hit)).toBe(match!.binding.patchKey);
						const point = resolver.resolve(hit);
						expect(point).not.toBeNull();
						expect(cells.get(point!.leafId)!.chartKey).toBe(match!.binding.chartKey);
					}
	});

	it('gives the same receiver with and without the index', async () => {
		const { scene, geometry } = await box();
		const resolver = createV1UReceiverHitResolver({
			mesh: geometry.mesh,
			bindings: geometry.patchBindings,
		});
		for (let i = 0; i < 400; i++) {
			// Every eighth sample falls on patch and cell lines.
			const at = (k: number) =>
				i % 8 === 0 ? ((i * k) % 9) / 8 - 0.5 : ((i * k * 0.6180339887) % 1) - 0.5;
			const result = queryOpticalScene(scene, {
				kind: 'nearest',
				ray: { origin: [at(1) * 0.98, 2, at(3) * 0.98], direction: [0, -1, 0], mip: 0 },
			});
			if (result.status !== 'hit') continue;
			expect(resolver.patchKeyFor(result.hit)).toBe(
				findCausticQBindingForHit(geometry.patchBindings, result.hit)?.binding.patchKey ?? null,
			);
		}
	});

	it('reads the bordering patch on the strip a contact cut leaves beside a resting solid', async () => {
		const floor = new Mesh(
			new BoxGeometry(24, 0.2, 24),
			new MeshBasicMaterial({ side: FrontSide }),
		);
		floor.uuid = 'floor';
		floor.position.y = -0.1;
		const plinth = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ side: FrontSide }));
		plinth.uuid = 'plinth';
		plinth.position.set(9.5, 0.5, 9.5);
		const world = opticalWorld([floor, plinth]);
		await world.install();
		const geometry = buildV1ReceiverGeometry({
			scene: world.scene,
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'k',
			patchSizeM: 0.5,
			cellSizeM: 0.25,
		});
		if (!geometry.ok) throw new Error(geometry.message);
		const resolver = createV1UReceiverHitResolver({
			mesh: geometry.mesh,
			bindings: geometry.patchBindings,
		});
		const struck = (x: number, z: number) => {
			const ray: RayInput = { origin: [x, 0.5, z], direction: [0, -1, 0], mip: 0 };
			const result = queryOpticalScene(world.scene, { kind: 'nearest', ray });
			if (result.status !== 'hit') throw new Error(result.status);
			return result.hit;
		};
		for (const gap of [1e-7, 2e-6, 5e-6, 9e-6, 2e-5, 1e-3])
			for (const along of [9.13, 9.5, 9.871])
				for (const hit of [struck(9 - gap, along), struck(along, 10 + gap)]) {
					const match = findCausticQBindingForHit(geometry.patchBindings, hit);
					expect(match, `${gap}`).not.toBeNull();
					expect(Math.abs(match!.binding.frame.normal[1]!)).toBeCloseTo(1, 9);
					expect(resolver.patchKeyFor(hit)).toBe(match!.binding.patchKey);
					expect(resolver.resolve(hit)).not.toBeNull();
				}
		// Well under the plinth there is still no receiver.
		const buried = { ...struck(8.9, 9.5), position: [9.2, 0, 9.5] as const };
		expect(resolver.resolve(buried as OpticalHit)).toBeNull();
	});
});
