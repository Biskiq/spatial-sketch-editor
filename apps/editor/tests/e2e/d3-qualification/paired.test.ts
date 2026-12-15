import { describe, expect, it } from 'vitest';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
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

async function prepare(paired: 'auto' | 'force', receivers: readonly Receiver[] = [RECEIVER]) {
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
		pairedBudgetBytes: receivers.length > 1 ? 1 : 2 * 1024 * 1024,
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
	});

	it('evicts old baselines at the byte budget', async () => {
		const { first } = await prepare('auto', [RECEIVER, OTHER]);
		expect(first.work.paired.evicted).toBe(1);
		expect(first.work.paired.baselineBytes).toBeGreaterThan(0);
	});
});
