/**
 * E3 receiver projection: the forward half of the inverse operation.
 * A candidate Sun direction is only reachable when the ray from the selected
 * aperture point along −s meets the intended finite receiver, on its declared
 * receiving side, at a positive distance.
 */
import { describe, expect, it } from 'vitest';
import {
	projectApertureBeam,
	projectedDiscFootprint,
	receiverIssue,
	receiverPoint,
	type Receiver,
	type ReceiverPlane,
} from '$lib/render/observatory/receiver';

const unit = (x: number, y: number, z: number) => {
	const length = Math.hypot(x, y, z);
	return [x / length, y / length, z / length] as const;
};

const plane: ReceiverPlane = {
	point: [2, 1, 0],
	normal: [-1, 0, 0],
	u: [0, 0, 1],
	v: [0, 1, 0],
	halfWidth: 1,
	halfHeight: 1,
};

describe('finite receiver admission', () => {
	it('admits a plane and triangles but refuses degenerate axes and bounds', () => {
		expect(receiverIssue({ kind: 'plane', plane })).toBeNull();
		expect(receiverIssue({ kind: 'plane', plane: { ...plane, u: [0, 1, 0] } })).toBe(
			'non-orthogonal-receiver-axes',
		);
		expect(receiverIssue({ kind: 'plane', plane: { ...plane, halfWidth: 0 } })).toBe(
			'degenerate-receiver-extent',
		);
		expect(
			receiverIssue({
				kind: 'triangles',
				normal: [0, 1, 0],
				triangles: [
					[
						[0, 0, 0],
						[1, 0, 0],
						[0, 0, 1],
					],
				],
			}),
		).toBeNull();
		expect(receiverIssue({ kind: 'triangles', normal: [0, 2, 0], triangles: [] })).toBe(
			'non-unit-receiver-normal',
		);
	});

	it('reports the authored point for every receiver kind', () => {
		expect(receiverPoint({ kind: 'plane', plane })).toEqual(plane.point);
		const triangle = [
			[0, 0, 0],
			[2, 0, 0],
			[0, 0, 2],
		] as const;
		expect(receiverPoint({ kind: 'triangles', normal: [0, 1, 0], triangles: [triangle] })).toEqual([
			2 / 3, 0, 2 / 3,
		]);
	});
});

describe('aperture beam projection', () => {
	const receiver: Receiver = { kind: 'plane', plane };
	const p = plane.point;
	const aperture = [0, 1.2, 0] as const;
	const target = unit(aperture[0] - p[0], aperture[1] - p[1], aperture[2] - p[2]);

	it('meets the authored point at a positive distance on the receiving side', () => {
		const projection = projectApertureBeam(receiver, aperture, target, p);
		expect(projection.status).toBe('hit');
		if (projection.status !== 'hit') return;
		expect(projection.point[0]).toBeCloseTo(p[0], 12);
		expect(projection.point[1]).toBeCloseTo(p[1], 12);
		expect(projection.point[2]).toBeCloseTo(p[2], 12);
		expect(projection.distance).toBeCloseTo(Math.hypot(2, 0.2), 12);
		expect(projection.missMeters).toBeCloseTo(0, 12);
		expect(projection.incidence).toBeCloseTo(2 / Math.hypot(2, 0.2), 12);
	});

	it('refuses a parallel ray, a ray behind the plane and a hit outside the receiver', () => {
		expect(projectApertureBeam(receiver, aperture, [0, 1, 0], p)).toMatchObject({
			status: 'miss',
			reason: 'parallel-ray',
		});
		expect(projectApertureBeam(receiver, aperture, [1, 0, 0], p)).toMatchObject({
			status: 'miss',
			reason: 'behind-plane',
		});
		// A horizontal beam from the same aperture reaches y = 1.2, outside a
		// receiver whose finite height is 0.05 m around its authored point.
		const outside = projectApertureBeam(
			{ kind: 'plane', plane: { ...plane, halfHeight: 0.05 } },
			aperture,
			[-1, 0, 0],
			p,
		);
		expect(outside.status).toBe('miss');
		if (outside.status === 'miss') {
			expect(outside.reason).toBe('outside-receiver');
			expect(outside.nearest?.missMeters).toBeCloseTo(0.2, 12);
		}
	});

	it('tests ordered planes and takes the first finite hit', () => {
		const near: ReceiverPlane = { ...plane, point: [1, 1, 0], halfWidth: 0.01, halfHeight: 0.01 };
		const hit = projectApertureBeam(
			{ kind: 'planes', planes: [near, plane] },
			aperture,
			target,
			p,
		);
		expect(hit.status).toBe('hit');
		if (hit.status === 'hit') expect(hit.planeIndex).toBe(1);
	});

	it('uses the actual triangle hit for a nonplanar receiver', () => {
		const triangle = [
			[2, 0, -1],
			[2, 0, 1],
			[2, 2, 0],
		] as const;
		const triangleReceiver: Receiver = {
			kind: 'triangles',
			normal: [-1, 0, 0],
			triangles: [triangle],
		};
		const point = [2, 2 / 3, 0] as const;
		const from = [0, 1, 0.1] as const;
		const direction = unit(from[0] - point[0], from[1] - point[1], from[2] - point[2]);
		const projection = projectApertureBeam(triangleReceiver, from, direction, point);
		expect(projection.status).toBe('hit');
		if (projection.status !== 'hit') return;
		expect(projection.point[0]).toBeCloseTo(2, 12);
		expect(projection.missMeters).toBeLessThan(1e-12);
	});

	it('declares the projected solar-disc patch and its incidence widening', () => {
		expect(projectedDiscFootprint(10, Math.atan(0.00465), 1)).toBeCloseTo(0.093, 3);
		expect(projectedDiscFootprint(10, Math.atan(0.00465), 0.5)).toBeCloseTo(0.186, 3);
	});
});
