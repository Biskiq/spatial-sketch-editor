import { describe, expect, it } from 'vitest';
import { drainSteps } from '$lib/render/optics/cooperative';
import { balanceSteps, exchanged, type Balance, type BalanceInput } from '$lib/render/diffuse/balance';
import { emptyRow } from '$lib/render/diffuse/exchange';
import { buildOperator } from '$lib/render/diffuse/operator';
import { Pacer } from '$lib/render/diffuse/pacer';

type Rows = Parameters<typeof buildOperator>[1];

const operator = (
	areas: readonly number[],
	targets: readonly (readonly number[])[],
	through?: (row: number, k: number) => readonly [number, number, number],
) => {
	const rows: Rows = targets.map((target, i) => ({
		...emptyRow(`p${i}`),
		cast: target.length,
		stored: target.length,
		accepted: target.length,
		target: Int32Array.from(target),
		weight: new Float32Array(target.length).fill(1),
		chord: new Uint8Array(target.length).fill(through ? 1 : 0),
		transmission: Float32Array.from(target.flatMap((_, k) => through?.(i, k) ?? [0, 0, 0])),
	}));
	const set = { patches: areas.map((area) => ({ area })) } as unknown as Parameters<
		typeof buildOperator
	>[0];
	return buildOperator(set, rows, 1);
};

const dense = (rows: readonly (readonly number[])[], available: readonly number[]): BalanceInput => {
	const n = rows.length;
	const rowPtr = new Int32Array(n + 1);
	const col: number[] = [];
	const mean: number[] = [];
	for (const [i, row] of rows.entries()) {
		for (const [j, value] of row.entries())
			if (value > 0) {
				col.push(j);
				mean.push(value);
			}
		rowPtr[i + 1] = col.length;
	}
	return {
		n,
		rowPtr,
		col: Int32Array.from(col),
		mean: Float64Array.from(mean),
		available: Float64Array.from(available),
	};
};

/** The balance as it was: one stop for all rows, and a row without budget that never lets it stop. */
function reference({ n, rowPtr, col, mean, available }: BalanceInput) {
	const scale = new Float64Array(n).fill(1);
	let sweeps = 0;
	for (; sweeps < 500; sweeps++) {
		let deviation = 0;
		for (let i = 0; i < n; i++) {
			let sum = 0;
			for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) sum += mean[e]! * scale[col[e]!]!;
			if (!(sum > 0)) continue;
			const factor = available[i]! > 0 ? Math.sqrt(available[i]! / (scale[i]! * sum)) : 0;
			deviation = Math.max(deviation, Math.abs(factor - 1));
			scale[i]! *= factor;
		}
		if (deviation < 1e-12) break;
	}
	return { scale, power: new Int32Array(n), sweeps };
}

const products = ({ n, rowPtr, col, mean }: BalanceInput, scale: Pick<Balance, 'scale' | 'power'>) => {
	const out: number[] = [];
	for (let i = 0; i < n; i++)
		for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++)
			out.push(exchanged(scale, mean[e]!, i, col[e]!));
	return out;
};
const run = (input: BalanceInput) => drainSteps(balanceSteps(input, new Pacer()));
const outcomes = (report: ReturnType<typeof run>['report']) =>
	report.components.map(({ outcome }) => outcome);

