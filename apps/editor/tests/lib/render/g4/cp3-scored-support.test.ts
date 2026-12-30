/** CP3 · a goal that too few roots lit is unproven, however the roots were counted. */
import { describe, expect, it } from 'vitest';
import {
	addScoredRoots,
	litCounts,
	scoredTable,
	ScoredTally,
	type ScoredRoots,
} from '$lib/render/gpu-photons/scored-counts';
import { NOTE_LEAF_BITS } from '$lib/render/gpu-photons/wgsl/scored-counts';
import { NOTE_MANY_LEAVES, NOTE_NO_LEAF } from '$lib/render/gpu-photons/wgsl/resident-photons';
import { ws6GoalNames, ws6UnprovenObjectives } from '$lib/render/g4/ws6-scored-support';
import { Ws6ScoredRoots } from '$lib/render/g4/ws6-scored-roots';
import { terminalSlots } from '$lib/render/g4/resident-solve';
import {
	evaluateWs6TerminalChecks,
	type Ws6TerminalEvidence,
	type Ws6TerminalObjective,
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
		const counted: ScoredRoots = new Map();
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
		expect(table.names.map((name) => Array.from(counted.get(name) ?? new Uint32Array(R)))).toEqual(
			expected,
		);
		// Counts of other goals say nothing of these.
		expect(addScoredRoots(new Map(), { ...own, key: 'other' }, table, R)).toBe(false);
		expect(addScoredRoots(new Map(), { ...own, key: null, notes: null }, table, R)).toBe(false);
	});

	it('finds cells by their names where a trace numbered them otherwise', () => {
		const traced = [...CELLS].reverse();
		const table = tableOf();
		const notes = new Uint32Array(8).fill(0);
		notes.fill(NOTE_NO_LEAF, 4, 8);
		notes[4] = (traced.indexOf('a') | (1 << NOTE_LEAF_BITS)) >>> 0;
		const counted: ScoredRoots = new Map();
		addScoredRoots(
			counted,
			{ key: null, lit: [], counts: new Uint32Array(), notes, stride: 1, loose: new Uint32Array(), cellIds: traced },
			table,
			1,
		);
		expect([...counted.keys()]).toEqual(['tile:0']);
	});

	it('asks thirty-two roots of every replicate, of every lit cell of a peak', () => {
		const counts = (by: (slot: number, r: number) => number) =>
			[...ws6UnprovenObjectives(targets, 0, by, R)].sort();
		expect(counts(() => 32)).toEqual([]);
		expect(counts((slot, r) => (slot === 0 && r === 7 ? 31 : 32))).toEqual(['tile:0']);
		// One replicate that holds them all proves nothing of the others.
		expect(counts((slot, r) => (slot === 0 ? (r === 7 ? 249 : 1) : 40))).toEqual(['tile:0']);
		// Slot 3 is the second cell of the peak.
		expect(counts((slot) => (slot === 3 ? 4 : 40))).toEqual(['peak:0']);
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
