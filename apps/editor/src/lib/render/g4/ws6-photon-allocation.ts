/**
 * WS6 · which sources get more roots than their base count, decided by independent pilots alone.
 *
 * Work is counted in roots, never in time, so the same pilots give the same plan on any machine,
 * and a source's roots are a prefix of the roots that more work would give it. First the noise of
 * the whole field is brought to its target with a margin; then what is left of the work goes where
 * it is predicted to leave the fewest goals unmet. Nothing here sees production draws.
 */
import { ws6RetainedNoise, WS6_BROAD_RADIUS_SCALE } from './receiver-bandwidth';
import { WS6_FIELD_NOISE_TARGET } from './ws6-terminal-checks';

/** Field noise that pilots must predict, so that the drawn light is within its target. */
export const WS6_FIELD_NOISE_PLANNED = 0.8 * WS6_FIELD_NOISE_TARGET;

export type Ws6PhotonSource = {
	/** Roots that the source has without this step. */
	readonly baseRoots: number;
	/** Most roots that it may get; its base count where it is to have no more. */
	readonly maxRoots: number;
	readonly broad: boolean;
	/** Squared field error of one root, integrated over the receivers. */
	readonly rootNoise: number;
};

/** What the pilots say of one goal: nothing of it grows with the number of cells of the World. */
export type Ws6PhotonObjective = {
	/** Standard error that meets the goal. */
	readonly target: number;
	/** How much the goal counts beside others; 1 where nobody asked otherwise. */
	readonly weight?: number;
	/** Variance of one root of each source, in the order of the sources. */
	readonly variance: ArrayLike<number>;
	/** Variance that no number of roots takes away, as that of gathered light. */
	readonly fixed?: number;
};

export type Ws6PhotonAllocationInput = {
	readonly sources: readonly Ws6PhotonSource[];
	readonly objectives: readonly Ws6PhotonObjective[];
	/** Squared field value integrated over the receivers; no field goal where it is not positive. */
	readonly signal: number;
	/** Squared field error that no number of roots takes away. */
	readonly fixedNoise?: number;
	/** Most roots of all sources together; base counts are spent from it too. */
	readonly workRoots: number;
};

/** Roots of each source: its base count, doubled as often as the work paid for. */
export function allocateWs6Photons(input: Ws6PhotonAllocationInput): readonly number[] {
	const { sources, objectives, signal } = input;
	const roots = sources.map((source) => source.baseRoots);
	let spent = roots.reduce((sum, n) => sum + n, 0);
	const fits = (i: number) =>
		roots[i]! * 2 <= sources[i]!.maxRoots && spent + roots[i]! <= input.workRoots;
	const give = (i: number) => {
		spent += roots[i]!;
		roots[i] = roots[i]! * 2;
	};
	/** The source whose doubling takes the most from `error` for each root that it adds. */
	const best = (gain: (i: number) => number): number => {
		let [found, rate] = [-1, 0];
		for (let i = 0; i < sources.length; i++) {
			if (!fits(i)) continue;
			const own = gain(i) / roots[i]!;
			if (own > rate) [found, rate] = [i, own];
		}
		return found;
	};

	const noiseOf = (i: number, n: number) =>
		(sources[i]!.rootNoise * ws6RetainedNoise(n, sources[i]!.broad ? WS6_BROAD_RADIUS_SCALE : 1)) /
		n;
	const allowed = WS6_FIELD_NOISE_PLANNED ** 2 * signal;
	const fixed = input.fixedNoise ?? 0;
	while (signal > 0 && roots.reduce((sum, n, i) => sum + noiseOf(i, n), fixed) > allowed) {
		const next = best((i) => noiseOf(i, roots[i]!) - noiseOf(i, roots[i]! * 2));
		if (next < 0) break;
		give(next);
	}

	const wanted = objectives.filter((objective) => objective.target > 0);
	/** Variance of each goal at the roots given so far. */
	const variance = Float64Array.from(wanted, (objective) =>
		roots.reduce((sum, n, i) => sum + (objective.variance[i] ?? 0) / n, objective.fixed ?? 0),
	);
	/** A goal far from its target weighs what a goal just over it does, and no more. */
	const unmet = (value: number, { target, weight = 1 }: Ws6PhotonObjective) => {
		const x = value / target ** 2;
		const square = x * x;
		return Number.isFinite(square) ? (weight * square) / (1 + square) : weight;
	};
	const without = (i: number, k: number) =>
		variance[k]! - (wanted[k]!.variance[i] ?? 0) / (2 * roots[i]!);
	for (;;) {
		const next = best((i) => {
			let gain = 0;
			for (let k = 0; k < wanted.length; k++) {
				if (!wanted[k]!.variance[i]) continue;
				gain += unmet(variance[k]!, wanted[k]!) - unmet(without(i, k), wanted[k]!);
			}
			return gain;
		});
		if (next < 0) return roots;
		for (let k = 0; k < wanted.length; k++) variance[k] = without(next, k);
		give(next);
	}
}