describe('balance of the diffuse exchange', () => {
	it('settles beside a patch that is seen and sees nothing', () => {
		const op = operator([2, 2, 1], [[1, 2], [0], [-1]]);
		expect(op.rowSum[0]).toBeCloseTo(1, 11);
		expect(op.rowSum[1]).toBeCloseTo(1, 11);
		expect(op.rowSum[2]).toBe(0);
		expect(op.balanceSweeps).toBeLessThan(60);
		expect(op.balance[0]!.closed).toBe(1);
		expect(outcomes(op.balance[0]!)).toEqual(['settled']);
	});

	it('proves that two patches which see only each other cannot balance unequal areas', () => {
		const op = operator([1, 2], [[1], [0]]);
		const [part] = op.balance[0]!.components;
		expect(part).toMatchObject({ outcome: 'infeasible', witness: { rows: 1, excess: 1 } });
		// The guard keeps both within what they saw, and what is short is recorded.
		expect(op.rowSum[0]).toBeLessThanOrEqual(1 + 1e-12);
		expect(op.rowSum[1]).toBeLessThanOrEqual(0.5 + 1e-12);
		expect(part!.missing).toBeCloseTo(3 - op.rowSum[0]! - 2 * op.rowSum[1]!, 12);
		const input = dense([[0, 1.5], [1.5, 0]], [1, 2]);
		expect(products(input, run(input))).toEqual(products(input, reference(input)));
	});

	it('stays finite where the old scales overflowed', () => {
		const input = dense([[0, 50.5], [50.5, 0]], [1, 100]);
		expect(products(input, reference(input)).every(Number.isFinite)).toBe(false);
		const op = operator([1, 100], [[1], [0]]);
		expect([...op.value].every(Number.isFinite)).toBe(true);
		expect(outcomes(op.balance[0]!)).toEqual(['infeasible']);
		expect(op.rowSum[0]).toBeLessThanOrEqual(1 + 1e-12);
		expect(op.value[0]! * op.area[0]!).toBeCloseTo(op.value[1]! * op.area[1]!, 12);
	});

	it('names a patch whose only partners saw nothing', () => {
		const op = operator([1, 1], [[1], [-1]]);
		expect(op.balance[0]!.components).toMatchObject([
			{ outcome: 'infeasible', rows: 1, entries: 0, missing: 1 },
		]);
		expect(op.rowSum[0]).toBe(0);
	});

	it('tells a boundary, where a link has to carry nothing, from a budget nobody can meet', () => {
		// Row 0 sees only row 1 and takes all it has, so 1–2 carries nothing and 2 sees itself.
		const input = dense([[0, 1, 0], [1, 0, 1], [0, 1, 1]], [1, 1, 1]);
		const found = run(input);
		const { report } = found;
		expect(outcomes(report)).toEqual(['boundary']);
		expect(report.components[0]!.witness!.rows).toBe(1);
		expect(products(input, found)).toEqual(products(input, reference(input)));
	});

	it('gives each part its own stop, and the same exchange as before', () => {
		let seed = 1;
		const random = () => (seed = (seed * 48271) % 0x7fffffff) / 0x7fffffff;
		for (let round = 0; round < 60; round++) {
			const n = 6 + Math.floor(random() * 24);
			const cut = Math.floor(n / 2);
			const mean = Array.from({ length: n }, () => new Array<number>(n).fill(0));
			for (let i = 0; i < n; i++)
				for (let j = i; j < n; j++)
					if (i < cut === j < cut && random() < 0.5) mean[i]![j] = mean[j]![i] = random();
			// Budgets that a positive exchange on these links meets, but for a few closed rows.
			const available = mean.map((row, i) => {
				let sum = 0;
				for (const [j, v] of row.entries()) sum += v * (0.5 + ((i + 1) * (j + 1) % 7) / 7);
				return random() < 0.1 ? 0 : sum;
			});
			const input = dense(mean, available);
			const mine = run(input);
			const old = reference(input);
			const [a, b] = [products(input, mine), products(input, old)];
			const peak = Math.max(...b);
			for (const [e, value] of a.entries())
				expect(Math.abs(value - b[e]!), `round ${round}`).toBeLessThanOrEqual(1e-9 * peak);
			for (const { outcome, witness } of mine.report.components)
				if (outcome === 'infeasible') expect(witness!.excess).toBeGreaterThan(0);
		}
	});

	/** What holds of every operator, however it balanced. */
	const sound = (op: ReturnType<typeof operator>) => {
		for (const values of [op.value, op.valueRgb ?? [], op.rowSum, op.observed, [op.projectionMass, op.rawMass]])
			expect([...values].every(Number.isFinite)).toBe(true);
		for (const { components } of op.balance)
			for (const part of components) {
				expect(part.outcome).not.toBe('failed');
				expect(Number.isFinite(part.missing)).toBe(true);
			}
		for (let i = 0; i < op.n; i++) {
			expect(op.rowSum[i]!).toBeLessThanOrEqual(op.observed[i]! * (1 + 1e-12));
			for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++) {
				const j = op.col[e]!;
				for (let back = op.rowPtr[j]!; back < op.rowPtr[j + 1]!; back++) {
					if (op.col[back] !== i) continue;
					const [a, b] = [op.area[i]! * op.value[e]!, op.area[j]! * op.value[back]!];
					expect(Math.abs(a - b)).toBeLessThanOrEqual(1e-12 * Math.max(a, b) + 1e-300);
				}
			}
		}
	};

	it('stays finite in a triangle of very unequal areas, which has no two sides', () => {
		for (const large of [2, 3, 1e3, 1e5, 1e12, 1e100]) {
			const op = operator([large, 1, 1], [[1, 2], [0, 2], [0, 1]]);
			sound(op);
			const [part] = op.balance[0]!.components;
			// Two is just what the others have, which leaves nothing for the link between them.
			expect(part!.outcome).toBe(large === 2 ? 'boundary' : 'infeasible');
			if (large > 2) expect(part!.witness).toEqual({ rows: 1, excess: large - 2 });
			// What the others have is all that can be given over.
			expect(op.rowSum[0]! * large).toBeCloseTo(2, large === 2 ? 1 : 9);
			if (large > 2) expect(part!.missing / large).toBeCloseTo((large - 2) / large, 9);
		}
	});

	it('settles on the same exchange in whatever units its links are given', () => {
		// In units so small and so large that plain scales would leave their range.
		const links = [[1, 3, 1, 0], [3, 1, 0, 2], [1, 0, 1, 1], [0, 2, 1, 1]];
		const budgets = [2, 3, 1.6, 2.7];
		const at = products(dense(links, budgets), run(dense(links, budgets)));
		for (const by of [2 ** -900, 2 ** -10, 2 ** 10, 2 ** 900]) {
			const input = dense(links.map((row) => row.map((v) => v * by)), budgets);
			const found = run(input);
			const near = by > 2 ** -20 && by < 2 ** 20;
			// So far off, the sweeps may run out on the way, but never out of numbers.
			expect(near ? ['settled'] : ['settled', 'slow', 'boundary']).toContain(outcomes(found.report)[0]);
			for (const [e, v] of products(input, found).entries()) {
				if (near) expect(v).toBeCloseTo(at[e]!, 9);
				else expect(v >= 0 && v < 3).toBe(true);
			}
		}
	});

	it('gives a link its part however weak it is, and closes rows without a budget', () => {
		for (const weak of [1e-9, 1e-60, 1e-200, 1e-305]) {
			// Two pairs that balance alone, joined by next to nothing.
			const input = dense([[0, 1, 0, 0], [1, 0, weak, 0], [0, weak, 0, 1], [0, 0, 1, 0]], [1, 1, 1, 1]);
			const found = run(input);
			expect(found.report.components).toHaveLength(1);
			for (const v of products(input, found)) expect(Number.isFinite(v) && v >= 0).toBe(true);
			// The same, but only that link could take what one pair has over.
			const short = dense([[0, 1, 0, 0], [1, 0, weak, 0], [0, weak, 0, 1], [0, 0, 1, 0]], [1, 1.5, 1.5, 1]);
			const met = run(short);
			expect(met.report.components[0]!.outcome).not.toBe('failed');
			const sums = products(short, met);
			expect(sums.every(Number.isFinite)).toBe(true);
			if (weak === 1e-9) expect(sums[1]! + sums[2]!).toBeCloseTo(1.5, 6);
		}
		const closed = operator([1e4, 1, 1, 5], [[1, 2, 3], [0, 2], [0, 1], [-1]]);
		sound(closed);
		expect(closed.balance[0]!.closed).toBe(1);
		expect(closed.rowSum[3]).toBe(0);
	});

	it('tells every part apart where the exchange falls into parts of all kinds', () => {
		const op = operator(
			[1e5, 1, 1, 3, 3, 1, 50, 2],
			[[1, 2], [0, 2], [0, 1], [4], [3], [6], [5], [-1]],
		);
		sound(op);
		expect(outcomes(op.balance[0]!)).toEqual(['infeasible', 'settled', 'infeasible']);
		expect(op.balance[0]!.components[1]!.missing).toBeCloseTo(0, 11);
	});

	it('holds in each channel on its own', () => {
		const targets = [[1, 2], [0, 2], [0, 1]];
		const op = operator([1e5, 1, 1], targets, (i, k) => [1, i === 0 && k === 1 ? 0 : 0.5, i === 2 ? 1e-30 : 0.25]);
		expect(op.valueRgb).toBeDefined();
		expect(op.balance).toHaveLength(3);
		sound(op);
		expect([...op.valueRgb!].every(Number.isFinite)).toBe(true);
	});

	it('says that it failed, and lets no solve take it up, where the areas are no numbers', () => {
		const input = dense([[0, 1], [1, 0]], [Number.POSITIVE_INFINITY, 1]);
		const found = run(input);
		expect(outcomes(found.report)).toEqual(['failed']);
		expect(products(input, found).some(Number.isFinite)).toBe(false);
	});

	it('stays finite and within budgets on random links between areas of all sizes', () => {
		let seed = 7;
		const random = () => (seed = (seed * 48271) % 0x7fffffff) / 0x7fffffff;
		const seen = new Set<string>();
		for (let round = 0; round < 80; round++) {
			const n = 3 + Math.floor(random() * 12);
			const areas = Array.from({ length: n }, () => 10 ** (random() * 10 - 5));
			const op = operator(areas, areas.map((_, i) => Array.from({ length: 6 }, () => {
				const j = Math.floor(random() * (n + 1));
				return j === i || j === n ? -1 : j;
			})));
			sound(op);
			for (const outcome of outcomes(op.balance[0]!)) seen.add(outcome);
		}
		expect(seen.has('infeasible') && seen.has('settled')).toBe(true);
	});
});

