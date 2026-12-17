import { describe, expect, it } from 'vitest';
import { createRootRandomStream } from '$lib/render/g4/forward-rng';
import {
	createRqmcRootStream,
	createSobolOwenSampler,
	rqmcDimensionForSlot,
	validateRqmcSamplingLaw,
} from '$lib/render/g4/sampling-rqmc';
import { makeSamplingPlan, makeSnapshot } from './g4-fixtures';

const RQMC_LAW = {
	kind: 'rqmc-prefix' as const,
	lawKey: 'rqmc-owen-v1',
	scrambleKind: 'owen',
};

function makeRqmcPlan(replicateIds = ['rep-0']) {
	const snapshot = makeSnapshot();
	return makeSamplingPlan(snapshot, {
		replicates: replicateIds.map((replicateId, index) => ({
			replicateId,
			randomizationId: `rand-${index}`,
		})),
		plannedIntervals: replicateIds.map((replicateId) => ({
			replicateId,
			sequenceId: 'seq-0',
			firstOrdinal: 0,
			count: 64,
			samplingLaw: RQMC_LAW,
		})),
	});
}

describe('G4 Stage 5a · Owen-scrambled Sobol sequences and typed stream separation', () => {
	it('produces deterministic uniform points in [0,1), distinct scrambles and nested prefixes', () => {
		const sampler = createSobolOwenSampler({ seedKey: 'replicate-0' });
		const other = createSobolOwenSampler({ seedKey: 'replicate-1' });
		for (let index = 0; index < 32; index += 1) {
			for (let dimension = 0; dimension < 4; dimension += 1) {
				const value = sampler.sample(index, dimension);
				expect(value).toBeGreaterThanOrEqual(0);
				expect(value).toBeLessThan(1);
				expect(sampler.sample(index, dimension)).toBe(value);
			}
		}
		// Independent randomizations differ.
		expect(sampler.sample(3, 0)).not.toBe(other.sample(3, 0));
		// Nested prefix: extension never changes earlier values.
		const prefix = Array.from({ length: 16 }, (_, index) => sampler.sample(index, 1));
		const extended = createSobolOwenSampler({ seedKey: 'replicate-0' });
		for (let index = 0; index < 64; index += 1) {
			const value = extended.sample(index, 1);
			if (index < 16) expect(value).toBe(prefix[index]!);
		}
		// Digital-net 1D projection is a full stratification of 64 equal cells.
		const cells = new Set<number>();
		for (let index = 0; index < 64; index += 1)
			cells.add(Math.floor(sampler.sample(index, 2) * 64));
		expect(cells.size).toBe(64);
		// Mean is near 1/2 across a 2^10 prefix.
		let sum = 0;
		for (let index = 0; index < 1024; index += 1) sum += sampler.sample(index, 0);
		expect(Math.abs(sum / 1024 - 0.5)).toBeLessThan(0.02);
	});

	it('fills all 64 cells of an 8x8 grid for paired coordinates (0,1) and (2,3)', () => {
		for (const seedKey of ['grid-pairs-a', 'grid-pairs-b']) {
			const sampler = createSobolOwenSampler({ seedKey });
			for (const [first, second] of [
				[0, 1],
				[2, 3],
			] as const) {
				const cells = new Set<string>();
				for (let index = 0; index < 64; index += 1) {
					const x = Math.floor(sampler.sample(index, first) * 8);
					const y = Math.floor(sampler.sample(index, second) * 8);
					cells.add(`${x},${y}`);
				}
				expect(cells.size).toBe(64);
			}
		}
	});

	it('keeps progressive intervals and plan extensions bit-identical to one sequence prefix', () => {
		const snapshot = makeSnapshot();
		const baseSpec = {
			replicates: [{ replicateId: 'rep-0', randomizationId: 'rand-0' }],
		};
		const splitPlan = makeSamplingPlan(snapshot, {
			...baseSpec,
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-0',
					firstOrdinal: 0,
					count: 32,
					samplingLaw: RQMC_LAW,
				},
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-0',
					firstOrdinal: 32,
					count: 32,
					samplingLaw: RQMC_LAW,
				},
			],
		});
		const singlePlan = makeSamplingPlan(snapshot, {
			...baseSpec,
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-0',
					firstOrdinal: 0,
					count: 64,
					samplingLaw: RQMC_LAW,
				},
			],
		});
		const points = new Set<string>();
		for (let ordinal = 0; ordinal < 64; ordinal += 1) {
			const splitRoot = createRqmcRootStream(splitPlan, 'rep-0', ordinal);
			const singleRoot = createRqmcRootStream(singlePlan, 'rep-0', ordinal);
			expect(splitRoot.info.localIndex).toBe(ordinal);
			expect(splitRoot.info.firstOrdinal).toBe(0);
			const splitU = splitRoot.launch('source-position-u');
			const splitV = splitRoot.launch('source-position-v');
			expect(splitU).toBe(singleRoot.launch('source-position-u'));
			expect(splitV).toBe(singleRoot.launch('source-position-v'));
			points.add(`${splitU}|${splitV}`);
		}
		expect(points.size).toBe(64);

		const makeCountPlan = (count: number) =>
			makeSamplingPlan(snapshot, {
				...baseSpec,
				plannedIntervals: [
					{
						replicateId: 'rep-0',
						sequenceId: 'seq-0',
						firstOrdinal: 0,
						count,
						samplingLaw: RQMC_LAW,
					},
				],
			});
		const shortPlan = makeCountPlan(32);
		const extendedPlan = makeCountPlan(128);
		expect(shortPlan.planKey).not.toBe(extendedPlan.planKey);
		for (let ordinal = 0; ordinal < 32; ordinal += 1) {
			const shortRoot = createRqmcRootStream(shortPlan, 'rep-0', ordinal);
			const extendedRoot = createRqmcRootStream(extendedPlan, 'rep-0', ordinal);
			expect(extendedRoot.info.rootKey).toBe(shortRoot.info.rootKey);
			for (const slot of [
				'source-position-u',
				'source-direction-v',
				'wavelength',
			] as const) {
				expect(extendedRoot.launch(slot)).toBe(shortRoot.launch(slot));
			}
			expect(extendedRoot.bounce(1, 'direction-u')).toBe(shortRoot.bounce(1, 'direction-u'));
			expect(
				extendedRoot.bounce(1, 'direction-u', { splitAncestry: [2], lane: 1 }),
			).toBe(shortRoot.bounce(1, 'direction-u', { splitAncestry: [2], lane: 1 }));
		}
	});

	it('keeps unused coordinates skipped and rejects out-of-range dimensions without wrapping', () => {
		const sampler = createSobolOwenSampler({ seedKey: 'skip-map' });
		const direct = sampler.sample(17, 13);
		expect(sampler.sample(17, 0)).toBe(sampler.sample(17, 0));
		expect(sampler.sample(17, 13)).toBe(direct);
		expect(sampler.sample(17, 0)).not.toBe(direct);
		expect(() => sampler.sample(17, 512)).toThrow('dimension');
		expect(() => sampler.sample(-1, 0)).toThrow('index');
		expect(() => createSobolOwenSampler({ seedKey: 'x', scrambleKind: 'none' })).toThrow(
			'Unsupported RQMC scramble kind',
		);
		expect(rqmcDimensionForSlot({ launch: 'wavelength' })).toBe(4);
		expect(rqmcDimensionForSlot({ bounce: 2, slot: 'spare' })).toBe(31);
	});

	it('derives deterministic roots from SamplingPlan, nests chunks and separates replicate/child streams', () => {
		const plan = makeRqmcPlan(['rep-0', 'rep-1']);
		const streamA = createRootRandomStream(plan, 'rep-0', 5);
		const rootA = createRqmcRootStream(plan, 'rep-0', 5);
		expect(streamA.launch('source-position-u')).toBe(rootA.launch('source-position-u'));
		expect(streamA.launch('source-position-u')).not.toBe(streamA.launch('source-position-v'));
		expect(rootA.info.localIndex).toBe(5);
		expect(rootA.info.firstOrdinal).toBe(0);
		// Chunk/reorder invariance: roots do not depend on evaluation order.
		const forward = [0, 1, 2, 3, 4].map((ordinal) =>
			createRqmcRootStream(plan, 'rep-0', ordinal).launch('source-direction-u'),
		);
		const reverse = [4, 3, 2, 1, 0]
			.map((ordinal) =>
				createRqmcRootStream(plan, 'rep-0', ordinal).launch('source-direction-u'),
			)
			.reverse();
		expect(reverse).toEqual(forward);
		// Independent replicate randomization yields different values.
		expect(createRqmcRootStream(plan, 'rep-1', 0).launch('source-position-u')).not.toBe(
			createRqmcRootStream(plan, 'rep-0', 0).launch('source-position-u'),
		);
		// Child split, lane and rejection streams are tagged separately.
		const baseBounce = rootA.bounce(0, 'direction-u');
		expect(
			rootA.bounce(0, 'direction-u', {
				splitAncestry: [0],
			}),
		).not.toBe(baseBounce);
		expect(rootA.bounce(0, 'direction-u', { lane: 1 })).not.toBe(baseBounce);
		expect(rootA.launch('source-position-u', 0, 1)).not.toBe(
			rootA.launch('source-position-u', 0, 0),
		);
		expect(
			rootA.bounce(1, 'proposal', {
				splitAncestry: [0, 1],
				lane: 2,
				rejectionAttempt: 2,
			}),
		).toBe(
			createRqmcRootStream(plan, 'rep-0', 5).bounce(1, 'proposal', {
				splitAncestry: [0, 1],
				lane: 2,
				rejectionAttempt: 2,
			}),
		);
		// Nested planned interval persists local index 0 for a later interval.
		const intervalPlan = makeSamplingPlan(makeSnapshot(), {
			replicates: [{ replicateId: 'rep-0', randomizationId: 'rand-0' }],
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-late',
					firstOrdinal: 16,
					count: 8,
					samplingLaw: RQMC_LAW,
				},
			],
		});
		const late = createRqmcRootStream(intervalPlan, 'rep-0', 16);
		expect(late.info.localIndex).toBe(0);
		expect(late.info.firstOrdinal).toBe(16);
		expect(late.launch('source-position-u')).toBe(
			createRqmcRootStream(intervalPlan, 'rep-0', 16).launch('source-position-u'),
		);
	});

	it('rejects non-RQMC laws and unknown scramble kinds at the root-stream boundary', () => {
		const snapshot = makeSnapshot();
		const iidPlan = makeSamplingPlan(snapshot);
		expect(() => createRqmcRootStream(iidPlan, 'rep-0', 0)).toThrow('rqmc-prefix');
		const oddPlan = makeSamplingPlan(snapshot, {
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-0',
					firstOrdinal: 0,
					count: 16,
					samplingLaw: { kind: 'rqmc-prefix', lawKey: 'x', scrambleKind: 'halton' },
				},
			],
		});
		expect(() => createRqmcRootStream(oddPlan, 'rep-0', 0)).toThrow('Unsupported RQMC scramble kind');
		expect(
			validateRqmcSamplingLaw({
				replicateId: 'rep-0',
				ordinal: 0,
				samplingLaw: RQMC_LAW,
			}).ok,
		).toBe(true);
		expect(
			validateRqmcSamplingLaw({
				replicateId: '',
				ordinal: 0,
				samplingLaw: { kind: 'iid' },
			}).ok,
		).toBe(false);
	});
});
