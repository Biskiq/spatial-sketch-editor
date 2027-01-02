/**
 * G4 · CP09B how many samples each part of the gathered light takes, settled once per source before
 * anything is drawn, and which of those parts may be taken in two stages.
 *
 * Direct light is one fixed design over the cell: its points are spread by their place among all
 * `samples` of a batch, so the first few of them lie in one corner and their mean is not the light of
 * the cell. It is taken whole or not at all. Cells that the reverse integral owns share the divisor of
 * the sampled cells of their source, so they are taken whole too.
 *
 * Light that reflected once is different: given the photons of its batch, every sample is drawn alike
 * and independently, and none reads its place or the count. The first `n` of them are an unbiased
 * estimate, and the rest of the same stream completes exactly the population of a single ask.
 */
import { isSampledWhereSeen } from './gather-block';
import type { GatheredSource } from './receiver-gather';

/** Names these rules; whoever commits to populations commits to them. */
export const GATHER_POPULATION_LAW = 'g4-gather-populations/v1';
/** The part of the reflected samples that a base takes: one in so many. */
export const STAGED_REFLECTED_SHARE = 4;
/** A source weaker than this, in every channel, takes few direct samples. */
const DIM_IRRADIANCE = 1;
const DIM_DISTANT_SAMPLES = 2;
const UNIFORM_SKY_SAMPLES = 16;

export type GatherAsk = {
	readonly samples: number;
	readonly distantSamples?: number;
	readonly reflectedSamples?: number;
};

/** Samples of a cell in each batch. `reflected` is zero where none is gathered. */
export type GatherPopulation = { readonly direct: number; readonly reflected: number };

/** What one source takes of an ask, caps included. Nothing else may derive it. */
export function gatherPopulationOf(
	source: GatheredSource,
	reflects: boolean,
	{ samples, distantSamples, reflectedSamples }: GatherAsk,
): GatherPopulation {
	let direct = samples;
	if (source.kind === 'distant' && distantSamples !== undefined) {
		const most = Math.max(...[0, 1, 2].map((c) => Math.abs(source.irradiance[c] ?? 0)));
		direct = most < DIM_IRRADIANCE ? Math.min(distantSamples, DIM_DISTANT_SAMPLES) : distantSamples;
	} else if (source.kind === 'sky' && source.field.kind === 'uniform')
		direct = Math.min(samples, UNIFORM_SKY_SAMPLES);
	return {
		direct,
		reflected: reflects && isSampledWhereSeen(source) ? (reflectedSamples ?? samples) : 0,
	};
}

/** Samples `first … first + count` of a stream, in the design of a whole batch. */
export type GatherSpan = { readonly first: number; readonly count: number };

export type StagedGatherPopulation = {
	readonly direct: { readonly base: GatherSpan; readonly extension: null };
	readonly reflected: {
		readonly base: GatherSpan;
		/** Null where all of it is in the base. */
		readonly extension: GatherSpan | null;
	} | null;
};

/** Splits a population where that is legal; what cannot be split is whole in the base. */
export function stageGatherPopulation(
	{ direct, reflected }: GatherPopulation,
	share = STAGED_REFLECTED_SHARE,
): StagedGatherPopulation {
	const whole = (count: number) => ({ base: { first: 0, count }, extension: null });
	const first = reflected / share;
	return {
		direct: whole(direct),
		reflected:
			reflected === 0
				? null
				: Number.isSafeInteger(first) && first > 0 && first < reflected
					? {
							base: { first: 0, count: first },
							extension: { first, count: reflected - first },
						}
					: whole(reflected),
	};
}

export type StagedGatherRefusal =
	/** Planes hold one visit, scaled and summed: nothing can be added to them or told apart. */
	| 'gather-planes-single-visit'
	/** Directional receivers take samples at the scale of the last stage, and could not rescale them. */
	| 'gather-collector-scale'
	| 'gather-nothing-to-stage';

/** Why the light of a session has to be gathered whole before its base; null where it may be staged. */
export function stagedGatherRefusal(input: {
	readonly staysOnGpu: boolean;
	readonly collectsDirections: boolean;
	readonly populations: readonly GatherPopulation[];
}): StagedGatherRefusal | null {
	if (input.staysOnGpu) return 'gather-planes-single-visit';
	if (input.collectsDirections) return 'gather-collector-scale';
	return input.populations.some((own) => stageGatherPopulation(own).reflected?.extension)
		? null
		: 'gather-nothing-to-stage';
}
