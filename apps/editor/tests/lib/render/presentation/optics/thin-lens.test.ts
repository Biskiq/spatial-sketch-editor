/**
 * X2 · independent thin-lens reference checks.
 *
 * These assertions restate the accepted formula directly, independent of the
 * implementation helpers: f = h / (2 tan(FOV/2)), sensor CoC
 * |f²(kz − k zf)/(N kz (k zf − f))|, pixel conversion through sensor height,
 * sign by near/far, the preview clamp, identity/orthographic cases and the
 * focal-plane ray-distance oracle.
 */
import { describe, expect, it } from 'vitest';
import type { ScenePresentation } from '@portfolio/project-model/units';
import {
	MINIATURE_DOF_SAMPLE_COUNT,
	MINIATURE_PREVIEW_BLUR_RADIUS_MAX_PX,
	MINIATURE_SENSOR_HEIGHT_METERS,
	clampPreviewBlurRadius,
	focusPlaneRayDistance,
	lensBlurAtDepth,
	resolvePresentationLens,
	thinLensCocDiameterMeters,
	thinLensFocalLengthMeters,
	thinLensSignedRadiusPx,
	type LensCameraSample,
	type PresentationLensQualified,
} from '$lib/render/presentation/optics/thin-lens';

const FOV = 54;
const H = MINIATURE_SENSOR_HEIGHT_METERS;
const FOCAL = H / (2 * Math.tan((FOV * Math.PI) / 360));

const CAMERA: LensCameraSample = {
	projection: 'perspective',
	verticalFovDegrees: FOV,
	focusDistanceMeters: 3,
	nearMeters: 0.1,
	farMeters: 100,
};

const MINIATURE: ScenePresentation = {
	kind: 'miniature',
	lookScale: 0.1,
	aperture: 2.8,
	halo: 0.25,
	focusMeters: 2,
};

