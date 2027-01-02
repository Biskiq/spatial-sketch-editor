/** G4 · room for planar blocks: taken before they are made, and let go once nobody makes them. */
import { describe, expect, it } from 'vitest';
import { createPlanarAhead, startPlanarBlocks } from '$lib/render/g4/planar-ahead';
import { planarBlockRequests, type PlanarBlock, type PlanarReceivers, type PlanarSetup } from '$lib/render/g4/planar-integrator';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createSliceClock } from '$lib/render/optics/cooperative';
import type { OpticalScene } from '$lib/render/optics/scene';

const MB = 2 ** 20;
const setup = {
	replicates: 8,
	sources: [{ sourceId: 'sun', kind: 'distant' }],
	dispatch: { bySource: new Map([['sun', [{}]]]), entries: [{}] },
} as unknown as PlanarSetup;
const blockOf = (bytes: number): PlanarBlock => ({
	ends: new Uint32Array(bytes / 4),
	rounds: new Float64Array(0),
	leaves: new Uint32Array(0),
	sums: new Float64Array(0),
	arrivals: null,
	beams: 0,
	overlaps: 0,
	fallbacks: 0,
	elapsedMs: 0,
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function started(cpu: number, room = 3) {
	const capacity = createOpticalCapacity({ gpu: 0, cpu });
	const asked: ((block: PlanarBlock | null) => void)[] = [];
	let taken = 0;
	const helper = {
		get room() {
			return room - taken;
		},
		draw() {
			taken++;
			return new Promise<PlanarBlock | null>((resolve) =>
				asked.push((block) => (taken--, resolve(block))),
			);
		},
	};
	const run = startPlanarBlocks({
		scene: {} as OpticalScene,
		setup,
		receivers: {} as PlanarReceivers,
		help: { beginPlanar: () => ({ prepared: Promise.resolve(), helpers: () => [helper], end: () => {} }) },
		capacity,
		clock: createSliceClock(),
	});
	return { run, asked, used: () => capacity.stats().used.cpu };
}

describe('room for planar blocks', () => {
	it('is taken before a block is made, and is what it holds once it has come', async () => {
		const { run, asked, used } = started(100 * MB);
		await settle();
		expect(asked).toHaveLength(3);
		expect(used()).toBe(3 * 2 * MB);
		for (let i = 0; i < planarBlockRequests(setup).length; i++) {
			asked[i]!(blockOf(4096));
			await settle();
		}
		expect(await run.blocks).toHaveLength(8);
		expect(used()).toBe(8 * 4096);
		run.end();
		expect(used()).toBe(0);
	});

	it('is gone only once the helpers have let go of what nobody wants any more', async () => {
		const { run, asked, used } = started(100 * MB);
		const ahead = createPlanarAhead();
		ahead.begin('key', run);
		await settle();
		expect(asked).toHaveLength(3);
		ahead.drop();
		let gone = false;
		const going = ahead.gone().then(() => (gone = true));
		for (const answer of asked) {
			await settle();
			expect(gone).toBe(false);
			expect(used()).toBeGreaterThan(0);
			answer(null);
		}
		await going;
		expect(used()).toBe(0);
		expect(await run.blocks).toBeNull();
		// Nothing is waited for where nothing is under way.
		await ahead.gone();
	});

	it('waits for those under way where there is none, and refuses where none could come', async () => {
		const { run, asked, used } = started(2 * MB + 100_000);
		for (let i = 0; i < 8; i++) {
			await settle();
			// There is room for one at a time.
			expect(asked).toHaveLength(i + 1);
			asked[i]!(blockOf(4096));
		}
		expect(await run.blocks).toHaveLength(8);
		run.end();
		const none = started(MB);
		expect(await none.run.blocks).toBe('refused');
		none.run.end();
		expect([used(), none.used(), none.asked.length]).toEqual([0, 0, 0]);
	});

	it('refuses a block that is larger than there is room for', async () => {
		const { run, asked, used } = started(7 * MB);
		await settle();
		asked[0]!(blockOf(4 * MB));
		expect(await run.blocks).toBe('refused');
		for (const answer of asked.slice(1)) answer(null);
		run.end();
		await settle();
		expect(used()).toBe(0);
	});

	it('keeps the room of what is still made after it was stopped, until that has stopped too', async () => {
		const { run, asked, used } = started(100 * MB);
		await settle();
		asked[0]!(blockOf(4096));
		await settle();
		const making = asked.length - 1;
		run.end();
		expect(await run.blocks).toBeNull();
		expect(used()).toBe(making * 2 * MB);
		asked[1]!(blockOf(4096));
		for (const answer of asked.slice(2)) answer(null);
		await settle();
		expect(used()).toBe(0);
	});
});
