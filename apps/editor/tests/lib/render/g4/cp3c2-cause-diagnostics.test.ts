import { describe, expect, it } from 'vitest';
import {
	diagnoseWs6Misses,
	WS6_REPLAY_DISAGREEMENT_SE,
	ws6ReplayRefusal,
} from '$lib/render/g4/ws6-cause-diagnostics';
import { reconcileWs6TerminalChecks } from '$lib/render/g4/ws6-terminal-reconciliation';
import type {
	Ws6TerminalObjective,
	Ws6TerminalTargets,
} from '$lib/render/g4/ws6-terminal-checks';
import type { Ws6TerminalReplicates } from '$lib/render/g4/ws6-attribution';

const REPLICATES = 8;

/** Values with this mean and this standard error of it. */
const spread = (mean: number, se: number): number[] =>
	Array.from(
		{ length: REPLICATES },
		(_, i) => mean + (i % 2 === 0 ? 1 : -1) * se * Math.sqrt(REPLICATES - 1),
	);

const flux = (objectiveId: string, over: Partial<Ws6TerminalObjective> = {}) =>
	({
		objectiveId,
		kind: 'flux',
		regionKind: 'base-tile',
		channel: 0,
		leaves: [0],
		areasM2: null,
		fraction: 0.1,
		scaleBySource: [100],
		floorFraction: 0,
		floorBySource: [0],
		...over,
	}) satisfies Ws6TerminalObjective;

const targetsOf = (...objectives: Ws6TerminalObjective[]): Ws6TerminalTargets => ({
	contract: 'g4-ws6-terminal-targets/v1',
	sourceIds: ['sun'],
	leafCount: 2,
	objectives,
	requiredCasters: [[]],
});

const capture = (
	targets: Ws6TerminalTargets,
	values: readonly (readonly (readonly number[])[])[],
	over: Partial<Ws6TerminalReplicates> & { readonly count?: number } = {},
): Ws6TerminalReplicates => {
	const { count = 1024, ...rest } = over;
	return {
		targets,
		designEpoch: 'production',
		planKey: 'plan',
		techniques: [
			{
				sourceId: 'sun',
				technique: 'forward',
				roots: new Array<number>(REPLICATES).fill(count),
				slots: targets.objectives.flatMap(({ objectiveId }, i) =>
					values[i]!.map((own, slot) => ({ objectiveId, slot, values: own })),
				),
			},
		],
		missingSources: [],
		...rest,
	};
};
const REPLAY = { designEpoch: 'replay', count: 4096 };

describe('CP3C.2 D5 causes told apart by an independent replay', () => {
	it('names no cause from the production streams alone, whatever their spread', () => {
		const targets = targetsOf(flux('miss'));
		const production = capture(targets, [[spread(50, 12)]]);
		expect(diagnoseWs6Misses(production, {}).size).toBe(0);
		const evidence = { varianceBySource: [[144]], casters: [] };
		expect(reconcileWs6TerminalChecks({ targets, evidence }).objectives[0]).toMatchObject({
			status: 'missed',
			cause: 'unproven',
		});
	});

	it('calls a miss variance only when more roots settle it at the same mean', () => {
		const targets = targetsOf(flux('settles'), flux('stays'), flux('moves'));
		const production = capture(targets, [[spread(50, 12)], [spread(50, 12)], [spread(500, 12)]]);
		const replay = capture(
			targets,
			// The third settles as well, but somewhere else: more roots do not explain that.
			[[spread(55, 6)], [spread(55, 11)], [spread(100, 6)]],
			REPLAY,
		);
		const causes = diagnoseWs6Misses(production, { replay });
		expect([...causes.keys()]).toEqual(['settles']);
		expect(causes.get('settles')!.variance).toBeCloseTo(6, 10);
	});

	it('refuses a replay that shares streams, adds no roots or answers another question', () => {
		const targets = targetsOf(flux('miss'));
		const production = capture(targets, [[spread(50, 12)]]);
		const settled = [[spread(50, 1)]];
		const refusal = (over: Parameters<typeof capture>[2], own = targets) =>
			ws6ReplayRefusal(production, capture(own, settled, { ...REPLAY, ...over }));
		expect(refusal({})).toBeNull();
		expect(refusal({ designEpoch: 'production' })).toBe('replay-shares-streams');
		expect(refusal({ designEpoch: null })).toBe('replay-streams-unnamed');
		expect(refusal({ count: 1024 })).toBe('replay-adds-no-roots');
		expect(refusal({ count: 512 })).toBe('replay-has-fewer-roots');
		expect(refusal({ techniques: [] })).toBe('replay-techniques-differ');
		expect(refusal({}, targetsOf(flux('other')))).toBe('replay-objectives-differ');
		// One name for other cells: the solves are of different scenes.
		const moved = { ...targets, objectives: targets.objectives.map((own) => ({ ...own, leaves: [...own.leaves, 7] })) };
		expect(refusal({}, moved)).toBe('replay-objectives-differ');
		const shared = capture(targets, settled, { ...REPLAY, designEpoch: 'production' });
		expect(diagnoseWs6Misses(production, { replay: shared }).size).toBe(0);
	});

	it('calls it bias when a reference lies beyond the error of both, and never variance then', () => {
		const targets = targetsOf(flux('miss'));
		const production = capture(targets, [[spread(50, 12)]]);
		const replay = capture(targets, [[spread(50, 2)]], REPLAY);
		const against = (mean: number, standardError: number) =>
			diagnoseWs6Misses(production, {
				replay,
				references: new Map([['miss', { slot: 0, mean, standardError }]]),
			}).get('miss');
		const limit = WS6_REPLAY_DISAGREEMENT_SE * Math.hypot(2, 1);
		expect(against(50 + 1.01 * limit, 1)).toEqual({ bias: expect.closeTo(1.01 * limit, 10) });
		expect(against(50 + 0.99 * limit, 1)).toEqual({ variance: expect.closeTo(10, 10) });
		// An uncertain reference cannot convict.
		expect(against(50 + 1.01 * limit, 10)).toEqual({ variance: expect.closeTo(10, 10) });
	});

	it('scores a peak by its widest slot and needs every slot in the replay', () => {
		const targets = targetsOf(
			flux('peak', {
				kind: 'peak',
				regionKind: 'voted-interior',
				leaves: [0, 1],
				areasM2: [0.5, 2],
			}),
		);
		const production = capture(targets, [[spread(10, 4), spread(30, 12)]]);
		const whole = capture(targets, [[spread(10, 2), spread(30, 6)]], REPLAY);
		expect(diagnoseWs6Misses(production, { replay: whole }).get('peak')!.variance).toBeCloseTo(6);
		const partial = capture(targets, [[spread(10, 2)]], REPLAY);
		expect(diagnoseWs6Misses(production, { replay: partial }).size).toBe(0);
	});

	it('says nothing from a capture that is short, broken or incomplete', () => {
		const targets = targetsOf(flux('miss'));
		const replay = capture(targets, [[spread(50, 2)]], REPLAY);
		const of = (values: readonly number[], over: Parameters<typeof capture>[2] = {}) =>
			diagnoseWs6Misses(capture(targets, [[values]], over), { replay }).size;
		expect(of(spread(50, 12))).toBe(1);
		expect(of([10])).toBe(0);
		expect(of([Number.NaN, ...spread(50, 12).slice(1)])).toBe(0);
		expect(of(spread(50, 12), { missingSources: ['sun'] })).toBe(0);
	});
});
