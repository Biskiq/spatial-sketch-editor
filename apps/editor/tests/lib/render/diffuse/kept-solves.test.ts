/** G4 CP2 · an undo takes up the ordinary light of the World that comes back, exactly as it was. */
import { describe, expect, it } from 'vitest';
import { DiffuseEngine, unsharedSolveBytes, type DiffuseSolve } from '$lib/render/diffuse/engine';
import { createKeptSolves } from '$lib/render/diffuse/kept-solves';
import { createDiffuseHost, type DiffuseJob, type DiffuseOutcome } from '$lib/render/diffuse/host';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { card, group, lambert } from './fixtures';
import { opticalWorld } from './world';

async function room() {
	const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.5));
	const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
	const world = opticalWorld([group(floor, wall)]);
	const capacity = createOpticalCapacity();
	const host = createDiffuseHost(world.scene, undefined, capacity);
	let id = 0;
	const job = (light = 10): DiffuseJob => ({
		options: { rays: 64, maxRays: 64 },
		reflectance: [floor, wall].map((mesh) => {
			const { color } = mesh.material as { color: { r: number; g: number; b: number } };
			return [(mesh.material as { uuid: string }).uuid, { rho: [color.r, color.g, color.b] }];
		}),
		sources: {
			sky: null,
			lights: [{ kind: 'point', key: 'p', position: [0, 1, 0], intensity: [light, light, light] }],
			key: `p${light}`,
		},
		receivers: [],
		gatherRays: 0,
		display: { level: 'fine', sites: [[0, 1, 0]], charts: null, sky: null, components: true },
	});
	return {
		world,
		capacity,
		host,
		job,
		async to(z: number) {
			wall.position.z = z;
			host.interrupt();
			const { epoch } = await world.install();
			host.installed(world.take());
			return epoch;
		},
		solve: (light?: number) => host.run(++id, world.scene.epoch()!, job(light)),
	};
}
function published(outcome: DiffuseOutcome) {
	if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
	return outcome.result;
}
const light = (result: ReturnType<typeof published>) => ({
	bank: [...result.display!.irradiance],
	components: result.display!.components,
	solve: result.solve,
	quality: result.quality,
});

describe('ordinary light of a World that comes back', () => {
	it('is taken up exactly after an undo and a redo, under the new epoch and without a ray', async () => {
		const { to, solve, host, capacity, job } = await room();
		const firstEpoch = await to(-2);
		const before = published(await solve());
		const closure = JSON.stringify(host.closure(firstEpoch, 'p10')!.closure);
		await to(-1.5);
		// Another World has no light yet, whatever is kept.
		expect(host.closure(firstEpoch, 'p10')).toBeNull();
		const moved = published(await solve());
		expect(light(moved).bank).not.toEqual(light(before).bank);
		expect(host.kept().kept).toBe(1);
		expect(capacity.stats().used.cpu).toBeGreaterThan(0);

		const undone = await to(-2);
		expect(host.closure(undone, 'p10')).toBeNull();
		const back = published(await solve());
		expect(back.reused).toBe(true);
		expect(light(back)).toEqual(light(before));
		expect(JSON.stringify(host.closure(undone, 'p10')!.closure)).toBe(closure);
		expect([back.display!.stats.recast, back.work.exchange.recast]).toEqual([0, 0]);
		expect((await host.run(90, firstEpoch, job())).status).toBe('superseded');
		expect(host.closure(firstEpoch, 'p10')).toBeNull();

		await to(-1.5);
		const redone = published(await solve());
		expect(redone.reused).toBe(true);
		expect(light(redone)).toEqual(light(moved));
		host.release();
		expect(capacity.stats().used.cpu).toBe(0);
	});

	it('is found though the edit was never solved, and not under other lamps', async () => {
		const { to, solve, host } = await room();
		await to(-2);
		const before = published(await solve());
		const epoch = await to(-1.5);
		const dropped = solve();
		host.interrupt();
		expect((await dropped).status).not.toBe('published');
		expect(host.closure(epoch, 'p10')).toBeNull();
		await to(-2);
		const other = published(await solve(20));
		expect(other.reused).not.toBe(true);
		const back = published(await solve());
		expect(back.reused).toBe(true);
		expect(light(back)).toEqual(light(before));
	});

	it('casts no ray again for other lamps after an undo', async () => {
		const { to, solve } = await room();
		await to(-2);
		published(await solve());
		await to(-1.5);
		published(await solve());
		await to(-2);
		expect(published(await solve()).reused).toBe(true);
		const other = published(await solve(20));
		expect(other.reused).not.toBe(true);
		expect(other.work.exchange).toMatchObject({ recast: 0, rays: 0 });
	});

	it('costs time and changes no light when it was forgotten', async () => {
		const [kept, evicted] = [await room(), await room()];
		for (const each of [kept, evicted]) {
			await each.to(-2);
			published(await each.solve());
			await each.to(-1.5);
			published(await each.solve());
		}
		evicted.capacity.trim(0);
		expect(evicted.host.kept()).toMatchObject({ kept: 0, evicted: 1 });
		expect(evicted.capacity.stats().used.cpu).toBe(0);
		await kept.to(-2);
		await evicted.to(-2);
		const [a, b] = [published(await kept.solve()), published(await evicted.solve())];
		expect(a.reused).toBe(true);
		expect(b.reused).not.toBe(true);
		const [x, y] = [a, b].map((result) => result.display!.components!.bounceOne);
		const total = (values: ArrayLike<number>) => Array.from(values).reduce((sum, v) => sum + v, 0);
		// Rows that were cast again are other samples of the same light.
		expect(Math.abs(total(x!) / total(y!) - 1)).toBeLessThan(0.02);
		expect(a.solve.status).toBe(b.solve.status);
	});
});

