import { describe, expect, it } from 'vitest';
import {
	REVOLVE_ANGLE_PERIOD,
	REVOLVE_ANGULAR_STEPS,
	evaluateProfile,
	locateRevolvePoint,
	revolveProfile,
	revolveSurfacePoint,
	revolveTriangleChart,
	revolveTurningAxis,
	type FormMesh,
	type ProfileAnchor,
	type RevolveTriangleChart,
} from '../src';

const ORNAMENT: readonly ProfileAnchor[] = [
	{ key: 1, u: 0, v: 0, smooth: false },
	{ key: 2, u: 0.3, v: 0, smooth: false },
	{ key: 3, u: 0.39, v: 0.22, smooth: false },
	{ key: 4, u: 0.24, v: 0.43, smooth: false },
	{ key: 5, u: 0.36, v: 0.78, smooth: false },
	{ key: 6, u: 0.25, v: 1.03, smooth: false },
	{ key: 7, u: 0, v: 1.24, smooth: false },
];

const STEP = REVOLVE_ANGLE_PERIOD / REVOLVE_ANGULAR_STEPS;

function turned(seam = 0): FormMesh {
	return revolveProfile({
		profile: evaluateProfile(ORNAMENT),
		axis: 'y',
		seam,
		scale: [1, 1, 1],
	});
}

function chartOf(mesh: FormMesh, triangle: number): RevolveTriangleChart {
	const chart = revolveTriangleChart(mesh, triangle);
	if ('kind' in chart) throw new Error(chart.code);
	return chart;
}

function wrap(angle: number): number {
	const wrapped = angle - Math.floor(angle / REVOLVE_ANGLE_PERIOD) * REVOLVE_ANGLE_PERIOD;
	return wrapped >= REVOLVE_ANGLE_PERIOD ? 0 : wrapped;
}

function radialOf(point: readonly [number, number, number], axis: readonly [number, number, number]) {
	const height = point[0] * axis[0]! + point[1] * axis[1]! + point[2] * axis[2]!;
	return [
		point[0] - axis[0]! * height,
		point[1] - axis[1]! * height,
		point[2] - axis[2]! * height,
	] as const;
}

const dot = (a: readonly number[], b: readonly number[]) =>
	a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

function cross(a: readonly number[], b: readonly number[]) {
	return [
		a[1]! * b[2]! - a[2]! * b[1]!,
		a[2]! * b[0]! - a[0]! * b[2]!,
		a[0]! * b[1]! - a[1]! * b[0]!,
	] as const;
}

const unit = (a: readonly number[]) => {
	const length = Math.hypot(a[0]!, a[1]!, a[2]!);
	return [a[0]! / length, a[1]! / length, a[2]! / length] as const;
};

/** Point positions and the chart's own ring frame, read from one corner. */
function azimuthAt(
	mesh: FormMesh,
	chart: RevolveTriangleChart,
	corner: number,
	position: readonly [number, number, number],
): number {
	const axis = revolveTurningAxis(mesh.revolve!.axis);
	const angleOf = (vertex: number) => {
		const point = [
			mesh.positions[vertex * 3]!,
			mesh.positions[vertex * 3 + 1]!,
			mesh.positions[vertex * 3 + 2]!,
		] as const;
		return radialOf(point, axis);
	};
	const radialA = unit(angleOf(chart.vertices[corner]!));
	const tangent = unit(cross(axis, radialA));
	const radial = radialOf(position, axis);
	const relative = Math.atan2(dot(radial, tangent), dot(radial, radialA));
	return chart.intrinsic[corner]![1] + relative;
}

