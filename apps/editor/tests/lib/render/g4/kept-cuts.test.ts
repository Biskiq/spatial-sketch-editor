/**
 * G4 C1d · an occurrence that an edit leaves alone is not cut into cells again, and what is built with
 * its kept cells is what a build of the same World without any is.
 */
import { BoxGeometry, Mesh, PlaneGeometry } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { chargeCuts } from '$lib/render/g4/kept-cuts';
import { buildBaseReceivers } from '$lib/render/g4/receiver-base';
import { cellSizeByArea } from '$lib/render/g4/receiver-areas';
import {
	leaveReceiverGeometry,
	receiverGeometryCache,
	releaseReceiverGeometry,
} from '$lib/render/g4/receiver-geometry-cache';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createSliceClock } from '$lib/render/optics/cooperative';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { DoubleSide, lambert } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';

/** How often a piece was measured, cut into cells, or had its cells counted. */
const work = vi.hoisted(() => ({ done: 0 }));
vi.mock('$lib/render/g4/kept-cuts', async (original) => {
	const real = await original<typeof import('$lib/render/g4/kept-cuts')>();
	const counted = <T>(does: () => T) => () => {
		work.done += 1;
		return does();
	};
	return {
		...real,
		piecesKept: (...[occurrence, patch, touching, cut]: Parameters<typeof real.piecesKept>) =>
			real.piecesKept(occurrence, patch, touching, counted(cut)),
		cutsOf: (...[piece, frame, measure]: Parameters<typeof real.cutsOf>) => {
			const own = real.cutsOf(piece, frame, counted(measure));
			own.counts.set = function (size, cells) {
				work.done += 1;
				return Map.prototype.set.call(this, size, cells) as typeof own.counts;
			};
			return own;
		},
	};
});

function rooms() {
	const clear = createOpticalSolidMaterial({
		transmittance: [1, 1, 1],
		distance: 1,
		refraction: { kind: 'constant', ior: 1.5 },
		roughness: 0,
	});
	const room = (x: number) => {
		const floor = new Mesh(new PlaneGeometry(2, 2), lambert(0.5, DoubleSide));
		floor.rotation.x = -Math.PI / 2;
		floor.position.set(x, 0, 0);
		const block = new Mesh(new BoxGeometry(0.43, 0.4, 0.37), lambert(0.5));
		block.position.set(x + 0.21, 0.2, 0.13);
		block.rotation.y = 0.3;
		return { floor, block };
	};
	const [here, there] = [room(0), room(9)];
	const world = opticalWorld([here.floor, here.block, there.floor, there.block]);
	return { here, there, clear, world };
}
type Rooms = ReturnType<typeof rooms>;

async function build({ world }: Rooms, maxLeaves = 1e6, cellSizeM = 0.125) {
	// As the host of the scene has it: every edit leaves the receivers of the World before.
	receiverGeometryCache(world.scene);
	await world.install();
	leaveReceiverGeometry(world.scene);
	work.done = 0;
	const base = await buildBaseReceivers(
		{
			scene: world.scene,
			generation: 'g',
			coverageRevision: 'c',
			contactRevision: 'c',
			patchSizeM: 0.5,
			budget: { cellSizeM, maxLeaves, cellsByArea: true },
			casters: [{ min: [0, 0, 0], max: [1, 1, 1] }],
			pause: async () => {},
			stopped: () => false,
		},
		createSliceClock(),
	);
	if (!base.ok) throw new Error(base.reason);
	const cut = work.done;
	// The build in one go keeps nothing and takes nothing that was kept.
	const fresh = buildV1ReceiverGeometry({
		scene: world.scene,
		partitionGeneration: base.built.mesh.partitionGeneration,
		coverageRevision: 'c',
		contactRevision: 'c',
		patchSizeM: 0.5,
		cellSizeM: base.cells.sizeM,
		wholeOutward: true,
		...(base.cells.coarser.length ? { cellSizeAt: cellSizeByArea(base.cells) } : {}),
	});
	if (!fresh.ok) throw new Error(fresh.message);
	expect(base.built.mesh.cells).toEqual(fresh.mesh.cells);
	expect(base.built.patchBindings).toEqual(fresh.patchBindings);
	expect(base.built.leafPatchKeys).toEqual(fresh.leafPatchKeys);
	expect(base.built.occurrences).toEqual(fresh.occurrences);
	expect(base.built.accountedBytes).toBe(fresh.accountedBytes);
	return { cut, cells: base.cells, leaves: base.built.mesh.leafCount, built: base.built };
}

