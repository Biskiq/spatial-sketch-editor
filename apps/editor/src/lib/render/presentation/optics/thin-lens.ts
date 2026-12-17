/**
 * X2 · pure thin-lens reference for the Living Maquette.
 *
 * One dimensionless look-scale `k>0` maps world distance `z` to represented
 * distance `kz`. A virtual lens with fixed sensor height `h` and the evaluated
 * vertical field of view has `f = h / (2 tan(FOV/2))`. A lens of f-number `N`
 * focused at represented distance `k zf` throws a sensor blur circle
 *
 *   d = | f² (kz - k zf) / (N kz (k zf - f)) |
 *
 * which converts to pixels through the sensor height. This module is Three-free
 * presentation math: it resolves a presentation record against an evaluated
 * Camera sample, reports unavailable ranges rather than clamping them silently,
 * and exposes the recipe preview-radius clamp. Nothing here is a Camera solver
 * or an optical product input.
 */
import type { ScenePresentation } from '@portfolio/project-model/units';

/** Full-frame sensor height used by the virtual miniature camera, in metres. */
export const MINIATURE_SENSOR_HEIGHT_METERS = 0.024 as const;

/** Recipe bound on the preview blur radius, in CSS/render pixels. */
export const MINIATURE_PREVIEW_BLUR_RADIUS_MAX_PX = 12 as const;

/** Fixed bounded disk-gather sample count (no recursion, no temporal loop). */
export const MINIATURE_DOF_SAMPLE_COUNT = 32 as const;

/** Golden angle used by the bounded spiral disk. */
export const MINIATURE_DOF_GOLDEN_ANGLE = 2.399963229728653 as const;

export type LensCameraProjection = 'perspective' | 'orthographic' | 'projective-transition';

/** Camera-core evaluation facts the lens samples; never a second pose. */
export type LensCameraSample = {
	readonly projection: LensCameraProjection;
	readonly verticalFovDegrees: number;
	/** Evaluated eye-to-target distance, world metres. */
	readonly focusDistanceMeters: number;
	readonly nearMeters?: number;
	readonly farMeters?: number;
};

export type MiniatureLensIdentityReason =
	| 'physical'
	| 'zero-aperture'
	| 'orthographic-sharp'
	| 'invalid-presentation';

export type MiniatureLensUnavailableReason =
	| 'camera-unavailable'
	| 'invalid-camera'
	| 'invalid-focus'
	| 'invalid-lens'
	| 'focus-before-focal';

export type PresentationLensIdentity = {
	readonly status: 'identity';
	readonly reason: MiniatureLensIdentityReason;
	readonly lookScale: number | null;
	readonly aperture: number;
	readonly previewBlurRadiusPx: number;
};

export type PresentationLensUnavailable = {
	readonly status: 'unavailable';
	readonly reason: MiniatureLensUnavailableReason;
	readonly lookScale: number | null;
	readonly aperture: number;
	readonly focusMeters?: number;
	readonly previewBlurRadiusPx: number;
};

export type PresentationLensQualified = {
	readonly status: 'qualified';
	readonly lookScale: number;
	readonly aperture: number;
	readonly focusMeters: number;
	readonly halo: number;
	readonly verticalFovDegrees: number;
	readonly focalLengthMeters: number;
	readonly sensorHeightMeters: number;
	readonly representedFocusMeters: number;
	/** Recipe clamp on the preview blur radius, in pixels. */
	readonly previewBlurRadiusPx: number;
	/** Requested radius at the nearest evaluated depth, when available. */
	readonly requestedMaxPreviewRadiusPx: number | null;
	/** True when the requested radius can exceed the recipe clamp. */
	readonly previewBlurRadiusClamped: boolean;
	readonly sampleCount: number;
};

export type PresentationLens =
	| PresentationLensIdentity
	| PresentationLensUnavailable
	| PresentationLensQualified;

