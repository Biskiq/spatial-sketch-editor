import { FrontSide, Mesh, MeshStandardMaterial, PlaneGeometry, type Material } from 'three';
import { describe, expect, it } from 'vitest';
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import { openGatherBlocks, type GatherSetup } from '$lib/render/g4/gather-block';
import { clearOf, createKeptLit } from '$lib/render/g4/kept-lit';
import { gatherSheetsSteps, isGatheredSource, newGatherWork } from '$lib/render/g4/receiver-gather';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { drainSteps } from '$lib/render/optics/cooperative';
import { OpticalScene } from '$lib/render/optics/scene';
import type { SurfaceShading } from '$lib/render/optics/types';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';

const plaster: SurfaceShading = {
	rho: [0.6, 0.4, 0.2],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.7,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
};

/** A frosted skylight over a broad floor, with a board between them and one over the pane. */
async function room(east = 0) {
	const part = (material: Material, size: number, at: readonly [number, number, number], id: string) => {
		Object.defineProperty(material, 'uuid', { value: `${id}-mat`, writable: true });
		const mesh = new Mesh(new PlaneGeometry(size, size), material);
		mesh.uuid = id;
		mesh.receiveShadow = true;
		mesh.position.set(at[0] + east, at[1], at[2]);
		mesh.rotation.set(-Math.PI / 2, 0, 0);
		mesh.updateMatrixWorld();
		return mesh;
	};
	const solid = () => new MeshStandardMaterial({ side: FrontSide });
	const parts = {
		pane: part(createThinPaneMaterial({ colour: '#e8c0a0', roughness: 0.04 }).material, 1, [0, 1.5, 0], 'pane'),
		floor: part(solid(), 4, [0, 0, 0], 'floor'),
		board: part(solid(), 0.4, [0.2, 0.7, 0], 'board'),
		awning: part(solid(), 0.3, [3, 2.5, 3], 'awning'),
	};
	const read = createOpticalCapture();
	const scene = new OpticalScene();
	let captured: Awaited<ReturnType<typeof read>> | null = null;
	let acceptance = 0;
	const install = async () => {
		for (const mesh of Object.values(parts)) mesh.updateMatrixWorld();
		const epoch = { project: 'lit', source: 1, assets: 0, acceptance: ++acceptance };
		captured = await read(Object.values(parts), epoch, captured?.lease ?? null);
		expect(scene.install(captured.update).status).toBe('installed');
	};
	await install();
	return { parts, scene, install };
}

const sources = admitForwardSources([
	{
		kind: 'distant',
		sourceId: 'sun',
		cone: { kind: 'cone', direction: [0.36, 0.8, 0.48], angularRadius: 0.01 },
		irradiance: [90, 80, 60],
		calibration: 'exact-normal-irradiance',
	},
]).admitted.filter(isGatheredSource);

function tracer(scene: OpticalScene, kept: ReturnType<typeof createKeptLit>) {
	return (change: { seed?: number; shading?: SurfaceShading } = {}) => {
		const sheets = drainSteps(gatherSheetsSteps(scene));
		const surfaces = new Map(
			[...scene.occurrences.values()].flatMap(({ materials }) =>
				materials.flatMap((m) => (m ? [[m.drawableId ?? m.id, change.shading ?? plaster] as const] : [])),
			),
		);
		const setup = {
			cells: { materials: [] },
			sources,
			sheetCount: sheets.byPath.size,
			air: {},
			seed: change.seed ?? 5,
			receivers: surfaces,
			surfaces,
		} as unknown as GatherSetup;
		const request = { source: 0, from: 0, to: 0, samples: 1, batches: 1, batch: 2, visit: 0 };
		const before = kept.stats().kept;
		const lit = (world: Parameters<typeof openGatherBlocks>[3]) => {
			const blocks = openGatherBlocks(scene, sheets, setup, world);
			try {
				return drainSteps(blocks.litSteps(request, newGatherWork()));
			} finally {
				blocks.close();
			}
		};
		const mine = lit(kept.open(scene, sheets, setup));
		const fresh = lit(null);
		expect(fresh.points.length).toBeGreaterThan(100);
		expect(mine.points).toEqual(fresh.points);
		return kept.stats().kept - before;
	};
}

