import { describe, expect, it } from 'vitest';
import { createTransferAttempt, type ItemDraftInput } from '$lib/authoring/library/library-transfer-attempt';
import type { DraftTargets } from '$lib/authoring/materials/material-set';

const INPUT: ItemDraftInput = {
	itemId: 'item-1',
	contentId: 'content-1',
	recipeHash: 'recipe-hash',
	name: 'Linen',
	recipe: { id: 'linen' } as unknown as ItemDraftInput['recipe'],
};
const TARGETS: DraftTargets = { entityIds: ['e1'], surfaces: [] };

describe('saved-item transfer attempt id', () => {
	it('reuses the id when the same transfer is retried after an uncertain outcome', () => {
		const attempt = createTransferAttempt();
		const first = attempt.id(INPUT, TARGETS);
		const retry = attempt.id(INPUT, TARGETS);
		expect(retry).toBe(first);
	});

	it('mints a new id for a different edit or reach', () => {
		const attempt = createTransferAttempt();
		const first = attempt.id(INPUT, TARGETS);
		expect(attempt.id({ ...INPUT, name: 'Linen 2' }, TARGETS)).not.toBe(first);
		expect(attempt.id(INPUT, { entityIds: ['e2'], surfaces: [] })).not.toBe(first);
	});

	it('settles so a later deliberate apply is a new attempt', () => {
		const attempt = createTransferAttempt();
		const first = attempt.id(INPUT, TARGETS);
		attempt.settle();
		expect(attempt.id(INPUT, TARGETS)).not.toBe(first);
	});
});