describe('X2 thin-lens reference', () => {
	it('derives focal length and CoC from the accepted formula', () => {
		expect(thinLensFocalLengthMeters(FOV)).toBeCloseTo(FOCAL, 12);
		const k = 0.1;
		const z = 5;
		const zf = 2;
		const N = 2.8;
		const f = FOCAL;
		const zRep = k * z;
		const zfRep = k * zf;
		const expected = Math.abs((f * f * (zRep - zfRep)) / (N * zRep * (zfRep - f)));
		const diameter = thinLensCocDiameterMeters(z, {
			lookScale: k,
			aperture: N,
			focalLengthMeters: f,
			representedFocusMeters: zfRep,
		});
		expect(diameter).toBeCloseTo(expected, 15);
		// Focus plane is exactly zero CoC.
		expect(
			thinLensCocDiameterMeters(zf, {
				lookScale: k,
				aperture: N,
				focalLengthMeters: f,
				representedFocusMeters: zfRep,
			}),
		).toBe(0);
	});

	it('converts to signed pixel radius through sensor height and viewport height', () => {
		const lens = { lookScale: 0.1, aperture: 2.8, focalLengthMeters: FOCAL, representedFocusMeters: 0.2 };
		const near = thinLensSignedRadiusPx(1, lens, 720);
		const far = thinLensSignedRadiusPx(5, lens, 720);
		expect(near).toBeLessThan(0);
		expect(far).toBeGreaterThan(0);
		const dNear = thinLensCocDiameterMeters(1, lens);
		expect(near).toBeCloseTo(-0.5 * (dNear / H) * 720, 12);
		const dFar = thinLensCocDiameterMeters(5, lens);
		expect(far).toBeCloseTo(0.5 * (dFar / H) * 720, 12);
		// Doubling the viewport height doubles the pixel radius.
		expect(thinLensSignedRadiusPx(5, lens, 1440)).toBeCloseTo(far * 2, 10);
		expect(thinLensSignedRadiusPx(2, lens, 720)).toBe(0);
	});

	it('qualifies a miniature lens, exposes the recipe clamp and signs near/far samples', () => {
		const resolved = resolvePresentationLens(MINIATURE, CAMERA, { viewportHeightPx: 720 });
		expect(resolved.status).toBe('qualified');
		if (resolved.status !== 'qualified') return;
		const lens: PresentationLensQualified = resolved;
		expect(lens.sampleCount).toBe(MINIATURE_DOF_SAMPLE_COUNT);
		expect(lens.previewBlurRadiusPx).toBe(MINIATURE_PREVIEW_BLUR_RADIUS_MAX_PX);
		expect(lens.representedFocusMeters).toBeCloseTo(0.1 * 2, 12);
		expect(lens.focalLengthMeters).toBeCloseTo(FOCAL, 12);
		expect(lens.previewBlurRadiusClamped).toBe(true);
		expect(lens.requestedMaxPreviewRadiusPx).not.toBeNull();
		expect(lens.requestedMaxPreviewRadiusPx!).toBeGreaterThan(MINIATURE_PREVIEW_BLUR_RADIUS_MAX_PX);
		const near = lensBlurAtDepth(lens, 1, 720);
		const far = lensBlurAtDepth(lens, 20, 720);
		expect(near?.signedRadiusPx ?? 0).toBeLessThan(0);
		expect(far?.signedRadiusPx ?? 0).toBeGreaterThan(0);
		expect(Math.abs(near!.signedRadiusPx)).toBeLessThanOrEqual(12);
		expect(Math.abs(far!.signedRadiusPx)).toBeLessThanOrEqual(12);
		expect(lensBlurAtDepth(lens, 2, 720)?.signedRadiusPx).toBe(0);
		expect(lensBlurAtDepth(lens, 0, 720)).toBeNull();
	});

	it('clamps the preview radius preserving sign', () => {
		expect(clampPreviewBlurRadius(-40, 12)).toBe(-12);
		expect(clampPreviewBlurRadius(40, 12)).toBe(12);
		expect(clampPreviewBlurRadius(3, 12)).toBe(3);
		expect(clampPreviewBlurRadius(Number.NaN, 12)).toBe(0);
	});

	it('uses the evaluated Camera target distance when presentation focus is absent', () => {
		const withoutFocus: ScenePresentation = { kind: 'miniature', lookScale: 0.2, aperture: 4, halo: 0 };
		const resolved = resolvePresentationLens(withoutFocus, { ...CAMERA, focusDistanceMeters: 4 }, { viewportHeightPx: 720 });
		expect(resolved.status).toBe('qualified');
		if (resolved.status !== 'qualified') return;
		expect(resolved.focusMeters).toBe(4);
		expect(resolved.representedFocusMeters).toBeCloseTo(0.8, 12);
	});

	it('keeps Physical and zero aperture as exact identity', () => {
		expect(resolvePresentationLens(null, CAMERA)).toMatchObject({ status: 'identity', reason: 'physical' });
		expect(
			resolvePresentationLens({ kind: 'miniature', lookScale: 0.1, halo: 0 }, CAMERA),
		).toMatchObject({ status: 'identity', reason: 'zero-aperture' });
		expect(
			resolvePresentationLens({ kind: 'miniature', lookScale: 1, aperture: 0, halo: 0 }, CAMERA),
		).toMatchObject({ status: 'identity', reason: 'zero-aperture' });
		expect(
			resolvePresentationLens(
				{
					kind: 'illustrated',
					seed: 7031,
					markMeters: 0.16,
					edge: 0.9,
					tone: 0.55,
					palette: 'limited',
				},
				CAMERA,
			),
		).toMatchObject({ status: 'identity', reason: 'physical' });
	});

	it('keeps orthographic and projective transition views sharp without projection change', () => {
		for (const projection of ['orthographic', 'projective-transition'] as const) {
			const resolved = resolvePresentationLens(MINIATURE, { ...CAMERA, projection }, { viewportHeightPx: 720 });
			expect(resolved).toMatchObject({ status: 'identity', reason: 'orthographic-sharp' });
		}
	});

	it('reports blur unavailable outside the admitted lens range', () => {
		expect(resolvePresentationLens(MINIATURE, null)).toMatchObject({
			status: 'unavailable',
			reason: 'camera-unavailable',
		});
		expect(
			resolvePresentationLens(MINIATURE, { ...CAMERA, verticalFovDegrees: 0 }),
		).toMatchObject({ status: 'unavailable', reason: 'invalid-camera' });
		expect(
			resolvePresentationLens(MINIATURE, { ...CAMERA, focusDistanceMeters: Number.NaN }),
		).toMatchObject({ status: 'unavailable', reason: 'invalid-camera' });
		// k zf = 0.02 × 0.05 = 0.001 m, before the virtual focal length (~0.0236 m).
		expect(
			resolvePresentationLens(
				{ kind: 'miniature', lookScale: 0.02, aperture: 2.8, halo: 0, focusMeters: 0.05 },
				CAMERA,
			),
		).toMatchObject({ status: 'unavailable', reason: 'focus-before-focal' });
		expect(
			resolvePresentationLens(
				{ kind: 'miniature', lookScale: 1.2, aperture: 2.8, halo: 0 },
				CAMERA,
			),
		).toMatchObject({ status: 'unavailable', reason: 'invalid-lens' });
	});

	it('meets the independent focal-plane ray-distance oracle off-centre', () => {
		const forward: [number, number, number] = [0, 0, 1];
		expect(focusPlaneRayDistance([0, 0, 1], forward, 3)).toBeCloseTo(3, 15);
		expect(focusPlaneRayDistance([0.6, 0, 0.8], forward, 3)).toBeCloseTo(3 / 0.8, 15);
		// The ray meets the plane off-centre at the same world z as the focus plane.
		const rayDistance = focusPlaneRayDistance([0.6, 0, 0.8], forward, 3)!;
		expect(rayDistance * 0.8).toBeCloseTo(3, 15);
		expect(focusPlaneRayDistance([0, 0, -1], forward, 3)).toBeNull();
		expect(focusPlaneRayDistance([0, 0, 1], forward, 0)).toBeNull();
	});
});
