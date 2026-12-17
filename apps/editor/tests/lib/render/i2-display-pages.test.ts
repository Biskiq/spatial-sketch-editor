/**
 * D1 casts display rays for LF's complete coarse field only: a resident fine
 * page reads its coarse parent bilinearly, so residency never changes D1's ray
 * work, and a linear field is reproduced exactly on the page.
 */
import { describe, expect, it } from 'vitest';
import { chartSamples, pageParents } from '$lib/render/diffuse/display-pages';
import {
	chartPosition,
	layoutFromDirectory,
	makeSurfaceDirectory,
} from '$lib/render/skylight/surface-layout';
import type { SurfaceSnapshot } from '$lib/render/skylight/surface-meshes';
import type { Vec3 } from '$lib/render/atmosphere/types';

function wallSnapshot(width: number, height: number): SurfaceSnapshot {
	const a: Vec3 = [0, 0, 0];
	const b: Vec3 = [width, 0, 0];
	const c: Vec3 = [0, height, 0];
	const d: Vec3 = [width, height, 0];
	return {
		triangles: [
			{ a, b, c, coverage: null },
			{ a: c, b, c: d, coverage: null },
		],
		meshes: [
			{
				index: 0,
				key: 'occurrence-0',
				charts: [
					{ triangle: 0, side: 1 },
					{ triangle: 1, side: 1 },
				],
			},
		],
		provisional: 0,
	};
}

// Irradiance is non-negative: the resampled field is clamped at zero.
const linear = (p: Vec3) => 8 + 0.25 * p[0] - 0.125 * p[1] + 0.0625 * p[2];

describe('I2 fine pages in D1 display', () => {
	it('records only coarse samples and resamples every page from its parent', async () => {
		const directory = makeSurfaceDirectory(wallSnapshot(9, 4), 2);
		const pages = directory.tiles.slice(0, 3);
		const layout = layoutFromDirectory(
			directory,
			new Map(pages.map((tile, slot) => [tile.key, slot])),
			3,
		);
		expect(layout.pages).toHaveLength(3);
		const parents = pageParents(layout);
		expect(parents.size).toBe(3);
		for (const page of layout.pages) {
			const parent = layout.charts[parents.get(page.chart)!]!;
			expect(parent.key!.startsWith(page.key.slice(0, page.key.lastIndexOf('|')))).toBe(true);
			expect(parent.key!.endsWith(`|c${layout.coarseLevel}`)).toBe(true);
		}

		let recorded = 0;
		const samples = await chartSamples(layout, async (chart, x, y) => {
			recorded++;
			const f = linear(chartPosition(chart, x, y));
			return {
				values: new Float64Array([f, 2 * f, 3 * f]),
				direct: new Float64Array([-f]),
				// One normal's 15 components: irradiance, then the signed direct correction at 9..11.
				parts: Float64Array.from({ length: 15 }, (_, i) => (i >= 9 && i < 12 ? -f : f)),
			};
		});
		const coarse = layout.charts.filter((_, index) => !parents.has(index));
		expect(recorded).toBe(coarse.reduce((n, chart) => n + chart.width * chart.height, 0));
		expect(samples).toHaveLength(
			layout.charts.reduce((n, chart) => n + chart.width * chart.height, 0),
		);
		// Pack order: page samples (exactly linear) where each page chart sits.
		let cursor = 0;
		for (const chart of layout.charts)
			for (let y = 0; y < chart.height; y++)
				for (let x = 0; x < chart.width; x++) {
					const f = linear(chartPosition(chart, x, y));
					const sample = samples[cursor++]!;
					expect(sample.values[0]).toBeCloseTo(f, 9);
					expect(sample.values[2]).toBeCloseTo(3 * f, 9);
					expect(f).toBeGreaterThan(0);
					// A signed direct correction survives resampling unclamped.
					expect(sample.direct[0]).toBeCloseTo(-f, 9);
					expect(sample.direct[0]).toBeLessThan(0);
					expect(sample.parts![0]).toBeCloseTo(f, 9);
					expect(sample.parts![10]).toBeCloseTo(-f, 9);
					expect(sample.parts![12]).toBeCloseTo(f, 9);
				}
	});
});