describe('kept cuts', () => {
	it('cuts only what an edit changed, and nothing where nothing did', async () => {
		const at = rooms();
		const cold = await build(at);
		expect(cold.cut).toBeGreaterThan(100);
		expect((await build(at)).cut).toBe(0);

		at.here.block.position.x += 0.11;
		const moved = await build(at);
		expect(moved.cut).toBeGreaterThan(0);
		expect(moved.cut).toBeLessThan(cold.cut * 0.6);
		expect(moved.built.leafPatchKeys).not.toEqual(cold.built.leafPatchKeys);

		at.here.block.position.x = 0.21;
		const back = await build(at);
		expect(back.built.mesh.cells).toEqual(cold.built.mesh.cells);
		expect(back.cut).toBeLessThan(cold.cut * 0.6);
	});

	it('cuts a floor anew when what stands on it becomes glass, though neither moved', async () => {
		const at = rooms();
		const under = (built: Awaited<ReturnType<typeof build>>) =>
			built.built.patchBindings.filter(({ underDielectric }) => underDielectric).length;
		expect(under(await build(at))).toBe(0);
		at.here.block.material = at.clear as never;
		expect(under(await build(at))).toBeGreaterThan(0);
		at.here.block.material = lambert(0.5);
		expect(under(await build(at))).toBe(0);
	});

	it('takes a solid that comes and goes, and other sizes of cells', async () => {
		const at = rooms();
		const cold = await build(at);
		at.here.block.position.y += 5;
		await build(at);
		at.here.block.position.y = 0.2;
		expect((await build(at)).built.mesh.cells).toEqual(cold.built.mesh.cells);
		await build(at, 1e6, 0.25);
		await build(at, 1e6, 0.1);
		expect((await build(at)).built.mesh.cells).toEqual(cold.built.mesh.cells);
	});

	it('chooses the same cells for a World that does not fit, from counts it has', async () => {
		const at = rooms();
		const { leaves } = await build(at);
		const most = 2 * (leaves - 100);
		const tight = await build(at, most);
		expect(tight.cells.coarser.length).toBeGreaterThan(0);
		const again = await build(at, most);
		expect(again.cells).toEqual(tight.cells);
		expect(again.cut).toBe(0);
		at.here.block.position.x += 0.11;
		const moved = await build(at, most);
		const control = rooms();
		control.here.block.position.x += 0.11;
		expect((await build(control, most)).cells).toEqual(moved.cells);
	});

	it('lets go of all of it with the scene', async () => {
		const at = rooms();
		const cold = await build(at);
		releaseReceiverGeometry(at.world.scene);
		expect((await build(at)).cut).toBe(cold.cut);
	});

	it('charges what it keeps, and keeps nothing where there is no room or once it is evicted', async () => {
		const at = rooms();
		const cold = await build(at);
		const roomy = createOpticalCapacity({ gpu: 0, cpu: 2 ** 26 });
		const held = () => roomy.stats().owners['g4-receiver-cuts']?.cpu ?? 0;
		chargeCuts(at.world.scene, roomy);
		const all = held();
		expect(all).toBeGreaterThan(100 * cold.leaves);
		// Once, however often it is asked.
		chargeCuts(at.world.scene, roomy);
		expect(held()).toBe(all);
		expect(roomy.stats().cacheCount).toBe(1);
		expect((await build(at)).cut).toBe(0);

		expect(roomy.reserve('work', { gpu: 0, cpu: 2 ** 26 })).not.toBeNull();
		expect(held()).toBe(0);
		expect((await build(at)).cut).toBeGreaterThan(cold.cut * 0.9);

		chargeCuts(at.world.scene, createOpticalCapacity({ gpu: 0, cpu: 1024 }));
		expect((await build(at)).cut).toBeGreaterThan(cold.cut * 0.9);
	});
});