describe('revolve pole fan · exact collapsed quad', () => {
	it('reads the authored azimuth at interior points of every fan triangle', () => {
		const mesh = turned();
		let fans = 0;
		for (let triangle = 0; triangle < mesh.indices.length / 3; triangle += 1) {
			const chart = chartOf(mesh, triangle);
			const pole = chart.atPole.indexOf(true);
			if (pole < 0) continue;
			const ring = [0, 1, 2].filter((corner) => corner !== pole);
			const weights: [number, number, number] = [0, 0, 0];
			weights[pole] = 0.7;
			weights[ring[0]!] = 0.2;
			weights[ring[1]!] = 0.1;
			const point = revolveSurfacePoint(mesh, triangle, weights);
			if ('kind' in point) throw new Error(point.code);
			const physical = azimuthAt(mesh, chart, ring[0]!, point.position);
			// The reported point is the affine triangle point, a chord; the chart
			// angle is the authored azimuth, so they differ by the chord sagitta
			// (about 1e-4 of a step), never by a fraction of a step.
			const error = Math.abs(
				wrap(point.intrinsic[1] - physical + Math.PI) - Math.PI,
			);
			expect(error).toBeLessThan(1e-4);
			fans += 1;
		}
		expect(fans).toBeGreaterThan(0);
	});

	it('measures the local radius, not the ring chord', () => {
		const mesh = turned();
		for (let triangle = 0; triangle < mesh.indices.length / 3; triangle += 1) {
			const chart = chartOf(mesh, triangle);
			const pole = chart.atPole.indexOf(true);
			if (pole < 0) continue;
			for (const weights of [
				[0.9, 0.09, 0.01],
				[0.2, 0.5, 0.3],
				[0, 0.5, 0.5],
			] as const) {
				const point = revolveSurfacePoint(mesh, triangle, weights);
				if ('kind' in point) throw new Error(point.code);
				expect(point.metresPerRadian).toBeCloseTo(point.radius, 9);
				expect(point.metric[1][1]).toBeCloseTo(point.radius * point.radius, 9);
			}
		}
	});

	it('locates a point between the ring corners on the same fan', () => {
		const mesh = turned();
		for (let triangle = 0; triangle < mesh.indices.length / 3; triangle += 1) {
			const chart = chartOf(mesh, triangle);
			const pole = chart.atPole.indexOf(true);
			if (pole < 0) continue;
			const ring = [0, 1, 2].filter((corner) => corner !== pole);
			const s = 0.5 * (chart.intrinsic[pole]![0] + chart.intrinsic[ring[0]!]![0]);
			const angle = chart.intrinsic[ring[0]!]![1] + 0.05 * STEP;
			const located = locateRevolvePoint(mesh, chart.roleKey, [s, angle]);
			expect(located).not.toBeNull();
			expect(located!.barycentric.every((weight) => weight >= -1e-9)).toBe(true);
			const point = revolveSurfacePoint(mesh, located!.triangle, located!.barycentric);
			if ('kind' in point) throw new Error(point.code);
			expect(point.intrinsic[0]).toBeCloseTo(s, 9);
			expect(
				Math.abs(wrap(point.intrinsic[1] - angle + Math.PI) - Math.PI),
			).toBeLessThan(1e-9);
			return;
		}
		throw new Error('no fan triangle');
	});

	it('flags the authored seam by angular step, not by the number 0', () => {
		for (const seam of [0, 0.7, -1.3]) {
			const mesh = turned(seam);
			let flagged = 0;
			for (let triangle = 0; triangle < mesh.indices.length / 3; triangle += 1) {
				const chart = chartOf(mesh, triangle);
				const steps = chart.vertices
					.map((vertex) => mesh.revolve!.vertexStep[vertex]!)
					.filter((step) => step >= 0);
				const expected =
					steps.includes(0) && steps.includes(REVOLVE_ANGULAR_STEPS - 1);
				expect(chart.seamCrossing).toBe(expected);
				if (expected) {
					flagged += 1;
					if (seam === 0) expect(chart.angleInterval[1]).toBeCloseTo(REVOLVE_ANGLE_PERIOD, 9);
				}
			}
			expect(flagged).toBeGreaterThan(0);
		}
	});

	it('keeps an ordinary ring triangle on the affine chart', () => {
		const mesh = turned();
		for (let triangle = 0; triangle < mesh.indices.length / 3; triangle += 1) {
			const chart = chartOf(mesh, triangle);
			if (chart.atPole.some(Boolean) || chart.seamCrossing) continue;
			const weights: [number, number, number] = [0.2, 0.3, 0.5];
			const point = revolveSurfacePoint(mesh, triangle, weights);
			if ('kind' in point) throw new Error(point.code);
			const located = locateRevolvePoint(mesh, chart.roleKey, point.intrinsic);
			expect(located).not.toBeNull();
			const again = revolveSurfacePoint(mesh, located!.triangle, located!.barycentric);
			if ('kind' in again) throw new Error(again.code);
			expect(again.intrinsic[0]).toBeCloseTo(point.intrinsic[0], 9);
			expect(Math.abs(wrap(again.intrinsic[1] - point.intrinsic[1] + Math.PI) - Math.PI)).toBeLessThan(1e-9);
			return;
		}
		throw new Error('no ring triangle');
	});
});
