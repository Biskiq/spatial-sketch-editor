/** G4 · receivers built while the light of a World is on the way. */
import { describe, expect, it } from 'vitest';
import {
	leaveReceiverGeometry,
	receiverGeometryCache,
	releaseReceiverGeometry,
} from '$lib/render/g4/receiver-geometry-cache';
import { prepareReceivers, receiverDependenciesOf } from '$lib/render/g4/receiver-preparation';
import { DEFAULT_CAUSTIC_BUDGET, type CausticBudget } from '$lib/render/g4/caustic-producer';
import { allocateCausticProductionPlan } from '$lib/render/g4/ws6-caustic-continuation';
import { createOpticalCapacity, type OpticalCapacity } from '$lib/render/optics/capacity';
import { epochKey } from '$lib/render/optics/types';
import { mirrorScene } from './stage-6a-fixtures';

type Fixture = Awaited<ReturnType<typeof mirrorScene>>;
const BUDGET = { ...DEFAULT_CAUSTIC_BUDGET, rootsPerReplicate: 4096, cellSizeM: 0.25, maxLeaves: 8192 };
const FINE = { ...BUDGET, cellSizeM: 0.03, maxLeaves: 100_000 };
/** Few enough cells that a coarser mesh is built for it. */
const COARSE = { ...BUDGET, coarsenAbove: 200 };

const prepare = (
	{ world: { scene } }: Fixture,
	budget: CausticBudget = BUDGET,
	more: { capacity?: OpticalCapacity; behind?: () => Promise<void> } = {},
) =>
	prepareReceivers({
		scene,
		budget,
		looksUp: true,
		...more,
	});
const plan = async (fixture: Fixture) => {
	const planned = await allocateCausticProductionPlan({
		scene: fixture.world.scene,
		d1: fixture.host,
		id: 1,
		epoch: fixture.epoch(),
		job: fixture.causticJob(BUDGET),
		stopped: () => false,
	});
	if (!planned.ok) throw new Error(JSON.stringify(planned));
	return planned.plan;
};
const cacheOf = ({ world: { scene } }: Fixture) => receiverGeometryCache(scene);
const found = (fixture: Fixture, budget: CausticBudget) =>
	cacheOf(fixture).lookup(
		receiverDependenciesOf(fixture.world.scene, epochKey(fixture.epoch()), 0.5, budget),
	);

