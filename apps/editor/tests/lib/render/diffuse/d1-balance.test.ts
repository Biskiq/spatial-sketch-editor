import { describe, expect, it } from 'vitest';
import { drainSteps } from '$lib/render/optics/cooperative';
import { balanceSteps, type BalanceInput } from '$lib/render/diffuse/balance';
import { emptyRow } from '$lib/render/diffuse/exchange';
import { buildOperator } from '$lib/render/diffuse/operator';
import { Pacer } from '$lib/render/diffuse/pacer';

type Rows = Parameters<typeof buildOperator>[1];

const operator = (areas: readonly number[], targets: readonly (readonly number[])[]) => {
	const rows: Rows = targets.map((target, i) => ({
		...emptyRow(`p${i}`),
		cast: target.length,
		stored: target.length,
		accepted: target.length,
		target: Int32Array.from(target),
		weight: new Float32Array(target.length).fill(1),
		chord: new Uint8Array(target.length),
		transmission: new Float32Array(target.length * 3),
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
	return { scale, sweeps };
}

const products = ({ n, rowPtr, col, mean }: BalanceInput, scale: Float64Array) => {
	const out: number[] = [];
	for (let i = 0; i < n; i++)
		for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++)
			out.push(mean[e]! * scale[i]! * scale[col[e]!]!);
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
		expect(products(input, run(input).scale)).toEqual(products(input, reference(input).scale));
	});

	it('stays finite where the old scales overflowed', () => {
		const input = dense([[0, 50.5], [50.5, 0]], [1, 100]);
		expect(products(input, reference(input).scale).every(Number.isFinite)).toBe(false);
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
		const { report, scale } = run(input);
		expect(outcomes(report)).toEqual(['boundary']);
		expect(report.components[0]!.witness!.rows).toBe(1);
		expect(products(input, scale)).toEqual(products(input, reference(input).scale));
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
			const [a, b] = [products(input, mine.scale), products(input, old.scale)];
			const peak = Math.max(...b);
			for (const [e, value] of a.entries())
				expect(Math.abs(value - b[e]!), `round ${round}`).toBeLessThanOrEqual(1e-9 * peak);
			for (const { outcome, witness } of mine.report.components)
				if (outcome === 'infeasible') expect(witness!.excess).toBeGreaterThan(0);
		}
	});
});
