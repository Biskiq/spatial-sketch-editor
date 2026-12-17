import { describe, expect, it } from 'vitest';
import { tierInstalled } from '$lib/render/skylight/producer';

/** The tiers a build runs, in order, for a two-tier scene (`['coarse', 'settled']`). */
const built = (installed: { level: string; key: string } | null, key: string, replan: boolean) =>
	(['coarse', 'settled'] as const).filter((level) => !tierInstalled(installed, key, level, replan));

describe('I2 view replan never downgrades the settled tier', () => {
	it('rebuilds only the settled tier on a view replan, never the coarse one', () => {
		const settled = { level: 'settled', key: 'k' };
		expect(built(settled, 'k', true)).toEqual(['settled']);
		// No replan: nothing to build (D1 only).
		expect(built(settled, 'k', false)).toEqual([]);
	});

	it('builds both tiers for a new key or a cold open, and only settled after coarse', () => {
		expect(built(null, 'k', false)).toEqual(['coarse', 'settled']);
		expect(built({ level: 'settled', key: 'old' }, 'k', true)).toEqual(['coarse', 'settled']);
		expect(built({ level: 'coarse', key: 'k' }, 'k', false)).toEqual(['settled']);
		expect(built({ level: 'coarse', key: 'k' }, 'k', true)).toEqual(['settled']);
		expect(built({ level: 'empty', key: 'k' }, 'k', false)).toEqual(['coarse', 'settled']);
	});
});
