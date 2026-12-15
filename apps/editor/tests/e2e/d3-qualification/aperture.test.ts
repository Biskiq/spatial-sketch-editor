import { describe, expect, it } from 'vitest';
import type { CompiledPhysicalWall } from '@portfolio/layout-core/geometry';
import { transformAperture, wallApertures } from '$lib/render/layout-apertures';
import { validAperture } from '$lib/render/optics/scene';

function wall(openings: readonly unknown[]): CompiledPhysicalWall {
	return { wallId: 'wall-a', openings } as unknown as CompiledPhysicalWall;
}

describe('D3 evaluated aperture conversion', () => {
	it('reads one real opening into the world frame with a centred arch profile', () => {
		const [aperture] = wallApertures(
			wall([
				{
					openingId: 'window',
					width: 2,
					height: 1.4,
					sillHeight: 0.9,
					center: { point: [3, 4], tangent: [2, 0], normal: [0, 3] },
					profileShape: {
						topBoundary: [
							[0, 1.4],
							[1, 1.1],
							[2, 1.4],
						],
					},
				},
			]),
			10,
		)!;
		expect(aperture.id).toBe('wall-a\u0000window');
		expect(aperture.center).toEqual([3, 10 + 0.9 + 0.7, 4]);
		expect(aperture.tangent).toEqual([1, 0, 0]);
		expect(aperture.normal).toEqual([0, 0, 1]);
		expect(aperture.width).toBe(2);
		expect(aperture.height).toBe(1.4);
		// Centred elevation: the arch top drops 0.3 m below the crown mid-span.
		expect(aperture.profile).toHaveLength(3);
		expect(aperture.profile![0]![0]).toBeCloseTo(-1, 12);
		expect(aperture.profile![0]![1]).toBeCloseTo(0.7, 12);
		expect(aperture.profile![1]![0]).toBeCloseTo(0, 12);
		expect(aperture.profile![1]![1]).toBeCloseTo(0.4, 12);
		expect(aperture.profile![2]![1]).toBeCloseTo(0.7, 12);
	});

	it('drops a degenerate opening instead of proposing a wrong rectangle', () => {
		const apertures = wallApertures(
			wall([
				{
					openingId: 'zero',
					width: 0,
					height: 1,
					sillHeight: 1,
					center: { point: [0, 0], tangent: [1, 0], normal: [0, 1] },
				},
				{
					openingId: 'valid',
					width: 1,
					height: 1,
					sillHeight: 1,
					center: { point: [0, 0], tangent: [1, 0], normal: [0, 1] },
				},
			]),
			0,
		);
		expect(apertures.map((entry) => entry.id)).toEqual(['wall-a\u0000valid']);
	});

	it('rejects a pitched or rolled frame instead of using vertical profile support', () => {
		const vertical = {
			id: 'vertical',
			center: [0, 1, 0] as [number, number, number],
			tangent: [1, 0, 0] as [number, number, number],
			normal: [0, 0, 1] as [number, number, number],
			width: 1,
			height: 1,
			profile: null,
		};
		expect(validAperture(vertical)).toBe(true);
		expect(validAperture({ ...vertical, normal: [0, Math.SQRT1_2, Math.SQRT1_2] })).toBe(false);
		expect(validAperture({ ...vertical, tangent: [Math.SQRT1_2, Math.SQRT1_2, 0] })).toBe(false);
	});

	it('transforms an aperture with an occurrence world matrix', () => {
		const aperture = {
			id: 'a',
			center: [1, 2, 0] as [number, number, number],
			tangent: [1, 0, 0] as [number, number, number],
			normal: [0, 0, 1] as [number, number, number],
			width: 1,
			height: 1,
			profile: null,
		};
		// Column-major 90° about y, translated by +10 on x: x → −z, z → x.
		const moved = transformAperture(aperture, [10, 0, 0], [
			0, 0, -1, 0,
			0, 1, 0, 0,
			1, 0, 0, 0,
			0, 0, 0, 1,
		]);
		expect(moved.center[0]).toBeCloseTo(10, 12);
		expect(moved.center[1]).toBeCloseTo(2, 12);
		expect(moved.center[2]).toBeCloseTo(-1, 12);
		expect(moved.tangent[0]).toBeCloseTo(0, 12);
		expect(moved.tangent[2]).toBeCloseTo(-1, 12);
		expect(moved.normal[0]).toBeCloseTo(1, 12);
	});
});
