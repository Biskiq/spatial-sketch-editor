/**
 * The sum over scattering orders, band by band: when it has converged, and the
 * geometric tail of what is left. Whoever solves the orders (`ms-orders.ts` on
 * the CPU, `gpu/solve.ts`) hands their moments here, so both stop by one rule.
 */

import type { MsBandDiagnostics, MsBandSolution, MsSolverOptions } from './ms-chords';
import type { MsGrid } from './ms-grid';

/**
 * Relative tolerance on successive order ratios before the geometric tail is
 * added. In thick forward-scattering media the ratio overshoots and decays to
 * its asymptote; a looser test (1 %) fired at the transient peak and overstated
 * the tail (AOD 3, ω 1, g 0.95: 1.20 × the conservative energy bound).
 */
export const MS_RATIO_STABILITY = 0.002;

/** Three successive ratio differences all within `MS_RATIO_STABILITY`. */
function ratioStable(history: readonly number[], ratio: number): boolean {
	const n = history.length;
	if (n < 6) return false;
	let previous = ratio;
	for (let k = 2; k <= 4; k += 1) {
		const r = history[n - k]! / history[n - k - 1]!;
		if (!(Math.abs(previous - r) < MS_RATIO_STABILITY * ratio)) return false;
		previous = r;
	}
	return true;
}

export type OrderSum = {
	/** Adds one order: harmonic moments [band][cell][term] and ground irradiance [band][cosine]. */
	add(order: number, moments: ArrayLike<number>, irradiance: ArrayLike<number>): void;
	/** Every band has converged, or had its last order. */
	done(): boolean;
	solution(): MsBandSolution;
};

export function createOrderSum(
	grid: MsGrid,
	bands: readonly number[],
	o: Required<Pick<MsSolverOptions, 'maxOrders' | 'tolerance' | 'accelerate'>> &
		Pick<MsSolverOptions, 'observe'>,
): OrderSum {
	const go = grid.options;
	const nb = bands.length;
	const T = grid.termCount;
	const cells = go.radiusCount * go.cosineCount;
	const total = new Float64Array(nb * cells * T);
	const groundTotal = new Float64Array(nb * go.cosineCount);
	const norms: number[][] = bands.map(() => []);
	const done = new Array<boolean>(nb).fill(false);
	const diagnostics: MsBandDiagnostics[] = bands.map((band) => ({
		band,
		orders: 0,
		stop: 'limit',
		ratio: 0,
		tail: 0,
		remainder: 0,
	}));
	return {
		done: () => done.every((d) => d),
		add(order, moments, irradiance) {
			for (let b = 0; b < nb; b += 1) {
				if (done[b]) continue;
				let norm = 0;
				let sum = 0;
				for (let cell = 0; cell < cells; cell += 1) {
					const at = (b * cells + cell) * T;
					norm += moments[at]!;
					for (let t = 0; t < T; t += 1) total[at + t] += moments[at + t]!;
					sum += total[at]!;
				}
				for (let j = 0; j < go.cosineCount; j += 1)
					groundTotal[b * go.cosineCount + j] += irradiance[b * go.cosineCount + j]!;
				const history = norms[b]!;
				history.push(norm);
				o.observe?.(order, bands[b]!, norm);
				const n = history.length;
				const ratio = n >= 2 && history[n - 2]! > 0 ? Math.min(0.999, norm / history[n - 2]!) : 0;
				const remainder = sum > 0 ? (norm * ratio) / (1 - ratio) / sum : 0;
				const stable = ratioStable(history, ratio);
				const converged = norm === 0 || (n >= 3 && remainder < o.tolerance);
				const accelerated = o.accelerate && stable;
				if (converged || accelerated || order === o.maxOrders) {
					let tail = 0;
					if ((accelerated || order === o.maxOrders) && o.accelerate && ratio > 0 && !converged) {
						const factor = ratio / (1 - ratio);
						for (let cell = 0; cell < cells; cell += 1) {
							const at = (b * cells + cell) * T;
							for (let t = 0; t < T; t += 1) total[at + t] += moments[at + t]! * factor;
						}
						for (let j = 0; j < go.cosineCount; j += 1)
							groundTotal[b * go.cosineCount + j] += irradiance[b * go.cosineCount + j]! * factor;
						tail = sum > 0 ? (norm * factor) / sum : 0;
					}
					done[b] = true;
					diagnostics[b] = {
						band: bands[b]!,
						orders: order,
						stop: converged ? 'converged' : accelerated ? 'accelerated' : 'limit',
						ratio,
						tail,
						remainder,
					};
				}
			}
		},
		solution: () => ({
			bands,
			moments: Float32Array.from(total),
			groundIrradiance: groundTotal,
			diagnostics,
		}),
	};
}
