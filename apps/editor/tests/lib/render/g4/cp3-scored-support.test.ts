/** CP3 · a goal that a replicate missed is unproven, however the roots were counted. */
import { describe, expect, it } from 'vitest';
import {
	addScoredRoots,
	litCounts,
	noScoredRoots,
	scoredTable,
	scoredTableSteps,
	unnamedNotes,
	ScoredTally,
} from '$lib/render/gpu-photons/scored-counts';
import { NOTE_LEAF_BITS } from '$lib/render/gpu-photons/wgsl/scored-counts';
import { NOTE_MANY_LEAVES, NOTE_NO_LEAF } from '$lib/render/gpu-photons/wgsl/resident-photons';
import {
	ws6GoalNames,
	ws6GoalNamesSteps,
	ws6UnprovenObjectives,
	ws6UnprovenObjectivesSteps,
} from '$lib/render/g4/ws6-scored-support';
import { holdDeferredScoring, scoredOfBlock } from '$lib/render/g4/ws6-deferred-scoring';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { drainSteps } from '$lib/render/optics/cooperative';
import { Ws6ScoredRoots } from '$lib/render/g4/ws6-scored-roots';
import { terminalSlots, terminalSlotsSteps } from '$lib/render/g4/resident-solve';
import {
	evaluateWs6TerminalChecks,
	type Ws6TerminalEvidence,
	type Ws6TerminalObjective,
	sealWs6TerminalTargetsSteps,
	ws6SealedTargetSources,
	type Ws6TerminalTargets,
} from '$lib/render/g4/ws6-terminal-checks';
import { reconcileWs6TerminalChecks } from '$lib/render/g4/ws6-terminal-reconciliation';

const R = 8;
const CELLS = ['a', 'b', 'c', 'd', 'e', 'f'];

const objective = (
	objectiveId: string,
	kind: 'flux' | 'peak',
	channel: 0 | 1 | 2,
	leaves: number[],
	variance = [1],
): Ws6TerminalObjective => ({
	objectiveId,
	kind,
	regionKind: 'base-tile',
	channel,
	leaves,
	areasM2: null,
	fraction: 0.1,
	scaleBySource: [100],
	floorFraction: 0,
	floorBySource: [0],
	varianceBySource: variance,
});
const targetsOf = (...objectives: Ws6TerminalObjective[]): Ws6TerminalTargets => ({
	contract: 'g4-ws6-terminal-targets/v1',
	sourceIds: ['sun'],
	leafCount: CELLS.length,
	objectives,
	requiredCasters: [[]],
});

const targets = targetsOf(
	objective('tile:0', 'flux', 0, [0, 1, 2]),
	objective('tile:1', 'flux', 1, [3, 4, 5]),
	objective('peak:0', 'peak', 0, [1, 4]),
	objective('peak:2', 'peak', 2, [0]),
);
const tableOf = (cells = CELLS) =>
	scoredTable(terminalSlots(cells.length, targets), cells, ws6GoalNames(targets, cells));

let seed = 3;
const pick = (n: number) =>
	Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);

/** Roots of one replicate: up to five cells each, with the channels that each brought. */
const rootsOf = (count: number) =>
	Array.from({ length: count }, () => {
		const lit = new Map<number, number>();
		for (let i = pick(6); i > 0; i--) {
			const cell = pick(CELLS.length);
			lit.set(cell, (lit.get(cell) ?? 0) | (1 + pick(7)));
		}
		return [...lit];
	});

