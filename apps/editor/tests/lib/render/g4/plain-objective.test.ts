import { describe, expect, it } from 'vitest';
import {
	createWs6FluxObjective,
	plainWs6FluxObjective,
	type Ws6PilotMoments,
	type Ws6RegionKind,
} from '$lib/render/g4/ws6-allocation';

const sourceIds = ['lamp', 'moon', 'sun'];
const dark: Ws6PilotMoments = { roots: 512, mean: 0, variance: 0, allZero: true };
const both = (pilots: Ws6PilotMoments[], chartAbsoluteFlux: number, regionKind: Ws6RegionKind) => {
	const named = { objectiveId: 'flux:a', regionId: 'a', regionKind, chartAbsoluteFlux };
	return {
		plain: plainWs6FluxObjective({ ...named, sourceIds, pilots }),
		checked: createWs6FluxObjective({
			...named,
			pilotRootValuesBySource: Object.fromEntries(sourceIds.map((id, i) => [id, pilots[i]!])),
			gainsBySource: { lamp: 1, moon: 1, sun: 1 },
		}),
	};
};

describe('the flux objective of a region', () => {
	it('is the checked one to the last digit', () => {
		let seed = 3;
		const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
		for (let i = 0; i < 400; i++) {
			const pilots = sourceIds.map(() =>
				next() < 0.4
					? dark
					: { roots: 2 + i, mean: next() - 0.2, variance: next() < 0.2 ? 0 : next(), allZero: false },
			);
			const kind = (['base-tile', 'd1-patch', 'display-footprint', 'chart-component'] as const)[i % 4]!;
			const { plain, checked } = both(pilots, i % 7 ? 40 * next() : 0, kind);
			if (!checked.ok) throw new Error(checked.message);
			expect(plain).toEqual(checked.objective);
		}
	});

	it.each([
		['too few roots', { ...dark, roots: 1 }, 1],
		['a spread that is no number', { ...dark, variance: NaN }, 1],
		['light without end', { ...dark, mean: Infinity, allZero: false }, 1],
		['spread in the dark', { ...dark, variance: 1 }, 1],
		['a chart without a scale', dark, NaN],
	])('is left to the checked one with %s', (_, odd, chart) => {
		const { plain, checked } = both([dark, odd, dark], chart, 'base-tile');
		expect([plain, checked.ok]).toEqual([null, false]);
	});
});
