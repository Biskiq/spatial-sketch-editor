import { describe, expect, it } from 'vitest';

import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import { validateLayoutPayload } from '@portfolio/project-model/units';

describe('ML1 · multilevel capability gate', () => {
	it('admits a one-Level Layout', () => {
		const document = createEmptyWallFirstLayoutDocument();
		const result = validateLayoutPayload(document);
		expect(result.success).toBe(true);
	});

	it('refuses a two-Level Layout as multilevel_unavailable', () => {
		const document = createEmptyWallFirstLayoutDocument();
		document.levels = [
			document.levels[0]!,
			{ id: 'upper', name: 'Upper', elevation: 3 },
		];
		const result = validateLayoutPayload(document);
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.issues).toEqual([
			expect.objectContaining({ path: '$.levels', code: 'multilevel_unavailable' }),
		]);
	});
});