describe('photons that light broad surfaces', () => {
	it('are those of a fresh trace after every edit, and most of them were not traced again', async () => {
		const { parts, scene, install } = await room();
		const kept = createKeptLit();
		const trace = tracer(scene, kept);
		expect(trace()).toBe(0);
		expect(trace()).toBe(4096);
		// Into the light, out of its way, over the pane where the sun comes from, and back.
		for (const [part, x, y, z] of [
			['board', -0.1, 0.4, -0.2],
			['board', 1.8, 0.1, 1.8],
			['awning', 0.45, 2.5, 0.6],
			['awning', 3, 2.5, 3],
		] as const) {
			parts[part].position.set(x, y, z);
			await install();
			const reused = trace();
			expect(reused).toBeGreaterThan(1000);
			expect(reused).toBeLessThan(4096);
		}
	});

	it('are all traced again when their draws, their sheet or what they meet is another', async () => {
		const { parts, scene, install } = await room();
		const trace = tracer(scene, createKeptLit());
		trace();
		expect(trace({ seed: 6 })).toBe(0);
		// Every photon that lands lands on what has changed; the others may stay.
		trace();
		expect(trace({ shading: { ...plaster, roughness: 0.5 } })).toBeLessThan(1500);
		trace();
		parts.pane.position.x = 0.1;
		await install();
		expect(trace()).toBe(0);
	});

	it('are those of a fresh trace far from the origin, where a number of 32 bits is off by millimetres', async () => {
		const { parts, scene, install } = await room(65536);
		parts.board.position.set(65536 + 5, 0.7, 0);
		await install();
		const trace = tracer(scene, createKeptLit());
		trace();
		// Its edge comes to within the error of some ray that went by.
		for (const x of [0.001, 0.0023, -0.1, 5]) {
			parts.board.position.x = 65536 + x;
			await install();
			expect(trace()).toBeGreaterThan(500);
		}
	});

	it('stay charged while somebody reads them, whatever becomes of them meanwhile', async () => {
		const { parts, scene, install } = await room();
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 2 ** 26 });
		const kept = createKeptLit(capacity);
		const begin = () => {
			const sheets = drainSteps(gatherSheetsSteps(scene));
			const surfaces = new Map([...scene.occurrences.values()].flatMap(({ materials }) =>
				materials.flatMap((m) => (m ? [[m.drawableId ?? m.id, plaster] as const] : []))));
			const setup = {
				cells: { materials: [] }, sources, sheetCount: 1, air: {}, seed: 5,
				receivers: surfaces, surfaces,
			} as unknown as GatherSetup;
			const world = kept.open(scene, sheets, setup);
			const blocks = openGatherBlocks(scene, sheets, setup, world);
			const steps = (batch: number) => blocks.litSteps(
				{ source: 0, from: 0, to: 0, samples: 1, batches: 1, batch, visit: 0 }, newGatherWork());
			return { world, blocks, steps };
		};
		const held = () => capacity.held().cpu;

		// The batch that was made, read by the World that made it.
		const first = begin();
		drainSteps(first.steps(2));
		const whole = held();
		expect(whole).toBe(kept.stats().bytes);
		capacity.trim(0);
		expect(held()).toBe(whole);

		// A later World reads it, and the first is over; then it is let go of by name.
		parts.board.position.x = 1.8;
		await install();
		const second = begin();
		const loan = second.world.loan(0, 2, 0, 4096);
		expect(loan.before!.trail.marks.byteLength + loan.before!.trail.ways.byteLength + loan.before!.trail.pointOf.byteLength).toBe(262_160);
		first.blocks.close();
		capacity.trim(0);
		const reading = held();
		expect(reading).toBeGreaterThan(whole);
		kept.release();
		expect(held()).toBe(reading);
		loan.close();
		loan.close();
		expect(held()).toBeLessThan(whole);

		// What was begun before a release leaves nothing behind it.
		const steps = second.steps(2);
		steps.next();
		steps.next();
		kept.release();
		drainSteps(steps);
		second.blocks.close();
		expect(capacity.stats()).toMatchObject({ used: { cpu: 0 }, leases: 0, cacheCount: 0 });

		// Neither does one that was stopped halfway, nor one that somebody else was faster with.
		const third = begin();
		const stopped = third.steps(1);
		stopped.next();
		stopped.next();
		stopped.return(undefined as never);
		const [a, b] = [third.steps(3), third.steps(3)];
		a.next();
		b.next();
		expect(drainSteps(b)).toBe(drainSteps(a));
		// A World that is behind does not replace what a later one left.
		const later = begin();
		drainSteps(later.steps(5));
		const before = kept.stats().kept;
		drainSteps(third.steps(5));
		third.blocks.close();
		later.blocks.close();
		const again = begin();
		drainSteps(again.steps(5));
		again.blocks.close();
		expect(kept.stats().kept - before).toBe(2 * 4096);
		capacity.trim(0);
		expect(capacity.stats()).toMatchObject({ used: { cpu: 0 }, leases: 0, cacheCount: 0 });
	});

	it('are charged while they are kept, and go when their room is wanted', async () => {
		const { scene } = await room();
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 2 ** 24 });
		const kept = createKeptLit(capacity);
		const trace = tracer(scene, kept);
		trace();
		expect(kept.stats().bytes).toBeGreaterThan(4096 * 60);
		expect(capacity.stats().used.cpu).toBe(kept.stats().bytes);
		capacity.trim(0);
		expect(capacity.stats()).toMatchObject({ used: { cpu: 0 }, leases: 0, cacheCount: 0 });
		expect(trace()).toBe(0);
		kept.release();
		expect(capacity.stats().leases).toBe(0);
		const tight = createKeptLit(createOpticalCapacity({ gpu: 0, cpu: 1000 }));
		const again = tracer(scene, tight);
		expect([again(), again(), tight.stats().bytes]).toEqual([0, 0, 0]);
	});
});

