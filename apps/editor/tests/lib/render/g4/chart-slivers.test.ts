import { describe, expect, it } from 'vitest';
import {
	clipPolygonToRect,
	isSimplePolygon,
	polygonArea,
	triangulatePolygon,
	type Point2,
} from '$lib/render/g4/chart-geometry';

/** Deterministic uniform numbers. */
function uniform(seed: number): () => number {
	let s = seed;
	return () => ((s = (s * 48271) % 2147483647) / 2147483647);
}

describe('clipped pieces near the area floor', () => {
	// A receiver cell keeps every clipped piece above 1e-12 m2, so each must also count as a polygon.
	it('are simple and triangulate to their own area at every size and place', () => {
		const next = uniform(7);
		let kept = 0;
		let corners = 0;
		for (let i = 0; i < 40000; i++) {
			const size = 10 ** (-6.5 + 4 * next());
			const at: Point2 = [12 * next() - 1, 9 * next() - 1];
			const point = (): Point2 => [
				at[0] + size * (4 * next() - 2),
				at[1] + size * (4 * next() - 2),
			];
			const rect = { uMin: at[0], uMax: at[0] + size, vMin: at[1], vMax: at[1] + size * next() };
			const piece = clipPolygonToRect([point(), point(), point()], rect);
			if (piece.length < 3 || !(polygonArea(piece) > 1e-12)) continue;
			kept++;
			if (piece.length > 3) corners++;
			expect(isSimplePolygon(piece), JSON.stringify(piece)).toBe(true);
			const parts = triangulatePolygon(piece);
			const area = parts.reduce((sum, part) => sum + polygonArea(part), 0);
			// `polygonArea` measures from the chart origin, so it rounds to about 1e-13 m2 out here.
			expect(Math.abs(area - polygonArea(piece))).toBeLessThan(1e-12);
		}
		expect(kept).toBeGreaterThan(5000);
		expect(corners).toBeGreaterThan(2000);
	});

	it('still refuses a micrometre bow tie and a star that goes round twice', () => {
		const at = (points: Point2[], scale: number): Point2[] =>
			points.map(([u, v]) => [7 + u * scale, 3 + v * scale]);
		const bow: Point2[] = [[0, 0], [1, 1], [1, 0], [0, 1]];
		const star: Point2[] = [0, 2, 4, 1, 3].map((k) => [
			Math.cos((2 * Math.PI * k) / 5),
			Math.sin((2 * Math.PI * k) / 5),
		]);
		for (const scale of [1, 1e-3, 1e-5]) {
			expect(isSimplePolygon(at(bow, scale))).toBe(false);
			expect(isSimplePolygon(at(star, scale))).toBe(false);
		}
	});
});
