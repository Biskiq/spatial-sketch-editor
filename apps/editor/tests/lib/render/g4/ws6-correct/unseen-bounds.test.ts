/** WS6 · what a stratum may hold that no sample showed. */
import { describe, expect, it } from 'vitest';
import type { AdmittedForwardSource } from '$lib/render/g4/forward-source-admission';
import { evenPathBudget } from '$lib/render/g4/path-budgets';
import { largestBundle, unseenCasterBound, unseenSheetBound } from '$lib/render/g4/ws6-unseen-bounds';
import type { FlatSheet } from '$lib/render/optics/flat-sheet';
import { SpectralLanes } from '$lib/render/g4/wavelength-lanes';
import { projection } from '$lib/render/transport/spectrum';

const lamp = (over: object = {}) =>
	({
		kind: 'point',
		sourceId: 'lamp',
		light: { kind: 'point', key: 'lamp', position: [0, 0, 0], intensity: [16, 11, 6], decay: 2, ...over },
	}) as unknown as AdmittedForwardSource;
const sun = {
	kind: 'distant',
	sourceId: 'sun',
	cone: { kind: 'cone', direction: [0.6, 0.8, 0], angularRadius: 0.005 },
	irradiance: [10, 9, 8],
} as unknown as AdmittedForwardSource;
const pane = { path: 'pane', normal: [1, 0, 0], area: 2 } as unknown as FlatSheet;
const setup = {
	source: lamp(),
	roots: 8 * 4096,
	pathBudget: evenPathBudget('s', 4096, 4)!,
	lanes: 8,
	maxBounces: 16,
	rouletteStartBounce: 4,
};

describe('light that no sample showed', () => {
	it('is no more than falls on the sheet it must cross, and none behind a wall', () => {
		const open = unseenSheetBound(sun, pane, false)!;
		expect(open).toMatchObject({ kind: 'through-sheet', confidence: 1 });
		for (const [c, e] of [10, 9, 8].entries()) {
			expect(open.flux[c]).toBeGreaterThan(2 * 2 * e * 0.6);
			expect(open.flux[c]).toBeLessThan(2 * 2 * e * 0.61);
		}
		expect(unseenSheetBound(sun, pane, true)).toEqual({ kind: 'blocked', flux: [0, 0, 0], confidence: 1 });
		expect(unseenSheetBound(lamp(), pane, true)).toBeNull();
	});

	it('is as unlikely as the paths are many', () => {
		const few = unseenCasterBound(setup)!;
		expect(few).toMatchObject({ kind: 'no-hit', confidence: 0.95 });
		const many = unseenCasterBound({ ...setup, roots: setup.roots * 4 })!;
		for (let c = 0; c < 3; c++) expect(many.flux[c]).toBeCloseTo(few.flux[c]! / 4, 12);
		// A lamp of `4 pi I` whose general roots are a quarter: more than ln(20) of the heaviest root.
		expect(few.flux[0]).toBeGreaterThan((3 / setup.roots) * 16 * 4 * Math.PI * 4 * 16);
	});

	it('covers every bundle of wavelengths', () => {
		const light: [number, number, number] = [16, 11, 6];
		const most = largestBundle(light, 8);
		for (let i = 0; i < 200; i++) {
			const lanes = new SpectralLanes(8, (i + 0.5) / 200);
			lanes.scale(light);
			// Whatever is absorbed on the way, down to a single lane.
			const { firstNode, weights } = lanes.payload('id', 'flux' as never);
			for (let mask = 1; mask < 256; mask += 5)
				for (let c = 0; c < 3; c++) {
					let sum = 0;
					for (const [k, w] of weights.entries())
						if (mask & (1 << k)) sum += w * projection(380 + (firstNode + k * 100 + 0.5) * 0.5)[c]!;
					expect(Math.abs(sum)).toBeLessThanOrEqual(most[c]! * (1 + 1e-9));
				}
		}
	});

	it('is not guessed where a root has no known limit', () => {
		expect(unseenCasterBound({ ...setup, source: lamp({ decay: 1 }) })).toBeNull();
		expect(unseenCasterBound({ ...setup, source: lamp({ profile: {} }) })).toBeNull();
		expect(unseenCasterBound({ ...setup, source: sun })).toBeNull();
		expect(unseenCasterBound({ ...setup, pathBudget: undefined })).toBeNull();
	});
});