describe('WS6 scored roots', () => {
	it('counts from notes and finished roots what is counted from the deposits', () => {
		const table = tableOf();
		const cpu = new Ws6ScoredRoots(targets, CELLS);
		const notes = new Uint32Array(R * 200 * 8);
		const loose: number[] = [];
		const many = new Uint32Array(R * table.goals);
		const drawn = [];
		for (let r = 0; r < R; r++) {
			const roots = rootsOf(200);
			drawn.push(roots.length);
			const leaves = {
				names: CELLS,
				place: new Uint32Array(roots.flatMap((root) => root.map(([cell]) => cell))),
				sums: new Float64Array(
					roots.flatMap((root) => root.flatMap(([, mask]) => [0, 1, 2].map((c) => (mask >> c) & 1))),
				),
				ends: new Uint32Array(roots.length),
			};
			let end = 0;
			roots.forEach((root, i) => (leaves.ends[i] = end += root.length));
			cpu.add('sun', r, { leaves: leaves as never, count: roots.length });
			const kernel = new ScoredTally(table, many);
			for (const [i, root] of roots.entries()) {
				const words = root.map(([cell, mask]) => (cell | (mask << NOTE_LEAF_BITS)) >>> 0);
				const at = 8 * (r * 200 + i) + 4;
				// Every third root is left to the CPU; a root of five cells cannot be named.
				if (i % 3 === 0) {
					notes.fill(NOTE_NO_LEAF, at, at + 4);
					loose.push(r, words.length, ...words);
				} else if (words.length > 4) {
					notes.fill(NOTE_NO_LEAF, at, at + 4);
					notes[at] = NOTE_MANY_LEAVES;
					kernel.root();
					for (const [cell, mask] of root) kernel.lit(r, cell, mask);
				} else {
					notes.fill(NOTE_NO_LEAF, at, at + 4);
					notes.set(words, at);
				}
			}
		}
		const counted = noScoredRoots(table, R);
		const own = {
			key: table.key,
			...litCounts(table, many, R),
			notes,
			stride: 200,
			loose: Uint32Array.from(loose),
			cellIds: CELLS,
		};
		expect(addScoredRoots(counted, own, table, R)).toBe(true);
		const expected = cpu.read('sun', drawn)!;
		expect(table.names.map((_, goal) => Array.from(counted.subarray(goal * R, (goal + 1) * R)))).toEqual(
			expected,
		);
		// Counts of other goals say nothing of these.
		expect(addScoredRoots(noScoredRoots(table, R), { ...own, key: 'other' }, table, R)).toBe(false);
		expect(addScoredRoots(noScoredRoots(table, R), { ...own, key: null, notes: null }, table, R)).toBe(false);
	});

	it('counts the same where the goals came too late for the kernel', () => {
		const table = tableOf();
		const roots = Array.from({ length: R }, () => rootsOf(200));
		const words = (root: [number, number][]) =>
			root.map(([cell, mask]) => (cell | (mask << NOTE_LEAF_BITS)) >>> 0);
		const notes = new Uint32Array(R * 200 * 8);
		const kernel = new ScoredTally(table, new Uint32Array(R * table.goals));
		for (const [r, own] of roots.entries())
			for (const [i, root] of own.entries()) {
				const at = 8 * (r * 200 + i) + 4;
				notes.fill(NOTE_NO_LEAF, at, at + 4);
				if (root.length > 4) notes[at] = NOTE_MANY_LEAVES;
				else notes.set(words(root), at);
				kernel.root();
				for (const [cell, mask] of root) kernel.lit(r, cell, mask);
			}
		const count = (own: object) => {
			const into = noScoredRoots(table, R);
			const none = { key: null, lit: [], counts: new Uint32Array(), notes: null, loose: new Uint32Array() };
			expect(addScoredRoots(into, { ...none, stride: 200, cellIds: CELLS, ...own }, table, R)).toBe(true);
			return into;
		};
		const unnamed = [...unnamedNotes(notes, 200, R)];
		expect(unnamed.length).toBe(roots.flat().filter((root) => root.length > 4).length);
		const loose = unnamed.flatMap(({ replicate, at }) => {
			const root = roots[replicate]![at]!;
			return [replicate, root.length, ...words(root)];
		});
		const early = count({ key: table.key, ...litCounts(table, kernel.counts, R) });
		expect(count({ notes, loose: Uint32Array.from(loose) })).toEqual(early);
		expect(count({ notes })).not.toEqual(early);
	});

	it('finds cells by their names where a trace numbered them otherwise', () => {
		const traced = [...CELLS].reverse();
		const table = tableOf();
		const notes = new Uint32Array(8).fill(0);
		notes.fill(NOTE_NO_LEAF, 4, 8);
		notes[4] = (traced.indexOf('a') | (1 << NOTE_LEAF_BITS)) >>> 0;
		const counted = noScoredRoots(table, 1);
		addScoredRoots(
			counted,
			{ key: null, lit: [], counts: new Uint32Array(), notes, stride: 1, loose: new Uint32Array(), cellIds: traced },
			table,
			1,
		);
		expect(table.names.filter((_, goal) => counted[goal])).toEqual(['tile:0']);
	});

	it('asks a root of every replicate, of every lit cell of a peak', () => {
		const counts = (by: (slot: number, r: number) => number) =>
			[...ws6UnprovenObjectives(targets, 0, by, R)].sort();
		expect(counts(() => 1)).toEqual([]);
		// One replicate that missed it, however many roots the others hold.
		expect(counts((slot, r) => (slot === 0 && r === 7 ? 0 : 249))).toEqual(['tile:0']);
		// Slot 3 is the second cell of the peak.
		expect(counts((slot, r) => (slot === 3 && r === 0 ? 0 : 40))).toEqual(['peak:0']);
		// A cell that no root lit is not sparse beside cells that were seen.
		expect(counts((slot) => (slot === 3 ? 0 : 40))).toEqual([]);
	});

	it('calls a goal unproven where the pilots saw light and no root did, or nobody counted', () => {
		const all = targets.objectives.map(({ objectiveId }) => objectiveId).sort();
		expect([...ws6UnprovenObjectives(targets, 0, () => 0, R)].sort()).toEqual(all);
		expect([...ws6UnprovenObjectives(targets, 0, null, R)].sort()).toEqual(all);
		expect(ws6UnprovenObjectives(targets, 0, () => 0, R, true).size).toBe(0);
		const dark = targetsOf(objective('dark', 'flux', 0, [0], [0]));
		expect(ws6UnprovenObjectives(dark, 0, () => 0, R).size).toBe(0);
	});

	it('reports an unproven goal as unsupported, never as met, and leaves misses as they are', () => {
		const own = targetsOf(
			objective('met', 'flux', 0, [0]),
			objective('sparse', 'flux', 0, [1]),
			objective('missed', 'flux', 0, [2]),
		);
		const evidence: Ws6TerminalEvidence = {
			varianceBySource: [[1, 1, 400]],
			casters: [],
			unprovenBySource: new Map([['sun', new Set(['sparse', 'missed'])]]),
		};
		expect(evaluateWs6TerminalChecks(own, evidence).groups[0]).toMatchObject({
			objectives: 3,
			missed: 1,
			unsupported: 1,
			unproven: 1,
		});
		const status = reconcileWs6TerminalChecks({ targets: own, evidence }).objectives;
		expect(status.map((entry) => [entry.status, entry.cause])).toEqual([
			['met', 'met'],
			['unsupported', 'unproven'],
			['missed', 'unproven'],
		]);
		// A source that is off vouches for nothing and doubts nothing.
		expect(evaluateWs6TerminalChecks(own, evidence, { sun: 0 }).groups[0]!.unproven).toBeUndefined();
	});
});

