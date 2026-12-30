import { describe, expect, it } from 'vitest';
import type { GpuDevice } from '$lib/render/gpu-view/device';
import { changedRanges, closeTables, holdTable, type SharedTable } from '$lib/render/gpu-view/shared-tables';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { fakeDevice } from './fake-device';

const WORDS = 100;
const table = (change: Record<number, number> = {}) =>
	Object.assign(Uint32Array.from({ length: WORDS }, (_, i) => i), change);
/** Until everything that was let go of has retired. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

function setup(limit = 2 ** 20) {
	const fake = fakeDevice();
	const writes: number[] = [];
	// The fake takes whole buffers only; parts of a view are cut out for it here, and copies done.
	const { queue } = fake.device;
	const write = queue.writeBuffer.bind(queue);
	queue.writeBuffer = (buffer, at, data, from = 0, size) => {
		const words = (data as Uint32Array).slice(from, size === undefined ? undefined : from + size);
		writes.push(words.byteLength);
		write(buffer, at, words.buffer);
	};
	const encoder = fake.device.createCommandEncoder.bind(fake.device);
	fake.device.createCommandEncoder = () => {
		const made = encoder();
		const copy = made.copyBufferToBuffer.bind(made);
		made.copyBufferToBuffer = (from, at, to, start, size) => {
			copy(from, at, to, start, size);
			const bytesOf = (buffer: unknown) => (buffer as { bytes: Uint8Array }).bytes;
			bytesOf(to).set(bytesOf(from).subarray(at, at + size), start);
		};
		return made;
	};
	const capacity = createOpticalCapacity({ gpu: limit, cpu: limit });
	const hold = (words: Uint32Array, device: GpuDevice = fake.device) =>
		holdTable(device, 'geometry', words, capacity);
	const read = ({ buffer }: SharedTable) =>
		Array.from(new Uint32Array((buffer as unknown as { bytes: Uint8Array }).bytes.buffer));
	return { ...fake, capacity, hold, read, writes };
}
const good = (held: Awaited<ReturnType<typeof holdTable>>): SharedTable => {
	if (typeof held === 'string') throw new Error(held);
	return held;
};

describe('tables that several kernels read', () => {
	it('brings a table once, for holders that come together or later, and charges it once', async () => {
		const { hold, writes, alive, capacity } = setup();
		const words = table();
		const both = (await Promise.all([hold(words), hold(words)])).map(good);
		const third = good(await hold(words));
		expect(new Set([...both, third].map(({ buffer }) => buffer)).size).toBe(1);
		expect(writes).toEqual([4 * WORDS]);
		expect(capacity.stats().used).toMatchObject({ gpu: 4 * WORDS, cpu: 4 * WORDS });
		// It stays for the next World when all have let go, some of them twice.
		for (const held of [...both, third, third]) held.release();
		await settled();
		expect(alive.size).toBe(1);
		expect(good(await hold(words)).buffer).toBe(third.buffer);
	});

	it('writes only what an edit changed, and leaves the old one to whoever reads it', async () => {
		const { hold, read, writes, alive, capacity } = setup();
		const [first, second] = [table(), table({ 3: 7, 5: 8, 99: 9 })];
		const old = good(await hold(first));
		const next = good(await hold(second));
		expect(writes).toEqual([4 * WORDS, 12, 4]);
		expect(read(next)).toEqual([...second]);
		expect(read(old)).toEqual([...first]);
		expect(alive.size).toBe(2);
		old.release();
		await settled();
		expect(alive.size).toBe(1);
		expect(capacity.stats().used.gpu).toBe(4 * WORDS);
		// Back again, after the first is gone.
		expect(read(good(await hold(table())))).toEqual([...first]);
	});

	it('keeps none for later once its host is gone', async () => {
		const { hold, device, capacity, alive } = setup();
		const held = good(await hold(table()));
		closeTables(device);
		expect(alive.size).toBe(1);
		held.release();
		await settled();
		expect([alive.size, capacity.stats().used.cpu]).toEqual([0, 0]);
	});

	it('finds every changed word, equal numbers of another sign or kind included', () => {
		expect(changedRanges(table(), table())).toEqual([]);
		expect(changedRanges(table(), table({ 0: 1, 80: 1 }))).toEqual([[0, 1], [80, 81]]);
		expect(changedRanges(Float32Array.of(0, NaN), Float32Array.of(-0, NaN))).toEqual([[0, 1]]);
		expect(changedRanges(Uint32Array.of(1, 2, 3), Uint32Array.of(1, 2, 3, 4, 5))).toEqual([[3, 5]]);
		expect(changedRanges(Uint32Array.of(1, 2, 3, 4, 5), Uint32Array.of(1, 2, 3))).toEqual([]);
	});

	it('copies the unchanged prefix on the device when a table grows or shrinks', async () => {
		const { hold, read, writes } = setup();
		const first = table();
		const grown = Uint32Array.from({ length: WORDS + 10 }, (_, i) => (i === 5 ? 99 : i));
		const shrunk = first.slice(0, WORDS - 10);
		const h1 = good(await hold(first));
		const h2 = good(await hold(grown));
		expect(read(h2)).toEqual([...grown]);
		// Only word 5 (4 B) and the 10-word tail (40 B) are uploaded, not the whole grown table.
		expect(writes).toEqual([4 * WORDS, 4, 40]);
		const h3 = good(await hold(shrunk));
		expect(read(h3)).toEqual([...shrunk]);
		// Shrinking with one changed word (word 5 back to 5) uploads only 4 bytes.
		expect(writes).toEqual([4 * WORDS, 4, 40, 4]);
		for (const h of [h1, h2, h3]) h.release();
	});

	it('refuses without room, keeps no charge, and works once there is room', async () => {
		const tight = setup(100);
		expect(await tight.hold(table())).toBe('optical-budget');
		const { hold, failNext, capacity, alive } = setup();
		failNext('no memory');
		const words = table();
		expect(await Promise.all([hold(words), hold(words)])).toEqual(['out-of-memory', 'out-of-memory']);
		await settled();
		expect([alive.size, capacity.stats().used.gpu]).toEqual([0, 0]);
		expect(typeof (await hold(words))).toBe('object');
	});

	it('frees what nobody holds when others need the memory, or with the device', async () => {
		const { hold, capacity, alive, lose } = setup(1000);
		const held = good(await hold(table()));
		expect(capacity.reserve('other', { gpu: 800, cpu: 0 }, 'job-scratch')).toBeNull();
		expect(alive.size).toBe(1);
		held.release();
		const other = capacity.reserve('other', { gpu: 500, cpu: 0 }, 'job-scratch');
		await settled();
		other?.release();
		await hold(table());
		lose({ reason: 'unknown' });
		await settled();
		expect([alive.size, capacity.stats().used.gpu]).toEqual([0, 0]);
	});
});
