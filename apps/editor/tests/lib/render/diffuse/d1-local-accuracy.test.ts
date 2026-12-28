/**
 * The solve of a sunlit World answers for its lamplit rooms too. Its bound compares every patch with
 * the brightest one, so that a lamp could change beside a sunny court and its light would not.
 */
import { describe, expect, it } from 'vitest';
import type { Operator } from '$lib/render/diffuse/operator';
import { solve, solveCooperative } from '$lib/render/diffuse/solve';

/** Two rooms of three patches that see each other, and no other room. */
function rooms(): Operator {
	const n = 6;
	const col: number[] = [];
	const rowPtr = [0];
	for (let i = 0; i < n; i++) {
		const room = 3 * Math.floor(i / 3);
		for (let j = room; j < room + 3; j++) if (j !== i) col.push(j);
		rowPtr.push(col.length);
	}
	return {
		generation: 1,
		n,
		area: new Float64Array(n).fill(1),
		rowPtr: Int32Array.from(rowPtr),
		col: Int32Array.from(col),
		value: new Float64Array(col.length).fill(0.45),
		rowSum: new Float64Array(n).fill(0.9),
		observed: new Float64Array(n).fill(0.9),
		projectionMass: 0,
		rawMass: 0,
		projection: 'balance',
		balanceSweeps: 0,
		balance: [],
		bytes: 0,
	};
}
const SUN = 1e5;
/** Direct light: the sun on patch 0, a lamp on patch 3. */
const lit = (lamp: number) => {
	const h0 = new Float64Array(18);
	h0.fill(SUN, 0, 3);
	h0.fill(lamp, 9, 12);
	return h0;
};
const rho = new Float64Array(18).fill(0.7);
const options = { tolerance: 1e-3, maxSweeps: 500, solver: 'sweep' } as const;

describe('light of a lamp beside the sun', () => {
	const op = rooms();
	const exact = solve(op, rho, lit(20), null, { ...options, tolerance: 1e-13 }).x;
	const before = solve(op, rho, lit(40), null, options);

	it.each([
		['at once', async (x0: Float64Array | null) => solve(op, rho, lit(20), x0, options)],
		[
			'in slices',
			(x0: Float64Array | null) =>
				solveCooperative(op, rho, lit(20), x0, options, async () => undefined),
		],
	] as const)('follows the lamp, solved %s', async (_, run) => {
		for (const x0 of [before.x, null]) {
			const { x, status } = await run(x0);
			expect(status).toBe('converged');
			for (let k = 0; k < x.length; k++)
				expect(Math.abs(x[k]! - exact[k]!) / exact[k]!).toBeLessThan(0.01);
		}
	});

	it('says so when the sweeps run out before the lamp is followed', async () => {
		const short = { ...options, maxSweeps: 1 };
		for (const { status, settledLocally } of [
			solve(op, rho, lit(20), before.x, short),
			await solveCooperative(op, rho, lit(20), before.x, short, async () => undefined),
		])
			// The bound of the sunny room is met all the same.
			expect([status, settledLocally]).toEqual(['converged', false]);
		expect(before.settledLocally).toBe(true);
	});

	it('does no work when nothing changed', () => {
		expect(solve(op, rho, lit(40), before.x, options).sweeps).toBe(0);
	});

	it('leaves a World without light alone', () => {
		expect(solve(op, rho, new Float64Array(18), null, options).sweeps).toBe(0);
	});
});
