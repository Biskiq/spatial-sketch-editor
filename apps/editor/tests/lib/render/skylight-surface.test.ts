import { describe, expect, it } from 'vitest';
import { DataUtils } from 'three';
import { DIRECTION_COUNT } from '$lib/render/skylight/sampling';
import { acquireSurfaceVisibility, integrateSurfaceField, joinSurfaceVisibility } from '$lib/render/skylight/surface-field';
import { makeSurfaceLayout } from '$lib/render/skylight/surface-layout';
import type { SurfaceSnapshot, SurfaceTriangle } from '$lib/render/skylight/surface-meshes';
import { createSurfaceOcclusion } from '$lib/render/skylight/surface-rays';

const first: SurfaceTriangle = { a: [0,0,0], b: [1,0,0], c: [0,1,0], coverage: null };
const second: SurfaceTriangle = { a: [0,1,0], b: [1,0,0], c: [1,1,0], coverage: null };

function snapshot(triangles: SurfaceTriangle[]): SurfaceSnapshot {
	return {
		triangles, provisional: 0,
		meshes: [{ index: 0, charts: triangles.map((_, triangle) => ({ triangle, side: 1 })) }],
	};
}

describe('receiver-local sky charts', () => {
	it('joins an oriented coplanar rectangle and preserves a disconnected sheet', () => {
		const disconnected: SurfaceTriangle = { a: [2,0,0], b: [3,0,0], c: [2,1,0], coverage: null };
		const { charts } = makeSurfaceLayout(snapshot([first, second, disconnected]));
		expect(charts).toHaveLength(2);
		expect(charts.filter((chart) => chart.rectangle)).toHaveLength(1);
	});

	it('recovers over-budget strips as equivalent sheets without crossing a gap or flipping sides', () => {
		// Opposite receiving sides, shuffled so runs must join in both directions.
		const triangles: SurfaceTriangle[] = [];
		for (let i = 0; i < 32; i++) {
			const k = (i * 13) % 32;
			const x = k / 4 + (k >= 16 ? 1 : 0);
			triangles.push(
				{ a: [x,0,0], b: [x+0.25,0,0], c: [x,1,0], coverage: null },
				{ a: [x,1,0], b: [x+0.25,0,0], c: [x+0.25,1,0], coverage: null },
			);
		}
		const input = snapshot(triangles);
		const entries = input.meshes[0]!.charts;
		entries.push(...entries.map(({ triangle }) => ({ triangle, side: -1 as const })));
		const layout = makeSurfaceLayout(input);
		expect(layout.omitted).toBe(0);
		expect([...layout.ranges]).toEqual([0, 4]);
		for (const side of [-1, 1]) {
			const sheets = layout.charts.filter((chart) => chart.normal[2] === side);
			expect(sheets.map((chart) => chart.anchor[0]).sort()).toEqual([4, 9]);
			for (const sheet of sheets) {
				expect(sheet.edgeU).toEqual([-4, 0, 0]);
				expect(sheet.edgeV).toEqual([0, -1, 0]);
			}
		}
	});

	it('still refuses a mesh with too many disconnected side charts', () => {
		const triangles = Array.from({ length: 49 }, (_, k): SurfaceTriangle => ({
			a: [2*k,0,0], b: [2*k+1,0,0], c: [2*k,1,0], coverage: null,
		}));
		expect(makeSurfaceLayout(snapshot(triangles))).toMatchObject({ omitted: 1, charts: [] });
	});

	it('integrates constant radiance, including the clipped geometric hemisphere for shading normals', () => {
		const surface = acquireSurfaceVisibility(snapshot([first, second]));
		const field = integrateSurfaceField(surface, {
			samples: Array.from({length:DIRECTION_COUNT}, () => [1,1,1]),
			exponent: 10,
		});
		const sample = (angle: number) => DataUtils.fromHalfFloat(field.values[4 * angle]!) * field.decode;
		expect(sample(4)).toBeCloseTo(Math.PI, 2);
		expect(sample(5)).toBeCloseTo(Math.PI * (1 + Math.SQRT1_2) / 2, 2);
	});

	it('joins collinear blocker triangles while preserving a real gap in their intersection', () => {
		const input = snapshot([first, second]);
		for (const [lo, hi] of [[0, 0.4], [0.6, 1]] as const) {
			const a = [0.48, lo, -0.1] as const;
			const b = [0.48, hi, -0.1] as const;
			const c = [0.48, hi, 0.1] as const;
			const d = [0.48, lo, 0.1] as const;
			input.triangles.push({ a, b, c, coverage: null }, { a, b: c, c: d, coverage: null });
		}
		const [chart] = acquireSurfaceVisibility(input).charts;
		expect(chart?.cuts).toHaveLength(2);
		for (const [a, b, c, d] of chart?.cuts ?? []) {
			expect(Math.hypot(c - a, d - b)).toBeCloseTo(0.4, 6);
		}
	});

	it('keeps a receiver crossed by more blockers than a chart carries, with its longest cuts', () => {
		const input = snapshot([first, second]);
		const lengths = Array.from({ length: 20 }, (_, i) => 0.2 + 0.03 * i);
		for (const [i, length] of lengths.entries()) {
			const x = (i + 0.5) / 21;
			const a = [x, 0, -0.1] as const;
			const b = [x, length, -0.1] as const;
			const c = [x, length, 0.1] as const;
			const d = [x, 0, 0.1] as const;
			input.triangles.push({ a, b, c, coverage: null }, { a, b: c, c: d, coverage: null });
		}
		const field = acquireSurfaceVisibility(input);
		expect(field).toMatchObject({ omitted: 0, trimmed: 1 });
		const kept = (field.charts[0]?.cuts ?? []).map(([a, b, c, d]) => Math.hypot(c - a, d - b)).sort((a, b) => a - b);
		const longest = lengths.slice(-16);
		expect(kept).toHaveLength(16);
		kept.forEach((length, i) => expect(length).toBeCloseTo(longest[i]!, 6));
	});

	it('is the same field when several workers share it', () => {
		const card = (y: number, z: number, size: number): SurfaceTriangle[] => {
			const [a, b, c, d] = [[0, y, z], [size, y, z], [size, y + size, z], [0, y + size, z]] as [number, number, number][];
			return [{ a: a!, b: b!, c: c!, coverage: null }, { a: a!, b: c!, c: d!, coverage: null }];
		};
		const world = snapshot([...card(0, 0, 4), ...card(0.6, 1, 1.4), ...card(1.2, -0.7, 2), ...([-1, 1] as const).map((x): SurfaceTriangle => ({ a: [2 + x, 0, -1], b: [2 + x, 3, -1], c: [2 + x, 0, 1.5], coverage: null }))]);
		const alone = acquireSurfaceVisibility(world, { layout: makeSurfaceLayout(world), hits: false });
		const skip = new Uint8Array(alone.charts.length);
		skip[1] = 1;
		for (const request of [{}, { skip }]) {
			const one = acquireSurfaceVisibility(world, { ...request, layout: makeSurfaceLayout(world), hits: false });
			for (const of of [2, 3, 5]) {
				const parts = Array.from({ length: of }, (_, index) =>
					structuredClone(acquireSurfaceVisibility(world, {
						...request, layout: makeSurfaceLayout(world), hits: false, part: { index, of },
					})),
				);
				expect(joinSurfaceVisibility(parts)).toEqual(one);
			}
		}
		expect(alone.escaped.some((word) => word !== 0)).toBe(true);
		expect(alone.charts.some((chart) => (chart.cuts?.length ?? 0) > 0)).toBe(true);
	});

	it('checks the actual alpha cutoff on both sides of a triangle', () => {
		const { blocked: trace } = createSurfaceOcclusion([{
			...first,
			mapUv: [[0,0], [1,0], [0,1]],
			coverage: {
				cutoff: 0.5, opacity: 1, vertex: false, alpha: null,
				map: {
					width: 2, height: 1, pixels: new Uint8Array([0,255]), matrix: [1,0,0,0,1,0,0,0,1],
					channel: 0, wrapS: 0, wrapT: 0, flipY: false, nearest: true,
				},
			},
		}]);
		expect(trace([0.25,0.2,1], [0,0,-1], [Infinity,Infinity,-1])).toBe(false);
		expect(trace([0.75,0.2,1], [0,0,-1], [Infinity,Infinity,-1])).toBe(true);
		expect(trace([0.75,0.2,-1], [0,0,1], [Infinity,Infinity,1])).toBe(true);
	});

	it('charts horizontal receivers only from budget the sides leave', () => {
		// 40 separate vertical triangles and 20 horizontal ones: 60 exceed the
		// 48-chart mesh cap, so the floor yields and the sides stay charted.
		const side = (k: number): SurfaceTriangle => ({ a: [2 * k, 0, 0], b: [2 * k + 1, 0, 0], c: [2 * k, 1, 0], coverage: null });
		const flat = (k: number): SurfaceTriangle => ({ a: [2 * k, 0, 5], b: [2 * k, 0, 6], c: [2 * k + 1, 0, 5], coverage: null });
		const sides = Array.from({ length: 40 }, (_, k) => side(k));
		const both = makeSurfaceLayout(snapshot([...sides, ...Array.from({ length: 20 }, (_, k) => flat(k))]));
		expect(both.omitted).toBe(0);
		expect(both.charts).toHaveLength(40);
		expect(both.charts.every(({ normal }) => Math.abs(normal[1]) < 0.999)).toBe(true);
		const fits = makeSurfaceLayout(snapshot([...sides.slice(0, 30), ...Array.from({ length: 10 }, (_, k) => flat(k))]));
		expect(fits.charts.filter(({ normal }) => Math.abs(normal[1]) > 0.999)).toHaveLength(10);
		expect(fits.samples).toBe(fits.charts.reduce((sum, chart) => sum + chart.width * chart.height, 0));
	});
});
