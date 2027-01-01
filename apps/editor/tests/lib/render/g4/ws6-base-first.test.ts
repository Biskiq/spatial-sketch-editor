import { describe, expect, it } from 'vitest';
import { createWs6ProductionPlan, type Ws6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import { commitWs6BaseOfLook, type Ws6BaseTerms } from '$lib/render/g4/ws6-base-first';

const TERMS: Ws6BaseTerms = {
	support: 'partition-1',
	pilots: 'epoch:pilot',
	stream: 'epoch',
	mostRoots: 1 << 20,
};

function planOf(
	exponents: Readonly<Record<string, number>>,
	options: { readonly stream?: string; readonly oneLook?: boolean } = {},
): Ws6ProductionPlan {
	const created = createWs6ProductionPlan({
		sources: Object.entries(exponents).map(([sourceId, exponent]) => ({
			sourceId,
			exponent,
			targetRoots: 32768 * 2 ** exponent,
			capRoots: 1 << 20,
			aims: { stream: options.stream ?? 'epoch', general: 4096, aimed: [] },
		})),
		replicateCount: 8,
		...(options.oneLook ? { oneLook: true } : { twoLooks: true }),
	});
	if (!created.ok) throw new Error(created.message);
	return created.plan;
}

const committed = () => {
	const look = planOf({ lamp: 0, sun: 0 }, { oneLook: true });
	const base = commitWs6BaseOfLook(look, TERMS);
	if (!base.ok) throw new Error(base.issues.join(','));
	return base;
};

describe('the base of a plan that is still being made', () => {
	it('is followed by any plan that appends whole turns to the same roots', () => {
		const base = committed();
		expect(base.extensionIssues(planOf({ lamp: 2, sun: 0 }))).toEqual([]);
		expect(base.extensionIssues(planOf({ lamp: 0, sun: 0 }))).toEqual([]);
	});

	it('is followed by no plan that says otherwise than it committed to', () => {
		const base = committed();
		expect(base.extensionIssues(planOf({ lamp: 1 }))).toContain('extension-census');
		expect(base.extensionIssues(planOf({ lamp: 1, sun: 1 }, { stream: 'other' }))).toEqual(
			expect.arrayContaining(['extension-stream', 'extension-aims:lamp']),
		);
	});

	it('is not committed where what is traced is more than one turn', () => {
		expect(commitWs6BaseOfLook(planOf({ lamp: 1 }), TERMS).ok).toBe(false);
	});
});