describe('a World with many goals', () => {
	const COUNT = 12000;
	const cells = Array.from({ length: COUNT }, (_, i) => `cell-${i}`);
	const many: Ws6TerminalTargets = {
		...targetsOf(
			...cells.map((_, i) =>
				i % 3
					? { ...objective(`peak:${i}`, 'peak', 1, [i, (i + 7) % COUNT]), areasM2: [1, 1] }
					: objective(`tile:${i}`, 'flux', 0, [i]),
			),
		),
		leafCount: COUNT,
	};
	/** What `steps` ends with, and how often it paused. */
	const paused = <T>(steps: Generator<void | undefined, T, void | undefined>) => {
		let pauses = 0;
		let step = steps.next();
		for (; !step.done; step = steps.next()) pauses++;
		return { value: step.value, pauses };
	};

	it('pauses while its goals are named, placed and judged', () => {
		const slots = paused(terminalSlotsSteps(COUNT, many));
		const names = paused(ws6GoalNamesSteps(many, cells));
		const table = paused(scoredTableSteps(slots.value, cells, names.value));
		const roots = (slot: number, r: number) => (slot % 5 === 0 && r === 3 ? 0 : 1);
		const judged = paused(ws6UnprovenObjectivesSteps(many, 0, roots, R));
		for (const { pauses } of [slots, names, judged]) expect(pauses).toBeGreaterThan(3);
		expect(table.pauses).toBeGreaterThan(10);

		// Said again without the code under test: which objectives have a slot that is a multiple of five.
		let slot = 0;
		const expected = many.objectives.flatMap(({ kind, leaves, objectiveId }) => {
			const own = Array.from({ length: kind === 'peak' ? leaves.length : 1 }, () => slot++);
			return own.some((at) => at % 5 === 0) ? [objectiveId] : [];
		});
		expect([...judged.value]).toEqual(expected);
		expect(names.value).toHaveLength(slot);
		expect(table.value.goals).toBe(slot);
	});

	it('finds the sources of a sealed set, however long their names are', () => {
		for (const length of [4, 16384, 70000]) {
			const sourceIds = [`${'é'.repeat(length)},"objectiveIds":`];
			const sealed = paused(sealWs6TerminalTargetsSteps({ ...many, sourceIds })).value!;
			expect(ws6SealedTargetSources(sealed)).toEqual(sourceIds);
		}
	});
});