describe('balance that goes on from other scales', () => {
	const run = (input: BalanceInput) => drainSteps(balanceSteps(input, new Pacer()));
	const links = (input: BalanceInput, balance: Balance) => {
		const out: number[] = [];
		for (let i = 0; i < input.n; i++)
			for (let e = input.rowPtr[i]!; e < input.rowPtr[i + 1]!; e++)
				out.push(exchanged(balance, input.mean[e]!, i, input.col[e]!));
		return out;
	};

	it('ends where the one from the start does, in fewer sweeps', () => {
		const input = dense(
			[
				[0, 3, 1, 2],
				[3, 0, 2, 1],
				[1, 2, 0, 4],
				[2, 1, 4, 0],
			],
			[5, 6, 7, 8],
		);
		const cold = run(input);
		expect(cold.report.components[0]!.outcome).toBe('settled');
		// As exact as 32 bits hold them.
		const scale = Float64Array.from(cold.scale, Math.fround);
		const warm = run({ ...input, start: { scale, sweeps: 500 } });
		expect(warm.report.components[0]!.outcome).toBe('settled');
		expect(warm.sweeps).toBeLessThan(cold.sweeps);
		const [a, b] = [links(input, cold), links(input, warm)];
		for (const [e, area] of a.entries()) expect(b[e]).toBeCloseTo(area, 10);
	});

	it('has no more sweeps than it is given, and still finds the proof', () => {
		// The first row saw more than the only one that it is linked to.
		const input = dense(
			[
				[0, 1, 0],
				[1, 0, 1],
				[0, 1, 0],
			],
			[5, 2, 1],
		);
		const scale = Float64Array.from(run(input).scale, (s) => (s > 0 ? s : 1));
		const warm = run({ ...input, start: { scale, sweeps: 7 } });
		expect(warm.sweeps).toBe(7);
		expect(warm.report.components[0]!.outcome).toBe('infeasible');
	});
});