describe('bytes of ordinary light that is kept', () => {
	/** Two solves of one World under different lamps share its rays; the third is of another World. */
	async function three() {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.5));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64 });
		const solve = async (light: number): Promise<DiffuseSolve> => {
			await engine.update(world.scene, {
				reflectance: new Map(),
				sources: {
					sky: null,
					lights: [{ kind: 'point', key: 'p', position: [0, 1, 0], intensity: [light, light, light] }],
					key: `p${light}`,
				},
				receivers: [],
				gatherRays: 0,
				changes: world.take(),
			} as never);
			return engine.solve()!;
		};
		await world.install();
		const [a, b] = [await solve(10), await solve(20)];
		engine.reset();
		wall.position.z = -1.5;
		await world.install();
		return { a, b, c: await solve(10) };
	}
	const all = { gpu: 0, cpu: 2 ** 40 };
	const keptOf = (solve: DiffuseSolve, key: string, costMs = 100) => ({ key, solve, told: null, costMs });
	const alone = (present: DiffuseSolve, solve: DiffuseSolve) => unsharedSolveBytes(present, [solve])[0]!;

	it('are all charged to the one that is left, whichever goes first', async () => {
		const { a, b, c } = await three();
		const both = unsharedSolveBytes(c, [a, b]).reduce((sum, bytes) => sum + bytes, 0);
		expect(both).toBeLessThan(alone(c, a) + alone(c, b));
		for (const [first, survivor] of [['a', b], ['b', a]] as const) {
			const capacity = createOpticalCapacity(all);
			const kept = createKeptSolves<null>(capacity);
			kept.published(keptOf(a, 'a', first === 'a' ? 1e-6 : 1e6));
			kept.published(keptOf(b, 'b', first === 'b' ? 1e-6 : 1e6));
			kept.published(keptOf(c, 'c'));
			expect(kept.stats().kept).toBe(2);
			expect(capacity.stats().used.cpu).toBe(both);
			capacity.trim(both - 1);
			expect(kept.stats()).toMatchObject({ kept: 1, evicted: 1 });
			expect(capacity.stats().used.cpu).toBe(alone(c, survivor));
			expect(kept.take(first)).toBeNull();
			capacity.trim(0);
			expect(capacity.stats()).toMatchObject({ used: { cpu: 0 }, leases: 0, cacheCount: 0 });
		}
	});

	it('are charged in full to one that is kept where another was refused', async () => {
		const { a, b, c } = await three();
		// Only the smaller one has room.
		const [small, large] = [alone(c, a), alone(c, b)].sort((x, y) => x - y) as [number, number];
		const limit = large > small ? large - 1 : small;
		const capacity = createOpticalCapacity({ gpu: 0, cpu: limit });
		const kept = createKeptSolves<null>(capacity);
		kept.published(keptOf(a, 'a'));
		kept.published(keptOf(b, 'b'));
		kept.published(keptOf(c, 'c'));
		const { used } = capacity.stats();
		expect(kept.stats().kept).toBe(1);
		const survivor = kept.take('a') ? a : b;
		expect(used.cpu).toBe(alone(c, survivor));
	});

	it('make way for work that needs the room of both', async () => {
		const { a, b, c } = await three();
		const capacity = createOpticalCapacity(all);
		const kept = createKeptSolves<null>(capacity);
		for (const [key, solve] of Object.entries({ a, b, c })) kept.published(keptOf(solve, key));
		const held = capacity.stats().used.cpu;
		capacity.setLimits({ gpu: 0, cpu: held });
		// One of them gives back less than it was charged, since the other holds a part of it.
		const admitted = capacity.admitTimeline('solve', [
			{ name: 'solve', bytes: { gpu: 0, cpu: held }, residencyClass: 'job-scratch' },
		]);
		expect(admitted.ok).toBe(true);
		expect(kept.stats().kept).toBe(0);
		expect(capacity.stats().used.cpu).toBe(held);
	});

	it('count as evicted what they gave back, each allocation once', async () => {
		const { a, b, c } = await three();
		const capacity = createOpticalCapacity(all);
		const kept = createKeptSolves<null>(capacity);
		for (const [key, solve] of Object.entries({ a, b, c })) kept.published(keptOf(solve, key));
		const held = capacity.stats().used.cpu;
		expect(held).toBeLessThan(alone(c, a) + alone(c, b));
		capacity.trim(0);
		expect(capacity.stats()).toMatchObject({ evictions: 2, evictedBytes: { gpu: 0, cpu: held } });
	});

	it('stay where work is refused that both together could not make room for', async () => {
		const { a, b, c } = await three();
		const capacity = createOpticalCapacity(all);
		const kept = createKeptSolves<null>(capacity);
		for (const [key, solve] of Object.entries({ a, b, c })) kept.published(keptOf(solve, key));
		const held = capacity.stats().used.cpu;
		const claimed = alone(c, a) + alone(c, b);
		capacity.setLimits({ gpu: 0, cpu: held });
		// What each would free alone comes to more than both hold.
		const asked = { gpu: 0, cpu: held + Math.floor((claimed - held) / 2) };
		expect(capacity.reserve('work', asked, 'job-scratch')).toBeNull();
		expect(capacity.admitTimeline('work', [{ name: 'work', bytes: asked }]).ok).toBe(false);
		expect(capacity.stats()).toMatchObject({ evictions: 0, used: { cpu: held } });
		expect(kept.stats().kept).toBe(2);
	});

	it('do not go for one that still has no room once it pays for what they shared', async () => {
		const { a, b, c } = await three();
		const larger = { ...a, extras: a.extras + alone(c, b) };
		// It fits neither beside `b`, with which it shares its rays, nor alone.
		const capacity = createOpticalCapacity({ gpu: 0, cpu: alone(c, larger) - 1 });
		const kept = createKeptSolves<null>(capacity);
		kept.published(keptOf(larger, 'a', 1e9));
		kept.published(keptOf(b, 'b', 1e-6));
		kept.published(keptOf(c, 'c'));
		expect(kept.stats()).toMatchObject({ kept: 1, evicted: 0 });
		expect(kept.take('b')).not.toBeNull();
	});
});
