/**
 * G2 · the qualified thin sheet and planar mirror mathematics.
 *
 * These are the independent references the production renderer and V1 are held
 * to. The sheet's normal-incidence witness is the plan's: a neutral dielectric
 * sheet has R = 1/13 and T = 12/13. The Fresnel comparison is a second algebra,
 * not a second call: the acceptance form is derived from the sine of the
 * transmitted angle, while the reference solves the interface from the
 * transmitted cosine directly.
 */
import { describe, expect, it } from 'vitest';
import {
	SHEET_IOR,
	dielectricFresnel,
	isQualifiedSheetRoughness,
	segmentSheetTransmission,
	sheetAt,
	sheetCoefficients,
	sheetReflectance,
	sheetTransmission,
	sheetTransmissionLinear,
	sheetTransmittance,
	srgbToLinear,
} from '$lib/render/optical/sheet-optics';
import {
	fitPlanarMirror,
	mirrorCameraUsable,
	mirrorPixelDisplacement,
	orientToward,
	planeFromTriangle,
	planeThrough,
	reflectCamera,
	reflectDirection,
	reflectPoint,
	reflectedRay,
	signedDistance,
} from '$lib/render/optical/mirror-geometry';

/** The interface reflectance from the transmitted cosine, as an independent reference. */
function referenceFresnel(cosIncident: number, n1 = 1, n2 = SHEET_IOR): number {
	const c1 = Math.abs(cosIncident);
	const sinTheta = Math.sqrt(Math.max(0, 1 - c1 * c1));
	const sinTransmitted = (n1 / n2) * sinTheta;
	if (sinTransmitted >= 1) return 1;
	const c2 = Math.sqrt(1 - sinTransmitted * sinTransmitted);
	const perpendicular = ((n1 * c1 - n2 * c2) / (n1 * c1 + n2 * c2)) ** 2;
	const parallel = ((n1 * c2 - n2 * c1) / (n1 * c2 + n2 * c1)) ** 2;
	return (perpendicular + parallel) / 2;
}

