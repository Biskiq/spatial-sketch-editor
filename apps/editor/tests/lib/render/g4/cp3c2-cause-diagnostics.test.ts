import { describe, expect, it } from 'vitest';
import {
	diagnoseWs6Misses,
	WS6_REPLAY_DISAGREEMENT_SE,
	ws6ReplayAdmission,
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

/** Roots enough to speak for a slot, unless it is dark. */
const scoredBy = (values: readonly number[]) => (values.some((value) => value !== 0) ? 512 : 0);

const capture = (
	targets: Ws6TerminalTargets,
	values: readonly (readonly (readonly number[])[])[],
	over: Partial<Ws6TerminalReplicates> & { readonly count?: number } = {},
): Ws6TerminalReplicates => {
	const { count = 1024, ...rest } = over;
	return {
		targets,
		physicalKey: 'room',
		leafIds: ['cell-a', 'cell-b'],
		designEpoch: 'production',
		planKey: 'plan',
		techniques: [
			{
				sourceId: 'sun',
				technique: 'forward',
				roots: new Array<number>(REPLICATES).fill(count),
				slots: targets.objectives.flatMap(({ objectiveId }, i) =>
					values[i]!.map((own, slot) => ({ objectiveId, slot, values: own, scoredRoots: scoredBy(own) })),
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

	it('refuses a replay that shares streams or answers another question', () => {
		const targets = targetsOf(flux('miss'));
		const production = capture(targets, [[spread(50, 12)]]);
		const settled = [[spread(50, 1)]];
		const refusal = (over: Parameters<typeof capture>[2], own = targets) =>
			ws6ReplayRefusal(production, capture(own, settled, { ...REPLAY, ...over }));
		expect(refusal({})).toBeNull();
		expect(refusal({ designEpoch: 'production' })).toBe('replay-shares-streams');
		expect(refusal({ designEpoch: null })).toBe('replay-streams-unnamed');
		expect(refusal({ physicalKey: 'other room' })).toBe('replay-identity-differs');
		expect(refusal({ physicalKey: null })).toBe('replay-identity-unknown');
		expect(refusal({ techniques: [] })).toBe('replay-capture-misses-sources');
		const admission = (over: Parameters<typeof capture>[2]) =>
			ws6ReplayAdmission(production, capture(targets, settled, { ...REPLAY, ...over })).get('miss');
		expect(admission({})).toBeNull();
		for (const count of [512, 1024, 2047])
			expect(admission({ count })).toBe('replay-adds-no-relevant-roots');
		// Another name for the same draws.
		expect(
			ws6ReplayAdmission(production, capture(targets, [[spread(50, 12)]], REPLAY)).get('miss'),
		).toBe('replay-shares-streams');
		expect(refusal({}, targetsOf(flux('other')))).toBe('replay-objectives-differ');
		// One name for other cells: the solves are of different scenes.
		const moved = { ...targets, objectives: targets.objectives.map((own) => ({ ...own, leaves: [...own.leaves, 7] })) };
		expect(refusal({}, moved)).toBe('replay-objectives-differ');
		// One place in the list, and another cell there: the replay split its cells in its own way.
		expect(refusal({ leafIds: ['cell-b', 'cell-c'] })).toBe('replay-objectives-differ');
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
				references: new Map([['miss', { physicalKey: 'room', slot: 0, mean, standardError }]]),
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

	it('credits roots only where they went into the streams that spread the objective', () => {
		const targets: Ws6TerminalTargets = {
			...targetsOf(
				flux('sun-only', { scaleBySource: [100, 0], floorBySource: [0, 0] }),
				flux('both', { scaleBySource: [100, 0], floorBySource: [0, 0] }),
			),
			sourceIds: ['sun', 'sky'],
			requiredCasters: [[], []],
		};
		/** Per stream: roots, and mean and spread of the two objectives. */
		const solve = (
			designEpoch: string,
			streams: Record<string, readonly [number, readonly [number, number], readonly [number, number]]>,
		): Ws6TerminalReplicates => ({
			targets,
			physicalKey: 'room',
			leafIds: ['cell-a', 'cell-b'],
			designEpoch,
			planKey: designEpoch,
			missingSources: [],
			techniques: Object.entries(streams).map(([name, [count, ...own]]) => {
				const [sourceId, technique] = name.split(':') as ['sun', 'forward'];
				return {
					sourceId,
					technique,
					roots: new Array<number>(REPLICATES).fill(count),
					slots: own.map(([mean, se], i) => ({
						objectiveId: targets.objectives[i]!.objectiveId,
						slot: 0,
						values: spread(mean, se),
						scoredRoots: scoredBy([mean, se]),
					})),
				};
			}),
		});
		const production = solve('production', {
			'sun:forward': [1024, [50, 12], [50, 9]],
			'sun:gather': [64, [0, 0], [10, 2]],
			'sky:forward': [1024, [0, 0], [5, 8]],
		});
		// Only the sky drew more. The sun happened to spread less, which no root of the sky explains.
		const unrelated = solve('replay', {
			'sun:forward': [1024, [51, 1], [51, 1]],
			'sun:gather': [64, [0, 0], [10, 1]],
			'sky:forward': [8192, [0, 0], [5, 1]],
		});
		expect(ws6ReplayAdmission(production, unrelated).get('sun-only')).toBe(
			'replay-adds-no-relevant-roots',
		);
		expect([...diagnoseWs6Misses(production, { replay: unrelated }).keys()]).toEqual(['both']);
		// Of the two spreads of a stream that drew no more, the wider one counts.
		expect(diagnoseWs6Misses(production, { replay: unrelated }).get('both')!.variance).toBeCloseTo(
			Math.hypot(9, 2, 8) - Math.hypot(9, 2, 1),
			10,
		);
		const related = solve('replay', {
			'sun:forward': [8192, [51, 4], [51, 3]],
			'sun:gather': [64, [0, 0], [10, 1.9]],
			'sky:forward': [1024, [0, 0], [5, 7.9]],
		});
		expect([...diagnoseWs6Misses(production, { replay: related }).keys()]).toEqual([
			'sun-only',
			'both',
		]);
		// One stream that kept a slot to itself silences that objective, and no other.
		const partial = {
			...related,
			techniques: related.techniques.map((own) =>
				own.technique === 'gather' ? { ...own, slots: own.slots.slice(0, 1) } : own,
			),
		};
		expect(ws6ReplayAdmission(production, partial).get('both')).toBe('replay-slots-incomplete');
		expect([...diagnoseWs6Misses(production, { replay: partial }).keys()]).toEqual(['sun-only']);
	});

	it('names no variance by a replay that lit nothing where production did', () => {
		// The mounted gallery's `flux:base-tile:v1-cell-4ba32f69humli5hx376435:c0`: one replicate
		// held one deposit of 2^-21, the other seven and all of the replay held none.
		const targets = targetsOf(flux('rare', { fraction: 1, scaleBySource: [8.152010799733489e-10] }));
		const production = capture(targets, [[[2 ** -21, 0, 0, 0, 0, 0, 0, 0]]]);
		const dark = capture(targets, [[new Array<number>(REPLICATES).fill(0)]], REPLAY);
		expect(ws6ReplayAdmission(production, dark).get('rare')).toBe('replay-support-unobserved');
		expect(diagnoseWs6Misses(production, { replay: dark }).size).toBe(0);
		// One empty replicate is as silent; a replay that scored everywhere is heard.
		const lit = Array.from({ length: REPLICATES }, (_, r) => 2 ** -24 * (1 + r / 64));
		const almost = capture(targets, [[[...lit.slice(1), 0]]], REPLAY);
		expect(ws6ReplayAdmission(production, almost).get('rare')).toBe('replay-support-unobserved');
		const scored = capture(targets, [[lit]], REPLAY);
		expect(ws6ReplayAdmission(production, scored).get('rare')).toBeNull();
		expect(diagnoseWs6Misses(production, { replay: scored }).get('rare')).toHaveProperty('variance');
	});

	/** The same solve with another count of the roots that lit each slot of one technique. */
	const counted = (
		own: Ws6TerminalReplicates,
		scoredRoots: number | undefined,
		technique = 'forward',
	): Ws6TerminalReplicates => ({
		...own,
		techniques: own.techniques.map((stream) =>
			stream.technique !== technique
				? stream
				: {
						...stream,
						slots: stream.slots.map(({ scoredRoots: _, ...slot }) =>
							scoredRoots === undefined ? slot : { ...slot, scoredRoots },
						),
					},
		),
	});

	it('needs 32 counted roots, and takes neither a missing nor an impossible count for them', () => {
		const targets = targetsOf(flux('miss'));
		const production = capture(targets, [[spread(50, 12)]]);
		const replay = capture(targets, [[spread(50, 2)]], REPLAY);
		const verdict = (count: number | undefined) => {
			const own = counted(replay, count);
			return [
				ws6ReplayAdmission(production, own).get('miss'),
				diagnoseWs6Misses(production, { replay: own }).size,
			];
		};
		expect(verdict(31)).toEqual(['replay-support-sparse', 0]);
		expect(verdict(32)).toEqual([null, 1]);
		// Eight lit replicates prove eight roots.
		expect(verdict(undefined)).toEqual(['replay-support-uncounted', 0]);
		for (const invalid of [Number.NaN, -1, 32.5, Infinity, REPLICATES * 4096 + 1])
			expect(verdict(invalid)).toEqual(['replay-support-invalid', 0]);
		expect(verdict(REPLICATES * 4096)).toEqual([null, 1]);
	});

	/** Forward spreads too widely; gathered light adds a little, or much. */
	const both = (
		targets: Ws6TerminalTargets,
		forward: readonly number[],
		gathered: readonly number[],
		over: Parameters<typeof capture>[2] = {},
	): Ws6TerminalReplicates => {
		const own = capture(targets, [[forward]], over);
		const other = capture(targets, [[gathered]], over);
		return {
			...own,
			techniques: [...own.techniques, { ...other.techniques[0]!, technique: 'gather' }],
		};
	};
	const DARK = new Array<number>(REPLICATES).fill(0);

	it('leaves the objective open for one stream without support, however little it seemed to add', () => {
		const targets = targetsOf(flux('miss'));
		const production = both(targets, spread(50, 12), spread(0.5, 0.5));
		const verdict = (own: Ws6TerminalReplicates, from = production) => [
			ws6ReplayAdmission(from, own).get('miss'),
			diagnoseWs6Misses(from, { replay: own }).size,
		];
		const settled = both(targets, spread(50, 2), spread(0.5, 0.2), REPLAY);
		expect(verdict(settled)).toEqual([null, 1]);
		// It vanished: its seen spread bounds nothing of what it can bring.
		expect(verdict(both(targets, spread(50, 2), DARK, REPLAY))).toEqual([
			'replay-support-unobserved',
			0,
		]);
		expect(verdict(counted(settled, 31, 'gather'))).toEqual(['replay-support-sparse', 0]);
		expect(verdict(counted(settled, undefined, 'gather'))).toEqual(['replay-support-uncounted', 0]);
		// A replay that sees what production had missed altogether needs support for it as well.
		const blind = both(targets, spread(50, 12), DARK);
		const rare = [0.5, 0, 0, 0, 0, 0, 0, 0];
		expect(verdict(both(targets, spread(50, 2), rare, REPLAY), blind)).toEqual([
			'replay-support-unobserved',
			0,
		]);
		// Without spread in production it still brought light.
		const steady = both(targets, spread(50, 12), new Array<number>(REPLICATES).fill(5));
		expect(verdict(both(targets, spread(50, 2), DARK, REPLAY), steady)).toEqual([
			'replay-support-unobserved',
			0,
		]);
		// A stream that is dark in both solves brings nothing and asks for nothing.
		expect(verdict(both(targets, spread(50, 2), DARK, REPLAY), blind)).toEqual([null, 1]);
	});

	it('does not take deposits that cancel for darkness, within a stream or between two', () => {
		const targets = targetsOf(flux('miss'));
		const blind = both(targets, spread(50, 12), DARK);
		const cancelled = both(targets, spread(50, 2), DARK, REPLAY);
		// Counted roots lit it, and their sum is zero.
		expect(ws6ReplayAdmission(blind, counted(cancelled, 4096, 'gather')).get('miss')).toBe(
			'replay-support-unobserved',
		);
		expect(ws6ReplayAdmission(counted(blind, 40, 'gather'), cancelled).get('miss')).toBe(
			'replay-support-unobserved',
		);
		// The sums of both streams agree though each of them has too few roots for what it says.
		const production = both(targets, spread(80, 12), spread(-30, 3));
		const replay = both(targets, spread(80, 2), spread(-30, 1), REPLAY);
		expect(diagnoseWs6Misses(production, { replay }).size).toBe(1);
		expect(diagnoseWs6Misses(production, { replay: counted(replay, 31, 'gather') }).size).toBe(0);
	});

	it('needs support on every slot of a peak', () => {
		const targets = targetsOf(
			flux('peak', { kind: 'peak', regionKind: 'voted-interior', leaves: [0, 1], areasM2: [1, 1] }),
		);
		const production = capture(targets, [[spread(30, 12), [1, 0, 0, 0, 0, 0, 0, 0]]]);
		const replay = capture(targets, [[spread(30, 2), DARK]], REPLAY);
		expect(ws6ReplayAdmission(production, replay).get('peak')).toBe('replay-support-unobserved');
		expect(diagnoseWs6Misses(production, { replay }).size).toBe(0);
	});

	it('convicts no solve of bias that saw too little of its own light', () => {
		const targets = targetsOf(flux('miss', { scaleBySource: [1] }));
		const production = capture(targets, [[spread(50, 1)]]);
		const references = new Map([
			['miss', { physicalKey: 'room', slot: 0, mean: 90, standardError: 1 }],
		]);
		expect(diagnoseWs6Misses(production, { references }).get('miss')).toHaveProperty('bias');
		for (const count of [31, undefined])
			expect(diagnoseWs6Misses(counted(production, count), { references }).size).toBe(0);
	});
});