describe('receivers built ahead of their solve', () => {
	it('are those that the solve builds, and it builds none', async () => {
		const alone = await mirrorScene();
		const expected = await plan(alone);
		expect(cacheOf(alone).stats()).toMatchObject({ builds: 1, reuses: 0 });
		const ahead = await mirrorScene();
		await prepare(ahead);
		expect(await plan(ahead)).toEqual(expected);
		expect(cacheOf(ahead).stats()).toMatchObject({ builds: 1, reuses: 1, releases: 0 });
		// And so when it asks before they are finished.
		const soon = await mirrorScene();
		const building = prepare(soon);
		expect(await plan(soon)).toEqual(expected);
		expect(cacheOf(soon).stats()).toMatchObject({ builds: 1, reuses: 1 });
		await building;
	}, 60_000);

	it('wait for each of the solves that they are for', async () => {
		const fixture = await mirrorScene();
		await prepare(fixture, COARSE);
		await prepare(fixture);
		await prepare(fixture);
		expect(cacheOf(fixture).stats()).toMatchObject({ builds: 2, releases: 0 });
		const coarse = found(fixture, COARSE)!;
		const fine = found(fixture, BUDGET)!;
		expect(coarse.coarsened).toBe(true);
		expect(fine.coarsened).toBe(false);
		expect(fine.built.mesh.leafCount).toBeGreaterThan(coarse.built.mesh.leafCount);
		// Whoever asks for the second is done with the first.
		expect(cacheOf(fixture).stats()).toMatchObject({ builds: 2, reuses: 2, releases: 1 });
		expect(found(fixture, COARSE)).toBeNull();
	});

	it('are given up for others that are not there, and for a new World', async () => {
		const fixture = await mirrorScene();
		const { scene } = fixture.world;
		const other = prepare(fixture, COARSE);
		await cacheOf(fixture).awaited(
			receiverDependenciesOf(scene, epochKey(fixture.epoch()), 0.5, BUDGET),
		);
		await other;
		expect(cacheOf(fixture).stats().builds).toBe(0);
		const building = prepare(fixture);
		releaseReceiverGeometry(scene);
		await building;
		expect(cacheOf(fixture).stats().builds).toBe(0);
		await prepare(fixture);
		expect(cacheOf(fixture).stats().builds).toBe(1);
		// These are there, so the build of others goes on.
		const beside = prepare(fixture, COARSE);
		await cacheOf(fixture).awaited(
			receiverDependenciesOf(scene, epochKey(fixture.epoch()), 0.5, BUDGET),
		);
		await beside;
		expect(cacheOf(fixture).stats().builds).toBe(2);
		cacheOf(fixture).invalidateStaleEpoch('another');
		expect(cacheOf(fixture).stats().releases).toBe(2);
		expect(found(fixture, BUDGET)).toBeNull();
	});

	it('are found again when an undo brings their World back, while there is room', async () => {
		const fixture = await mirrorScene();
		const { scene } = fixture.world;
		const capacity = createOpticalCapacity();
		await prepare(fixture, BUDGET, { capacity });
		const before = found(fixture, BUDGET)!.built;
		const of = (epoch: string, sceneDigest?: string) => {
			const now = receiverDependenciesOf(scene, epoch, 0.5, BUDGET);
			return sceneDigest ? { ...now, sceneDigest } : now;
		};
		const cache = receiverGeometryCache(scene, capacity);
		// The edit finds nothing of the old World, though its receivers are still there.
		leaveReceiverGeometry(scene);
		const edited = of('edited', 'v1-geom:other');
		expect(cache.lookup(edited)).toBeNull();
		cache.store(edited, { ...before }, undefined, {});
		// The undo leaves the edited World before it asks for the one it brings back.
		leaveReceiverGeometry(scene);
		const undone = cache.lookup(of('undone'))!;
		expect(undone.built).toBe(before);
		expect(undone.dependencies.epoch).toBe('undone');
		expect(cache.stats().builds).toBe(2);
		// So does a redo.
		leaveReceiverGeometry(scene);
		expect(cache.lookup(of('redone', 'v1-geom:other'))).not.toBeNull();
		// Whoever needs the room gets it, and then they are built again.
		leaveReceiverGeometry(scene);
		const { cpu } = capacity.limits();
		capacity.reserve('other', { cpu, gpu: 0 }, 'job-scratch')!.release();
		expect(cache.lookup(of('later'))).toBeNull();
		expect(capacity.stats().used.cpu).toBe(0);
	});

	it('are charged like any others, and not built without room', async () => {
		const fixture = await mirrorScene();
		const capacity = createOpticalCapacity();
		await prepare(fixture, BUDGET, { capacity });
		expect(capacity.stats().byClass['reproducible-cache'].cpu).toBeGreaterThan(0);
		expect(capacity.stats().byClass['job-scratch'].cpu).toBe(0);
		releaseReceiverGeometry(fixture.world.scene);
		expect(capacity.stats().used.cpu).toBe(0);
		await prepare(fixture, BUDGET, { capacity: createOpticalCapacity({ gpu: 0, cpu: 1 }) });
		expect(cacheOf(fixture).stats().builds).toBe(1);
	});

	it('make way for others only until a solve waits for them', async () => {
		const alone = await mirrorScene();
		let turns = 0;
		await prepare(alone, FINE, { behind: async () => void turns++ });
		expect(turns).toBeGreaterThan(2);
		const fixture = await mirrorScene();
		let go!: () => void;
		turns = 0;
		const building = prepare(fixture, FINE, {
			behind: () => (turns++, new Promise((resolve) => (go = resolve))),
		});
		while (!turns) await new Promise((resolve) => setTimeout(resolve, 1));
		// Nobody else ends its first turn, and the solve asks for no other.
		const waited = cacheOf(fixture).awaited(
			receiverDependenciesOf(fixture.world.scene, epochKey(fixture.epoch()), 0.5, FINE),
		);
		go();
		await waited;
		await building;
		expect(turns).toBe(1);
		expect(cacheOf(fixture).stats().builds).toBe(1);
	}, 60_000);

	it('hold up no solve that has been stopped', async () => {
		const fixture = await mirrorScene();
		let go!: () => void;
		const behind = () => new Promise<void>((resolve) => (go = resolve));
		const building = prepare(fixture, BUDGET, { behind });
		while (!go) await new Promise((resolve) => setTimeout(resolve, 1));
		let stopped = false;
		setTimeout(() => (stopped = true), 50);
		const started = performance.now();
		const planned = await allocateCausticProductionPlan({
			scene: fixture.world.scene,
			d1: fixture.host,
			id: 1,
			epoch: fixture.epoch(),
			job: fixture.causticJob(BUDGET),
			stopped: () => stopped,
		});
		expect(planned.ok).toBe(false);
		expect(performance.now() - started).toBeLessThan(2000);
		go();
		await building;
	}, 20_000);
});
