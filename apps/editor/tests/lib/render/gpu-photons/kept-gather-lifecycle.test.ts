import { describe, expect, it } from 'vitest';
import type { GpuBuffer, GpuDevice } from '$lib/render/gpu-view/device';
import {
	createKeptGather,
	skyEvidenceWords,
	type SkyGather,
} from '$lib/render/gpu-photons/kept-gather';
import { GATHERED_PLANE } from '$lib/render/g4/solve-help';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { drainSteps } from '$lib/render/optics/cooperative';
import { fakeDevice } from '../gpu-view/fake-device';

const CELLS = 1;
const EVIDENCE = 4 * skyEvidenceWords(CELLS, 1);
const PLANES = 8 * GATHERED_PLANE.sky * CELLS;

const world = (): SkyGather => ({
	cells: {
		count: CELLS,
		names: Uint32Array.of(7),
		starts: Uint32Array.of(0, 1),
		corners: new Float64Array(9),
		areas: Float64Array.of(1),
		frames: new Float64Array(4),
		material: Int32Array.of(0),
		materials: ['a'],
	},
	looks: ['matte'],
	objects: new Map([['floor', { is: 'floor', min: [0, 0, 0], max: [1, 1, 1] }]]),
	sheets: 'sheets',
	sheetCount: 1,
	grid: { min: [0, 0, 0], max: [2, 2, 2], scale: [4, 4, 4], cells: [8, 8, 8] },
	places: [{ source: 0, name: 'sky', planes: 0, evidence: 0, quantum: 1, hasShown: false }],
});

function setup(limit = 2 ** 20) {
	const fake = fakeDevice();
	const { device } = fake;
	const capacity = createOpticalCapacity({ gpu: limit, cpu: limit });
	let readable = true;
	const kept = createKeptGather({
		capacity,
		read: async (_device, _from, _at, bytes) =>
			readable ? new Uint32Array(bytes / 4).fill(1) : null,
	});
	const buffer = (size: number) => device.createBuffer({ size, usage: 0 });
	const offer = (own = capacity.reserve('session', { gpu: EVIDENCE, cpu: 0 }, 'job-scratch')) => {
		const evidence = buffer(EVIDENCE);
		const made = kept.offer(device, world(), {
			planes: buffer(PLANES),
			evidence,
			takeEvidence: () => own,
		});
		return { made, evidence: evidence as GpuBuffer & { name: string }, own };
	};
	const repair = () => drainSteps(kept.repairSteps(device, world()));
	const take = (found: NonNullable<ReturnType<typeof repair>>) =>
		found.take({
			planes: buffer(PLANES),
			evidence: buffer(EVIDENCE),
			notes: buffer(256),
			noteOf: () => 0,
			noteWords: 8,
		});
	return { ...fake, capacity, kept, offer, repair, take, unread: () => (readable = false) };
}
/** Until everything that was let go of has retired. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const failing = (device: GpuDevice, times: number) => {
	const make = device.createComputePipelineAsync.bind(device);
	let left = times;
	device.createComputePipelineAsync = async (...input) => {
		if (left-- > 0) throw new Error('no-pipeline');
		return make(...input);
	};
};

describe('light that is kept for the next World', () => {
	it('is found by nobody before it was looked over and has its room', async () => {
		const { offer, repair, capacity, kept } = setup();
		const { made } = offer();
		expect(repair()).toBeNull();
		expect(capacity.stats().cacheCount).toBe(0);
		expect(await made!.settle(true)).toBe(true);
		expect(capacity.stats().cacheCount).toBe(1);
		const found = repair();
		expect(found).not.toBeNull();
		found!.done();
		expect(kept.status().hostBytes).toBeGreaterThan(100);
		expect(capacity.held()).toEqual({
			gpu: PLANES + EVIDENCE,
			cpu: kept.status().hostBytes,
		});
	});

	it.each([
		['was not whole', false],
		['had no room', true],
	])('goes with all that it was charged when it %s, and the next is kept', async (_, whole) => {
		const { offer, repair, capacity, alive, failNext } = setup();
		const { made, evidence } = offer();
		if (whole) failNext('out of memory');
		expect(await made!.settle(whole)).toBe(false);
		await settled();
		expect(repair()).toBeNull();
		expect(capacity.held()).toEqual({ gpu: 0, cpu: 0 });
		expect(capacity.stats().leases).toBe(0);
		expect(alive.has(evidence.name)).toBe(false);
		expect(await offer().made!.settle(true)).toBe(true);
	});

	it('is charged until the GPU is done with it', async () => {
		const { offer, capacity, device, failNext } = setup();
		let retire!: () => void;
		device.queue.onSubmittedWorkDone = () => new Promise<void>((resolve) => (retire = resolve));
		const { made } = offer();
		failNext('out of memory');
		await made!.settle(true);
		expect(capacity.held().gpu).toBe(PLANES + EVIDENCE);
		retire();
		await settled();
		expect(capacity.held().gpu).toBe(0);
	});

	it('cannot come back once it was let go of', async () => {
		const { offer, repair, capacity, kept } = setup();
		const { made } = offer();
		kept.release();
		expect(await made!.settle(true)).toBe(false);
		await settled();
		expect(repair()).toBeNull();
		expect(capacity.stats().leases).toBe(0);
	});

	it('takes no room for a copy while a solve still reads the light', async () => {
		const { offer, capacity } = setup();
		const { made } = offer();
		expect(capacity.held().gpu).toBe(EVIDENCE);
		await made!.settle(true);
		expect(capacity.held().gpu).toBe(PLANES + EVIDENCE);
	});

	it('goes with its evidence when the budget has no room for the copy', async () => {
		const { offer, repair, capacity, alive } = setup(EVIDENCE + PLANES - 1);
		const { made, evidence } = offer();
		expect(await made!.settle(true)).toBe(false);
		await settled();
		expect(repair()).toBeNull();
		expect(capacity.stats().leases).toBe(0);
		expect(alive.has(evidence.name)).toBe(false);
	});

	it('is there until its last reader is done', async () => {
		const { offer, repair, capacity, kept, alive } = setup();
		const { made, evidence } = offer();
		await made!.settle(true);
		const found = repair()!;
		kept.release();
		await settled();
		expect(alive.has(evidence.name)).toBe(true);
		expect(capacity.held().gpu).toBe(PLANES + EVIDENCE);
		found.done();
		await settled();
		expect(alive.has(evidence.name)).toBe(false);
		expect(capacity.stats().leases).toBe(0);
	});

	it('leaves no charge behind when kernels fail, and is taken over once they stand', async () => {
		const { offer, repair, take, capacity, device, kept } = setup();
		await offer().made!.settle(true);
		const held = capacity.held();
		failing(device, 2);
		for (let i = 0; i < 2; i++) {
			const found = repair()!;
			expect(await take(found)).toBeNull();
			found.done();
			expect(kept.status().declined).toBe('no-kernel');
			await settled();
			expect(capacity.held()).toEqual(held);
		}
		const found = repair()!;
		expect(await take(found)).toEqual(Uint32Array.of(1));
		found.done();
		kept.release();
		await settled();
		expect(capacity.stats().leases).toBe(0);
	});

	it('leaves no charge behind when what it took over cannot be read', async () => {
		const { offer, repair, take, capacity, unread } = setup();
		await offer().made!.settle(true);
		const held = capacity.held();
		unread();
		const found = repair()!;
		await expect(take(found)).rejects.toThrow('gather-repair-unread');
		found.done();
		await settled();
		expect(capacity.held()).toEqual(held);
	});
});
