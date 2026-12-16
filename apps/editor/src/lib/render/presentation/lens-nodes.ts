/**
 * X2 bounded thin-lens DoF node: a fixed 32-tap golden-angle disk over linear
 * colour and view depth, including the bounded bright-print halo and the
 * response-aware grade/writeback. Pure TSL graph builders used by mixed-pass.
 */
import type { RenderTarget } from 'three';
import {
	abs,
	clamp,
	dot,
	float,
	Fn,
	int,
	Loop,
	max,
	perspectiveDepthToViewZ,
	screenUV,
	select,
	smoothstep,
	texture,
	vec2,
	vec3,
	vec4,
} from 'three/tsl';
import { spatialShoulderPremultiplied } from './spatial-shoulder';
import {
	MINIATURE_DOF_GOLDEN_ANGLE,
	MINIATURE_DOF_SAMPLE_COUNT,
	MINIATURE_SENSOR_HEIGHT_METERS,
} from './optics/thin-lens';

export type LensDofUniforms = {
	readonly uNear: any;
	readonly uFar: any;
	readonly uLookScale: any;
	readonly uAperture: any;
	readonly uFocal: any;
	readonly uRepresentedFocus: any;
	readonly uFocusMeters: any;
	readonly uHalo: any;
	readonly uMaxRadius: any;
	readonly uViewportHeight: any;
	readonly uTexel: any;
};

export function buildLensDofNode(target: RenderTarget, uniforms: LensDofUniforms) {
	const {
		uNear,
		uFar,
		uLookScale,
		uAperture,
		uFocal,
		uRepresentedFocus,
		uFocusMeters,
		uHalo,
		uMaxRadius,
		uViewportHeight,
		uTexel,
	} = uniforms;
	const node = (value: unknown): any => value as any;
	const uv = node(screenUV);
	const depthAt = (coord: unknown) =>
		node(
			perspectiveDepthToViewZ(node(texture(target.depthTexture!, coord as never)).r, uNear, uFar),
		).negate();
	const radiusAt = (z: unknown) => {
		const zn = node(z);
		const zRepresented = zn.mul(uLookScale);
		const zf = node(uRepresentedFocus);
		const difference = zRepresented.sub(zf);
		const denominator = max(
			node(uAperture)
				.mul(uLookScale)
				.mul(max(zn, float(1e-6)))
				.mul(max(zf.sub(uFocal), float(1e-6))),
			float(1e-9),
		);
		const diameter = node(uFocal).mul(uFocal).mul(abs(difference)).div(denominator);
		const signed = select(difference.greaterThanEqual(0), float(1), float(-1))
			.mul(diameter)
			.mul(0.5)
			.div(float(MINIATURE_SENSOR_HEIGHT_METERS))
			.mul(uViewportHeight);
		return clamp(signed, node(uMaxRadius).negate(), uMaxRadius);
	};

	// The gather is a TSL Fn so the Loop statement attaches to this fragment's
	// own builder stack (a bare Loop() at material construction time would be
	// dropped from the graph, leaving only the sharp centre tap).
	const gather = Fn(() => {
		const centerZ = node(depthAt(uv)).toVar();
		const centerColor = node(texture(target.texture, uv));
		const accumRgb = node(centerColor.rgb).toVar();
		const accumAlpha = node(centerColor.a).toVar();
		const weight = float(1).toVar();
		const haloRgb = vec3(0).toVar();
		const sampleCount = float(MINIATURE_DOF_SAMPLE_COUNT);

		Loop({ start: int(0), end: int(MINIATURE_DOF_SAMPLE_COUNT) }, ({ i }) => {
			const fi = node(float(i));
			const angle = fi.mul(float(MINIATURE_DOF_GOLDEN_ANGLE));
			const radius = fi.add(0.5).div(sampleCount).sqrt().mul(uMaxRadius);
			const offset = vec2(angle.cos(), angle.sin()).mul(radius);
			const sampleUv = uv.add(offset.mul(uTexel));
			const sampleColor = node(texture(target.texture, sampleUv));
			const sampleZ = depthAt(sampleUv);
			const sampleCoc = radiusAt(sampleZ);
			const sampleAbs = node(sampleCoc).abs();
			const nearSample = sampleCoc.lessThan(-0.05);
			const farSample = sampleCoc.greaterThan(0.05);
			const tolerance = max(max(sampleZ, centerZ).mul(0.002), float(0.02));
			const coversPixel = radius.lessThanEqual(sampleAbs.add(0.5));
			const notBehindPixel = sampleZ.lessThanEqual(centerZ.add(tolerance));
			const farAllowed = node(farSample).not().or(centerZ.greaterThan(uFocusMeters));
			const accepted = node(nearSample)
				.or(farSample)
				.and(coversPixel)
				.and(notBehindPixel)
				.and(farAllowed);
			const w = select(accepted, float(1), float(0));
			accumRgb.addAssign(sampleColor.rgb.mul(w));
			accumAlpha.addAssign(sampleColor.a.mul(w));
			weight.addAssign(w);
			// Halo: bright energy gathered across the bounded disk, below output grading.
			const luma = dot(sampleColor.rgb, vec3(0.2126, 0.7152, 0.0722));
			const bright = smoothstep(0.8, 1.8, luma);
			haloRgb.addAssign(sampleColor.rgb.mul(bright));
		});

		const inverseWeight = float(1).div(max(weight, float(1e-6)));
		const accumulated = accumRgb.mul(inverseWeight);
		const outAlpha = accumAlpha.mul(inverseWeight);
		const halo = haloRgb
			.mul(1 / MINIATURE_DOF_SAMPLE_COUNT)
			.mul(uHalo)
			.mul(0.75);
		return vec4(accumulated.add(halo.mul(outAlpha)), outAlpha);
	});
	return gather();
}

export type LensWritebackUniforms = {
	readonly uExposure: any;
	readonly uCalibratedGain: any;
	readonly uWriteSpatial: any;
};

export function buildLensWritebackNode(
	scratchTarget: RenderTarget,
	uniforms: LensWritebackUniforms,
) {
	const { uExposure, uCalibratedGain, uWriteSpatial } = uniforms;
	const node = (value: unknown): any => value as any;
	const rgba = node(texture(scratchTarget.texture, screenUV));
	const spatial = node(
		(spatialShoulderPremultiplied as unknown as (c: unknown, e: unknown) => unknown)(
			rgba,
			uExposure,
		),
	);
	const calibrated = vec4(rgba.rgb.mul(uCalibratedGain), rgba.a);
	return select(uWriteSpatial.greaterThan(0.5), spatial, calibrated);
}
