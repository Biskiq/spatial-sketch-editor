import { describe, expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import {
	baselineBytes,
	emptyPairedStore,
	stageBaselines,
	type PairedRow,
} from '$lib/render/diffuse/paired';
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

async function setup() {
	const root = room();
	const world = opticalWorld([root]);
	await world.install();
	const engine = new DiffuseEngine({
		patch: 0.75,
		rays: 64,
		maxRays: 64,
		seed: 2,
		paired: 'research',
		pairedBudgetBytes: 2 * 1024 * 1024,
	});
	const request = (
		changes: ReturnType<typeof world.take>,
		receivers: readonly Receiver[] = [RECEIVER],
		extra: Partial<Parameters<DiffuseEngine['update']>[1]> = {},
	) => ({
		reflectance: world.reflectance(),
		sources: SOURCES,
		receivers,
		changes,
		gatherRays: 256,
		...extra,
	});
	return { root, world, engine, request };
}

function tuple(result: DiffuseResult) {
	return [
		...result.receivers.sky,
		...result.receivers.bounceOne,
		...result.receivers.remaining,
	];
}

function syntheticRow(key: string, n: number): { row: PairedRow } {
	return {
		row: {
			key,
			cast: n,
			target: new Int32Array(n).fill(-1),
			distance: new Float32Array(n).fill(Infinity),
			origin: new Float32Array(n * 3),
			direction: new Float32Array(n * 3).fill(1),
			transmission: new Float32Array(n * 3).fill(1),
			weight: new Float32Array(n).fill(1),
		},
	};
}

describe('D3 paired-estimator retirement and baseline lifecycle', () => {
	it('never changes receiver values in research mode', async () => {
		const a = await setup();
		const coldA = await a.engine.update(a.world.scene, a.request(a.world.take()));
		if (coldA === 'cancelled') throw new Error('cancelled');
		a.root.position.x += 0.01;
		a.root.updateMatrixWorld(true);
		await a.world.install();
		const editedA = await a.engine.update(a.world.scene, a.request(a.world.take()));
		if (editedA === 'cancelled') throw new Error('cancelled');

		const bRoot = room();
		const bWorld = opticalWorld([bRoot]);
		await bWorld.install();
		const bEngine = new DiffuseEngine({
			patch: 0.75,
			rays: 64,
			maxRays: 64,
			seed: 2,
			paired: 'off',
		});
		const bRequest = (changes: ReturnType<typeof bWorld.take>) => ({
			reflectance: bWorld.reflectance(),
			sources: SOURCES,
			receivers: [RECEIVER],
			changes,
			gatherRays: 256,
		});
		const coldB = await bEngine.update(bWorld.scene, bRequest(bWorld.take()));
		if (coldB === 'cancelled') throw new Error('cancelled');
		bRoot.position.x += 0.01;
		bRoot.updateMatrixWorld(true);
		await bWorld.install();
		const editedB = await bEngine.update(bWorld.scene, bRequest(bWorld.take()));
		if (editedB === 'cancelled') throw new Error('cancelled');

		expect(tuple(editedA)).toEqual(tuple(editedB));
		expect(editedA.labels).not.toContain('paired-estimate');
		expect(editedA.work.paired.mode).toBe('research');
		expect(editedA.work.paired.baselines).toBe(1);
		expect(editedB.work.paired.mode).toBe('off');
		expect(editedB.work.paired.baselines).toBe(0);
	});

	it('stages a new snapshot without mutating the previous one and respects the byte cap', () => {
		const first = new Float64Array(12);
		const rest = new Float64Array(12);
		const radiance = () => [1, 1, 1] as [number, number, number];
		const rowA = syntheticRow('receiver|a', 4);
		const rowB = syntheticRow('receiver|b', 4);
		const one = baselineBytes(4);
		expect(one).toBeGreaterThan(0);

		const old = stageBaselines(
			[rowA],
			first,
			rest,
			radiance,
			undefined,
			1,
			'',
			'',
			0,
			one,
		);
		const oldMap = old.baselines;
		const oldBytes = old.bytes;
		const next = stageBaselines(
			[rowB],
			first,
			rest,
			radiance,
			undefined,
			2,
			'',
			'',
			0,
			one,
		);
		expect(old.bytes).toBe(oldBytes);
		expect(old.baselines).toBe(oldMap);
		expect(old.baselines.has('receiver|a')).toBe(true);
		expect(next.baselines.has('receiver|b')).toBe(true);
		expect(next.baselines.has('receiver|a')).toBe(false);
		expect(old.baselines.has('receiver|b')).toBe(false);

		const capped = stageBaselines(
			[rowA, rowB],
			first,
			rest,
			radiance,
			undefined,
			3,
			'',
			'',
			0,
			one * 2 - 1,
		);
		expect(capped.bytes).toBeLessThanOrEqual(one * 2 - 1);
		expect(capped.baselines.size).toBe(1);
		expect(capped.evicted).toBe(1);

		const oversized = stageBaselines(
			[rowA],
			first,
			rest,
			radiance,
			undefined,
			3,
			'',
			'',
			0,
			1,
		);
		expect(oversized.bytes).toBe(0);
		expect(oversized.baselines.size).toBe(0);
		expect(oversized.evicted).toBe(1);
		expect(emptyPairedStore(1).bytes).toBe(0);
	});

	it('removes baselines for receivers that left the job and keeps one snapshot only', async () => {
		const { world, engine, request } = await setup();
		const both = await engine.update(world.scene, request(world.take(), [RECEIVER, OTHER]));
		if (both === 'cancelled') throw new Error('cancelled');
		expect(both.work.paired.baselines).toBe(2);
		const bothBytes = both.work.paired.baselineBytes;
		expect(bothBytes).toBeGreaterThan(0);

		const one = await engine.update(world.scene, request(world.take(), [RECEIVER]));
		if (one === 'cancelled') throw new Error('cancelled');
		expect(one.work.paired.baselines).toBe(1);
		expect(one.work.paired.baselineBytes).toBeLessThan(bothBytes);
		expect(one.work.paired.baselineRays).toBe(256);

		const again = await engine.update(world.scene, request(world.take(), [RECEIVER]));
		if (again === 'cancelled') throw new Error('cancelled');
		expect(again.work.paired.baselines).toBe(1);
		expect(again.work.paired.baselineBytes).toBe(one.work.paired.baselineBytes);
		expect(again.work.paired.baselineRays).toBe(256);
	});

	it('commits baselines atomically and resumes equally after cancellation past preparation', async () => {
		const reference = await setup();
		const target = await setup();
		const coldRef = await reference.engine.update(reference.world.scene, reference.request(reference.world.take()));
		const coldTarget = await target.engine.update(target.world.scene, target.request(target.world.take()));
		if (coldRef === 'cancelled' || coldTarget === 'cancelled') throw new Error('cold cancelled');
		expect(coldRef.work.paired.baselines).toBe(1);
		expect(coldTarget.work.paired.baselines).toBe(1);

		reference.root.position.x += 0.01;
		reference.root.updateMatrixWorld(true);
		await reference.world.install();
		target.root.position.x += 0.01;
		target.root.updateMatrixWorld(true);
		await target.world.install();
		const refChanges = reference.world.take();
		const targetChanges = target.world.take();
		const beforeCancel = new Set(target.engine.retainedBuffers());
		expect(beforeCancel.size).toBeGreaterThan(0);

		let pauses = 0;
		const referenceEdit = await reference.engine.update(
			reference.world.scene,
			reference.request(refChanges, [RECEIVER], {
				slice: -1,
				pause: async () => {
					pauses++;
				},
			}),
		);
		if (referenceEdit === 'cancelled') throw new Error('reference cancelled');
		expect(pauses).toBeGreaterThan(0);

		let targetPauses = 0;
		const stopped = await target.engine.update(
			target.world.scene,
			target.request(targetChanges, [RECEIVER], {
				slice: -1,
				pause: async () => {
					targetPauses++;
				},
				shouldStop: () => targetPauses >= pauses,
			}),
		);
		expect(stopped).toBe('cancelled');
		expect(targetPauses).toBe(pauses);
		// Cancelling after baseline preparation must leave the previously published
		// snapshot (and every other retained buffer) untouched.
		const afterCancel = target.engine.retainedBuffers();
		expect(afterCancel.size).toBe(beforeCancel.size);
		for (const buffer of beforeCancel) expect(afterCancel.has(buffer)).toBe(true);

		const resumed = await target.engine.update(
			target.world.scene,
			target.request(targetChanges, [RECEIVER]),
		);
		if (resumed === 'cancelled') throw new Error('resume cancelled');
		expect(tuple(resumed)).toEqual(tuple(referenceEdit));
		expect(resumed.work.paired.baselines).toBe(referenceEdit.work.paired.baselines);
		expect(resumed.work.paired.baselineBytes).toBe(referenceEdit.work.paired.baselineBytes);
		expect(resumed.work.paired.baselineRays).toBe(referenceEdit.work.paired.baselineRays);
	});
});
