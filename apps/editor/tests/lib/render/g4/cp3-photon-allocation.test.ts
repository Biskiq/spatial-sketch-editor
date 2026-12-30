/** CP3 · roots beyond the base count are chosen by independent pilots, in roots and never in time. */
import { describe, expect, it } from 'vitest';
import {
	allocateWs6Photons,
	WS6_FIELD_NOISE_PLANNED,
	type Ws6PhotonAllocationInput,
	type Ws6PhotonSource,
} from '$lib/render/g4/ws6-photon-allocation';
import { ws6PhotonGoals } from '$lib/render/g4/ws6-photon-goals';
import { ws6RetainedNoise } from '$lib/render/g4/receiver-bandwidth';
import type { Ws6TerminalTargets } from '$lib/render/g4/ws6-terminal-checks';

const BASE = 262_144;
const source = (rootNoise = 0, over: Partial<Ws6PhotonSource> = {}): Ws6PhotonSource => ({
	baseRoots: BASE,
	maxRoots: 8 * BASE,
	broad: false,
	rootNoise,
	...over,
});
/** A goal that one source misses by `ratio` of its standard error at the base count. */
const goal = (sources: number, by: number, ratio: number) => ({
	target: 1,
	variance: Array.from({ length: sources }, (_, i) => (i === by ? ratio ** 2 * BASE : 0)),
});
const plan = (over: Partial<Ws6PhotonAllocationInput>) =>
	allocateWs6Photons({
		sources: [source(), source(), source()],
		objectives: [],
		signal: 0,
		workRoots: 3 * 3 * BASE,
		...over,
	});

