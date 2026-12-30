import { describe, expect, it } from 'vitest';
import { solveHeld } from '$lib/render/diffuse/held-solve';
import type { HeldOperator } from '$lib/render/diffuse/operator';
import type { LinkSolution, LinkSolve } from '$lib/render/diffuse/resident-rays';

/** Two pairs that do not touch: the first sees nothing but itself, the second half the sky. */
const held = (settled: boolean) => {
	const asked: LinkSolve[] = [];
	const op: HeldOperator = {
		generation: 1,
		n: 4,
		nonzeros: 4,
		area: Float64Array.of(1, 1, 2, 2),
		links: {
			there: () => true,
			join: () => {},
			rows: async () => null,
			async solve(what) {
				asked.push(what);
				const { b } = what;
				const found: LinkSolution = { x: b.slice(), residual: 0, bound: 0, q: 0.5, steps: 16, solved: 4, settled };
				return found;
			},
		},
		parts: Uint32Array.of(0, 0, 0, 0, 0, 0, 0, 0, 2, 2, 2, 0, 2, 2, 2, 0),
		rowSum: Float64Array.of(1, 1, 0.5, 0.5),
		observed: Float64Array.of(1, 1, 0.5, 0.5),
		projectionMass: 0,
		rawMass: 0,
		projection: 'balance',
		balanceSweeps: 0,
		balance: [],
		bytes: 0,
	};
	return { op, asked };
};
const each = (...of: number[]) => Float64Array.from(of.flatMap((v) => [v, v, v]));
const now = async () => {};

describe('a solve whose links are on the device', () => {
	it('goes there with what each patch passes on over its area', async () => {
		const { op, asked } = held(true);
		const found = await solveHeld(op, each(0.5, 0.5, 1, 1), each(1, 0, 1, 0), null, 1e-3, now);
		expect(found.solution).toMatchObject({ status: 'converged', device: true, sweeps: 16 });
		expect([...asked[0]!.passes]).toEqual([...each(0.5, 0.5, 0.5, 0.5)]);
		expect(asked[0]!.grey).toBe(true);
	});

	it('leaves a lit part that loses nothing to the host, in whichever colour', async () => {
		const { op, asked } = held(true);
		const send = each(0.5, 0.5, 0.5, 0.5);
		send[1] = send[4] = 1;
		expect((await solveHeld(op, send, each(1, 0, 1, 0), null, 1e-3, now)).solution).toBeNull();
		expect(asked).toHaveLength(0);
		// Dark, it sends nothing whatever it keeps.
		expect((await solveHeld(op, send, each(0, 0, 1, 0), null, 1e-3, now)).solution).not.toBeNull();
		// One of its patches that loses some is enough.
		send[4] = 0.9;
		expect((await solveHeld(op, send, each(1, 0, 1, 0), null, 1e-3, now)).solution).not.toBeNull();
	});

	it('is not taken without a proof, nor asked for what is no number', async () => {
		const open = held(false);
		expect((await solveHeld(open.op, each(0, 0, 0, 0), each(1, 0, 1, 0), null, 1e-3, now)).solution).toBeNull();
		expect(open.asked).toHaveLength(1);
		// The host goes on from there.
		const { near } = await solveHeld(open.op, each(0, 0, 0, 0), each(1, 0, 1, 0), null, 1e-3, now);
		expect(near).toEqual(each(1, 0, 1, 0));
		expect((await solveHeld(open.op, each(0, 0, 0, 0), each(NaN, 0, 1, 0), null, 1e-3, now)).solution).toBeNull();
		expect(open.asked).toHaveLength(2);
	});
});
