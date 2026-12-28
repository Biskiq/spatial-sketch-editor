/** G4 C1e · the solve of an operator whose entries stay on the device. */
import { type HeldOperator, operatorObserved } from './operator';
import { allFinite, LOSSLESS, type Solution } from './solve';

export type HeldSolution = {
	readonly solution: Solution | null;
	readonly near: Float64Array | null;
};
const NONE: HeldSolution = { solution: null, near: null };

/**
 * Whether a part of some colour loses nothing and holds a source. The reference joins parts over
 * all colours: what loses nothing there does so in each of these, so none that it withholds is
 * missed. Which patches are withheld is for the host to say.
 */
function mayWithhold(op: HeldOperator, send: Float64Array, b: Float64Array): boolean {
	const channels = [0, 1, 2];
	const loses = new Uint8Array(4 * op.n);
	const lit = new Uint8Array(4 * op.n);
	for (let i = 0; i < op.n; i++)
		for (const c of channels) {
			const part = 4 * op.parts[4 * i + c]! + c;
			if (send[3 * i + c]! < LOSSLESS || operatorObserved(op, i, c) < LOSSLESS) loses[part] = 1;
			if (b[3 * i + c]! > 0) lit[part] = 1;
		}
	return op.parts.some(
		(part, k) => k % 4 < 3 && !loses[4 * part + (k % 4)] && !!lit[4 * part + (k % 4)],
	);
}

/**
 * Solves (I − diag(send) F) B = b where the entries of F are. There is no solution where the device
 * cannot, where a part may lose nothing, or where that comes to no proof: then the host solves in 64
 * bits, and goes on from what is near where there is any. So it is with light of both signs that
 * all but cancels at some patch, which 32 bits cannot tell apart to a share of so little.
 */
export async function solveHeld(
	op: HeldOperator,
	send: Float64Array,
	b: Float64Array,
	x0: Float64Array | null,
	tolerance: number,
	checkpoint: () => Promise<void>,
): Promise<HeldSolution> {
	const start = performance.now();
	if (!allFinite(send) || !allFinite(b) || mayWithhold(op, send, b)) return NONE;
	const passes = send.map((s, k) => {
		const area = op.area[Math.floor(k / 3)]!;
		return area > 0 ? s / area : 0;
	});
	const grey = !op.rowSumRgb;
	const found = await op.links.solve({ passes, b, x0, grey, tolerance, checkpoint });
	if (!found) return NONE;
	const { x, residual, bound, q, steps } = found;
	if (!found.settled) return { solution: null, near: x };
	const solution: Solution = {
		x,
		residual,
		bound,
		q,
		sweeps: steps,
		status: 'converged',
		settledLocally: true,
		withheld: new Uint8Array(op.n),
		multigrid: null,
		device: true,
		milliseconds: performance.now() - start,
	};
	return { solution, near: x };
}