function finite(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

/** Focal length from vertical FOV and fixed sensor height: `h / (2 tan(FOV/2))`. */
export function thinLensFocalLengthMeters(
	verticalFovDegrees: number,
	sensorHeightMeters = MINIATURE_SENSOR_HEIGHT_METERS,
): number {
	const half = (verticalFovDegrees * Math.PI) / 360;
	return sensorHeightMeters / (2 * Math.tan(half));
}

/**
 * Reference sensor circle diameter at world distance `zMeters`, in metres.
 * Returns `NaN` for inputs outside the admitted lens range.
 */
export function thinLensCocDiameterMeters(
	zMeters: number,
	lens: {
		readonly lookScale: number;
		readonly aperture: number;
		readonly focalLengthMeters: number;
		readonly representedFocusMeters: number;
	},
): number {
	if (
		!finite(zMeters) ||
		zMeters <= 0 ||
		!finite(lens.lookScale) ||
		lens.lookScale <= 0 ||
		!finite(lens.aperture) ||
		lens.aperture <= 0 ||
		!finite(lens.focalLengthMeters) ||
		lens.focalLengthMeters <= 0 ||
		!finite(lens.representedFocusMeters) ||
		lens.representedFocusMeters <= lens.focalLengthMeters
	)
		return Number.NaN;
	const zRepresented = lens.lookScale * zMeters;
	const f = lens.focalLengthMeters;
	const zf = lens.representedFocusMeters;
	return Math.abs((f * f * (zRepresented - zf)) / (lens.aperture * zRepresented * (zf - f)));
}

/** Signed preview blur radius at world distance `zMeters` (near = negative, far = positive). */
export function thinLensSignedRadiusPx(
	zMeters: number,
	lens: {
		readonly lookScale: number;
		readonly aperture: number;
		readonly focalLengthMeters: number;
		readonly representedFocusMeters: number;
		readonly sensorHeightMeters?: number;
	},
	viewportHeightPx: number,
): number {
	const h = lens.sensorHeightMeters ?? MINIATURE_SENSOR_HEIGHT_METERS;
	if (!finite(viewportHeightPx) || viewportHeightPx <= 0) return Number.NaN;
	const diameterMeters = thinLensCocDiameterMeters(zMeters, lens);
	if (!Number.isFinite(diameterMeters)) return Number.NaN;
	const zRepresented = lens.lookScale * zMeters;
	const sign =
		zRepresented < lens.representedFocusMeters
			? -1
			: zRepresented > lens.representedFocusMeters
				? 1
				: 0;
	return sign * 0.5 * (diameterMeters / h) * viewportHeightPx;
}

/** Clamp magnitude while preserving the near/far sign. */
export function clampPreviewBlurRadius(signedRadiusPx: number, maxRadiusPx: number): number {
	if (!Number.isFinite(signedRadiusPx) || !Number.isFinite(maxRadiusPx)) return 0;
	const limit = Math.max(0, maxRadiusPx);
	return Math.sign(signedRadiusPx) * Math.min(Math.abs(signedRadiusPx), limit);
}

export type DepthBlurSample = {
	readonly requestedRadiusPx: number;
	readonly signedRadiusPx: number;
	readonly clamped: boolean;
};

/** One depth sample through the qualified lens, including the recipe clamp. */
export function lensBlurAtDepth(
	lens: PresentationLensQualified,
	zMeters: number,
	viewportHeightPx: number,
): DepthBlurSample | null {
	const requested = thinLensSignedRadiusPx(zMeters, lens, viewportHeightPx);
	if (!Number.isFinite(requested)) return null;
	const signed = clampPreviewBlurRadius(requested, lens.previewBlurRadiusPx);
	return {
		requestedRadiusPx: requested,
		signedRadiusPx: signed,
		clamped: Math.abs(requested) > lens.previewBlurRadiusPx,
	};
}

/**
 * Resolve the presentation record against one evaluated Camera sample.
 *
 * - Absent presentation, or a non-miniature reading, is Physical identity.
 * - Zero/absent aperture is exact identity.
 * - Orthographic and projective-transition views keep their existing
 *   projection and use the explicit sharp presentation.
 * - Invalid focus/focal ranges report `unavailable`; they never silently blur.
 */
export function resolvePresentationLens(
	presentation: ScenePresentation | null | undefined,
	camera: LensCameraSample | null,
	options: {
		readonly viewportHeightPx?: number;
		readonly maxPreviewRadiusPx?: number;
	} = {},
): PresentationLens {
	const maxRadius =
		options.maxPreviewRadiusPx !== undefined &&
		finite(options.maxPreviewRadiusPx) &&
		options.maxPreviewRadiusPx > 0
			? Math.min(options.maxPreviewRadiusPx, 32)
			: MINIATURE_PREVIEW_BLUR_RADIUS_MAX_PX;
	if (presentation === null || presentation === undefined || presentation.kind !== 'miniature') {
		return {
			status: 'identity',
			reason: 'physical',
			lookScale: null,
			aperture: 0,
			previewBlurRadiusPx: maxRadius,
		};
	}
	const lookScale = presentation.lookScale;
	const aperture = presentation.aperture ?? 0;
	if (!finite(aperture) || aperture < 0) {
		return {
			status: 'unavailable',
			reason: 'invalid-lens',
			lookScale: finite(lookScale) ? lookScale : null,
			aperture: 0,
			previewBlurRadiusPx: maxRadius,
		};
	}
	if (aperture === 0) {
		return {
			status: 'identity',
			reason: 'zero-aperture',
			lookScale: finite(lookScale) ? lookScale : null,
			aperture: 0,
			previewBlurRadiusPx: maxRadius,
		};
	}
	if (!finite(lookScale) || lookScale <= 0 || lookScale > 1) {
		return {
			status: 'unavailable',
			reason: 'invalid-lens',
			lookScale: finite(lookScale) ? lookScale : null,
			aperture,
			previewBlurRadiusPx: maxRadius,
		};
	}
	if (camera === null) {
		return {
			status: 'unavailable',
			reason: 'camera-unavailable',
			lookScale,
			aperture,
			previewBlurRadiusPx: maxRadius,
		};
	}
	if (camera.projection !== 'perspective') {
		return {
			status: 'identity',
			reason: 'orthographic-sharp',
			lookScale,
			aperture,
			previewBlurRadiusPx: maxRadius,
		};
	}
	const fov = camera.verticalFovDegrees;
	if (
		!finite(fov) ||
		fov <= 0 ||
		fov >= 180 ||
		!finite(camera.focusDistanceMeters) ||
		camera.focusDistanceMeters <= 0
	) {
		return {
			status: 'unavailable',
			reason: 'invalid-camera',
			lookScale,
			aperture,
			previewBlurRadiusPx: maxRadius,
		};
	}
	const focusMeters = presentation.focusMeters ?? camera.focusDistanceMeters;
	if (!finite(focusMeters) || focusMeters <= 0) {
		return {
			status: 'unavailable',
			reason: 'invalid-focus',
			lookScale,
			aperture,
			previewBlurRadiusPx: maxRadius,
		};
	}
	const focalLengthMeters = thinLensFocalLengthMeters(fov, MINIATURE_SENSOR_HEIGHT_METERS);
	const representedFocusMeters = lookScale * focusMeters;
	if (!(focalLengthMeters > 0) || !finite(focalLengthMeters)) {
		return {
			status: 'unavailable',
			reason: 'invalid-camera',
			lookScale,
			aperture,
			previewBlurRadiusPx: maxRadius,
		};
	}
	if (!(representedFocusMeters > focalLengthMeters)) {
		return {
			status: 'unavailable',
			reason: 'focus-before-focal',
			lookScale,
			aperture,
			focusMeters,
			previewBlurRadiusPx: maxRadius,
		};
	}
	const viewportHeightPx =
		options.viewportHeightPx !== undefined &&
		finite(options.viewportHeightPx) &&
		options.viewportHeightPx > 0
			? options.viewportHeightPx
			: 720;
	const base = {
		lookScale,
		aperture,
		focalLengthMeters,
		representedFocusMeters,
		sensorHeightMeters: MINIATURE_SENSOR_HEIGHT_METERS,
	};
	let requestedMax: number | null = null;
	if (camera.nearMeters !== undefined && finite(camera.nearMeters) && camera.nearMeters > 0) {
		const atNear = thinLensSignedRadiusPx(camera.nearMeters, base, viewportHeightPx);
		const farDepth =
			camera.farMeters !== undefined &&
			finite(camera.farMeters) &&
			camera.farMeters > camera.nearMeters
				? camera.farMeters
				: null;
		const atFar = farDepth === null ? 0 : thinLensSignedRadiusPx(farDepth, base, viewportHeightPx);
		requestedMax = Math.max(Math.abs(atNear), Math.abs(atFar));
	}
	return {
		status: 'qualified',
		focusMeters,
		halo: presentation.halo,
		verticalFovDegrees: fov,
		...base,
		previewBlurRadiusPx: maxRadius,
		requestedMaxPreviewRadiusPx: requestedMax,
		previewBlurRadiusClamped: requestedMax !== null && requestedMax > maxRadius,
		sampleCount: MINIATURE_DOF_SAMPLE_COUNT,
	};
}

/**
 * Independent focus-plane oracle used by the qualification witness: a ray
 * direction from the evaluated eye meets a plane at perpendicular distance
 * `focusPlaneMeters` along `forward` at ray parameter `zf / (ray · forward)`.
 * Returns null behind the eye or at a grazing angle.
 */
export function focusPlaneRayDistance(
	rayDirection: readonly [number, number, number],
	forward: readonly [number, number, number],
	focusPlaneMeters: number,
): number | null {
	if (!(focusPlaneMeters > 0) || !Number.isFinite(focusPlaneMeters)) return null;
	const dot =
		rayDirection[0] * forward[0] + rayDirection[1] * forward[1] + rayDirection[2] * forward[2];
	if (!(dot > 1e-6)) return null;
	return focusPlaneMeters / dot;
}
