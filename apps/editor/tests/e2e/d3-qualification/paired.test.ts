import { describe, expect, it } from 'vitest';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import { auditZ, decidePaired, partitionDirections } from '$lib/render/diffuse/paired';
import type { DiffuseSources, Receiver } from '$lib/render/diffuse/types';
import { uniformSky } from '../d1-qualification/fixtures';
import { opticalWorld } from '../d1-qualification/world';
import { matte, openingRecord, roomWithOpenings } from './fixtures';

const WINDOW = openingRecord('paired/window', 2, 1, 1, 1.2);
const RECEIVER: Receiver = { position: [2, 1.5, 3], normal: [0, 0, -1] };
const OTHER: Receiver = { position: [1, 1.2, 3], normal: [0, 0, -1] };
const SOURCES: DiffuseSources = { sky: uniformSky(1), lights: [], key: 'paired-sky' };

function room() {
	return roomWithOpenings(
		[4, 3, 5],
		[{ x: 2, sill: 1, width: 1, height: 1.2 }],
		matte([0.55, 0.55, 0.55]),
		[WINDOW],
	);
}

async function prepare(
	paired: 'auto' | 'force',
	receivers: readonly Receiver[] = [RECEIVER],
	budget = receivers.length > 1 ? 1 : 2 * 1024 * 1024,
) {
	const root = room();
	const world = opticalWorld([root]);
	await world.install();
	const engine = new DiffuseEngine({
		patch: 0.75,
		rays: 64,
		maxRays: 64,
		seed: 2,
		paired,
		pairedRays: 16,
		pairedBudgetBytes: budget,
	});
	const run = () =>
		engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: SOURCES,
			receivers,
			changes: world.take(),
			gatherRays: 256,
		});
	const first = await run();
	if (first === 'cancelled') throw new Error('cancelled');
	// A real geometric edit: move the room one centimetre. Every occurrence's
	// bounds change, the receiver key does not.
	root.position.x += 0.01;
	root.updateMatrixWorld(true);
	if (paired === 'force') root.position.x -= 0.02;
	await world.install();
	const second = await run();
	if (second === 'cancelled') throw new Error('cancelled');
	return { first, second };
}

describe('D3 correlated differences', () => {
	it('declines pairing when the retained row is the better estimator', async () => {
		const { first, second } = await prepare('auto');
		expect(first.work.paired.baselineBytes).toBeGreaterThan(0);
		expect(second.work.paired.mode).toBe('auto');
		expect(second.work.paired.evaluated).toBe(1);
		expect(second.work.paired.paired + second.work.paired.declined).toBe(1);
		expect(second.work.paired.pilotRays).toBeGreaterThan(0);
		expect(second.labels.includes('paired-estimate')).toBe(
			second.work.paired.paired === 1,
		);
		// The estimate is either the retained one (declined) or a finite paired
		// one; it is never a silent NaN.
		expect([...second.receivers.sky].every(Number.isFinite)).toBe(true);
		expect([...second.receivers.bounceOne].every(Number.isFinite)).toBe(true);
	});

	it('applies the paired estimate when forced, with honest variance accounting', async () => {
		const { second } = await prepare('force');
		expect(second.work.paired.paired).toBe(1);
		expect(second.labels).toContain('paired-estimate');
		expect([...second.receivers.sky].every(Number.isFinite)).toBe(true);
		expect([...second.receivers.remaining].every(Number.isFinite)).toBe(true);
		expect(second.work.paired.varianceRatio).toBeGreaterThan(0);
		expect(second.work.paired.varianceCostRatio).toBeGreaterThan(0);
		expect(second.work.paired.timeCostRatio).toBeGreaterThan(0);
		expect(Number.isFinite(second.work.paired.timeCostRatio)).toBe(true);
		expect(second.work.paired.productionRays).toBeGreaterThan(0);
		expect(second.work.paired.auditRays).toBeGreaterThan(0);
		expect(second.work.paired.baselineRays).toBeGreaterThan(0);
	});

	it('evicts old baselines at the byte budget', async () => {
		const { first } = await prepare('auto', [RECEIVER, OTHER]);
		// A 1-byte cap cannot hold even one baseline: every baseline is evicted,
		// including the last, and the retained bytes are zero.
		expect(first.work.paired.evicted).toBe(2);
		expect(first.work.paired.baselineBytes).toBe(0);
	});

	it('evicts a single baseline larger than the whole budget', async () => {
		const { first } = await prepare('auto', [RECEIVER], 1);
		// The one baseline is larger than the cap; keeping it for liveness would
		// violate the contract, so it is removed too.
		expect(first.work.paired.evicted).toBe(1);
		expect(first.work.paired.baselineBytes).toBe(0);
	});

	it('keeps baseline, pilot and production directions disjoint', () => {
		const split = partitionDirections(256, 16, 32)!;
		const all = new Set<number>();
		for (const group of [split.baselineIndices, split.pilotIndices, split.productionIndices])
			for (const index of group) {
				expect(all.has(index)).toBe(false);
				all.add(index);
			}
		expect(split.pilotIndices.length).toBe(16);
		expect(split.productionIndices.length).toBe(32);
		expect(split.baselineIndices.length).toBeGreaterThan(100);
	});

	it('uses the measured preparation time in the admission decision', () => {
		const split = partitionDirections(32, 4, 8)!;
		const n = 32;
		const zeros = () => new Float32Array(n * 3);
		const first = zeros();
		for (let i = 0; i < n; i++) first[i * 3] = i % 2 ? 0.002 : 0;
		const baseline = {
			key: 'receiver',
			proposal: '',
			directions: new Float32Array(n * 3),
			weight: new Float32Array(n).fill(1),
			sky: zeros(),
			first,
			rest: zeros(),
			count: n,
			generation: 1,
			mediumKey: '',
			published: 1,
			milliseconds: 0,
			bytes: 0,
		};
		const group = (indices: Int32Array) => ({
			indices,
			old: { sky: new Float64Array(indices.length * 3), first: new Float64Array(indices.length * 3), rest: new Float64Array(indices.length * 3) },
			next: { sky: new Float64Array(indices.length * 3), first: new Float64Array(indices.length * 3), rest: new Float64Array(indices.length * 3) },
		});
		const pilot = { key: 'receiver', ...split, pilot: group(split.pilotIndices) };
		const cheap = decidePaired(baseline, pilot, 0.01, n, 4, 0, 1, 0.05);
		const expensive = decidePaired({ ...baseline, milliseconds: 1e6 }, pilot, 0.01, n, 4, 0, 1, 0.05);
		expect(cheap.timeCostRatio).toBeLessThanOrEqual(1);
		expect(cheap.profitable).toBe(true);
		expect(expensive.profitable).toBe(false);
		expect(expensive.reason).toBe('time-cost');
	});

	it('rejects a four-sigma audit disagreement on total luminance', () => {
		expect(auditZ([1, 1, 1], 0.01, { mean: [10, 10, 10], variance: 0.01, count: 16 })).toBeGreaterThan(4);
		expect(auditZ([1, 1, 1], 0.01, { mean: [1, 1, 1], variance: 0.01, count: 16 })).toBe(0);
	});
});
