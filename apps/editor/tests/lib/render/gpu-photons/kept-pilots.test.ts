import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import {
	createKeptPilots,
	pilotHostBytes,
	type KeptPilots,
} from '$lib/render/gpu-photons/kept-pilots';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { fakeDevice } from '../gpu-view/fake-device';

const BYTES = 128;
const transport = {
	aperture: { bounds: { min: new Vector3(), max: new Vector3(1, 1, 1) } },
} as never;
const objects = new Map([
	['floor', { is: 'floor', min: [0, 0, 0] as const, max: [1, 1, 1] as const }],
]);
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

function setup() {
	const fake = fakeDevice();
	const capacity = createOpticalCapacity({ gpu: 2 ** 20, cpu: 2 ** 20 });
	const kept = createKeptPilots('pilots', capacity);
	const made = (launch: string): KeptPilots => {
		const buffer = () => fake.device.createBuffer({ size: BYTES / 2, usage: 0 });
		const names = {
			objects,
			lights: new Map([['sun', { place: 0, waves: [launch] }]]),
			leafIds: ['a', 'b'],
			paths: ['floor'],
		};
		return {
			...names,
			device: fake.device,
			rows: buffer(),
			roots: buffer(),
			bytes: BYTES,
			hostBytes: pilotHostBytes(names),
		};
	};
	const keep = (launch: string, born = kept.life()) => {
		const pilots = made(launch);
		const lease = kept.reserve({ gpu: BYTES, cpu: pilots.hostBytes });
		kept.keep(pilots, lease!, born);
		return pilots;
	};
	const find = (launch: string) =>
		kept.find({ device: fake.device, sourceId: 'sun', wave: 0, launch, objects, transport });
	return { ...fake, capacity, kept, keep, find };
}

describe('pilots that are kept for the next plan', () => {
	it('charge what they hold on this side too', () => {
		const { capacity, keep } = setup();
		const { hostBytes } = keep('one');
		expect(hostBytes).toBeGreaterThan(400);
		expect(capacity.held()).toEqual({ gpu: BYTES, cpu: hostBytes });
	});

	it.each(['release', 'eviction', 'newer Worlds'])(
		'are there for who reads them after %s, until the last is done and the GPU too',
		async (how) => {
			const { kept, keep, find, capacity, alive, device } = setup();
			const own = keep('one');
			const [first, second] = [find('one')!, find('one')!];
			if (how === 'release') kept.release();
			else if (how === 'eviction') {
				// While somebody reads them, evicting them would free nothing.
				expect(capacity.reserve('all', { gpu: 2 ** 20, cpu: 0 }, 'pinned-structural')).toBeNull();
				kept.release();
			} else for (const next of ['two', 'three']) keep(next);
			await settled();
			expect(find('one')).toBeNull();
			const names = [own.rows, own.roots].map((buffer) => (buffer as never as { name: string }).name);
			const there = () => names.filter((name) => alive.has(name)).length;
			const others = kept.stats().bytes;
			kept.done(first);
			await settled();
			expect(there()).toBe(2);
			expect(capacity.held().gpu).toBe(others + BYTES);
			let retire!: () => void;
			device.queue.onSubmittedWorkDone = () => new Promise<void>((resolve) => (retire = resolve));
			kept.done(second);
			await settled();
			expect(there()).toBe(0);
			expect(capacity.held().gpu).toBe(others + BYTES);
			retire();
			await settled();
			expect(capacity.held()).toEqual({ gpu: others, cpu: kept.stats().hostBytes });
		},
	);

	it('are not taken any more when their solve began before all was let go of', async () => {
		const { kept, keep, find, capacity, alive } = setup();
		const born = kept.life();
		kept.release();
		keep('late', born);
		await settled();
		expect(find('late')).toBeNull();
		expect(alive.size).toBe(0);
		expect(capacity.stats().leases).toBe(0);
		keep('next');
		expect(find('next')).not.toBeNull();
	});

	it('are found on their own device only', () => {
		const { device, kept, keep } = setup();
		const { objects: own, lights, leafIds } = keep('one');
		expect(kept.holds(device, own, lights, leafIds)).toBe(true);
		expect(kept.holds(fakeDevice().device, own, lights, leafIds)).toBe(false);
	});
});
