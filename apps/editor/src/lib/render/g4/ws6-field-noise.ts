/**
 * WS6 · how much noise the reconstructed field has, measured from the replicates of a solve.
 *
 * The plan asks for the paths that bring the predicted noise to `WS6_FIELD_NOISE_TARGET`. This is what
 * came of it: the relative RMS noise of the field, integrated over the receivers. It is an objective of
 * the whole field, apart from those of regions, footprints, patches and peaks.
 *
 * The reconstruction is linear, so the spread of R replicates is that of R - 1 orthonormal contrasts of
 * them, each reconstructed like the light itself. Sources and kinds of light are independent, so those
 * that share an operator share its contrasts. The light itself is not needed again, and nothing of this
 * chooses, stops or changes an estimate.
 */
import { ws6OperatorOf, type Ws6FieldOperators } from './caustic-producer';
import { reconstructLanesSteps, type LaneHelper } from './shared-lanes';
import type { Ws6ReplicateLeafSums } from './ws6-terminal-checks';
import { WS6_FIELD_NOISE_TARGET } from './ws6-validation-allocation';

export type Ws6FieldNoise = {
	/** Standard error of the field over its own size, both as RMS over the receivers. */
	readonly relativeRms: number;
	readonly target: number;
	readonly met: boolean;
	/** Contrasts that it was measured with. */
	readonly contrasts: number;
};

/** Contrast `k` (from 0) of `count` replicates, orthonormal to the others and to their mean. */
export const helmert = (k: number, r: number): number => {
	const n = k + 1;
	if (r > n) return 0;
	return (r < n ? 1 : -n) / Math.sqrt(n * (n + 1));
};

export function* measureWs6FieldNoiseSteps(input: {
	readonly operators: Ws6FieldOperators;
	readonly broadSources?: ReadonlySet<string> | undefined;
	/** Covered area of each cell of the operators. */
	readonly areasM2: ArrayLike<number>;
	/** Light of each source by kind, in replicates, on the cells of the operators. */
	readonly sources: readonly {
		readonly sourceId: string;
		readonly parts: readonly Ws6ReplicateLeafSums[];
	}[];
	/** The reconstructed light of all sources together, `dimension` values per cell. */
	readonly combined: (cell: number, channel: number) => number;
	readonly helpers?: (() => readonly LaneHelper[]) | undefined;
}): Generator<void, Ws6FieldNoise | null, void> {
	const { operators, areasM2 } = input;
	const cells = operators.base.cellIds.length;
	const first = input.sources[0]?.parts[0];
	if (!first || areasM2.length !== cells) return null;
	const { dimension } = first;
	const replicates = first.roots.length;
	if (replicates < 2) return null;
	/** Light of each replicate, of the sources that one operator reconstructs. */
	const pooled = new Map<Ws6FieldOperators['base'], Float64Array>();
	const stride = cells * dimension;
	for (const { sourceId, parts } of input.sources) {
		const operator = ws6OperatorOf(operators, input.broadSources, sourceId);
		let into = pooled.get(operator);
		if (!into) pooled.set(operator, (into = new Float64Array(replicates * stride)));
		for (const { roots, sums, dimension: own } of parts) {
			if (own !== dimension || roots.length !== replicates || sums.length !== into.length)
				return null;
			if (roots.some((count) => !(count > 0))) return null;
			yield;
			for (let r = 0; r < replicates; r++) {
				const each = 1 / roots[r]!;
				for (let i = r * stride; i < (r + 1) * stride; i++) into[i]! += sums[i]! * each;
			}
		}
	}
	const contrasts = replicates - 1;
	const lanes = [...pooled].flatMap(([operator, light]) =>
		Array.from({ length: contrasts * dimension }, (_, i) => ({
			operator,
			light,
			contrast: Math.floor(i / dimension),
			channel: i % dimension,
		})),
	);
	const committedRoots = operators.minimumCumulativeRoots;
	let noise = 0;
	let solved = true;
	yield* reconstructLanesSteps({
		count: lanes.length,
		operatorOf: (k) => lanes[k]!.operator,
		laneOf(k) {
			const { light, contrast, channel } = lanes[k]!;
			const extensiveSums = new Float64Array(cells);
			for (let r = 0; r <= contrast + 1; r++) {
				const weight = helmert(contrast, r) * committedRoots;
				const base = r * stride + channel;
				for (let i = 0; i < cells; i++) extensiveSums[i]! += weight * light[base + i * dimension]!;
			}
			return {
				laneId: `noise:${k}`,
				extensiveSums,
				committedRoots,
				nonnegative: false,
			};
		},
		helpers: input.helpers,
		finish(_k, lane) {
			if (!lane.ok) solved = false;
			else for (let i = 0; i < cells; i++) noise += areasM2[i]! * lane.values[i]! ** 2;
		},
	});
	if (!solved) return null;
	let signal = 0;
	for (let i = 0; i < cells; i++) {
		if (i % 8192 === 8191) yield;
		for (let c = 0; c < dimension; c++) signal += areasM2[i]! * input.combined(i, c) ** 2;
	}
	// Of the mean of R replicates.
	const relativeRms = Math.sqrt(noise / (replicates * contrasts) / signal);
	if (!Number.isFinite(relativeRms)) return null;
	return {
		relativeRms,
		target: WS6_FIELD_NOISE_TARGET,
		met: relativeRms <= WS6_FIELD_NOISE_TARGET,
		contrasts,
	};
}