describe('WS6 photon allocation', () => {
	it('gives roots where goals can be met, and no more than asked for, the cap or the work', () => {
		expect(plan({})).toEqual([BASE, BASE, BASE]);
		// Source 1 misses narrowly; source 2 cannot be helped within any cap.
		expect(plan({ objectives: [goal(3, 1, 1.3), goal(3, 2, 100)] })[1]).toBeGreaterThan(BASE);
		expect(plan({ objectives: [goal(3, 2, 100)] })[2]).toBeLessThanOrEqual(8 * BASE);
		const many = Array.from({ length: 3 }, (_, i) => goal(3, i, 2.2));
		const roots = plan({ objectives: many });
		expect(roots.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(9 * BASE);
		for (const n of roots) expect(Number.isInteger(Math.log2(n / BASE))).toBe(true);
		// A source that the budget did not cut keeps its count.
		expect(
			plan({ sources: [source(0, { maxRoots: BASE })], objectives: [goal(1, 0, 1.3)] }),
		).toEqual([BASE]);
	});

	it('brings the field within the planned noise first, by the radius of each source', () => {
		const loud = WS6_FIELD_NOISE_PLANNED ** 2 * (BASE / ws6RetainedNoise(BASE)) * 3;
		const roots = plan({
			sources: [source(loud), source(loud / 100), source()],
			signal: 1,
			objectives: [goal(3, 1, 1.3)],
		});
		expect(roots[0]).toBeGreaterThanOrEqual(2 * BASE);
		const noise = (loud * ws6RetainedNoise(roots[0]!)) / roots[0]!;
		expect(noise).toBeLessThanOrEqual(WS6_FIELD_NOISE_PLANNED ** 2);
		// What the field leaves goes to the goals.
		expect(roots[1]).toBeGreaterThan(BASE);
	});

	it('repeats its plan, and weighs goals by what is asked of them', () => {
		const objectives = [goal(2, 0, 1.4), goal(2, 1, 1.4)];
		const input = { sources: [source(), source()], objectives, workRoots: 3 * BASE };
		expect(plan(input)).toEqual(plan(input));
		expect(plan(input)).toEqual([2 * BASE, BASE]);
		expect(
			plan({ ...input, objectives: [objectives[0]!, { ...objectives[1]!, weight: 3 }] }),
		).toEqual([BASE, 2 * BASE]);
	});

	it('counts gathered light in the targets and in the field', () => {
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun'],
			leafCount: 2,
			objectives: [
				{
					objectiveId: 'flux',
					kind: 'flux',
					regionKind: 'base-tile',
					channel: 0,
					leaves: [0],
					areasM2: null,
					fraction: 0.1,
					scaleBySource: [4],
					floorFraction: 0,
					floorBySource: [0],
					varianceBySource: [9],
				},
			],
			requiredCasters: [[]],
		};
		const leaves = [
			{ chartKey: 'a', areaM2: 2, flux: [1, 0, 0] },
			{ chartKey: 'a', areaM2: 6, flux: [3, 0, 0] },
		];
		const gathered = {
			sourceIds: ['sun'],
			density: new Map([['a', Float64Array.of(5, 0, 0)]]),
			direct: new Map([['a', Float64Array.of(32, 0, 0)]]),
			reflected: new Map([['a', Float64Array.of(8, 0, 0)]]),
		};
		expect(ws6PhotonGoals(targets, leaves, null).objectives[0]!.target).toBeCloseTo(0.4, 12);
		const seen = ws6PhotonGoals(targets, leaves, gathered);
		// Gathered light adds variance that roots do not take away: per cell by its samples, and a
		// sum over cells by the squares of their areas.
		const drawn = ws6PhotonGoals(targets, leaves, gathered, { direct: [16], reflected: [4] });
		expect(drawn.objectives[0]!.fixed).toBeCloseTo((32 / 16 + 8 / 4) * 2 ** 2, 9);
		expect(drawn.gatheredNoise).toBeCloseTo((32 / 16 + 8 / 4) * 8, 9);
		expect(seen.objectives[0]!.target).toBeCloseTo(0.1 * (4 + 5 * 2), 12);
		expect(seen.gatheredSignal).toBe(2 * (1 + 3) * 5 + 25 * 8);
	});

	/**
	 * Light that comes from rare bright paths: a plan that judges itself keeps the draws that looked
	 * quiet. Pilots that are drawn apart do not.
	 */
	it('has no selection bias by an independent pilot, unlike reuse of the production prefix', () => {
		let seed = 7;
		const next = () =>
			(seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
		/** Mean of eight blocks, a few of which a bright path reaches. */
		const draw = (blocks: number) =>
			Array.from({ length: 8 }, () => {
				let sum = 0;
				for (let b = 0; b < blocks; b++) if (next() < 0.04) sum += 25;
				return sum / blocks;
			});
		const meanOf = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length;
		const blocksOf = (pilot: readonly number[]) => {
			const mean = meanOf(pilot);
			const variance = meanOf(pilot.map((v) => (v - mean) ** 2)) * BASE;
			const [n] = allocateWs6Photons({
				sources: [source()],
				objectives: [{ target: Math.max(1e-9, mean) * 0.3, variance: [variance] }],
				signal: 0,
				workRoots: 8 * BASE,
			});
			return n! / BASE;
		};
		let [independent, reused] = [0, 0];
		const trials = 6000;
		for (let t = 0; t < trials; t++) {
			independent += meanOf(draw(8 * blocksOf(draw(8))));
			const pilot = draw(8);
			const scale = blocksOf(pilot);
			const rest = scale > 1 ? draw(8 * (scale - 1)) : pilot.map(() => 0);
			reused += meanOf(pilot.map((v, i) => (v + rest[i]! * (scale - 1)) / scale));
		}
		expect(Math.abs(independent / trials - 1)).toBeLessThan(0.02);
		expect(reused / trials).toBeLessThan(0.96);
	});

	it('spends on the goal that roots can meet, not on the one that gathered light drowns', () => {
		const source = { baseRoots: 1024, maxRoots: 8192, broad: false, rootNoise: 1 };
		const goal = (own: number, fixed: number) => ({
			target: 0.03,
			variance: own ? [0, 1] : [1, 0],
			fixed,
		});
		const roots = (fixed: number) =>
			allocateWs6Photons({
				sources: [source, source],
				objectives: [goal(0, fixed), goal(1, 0)],
				signal: 0,
				workRoots: 3 * 1024,
			});
		expect(roots(0)).toEqual([2048, 1024]);
		expect(roots(1)).toEqual([1024, 2048]);
	});
});
