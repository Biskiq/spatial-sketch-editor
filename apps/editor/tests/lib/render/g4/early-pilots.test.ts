import { describe, expect, it } from 'vitest';
import { createEarlyPilots } from '$lib/render/g4/early-pilots';

type Input = Parameters<typeof createEarlyPilots>[0];
type Source = Parameters<ReturnType<typeof createEarlyPilots>['start']>[0];
const lamp = (sourceId: string) => ({ sourceId }) as Source;

/** Traces for as many sources at once as it has room for. */
function setUp({ room = 2, ahead = true, budget = true } = {}) {
	const log: string[] = [];
	let open = 0;
	const early = createEarlyPilots({
		scene: {} as Input['scene'],
		openWave: (source, wave) => {
			log.push(`open ${source.sourceId}${wave}`);
			return { source, wave, ...(budget ? { pathBudget: {} } : {}) } as never;
		},
		paths: {
			ahead,
			record({ transport }) {
				const { source } = transport;
				const fits = open < room;
				let ended = false;
				if (fits) open++;
				log.push(`record ${source.sourceId}${fits ? '' : ' refused'}`);
				return {
					records: async ({ replicateId }) =>
						(fits ? `${source.sourceId}:${replicateId}` : null) as never,
					end() {
						if (fits && !ended) open--;
						ended = true;
					},
				};
			},
		},
	});
	const range = (sourceId: string) => ({ sourceId, replicateId: 'r1', firstOrdinal: 0, count: 1 });
	return { early, log, range, open: () => open };
}

describe('pilots asked for ahead of their turn', () => {
	it('opens and traces a source once, whoever comes for it', async () => {
		const { early, log, range, open } = setUp();
		early.start(lamp('b'));
		early.start(lamp('b'));
		const transport = early.opened(lamp('b'), 0)!;
		const recording = early.record(lamp('b'), transport, 1);
		expect(await recording.records(range('b'))).toBe('b:r1');
		recording.end();
		expect(log).toEqual(['open b0', 'record b']);
		expect(open()).toBe(0);
	});

	it('leaves later waves and other sources to their turn', () => {
		const { early } = setUp();
		early.start(lamp('b'));
		expect(early.opened(lamp('b'), 1)).toBeNull();
		expect(early.opened(lamp('c'), 0)).toBeNull();
	});

	it('asks again in turn for what had no room', async () => {
		const { early, log, range, open } = setUp({ room: 1 });
		const first = early.record(lamp('a'), { source: lamp('a') } as never, 1);
		early.start(lamp('b'));
		first.end();
		const second = early.record(lamp('b'), early.opened(lamp('b'), 0)!, 1);
		expect(await second.records(range('b'))).toBe('b:r1');
		second.end();
		expect(log).toEqual(['record a', 'open b0', 'record b refused', 'record b']);
		expect(open()).toBe(0);
	});

	it('does nothing ahead without memory for two, and traces nothing without a budget', () => {
		const alone = setUp({ ahead: false });
		alone.early.start(lamp('b'));
		expect(alone.log).toEqual([]);
		const free = setUp({ budget: false });
		free.early.start(lamp('b'));
		expect(free.log).toEqual(['open b0']);
	});

	it('gives back what nobody took', () => {
		const { early, open } = setUp();
		early.start(lamp('b'));
		expect(open()).toBe(1);
		early.end();
		expect(open()).toBe(0);
	});
});
