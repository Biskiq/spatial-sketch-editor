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
import {
	analyzeWs6Attribution,
	ws6CaptureDefect,
	type Ws6TerminalReplicates,
} from '$lib/render/g4/ws6-attribution';
import { createWs6ReplayPool } from '$lib/render/g4/ws6-replay-pooling';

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

/** In each replicate, roots enough to speak for a slot, unless it is dark there. */
const scoredBy = (values: readonly number[]) => values.map((value) => (value !== 0 ? 64 : 0));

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
					values[i]!.map((own, slot) => ({ objectiveId, slot, values: own, scoredRootsPerReplicate: scoredBy(own) })),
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
						scoredRootsPerReplicate: scoredBy(spread(mean, se)),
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

	/** The same solve with other counts, one or one per replicate, of the roots that lit one technique. */
	const counted = (
		own: Ws6TerminalReplicates,
		scored: number | readonly number[] | undefined,
		technique = 'forward',
	): Ws6TerminalReplicates => ({
		...own,
		techniques: own.techniques.map((stream) =>
			stream.technique !== technique
				? stream
				: {
						...stream,
						slots: stream.slots.map(({ scoredRootsPerReplicate: _, ...slot }) =>
							scored === undefined
								? slot
								: {
										...slot,
										scoredRootsPerReplicate:
											typeof scored === 'number' ? slot.values.map(() => scored) : scored,
									},
						),
					},
		),
	});

	it('needs 32 counted roots in every replicate, and takes no missing or impossible count', () => {
		const targets = targetsOf(flux('miss'));
		const production = capture(targets, [[spread(50, 12)]]);
		const replay = capture(targets, [[spread(50, 2)]], REPLAY);
		const verdict = (count: number | readonly number[] | undefined) => {
			const own = counted(replay, count);
			return [
				ws6ReplayAdmission(production, own).get('miss'),
				diagnoseWs6Misses(production, { replay: own }).size,
			];
		};
		expect(verdict(31)).toEqual(['replay-support-sparse', 0]);
		expect(verdict(32)).toEqual([null, 1]);
		// Together they are 32, or 256; not one replicate, or only one, has what it needs.
		expect(verdict(4)).toEqual(['replay-support-sparse', 0]);
		expect(verdict([1, 1, 1, 1, 1, 1, 1, 249])).toEqual(['replay-support-sparse', 0]);
		expect(verdict([31, 33, 33, 33, 33, 33, 33, 33])).toEqual(['replay-support-sparse', 0]);
		for (const short of [[], [256], new Array<number>(REPLICATES - 1).fill(64)])
			expect(verdict(short)).toEqual(['replay-support-invalid', 0]);
		// Eight lit replicates prove eight roots.
		expect(verdict(undefined)).toEqual(['replay-support-uncounted', 0]);
		for (const invalid of [Number.NaN, -1, 32.5, Infinity, 4097])
			expect(verdict(invalid)).toEqual(['replay-support-invalid', 0]);
		expect(verdict(4096)).toEqual([null, 1]);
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

describe('CP3C.2 evidence of all eight replicates', () => {
	const targets = targetsOf(flux('miss'));
	const production = capture(targets, [[spread(50, 12)]]);
	type Parts = {
		readonly values: readonly number[];
		readonly roots: readonly number[] | null;
		readonly counts: readonly number[] | undefined;
	};
	/** One stream of one goal, with something wrong in it. */
	const broken = (own: Ws6TerminalReplicates, over: Partial<Parts>): Ws6TerminalReplicates => ({
		...own,
		techniques: own.techniques.map((stream) => ({
			...stream,
			...('roots' in over ? { roots: over.roots! } : {}),
			slots: stream.slots.map((slot) => ({
				...slot,
				...(over.values ? { values: over.values } : {}),
				...('counts' in over ? { scoredRootsPerReplicate: over.counts } : {}),
			})),
		})),
	});
	/** The same list with no entry at one place: its length is right, and `every` never sees it. */
	const holed = (values: readonly number[]): readonly number[] => {
		const out = [...values];
		delete out[3];
		return out;
	};
	const flat = (count: number, length = REPLICATES) => new Array<number>(length).fill(count);
	const settled = spread(50, 2);
	const replay = capture(targets, [[settled]], REPLAY);
	/** Every way in which a capture of eight replicates can fall short, and what is said of it. */
	const DEFECTS: readonly (readonly [string, Partial<Parts>, string])[] = [
		['seven replicates', { values: settled.slice(0, 7), roots: flat(4096, 7), counts: flat(64, 7) }, 'roots-invalid'],
		['two replicates', { values: settled.slice(0, 2), roots: flat(4096, 2), counts: flat(64, 2) }, 'roots-invalid'],
		['nine replicates', { values: [...settled, 50], roots: flat(4096, 9), counts: flat(64, 9) }, 'roots-invalid'],
		['seven values', { values: settled.slice(0, 7) }, 'replicates-incomplete'],
		['seven values without roots', { values: settled.slice(0, 7), roots: null, counts: undefined }, 'replicates-incomplete'],
		['a missing value', { values: holed(settled) }, 'replicates-incomplete'],
		['a missing root count', { roots: holed(flat(4096)) }, 'roots-invalid'],
		['a replicate without roots', { roots: [0, ...flat(4096, 7)] }, 'roots-invalid'],
		['a missing scored count', { counts: holed(flat(64)) }, 'counts-invalid'],
		['nothing but missing scored counts', { counts: new Array<number>(REPLICATES) }, 'counts-invalid'],
		['seven scored counts', { counts: flat(64, 7) }, 'counts-invalid'],
	];

	it.each(DEFECTS)('takes no evidence from %s, of either solve', (_, over, defect) => {
		expect(diagnoseWs6Misses(production, { replay }).get('miss')).toHaveProperty('variance');
		const short = broken(replay, over);
		expect(ws6CaptureDefect(short)).toBe(defect);
		expect(() => analyzeWs6Attribution(short)).toThrow(`ws6-attribution-invalid-capture:${defect}`);
		expect(ws6ReplayAdmission(production, short).get('miss')).toMatch(
			defect === 'counts-invalid' ? 'replay-support-invalid' : 'replay-slots-incomplete',
		);
		expect(diagnoseWs6Misses(production, { replay: short }).size).toBe(0);
		const wide = spread(50, 12);
		const values = over.values && (over.values.length === REPLICATES ? holed(wide) : wide.slice(0, over.values.length));
		const first = broken(production, { ...over, ...(values ? { values } : {}) });
		expect(ws6ReplayAdmission(first, replay).get('miss')).toMatch(
			defect === 'counts-invalid' ? 'production-support-invalid' : 'replay-slots-incomplete',
		);
		const references = new Map([['miss', { physicalKey: 'room', slot: 0, mean: 500, standardError: 1 }]]);
		expect(diagnoseWs6Misses(first, { replay, references }).size).toBe(0);
		// Nor is it hidden behind a sound run of the same pool.
		const pool = createWs6ReplayPool();
		expect(pool.add('a', replay)).toBeNull();
		expect(pool.add('b', { ...short, designEpoch: 'other' })).toBe(`run-${defect}`);
		expect(pool.read()!.techniques).toEqual(replay.techniques);
		expect(createWs6ReplayPool().add('b', short)).toBe(`run-${defect}`);
	});

	it('takes no evidence from seven or two replicates that both solves agree on', () => {
		for (const n of [7, 2]) {
			const cut = (own: Ws6TerminalReplicates, count: number) =>
				broken(own, { values: own.techniques[0]!.slots[0]!.values.slice(0, n), roots: flat(count, n), counts: flat(64, n) });
			const [first, second] = [cut(production, 1024), cut(replay, 4096)];
			expect(ws6ReplayAdmission(first, second).get('miss')).toBe('replay-slots-incomplete');
			expect(diagnoseWs6Misses(first, { replay: second }).size).toBe(0);
		}
	});

	it('analyses no capture that lacks a slot, or gives one twice', () => {
		const two = targetsOf(flux('miss'), flux('other'));
		const own = capture(two, [[settled], [settled]]);
		expect(ws6CaptureDefect(own)).toBeNull();
		const slotsAs = (change: (slots: Ws6TerminalReplicates['techniques'][number]['slots']) => typeof slots) => ({
			...own,
			techniques: own.techniques.map((stream) => ({ ...stream, slots: change(stream.slots) })),
		});
		expect(ws6CaptureDefect(slotsAs((slots) => slots.slice(0, 1)))).toBe('slots-incomplete');
		expect(ws6CaptureDefect(slotsAs((slots) => [slots[0]!, slots[0]!]))).toBe('slots-invalid');
		expect(ws6CaptureDefect({ ...own, techniques: [] })).toBe('misses-sources');
	});

	const runOf = (name: string, values: readonly number[], count = 2048) =>
		capture(targets, [[values]], { designEpoch: name, count });

	it('pools runs of equal roots into the mean, the roots and the counts of all of them', () => {
		const pool = createWs6ReplayPool();
		expect(pool.read()).toBeNull();
		const [a, b] = [spread(52, 3), spread(48, 1)];
		expect(pool.add('a', runOf('run-a', a))).toBeNull();
		expect(pool.add('b', runOf('run-b', b))).toBeNull();
		expect(pool.runs).toBe(2);
		const pooled = pool.read()!;
		expect(pooled.designEpoch).toBe('run-a+run-b');
		const [stream] = pooled.techniques;
		expect(stream!.roots).toEqual(flat(4096));
		expect(stream!.slots[0]!.values).toEqual(a.map((value, r) => (value + b[r]!) / 2));
		expect(stream!.slots[0]!.scoredRootsPerReplicate).toEqual(flat(128));
		expect(ws6ReplayRefusal(production, pooled)).toBeNull();
		expect(diagnoseWs6Misses(production, { replay: pooled }).get('miss')).toHaveProperty('variance');
		// Reading is not adding, and one run that nobody counted leaves the pool uncounted.
		expect(pool.read()).toEqual(pooled);
		expect(pool.add('c', broken(runOf('run-c', b), { counts: undefined }))).toBeNull();
		const uncounted = pool.read()!;
		expect(uncounted.techniques[0]!.slots[0]).not.toHaveProperty('scoredRootsPerReplicate');
		expect(ws6ReplayAdmission(production, uncounted).get('miss')).toBe('replay-support-uncounted');
	});

	it('refuses runs whose roots are not equal: their average is not the mean of all roots', () => {
		const pool = createWs6ReplayPool();
		expect(pool.add('a', runOf('run-a', settled))).toBeNull();
		const before = pool.read();
		for (const count of [1024, 4096])
			expect(pool.add('b', runOf('run-b', settled, count))).toBe('run-budget-differs');
		expect(pool.add('b', broken(runOf('run-b', settled), { roots: [1024, 3072, ...flat(2048, 6)] }))).toBe('run-budget-uneven');
		expect(pool.add('b', broken(runOf('run-b', settled), { roots: null }))).toBe('run-budget-unknown');
		expect(pool.runs).toBe(1);
		expect(pool.read()).toEqual(before);
		// The third run is held against one of the others, not against their sum.
		expect(pool.add('b', runOf('run-b', settled))).toBeNull();
		expect(pool.add('c', runOf('run-c', settled, 4096))).toBe('run-budget-differs');
		expect(pool.add('c', runOf('run-c', settled))).toBeNull();
	});

	it('names no variance from 1,024 and 8,192 roots, whose plain average alone meets the target', () => {
		const [few, many] = [spread(50, 2), spread(50, 16)];
		const seOf = (values: readonly number[]) => {
			const mean = values.reduce((sum, value) => sum + value, 0) / REPLICATES;
			return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (REPLICATES * (REPLICATES - 1)));
		};
		const average = few.map((value, r) => (value + many[r]!) / 2);
		const byRoots = few.map((value, r) => (1024 * value + 8192 * many[r]!) / 9216);
		// The target is 10.
		expect(seOf(average)).toBeCloseTo(9, 10);
		expect(seOf(byRoots)).toBeCloseTo(130 / 9, 10);
		const verdict = (values: readonly number[]) =>
			diagnoseWs6Misses(production, { replay: capture(targets, [[values]], { designEpoch: 'pool', count: 9216 }) }).get('miss');
		expect(verdict(average)).toHaveProperty('variance');
		expect(verdict(byRoots)).toBeUndefined();
		const runs = [runOf('few', few, 1024), runOf('many', many, 8192)];
		for (const [first, second] of [runs, [...runs].reverse()]) {
			const pool = createWs6ReplayPool();
			expect(pool.add('first', first!)).toBeNull();
			expect(pool.add('second', second!)).toBe('run-budget-differs');
			expect(diagnoseWs6Misses(production, { replay: pool.read()! }).size).toBe(0);
		}
	});

	it('looks at the counts of every run, which a sum would hide', () => {
		const pool = createWs6ReplayPool();
		expect(pool.add('a', broken(runOf('run-a', settled), { counts: flat(100) }))).toBeNull();
		// Together 95, 100.5 + 99.5 and 2,148 of 4,096: each would pass.
		for (const bad of [-5, 0.5, 2049, Number.NaN])
			expect(pool.add('b', broken(runOf('run-b', settled), { counts: [bad, ...flat(100, 7)] }))).toBe('run-counts-invalid');
		expect(pool.runs).toBe(1);
	});

	it('pools only other streams of one question', () => {
		const pool = createWs6ReplayPool();
		const sound = runOf('run-b', settled);
		expect(pool.add('a', runOf('run-a', settled))).toBeNull();
		expect(pool.add('a', sound)).toBe('run-salt-not-its-own');
		expect(pool.add(null, sound)).toBe('run-salt-not-its-own');
		expect(pool.add('b', runOf('run-a', settled))).toBe('run-streams-not-its-own');
		expect(pool.add('b', { ...sound, physicalKey: 'other room' })).toBe('run-identity-differs');
		expect(pool.add('b', { ...sound, leafIds: ['cell-b', 'cell-a'] })).toBe('run-objectives-differ');
		expect(pool.add('b', { ...sound, techniques: sound.techniques.map((own) => ({ ...own, technique: 'gather' as const })) })).toBe('run-techniques-differ');
		expect(pool.add('b', sound)).toBeNull();
	});

	/** A run with gathered light beside its photons, which says how large that light is. */
	const gatheredRun = (name: string, values: readonly number[], stated: readonly (readonly number[])[] | null): Ws6TerminalReplicates => {
		const own = runOf(name, settled);
		return {
			...own,
			techniques: [...own.techniques, { sourceId: 'sun', technique: 'gather', roots: flat(2048), slots: [{ objectiveId: 'miss', slot: 0, values }] }],
			...(stated ? { gatheredBySource: stated } : {}),
		};
	};

	it('finds the scale of gathered light from all runs, and takes no run at odds with its own streams', () => {
		const pool = createWs6ReplayPool();
		expect(pool.add('a', gatheredRun('run-a', flat(10), [[10]]))).toBeNull();
		for (const stated of [null, [[999]], [[Number.NaN]], [[]], [], [[10], [10]]])
			expect(pool.add('b', gatheredRun('run-b', flat(30), stated))).toBe('run-gathered-invalid');
		// Nor can a run speak of gathered light that it has no stream for.
		expect(createWs6ReplayPool().add('b', { ...runOf('run-b', settled), gatheredBySource: [[10]] })).toBe('run-gathered-invalid');
		expect(pool.runs).toBe(1);
		expect(pool.read()!.gatheredBySource).toEqual([[10]]);
		expect(pool.add('b', gatheredRun('run-b', flat(30), [[30]]))).toBeNull();
		expect(pool.read()!.gatheredBySource).toEqual([[20]]);
		// Light of either sign: the size of the mean is 5, where the mean of the sizes would be 15.
		const signed = createWs6ReplayPool();
		expect(signed.add('a', gatheredRun('run-a', flat(-10), [[10]]))).toBeNull();
		expect(signed.add('b', gatheredRun('run-b', flat(20), [[20]]))).toBeNull();
		expect(signed.read()!.gatheredBySource).toEqual([[5]]);
	});

	it('names no cause from streams of a source that the targets do not have', () => {
		const phantom = (own: Ws6TerminalReplicates): Ws6TerminalReplicates => ({
			...own,
			techniques: [...own.techniques, { ...own.techniques[0]!, sourceId: 'phantom' }],
		});
		expect(diagnoseWs6Misses(production, { replay }).get('miss')).toHaveProperty('variance');
		for (const [first, second] of [
			[phantom(production), phantom(replay)],
			[phantom(production), replay],
			[production, phantom(replay)],
		] as const) {
			expect(ws6ReplayAdmission(first, second).get('miss')).not.toBeNull();
			expect(diagnoseWs6Misses(first, { replay: second }).size).toBe(0);
		}
		const references = new Map([['miss', { physicalKey: 'room', slot: 0, mean: 500, standardError: 1 }]]);
		expect(diagnoseWs6Misses(phantom(production), { references }).size).toBe(0);
	});
});
