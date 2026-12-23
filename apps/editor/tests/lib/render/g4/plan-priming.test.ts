/**
 * The first root of a plan hashes a key that embeds whole scene recipes. Tracing does
 * that ahead of time in small steps. Every number must be what the unprimed path gives.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	LAUNCH_DIMENSION_SLOTS,
	PLAN_KEY_STEP,
	launchDimension,
} from '$lib/render/g4/sampling-plan';
import {
	createRootRandomStream,
	primeRandomPrefixSteps,
	referenceDraw,
} from '$lib/render/g4/forward-rng';
import {
	createPlanKeyDigestContext,
	hashString128,
	primePlanKeyDigestSteps,
} from '$lib/render/g4/measure-stage';
import { encodeCanonicalStringElement } from '$lib/render/g4/contract';
import { makeSamplingPlan, makeSnapshot } from './g4-fixtures';

const stepsOf = (steps: Generator<void, void, void>): number => {
	let count = 0;
	while (!steps.next().done) count += 1;
	return count;
};
/** Several steps long, with escapes and surrogate pairs that can straddle a step. */
const longEpoch = (tag: string) => `${tag}"\\é😀`.repeat(Math.ceil((PLAN_KEY_STEP * 2.5) / 9));

afterEach(() => vi.resetModules());

describe('plan priming', () => {
	it('draws the reference numbers after priming, and primes once', () => {
		const plan = makeSamplingPlan(makeSnapshot(), { designEpoch: longEpoch('rng') });
		expect(plan.planKey.length).toBeGreaterThan(PLAN_KEY_STEP * 2);
		expect(stepsOf(primeRandomPrefixSteps(plan))).toBeGreaterThan(2);
		expect(stepsOf(primeRandomPrefixSteps(plan))).toBe(0);
		const stream = createRootRandomStream(plan, 'rep-0', 0);
		for (const slot of LAUNCH_DIMENSION_SLOTS)
			expect(stream.launch(slot)).toBe(
				referenceDraw(plan, {
					replicateId: 'rep-0',
					ordinal: 0,
					role: slot === 'proposal-choice' ? 'proposal' : 'source-sample',
					eventDimension: launchDimension(slot),
				}),
			);
	});

	it('fingerprints the plan key identically', () => {
		const key = longEpoch('context');
		expect(stepsOf(primePlanKeyDigestSteps(key))).toBeGreaterThan(2);
		expect(stepsOf(primePlanKeyDigestSteps(key))).toBe(0);
		const encoded = encodeCanonicalStringElement(key);
		expect(createPlanKeyDigestContext(key)).toEqual({
			planKey: key,
			encoded,
			hash: hashString128(encoded),
		});
	});

	it('gives a root the same digest with and without priming', async () => {
		const digest = async (primed: boolean): Promise<string> => {
			// A fresh module holds no digest state from another case.
			vi.resetModules();
			const fixtures = await import('./g4-fixtures');
			const history = await import('$lib/render/g4/incident-history');
			const snapshot = fixtures.makeSnapshot();
			const plan = fixtures.makeSamplingPlan(snapshot, { designEpoch: longEpoch('digest') });
			const root = fixtures.makeClosedRoot({ plan, ordinal: 0, events: [] });
			if (primed) {
				const steps = () =>
					stepsOf(history.primeClosedRootDigestSteps(plan.planKey, root.proposalId as string));
				expect(steps()).toBeGreaterThan(2);
				expect(steps()).toBe(0);
			}
			const admitted = history.admitClosedRootHistory(
				root,
				plan,
				fixtures.makeWorkedExampleDomain(snapshot),
			);
			if (!admitted.ok) throw new Error(JSON.stringify(admitted.issues));
			return admitted.value.canonicalDigest;
		};
		expect(await digest(true)).toBe(await digest(false));
	});
});