describe('the qualified thin sheet', () => {
	it('is R = 1/13 and T = 12/13 at normal incidence for IOR 1.5', () => {
		const { reflected, transmitted } = sheetAt(1);
		expect(reflected).toBeCloseTo(1 / 13, 14);
		expect(transmitted).toBeCloseTo(12 / 13, 14);
		expect(dielectricFresnel(1)).toBeCloseTo(0.04, 14);
	});

	it('conserves energy at every incidence', () => {
		for (let i = 0; i <= 100; i += 1) {
			const cosine = i / 100;
			const { reflected, transmitted } = sheetAt(cosine);
			expect(reflected + transmitted).toBeCloseTo(1, 14);
			if (cosine > 0) expect(transmitted).toBeGreaterThan(0);
			else expect(transmitted).toBe(0);
			expect(transmitted).toBeLessThanOrEqual(1);
			expect(reflected).toBeGreaterThanOrEqual(0);
		}
	});

	it('equals an independent Fresnel algebra at every incidence', () => {
		for (let i = 0; i <= 1000; i += 1) {
			const cosine = i / 1000;
			expect(dielectricFresnel(cosine)).toBeCloseTo(referenceFresnel(cosine), 13);
		}
	});

	it('rises monotonically toward grazing reflection', () => {
		let previous = -1;
		for (let i = 100; i >= 0; i -= 1) {
			const value = dielectricFresnel(i / 100);
			expect(value).toBeGreaterThanOrEqual(previous - 1e-15);
			previous = value;
		}
		expect(dielectricFresnel(0)).toBe(1);
		expect(dielectricFresnel(0.01)).toBeGreaterThan(0.5);
	});

	it('treats the two faces symmetrically', () => {
		for (const cosine of [1, 0.8, 0.4, 0.1]) {
			const forward = sheetAt(cosine);
			const backward = sheetCoefficients(dielectricFresnel(-cosine));
			expect(backward.reflected).toBeCloseTo(forward.reflected, 14);
			expect(backward.transmitted).toBeCloseTo(forward.transmitted, 14);
		}
	});

	it('filters transmission by the authored colour in linear light, never reflection', () => {
		const neutral = sheetTransmission(1, '#ffffff');
		expect(neutral[0]).toBeCloseTo(12 / 13, 14);
		expect(neutral[1]).toBeCloseTo(12 / 13, 14);
		expect(neutral[2]).toBeCloseTo(12 / 13, 14);
		const amber = sheetTransmission(1, '#b05020');
		const linear = srgbToLinear('#b05020');
		expect(amber[0]).toBeCloseTo((12 / 13) * linear[0], 14);
		expect(amber[1]).toBeCloseTo((12 / 13) * linear[1], 14);
		expect(amber[2]).toBeCloseTo((12 / 13) * linear[2], 14);
		expect(sheetReflectance(1)).toBeCloseTo(1 / 13, 14);
	});

	it('applies the same transmittance through a segment at its own incidence', () => {
		const normal: [number, number, number] = [0, 0, 1];
		const headOn = segmentSheetTransmission([0, 0, -1], normal, '#ffffff');
		expect(headOn[0]).toBeCloseTo(12 / 13, 14);
		const oblique = segmentSheetTransmission([0.9, 0, -0.4358898943540674], normal, '#ffffff');
		expect(oblique[0]).toBeCloseTo(sheetTransmittance(0.4358898943540674), 12);
		expect(oblique[0]).toBeLessThan(headOn[0]);
		expect(sheetTransmissionLinear(1, [0.2, 0.4, 0.6])[2]).toBeCloseTo(
			(12 / 13) * 0.6,
			14,
		);
	});

	it('qualifies only a finite roughness in [0, 0.2]', () => {
		expect(isQualifiedSheetRoughness(0)).toBe(true);
		expect(isQualifiedSheetRoughness(0.2)).toBe(true);
		expect(isQualifiedSheetRoughness(0.2000001)).toBe(false);
		expect(isQualifiedSheetRoughness(Number.NaN)).toBe(false);
		expect(isQualifiedSheetRoughness(-0.01)).toBe(false);
	});
});