describe('a ray beside a box', () => {
	const box = [{ min: [1, -1, -1], max: [2, 1, 1] }];
	const clear = (at: number[], way: number[], far: number) => clearOf(box)(Float32Array.from([...at, ...way]), 0, 3, far);
	it.each([
		['through it', [0, 0, 0], [1, 0, 0], Infinity, false],
		['short of it', [0, 0, 0], [1, 0, 0], 0.9, true],
		['up to its face', [0, 0, 0], [1, 0, 0], 1, false],
		['away from it', [0, 0, 0], [-1, 0, 0], Infinity, true],
		['along its side', [0, 1.0005, 0], [1, 0, 0], Infinity, false],
		['above it', [0, 1.01, 0], [1, 0, 0], Infinity, true],
		['into it by way of an axis that it hardly moves on', [0, 0, 11999], [9e-8, 0, 1], Infinity, true],
		['from inside it', [1.5, 0, 0], [0, 1, 0], 0.1, false],
	] as const)('goes %s', (_, at, way, far, wanted) => {
		expect(clear([...at], [...way], far)).toBe(wanted);
	});
});

describe('a ray that hardly moves along an axis', () => {
	it('meets a box that is far enough away, and a turn of 32 bits counts there', () => {
		const far = clearOf([{ min: [0.00105, -1, 11999], max: [1, 1, 12001] }]);
		const goes = (x: number) => far(Float32Array.of(0, 0, 0, x, 0, 1), 0, 3, Infinity);
		expect(goes(9e-8)).toBe(false);
		expect(goes(4.3e-9)).toBe(false);
		// Nothing is left out of a direction of nought.
		expect(goes(0)).toBe(true);
		expect(goes(-1e-6)).toBe(true);
	});
	it('is not said to be clear where nothing can be told', () => {
		const clear = clearOf([{ min: [1, -1, -1], max: [2, 1, 1] }]);
		for (const way of [[Number.NaN, 0, 0, 0, 1, 0], [2 ** 40, 0, 0, 0, 1, 0], [0, 0, 0, Number.NaN, 0, 0]])
			expect(clear(Float32Array.from(way), 0, 3, 1)).toBe(false);
		expect(clear(Float32Array.of(0, 0, 0, 0, 1, 0), 0, 3, Number.NaN)).toBe(false);
	});
	it('is never said to be clear of a box that the ray of 64 bits met', () => {
		let state = 7;
		const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
		let met = 0;
		for (let k = 0; k < 20_000; k++) {
			const at = [0, 1, 2].map(() => (random() - 0.5) * 2 ** (20 * random()));
			const raw = [0, 1, 2].map(() => (random() - 0.5) * 10 ** (-9 * random()));
			const long = Math.hypot(...raw);
			const way = raw.map((v) => v / long);
			const t = 10 ** (5 * random() - 1);
			// A box whose corner lies on the ray, or a hair beside it.
			const corner = at.map((v, c) => v + t * way[c]!);
			const size = 10 ** (-3 * random());
			const min = corner.map((v) => (random() < 0.5 ? v : v - size));
			const box = { min, max: min.map((v) => v + size) };
			if (!corner.every((v, c) => v >= box.min[c]! && v <= box.max[c]!)) continue;
			met++;
			const ways = Float32Array.from([...at, ...way]);
			expect(clearOf([box])(ways, 0, 3, Math.fround(t))).toBe(false);
			expect(clearOf([box])(ways, 0, 3, Infinity)).toBe(false);
		}
		expect(met).toBeGreaterThan(10_000);
	});
});
