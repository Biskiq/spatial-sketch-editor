/** What counts the roots of goals: when it is given up, and what it is charged. */
import { describe, expect, it } from 'vitest';
import { openScoring, readScored } from '$lib/render/gpu-photons/scored-buffers';
import { addScoredRoots, noScoredRoots, scoredTable } from '$lib/render/gpu-photons/scored-counts';
import type { GpuBuffer } from '$lib/render/gpu-view/device';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { fakeDevice } from '../gpu-view/fake-device';

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const cells = ['a', 'b'];
const table = scoredTable(
	[{ cells: [0, 1], channel: 0, objective: 0 }] as never,
	cells,
	['goal'],
);

async function rig(room?: { gpu: number; cpu: number }) {
	const fake = fakeDevice();
	const capacity = createOpticalCapacity(room);
	const scoring = (await openScoring(fake.device, undefined, table, 16, 1))!;
	const from = fake.device.createBuffer({ size: 64, usage: 1 }) as GpuBuffer;
	const standing = fake.alive.size;
	const read = (ended: () => boolean) =>
		readScored({
			device: fake.device,
			capacity,
			scoring: { buffers: scoring, table },
			notes: { from, bytes: 64 },
			replicates: 1,
			ended,
		});
	return { fake, capacity, read, standing };
}

describe('the counts of roots, read once all are traced', () => {
	it('are given up when the solve ended while they were read, and hold nothing', async () => {
		const { fake, capacity, read, standing } = await rig();
		let over = false;
		const late = read(() => over);
		over = true;
		expect(await late).toBeNull();
		await settled();
		expect(capacity.held()).toEqual({ gpu: 0, cpu: 0 });
		expect(fake.alive.size).toBe(standing);
	});

	it('are charged until whoever keeps them is', async () => {
		const { capacity, read } = await rig();
		const own = (await read(() => false))!;
		expect(capacity.held()).toEqual({ gpu: 64, cpu: 64 });
		expect(own.found).toMatchObject({ key: table.key });
		own.release();
		expect(capacity.held()).toEqual({ gpu: 0, cpu: 0 });
	});

	it('say nothing where the notes that belong to them have no room', async () => {
		const { read } = await rig({ gpu: 32, cpu: 32 });
		const own = (await read(() => false))!;
		expect(own.found).toMatchObject({ key: null, notes: null });
		const light = { ...own.found, stride: 1, loose: new Uint32Array(), cellIds: cells };
		expect(addScoredRoots(noScoredRoots(table, 1), light, table, 1)).toBe(false);
	});
});
