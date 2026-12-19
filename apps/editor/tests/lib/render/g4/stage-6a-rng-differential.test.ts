/**
 * Stage 6a · the IID root stream's streamed key hash is byte-identical to the
 * reference draw (full `randomCoordinateKey` encoding, then hashing) for every
 * role, slot, lane, split ancestry, bounce and rejection attempt.
 */
import { describe, expect, it } from 'vitest';
import {
	BOUNCE_DIMENSION_SLOTS,
	LAUNCH_DIMENSION_SLOTS,
	RANDOM_ROLES,
	bounceDimension,
	launchDimension,
} from '$lib/render/g4/sampling-plan';
import { createRootRandomStream, referenceDraw } from '$lib/render/g4/forward-rng';
import { makeSamplingPlan, makeSnapshot } from './g4-fixtures';

describe('Stage 6a IID stream fast path', () => {
	it('matches the reference draw exactly', () => {
		const plan = makeSamplingPlan(makeSnapshot(), {
			sourceId: 'sun "quoted" ünïcode',
			replicates: [
				{ replicateId: 'rep-0', randomizationId: 'rand-0' },
				{ replicateId: 'rep\\1', randomizationId: 'rand-1' },
			],
			plannedIntervals: [
				{ replicateId: 'rep-0', sequenceId: 'seq-0', firstOrdinal: 0, count: 64, samplingLaw: { kind: 'iid', lawKey: 'iid-v1' } },
				{ replicateId: 'rep\\1', sequenceId: 'seq-1', firstOrdinal: 0, count: 64, samplingLaw: { kind: 'iid', lawKey: 'iid-v1' } },
			],
		});
		let compared = 0;
		for (const replicateId of ['rep-0', 'rep\\1'])
			for (const ordinal of [0, 1, 7, 63]) {
				const stream = createRootRandomStream(plan, replicateId, ordinal);
				for (const slot of LAUNCH_DIMENSION_SLOTS)
					for (const [lane, attempt] of [[0, 0], [3, 0], [0, 5], [11, 2]] as const) {
						expect(stream.launch(slot, lane, attempt)).toBe(
							referenceDraw(plan, {
								replicateId,
								ordinal,
								role: slot === 'proposal-choice' ? 'proposal' : 'source-sample',
								lane,
								bounce: 0,
								eventDimension: launchDimension(slot),
								rejectionAttempt: attempt,
							}),
						);
						compared++;
					}
				for (const bounce of [0, 1, 4, 31])
					for (const slot of BOUNCE_DIMENSION_SLOTS)
						for (const role of RANDOM_ROLES)
							for (const splitAncestry of [[], [0], [2, 9, 1]]) {
								expect(stream.bounce(bounce, slot, { role, lane: bounce % 3, splitAncestry })).toBe(
									referenceDraw(plan, {
										replicateId,
										ordinal,
										role,
										lane: bounce % 3,
										splitAncestry,
										bounce,
										eventDimension: bounceDimension(bounce, slot),
										rejectionAttempt: 0,
									}),
								);
								compared++;
							}
			}
		expect(compared).toBeGreaterThan(5000);
	});

	it('refuses invalid coordinates exactly as the reference does', () => {
		const plan = makeSamplingPlan(makeSnapshot());
		const stream = createRootRandomStream(plan, 'rep-0', 0);
		expect(() => stream.launch('source-position-u', -1)).toThrow('invalid-lane');
		expect(() => stream.bounce(0, 'direction-u', { splitAncestry: [1.5] })).toThrow(
			'invalid-split-ancestry',
		);
		expect(() =>
			stream.bounce(0, 'direction-u', { role: 'nope' as never }),
		).toThrow('unknown-random-role');
	});
});
