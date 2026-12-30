/** G4 WS9 · blocks of work that others may do: who does which, and that nobody holds up the rest. */
import { describe, expect, it } from 'vitest';
import type { PointHelp, PointHelper } from '$lib/render/diffuse/point-blocks';
import { createGpuPatchRays } from '$lib/render/gpu-photons/patch-rays';
import { shareBlocks, type BlockHelper } from '$lib/render/optics/shared-blocks';
import type { OpticalScene } from '$lib/render/optics/scene';

const COUNT = 30;
const later = <T>(value: T, ms: number) => new Promise<T>((done) => setTimeout(() => done(value), ms));

async function share(helpers: () => readonly BlockHelper<string>[], stopAfter = Infinity) {
	const by: string[] = [];
	const finished: number[] = [];
	let pauses = 0;
	const whole = await shareBlocks<string>({
		count: COUNT,
		*steps(k) {
			yield;
			return `here ${k}`;
		},
		helpers,
		finish(k, result) {
			finished.push(k);
			by[k] = result.split(' ')[0]!;
			expect(result.split(' ')[1]).toBe(String(k));
		},
		due: () => true,
		pause: async () => (await later(null, 0), ++pauses < stopAfter),
	});
	return { whole, by, finished };
}

/** Opens after a while, gives back every fifth block, and may leave. */
function gpu({ opens = 0, leaves = Infinity } = {}) {
	let open = false;
	let out = 0;
	let asked = 0;
	setTimeout(() => (open = true), opens);
	const helper: BlockHelper<string> = {
		alone: true,
		get room() {
			return open ? 4 - out : 0;
		},
		async ask(k) {
			out++;
			const back = ++asked > leaves || k % 5 === 0;
			const answer = await later(back ? null : `gpu ${k}`, 1 + (k % 3));
			out--;
			return answer;
		},
	};
	return () => (asked > leaves ? [] : [helper]);
}

describe('blocks shared with a helper that rounds in its own way', () => {
	const expected = Array.from({ length: COUNT }, (_, k) => (k % 5 === 0 ? 'here' : 'gpu'));

	it('gives it every block, whenever it opens, and does only what comes back', async () => {
		for (const opens of [0, 40]) {
			const { whole, by, finished } = await share(gpu({ opens }));
			expect(whole).toBe(true);
			expect(by).toEqual(expected);
			expect([...finished].sort((a, b) => a - b)).toEqual(expected.map((_, k) => k));
		}
	});

	it('finishes without it when it leaves, and stops when told to while it waits', async () => {
		const { whole, by } = await share(gpu({ leaves: 8 }));
		expect(whole).toBe(true);
		expect(by.slice(-10)).toEqual(Array(10).fill('here'));
		expect((await share(gpu({ opens: 1e6 }), 5)).whole).toBe(false);
	});

	it('hears nothing of a late helper, and asks it for nothing, once a pause threw', async () => {
		const finished: number[] = [];
		let asked = 0;
		const helper: BlockHelper<string> = { alone: true, room: 1, ask: (k) => (asked++, later(`gpu ${k}`, k < 2 ? 0 : 10)) };
		let once = false;
		const limited = { ...helper, get room() { return asked < 3 || once ? 1 - (asked >= 3 && !once ? 1 : 0) : 0; } };
		await expect(shareBlocks<string>({
			count: COUNT,
			*steps() { return 'here'; },
			helpers: () => [limited],
			finish: (k) => void finished.push(k),
			due: () => true,
			pause: async () => { await later(null, 0); if (finished.length >= 2) throw new Error('stopped'); return true; },
		})).rejects.toThrow('stopped');
		const [heard, sent] = [finished.length, asked];
		once = true;
		await later(null, 40);
		expect([finished.length, asked]).toEqual([heard, sent]);
	});

	it('shares with any other helper as before', async () => {
		const worker: BlockHelper<string> = { room: 1, ask: (k) => later(`worker ${k}`, 1) };
		const { whole, by, finished } = await share(() => [worker]);
		expect(whole).toBe(true);
		expect(by).toContain('worker');
		expect(new Set(finished).size).toBe(COUNT);
		expect((await share(() => [])).by).toEqual(Array(COUNT).fill('here'));
	});
});

describe('patch rays without a GPU', () => {
	it('leaves them to the workers, who learn of the patches', async () => {
		const told: unknown[] = [];
		const worker = {} as PointHelper;
		const others = (): PointHelp => ({
			open: (patches) => void told.push(patches),
			helpers: () => [worker],
			end: () => void told.push('end'),
		});
		const scene = { occurrences: new Map() } as unknown as OpticalScene;
		const help = createGpuPatchRays({ device: async () => null }).begin(scene, others);
		const patches = new Map([['wall', {}]]) as never;
		help.open(patches);
		// Its place is held until it is known that there is none.
		expect(help.helpers()[0]).toMatchObject({ alone: true, room: 0 });
		await later(null, 20);
		expect(help.helpers()).toEqual([worker]);
		const next = new Map([['wall', {}]]) as never;
		help.open(next);
		help.end();
		expect(told).toEqual([patches, next, 'end']);
		expect(help.helpers()).toEqual([]);
	});
});