describe('the planar mirror plane', () => {
	const square = (y: number, bend = 0) => {
		const positions = [
			-1, y, -1, 1, y, -1, 1, y, 1, -1, y, 1, 0, y + bend, 0,
		];
		const triangles = [0, 1, 2, 0, 2, 3, 0, 1, 4];
		return fitPlanarMirror(positions, triangles);
	};

	it('accepts one planar sheet and sums its world area', () => {
		const fit = square(0);
		expect(fit).not.toBeNull();
		expect(Math.abs(fit!.plane.normal[1])).toBeCloseTo(1, 12);
		// The square plus the extra half-square triangle that closes on its diagonal.
		expect(fit!.area).toBeCloseTo(5, 12);
		expect(fit!.deviation).toBeLessThan(1e-12);
	});

	it('refuses a bent, folded or degenerate mesh instead of fitting its first triangle', () => {
		expect(square(0, 0.01)).toBeNull();
		expect(fitPlanarMirror([0, 0, 0, 1, 0, 0, 2, 0, 0], [0, 1, 2])).toBeNull();
		expect(fitPlanarMirror([0, 0, 0], [0, 0, 0])).toBeNull();
		expect(fitPlanarMirror([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1])).toBeNull();
	});

	it('orients the plane toward the viewer without moving it', () => {
		const plane = planeThrough([0, 0, 0], [0, 0, 1])!;
		const toward = orientToward(plane, [0, 0, 4])!;
		expect(toward.normal[2]).toBeCloseTo(1, 12);
		expect(signedDistance(toward, [0, 0, 4])).toBeCloseTo(4, 12);
		const behind = orientToward(plane, [0, 0, -4])!;
		expect(behind.normal[2]).toBeCloseTo(-1, 12);
		expect(signedDistance(behind, [0, 0, -4])).toBeCloseTo(4, 12);
		expect(orientToward(plane, [1, 1, 0])).toBeNull();
	});

	it('reflects a point and a direction about the actual plane', () => {
		const plane = planeThrough([0, 0, 0], [0, 0, 1])!;
		expect(reflectPoint(plane, [1, 2, 3])).toEqual([1, 2, -3]);
		expect(reflectDirection(plane, [0, 1, 1]).map(Math.round)).toEqual([0, 1, -1]);
		const tilted = planeFromTriangle([0, 0, 0], [1, 0, 0], [0, 1, 1])!;
		const point = [2, 1, -3] as [number, number, number];
		const reflected = reflectPoint(tilted, point);
		expect(signedDistance(tilted, point)).toBeCloseTo(-signedDistance(tilted, reflected), 12);
		const twice = reflectPoint(tilted, reflected);
		twice.forEach((value, index) => expect(value).toBeCloseTo(point[index]!, 12));
	});

	it('agrees with the physical reflected ray', () => {
		const plane = planeThrough([0, 0, 0], [0, 1, 0])!;
		const viewer: [number, number, number] = [0.4, 1.2, 2.5];
		const surface: [number, number, number] = [-0.2, 0, 0.7];
		const expected = reflectDirection(plane, [
			surface[0] - viewer[0],
			surface[1] - viewer[1],
			surface[2] - viewer[2],
		]);
		const actual = reflectedRay(plane, viewer, surface)!;
		const length = Math.hypot(...expected);
		expect(actual[0]).toBeCloseTo(expected[0] / length, 12);
		expect(actual[1]).toBeCloseTo(expected[1] / length, 12);
		expect(actual[2]).toBeCloseTo(expected[2] / length, 12);
	});

	it('builds a virtual camera whose view of a mirror point is the same ray reflected', () => {
		const plane = planeThrough([0, 0, 0], [0, 0, 1])!;
		const pose = {
			position: [1.2, 0.4, 3] as [number, number, number],
			forward: [-0.331042, -0.110347, -0.937115] as [number, number, number],
			up: [0, 1, 0] as [number, number, number],
		};
		const virtual = reflectCamera(plane, pose)!;
		expect(virtual.position[2]).toBeCloseTo(-3, 12);
		const forwardLength = Math.hypot(...pose.forward);
		const reflectedForward = reflectDirection(plane, [
			pose.forward[0] / forwardLength,
			pose.forward[1] / forwardLength,
			pose.forward[2] / forwardLength,
		]);
		expect(virtual.forward[2]).toBeCloseTo(reflectedForward[2], 12);
		const surface: [number, number, number] = [0.3, -0.2, 0];
		const physical = reflectedRay(plane, pose.position, surface)!;
		const toSurface = [
			surface[0] - virtual.position[0],
			surface[1] - virtual.position[1],
			surface[2] - virtual.position[2],
		];
		const length = Math.hypot(...toSurface);
		expect(toSurface[0] / length).toBeCloseTo(physical[0], 12);
		expect(toSurface[1] / length).toBeCloseTo(physical[1], 12);
		expect(toSurface[2] / length).toBeCloseTo(physical[2], 12);
	});

	it('requires the real camera in front of the plane and the virtual camera behind it', () => {
		const plane = planeThrough([0, 0, 0], [0, 0, 1])!;
		const pose = {
			position: [0, 0, 3] as [number, number, number],
			forward: [0, 0, -1] as [number, number, number],
			up: [0, 1, 0] as [number, number, number],
		};
		expect(mirrorCameraUsable(plane, pose, 0.1)).toBe(true);
		expect(mirrorCameraUsable(plane, pose, 4)).toBe(false);
		expect(
			mirrorCameraUsable(
				plane,
				{ ...pose, position: [0, 0, -3] },
				0.1,
			),
		).toBe(false);
	});

	it('measures mirror depth and parallax as a pixel displacement', () => {
		expect(mirrorPixelDisplacement([0.5, 0.5], [0.5, 0.5], [256, 256])).toBe(0);
		expect(mirrorPixelDisplacement([0.5, 0.5], [0.5 + 2 / 128, 0.5], [256, 256])).toBeCloseTo(
			2,
			12,
		);
	});
});
