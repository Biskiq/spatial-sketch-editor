import { describe, expect, it } from 'vitest';

import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import {
	ADMITTED_LAYOUT_CAPABILITIES,
	validateLayoutPayload,
} from '@portfolio/project-model/units';

/**
 * ML8 · multilevel capability lift (§7).
 *
 * One production constant opens multi-Level documents on every surface that
 * passes through `validateLayoutPayload`: Editor admission, Save and Load, image
 * repair and visitor reads. Format 13 already encoded Levels from ML1, so the
 * only fact these cases pin is that the gate now admits more than one.
 */
describe('ML8 · multilevel capability gate', () => {
	it('admits multi-Level documents', () => {
		expect(ADMITTED_LAYOUT_CAPABILITIES.multilevel).toBe(true);
	});

	it('admits a one-Level Layout', () => {
		const document = createEmptyWallFirstLayoutDocument();
		const result = validateLayoutPayload(document);
		expect(result.success).toBe(true);
	});

	it('admits a two-Level Layout through the one payload reader', () => {
		const document = createEmptyWallFirstLayoutDocument();
		document.levels = [
			document.levels[0]!,
			{ id: 'upper', name: 'Upper', elevation: 3 },
		];
		const result = validateLayoutPayload(document);
		expect(result.success).toBe(true);
	});

	it('still refuses a two-Level Layout whose datums are out of order', () => {
		const document = createEmptyWallFirstLayoutDocument();
		document.levels = [
			{ id: 'ground', name: 'Ground', elevation: 6 },
			{ id: 'upper', name: 'Upper', elevation: 3 },
		];
		const result = validateLayoutPayload(document);
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.issues.map((issue) => issue.code)).toContain('level_order');
	});
});