describe('roots of a base, counted once the goals are named', () => {
	const words = (root: [number, number][]) =>
		root.map(([cell, mask]) => (cell | (mask << NOTE_LEAF_BITS)) >>> 0);
	/** What a trace leaves that knows no goals: notes, and the roots that no note can name. */
	const traced = (
		roots: [number, number][][][],
		stride: number,
		{ sourceId = 'sun', firstOrdinal = 0 } = {},
	) => {
		const notes = new Uint32Array(R * stride * 8);
		const loose: number[] = [];
		const places: number[] = [];
		for (const [r, own] of roots.entries())
			for (const [i, root] of own.entries()) {
				const at = 8 * (r * stride + i) + 4;
				notes.fill(NOTE_NO_LEAF, at, at + 4);
				if (root.length <= 4) notes.set(words(root), at);
				else {
					notes[at] = NOTE_MANY_LEAVES;
					loose.push(r, root.length, ...words(root));
					places.push(i);
				}
			}
		return {
			of: {
				sourceId,
				firstOrdinal,
				count: stride,
				replicates: Array.from({ length: R }, (_, r) => r),
				loose: Uint32Array.from(places),
				// Two slices to a replicate, all of whose roots were asked for.
				asked: { slice: stride / 2, roots: new Uint32Array(2 * R).fill(stride / 2) },
			},
			key: null,
			lit: [],
			counts: new Uint32Array(),
			notes,
			stride,
			loose: Uint32Array.from(loose),
			cellIds: CELLS,
		};
	};
	const blockOf = (
		roots: [number, number][][],
		replicate = 0,
		{ sourceId = 'sun', firstOrdinal = 0 } = {},
	) => {
		let end = 0;
		return {
			sourceId,
			replicateId: `r${replicate}`,
			firstOrdinal,
			leaves: {
				names: CELLS,
				place: new Uint32Array(roots.flatMap((root) => root.map(([cell]) => cell))),
				sums: new Float64Array(
					roots.flatMap((root) => root.flatMap(([, mask]) => [0, 1, 2].map((c) => (mask >> c) & 1))),
				),
				ends: Uint32Array.from(roots, (root) => (end += root.length)),
			},
			count: roots.length,
		};
	};
	const draw = (stride = 64) => Array.from({ length: R }, () => rootsOf(stride));
	const MiB = 2 ** 20;
	const room = (cpu = 64 * MiB) => createOpticalCapacity({ gpu: MiB, cpu });
	const cellOf = new Map(CELLS.map((id, i) => [id, i]));
	const expected = (...looks: [number, number][][][][]) => {
		const cpu = new Ws6ScoredRoots(targets, CELLS);
		for (const roots of looks)
			for (const [r, own] of roots.entries()) cpu.add('sun', r, blockOf(own));
		return cpu.read('sun', new Array(R).fill(looks.length * looks[0]![0]!.length))!.flat();
	};

	it('gives what would have been counted at once, whoever traced them', () => {
		const table = tableOf();
		const [first, second] = [draw(), draw()];
		expect(first.flat().some((root) => root.length > 4)).toBe(true);
		const capacity = room();
		const later = holdDeferredScoring({ replicates: R, capacity });
		expect(later.keep('sun', { firstOrdinal: 0, count: 64 }, traced(first, 64))).toBe(true);
		// The GPU gave up here: the CPU goes on, one replicate after another.
		for (const [r, own] of second.entries())
			expect(
				later.keep(
					'sun',
					{ firstOrdinal: 64, count: 64, only: r },
					scoredOfBlock(r, blockOf(own, r, { firstOrdinal: 64 }), CELLS, cellOf, 3),
				),
			).toBe(true);
		expect(later.countable('sun', 128)).toBe(true);
		expect(capacity.stats().used.cpu).toBe(later.bytes());
		expect(later.bytes()).toBeGreaterThan(R * 64 * 32);
		const counted = drainSteps(later.countSteps('sun', table, 128))!;
		expect([...counted]).toEqual(expected(first, second));
		// What is counted needs no words any more.
		expect(capacity.stats().used.cpu).toBe(0);
		expect(later.countable('sun', 128)).toBe(false);

		// Goals of a finer World name the same cells otherwise.
		const turned = [...CELLS].reverse();
		const again = holdDeferredScoring({ replicates: R, capacity: null });
		again.keep('sun', { firstOrdinal: 0, count: 64 }, traced(first, 64));
		const other = scoredTable(
			terminalSlots(CELLS.length, {
				...targets,
				objectives: targets.objectives.map((o) => ({
					...o,
					leaves: o.leaves.map((leaf) => turned.indexOf(CELLS[leaf]!)),
				})),
			}),
			turned,
			table.names,
		);
		expect([...drainSteps(again.countSteps('sun', other, 64))!]).toEqual(expected(first));
	});

	it('loses a source, and only that one, when its words cannot all be held', () => {
		const roots = draw();
		const whole = traced(roots, 64);
		const sky = traced(roots, 64, { sourceId: 'sky' });
		const keep = (own: object | undefined, range = { firstOrdinal: 0, count: 64 }, cpu = 64 * MiB) => {
			const capacity = room(cpu);
			const later = holdDeferredScoring({ replicates: R, capacity });
			expect(later.keep('sky', { firstOrdinal: 0, count: 64 }, sky)).toBe(cpu > 30000);
			expect(later.keep('sun', range, own as never)).toBe(false);
			expect(later.countable('sky', 64)).toBe(cpu > 30000);
			expect(later.countable('sun', 64)).toBe(false);
			expect(drainSteps(later.countSteps('sun', tableOf(), 64))).toBeNull();
			// Nothing that comes after makes it whole again.
			expect(later.keep('sun', { firstOrdinal: 64, count: 64 }, whole)).toBe(false);
			return later.lossOf('sun');
		};
		expect(keep(undefined)).toBe('no-records');
		expect(keep({ ...whole, notes: null })).toBe('no-records');
		expect(keep({ ...whole, key: 'goals of a pilot' })).toBe('no-records');
		expect(keep({ ...whole, loose: new Uint32Array(), of: { ...whole.of, loose: new Uint32Array() } })).toBe('unnamed-roots');
		expect(keep(whole, { firstOrdinal: 64, count: 64 })).toBe('range');
		expect(keep(whole, { firstOrdinal: 0, count: 32 })).toBe('identity');
		expect(keep(whole, undefined, 1000)).toBe('capacity');
	});

	it('does not count a source of which a replicate or a look is missing', () => {
		const later = holdDeferredScoring({ replicates: R, capacity: null });
		const [first, second] = [draw(), draw()];
		for (const r of [0, 1, 2, 3, 4, 5, 6])
			later.keep('sun', { firstOrdinal: 0, count: 64, only: r }, scoredOfBlock(r, blockOf(first[r]!, r), CELLS, cellOf, 3));
		expect(drainSteps(later.countSteps('sun', tableOf(), 64))).toBeNull();
		// Dark roots count as roots: that a source lit nothing has to be seen, not assumed.
		expect(later.countable('moon', 64)).toBe(false);
		later.keep('moon', { firstOrdinal: 0, count: 64 }, traced(draw().map((own) => own.map(() => [])), 64, { sourceId: 'moon' }));
		expect([...drainSteps(later.countSteps('moon', tableOf(), 64))!].every((n) => n === 0)).toBe(true);
		// A source that is traced again starts over.
		later.forget('sun');
		later.keep('sun', { firstOrdinal: 0, count: 64 }, traced(second, 64));
		expect([...drainSteps(later.countSteps('sun', tableOf(), 64))!]).toEqual(expected(second));
	});

	it('lets everything go at once when it is cancelled, and keeps nothing that ends late', () => {
		const capacity = room();
		const later = holdDeferredScoring({ replicates: R, capacity: capacity.scoped('base-1') });
		const own = traced(draw(), 64);
		later.keep('sun', { firstOrdinal: 0, count: 64 }, own);
		later.keep('sky', { firstOrdinal: 0, count: 64 }, { ...own, of: { ...own.of, sourceId: 'sky' } });
		expect(capacity.scratchFor('base-1').cpu).toBe(later.bytes());
		const counting = later.countSteps('sun', tableOf(), 64);
		counting.next();
		later.release();
		expect(capacity.scratchFor('base-1').cpu).toBe(0);
		expect(capacity.stats().leases).toBe(0);
		expect(drainSteps(counting)).toBeNull();
		expect(later.keep('sun', { firstOrdinal: 0, count: 64 }, own)).toBe(false);
		expect(capacity.stats().leases).toBe(0);
	});

	const RANGE = { firstOrdinal: 0, count: 64 };
	type Own = ReturnType<typeof traced>;
	const lossOf = (own: object | undefined, range: object = RANGE) => {
		const capacity = room();
		const later = holdDeferredScoring({ replicates: R, capacity });
		const kept = later.keep('sun', range as typeof RANGE, own as never);
		expect(kept).toBe(later.lossOf('sun') === null);
		// What was refused holds nothing and can never be counted.
		if (!kept) expect([capacity.stats().leases, later.countable('sun', 64)]).toEqual([0, false]);
		return later.lossOf('sun');
	};

	it('does not take an empty record for a population, however it is said', () => {
		const empty = {
			key: null,
			lit: [],
			counts: new Uint32Array(),
			notes: new Uint32Array(),
			stride: 0,
			loose: new Uint32Array(),
			cellIds: CELLS,
		};
		const count = 4096;
		expect(lossOf(empty, { firstOrdinal: 0, count })).toBe('identity');
		const of = {
			sourceId: 'sun',
			firstOrdinal: 0,
			count,
			replicates: [0, 1, 2, 3, 4, 5, 6, 7],
			loose: new Uint32Array(),
			asked: null,
		};
		expect(lossOf({ ...empty, of }, { firstOrdinal: 0, count })).toBe('incomplete');
		// Notes that nothing wrote to are no dark roots either.
		const asked = { slice: 4096, roots: new Uint32Array(R).fill(4096) };
		const blank = { ...empty, notes: new Uint32Array(R * count * 8), stride: count };
		expect(lossOf({ ...blank, of: { ...of, asked } }, { firstOrdinal: 0, count })).toBe('incomplete');
	});

	it('takes populations that lit nothing, and counts none of them', () => {
		const dark = draw().map((own) => own.map((): [number, number][] => []));
		const ofGpu = traced(dark, 64);
		const later = holdDeferredScoring({ replicates: R, capacity: null });
		expect(later.keep('sun', RANGE, ofGpu)).toBe(true);
		for (const [r, own] of dark.entries()) {
			const block = blockOf(own, r, { firstOrdinal: 64 });
			const range = { firstOrdinal: 64, count: 64, only: r };
			expect(later.keep('sun', range, scoredOfBlock(r, block, CELLS, cellOf, 3))).toBe(true);
		}
		const counted = drainSteps(later.countSteps('sun', tableOf(), 128))!;
		expect([...counted]).toEqual(new Array(counted.length).fill(0));
		// Of each slice only the first 20 could meet anything; of the rest there are no notes.
		const few = structuredClone(ofGpu) as Own;
		few.of.asked.roots.fill(20);
		for (let i = 0; i < R * 64; i++) if (i % 32 >= 20) few.notes.fill(0, 8 * i, 8 * i + 8);
		expect(lossOf(few)).toBeNull();
		few.of.asked.roots[3] = 21;
		expect(lossOf(few)).toBe('incomplete');
		few.of.asked.roots[3] = 19;
		expect(lossOf(few)).toBe('incomplete');
	});

	it('refuses records of the GPU that lack, repeat or mistake a root', () => {
		const roots = draw();
		const five = CELLS.slice(0, 5).map((_, cell): [number, number] => [cell, 7]);
		roots[0]![0] = roots[0]![1] = five;
		const whole = traced(roots, 64);
		expect(lossOf(whole)).toBeNull();
		const places = whole.of.loose;
		expect(places.length).toBeGreaterThan(R);
		const second = 2 + whole.loose[1]!;
		const withOf = (of: object) => ({ ...whole, of: { ...whole.of, ...of } });
		// One root in place of another: there are as many records as before.
		const twice = places.slice();
		twice[1] = twice[0]!;
		expect(whole.loose[second]).toBe(whole.loose[0]);
		expect(lossOf(withOf({ loose: twice }))).toBe('incomplete');
		const elsewhere = places.slice();
		elsewhere[0] = 64;
		expect(lossOf(withOf({ loose: elsewhere }))).toBe('incomplete');
		expect(lossOf({ ...whole, loose: whole.loose.slice(second), of: { ...whole.of, loose: places.slice(1) } })).toBe('unnamed-roots');
		expect(lossOf({ ...whole, loose: whole.loose.slice(second) })).toBe('incomplete');
		expect(lossOf({ ...whole, loose: whole.loose.slice(0, -1) })).toBe('incomplete');
		expect(lossOf(withOf({ loose: Uint32Array.of(...places, 7) }))).toBe('incomplete');
		expect(lossOf({ ...whole, notes: whole.notes.slice(0, -8) })).toBe('incomplete');
		expect(lossOf(withOf({ loose: places.slice().reverse() }))).toBe('incomplete');
		expect(lossOf(withOf({ asked: null }))).toBe('incomplete');
		expect(lossOf({ ...whole, stride: 0 })).toBe('incomplete');
		const foreign = whole.loose.slice();
		foreign[2] = (CELLS.length | (1 << NOTE_LEAF_BITS)) >>> 0;
		expect(lossOf({ ...whole, loose: foreign })).toBe('incomplete');
		for (const of of [
			{ sourceId: 'sky' },
			{ firstOrdinal: 64 },
			{ count: 32 },
			{ replicates: [0, 1, 2, 3, 4, 5, 6] },
			{ replicates: [1, 0, 2, 3, 4, 5, 6, 7] },
		])
			expect(lossOf(withOf(of))).toBe('identity');
	});

	it('asks for a root that the GPU left to the CPU, also where it lit nothing', () => {
		const own = traced(draw().map((roots) => roots.map(() => [])), 64);
		const at = 8 * (2 * 64 + 5);
		own.notes.set([0xffffffff, 0xffffffff, 0, 0xffffffff], at);
		expect(lossOf(own)).toBe('unnamed-roots');
		const finished = { ...own, loose: Uint32Array.of(2, 0), of: { ...own.of, loose: Uint32Array.of(5) } };
		expect(lossOf(finished)).toBeNull();
		expect(lossOf({ ...finished, loose: Uint32Array.of(3, 0) })).toBe('incomplete');
	});

	it('does not count a lost CPU light vector as a dark root', () => {
		const block = blockOf([[[0, 7]], [[1, 1]]]);
		for (const length of [0, 4, 5]) {
			const leaves = { ...block.leaves, sums: block.leaves.sums.slice(0, length) };
			expect(scoredOfBlock(0, { ...block, leaves }, CELLS, cellOf, 3)).toBeUndefined();
		}
	});

	it('refuses records of the CPU that lack, repeat, move or mistake a root', () => {
		const roots = rootsOf(64);
		const block = blockOf(roots, 3);
		const own = scoredOfBlock(3, block, CELLS, cellOf, 3)!;
		const range = { ...RANGE, only: 3 };
		expect(lossOf(own, range)).toBeNull();
		expect(lossOf(own, { ...RANGE, only: 4 })).toBe('identity');
		// One replicate is not all eight.
		expect(lossOf(own)).toBe('identity');
		const rows = roots.map((root) => [3, root.length, ...words(root)]);
		const places = [...rows.keys()];
		const as = (kept: number[], named = kept) => ({
			...own,
			loose: Uint32Array.from(kept.flatMap((i) => rows[i]!)),
			of: { ...own.of!, loose: Uint32Array.from(named) },
		});
		expect(lossOf(as(places), range)).toBeNull();
		const swapped = [1, 0, ...places.slice(2)];
		for (const bad of [
			as(places.slice(1)),
			as(places.slice(0, -1)),
			as([0, 0, ...places.slice(2)]),
			as(swapped),
			as(places.slice(1), places),
			{ ...own, loose: new Uint32Array() },
		])
			expect(lossOf(bad, range)).toBe('incomplete');
		// A block that does not hold what it names leaves no record at all.
		expect(scoredOfBlock(2, block, CELLS, cellOf, 3)).toBeUndefined();
		expect(scoredOfBlock(3, { ...block, count: 65 }, CELLS, cellOf, 3)).toBeUndefined();
		const dark = blockOf([...roots, []], 3);
		expect(scoredOfBlock(3, { ...dark, count: 64 }, CELLS, cellOf, 3)).toBeUndefined();
		expect(scoredOfBlock(3, block, CELLS, new Map(), 3)).toBeUndefined();
	});
});
