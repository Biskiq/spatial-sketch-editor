import { describe, expect, it } from 'vitest';
import {
	basisToWorld,
	metricSurfaceBasis,
	worldToBasis,
} from '@portfolio/layout-core/plan';
import type {
	CompiledLayoutGeometry,
	CompiledPhysicalWall,
} from '@portfolio/layout-core/geometry';

describe('Wall metric chart', () => {
	it('puts chart (0, 0) at chainage zero, not at the emitted start vertex', () => {
		// A clipped Wall whose exposed start emits chainage u0 = 5 m. Align must
		// extrapolate the chart origin back to the Wall's authored start.
		const wall = {
			wallId: 'w',
			floorId: 'floor',
			thickness: 0.2,
			length: 3,
			bounds3: { min: [5, 0, 0], max: [8, 3, 0.2] },
			samples: [
				{ point: [5, 0], distance: 5, t: 0, tangent: [1, 0], normal: [0, 1] },
				{ point: [8, 0], distance: 8, t: 1, tangent: [1, 0], normal: [0, 1] },
			],
		} as unknown as CompiledPhysicalWall;
		const compiled = {
			floors: [{ floorId: 'floor', elevation: 1 }],
			walls: [wall],
			rooms: [],
			regions: [],
		} as unknown as CompiledLayoutGeometry;
		const basis = metricSurfaceBasis(compiled, {
			kind: 'wall-side',
			wallId: 'w',
			side: 'left',
		});
		expect(basis.kind).toBe('basis');
		if (basis.kind !== 'basis') return;

		// Chart u=5 is the exposed start, at world x=5 and the left side z=0.1;
		// chart u=0 is the start's chainage-zero extrapolation at x=0.
		expect(basis.origin).toEqual([0, 1, 0.1]);
		expect(basisToWorld(basis, 0, 0)).toEqual([0, 1, 0.1]);
		expect(worldToBasis(basis, [5, 1, 0.1])).toEqual([5, 0]);
		expect(worldToBasis(basis, [8, 1, 0.1])).toEqual([8, 0]);
	});
});
